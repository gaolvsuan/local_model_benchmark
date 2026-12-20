'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {options,select,version,evaluateAnswer,summarize,InputError}=require('../src/suite.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {Store}=require('../src/store.cjs');
const {Runner,displayBank}=require('../src/runner.cjs');
const {describe}=require('../src/drivers.cjs');
const {budget,sequenceError,rulesFor}=require('../src/projects.cjs');
const {sampling}=require('../src/trials.cjs');
const {supported}=require('../src/dsh.cjs');

const profile='4070-laptop',cfg={profile,mode:'harness'};
const hw={gpu:'RTX 4070 Laptop GPU',detected:profile,hardware:{driver:'test'}};
const model=describe({name:'Test only',engine:'mock'});
const old='harness-5-8b1cbe11a0';

test('v6 defaults to three fresh passes and retains the exact v5 single-run contract',()=>{
  const config=options(cfg);
  const tasks=select(config),single=select(options({...cfg,repeats:1}));
  assert.equal(config.repeats,3);
  assert.equal(new Set(tasks.map(q=>q.id)).size,216);
  assert.equal(single.length,72);
  for (const n of [0,2,4,5,'3',1.5]) assert.throws(()=>options({...cfg,repeats:n}));
  for (let i=0;i<tasks.length;i++){
    const q=tasks[i],trial=1+Math.floor(i/72),first=single[i%72];
    assert.equal(q.trial,trial);
    assert.equal(q.baseId,first.id);
    assert.equal(q.id,first.id+(trial>1?'#'+trial:''));
    assert.deepEqual(sampling(q.trial),{temperature:0.2,seed:41+trial});
    assert.equal(budget(q),i%72<12?24:48);
    if(q.edits) assert.ok(JSON.stringify(rulesFor(q))===JSON.stringify(rulesFor(first)));
  }
  const prior=options({...config,suiteVersion:old,repeats:1},true);
  const archived=select(prior);
  assert.equal(archived.length,72);
  assert.equal(budget(archived[0]),12);
  assert.equal(budget(archived[24]),24);
  assert.ok(archived.every(q=>q.harnessV5));
  assert.ok(!displayBank('harness-v5').harness[24].prompt.includes('每次检查均须独立一步'));
  assert.ok(displayBank().harness[24].prompt.includes('每次检查均须独立一步'));
  const job=create(prior,hw,[model]);
  Object.assign(job,{status:'incomplete',dshVersion:supported});
  const report=importedReport({job,answers:[{model:model.id,question:archived[0].id,output:'{}',
    status:'ok',harness:{events:[],turns:1},practicalScore:100,score:100}]});
  assert.equal(report.job.total,72);
  assert.equal(report.job.suiteVersion,old);
  assert.equal(report.answers[0].score,0);
  assert.ok(!('practicalScore' in report.answers[0]));
  assert.ok(!report.job.rows[0].metrics.harness.stats);
});

test('SQLite keeps all 216 attempts apart and retries only the failed trial with the original seed',async t=>{
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const driver={models:()=>[model],inspect:async()=>hw,sample:async()=>hw,idle:()=>true,
    open:async()=>({runtime:{ctx:8192}}),close:async()=>{}};
  const seen=new Map();
  const client={detectDSH:()=>({available:true,version:supported}),runHarness:async (endpoint,engine,job,q)=>{
    const seeds=seen.get(q.id)||[];
    seeds.push(sampling(q.trial).seed);
    seen.set(q.id,seeds);
    if(q.id==='harness-23#2' && seeds.length===1) throw new InputError('模拟故障');
    const n=q.turns?.length||1;
    return {output:'{}',finishReason:'stop',harness:{events:[],turns:n,
      ...(q.turns&&{responses:Array(n).fill('{}')})},tokens:2,inputTokens:10};
  }};
  const runner=new Runner(driver,store,async()=>{},client);
  const {id}=await runner.request('POST','start',{...cfg,models:[model.id]});
  await runner.current.promise;
  const partial=store.report(id);
  assert.equal(partial.job.status,'incomplete');
  assert.equal(partial.answers.length,216);
  const r=partial.job.rows[0];
  assert.equal(r.score,null);
  assert.equal(r.practicalScore,null);
  assert.equal(r.metrics.harness.failures['引擎或接口异常'],1);
  assert.ok(!r.metrics.harness.stats);
  await runner.request('POST','retry',{id});
  await runner.current.promise;
  const report=store.report(id);
  assert.equal(seen.size,216);
  assert.deepEqual([...seen].filter(([,runs])=>runs.length>1),[['harness-23#2',[43,43]]]);
  assert.equal(report.job.status,'completed');
  assert.equal(report.answers.length,216);
  const row=report.job.rows[0];
  assert.equal(row.metrics.usage.requests,217);
  assert.equal(row.metrics.harness.stats.runs.length,3);
  assert.equal(row.metrics.harness.groups.project.done,36);
  assert.equal(row.metrics.harness.groups.project.total,36);
  assert.equal(row.metrics.harness.stats.strict.sd,0);
  assert.equal(row.metrics.harness.stats.practical.mean,row.practicalScore);
  const a=report.answers.find(x=>x.question==='harness-23#2');
  assert.equal(a.trial,2);
  assert.equal(a.seed,43);
  assert.equal(a.failedAttempts.length,1);
  a.score=a.practicalScore=100;
  a.stages=[{label:'fake',score:100,max:100}];
  const data=importedReport(report);
  assert.equal(data.job.rows[0].score,0);
  assert.equal(data.job.rows[0].practicalScore,0);
  assert.ok(!data.answers.some(x=>x.stages.some(s=>s.label==='fake')));
  assert.deepEqual(data.job.rows[0].metrics.harness.stats,row.metrics.harness.stats);
  a.seed=44;
  assert.throws(()=>importedReport(report),/种子/);
  a.seed=43;
  a.trial=1;
  assert.throws(()=>importedReport(report),/序号/);
  a.trial=2;
  report.job.repeats=1;
  assert.throws(()=>importedReport(report),/未知或重复/);
});

test('mean and population SD use raw per-pass scores without intermediate rounding',()=>{
  const config=options({...cfg,groups:['base']});
  const job=create(config,hw,[model]);
  const row=job.rows[0];
  const answers=select(config).map(q=>({trial:q.trial,question:q.id,status:'ok',
    score:q.trial===1?0:100,practicalScore:20*q.trial,harness:{turns:1,events:[]}}));
  summarize(row,answers,job);
  assert.equal(row.score,66.67);
  assert.equal(row.practicalScore,40);
  assert.equal(row.metrics.harness.groups.base.practicalScore,40);
  assert.deepEqual(row.metrics.harness.stats.strict,{mean:66.67,min:0,max:100,sd:47.14});
  assert.deepEqual(row.metrics.harness.stats.practical,{mean:40,min:20,max:60,sd:16.33});
});

test('standalone checks and searches cannot hide a second operation in one step',()=>{
  const e=(tool,step,query)=>({tool,step,query,round:1,path:'',ok:true});
  const listing=e('list_files',1),a=e('search_files',2,'a'),b=e('search_files',3,'b');
  const search={group:'tools',searches:['a','b']};
  for (const events of [[listing,e('read_file',1),a,b],[listing,e('search_files',1,'b'),a,b],
      [listing,a,e('list_files',2),b],[listing,e('search_files',2,'b'),a,b]]) {
    assert.ok(sequenceError(search,{events}));
    assert.equal(sequenceError({...search,harnessV5:true},{events}),'');
  }
  assert.equal(sequenceError(search,{events:[listing,a,b,e('read_file',4),e('read_file',4)]}),'');
  const repair={group:'repair',edits:[{}]};
  const start={...e('run_checks',1),passed:false};
  for (const events of [[start,listing],[start,e('run_checks',3),e('list_files',3)]])
    assert.match(sequenceError(repair,{events}),/单独/);
});

test('a real same-batch write then read is importable as a strict zero, never a future read',()=>{
  for (const prior of [false,true]){
    const c=options({...cfg,groups:['base'],repeats:1,suiteVersion:old},prior);
    const q=select(c).find(q=>q.write);
    const job=create(c,hw,[model]);
    Object.assign(job,{status:'incomplete',dshVersion:supported});
    const event={round:1,step:1,ok:true,path:q.write.path};
    const events=[{...event,tool:'write_json',value:{}},{...event,tool:'read_file'}];
    const a={model:model.id,question:q.id,status:'ok',output:'{}',trial:1,seed:42,finishReason:'stop',harness:{events,turns:2}};
    const out=importedReport({job,answers:[a]});
    assert.equal(out.answers[0].score,0);
    if (!prior) assert.equal(out.answers[0].failure,'工具顺序');
    events.reverse();
    assert.throws(()=>importedReport({job,answers:[a]}),/尚未生成/);
  }
});

test('truncated performance inputs invalidate ranking and survive import, output budgets remain valid',()=>{
  const c=options({mode:'performance',profile,ctx:2048,repeats:1});
  const job=create(c,hw,[model]);
  job.status='completed';
  const answers=select(c).map((q,i)=>{
    const a={status:'ok',model:model.id,question:q.id,output:'1',inputTokens:50,tokens:128,finishReason:'length',
      inputTruncated:!i,tps:40,telemetry:{session:job.id,startMs:5000*i,durationMs:4000,powerSource:'instant',
        samples:[0,1000,2000,3000].map(ms=>[ms,100,50])}};
    const copy=structuredClone(a);
    evaluateAnswer(q,copy,version);
    assert.equal(copy.status,i?'ok':'error');
    return a;
  });
  const result=importedReport({job,answers}),row=result.job.rows[0];
  assert.equal(result.job.status,'incomplete');
  assert.equal(row.status,'incomplete');
  assert.equal(row.metrics.tps,null);
  assert.equal(row.metrics.tokensPerJ,null);
  assert.equal(result.answers[0].inputTruncated,true);
  assert.equal(result.answers[0].status,'error');
  assert.equal(result.answers[1].status,'ok');
});
