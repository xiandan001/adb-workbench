const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:net');
const { mkdtemp, rm, rmdir } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createFirmwareStationServer, callFirmwareStation } = require('../electron/lib/firmware-mcp-local.cjs');
const { openStationJournal } = require('../electron/lib/firmware-mcp-station.cjs');

async function listen(t, server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { port: server.address().port, host: '127.0.0.1' };
}

test('local station authenticates requests and responses with no file or command proxy', async t => {
  const token = 'a'.repeat(64);
  const calls = [];
  const endpoint = await listen(t, createFirmwareStationServer(token, {
    status: () => ({ ok: true, available: true }),
    start: args => { calls.push(args); return { ok: true }; },
  }));
  const args = { profileId: 'fixture', requestId: '123e4567-e89b-42d3-a456-426614174000' };
  assert.equal((await callFirmwareStation('start', args, { token: 'b'.repeat(64), path: endpoint })).ok, false);
  assert.equal((await callFirmwareStation('other', null, { token, path: endpoint })).ok, false);
  assert.equal((await callFirmwareStation('status', { command: 'deny' }, { token, path: endpoint })).ok, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(await callFirmwareStation('status', null, { token, path: endpoint }), { ok: true, available: true });
  assert.deepEqual(await callFirmwareStation('start', args, { token, path: endpoint }), { ok: true });
  assert.deepEqual(calls, [args]);
  const imposter = await listen(t, createServer(socket => {
    socket.once('data', () => socket.end(JSON.stringify({ value: { ok: true }, proof: 'a'.repeat(64) }) + '\n'));
    socket.write(JSON.stringify({ nonce: 'f'.repeat(64) }) + '\n');
  }));
  assert.equal((await callFirmwareStation('start', args, { token, path: imposter })).code, 'FIRMWARE_STATION_RESULT_UNKNOWN');
});

test('recorded request IDs cannot be replayed after worker restart', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'veylo-station-journal-'));
  t.after(() => rm(path.join(folder, 'requests-v1.log'), { force: true }).then(() => rmdir(folder)));
  const id = '123e4567-e89b-42d3-a456-426614174000';
  let journal = await openStationJournal(folder);
  assert.equal(await journal.reserveRequest(id), true);
  await journal.close();
  journal = await openStationJournal(folder);
  try { assert.equal(await journal.reserveRequest(id.toUpperCase()), false); }
  finally { await journal.close(); }
});
