'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {Worker}=require('node:worker_threads');
const {randomUUID}=require('node:crypto');
const {getLocale,tr}=require('./localization.cjs');
const {createQualityPolicy}=require('./quality-trends.cjs');
const invalid=()=>Error(tr('趋势数据不可用，请核对历史记录后重试。'));
const validDate=value=>!value || /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
function criteria(args) {
  const {taskId,axis,command='',model='',from='',to=''}=args;
  if (![taskId,axis,command,model,from,to].every(v=>typeof v==='string' && v.length<=128) ||
      !/^task-\d+-[a-f\d]{1,32}$/i.test(taskId) || !['firmware','station','date'].includes(axis) ||
      !validDate(from) || !validDate(to) || from && to && from>to) throw invalid();
  return {taskId,axis,command,model:model.trim(),from,to};
}

function runWorker(data) {
  return require('./workbench-resources.cjs').schedule('report',signal=>readWorker(data,signal),
    {source:'quality',interruptible:true,allowCancel:true});
}
function readWorker(data,signal) {
  const file=path.join(__dirname,'quality-trends-worker.cjs');
  const unpacked=file.replace(path.sep+'app.asar'+path.sep,path.sep+'app.asar.unpacked'+path.sep);
  return new Promise((resolve,reject)=>{
    const worker=new Worker(fs.existsSync(unpacked)?unpacked:file,{workerData:data});
    const stop=()=>{void worker.terminate();};
    signal.addEventListener('abort',stop,{once:true});
    worker.once('exit',()=>signal.removeEventListener('abort',stop));
    worker.once('error',()=>reject(invalid()));
    worker.once('exit',()=>reject(invalid()));
    worker.once('message',value=>value ? resolve(value) : reject(invalid()));
  });
}

function createQualityService({directory,root,saveDialog,runProductTrial}) {
  const policy=createQualityPolicy(directory);
  const bisect=require('./firmware-bisect.cjs').createBisectStore(directory);
  let busy=false,last=null;
  const portfolio=require('./quality-product-service.cjs').productService({directory,run:runProductTrial,
    read:async taskId=>runWorker({directory,root,query:{taskId,scope:'product'},rules:await policy.read(),locale:getLocale()})});
  return {
    async portfolio(args,owner){
      if(busy)throw invalid();
      busy=true;
      try{return await portfolio(args,owner);}finally{busy=false;}
    },
    async report(args,owner) {
      if (busy) throw invalid();
      const query=criteria(args);
      const frame=owner.mainFrame;
      busy=true;
      try {
        const rules=await policy.read();
        const {report,trials}=await runWorker({directory,root,query,rules,locale:getLocale()});
        if (owner.mainFrame!==frame || owner.isDestroyed()) throw invalid();
        const reportRef=randomUUID();
        last={reportRef,report,owner,frame,trials};
        return {report,reportRef,canBisect:trials.length>0};
      } finally {busy=false;}
    },
    async save(args) {return {rules:await policy.save(args)};},
    async bisect(args,owner) {
      const entry=last;
      if (busy || !entry?.trials.length || entry.owner!==owner || entry.frame!==owner.mainFrame || entry.reportRef!==args.reportRef) throw invalid();
      busy=true;
      try {
        if ((await policy.read()).revision!==entry.report.rules.revision) throw invalid();
        return {state:await bisect.apply(args,entry.trials)};
      } finally {busy=false;}
    },
    async exportReport({reportRef},owner) {
      const entry=last;
      if(busy || !entry || entry.reportRef!==reportRef || entry.owner!==owner || entry.frame!==owner.mainFrame) throw invalid();
      busy=true;
      try {
        const choice=await saveDialog();
        if(choice.canceled || !choice.filePath) return {cancelled:true};
        if(owner.isDestroyed() || entry.frame!==owner.mainFrame) throw invalid();
        await require('./task-stress-export.cjs').exportQuality(entry.report,choice.filePath);
        return {path:choice.filePath};
      } finally {busy=false;}
    }
  };
}

module.exports={createQualityService};
