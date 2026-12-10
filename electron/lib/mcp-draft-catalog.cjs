'use strict';
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const catalog = require('./rs232-protocol-catalog.json');
const tcl = require('./rs232-protocol-tcl.json');
const policy = require('./task-rs232-policy.json');
const singles = require('./task-rs232-single.json');
const { createProtocolCodec } = require('./rs232-frame-codec.mjs');
const { normalizeProtocolPreferences, normalizeProtocolParameterOverrides, RS232_PROTOCOL_PREFS_KEY, RS232_PROTOCOL_PREFS_LIMIT } = require('./rs232-protocol-preferences.cjs');
const { compileQuery,compileTaskCommand } = require('./task-rs232.cjs');
const { redactWorkspaceText } = require('./ai-workspace-redaction.cjs');

const builtins = new Map([...catalog.commands,...tcl.commands.map(c=>({...c,protocol:'tcl'}))].map(c=>[c.id,c]));
const fail = code => { throw Object.assign(new Error(code),{code}); };
const codec = createProtocolCodec({builtins,fail,normalizeProtocolParameterOverrides,signature:catalog.format.signature});
const safeLabel = value => typeof value === 'string' ? redactWorkspaceText(value.slice(0,256)).replace(/[\p{C}]/gu,' ').slice(0,120) : '';
// Only read this app-owned protocol setting in the trusted local main document. No caller-supplied script, key or path.
async function readDesktopPreferences() {
  const ctx=require('./app-context.cjs'), owner=ctx.getMainWindow();
  if (!owner || owner.isDestroyed()) return null;
  const frame=owner.webContents.mainFrame;
  const expected=pathToFileURL(path.join(require('electron').app.getAppPath(),'dist/index.html')).href;
  const current=()=>{ if (owner.isDestroyed() || owner.webContents.mainFrame!==frame) return false;
    const url=new URL(frame.url); url.hash=''; return url.href===expected || ctx.isDev && url.href==='http://localhost:5173/'; };
  if (!current()) return null;
  let timer;
  try {
    const code=`(()=>{const s=localStorage.getItem(${JSON.stringify(RS232_PROTOCOL_PREFS_KEY)});return s===null?'':s.length<=${RS232_PROTOCOL_PREFS_LIMIT}?s:null})()`;
    const value=await Promise.race([frame.executeJavaScript(code),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),1500);timer.unref?.();})]);
    if (!current() || typeof value!=='string' || Buffer.byteLength(value)>RS232_PROTOCOL_PREFS_LIMIT) return null;
    return value ? JSON.parse(value) : {version:1,overrides:[],removed:[]};
  } finally { clearTimeout(timer); }
}

async function loadCatalog(preferences) {
  let prefs; try { const raw=await preferences(); if (raw) prefs=normalizeProtocolPreferences(raw); } catch { /* Built-ins remain available. */ }
  // Task Center always compiles built-in IDs against their published wire definitions, not manual UI overrides.
  const commands=new Map(builtins);
  for (const c of prefs?.overrides || []) if (!builtins.has(c.id)) commands.set(c.id,c);
  const overridden=new Set((prefs?.overrides || []).map(c=>c.id)), removed=new Set(prefs?.removed || []);
  function provenance(id) {
    if (!builtins.has(id)) return { definitionSource:'desktop-custom',manualPanelState:'custom' };
    return { definitionSource:'published-catalog',manualPanelState:!prefs?'unknown':removed.has(id)?'removed':overridden.has(id)?'overridden':'original' };
  }
  return { commands,customCatalogAvailable:!!prefs,provenance };
}

function descriptor(c) {
  const lookup=builtins.has(c.id), single=singles[c.id], ip=Boolean(compileQuery(c.id));
  let params=[]; let usable=true;
  try { params=codec.getProtocolParameters(c); }
  catch { usable=false; }
  const inspectable=single?.kind==='receive' || !c.referenceOnly && !c.needsReview && !c.hazardous && !['raw','review'].includes(single?.kind);
  const serial=!!(usable && (lookup ? (inspectable || ip) && (single || ['read','write'].includes(policy[c.id])) : c.reviewed && c.replyCheck));
  return {commandId:c.id,name:safeLabel(c.name),category:safeLabel(c.category),builtin:lookup,
    protocol:c.protocol==='tcl' || (!lookup && /^AA\s/i.test(c.template))?'tcl':'xbhcmd',
    rs232Draft:serial,ipQuery:ip,effect:lookup?policy[c.id]||'manual':'write',singleOnly:!!(single && !single.repeatable),
    parameters:params.map(p=>({key:p.key,type:p.type,label:safeLabel(p.label),
      ...Object.fromEntries(['min','max','minBytes','maxBytes'].filter(k=>Number.isFinite(p[k])).map(k=>[k,p[k]])),
      ...(p.options?.length?{options:p.options.map(o=>({value:o.value,label:safeLabel(o.label)}))}:{})}))};
}

function buildSerial(c,params) {
  const d=descriptor(c), query=compileQuery(c.id);
  if (!d.rs232Draft) fail('DRAFT_COMMAND_NOT_REVIEWED');
  if (query && !Object.keys(params).length) return {rs232CommandId:c.id};
  const hex=singles[c.id]?.kind==='receive' && !Object.keys(params).length?'':codec.buildProtocolCommand(c,params).hex.replace(/\s/g,'');
  const snapshot={id:c.id,hex,...(!d.builtin && {name:c.name,replyCheck:c.replyCheck})};
  if (!compileTaskCommand({type:'rs232Query',rs232CommandId:c.id,rs232Command:snapshot})) fail('DRAFT_COMMAND_NOT_ALLOWED');
  return {rs232CommandId:c.id,rs232Command:snapshot};
}
module.exports={readDesktopPreferences,loadCatalog,descriptor,buildSerial,fail,safeLabel};
