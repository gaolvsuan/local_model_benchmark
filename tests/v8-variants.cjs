'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {rulesFor,operations,variantsFor}=require('../src/projects.cjs');
const {makeValidator}=require('../src/runtime-checks.cjs');

// Replace only the indicated public fragments. The last entry in each
// tuple, when present, must still fail even if all other edits are correct.
const examples={
  25:[
    ['api/metrics.py','"ttft_ms": elapsed_ms','"ttft_s": elapsed_ms / 1000.00','"ttft_s": elapsed_ms / 1000.01'],
    ['web/latency.ts','row.ttft_ms',"row['ttft_s'] * 1_000.00","row['ttft_ms'] * 1_000.00"],
  ],
  28:[
    ['reports/daily.sql','COUNT(*) AS total','COUNT("readings".watts) AS "sample_count"',
      'COUNT("readings".model) AS "sample_count"'],
    ['reports/map.py','row["total"]',"row['sample_count']","row['sample_Count']"],
  ],
  36:[
    ['rank/top.sql','latency DESC','latency ASC, id ASC'],
    ['rank/cache.js','a.id - b.id','a["latency"] - b["latency"] || a.id - b.id',
      'b["latency"] - a["latency"] || a.id - b.id'],
  ],
  50:[
    ['db/report.sql',"d.id = r.device_id\nWHERE r.status = 'ok'","r.status = 'ok' AND d.id = r.device_id",
      "r.status = 'ok' OR d.id = r.device_id"],
  ],
  54:[['archive/names.py','round.json','round-{n:=03d}.json','round-{n:=04d}.json']],
  55:[
    ['memory/estimate.cpp','count * size','static_cast< std::uint64_t >(count) * size',
      'static_cast< std::uint64_t >(count * size)'],
    ['web/units.js','1000000','1048576','1_048_576'],
  ],
  57:[
    ['trace/export.sql','ORDER BY ms','ORDER BY CAST(samples.ms AS INTEGER)','ORDER BY CAST(samples.ms AS TEXT)'],
    ['trace/series.js','a.ms.localeCompare(b.ms)',"Number(a['ms']) - Number(b['ms'])","Number(a['ms']) - Number(a['ms'])"],
  ],
  58:[
    ['preferences/save.js',': seconds',': seconds * 1_000',': seconds * 1__000'],
    ['preferences/load.js','record.timeoutMs','record["timeoutMs"] / 1_000','record["timeoutMs"] / 1_00'],
  ],
  60:[
    ['monitor/avg.py','if w]','if not (w is None)]','if not (w is not None)]'],
    ['monitor/cells.js','w ?',"null !== w ?","null != w ?"],
  ],
  65:[
    ['config/energy.json','"maxGap":2,"drop":[],"trace":false','"maxGap":3,"drop":[],"trace":true'],
    ['src/energy.js','a && b','null !== a && null !== b','null != a && null != b'],
  ],
  71:[
    ['config/journal.json','"limit":4,"stop":11','"limit":3,"stop":null'],
    ['src/journal.js','i <= config.limit','i != config.limit','i == config.limit'],
  ],
};

for (const [number,changes] of Object.entries(examples)) test('v8 局部等价表达式与原判隔离 · '+number,()=>{
  const group=number<49?'code':number<61?'repair':'project';
  const item=require('../datasets/harness-'+group+'.json').find(q=>q.id==='harness-'+number);
  const q={...item,group},rules=rulesFor(q),old=rulesFor({...q,harnessV7:true});
  const files=new Map(Object.entries(q.files));
  const tools=operations(files,rules,createHash);
  for (const [path,before,after] of changes) tools.edit_file({path,before,after});
  assert.equal(tools.run_checks().passed,true);
  assert.equal(operations(files,old,createHash).run_checks().passed,false);
  const validate=makeValidator([q]);
  for (const [path,before,,bad] of changes) {
    const accepted=files.get(path);
    if (bad) {
      files.set(path,q.files[path].replace(before,()=>bad));
      assert.equal(tools.run_checks().passed,false,path);
    }
    files.set(path,' '+accepted);
    assert.equal(tools.run_checks().passed,false,path+' unrelated whitespace');
    files.set(path,accepted);
    if (!/\.(?:js|ts|sql)$/.test(path)) continue;
    for (const text of variantsFor(q,path)) {
      if (q.group==='project' && text!==accepted) continue; // Includes intentional mistakes.
      files.set(path,text);
      assert.equal(validate(q.id,files)?.passed,true,path+' runtime');
    }
    files.set(path,accepted);
  }
});
