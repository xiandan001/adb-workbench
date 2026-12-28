const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createReader,parseForeground}=require('../electron/lib/log-incident-bridge.cjs');

test('only a calibrated same-device trace within bounds permits time navigation',()=>{
  const {tracePosition}=require('../electron/lib/log-incident-bridge.cjs');
  const trace={id:'record',deviceId:'A',digest:'hash',summary:{clock:'device-boot',startMs:50,endMs:200},
    correlation:{offset:100000,uncertainty:20}};
  assert.deepEqual(tracePosition(trace,'A',100110),{id:'record',startMs:110,uncertainty:20});
  assert.equal(tracePosition(trace,'B',100110),null);
  assert.equal(tracePosition(trace,'A',100049),null);
  assert.equal(tracePosition({...trace,source:'import'},'A',100110),null);
  assert.equal(tracePosition({...trace,correlation:{offset:100000,uncertainty:4000}},'A',100110),null);
});

test('F8 foreground is bounded, original sender only and matched to this device and capture',async()=>{
  const window={webContents:{mainFrame:{}},isDestroyed:()=>false};
  const event={sender:window.webContents,senderFrame:window.webContents.mainFrame};
  const ref={generation:1,transportId:'1',status:'device',transport:'adb'};
  let identity='["realtime","A",10]';
  const args={deviceId:'A',sourceIdentity:identity};
  let calls=0, mismatch=false;
  const reader=createReader({
    owner:()=>window, analyzer:{getSourceIdentity:()=>identity,getLogcatProc:()=>true},known:()=>ref,
    resolve:(id,o)=>{assert.equal(o.deviceRef,ref); if(mismatch) throw Error();},
    adb:async (args,opts)=>{
      calls++;
      assert.equal(opts.deviceRef,ref);
      if (args[3]==='pidof') {assert.equal(args[4],'com.test.app');return {ok:true,stdout:'12 34 not-pid'};}
      return {ok:true,stdout:'mCurrentFocus=Window{abbb u0 com.test.app/.Main}'};
    }});
  assert.equal((await reader({},args)).ok,false);
  assert.equal((await reader(event,{...args,deviceId:'B'})).ok,false);
  assert.equal(calls,0);
  for (const role of await Promise.all([reader(event,args),reader(event,args)])) {
    assert.deepEqual(role,{ok:true,packageName:'com.test.app',activity:'.Main',pids:[12,34]});
  }
  assert.equal(calls,2);
  mismatch=true;
  assert.equal((await reader(event,args)).ok,false);
  identity='["realtime","B",11]';
  assert.equal((await reader(event,args)).ok,false);
  assert.deepEqual(parseForeground('malicious key com.test.app/.Main'),{});
});

test('foreground filters recognize display focus on a large screen and fall back without changing device', async () => {
  const window = { webContents: {mainFrame:{}}, isDestroyed: () => false };
  const event = {sender:window.webContents, senderFrame:window.webContents.mainFrame};
  const ref = {generation:1, transportId:'52', status:'device', transport:'adb'};
  const sourceIdentity = JSON.stringify(['realtime','A',1]);
  const focus = 'mCurrentFocus=Window{7 u0 com.test.board#Layer}\nmFocusedApp=ActivityRecord{10 u0 com.test.board/.Draw t1}';
  for (const [index, response] of [[0,focus],[1,'mResumedActivity: ActivityRecord{1 u0 com.test.board/.Draw}'],[2,focus]]) {
    let reads = 0;
    const reader = createReader({
      owner: () => window, analyzer: {getSourceIdentity: () => sourceIdentity, getLogcatProc: () => true},
      known: () => ref, resolve: (id, opts) => assert.equal(opts.deviceRef, ref),
      adb: async (args, options) => {
        assert.equal(options.deviceRef, ref);
        if (args[3] === 'pidof') return {ok:true, stdout:'72'};
        if (!reads) assert.match(args[3], /window displays/);
        return {ok:true, stdout: reads++ === index ? response : ''};
      },
    });
    const result = await reader(event, {deviceId:'A', sourceIdentity});
    assert.equal(reads, index + 1);
    assert.deepEqual(result, {ok:true, packageName:'com.test.board', activity:'.Draw', pids:[72]});
  }
});
