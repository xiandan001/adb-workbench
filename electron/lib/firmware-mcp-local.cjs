'use strict';
const { createServer, createConnection } = require('node:net');
const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

const pipe = '\\\\.\\pipe\\veylo-firmware-station-v1';
const maxBytes = 32 * 1024;
const tokenPattern = /^[a-f\d]{64}$/i;
const workerToken = () => process.platform === 'win32' && tokenPattern.test(process.env.VEYLO_FIRMWARE_STATION_TOKEN || '')
  ? process.env.VEYLO_FIRMWARE_STATION_TOKEN : null;
const unavailable = () => ({ ok: false, code: 'FIRMWARE_STATION_UNAVAILABLE' });

function mac(token, purpose, nonce, value) {
  return createHmac('sha256', Buffer.from(token, 'hex')).update(purpose).update('\0').update(nonce).update('\0')
    .update(JSON.stringify(value)).digest('hex');
}
function validProof(expected, received) {
  return typeof received === 'string' && tokenPattern.test(received) &&
    timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(received, 'hex'));
}
function jsonLines(socket, onMessage) {
  let pending = Buffer.alloc(0);
  socket.on('data', data => {
    if (pending.length + data.length > maxBytes) return socket.destroy();
    pending = Buffer.concat([pending, data]);
    const end = pending.indexOf(10);
    if (end < 0) return;
    if (end !== pending.length - 1) return socket.destroy();
    try { onMessage(JSON.parse(pending.toString('utf8', 0, end))); }
    catch { socket.destroy(); }
    pending = Buffer.alloc(0);
  });
}

function createFirmwareStationServer(token, runner) {
  if (typeof token !== 'string' || !tokenPattern.test(token)) throw Error('Invalid station key');
  let active = 0;
  return createServer(socket => {
    socket.on('error', () => socket.destroy());
    if (active >= 8) return socket.destroy();
    active++;
    socket.once('close', () => { active--; });
    socket.setTimeout(3500, () => socket.destroy());
    const nonce = randomBytes(32).toString('hex');
    let submitted = false;
    jsonLines(socket, request => {
      if (submitted) return socket.destroy();
      submitted = true;
      const { op, args, proof } = request || {};
      if ((op !== 'status' || args !== null) && op !== 'start' || !validProof(mac(token, 'request', nonce, [op, args]), proof)) {
        return socket.destroy();
      }
      void Promise.resolve().then(() => op === 'status' ? runner.status() : runner.start(args)).catch(unavailable).then(value => {
        if (socket.destroyed) return;
        socket.end(JSON.stringify({ value, proof: mac(token, 'reply', nonce, value) }) + '\n');
      });
    });
    socket.write(JSON.stringify({ nonce }) + '\n');
  });
}

function callFirmwareStation(op, args = null, { token = workerToken(), path = pipe } = {}) {
  if (typeof token !== 'string' || !tokenPattern.test(token)) return Promise.resolve(unavailable());
  return new Promise(resolve => {
    const socket = createConnection(path);
    let nonce;
    let sent = false;
    const noReply = () => resolve(sent && op === 'start' ? { ok: false, code: 'FIRMWARE_STATION_RESULT_UNKNOWN' } : unavailable());
    socket.once('error', noReply);
    socket.once('close', noReply);
    socket.setTimeout(3200, () => socket.destroy());
    jsonLines(socket, message => {
      if (!nonce) {
        if (typeof message?.nonce !== 'string' || !tokenPattern.test(message.nonce)) return socket.destroy();
        nonce = message.nonce;
        sent = true;
        socket.write(JSON.stringify({ op, args, proof: mac(token, 'request', nonce, [op, args]) }) + '\n');
      } else {
        if (message?.value !== undefined && validProof(mac(token, 'reply', nonce, message.value), message.proof)) resolve(message.value);
        socket.destroy();
      }
    });
  });
}

module.exports = { pipe, workerToken, createFirmwareStationServer, callFirmwareStation };
