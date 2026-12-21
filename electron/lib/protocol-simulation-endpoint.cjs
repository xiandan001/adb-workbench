'use strict';
const net = require('node:net');
const { once } = require('node:events');
const { validateFault } = require('./protocol-simulator.cjs');

// Explicit, ephemeral, single-client IPv4 loopback socket. The only accepted
// request is a local model command. Never instantiate a real transport here.
async function openLoopback(host, { fault = 'normal', delay = 250 } = {}, onChange = () => {}) {
  validateFault(fault,delay);
  const address = '127.0.0.1';
  let client, closed = false;
  const server = net.createServer(socket => {
    if (client || closed || socket.remoteAddress !== address) return socket.destroy();
    client = socket;
    let pending = Buffer.alloc(0), timer, sending = false;
    function flush() {
      if (sending || closed || socket.destroyed || pending.length < 2) return;
      const header = pending[0], length = pending[1] + (header === 0xfe ? 3 : 0);
      if (![0xaa,0xfe].includes(header) || length < (header === 0xfe ? 11 : 5)) return socket.destroy();
      if (pending.length < length) return;
      const frame = pending.subarray(0,length);
      pending = pending.subarray(length);
      let result;
      try { result = host.wire(frame,{ fault,delay }); }
      catch { return socket.destroy(); }
      onChange();
      if (result.status === 'disconnected') { socket.destroy(); void close(); return; }
      // Serialise responses including intentionally late and fragmented data.
      sending = true;
      let last = 0;
      const send = index => {
        if (closed || socket.destroyed) return;
        const part = result.trace[index];
        if (!part) { sending = false; setImmediate(flush); return; }
        timer = setTimeout(() => {
          if (closed || socket.destroyed) return;
          last = part.at;
          socket.write(Buffer.from(part.hex,'hex'), () => send(index+1));
        }, part.at-last);
      };
      send(0);
    }
    socket.setNoDelay(true);
    socket.on('data', chunk => {
      if (pending.length + chunk.length > 8192) return socket.destroy();
      pending = Buffer.concat([pending,chunk]);
      flush();
    });
    socket.on('error', () => socket.destroy());
    socket.once('close', () => { clearTimeout(timer); if (client === socket) client = null; });
  });
  async function close() {
    if (closed) return;
    closed = true;
    client?.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
  server.maxConnections = 1;
  server.listen({ host:address, port:0, exclusive:true });
  await once(server,'listening');
  server.on('error', () => { void close(); onChange(); });
  return { address, port:server.address().port, close, listening:() => server.listening && !closed };
}

module.exports = { openLoopback };
