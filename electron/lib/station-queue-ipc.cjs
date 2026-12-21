'use strict';
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { tr } = require('./localization.cjs');
const { binding } = require('./station-leases.cjs');

function registerStationQueue(ipc, { queue, mainWindow, taskCenter, appRoot, isDev, ask }) {
  const page = pathToFileURL(resolve(appRoot,'dist/index.html')).href;
  const fail = () => ({ok:false,error:tr('预约未就绪或绑定已变化，请在工位队列中核对。')});
  function trusted(contents,frame) {
    try {
      const owner=mainWindow(), url=new URL(frame.url);
      url.hash='';
      return owner && !owner.isDestroyed() && owner.webContents===contents && !contents.isDestroyed() &&
        frame===contents.mainFrame && (url.href===page || isDev && url.href==='http://localhost:5173/');
    } catch { return false; }
  }
  function publicState({revision,jobs,online,dispatching}) {
    return {ok:true,revision,online,dispatching,detachedCount:jobs.filter(queue.detached).length,jobs:jobs.filter(queue.canAccess).map(row=>({
      taskId:row.taskId,stationId:row.stationId,stationRevision:row.stationRevision,scriptId:row.scriptId,
      status:row.status,owner:row.owner,reason:row.reason,priority:row.priority,kind:row.kind,
      scheduledAt:row.scheduledAt,position:row.position,blockedBy:row.blockedBy,updatedAt:row.updatedAt,
      project:row.project,allowOffline:row.allowOffline,expiresAt:row.expiresAt,
    }))};
  }
  let timer;
  function schedule(state) {
    clearTimeout(timer);
    const now = Date.now();
    let deadline = Infinity;
    for (const row of state.jobs) {
      if (['running','reserved'].includes(row.status)) deadline=Math.min(deadline,row.expiresAt);
      if (row.status==='queued' && state.dispatching && row.scheduledAt>now) deadline=Math.min(deadline,row.scheduledAt);
    }
    if (Number.isFinite(deadline)) {
      timer=setTimeout(()=>{queue.tick();schedule(queue.snapshot());},Math.min(2**31-1,Math.max(25,deadline-now)));
      timer.unref?.();
    }
  }
  schedule(queue.snapshot());
  const off=queue.subscribe(state=>{
    schedule(state);
    const contents=mainWindow()?.webContents;
    if (contents && trusted(contents,contents.mainFrame)) contents.send('station-queue:changed',publicState(state));
  });
  const handle=(key,operation)=>ipc.handle('station-queue:'+key,async(event,data={})=>{
    const active=()=>trusted(event.sender,event.senderFrame);
    if (!active() || !data || typeof data!=='object') return fail();
    try {
      const result=await operation(data,active);
      if (!active()) return fail();
      if (result?.code==='STILL_RUNNING') return {ok:false,error:tr('原任务尚未结束，请稍后重新核对。')};
      if (!result?.ok) return fail();
      return publicState(queue.snapshot());
    } catch { return fail(); }
  });
  handle('read',()=>queue.tick());
  handle('cancel',({taskId})=>queue.cancel(taskId));
  handle('dispatch',({enabled})=>typeof enabled==='boolean' && queue.setDispatching(enabled));
  handle('reserve',async (data,active)=>{
    if (![0,1,2].includes(data.priority) || !Number.isSafeInteger(data.scheduledAt) || data.scheduledAt<0 ||
      typeof data.allowOffline!=='boolean' || data.allowOffline && data.exclusive!==true) return null;
    const plan=await taskCenter.inspectQueueDraft(data,true);
    if (!plan || !active()) return null;
    return queue.enqueue({...plan,owner:data.owner,priority:data.priority,reason:data.reason,scheduledAt:data.scheduledAt || Date.now(),
      allowOffline:data.allowOffline,exclusive:data.exclusive===true});
  });
  handle('approve',async ({taskId},active)=>{
    const epoch=queue.authorityEpoch();
    const row=queue.snapshot().jobs.find(item=>item.taskId===taskId && item.status==='pending-approval');
    if (!queue.canAccess(row)) return null;
    const plan=await taskCenter.inspectQueueDraft({stationId:row.stationId,revision:row.stationRevision,scriptId:row.scriptId});
    if (!plan || row.binding!==binding(plan) || !active() || epoch!==queue.authorityEpoch()) return null;
    return queue.approve(taskId);
  });
  handle('reconcile',async ({taskId,detached,revision},active)=>{
    const epoch=queue.authorityEpoch();
    if (detached===true) {
      const state=queue.snapshot();
      if(taskId!==undefined || state.revision!==revision)return null;
      const rows=state.jobs.filter(queue.detached);
      if(!rows.length)return null;
      if(rows.some(job=>taskCenter.isQueueTaskRunning(job.taskId)))return {code:'STILL_RUNNING'};
      const answer=await ask({type:'warning',title:tr('核对遗留占用'),
        message:tr('仅在确认先前的 {0} 项任务均已结束，且本机资源可安全复用时释放。',{0:rows.length}),
        detail:tr('仅释放本机预约，不修改测试结果、不重新运行任务，也不解除刷机保护。'),
        buttons:[tr('取消'),tr('确认已结束并释放')],defaultId:0,cancelId:0});
      if(!active()||answer.response!==1)return null;
      return queue.releaseDetached(revision,epoch,id=>taskCenter.isQueueTaskRunning(id));
    }
    const row=queue.snapshot().jobs.find(item=>item.taskId===taskId && item.status==='reconcile');
    if (!queue.canAccess(row) || taskCenter.isQueueTaskRunning(taskId)) return null;
    const record=taskCenter.readTaskRecord(taskId);
    const status=record?.status==='success'?'completed':record?.status==='cancelled'?'cancelled':'failed';
    const answer=await ask({ type:'warning',title:tr('核对工位资源'),
      message:tr('请确认原操作已结束、设备已核对且资源可安全释放。此操作不会重新执行任务。'),
      detail:[row.owner,row.reason,row.taskId].join('\n'),buttons:[tr('取消'),tr('确认已核对')],defaultId:0,cancelId:0 });
    if (!active() || answer.response!==1 || taskCenter.isQueueTaskRunning(taskId) || epoch!==queue.authorityEpoch()) return null;
    return queue.reconcile(taskId,row.fence,status);
  });
  return ()=>{clearTimeout(timer);off();};
}

module.exports={registerStationQueue};
