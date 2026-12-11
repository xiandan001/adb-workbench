'use strict';
// No worker, device discovery, writer, lease reservation, or script persistence is reachable from these tools.
const { randomUUID, randomBytes, createHmac } = require('node:crypto');
const { tr } = require('./localization.cjs');
const { compileQuery,validateSerialPlan } = require('./task-rs232.cjs');
const { pendingCheckSteps } = require('./task-rs232-readback.cjs');
const { validateIpPlan,binding:ipBinding } = require('./task-ip-control.cjs');
const { inspectTaskRun } = require('./task-preflight.cjs');
const { STRESS_LOOP_LIMITS } = require('./task-stress-loop.cjs');
const { loadCatalog,descriptor,buildSerial,readDesktopPreferences,fail,safeLabel } = require('./mcp-draft-catalog.cjs');

const MAX_STEPS=32, TTL=15*60_000, PORT_AGE=60_000;
const text={type:'string',maxLength:120}, medium={type:'string',enum:['rs232','ip-control']}, commandId={type:'string',maxLength:43};
const integer=(minimum,maximum)=>({type:'integer',minimum,maximum});
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const parameters={type:'object',maxProperties:32,additionalProperties:{anyOf:[{type:'integer'},{type:'string',maxLength:1024}]}};
const readback=obj({queryId:commandId,format:{type:'string',enum:['byte','ascii','hex']},
  rows:{type:'array',minItems:1,maxItems:50,items:obj({parameters,expected:{type:'string',maxLength:768}},['parameters','expected'])}},['queryId','format','rows']);
const step=obj({medium,commandId,parameters,readback},['medium','commandId']);
const schema = (name,inputSchema,readOnlyHint=true)=>({name,inputSchema,annotations:{readOnlyHint,destructiveHint:false,openWorldHint:false}});
const tools = [
  schema('protocol_catalog_search',
    obj({query:text,medium,commandId,offset:integer(0,10000),limit:integer(1,30)})),
  schema('test_draft_prepare',
    obj({name:text,mode:{type:'string',enum:['replay','stress']},rounds:integer(0,STRESS_LOOP_LIMITS.count),
      durationMs:integer(0,STRESS_LOOP_LIMITS.durationMs),intervalMs:integer(0,STRESS_LOOP_LIMITS.intervalMs),
      steps:{type:'array',items:step,minItems:1,maxItems:MAX_STEPS}},['steps']),false),
  schema('station_preflight',
    obj({draftRef:text,stationId:text,expectedTargetRef:text})),
];
const plain=o=>o!==null && typeof o==='object' && !Array.isArray(o) && [Object.prototype,null].includes(Object.getPrototypeOf(o));
const keys=(o,allow,require=[])=>plain(o) && Object.keys(o).every(k=>allow.includes(k)) && require.every(k=>Object.hasOwn(o,k));
const num=(v,min,max)=>Number.isSafeInteger(v) && v>=min && v<=max;
const string=(v,max)=>typeof v==='string' && v.length<=max && !/[\u0000-\u001f\u007f]/u.test(v);
const idValid=id=>typeof id==='string' && /^(?:lango-(?:\d{3}|report-[1-4])|tcl-\d{3}|custom-[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/.test(id);
const paramsValid=p=>plain(p) && Object.keys(p).length<=32 && Object.entries(p).every(([k,v])=>/^[a-z][a-z\d_]{0,31}$/i.test(k) && (Number.isSafeInteger(v)||string(v,1024)));
const err=(code,extra={})=>({ok:false,code,...extra,executed:false});
const fixes={
  TASK_SERIAL_DISCONNECTED:()=>tr('在卓控台打开 RS232 调试并连接目标串口。'),
  TASK_SERIAL_BUSY:()=>tr('等待当前串口收发结束后再预检。'),
  TASK_SERIAL_CHANGED:()=>tr('串口会话已发生变化，请重新核对当前连接。'),
  TASK_SERIAL_AMBIGUOUS:()=>tr('在卓控台确认尚未确认的串口收发记录。'),
  TASK_IP_CHANGED:()=>tr('在 IP Control 连接目标；若使用 TCP Server，请先接入一个客户端。'),
  TASK_IP_BUSY:()=>tr('等待当前 IP Control 收发结束后再预检。'),
  TASK_IP_UDP_AMBIGUOUS:()=>tr('无法唯一关联 UDP 回包，请核对目标地址和端口；需重复查询时可改用 TCP。'),
  TASK_STATION_SERIAL_READ:()=>tr('在卓控台刷新串口列表，然后重新预检。'),
  TASK_STATION_SERIAL_PORT:()=>tr('连接该工位绑定的串口。'),
  TASK_STATION_SERIAL_CONFIG:()=>tr('把串口参数调整为与工位档案一致。'),
  TASK_STATION_SERIAL_IDENTITY:()=>tr('选择该工位绑定的串口适配器。'),
  TASK_STATION_SERIAL_CONFIRM:()=>tr('在卓控台核对并确认实际连接的串口适配器。'),
  TASK_IP_STATION:()=>tr('在 IP Control 选择当前工位绑定的对端。'),
  TASK_STATION_MISSING:()=>tr('请选择已保存的工位档案。'),
  DRAFT_TARGET_CHANGED:()=>tr('目标与上一次预检时不同。手动运行前，请重新核对工位和连接。'),
  DRAFT_PROTOCOL_CHANGED:()=>tr('自定义协议已更改或暂时无法核验。请从当前协议目录重新生成草案。'),
  DRAFT_STATION_UNKNOWN:()=>tr('在卓控台打开工位档案后重试。'),
  DRAFT_SERIAL_UNKNOWN:()=>tr('暂时没有串口连接信息，请在卓控台检查 RS232 连接后重试。'),
  DRAFT_IP_UNKNOWN:()=>tr('暂时没有 IP Control 连接信息，请在卓控台检查对应连接后重试。'),
  DRAFT_INVALID_ARGUMENT:()=>tr('请按工具说明传参。只接受协议目录中的命令和声明类型的参数，不接受脚本路径、Shell 指令或原始报文。'),
  DRAFT_INVALID_STEP:()=>tr('从 protocol_catalog_search 选择命令 ID 和对应通道，再填写目录声明的参数。'),
  DRAFT_INVALID_LOOP:()=>tr('请核对压测轮数、最长时长和轮次间隔。'),
  DRAFT_COMMAND_UNKNOWN:()=>tr('请重新搜索协议目录。要使用本机自定义命令，请打开卓控台主窗口。'),
  DRAFT_COMMAND_NOT_REVIEWED:()=>tr('在卓控台的协议面板核对该命令及最终回包规则；仅支持手动发送的命令不能加入草案。'),
  DRAFT_COMMAND_NOT_ALLOWED:()=>tr('请选择测试中心支持的协议命令，不能直接传入原始报文。'),
  TASK_RS232_READBACK:()=>tr('请核对提示的参数行：选择支持读回的动作和内置只读查询，并按指定格式为每一行填写期望值。'),
  TASK_IP_QUERY:()=>tr('IP Control 请选择标记为 ipQuery 的内置命令；参数表可用于 RS232。'),
  RS232_PARAMETER_INVALID:()=>tr('请按目录返回的参数键、范围、类型和选项填写。'),
  TASK_RS232_SINGLE_ONLY:()=>tr('请改为单次任务，或移除只能单次执行的步骤。'),
  TASK_RS232_LIMIT:()=>tr('请核对压测轮数、最长时长和轮次间隔。'),
  TASK_IP_LIMIT:()=>tr('请核对压测轮数、最长时长和轮次间隔。'),
};
function makeScript(args,catalog) {
  if (!keys(args,['name','mode','rounds','durationMs','intervalMs','steps'],['steps']) || !Array.isArray(args.steps) || !num(args.steps.length,1,MAX_STEPS) ||
      Object.hasOwn(args,'name') && (!string(args.name,120)||!args.name.trim()) ||
      Object.hasOwn(args,'mode') && !['replay','stress'].includes(args.mode)) fail('DRAFT_INVALID_ARGUMENT');
  const {mode='replay',durationMs=0,intervalMs=1000,rounds=durationMs>0?0:1}=args;
  if (!num(rounds,0,STRESS_LOOP_LIMITS.count) || !num(durationMs,0,STRESS_LOOP_LIMITS.durationMs) ||
      !num(intervalMs,0,STRESS_LOOP_LIMITS.intervalMs) || (!rounds && !durationMs) ||
      mode==='replay' && (rounds!==1 || Object.hasOwn(args,'intervalMs') || Object.hasOwn(args,'durationMs'))) fail('DRAFT_INVALID_LOOP');
  const steps=args.steps.map((s,index)=>{
    try {
      if (!keys(s,['medium','commandId','parameters','readback'],['medium','commandId']) || !idValid(s.commandId) ||
          !['rs232','ip-control'].includes(s.medium) || s.parameters!==undefined && !paramsValid(s.parameters)) fail('DRAFT_INVALID_STEP');
      const c=catalog.commands.get(s.commandId);if(!c)fail('DRAFT_COMMAND_UNKNOWN');
      const head={id:'agent-step-'+(index+1),label:safeLabel(c.name)};
      if(s.medium==='ip-control') {
        if(s.readback!==undefined || Object.keys(s.parameters||{}).length || !compileQuery(c.id))fail('TASK_IP_QUERY');
        return {...head,type:'ipControlQuery',ipCommandId:c.id};
      }
      if(s.readback===undefined) return {...head,type:'rs232Query',...buildSerial(c,s.parameters||{})};
      const r=s.readback;
      if(s.parameters!==undefined || !keys(r,['queryId','format','rows'],['queryId','format','rows']) || !idValid(r.queryId) || !compileQuery(r.queryId) ||
         !['byte','ascii','hex'].includes(r.format) || !Array.isArray(r.rows) || !num(r.rows.length,1,50))fail('TASK_RS232_READBACK');
      const rows=r.rows.map((row,rowIndex)=>{
        try {
          if(!keys(row,['parameters','expected'],['parameters','expected']) || !paramsValid(row.parameters)||!string(row.expected,768))fail('TASK_RS232_READBACK');
          return {action:buildSerial(c,row.parameters).rs232Command,expected:row.expected};
        } catch(e) { throw Object.assign(e,{caseNumber:rowIndex+1}); }
      });
      return {...head,type:'rs232Query',rs232CommandId:c.id,rs232Command:rows[0].action,rs232Readback:{queryId:r.queryId,format:r.format,rows}};
    } catch(e) {throw Object.assign(e,{stepIndex:index});}
  });
  const script={name:args.name?.trim()||'Agent protocol draft',mode,loop:{count:rounds,intervalMs,durationMs,continueOnError:false},
    continueOnError:false,steps,report:{includeAiSummary:false,includePerformance:false},acceptance:{failOnCrash:false,failOnAnr:false}};
  const serial=validateSerialPlan(script).commands||[];
  validateIpPlan(script);
  return {script,requiresWriteConfirmation:serial.some(c=>c.requiresConfirmation)};
}

function createDraftTools({now=Date.now,preferences=readDesktopPreferences,
  stations=()=>require('./test-stations.cjs').getStationStore().list(),
  serial=queries=>require('./serial.cjs').protocolDraftSnapshot(queries),
  ip=()=>require('./ip-control-ipc.cjs').protocolTaskTarget()}={}) {
  const drafts=new Map(), salt=randomBytes(32);
  let generation=0;
  const hash=v=>createHmac('sha256',salt).update(JSON.stringify(v)).digest('hex').slice(0,32);
  const prune=()=>{for(const [id,d] of drafts)if(now()>=d.expiresAt)drafts.delete(id);};
  const customState=(input,commands)=>input.steps.filter(s=>s.commandId.startsWith('custom-')).map(s=>commands.get(s.commandId)??null);
  const readDesktopDraft=(ref)=>{prune();const item=drafts.get(ref===undefined?[...drafts.keys()].at(-1):ref);
    return item?{draftRef:item.draftRef,expiresAt:item.expiresAt,script:structuredClone(item.script)}:null;};
  async function catalogSearch(a) {
    if(!keys(a,['query','medium','offset','limit','commandId']) || !string(a.query??'',120) || a.commandId!==undefined && !idValid(a.commandId) ||
        a.medium!==undefined && !['rs232','ip-control'].includes(a.medium) || !num(a.offset??0,0,10000) || !num(a.limit??15,1,30))return err('DRAFT_INVALID_ARGUMENT');
    const catalog=await loadCatalog(preferences), offset=a.offset??0, limit=a.limit??15;
    const term=(a.query||'').normalize('NFKC').toLowerCase().trim();
    const items=[...catalog.commands.values()].filter(c=>(!a.commandId||c.id===a.commandId)&&
      (!term||[c.id,safeLabel(c.name),c.labels?.['en-US'],safeLabel(c.category),c.protocol,c.builtin?c.template:''].join(' ').normalize('NFKC').toLowerCase().includes(term)) &&
      (a.medium!=='ip-control'||compileQuery(c.id)));
    return {ok:true,customCatalogAvailable:catalog.customCatalogAvailable,total:items.length,
      items:items.slice(offset,offset+limit).map(c=>({...descriptor(c),...catalog.provenance(c.id)})),
      nextOffset:offset+limit<items.length?offset+limit:null};
  }
  async function prepare(a) {
    const owner=generation, catalog=await loadCatalog(preferences);
    if(owner!==generation)return err('DRAFT_SERVICE_CHANGED');
    const result=makeScript(a,catalog);
    const draftRef=randomUUID(), expiresAt=now()+TTL, definitions=hash(customState(a,catalog.commands));
    if(drafts.size>=8)drafts.delete(drafts.keys().next().value);
    const sources=[...new Set(a.steps.flatMap(s=>s.readback?[s.commandId,s.readback.queryId]:[s.commandId]))]
      .map(id=>({commandId:id,...catalog.provenance(id)}));
    const item={...result,draftRef,expiresAt,definitions,sources};
    drafts.set(draftRef,item);
    return {ok:true,draftRef,expiresAt,executed:false,saved:false,mode:item.script.mode,name:safeLabel(item.script.name),rounds:item.script.loop.count,
      ...(item.script.mode==='stress' && {durationMs:item.script.loop.durationMs,intervalMs:item.script.loop.intervalMs}),
      definitionSources:sources,requiresWriteConfirmation:item.requiresWriteConfirmation,steps:a.steps.map((s,i)=>({number:i+1,medium:s.medium,commandId:s.commandId,
        ...(s.parameters && {parameters:{...s.parameters}}),
        ...(s.readback && {readback:{queryId:s.readback.queryId,format:s.readback.format,rows:s.readback.rows.map((r,j)=>({row:j+1,parameters:r.parameters,expected:r.expected}))}})})),
      nextAction:tr('先调用 station_preflight，再到测试中心的任务库载入并审阅草案；此次操作不会运行测试。')};
  }
  async function preflight(a) {
    const uuid=v=>typeof v==='string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v);
    if(!keys(a,['draftRef','stationId','expectedTargetRef']) || a.stationId!==undefined && !uuid(a.stationId) ||
        a.draftRef!==undefined && !uuid(a.draftRef) || a.expectedTargetRef!==undefined && (!string(a.expectedTargetRef,32)||!/^[a-f\d]{32}$/.test(a.expectedTargetRef))) return err('DRAFT_INVALID_ARGUMENT');
    const d=drafts.get(a.draftRef); if(a.draftRef && !d)return err('DRAFT_EXPIRED_OR_UNKNOWN');
    let profiles=null;try{profiles=await stations();}catch{/* Never enumerate ports to recover. */}
    const available=(profiles||[]).map(p=>({stationId:p.id,name:safeLabel(p.name),revision:p.revision,serial:!!p.serial,ip:!!p.ip}));
    const checkedAt=new Date(now()).toISOString();
    if(!d)return {ok:true,stations:available,checkedAt,status:'UNKNOWN',reason:'DRAFT_REQUIRED',executed:false};
    const rs=d.script.steps.filter(s=>s.type==='rs232Query'), hasIp=d.script.steps.some(s=>s.type==='ipControlQuery');
    const registration=rs.filter(s=>s.rs232CommandId.startsWith('custom-')).map(s=>({commandId:s.rs232CommandId}));
    const unknown = [], extra=[];
    if(registration.length && hash(customState({steps:registration},(await loadCatalog(preferences)).commands))!==d.definitions)extra.push('DRAFT_PROTOCOL_CHANGED');
    let serialState=null,ipState=null;
    if(rs.length)try{serialState=serial(pendingCheckSteps(rs));if(!serialState)unknown.push('DRAFT_SERIAL_UNKNOWN');}catch{unknown.push('DRAFT_SERIAL_UNKNOWN');}
    if(hasIp)try{ipState=ip();}catch{unknown.push('DRAFT_IP_UNKNOWN');}
    if(!profiles && a.stationId)unknown.push('DRAFT_STATION_UNKNOWN');
    const observed=serialState?.inventory;
    const connectionKey=(s,i)=>hash([s?.sessionId,s?.status,s?.config,s?.busy,s?.blockedCommandIds,
      ipBinding(i),i?.busy,i?.usedKeys,i?.reused]);
    const before=connectionKey(serialState?.connection,ipState);
    const result=await inspectTaskRun({script:d.script,deviceIds:[],serialSessionId:serialState?.connection?.sessionId,stationId:a.stationId??''},{
      listDevices:()=>{throw Error('Protocol-only drafts must not request device discovery');},getIpTarget:()=>ipState,
      getSerialConnection:()=>serialState?.connection,getStation:id=>(profiles||[]).find(p=>p.id===id),
      getStationPorts:()=>{if(!observed || now()-observed.observedAt>PORT_AGE || observed.observedAt>now())throw Error('unobserved inventory'); return observed.ports;},
    });
    const station=(profiles||[]).find(p=>p.id===a.stationId);
    const targetRef=hash([d.draftRef,a.stationId||null,station?.revision||null,serialState?.connection?.sessionId||null,serialState?.connection?.config||null,
      ipBinding(ipState),result.station?.signature||null]);
    if(!unknown.length) {
      try {
        if (connectionKey(rs.length?serial(pendingCheckSteps(rs))?.connection:null,hasIp?ip():null)!==before) extra.push('DRAFT_TARGET_CHANGED');
      } catch { extra.push('DRAFT_TARGET_CHANGED'); }
    }
    if(a.expectedTargetRef && targetRef!==a.expectedTargetRef)extra.push('DRAFT_TARGET_CHANGED');
    const issues=[...new Set([...result.issues.map(x=>x.code),...unknown,...extra])]
      .filter(c=>!(c==='TASK_SERIAL_DISCONNECTED'&&unknown.includes('DRAFT_SERIAL_UNKNOWN')) && !(c==='TASK_IP_CHANGED'&&unknown.includes('DRAFT_IP_UNKNOWN')) &&
        !(c==='TASK_STATION_MISSING'&&unknown.includes('DRAFT_STATION_UNKNOWN')))
      .map(code=>({code,action:fixes[code]?.()||tr('运行前先在测试中心检查对应步骤或连接，再重新预检。')}));
    const indeterminate=new Set(['TASK_STATION_SERIAL_READ',...unknown]);
    const status=issues.some(i=>!indeterminate.has(i.code))?'BLOCKED':issues.length?'UNKNOWN':'PASS';
    if(drafts.get(d.draftRef)!==d || now()>=d.expiresAt)return err('DRAFT_EXPIRED_OR_UNKNOWN');
    return {ok:true,status,checkedAt,targetRef,scope:a.stationId?'selected-station':'current-connections',stations:available,stationId:a.stationId||null,
      targets:{serial:rs.length?{status:serialState?.connection?.status||'unknown',port:/^COM\d+$/i.test(serialState?.connection?.path||'')?serialState.connection.path:null,
        inventoryObservedAt:observed?new Date(observed.observedAt).toISOString():null}:null,
        ip:hasIp?{mode:ipState?.mode||null,status:ipState?.status||'disconnected',port:ipState?.port||null}:null},
      definitionSources:d.sources,requiresWriteConfirmation:d.requiresWriteConfirmation,issues,executed:false,runAuthorized:false};
  }
  async function call(name,args={}) {
    prune();
    try {
      if(name==='protocol_catalog_search')return await catalogSearch(args);
      if(name==='test_draft_prepare')return await prepare(args);
      if(name==='station_preflight')return await preflight(args);
      return err('DRAFT_UNKNOWN_TOOL');
    }catch(e){const code=typeof e.code==='string' && /^(?:RS232_|DRAFT_|TASK_)[A-Z_]+$/.test(e.code)?e.code:'DRAFT_UNAVAILABLE';
      return err(code,{action:fixes[code]?.()||tr('请核对协议目录或测试中心的草案设置，再重试预览。'),
        ...(Number.isSafeInteger(e.stepIndex)?{stepIndex:e.stepIndex}:{}),...(Number.isSafeInteger(e.caseNumber)?{caseNumber:e.caseNumber}:{})});}
  }
  return {tools,call,readDesktopDraft,clear:()=>{generation++;drafts.clear();}};
}
module.exports={...createDraftTools(),createDraftTools};
