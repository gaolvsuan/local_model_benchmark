'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {bank,options,select,version,evaluateAnswer}=require('../src/suite.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {variantsFor}=require('../src/projects.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');
const {supported}=require('../src/dsh.cjs');
const {describe}=require('../src/drivers.cjs');
const {makeValidator}=require('../src/runtime-checks.cjs');
const groups=['base','dialogue','code','tools','repair'];
const v2='harness-2-f21a6e3abc';
const cfg={profile:'4070-laptop',mode:'harness',repeats:1};
const model=describe({name:'dry-run',engine:'mock'});
function report(config) {
  const job=create(config,{gpu:'RTX 4070 Laptop GPU',hardware:{}},[model]);
  Object.assign(job,{dshVersion:supported,status:'completed'});
  return {job,answers:select(job).map(q=>({model:model.id,question:q.id,status:'ok',...simulated(q)}))};
}

test('v2 按原指纹复核，60 题或任意原分组仍可导入，不能向新任务注入旧规则',()=>{
  const saved={...cfg,groups,suiteVersion:v2};
  const legacy=options(saved,true);
  assert.equal(legacy.suiteVersion,v2);
  assert.equal(select(legacy).length,60);
  assert.match(options(saved).suiteVersion,/^harness-11-/);
  assert.throws(()=>options({...saved,groups:['project']},true));
  for(const chosen of [groups,['code']]){
    const data=report({...legacy,groups:chosen});
    const broken=data.answers.find(a=>a.question==='harness-26');
    broken.harness.events.find(e=>e.path==='archive/export.sql'&&e.tool==='edit_file').after='t < : hi';
    const old=importedReport(data);
    assert.equal(old.job.rows[0].score,100);
    assert.equal(old.job.rows[0].metrics.harness.runtime,undefined);
    assert.equal(importedReport(old).job.total,chosen.length*12);
    data.job.suiteVersion=options(cfg).suiteVersion;
    // A v4 base trace also has model-step numbers, absent in v2.
    for (const a of data.answers) if (+a.question.slice(-2)<=12)
      a.harness.events.forEach((e,i)=>Object.assign(e,{round:1,step:i+1}));
    assert.throws(()=>importedReport(data),/复检记录/);
    data.job.suiteVersion='harness-6-c0a555fda3';
    const current=importedReport(data);
    assert.equal(current.answers.find(a=>a.question==='harness-26').score,0);
    assert.ok(current.job.rows[0].score<100);
  }
});

test('项目交卷后以隐藏输入区分语法正确的错误实现和等价实现',()=>{
  let wrong=0,equivalent=0;
  for (const q of bank.harness.filter(q=>q.group==='project')){
    const path=q.edits[1].path;
    for (const text of variantsFor(q,path).slice(1)) {
      const a={status:'ok',...simulated(q)};
      const e=a.harness.events.at(-2);
      e.before=q.files[path];
      e.after=text;
      assert.equal(a.harness.events.at(-1).passed,true);
      evaluateAnswer(q,a,version);
      const good=(q.id==='harness-61'&&text.includes('Math.trunc'))||
        (q.id==='harness-71'&&/i !==? config\.limit/.test(text))||
        (q.id==='harness-65'&&/(?:a !== null|null !== a) && (?:b !== null|null !== b)/.test(text));
      assert.equal(a.harness.runtime?.passed,good,q.id);
      assert.ok(a.harness.runtime.cases>=4);
      assert.equal(a.score,good?100:0);
      assert.equal(a.stages.find(s=>s.label==='文件修改').score,good?20:10,q.id);
      assert.equal(a.practicalScore,good?100:70,q.id);
      if(good)equivalent++;
      else {
        wrong++;
        assert.match(a.scoreNote,/隐藏运行用例/);
        assert.equal(a.failure,'运行验收');
        const archived=structuredClone(a);
        evaluateAnswer({...q,harnessV9:true},archived,version);
        assert.equal(archived.failure,'代码修改');
        assert.equal(archived.practicalScore,a.practicalScore);
      }
    }
  }
  assert.equal(wrong,14);
  assert.equal(equivalent,6);
});

test('第 61 题表面结果相同，隐藏输入可拦截四舍五入，导入也会重算',()=>{
  const data=report(options({...cfg,groups:['project']}));
  const a=data.answers[0];
  a.harness.events.at(-2).after='Math.round';
  a.harness.runtime={passed:true,cases:9999,engines:['forged']};
  a.score=100;
  const checked=importedReport(data);
  assert.equal(checked.answers[0].score,0);
  assert.deepEqual(checked.answers[0].harness.runtime,{passed:false,cases:5,engines:['V8']});
  assert.deepEqual(checked.job.rows[0].metrics.harness.runtime,{checked:12,passed:11,cases:54});
  assert.equal(checked.job.rows[0].score,91.67);
});

test('不会执行未知补丁，伪造的验收结果也不保留',()=>{
  const q=bank.harness[60],a={status:'ok',...simulated(q)};
  const unknown='return "THIS_IS_NOT_IN_THE_CATALOG";';
  a.harness.events.at(-2).after=unknown;
  a.harness.runtime={passed:true};
  evaluateAnswer(q,a,version);
  assert.equal(a.score,0);
  assert.equal(a.harness.runtime,undefined);
  const files=new Map(Object.entries(q.files));
  for(const e of q.edits) files.set(e.path,files.get(e.path).replace(e.before,()=>e.after));
  files.set(q.edits[1].path,unknown);
  const result=makeValidator([q])(q.id,files);
  assert.equal(result.passed,false);
  assert.equal(result.cases,0);
  assert.deepEqual(result.engines,[]);
});

test('实际编译 JavaScript 和 TypeScript，SQLite 查询及跨端程序均需通过',()=>{
  const engines=new Map();
  for (const q of bank.harness.slice(0,60).filter(q=>q.edits)) {
    const a={...simulated(q),status:'ok'};
    evaluateAnswer(q,a,version);
    if(!a.harness.runtime)continue;
    const r=a.harness.runtime;
    assert.equal(r.passed,true,q.id);
    assert.ok(r.cases>=1);
    engines.set(q.id,r.engines);
  }
  assert.equal(engines.size,14);
  assert.deepEqual(engines.get('harness-25'),['TS','V8']);
  assert.deepEqual(engines.get('harness-26'),['SQLite']);
  assert.deepEqual(engines.get('harness-36'),['SQLite','V8']);
  assert.deepEqual(engines.get('harness-57'),['SQLite','V8']);
});

test('运行验收会拒绝旧 SQL、旧逻辑、无法编译的脚本和非 JSON 结果',()=>{
  for (const [n,after] of [[26,null],[30,null],[49,null],[49,'('],[49,'undefined'],[49,'NaN'],[49,'Infinity']]){
    const q=structuredClone(bank.harness[n-1]);
    const files=new Map(Object.entries(q.files));
    for(const e of q.edits){
      e.after=after??e.before;
      files.set(e.path,files.get(e.path).replace(e.before,()=>e.after));
    }
    const result=makeValidator([q])(q.id,files);
    assert.equal(result.passed,false,n+' '+after);
  }
});
