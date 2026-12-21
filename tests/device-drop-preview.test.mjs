import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,stat,unlink,rmdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';
import {classify} from '../electron/lib/workbench-drop.cjs';
import {openNativeArchive,recognize,readList} from '../electron/lib/device-local-preview.cjs';
import {openArchive} from '../src/shared/studioArchive.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRdcAAAAASUVORK5CYII=','base64');

test('drop routes distinguish compressed traces, archives, packages and documents',()=>{
  for(const name of ['ARCHIVE.RAR','alpha.tar','a.tar.gz','a.tar.xz','a.tgz','a.7z','test.png.gz'])assert.equal(classify(name),'archive');
  for(const name of ['example.hap','example.apk','example.hsp'])assert.equal(classify(name),'apk');
  assert.equal(classify('test.pftrace.gz'),'trace');
  assert.equal(classify('photo.bmp'),'vision');
  assert.equal(classify('file.zip',true),'transfer');
});
test('gzip selection uses a bounded memory stream, not an extraction path',async()=>{
  const archive=await openArchive(new File([gzipSync(png)],'demo.png.gz'));
  const image=await archive.read(0);
  assert.equal(image.payload.name,'demo.png');
  assert.deepEqual(Buffer.from(await image.payload.arrayBuffer()),png);
  const bomb=await openArchive(new File([gzipSync(Buffer.alloc(800000))],'large.png.gz'));
  await assert.rejects(bomb.read(0));
});
test('native lists never hand off traversal, wildcard, option or duplicated names',()=>{
  assert.deepEqual(readList(Buffer.from('../a.apk\n*.png\n-d.png\na.jpg\nother.txt\n')).map(entry=>entry.category),
    ['blocked','blocked','blocked','vision','other']);
  assert.throws(()=>readList(Buffer.from('same\nsame')));
});
test('platform tar reads a granted archive member into a pipe, never writes it and rejects a changed source',
  {skip:process.platform!=='win32'},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'desktop-preview-'));
    const image=join(dir,'preview.png'),path=join(dir,'sample.tar');
    t.after(async()=>{await unlink(image).catch(()=>{});await unlink(path).catch(()=>{});await rmdir(dir);});
    await writeFile(image,png);
    execFileSync(join(process.env.SystemRoot,'System32','tar.exe'),['-cf',path,'-C',dir,'preview.png']);
    await unlink(image);
    const file=await stat(path),grant={path,size:file.size,modified:file.mtimeMs};
    const list=await openNativeArchive(grant);
    assert.equal(list.items[0].name,'preview.png');
    const selected=await openNativeArchive({...grant,id:0});
    assert.deepEqual(selected.bytes,png);
    await assert.rejects(stat(image));
    await writeFile(path,'changed');
    await assert.rejects(openNativeArchive(grant));
  });
test('OCR accepts validated pixels only; image data never appears in a shell command',async()=>{
  let called=false;
  const helper=async(command,args,bytes)=>{
    called=true;
    assert.match(command,/powershell\.exe$/i);
    assert.ok(args.includes('-NonInteractive'));
    assert.ok(!args.includes(png.toString('base64')));
    assert.deepEqual(bytes,png);
    return Buffer.from('123456');
  };
  await assert.rejects(recognize({png:Buffer.from('invalid')},helper));
  assert.equal(called,false);
  const result=await recognize({png},helper);
  assert.equal(result.text,'123456');
});
