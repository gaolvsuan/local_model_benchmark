'use strict';
// These checks inject an in-memory driver and never use a GPU, server, or model.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { bank, bankFor, categories, detect, grade, select, prompt, options, version,
  legacyVersion, evaluateAnswer, summarize } = require('../src/suite.cjs');
const { Store } = require('../src/store.cjs');
const { Runner } = require('../src/runner.cjs');
const { describe, completion } = require('../src/drivers.cjs');
const { create, importedReport } = require('../src/reports.cjs');

const profile = '4070-laptop';
const config = options({ profile, mode: 'quick' });
const gpu = 'NVIDIA GeForce RTX 4070 Laptop GPU';
const machine = { gpu, detected: profile, hardware: { cpu: 'fixture', driver: 'mock', totalMiB: 8192, ramMiB: 32768 } };
const fixture = describe({ name: 'Offline fixture', engine: 'mock' });
const payload = { ...config, models: [fixture.id] };

function setup(t, infer) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const calls = [];
  const driver = {
    models: () => [fixture], idle: () => true, inspect: async () => machine, sample: async () => machine,
    open: async () => { calls.push('open'); return { loadMs: 1 }; },
    close: async () => { calls.push('close'); },
  };
  const runner = new Runner(driver, store, infer);
  return { runner, store, calls };
}
const response = async () => ({ output: 'incorrect', tokens: 1, elapsedMs: 2, ttftMs: 1, tps: 50 });

test('GPU profiles distinguish mobile and desktop variants', () => {
  assert.equal(detect(gpu), profile);
  assert.equal(detect('NVIDIA GeForce RTX 5080'), '5080-desktop');
  for (const n of ['RTX 4070', 'RTX 4070 Ti', 'RTX 5080 Laptop GPU', 'unknown', null]) assert.equal(detect(n), null);
});
test('balanced nested banks and independent specialist rubrics', () => {
  assert.equal(categories.reduce((s, c) => s + c.weight, 0), 100);
  for (const [mode, n] of [['quick', 2], ['standard', 10], ['deep', 30]]) {
    const qs = select({ mode });
    for (const c of categories) assert.equal(qs.filter(q => q.category === c.id).length, n);
  }
  assert.equal(bank.practical.length, 10);
  assert.equal(bank.vision.length, 6);
  for (const q of bank.vision) {
    assert.match(q.image, /^V0[1-6]\.svg$/);
    const svg = readFileSync(join(__dirname, '../datasets/vision', q.image), 'utf8');
    assert.doesNotMatch(svg, /<script|<foreignObject|[\s:]href\s*=|\son\w+=/i);
  }
  for (const q of bank.questions) {
    const text = q.type === 'json' ? JSON.stringify(q.answer) : [q.answer].flat()[0];
    assert.equal(grade(q, text), 100, q.id);
    assert.equal(grade(q, ''), 0, q.id);
    if (q.category === 'long') assert.ok(prompt(q).length > 1400, q.id);
  }
});
test('strict machine grading preserves numeric and structure constraints', () => {
  assert.equal(grade({type:'json',answer:{a:2,b:true}}, '{"b":true,"a":2}'), 100);
  assert.equal(grade({type:'json',answer:[2]}, '["2"]'), 0);
  assert.equal(grade({type:'choice',answer:'A'}, 'A or B'), 0);
  assert.equal(grade({type:'number',answer:'0'}, ''), 0);
  assert.equal(grade({type:'number',answer:'3.14',tolerance:.01}, '3.141'), 100);
});
test('format requirements and repeated JSON keys respect the report version', () => {
  const find = id => bank.questions.find(q => q.id === id);
  assert.equal(grade(find('en-01'), 'c'), 0);
  assert.equal(grade(find('en-01'), 'c', legacyVersion), 100);
  assert.equal(grade(find('science-10'), '0.72111'), 0);
  assert.equal(grade(find('science-10'), '0.72111', legacyVersion), 100);
  assert.equal(grade(find('science-10'), '0.721110'), 100);
  assert.equal(grade(find('fact-21'), '1.495978707e11'), 0);
  const q = { type: 'json', answer: [{ a: 1 }, { a: 2 }] };
  const duplicate = '[{"a":0,"\\u0061":1},{"a":2}]';
  assert.equal(grade(q, duplicate), 0);
  assert.equal(grade(q, duplicate, legacyVersion), 100);
  assert.equal(grade(q, JSON.stringify(q.answer)), 100);
});
test('re-import all three full banks with their original prompts and grading rules', () => {
  assert.equal(legacyVersion, '1.0-fe537ac32f');
  assert.throws(() => bankFor('../unknown'));
  const old = bankFor(legacyVersion).questions;
  assert.deepEqual(old.map(q => [q.id,q.answer]), bank.questions.map(q => [q.id,q.answer]));
  for (const v of [legacyVersion, '1.1-c8a64dab2e', version]) {
    const job = create({ ...config, mode:'deep', version:v }, machine, [fixture]);
    job.status = 'completed';
    const answers = select(job).map(q => ({
      model:fixture.id, question:q.id, status:'ok', score:0,
      output:q.type === 'json' ? JSON.stringify(q.answer) : String([q.answer].flat()[0]),
    }));
    const report = importedReport({job,answers});
    assert.equal(report.job.version,v);
    assert.equal(report.job.rows[0].score,100);
    assert.equal(importedReport(report).job.rows[0].score,100);
    answers.find(a => a.question==='en-01').output = 'c';
    assert.equal(importedReport({job,answers}).job.rows[0].score, v === legacyVersion ? 100 : 99.83);
  }
});
test('resume a local legacy batch using the archived questions', async t => {
  const seen = [];
  const { runner, store } = setup(t, async (...args) => {
    if (!args[5]) seen.push(args[3]);
    return response();
  });
  const job = create({ ...config, version:legacyVersion }, machine, [fixture]);
  job.source = 'external';
  job.status = 'paused';
  store.save(job);
  await runner.request('POST', 'resume', {id:job.id});
  await runner.current?.promise;
  assert.deepEqual(seen,select(job).map(prompt));
  assert.notDeepEqual(seen,select(config).map(prompt));
  assert.equal(store.report(job.id).job.status,'completed');
  assert.deepEqual(await runner.request('GET','bank/'+legacyVersion),bankFor(legacyVersion));
});
test('separate truncation from missing responses and incomplete speed measurements', () => {
  const q = bank.questions.find(item => item.id === 'en-01');
  const out = { status:'ok', output:q.answer, finishReason:'length' };
  evaluateAnswer(q,out,version);
  assert.equal(out.score,0);
  assert.match(out.scoreNote,/上限/);
  const legacy = { status:'ok', output:q.answer, finishReason:'length' };
  evaluateAnswer(q,legacy,legacyVersion);
  assert.equal(legacy.score,100);
  const empty = { status:'ok', output:'<think>unfinished' };
  evaluateAnswer(q,empty,version);
  assert.equal(empty.status,'error');
  const sample = { question:'perf-128-1', status:'ok', output:'1 2', finishReason:'length', tps:20 };
  evaluateAnswer({target:128},sample,version);
  assert.equal(sample.status,'ok');
  assert.equal(sample.score,null);
  const row = {total:2,metrics:{}};
  summarize(row,[sample,{...sample,question:'perf-128-2',tps:null}],{version,mode:'performance'});
  assert.equal(row.metrics.tps,null);
  assert.deepEqual(row.metrics.scenarios[0].speed,{n:1,median:20,min:20,max:20});
});
test('mismatch rejected before open, incomplete batches cannot acquire scores', async t => {
  const { runner, store, calls } = setup(t, async (...args) => {
    if (!args[5]) throw Error('mock transport failure');
    return response();
  });
  await assert.rejects(runner.request('POST', 'start', { ...payload, profile:'5080-desktop' }));
  assert.deepEqual(calls, []);
  const { id } = await runner.request('POST', 'start', payload);
  await runner.current?.promise;
  const { job, answers } = store.report(id);
  assert.equal(answers.length, 3);
  assert.equal(job.rows[0].score, null);
  assert.equal(job.status, 'incomplete');
  assert.deepEqual(calls, ['open','close']);
  runner.infer = response;
  await runner.request('POST', 'retry', {id});
  await runner.current?.promise;
  assert.equal(store.report(id).answers.length, 20);
  assert.equal(store.report(id).job.status, 'completed');
  for (const report of [store.report(id), importedReport(store.report(id))]) {
    assert.equal(report.job.rows[0].metrics.attempts,23);
    assert.equal(report.job.rows[0].metrics.success,86.96);
    assert.equal(report.answers.filter(a=>a.failedAttempts?.length===1).length,3);
  }
});
test('regrade transferred answers, reject wrong GPU, duplicate records and versions', async t => {
  const { runner, store } = setup(t, response);
  const { id } = await runner.request('POST', 'start', payload);
  await runner.current?.promise;
  const data = store.report(id);
  data.job.rows[0].score = 100;
  assert.equal(importedReport(data).job.rows[0].score, 0);
  assert.throws(() => importedReport({ ...data, job: { ...data.job, version: version+'x' } }));
  assert.throws(() => importedReport({ ...data, job: { ...data.job, gpu: 'RTX 5080' } }));
  assert.throws(() => importedReport({ ...data, answers: [...data.answers, data.answers[0]] }));
  await assert.rejects(runner.request('POST', 'import', data));
});
test('performance mode uses repeat counts and keeps uncalibrated totals empty', async t => {
  const { runner, store } = setup(t, response);
  const { id } = await runner.request('POST', 'start', { ...payload, mode: 'performance', ctx: 8192, repeats: 3 });
  await runner.current?.promise;
  const { job, answers } = store.report(id);
  assert.equal(answers.length, 12);
  assert.equal(job.rows[0].metrics.scenarios.length, 4);
  assert.equal(job.rows[0].metrics.scenarios[0].speed.median, 50);
  assert.equal(job.rows[0].performance, null);
  assert.equal(job.rows[0].score, null);
  assert.equal(select({ ...job, repeats:5 }).length,20);
});
test('mock responses distinguish cached, generated, and reasoning tokens without guessing missing inputs', async t => {
  const packet = { choices:[{ message:{ content:'OK' }, finish_reason:'stop' }],
    timings:{ prompt_n:75, cache_n:25 }, usage:{ completion_tokens:8, completion_tokens_details:{ reasoning_tokens:6 } } };
  t.mock.method(globalThis,'fetch',async () => Response.json(packet));
  const request = v => completion({name:'fixture',port:8080},'mock',{...config,version:v},'mock');
  const result = await request(version);
  assert.equal(result.inputTokens,100);
  assert.equal(result.cachedTokens,25);
  assert.equal(result.reasoningTokens,6);
  assert.equal(result.tokens,8);
  assert.equal((await request(legacyVersion)).inputTokens,75);
  delete packet.timings.cache_n;
  assert.equal((await request(version)).inputTokens,null);
  packet.usage.prompt_tokens = 120;
  packet.usage.prompt_tokens_details = {cached_tokens:45};
  assert.equal((await request(version)).inputTokens,120);
  packet.choices[0] = { message:{content:''}, finish_reason:'max_tokens' };
  const truncated = { status:'ok', ...await request(version) };
  evaluateAnswer(bank.questions[0],truncated,version);
  assert.equal(truncated.score,0);
});
