'use strict';
const { writeWorkbook } = require('./task-xlsx.cjs');
const {stepOutcome,roundOutcome}=require('./rs232-task-outcomes.mjs');
const { metrics } = require('./task-stress-review.cjs');
const { runDuration } = require('./task-run-comparison.mjs');
const { tr } = require('./localization.cjs');

async function exportStress(root,record,destination) {
  const categories={timeout:tr('回包超时'),mismatch:tr('校验失败'),unverified:tr('无法判定'),cancelled:tr('已取消'),other:tr('其他')};
  const status=value=>({ success:tr('成功'),failed:tr('失败'),cancelled:tr('已取消'),acknowledged:tr('已接收'),
    pass:'PASS',fail:'FAIL',unverified:tr('未验证') })[value]||value;
  const definitions=new Map(record.scriptSteps?.map(s=>[s.id,s])||[]);
  return writeWorkbook(destination, async sheet=>{
    const summary=sheet(tr('压测概览'),[[tr('指标'),34],[tr('数值'),64]]);
    const key=[[tr('设备'),26],[tr('轮次'),10]];
    const rounds=sheet(tr('逐轮结果'),[...key,[tr('状态'),14],[tr('开始时间'),29],[tr('结束时间'),29],[tr('耗时 (ms)'),16],[tr('失败类型'),28],[tr('告警'),48]]);
    const stepKey=[...key,[tr('步骤 ID'),24],[tr('步骤名称'),30]];
    const steps=sheet(tr('步骤明细'),[...stepKey,[tr('类型'),20],[tr('状态'),14],[tr('耗时 (ms)'),16],[tr('失败类型'),18],[tr('错误信息'),54]]);
    const cases=sheet(tr('参数与读回'),[...stepKey,[tr('参数行'),12],[tr('格式'),14],[tr('期望值'),28],[tr('实测值'),28],[tr('动作'),16],[tr('读回'),16],[tr('结果'),14]]);
    const protocol=sheet(tr('协议回包'),[...stepKey,[tr('参数行'),12],[tr('通道'),16],[tr('协议'),15],[tr('命令 ID'),22],
      [tr('命令名称'),28],[tr('动作'),14],[tr('请求参数 (HEX)'),39],['TX',42],['ACK',26],[tr('完成帧'),26],[tr('最终回包 RX'),42],
      [tr('未关联 RX'),36],[tr('期望值'),30],[tr('实测值'),30],[tr('结果'),16],[tr('事务状态'),22],[tr('耗时 (ms)'),15],[tr('参数行结果'),16],[tr('截断'),12]]);
    const groups=sheet(tr('失败统计'),[[tr('失败类型'),22],[tr('涉及轮次'),16],[tr('首次轮次'),14],[tr('末次轮次'),14]]);
    const bounds={};
    const m=await metrics(root,record,async(row,items,errors)=>{
      const id=[row.deviceId,row.index];
      for (const reason of errors) {
        const b=bounds[reason] ||= [row.index,row.index];
        b[0]=Math.min(b[0],row.index); b[1]=Math.max(b[1],row.index);
      }
      await rounds([...id,status(roundOutcome(row)),row.startedAt,row.endedAt,runDuration(row),
        [...errors].map(k=>categories[k]).join(' / '),(row.warnings||[]).map(w=>w.detail||w.label||w.type).join('\n')]);
      for (const {step,type} of items) {
        const ref=[...id,step.id,step.label];
        await steps([...ref,step.type||definitions.get(step.id)?.type,status(stepOutcome(step)),runDuration(step),categories[type],step.error]);
        for (const c of step.rs232Cases||[]) await cases([...ref,c.index,c.format,c.expected,c.actual,status(c.actionStatus),status(c.readStatus),status(c.status)]);
      }
      const byId=new Map(items.map(({step})=>[step.id,step.label]));
      for (const t of row.transactions) {
        await protocol([...id,t.stepId,byId.get(t.stepId),t.caseIndex,t.medium,t.protocol,t.commandId,t.title,t.role,t.requestedHex,
          t.tx,t.ack,t.completion,t.rx,t.observedRx,t.expected,t.actual,status(t.status),t.transactionStatus,t.elapsedMs,status(t.caseStatus),t.truncated?'✓':'']);
      }
    });
    for (const [k,n] of Object.entries(m.reasons)) await groups([categories[k],n,...(bounds[k]||[])]);
    for (const pair of [[tr('任务名称'),m.name],[tr('任务 ID'),m.id],[tr('状态'),m.interrupted?tr('任务中断或提前结束'):status(m.unverified&&!m.failed?'unverified':m.status)],
      [tr('固件：{0}',{0:''}),m.firmware.join(' / ')||tr('未记录')],
      [tr('基准资格'),m.baselineIssues.length ? m.baselineIssues.join(' · ') : tr('可作为基准候选')],
      [tr('证据范围'),m.complete?tr('全部轮次'):tr('逐轮证据不完整')],[tr('已导出轮次'),m.rows],
      [tr('开始时间'),m.startedAt],[tr('结束时间'),record.endedAt],[tr('耗时 (ms)'),m.elapsed],[tr('总轮次'),m.total],
      [tr('成功轮次'),m.success],[tr('失败轮次'),m.failed],[tr('未验证轮次'),m.unverified],[tr('未执行轮次'),m.notRun],[tr('取消轮次'),m.cancelled],[tr('协议回包'),m.transactions],
      [tr('最终回包样本'),m.latencies],[tr('平均响应 (ms)'),m.mean],['P95 (ms)',m.p95],
      [tr('说明'),tr('同轮同类仅计一次；仅以有耗时的最终回包统计延迟。')],[tr('原因'),record.stressSummary.reason||record.error]]) await summary(pair);
    await summary([tr('成功率'),m.total?m.success/m.total:null],[0,3]);
    return {complete:m.complete,rows:m.rows,total:m.total};
  });
}
async function exportQuality(report,destination) {
  const rules=report.rules;
  return writeWorkbook(destination,async sheet=>{
    const policy=sheet(tr('准入规则'),[[tr('指标'),32],[tr('数值'),72]]);
    const points=sheet(tr('质量趋势'),[tr('分组'),tr('准入判断'),tr('计划轮次'),tr('总轮次'),tr('成功轮次'),tr('失败轮次'),
      tr('取消轮次'),tr('未覆盖'),tr('成功率'),tr('超时率'),tr('有效样本'),tr('缺失样本'),'P50 (ms)','P95 (ms)',
      tr('硬阻断'),tr('证据完整'),tr('样本达标'),tr('成功率达标'),tr('变化')].map((title,i)=>[title,i?18:40]));
    const runs=sheet(tr('运行明细'),[tr('任务 ID'),tr('工位'),tr('版本'),tr('日期'),tr('机型'),tr('总轮次'),tr('成功轮次'),
      tr('失败轮次'),tr('取消轮次'),tr('未覆盖'),tr('首次轮次'),tr('步骤 ID'),tr('命令 ID'),tr('不可比原因')].map(title=>[title,28]));
    for(const pair of [[tr('规则版本'),rules.revision],[tr('最低成功率 (%)'),rules.minRate],[tr('最小样本数'),rules.minSamples],
      [tr('任务 ID'),report.anchorId],[tr('任务名称'),report.scriptName],[tr('分组'),report.axis],[tr('命令 ID'),report.command],
      [tr('开始日期'),report.from],[tr('结束日期'),report.to],[tr('机型'),report.model]]) await policy(pair);
    const write=row=>runs([row.taskId,row.station,row.firmware,row.date,row.model,row.actual,row.success,row.failed,row.cancelled,
      row.uncovered,row.firstFailure?.round,row.firstFailure?.stepId,row.firstFailure?.commandId,row.issues?.join(' · ')]);
    for(const group of report.groups){
      await points([group.key,group.decision,group.planned,group.actual,group.success,group.failed,group.cancelled,group.uncovered,
        group.rate,group.timeoutRate,group.latencySamples,group.missingLatency,group.p50,group.p95,
        ...['hardBlock','complete','enough','rateMet'].map(key=>String(group.checks[key])),group.flags.join(' / ')]);
      for(const row of group.runs) await write(row);
    }
    for(const row of report.excluded) await write(row);
    return {count:report.groups.length};
  });
}
module.exports={exportStress,exportQuality};
