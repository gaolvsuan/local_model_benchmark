'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {options,select,summarize}=require('../src/suite.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {supported}=require('../src/dsh.cjs');
const {describe}=require('../src/drivers.cjs');
const {Store}=require('../src/store.cjs');

const model=describe({name:'offline',engine:'mock'}),profile='4070-laptop';
const hw={gpu:'RTX 4070 Laptop GPU',hardware:{driver:'test'}};
const event=i=>({step:i,round:1,tool:'list_files',path:'',ok:true});
function report(config={}) {
  const job=create(options({profile,mode:'harness',groups:['base'],repeats:1,...config}),hw,[model]);
  Object.assign(job,{status:'incomplete',source:'external',dshVersion:supported});
  const q=select(job)[0];
  return {job,answers:[{model:model.id,question:q.id,output:'{}',status:'ok',finishReason:'stop',
    trial:1,seed:42,harness:{events:[event(1)],turns:2}}]};
}
test('the declared and measured windows must agree for external and per-tier reports',()=>{
  const data=report(),row=data.job.rows[0];
  row.runtime={requestedCtx:8192};
  assert.equal(importedReport(data).job.rows[0].runtime.requestedCtx,8192);
  data.job.ctx=32768;
  assert.throws(()=>importedReport(data),/上下文/);
  row.runtime.ctx=32768;
  assert.throws(()=>importedReport(data),/上下文/);
  row.runtime.requestedCtx=32768;
  assert.doesNotThrow(()=>importedReport(data));
  const context=report({mode:'context',tiers:[131072,262144]});
  const a=context.answers[0];
  a.runtime={requestedCtx:131072,ctx:262144};
  assert.throws(()=>importedReport(context),/档位/);
  a.runtime.ctx=131072;
  assert.doesNotThrow(()=>importedReport(context));
});
test('clipped inputs retain sanitized tool evidence across multiple exports',()=>{
  const data=report(),a=data.answers[0];
  a.inputTruncated=true;
  a.harness.events[0].privateField='do not import';
  a.harness.runtime={passed:true};
  const first=importedReport(data);
  const again=importedReport(first).answers[0];
  assert.equal(again.status,'error');
  assert.equal(again.failure,'上下文不足');
  assert.equal(again.practicalScore,null);
  assert.deepEqual(again.harness,{turns:2,events:[event(1)]});
  assert.equal(first.job.status,'incomplete');
});
test('v7 refuses early calls limits, extra replies, missing reasons and unexecuted tool calls',()=>{
  const data=report(),a=data.answers[0];
  Object.assign(a,{output:'',finishReason:'length',limitReason:'calls'});
  assert.throws(()=>importedReport(data),/用满/);
  a.harness.turns=24;
  assert.throws(()=>importedReport(data),/调用次数/);
  a.harness.events=Array.from({length:24},(_,i)=>event(i+1));
  const back=importedReport(data).answers[0];
  assert.equal(back.failure,'调用上限');
  assert.equal(back.score,0);
  a.harness.responses=['{}'];
  assert.throws(()=>importedReport(data),/单轮/);
  delete a.harness.responses;
  delete a.limitReason;
  assert.throws(()=>importedReport(data),/截断/);
  Object.assign(a,{limitReason:'output',limitStep:24,limitRound:1});
  assert.throws(()=>importedReport(data),/调用次数/);
  a.harness.events.pop();
  assert.equal(importedReport(data).answers[0].failure,'输出上限');
});
test('v7 validates the completed prefix on a 48-step dialogue budget',()=>{
  const data=report({groups:['dialogue']}),a=data.answers[0];
  Object.assign(a,{output:'',finishReason:'max_tokens',limitReason:'calls',
    harness:{events:[event(1)],turns:3,responses:['{}']}});
  assert.throws(()=>importedReport(data),/用满/);
  a.limitReason='output';
  assert.throws(()=>importedReport(data),/截断位置/);
  Object.assign(a,{limitStep:3,limitRound:2});
  const verified=importedReport(importedReport(data)).answers[0];
  assert.equal(verified.failure,'输出上限');
  assert.equal(verified.limitRound,2);
  assert.equal(verified.limitStep,3);
  assert.deepEqual(verified.harness.responses,['{}']);
  a.limitRound=3;
  assert.throws(()=>importedReport(data),/轮次/);
});
test('archived v6 reports retain original scoring, trial count and seed schedule',()=>{
  for(const repeats of [1,3]) {
    const data=report({repeats});
    const old='harness-6-c0a555fda3';
    data.job.suiteVersion=old;
    const tasks=select(data.job);
    assert(tasks.every(q=>q.harnessV6));
    data.answers=tasks.map(q=>({...data.answers[0],question:q.id,trial:undefined,seed:undefined}));
    Object.assign(data.answers[0],{output:'',finishReason:'length',limitReason:'calls'});
    const result=importedReport(importedReport(data));
    assert.equal(result.job.status,'completed');
    assert.equal(result.job.suiteVersion,old);
    assert.equal(result.job.total,12*repeats);
    assert.equal(result.job.rows[0].metrics.harness.stats.runs.length,repeats);
    assert.equal(result.answers.at(-1).seed,41+repeats);
    assert.match(options(data.job).suiteVersion,/^harness-10-/);
    delete data.job.repeats;
    assert.throws(()=>importedReport(data),/次数/);
  }
});
test('energy denominator and successful output exclude the failed retry counted in usage',t=>{
  const job=create(options({profile,mode:'performance',ctx:2048,repeats:1}),hw,[model]);
  assert.equal(job.total,2);
  const records=select(job).map((q,i)=>({question:q.id,model:model.id,status:'ok',tokens:200,output:'ok',
    telemetry:{session:job.id,powerSource:'draw',durationMs:2000,startMs:2000*i,samples:[[0,100,60],[1000,100,60]]}}));
  records[0].failedAttempts=[{status:'error',tokens:50}];
  const row=job.rows[0];
  summarize(row,records,job);
  assert.equal(row.metrics.usage.tokens,450);
  assert.equal(row.metrics.energyTokens,400);
  assert.equal(row.metrics.energyWh,0.111111111);
  assert.equal(row.metrics.tokensPerJ,1);
  delete row.metrics.energyTokens;
  const store=new Store(':memory:');
  t.after(()=>store.close());
  job.status='completed';
  store.save(job,records);
  assert.equal(store.jobs()[0].rows[0].metrics.energyTokens,400);
  assert.equal(store.report(job.id).job.rows[0].metrics.energyTokens,400);
  const stored=store.db.prepare('SELECT summary FROM batch WHERE id=?').get(job.id);
  assert.equal(JSON.parse(stored.summary).rows[0].metrics.energyTokens,undefined);
});
