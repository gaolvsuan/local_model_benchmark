'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {options,select}=require('../src/suite.cjs');
const {displayBank}=require('../src/runner.cjs');
const {describe}=require('../src/drivers.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {supported}=require('../src/dsh.cjs');
const model=describe({name:'test',engine:'offline'});
const old='harness-7-9158a98df0',control='harness-7-control-1-2d735d36ba';

function report(config={},suiteVersion) {
  const optionsNow=options({mode:'harness',profile:'4070-laptop',groups:['dialogue'],repeats:1,...config});
  const job=create({...optionsNow,...(suiteVersion && {suiteVersion})},{gpu:'RTX 4070 Laptop GPU',hardware:{}},[model]);
  Object.assign(job,{dshVersion:supported,status:'incomplete'});
  const q=select(job)[0];
  const a={model:model.id,question:q.id,output:'{}',finishReason:'stop',status:'ok'};
  if (q.category==='harness') Object.assign(a,{trial:1,seed:42,
    harness:{events:[],turns:q.turns?.length||1,...(q.turns && {responses:q.turns.map(()=>'{}')})}});
  return {job,answers:[a]};
}

test('v8 requires the original seed, attempt and finish reason and a consistent final answer',()=>{
  for (const group of ['dialogue','project','control']) {
    const r=report({groups:[group]});
    const back=importedReport(importedReport(r));
    assert.equal(back.answers[0].practicalScore,0);
    for (const field of ['trial','seed','finishReason']) {
      const bad=structuredClone(r);
      delete bad.answers[0][field];
      assert.throws(()=>importedReport(bad),/序号|种子|结束原因/);
    }
    r.answers[0].output='{"changed":true}';
    assert.throws(()=>importedReport(r),/末轮/);
  }
});

test('v7 and control v1 retain old prompts, trial schedules, grading and report identities',()=>{
  const archived=displayBank('harness-v7');
  assert.equal(archived.harness.length,72);
  assert.equal(archived.control.length,12);
  for (const [group,prev] of [['dialogue',old],['control',control]]) {
    for (const repeats of [1,3]) {
      const r=report({groups:[group],repeats},prev);
      const tasks=select(r.job);
      assert(tasks.every(q=>q.harnessV7));
      assert.equal(tasks.length,repeats*12);
      r.answers=tasks.map(q=>({...r.answers[0],question:q.id,trial:q.trial,seed:41+q.trial}));
      if (group==='dialogue') {
        for (const field of ['trial','seed','finishReason']) delete r.answers[0][field];
        r.answers[0].output='{"mismatch":1}';
      }
      const back=importedReport(importedReport(r));
      assert.equal(back.job.suiteVersion,prev);
      assert.equal(back.job.status,'completed');
      assert.equal(back.job.rows[0].metrics.harness.stats.runs.length,repeats);
      assert.equal(back.answers[0].score,0);
      if (group==='dialogue') assert.equal(back.answers[0].failure,'交卷不一致');
      assert.match(options(r.job).suiteVersion,group==='control'?/^harness-10-control-4-/:/^harness-11-/);
    }
  }
  for (const key of ['harness','control']) {
    assert.doesNotMatch(archived[key][0].prompt,/192 条工具记录/);
    assert.match(displayBank()[key][0].prompt,/192 条工具记录/);
  }
});

test('archived v8 ambiguity survives repeated export/import and cannot mark unrelated tools',()=>{
  const r=report({groups:['base']},'harness-8-0ba226ba35');
  const a=r.answers[0];
  a.question='harness-07';
  a.harness={turns:2,events:[{round:1,step:1,tool:'write_json',ok:false,path:'bad',ambiguous:true}]};
  assert.equal(importedReport(importedReport(r)).answers[0].harness.events[0].ambiguous,true);
  a.harness.events[0].tool='read_file';
  assert.throws(()=>importedReport(r),/工具参数/);
});

test('clipped direct answers cannot enter a leaderboard, even after export and import',()=>{
  for (const mode of ['quick','local','performance']) {
    const r=report({mode});
    r.answers=select(r.job).map(q=>({...r.answers[0],question:q.id,inputTruncated:true}));
    const back=importedReport(importedReport(r));
    assert.equal(back.job.status,'incomplete');
    assert.equal(back.job.rows[0].score,null);
    assert(back.answers.every(a=>a.status==='error' && a.inputTruncated));
  }
});

test('notSent and over-budget usage cannot create completed results or inflate efficiency',()=>{
  for (const mode of ['performance','quick','local','harness']) {
    const r=report({mode});
    const a=r.answers[0];
    const steps=a.harness?.turns??1;
    a.tokens=steps*(mode==='performance'?128:1024);
    assert.doesNotThrow(()=>importedReport(r));
    a.tokens++;
    assert.throws(()=>importedReport(r),/Token/);
    a.tokens--;
    a.inputTokens=r.job.ctx*steps+1;
    assert.throws(()=>importedReport(r),/Token/);
    a.inputTokens=5;
    a.notSent=true;
    assert.throws(()=>importedReport(r),/未发送/);
  }
});

test('over-window HTTP rejection retains prompt size before and after retry, with bounded output',()=>{
  const r=report({mode:'performance',ctx:2048});
  const a=r.answers[0];
  const failure={status:'error',error:'本机模型接口返回 HTTP 400',inputTokens:2100,tokens:0};
  const first=importedReport({job:r.job,answers:[{...a,...failure,output:''}]});
  assert.equal(first.answers[0].inputTokens,2100);
  a.failedAttempts=[failure];
  assert.equal(importedReport(r).answers[0].failedAttempts[0].inputTokens,2100);
  a.failedAttempts.push({...failure,tokens:1e12});
  assert.throws(()=>importedReport(r),/生成 Token/);
});
