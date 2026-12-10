const test = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const {registerTaskResultEvidence} = require('../electron/lib/task-result-evidence-ipc.cjs');
test('desktop evidence and draft loading are read-only and bound to the main-window document', () => {
  const id='task-1-a', frame={url:pathToFileURL(resolve('dist/index.html')).href}, sender={mainFrame:frame};
  const event={sender,senderFrame:frame}, handles=new Map(), loads=[];
  const run={id,mode:'stress',status:'failed',isCurrent:()=>true,summary:{},targets:[],transactions:[],failures:[]};
  registerTaskResultEvidence({handle:(k,fn)=>handles.set(k,fn)},{appRoot:resolve('.'),getOwner:()=>({isDestroyed:()=>false,webContents:sender}),
    readDraft:()=>({draftRef:'d',script:{name:'local draft'}}),loadRun:i=>{loads.push(i);return i===id?run:null;}});
  const read=handles.get('task-center:result-evidence'), draft=handles.get('task-center:prepared-draft');
  assert.equal(read(event,{taskId:id}).ok,true); assert.deepEqual(loads,[id]);
  assert.equal(read(event,{taskId:id,path:'/tmp/other'}).ok,false);assert.equal(read(event,{taskId:id,ref:'../other'}).ok,false);
  assert.equal(read(event,{action:'grant',taskId:id}).ok,false);assert.equal(read({...event,senderFrame:{...frame}},{taskId:id}).ok,false);
  assert.deepEqual(loads,[id]);assert.equal(draft(event).script.name,'local draft');frame.url='https://untrusted.invalid';assert.equal(draft(event).ok,false);
});
