import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createIde} from '../electron/lib/desk-ide.cjs';
import {projectMatch,sourceHints,traceLabels,tracePackage} from '../src/shared/traceAssistantProject.js';

test('only one exact package can auto-match a project, while class-only hints never claim a line',()=>{
  const context=traceLabels({findings:[
    {pid:12,label:'com.example.app.Service#start',process:'com.example.app:remote'},
    {pid:13,label:'Unrelated.java:34',process:'com.example.other'},
  ]},{pid:12});
  const pkg=tracePackage({},null,context);
  assert.equal(pkg,'com.example.app');
  const project={name:'demo',packages:[pkg]};
  assert.equal(projectMatch([project],pkg),project);
  assert.equal(projectMatch([project,{...project}],pkg),null);
  assert.equal(projectMatch([project],'com.example'),null);
  const hints=sourceHints(context.labels);
  assert.equal(hints.exact,false);
  assert.match(hints.text,/Service\.kt:1/);
  assert.ok(!hints.text.includes('Unrelated'));
  assert.equal(sourceHints(['at com.example.Service.start(Service.kt:25)']).exact,true);
});

test('trace location tokens are isolated, project-bound and checked again before opening an editor',async t=>{
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'trace-source-'));
  const demo=path.join(dir,'demo'),active=path.join(dir,'active');
  await fs.mkdir(demo);await fs.mkdir(active);
  const source=path.join(demo,'Service.kt');
  await fs.writeFile(source,'private fixture');
  await fs.writeFile(path.join(active,'Other.kt'),'// test');
  const code=path.join(dir,'Code.exe');
  await fs.writeFile(code,'not executable');
  const roots=[demo,active],opened=[];
  const api=createIde({settings:path.join(dir,'settings.json'),choose:async()=>roots.shift(),
    start:async(...args)=>opened.push(args),discovery:{discoverEditors:async()=>({code})}});
  t.after(async()=>{await api.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:3});});
  await api({action:'project'});await api({action:'project'});
  const ide=await api({action:'find',text:'Other.kt:3'});
  const request={action:'traceFind',root:demo,text:'Service.kt:7:2'};
  await assert.rejects(api({...request,root:dir}),{code:'PROJECT'});
  const result=await api(request);
  assert.equal(result.matches.length,1);
  assert.doesNotMatch(JSON.stringify(result),/private fixture/);
  const open={action:'traceOpen',editor:'code',token:result.matches[0].token,file:'forged'};
  await assert.rejects(api({...open,token:ide.matches[0].token}),{code:'STALE'});
  await api(open);
  assert.deepEqual(opened,[[code,['--goto',source+':7:2']]]);
  assert.equal((await api({action:'status'})).root,active);
  await fs.appendFile(source,'// changed');
  await assert.rejects(api(open),{code:'STALE'});
  assert.equal(opened.length,1);
});
