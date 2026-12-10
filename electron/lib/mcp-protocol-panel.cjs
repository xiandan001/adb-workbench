'use strict';
const { createHash } = require('node:crypto');
const { capture } = require('./task-protocol-review.cjs');
const { redactWorkspaceText } = require('./ai-workspace-redaction.cjs');
const { tr } = require('./localization.cjs');

const tools = [{ name:'protocol_panel_review',
  annotations:{ readOnlyHint:true,destructiveHint:false,openWorldHint:false }, inputSchema:{type:'object',additionalProperties:false,
    required:['medium'],properties:{medium:{type:'string',enum:['rs232','ip-control']},limit:{type:'integer',minimum:1,maximum:20,default:1},
      sourceRef:{type:'string',maxLength:40},transactionId:{type:'integer',minimum:1}}}}];
function call(name, args, read = (medium,limit,id) => (medium === 'rs232' ? require('./serial.cjs') : require('./ip-control-ipc.cjs')).readProtocolPanel(limit,id)) {
  if (name !== tools[0].name || !args || !['rs232','ip-control'].includes(args.medium) ||
      Object.keys(args).some(k => !Object.hasOwn(tools[0].inputSchema.properties,k)) ||
      args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 20) ||
      args.sourceRef !== undefined && (typeof args.sourceRef !== 'string' || !/^panel-[a-f\d]{24}$/.test(args.sourceRef)) ||
      args.transactionId !== undefined && (!args.sourceRef || !Number.isSafeInteger(args.transactionId) || args.transactionId < 1)) return {ok:false,code:'INVALID_PANEL_QUERY'};
  const panel = read(args.medium,args.limit ?? 1,args.transactionId);
  const sourceRef = panel?.sessionId ? 'panel-'+createHash('sha256').update(JSON.stringify([args.medium,panel.sessionId])).digest('hex').slice(0,24) : null;
  if (args.sourceRef && sourceRef !== args.sourceRef) return {ok:false,code:'SOURCE_CHANGED'};
  if (!panel?.rows.length) {
    if (args.transactionId) return {ok:false,code:'TRANSACTION_NOT_RETAINED'};
    return {ok:true,medium:args.medium,source:'panel-buffer',outcome:'no_records',stop:true,transactions:[],
      action:tr('当前面板没有可复核的事务。直接报告无记录，不改查日志、压测或证据包。')};
  }
  return {ok:true,sourceRef,medium:args.medium,source:'panel-buffer',transactions:panel.rows.map(e => {
    const row = e.transaction, status = row.writeState === 'written' && e.rx && ['pass','fail'].includes(row.replyCheck?.status) ? row.replyCheck.status :
      row.status === 'timeout' ? (e.ack ? 'final-timeout' : 'timeout') : e.ack && !e.rx ? 'acknowledged' : 'unverified';
    const result = capture({commandId:row.commandId,title:row.commandName ? redactWorkspaceText(row.commandName) : null},e,status);
    return {...result, transactionId:row.id, protocol:row.protocol === 'tcl' ? 'tcl' : e.tx?.hex?.startsWith('FE') ? 'xbhcmd' : result.protocol,
      recordIds:{tx:e.tx?.id ?? null,ack:e.ack?.id ?? null,completion:e.completion?.id ?? null,
        rx:result.rx ? e.rx.id : null, observedRx:result.observedRx ? e.rx.id : null}};
  })};
}
module.exports = {tools,call};
