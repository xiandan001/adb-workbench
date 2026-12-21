const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {createRoom}=require('../electron/lib/lab-room.cjs');
const {sender,receiver,createOffer,receiveFile,meta}=require('../electron/lib/lab-room-file.cjs');

async function fixture(t) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workbench-room-files-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const folder=path.join(dir,'receive');
  await fs.mkdir(folder);
  const file=path.join(dir,'fixture.apk');
  const content=Buffer.alloc(810000,26);
  await fs.writeFile(file,content);
  return {folder,file,content};
}

test('trusted collaborating party saves only after local destination selection, guests cannot access chunks',async t=>{
  const {folder,file,content}=await fixture(t);
  const room=createRoom(),host={id:'station'},guest={id:'guest'};
  const files=sender(room,()=>file);
  const {id}=room.act(host,{kind:'invite',guests:true},[guest]);
  await assert.rejects(files.share({kind:'offer',id}));
  room.act(null,{kind:'accept',id});
  await files.share({kind:'offer',id});
  const {offer}=files.view(host);
  assert.equal(offer.name,'fixture.apk');
  assert.ok(!JSON.stringify(offer).includes(file));
  assert.equal(files.view(guest).offer,undefined);
  const request={fileId:offer.id,id,index:0,kind:'receive'};
  await assert.rejects(files.read(guest,request));
  const receive=receiver({read:()=>files.view(host)},(_channel,data)=>files.read(host,data),()=>true,()=>folder);
  await receive.act(request);
  for(let i=0;i<100&&receive.state()?.phase==='running';i++)await delay(20);
  assert.equal(receive.state()?.phase,'saved');
  assert.deepEqual(await fs.readFile(path.join(folder,'fixture.apk')),content);
  await files.share({kind:'withdraw',id});
  await assert.rejects(files.read(host,request));
  assert.equal(files.view(host).offer,undefined);
});

test('reject unsafe names, extra bytes, oversized, modified and incomplete transfers without overwriting',async t=>{
  const {folder,file}=await fixture(t);
  let current=true;
  const approved=()=>current;
  const {descriptor,read}=await createOffer(file,approved);
  const save=(reader=read)=>receiveFile(folder,descriptor,reader,approved,()=>{});
  for(const name of ['../outside.apk','aux.txt','C:/x.apk','run.bat','part:stream.log','CON .json','  f.cmd','a\\b.csv']){
    assert.equal(meta({...descriptor,name}),false);
  }
  assert.equal(meta({...descriptor,size:128*1024*1024+1}),false);
  await assert.rejects(save(async()=>({data:'AAAA'})));
  await assert.rejects(save(async index=>({data:(await read(index)).data.replace(/^../,'ff')})));
  assert.deepEqual(await fs.readdir(folder),[]);
  const final=path.join(folder,descriptor.name);
  await fs.writeFile(final,'keep');
  await assert.rejects(save());
  assert.equal(await fs.readFile(final,'utf8'),'keep');
  assert.deepEqual(await fs.readdir(folder),[descriptor.name]);
  current=false;
  await assert.rejects(read(0));
  current=true;
  await fs.appendFile(file,'changed');
  await assert.rejects(read(0));
});
