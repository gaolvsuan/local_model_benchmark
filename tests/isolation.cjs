'use strict';
// Exercise the real API handler with streams, a fake driver and an in-memory store.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { service } = require('../src/api.cjs');
const { create } = require('../src/reports.cjs');
const { Store } = require('../src/store.cjs');
const { options, select } = require('../src/suite.cjs');

function setup(t) {
  const driver = { inspect:t.mock.fn(async () => ({})), models:t.mock.fn(() => []) };
  const api = service(driver, ':memory:');
  t.after(() => api.shutdown());
  async function request(route, body) {
    const origin = 'http://localhost';
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = body ? 'POST' : 'GET';
    req.headers = { origin, 'content-type':'application/json' };
    const res = { writeHead(code) { this.code = code; }, end(json) { this.data = JSON.parse(json); } };
    await api.handle(req, res, '/api/bench/' + route, origin);
    return res;
  }
  return { driver, request };
}

function fixture() {
  const item = { id:'model-1234567890abcdef1234', name:'Test', engine:'mock' };
  const config = options({ profile:'4070-laptop', mode:'quick' });
  const job = create(config, { gpu:'RTX 4070 Laptop GPU', hardware:{} }, [item]);
  job.status = 'completed';
  const answers = select(job).map(q => ({
    question:q.id, model:item.id, status:'ok', output:'wrong', inputTokens:10, tokens:2,
    cachedTokens:4, reasoningTokens:1,
  }));
  return { job, answers };
}

test('demo routes are read-only and never inspect the device or seed the real history', async t => {
  const { driver, request } = setup(t);
  const state = await request('demo/state');
  assert.equal(state.code,200);
  assert.equal(state.data.demo,true);
  assert.equal((await request('demo/bank')).data.questions.length,300);
  const id = state.data.jobs[0].id;
  const report = await request('demo/report/'+id);
  assert.equal(report.code,200);
  assert.equal(report.data.demo,true);
  assert.equal(report.data.job.demo,true);
  for (const route of ['demo/state','demo/bank','demo/import','demo/start','demo/report/'+id]) {
    const { code } = await request(route,{});
    assert.ok(code >= 400 && code < 500,route);
  }
  assert.equal(driver.inspect.mock.callCount(),0);
  assert.equal(driver.models.mock.callCount(),0);
  assert.equal((await request('import',report.data)).code,400);
  assert.equal((await request('report/'+id)).code,404);
  assert.deepEqual((await request('state')).data.jobs,[]);
});

test('either demo marker or a reserved identifier blocks an otherwise valid import', async t => {
  const { request } = setup(t);
  const data = fixture();
  const model = 'demo-'+data.job.rows[0].model;
  for (const patch of [
    { demo:true }, { job:{ ...data.job, demo:true } },
    { job:{ ...data.job, source:'demo' } },
    { job:{ ...data.job, id:'demo-'+data.job.id } },
    { job:{ ...data.job, sourceId:'demo-'+data.job.id } },
    { job:{ ...data.job, rows:[{ ...data.job.rows[0], model }] }, answers:data.answers.map(a => ({ ...a,model })) },
  ]) assert.equal((await request('import',{ ...data,...patch })).code,400);
  assert.deepEqual((await request('state')).data.jobs,[]);
  const result = await request('import',data);
  assert.equal(result.code,200);
  assert.equal((await request('demo/report/'+result.data.id)).code,404);
  const state = (await request('demo/state')).data;
  assert.ok(state.jobs.every(j => j.demo && j.id !== result.data.id));
  assert.deepEqual((await request('state')).data.jobs.map(j => j.id),[result.data.id]);
});

test('formal imports recompute token usage including retries without double counting subsets', async t => {
  const { request } = setup(t);
  const data = fixture();
  data.job.rows[0].metrics.usage = { totalTokens:9999 };
  data.answers[0].failedAttempts = [{ status:'error', inputTokens:5, tokens:3, cachedTokens:1, reasoningTokens:2 }];
  const result = await request('import',data);
  assert.equal(result.code,200);
  const report = (await request('report/'+result.data.id)).data;
  const usage = report.job.rows[0].metrics.usage;
  assert.equal(usage.inputTokens,205);
  assert.equal(usage.tokens,43);
  assert.equal(usage.cachedTokens,81);
  assert.equal(usage.reasoningTokens,22);
  assert.equal(usage.totalTokens,248);
  assert.equal(usage.requests,21);
});

test('old results gain token summaries when read without persisting changes or regrading', t => {
  const db = new Store(':memory:');
  t.after(()=>db.close());
  const { job, answers } = fixture();
  Object.assign(job.rows[0], {score:43,done:20,status:'completed'});
  delete answers[0].inputTokens;
  db.save(job,answers);
  for (const restored of [db.jobs()[0],db.report(job.id).job]) {
    const row=restored.rows[0];
    assert.equal(row.score,43);
    assert.equal(row.metrics.usage.totalTokens,228);
    assert.equal(row.metrics.usage.counts.totalTokens,19);
  }
  assert.equal(db.db.prepare('SELECT summary FROM batch').get().summary,JSON.stringify(job));
  assert.throws(()=>db.save({...job,demo:true}));
});
