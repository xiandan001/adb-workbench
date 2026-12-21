import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'rolldown/utils';
import { connectionTarget } from '../src/shared/deviceDiscovery.js';
import { matchesIdeBaseline, preferredIdeBaseline } from '../src/shared/ideBaseline.js';

const device = { id: 'D1', proof: { assetKey: 'board-A' } };
const conditions = { assetKey: 'board-A', packageName: 'com.app' };
const row = { id:'legacy', deviceId:'D1', status:'completed', conditions };
const pick = (rows, baselineId) => preferredIdeBaseline(rows, device, 'com.app', 'Alpha', baselineId);

test('IDE never defaults to an unrelated capture, even one requested by a stale handoff', () => {
  const unrelated = [
    { deviceId:'D2' }, { projectName:'Beta' }, { status:'interrupted' }, { status:'recording' },
    { automatic:true }, { unsaved:true }, { conditions:{} }, { conditions:{...conditions, assetKey:'board-B'} },
    { conditions:{...conditions, packageName:'com.other'} },
  ].map((entry, i) => ({ ...row, ...entry, id:String(i) }));
  for (const bad of unrelated) {
    assert.equal(pick(unrelated, bad.id), undefined);
    assert.equal(pick([bad, row], bad.id), row);
  }
  assert.equal(matchesIdeBaseline(row, device, ''), false);
  assert.equal(matchesIdeBaseline(row, null, 'com.app'), false);
});

test('matching project outranks legacy; a compatible explicit baseline beats recency', () => {
  const newer = { ...row, projectName:'Alpha', id:'new' };
  const original = { ...newer, id:'old', status:'partial' };
  assert.equal(pick([row, newer, original]), newer);
  assert.equal(pick([row, newer, original], original.id), original);
  assert.equal(pick([row]), row);
});

test('actual verification button passes only the reviewed plan; capture conflicts or changed conditions block deployment',async()=>{
  const source=readFileSync(new URL('../src/components/IdeRetest.jsx',import.meta.url),'utf8')
    .replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
  const {code}=transformSync('IdeRetest.jsx',source,{jsx:{runtime:'classic'}});
  const current={...device,status:'device',generation:0,serverSession:'main',transportId:'3'};
  const baseline={...row,title:'Sample',durationLimitMs:30000,selection:{logs:true,performance:true,serial:[],ssh:[]}};
  let activeId='existing', session=baseline, click;
  const plans=[];
  const render=runInNewContext(code+';IdeRetest',{
    window:{electronAPI:{reproductionList:async()=>({ok:true,activeId}),reproductionOpen:async()=>({ok:true,session})}},
    useLocale(){}, useRef:()=>({current:null}), useEffect(){}, useState:value=>[Array.isArray(value)?[baseline]:value,()=>{}],
    React:{createElement:(type,props,...children)=>{if(children.includes('编译部署并验证修复'))click=props.onClick;}},
    tr:key=>key, ChoiceMenu:'select', ArrowUpRight:'i', RotateCcw:'i', captureLabels:String, formatDateTime:String,
    issues:async()=>[],captureOwners:()=>[],connectionTarget,matchesIdeBaseline,preferredIdeBaseline,
  });
  const props={context:{},device:current,application:'com.app',projectName:'Alpha',verify:plan=>plans.push(plan)};
  render({...props,application:'com.other'});
  assert.equal(click,undefined);
  render(props);
  await click();
  assert.deepEqual(plans,[]);
  activeId='';
  session={...baseline,selection:{...baseline.selection,video:true}};
  await click();
  assert.deepEqual(plans,[]);
  session=baseline;
  await click();
  assert.equal(plans.length,1);
  assert.deepEqual(structuredClone(plans[0].args),{
    title:'Sample',durationMs:30000,selection:baseline.selection,retestOf:'legacy',deviceId:'D1',
    binding:connectionTarget(current),packageName:'com.app',projectName:'Alpha',ideRetest:true,
  });
});
