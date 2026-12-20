'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Runner}=require('../src/runner.cjs');
const {Store}=require('../src/store.cjs');
const {supported}=require('../src/dsh.cjs');
const {describe}=require('../src/drivers.cjs');
const {importedReport}=require('../src/reports.cjs');
const {options,select,UnsupportedContext}=require('../src/suite.cjs');

const model=describe({name:'offline',engine:'mock'}),profile='4070-laptop';
const hw={gpu:'RTX 4070 Laptop GPU',detected:profile,hardware:{driver:'test'}};
const driver={models:()=>[model],inspect:async()=>hw,sample:async()=>hw,idle:()=>true,
  open:async()=>({runtime:{requestedCtx:8192}}),close:async()=>{}};
const last='harness-12#3';

function fail(store,kind) {
  store.db.exec(`CREATE TEMP TRIGGER fail_write BEFORE INSERT ON answer WHEN NEW.question='${last}'
    BEGIN SELECT RAISE(${kind==='IGNORE'?'IGNORE':kind+", 'simulated failure'"}); END`);
}
function setup(t,failRequest=false) {
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const ids=[];
  const client={detectDSH:()=>({available:true,version:supported}),runHarness:async (ep,engine,job,q)=>{
    ids.push(q.id);
    if(failRequest && q.id===last){failRequest=false;throw Error('synthetic');}
    return {output:'{}',finishReason:'stop',harness:{events:[],turns:1},tokens:2,inputTokens:10};
  }};
  const runner=new Runner(driver,store,async()=>{},client);
  async function run(id) {
    const result=await runner.request('POST',id?'retry':'start',id?{id}:{profile,mode:'harness',groups:['base'],models:[model.id]});
    await runner.current.promise;
    return store.report(result.id);
  }
  return {store,ids,run,runner};
}
for(const kind of ['ABORT','ROLLBACK','IGNORE']) test('last answer '+kind+' preserves committed progress and retries once',async t=>{
  const {store,ids,run}=setup(t);
  fail(store,kind);
  const report=await run(),{job,answers}=report,row=job.rows[0];
  assert.equal(job.total,36);
  assert.equal(answers.length,35);
  assert.equal(job.done,35);
  assert.equal(row.done,35);
  assert.equal(row.metrics.attempts,35);
  assert.equal(row.score,null);
  assert.equal(job.status,'incomplete');
  assert.equal(row.status,'incomplete');
  assert.match(row.error,/保存失败/);
  assert.equal(importedReport(report).job.status,'incomplete');
  store.db.exec('DROP TRIGGER fail_write');
  const recovered=await run(job.id);
  assert.deepEqual(ids.slice(36),[last]);
  assert.equal(recovered.job.status,'completed');
  assert.equal(recovered.job.done,36);
  assert.equal(recovered.answers.length,36);
  assert.equal(importedReport(recovered).job.status,'completed');
});

test('failed retry does not overwrite the persisted error with an uncommitted success',async t=>{
  const {store,ids,run}=setup(t,true);
  const {job,answers}=await run();
  assert.equal(answers.at(-1).status,'error');
  fail(store,'ABORT');
  const failed=await run(job.id);
  assert.equal(failed.job.status,'incomplete');
  assert.equal(failed.job.rows[0].status,'incomplete');
  assert.equal(failed.job.rows[0].metrics.attempts,36);
  assert.equal(failed.job.rows[0].score,null);
  assert.deepEqual(failed.answers.at(-1),answers.at(-1));
  store.db.exec('DROP TRIGGER fail_write');
  const ok=await run(job.id);
  assert.equal(ok.job.status,'completed');
  assert.deepEqual(ids.slice(36),[last,last]);
  assert.equal(ok.job.rows[0].metrics.attempts,37);
  assert.equal(ok.answers.at(-1).failedAttempts.length,1);
});

for (const refresh of [true,false]) test('persistent disk failure recovers on '+(refresh?'refresh':'direct retry'),async t=>{
  const {store,ids,run,runner}=setup(t);
  store.db.exec(`CREATE TEMP TRIGGER disk_full BEFORE UPDATE ON batch
    WHEN (SELECT count(*) FROM answer)>=35 BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
  const {job}=await run();
  const owner=()=>store.db.prepare('SELECT owner FROM batch WHERE id=?').get(job.id).owner;
  assert.equal(owner(),process.pid);
  assert.equal(job.done,35);
  assert.equal(job.status,'running');
  const view=await runner.state();
  assert.equal(view.active,null);
  assert.equal(view.jobs[0].status,'incomplete');
  assert.match(view.jobs[0].error,/磁盘/);
  assert.equal(view.jobs[0].rows[0].status,'incomplete');
  const report=await runner.request('GET','report/'+job.id);
  assert.equal(importedReport(report).job.done,35);
  await assert.rejects(run(job.id),{status:503});
  store.db.exec('DROP TRIGGER disk_full');
  if (refresh) {
    assert.equal((await runner.state()).jobs[0].status,'incomplete');
    assert.equal(owner(),null);
  }
  const done=await run(job.id);
  assert.equal(done.job.status,'completed');
  assert.equal(owner(),null);
  assert.deepEqual(ids.slice(36),[last]);
});

test('storage recovery leaves tasks held by another owner untouched',async t=>{
  const {store,runner,run}=setup(t);
  const {job}=await run();
  const foreign=process.pid+1;
  store.db.prepare('UPDATE batch SET owner=? WHERE id=?').run(foreign,job.id);
  runner.failedWrite=job.id;
  await runner.state();
  assert.equal(store.db.prepare('SELECT owner FROM batch WHERE id=?').get(job.id).owner,foreign);
  assert.equal(store.report(job.id).job.status,'completed');
});

test('unsupported tier is atomic and an old partial skip can be recovered without opening a model',async t=>{
  const {store,runner}=setup(t);
  let opens=0;
  runner.driver={...driver,open:async()=>{opens++;throw new UnsupportedContext('synthetic limit');}};
  const config=options({mode:'context',profile,tiers:[131072]});
  const tasks=select(config);
  assert.equal(tasks.length,3);
  store.db.exec(`CREATE TEMP TRIGGER skip_middle BEFORE INSERT ON answer WHEN
    (SELECT count(*) FROM answer)=1 BEGIN SELECT RAISE(ABORT, 'partial skip'); END`);
  const {id}=await runner.request('POST','start',{...config,models:[model.id]});
  await runner.current.promise;
  const {job,answers}=store.report(id);
  assert.equal(opens,1);
  assert.equal(job.status,'incomplete');
  assert.equal(job.done,0);
  assert.equal(answers.length,0);
  store.db.exec('DROP TRIGGER skip_middle');
  const old={model:model.id,question:tasks[0].id,status:'unsupported',output:'',error:'legacy skip'};
  job.rows[0].done=job.done=1;
  store.save(job,[old]);
  await runner.request('POST','retry',{id});
  await runner.current?.promise; // A no-op recovery may already be complete.
  assert.equal(opens,1);
  const restored=importedReport(store.report(id));
  assert.equal(restored.job.status,'completed');
  assert.equal(restored.answers.length,3);
  assert(restored.answers.every(a=>a.status==='unsupported'&&a.error==='legacy skip'));
});
