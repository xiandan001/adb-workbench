'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { sanitize } = require('./ai-workspace-evidence.cjs');
const { redactText } = require('./feedback-policy.cjs');

function trusted(win, page, dev) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isLoadingMainFrame?.()) return false;
  const url = win.webContents.mainFrame?.url?.split('#')[0];
  return url === pathToFileURL(path.join(__dirname, '../../dist', page)).href ||
    dev && url === 'http://localhost:5173/' + (page === 'index.html' ? '' : page);
}
const clean = s => redactText(sanitize(s));
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const bounds = {deviceId:160,packageName:200,sourceLabel:200,sessionId:40,question:500,answer:6000,notes:1500,time:80,text:65536};
function readScope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.partial !== 'boolean' ||
      !Array.isArray(value.links) || value.links.length>12 ||
      Object.keys(value).some(key=>!Object.hasOwn(bounds,key)&&!['partial','links','anchor'].includes(key))) return null;
  const scope={partial:value.partial,links:[]};
  for (const [key,limit] of Object.entries(bounds)) {
    const s=value[key];
    if (typeof s!=='string' || s.length>limit || /[\0\u0001-\u0008]/.test(s)) return null;
    scope[key]=['packageName','deviceId','sessionId'].includes(key)?s:clean(s).slice(0,limit);
  }
  if (!scope.text.trim() || /[\p{C}\s]/u.test(scope.deviceId) ||
      scope.packageName && !/^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/.test(scope.packageName)) return null;
  for (const row of value.links) {
    if (!['reproduction','trace','artifact','task'].includes(row?.kind) ||
        typeof row.id!=='string'||!/^[\w:.-]{1,200}$/.test(row.id)||typeof row.title!=='string'||row.title.length>180) continue;
    scope.links.push({kind:row.kind,id:row.id,title:clean(row.title)});
  }
  return scope;
}

async function verifiedMatches(store, scope) {
  const items=await store.matchCases({question:scope.question, summary:scope.text.slice(0,1500),
    packageName:scope.packageName, verifiedOnly:true},3);
  return items.filter(item=>item.status==='verified' && (item.packageMatch || item.matchTerms?.length))
    .slice(0,3).map(({id,revision,name,version,packageMatch,matchTerms})=>({
      id,revision,name:clean(name),version:clean(version||''),packageMatch,matchTerms:matchTerms.map(clean)
    }));
}

function createLogBridge({ctx,casebook,locate}) {
  return async (event, input) => {
    const source = ctx.getLogAnalyzerWindow(), main = ctx.getMainWindow();
    const allowed=()=>trusted(source,'log-analyzer.html',ctx.isDev)&&source.webContents===event?.sender&&
      source.webContents.mainFrame===event.senderFrame&&trusted(main,'index.html',ctx.isDev);
    try {
      if (!allowed() || !['issue','retest','matches','compare','case','source'].includes(input?.action)) return {ok:false};
      const scope=readScope(input.scope);
      if (!scope) return {ok:false};
      let sourceText;
      if (input.action==='source') {
        const {file,line,className=''}=input.frame||{};
        if(typeof file!=='string'||!/^[\p{L}\d_$][\p{L}\d_.$-]{0,139}\.(?:kt|kts|java|cc|cpp|c|hpp|h|rs|ts|tsx|js|ets|dart)$/iu.test(file)||
          !Number.isSafeInteger(line)||line<1||line>99999999||
          typeof className!=='string'||className.length>256||className&&!/^[\w$]+(?:\.[\w$]+)*$/.test(className)) return {ok:false};
        sourceText=className?'at '+className+'.frame('+file+':'+line+')':file+':'+line;
      } else if (input.reference || !['issue','retest'].includes(input.action)) {
        const items=await verifiedMatches(casebook,scope);
        if (!allowed()) return {ok:false};
        if (input.action==='matches') return {ok:true,items};
        const selected=items.find(item=>item.id===input.reference?.id && item.revision===input.reference?.revision);
        if (!selected || !uuid.test(selected.id)) return {ok:false};
        const previous=await casebook.summary(selected.id);
        const review=previous.review;
        if (!allowed() || review?.status!=='verified' || !review.verification?.trim()) return {ok:false};
        if (input.action==='compare') return {ok:true,current:scope.text.slice(0,900),question:clean(previous.question),
          review:{rootCause:clean(review.rootCause),solution:clean(review.solution),verification:clean(review.verification)}};
        scope.verification=clean(review.verification);
        scope.links.push({kind:'casebook',id:selected.id,title:selected.name});
        if (input.action==='case') {
          scope.casebookId=selected.id;
        }
      }
      if (input.action==='issue' && locate && uuid.test(scope.sessionId) && input.scope.anchor) {
        const {id,raw}=input.scope.anchor;
        if((Number.isSafeInteger(id)||typeof id==='string'&&id.length<=512)&&typeof raw==='string'&&raw.length<=8192){
          // Only keep a real position. A deleted or filtered-out row still leaves
          // the redacted issue text but no misleading link to another record.
          const line=await locate(scope.sessionId,{anchor:{id,raw},deviceId:scope.deviceId}).catch(()=>null);
          if(!allowed())return {ok:false};
          if(Number.isSafeInteger(line)&&line>0&&line<=50000){
            scope.links.push({kind:'saved-log',id:scope.sessionId,line,title:(scope.sourceLabel||scope.sessionId)+' · L'+line});
          }
        }
      }
      main.webContents.send('logBridge:open',sourceText?{action:'source',text:sourceText}:{action:input.action,scope});
      if (main.isMinimized()) main.restore();
      main.show();
      main.focus();
      return {ok:true};
    } catch { return {ok:false}; }
  };
}
function register(ipcMain) {
  const {createWorkerReportStore}=require('./ai-workspace-processor.cjs');
  const casebook=createWorkerReportStore({casebook:true,
    directory:path.join(require('electron').app.getPath('userData'),'ai-workspace-casebook')});
  const directory=path.join(require('electron').app.getPath('userData'),'log-analysis-sessions');
  const locate=(id,search)=>require('./workbench-resources.cjs').schedule('interactive',
    signal=>require('./log-sessions.cjs').createSessionStore(directory,{signal}).read(id,false,search),
    {source:'search',interruptible:true});
  ipcMain.handle('logBridge:request',createLogBridge({ctx:require('./app-context.cjs'),casebook,locate}));
}
module.exports={register,createLogBridge};
