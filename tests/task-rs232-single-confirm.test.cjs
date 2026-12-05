const test = require('node:test');
const assert = require('node:assert/strict');
const { confirmSingleRs232Commands } = require('../electron/lib/task-rs232-single-confirm.cjs');
const port = { path: 'COM4', baudRate: 115200 };
const command = { title: 'Fixture reset', hex: 'FE08584248434D440143CF', singleOnly: true, attempts: 1 };

test('each protected command gets its own cancel-default confirmation after normal review', async () => {
  const prompts = [];
  const commands = [{ title: 'read', singleOnly: false }, { title: 'report', singleOnly: true, receiveOnly: true }, command, { ...command, title: 'Second command' }];
  const result = await confirmSingleRs232Commands({ commands, connection: port, isCurrent: () => true, ask: async prompt => { prompts.push(prompt); return { response: prompts.length === 1 ? 1 : 0 }; } });
  assert.equal(result, 'cancelled');
  assert.equal(prompts.length, 2);
  assert.match(prompts[0].message, /Fixture reset/);
  assert.match(prompts[0].detail, /COM4.*115200/);
  assert.match(prompts[0].detail, /TX: FE 08 58 42 48 43 4D 44 01 43 CF/);
  assert.equal(prompts[0].defaultId, 0);
  assert.equal(prompts[0].cancelId, 0);
});

test('connection changes invalidate approval and a single-only command cannot ask for multiple sends', async () => {
  let connected = true;
  const args = { connection: port, isCurrent: () => connected, ask: async () => { connected = false; return { response: 1 }; } };
  assert.equal(await confirmSingleRs232Commands({ ...args, commands: [command] }), 'changed');
  assert.equal(await confirmSingleRs232Commands({ ...args, isCurrent: () => true, commands: [{ ...command, attempts: 2 }], ask: () => assert.fail() }), 'changed');
});
