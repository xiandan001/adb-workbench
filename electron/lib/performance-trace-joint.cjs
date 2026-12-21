'use strict';
const {tr}=require('./localization.cjs');

async function startJoint(job,provider=require('./reproduction.cjs')) {
  if(provider.hasActive())throw Object.assign(Error('busy'),{code:'busy'});
  const service=provider.getService();
  const args={deviceId:job.deviceId,binding:job.ref,packageName:job.packageName,
    title:tr('Perfetto 联合采证'),durationMs:Math.max(10000,(job.seconds+5)*1000),
    selection:{logs:true,video:true,performance:true}};
  const result=await service.start(args,{traceId:job.id});
  if(!result?.ok||!result.session?.id)throw Object.assign(Error('joint_failed'),{code:'joint_failed'});
  const id=result.session.id;
  let stopping;
  return {id,stop:()=>stopping||=service.stop({id}).then(reply=>reply?.ok&&reply.session?.status==='completed').catch(()=>false)};
}
module.exports={startJoint};
