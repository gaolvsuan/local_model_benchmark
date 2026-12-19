'use strict';
// Pure synthetic text and simulated tokenizers. No model, driver or server.
const test = require('node:test');
const assert = require('node:assert/strict');
const { tiers, tasks, buildPrompt, sample } = require('../src/context.cjs');

// Extract the answer from the actual generated text, independently of the
// generator's formulas. A duplicate winning revision would make it ambiguous.
function solve(q, text) {
  const rows = new Map();
  for (const m of text.matchAll(/^id=(\d+) rev=(\d+) state=(\w+) next=(\d+) tag=(\d+) input=(\d+) cache=(\d+)/gm)) {
    const [,id,revision,state,next,tag,input,cache] = m;
    if (!rows.has(id)) rows.set(id,[]);
    rows.get(id).push({ rev:+revision, state, next, tag:+tag, uncached:+input - Number(cache), pos:m.index/text.length });
  }
  const ids = q.prompt.match(/\d{6}/g);
  assert.equal(ids.length,q.trial===2?1:3);
  const evidence = [];
  for (let i=0;i<3;i++) {
    const all = rows.get(ids[i]);
    assert.equal(all?.length,3);
    const ok = all.filter(row=>row.state==='ok').sort((a,b)=>b.rev-a.rev);
    assert.equal(ok.length,2);
    assert.ok(ok[0].rev>ok[1].rev);
    assert.ok(all.some(r=>r.rev>ok[0].rev && r.state!=='ok'));
    evidence.push(ok[0]);
    if (q.trial===2 && i<2) ids.push(ok[0].next);
  }
  assert.equal(new Set(ids).size,3);
  assert.ok(text.includes('[0,0,0]'));
  assert.deepEqual(evidence.map(r=>q.trial===3?r.uncached:r.tag),q.answer,q.id);
  return evidence.map(r=>r.pos).sort((a,b)=>a-b);
}

test('three distinct probes per tier retain verifiable front, middle and end evidence', async () => {
  assert.deepEqual(tiers,[131072,262144,524288,1048576]);
  const qs = tasks();
  assert.equal(qs.length,12);
  assert.equal(new Set(qs.map(q=>JSON.stringify(q.answer))).size,12);
  assert.throws(()=>tasks([65536]));
  assert.equal(tasks([tiers[2]]).length,3);
  for (const q of qs) {
    assert.equal(q.id,'ctx-'+q.ctxTarget+'-'+q.trial);
    const preview = sample(q);
    assert.ok(preview.length<2000);
    solve(q,preview);
    const {content,measuredTokens} = await buildPrompt(q);
    assert.equal(measuredTokens,null);
    assert.ok(content.endsWith(q.prompt));
    assert.ok(Buffer.byteLength(content)<3*q.ctxTarget);
    const [start,middle,end] = solve(q,content);
    assert.ok(start>0.02 && start<0.06);
    assert.ok(middle>0.48 && middle<0.52);
    assert.ok(end>0.94 && end<0.98);
  }
});

test('bounded calibration works with alternative token densities across 128K through 1M', async () => {
  for (const [i,tier] of tiers.entries()) {
    const q = tasks([tier])[1];
    const count = text => Math.ceil(Buffer.byteLength(text)/[1.5,2,2.8,4][i])+1;
    const signal = new AbortController().signal;
    let calls = 0;
    const result = await buildPrompt(q,async (text,received)=>{
      assert.equal(received,signal);
      calls++;
      return count(text);
    },signal);
    assert.ok(calls>=3 && calls<=5);
    assert.equal(result.measuredTokens,count(result.content));
    assert.ok(result.measuredTokens>=tier-1024 && result.measuredTokens<=tier-512);
    solve(q,result.content);
  }
});

test('unavailable counters are estimates only, impossible counts fail and cancellation interrupts',async () => {
  const q = tasks([tiers[0]])[0];
  const fallback = await buildPrompt(q);
  assert.deepEqual(await buildPrompt(q,async()=>null),fallback);
  assert.deepEqual(await buildPrompt(q,async()=>0),fallback);
  const controller = new AbortController();
  await assert.rejects(buildPrompt(q,async () => {
    controller.abort();
    return null;
  },controller.signal),{name:'AbortError'});
  await assert.rejects(buildPrompt(q,null,controller.signal),{name:'AbortError'});
  let calls = 0;
  await assert.rejects(buildPrompt(q,async s=>{
    calls++;
    return q.ctxTarget+s.length;
  }),/校准失败/);
  assert.ok(calls<=5);
});
