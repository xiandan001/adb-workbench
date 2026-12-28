import { tr } from './i18n.js';
// Project and investigation notes are local. References resolve through the
// existing viewers; an imported file never carries paths or executable actions.
export const phases = ['new', 'reproduced', 'not-reproduced', 'review', 'retest', 'not-seen', 'closed'];
export const phaseLabel = phase => ({
  new:tr('待排查'), reproduced:tr('已复现'), review:tr('分析中'), retest:tr('等待复测'), closed:tr('已解决'),
  'not-reproduced':tr('未复现'), 'not-seen':tr('复测未命中'),
})[phase];
export const linkKinds = ['history', 'casebook', 'task', 'artifact', 'trace', 'reproduction','saved-log'];
const fields = ['project','title','deviceId','packageName','firmware','owner','notes','cause','observed','excluded','next','verification'];
const clean = (value, max = 180) => typeof value === 'string' ? value.slice(0,max).replace(/(?![\t\n\r])\p{Cc}/gu, '') : '';
export function issueLink(record) {
  const {kind,id,line} = record?.destination || {};
  if (!linkKinds.includes(kind) || typeof id !== 'string' || !id || id.length > 200) throw Error('link');
  if (kind==='saved-log' && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) throw Error('link');
  const located=kind==='saved-log'&&Number.isSafeInteger(line)&&line>0&&line<=50000;
  return { kind, id, ...(located&&{line}), title: clean(record.title || id), createdAt: clean(record.createdAt,40) };
}
export function issueRecord(value, previous, now = Date.now()) {
  if (!value || !clean(value.title).trim() || !phases.includes(value.phase)) throw Error('issue');
  const item = { id: previous?.id || crypto.randomUUID(), created: previous?.created ?? now, updated: now, phase: value.phase };
  for (const key of fields) item[key] = clean(value[key], ['notes','cause','observed','excluded','next','verification'].includes(key)?8000:240);
  item.title = item.title.trim();
  item.project = item.project.trim();
  item.links = (value.links || []).map(link => issueLink({ ...link, destination: link }));
  if (item.links.length > 1000) throw Error('links');
  return item;
}
export function linkToIssue(issue, record) {
  const link = issueLink(record);
  const rest = issue.links.filter(other => other.id !== link.id || other.kind !== link.kind);
  return { ...issue, links: [link,...rest] };
}
export function importIssue(text) {
  const data = JSON.parse(text);
  if (data?.type !== 'veylo.problem.v1') throw Error('format');
  return issueRecord(data.issue);
}
export function exportIssue(issue) {
  return JSON.stringify({type:'veylo.problem.v1',issue:issueRecord(issue,issue,issue.updated)},null,2);
}

let opened;
function connect() {
  if (!opened) opened = new Promise((resolve,reject) => {
    const request = indexedDB.open('veylo.workbench',2);
    request.onupgradeneeded = event => {
      if(!event.oldVersion)request.result.createObjectStore('issues',{keyPath:'id'});
      request.result.createObjectStore('restore',{keyPath:'key'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => { opened = undefined; throw error; });
  return opened;
}

async function transaction(mode, action,table='issues') {
  const db = await connect();
  return new Promise((resolve,reject) => {
    const tx = db.transaction(table,mode);
    const request = action(tx.objectStore(table));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
  });
}
export async function issues() {
  return (await transaction('readonly',store=>store.getAll())).sort((a,b)=>b.updated-a.updated);
}
export async function recoveryList() {
  return (await transaction('readonly',store=>store.getAll(),'restore')).sort((a,b)=>b.at-a.at);
}
export function saveDraft(key,issue){
  return transaction('readwrite',store=>store.put({key:'draft:'+key,issue,at:Date.now()}),'restore');
}
export async function forgetDraft(key){
  await transaction('readwrite',store=>store.delete(key),'restore');
  window.dispatchEvent(new Event('desk:changed'));
}
async function editIssue(id,next,draftKey){
  const db=await connect();
  await new Promise((resolve,reject)=>{
    const tx=db.transaction(['issues','restore'],'readwrite');
    const items=tx.objectStore('issues'),backups=tx.objectStore('restore');
    const current=items.get(id);
    current.onsuccess=()=>{
      if(current.result){
        // Keep the last pre-edit or pre-delete version in the same transaction.
        backups.put({key:'backup:'+id,issue:current.result,at:Date.now()});
      }
      if(next)items.put(next);else items.delete(id);
      if(draftKey)backups.delete('draft:'+draftKey);
      if(!next)backups.delete('draft:'+id);
    };
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
  });
  window.dispatchEvent(new Event('desk:changed'));
}
export async function writeIssue(value, previous,draftKey) {
  const next = issueRecord(value,previous);
  await editIssue(next.id,next,draftKey);
  return next;
}
export async function eraseIssue(id) {
  await editIssue(id,null);
}

const hasCapture=(item,id)=>item.links.some(ref=>ref.kind==='reproduction'&&ref.id===id);
export function captureOwners(list,session,issueId){
  const eligible=list.filter(item=>!item.deviceId||item.deviceId===session.deviceId);
  if(issueId){
    const owner=eligible.find(item=>item.id===issueId);
    if(!owner)throw Error('issue-target');
    return [owner];
  }
  const direct=eligible.filter(item=>hasCapture(item,session.id));
  return direct.length||!session.retestOf?direct:eligible.filter(item=>hasCapture(item,session.retestOf));
}

// A link is evidence, not a verdict. Never infer ownership from edit order.
export async function attachCapture(session,issueId){
  const choices=captureOwners(await issues(),session,issueId);
  if(choices.length>1)throw Error('issue-ambiguous');
  const [owner]=choices;
  if(owner&&hasCapture(owner,session.id))return owner;
  const base=owner||{title:session.title,deviceId:session.deviceId,phase:'new',links:[]};
  if(!owner&&session.retestOf)base.links=[{title:session.title,kind:'reproduction',id:session.retestOf}];
  const linked=linkToIssue(base,{title:session.title,createdAt:new Date(session.startedAt).toISOString(),
    destination:{kind:'reproduction',id:session.id}});
  const saved=await writeIssue(linked,owner);
  window.dispatchEvent(new CustomEvent('desk:capture-linked',{detail:saved}));
  return saved;
}
