import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createSshTerminalSearch, SSH_SCROLLBACK } from '../src/shared/sshTerminalSearch.js';
import { createSerialSearchIndex } from '../src/shared/serialTerminalSearchIndex.js';
import { terminalShortcut, zoomFont } from '../src/shared/sshTerminalShortcuts.js';

const { Terminal } = createRequire(import.meta.url)('@xterm/xterm');
function setup(t, options = {}) {
  const terminal = new Terminal({ rows:4, cols:16, scrollback:SSH_SCROLLBACK, ...options });
  const write = data => new Promise(resolve=>terminal.write(data, resolve));
  const tasks = new Set(), jumps = [], markers = new Set();
  const run = () => {
    while (tasks.size) {
      const [callback] = tasks;
      tasks.delete(callback);
      callback();
    }
  };
  let value;
  const search = createSshTerminalSearch({
    term: {
      get cols() {return terminal.cols;}, get rows() {return terminal.rows;},
      buffer: terminal.buffer,
      onScroll: fn=>terminal.onScroll(fn), onResize: fn=>terminal.onResize(fn),
      onWriteParsed: fn=>terminal.onWriteParsed(fn), registerMarker: n=>{
        const marker=terminal.registerMarker(n);
        if (marker) {markers.add(marker);marker.onDispose(()=>markers.delete(marker));}
        return marker;
      },
      scrollToLine: row=>jumps.push(row),
      select: ()=>assert.fail('Search must not claim the clipboard/AI selection'),
    },
    onResult: result=>{value=result;},
    schedule: fn=>{tasks.add(fn);return fn;}, cancel: fn=>tasks.delete(fn),
  });
  t.after(()=>{search.dispose();terminal.dispose();});
  return { terminal,write,run,search,jumps,markers,count:()=>value };
}

test('reverse begins at the final match; more than 500 matches are all reachable and clear invalidates stale counts',async t=>{
  const h=setup(t);
  await h.write('ABC\r\n'.repeat(700));
  h.search.update('ABC');
  h.search.move(true); h.run();
  assert.deepEqual(h.count(),{current:700,total:700});
  h.search.move();
  assert.deepEqual(h.count(),{current:1,total:700});
  for (let i=0;i<500;i++) h.search.move();
  assert.deepEqual(h.count(),{current:501,total:700});
  h.search.update('abc');
  assert.equal(h.count(),null);h.run();
  assert.deepEqual(h.count(),{current:0,total:0});
  h.search.update('abc',false);h.run();
  assert.deepEqual(h.count(),{current:1,total:700});
  h.search.update('ABC');h.search.clear();h.run();
  assert.equal(h.count(),null);
  assert.equal(h.markers.size,0);
});

test('full SSH scrollback is searchable without synchronous 50k scans or moving the viewport on a live append',async t=>{
  const h=setup(t);
  assert.equal(SSH_SCROLLBACK,50000);
  await h.write('hit\r\n'.repeat(50000));
  h.search.update('hit');h.search.move(true);
  assert.equal(h.count(),null);
  h.run();assert.deepEqual(h.count(),{current:50000,total:50000});
  const jumps=h.jumps.length;
  await h.write('hit hit\r\n'.repeat(12)); h.run();
  assert.deepEqual(h.count(),{current:49991,total:50015});
  assert.equal(h.jumps.length,jumps);
  await h.write('\x1b[?1049hhello\r\nhit'); h.run();
  assert.equal(h.count().total,1);
  await h.write('\x1b[?1049l'); h.run();
  assert.equal(h.count().total,50015);
  h.terminal.resize(26,5);h.run();
  assert.equal(h.count().total,50015);
});

test('highlighted cell segments match xterm cell widths including wrapped CJK, emoji and literal punctuation',async t=>{
  const h=setup(t,{cols:8});
  await h.write('1234567界🧪[A]\r\n[A] [A]\r\n');
  const highlights=(query,from=0,to=4)=>{
    const index=createSerialSearchIndex(h.terminal,query,{caseSensitive:true});
    index.scan();
    const out=[]; index.visitRows(from,to,(...args)=>out.push(args));
    return out;
  };
  const end=2+h.terminal.buffer.active.getLine(1).getCell(2).getWidth();
  assert.deepEqual(highlights('7界🧪'),[[0,6,7,1],[1,0,end,1]]);
  assert.deepEqual(highlights('7界🧪',1,2),[[1,0,end,1]]);
  assert.deepEqual(highlights('[A]'),[[1,end,end+3,1],[2,0,3,2],[2,4,7,3]]);
  assert.deepEqual(highlights('a'),[]);
});

test('local Ctrl+A/F never inject remote input; explicit alternate chords and zoom limits are preserved',()=>{
  for (const [key,action] of [['a','all'],['f','search'],['c',null],['v',null],['r',null]]) {
    assert.equal(terminalShortcut({ctrlKey:true,key}),action);
    assert.equal(terminalShortcut({ctrlKey:true,altKey:true,key}),null);
    assert.equal(terminalShortcut({ctrlKey:true,isComposing:true,key}),null);
  }
  assert.equal(terminalShortcut({ctrlKey:true,shiftKey:true,key:'A'}),'\x01');
  assert.equal(terminalShortcut({ctrlKey:true,shiftKey:true,key:'F'}),'\x06');
  assert.equal(terminalShortcut({ctrlKey:true,shiftKey:true,key:'M'}),'leave');
  assert.equal(zoomFont(13,1),14);
  assert.equal(zoomFont(28,1),28);
  assert.equal(zoomFont(9,-1),9);
});
