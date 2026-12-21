import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { parse } from '@babel/parser';
import { mergeSshSnapshot, createSshDisplayReceiver, createSshSnapshotFeed, orderedTerminals, moveTerminal, terminalShortcut, workspacePanes, splitPosition } from '../src/shared/sshWorkspaceView.js';
import { emptySshView, sshWorkspaceReducer, normalizeSshLayout, DEFAULT_SSH_LAYOUT } from '../src/shared/sshWorkspace.js';
import { sshIdentity } from '../src/shared/deskRecovery.js';

test('SSH recovery targets the matching file and session, revealing the editor without a remote write',()=>{
  const source=readFileSync(new URL('../src/components/ssh/SshWorkspace.jsx',import.meta.url),'utf8');
  const component=parse(source,{sourceType:'module',plugins:['jsx']}).program.body.find(n=>n.type==='FunctionDeclaration'&&n.id.name==='SshWorkspace');
  const hook=component.body.body.find(n=>n.expression?.callee?.name==='useEffect'&&source.slice(n.start,n.end).includes('desk:restore-ssh'));
  const handler=hook.expression.arguments[0];
  const sessions=['A','B'].map(id=>({id,name:id,host:id,username:'qa',profileId:id,port:22,status:'connected'}));
  const action=(sessionId,type,extra={})=>({type,sessionId,...extra});
  let view=emptySshView();
  for(const {id} of sessions){
    for(const path of ['/first','/other'])view=sshWorkspaceReducer(view,action(id,'open-document',{document:{sessionId:id,documentId:id+path,path,kind:'text',text:'base'}}));
  }
  view=sshWorkspaceReducer(view,action('A','toggle-editor'));
  view=sshWorkspaceReducer(view,action('B','select-session'));
  const viewRef={current:view},targetRevision={current:1};
  let restore,focus='A',overlay='B';
  const mount=runInNewContext('('+source.slice(handler.start,handler.end)+')',{
    sessions,viewRef,sshIdentity,targetRevision,
    window:{addEventListener:(_,fn)=>{restore=fn;}},
    onAction:a=>viewRef.current=sshWorkspaceReducer(viewRef.current,a),
    setFocusId:id=>{focus=id;},dismissFiles:()=>{overlay='';}
  });
  mount();
  const detail={identity:sshIdentity(sessions[0]),path:'/first',text:'local only'};
  const fire=payload=>{let consumed=false;restore({detail:payload,preventDefault:()=>{consumed=true;}});return consumed;};
  sessions[1].host='A';sessions[1].profileId='A';
  assert.equal(fire(detail),false);
  assert.equal(detail.choices.length,2);
  assert.equal(viewRef.current,view);
  assert(fire({...detail,sessionId:'A'}));
  const result=viewRef.current;
  assert.equal(result.selectedSessionId,'A');assert.equal(result.sessions.A.activeDocumentId,'A/first');
  assert.equal(result.sessions.A.documents[0].draft,'local only');assert.equal(result.sessions.A.documents[0].dirty,true);
  assert.equal(result.sessions.B,view.sessions.B);
  assert.equal(focus,'');assert.equal(overlay,'');
  assert.equal(workspacePanes(result.sessions.A,!!focus,false).editor,true);
  assert.equal(fire({...detail,sessionId:'A',text:'do not overwrite'}),false);
  assert.equal(result,viewRef.current);
  for(const flag of ['saving','readOnly','remoteMissing']){
    const doc={...view.sessions.A.documents[0],[flag]:true};
    const held={...view,sessions:{A:{...view.sessions.A,documents:[doc]}}};
    assert.equal(sshWorkspaceReducer(held,action('A','restore-draft',{path:'/first',documentId:doc.documentId,text:'skip'})),held);
  }
});

const terminal = id => ({ id, title:id, status:'ready', shellIntegration:{ status:'ready', phase:'prompt' } });
const sample = () => ({ revision:1, profiles:[{id:'profile'}], transfers:[], fileRevisions:{}, historyRevisions:{},
  sessions:['A','B','C'].map(id=>({id,host:id,terminals:[terminal(id+'1'),terminal(id+'2')]})) });

test('cancelling saved-host deletion preserves the profile and current search; only confirmed removal clears the selection',async()=>{
  const source=readFileSync(new URL('../src/components/ssh/SshWorkspace.jsx',import.meta.url),'utf8');
  const component=parse(source,{sourceType:'module',plugins:['jsx']}).program.body.find(node=>node.type==='FunctionDeclaration' && node.id.name==='SshWorkspace');
  const handler=component.body.body.flatMap(node=>node.declarations||[]).find(node=>node.id.name==='deleteProfile').init;
  const actions=[];
  let cancelled=true;
  const remove=runInNewContext('('+source.slice(handler.start,handler.end)+')',{
    window:{electronAPI:{sshDeleteProfile:async ({profileId})=>{actions.push(profileId);return {success:true,cancelled};}}},
    sshResult:r=>r,profile:{id:'chosen'},selectProfile:id=>actions.push(id),refreshRef:{current:()=>actions.push('refresh')},
    setError:error=>{if(error)assert.fail(error);},
  });
  await remove(); assert.deepEqual(actions,['chosen']);
  cancelled=false; await remove();
  assert.deepEqual(actions,['chosen','chosen','','refresh']);
});

test('a fresh snapshot updates only affected terminal/session identities and cannot regress',()=>{
  const a=sample(), b=sample(); b.revision=2;
  b.sessions[1].terminals[1].status='closed';
  const merged=mergeSshSnapshot(a,b);
  assert.equal(merged.sessions[0],a.sessions[0]);
  assert.equal(merged.sessions[2],a.sessions[2]);
  assert.notEqual(merged.sessions[1],a.sessions[1]);
  assert.equal(merged.sessions[1].terminals[0],a.sessions[1].terminals[0]);
  assert.equal(merged.sessions[1].terminals[1].status,'closed');
  assert.equal(mergeSshSnapshot(merged,a),merged);
  assert.equal(mergeSshSnapshot(merged,structuredClone(merged)),merged);
  const c=structuredClone(b); c.revision++; c.sessions.shift();
  assert.equal(mergeSshSnapshot(merged,c).sessions[0],merged.sessions[1]);
});

test('display ignores PTY traffic, not new output availability, connection changes or file revisions',()=>{
  const raw = sample();
  raw.sessions[0].terminals[0].endOffset=0;
  let state={ ...sample(), revision:-1 };
  const receive = createSshDisplayReceiver(update=>{state=update(state);});
  const publish = () => receive(structuredClone(raw));
  publish();
  const initial=state;
  Object.assign(raw.sessions[0].terminals[0],{txBytes:100,cols:92,rows:24,queuedBytes:10});
  raw.revision=3; publish();
  assert.equal(state,initial);
  assert.equal(mergeSshSnapshot(initial,raw).sessions[0].terminals[0].txBytes,100,'full snapshots preserve exact counters');
  const stale=structuredClone(raw); stale.revision=2; stale.sessions[0].status='error';
  receive(stale);
  assert.equal(state,initial);
  raw.sessions[0].terminals[0].endOffset=100;
  raw.revision++; publish();
  assert.notEqual(state,initial);
  const output=state;
  raw.sessions[0].terminals[0].endOffset=999;
  raw.revision++; publish();
  assert.equal(state,output);
  raw.fileRevisions.A=1; raw.revision++; publish();
  assert.equal(state.fileRevisions.A,1);
  raw.sessions[0].status='disconnected'; raw.revision++; publish();
  assert.equal(state.sessions[0].status,'disconnected');
});

test('a progress update changes only the affected transfer and keeps sessions intact',()=>{
  const original=sample();
  original.transfers=[{id:'a',bytes:1},{id:'b',bytes:2}];
  const next=structuredClone(original);
  next.transfers[0].bytes=8;
  next.revision++;
  const merged=mergeSshSnapshot(original,next);
  assert.equal(merged.transfers[0].bytes,8);
  assert.equal(merged.transfers[1],original.transfers[1]);
  assert.equal(merged.sessions,original.sessions);
});

test('subscribe supplies the initial snapshot; overlapping focus and hidden callbacks do not repeat reads',async()=>{
  const calls=[], accepted=[];
  let release;
  const feed=createSshSnapshotFeed({
    sshSubscribe: ({active})=>{ calls.push(active?'start':'stop'); return new Promise(resolve=>{release=resolve;}); },
    sshSnapshot:async()=>{ calls.push('read'); return {success:true,...sample()}; }
  },s=>accepted.push(s.revision),assert.fail);
  const first=feed.subscribe(true); void feed.focus(); void feed.focus();
  release({success:true,...sample()}); await first;
  assert.deepEqual(calls,['start']);
  assert.deepEqual(accepted,[1]);
  const pending=feed.subscribe(false); const late=release;
  const shown=feed.subscribe(true); release({success:true,...sample(),revision:2}); await shown;
  late({success:true,...sample(),revision:0}); await pending;
  assert.deepEqual(accepted,[1,2]);
  const hidden=feed.subscribe(false); release({success:true,...sample()}); await hidden;
  await feed.focus(); assert.deepEqual(calls,['start','stop','start','stop']);
  feed.dispose();
});

test('valid legacy layout keeps original ratios; editor expands for a file, preserves its draft and releases space on close',()=>{
  const legacy=normalizeSshLayout({version:1,editor:0.4,files:0.3,appearance:'classic',transfersOpen:false});
  assert.equal(legacy.filesOpen,true); assert.equal(legacy.editor,0.4);
  assert.equal(normalizeSshLayout({...legacy,filesOpen:false}).filesOpen,false);
  assert.throws(()=>normalizeSshLayout({...legacy,filesOpen:'false'}));
  let state=emptySshView();
  const dispatch=a=>{state=sshWorkspaceReducer(state,{...a,sessionId:'A'});};
  const pane=()=>workspacePanes(state.sessions.A,false,DEFAULT_SSH_LAYOUT.filesOpen);
  assert.deepEqual(pane(),{editor:false,files:true,terminal:true});
  dispatch({type:'open-document',document:{sessionId:'A',documentId:'one',path:'/doc',kind:'text',text:'old'}});
  dispatch({type:'edit-document',documentId:'one',text:'draft'});
  assert.equal(pane().editor,true);
  dispatch({type:'toggle-editor'}); assert.equal(pane().editor,false);
  dispatch({type:'select-document',documentId:'one'}); assert.equal(pane().editor,true);
  assert.deepEqual(workspacePanes(state.sessions.A,true,true),{editor:false,files:false,terminal:true});
  assert.equal(state.sessions.A.documents[0].draft,'draft');
  dispatch({type:'close-document',documentId:'one',discard:true}); assert.equal(pane().editor,false);
});

test('terminal visibility is per session; focus and hiding the editor never lose the active terminal or draft',()=>{
  let state=emptySshView();
  const dispatch = action => {state=sshWorkspaceReducer(state,{sessionId:'A',...action});};
  const panes = (focus=false) => workspacePanes(state.sessions.A,focus,false);
  dispatch({type:'select-terminal',terminalId:'second'});
  dispatch({type:'toggle-terminal'});
  assert.deepEqual(panes(),{files:true,editor:false,terminal:false});
  assert.equal(workspacePanes(state.sessions.B,false,false).terminal,true);
  dispatch({type:'open-document',document:{sessionId:'A',documentId:'doc',path:'/readme.md',kind:'text',text:'start'}});
  dispatch({type:'edit-document',documentId:'doc',text:'draft'});
  assert.deepEqual(panes(),{files:false,editor:true,terminal:false});
  assert.deepEqual(panes(true),{files:false,editor:false,terminal:true});
  assert.equal(panes().terminal,false);
  dispatch({type:'toggle-editor'});
  assert.deepEqual(panes(),{files:true,editor:false,terminal:false});
  dispatch({type:'toggle-terminal'});
  assert.deepEqual(panes(),{files:false,editor:false,terminal:true});
  assert.equal(state.sessions.A.activeTerminalId,'second');
  assert.equal(state.sessions.A.documents[0].draft,'draft');
});

test('split guides and committed tracks use the same min sizes and percentage bounds',()=>{
  assert.equal(splitPosition('files',1500,0),270);
  assert.equal(splitPosition('files',1500,775),675);
  assert.equal(splitPosition('files',700,1),214);
  assert.equal(splitPosition('files',700,257),257);
  assert.equal(splitPosition('editor',400,0),142);
  assert.equal(splitPosition('editor',400,370),230);
  assert.equal(splitPosition('editor',1000,980),750);
  assert.equal(splitPosition('editor',1000,100),250);
});

test('terminal ordering survives live snapshots, restores newest tabs, drops removed ids, and cycles by visual order',()=>{
  const items=['a','b','c'].map(terminal), ids=items.map(item=>item.id);
  const moved=moveTerminal(ids,'c','a');
  assert.deepEqual(moved,['c','a','b']); assert.deepEqual(ids,['a','b','c']);
  assert.deepEqual(orderedTerminals([items[0],items[2],terminal('d')],moved).map(x=>x.id),['c','a','d']);
  assert.equal(terminalShortcut({key:'Tab',ctrlKey:true},moved,'b'),'c');
  assert.equal(terminalShortcut({key:'Tab',ctrlKey:true,shiftKey:true},moved,'c'),'b');
  assert.equal(terminalShortcut({key:'2',altKey:true},moved,'b'),'a');
  assert.equal(terminalShortcut({key:'3',altKey:true,ctrlKey:true},moved,'b'),null);
  assert.equal(terminalShortcut({key:'8',altKey:true},moved,'b'),null);
  assert.equal(terminalShortcut({key:'Tab',ctrlKey:true,isComposing:true},moved,'b'),null);
});
