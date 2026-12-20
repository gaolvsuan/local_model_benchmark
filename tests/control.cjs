'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {bank,options,select,version,evaluateAnswer}=require('../src/suite.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {describe}=require('../src/drivers.cjs');
const {displayBank}=require('../src/runner.cjs');
const {supported,toolFrames,promptsFor}=require('../src/dsh.cjs');
const refs=[...require('../src/control-classic.cjs'),...require('../src/control-advanced.cjs')];
const profile='4070-laptop',config={mode:'harness',profile,groups:['control']};
const model=describe({name:'offline',engine:'mock'});
function fixture(q) {
  const idx=Number((q.baseId||q.id).split('-').at(-1))-1;
  const responses=refs[idx].rounds.map(r=>JSON.stringify(r.expected));
  const events=q.turns.map((t,i)=>({round:i+1,step:2*i+1,tool:'read_file',ok:true,path:t.requiredReads[0]}));
  return {model:model.id,question:q.id,output:responses[2],finishReason:'stop',status:'ok',
    harness:{turns:6,events,responses}};
}
function mark(q,alter) {
  const a=fixture(q);
  alter?.(a);
  a.output=a.harness.responses[2]??'';
  evaluateAnswer(q,a,version);
  return a;
}
function report(repeats=3,device=profile) {
  const gpu=device===profile?'RTX 4070 Laptop GPU':'RTX 5080';
  const job=create(options({...config,profile:device,repeats}),{gpu,hardware:{}},[model]);
  Object.assign(job,{status:'completed',dshVersion:supported});
  return {job,answers:select(job).map(q=>mark(q))};
}
test('control is opt-in and cannot change or join any original leaderboard',()=>{
  const original=options({mode:'harness',profile});
  assert.match(original.suiteVersion,/^harness-10-[a-f0-9]{10}$/);
  assert.equal(select(original).length,216);
  assert.equal(bank.harness.length,72);
  const extra=options(config);
  assert.match(extra.suiteVersion,/^harness-10-control-4-[a-f0-9]{10}$/);
  assert.equal(select(extra).length,36);
  assert.equal(new Set(select(extra).map(q=>q.id)).size,36);
  assert.throws(()=>options({...config,groups:['base','control']}));
  assert.throws(()=>options({...config,groups:['control','control']}));
  assert.throws(()=>select({...original,groups:['control']}));
  assert.throws(()=>select({...extra,groups:['base']}));
  assert.throws(()=>options({...config,repeats:2}));
});
test('12 public cases have three disjoint releases and no reference values',()=>{
  const publicBank=displayBank().control;
  assert.equal(publicBank.length,12);
  for(const [i,q] of bank.control.entries()) {
    assert.equal(q.id,'control-'+String(i+1).padStart(2,'0'));
    const frames=toolFrames(q);
    assert.deepEqual(frames[0].tools,['list_files','read_file']);
    assert.deepEqual(frames.map(f=>Object.keys(f.files)),q.turns.map(t=>t.requiredReads));
    assert.equal(Object.keys(q.files).length,3);
    assert.equal(publicBank[i].prompt,promptsFor(q)[0]);
    for (const [r,t] of publicBank[i].turns.entries()) {
      assert.equal(t.prompt,promptsFor(q)[r]);
      assert.ok(t.prompt.includes(t.requiredReads[0]));
      assert.deepEqual(Object.keys(t).sort(),['prompt','requiredReads']);
    }
    assert(!Object.hasOwn(publicBank[i],'answer'));
    assert(!Object.hasOwn(publicBank[i],'rounds'));
    assert.equal(frames.length,3);
    assert.equal(mark(q).score,100,q.id);
  }
});
test('three rounds, twelve cases and both GPUs round-trip without trusting claimed scores and plots',()=>{
  for(const gpu of [profile,'5080-desktop']) for(const repeats of [1,3]) {
    const data=report(repeats,gpu);
    for(const a of data.answers) {
      assert.equal(a.score,100);
      assert.equal(a.practicalScore,100);
      assert.deepEqual(a.stages.map(s=>s.score),[10,25,25,40]);
      assert(a.controlTrace.matches.length>=3 && a.controlTrace.matches.every(Boolean));
      a.controlTrace={field:'bogus'};
      a.practicalScore=a.score=0;
    }
    const {job,answers}=importedReport(importedReport(data));
    assert.equal(job.profile,gpu);
    assert.equal(job.status,'completed');
    const row=job.rows[0],h=row.metrics.harness;
    assert.equal(row.score,100);
    assert.equal(row.practicalScore,100);
    assert.equal(h.groups.control.passed,12*repeats);
    assert.deepEqual(Object.keys(h.groups),['control']);
    assert.equal(h.stats.runs.length,repeats);
    assert.equal(answers.at(-1).seed,41+repeats);
    assert(answers.every(a=>a.controlTrace.matches.every(Boolean)));
  }
});
test('field and trajectory credit is local and typed, with absolute tolerance and exact dimensions',()=>{
  for (const q of bank.control) {
    function changed(fn) {
      return mark(q,a=>{
        const obj=JSON.parse(a.output);
        const field=Object.keys(obj).find(k=>Array.isArray(obj[k])&&obj[k].length>=3);
        fn(obj,field);
        a.harness.responses[2]=JSON.stringify(obj);
      });
    }
    const valid=changed((o,k)=>{o[k][0]+=0.0001;});
    assert.equal(valid.score,100,q.id);
    const miss=changed((o,k)=>{o[k][0]+=0.0002;});
    assert.equal(miss.score,0);
    assert(miss.practicalScore>60 && miss.practicalScore<100);
    assert.deepEqual(miss.stages.slice(0,3).map(s=>s.score),[10,25,25]);
    assert.equal(miss.controlTrace.matches[0],false);
    assert(miss.controlTrace.matches.slice(1).every(Boolean));
    const bad=changed((o,k)=>{o[k][0]=String(o[k][0]);});
    assert.equal(bad.score,0);
    assert.equal(bad.controlTrace.values[0],null);
    assert.equal(changed((o,k)=>o[k].push(0)).score,0);
    assert.equal(changed((o,k)=>delete o[k]).score,0);
    assert.equal(changed(o=>{o.bogus=1;}).practicalScore,60);
    for (const i of [0,1,2]) {
      const altered=mark(q,a=>{a.harness.responses[i]='   ';});
      assert.equal(altered.status,'ok');
      assert.equal(altered.score,0);
      assert.equal(altered.practicalScore,i===2?60:75);
      const noRead=mark(q,a=>{a.harness.events[i].ok=false;});
      assert.equal(noRead.score,0);
      assert.equal(noRead.stages[i+1].score,0);
      assert.equal(noRead.stages[0].score,6.67);
    }
  }
});
test('duplicate fields, non-finite JSON numbers and fences do not pass strict control grading',()=>{
  const q=bank.control[0];
  const modify=fn=>mark(q,a=>{a.harness.responses[0]=fn(a.harness.responses[0]);});
  const repeated=modify(s=>'{"num":0,'+s.slice(1));
  assert.equal(repeated.practicalScore,75);
  assert.match(repeated.scoreNote,/重复键/);
  assert.equal(modify(s=>s.replace(/"num":[^,]+/,'"num":1e999')).score,0);
  const fence=modify(s=>'```json\n'+s+'\n```');
  assert.equal(fence.score,0);
  assert.equal(fence.practicalScore,100);
});
test('truncation keeps prior rounds, invalid imports cannot manufacture a valid run',()=>{
  const data=report(1),a=data.answers[0];
  const bad=fn=>{const copy=structuredClone(data);fn(copy.answers[0]);assert.throws(()=>importedReport(copy));};
  bad(x=>{x.output='{}';});
  bad(x=>{delete x.finishReason;});
  bad(x=>{delete x.seed;});
  bad(x=>{x.harness.events[0].path=x.harness.events[1].path;});
  bad(x=>{x.harness.events[0].tool='write_json';});
  bad(x=>{x.question='harness-01';});
  Object.assign(a,{output:'',limitReason:'output',finishReason:'length',limitStep:6,limitRound:3});
  a.harness.responses.pop();
  const clipped=importedReport(data).answers[0];
  assert.equal(clipped.score,0);
  assert.equal(clipped.practicalScore,60);
  assert.equal(clipped.failure,'输出上限');
  assert.equal(clipped.controlTrace,undefined);
  a.inputTruncated=true;
  const failed=importedReport(data);
  assert.equal(failed.job.status,'incomplete');
  assert.equal(failed.answers[0].practicalScore,null);
  assert.equal(failed.answers[0].score,null);
});

test('one mistaken simulation affects just one seed and no earlier stages',()=>{
  const data=report(3),a=data.answers[12];
  assert.equal(a.question,'control-01#2');
  const obj=JSON.parse(a.output);
  obj.position[1]+=1;
  a.output=a.harness.responses[2]=JSON.stringify(obj);
  const result=importedReport(data);
  const row=result.job.rows[0];
  assert.equal(row.metrics.harness.groups.control.passed,35);
  assert.deepEqual(row.metrics.harness.stats.runs.map(run=>run.strict),[100,91.67,100]);
  assert.equal(row.score,97.22);
  assert.equal(result.answers[12].practicalScore,96.67);
  assert.equal(row.practicalScore,99.91);
  assert.deepEqual(result.answers[12].controlTrace.matches,[true,false,true,true]);
  assert.equal(result.answers[12].seed,43);
  assert.equal(Object.hasOwn(result.answers[12],'expected'),false);
});
