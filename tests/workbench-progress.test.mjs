import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {transformSync} from 'rolldown/utils';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Activity} from 'lucide-react';

const source=readFileSync(new URL('../src/components/ProgressCard.jsx',import.meta.url),'utf8')
  .replace(/^import .*;\r?\n/gm,'').replace('export default function','function');
const {code}=transformSync('ProgressCard.jsx',source,{jsx:{runtime:'classic'}});
const Progress=runInNewContext(code+'\nProgressCard',{React,Activity});
const render=props=>renderToStaticMarkup(React.createElement(Progress,{title:'Analysis',...props}));

test('progress labels, percentage and fill stay in sync, including exact zero',()=>{
  for(const percent of [0,25,74,100]){
    const html=render({percent,stage:'Loading'});
    assert.ok(html.includes('aria-label="Analysis · Loading"'));
    assert.ok(html.includes('aria-valuenow="'+percent+'"'));
    assert.ok(html.includes('>'+percent+'%</b>'));
    assert.ok(html.includes('scaleX('+percent/100+')'));
  }
  assert.match(render({percent:42.125,precision:1}),/>42\.1%<\/b>/);
  assert.match(render({percent:103}),/aria-valuenow="100"/);
});

test('unknown totals keep the action without announcing a fabricated percentage',()=>{
  for(const percent of [undefined,null,NaN,Infinity]){
    const html=render({percent,children:React.createElement('button',{},'Cancel')});
    assert.match(html,/role="progressbar"/);
    assert.match(html,/<button>Cancel<\/button>/);
    assert.doesNotMatch(html,/aria-valuenow|scaleX|NaN|Infinity|%/);
  }
});
