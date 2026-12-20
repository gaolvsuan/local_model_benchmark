'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Runner } = require('../src/runner.cjs');
const { Store } = require('../src/store.cjs');
const { create } = require('../src/reports.cjs');
const { options,select } = require('../src/suite.cjs');

function fixture(t, config = {}, count = 1) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const runner = new Runner({},store);
  const machine = {gpu:'RTX 5080',hardware:{cpu:'probe',driver:'1',totalMiB:16384,ramMiB:32768}};
  const models = Array.from({length:count},(_,i) => ({
    id:'model-'+String(i+1).repeat(20),name:'sample '+i,engine:'llama',quant:'Q4',sizeBytes:512
  }));
  const job = create(options({profile:'5080-desktop',mode:'performance',ctx:8192,repeats:1,...config}),machine,models);
  job.status = 'completed';
  if (job.mode === 'harness') job.dshVersion = '0.3.0-rc.4';
  for (const row of job.rows) {
    row.runtime = {ctx:job.ctx,ngl:2,build:'sample'};
    row.metrics = {loadMs:11,vramMiB:103};
  }
  const answers = models.flatMap(m => select(job).map(q => ({
    question:q.id,model:m.id,status:'ok',output:'{}',finishReason:'stop',tokens:3,inputTokens:51,
    elapsedMs:20,ttftMs:8,inputTruncated:false,
    ...(job.mode==='harness' ? {trial:1,seed:42,harness:{turns:3,events:[],responses:['{}','{}','{}']}} : {}),
    ...(job.mode==='context' ? {runtime:{ctx:q.ctxTarget},inputTokens:q.ctxTarget} : {})
  })));
  const full = {job,answers};
  const partial = structuredClone(full);
  partial.job.status = 'incomplete';
  partial.answers.pop();
  return {store,full,partial,send:data=>runner.request('POST','import',data)};
}

test('completion keeps the original task, models and recorded attempts, regardless of answer order',async t=>{
  const {store,full,partial,send} = fixture(t,{},2);
  const {id} = await send(partial);
  const initial = store.report(id);
  for (const change of [
    r => r.job.created = '2020-01-01T00:00:00.000Z',
    r => r.job.hardware.driver = '2',
    r => r.job.hardware.cpu = 'other',
    r => r.job.rows[0].engine = 'other',
    r => r.job.rows[1].name = 'renamed',
    r => r.job.rows[1].quant = 'Q8',
    r => r.job.rows[0].sizeBytes++,
    r => r.job.rows[1].runtime.ngl++,
    r => r.job.rows[0].metrics.loadMs++,
    r => r.job.rows[0].metrics.vramMiB++,
    r => r.job.rows[1].metrics.vramMiB--,
    r => r.answers[0].output = 'changed',
    r => r.answers.at(-2).tokens++,
    r => r.answers[1].elapsedMs++,
    r => r.answers[0].failedAttempts = [{status:'timeout'}]
  ]) {
    const changed = structuredClone(full);
    change(changed);
    await assert.rejects(send(changed),{status:409});
    assert.deepEqual(store.report(id),initial);
  }
  full.answers.reverse();
  full.job.rows[1].metrics.vramMiB++;
  assert.equal((await send(full)).id,id);
  assert.equal(store.jobs().length,1);
  assert.equal(store.report(id).job.status,'completed');
});

test('control completion cannot replace a scored zero or its intermediate dialogue',async t=>{
  const {store,full,partial,send} = fixture(t,{mode:'harness',groups:['control']});
  const {id} = await send(partial);
  const changed = structuredClone(full);
  changed.answers[0].harness.responses[0] = '{"changed":true}';
  await assert.rejects(send(changed),{status:409});
  assert.equal(store.report(id).answers[0].harness.responses[0],'{}');
  full.answers[0].score = full.answers[0].practicalScore = 100;
  assert.equal((await send(full)).id,id);
  assert.equal(store.report(id).answers[0].score,0);
});

test('completion preserves previously sent failures and allows a new runtime after only failures',async t=>{
  const {store,full,partial,send} = fixture(t);
  const history = [{status:'timeout',error:'first',elapsedMs:5,inputTokens:21,tokens:1}];
  const failed = {status:'error',error:'second',elapsedMs:9,inputTokens:23,tokens:2};
  const {model,question} = partial.answers[0];
  partial.answers = [{model,question,output:'',...failed,failedAttempts:history}];
  const {id} = await send(partial);
  full.job.rows[0].runtime.ngl++;
  await assert.rejects(send(full),{status:409});
  full.answers[0].failedAttempts = [...history,{...failed,tokens:1}];
  await assert.rejects(send(full),{status:409});
  full.answers[0].failedAttempts = [...history,failed,{status:'timeout',error:'third',elapsedMs:10}];
  assert.equal((await send(full)).id,id);
  assert.equal(store.report(id).job.rows[0].metrics.attempts,full.answers.length+3);
});

test('a skipped tier stays skipped and unsent preparation failures do not create requests',async t=>{
  const {store,full,partial,send} = fixture(t,{mode:'context',tiers:[131072,262144]});
  const skip = ({model,question}) => ({model,question,status:'unsupported',output:'',error:'unsupported'});
  partial.answers = partial.answers.slice(0,3).map(skip);
  const {model,question,runtime} = full.answers[3];
  partial.answers.push({model,question,runtime,status:'error',notSent:true,output:'',error:'not sent'});
  const {id} = await send(partial);
  await assert.rejects(send(full),{status:409});
  full.answers.splice(0,3,...full.answers.slice(0,3).map(skip));
  assert.equal((await send(full)).id,id);
  assert.equal(store.report(id).job.rows[0].metrics.attempts,3);
});
