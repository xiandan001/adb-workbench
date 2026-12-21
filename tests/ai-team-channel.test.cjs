const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {knowledgeHub,teamAction}=require('../electron/lib/ai-team-channel.cjs');
const {exportBrief}=require('../electron/lib/ai-team-knowledge.cjs');
const sourceId=randomUUID();
const review={rootCause:'thread stalled',solution:'use worker',verification:'verified on fixture',version:'1',packageName:'com.qa',tags:['sample'],status:'verified'};
const report={name:'case 1',preview:{question:'lag',entries:[{text:'private material'}]},review,revision:1};
const peer=()=>({id:randomUUID(),stationName:'device',name:'qa'});

test('hub team shares require independent grants, discard raw evidence, reject stale updates and revoke active readers',async()=>{
  const a=peer(),b=peer(),pairs=[a,b];
  const hub=knowledgeHub({pairs,name:'lab'});
  const {session}=hub.exchange(null,{action:'status'});
  const send=(user,action,params)=>hub.exchange(user,{session,action,...params});
  for(const member of pairs){
    assert.equal(send(member,'status').items,undefined);
    assert.equal(send(member,'request').pending,true);
    assert.throws(()=>send(member,'grant',{id:member.id}));
    assert.equal(send(null,'grant',{id:member.id}).members.find(p=>p.id===member.id).enabled,true);
  }
  const publish={sourceId,raw:exportBrief(report),sourceRevision:1,version:0};
  assert.throws(()=>send(a,'publish',{...publish,raw:publish.raw.replace('lag','bug')}));
  const first=send(a,'publish',publish).items[0];
  assert.equal(send(a,'publish',publish).items.length,1);
  const next={...publish,sourceRevision:2,raw:exportBrief({...report,name:'case 2'})};
  assert.throws(()=>send(a,'publish',next),/LAB_CONFLICT/);
  const {id,revision:version}=send(a,'publish',{...next,version:first.revision}).items[0];
  assert.throws(()=>send(b,'read',{id,version:first.revision}));
  assert.throws(()=>send(b,'remove',{id,version}));
  const value=send(b,'read',{id,version});
  assert.doesNotMatch(value.raw,/private material/);
  assert.match(value.raw,/verified on fixture/);
  assert.equal(send(b,'status').items[0].sourceId,undefined);
  assert.throws(()=>send({...b},'read',{id,version}));
  const imports=[];
  const services={assertLive(){},casebook:{save:(...args)=>imports.push(args)},channel:input=>hub.exchange(b,input)};
  const details=await teamAction({action:'read',session,id,version},services);
  assert.equal(details.detail.verification,review.verification);
  assert.equal(imports.length,0);
  await teamAction({action:'accept',session,id,version},services);
  assert.equal(imports[0][2].status,'unverified');
  assert.equal(imports[0][2].verification,'');
  send(null,'revoke',{id:b.id});
  await assert.rejects(teamAction({action:'accept',session,id,version},services));
  assert.equal(imports.length,1);
  send(null,'revoke',{id:a.id});
  assert.equal(send(null,'status').items.length,0);
  const restart=knowledgeHub({pairs,name:'lab'});
  assert.throws(()=>restart.exchange(a,{session,action:'request'}));
});

test('actual manager adapter binds the certificate and pairing id before team access (transport isolated)',async t=>{
  const transport=require('../electron/lib/lab-transport.cjs');
  const {startHub}=require('../electron/lib/lab-quick-hub.cjs');
  const fp='AB:'.repeat(31)+'AB';
  const member={...peer(),peerId:fp.replaceAll(':','').toLowerCase(),stationId:'qa'};
  let route;
  t.mock.method(transport,'serve',async(_,options,handler)=>{
    route=handler;
    return Object.assign(()=>{},{port:1});
  });
  const hub=await startHub({identity:{fingerprint:'CD:'.repeat(31)+'CD'},name:'lab',now:Date.now,
    store:{get:key=>key.startsWith('trusted-')?[member]:null,put:async()=>{}},network:{advertise:()=>()=>{}}});
  const {session}=hub.knowledge({action:'status'});
  const request={session,action:'request'};
  const call=(peer,id)=>route(peer,'knowledge',{pairId:id,request});
  await assert.rejects(call('EF:'.repeat(31)+'EF',member.id),/LAB_REVOKED/);
  await assert.rejects(call(fp,randomUUID()),/LAB_REVOKED/);
  assert.equal((await call(fp,member.id)).pending,true);
  hub.knowledge({session,action:'grant',id:member.id});
  assert.equal((await route(fp,'knowledge',{pairId:member.id,request:{action:'status'}})).enabled,true);
  await hub.act('revokePeer',{peerId:member.peerId});
  await assert.rejects(call(fp,member.id));
  hub.close();
  assert.throws(()=>hub.knowledge({action:'status'}));
});
