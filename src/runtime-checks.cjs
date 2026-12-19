'use strict';
// This module is only loaded by the local scorer. No cases, source or
// expectations are installed in the DSH profile or accepted from a report.
const {Script}=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const {DatabaseSync}=require('node:sqlite');
const {isDeepStrictEqual}=require('node:util');
const {createHash}=require('node:crypto');
const {variantsFor,fingerprint,rulesFor}=require('./projects.cjs');
const projects=require('./project-cases.cjs');

// Each driver is fixed host code and uses only local data. JS stubs replace
// browser APIs so there is no host fetch, filesystem, window or module loader.
const scripts={
  25:['label({ttft_s:x})',[[0,'0 ms'],[0.0009,'1 ms'],[1.125,'1125 ms']]],
  27:['stacked()',[[758,true],[760,false],[1280,false]],
    "const window={matchMedia:s=>({matches:x<=Number(s.match(/(\\d+)px/)[1])})};"],
  30:['delay(x)',[[1,250],[3,1000],[5,3000],[12,3000]]],
  31:['cancel(x)',[['a-17',['/v3/jobs/a-17','DELETE']],['908',['/v3/jobs/908','DELETE']]],
    'const fetch=(url,o)=>[url,o.method];'],
  33:['inputBudget(...x)',[[[4096,384,64],3616],[[96,64,1],0],[[97,64,0],1]]],
  36:['x.sort(compare).map(r=>r.id)',[
    [[{id:5,score:90,latency:1},{id:8,score:91,latency:2},{id:1,score:91,latency:2},{id:9,score:91,latency:1}],[9,1,8,5]],
    [[],[]]]],
  49:['interval(x)',[[{pollMs:0},0],[{pollMs:2500},2500],[{pollMs:null},1000],[{},1000]]],
  55:['asMiB(x)',[[1048576,1],[524288,0.5],[8589934592,8192]]],
  57:['x.sort(compare).map(r=>r.ms)',[[[{ms:'101'},{ms:'9'},{ms:'11'},{ms:'0'}],['0','9','11','101']],[[],[]]]],
  58:['[save(x).timeoutMs,load({timeoutMs:x})]',[[0,[0,0]],[1.25,[1250,0.00125]],[3200,[3200000,3.2]]]],
  60:['cell(x)',[[0,'0'],[null,'—'],[1.5,'1.5'],[124,'124']]],
};
// Separate in-memory databases per problem. Rows, bindings and expected
// columns are private to this module. No statements from imported data.
const queries={
  26:["CREATE TABLE events(id,t); INSERT INTO events VALUES ('d',9),('z',12),('j',10),('a',10);",
    [[{lo:9,hi:10},[['d']]],[{lo:10,hi:12},[['a'],['j']]],[{lo:12,hi:12},[]]]],
  28:["CREATE TABLE readings(model,watts); INSERT INTO readings VALUES ('X',NULL),('Z',0),('Z',5),('Z',NULL);",
    [[null,[['X',0],['Z',2]]]],['model','sample_count']],
  36:["CREATE TABLE runs(id,score,latency); INSERT INTO runs VALUES (10,80,2),(7,81,7),(5,81,7),(9,81,4);",
    [[null,[[9,81,4],[5,81,7],[7,81,7],[10,80,2]]]]],
  50:["CREATE TABLE devices(id); CREATE TABLE runs(id,device_id,status); INSERT INTO devices VALUES (8),(3),(7); INSERT INTO runs VALUES (1,7,'error'),(2,3,'ok'),(3,7,'error'),(4,3,'ok'),(5,1,'ok');",
    [[null,[[3,2],[7,0],[8,0]]]],['id','ok_count']],
  57:["CREATE TABLE samples(label,ms TEXT); INSERT INTO samples VALUES ('Z','11'),('G','0'),('B','9'),('A','1000');",
    [[null,[['G','0'],['B','9'],['Z','11'],['A','1000']]]]],
};

function sqlCheck(sql,[ddl,cases,columns],result) {
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(ddl);
    db.exec('PRAGMA query_only=ON');
    const stmt=db.prepare(sql);
    for (const [params,expected] of cases) {
      const actual=params?stmt.all(params):stmt.all();
      result.cases++;
      if ((columns && !isDeepStrictEqual(Object.keys(actual[0]||{}),columns)) ||
          !isDeepStrictEqual(actual.map(Object.values),expected)) result.passed=false;
    }
  } finally {db.close()}
}

function jsCheck(code,[expression,cases,setup=''],result,config) {
  // Only pre-enumerated repository source is executed. The VM bounds
  // execution time, it is not a security boundary for arbitrary code.
  const source=code.replace(/^export /gm,'');
  const runner=new Script('"use strict";\nconst {config,inputs}=JSON.parse(payload);\n'+
    'JSON.stringify(inputs.map(x=>{'+setup+'\n'+source+'\nreturn ('+expression+')}),'+
    '(_,v)=>{if(v===undefined || (typeof v==="number" && !Number.isFinite(v))) throw Error("Non-JSON value");return v})');
  const payload=JSON.stringify({config,inputs:cases.map(c=>c[0])});
  const actual=JSON.parse(runner.runInNewContext({payload},{timeout:500,contextCodeGeneration:{strings:false,wasm:false}}));
  result.cases+=cases.length;
  if (!isDeepStrictEqual(actual,cases.map(c=>c[1]))) result.passed=false;
}

// Keep an independent, private list of runnable sources. Resolve the actual
// final file to its accepted spelling, including any alternative edit.
// Only repository bytes are executed, never reconstructed free-form input.
function makeValidator(tasks) {
  const catalog=new Map();
  for (const q of tasks.filter(t=>t.edits)) {
    const n=Number(q.id.slice(-2));
    if (!(scripts[n] || queries[n] || q.group==='project')) continue;
    const files=[],current=rulesFor(q),archived=rulesFor({...q,harnessV3:true});
    for (const path of new Set(q.edits.map(e=>e.path))) {
      if (!/\.(js|ts|sql)$/.test(path) && q.group!=='project') continue;
      files.push({path,variants:variantsFor(q,path),current:current[path],archived:archived[path]});
    }
    const cases=projects[q.id];
    if (q.group==='project' && !(cases?.length>=3)) throw Error('缺少项目隐藏用例 '+q.id);
    catalog.set(q.id,{n,files,cases});
  }
  return function validate(id,work,harnessV3=false) {
    const spec=catalog.get(id);
    if (!spec) return;
    const {n,files,cases}=spec;
    const result={engines:[],cases:0,passed:true};
    try {
      let config,code='';
      for (const {path,variants,current,archived} of files) {
        const rule=harnessV3?archived:current;
        const submitted=work.get(path);
        const digest=fingerprint(submitted,createHash,path,rule.legacy,rule.spacing);
        const text=variants[rule.accepted.indexOf(digest)];
        if (!text) throw Error('unapproved source');
        if (path.endsWith('.sql')) {
          result.engines.push('SQLite');
          sqlCheck(text,queries[n],result);
        } else if (path.endsWith('.json')) config=JSON.parse(text);
        else {
          const ts=path.endsWith('.ts');
          if (ts) result.engines.push('TS');
          const trusted=ts?stripTypeScriptTypes(text):text;
          if (!harnessV3) {
            // A matching normalized fingerprint is not a syntax check. Parse
            // the actual approved module body separately, never run it.
            const body=submitted===text?trusted:ts?stripTypeScriptTypes(submitted):submitted;
            new Script('"use strict";\n'+body.replace(/^export[ \t]+/gm,''),{filename:path});
          }
          code+=trusted+'\n';
        }
      }
      if (code) {
        result.engines.push('V8');
        const plan=cases ? ['solve(config,x)',cases.map(c=>[c.input,c.expected])] : scripts[n];
        jsCheck(code,plan,result,config);
      }
      if (!result.cases) result.passed=false;
    } catch {
      result.passed=false;
      result.error='编译或执行失败';
    }
    return result;
  };
}
module.exports={makeValidator};
