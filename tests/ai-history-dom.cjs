// Run independently: node tests/ai-history-dom.cjs. Uses an isolated, hidden
// Chromium profile, real React/scroll code and synthetic rows. No app preload.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const electron=require('electron');
if(!process.versions.electron) {
  const parent=fs.realpathSync(require('node:os').tmpdir());
  const profile=fs.mkdtempSync(path.join(parent,'ai-virtual-test-'));
  try {
    const result=require('node:child_process').spawnSync(electron,[__filename,profile],{windowsHide:true,timeout:45000,encoding:'utf8'});
    console.log(result.stdout);
    if(result.error||result.status!==0)throw result.error||Error(result.stderr);
  } finally {
    const root=fs.realpathSync(profile);
    if(path.dirname(root)===parent&&/^ai-virtual-test-\w{6}$/.test(path.basename(root)))fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
} else if(process.type==='renderer') {
  window.addEventListener('DOMContentLoaded',()=>render().then(result=>electron.ipcRenderer.send('fixture',result))
    .catch(error=>electron.ipcRenderer.send('fixture',{error:error.stack})));
} else {
  const {app,BrowserWindow,ipcMain}=electron;
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.disableHardwareAcceleration();
  app.setPath('userData',process.argv[2]);
  app.whenReady().then(async()=>{
    const win=new BrowserWindow({show:false,width:960,height:700,webPreferences:{preload:__filename,
      contextIsolation:true,nodeIntegration:false,sandbox:false,backgroundThrottling:false,offscreen:true}});
    setTimeout(()=>app.exit(1),35000).unref();
    win.webContents.session.webRequest.onBeforeRequest((_,done)=>done({cancel:true}));
    ipcMain.once('fixture',(_,data)=>{console.log(JSON.stringify(data));app.exit(data.error?1:0);});
    await win.loadURL('about:blank');
  });
}

async function render(){
  const React=require('react'),{createRoot}=require('react-dom/client');
  const {transformSync}=require('rolldown/utils');
  function compile(file){
    const raw=fs.readFileSync(path.resolve(__dirname,'../src/components',file),'utf8')
      .replace(/^import .*;\r?\n/gm,'').replace(/export (?:default )?function /g,'function ');
    return transformSync(file,raw,{jsx:{runtime:'classic'}}).code;
  }
  const source=compile('AiWorkspaceResults.jsx')+'\n'+compile('AiConversationFind.jsx')+'\n'+compile('AiWorkspaceChat.jsx');
  const scope={React,...React,...require('../src/shared/aiHistoryWindow.js'),...require('../src/shared/aiChatScroll.js'),
    ...require('../src/shared/aiHistoryLayout.js'),...require('../electron/lib/ai-message-search.mjs'),
    useLocale:()=>'',formatDateTime:String,tr:text=>text,Sparkles:'i',ChevronUp:'i',Search:'i',X:'i',
    ChevronDown:'i',ArrowDown:'i',ArrowUp:'i',TriangleAlert:'i',AiWorkspaceUsage:()=>null,AiAnalysisMode:()=>null,
    preferredScrollBehavior:()=> 'instant'};
  const {Earlier,Follow,Chat,Report}=Function(...Object.keys(scope),source+
    '\nreturn {Earlier:EarlierExchanges,Follow:ChatScrollButton,Chat:AiWorkspaceChat,Report:AiWorkspaceReport};')(...Object.values(scope));
  const style=document.createElement('style');
  style.textContent='.panel{height:500px;overflow-y:auto;position:relative}.ai-exchange{display:grid;gap:15px;padding:10px 5px;line-height:22px}.ai-chat-bubble p{margin:0}.ai-chat-summary p{margin:0}';
  document.head.appendChild(style);
  const entries=Array.from({length:10000},(_,i)=>({id:'turn'+i,question:'question '+i,summary:'synthetic text '.repeat(i%150+1)}));
  const panel=React.createRef(),content=React.createRef(),reading={current:{turnId:'turn227',top:0,offset:10}};
  const host=document.createElement('div');
  document.body.appendChild(host);
  const h=React.createElement,chat=createRoot(host);
  function show(active){
    chat.render(h('div',null,h('div',{ref:panel,className:'panel',role:'log',hidden:!active},
      h('div',{ref:content},h(Earlier,{entries,theme:{},active,logRef:panel,reading}),h('div',{'data-ai-latest':true},'last'))),
      h(Follow,{active,theme:{button:{secondary:''}},log:panel,content,readingState:reading})));
  }
  const settle=async()=>{for(let i=0;i<5;i++)await new Promise(requestAnimationFrame);};
  const rendered=()=>Array.from(document.querySelectorAll('[data-ai-turn]'));
  show(true);
  await settle();
  const indexRow=()=>document.querySelector('[data-ai-turn="turn227"]');
  assert.ok(indexRow());
  assert.ok(Math.abs(indexRow().offsetTop-panel.current.scrollTop-10)<2);
  const counts=[];
  for(const position of [1,0,.5,.12,.8,.03]){
    const deltaY=position*panel.current.scrollHeight-panel.current.scrollTop;
    panel.current.dispatchEvent(new WheelEvent('wheel',{deltaY}));
    panel.current.scrollTop=position*panel.current.scrollHeight;
    await settle();
    const rows=rendered();
    counts.push(rows.length);
    assert.ok(rows.length<=48);
    const height=panel.current.getBoundingClientRect();
    assert.ok(rows.some(row=>row.getBoundingClientRect().bottom>height.top&&row.getBoundingClientRect().top<height.bottom),
      JSON.stringify({position,top:panel.current.scrollTop,height:panel.current.scrollHeight,first:rows[0].dataset.aiTurn,
        y:rows[0].getBoundingClientRect().top,end:rows.at(-1).getBoundingClientRect().bottom}));
    assert.equal(!!indexRow(),false);
  }
  const before=panel.current.scrollTop;
  show(false);await settle();
  show(true);await settle();
  assert.ok(Math.abs(panel.current.scrollTop-before)<2,JSON.stringify({before,after:panel.current.scrollTop,reading:reading.current}));
  const search=await checkSearch({chat,h,Chat,Report,entries,host,settle});
  const navigation=await checkNavigation({chat,h,Chat,Report,entries,host,settle});
  const medium=await checkNavigation({chat,h,Chat,Report,entries,host,settle},true);
  const find=await checkFind({chat,h,Chat,Report,entries,host,settle});
  chat.unmount();
  return {total:entries.length,counts,restored:true,search,navigation,medium,find};
}

function typeText(element,text){
  element.focus({preventScroll:true});
  const proto=element.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto,'value').set.call(element,text);
  element.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));
}

// Check the actual matching text, not merely the top of the exchange. A long
// answer, a 3-line question clamp or a closed details element can hide it.
function visibleMatch(panel,hit){
  const row=panel.querySelector('[data-ai-turn="'+hit.turnId+'"]');
  assert.ok(row,'missing turn '+hit.turnId);
  const region=row.querySelector(hit.field==='question'?'.ai-chat-user':'[data-answer-field="'+hit.field+'"]');
  assert.ok(region,'missing field '+hit.field+' for '+hit.turnId);
  const nodes=document.createTreeWalker(region,NodeFilter.SHOW_TEXT);
  let node,skip=hit.occurrence||0;
  while((node=nodes.nextNode())){
    let pos=node.data.indexOf(hit.query);
    while(pos>=0&&skip>0){
      pos=node.data.indexOf(hit.query,pos+hit.query.length);
      skip--;
    }
    if(pos<0)continue;
    const range=document.createRange();
    range.setStart(node,pos);range.setEnd(node,pos+hit.query.length);
    const rect=range.getBoundingClientRect(),viewport=panel.getBoundingClientRect();
    assert.ok(rect.width&&rect.height&&rect.top>=viewport.top-1&&rect.bottom<=viewport.bottom+1,
      JSON.stringify({hit,rect,viewport,scrollTop:panel.scrollTop}));
    assert.ok(node.parentElement.contains(document.elementFromPoint(rect.x+2,rect.y+rect.height/2)),
      'matched text is clipped or obscured: '+hit.field);
    return;
  }
  assert.fail('no rendered match for '+hit.field);
}

async function checkSearch({chat,h,Chat,Report,entries,host,settle}){
  // The real field heights and line clamp matter when a hit is below the fold.
  const css=document.createElement('style');
  css.textContent=fs.readFileSync(path.resolve(__dirname,'../src/components/AiWorkspaceLayout.css'),'utf8')+
    '.ai-report-chat{height:550px;width:650px}.ai-exchange{line-height:22px}';
  document.head.append(css);
  const theme={textMuted:'',button:{primary:'',secondary:''}};
  const fields=['question','summary','steps','findings','verification','hypotheses','limitations'];
  const checks=[];
  for(const test of [...fields,'legacy','latest']){
    const query='match-'+test;
    const field=test==='legacy'?'steps':test==='latest'?'summary':test;
    const turnId=test==='latest'?'newest':'turn227';
    const hit={turnId,field,query};
    const answer={
      summary:'A variable height paragraph. '.repeat(110)+(field==='summary'?query:''),
      nextSteps:['first','second','third',field==='steps'?query:'fourth'],
      findings:[{title:'Observation',detail:field==='findings'?query:'other',evidenceIds:[]}],
      verificationChecks:[{title:'Test',checkIds:['device_info'],expectedObservation:field==='verification'?query:'expectation'}],
      hypotheses:[field==='hypotheses'?query:'unknown'],
      limitations:[field==='limitations'?query:'unavailable']
    };
    const history=entries.slice();
    // The same phrase can occur in another mounted row or in the question.
    history[221]={...history[221],summary:query};
    if(test!=='latest')history[227]={
      id:turnId,question:field==='question'?'Long question. '.repeat(180)+query:test==='findings'?query:'question',
      summary:answer.summary,nextSteps:answer.nextSteps,...(test==='legacy'?{}:{result:answer})
    };
    const report={id:'saved',turnId:'newest',conversation:history,preview:{id:'preview',question:'Last question'},
      result:test==='latest'?answer:{summary:'Last answer',nextSteps:[]}};
    const view={report,focusTurn:turnId,searchHit:hit,reading:{current:{turnId,offset:10,top:0}}};
    const state={current:{reportView:view},entitled:true};
    function show(active){
      chat.render(h('div',{hidden:!active},h(Chat,{key:test,active,view,state,theme},
        h(Report,{chat:true,theme,preview:report.preview,result:report.result,searchHit:test==='latest'?hit:null}))));
    }
    show(true);
    await settle();
    const panel=host.querySelector('[role="log"]');
    assert.ok(panel,'chat not mounted');
    visibleMatch(panel,hit);
    const mounted=panel.querySelectorAll('[data-history-index]').length;
    assert.ok(mounted>0&&mounted<=48,'unbounded history after '+test);
    checks.push({test,mounted});
    if(test!=='findings')continue;
    // Check both states: the old hit remains mounted after a small upward
    // scroll, then disappears entirely when the virtual window moves away.
    for(const nearby of [true,false]){
      const destination=nearby?panel.scrollTop-180:panel.scrollHeight*.6;
      panel.dispatchEvent(new WheelEvent('wheel',{deltaY:destination-panel.scrollTop}));
      panel.scrollTop=destination;
      await settle();
      assert.equal(!!panel.querySelector('[data-ai-turn="turn227"]'),nearby);
      const before=panel.scrollTop;
      show(false);await settle();show(true);await settle();
      assert.ok(Math.abs(panel.scrollTop-before)<2,JSON.stringify({test,nearby,before,after:panel.scrollTop}));
    }
  }
  return checks;
}

// Count literal occurrences, not matching exchanges. Put two occurrences in one
// long text node so a jump to the start of that message cannot pass this test.
async function checkNavigation({chat,h,Chat,Report,entries,host,settle},medium=false){
  // Even the app's reduced-motion duration can hold a stale spacer height for a frame.
  document.documentElement.dataset.reducedMotion='true';
  const reduced=document.createElement('style');
  reduced.textContent='html[data-reduced-motion="true"] *{transition-duration:.01ms!important}';
  document.head.append(reduced);
  const query='target-hit';
  const history=entries.slice();
  history[4]={...history[4],question:'Long question. '.repeat(170)+query};
  history[4012]={...history[4012],summary:query+' Variable height. '.repeat(180)+query};
  history[6980]={...history[6980],nextSteps:['one','two','three',query]};
  history[9500]={...history[9500],result:{summary:'another response',nextSteps:[],
    findings:[{title:'Observation',detail:query,evidenceIds:[]}]}};
  // The normal 24–56 row path skips offscreen content. Explicit search
  // jumps still need immediate geometry in these medium conversations.
  const conversation=medium?[4,4012,6980,9500].flatMap(i=>history.slice(i-4,i+8)):history;
  const report={id:'saved',turnId:'newest',conversation,preview:{id:'preview',question:'Last question'},
    result:{summary:'Last response',nextSteps:['first','second',query]}};
  const targets=[
    {turnId:'turn4',field:'question',query},
    {turnId:'turn4012',field:'summary',query},
    {turnId:'turn4012',field:'summary',query,occurrence:1},
    {turnId:'turn6980',field:'steps',query},
    {turnId:'turn9500',field:'findings',query},
    {turnId:'newest',field:'steps',query},
  ];
  const initial=targets[3],turnId=initial.turnId;
  const view={report,focusTurn:turnId,searchHit:initial,reading:{current:{turnId,offset:10,top:0}}};
  const state={current:{reportView:view},entitled:true};
  const theme={textMuted:'',button:{primary:'',secondary:''}};
  const show=active=>chat.render(h('div',{hidden:!active},h(Chat,{key:'match-navigation'+conversation.length,active,view,state,theme},
    hit=>h(Report,{chat:true,theme,preview:report.preview,result:report.result,searchHit:hit}))));
  show(true);
  const toolbar=()=>host.querySelector('[data-ai-match-nav]');
  const draft=()=>host.querySelector('textarea[data-ai-followup]');
  const log=()=>host.querySelector('[role="log"]');
  for(let n=0;n<60&&toolbar()?.dataset.total!==String(targets.length);n++)await settle();
  assert.equal(toolbar()?.dataset.current,'4','expected the selected hit after loading this conversation');
  const windowed=log().querySelector('[data-history-window]');
  for(const spacer of [windowed.firstElementChild,windowed.lastElementChild]){
    const computed=getComputedStyle(spacer);
    assert.ok(parseFloat(computed.transitionDuration)>0,'fixture must reproduce the global transition');
    assert.equal(computed.transitionProperty,'none','a virtual spacer must not animate between matches');
  }
  const text='Unsent follow-up';
  typeText(draft(),text);
  await settle();
  const visited=[];
  async function check(number,action){
    if(action){
      const button=toolbar()?.querySelector('[data-ai-match-'+action+']');
      assert.ok(button&&!button.disabled,'unavailable action: '+action);
      button.click();await settle();
    }
    assert.equal(toolbar()?.dataset.current,String(number));
    assert.equal(toolbar().dataset.total,String(targets.length));
    assert.equal(toolbar().querySelector('[role="status"]').innerText,number+' / '+targets.length);
    assert.equal(draft()?.value,text);
    const mounted=log().querySelectorAll('[data-history-index]').length;
    assert.ok(mounted>0&&mounted<=48,'unbounded window: '+mounted);
    visibleMatch(log(),targets[number-1]);
    visited.push(number);
  }
  await check(4);
  for(const next of [5,6,1,2,3,4]){
    await check(next,'next');
    if(next===3){
      const before=log().scrollTop;
      show(false);await settle();show(true);await settle();
      assert.ok(Math.abs(log().scrollTop-before)<2,'switching pages lost the second occurrence');
      assert.equal(toolbar().dataset.current,'3');
      visibleMatch(log(),targets[2]);
      assert.equal(draft().value,text);
    }
  }
  for(const prev of [3,2,1,6])await check(prev,'prev');
  toolbar().querySelector('[data-ai-match-close]').click();await settle();
  assert.equal(toolbar(),null);
  assert.equal(draft()?.value,text);
  return {total:targets.length,visited};
}

// Start on a normal conversation, not a history result. Shortcut ownership
// belongs to the visible chat only, even though inactive pages stay mounted.
async function checkFind({chat,h,Chat,Report,entries,host,settle}){
  const query='多处匹配',single='一次匹配',text='Follow-up in progress';
  const conversation=entries.slice();
  conversation[21]={...conversation[21],question:'Where? '+query};
  conversation[6000]={...conversation[6000],nextSteps:['one','two','three',single]};
  const report={id:'saved',turnId:'newest',conversation,preview:{id:'preview',question:'Last question'},
    result:{summary:'Last response: '+query,nextSteps:[]}};
  const view={report},state={current:{reportView:view},entitled:true};
  const theme={textMuted:'',button:{primary:'',secondary:''}};
  const show=active=>chat.render(h('div',{hidden:!active},h(Chat,{key:'direct-find',active,view,state,theme},
    hit=>h(Report,{chat:true,theme,preview:report.preview,result:report.result,searchHit:hit}))));
  const nav=()=>host.querySelector('[data-ai-match-nav]');
  const field=()=>host.querySelector('input[data-ai-match-input]');
  const draft=()=>host.querySelector('textarea[data-ai-followup]');
  const log=()=>host.querySelector('[role="log"]');
  const doc=host.ownerDocument;
  function key(target,value,options={}){
    const event=new KeyboardEvent('keydown',{key:value,code:value==='f'?'KeyF':value,
      bubbles:true,cancelable:true,...options});
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }
  async function until(ready,message){
    for(let n=0;n<60;n++){
      await settle();
      if(ready())return;
    }
    assert.fail(message+': '+(nav()?.innerText||'no toolbar'));
  }
  const counts=[];
  async function check(number,total,hit){
    const label=number+' / '+total;
    await until(()=>nav()?.dataset.current===String(number)&&nav().dataset.total===String(total)
      &&nav().querySelector('[role="status"]')?.innerText===label,'expected '+label);
    assert.equal(draft().value,text);
    if(hit)visibleMatch(log(),hit);
    counts.push(label);
  }

  show(true);await settle();
  assert.equal(nav(),null);
  typeText(draft(),text);await settle();
  assert.ok(key(draft(),'f',{ctrlKey:true}),'Ctrl+F should use the active conversation');
  await until(()=>field()&&doc.activeElement===field(),'search input is not focused');
  typeText(field(),single);
  await check(1,1,{turnId:'turn6000',field:'steps',query:single});
  field().setSelectionRange(1,1);
  key(field(),'f',{ctrlKey:true});
  await until(()=>doc.activeElement===field()&&field().selectionStart===0&&field().selectionEnd===single.length,
    'repeated Ctrl+F must select the existing query');
  assert.equal(field().value,single);
  const first={turnId:'turn21',field:'question',query},last={turnId:'newest',field:'summary',query};
  typeText(field(),query);
  await check(1,2,first);
  key(field(),'Enter');await check(2,2,last);
  key(field(),'Enter',{shiftKey:true});await check(1,2,first);
  typeText(field(),'no-such-keyword');
  await check(0,0);
  typeText(field(),single);
  await check(1,1,{turnId:'turn6000',field:'steps',query:single});
  typeText(field(),'');await check(0,0);
  assert.equal(field().value,'');
  key(field(),'Escape');
  await until(()=>!nav(),'Escape must close the search');
  show(false);await settle();
  assert.equal(key(doc,'f',{ctrlKey:true}),false,'hidden chat swallowed Ctrl+F');
  show(true);await settle();
  assert.equal(nav(),null);
  assert.equal(draft().value,text);
  return {counts,hiddenShortcutIgnored:true};
}
