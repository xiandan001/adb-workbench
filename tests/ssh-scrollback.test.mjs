import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { installSshScrollback } from '../src/shared/sshScrollback.js';
import { SSH_SCROLLBACK } from '../src/shared/sshTerminalSearch.js';
import { createSerialSearchIndex } from '../src/shared/serialTerminalSearchIndex.js';

const { Terminal } = createRequire(import.meta.url)('@xterm/xterm');
const write = (term, data) => new Promise(resolve=>term.write(data,resolve));
const normal = term => term._core._bufferService.buffers.normal;
function setup(t, options={}) {
  const term=new Terminal({rows:8,cols:100,scrollback:SSH_SCROLLBACK,...options});
  const compact=installSshScrollback(term);
  t.after(()=>{compact.dispose();term.dispose();});
  return {term,compact};
}
function capture(line) {
  const attrs=[];
  for(let i=0;i<line.length;i++){
    const cell=line.getCell(i);
    attrs.push([cell.getChars(),cell.getWidth(),cell.getCode(),cell.fg,cell.bg,cell.extended?.ext]);
  }
  return [line.isWrapped,line.translateToString(false),line.translateToString(true),line.translateToString(true,3,18),attrs];
}
function compare(a,b) {
  const left=a.buffer.active,right=b.buffer.active;
  assert.equal(left.length,right.length);
  assert.equal(left.baseY,right.baseY);
  for(let i=0;i<left.length;i++) assert.deepEqual(capture(left.getLine(i)),capture(right.getLine(i)),'line '+i);
}
test('50k lines remain searchable, selectable and compact even after reading every row',async t=>{
  const {term,compact}=setup(t,{cols:120,rows:32});
  const lines=Array.from({length:50000},(_,i)=>'log '+i+'   ');
  await write(term,lines.join('\r\n')+'\r\n');
  await compact.settled();
  assert.equal(term.options.scrollback,50000);
  const raw=normal(term).lines;
  const dense=()=>Array.from({length:raw.length},(_,i)=>Object.hasOwn(raw.get(i),'_data')).filter(Boolean).length;
  assert.ok(dense()<200,'old rows should no longer hold full-width native arrays');
  const search=createSerialSearchIndex(term,'log');
  while(!search.scan(2000)) { /* scan to the end */ }
  assert.equal(search.count,50000);
  assert.equal(search.at(1).row,0);
  assert.equal(search.at(50000).row,49999);
  for(let i=0;i<50000;i++) assert.equal(term.buffer.normal.getLine(i).translateToString(true),lines[i]);
  assert.ok(dense()<200,'select-all and search must not re-expand history');
  await write(term,'tail\r\n'.repeat(2000));
  await compact.settled();
  assert.equal(term.buffer.normal.baseY,50000);
  assert.equal(term.buffer.normal.getLine(0).translateToString(true),lines[1969]);
  assert.ok(dense()<200,'ring rollover must continue compacting');
});

test('cold and native xterm cells agree through reflow, styled blanks, wide glyphs, alternate screen, edits and reset',async t=>{
  const opts={rows:6,cols:43,scrollback:512};
  const {term,compact}=setup(t,opts);
  const control=new Terminal(opts);
  t.after(()=>control.dispose());
  async function feed(data){
    await Promise.all([write(term,data),write(control,data)]);
    await compact.settled();
    compare(term,control);
  }
  const lines=['','    ','trailing  ','a\tb','\x1b[31mred\x1b[0m text','\x1b[48;2;1;2;3mcolor  \x1b[K\x1b[0m',
    '\x1b[1;4;58;2;4;5;6munderline\x1b[0m','\x1b[38;2;1;2;3m中文e\u0301🧪👍\x1b[0m',
    'x'.repeat(42)+'界Z','wrap-'.repeat(25),'mixed\rR\x1b[9CZ'];
  await feed((lines.join('\r\n')+'\r\n').repeat(16));
  for(const [cols,rows] of [[80,8],[27,9],[37,5],[96,18],[45,6]]){
    term.resize(cols,rows);control.resize(cols,rows);
    await compact.settled();
    compare(term,control);
  }
  await feed('\x1b[?1049h'+'alt buffer\r\n'.repeat(300));
  await feed('\x1b[?1049l');
  await feed('recycle\r\n'.repeat(620));
  term.clear();control.clear();
  await feed('next\r\n'.repeat(130));
  term.reset();control.reset();
  await feed('reset\r\n'.repeat(180));
  await feed('\x1b[3Jafter erase');
});
test('unsupported terminal internals fall back without mutating the terminal',async()=>{
  const other=Object.freeze({buffer:{normal:{}}});
  const memory=installSshScrollback(other);
  await memory.settled();memory.dispose();
});

test('a single write refilling a cleared terminal compacts from the start, not the old cursor',async t=>{
  const {term,compact}=setup(t);
  await write(term,'before\r\n'.repeat(800));
  await compact.settled();
  term.clear();
  await write(term,'after\r\n'.repeat(1000));
  await compact.settled();
  assert.equal(term.buffer.normal.getLine(0).translateToString(true),'after');
  assert.ok(!Object.hasOwn(normal(term).lines.get(0),'_data'));
});
