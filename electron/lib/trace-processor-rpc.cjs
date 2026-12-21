'use strict';
// Perfetto v60 protos/perfetto/trace_processor/trace_processor.proto.
// Keep the transport private: a single stdio stream, no listener on localhost.
function varint(n){
  const out=[];
  while(n>127){out.push(128|(n&127));n=Math.floor(n/128);}
  return Buffer.from([...out,n]);
}
function bytes(tag,data){
  return Buffer.concat([varint(tag*8+2),varint(data.length),data]);
}
function packet(seq,method,payload){
  const body=[Buffer.from([8]),varint(seq),Buffer.from([16,method])];
  if(method===1)body.push(bytes(101,payload));
  if(method===3)body.push(bytes(103,bytes(1,Buffer.from(payload))));
  return bytes(1,Buffer.concat(body));
}
function read(buf,pos){
  let value=0,shift=0;
  while(pos.i<buf.length&&shift<70){
    const part=buf[pos.i++];
    if(shift===49)value=BigInt(value);
    if(shift>=49)value|=BigInt(part&127)<<BigInt(shift);
    else value+=(part&127)*2**shift;
    if(part<128)return shift>=49?Number(BigInt.asIntN(64,value)):value;
    shift+=7;
  }
  throw Error('rpc');
}
function fields(buf,visit){
  const cursor={i:0};
  while(cursor.i<buf.length){
    const tag=read(buf,cursor),wire=tag&7;
    if(!wire){visit(tag>>>3,read(buf,cursor));continue;}
    const length=wire===2?read(buf,cursor):wire===1?8:wire===5?4:-1;
    if(length<0||cursor.i+length>buf.length)throw Error('rpc');
    visit(tag>>>3,buf.subarray(cursor.i,cursor.i+length));cursor.i+=length;
  }
}
function decodeBatch(buffer,output){
  const data={};
  fields(buffer,(key,value)=>{data[key]=value;});
  const types=data[1]||[],ints={i:0};
  const strings=data[5]?.toString('utf8').split('\0')||[];
  let si=0,fi=0;
  const {columns,rows}=output;
  if(types.length&&(!columns.length||types.length%columns.length))throw Error('rpc');
  for(let i=0;i<types.length;){
    if(rows.length>=output.cap){output.limited=true;break;}
    const row=Object.create(null);
    for(const key of columns){
      switch(types[i++]){
        case 1:row[key]=null;break;
        case 2:row[key]=read(data[2],ints);break;
        case 3:row[key]=data[3].readDoubleLE(fi);fi+=8;break;
        case 4:row[key]=strings[si++];break;
        case 5:row[key]='[blob]';break;
        default:throw Error('rpc');
      }
    }
    rows.push(row);
  }
  return data[6]===1;
}
function response(buffer,request){
  let method,done=false;
  const result=request.result;
  fields(buffer,(tag,value)=>{
    if(tag===3)method=value;
    if(tag===4||tag===5)throw Error('rpc');
    if(tag===201||tag===212)fields(value,(k,v)=>{
      if(k===(tag===201?2:1)&&v.length)request.error=Error('unreadable_trace');
    });
    if(tag===203)fields(value,(k,v)=>{
      if(k===1)result.columns.push(v.toString());
      if(k===2&&v.length)request.error=Object.assign(Error('sql'),{detail:v.toString().slice(-440)});
      if(k===3)done=decodeBatch(v,result);
    });
  });
  if(method!==request.method)throw Error('rpc');
  return done||method!==3||request.error;
}

function connect(executable){
  const child=require('node:child_process').spawn(executable,['server','stdio','--quiet'],{
    windowsHide:true,stdio:['pipe','pipe','ignore'],env:{SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP},
  });
  let current,seq=0,buffer=Buffer.alloc(0),ended=false,force;
  // 'exit' and a successful kill() do not guarantee the stdio handles have
  // closed. A new session must wait for the final child 'close' event.
  const drained=new Promise(resolve=>child.once('close',()=>{
    clearTimeout(force);
    end(Error('unavailable'));
    resolve();
  }));
  function end(error){
    if(ended)return;
    ended=true;
    current?.reject(error);current=null;
    buffer=Buffer.alloc(0);
  }
  function terminate(){
    if(child.pid&&child.exitCode===null&&!child.signalCode&&!child.killed)child.kill();
  }
  function close(error){
    if(ended)return drained;
    const interrupt=!!current||!!error;
    end(error||Error('cancelled'));
    if(interrupt)terminate();
    else{
      child.stdin.end();
      force=setTimeout(terminate,300);
    }
    return drained;
  }
  child.once('exit',()=>end(Error('unavailable')));
  child.on('error',close);child.stdin.on('error',close);child.stdout.on('error',close);
  child.stdout.on('data',chunk=>{
    if(ended)return;
    try{
      buffer=buffer.length?Buffer.concat([buffer,chunk]):chunk;
      while(buffer.length>=2){
        if(buffer[0]!==10||!current)throw Error('rpc');
        let i=1;
        while(i<6&&buffer[i]>=128)i++;
        if(i>=buffer.length)return;
        const p={i:1},length=read(buffer,p),end=p.i+length;
        if(length>32*1024*1024)throw Error('limit');
        if(buffer.length<end)return;
        current.bytes+=length;
        if(current.bytes>24*1024*1024)throw Error('limit');
        if(response(buffer.subarray(p.i,end),current)){
          const req=current;current=null;
          if(req.error)req.reject(req.error);else req.resolve(req.result);
        }
        buffer=buffer.subarray(end);
      }
    }catch(e){close(e);}
  });
  function call(method,payload,cap=5000){
    return new Promise((resolve,reject)=>{
      if(current||ended)throw Error('unavailable');
      current={method,resolve,reject,bytes:0,result:{rows:[],columns:[],limited:false,cap}};
      child.stdin.write(packet(seq++,method,payload));
    });
  }
  return {call,close,pid:child.pid,get closed(){return ended;}};
}
module.exports={connect};
