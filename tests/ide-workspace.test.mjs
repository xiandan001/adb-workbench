import assert from 'node:assert/strict';
import test from 'node:test';
import {readIdeScene,saveIdeScene,planShortcuts,rankProjects} from '../src/shared/ideWorkspace.js';
import {normalizeUiWorkspace,defaultUiWorkspace,readInitialNavigation} from '../src/shared/workbenchUiState.js';

test('IDE page restores selection without build instructions, documents or credentials',()=>{
  const scene={root:'demo',tab:'device',deviceId:'usb',module:':app',variant:'demoRelease',batch:true,plan:{id:'saved',revision:5}};
  let value;
  const storage={getItem:()=>value,setItem:(_,v)=>{value=v;}};
  saveIdeScene({...scene,text:'sensitive',externalSigning:{storePassword:'secret'},action:'build'},storage);
  assert.deepEqual(readIdeScene(storage),scene);
  const page=normalizeUiWorkspace({...defaultUiWorkspace(),lastPage:'ide',scrollPositions:{ide:128}});
  assert.equal(readInitialNavigation({getItem:key=>key.includes('ui-workspace')?JSON.stringify(page):null}).activeTab,'ide');
  value='{invalid';
  assert.deepEqual(readIdeScene(storage),{});
});
test('project recommendations favor active package, deployment history, installed apps, model and firmware',()=>{
  const device={id:'usb',model:'IFPD_G520',proof:{version:'xbh5'}};
  const projects=['other','IFPD_G520_xbh5','installed','recent','target','offline'].map(name=>({name,root:name,packages:[name],unavailable:name==='offline'}));
  const history=[{deviceId:'usb',deploy:true,stage:'completed',root:'recent',planId:'recent'}];
  const installed=['installed'];
  const list=rankProjects(projects,device,'target',installed,history);
  assert.deepEqual(list.map(p=>p.root),['target','recent','installed','IFPD_G520_xbh5','other']);
  const rows=list.map(item=>({root:item.root,id:item.root,packages:item.packages}));
  assert.equal(planShortcuts({projects,history,rows,installed,root:'other'},device,'target')[0].id,'target');
});
