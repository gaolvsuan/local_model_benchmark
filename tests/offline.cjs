'use strict';
// These checks inject an in-memory driver and never use a GPU, server, or model.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { bank, categories, detect, grade, select, prompt, options, version } = require('../src/suite.cjs');
const { Store } = require('../src/store.cjs');
const { Runner } = require('../src/runner.cjs');
const { describe } = require('../src/drivers.cjs');
const { importedReport } = require('../src/reports.cjs');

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
});
