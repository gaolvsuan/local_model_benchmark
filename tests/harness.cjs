'use strict';
// Local memory fixtures. Use scripts/check-dsh.cjs separately to exercise the installed CLI.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {bank,evaluateAnswer,version,select,options}=require('../src/suite.cjs');
const {installTools,makeProfile,readEvents,rollup,supported,toolFrames}=require('../src/dsh.cjs');
const {Runner}=require('../src/runner.cjs');
const {describe}=require('../src/drivers.cjs');
const {Store}=require('../src/store.cjs');
const {importedReport}=require('../src/reports.cjs');
const {demoRequest}=require('../src/demo.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');
const profile='4070-laptop';
function result(q) {
  if (q.group) return {...simulated(q),status:'ok',finishReason:'stop',inputTokens:500,tokens:50};
  const events=[{tool:'list_files',path:'',ok:true},...q.requiredReads.map(path=>({tool:'read_file',path,ok:true}))];
  if (q.write) events.push({tool:'write_json',ok:true,...q.write});
  events.forEach((e,i)=>Object.assign(e,{round:1,step:i+1}));
  return {output:JSON.stringify(q.answer),finishReason:'stop',status:'ok',inputTokens:500,tokens:50,
    harness:{events,turns:events.length+1}};
}
function score(q,change) {
  const a=result(q);
  change(a.harness.events,a);
  evaluateAnswer(q,a,version);
  return a.score;
}
test('workflow scoring requires evidence, valid writes and final JSON together',()=>{
  for (const q of bank.harness.slice(0,12)) {
    assert.equal(score(q,()=>{}),100);
    assert.equal(score(q,e=>e.splice(0)),0);
    assert.equal(score(q,e=>{e[1].ok=false}),0);
    assert.equal(score(q,e=>e.push({tool:'write_json',path:'extra',ok:false})),0);
    assert.equal(score(q,(e,a)=>{
      e.forEach(item=>item.step++);
      e.unshift({tool:'read_file',path:'typo',ok:false,round:1,step:1});
      a.harness.turns++;
    }),100);
    assert.equal(score(q,(_,a)=>{a.finishReason='length'}),0);
    assert.equal(score(q,(_,a)=>{a.output='{}'}),0);
    if(q.write) {
      assert.equal(score(q,e=>{e.at(-1).value={}}),0);
      assert.equal(score(q,e=>{e.at(-1).ok=false}),0);
      assert.equal(score(q,e=>e.unshift(e.pop())),0);
      assert.equal(score(q,e=>e.pop()),0);
    }
  }
  assert.equal(score(bank.harness[0],e=>e.reverse()),0);
  assert.equal(score(bank.harness[3],e=>e.shift()),0);
});
test('the agent can only see virtual files and at most one allowed output',async ()=>{
  for(const q of [bank.harness[0],bank.harness[7]]) {
    const api={};
    installTools({tools:{register:t=>{api[t.name]=t.execute}}},x=>x,toolFrames(q)[0]);
    assert.deepEqual(Object.keys(api).sort(),q.write?['list_files','read_file','write_json']:['list_files','read_file']);
    assert.deepEqual(JSON.parse(await api.list_files({})),Object.keys(q.files));
    await assert.rejects(api.read_file({path:'../other'}));
    await assert.rejects(api.read_file({path:'__proto__'}));
    if(q.write) {
      await assert.rejects(api.write_json({path:'bad.json',value:{}}));
      assert.equal(await api.write_json(q.write),JSON.stringify(q.write.value));
      assert.equal(await api.read_file({path:q.write.path}),JSON.stringify(q.write.value));
      await assert.rejects(api.write_json(q.write));
    }
  }
});
test('temporary profile omits solutions, external providers and system tools',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'bench-test-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const q=bank.harness[7];
  makeProfile(home,q,8192,20000);
  const read=name=>JSON.parse(fs.readFileSync(path.join(home,'profiles/bench',name)));
  const rows=read('cordis.patch.yml')[0].insert;
  assert.deepEqual(read('package.json').dsh.profile.bundles,[]);
  assert.deepEqual(read('fixture.json'),{files:q.files,output:q.write.path,modern:true,tools:['list_files','read_file','write_json']});
  const providers=rows.find(r=>r.id==='llm-pi-ai').config.providers;
  assert.deepEqual(Object.keys(providers),['bench-local']);
  assert.equal(providers['bench-local'].baseURL,'http://127.0.0.1:20000/v1');
  assert.ok(!rows.some(r=>/shell|web|mcp|upload|telemetry|filesystem|credential|account/.test(r.name)));
});
test('NDJSON parser pairs calls with results and requires completed sessions',()=>{
  const stream=[
    {type:'tool_call',callId:'z',tool:'write_json',input:{path:'a.json'}},
    {type:'tool_result',callId:'z',status:'completed',result:'[1]'},
    {type:'thinking',text:'omitted'},
    {type:'final',reason:{kind:'completed'},text:'ok'},
  ];
  const read=rows=>readEvents(rows.map(x=>JSON.stringify(x)).join('\n'),2);
  assert.deepEqual(read(stream),{output:'ok',harness:{turns:2,events:[{tool:'write_json',path:'a.json',value:[1],ok:true}]}});
  assert.throws(()=>read(stream.slice(1)));
  assert.throws(()=>read(stream.slice(0,3)));
  assert.throws(()=>read([stream[0],stream[3]]));
  assert.deepEqual(rollup([{inputTokens:20,tokens:4,cachedTokens:1},{inputTokens:10,cachedTokens:3}]),
    {inputTokens:30,tokens:null,cachedTokens:4,reasoningTokens:null});
});
test('runner isolates DSH from direct inference and regrades workflow evidence on import',async t=>{
  const model=describe({name:'fixture',engine:'mock'});
  const hw={gpu:'RTX 4070 Laptop GPU',detected:profile,hardware:{driver:'fixture'}};
  const driver={models:()=>[model],inspect:async()=>hw,sample:async()=>hw,idle:()=>true,
    open:async()=>({runtime:{ctx:8192}}),close:async()=>{}};
  let warmups=0,calls=0,available=false;
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const direct=async (...args)=>{assert.equal(args[5],16);warmups++};
  const client={detectDSH:()=>({available,version:supported}),runHarness:async (endpoint,engine,job,q)=>{
    calls++;
    assert.equal(job.dshVersion,supported);
    return result(q);
  }};
  const runner=new Runner(driver,store,direct,client);
  const input={profile,mode:'harness',models:[model.id],repeats:1};
  await assert.rejects(runner.request('POST','start',input),/Harness/);
  assert.equal(warmups,0);
  assert.throws(()=>options({...input,thinking:true}));
  assert.throws(()=>options({...input,ctx:1048576}));
  available=true;
  const {id}=await runner.request('POST','start',input);
  await runner.current?.promise;
  const report=store.report(id);
  assert.equal(calls,72);
  assert.equal(warmups,1);
  const row=report.job.rows[0];
  assert.equal(row.score,100);
  assert.equal(row.metrics.usage.totalTokens,39600);
  const {stats,failures,...totals}=row.metrics.harness;
  assert.equal(row.practicalScore,100);
  assert.deepEqual(stats.runs,[{trial:1,strict:100,practical:100}]);
  assert.deepEqual(failures,{});
  assert.deepEqual(totals,{passed:72,turns:587,toolCalls:443,toolErrors:0,writes:23,checks:48,
    runtime:{checked:26,passed:26,cases:94},
    edits:70,recoveries:12,groups:Object.fromEntries(report.job.groups.map(g=>[g,{passed:12,done:12,total:12,practicalScore:100}]))});
  assert.equal(importedReport(report).job.rows[0].score,100);
  report.answers[0].harness.events=[];
  assert.throws(()=>importedReport(report),/步数/);
  report.answers[0].harness.turns=1;
  assert.equal(importedReport(report).job.rows[0].score,98.61);
  report.answers[0].harness.turns=25;
  assert.throws(()=>importedReport(report));
  assert.throws(()=>select({...report.job,suiteVersion:undefined}));
});
test('both GPU demonstrations carry independent, traceable Harness scores and no real reports',()=>{
  const jobs=demoRequest('demo/state').jobs.filter(j=>j.mode==='harness');
  assert.equal(jobs.length,2);
  for(const j of jobs) {
    const data=demoRequest('demo/report/'+j.id);
    assert.throws(()=>importedReport(data));
    assert.equal(data.answers.length,4*72*3);
    for(const row of j.rows) {
      const m=row.metrics.harness;
      assert.equal(row.score,Math.round(m.passed*10000/row.total)/100);
      assert.ok(m.turns>12 && m.writes>0 && m.toolCalls>0);
    }
  }
});
