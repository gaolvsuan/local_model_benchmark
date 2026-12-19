'use strict';
// Simulate clock ticks, model output, temperatures and board power entirely in memory.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Monitor } = require('../src/monitor.cjs');
const { Store } = require('../src/store.cjs');
const { Runner } = require('../src/runner.cjs');
const { importedReport } = require('../src/reports.cjs');

const model = { id:'model-0123456789abcdef0123', name:'Test model', engine:'mock' };
const hardware = { driver:'mock', cpu:'mock', totalMiB:16384 };
const gpu = 'NVIDIA GeForce RTX 5080', profile = '5080-desktop';
const hw = { gpu, detected:profile, hardware, powerSource:'instant', powerW:100, tempC:64 };
const job = { profile, hardware };
const payload = { mode:'performance', profile, ctx:2048, repeats:2, models:[model.id] };

function clock(t) {
  let time = 0, tick = null;
  t.mock.method(globalThis.performance, 'now', () => time);
  t.mock.method(globalThis, 'setInterval', (fn, ms) => {
    assert.equal(ms,1000);
    assert.equal(tick,null);
    tick = fn;
    return 123;
  });
  t.mock.method(globalThis, 'clearInterval', id => {
    assert.equal(id,123);
    tick = null;
  });
  return {
    get active() { return tick !== null; },
    async advance() { time += 1000; await tick(); },
  };
}
function mocks(t, infer) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const driver = {
    models: () => [model], idle:() => true, inspect:async () => hw,
    sample:async () => hw, open:async () => ({}), close:async () => {},
  };
  return new Runner(driver,store,infer);
}

test('one poll per second, live phases, no warm-up or loading power in scores, end stops timer', async t => {
  const timer = clock(t);
  let reads = 0, inspections = 0;
  const runner = mocks(t, async (_e,_engine,_job,_prompt,_signal,warmup) => {
    await timer.advance();
    const state = await runner.state();
    assert.equal(state.live.phase,warmup ? 'warmup' : 'running');
    assert.equal(state.live.powerW,warmup ? 300 : 100);
    assert.equal(state.live.tempC,warmup ? 88 : 64);
    return { output:'1 2 3', tokens:100, elapsedMs:1000, finishReason:'length' };
  });
  runner.driver.inspect = async () => { inspections++; return hw; };
  runner.driver.sample = async () => ++reads <= 3 ? { ...hw, powerW:300, tempC:88 } : hw;
  runner.driver.open = async () => {
    await timer.advance();
    assert.equal((await runner.state()).live.phase,'loading');
    return {};
  };
  const { id } = await runner.request('POST','start',payload);
  await runner.current.promise;
  assert.equal(timer.active,false);
  assert.equal(inspections,1);
  assert.equal(reads,7);
  assert.equal((await runner.state()).live,null);
  const report = runner.store.report(id);
  assert.equal(report.job.status,'completed');
  for (const { job,answers } of [report,importedReport(report)]) {
    assert.equal(answers.length,4);
    const m = job.rows[0].metrics;
    assert.equal(m.powerSamples,4);
    assert.equal(m.peakPowerW,100);
    assert.equal(m.peakTempC,64);
    assert.equal(m.tokensPerJ,1);
  }
});

test('no overlapping sensor calls, no late reading after stop or invalid GPU attribution', async t => {
  const timer = clock(t);
  const row = { model:model.id,metrics:{} };
  let resolve, calls = 0;
  const driver = { sample:async () => {
    calls++;
    if (calls === 1) return { ...hw,detected:'4070-laptop' };
    if (calls === 2) throw Error('mock driver timeout');
    return new Promise(done => { resolve = done; });
  } };
  const monitor = new Monitor(driver,job,row);
  monitor.start(hw);
  monitor.begin();
  await timer.advance();
  assert.equal(monitor.live().powerW,null);
  await timer.advance();
  assert.equal(monitor.live().tempC,null);
  const pending = timer.advance();
  await timer.advance();
  assert.equal(calls,3);
  const w = monitor.finish();
  monitor.stop();
  resolve({ ...hw,vramMiB:1234 });
  await pending;
  assert.equal(row.metrics.vramMiB,undefined);
  assert.deepEqual(w.samples,[[1000,null,null],[2000,null,null]]);
  assert.equal(monitor.live(),null);
  assert.equal(timer.active,false);
});

for (const action of ['pause','cancel']) {
  test(action + ' discards partial request, stops polling and clears live state', async t => {
    const timer = clock(t);
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const runner = mocks(t, async (_e,_engine,_job,_prompt,signal,warmup) => {
      if (warmup) return {};
      await timer.advance();
      started();
      await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}));
      throw Error('aborted');
    });
    const { id } = await runner.request('POST','start',payload);
    await ready;
    assert.equal((await runner.state()).live.powerW,100);
    await runner.request('POST',action,{id});
    assert.equal(timer.active,false);
    assert.equal((await runner.state()).live,null);
    const report = runner.store.report(id);
    assert.equal(report.job.status,action === 'pause' ? 'paused' : 'cancelled');
    assert.equal(report.answers.length,0);
  });
}
