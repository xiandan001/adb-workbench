// Offline, same xterm and identical input. No SSH sessions or shell commands are opened.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { createSshTerminalSearch, SSH_SCROLLBACK } from '../src/shared/sshTerminalSearch.js';

const { Terminal } = createRequire(import.meta.url)('@xterm/xterm');
const original = execFileSync('git',['show','v5.0.16:src/components/ssh/SshTerminal.jsx'],{ encoding:'utf8', windowsHide:true });
const start = original.indexOf('find(text, backwards) {');
const end = original.indexOf('\n      },',start);
assert.ok(start>0 && end>start);
const source = Array.from({length:50000},(_,i)=>'line '+String(i+1).padStart(5,'0')+' connected ✓\r\n').join('');
const fixture = createHash('sha256').update(source).digest('hex');
const input = 'connected';
const clock = () => performance.now();
const ms = (a,b) => Math.round((b-a)*100)/100;

async function measure(previous) {
  const terminal = new Terminal({rows:24,cols:80,scrollback:previous?Number(original.match(/scrollback:\s*(\d+)/)[1]):SSH_SCROLLBACK});
  const writeStart=clock();
  await new Promise(resolve=>terminal.write(source,resolve));
  const elapsedWrite=ms(writeStart,clock());
  const active=terminal.buffer.active;
  let reported=null, reads=0;
  const term={
    cols:terminal.cols,rows:terminal.rows,
    buffer:{active:new Proxy(active,{get(obj,key){
      if(key==='getLine')return row=>{reads++;return obj.getLine(row);};
      return obj[key];
    }}),onBufferChange:fn=>terminal.buffer.onBufferChange(fn)},
    registerMarker: offset=>terminal.registerMarker(offset),onWriteParsed:fn=>terminal.onWriteParsed(fn),
    onScroll:fn=>terminal.onScroll(fn),onResize:fn=>terminal.onResize(fn),select(){},scrollToLine(){},
  };
  const pending=new Set();
  const search=previous?runInNewContext('({'+original.slice(start,end)+'}})',{
    term,searchIndex:{current:-1},tr:(key,args)=>args ? {current:args[0],total:args[1]}:key,setNotice:value=>{reported=value;},
  }):createSshTerminalSearch({term,schedule:fn=>{pending.add(fn);return fn;},cancel:fn=>pending.delete(fn),onResult:value=>{reported=value;}});
  const first=clock();
  if(previous)search.find(input,false);
  else{
    search.update(input);search.move();
    while(pending.size){const [fn]=pending;pending.delete(fn);fn();}
  }
  const indexed=clock(),firstReads=reads;
  const initial=reported;
  for(let i=0;i<500;i++){
    if(previous)search.find(input,false);
    else search.move();
  }
  const finished=clock();
  const result={scrollback:terminal.options.scrollback,elapsedWriteMs:elapsedWrite,firstReads,firstSearchCpuMs:ms(first,indexed),
    matches:initial.total,advances:500,advanceReads:reads-firstReads,advanceMs:ms(indexed,finished),current:reported.current};
  search.dispose?.();terminal.dispose();
  return result;
}
const before=await measure(true),after=await measure(false);
assert.equal(before.matches,500);assert.equal(before.current,1);
assert.equal(after.matches,50000);assert.equal(after.current,501);
console.log(JSON.stringify({fixture, before,after}));
