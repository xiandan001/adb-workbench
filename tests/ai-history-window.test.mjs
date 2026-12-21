import test from 'node:test';
import assert from 'node:assert/strict';
import { historyIndex, bindHistoryWindow } from '../src/shared/aiHistoryWindow.js';

test('variable-size history index round trips each boundary and clamps elastic scrolling',()=>{
  const index=historyIndex(100000);
  for(let i=0;i<index.length;i+=13)index.measure(i,73+i%800+.25);
  let top=0;
  for(let i=0;i<index.length;i++) {
    assert.equal(index.offset(i),top);
    assert.equal(index.locate(top),i);
    if(i)assert.equal(index.locate(top-.01),i-1);
    top+=i%13?280:73+i%800+.25;
  }
  assert.equal(index.locate(-150),0);
  assert.equal(index.locate(top+100),index.length-1);
  assert.deepEqual(index.centered(index.length-1),{start:index.length-24,end:index.length});
});

test('moving in either direction evicts distant messages, keeps the visible offset and cancels deferred work on hide',t=>{
  let queued,resize;
  globalThis.requestAnimationFrame=fn=>{assert.ok(!queued);queued=fn;return 1;};
  globalThis.cancelAnimationFrame=()=>{queued=null;};
  globalThis.ResizeObserver=class {
    constructor(fn){resize=fn;}
    observe(){} disconnect(){resize=null;}
  };
  t.after(()=>{delete globalThis.requestAnimationFrame;delete globalThis.cancelAnimationFrame;delete globalThis.ResizeObserver;});
  const panel=new EventTarget(),index=historyIndex(15000);
  panel.clientHeight=720;
  let current=index.centered(800), next,clear,root,nodes;
  const mount=()=>{
    clear?.();
    nodes=Array.from({length:current.end-current.start},(_,i)=>({
      dataset:{historyIndex:String(current.start+i)},getBoundingClientRect:()=>({height:280}),
    }));
    root={offsetTop:10,firstElementChild:{style:{}},lastElementChild:{style:{}},querySelectorAll:()=>nodes};
    clear=bindHistoryWindow(panel,root,index,current,range=>{next=range;});
    const frame=queued;queued=null;frame();
  };
  panel.scrollTop=10+index.offset(800)+13;
  mount();
  resize([{target:nodes[0],borderBoxSize:[{blockSize:332.5}]}]);
  assert.equal(panel.scrollTop-index.offset(800)-10,13);
  assert.equal(root.firstElementChild.style.height,index.offset(current.start)+'px');
  for (const target of [14999,0,720,390,7000,14999]) {
    panel.scrollTop=10+index.offset(target);
    for(let i=0;i<40;i++)panel.dispatchEvent(new Event('scroll'));
    const frame=queued;queued=null;frame();
    assert.ok(next.start<=target&&next.end>target);
    assert.ok(next.end-next.start<=48);
    assert.ok(next.start>=current.end||next.end<=current.start);
    current=next;next=null;
    mount();
  }
  panel.dispatchEvent(new Event('scroll'));
  clear();
  assert.equal(queued,null);
  assert.equal(resize,null);
});
