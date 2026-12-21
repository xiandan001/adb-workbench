const fs=require('node:fs/promises');
const path=require('node:path');
const https=require('node:https');
const {X509Certificate,createHash,createPrivateKey}=require('node:crypto');
const {createLabBookmark}=require('./lab-bookmark.cjs');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const {dashboard,clientQueue,endpoint,grantFor}=require('./lab-dashboard.cjs');
const {tr}=require('./localization.cjs');
const invalid=()=>{throw Error('LAB_CONFIG');};
const sha=x=>createHash('sha256').update(x).digest('hex');
const max=1024**2;
const activeControls=new Set(['state','enable','reuse','forget','disable','view','cancel','review','raw','export','sync']);

async function jsonStream(stream) {
  let size=0;
  const data=[];
  for await(const part of stream){
    if((size+=part.length)>max)invalid();
    data.push(part);
  }
  return JSON.parse(Buffer.concat(data));
}

function connect({cert,key,ca},url,action,payload){
  return new Promise((resolve,reject)=>{
    const dest=endpoint(url);
    const req=https.request(dest,{cert,key,ca,rejectUnauthorized:true,minVersion:'TLSv1.2',agent:false,method:'POST',
      signal:AbortSignal.timeout(6000),headers:{'Content-Type':'application/json'}},async res=>{
        try{
          if(res.statusCode!==200){res.resume();return reject(Error('LAB_DENIED'));}
          resolve(await jsonStream(res));
        }catch(e){reject(e);}
      });
    req.on('error',reject);
    req.end(JSON.stringify({action,payload}));
  });
}

async function serve(settings,route){
  const dest=endpoint(settings.listen);
  const {cert,key,ca}=settings;
  const server=https.createServer({cert,key,ca,requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.2',requestTimeout:8000},
    async(req,res)=>{
      try{
        if(!req.socket.authorized||req.method!=='POST'||req.url!=='/'||req.headers['content-type']!=='application/json')invalid();
        const peer=req.socket.getPeerCertificate().fingerprint256;
        const {action,payload}=await jsonStream(req);
        const data=Buffer.from(JSON.stringify(await route(peer,action,payload)));
        if(data.length>max)invalid();
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(data);
      }catch{res.writeHead(403).end();}
    });
  server.maxConnections=16;server.setTimeout(10000);
  await new Promise((resolve,reject)=>server.once('error',reject).listen(Number(dest.port||443),dest.hostname,resolve));
  const close=()=>{server.close();server.closeAllConnections();};
  close.port=server.address().port;
  return close;
}

async function readJson(file,empty){
  try{
    const meta=await fs.lstat(file);
    if(!meta.isFile()||meta.nlink!==1||meta.size>(empty?32*max:max))invalid();
    const parsed=JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''));
    if(parsed.schemaVersion!==1)invalid();
    return parsed;
  }catch(e){if(e.code==='ENOENT'&&empty)return empty;throw e;}
}
function checkSettings(conf){
  if(!conf||conf.schemaVersion!==1||typeof conf.key!=='string'||typeof conf.ca!=='string'||typeof conf.cert!=='string')invalid();
  if(conf.hub)endpoint(conf.hub);
  if(conf.listen)endpoint(conf.listen);
  for(const url of Object.values(conf.sources||{}))endpoint(url);
  if(!conf.listen&&!conf.hub)invalid();
  let fp;
  try {
    const cert=new X509Certificate(conf.cert);
    if(!cert.checkPrivateKey(createPrivateKey(conf.key)) || Date.now()<Date.parse(cert.validFrom) ||
      Date.now()>=Date.parse(cert.validTo)) throw Error();
    require('node:tls').createSecureContext({cert:conf.cert,key:conf.key,ca:conf.ca});
    fp=cert.fingerprint256;
  } catch {throw Error('LAB_CERT');}
  for(const [key,grant] of Object.entries(conf.grants||{})){
    if(!/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(key)||!grant.stations?.length)invalid();
    for(const station of grant.stations)grantFor(grant,station);
  }
  if(!conf.grants?.[fp])throw Error('LAB_GRANT');
  return fp;
}
function queueStatus(status){
  return ({reserved:'reserved',queued:'reserved',running:'running',protected:'waiting',failed:'failed',reconcile:'unknown',stale:'unknown'})[status]||'idle';
}

async function createLab({config,root,leases,readTask,request=connect,listen=serve,clock=Date.now}){
  const me=checkSettings(config),grant=config.grants[me];
  const base=path.join(root,sha([grant.organization,grant.project,me].join('/')));
  await fs.mkdir(base,{recursive:true});
  let disabled=false,online=false,busy=false,lastSync=0;
  const file=name=>path.join(base,name+'.json');
  const persist=name=>obj=>atomicWriteAsync(file(name),JSON.stringify({...obj,schemaVersion:1}));
  const auth=who=>disabled?null:config.grants[who];
  const inProject=item=>item?.organization===grant.organization&&item.project===grant.project;
  const local=async(action,item)=>{
    if(disabled)invalid();
    grantFor(grant,item.station,'executor');
    const job=leases().snapshot().jobs.find(j=>j.stationId===item.station && j.taskId===item.id);
    if(action==='cancel'){
      if(!job||!inProject(job)||!job.shared||!['queued','reserved'].includes(job.status))invalid();
      return leases().cancel(job.taskId);
    }
    const task=readTask(item.id);
    if(!task||!inProject(task.comparisonContext?.labScope)||stationOf(task)!==item.station)invalid();
    const rows=task.deviceRuns?.flatMap(r=>(r.steps||[]).filter(step=>step.status==='failed').slice(0,5).map(s=>({
      step:s.label,error:s.error,status:s.status}))).slice(0,10);
    return {ok:true,id:task.id,status:task.status,rows:rows||[],failedRounds:task.stressFailures?.slice(0,10).map(x=>({round:x.round,step:x.step,error:x.error}))};
  };
  const retrieve=(action,row)=>{
    const source=Object.hasOwn(config.sources||{},row.station)&&config.sources[row.station];
    if(!source)return local(action,row);
    return request(config,source,'origin:'+action,{station:row.station,id:row.id});
  };
  const store=dashboard({grants:auth,initial:await readJson(file('events'),{}),persist:persist('events'),now:clock,
    raw:item=>retrieve('raw',item),cancel:(station,id)=>retrieve('cancel',{station,id})});
  async function route(who,action,payload){
    if(!inProject(auth(who)))invalid();
    if(action==='heartbeat')return store.heartbeat(who,payload);
    if(action==='report')return store.receive(who,payload);
    if(action==='view')return store.view(who,payload);
    if(action==='origin:raw'||action==='origin:cancel'){
      grantFor(auth(who),payload.station,action==='origin:raw'?'raw':'executor');
      return local(action.slice(7),payload);
    }
    return store.action(who,action,payload);
  }
  const call=async(action,payload)=>{
    if(disabled)invalid();
    const result=await (config.hub?request(config,config.hub,action,payload):route(me,action,payload));
    if(disabled)invalid();
    return result;
  };
  const queue=clientQueue({initial:await readJson(file('outbox'),{items:[],lastSync:null}),persist:persist('outbox'),send:row=>call('report',row)});
  const close=config.listen?await listen(config,route):null;
  async function sync(){
    if(busy||disabled)return;
    busy=true;
    try{
      if(grant.role==='executor'){
        const snapshot=leases().snapshot();
        for(const station of grant.stations){
          const current=snapshot.jobs.filter(j=>j.stationId===station&&j.shared&&inProject(j)).sort((a,b)=>b.updatedAt-a.updatedAt);
          const job=current.find(x=>['running','protected','reconcile'].includes(x.status))||current[0];
          await call('heartbeat',{station,status:queueStatus(job?.status),pending:queue.state().pending,
            queued:current.filter(j=>['queued','reserved'].includes(j.status)).map(j=>j.taskId)});
        }
        await queue.sync();
      }else if(config.hub)await call('view',{});
      if(!disabled && grant.role==='executor')leases().setOnline?.(true,grant);
      online=true;lastSync=clock();
    }catch{
      online=false;
      if(!disabled && grant.role==='executor')leases().setOnline?.(false);
    }finally{busy=false;}
  }
  const timer=setInterval(sync,10000);timer.unref();
  void sync();
  return {
    stop(){disabled=true;clearInterval(timer);close?.();if(grant.role==='executor')leases().setOnline?.(false);},
    sync,call,
    integrations:()=>disabled?null:config.integrations,
    grant:()=>auth(me),
    async record(task){
      if(disabled||grant.role!=='executor'||!grant.stations.includes(stationOf(task))||task.source==='simulated'||
        !inProject(task.comparisonContext?.labScope))return;
      const counts=require('./rs232-task-outcomes.mjs').outcomeCounts(task);
      await queue.push({id:task.id,station:stationOf(task),owner:grant.owner,status:task.status==='success'?'completed':task.status==='cancelled'?'cancelled':'failed',
        version:require('./lab-dashboard.cjs').taskVersion(task),evidence:task.id,at:Date.parse(task.endedAt)||clock(),
        counts});
      void sync();
    },
    state:()=>({enabled:!disabled,online,lastSync,project:grant.project,organization:grant.organization,role:grant.role,pending:queue.state().pending})
  };
}
function stationOf(task){return task.comparisonContext?.stationId||task.manifest?.comparisonContext?.stationId||task.stationId;}

let instance,quick,configuring=false,failed=false;
function close(){quick?.close();quick=null;instance?.stop();instance=null;failed=false;}
function onResult(task){
  const current=quick?.active()?quick:instance;
  current?.record(task)?.catch(()=>{if(current===instance||current===quick)failed=true;});
}
const quickActions=new Set(['options','manage','join','resume','discover','issue','approve','reject','dispatch',
  'mobileOpen','mobileApprove','mobileClose','pauseOrder','resumeOrder',
  'room','roomFrame','roomFile',
  'pilotDispatch','retestOrder','cancelOrder','revokePeer','forgetPeer','reconnect','autoResume','setAutoRun']);
function getQuick(){
  if(quick)return quick;
  const {app,safeStorage}=require('electron');
  quick=require('./lab-quick.cjs').createQuick({
    root:path.join(app.getPath('userData'),'lab','pairing'),safeStorage,
    queue:()=>require('./station-leases.cjs').getStationLeases(),
    stations:()=>require('./test-stations.cjs').getStationStore().list(),
    scripts:options=>require('./task-center.cjs').listLabScripts(options),
    runReservation:(job,current)=>require('./task-center.cjs').runLabReservation(job,current),
    progress:id=>require('./task-center.cjs').getLabProgress(id)
  });
  return quick;
}
function labError(error,action) {
  if(error.message==='LAB_RESELECT')return tr('上次的文件已移动、变更或无法读取，请重新选择配置。');
  if(error.message==='LAB_CERT'||/CERT|TLS|SSL/.test(error.code||''))return tr('证书已失效或与密钥、地址不匹配，请向管理员核对。');
  if(['LAB_GRANT','LAB_DENIED','LAB_POLICY'].includes(error.message))return tr('当前证书未获授权，请核对项目、角色和工位范围。');
  if(error.code==='EADDRINUSE')return tr('管理端口已被占用，请先停止重复的管理服务。');
  if(error.code==='EADDRNOTAVAIL')return tr('监听地址不属于本机，请确认使用的是本机配置。');
  if(['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','ABORT_ERR'].includes(error.code))
    return tr('无法连接管理端，请确认已在同一局域网内且管理端已开启。');
  if(action==='enable'||action==='reuse')return tr('无法读取此配置，请使用管理员为本机提供的 JSON 文件。');
  return tr('管理服务未连接或当前角色无权操作，请检查信任配置。');
}

function register(ipcMain){
  const {app}=require('electron');
  const restoring=fs.access(path.join(app.getPath('userData'),'lab','pairing','startup.v1'))
    .then(()=>getQuick().restore()).catch(()=>{});
  ipcMain.handle('lab:control',async(event,action,payload={})=>{
    const owner=require('./app-context.cjs').getMainWindow();
    if(!owner||owner.isDestroyed()||event.sender!==owner.webContents||event.senderFrame!==owner.webContents.mainFrame||
      !(activeControls.has(action)||quickActions.has(action)))return {ok:false};
    const {dialog,safeStorage}=require('electron');
    const bookmark=createLabBookmark(app.getPath('userData'),safeStorage);
    const current=()=>!owner.isDestroyed()&&event.senderFrame===owner.webContents.mainFrame;
    let notice;
    try{
      await restoring;
      if(!current())invalid();
      if(quickActions.has(action)||quick?.active()){
        const revokeRoom=action==='room' && (payload?.kind==='stop'||payload?.kind==='share' && payload.enabled===false ||
          payload?.kind==='delegate' && payload.owner===null);
        if(instance||configuring&&action!=='roomFrame'&&!revokeRoom)invalid();
        const service=getQuick();
        if(['state','view'].includes(action))return {ok:true,...service.view(),failed};
        if(action==='roomFrame'){
          await service.act(action,payload);
          return {ok:current()&&service===quick};
        }
        if(!quickActions.has(action)&&action!=='disable')invalid();
        const exclusive=action!=='discover'&&action!=='options'&&!revokeRoom;
        if(exclusive)configuring=true;
        try{
          const result=await service.act(action,payload);
          if(!current()||service!==quick)invalid();
          if(action==='disable'||action==='manage'||action==='join'||action==='resume')failed=false;
          return {ok:true,enabled:false,...service.view(),...result,failed};
        }finally{if(exclusive)configuring=false;}
      }
      if(action==='disable'){if(configuring)invalid();close();}
      if(action==='forget'){
        if(configuring)invalid();
        await bookmark.forget();
      }
      if(action==='enable'||action==='reuse'){
        if(instance||configuring)invalid();
        configuring=true;
        try{
          let file,config;
          if(action==='reuse')config=await bookmark.load(readJson);
          else{
            const choice=await dialog.showOpenDialog(owner,{properties:['openFile'],filters:[{name:'JSON',extensions:['json']}]});
            if(choice.canceled||!current())return {ok:true,cancelled:true};
            file=choice.filePaths[0];
            config=await readJson(file);
          }
          const local=config.grants[checkSettings(config)];
          if(!current())return {ok:true,cancelled:true};
          const role={viewer:tr('查看者'),executor:tr('执行者'),maintainer:tr('维护者'),reviewer:tr('审核者')};
          const canRemember=file && !/^[\\/]{2}/.test(file) && bookmark.available();
          const confirm=await require('./app-message-dialog.cjs').ask({type:'warning',title:tr('局域网管理'),message:tr('仅本次启动启用，按配置交换工位心跳与测试摘要。'),
            detail:[local.organization+' · '+local.project+' · '+role[local.role],tr('工位')+'：'+local.stations.join('、'),
              config.listen,config.hub,...Object.values(config.sources||{})].filter(Boolean).join('\n'),
            checkboxLabel:canRemember?tr('记住文件位置，下次仍需确认连接'): '',
            buttons:[tr('取消'),tr('启用')],cancelId:0,defaultId:0});
          if(confirm.response!==1||!current())return {ok:true,cancelled:true};
          instance=await createLab({config,root:path.join(app.getPath('userData'),'lab'),
            leases:()=>require('./station-leases.cjs').getStationLeases(),readTask:id=>require('./task-center.cjs').readTaskRecord(id)});
          if(canRemember&&confirm.checkboxChecked){
            try {await bookmark.remember(file,config);}
            catch {notice=tr('已启用，但未能记住文件位置。');}
          }
        }finally{configuring=false;}
      }
      const active=instance;
      if(!active)return {ok:true,enabled:false,recent:await bookmark.has()};
      if(action==='sync')await active.sync();
      if(action==='export'){
        const row=await active.call('export',payload);
        const out=await dialog.showSaveDialog(owner,{defaultPath:'lab-report.json',filters:[{name:'JSON',extensions:['json']}]});
        if(!out.canceled&&active===instance&&out.filePath.endsWith('.json')){
          const verified=await active.call('export',payload);
          if(JSON.stringify(verified)!==JSON.stringify(row))invalid();
          await fs.writeFile(out.filePath,JSON.stringify(row,null,2),{flag:'wx',mode:0o600});
        }
      }
      let data;
      if(action==='view'){
        try {data=await active.call(action,payload);}
        catch (error) {
          if(active!==instance)invalid();
          return {ok:false,...active.state(),online:false,error:labError(error,action)};
        }
      }else if(['cancel','review','raw'].includes(action)) data=await active.call(action,payload);
      if(active!==instance)invalid();
      return {ok:true,...active.state(),failed,data,notice};
    }catch(error){
      const code=quickActions.has(action)&&/^LAB_[A-Z_]{1,32}$/.test(error.message)?error.message:undefined;
      return {ok:false,code,error:labError(error,action)};
    }
  });
}
module.exports={register,createLab,connect,serve,onResult,close,currentGrant:()=>quick?.current()||instance?.grant(),integrationSettings:()=>instance?.integrations()};
module.exports.knowledge=input=>quick?.knowledge(input);
