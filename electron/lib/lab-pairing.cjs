'use strict';
const {randomBytes,randomUUID,createHmac,timingSafeEqual}=require('node:crypto');

const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeCode=()=>Array.from(randomBytes(12),b=>alphabet[b%32]).join('');
const deny=code=>{throw Error(code);};
const peerId=fp=>fp.replaceAll(':','').toLowerCase();
const tidy=code=>String(code||'').toUpperCase().replace(/[\s-]/g,'');
const nameOk=v=>typeof v==='string'&&v.trim().length>0&&v.length<=64&&!/[\p{C}]/u.test(v);
function proof(code,manager,client,purpose){
  const key=tidy(code);
  if(!/^[A-HJ-NP-Z2-9]{12}$/.test(key))deny('LAB_PAIR_CODE');
  return createHmac('sha256',key).update(JSON.stringify(['lab-v1',manager,client,purpose])).digest('hex');
}
function check(actual,expected) {
  return typeof actual==='string'&&/^[a-f0-9]{64}$/.test(actual)&&timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(expected,'hex'));
}
function pairing(manager,now=Date.now) {
  let invite, pending, attempts=0;
  function clear(){invite=null;pending=null;attempts=0;}
  function expire(){
    if(invite?.expiresAt<=now()||pending?.expiresAt<=now())clear();
  }
  function issue(){
    clear();
    invite={code:makeCode(),expiresAt:now()+300000};
    return {...invite};
  }
  function verify(fp,signature,purpose) {
    expire();
    if(pending)deny('LAB_PAIR_BUSY');
    if(!invite)deny('LAB_PAIR_EXPIRED');
    if(!check(signature,proof(invite.code,manager,fp,purpose))){
      if(++attempts>=8){clear();deny('LAB_PAIR_LIMIT');}
      deny('LAB_PAIR_CODE');
    }
  }
  function challenge(fp,signature){
    verify(fp,signature,'probe');
    return {response:proof(invite.code,manager,fp,'manager')};
  }
  function accept(fp,body,address) {
    verify(fp,body?.proof,'request');
    if(!nameOk(body.name)||!nameOk(body.stationName)||!Number.isSafeInteger(body.revision)||body.revision<1||
       typeof body.stationId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(body.stationId))deny('LAB_REQUEST');
    const id=randomUUID();
    const answer=proof(invite.code,manager,fp,id);
    pending={id,peerId:peerId(fp),name:body.name,stationId:body.stationId,stationName:body.stationName,
      revision:body.revision,address,autoRun:body.autoRun===true,match:answer.slice(0,6).toUpperCase(),expiresAt:now()+120000};
    invite=null;
    return {id,answer,expiresAt:pending.expiresAt};
  }
  const view=()=>{expire();return {invite:invite&&{...invite},pending:pending&&{...pending}};};
  return {issue,view,clear,challenge,accept};
}
module.exports={pairing,peerId,tidy,nameOk,check,proof};
