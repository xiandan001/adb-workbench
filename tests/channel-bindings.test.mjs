import test from 'node:test';
import assert from 'node:assert/strict';
import { connectionIsCurrent } from '../src/shared/channelBindings.js';
import { channelProof } from '../electron/lib/device-channel-link.cjs';
import { registerDiscoveredDevices, resolveDeviceRef } from '../electron/lib/device-registry.cjs';
import { connectionTarget } from '../src/shared/deviceDiscovery.js';

const id='0123456789ABCDEF';
const usb={id,endpoint:id,connectionType:'usb',transport:'adb',status:'device',transportId:'2',serverSession:'A',generation:3};
const oldProof=channelProof('boot=ca1d147b-1f6d-4049-b847-6ef97dc7d956\nandroid=7f64a93dec0871ac\nserial='+id+'\nversion=demo');
const old={...usb,proof:oldProof};
const next={...old,transportId:'3',generation:5,previousChannel:{...connectionTarget(old),endpoint:id,reason:'transport'}};
test('a new action uses the current connection without inheriting approval from another generation',()=>{
  const binding=connectionTarget(old);
  assert.equal(connectionIsCurrent(binding,[old]),true);
  for(const replacement of [next,{...next,proof:undefined},{...next,linkState:'conflict'},
    {...next,generation:7,proof:{...oldProof,boot:'b'.repeat(64)}},
    {...old,serverSession:'B'},{...old,transportId:'18'}]){
    assert.equal(connectionIsCurrent(binding,[replacement]),false);
    assert.equal(connectionIsCurrent(connectionTarget(replacement),[replacement]),true);
  }
  assert.equal(connectionIsCurrent(binding,[]),false);
  assert.equal(connectionIsCurrent(binding,[{...old,status:'unconfirmed'}]),false);
});

test('same asset, boot or serial does not transfer an outstanding confirmation',()=>{
  const proof={...oldProof,assetKey:'asset:'+'c'.repeat(64)};
  const binding=connectionTarget({...old,proof});
  for(const patch of [{},{assetKey:''},{assetKey:'asset:'+'d'.repeat(64)},{android:'4'.repeat(64)}]){
    assert.equal(connectionIsCurrent(binding,[{...next,proof:{...proof,...patch}}]),false);
  }
});

test('recovered card accepts only a fresh new operation; the previous binding remains invalid',()=>{
  const [a]=registerDiscoveredDevices('adb',[usb]);
  registerDiscoveredDevices('adb',[]);
  const [fresh]=registerDiscoveredDevices('adb',[{...usb,transportId:'3',serverSession:'B'}]);
  assert.equal(connectionIsCurrent(connectionTarget(a),[fresh]),false);
  assert.equal(connectionIsCurrent(connectionTarget(fresh),[fresh]),true);
  assert.throws(()=>resolveDeviceRef(a.id,{deviceRef:a,requireBinding:true}),{code:'DEVICE_CHANGED'});
  assert.equal(resolveDeviceRef(id,{deviceRef:fresh,requireBinding:true}).transportId,'3');
});

test('slow or failed optional identity probe does not require a manual rebind',async()=>{
  const {createChannelProbe}=await import('../electron/lib/device-channel-link.cjs');
  const identity=Promise.withResolvers();
  const probe=createChannelProbe({adb:()=>identity.promise});
  const [before]=registerDiscoveredDevices('adb',[usb]);
  const rows=registerDiscoveredDevices('adb',[{...usb,transportId:'68'}]);
  const pending=probe.read(rows);
  const binding=connectionTarget(rows[0]);
  assert.equal(connectionIsCurrent(binding,probe.project(rows)),true);
  identity.resolve({ok:false});
  const done=await pending;
  assert.equal(connectionIsCurrent(binding,done),true);
  assert.equal(connectionIsCurrent(connectionTarget(before),done),false);
});
