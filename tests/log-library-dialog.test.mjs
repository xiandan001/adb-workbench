import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import React from 'react';
import { transformSync } from 'rolldown/utils';

const source = readFileSync(new URL('../src/components/LogSources.jsx', import.meta.url), 'utf8')
  .split('export default function LogSources')[0].replace(/^import .*;\r?\n/gm, '');
const {code} = transformSync('LogSources.jsx', source, {jsx:{runtime:'classic'}});

function mount() {
  const requests = [], slots = [];
  let cursor, cancelled = 0;
  const api = {
    logSourceQuery: query => new Promise(resolve => requests.push({query,resolve})),
    logSourceCancel: () => { cancelled++; },
  };
  function useState(initial) {
    const slot = cursor++;
    if (!(slot in slots)) slots[slot] = initial;
    return [slots[slot], value => { slots[slot] = value; }];
  }
  const render = runInNewContext(code + '\nLibrary', {
    React, window:{electronAPI:api}, tr:key=>key, useState, useEffect(){}, useMemo:fn=>fn(),
    useRef:initial=>useState({current:initial})[0],
    ...Object.fromEntries('Archive ChevronDown ChevronLeft ChevronRight FileSearch Filter Folder FolderOpen Loader2 Search X SelectMenu'.split(' ').map(key=>[key,'svg'])),
  });
  const nodes = node => React.isValidElement(node) ? [node,...React.Children.toArray(node.props.children).flatMap(nodes)] : [];
  function find(type, label) {
    cursor = 0;
    const dialog = render({importState:{status:'completed',requestId:'one',files:[{name:'a.log',id:'a',kind:'log'}]}});
    return nodes(dialog).find(node=>node.type===type && (!label || node.props['aria-label']===label || node.props.className===label))?.props;
  }
  const search = () => find('form').onSubmit({preventDefault(){}});
  const type = value => find('input','全文检索').onChange({target:{value}});
  return {find,search,type,requests,cancelled:()=>cancelled};
}

test('only explicit library searches start work, and a cancelled reply cannot displace a new result', async () => {
  const ui = mount();
  ui.type('old');
  assert.equal(ui.requests.length,0);
  assert.equal(ui.cancelled(),0);
  ui.search();
  ui.search();
  assert.equal(ui.requests.length,1);
  ui.type('new');
  ui.search();
  assert.equal(ui.cancelled(),1);
  assert.equal(ui.requests[1].query.needle,'new');
  const row = {id:'hit',fileId:'a',lineNumber:181,fileName:'a.log',raw:'new'};
  ui.requests[1].resolve({ok:true,rows:[row],page:0,total:1});
  ui.requests[0].resolve({ok:true,rows:[],page:0,total:0});
  await new Promise(resolve=>setImmediate(resolve));
  ui.find('button','log-lib-hit').onClick({currentTarget:{}});
  const {line,fileId,radius,requestId} = ui.requests[2].query;
  assert.deepEqual({line,fileId,radius,requestId},{line:181,fileId:'a',radius:12,requestId:'one'});
  ui.requests[2].resolve({ok:true,rows:[row]});
});
