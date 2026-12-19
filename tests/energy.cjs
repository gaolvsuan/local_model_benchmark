'use strict';
// Pure fixtures only. No driver, model, clock, network or persistent database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { options, select, summarize, version, legacyVersion } = require('../src/suite.cjs');
const { create, importedReport } = require('../src/reports.cjs');

const model = { id:'model-00000000000000000000', name:'Fixture', engine:'mock' };
const first = '00000000-0000-4000-8000-000000000001';
const resumed = '00000000-0000-4000-8000-000000000002';

function fixture(profile = '4070-laptop', mode = 'performance') {
  const gpu = profile === '4070-laptop' ? 'NVIDIA GeForce RTX 4070 Laptop GPU' : 'NVIDIA GeForce RTX 5080';
  const config = options({ profile, mode, ctx:mode === 'performance' ? 2048 : 8192, repeats:2 });
  const job = create(config, { gpu, hardware:{ driver:'mock' } }, [model]);
  job.status = 'completed';
  const answers = select(job).map((q,i) => ({
    model:model.id, question:q.id, status:'ok', elapsedMs:1000, tokens:100,
    output:q.target ? '1 2 3' : q.type === 'json' ? JSON.stringify(q.answer) : String([q.answer].flat()[0]),
    telemetry:{ session:first, startMs:i*1000, durationMs:1000, powerSource:'instant', samples:[[500,100,60]] },
  }));
  return { job, answers };
}
function metrics({ job, answers }) {
  const row = job.rows[0];
  summarize(row,answers,job);
  return row.metrics;
}
const near = (n,expected) => assert.ok(Number.isFinite(n) && Math.abs(n-expected)<1e-5, n+' ≠ '+expected);

test('board energy uses total output tokens and joules, separately for each GPU profile', () => {
  for (const profile of ['4070-laptop','5080-desktop']) {
    const data = fixture(profile);
    assert.equal(data.answers.length,4);
    const m = metrics(data);
    assert.equal(m.avgPowerW,100);
    assert.equal(m.avgTempC,60);
    assert.equal(m.powerSamples,4);
    assert.equal(m.tempSamples,4);
    assert.equal(m.coveragePct,100);
    assert.equal(m.powerSource,'instant');
    near(m.energyWh,400/3600);
    near(m.tokensPerJ,1);
    near(m.whPer1k,1000/3600);
    assert.equal(data.job.rows[0].score,null);
    const report = importedReport(data);
    assert.equal(report.job.profile,profile);
    assert.equal(report.job.rows[0].metrics.tokensPerJ,1);
    data.job.profile = profile === '4070-laptop' ? '5080-desktop' : '4070-laptop';
    assert.throws(() => importedReport(data));
  }
});

test('resuming excludes the pause and weights different powers by measured request time', () => {
  const data = fixture();
  for (const [i,a] of data.answers.entries()) {
    if (i < 2) {
      a.elapsedMs = 1500;
      Object.assign(a.telemetry,{ startMs:i*1500, durationMs:1500, samples:[[750,100,60]] });
    } else {
      Object.assign(a.telemetry,{ session:resumed, startMs:60000+(i-2)*1000, samples:[[500,200,70]] });
    }
  }
  const m = metrics(data);
  // 3 s at 100 W, then 2 s at 200 W. Elapsed time between sessions is irrelevant.
  assert.equal(m.avgPowerW,140);
  assert.equal(m.peakPowerW,200);
  assert.equal(m.peakTempC,70);
  near(m.energyWh,700/3600);
  near(m.tokensPerJ,400/700);
  near(m.whPer1k,700/3600/0.4);
});

test('temperature and power are optional independently, and fallback power stays labelled', () => {
  const data = fixture();
  for (const a of data.answers) Object.assign(a.telemetry,{ powerSource:'draw', samples:[[500,100,null]] });
  const m = metrics(data);
  assert.equal(m.powerSource,'draw');
  assert.equal(m.tokensPerJ,1);
  assert.equal(m.avgTempC,null);
  assert.equal(m.peakTempC,null);
  for (const a of data.answers) Object.assign(a.telemetry,{ powerSource:null, samples:[[500,null,55]] });
  const noPower = metrics(data);
  assert.equal(noPower.avgTempC,55);
  assert.equal(noPower.avgPowerW,null);
  assert.equal(noPower.energyWh,null);
  assert.equal(noPower.tokensPerJ,null);
  assert.equal(noPower.whPer1k,null);
});

test('one-second sampling can cover a short adjacent request in the same session', () => {
  const data = fixture();
  const last = data.answers[3];
  last.elapsedMs = 500;
  Object.assign(last.telemetry,{ durationMs:500, samples:[], powerSource:null });
  const m = metrics(data);
  assert.equal(m.coveragePct,100);
  assert.equal(m.powerSamples,3);
  near(m.tokensPerJ,400/350);
  // A software restart must not let the preceding reading cover the same request.
  Object.assign(last.telemetry,{ session:resumed, startMs:0 });
  const partial = metrics(data);
  assert.ok(partial.coveragePct>85 && partial.coveragePct<86);
  assert.equal(partial.tokensPerJ,null);
});

test('missing data, failures, pauses and unsupported combinations cannot earn efficiency ranks', () => {
  for (const [reason,change] of [
    ['missing request', a => a.pop()],
    ['timeout', a => { a[3].status = 'timeout'; }],
    ['unknown output tokens', a => { a[2].tokens = null; }],
    ['missing telemetry', a => { delete a[1].telemetry; }],
    ['mixed sources', a => { a[1].telemetry.powerSource = 'draw'; }],
    ['uncovered interval', a => { a[3].elapsedMs = a[3].telemetry.durationMs = 5000; }],
    ['fewer than three samples', a => {
      for (const [i,x] of a.entries()) {
        x.elapsedMs = 500;
        Object.assign(x.telemetry,{ startMs:i*500, durationMs:500, powerSource:i%2 ? 'instant' : null,
          samples:i%2 ? [[250,100,60]] : [] });
      }
    }],
  ]) {
    const data = fixture();
    change(data.answers);
    const m = metrics(data);
    assert.equal(m.tokensPerJ,null,reason);
    assert.equal(m.whPer1k,null,reason);
  }
});

test('imports recalculate from samples, preserve them across transfers and accept earlier reports', () => {
  const data = fixture();
  Object.assign(data.job.rows[0].metrics,{ tokensPerJ:999, peakPowerW:1, avgTempC:0, coveragePct:0 });
  const transferred = importedReport(importedReport(data));
  const m = transferred.job.rows[0].metrics;
  assert.equal(m.tokensPerJ,1);
  assert.equal(m.peakPowerW,100);
  assert.equal(m.avgTempC,60);
  assert.equal(m.coveragePct,100);
  assert.deepEqual(transferred.answers.map(a=>a.telemetry),data.answers.map(a=>a.telemetry));
  for (const a of data.answers) delete a.telemetry;
  for (const v of [legacyVersion,version]) {
    data.job.version = v;
    const report = importedReport(data);
    assert.equal(report.job.status,'completed');
    assert.equal(report.job.rows[0].metrics.tokensPerJ,null);
  }
});

test('a multi-model report keeps each row’s samples and token totals separate', () => {
  const data = fixture();
  const second = { ...data.job.rows[0], model:'model-11111111111111111111', name:'Fixture B' };
  data.job.rows.push(second);
  const extra = data.answers.map(a => ({ ...a, model:second.model, tokens:50,
    telemetry:{ ...a.telemetry, session:resumed, samples:[[500,200,75]] } }));
  data.answers.push(...extra);
  const rows = importedReport(data).job.rows;
  assert.deepEqual(rows.map(r=>r.metrics.tokensPerJ),[1,0.25]);
  assert.deepEqual(rows.map(r=>r.metrics.avgTempC),[60,75]);
  assert.deepEqual(rows.map(r=>r.metrics.powerSamples),[4,4]);
});

test('malformed telemetry is rejected on import', () => {
  for (const patch of [
    { session:'bad-id' }, { startMs:-1 }, { startMs:500 }, { durationMs:-1 }, { durationMs:700 },
    { powerSource:'unverified' },
    { samples:'invalid' }, { samples:[[1500,100,60]] }, { samples:[[500,-1,60]] },
    { powerSource:null }, { samples:[[500,100,200]] }, { samples:[[500,100,'60']] },
    { samples:[[700,100,60],[500,100,60]] },
  ]) {
    const data = fixture();
    Object.assign(data.answers[0].telemetry,patch);
    assert.throws(() => importedReport(data),JSON.stringify(patch));
  }
});

test('power readings do not change answer scores', () => {
  const data = fixture('4070-laptop','quick');
  const measured = importedReport(data).job.rows[0];
  assert.equal(measured.score,100);
  assert.equal(measured.metrics.peakPowerW,100);
  for (const a of data.answers) delete a.telemetry;
  const original = importedReport(data).job.rows[0];
  assert.equal(original.score,measured.score);
  assert.deepEqual(original.categories,measured.categories);
});
