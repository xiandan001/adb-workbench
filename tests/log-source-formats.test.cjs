const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { zipSync, strToU8 } = require('fflate');
const os = require('node:os');
const path = require('node:path');
const { parseLogLine } = require('../electron/lib/log-line-parser.cjs');
const { readLogFile } = require('../electron/lib/log-file-reader.cjs');

async function fixture(t, name, content) {
  const dir=await mkdtemp(path.join(os.tmpdir(),'awb-format-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,name); await writeFile(file,content); return file;
}
test('Veylo scrubbed scrcpy events preserve source identity and timestamp without trusting imported IDs',()=>{
  const raw=JSON.stringify({time:'2026-12-23T07:10:42.991Z',source:'tool',event:'output',tool:'scrcpy',message:'adb: error: connect failed: closed\n',id:'wrong',deviceId:'untrusted',attemptNumber:1});
  const row=parseLogLine('file',raw,{id:'local'});
  assert.equal(row.id,'local');assert.equal(row.deviceId,undefined);assert.equal(row.tag,'scrcpy');
  assert.equal(row.level,'E');assert.equal(row.logFormat,'veylo');assert.equal(row.ts,Date.parse('2026-12-23T07:10:42.991Z'));
  assert.equal(row.raw,raw);
  assert.equal(parseLogLine('file','{"random":true}').clockBasis,'unknown');
});
test('special formats keep exact raw text; relative clocks are never host wall time',()=>{
  for(const [format,raw] of [
    ['kernel','<3>[  123.403421] thermal alert'],
    ['uart','U-Boot 2025.10 (Sep 10 2025)'],
    ['anr','----- pid 5270 at 2026-11-04 20:15:36 -----'],
    ['tombstone','    #00 pc 0000000000103ec0  /system/lib64/libexample.so'],
    ['scrcpy','ERROR: "adb push" returned with value 1'],
    ['rk','14:23:22 Test Device Fail'],
    ['mtk','12/23/2026 09:02:05.813 SPFlashToolV6[32620][35492][D]: CmdExecutor::execute(): CMD:FLASH-ALL command execute failed, error msg: data_mux receive timeout or canceled..'],
    ['stack','Caused by: java.lang.IllegalStateException'],
    ['gap','[VeyloGap] 2026-12-23T08:00:00.000Z / 2026-12-23T08:00:04.000Z / 4000 ms'],
  ]){
    const row=parseLogLine('file',raw);assert.equal(row.logFormat,format);assert.equal(row.raw,raw);
    if(['kernel','uart','rk'].includes(format)) assert.equal(row.ts,undefined);
  }
});
test('UTF16 and GB18030 logs are detected without user input',async t=>{
  const text='\uFEFF12-23 07:10:42.991 1 2 E Touch: 书写卡顿\r\n';
  for(const bytes of [Buffer.from(text,'utf16le'),Buffer.from(text,'utf16le').swap16()]){
    const file=await fixture(t,'test.log',bytes);
    const result=await readLogFile(file,{requestId:'id'});
    assert.equal(result.entries[0].message,'书写卡顿');
  }
  const gb=await fixture(t,'test.txt',Buffer.from([0xd6,0xd0,0xce,0xc4,10]));
  assert.equal((await readLogFile(gb,{requestId:'id'})).entries[0].raw,'中文');
});
test('bugreport ZIP streams only selected text evidence, never extracts paths', async t=>{
  const bytes=zipSync({'bugreport-fixture.txt':strToU8('------ SYSTEM LOG ------\n12-23 07:10:42.991 12 22 E Touch: latency\n'),
    'FS/data/anr/anr_1':strToU8('Cmd line: com.demo\n'), 'FS/data/other/secret.txt':strToU8('unrelated'), 'video.mp4':new Uint8Array(10)});
  const file=await fixture(t,'bugreport.zip',bytes);
  const result=await readLogFile(file,{requestId:'id'});
  assert.deepEqual(result.entries.map(row=>row.raw),['------ SYSTEM LOG ------','12-23 07:10:42.991 12 22 E Touch: latency','Cmd line: com.demo']);
  assert.ok(result.entries.every(row=>row.fileName && Number.isSafeInteger(row.lineNumber)));
  const bad=await fixture(t,'bad.zip',zipSync({'../bugreport.txt':strToU8('secret')}));
  await assert.rejects(readLogFile(bad,{requestId:'id'}));
});
