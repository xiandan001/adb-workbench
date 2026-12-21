const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash,randomUUID}=require('node:crypto');
const {createProcessor}=require('../electron/lib/trace-processor.cjs');
const {checkSql}=require('../electron/lib/trace-processor-query.cjs');
test('only readonly row-bounded SELECT with safe functions is available to the renderer',()=>{
  for(const sql of ['attach database','SELECT 1; DELETE FROM slice','SELECT readfile(123)','WITH x AS (SELECT 1) INSERT INTO x VALUES (4)','SELECT LOAD_EXTENSION(1)','SELECT randomblob(123)'])assert.throws(()=>checkSql(sql));
  assert.match(checkSql("SELECT count(*) FROM slice WHERE name LIKE 'App%';"),/LIMIT 1001$/);
});
const executable=path.resolve('build/perfetto/trace_processor_shell.exe');
test('official warm stdio session handles streams, SQL errors, boundaries, cancellation and replaced files',{skip:process.platform!=='win32'||!require('node:fs').existsSync(executable)},async t=>{
  const root=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'trace-engine-'));
  const id=randomUUID(),file=path.join(root,id+'.pftrace');
  const bytes=process.env.PERF_TRACE_SAMPLE?await fs.readFile(process.env.PERF_TRACE_SAMPLE):Buffer.from([10,2,64,1]);
  await fs.writeFile(file,bytes);
  const report={id,bytes:bytes.length,digest:createHash('sha256').update(bytes).digest('hex')};
  const service=createProcessor({root,executable});
  t.after(async()=>{await service.close();await fs.unlink(file);await fs.rmdir(root);});
  const query=sql=>service.handle({summary:async()=>report},{action:'query',id,sql});
  const first=await query("select -5 as val, 1.25 as seconds, null as missing, '中文' as label");
  assert.equal(first.ok,true,JSON.stringify(first));
  assert.deepEqual(first.result.rows,[{val:-5,seconds:1.25,missing:null,label:'中文'}]);
  assert.equal((await query('select * from nonexistent')).code,'sql');
  assert.equal((await query('select 42 as n')).result.rows[0].n,42);
  if(process.env.PERF_TRACE_SAMPLE){
    const evidence='SELECT (SELECT count(*) FROM android_binder_txns x) AS binder,'+
      ' (SELECT count(*) FROM android_input_events y) AS input';
    const cold=await query(evidence);
    assert.equal(cold.ok,true,JSON.stringify(cold));
    const deep=await service.handle({summary:async()=>report},{id,action:'deep'});
    assert.equal(deep.ok,true);
    assert.deepEqual((await query(evidence)).result.rows,cold.result.rows);
    const result=await query('SELECT id,ts FROM slice ORDER BY ts');
    assert.equal(result.result.rows.length,1000);
    assert(result.result.limited);
    const [{startMs,endMs}]=(await query('select trace_start()/1e6 startMs, trace_end()/1e6 endMs')).result.rows;
    for(const mode of ['cpu','state','slice']){
      const response=await service.handle({summary:async()=>report},{action:'timeline',id,mode,startMs,endMs});
      assert(response.ok,response.detail);
      assert(response.result.rows.length>0&&response.result.rows.length<=4000);
    }
    const long=query('SELECT count(*) FROM slice a, slice b, slice c');
    await new Promise(resolve=>setTimeout(resolve,70));
    await service.handle(null,{action:'cancelDeep',id});
    assert.equal((await long).code,'cancelled');
    assert.deepEqual((await query(evidence)).result.rows,cold.result.rows);
  }
  await fs.writeFile(file,Buffer.alloc(1));
  await assert.rejects(query('SELECT 1'),{code:'changed'});
});
