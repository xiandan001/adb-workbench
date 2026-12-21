import { tr } from './i18n.js';
export const tests=()=>({success:tr('成功'),failed:tr('失败'),contains:tr('输出包含'),notContains:tr('输出不含'),elapsed:tr('耗时达到（毫秒）')});
export const untils=()=>({count:tr('固定次数'),success:tr('成功即停'),failed:tr('失败即停')});
export const errors=()=>({inherit:tr('沿用失败策略'),stop:tr('失败时终止'),continue:tr('失败时继续')});
export function flowSummary(step,siblings) {
  const {subflow,when,repeat,until,parallel,onError}=step.flow||{};
  const origin=when&&siblings.findIndex(item=>item.id===when.id);
  return [subflow?.name,when&&((origin<0?'?':origin+1)+' → '+tests()[when.test]+(when.value!==undefined?' '+when.value:'')),
    repeat&&'× '+repeat+' '+untils()[until||'count'],parallel&&tr('并行'),onError&&errors()[onError]].filter(Boolean).join(' · ');
}
