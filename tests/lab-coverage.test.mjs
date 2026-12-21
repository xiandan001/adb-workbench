import test from 'node:test';
import assert from 'node:assert/strict';
import { profileKey, planCoverage, tagsOf } from '../src/shared/labCoverage.js';
function sample() {
  const rows=[],profiles={};
  const add=(name,tags,minutes,extra={})=>{
    const peer={peerId:name,stationId:name,name,revision:1,online:true,status:'idle',...extra};
    rows.push({peer,binding:name,scripts:[{scriptId:name,digest:'digest-'+name,name:'test'}]});
    profiles[profileKey(peer)]={tags,minutes};
  };
  add('a','rk,usb',5);add('b','mtk,hdmi',5);add('c','usb,hdmi,rk',19);
  add('d','mtk,rk,usb,hdmi',1,{online:false}); add('e','rk,usb,mtk,hdmi',1,{status:'running'});
  return {rows,profiles};
}
test('a fallback is suggested only for exact script content and complete matching capabilities',()=>{
  const {rows,profiles}=sample();
  const plan=()=>planCoverage(rows,profiles,'rk,usb','test',22);
  assert.equal(plan().backups.length,0);
  rows[2].scripts[0].digest=rows[0].scripts[0].digest;
  assert.equal(plan().backups[0].name,'c');
  profiles[profileKey(rows[2].peer)].tags='rk';
  assert.equal(plan().backups.length,0);
});
test('exact cover uses only idle reachable catalog matches and respects local station revision',()=>{
  const {rows,profiles}=sample();
  const plan=()=>planCoverage(rows,profiles,'RK,mtk,HDMI,usb','test',20);
  assert.deepEqual(tagsOf(' RK, rk, USB'),['rk','usb']);
  assert.deepEqual(plan().chosen.map(c=>c.name),['a','b']);
  assert.equal(plan().stagedMinutes,10);
  rows[0].peer.revision++;
  assert.deepEqual(plan().chosen.map(c=>c.name),['c','b']);
  rows[1].scripts.push(rows[1].scripts[0]);
  assert.deepEqual(plan().missing,['mtk']);
  assert.equal(planCoverage(rows,profiles,'RK','test',0),null);
});
