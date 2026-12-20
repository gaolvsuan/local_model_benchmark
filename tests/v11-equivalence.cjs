'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const {createHash}=require('node:crypto');
const {bank,bankFor,options,select,version,evaluateAnswer,sha}=require('../src/suite.cjs');
const {variantsFor,rulesFor,resolverSource,operations}=require('../src/projects.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');
const {makeValidator}=require('../src/runtime-checks.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {describe}=require('../src/drivers.cjs');
const {supported}=require('../src/dsh.cjs');
const archived=bankFor('harness-v10').harness;
const live=runInNewContext(resolverSource+'\n('+operations.toString()+')');
const validate=makeValidator(bank.harness);

// All candidates are new test literals. Never run generated programs or
// allow a report to select the validator, catalog entry or expected result.
const examples=[
  [25,'api/metrics.py','"ttft_s"',
    ['"ttft\\x5fs"',"'ttft' '_s'",'u"ttft\\U0000005F\\163"'],
    ['"ttft\\\\x5fs"','"ttft\\x5gs"','r"ttft\\x5fs"','b"ttft_s"','"ttft"+"_"+"s"','"ttft\\u005ft"']],
  [25,'web/latency.ts','row.ttft_s * 1000',
    ['(row["ttft_\\x73"]) * 1e+03','row.ttft_\\u{73} * 1_000','row["ttft_\\u0073"] * 10 ** 3'],
    ['row.ttft_\\x73 * 1000','row["ttft_\\\\x73"] * 1000','row.ttft_\\u{73} * 1001',
      'row.ttft_\\u{110073} * 1000','row["ttft_\\163"] * 1000','row["ttft_\\x73"] / 0.001']],
  [28,'reports/daily.sql','COUNT(watts)',[
    'COUNT(CASE WHEN readings.watts IS NOT NULL THEN 1 END)',
    'COUNT(CASE WHEN WATTS IS NULL THEN NULL ELSE "watts" END)',
    'COUNT(CASE WHEN NOT (watts IS NOT NULL) THEN NULL ELSE 0 END)',
    'COUNT(CASE WHEN NOT (watts IS NULL) THEN 1 END)',
    'COUNT(CASE WHEN NOT NOT (watts IS NOT NULL) THEN watts END)',
    'COUNT(ALL [Readings].Watts)','COUNT(ALL (watts))',
    'COUNT(case when ([Watts] is not null) then 0 else NULL end)',
    'COUNT(CASE WHEN ((watts)) IS NULL THEN (watts) ELSE (1) END)'],[
    'COUNT((ALL watts))','COUNT((ALL CASE WHEN watts IS NOT NULL THEN 1 END))',
    'COUNT(CASE WHEN watts IS NOT NULL THEN 1 ELSE 0 END)',
    'COUNT(CASE WHEN watts IS NULL THEN 1 END)',
    'COUNT(CASE WHEN NOT (watts IS NOT NULL) THEN 0 ELSE NULL END)',
    'COUNT(CASE WHEN NOT (watts IS NULL OR watts = 0) THEN 1 END)',
    'COUNT(CASE WHEN watts THEN 1 END)',
    'COUNT(CASE WHEN watts > 0 THEN 1 END)',
    'COUNT(CASE WHEN watts IS NOT NULL THEN NULL END)',
    'COUNT(CASE WHEN watts IS NOT NULL THEN model END)',
    'COUNT(CASE WHEN model IS NOT NULL THEN watts END)',
    'COUNT(CASE WHEN watts IS NOT NULL THEN 1 ELSE model END)',
    'COUNT(CASE WHEN watts IS NOT NULL THEN 1 END,0)',
    'COUNT(CASE WHEN "readings.watts" IS NOT NULL THEN 1 END)',
    'COUNT(watts IS NOT NULL)','COUNT(ALL DISTINCT watts)','COUNT(ALL *)']],
  [28,'reports/map.py','"sample_count"',
    ['"sample_" "count"',"'sample' u'_count'",'("sample_\\x63ount")'],
    ['"sample_" "Count"','"sample_" b"count"','"sample_""count" "X"','"sample" + "count"']],
  [34,'emit/publish.go','"jobs.v2.done"',
    ['"jobs.v\\062.done"','"jobs.v\\x32.\\u0064one"'],
    ['"jobs.v\\62.done"','"jobs.v\\062.Done"','"jobs.v\\462.done"','"jobs.v\\u{32}.done"',
      '\x60jobs.v\\062.done\x60','"jobs.v\\\\062.done"']],
  [34,'dash/subscription.json','"jobs.v2.done"',
    ['"jobs.v2.\\u0064one"','"jobs.v\\u0032.done"'],
    ['"jobs.v2.\\u0044one"','"jobs.v\\x32.done"','"jobs.v\\062.done"','"jobs.v\\u{32}.done"',
      '"jobs.v2.done","topic":"jobs.v2.preview"','"jobs.v2.\\\\u0064one"']],
  [36,'rank/top.sql','latency ASC, id ASC',
    ['runs.Latency ASC, RUNS.Id ASC','[LATENCY] ASC, "runs"."Id" ASC'],
    ['runs.Latency DESC, RUNS.Id ASC','runs.id ASC, runs.latency ASC','other.latency ASC, id ASC',
      '"runs.latency" ASC, id ASC','runs.Latency ASC, RUNS.Id DESC']],
  [36,'rank/cache.js','a.latency - b.latency',
    ['a.lat\\u0065ncy - b["latency"]','a["la\\x74ency"] - b.lat\\u{65}ncy'],
    ['a.lat\\x65ncy - b.latency','a.lat\\u0065ncy - a.latency','a.latency - b["late\\u006ecY"]',
      'a.latency-b.latency','a.latency - (b.latency)']],
  [52,'cache/key.py',"row['ctx']",
    ["row[u'ctx']","row[('c' 'tx')]","row['c\\x74x']"],
    ["row[b'ctx']","row['CTX']","row['ct' 'X']",'row["ctx"]',"row[('ctx',)]"]],
  [52,'cache/purge.py',"del cache[item['model'], item['quant'], item['ctx']]",
    ["del cache[item['model'], item['quant'], item[('ctx')]]","del cache[(item['model'], item['quant'], item[u'ctx'])]"],
    ["del cache[item['model'], item['ctx'], item['quant']]","del cache[item['model'], item['quant'], row['ctx']]"]],
  [31,'ui/cancel.js',"'DELETE'",
    ["'\\x44ELETE'","'D\\u0045LETE'"],
    ["'\\x64ELETE'","'\\x44ELETE '","'\\104ELETE'","'DE'+'LETE'"]],
  [32,'web/zh.json','"warm"',['"war\\u006d"'],['"warn"','"war\\x6d"','"war\\\\u006d"','"war\\u006e"']],
  [32,'web/alerts.css','.critical',
    ['.\\000063ritical','.\\63 ritical','.crit\\69 cal'],
    ['.\\000043ritical','.\\000063 rit ical','.\\63  ritical','.crit\\69cal','.critical.other']],
  [33,'service/limits.py',' - 32)', [' - 0x_20)',' - 0b10_0000)'],[' - 0x21)',' - 32.0)',' - (32))']],
  [33,'web/limits.ts',' - 32)', [' - 0b10_0000)',' - 0o40)'],[' - 0x_20)',' - 032)',' - 0x2O)']],
  [35,'export.py',"delimiter=';'",
    ["delimiter='\\073'","delimiter='\\x3b'"],
    ["delimiter='\\0730'","delimiter='\\072'","delimiter='；'",'delimiter=";"']],
  [35,'load.py',"'utf-8-sig'",
    ["'utf-8-\\x73ig'","'utf-8-' 'sig'"],["'utf-8-\\x73Ig'","'utf-8'","'utf-8-s1g'"]],
  [51,'web/toolbar.html','GpuMeter',
    ['Gpu&#x4d;eter','Gpu&#77;eter'],
    ['Gpu&#109;eter','Gpu&amp;#77;eter','Gpu&#x4Deter','Gpu&#x10004D;eter','Gpu%4Deter']],
  [51,'build/precache.json','GpuMeter',['G\\u0070uMeter'],['G\\x70uMeter','G\\u0070umeter','G\\\\u0070uMeter']],
  [52,'cache/key.py',"row['ctx']",
    ["row['\\N{LATIN SMALL LETTER C}tx']"],
    ["row['\\N{LATIN CAPITAL LETTER C}tx']","row['\\N{SMALL LETTER C}tx']","row['\\N{LATIN SMALL LETTER K}tx']"]],
  [54,'archive/names.py','{n:03d}',
    ['{n:0={0o3}d}','{n:0{0b11}d}'],
    ['{n:0={0o4}d}','{n:0{3.0}d}','{n:0{n}d}','{n:0={03}d}','{n:0={3!r}d}']],
  [61,'src/offload.js','Math.floor',
    ['Math.fl\\u{06f}or','Math.tr\\u0075nc'],
    ['Math.fl\\x6for','Math.r\\u006fund','Math.ce\\u0069l','Math.floor.call']],
  [63,'src/window.js','Math.min(input.ramLimit',
    ['Math.m\\u0069n(input.ramLimit'],['Math.m\\u0061x(input.ramLimit','Math.m\\x69n(input.ramLimit']],
  [70,'config/latency.json','"percent"',['"\\u0070ercent"'],
    ['"\\u0050ercent"','"\\x70ercent"','"percent":80,"\\u0070ercent"']],
  [67,'config/snippets.json','"ops"', ['"op\\u0073"','"\\u006fps"'],
    ['"OP\\u0053"','"op\\\\u0073"','"op\\x73"','"op\\u0073","ops"','"op\\u0073 "']],
  [66,'src/retries.js','** (input.attempt - 1)',
    ['** (input.attempt - 1.e0)','** (input["attempt"] - .1E+1)','** (input.attempt - 0.10e+01)'],
    ['** (input.attempt - 1.e1)','** (input.attempt - 1.00000000000000001)','** (input.attempt - 1.e_0)',
      '** (input.attempt - 1.e0 || 1)','** (input.attempt-1.e0)','** (input.attempt - 1e-1000)']],
];

function probe(n,path,fragment) {
  const q=bank.harness[n-1],rules=rulesFor(q);
  const old=rulesFor(archived[n-1]);
  const files=new Map(Object.keys(rules).map(p=>[p,variantsFor(q,p)[0]]));
  const source=files.get(path);
  assert.ok(source.includes(fragment),path);
  const local=operations(files,rules,createHash),prior=operations(files,old,createHash);
  const dsh=live(files,JSON.parse(JSON.stringify(rules)),createHash);
  return (change,expected)=>{
    const candidate=source.replace(fragment,()=>change);
    files.set(path,candidate);
    assert.equal(prior.run_checks().passed,false,'v10 '+change);
    assert.equal(local.run_checks().passed,expected,path+' '+change);
    assert.equal(dsh.run_checks().passed,expected,'DSH '+change);
    if (/\.(js|ts|sql)$/.test(path)) assert.equal(validate(q.id,files)?.passed,expected,'runtime '+change);
    files.set(path,candidate.trimEnd());
    assert.equal(local.run_checks().passed,false,path+' newline');
  };
}

test('v11 local and serialized checks distinguish equivalent edits from lookalikes',t=>{
  let accepted=0,rejected=0;
  for (const [n,path,fragment,good,bad] of examples) {
    const check=probe(n,path,fragment);
    for (const text of good) {check(text,true);accepted++;}
    for (const text of bad) {check(text,false);rejected++;}
  }
  t.diagnostic(accepted+' new forms and '+rejected+' invalid or out-of-scope edits');
});

test('v11 keeps explicit integer-only substitutions and frozen v10 rules',()=>{
  for (const [n,path,token,value] of [
    [30,'ui/retry.ts','3000','3.e3'],[55,'web/units.js','1048576','1.048576e6'],
    [58,'preferences/save.js','1000','1.e3'],[70,'src/latency.js',' - 1]',' - 1.e0]']
  ]) probe(n,path,token)(value,false);
  assert.equal(sha(archived.map(rulesFor)),'10e0dc9833c0973baaa9fd6c37f5cb5a3b742e7a41f12c8ceccc96fa6742f800');
});

test('v11 matches compact configuration numbers only when exactly equal',t=>{
  let good=0,bad=0;
  for (const q of bank.harness.slice(60)) {
    const path=q.edits[0].path,approved=variantsFor(q,path)[0];
    const check=probe(Number(q.id.slice(-2)),path,approved);
    for (const match of approved.matchAll(/"(?:\\.|[^"\\])*"|\d+/g)) {
      const token=match[0];
      if (token.startsWith('"')) continue;
      const change=s=>approved.slice(0,match.index)+s+approved.slice(match.index+token.length);
      for (const s of [token+'.0',token+'e+00',token==='0'?'-0':token+'0E-1']) {
        check(change(s),true);good++;
      }
      for (const s of [token+'.0000000000000000001',token+'e400x',token+'e5','"'+token+'"',
        token+' ',token+'_0','0'+token,'false',token+'e-400','1e99999999999999999']) {
        if (token==='0' && (s==='0e5' || s==='0e-400')) continue;
        check(change(s),false);bad++;
      }
    }
    const [field,value]=Object.entries(JSON.parse(approved))[0];
    for (const s of [approved.replace('{','{'+JSON.stringify(field)+':'+JSON.stringify(value)+','),
      approved.replace('{','{ '),approved.replace('}','\t}'),approved.slice(0,-1),
      approved.replace(field,field.toUpperCase())]) {
      check(s,false);bad++;
    }
  }
  t.diagnostic(good+' equivalent numeric tokens, '+bad+' errors');
});

test('v11 runtime and import agree across trials and retain the old v10 decision',()=>{
  const model=describe({name:'test',engine:'offline'});
  const cfg=options({mode:'harness',profile:'4070-laptop',groups:['code','project'],repeats:3});
  const oldVersion='harness-10-224f363e53';
  const make=suiteVersion=>{
    const job=create({...cfg,suiteVersion},{gpu:'RTX 4070 Laptop GPU',hardware:{}},[model]);
    Object.assign(job,{dshVersion:supported,status:'completed'});
    const answers=select(job).map(q=>{
      const a={model:model.id,question:q.id,status:'ok',...simulated(q)};
      const id=q.baseId||q.id;
      const files=new Map(Object.entries(q.files)),op=operations(files,rulesFor(q),createHash);
      for (const e of a.harness.events) {
        if (e.tool==='edit_file') {
          if (id==='harness-28') e.after=e.after.replace('COUNT(watts)','COUNT(CASE WHEN [watts] IS NULL THEN NULL ELSE 0 END)');
          if (id==='harness-66') e.after=e.after.replace('"base":300','"base":30e1').replace('attempt - 1)','attempt - 1.0e0)');
          op.edit_file(e);
        }
        if (e.tool==='run_checks') Object.assign(e,op.run_checks());
      }
      evaluateAnswer(q,a,version);
      const refused=suiteVersion===oldVersion && ['harness-28','harness-66'].includes(id);
      assert.equal(a.score,refused?0:100,id);
      assert.equal(a.practicalScore,refused?(id==='harness-28'?55:60):100,id);
      return a;
    });
    const r=importedReport(importedReport({job,answers}));
    assert.equal(r.job.suiteVersion,suiteVersion);
    assert.equal(r.job.total,72);
    assert.equal(r.job.status,'completed');
    assert.deepEqual(r.answers.map(a=>[a.question,a.score,a.practicalScore,a.failure]),
      answers.map(a=>[a.question,a.score,a.practicalScore,a.failure]));
    return r;
  };
  const current=make(cfg.suiteVersion),prior=make(oldVersion);
  for (const [from,to] of [[current,prior],[prior,current]]) {
    assert.throws(()=>importedReport({job:to.job,answers:from.answers}),/复检记录/);
  }
});

// These SQL fragments are hand-authored constants above, not submissions.
// Check the actual SQLite grammar as well as the resolver and trusted driver.
test('SQLite confirms empty groups, repeated readings and the position of ALL',t=>{
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE readings(model,watts); INSERT INTO readings VALUES ('a',NULL),('b',0),('b',0),('b',11),('b',NULL); PRAGMA query_only=ON");
  const sql=expr=>'SELECT model, '+expr+' AS sample_count FROM readings GROUP BY model ORDER BY model';
  const good=examples.find(([n,p])=>n===28 && p.endsWith('.sql'))[3];
  for (const expr of good) {
    const rows=db.prepare(sql(expr)).all().map(r=>[r.model,r.sample_count]);
    assert.deepEqual(rows,[['a',0],['b',3]],expr);
  }
  for (const expr of ['COUNT((ALL watts))','COUNT((ALL CASE WHEN watts IS NOT NULL THEN 1 END))'])
    assert.throws(()=>db.prepare(sql(expr)),/syntax error/i);
});
