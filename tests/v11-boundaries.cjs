'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {bank,options,version,evaluateAnswer}=require('../src/suite.cjs');
const {rulesFor,operations,variantsFor}=require('../src/projects.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {describe}=require('../src/drivers.cjs');
const {supported}=require('../src/dsh.cjs');

// Independent, hand-written projections of just the affected operation.
// Each error agrees on the public input(s), then fails on the final input.
// Neither candidate text nor a report is ever passed to an interpreter.
const traps=[
  [25,'web/latency.ts','Math.round','Math.floor',
    x=>Math.round(1000*x),x=>Math.floor(1000*x),[1.375],0.0019],
  [28,'reports/daily.sql','COUNT(watts)','COUNT(DISTINCT watts)',
    xs=>xs.filter(x=>x!==null).length,xs=>new Set(xs.filter(x=>x!==null)).size,
    [[0,null,77],[null]],[0,0,null]],
  [30,'ui/retry.ts','250 * 2 ** (n - 1)','250 << (n - 1)',
    n=>Math.min(3000,250*2**(n-1)),n=>Math.min(3000,250<<(n-1)),[1,2,4,5,10],33],
  [36,'rank/cache.js','a.id - b.id','String(a.id).localeCompare(String(b.id))',
    ([a,b])=>Math.sign(a-b),([a,b])=>Math.sign(String(a).localeCompare(String(b))),[[21,12]],[2,11]],
  [49,'settings/interval.js','opts.pollMs ?? 1000','Math.min(1000, opts.pollMs ?? 1000)',
    x=>x??1000,x=>Math.min(1000,x??1000),[0,undefined,350,null],3000],
  [52,'cache/key.py',"row['ctx']","row['ctx'][:4]",
    s=>s,s=>s.slice(0,4),['4096','8192'],'16384'],
  [53,'index/pages.py','total + size - 1','total + 63',
    ([n,s])=>Math.ceil(n/s),([n,s])=>Math.floor((n+63)/s),[0,1,64,65,171].map(n=>[n,64]),[1,128]],
  [54,'archive/names.py','{n:03d}','{n % 1000:03d}',
    n=>String(n).padStart(3,'0'),n=>String(n%1000).padStart(3,'0'),[3,14,107],1001],
  [55,'web/units.js','bytes / 1048576','Math.floor(bytes / 1048576)',
    n=>n/1048576,n=>Math.floor(n/1048576),[524288*12288],524288],
  [57,'trace/series.js','Number(a.ms) - Number(b.ms)','a.ms.length - b.ms.length || a.ms.localeCompare(b.ms)',
    xs=>[...xs].sort((a,b)=>Number(a)-Number(b)),
    xs=>[...xs].sort((a,b)=>a.length-b.length||a.localeCompare(b)),[['10','2','120','33']],['10','002']],
  [58,'preferences/load.js','record.timeoutMs / 1000','Math.round(record.timeoutMs / 1000)',
    n=>n/1000,n=>Math.round(n/1000),[45000],12500],
  [60,'monitor/cells.js','String(w)','String(Math.round(w))',
    w=>w===null?'—':String(w),w=>w===null?'—':String(Math.round(w)),[0,null,90],0.125],
  [61,'src/offload.js','Math.floor','Math.round',
    n=>Math.min(48,Math.floor(14040/n)),n=>Math.min(48,Math.round(14040/n)),[317],315],
  [62,'src/decode.js',"sum('n') * 1000 / sum('ms')","Math.round(sum('n') * 1000 / sum('ms'))",
    ([n,t])=>n*1000/t,([n,t])=>Math.round(n*1000/t),[[375,5000]],[150,4000]],
  [63,'src/window.js','Math.min(input.ramLimit, input.vramLimit)','input.ramLimit',
    ([r,v])=>Math.min(r,v),([r])=>r,[[1024000,1179648]],[1048576,524288]],
  [64,'src/dispatch.js','p >= config.floor','p > config.floor',
    p=>p>=90,p=>p>90,[94,100,89],90],
  [65,'src/energy.js','t - s <= config.maxGap','t - s < config.maxGap',
    t=>t<=3,t=>t<3,[1,2,4],3],
  [66,'src/retries.js','2 ** (input.attempt - 1)','input.attempt',
    i=>Math.min(1500,300*2**(i-1)),i=>Math.min(1500,300*i),[2],3],
  [67,'src/snippets.js','[...new Set(ids)]','[...new Set(ids)].sort()',
    xs=>[...new Set(xs)].slice(0,2),xs=>[...new Set(xs)].sort().slice(0,2),
    [['Y','Y','Z']],['Z','Y']],
  [68,'src/evict.js','free >= config.reserve','free === config.reserve',
    n=>n>=450,n=>n===450,[150,350,450],451],
  [69,'src/history.js','input.turns[i] > left','left === 0',
    ([n,s])=>n>s,([,s])=>s===0,[[1800,4000],[1000,2200],[1200,1200],[1,0]],[8,7]],
  [70,'src/latency.js','Math.ceil(xs.length * config.percent / 100) - 1','Math.floor(xs.length * config.percent / 100)',
    n=>Math.ceil(n*0.9)-1,n=>Math.floor(n*0.9),[6],10],
  [71,'src/journal.js','!delta.has(last + 1)','!delta.get(last + 1)',
    n=>n===undefined,n=>!n,[15,-8,6],0],
  [72,'src/promote.js','b[3] / b[2] - a[3] / a[2]','Math.round(10 * b[3] / b[2]) - Math.round(10 * a[3] / a[2])',
    ([a,b])=>Math.sign(b-a),([a,b])=>Math.sign(Math.round(10*b)-Math.round(10*a)),[[49/98,52/80]],[0.51,0.52]],
];

// Construct a separate, otherwise complete trace. Resolve in the virtual
// filesystem first, then verify file and acceptance credit independently.
test('sample-fitting errors fail at least one boundary and cannot earn code or check credit',t=>{
  const model=describe({name:'offline',engine:'fixture'});
  const cfg=options({profile:'4070-laptop',mode:'harness',groups:['code','repair','project'],repeats:1});
  const job=create(cfg,{gpu:'RTX 4070 Laptop GPU',hardware:{}},[model]);
  Object.assign(job,{dshVersion:supported,status:'incomplete'});
  const answers=[];
  let runtime=0;
  for (const [n,path,before,after,oracle,bug,samples,boundary] of traps) {
    const q=bank.harness[n-1],label=q.id+' '+path;
    for (const s of samples) assert.deepEqual(bug(s),oracle(s),label+' public');
    assert.notDeepEqual(bug(boundary),oracle(boundary),label+' boundary');
    const a={model:model.id,question:q.id,status:'ok',...simulated(q)};
    const files=new Map(Object.entries(q.files)),op=operations(files,rulesFor(q),createHash);
    const edits=a.harness.events.filter(e=>e.tool==='edit_file' && e.path===path);
    assert.ok(edits.length,label);
    const valid=variantsFor(q,path)[0],mutant=valid.replace(before,()=>after);
    assert.notEqual(mutant,valid,label);
    for (const e of a.harness.events) {
      if (e===edits.at(-1)) Object.assign(e,{before:files.get(path),after:mutant});
      if (e.tool==='edit_file') op.edit_file(e);
      if (e.tool==='run_checks') Object.assign(e,op.run_checks());
    }
    evaluateAnswer(q,a,version);
    const stage=name=>a.stages.find(s=>s.label===name);
    assert.equal(a.score,0,label);
    assert.equal(stage('复检与验收').score,0,label);
    const patch=stage('文件修改'),count=Object.keys(rulesFor(q)).length;
    assert.equal(patch.score,Math.round(patch.max*(count-1)/count),label);
    if (a.harness.events.at(-1).passed) {
      runtime++;
      assert.equal(a.harness.runtime?.passed,false,label);
      assert.equal(a.failure,'运行验收',label);
    } else assert.equal(a.failure,'代码修改',label);
    answers.push(a);
  }
  // Bogus pass flags in a saved report cannot undo either kind of rejection.
  const forged=structuredClone(answers);
  for (const a of forged) {
    a.score=a.practicalScore=100;
    a.harness.runtime={passed:true,cases:987,engines:['bogus']};
  }
  const checked=importedReport({job,answers:forged});
  assert.equal(checked.answers.length,answers.length);
  for (const a of answers) {
    const back=checked.answers.find(r=>r.question===a.question);
    assert.deepEqual([back.score,back.practicalScore,back.stages],[0,a.practicalScore,a.stages]);
    assert.notEqual(back.harness.runtime?.passed,true);
  }
  t.diagnostic(traps.length+' traps, '+(traps.length-runtime)+' static rejections, '+runtime+' hidden rejections');
});

test('control v4 rejects shifted traces, missing samples and unit errors across all twelve tasks',t=>{
  const tasks=[...require('../src/control-classic.cjs'),...require('../src/control-advanced.cjs')];
  let rejected=0;
  for (const [i,q] of bank.control.entries()) {
    const values=tasks[i].rounds.map(r=>r.expected);
    const [field,series]=Object.entries(values[2]).find(([,a])=>
      Array.isArray(a) && a.length>=3 && Math.max(...a)-Math.min(...a)>.01);
    const events=q.turns.map((turn,i)=>({round:i+1,step:2*i+1,tool:'read_file',
      path:turn.requiredReads[0],ok:true}));
    for (const trace of [series,[...series.slice(1),series[0]],series.slice(1),
      series.map(v=>v*1000),series.map(v=>[v])]) {
      const responses=[values[0],values[1],{...values[2],[field]:trace}].map(o=>JSON.stringify(o));
      const a={output:responses[2],status:'ok',finishReason:'stop',harness:{responses,events,turns:6}};
      evaluateAnswer(q,a,version);
      assert.equal(a.score,trace===series?100:0,q.id);
      assert.deepEqual(a.stages.slice(0,3).map(s=>s.score),[10,25,25]);
      if (trace!==series) {
        assert.equal(a.failure,'数值仿真');
        assert.ok(a.stages[3].score<40);
        rejected++;
      }
    }
  }
  t.diagnostic(rejected+' flawed simulations rejected, earlier stages preserved');
});
