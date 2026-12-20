'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {options,select,bank,evaluateAnswer,version}=require('../src/suite.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {Store}=require('../src/store.cjs');
const {Runner}=require('../src/runner.cjs');
const {describe}=require('../src/drivers.cjs');
const {groups,operations,rulesFor,toolNames}=require('../src/projects.cjs');
const {installTools,supported}=require('../src/dsh.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');

const cfg={mode:'harness',profile:'5080-desktop',repeats:1};
const machine={gpu:'RTX 5080',detected:cfg.profile,hardware:{driver:'mock'}};
const model=describe({name:'Project',engine:'mock'});
const old={...cfg,harnessEngine:'dsh',suiteVersion:'harness-1-163c9b65e0'};
const answer=q=>({status:'ok',model:model.id,question:q.id,...simulated(q)});
function report(config) {
  const job=create(config,machine,[model]);
  Object.assign(job,{status:'completed',dshVersion:supported});
  const answers=select(job).map(answer);
  return {job,answers};
}
function grade(q,change) {
  const a=answer(q);
  change(a.harness.events,a.harness,a);
  evaluateAnswer(q,a,version);
  return a.score;
}
test('all 63 nonempty group selections have distinct canonical task sets and regrade independently',()=>{
  const selected=new Set();
  for(let mask=1;mask<64;mask++) {
    const subset=groups.filter((_,i)=>mask&(1<<i));
    const config=options({...cfg,groups:subset.slice().reverse()});
    assert.deepEqual(config.groups,subset);
    const data=report(config);
    assert.equal(data.answers.length,12*subset.length);
    selected.add(data.answers.map(a=>a.question).join(','));
    const row=importedReport(data).job.rows[0];
    assert.deepEqual(Object.keys(row.metrics.harness.groups),subset);
    assert.equal(row.score,100);
  }
  assert.equal(selected.size,63);
  for(const groups of [[],[null],['base','base'],['code','extra'],'all',null]) assert.throws(()=>options({...cfg,groups}));
  assert.equal(select(options(old)).length,72);
});
test('v1 remains importable and resumes twelve questions without adopting the new protocol',async t=>{
  const data=report(options(old,true));
  assert.equal(data.job.total,12);
  const imported=importedReport(data);
  assert.equal(imported.job.suiteVersion,old.suiteVersion);
  assert.equal(imported.job.rows[0].score,100);
  assert.equal(importedReport(imported).job.total,12);
  assert.throws(()=>importedReport({...data,job:{...data.job,groups:['base']}}));
  const store=new Store(':memory:');
  t.after(()=>store.close());
  data.job.status='paused';
  store.save(data.job);
  const driver={integrated:true,inspect:async()=>machine,sample:async()=>machine,models:()=>[model],idle:()=>true,
    open:async()=>({runtime:{ctx:8192}}),close:async()=>{}};
  const client={detectDSH:()=>({available:true,version:supported}),runHarness:async(_,engine,job,q)=>answer(q)};
  const runner=new Runner(driver,store,async()=>({}),client);
  await runner.request('POST','resume',{id:data.job.id});
  await runner.current?.promise;
  const resumed=store.report(data.job.id);
  assert.equal(resumed.job.status,'completed');
  assert.equal(resumed.answers.length,12);
  assert.equal(resumed.job.rows[0].score,100);
});
test('a correct last message cannot compensate for missing earlier answers or late evidence',()=>{
  for (const q of bank.harness.filter(q=>q.turns)) {
    assert.equal(grade(q,(_,h)=>{h.responses[0]='{}'}),0);
    assert.equal(grade(q,(_,h)=>h.responses.shift()),0);
    assert.equal(grade(q,events=>{events[0].round=2}),0);
    assert.equal(grade(q,(_,h,a)=>{a.output='{}'}),0);
    if(q.write) assert.equal(grade(q,e=>{e.at(-1).round=2}),0);
  }
});
test('directory and search evidence precede reads, and query values must match',()=>{
  for (const q of bank.harness.filter(q=>q.searches)) {
    assert.equal(grade(q,e=>e.shift()),0);
    assert.equal(grade(q,e=>{e[1].query='*'}),0);
    assert.equal(grade(q,e=>{e[1].step=e[0].step}),0);
    const op=operations(new Map(Object.entries(q.files)));
    for (const query of q.searches) assert.ok(op.search_files({query}).length);
  }
});
test('cross-file checks replay every patch, ignore claimed scores and catch stale green checks',()=>{
  for (const q of bank.harness.filter(q=>q.edits)) {
    assert.equal(grade(q,e=>e.splice(e.findIndex(v=>v.tool==='edit_file'),1)),0,q.id);
    assert.equal(grade(q,e=>{e.find(v=>v.tool==='edit_file').after='wrong'}),0);
    assert.equal(grade(q,e=>{e.at(-1).step=e.at(-2).step}),0);
    assert.equal(grade(q,e=>e.pop()),0);
    assert.equal(grade(q,e=>{e.at(-1).failures=['unexpected']}),0);
    if(q.group==='repair') {
      assert.equal(grade(q,e=>e.shift()),0);
      assert.equal(grade(q,e=>{e[0].passed=true;e[0].failures=[]}),0);
      assert.equal(grade(q,e=>{e[1].step=e[0].step}),0);
    }
    const op=operations(new Map(Object.entries(q.files)),rulesFor(q),createHash);
    assert.equal(op.run_checks().passed,false);
    for(const edit of q.edits) op.edit_file({...edit,after:edit.alternatives?.[0]??edit.after});
    assert.equal(op.run_checks().passed,true,q.id);
  }
  const data=report(options({...cfg,groups:['repair']}));
  data.answers[0].harness.events.find(e=>e.tool==='edit_file').after='wrong';
  data.answers[0].score=100;
  // The old green check cannot be the result of this patch. v7 rejects the
  // inconsistent history, but still scores a genuine failing check as zero.
  assert.throws(()=>importedReport(data),/复检记录/);
  const task=select(data.job)[0];
  const replay=operations(new Map(Object.entries(task.files)),rulesFor(task),createHash);
  for (const event of data.answers[0].harness.events) {
    if (event.ok && event.tool==='edit_file') replay.edit_file(event);
    if (event.ok && event.tool==='run_checks') Object.assign(event,replay.run_checks());
  }
  const imported=importedReport(data);
  assert.equal(imported.job.rows[0].metrics.harness.recoveries,11);
  assert.equal(imported.job.rows[0].score,91.67);
  data.answers[0].harness.events[0].step=75;
  assert.throws(()=>importedReport(data));
});
test('an intermediate bad patch can be corrected, but another edit invalidates an earlier pass',()=>{
  const q=bank.harness[48];
  const a=answer(q),e=a.harness.events;
  const edit=e.at(-2),check=e.at(-1),bad={...edit,after:'WRONG_VALUE'};
  const fix={...edit,before:bad.after,step:edit.step+2};
  const again={...e[0],step:edit.step+1};
  e.splice(e.length-2,2,bad,again,fix,{...check,step:edit.step+3});
  a.harness.turns+=2;
  evaluateAnswer(q,a,version);
  assert.equal(a.score,100);
  e.push({...edit,before:edit.after,after:edit.before,step:a.harness.turns++});
  evaluateAnswer(q,a,version);
  assert.equal(a.score,0);
});
test('editing is bounded to the target file and exact unique text without replacement interpolation',async()=>{
  const q=bank.harness[24],api={};
  installTools({tools:{register:t=>{api[t.name]=t.execute}}},x=>x,{tools:toolNames(q),rules:rulesFor(q),files:q.files});
  assert.equal(api.write_json,undefined);
  const edit=q.edits[0],path=edit.path;
  await assert.rejects(api.edit_file({path:'../host.js',before:'x',after:'y'}));
  await assert.rejects(api.edit_file({path:'contract.md',before:'v2',after:'v3'}));
  await assert.rejects(api.edit_file({path,before:' ',after:'x'}));
  await api.edit_file({path,before:edit.before,after:'$&'});
  assert.match(await api.read_file({path}),/\$&/);
  assert.equal(JSON.parse(await api.run_checks({})).passed,false);
  assert.equal(q.files[path].includes('$&'),false);
});
