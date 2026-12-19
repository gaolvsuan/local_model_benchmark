'use strict';
// All command responses are fixtures. No GPU or local inference service is accessed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGpuReader, machineFromLuma } = require('../src/drivers.cjs');

const laptop = 'NVIDIA GeForce RTX 4070 Laptop GPU';
const desktop = 'NVIDIA GeForce RTX 5080';
const nameplate = laptop + ', 8192, 4096, mock, 85';
const snapshot = async read => machineFromLuma({ gpus: await read(), ram: {totalMiB: 16384, freeMiB: 4096} });

test('one bounded hidden query returns instantaneous board power and GPU temperature', async () => {
  const calls = [];
  const read = createGpuReader(async (...args) => {
    calls.push(args);
    return { stdout: nameplate + ', 67, 86.52, 88.31\r\n' };
  });
  const hw = await snapshot(read);
  assert.equal(calls.length, 1);
  const [exe, args, opts] = calls[0];
  assert.equal(exe,'nvidia-smi');
  assert.match(args[0],/temperature\.gpu,power\.draw,power\.draw\.instant$/);
  assert.equal(args[1],'--format=csv,noheader,nounits');
  assert.ok(opts.windowsHide && opts.timeout > 0);
  assert.equal(hw.detected,'4070-laptop');
  assert.equal(hw.hardware.driver,'mock');
  assert.equal(hw.hardware.totalMiB,8192);
  assert.equal(hw.vramMiB,4096);
  assert.equal(hw.ramMiB,12288);
  assert.equal(hw.gpuPct,85);
  assert.equal(hw.powerW,88.31);
  assert.equal(hw.powerSource,'instant');
  assert.equal(hw.tempC,67);
});

test('absent instantaneous readings fall back in the same query, invalid values stay missing', async () => {
  const rows = [desktop + ', 16384, 8012, mock, 0, [N/A], 229.9, N/A',
    laptop + ', 8192, , mock, N/A, 999, -1, 0', nameplate + ', bad, 3000, 1e3', nameplate];
  const read = createGpuReader(async () => ({ stdout: rows.shift() }));
  const hw = await snapshot(read);
  assert.equal(hw.detected,'5080-desktop');
  assert.equal(hw.powerW,229.9);
  assert.equal(hw.powerSource,'draw');
  assert.equal(hw.tempC,null);
  assert.equal(hw.gpuPct,0);
  for (let i=0; i<3; i++) {
    const missing = await snapshot(read);
    assert.equal(missing.powerW,null);
    assert.equal(missing.powerSource,null);
    assert.equal(missing.tempC,null);
    if (!i) {
      assert.equal(missing.gpuPct,null);
      assert.equal(missing.vramMiB,null);
    }
  }
});

test('driver field negotiation is cached even when only base GPU fields work', async () => {
  for (const [available, powerW, tempC] of [
    [{ 'temperature.gpu':56, 'power.draw':49.5 },49.5,56],
    [{ 'power.draw':49.5 },49.5,null],
    [{ 'temperature.gpu':56 },null,56],
    [{},null,null],
  ]) {
    const calls = [];
    const read = createGpuReader(async (_,args) => {
      calls.push(args[0]);
      const fields = args[0].split(',').slice(5);
      if (fields.some(f => !(f in available))) throw Object.assign(Error('bad argument'),{code:2});
      return { stdout:[nameplate,...fields.map(f => available[f])].join(', ') };
    });
    const first = await snapshot(read);
    assert.equal(first.detected,'4070-laptop');
    assert.equal(first.powerW,powerW);
    assert.equal(first.tempC,tempC);
    const before = calls.length;
    assert.deepEqual(await snapshot(read),first);
    assert.equal(calls.length,before+1);
    assert.equal(calls.at(-1),calls.at(-2));
  }
});

test('multiple GPUs are never merged and a timeout does not trigger more probes', async () => {
  const read = createGpuReader(async () => ({stdout:nameplate + ', 55, 60, 62\n' +
    desktop + ', 16384, 8120, mock, 91, 61, 225, 230\n'}));
  const multi = await snapshot(read);
  assert.equal(multi.detected,null);
  assert.equal(multi.powerW,null);
  assert.equal(multi.tempC,null);
  let calls = 0;
  const fail = createGpuReader(async () => {
    calls++;
    throw Object.assign(Error('timeout'),{killed:true});
  });
  assert.equal((await snapshot(fail)).detected,null);
  assert.equal(calls,1);
});
