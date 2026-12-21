const { test } = require('node:test');
const assert = require('node:assert/strict');
const { remountResult } = require('../electron/lib/adb-remount.cjs');

const prepare = [
  'Successfully disabled verity',
  'Using overlayfs for /system',
  'Using overlayfs for /product',
  'Verity disabled; overlays enabled.',
  'Now reboot your device for settings to take effect',
].join('\r\n');

test('ADB remount recognizes the first overlayfs pass and asks for a manual restart',()=>{
  for (const text of [prepare,prepare.toUpperCase(),'Verity disabled; overlays enabled. Now reboot your device for settings to take effect.']) {
    const res=remountResult({ok:true},text);
    assert.equal(res.success,true);
    assert.equal(res.rebootRequired,true);
    assert.equal(res.message,'Remount 设置成功，重启设备后生效。');
  }
});
test('ordinary remount completion remains distinct from a pending restart',()=>{
  for (const text of ['remount succeeded','Remount successful.','Using overlayfs for /system\nremount succeeded','Success']) {
    const res=remountResult({ok:true},text);
    assert.equal(res.success,true);
    assert.notEqual(res.rebootRequired,true);
  }
});
test('ADB failures, partial failures and inconclusive output override incidental success markers',()=>{
  for (const text of ['remount failed','remount requires root','remount','Successfully disabled verity',
    'Now reboot your device for settings to take effect','Using overlayfs for /system',
    'remount succeeded\n/vendor: Permission denied','Failed to remount /system\n'+prepare,
    prepare+'\nCannot mount /product','remount partially succeeded','Skipping /vendor\nremount succeeded',
    'remount succeeded\nRead-only file system','remount succeeded\nadb: error: device offline']){
    const res=remountResult({ok:true},text);
    assert.equal(res.success,false,text);
    assert.equal(res.error,text);
  }
  assert.equal(remountResult({ok:false,code:1},prepare).success,false);
  assert.equal(remountResult({ok:true,timedOut:true},prepare).success,false);
  assert.equal(remountResult({ok:false,error:'offline'},'').error,'offline');
});
