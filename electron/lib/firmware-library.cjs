'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWriteAsync } = require('./ai-workspace-store-async.cjs');
const { loadReceipts } = require('./firmware-bisect.cjs');

const limit = 4 * 1024 * 1024;
const invalid = () => { throw Error('invalid-catalog'); };
function field(value, max = 128, optional = false) {
  if (value == null && optional) return '';
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max || /[\x00-\x1f\x7f]/.test(value)) invalid();
  return value.trim();
}

function normalizeBuild(source) {
  if (!source || !['rk', 'mtk'].includes(source.platform) || !/^[a-f0-9]{64}$/i.test(field(source.sha256, 64))) invalid();
  const { order, parent } = source;
  if (!Number.isSafeInteger(order) || order < 1 || !Number.isSafeInteger(parent) || parent < 0 || parent >= order) invalid();
  if (source.available !== undefined && typeof source.available !== 'boolean') invalid();
  if (source.channel && !['test', 'release', 'custom'].includes(source.channel)) invalid();
  const packageName = field(source.packageName, 190, true);
  const version = field(source.version, 100, true);
  if (packageName && (!/^[a-zA-Z]\w*(?:\.\w+)+$/.test(packageName) || !version) || version && !packageName) invalid();
  return {
    platform: source.platform, product: field(source.product), hardware: field(source.hardware),
    order, parent, build: field(source.build, 250), branch: field(source.branch),
    source: field(source.source, 250), sha256: source.sha256.toLowerCase(),
    available: source.available ?? true, channel: source.channel || 'test',
    packageName, version, issues: field(source.issues, 250, true), fallback: field(source.fallback, 250, true),
  };
}
const family = row => JSON.stringify([row.platform, row.product, row.hardware]);
function versionDelta(row,parent,inventory) {
  if(!parent)return null;
  const keys=['branch','channel','packageName','version','issues','fallback','source'];
  const result={parent:parent.build,sha256:parent.sha256,fields:keys.filter(key=>row[key]!==parent[key])};
  const previous=inventory?.[parent.sha256],after=inventory?.[row.sha256];
  if(!Array.isArray(previous)||!Array.isArray(after))return result;
  const project=members=>{
    const entries=new Map();
    for(const part of members){
      if(!part?.name||typeof part.name!=='string'||!Number.isSafeInteger(part.bytes)||part.bytes<0||
        !/^[0-9a-f]{64}$/.test(part.sha256)||entries.has(part.name))invalid();
      entries.set(part.name,part);
    }
    return entries;
  };
  const old=project(previous),next=project(after);
  result.changes=[];
  for(const [key,part] of next) {
    if(!old.has(key))result.changes.push({key,type:'added',bytes:part.bytes});
    else if(old.get(key).sha256!==part.sha256)result.changes.push({key,type:'changed',bytes:part.bytes-old.get(key).bytes});
  }
  for(const [key,part] of old)if(!next.has(key))result.changes.push({key,type:'removed',bytes:-part.bytes});
  return result;
}
function mergeBuilds(items, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 500) invalid();
  const next = new Map(items.map(row => [row.sha256, row]));
  for (const input of changes) {
    const row = normalizeBuild(input);
    const previous = next.get(row.sha256);
    if (previous && (family(previous) !== family(row) ||
        ['build', 'branch', 'order', 'parent'].some(key => previous[key] !== row[key]))) invalid();
    next.set(row.sha256, row);
  }
  if (next.size > 500) invalid();
  const orders = new Set(), names = new Set();
  for (const row of next.values()) {
    const order = family(row) + row.order;
    const name = family(row) + row.build;
    if (orders.has(order) || names.has(name) || row.fallback === row.build) invalid();
    orders.add(order); names.add(name);
  }
  return [...next.values()].sort((a,b) => b.order - a.order);
}

function receiptSummary(row, records) {
  const evidence=value=>typeof value==='string'?value.slice(0,250):'';
  // A catalog is descriptive, not a source of test outcomes. A missing
  // hardware/USB proof, cancelled launch or incomplete check is never a pass.
  const hits = records.filter(item => item.schemaVersion === 1 && item.source === 'real' &&
    item.platform === row.platform && item.product === row.product && item.sha256 === row.sha256 &&
    item.write === 'written').sort((a,b) => b.writtenAt - a.writtenAt);
  const counts = { pass:0, fail:0, unknown:0 };
  const runs = [];
  for (const item of hits) {
    const proven = item.phase === 'done' && item.boot === 'pass' && item.proof?.source === 'usb-station-product'
      && item.proof.hardware === row.hardware && item.request?.build === row.build;
    const matches = !row.packageName || (item.request?.packageName === row.packageName && item.request?.version === row.version);
    const status = !proven || !matches ? 'unknown' : item.functional === 'fail' ? 'fail'
      : item.functional === 'pass' && item.checks?.build?.actual === row.build && item.checks.build.status === 'pass'
        && (!row.packageName || item.checks?.app?.actual === row.version && item.checks.app.status === 'pass') ? 'pass' : 'unknown';
    counts[status]++;
    if (runs.length < 20) runs.push({ runId:item.runId, stationId:item.stationId, writtenAt:item.writtenAt,
      boot:item.boot, bootMs:item.bootMs, status,
      actual:evidence(item.checks?.build?.actual), app:evidence(item.checks?.app?.actual),
      hardware:evidence(item.proof?.hardware) });
  }
  return { counts, runs };
}

function createLibraryHandler({ active, selection, directory, digest }) {
  let busy = false;
  return async (platform, input, frame, owner) => {
    if (busy) return {ok:false, code:'busy'};
    busy = true;
    try {
      const root = directory();
      const file = path.join(root, 'firmware-library.v1.json');
      const current = () => !owner.isDestroyed() && owner.webContents.mainFrame === frame;
      let data = {version:1, revision:0, items:[]};
      try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) invalid();
        data = JSON.parse(await fs.readFile(file, 'utf8'));
        if (data.version !== 1 || !Number.isSafeInteger(data.revision) || !Array.isArray(data.items)) invalid();
        if (data.items.length) data.items = mergeBuilds([], data.items);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (input.action !== 'list') {
        if (active() || input.revision !== data.revision || !current()) return {ok:false,code:'changed'};
        if (input.action === 'import') {
          if (input.manifest?.platform !== platform || !Array.isArray(input.manifest.builds)) invalid();
          const {product, hardware, builds} = input.manifest;
          data.items = mergeBuilds(data.items, builds.map(row => ({...row, product, hardware, platform})));
        } else if (input.action === 'register') {
          const selected = selection(platform);
          if (!selected || selected.id !== input.firmwareId || selected.frame !== frame) invalid();
          const read = digest || require('./firmware-direct-receipt.cjs').prepareDirectFirmware;
          const members=[];
          const result = await read(platform, selected.filePath,{onMember:part=>members.push(part)});
          if (!current() || active() || selection(platform) !== selected) return {ok:false,code:'changed'};
          data.items = mergeBuilds(data.items, [{...input.build, source:path.basename(selected.filePath), platform, sha256:result.sha256}]);
          if(members.length){
            data.components??={};
            data.components[result.sha256]=members;
          }
        } else if (input.action === 'remove') {
          const items = data.items.filter(row => row.platform !== platform || row.sha256 !== input.sha256);
          if (items.length !== data.items.length - 1) invalid();
          data.items = items;
          if(data.components)delete data.components[input.sha256];
        } else invalid();
        data.revision++;
        const json = JSON.stringify(data);
        if (Buffer.byteLength(json) > limit || !current()) invalid();
        await atomicWriteAsync(file, json);
      }
      let receipts = [], missing = false;
      if (input.details) {
        try { receipts = await loadReceipts(root); }
        catch { missing = true; }
      }
      const versions=new Map(data.items.map(item=>[family(item)+item.order,item]));
      return {ok:true, revision:data.revision, missing, items:data.items.filter(row => row.platform === platform)
        .map(row => input.details ? {...row, ...receiptSummary(row, receipts),
          delta:versionDelta(row,versions.get(family(row)+row.parent),data.components)} : row)};
    } catch { return {ok:false,code:'invalid'}; }
    finally { busy = false; }
  };
}
module.exports = { createLibraryHandler, mergeBuilds, receiptSummary, versionDelta };
