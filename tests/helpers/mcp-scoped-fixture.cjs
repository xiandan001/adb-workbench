const { createRequire } = require('node:module');
const vm = require('node:vm'), path = require('node:path'), fs = require('node:fs');
const http = require('node:http');
const { EventEmitter } = require('node:events');

async function fixture(t, overrides={}) {
  const filename=path.resolve(__dirname,'../../electron/lib/mcp-server.cjs'), load=createRequire(filename);
  let actions=0, opens=0, settings = {};
  const forbidden = new Proxy({}, {get(){actions++;throw Error('No live device, logging or AI operation authorized');}});
  const owner = {isDestroyed:()=>false,webContents:{mainFrame:{},send(){opens++;},isDestroyed:()=>false}};
  const mocks = {
    './app-context.cjs':{getMainWindow:()=>owner,getLogAnalyzerWindow:()=>owner},
    './settings.cjs':{readSettings:async()=>settings,writeSettingsPatch:async patch=>Object.assign(settings,patch)},
    './version.cjs':{getAppVersion:()=>'fixture'},'./vip.cjs':{getStatusAsync:async()=>({activated:true})},
    './membership-entitlements.cjs':{canUseMembershipFeature:()=>true},'./task-center.cjs':{loadAgentRunReview:()=>null},
    './log-analyzer.cjs':forbidden,'./ai-analyze.cjs':{aiKeys:{}},'./ai-outbound-transport.cjs':forbidden,
    './package-manager.cjs':forbidden,'./performance-monitor.cjs':forbidden,'./inspection.cjs':forbidden,
    './firmware-mcp-local.cjs':{workerToken:()=>null,callFirmwareStation:()=>{actions++;throw Error('No firmware action authorized');}},
    ...overrides,
  };
  const module = {exports:{}}, handlers = new Map();
  // OS-selected loopback port only; the production port is never bound.
  vm.runInNewContext(fs.readFileSync(filename,'utf8')+'\nmcpPort=0;module.exports.listener=()=>mcpServerInstance;',
    {module,Buffer,URL,AbortController,JSON,setInterval,clearInterval,setTimeout,clearTimeout,console,EventEmitter,
      require:key=>Object.hasOwn(mocks,key)?mocks[key]:load(key)}, {filename});
  const service=module.exports;
  service.register({handle:(key,fn)=>handlers.set(key,fn)});
  const invoke=(name,...args)=>handlers.get('mcp:'+name)({sender:owner.webContents,senderFrame:owner.webContents.mainFrame},...args);
  t.after(()=>service.closeMcpServer());
  const start=()=>invoke('start');
  async function post(method,params={},scope='',sid) {
    const request = JSON.stringify({jsonrpc:'2.0',method,id:1,params});
    const address=service.listener().address();
    const response=await new Promise((resolve,reject)=>{
      const req=http.request({host:'127.0.0.1',port:address.port,method:'POST',path:'/mcp'+(scope?'?scope='+scope:''),
        headers:{'Content-Type':'application/json',...(sid?{'Mcp-Session-Id':sid}:{})}},res=>{
        let data='';res.on('data',chunk=>{data+=chunk});res.on('end',()=>resolve({status:res.statusCode,sid:res.headers['mcp-session-id'],bytes:Buffer.byteLength(data),...JSON.parse(data)}));
      }); req.on('error',reject);req.end(request);
    });
    return response;
  }
  return {start,invoke,service,post,actions:()=>actions,opens:()=>opens,settings:()=>settings};
}
module.exports={fixture};
