'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {bank,bankFor}=require('../src/suite.cjs');
const {operations,rulesFor}=require('../src/projects.cjs');
const {makeValidator}=require('../src/runtime-checks.cjs');

const previous=bankFor('harness-v8').harness;
test('v9 · 第 8 版每个文件的验收指纹及顺序保持不变',()=>{
  const all=previous.map(q=>{
    const rules=rulesFor(q);
    return rules && Object.values(rules).map(r=>r.accepted);
  });
  assert.equal(createHash('sha256').update(JSON.stringify(all)).digest('hex'),
    '5e02cf8bf194b29d4efc3b77c9962ab04484f274306561caed3d6bb85bfa5f3b');
});

// Each row supplies a public fragment, lawful alternatives and nearby errors.
// Check one file at a time while the others contain a working repair.
const examples={
  25:[
    ['api/metrics.py','"ttft_ms": elapsed_ms',
      ['"ttft_s": (elapsed_ms / 1000)','"ttft_s": elapsed_ms / (1000)','"ttft_s": elapsed_ms / 10**3'],
      ['"ttft_s": (elapsed_ms // 1000)','"ttft_s": elapsed_ms / 10**2']],
    ['web/latency.ts','row.ttft_ms',
      ['(row.ttft_s * 1000)','row.ttft_s * 10 ** 3','(row["ttft_s"] * 1_000)'],
      ['(row.ttft_s * 100)','row.ttft_s / 0.001','(1000 * row.ttft_s)']],
  ],
  28:[
    ['reports/daily.sql','COUNT(*) AS total',
      ['COUNT(WATTS) AS sample_count','COUNT(readings.Watts) AS sample_count','COUNT((watts)) AS sample_count'],
      ["COUNT('WATTS') AS sample_count",'COUNT(WATTS) AS SAMPLE_COUNT','COUNT(model) AS sample_count']],
    ['reports/map.py','row["total"]',['row["sample_count"]'],['row["SAMPLE_COUNT"]']],
  ],
  30:[
    ['worker/retry.py','5000, 250 * 2 ** n',
      ['3000, 250 * (2 ** (n - 1))','3000, (250 * 2 ** (n - 1))'],
      ['3000, 250 * (2 ** n - 1)','3000, 250 * (2 ** (n-1))']],
    ['ui/retry.ts','250 * n',
      ['250 * (2 ** (n - 1))','(250 * (2 ** (n - 1)))','(250 * 2 ** (n - 1))'],
      ['250 * (2 ** n - 1)','250 * (2 ** (n + 1))','250 * (2 ** (n-1))']],
  ],
  54:[['archive/names.py','round.json',
    ['round-{n:003d}.json','round-{(n):03d}.json','round-{ n :03d}.json'],
    ['round-{n:002d}.json','round-{(n):03x}.json','round-{n:0<3d}.json']]],
  57:[
    ['trace/export.sql','ORDER BY ms',
      ['ORDER BY CAST (ms AS INTEGER)','ORDER BY CAST( ms AS INTEGER )','ORDER BY CAST((samples.ms) AS INTEGER)'],
      ["ORDER BY CAST( 'ms' AS INTEGER )",'ORDER BY CAST (ms AS TEXT)','ORDER BY CAST (ms AS integer)']],
    ['trace/series.js','a.ms.localeCompare(b.ms)',
      ['(Number(a.ms) - Number(b.ms))','(Number(a["ms"]) - Number(b.ms))'],
      ['(Number(b.ms) - Number(a.ms))','(Number(a.ms)-Number(b.ms))']],
  ],
  60:[
    ['monitor/avg.py','if w]',['if w != None]','if (None != w)]'],['if w != 0]','if w == None]']],
    ['monitor/cells.js',"w ? String(w) : '—'",
      ["(w === null) ? '—' : String(w)","(null === w) ? '—' : String(w)",
       "(w !== null) ? String(w) : '—'","(null !== w) ? String(w) : '—'"],
      ["(w == null) ? '—' : String(w)","(w !== null) ? '—' : String(w)","(w===null) ? '—' : String(w)"]],
  ],
};
for (const [n,changes] of Object.entries(examples)) test('v9 · 限定等价写法及改动范围 · '+n,()=>{
  const q=bank.harness[n-1],files=new Map(Object.entries(q.files));
  const op=operations(files,rulesFor(q),createHash),old=rulesFor(previous[n-1]);
  const validate=makeValidator([q]);
  for (const [path,before,[after]] of changes) op.edit_file({path,before,after});
  for (const [path,before,valid,invalid] of changes) {
    const archived=operations(files,{[path]:old[path]},createHash);
    for (const after of valid) {
      files.set(path,q.files[path].replace(before,()=>after));
      assert.equal(op.run_checks().passed,true,after);
      if (path!=='reports/map.py') assert.equal(archived.run_checks().passed,false,after);
      if (n!=='54') assert.equal(validate(q.id,files)?.passed,true,after);
    }
    const working=files.get(path);
    files.set(path,working.trimEnd());
    assert.equal(op.run_checks().passed,false,path+' 末尾换行');
    for (const after of invalid) {
      files.set(path,q.files[path].replace(before,()=>after));
      assert.equal(op.run_checks().passed,false,after);
    }
    files.set(path,working);
  }
});
