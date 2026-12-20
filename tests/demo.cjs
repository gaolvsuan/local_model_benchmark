'use strict';
// Only build the demonstration in memory. No database or driver required.
const test = require('node:test');
const assert = require('node:assert/strict');
const { demoRequest } = require('../src/demo.cjs');
const { select, grade, detect, categories, InputError } = require('../src/suite.cjs');

const state = demoRequest('demo/state');
const report = job => demoRequest('demo/report/' + job.id);

test('demo has two isolated device histories with the same four fictional models', () => {
  assert.equal(state.demo,true);
  assert.equal(state.active,null);
  assert.equal(state.detected,null);
  assert.deepEqual(state.models,[]);
  assert.equal(new Set(state.jobs.map(j=>j.id)).size,14);
  for (const { id } of state.profiles) {
    const jobs = state.jobs.filter(j=>j.profile===id);
    assert.equal(jobs[0].mode,'standard');
    assert.deepEqual(jobs.map(j=>j.mode).sort(),['context','deep','harness','local','performance','quick','standard']);
    for (const j of jobs) {
      assert.equal(j.demo,true);
      assert.equal(j.source,'demo');
      assert.match(j.id,/^demo-/);
      assert.equal(detect(j.gpu),id);
      assert.deepEqual(j.rows.map(r=>r.name),['Luna 3B','Vega 4B','Atlas 7B','Nova 8B']);
      assert.ok(j.rows.every(r=>r.model.startsWith('demo-model-') && r.status==='completed'));
    }
  }
  const copy = demoRequest('demo/state');
  copy.jobs[0].rows[0].score = -1;
  assert.deepEqual(demoRequest('demo/state'),state);
  for (const route of ['demo/report/unknown','demo/../state','demo/start','report/'+state.jobs[0].id]) {
    assert.throws(() => demoRequest(route),err=>err instanceof InputError && err.status===404);
  }
});

test('nested simulated answers, ten category scores and token subsets agree on both GPUs', () => {
  const known = new Map();
  for (const job of state.jobs.filter(j=>['quick','standard','deep'].includes(j.mode))) {
    const questions = new Map(select(job).map(q=>[q.id,q]));
    const { answers, demo } = report(job);
    assert.equal(demo,true);
    assert.equal(answers.length,job.total);
    for (const row of job.rows) {
      const list = answers.filter(a=>a.model===row.model);
      assert.equal(new Set(list.map(a=>a.question)).size,questions.size);
      let totalTokens = 0, weighted = 0;
      const scores = new Map(categories.map(c=>[c.id,[]]));
      for (const a of list) {
        const q = questions.get(a.question), key = a.model + '/' + q.id;
        assert.equal(a.score,grade(q,a.output));
        scores.get(q.category).push(a.score);
        if (known.has(key)) assert.equal(a.output,known.get(key));
        known.set(key,a.output);
        assert.ok(a.cachedTokens>0 && a.cachedTokens<=a.inputTokens);
        assert.ok(job.thinking && a.reasoningTokens>0 && a.reasoningTokens<a.tokens);
        totalTokens += a.inputTokens+a.tokens;
      }
      assert.equal(row.metrics.usage.totalTokens,totalTokens);
      for (const {id,weight} of categories) {
        const values = scores.get(id);
        const mean = values.reduce((s,x)=>s+x,0)/values.length;
        assert.equal(row.categories[id],Math.round(mean*100)/100);
        weighted += mean*weight/100;
      }
      assert.equal(row.score,Math.round(weighted*100)/100);
    }
  }
  assert.equal(known.size,1200);
});

test('five-turn projects and hidden checks are included on both simulated devices', () => {
  const jobs=state.jobs.filter(j=>j.mode==='harness');
  assert.equal(jobs.length,2);
  for(const job of jobs){
    assert.match(job.suiteVersion,/^harness-10-/);
    assert.equal(job.repeats,3);
    assert.deepEqual(job.groups,['base','dialogue','code','tools','repair','project']);
    const {answers}=report(job);
    const tasks=select(job);
    const ids=new Set(tasks.filter(q=>q.group==='project').map(q=>q.id));
    assert.equal(ids.size,36);
    for(const row of job.rows){
      const all=answers.filter(a=>a.model===row.model),projects=all.filter(a=>ids.has(a.question));
      assert.equal(all.length,216);
      assert.equal(projects.length,36);
      assert.deepEqual([...new Set(all.map(a=>a.trial))].sort(),[1,2,3]);
      assert.ok(all.every(a=>a.seed===a.trial+41));
      const reasons={};
      for(const a of all)if(a.failure)reasons[a.failure]=(reasons[a.failure]||0)+1;
      assert.deepEqual(row.metrics.harness.failures,reasons);
      assert.equal(new Set(all.map(a=>a.question)).size,216);
      const {stats}=row.metrics.harness;
      assert.equal(stats.runs.length,3);
      assert.equal(stats.strict.mean,row.score);
      assert.equal(stats.practical.mean,row.practicalScore);
      assert.ok(stats.practical.mean>=stats.strict.mean);
      assert.ok(all.every(a=>Array.isArray(a.stages)&&a.stages.length>0));
      for(const task of all.filter(a=>Number(a.question.split('#')[0].slice(-2))<=12)){
        for(const [i,e] of task.harness.events.entries()){
          assert.equal(e.round,1);
          assert.equal(e.step,i+1);
        }
      }
      for(const q of tasks.filter(q=>q.turns)){
        const {events}=all.find(a=>a.question===q.id).harness;
        for(const e of events.filter(e=>e.ok)){
          if(e.tool==='read_file')assert.ok(q.turns.slice(0,e.round).some(t=>t.requiredReads.includes(e.path)));
          if(['run_checks','write_json'].includes(e.tool))assert.equal(e.round,q.turns.length);
        }
      }
      const group=row.metrics.harness.groups.project;
      assert.equal(group.passed,projects.filter(a=>a.score===100).length);
      assert.equal(group.done,36);
      assert.equal(group.total,36);
      assert.ok(Number.isFinite(group.practicalScore));
      for(const {harness:h,score} of projects){
        assert.equal(h.responses.length,5);
        assert.deepEqual(h.events.filter(e=>e.tool==='edit_file').map(e=>e.round),[3,5]);
        assert.equal(h.events.at(-1).tool,'run_checks');
        if(score===100)assert.ok(h.runtime?.passed&&h.runtime.cases>=3);
      }
      const checks=all.map(a=>a.harness.runtime).filter(Boolean);
      assert.ok(checks.length>0);
      assert.deepEqual(row.metrics.harness.runtime,{checked:checks.length,passed:checks.filter(r=>r.passed).length,
        cases:checks.reduce((n,r)=>n+r.cases,0)});
      assert.equal(row.metrics.usage.totalTokens,all.reduce((n,a)=>n+a.tokens+a.inputTokens,0));
    }
  }
  assert.deepEqual(jobs[0].rows.map(r=>r.metrics.harness),jobs[1].rows.map(r=>r.metrics.harness));
});

test('the performance demo retains the preview curves and energy rankings', () => {
  let count = 0;
  for (const job of state.jobs.filter(j=>j.mode==='performance')) {
    const { answers } = report(job);
    assert.equal(job.ctx,8192);
    assert.equal(job.repeats,5);
    assert.equal(job.thinking,false);
    assert.equal(answers.length,80);
    assert.ok(answers.every(a=>a.reasoningTokens===0 && a.score===null));
    const [first] = [...job.rows].sort((a,b)=>b.metrics.tokensPerJ-a.metrics.tokensPerJ);
    const laptop = job.profile==='4070-laptop';
    assert.equal(first.name,laptop?'Luna 3B':'Vega 4B');
    assert.equal(first.metrics.tokensPerJ.toFixed(4),laptop?'0.5259':'0.3627');
    for (const row of job.rows) {
      const m = row.metrics;
      const samples = answers.filter(a=>a.model===row.model).flatMap(a=>
        a.telemetry.samples.map(([t])=>a.telemetry.startMs+t));
      assert.ok(samples.every((time,i)=>time===510+i*1000));
      assert.equal(samples.length,m.powerSamples);
      assert.equal(m.tempSamples,m.powerSamples);
      assert.equal(m.coveragePct,100);
      assert.equal(m.scenarios.length,4);
      assert.ok(m.scenarios.every(s=>s.count===5));
      assert.ok(Math.abs(m.tokensPerJ - m.usage.tokens/(3600*m.energyWh))<1e-6);
      count += samples.length;
    }
  }
  assert.equal(count,561);
});
test('portable demo contains synthetic records and local assets, with networking disabled', () => {
  const { buildDemo } = require('../scripts/build-demo.cjs');
  const html = buildDemo();
  assert.ok(html.includes("connect-src 'none'"));
  assert.ok(html.includes('"offlineDemo":true'));
  assert.ok(html.includes('demo-5080-desktop-performance'));
  assert.ok(html.includes('demo-4070-laptop-standard'));
  assert.equal(html.match(/data:image\/svg\+xml;base64,/g).length,6);
  // A source file in the cross-file editing dataset contains literal fetch().
  // Inspect the executable script separately from the JSON passed to openDemo.
  const dataStart=html.lastIndexOf(')({"/api/bench/demo/state"');
  assert.ok(dataStart>0);
  const data=JSON.parse(html.slice(dataStart+2,html.indexOf(');</script>',dataStart)));
  const projects=data['/api/bench/demo/bank'].harness.filter(q=>q.group==='project');
  const controls=data['/api/bench/demo/bank'].control;
  assert.equal(controls.length,12);
  assert.ok(controls.every(q=>q.turns.length===3 && Object.keys(q.files).length===3 &&
    !q.answer && q.turns.every(t=>!t.answer && !t.expected)));
  assert.equal(projects.length,12);
  assert.ok(projects.every(q=>q.turns.length===5&&!q.cases&&!q.hiddenCases));
  assert.equal(data['/api/bench/demo/report/demo-4070-laptop-harness'].answers.length,4*72*3);
  assert.doesNotMatch(html,/<script[^>]+src=|<link[^>]+href=|__SESSION__/);
  assert.doesNotMatch(html.slice(0,dataStart),/fetch\(/);
  assert.equal(html.match(/<\/script>/g).length,1);
});
