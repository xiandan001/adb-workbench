const fs=require('node:fs/promises');
const path=require('node:path');
const https=require('node:https');
const {tr}=require('./localization.cjs');
const {atomicWriteAsync}=require('./ai-workspace-store-async.cjs');
const {connectors,report,linkStatus,junit}=require('./engineering-connectors.cjs');
const {grantFor}=require('./lab-dashboard.cjs');
const lab=require('./lab-network.cjs');
const reject=()=>{throw Error('LINK_INVALID');};
const format=/^[\w.-]{1,100}$/;
const string=id=>typeof id==='string'&&format.test(id)?id:reject();

// Each switch is independent. Only the locally reviewed endpoint may receive requests.
function request(provider,operation,args,body){
  const config=lab.integrationSettings()?.[provider];
  if(config?.enabled!==true||!config[operation])reject();
  const url=new URL(config[operation].replace(/\{(\w+)\}/g,(_,key)=>encodeURIComponent(string(args[key]))));
  if(url.protocol!=='https:'||url.username||url.password)reject();
  return new Promise((resolve,fail)=>{
    const req=https.request(url,{signal:AbortSignal.timeout(10000),method:body?'POST':'GET',agent:false,
      headers:{Accept:'application/json','Content-Type':'application/json',...(config.token?{Authorization:'Bearer '+config.token}:{})}},async res=>{
      try{
        if(res.statusCode<200||res.statusCode>=300){res.resume();return fail(Error('LINK_OFFLINE'));}
        const data=[];let bytes=0;
        for await(const part of res){bytes+=part.length;if(bytes>1024**2)reject();data.push(part);}
        resolve(JSON.parse(Buffer.concat(data).toString('utf8').replace(/^\)\]\}'\r?\n/,'')));
      }catch{fail(Error('LINK_RESPONSE'));}
    });
    req.on('error',fail);
    req.end(body?JSON.stringify(body):undefined);
  });
}

async function reportData(id,ref){
  const source=require('./task-center.cjs').readTaskRecord(string(id));
  if(!source||source.id!==id||!['success','failed','cancelled'].includes(source.status))reject();
  const checkpoint=require('./task-stress-checkpoint.cjs');
  const location=path.join(require('electron').app.getPath('userData'),checkpoint.ROOT);
  const rows=[];
  if(source.mode==='stress')for await(const row of checkpoint.readRows(location,source))rows.push(row);
  if(!rows.length){
    source.deviceRuns.forEach((run,targetIndex)=>{
      const collection=run.stressRounds?.length?run.stressRounds:[{index:1,steps:run.steps}];
      for(const row of collection)rows.push({...row,targetIndex,transactions:row.transactions||source.protocolReview?.transactions
        ?.filter(tx=>tx.round===row.index&&tx.targetIndex===targetIndex)});
    });
  }
  return report(source,rows,ref);
}

async function openService(){
  const dir=path.join(require('electron').app.getPath('userData'),'engineering-links');
  await fs.mkdir(dir,{recursive:true});
  const file=path.join(dir,'links.json');
  let initial;
  try{
    initial=JSON.parse(await fs.readFile(file,'utf8'));
    if(initial.schemaVersion!==1||!Array.isArray(initial.jobs)||!Array.isArray(initial.links))reject();
  }catch(e){if(e.code!=='ENOENT')throw e;}
  return connectors({initial,persist:state=>atomicWriteAsync(file,JSON.stringify({...state,schemaVersion:1})),
    find:async(project,fingerprint)=>{
      const reply=await request('ones','lookup',{project,fingerprint});
      if(reply.project!==project||reply.fingerprint!==fingerprint||reply.issue!==null&&!format.test(reply.issue))reject();
      return reply.issue;
    },
    submit:async draft=>string((await request('ones','create',{project:draft.project},draft)).issue),
    queue:input=>require('./station-leases.cjs').getStationLeases().queueDraft(input),
    authorized:rule=>{
      const g=grantFor(lab.currentGrant(),rule.stationId,'executor');
      return g.project===rule.project && g.organization===rule.organization && g.owner===rule.approvedBy &&
        lab.integrationSettings()?.rule===rule;
    }});
}
async function mapped(config){
  const rule=config?.rule;
  if(!rule?.enabled||!rule.approvedBy||rule.project!==lab.currentGrant()?.project||
    rule.organization!==lab.currentGrant()?.organization||rule.approvedBy!==lab.currentGrant()?.owner)reject();
  grantFor(lab.currentGrant(),rule.stationId,'executor');
  const rev=await request('gerrit','revision',rule);
  if(config!==lab.integrationSettings())reject();
  const job=await request('jenkins','build',rule);
  if(config!==lab.integrationSettings()||job.result!=='SUCCESS'||job.project!==rule.project||rev.project!==rule.project||
    rev.current_revision!==job.revision||String(job.number)!==rule.build)reject();
  return {project:rev.project,revision:job.revision,build:String(job.number),sha256:job.sha256};
}
function register(ipcMain){
  let loading;
  ipcMain.handle('engineering:action',async(event,action,input)=>{
    const owner=require('./app-context.cjs').getMainWindow();
    const current=()=>owner&&!owner.isDestroyed()&&owner.webContents===event.sender&&event.senderFrame===owner.webContents.mainFrame;
    if(!current())return {ok:false};
    try{
      const {dialog}=require('electron');
      const svc=await (loading ||= openService().catch(err=>{loading=null;throw err;}));
      const config=lab.integrationSettings();
      const project=string(input.project);
      const ref={project,build:input.build||'',revision:input.revision||'',sha256:input.sha256||''};
      if(action==='links')return {ok:true,links:svc.links(project).slice(-100),configured:config?.rule?.project===project};
      if(action==='build'){
        if(config?.rule?.project!==project)reject();
        const event=await mapped(config);
        return {ok:true,event,ticket:await svc.ingest(event,config.rule)};
      }
      const data=await reportData(input.runId,ref);
      if(!current()||data.labScope&&data.labScope.project!==project)reject();
      if(action==='json'||action==='junit'){
        const ext=action==='json'?'json':'xml';
        const out=await dialog.showSaveDialog(owner,{defaultPath:data.runId+'.'+ext,filters:[{name:ext,extensions:[ext]}]});
        if(out.canceled)return {ok:true,cancelled:true};
        if(!out.filePath?.endsWith('.'+ext)||!current())reject();
        await fs.writeFile(out.filePath,action==='json'?JSON.stringify(data,null,2):junit(data),{flag:'wx',mode:0o600});
        return {ok:true,counts:data.totals};
      }
      const index=data.cases.findIndex(c=>c.status==='fail'&&(!input.round||c.round===Number(input.round))&&(!input.stepId||c.stepId===input.stepId));
      if(action==='draft')return {ok:true,draft:svc.draft(data,index)};

      if(action==='confirm'){
        const assertScope=()=>{
          const g=grantFor(lab.currentGrant(),data.stationId,'executor');
          if(!current()||config!==lab.integrationSettings()||g.project!==project||data.labScope?.project!==g.project||
            data.labScope?.organization!==g.organization||config?.ones?.enabled!==true)reject();
        };
        assertScope();
        if(!input.draft||
          input.draft.runId!==data.runId||input.draft.project!==project||input.draft.evidence!==data.cases[index]?.evidence)reject();
        const answer=await require('./app-message-dialog.cjs').ask({type:'question',title:tr('确认提交缺陷草稿'),message:input.draft.title||tr('确认提交缺陷草稿'),
          detail:JSON.stringify(input.draft,null,2),buttons:[tr('取消'),tr('确认提交')],defaultId:0,cancelId:0});
        if(answer.response!==1||!current()||config!==lab.integrationSettings())return {ok:true,cancelled:true};
        return {ok:true,linked:await svc.confirm(input.draft,assertScope)};
      }
      if(action==='link'){
        const issue=string(input.issue);
        const parent=svc.links(project).find(link=>link.issue===issue&&link.runId!==data.runId);
        const before=parent&&await reportData(parent.runId,ref);
        const original=before?.cases.findIndex(c=>c.evidence===parent.evidence)??-1;
        const status=before?linkStatus(before,data,Math.max(0,original)):'new';
        const link=await svc.associate({project,issue,runId:data.runId,conditions:data.conditions,parent:parent?.runId,
          status,evidence:data.cases[Math.max(0,index)]?.evidence});
        return {ok:true,linked:link};
      }
      reject();
    }catch(error){return {ok:false,error:error.message==='LINK_PENDING'?tr('提交结果未确认，请先核查远端问题。'):tr('请检查关联信息、工位权限或连接器配置。')};}
  });
}
module.exports={register,reportData};
