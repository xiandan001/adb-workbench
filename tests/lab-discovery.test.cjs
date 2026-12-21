const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { addresses, advertise, discover } = require('../electron/lib/lab-discovery.cjs');

const loopback = '127.0.0.1';
const hub = { name: '测试管理端', port: 48371, fingerprint: Array(32).fill('AC').join(':') };
const mismatch = Array(32).fill('97').join(':');

test('two local instances discover and rediscover a pinned identity, then stop responding', async t => {
  const opts = { ...hub, address: loopback, discoveryPort: 0, pairCode: 'not-in-discovery' };
  const stop = await advertise(opts);
  t.after(stop);
  const query = { address: loopback, discoveryPort: stop.port, timeoutMs: 200 };
  assert.deepEqual(await discover(query), [{ ...hub, address: loopback }]);
  assert.deepEqual(await discover({ ...query, fingerprint: mismatch }), []);
  stop();
  stop();
  const replacement = await advertise({ ...opts, port: hub.port + 1, discoveryPort: stop.port });
  t.after(replacement);
  assert.deepEqual(await discover({ ...query, fingerprint: hub.fingerprint }), [{ ...hub, address: loopback, port: hub.port + 1 }]);
  replacement();
  assert.deepEqual(await discover(query), []);
});

test('discovery abort closes sockets even during bind; invalid destinations never start', async t => {
  const controller = new AbortController();
  const stop = await advertise({ ...hub,address:loopback,discoveryPort:0,signal:controller.signal });
  t.after(stop);
  const pending = discover({ address:loopback,discoveryPort:stop.port,signal:controller.signal });
  controller.abort();
  await assert.rejects(pending, { name:'AbortError' });
  await assert.rejects(discover({ signal:controller.signal }), { name:'AbortError' });
  const again = await advertise({ ...hub,address:loopback,discoveryPort:stop.port });
  again();
  for (const address of ['0.0.0.0','127.0.0.2','example.test','192.0.2.1','::1']) {
    await assert.rejects(advertise({ ...hub,address }));
    await assert.rejects(discover({ address }));
  }
});

function fakeLan(t) {
  const nic = (address, netmask = '255.255.255.0') => ({ address, family:'IPv4', netmask, internal:false });
  t.mock.method(os,'networkInterfaces',()=>({
    alpha:[nic('10.0.0.3'), nic('10.0.0.3'), nic('10.0.0.0'), nic('10.0.0.255')],
    beta:[nic('172.16.2.5'), nic('172.32.1.3'), nic('192.168.2.3','255.255.255.255')],
    gateway:[nic('127.0.0.1'), nic('203.0.113.3'), nic('169.254.6.2'), nic('::1')],
    backup:[nic('192.168.6.5'), {...nic('192.168.6.6'),internal:true}]
  }));
  const sockets = [];
  t.mock.method(dgram,'createSocket',family=>{
    assert.equal(family,'udp4');
    const socket = Object.assign(new EventEmitter(),{
      requests:[], closed:0,
      bind(port,ip,cb) {
        this.bound = {port,address:ip};
        if(ip === '172.16.2.5') this.emit('error',Error('unavailable'));
        else cb();
      },
      addMembership(group,address) { this.membership={group,address}; },
      address() { return this.bound; },
      setMulticastTTL(ttl) { this.ttl=ttl; },
      setMulticastInterface(ip) { this.interface=ip; },
      send(data,port,address,callback) {
        this.requests.push({data,port,address});callback();
      },
      close() { this.closed++; }
    });
    sockets.push(socket);
    return socket;
  });
  return sockets;
}

test('scoped multicast handles a disappearing adapter; filters stale and malformed replies and deduplicates hub identity',async t=>{
  const sockets=fakeLan(t);
  assert.deepEqual(addresses(),['10.0.0.3','172.16.2.5','192.168.6.5']);
  const stop=await advertise({...hub,address:'10.0.0.3',secret:'forbidden'});
  t.after(stop);
  const [listener]=sockets;
  const scan=discover({timeoutMs:50});
  assert.equal(sockets.length,4);
  const client=sockets[1], broken=sockets[2], secondary=sockets[3];
  assert.equal(broken.requests.length,0);
  for(const socket of [client,secondary]){
    assert.equal(socket.interface,socket.bound.address);
    assert.equal(socket.ttl,1);
    assert.equal(socket.requests.length,1);
    const {address,port}=socket.requests[0];
    assert.equal(address,listener.membership.group);
    assert.equal(port,listener.bound.port);
    assert.equal(address.startsWith('239.255.'),true);
    assert.equal(port,48372);
  }
  const msg=client.requests[0].data;
  const peer={address:'10.0.0.4',port:43412};
  listener.emit('message',msg,peer);
  const answer=listener.requests[0];
  assert.equal(answer.port,peer.port);
  assert.equal(answer.address,peer.address);
  assert.ok(answer.data.length<=msg.length);
  assert.ok(!answer.data.includes('forbidden'));
  const data=JSON.parse(answer.data);
  assert.deepEqual(Object.keys(data).sort(),['fingerprint','name','nonce','port','service','type']);
  const host={address:'10.0.0.3',port:listener.bound.port};
  client.emit('message',Buffer.from('{'),host);
  for(const wrong of [{port:0},{port:65536},{name:'bad\nname'},{nonce:'bad'},{fingerprint:'bad'},{address:'10.0.0.2'},{extra:'data'}]){
    const forged=Buffer.from(JSON.stringify({...data,...wrong}).padEnd(answer.data.length));
    client.emit('message',forged,{...host,address:'10.0.0.13'});
  }

  for(const address of ['10.0.2.1','127.0.0.1','192.0.2.1','10.0.0.255'])client.emit('message',answer.data,{...host,address});
  client.emit('message',answer.data,{port:40000,address:'10.0.0.33'});
  client.emit('message',answer.data,host);
  secondary.emit('message',answer.data,{...host,address:'192.168.6.8'});
  assert.deepEqual(await scan,[{...hub,address:'10.0.0.3'}]);
  const second=discover({address:'10.0.0.3',timeoutMs:30});
  sockets[4].emit('message',answer.data,host);
  assert.deepEqual(await second,[]);
  stop();
  assert.ok(sockets.every(s=>s.closed===1));
});

test('discovery is opt-in on the selected NIC and ignores unrelated or excessive queries',async t=>{
  const sockets=fakeLan(t);
  assert.equal(sockets.length,0);
  await assert.rejects(advertise({...hub,address:'10.0.0.44'}));
  assert.equal(sockets.length,0);
  const stop=await advertise({...hub,address:'10.0.0.3'});
  t.after(stop);
  const pending=discover({address:'10.0.0.3',timeoutMs:40});
  assert.equal(sockets.length,2);
  const [listener,client]=sockets;
  assert.equal(listener.membership.address,'10.0.0.3');
  const query=client.requests[0].data;
  const peer={address:'10.0.0.8',port:40000};
  listener.emit('message',query,{...peer,address:'192.168.6.5'});
  listener.emit('message',query,{...peer,address:'10.0.0.255'});
  listener.emit('message',Buffer.alloc(2000),peer);
  listener.emit('message',Buffer.alloc(query.length),peer);
  assert.equal(listener.requests.length,0);
  for(let i=0;i<100;i++)listener.emit('message',query,peer);
  assert.ok(listener.requests.length>0&&listener.requests.length<=4);
  const n=listener.requests.length;
  stop();
  listener.emit('message',query,{...peer,address:'10.0.0.9'});
  assert.equal(listener.requests.length,n);
  assert.deepEqual(await pending,[]);
});
