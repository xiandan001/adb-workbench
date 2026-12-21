import {test} from 'node:test';
import assert from 'node:assert/strict';
import {viewport,zoomAt,focusWindow,toLanes} from '../src/shared/traceViewport.js';
import {flameTree,flameBars} from '../src/shared/traceFlame.js';

test('11: bound zoom, seek, selected event, track pinning',()=>{
 const range={startMs:7000,endMs:9000};
 assert.deepEqual(zoomAt(range,range,.25,.5),{startMs:7250,endMs:8250});
 assert.deepEqual(viewport(range,0,500),{startMs:7000,endMs:7500});
 assert.deepEqual(focusWindow(range,{startMs:9000}),{startMs:8984,endMs:9000});
 assert.equal(toLanes([{lane:'a'},{lane:'b'}],['b'])[0].name,'b');
});
test('17: stacked sample weight, repeated call ownership, zoomed subtree',()=>{
 const root=flameTree([{stack:['app','a','a'],weight:4},{stack:['app','b'],weight:2},{stack:['app'],weight:2}]);
 assert.equal(root.value,8);
 const app=root.children.get('app');
 assert.equal(app.self,2);
 assert.equal(flameBars(app,800)[0].width,400);
 assert.equal(flameBars(root,800).find(r=>r.depth===2).child.self,4);
});
