export const pageSlots=['home','devices','serial','firmware','ssh','history','quality','tasks','artifacts',
  'performance','perfetto','troubleshoot','ai-workspace','ai-tools','settings','member'];
export const widthFor=(width,max=1024)=>Math.min(max,Math.max(285,Math.round(width)));
export function validTab(name){
  return ['devices','jobs','issues'].includes(name)||typeof name==='string'&&name.startsWith('page:')&&pageSlots.includes(name.slice(5));
}
export function splitTab(tab,active){
  return validTab(tab)&&tab.startsWith('page:')&&tab.slice(5)!==active?tab.slice(5):'';
}
