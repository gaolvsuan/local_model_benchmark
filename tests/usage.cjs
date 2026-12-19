'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tokenUsage, tokenFields } = require('../src/usage.cjs');
const { Store } = require('../src/store.cjs');
const { Runner } = require('../src/runner.cjs');
const { describe, completion } = require('../src/drivers.cjs');
const { importedReport } = require('../src/reports.cjs');
const { version } = require('../src/suite.cjs');

test('partial totals keep independent coverage and use only paired measurements for averages and cache rates', () => {
  const usage = tokenUsage([
    { inputTokens:100, tokens:10, cachedTokens:25, reasoningTokens:8,
      failedAttempts:[{ status:'error',inputTokens:25,cachedTokens:5 }] },
    { status:'timeout',tokens:7, reasoningTokens:0 },
    { inputTokens:10, tokens:4, reasoningTokens:2 },
    { inputTokens:0, tokens:0, cachedTokens:0 },
    { cachedTokens:10 },
  ]);
  assert.deepEqual(usage, {
    inputTokens:135, tokens:21, totalTokens:124, cachedTokens:40, reasoningTokens:10, uncachedTokens:95,
    cachePct:24, avgTokens:41.33, requests:6,
    counts:{ inputTokens:4, tokens:4, totalTokens:3, cachedTokens:4, reasoningTokens:3, uncachedTokens:3 },
  });
});

test('unknown and invalid counters stay missing, zero remains known, subsets never inflate totals', () => {
  const invalid = tokenFields({ inputTokens:-1, tokens:1.5, cachedTokens:'2', reasoningTokens:Infinity });
  assert.deepEqual(invalid,{inputTokens:null,tokens:null,cachedTokens:null,reasoningTokens:null});
  const unknown = tokenUsage([invalid,{}]);
  assert.equal(unknown.totalTokens,null);
  assert.equal(unknown.avgTokens,null);
  assert.equal(unknown.counts.totalTokens,0);
  const zero = tokenUsage([{ inputTokens:0,tokens:0,cachedTokens:0,reasoningTokens:0 }]);
  assert.equal(zero.totalTokens,0);
  assert.equal(zero.avgTokens,0);
  assert.equal(zero.cachePct,null);
  const bad = tokenUsage([{ inputTokens:10,tokens:2,cachedTokens:12,reasoningTokens:3 }]);
  assert.equal(bad.totalTokens,12);
  for (const k of ['cachePct','uncachedTokens','cachedTokens','reasoningTokens']) assert.equal(bad[k],null);
});

test('usage packets are cumulative, streamed zeroes and independently reported fields are retained', async t => {
  const packets = [
    { choices:[{ delta:{content:'ok'} }], usage:{ prompt_tokens:10,completion_tokens:1 } },
    { choices:[{ finish_reason:'stop' }], usage:{ completion_tokens:4,completion_tokens_details:{reasoning_tokens:0} } },
    { usage:{ prompt_tokens_details:{cached_tokens:0} } },
  ];
  t.mock.method(globalThis,'fetch',async () => new Response(
    packets.map(p=>'data: '+JSON.stringify(p)).join('\n')+'\ndata: [DONE]\n',
    { headers:{ 'content-type':'text/event-stream' } }));
  const result = await completion({name:'fixture',port:8080},'mock',{version},'mock');
  assert.deepEqual(tokenFields(result),{ inputTokens:10,tokens:4,cachedTokens:0,reasoningTokens:0 });
  packets.push({error:'mock stream error'});
  const captured = {};
  await assert.rejects(completion({name:'fixture',port:8080},'mock',{version},'mock',undefined,undefined,
    fields => Object.assign(captured,fields)));
  assert.deepEqual(captured,tokenFields(result));
});

test('retry counts the failed attempt once, skips warm-up and survives report transfer', async t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const item = describe({ name:'Offline',engine:'mock' });
  const machine = { detected:'4070-laptop', gpu:'NVIDIA GeForce RTX 4070 Laptop GPU', hardware:{driver:'mock'} };
  const runner = new Runner({
    inspect:async () => machine, sample:async () => machine, idle:() => true,
    models:() => [item], open:async () => ({ name:item.name, port:8080 }), close:async () => {},
  },store);
  let n = 0;
  t.mock.method(globalThis,'fetch',async (_,request) => {
    const warmup = JSON.parse(request.body).max_tokens === 16;
    const count = warmup ? 10 : ++n;
    const usage = {prompt_tokens:count*10,completion_tokens:count,
      prompt_tokens_details:{cached_tokens:2},completion_tokens_details:{reasoning_tokens:1}};
    if (count===1) return Response.json({ usage,error:'mock failure' },{status:400});
    return Response.json({ usage,choices:[{ message:{ content:'ok' },finish_reason:'stop' }] });
  });
  const { id } = await runner.request('POST','start',{ models:[item.id],profile:machine.detected,
    mode:'performance',ctx:2048,repeats:1 });
  await runner.current.promise;
  assert.equal(store.report(id).job.rows[0].metrics.usage.totalTokens,33);
  await runner.request('POST','retry',{id});
  await runner.current.promise;
  const report = store.report(id);
  for (const {job,answers} of [report,importedReport(report)]) {
    const usage = job.rows[0].metrics.usage;
    assert.equal(usage.requests,3);
    assert.equal(usage.totalTokens,66);
    assert.equal(usage.cachedTokens,6);
    assert.equal(usage.reasoningTokens,3);
    assert.equal(answers.find(a=>a.failedAttempts?.length).failedAttempts[0].tokens,1);
  }
});
