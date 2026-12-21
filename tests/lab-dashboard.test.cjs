const {test}=require('node:test');
const assert=require('node:assert/strict');
const {dashboard,clientQueue,endpoint}=require('../electron/lib/lab-dashboard.cjs');
const auth={organization:'lab',project:'test',role:'executor',stations:['one','two','three'],owner:'QA'};
test('display build is preferred and Android fingerprints survive projection without allowing paths or URLs',()=>{
  const {project,taskVersion}=require('../electron/lib/lab-dashboard.cjs');
  const firmwareBuild='brand/board/device:14/SKQ1.001/1234:user/release-keys';
  assert.equal(project({...report,version:firmwareBuild}).version,firmwareBuild);
  assert.equal(taskVersion({deviceRuns:[{firmwareBuild,displayBuild:'QA 1.2'}]}),'QA 1.2');
  for(const version of ['https://bad','../../private','C:/private','/home/user','A\nB','a'.repeat(257)])
    assert.equal(project({...report,version}).version,'');
});
const report={station:'one',id:'job1',status:'completed',version:'v1',owner:'QA',at:1000,
  counts:{passed:4,failed:2,unknown:1},evidence:'ev1',logs:['never broadcast'],serial:'device',secret:'not shared'};
test('AC26-1 heartbeat expiry, persisted offline retry, replay idempotency and immutable conflict',async()=>{
  let ts=1,cache,online=false;
  const desk=dashboard({now:()=>ts,grants:()=>auth});
  const send=async row=>{if(!online)throw Error('offline');return desk.receive('station',row);};
  const pending=clientQueue({persist:x=>{cache=structuredClone(x);},send});
  await desk.heartbeat('station',{station:'three',status:'idle'});
  ts=61001;
  await desk.heartbeat('station',{station:'two',status:'running'});
  await desk.heartbeat('station',{station:'one',status:'idle'});
  await pending.push(report);
  await pending.sync();
  assert.equal(cache.items.length,1);online=true;
  const restarted=clientQueue({initial:cache,persist:x=>{cache=structuredClone(x);},send});
  await restarted.sync();assert.equal(cache.items.length,0);
  await desk.receive('station',report);
  await desk.receive('station',{...report,status:'failed'});
  const view=desk.view('station',{});
  assert.deepEqual(view.stations.map(r=>r.status),['idle','running','offline']);
  assert.equal(view.reports.length,1);assert.equal(view.reports[0].status,'completed');
  assert.equal(view.conflicts,1);assert.doesNotMatch(JSON.stringify(view),/never broadcast|device|not shared/);
  assert.equal(desk.view('station',{version:'bad'}).reports.length,0);
});
test('AC26-2 revoked role and wrong scope never receive raw evidence or cancel a task',async()=>{
  let reads=0,cancels=0;
  const grants={station:auth,viewer:{...auth,role:'viewer'},other:{...auth,project:'other'}};
  const desk=dashboard({grants:id=>grants[id],raw:async()=>{reads++;return 'sample';},cancel:()=>++cancels});
  await desk.receive('station',report);
  assert.equal(desk.view('other',{}).reports.length,0);
  assert.equal(desk.view('viewer',{}).reports.length,1);
  await assert.rejects(desk.action('viewer','raw',report));
  await assert.rejects(desk.action('viewer','cancel',report));
  assert.equal(reads+cancels,0);
  grants.viewer.raw=true;
  assert.equal(await desk.action('viewer','raw',report),'sample');
  delete grants.viewer;
  await assert.rejects(desk.action('viewer','raw',report));
  assert.equal(reads,1);
});
test('AC26-3 public/unspecified hosts, credentials in URLs and plaintext transport rejected',()=>{
  for(const url of ['https://0.0.0.0','https://example.net','http://192.168.1.5','https://a:b@192.168.0.1'])assert.throws(()=>endpoint(url));
  assert.equal(endpoint('https://192.168.0.1:8144').port,'8144');
});
function certificate(t){
  const {spawnSync}=require('node:child_process');
  const credentials=spawnSync('pwsh',['-NoProfile','-NonInteractive','-Command',`
    $rsa=[Security.Cryptography.RSA]::Create(2048)
    $req=[Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=localhost",$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    $san.AddIpAddress([net.ipaddress]::Loopback)
    $req.CertificateExtensions.Add($san.Build())
    $cert=$req.CreateSelfSigned([DateTimeOffset]::Now.AddMinutes(-1),[DateTimeOffset]::Now.AddMinutes(5))
    [pscustomobject]@{cert=$cert.ExportCertificatePem();key=$rsa.ExportPkcs8PrivateKeyPem()} | ConvertTo-Json -Compress
  `],{windowsHide:true,encoding:'utf8'});
  if(credentials.error?.code==='ENOENT')return t.skip('PowerShell Core needed for transient certificate');
  assert.equal(credentials.status,0);
  return JSON.parse(credentials.stdout);
}
test('AC26-3 actual mutually authenticated loopback request; untrusted client denied',async t=>{
  const conf=certificate(t);
  if(!conf)return;
  conf.ca=conf.cert;
  const {serve,connect}=require('../electron/lib/lab-network.cjs');
  conf.listen='https://127.0.0.1:0';
  let calls=0;
  const close=await serve(conf,async(peer,action)=>{
    calls++;assert.equal(action,'test');
    return {peer};
  });
  t.after(close);
  const url='https://127.0.0.1:'+close.port;
  const {peer}=await connect(conf,url,'test',{});
  assert.equal(peer,new (require('node:crypto').X509Certificate)(conf.cert).fingerprint256);
  await assert.rejects(connect({ca:conf.cert},url,'test',{}));
  assert.equal(calls,1);
  const {createLab}=require('../electron/lib/lab-network.cjs');
  const fs=require('node:fs/promises'),path=require('node:path');
  const root=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'lab-test-'));
  const config={...conf,schemaVersion:1,grants:{[peer]:auth}};
  const labScope={organization:'lab',project:'test'};
  const leases=()=>({snapshot:()=>({jobs:[{taskId:'job1',stationId:'one',shared:true,...labScope,status:'running',updatedAt:111}]})});
  let route,up=true;
  const hub=await createLab({config,root:path.join(root,'hub'),leases,
    listen:async(_,fn)=>{route=fn;return ()=>{};}});
  const station=await createLab({config:{...config,listen:null,hub:url},root:path.join(root,'station'),leases,
    request:async(_,url,op,payload)=>{if(!up)throw Error('offline');return route(peer,op,payload);}});
  try{
    up=false;
    await station.record({id:'other',comparisonContext:{stationId:'one',labScope:{...labScope,project:'other'}},status:'success'});
    await station.record({id:'unbound',comparisonContext:{stationId:'one'},status:'success'});
    assert.equal(station.state().pending,0);
    await station.record({id:'job1',comparisonContext:{stationId:'one',labScope,firmware:'v1'},status:'success',completedSteps:2});
    assert.equal(station.state().pending,1);
    up=true;
    for(let i=0;i<10&&station.state().pending;i++){
      await new Promise(resolve=>setImmediate(resolve));
      await station.sync();
    }
    const snapshot=await hub.call('view',{});
    assert.equal(station.state().pending,0);assert.equal(snapshot.reports.length,1);
    assert.equal(snapshot.reports[0].counts.passed,2);
    assert.equal(snapshot.stations[0].status,'running');
  }finally{
    station.stop();hub.stop();
    await fs.rm(root,{recursive:true,force:true});
  }
});

test('LAN desktop only reuses a verified file after explicit consent and never returns private data', async t => {
  const conf = certificate(t);
  if (!conf) return;
  const fs = require('node:fs/promises'), path = require('node:path');
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'lab-access-'));
  const file = path.join(root,'lab.json');
  const fp = new (require('node:crypto').X509Certificate)(conf.cert).fingerprint256;
  const config = { ...conf, ca: conf.cert, schemaVersion:1, listen:'https://127.0.0.1:0',
    grants: { [fp]: { ...auth,role:'viewer' } } };
  const lab = require('../electron/lib/lab-network.cjs');
  const ctx = require('../electron/lib/app-context.cjs');
  const frame={},sender={mainFrame:frame},previous=ctx.getMainWindow();
  const key = require.resolve('electron'), prior = require.cache[key];
  const confirmations = [];
  let consent = false, chosen = 0, handler;
  t.after(async()=>{
    lab.close();
    if(prior)require.cache[key]=prior;else delete require.cache[key];
    ctx.setMainWindow(previous);
    await fs.rm(root,{recursive:true,force:true});
  });
  ctx.setMainWindow({webContents:sender,isDestroyed:()=>false});
  t.mock.method(require('../electron/lib/app-message-dialog.cjs'),'ask', async options=>{
    confirmations.push(options);
    return {response:consent?1:0,checkboxChecked:true};
  });
  require.cache[key]={exports:{
    app:{getPath:()=>root},
    dialog:{showOpenDialog:async()=>{chosen++;return {filePaths:[file]};}},
    safeStorage:{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s).reverse(),decryptString:b=>b.reverse().toString()}
  }};
  lab.register({handle:(_name,callback)=>{handler=callback;}});
  const act=async(action, payload={})=>{
    const result=await handler({sender,senderFrame:frame},action,payload);
    assert.doesNotMatch(JSON.stringify(result),/BEGIN |lab\.json/);
    return result;
  };
  assert.equal((await handler({sender,senderFrame:{}},'enable')).ok,false);
  assert.equal((await act('state')).recent,false);
  assert.equal(chosen,0);
  await fs.writeFile(file,'{}');
  assert.equal((await act('enable')).ok,false);
  assert.equal(confirmations.length,0);
  await fs.writeFile(file,'\uFEFF'+JSON.stringify(config));
  assert.equal((await act('enable')).cancelled,true);
  assert.equal((await act('state')).recent,false);
  consent=true;
  assert.equal((await act('enable')).enabled,true);
  assert.equal((await act('disable')).recent,true);
  consent=false;
  assert.equal((await act('reuse')).cancelled,true);
  consent=true;
  assert.equal((await act('reuse')).enabled,true);
  assert.equal(chosen,3);
  assert.equal(confirmations.length,4);
  await act('disable');
  await fs.writeFile(file,JSON.stringify({...config,listen:'https://127.0.0.1:1'}));
  assert.equal((await act('reuse')).ok,false);
  assert.equal(confirmations.length,4);
  assert.equal((await act('forget')).recent,false);
  assert.ok((await fs.stat(file)).size);
});
