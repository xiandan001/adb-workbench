'use strict';
const path=require('node:path');
const {Worker}=require('node:worker_threads');
const {tr}=require('./localization.cjs');
const {createTraceService}=require('./performance-trace.cjs');
const {createTraceDevice}=require('./performance-trace-device.cjs');
const {extensions}=require('./performance-trace-import.cjs');

// Dedicated, short-lived worker uses the same performance worker entry point.
// A trace must not contend with the normal sampling event loop.
function parseInWorker(filename,bytes,options,signal) {
  if(signal?.aborted)return Promise.reject(Error('cancelled'));
  return new Promise((resolve,reject)=>{
    const worker=new Worker(filename,{resourceLimits:{maxOldGenerationSizeMb:192}});
    const cancel=()=>end();
    const timer=setTimeout(cancel,30000);
    let settled=false;
    async function end(result) {
      if(settled)return;
      settled=true;clearTimeout(timer);
      signal?.removeEventListener('abort',cancel);
      try {await worker.terminate();} catch(error) {reject(error);return;}
      if(result?.ok)resolve(result.summary);
      else reject(Error('unreadable_trace'));
    }
    signal?.addEventListener('abort',cancel,{once:true});
    worker.once('message',end);worker.once('error',cancel);worker.once('exit',cancel);
    try {worker.postMessage({id:'trace',action:'trace',bytes,options});}catch {cancel();}
  });
}
const safeCodes=new Set(['unsupported','permission','sources','storage','load','changed','consent','busy','waiting','missing',
  'import_invalid','import_failed','joint_failed',
  'disconnected','start_failed','unreadable_trace','invalid','interrupted','empty','no_events','remove_failed']);
function createTraceIpc({ctx,app,runAdb,resolveDeviceRef,workerPath}) {
  let service,latest,shutdown,parser,processor;
  const owner=event=>{
    const win=ctx.getMainWindow?.();
    return !shutdown&&win&&!win.isDestroyed()&&event.sender===win.webContents&&event.senderFrame===win.webContents.mainFrame;
  };
  function parse(bytes,options) {
    if(shutdown)return Promise.reject(Error('cancelled'));
    const controller=new AbortController();
    const result=require('./workbench-resources.cjs').schedule('report',
      signal=>parseInWorker(workerPath(),bytes,options,signal),{signal:controller.signal,key:'trace-parser',
        source:'trace',interruptible:true}).finally(()=>{parser=null;});
    parser={controller,result};
    return result;
  }
  function get() {
    if(shutdown)throw Error('cancelled');
    const userData=app.getPath('userData');
    return service ||= createTraceService({root:path.join(userData,'performance-monitor','deep-traces'),
      device:createTraceDevice({runAdb,resolveDeviceRef,userData}),parse});
  }
  async function handle(event,input={}) {
    try {
      if(!owner(event))return {ok:false,code:'invalid'};
      const trace=get();
      switch(input.action) {
        case 'query':case 'deep':case 'timeline':case 'cancelDeep':case 'deepState':
          processor??=require('./trace-processor.cjs').forApp(app);
          return await processor.handle(trace,input);
        case 'progress':return {ok:true,result:trace.progress()};
        case 'cancel':return {ok:true,result:trace.cancel(input.id)};
        case 'import': {
          if(Object.keys(input).some(key=>!['action','scene','dropToken'].includes(key)))return {ok:false,code:'invalid'};
          const result=await trace.importTrace(input.scene,async()=>{
            if(input.dropToken)return require('./workbench-drop.cjs').consumeDrop(event,input.dropToken,'trace');
            const choice=await require('electron').dialog.showOpenDialog(ctx.getMainWindow(),{
              title:tr('导入 Perfetto'),properties:['openFile'],filters:[{name:'Perfetto',extensions}]
            }).catch(()=>{throw Object.assign(Error('import_failed'),{code:'import_failed'});});
            return !choice.canceled&&choice.filePaths?.length===1?choice.filePaths[0]:null;
          },()=>owner(event));
          return owner(event)?{ok:true,result}:{ok:false,code:'changed'};
        }
        case 'check': {
          const result=await trace.check(input);
          if(!owner(event))return {ok:false,code:'changed'};
          latest={token:result.token,deviceId:input.deviceId,seconds:result.seconds,scene:input.scene,
            target:result.packageName,stacks:input.options?.stacks,heap:input.options?.heap,joint:input.options?.joint,
            trigger:input.options?.trigger,rolling:input.options?.rolling};
          return {ok:true,result};
        }
        case 'retestPlan': {
          if(!input.binding)return {ok:false,code:'invalid'};
          await trace.retest(input);
          return {ok:owner(event)};
        }
        case 'retest':
        case 'start': {
          const request=input.action==='retest'?await trace.retest(input):latest;
          if(!owner(event)||!request?.token||input.action==='start'&&request.token!==input.token)return {ok:false,code:'changed'};
          latest=null;
          const boot=request.scene==='boot';
          const answer=await require('./app-message-dialog.cjs').ask({type:'question',title:tr('确认深度追踪'),
            message:tr('在设备 {0} 上采集 {1} 秒 Perfetto 跟踪？',{0:request.deviceId,1:request.seconds}),
            detail:boot?tr('将为下一次开机写入专用追踪配置。请手动重启原设备，再回来取回记录。应用不会自动重启或提权。'):
              [request.target,request.stacks&&tr('调用栈采样'),request.heap&&tr('原生堆采样'),
                request.joint&&tr('同时录制屏幕、设备日志和性能数据，追踪结束时一并停止。'),
                request.trigger&&tr('监听整机日志，首次出现崩溃、ANR 或连续跳过至少 30 帧时，再采集最多 2 秒后保存。'),
                request.rolling&&tr('滚动缓冲仅保留最近的 12 MiB 数据，停止或超时后取回。'),
                tr('可能增加设备负载，跟踪可能包含进程名和敏感信息。仅保存在本机，不上传。')].filter(Boolean).join(' · '),
            buttons:[tr('取消'),boot?tr('允许配置下次开机追踪'):tr('开始追踪')],defaultId:0,cancelId:0,noLink:true});
          if(answer.response!==1||!owner(event))return {ok:false,code:'consent'};
          return {ok:true,result:await trace.start({token:request.token,accepted:true,bootApproved:boot})};
        }
        case 'stop':return {ok:true,result:await trace.poll(input.id,true)};
        case 'recover': {
          if(trace.state()?.status!=='waiting-reboot')return {ok:false,code:'changed'};
          return {ok:true,result:await trace.poll(input.id)};
        }
        case 'state':return {ok:true,result:trace.state()};
        case 'list':return {ok:true,result:await trace.list()};
        case 'detail':return {ok:true,result:await trace.detail(input)};
        case 'anomalies':return {ok:true,result:await trace.anomalies(input)};
        case 'upgrade':return {ok:true,result:await trace.upgrade(input.id)};
        case 'reparse':return {ok:true,result:await trace.reparse(input.id)};
        case 'remove': {
          const result=await trace.remove(input.id,async (hasFile,imported)=>{
            if(!owner(event))return false;
            const answer=await require('./app-message-dialog.cjs').ask({
              type:'warning',title:tr('清除记录'),message:tr('清除此条追踪记录？'),
              detail:!hasFile?tr('本机未找到原始跟踪文件，仅清除此条报告。'):
                imported?tr('仅将本机报告及导入副本移到回收站，不影响原文件。'):
                  tr('将本机报告及对应的原始跟踪文件移到回收站，不影响其他记录和设备上的文件。'),
              buttons:[tr('取消'),tr('移到回收站')],defaultId:0,cancelId:0,noLink:true
            });
            return answer.response===1&&owner(event);
          },file=>require('electron').shell.trashItem(file));
          return {ok:true,result};
        }
        case 'reveal': {
          const file=await trace.reveal(input.id);
          if(file?.cancelled)return {ok:true,result:file};
          if(!owner(event))return {ok:false,code:'changed'};
          require('electron').shell.showItemInFolder(file);
          return {ok:true};
        }
        default:return {ok:false,code:'invalid'};
      }
    } catch(error){return {ok:false,code:safeCodes.has(error.code)?error.code:'unavailable'};}
  }
  function cleanup() {
    if(shutdown)return shutdown;
    latest=null;
    parser?.controller.abort();
    shutdown=Promise.all([service?.cleanup(),processor?.close(),parser?.result.catch(()=>{})]);
    return shutdown;
  }
  return {handle,aiContext:(reference,options)=>get().aiContext(reference,options),summary:id=>get().summary(id),list:()=>get().list(),cleanup};
}
module.exports={createTraceIpc,parseInWorker};
