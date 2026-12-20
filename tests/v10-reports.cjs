'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {options,select}=require('../src/suite.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {displayBank}=require('../src/runner.cjs');
const {describe}=require('../src/drivers.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');
const {supported,promptsFor}=require('../src/dsh.cjs');
const old={control:'harness-9-control-3-4782af0236',code:'harness-9-d1cc635b35'};
const model=describe({name:'test',engine:'offline'});
function build(group,prior=false,repeats=1) {
  const cfg=options({mode:'harness',profile:'4070-laptop',groups:[group],repeats});
  const job=create(prior?{...cfg,suiteVersion:old[group]}:cfg,{gpu:'RTX 4070 Laptop GPU',hardware:{}},[model]);
  return Object.assign(job,{dshVersion:supported,status:'completed'});
}
test('v10 · 新旧题面、控制加赛数组维数、同一试次的多次导入',()=>{
  const prior=displayBank('harness-v9'),now=displayBank();
  for (const i of [24,71]) {
    assert.doesNotMatch(prior.harness[i].prompt,/JavaScript/);
    assert.match(now.harness[i].prompt,/JavaScript/);
  }
  for (const group of ['control','code']) for (const repeats of [1,3]) for (const archived of [true,false]) {
    const job=build(group,archived,repeats),tasks=select(job);
    assert.equal(tasks.length,12*repeats);
    assert.equal(job.suiteVersion===old[group],archived);
    const answers=tasks.map(q=>{
      assert.equal(!!q.harnessV9,archived);
      const data={model:model.id,question:q.id,status:'ok'};
      if (group==='code') return {...data,...simulated(q)};
      const idx=Number((q.baseId||q.id).slice(-2))-1;
      const prompts=promptsFor(q);
      assert.deepEqual(prompts,(archived?prior:now).control[idx].turns.map(t=>t.prompt));
      for (const p of prompts) assert.equal(p.includes('一维 JSON 数值数组'),!archived);
      return {...data,output:'{}',trial:q.trial,seed:41+q.trial,finishReason:'stop',
        harness:{events:[],turns:3,responses:['{}','{}','{}']}};
    });
    const first=importedReport({job,answers}),again=importedReport(first);
    assert.equal(again.job.status,'completed');
    assert.equal(again.job.suiteVersion,job.suiteVersion);
    assert.deepEqual(again.answers,first.answers);
    assert.equal(again.job.rows[0].score,group==='code'?100:0);
    const missing=structuredClone(job);
    delete missing.repeats;
    assert.throws(()=>importedReport({job:missing,answers}),/测试次数/);
  }
});

test('v10 · 新写法导入重判，不信任伪造的复检和运行结果，不影响旧版',()=>{
  const job=build('code'),answers=select(job).map(q=>({model:model.id,question:q.id,status:'ok',...simulated(q)}));
  const events=answers[0].harness.events;
  const change=events.find(e=>e.tool==='edit_file' && e.path.endsWith('.ts'));
  change.after='row["ttft_s"] * (10 ** 3)';
  const back=importedReport(importedReport({job,answers}));
  assert.equal(back.job.rows[0].score,100);
  assert.equal(back.answers[0].harness.runtime.passed,true);
  assert.throws(()=>importedReport({job:build('code',true),answers}),/复检记录/);
  change.after='row["ttft_s"] * (10 ** 2)';
  answers[0].harness.runtime={passed:true,cases:100,engines:['V8']};
  assert.throws(()=>importedReport({job,answers}),/复检记录/);
});
