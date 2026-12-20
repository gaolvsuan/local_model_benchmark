'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {bank,version,evaluateAnswer,options,select}=require('../src/suite.cjs');
const {sequenceError}=require('../src/projects.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {describe}=require('../src/drivers.cjs');
const {displayBank}=require('../src/runner.cjs');
const {exchangeStep,readEvents,limitedRecord,promptsFor,supported}=require('../src/dsh.cjs');

const at=n=>bank.harness[n-1];
const v8=q=>({...q,harnessV8:true});
const event=(tool,step,path='',extra={})=>({tool,step,path,round:1,ok:true,...extra});
const read=(step,path='a',extra)=>event('read_file',step,path,extra);
const order=(q,events)=>sequenceError(q,{events});
const base={id:'fixture',category:'harness',type:'json',files:{a:'A',b:'B'},requiredReads:['a'],answer:{}};
test('task 63 names the applicable limits only in the new protocol',()=>{
  const config=options({mode:'harness',groups:['project'],profile:'4070-laptop',repeats:3});
  const versioned=select(config).filter(q=>q.baseId==='harness-63');
  assert.equal(versioned.length,3);
  for (const task of versioned) assert.match(promptsFor(task)[4],/不计其他模式的上限/);
  for (const v of [5,6,7,8]) {
    const old=displayBank('harness-v'+v).harness[62];
    assert.match(old.turns[4].prompt,/检查本轮测试请求，列出所有严格低于目标的上限字段名/);
    assert.doesNotMatch(old.turns[4].prompt,/不计其他模式/);
  }
});
function judge(q,events,output='{}',responses) {
  const a={output,status:'ok',finishReason:'stop',harness:{events,turns:events.at(-1).step+1,responses}};
  evaluateAnswer(q,a,version);
  return a;
}
test('v9 rejects unrelated first reads, yet permits retries and a directory listing',()=>{
  for (const n of [1,2,4]) {
    const q=at(n),first=q.requiredReads[0];
    const list=event('list_files',1);
    const other=Object.keys(q.files).find(p=>!q.requiredReads.includes(p));
    if (other) {
      for (const step of [2,3]) {
        const start=[list,read(2,other),read(step,first)];
        assert.match(order(q,start),/首次/,q.id);
        assert.equal(order(v8(q),start),'',q.id);
      }
    }
    assert.equal(order(q,[list,read(2,'typo',{ok:false}),read(3,first)]),'');
    assert.match(promptsFor(q)[0],/首次成功读取/);
    assert.doesNotMatch(promptsFor(v8(q))[0],/首次成功读取/);
  }
});

test('v9 checks extra searches after the mandatory prefix in each search task',()=>{
  let tested=0;
  for (const q of bank.harness.filter(q=>q.searches)) {
    const find=(step,query)=>event('search_files',step,'',{query});
    const prefix=[event('list_files',1),...q.searches.map((s,i)=>find(i+2,s))];
    const step=prefix.length+1;
    const path=(q.turns?.[0]||q).requiredReads[0];
    const together=[...prefix,find(step,'more'),read(step,path)];
    assert.match(order(q,together),/单独调用/,q.id);
    assert.equal(order(v8(q),together),'',q.id);
    assert.equal(order(q,[...prefix,find(step,'more'),read(step+1,path)]),'',q.id);
    assert.match(promptsFor(q)[0],/每次检索都须单独/);
    tested++;
  }
  assert.equal(tested,24);
});

test('all 23 delivery tasks state the read-back rule and reject reversed same-step probes',()=>{
  const tasks=bank.harness.filter(q=>q.write);
  assert.equal(tasks.length,23);
  for (const q of tasks) {
    assert.match(promptsFor(q).at(-1),/回读须等写入成功/);
    const r=q.turns?.length||1;
    const probe=read(2,q.write.path,{round:r,ok:false});
    const write=event('write_json',2,q.write.path,{round:r});
    assert.match(order(q,[probe,write]),/分步/);
  }
});

test('a missing earlier read is reported as missing evidence rather than a late final write',()=>{
  const q={...base,group:'dialogue',turns:['a','b'].map(path=>({requiredReads:[path],answer:{}})),
    write:{path:'out',value:{}}};
  const events=[read(1,'miss',{ok:false}),read(3,'b',{round:2}),event('write_json',4,'out',{round:2,value:{}})];
  const run=task=>judge(task,events,'{}',['{}','{}']);
  assert.equal(run(v8(q)).failure,'工具顺序');
  assert.equal(run(q).failure,'缺少材料');
  assert.equal(run(q).practicalScore,run(v8(q)).practicalScore);
  assert.match(run(q).scoreNote,/第 1 轮缺少材料/);
});

test('malformed top-level replies, repeated keys and precision loss have distinct diagnostics from wrong fields',()=>{
  for (const s of ['{"n":1,"n":1}','[{}]','null','2','true','{"n":1e-800}']) {
    const a=judge(base,[read(1)],s);
    assert.equal(a.failure,'输出格式');
    assert.equal(a.score,0);
    assert.equal(judge(v8(base),[read(1)],s).failure,'回复内容');
  }
  assert.equal(judge(base,[read(1)],'{"wrong":1}').failure,'回复内容');
});

test('completed empty replies receive the same score in earlier and later rounds, without rescuing client errors',()=>{
  const q={...base,group:'dialogue',turns:['a','b'].map(path=>({requiredReads:[path],answer:{}}))};
  const events=[read(1),read(3,'b',{round:2})];
  for (const replies of [['','{}'],['{}',''],['{}','   ']]) {
    const a=judge(q,events,replies[1],replies);
    assert.deepEqual([a.status,a.score,a.practicalScore],['ok',0,60]);
  }
  assert.equal(judge(v8(q),events,'',['{}','']).status,'error');
  const failed={status:'error',output:'',error:'CLI failed'};
  evaluateAnswer(q,failed,version);
  assert.deepEqual([failed.score,failed.practicalScore],[null,null]);
});

test('malformed arguments on a rejected read do not erase a valid retry or cutoff evidence',()=>{
  const start={type:'status',phase:'step_start'};
  const invalid={toString:'bad'};
  const lines=[start,{type:'tool_call',callId:'bad',tool:'read_file',input:{path:invalid}},
    {type:'tool_result',callId:'bad',status:'error'},start,
    {type:'tool_call',callId:'retry',tool:'read_file',input:{path:'a'}},
    {type:'tool_result',callId:'retry',status:'completed'},start];
  const stdout=records=>records.map(x=>JSON.stringify(x)).join('\n');
  const ok=readEvents(stdout([...lines,{type:'final',reason:{kind:'completed'},text:'{}'}]),3,false,base);
  assert.equal(ok.harness.events[0].path,'');
  assert.equal(judge(base,ok.harness.events).score,100);
  const cut=limitedRecord(base,[{},{},{outputLimit:true}],stdout(lines),'output');
  cut.status='ok';
  evaluateAnswer(base,cut,version);
  assert.deepEqual([cut.score,cut.practicalScore,cut.failure],[0,20,'输出上限']);
});

test('v9 re-imports a flagged read without crediting its process score',()=>{
  const model=describe({name:'offline',engine:'mock'});
  const config=options({mode:'harness',profile:'4070-laptop',repeats:1,groups:['base']});
  const job=create(config,{gpu:'RTX 4070 Laptop GPU',hardware:{}},[model]);
  Object.assign(job,{status:'incomplete',dshVersion:supported});
  const q=select(job)[0];
  const events=q.requiredReads.map((path,i)=>read(i+1,path,i===0?{ambiguous:true}:{}));
  const source={model:model.id,question:q.id,output:'{}',trial:1,seed:42,finishReason:'stop',status:'ok',
    harness:{turns:events.length+1,events}};
  const a=importedReport(importedReport({job,answers:[source]})).answers[0];
  assert.deepEqual([a.score,a.stages[0].score,a.failure,a.harness.events[0].ambiguous],[0,0,'工具参数',true]);
});

test('raw parameter conflicts are attributed to the right call across interleaved SSE deltas',async()=>{
  const steps=[];
  const piece=(index,fn)=>({index,id:'id'+index,function:fn});
  const line=calls=>'data: '+JSON.stringify({choices:[{delta:{tool_calls:calls}}]})+'\n\n';
  const s=line([piece(0,{name:'read_file',arguments:'{"path":"b",'}),piece(1,{name:'read_file',arguments:'{"path":'})])+
    line([piece(1,{arguments:'"b"}'}),piece(0,{arguments:'"\\u0070ath":"a"}'})]);
  await exchangeStep(steps,null,async()=>new Response(s,{headers:{'Content-Type':'text/event-stream'}}));
  assert(!JSON.stringify(steps).includes('path'));
  const stdout=[{type:'status',phase:'step_start'},...['b','a'].flatMap((path,i)=>{
    const callId='id'+(1-i);
    return [{type:'tool_call',callId,tool:'read_file',input:{path}},{type:'tool_result',callId,status:'completed'}];
  }),{type:'final',text:'{}',reason:{kind:'completed'}}].map(x=>JSON.stringify(x)).join('\n');
  const events=q=>readEvents(stdout,2,false,q,steps).harness.events;
  assert.deepEqual(events(base).map(e=>!!e.ambiguous),[false,true]);
  const fresh=judge(base,events(base));
  assert.deepEqual([fresh.score,fresh.practicalScore,fresh.failure],[0,80,'工具参数']);
  assert.equal(judge(v8(base),events(v8(base))).score,100);
});

test('archived general v8 and control v2 preserve their own prompts, trials and report scores',()=>{
  const model=describe({name:'offline',engine:'mock'});
  for (const [group,prev] of [['base','harness-8-0ba226ba35'],['control','harness-8-control-2-9a67ee4165']]) {
    for (const repeats of [1,3]) {
      const config=options({mode:'harness',profile:'4070-laptop',repeats,groups:[group]});
      const job=create({...config,suiteVersion:prev},{gpu:'RTX 4070 Laptop GPU',hardware:{}},[model]);
      Object.assign(job,{status:'completed',dshVersion:supported});
      const answers=select(job).map(q=>{
        assert(q.harnessV8);
        const turns=q.turns?.length||1;
        return {model:model.id,question:q.id,output:'{}',trial:q.trial,seed:41+q.trial,finishReason:'stop',status:'ok',
          harness:{turns,events:[],...(q.turns&&{responses:Array(turns).fill('{}')})}};
      });
      const first=importedReport({job,answers}),second=importedReport(first);
      assert.equal(second.job.suiteVersion,prev);
      assert.equal(second.job.status,'completed');
      assert.equal(second.job.total,repeats*12);
      assert.equal(second.job.rows[0].metrics.harness.stats.runs.length,repeats);
      assert.deepEqual(second.answers,first.answers);
      assert.match(options(job).suiteVersion,group==='control'?/^harness-10-control-4-/:/^harness-11-/);
    }
  }
  for (const key of ['harness','control']) {
    assert.doesNotMatch(displayBank('harness-v8')[key][0].prompt,/工具参数也不允许重复键/);
    assert.match(displayBank()[key][0].prompt,/工具参数也不允许重复键/);
  }
});

test('all 84 tasks across three trials reject invented successes and keep legitimate cutoffs at zero',()=>{
  const model=describe({name:'offline',engine:'mock'});
  let seen=0;
  for (const groups of [undefined,['control']]) {
    const config=options({mode:'harness',profile:'5080-desktop',repeats:3,groups});
    const job=create(config,{gpu:'RTX 5080',hardware:{}},[model]);
    Object.assign(job,{status:'completed',dshVersion:supported});
    const answers=[];
    for (const q of select(job)) {
      const clean={model:model.id,question:q.id,status:'ok',trial:q.trial,seed:q.trial+41,output:'',
        finishReason:'length',limitReason:'output',limitStep:1,limitRound:1,
        score:100,practicalScore:100,harness:{turns:1,events:[],...(q.turns && {responses:[]})}};
      const bogus={...clean,limitStep:2,harness:{...clean.harness,turns:2,
        events:[read(1,'not/a/real/file')]}};
      assert.throws(()=>importedReport({job,answers:[bogus]}),/不存在/,q.id);
      assert.throws(()=>importedReport({job,answers:[{...clean,limitReason:'calls',limitStep:null,limitRound:null}]}),/用满/,q.id);
      answers.push(clean);
      seen++;
    }
    const data=importedReport(importedReport({job,answers}));
    assert.equal(data.job.status,'completed');
    assert.equal(data.job.rows[0].metrics.harness.stats.runs.length,3);
    assert(data.answers.every(a=>a.score===0 && a.practicalScore===0 && a.failure==='输出上限'));
  }
  assert.equal(seen,252);
});
