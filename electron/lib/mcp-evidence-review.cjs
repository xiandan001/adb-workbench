'use strict';
const { getActiveEvidenceReview } = require('./evidence-review.cjs');
const { redactWorkspaceText } = require('./ai-workspace-redaction.cjs');

const idSchema = { type: 'string', maxLength: 64 };
const tools = [
  { name: 'evidence_timeline',
    inputSchema: { type: 'object', additionalProperties: false, properties: { packageRef: idSchema, round:{type:'integer',minimum:1}, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 50 } } } },
  { name: 'evidence_event_context',
    inputSchema: { type: 'object', additionalProperties: false, required: ['packageRef','eventRef'], properties: {packageRef:idSchema,eventRef:idSchema} } },
].map(t => ({ ...t, annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false} }));
const fail = code => ({ok:false,code});
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function valid(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  const shape = tools.find(t => t.name === name)?.inputSchema;
  if (!shape || !Object.keys(args).every(k=>Object.hasOwn(shape.properties,k)) ||
      !((shape.required || []).every(k=>Object.hasOwn(args,k)))) return false;
  if (Object.hasOwn(args,'packageRef') && !(typeof args.packageRef === 'string' && uuid.test(args.packageRef))) return false;
  if (Object.hasOwn(args,'eventRef') && !(typeof args.eventRef === 'string' && args.eventRef.startsWith('ep-') && uuid.test(args.eventRef.slice(3)))) return false;
  if (Object.hasOwn(args,'limit') && !(Number.isSafeInteger(args.limit) && args.limit >= 1 && args.limit <= 50)) return false;
  if (Object.hasOwn(args,'round') && !(Number.isSafeInteger(args.round) && args.round >= 1)) return false;
  return !Object.hasOwn(args,'offset') || Number.isSafeInteger(args.offset) && args.offset >= 0 && (!args.offset || !!args.packageRef);
}

function safe(value, metadata, size=384, targetId) {
  if (typeof value !== 'string') return null;
  let text = redactWorkspaceText(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu,' ')
    .replace(/((?:--)?(?:password|passwd|api[_-]?key|access[_-]?token|secret)\s*(?:[=:]\s*|\s+))(?:"[^"\n]*(?:"|$)|'[^'\n]*(?:'|$)|[^\s,;{}]+)/gim,'$1[redacted]')
    .replace(/\/(?:storage|sdcard|data|tmp|etc)\/[^\s"'<>]*/g,'[path]');
  if (metadata.deviceId) text = text.split(metadata.deviceId).join('[device]');
  if (targetId && metadata.deviceId !== targetId) text = text.split(targetId).join('[device]');
  return text.length <= size ? text : text.slice(0,size-1)+'…';
}
function flightFields(event,metadata) {
  if(metadata.type!=='flight'||!['round','action','protocol'].includes(event.flightKind)||!/^[a-f0-9]{24}$/.test(event.roundRef))return {};
  const link={flightKind:event.flightKind,roundRef:event.roundRef,stepRef:/^[a-f0-9]{24}$/.test(event.stepRef)?event.stepRef:null};
  const tx=event.protocol;
  if(!tx||event.flightKind!=='protocol'||!['rs232','ip-control'].includes(tx.medium)||
    typeof tx.commandId!=='string'||!/^(?:lango|tcl)-\d{3}$/.test(tx.commandId))return link;
  const hex=value=>typeof value==='string'&&/^(?:[A-F0-9]{2}){1,256}$/.test(value)?value:null;
  return {...link,simulated:event.simulated===true,protocol:{commandId:tx.commandId,medium:tx.medium,tx:hex(tx.tx),ack:hex(tx.ack),rx:hex(tx.rx)}};
}
function project(event, metadata) {
  const aligned = Number.isFinite(event.offsetMs);
  const flight = flightFields(event,metadata);
  return {eventRef:event.eventRef, kind:event.kind, source:event.source, status:event.status ?? null, anomaly:event.anomaly === true,
    round:event.round ?? null, offsetMs:aligned ? event.offsetMs : null, timing:aligned ? event.timing : 'unknown',
    label:safe(event.label,metadata,160,event.deviceId), observation:flight.protocol?null:safe(event.detail,metadata,384,event.deviceId), metrics:event.metrics ?? null,
    ...flight,
    ...(event.proofRef && {proofRef:event.proofRef,segment:event.segment}),linkedSources:event.references.length};
}
function journalLine(line) {
  // The JSONL envelope may contain identifiers, device metadata and arbitrary extra properties.
  try {
    const row = JSON.parse(line);
    if (typeof row.text === 'string') return row.text;
    return null;
  } catch { return null; }
}
function excerpt(raw, ref, metadata, targetId) {
  if (raw.unavailable) return { available:false, reason:raw.unavailable };
  const lines = raw.text.split(/\r?\n/), jsonl = /\.jsonl$/i.test(ref.name);
  const selected = lines.slice(0,5).flatMap((line,index)=>{
    const content = jsonl ? journalLine(line) : line;
    return content == null ? [] : [{line:raw.startLine+index, text:safe(content, metadata, 760, targetId)}];
  });
  return { available:selected.length > 0, ...(selected.length ? {} : {reason:'no_text_excerpt'}), lines:selected,
    truncated:raw.truncated || lines.length > 5 || lines.some(line=>line.length > 760 || line.endsWith('…')) };
}

async function call(name, args={}) {
  if (!valid(name,args)) return fail('EVIDENCE_INVALID_ARGUMENT');
  const review = getActiveEvidenceReview();
  if (!review) return fail(args.packageRef ? 'EVIDENCE_REFERENCE_EXPIRED' : 'EVIDENCE_NO_OPEN_PACKAGE');
  const {metadata} = review, packageRef = metadata.id;
  if (args.packageRef && args.packageRef !== packageRef) return fail('EVIDENCE_REFERENCE_EXPIRED');
  const same = () => getActiveEvidenceReview() === review;
  try {
    await review.verify();
    if (!same()) return fail('EVIDENCE_REFERENCE_EXPIRED');
    const timeline = metadata.timeline, events = timeline?.events || [];
    if (name === 'evidence_timeline') {
      const start=args.offset ?? 0, end=start+(args.limit ?? 15);
      const filtered = args.round ? events.filter(row=>row.round===args.round) : events;
      const first = args.round ? filtered.find(row=>row.anomaly) : events.find(row=>row.id === timeline?.firstAnomalyId);
      return {ok:true,packageRef,packageType:metadata.type,title:safe(metadata.title,metadata,140),exportedAt:new Date(metadata.exportedAt).toISOString(),
        fileCount:metadata.files.length,totalEvents:filtered.length,firstAnomalyRef:first?.eventRef || null,
        timelineAvailable:!!timeline, partial:timeline?.partial === true, unalignedSourceCount:timeline?.unaligned?.length || 0,
        events:filtered.slice(start,end).map(row=>project(row,metadata)),nextOffset:end < filtered.length ? end : null};
    }
    const event = events.find(row=>row.eventRef === args.eventRef);
    if (!event) return fail('EVIDENCE_REFERENCE_EXPIRED');
    const aligned = Number.isFinite(event.offsetMs), sources = [];
    const adjacent = earlier => {
      if (!aligned) return [];
      const rows=events.filter(row=>Number.isFinite(row.offsetMs) && (earlier ? row.offsetMs < event.offsetMs : row.offsetMs > event.offsetMs));
      return (earlier ? rows.slice(-2) : rows.slice(0,2)).map(row=>project(row,metadata));
    };
    for (const [index,ref] of event.references.slice(0,4).entries()) {
      // At most one bounded text read per call; media and manifest references stay local.
      const raw = index === 0 ? await review.readEventSource(event,ref) : { unavailable:'open_in_desktop' };
      if (!same()) return fail('EVIDENCE_REFERENCE_EXPIRED');
      sources.push({ member:safe(ref.name.slice('evidence/'.length),metadata,160,event.deviceId), line:ref.line ?? null, seekMs:ref.seekMs ?? null,
        ...excerpt(raw,ref,metadata,event.deviceId) });
    }
    await review.verify();
    return same() ? {ok:true,packageRef,event:project(event,metadata),ordering:aligned ? 'recorded_relative_offsets_only' : 'unknown',
      before:adjacent(true),after:adjacent(false),sources,sourcesTruncated:event.references.length > sources.length,
      partial:timeline.partial, unalignedSourceCount:timeline.unaligned.length} : fail('EVIDENCE_REFERENCE_EXPIRED');
  } catch (error) {
    if (!same()) return fail('EVIDENCE_REFERENCE_EXPIRED');
    if (error?.code === 'EVIDENCE_BUSY') return fail('EVIDENCE_BUSY');
    try { await review.verify(); } catch { return fail('EVIDENCE_PACKAGE_CHANGED'); }
    return fail('EVIDENCE_SOURCE_UNREADABLE');
  }
}
const isCurrent = result => !!result.packageRef && getActiveEvidenceReview()?.metadata.id === result.packageRef;
module.exports = { tools, call, isCurrent };
