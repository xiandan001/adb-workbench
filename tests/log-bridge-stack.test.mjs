import test from 'node:test';
import assert from 'node:assert/strict';
import {parseStack,restoreFrames} from '../src/shared/logStack.js';

test('deepest caused-by app frame wins over framework and wrapper, with full symbols preserved',()=>{
  const stack=parseStack(['FATAL EXCEPTION: main','at example.app.Entry.run(Entry.java:18)',
    'Caused by: java.lang.IllegalArgumentException: bad input',' at android.os.Handler.handle(Handler.java:23)',
    ' at example.app.board.Render.draw(Render.kt:391)',' at java.lang.Thread.run(Thread.java:812)'].join('\n'),'example.app');
  assert.equal(stack.frames.length,4);
  assert.equal(stack.cause,'java.lang.IllegalArgumentException: bad input');
  assert.equal(stack.primary.file,'Render.kt');
  assert.equal(stack.primary.line,391);
  assert.equal(stack.primary.method,'draw');
});

test('mapping applies original line ranges and Kotlin source metadata and exposes ambiguity',async()=>{
  const source='at a.b(SourceFile:13)\nat a.c(Unknown Source:1)';
  const mapping=['example.app.FeatureKt -> a:',
    '# {"id":"sourceFile","fileName":"FeatureScreen.kt"}',
    '    12:14:void show(java.lang.String):75:77 -> b',
    '    11:11:int notThis():64 -> b',
    '    1:1:void one():5 -> c',
    '    1:1:void two():8 -> c'].join('\r\n');
  const result=await restoreFrames(parseStack(source),new Blob([mapping]),'mapping.txt');
  assert.equal(result.frames[0].file,'FeatureScreen.kt');
  assert.equal(result.frames[0].method,'show');
  assert.equal(result.frames[0].line,76);
  assert.equal(result.frames[0].original.className,'a');
  assert.deepEqual(result.frames.slice(1).map(row=>row.method),['one','two']);
  assert.equal(result.frames[1].ambiguous,true);
});

const tombstone='#00 pc 0000000000001054 /data/app/split/lib/arm64/libpaper.so (BuildId: 00112233445566778899aabbccddeeff)';
test('Breakpad requires the matching module ID and maps a Native PC to an exact source line',async()=>{
  const file=new Blob(['MODULE Linux arm64 33221100554477668899AABBCCDDEEFF0 libpaper.so\nFILE 0 /tmp/Source/Paper.cpp\nFUNC 1000 100 0 Canvas::Draw()\n1050 10 462 0\n']);
  const stack=parseStack(tombstone);
  const result=await restoreFrames(stack,file,'paper.sym');
  assert.equal(result.primary.file,'Paper.cpp');
  assert.equal(result.primary.line,462);
  assert.match(result.primary.method,/Canvas::Draw/);
  await assert.rejects(restoreFrames(parseStack(tombstone.replace('00112233','00112232')),file,'paper.sym'),/BUILD_ID/);
  await assert.rejects(restoreFrames(parseStack(tombstone.split(' (BuildId')[0]),file,'paper.sym'),/BUILD_ID/);
});

function elf() {
  const data=Buffer.alloc(512);
  data.set([127,69,76,70,2,1,1]);
  data.writeBigUInt64LE(64n,40);data.writeUInt16LE(64,58);data.writeUInt16LE(4,60);
  function section(index,type,offset,size){
    const base=64+index*64;
    data.writeUInt32LE(type,base+4);
    data.writeBigUInt64LE(BigInt(offset),base+24);
    data.writeBigUInt64LE(BigInt(size),base+32);
  }
  section(1,7,320,32);section(2,2,352,24);section(3,3,376,17);
  data.writeUInt32LE(3,64*3+40);data.writeBigUInt64LE(24n,64*3+56);
  data.writeUInt32LE(4,320);data.writeUInt32LE(16,324);data.writeUInt32LE(3,328);
  data.write('GNU\0',332);data.set(Buffer.from('00112233445566778899aabbccddeeff','hex'),336);
  data.writeUInt32LE(1,352);data[356]=2;data.writeUInt16LE(1,358);
  data.writeBigUInt64LE(0x1000n,360);data.writeBigUInt64LE(0x100n,368);
  data.write('\0drawBuffer\0',376);
  return data;
}
test('verified ELF symbol resolution never executes the input file and fails closed on malformed bounds',async()=>{
  const stack=parseStack(tombstone);
  const result=await restoreFrames(stack,new Blob([elf()]),'libpaper.so');
  assert.match(result.primary.method,/drawBuffer.*0x54/);
  assert.equal(result.primary.file,undefined);
  await assert.rejects(restoreFrames(parseStack(tombstone.replace('00112233','00112232')),new Blob([elf()]),'libpaper.so'),/BUILD_ID/);
  const invalid=elf();invalid.writeBigUInt64LE(0xffffffffffffffffn,40);
  await assert.rejects(restoreFrames(stack,new Blob([invalid]),'libpaper.so'),/FORMAT/);
});
