import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
import {traceSize} from '../src/shared/performanceTraceView.js';

const read=name=>readFileSync(new URL('../src/components/'+name+'.jsx',import.meta.url),'utf8');

test('a file action survives remount, coalesces duplicates and releases the original report after cancellation',async()=>{
  const source=read('PerformanceTrace');
  const block=source.slice(source.indexOf('let fileInFlight'),source.indexOf('export default function PerformanceTrace('));
  const tasks=runInNewContext(block+'\n({beginFileTask,current:()=>fileInFlight})',{});
  const response=Promise.withResolvers();
  const report={id:'old'},selection={focus:4};
  const task=tasks.beginFileTask(()=>response.promise,'import',{scene:'ui'},report,selection,[report]);
  assert.equal(tasks.current(),task);
  assert.equal(tasks.beginFileTask(assert.fail,'import'),task);
  assert.equal(task.report,report);
  assert.equal(task.selection,selection);
  response.resolve({cancelled:true});
  assert.equal((await task.result).data.cancelled,true);
  assert.equal(tasks.current(),null);
});

test('trace byte updates only poll while mounted, never overlap and cancel the displayed task by ID',async()=>{
  const source=read('PerformanceTraceProgress').replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
  const compiled=transformSync('PerformanceTraceProgress.jsx',source,{jsx:{runtime:'classic',pragma:'jsx'}});
  const slots=[],calls=[],timers=new Set();
  let cursor=0,effect;
  const renderProgress=runInNewContext(compiled.code+'\nPerformanceTraceProgress',{
    FileInput:'file',X:'x',traceSize,tr:s=>s,useLocale(){},jsx:(type,props,...children)=>({type,props,children}),
    useState(initial){const i=cursor++;if(!(i in slots))slots[i]=initial;return [slots[i],next=>{slots[i]=next;}];},
    useEffect(fn){effect=fn;},
    setTimeout(fn){timers.add(fn);return fn;},clearTimeout:fn=>timers.delete(fn)
  });
  const tick=()=>{const [next]=timers;timers.delete(next);return next();};
  const first=Promise.withResolvers(),last=Promise.withResolvers();
  const request=(action,args)=>{
    calls.push([action,args?.id]);
    return action==='cancel'?{cancelled:true}:calls.length===1?first.promise:last.promise;
  };
  const draw=()=>{cursor=0;return renderProgress({request,task:{action:'import'}});};
  assert.equal(draw(),null);
  const dispose=effect();
  assert.equal(calls.length,0);
  const pending=tick();
  assert.equal(timers.size,0);
  first.resolve({operation:'import',stage:'reading',id:'job',processed:2**30,total:2**31,cancelable:true});
  await pending;
  const [,stats,cancel]=draw().children;
  assert.equal(stats.props.className,'wb-progress-body');
  assert.equal(stats.children.find(row=>row?.type==='progress').props.value,0.5);
  await cancel.props.onClick();
  assert.deepEqual(calls,[['progress',undefined],['cancel','job']]);
  assert.equal(draw().children.find(child=>child?.props?.['data-trace-cancel']).props.disabled,true);
  const late=tick();
  dispose();
  last.resolve(null);
  await late;
  assert.equal(timers.size,0);
});
