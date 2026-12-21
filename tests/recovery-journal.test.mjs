import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seal,unseal,optIn,sshIdentity} from '../src/shared/deskRecovery.js';
test('recovery is local, authenticated and bound to its item identity',async()=>{
  assert.equal(optIn(),false);
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const row={type:'script',at:100,id:'44'};
  const box=await seal(key,row,{name:'previous draft'});
  assert.equal(Buffer.from(box.data).includes('previous draft'),false);
  assert.deepEqual(await unseal(key,row,box),{name:'previous draft'});
  await assert.rejects(unseal(key,{...row,type:'ssh'},box));
  await assert.rejects(unseal(key,{...row,id:'43'},box));
});
test('SSH snapshots distinguish accounts, hosts, ports and profiles',()=>{
  const session={host:'dev',port:22,profileId:'profile',username:'user'};
  for(const key of Object.keys(session))assert.notEqual(sshIdentity(session),sshIdentity({...session,[key]:'x'}));
});
