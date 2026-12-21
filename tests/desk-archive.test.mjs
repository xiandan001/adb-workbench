import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { randomBytes } from 'node:crypto';
import { classifyEntry,openArchive } from '../src/shared/studioArchive.js';

test('directory is searchable and paginated; only the requested member becomes a memory-backed File',async()=>{
  const data=Object.fromEntries(Array.from({length:250},(_,i)=>['notes/'+i+'.txt',new Uint8Array([97])]));
  const apk=zipSync({'AndroidManifest.xml':new Uint8Array([1,2,3,4])});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRdcAAAAASUVORK5CYII=','base64');
  const file=new Blob([zipSync({...data,'a/界面.png':png,'release/demo.APK':apk})]);
  const archive=await openArchive(file);
  assert.equal(archive.search().total,252);
  assert.equal(archive.search().items.length,50);
  assert.equal(archive.search('',250).items.length,2);
  const image=await archive.read(archive.search('界面').items[0].id);
  assert.equal(image.category,'vision');
  assert.equal(image.payload.name,'界面.png');
  assert.deepEqual(Buffer.from(await image.payload.arrayBuffer()),png);
  const app=await archive.read(archive.search('apk').items[0].id);
  assert.equal(app.category,'apk');
  assert.equal(app.payload.name,'demo.APK');
  assert.deepEqual(new Uint8Array(await app.payload.arrayBuffer()),apk);
  await assert.rejects(archive.read(0));
});
test('only safe paths, unsupported flags, pixel limits, CRC and declared byte limits',async()=>{
  const entry={name:'a.png',method:8,flags:0,size:32,packed:17};
  for(const name of ['../bad.apk','x/../test.jpg','/file.webp','D:\\hidden.apk','\\\\share\\test.png','x\u202eevil.jpg']){
    assert.equal(classifyEntry({...entry,name}),'blocked');
  }
  assert.equal(classifyEntry({...entry,flags:1}),'unsupported');
  assert.equal(classifyEntry({...entry,method:12}),'unsupported');
  assert.equal(classifyEntry({...entry,size:14*1024**2,packed:12*1024**2}),'blocked');
  const header=Buffer.from('89504e470d0a1a0a0000000d494844520001000000010000','hex');
  const file=new Blob([zipSync({'huge.png':header,'bomb.apk':new Uint8Array(400000),'bad.jpg':new Uint8Array(16)})]);
  const archive=await openArchive(file);
  assert.equal(archive.search('bomb').items[0].category,'blocked');
  for(let i=0;i<3;i++)await assert.rejects(archive.read(i));
  await assert.rejects(openArchive(new Blob([new Uint8Array(52)])));
  const broken=zipSync({'bad.apk':new Uint8Array([80,75,3,4])},{level:0});
  broken[37]^=1;
  const invalid=await openArchive(new Blob([broken]));
  await assert.rejects(invalid.read(0));
});
test('stream decoder verifies actual length even with a forged size in the ZIP directory',async()=>{
  const data=randomBytes(160000);
  data.writeUInt32LE(0x04034b50);
  const packed=Buffer.from(zipSync({'demo.apk':data}));
  const archive=await openArchive(new Blob([packed]));
  const item=await archive.read(0);
  assert.equal(item.payload.size,data.length);
  packed.writeUInt32LE(100,packed.readUInt32LE(packed.length-6)+24);
  const forged=await openArchive(new Blob([packed]));
  await assert.rejects(forged.read(0));
});
