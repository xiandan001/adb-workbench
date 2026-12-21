const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const source = path => fs.readFileSync(join(__dirname, '../src', path), 'utf8');

test('reply checks and preflight stay in-flow; Wi-Fi management uses the native modal lifecycle', () => {
  for (const file of ['SerialReplyCheckDetails','TaskSavedRunDialog']) {
    const code=source('components/'+file+'.jsx');
    assert.ok(!code.includes('.showModal('),file);
    assert.ok(!code.includes('trapAppMessageFocus'),file);
    assert.ok(code.includes('Escape') && code.includes('.show()'),file);
  }
  const wifi=source('components/DeviceWifiDialog.jsx');
  assert.match(wifi, /dialog\.showModal\(\)/);
  assert.match(wifi, /onCancel=\{event => \{ event\.preventDefault\(\); close\(\); \}\}/);
  assert.match(wifi, /dialog\.close\(\)/);
  assert.match(wifi, /previous\.focus\(\{ preventScroll: true \}\)/);
  const ssh=source('components/ssh/SshFileTree.jsx');
  assert.ok(ssh.includes('aria-controls={detailsId}') && ssh.includes('Escape'));
  assert.ok(ssh.includes('dialog.showModal()'), 'file name operations still require explicit confirmation');
});

test('a repaired review keeps non-authorizing input, not previous write review, board proof or session', async () => {
  const { repairReturnView } = await import('../src/shared/inlineRepair.js');
  const result=repairReturnView({ stationId:'s1', scrollTop:84, boardProof:{digest:'private'}, confirmed:['write-0'], serialSessionId:'old',
    section:'serial', stepIndex:0, serialPath:'COM6', ipEndpoint:'192.0.2.9:441' });
  assert.deepEqual(result,{stationId:'s1',scrollTop:84,section:'serial',stepIndex:0,serialPath:'COM6',ipEndpoint:'192.0.2.9:441'});
  assert.equal(repairReturnView({scrollTop:-420,stepIndex:-1}).scrollTop,0);
});

test('changing current device, losing the original transport or reusing the same endpoint invalidates the old target', async () => {
  const { reviewTargets } = await import('../src/shared/inlineRepair.js');
  const A={id:'a',generation:3,status:'device',model:'board'}, B={...A,id:'b'};
  const ref=reviewTargets(['a'],[A,B],'a');
  assert.equal(reviewTargets(['a'],[B,{...A,model:'renamed'}],'a'),ref);
  assert.notEqual(reviewTargets(['a'],[A,B],'b'),ref);
  assert.notEqual(reviewTargets(['a'],[B],'a'),ref);
  assert.notEqual(reviewTargets(['a'],[{...A,generation:4}],'a'),ref);
  assert.notEqual(reviewTargets(['a'],[{...A,status:'offline'}],'a'),ref);
  assert.equal(reviewTargets([],[A],'a'),reviewTargets([],[B],'b'));
});

test('closing a panel restores focus only if its own controls still own the focus', async () => {
  const { closeInlinePanel } = await import('../src/shared/inlineRepair.js');
  const field={}, other={}, focus=[];
  const panel={open:true,ownerDocument:{activeElement:field},contains:node=>node===field,close(){this.open=false;}};
  const trigger={isConnected:true,focus:()=>focus.push('focus')};
  for(const node of [field, other]){panel.open=true;panel.ownerDocument.activeElement=node;closeInlinePanel(panel,trigger);assert.equal(panel.open,false);}
  assert.deepEqual(focus,['focus']);
});
