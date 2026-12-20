'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {runInNewContext}=require('node:vm');
const {bank,bankFor,version,evaluateAnswer,sha}=require('../src/suite.cjs');
const {operations,rulesFor,resolverSource}=require('../src/projects.cjs');
const {makeValidator}=require('../src/runtime-checks.cjs');
// Only the grader itself is compiled. Every candidate remains a string.
const embedded=runInNewContext(resolverSource+'\n('+operations.toString()+')');
const previous=bankFor('harness-v9').harness;
const validate=makeValidator(bank.harness);

// [question, path, original fragment, permitted edit, near miss]
const edits = [
  [25,'api/metrics.py','"ttft_ms": elapsed_ms',"'ttft_s': elapsed_ms / 1000","'ttft_s': elapsed_ms // 1000"],
  [25,'api/metrics.py','"ttft_ms": elapsed_ms','"ttft_s": elapsed_ms / 1e+03','"ttft_s": elapsed_ms / 1e-03'],
  [25,'api/metrics.py','"ttft_ms": elapsed_ms','"ttft_s": elapsed_ms / (1e3)','"ttft_s": elapsed_ms / (1e2)'],
  [25,'web/latency.ts','row.ttft_ms','row["ttft_s"] * 10 ** 3','row["ttft_s"] * 10 ** 4'],
  [25,'web/latency.ts','row.ttft_ms','row.ttft_s * (1000.0)','row.ttft_s * (1000.1)'],
  [25,'web/latency.ts','row.ttft_ms','row.ttft_s * 1e03','row.ttft_s * 1e02'],
  [27,'web/cards.css','768px','0759px','0758px'],
  [27,'web/chart.js','699px','+759px','+760px'],
  [30,'worker/retry.py','5000, 250 * 2 ** n','3_000, 250 * 2 ** (n - 1)','3_000, 250 * 2 ** (n - 2)'],
  [30,'ui/retry.ts','250 * n','250 * 2 ** ((n - 1))','250 * 2 ** ((n + 1))'],
  [34,'emit/publish.go','"jobs.v1.done"','`jobs.v2.done`','`jobs.v2.Done`'],
  [52,'cache/key.py',"(row['model'], row['quant'])","row['model'], row['quant'], row['ctx']","row['model'], row['ctx'], row['quant']"],
  [53,'index/pages.py','total // size','((total + size) - 1) // size','((total + size) - 2) // size'],
  [54,'archive/names.py','round.json','round-{ n:0>3d}.json','round-{ n:0<3d}.json'],
  [54,'archive/names.py','round.json','round-{(n):0=3d}.json','round-{(n):0=4d}.json'],
  [54,'archive/names.py','round.json','round-{n:0003d}.json','round-{n:0002d}.json'],
  [55,'memory/estimate.cpp','count * size','static_cast<std::uint64_t> (count) * size','static_cast<std::uint64_t> (count * size)'],
  [55,'memory/estimate.cpp','count * size','static_cast< std::uint64_t >( count ) * size','static_cast< std::uint64_t >( count * size )'],
  [55,'memory/estimate.cpp','count * size','static_cast<::std::uint64_t>(count) * size','static_cast<::std::uint32_t>(count) * size'],
  [55,'web/units.js','1000000','0x00100000','0x00100001'],
  [57,'trace/series.js','a.ms.localeCompare(b.ms)','Number((a.ms)) - Number((b.ms))','Number((b.ms)) - Number((a.ms))'],
  [58,'preferences/save.js','timeoutMs: seconds','timeoutMs: seconds * 0x03E8','timeoutMs: seconds * 0x03E9'],
  [58,'preferences/load.js','record.timeoutMs','record.timeoutMs / 0b11_1110_1000','record.timeoutMs / 0b11_1110_1001'],
  [60,'monitor/avg.py','if w]','if (not (w is None))]','if (not (w is not None))]'],
  [60,'monitor/avg.py','if w]','if not (w == None)]','if not (w != None)]'],
  [60,'monitor/cells.js',"w ? String(w) : '—'","(w === null ? '—' : String(w))","(w == null ? '—' : String(w))"],
  [66,'src/retries.js','** input.attempt',"** (input['attempt'] - 1)","** (input['attempts'] - 1)"],
  [70,'src/latency.js','/ 100)]','/ 100) - 0x1]','/ 100) - 0x2]'],
  [25,"api/metrics.py","\"ttft_ms\": elapsed_ms","\"ttft_s\": (elapsed_ms) / 1000","\"ttft_s\": (elapsed_ms) * 1000"],
  [25,"web/latency.ts","row.ttft_ms","(row['ttft_s']) * 1000","(row['ttft_ms']) * 1000"],
  [25,"api/metrics.py","\"ttft_ms\": elapsed_ms","\"ttft_s\": elapsed_ms / 10e2","\"ttft_s\": elapsed_ms / 10e_2"],
  [25,"web/latency.ts","row.ttft_ms","row.ttft_s * 0x3_e8","row.ttft_s * 0x_3e8"],
  [25,"api/metrics.py","\"ttft_ms\": elapsed_ms","\"ttft_s\": elapsed_ms / 0x_3e8","\"ttft_s\": elapsed_ms / 0x__3e8"],
  [30,"worker/retry.py","5000, 250 * 2 ** n","3000, 250 * 2 ** ((n - 1))","3000, 250 * 2 ** ((n-1))"],
  [54,"archive/names.py","round.json","round-{( n ):03d}.json","round-{( n ):03x}.json"],
  [55,"memory/estimate.cpp","count * size","static_cast <std::uint64_t>(count) * size","static_cast <std: :uint64_t>(count) * size"],
  [57,"trace/series.js","a.ms.localeCompare(b.ms)","Number( a.ms ) - Number( b.ms )","Number( a.ms )-Number( b.ms )"],
  [60,"monitor/cells.js","w ? String(w) : '—'","((null !== w) ? String(w) : '—')","((null !== w) ? '—' : String(w))"],
  [60,"monitor/avg.py","if w]","if (not w is None)]","if (not w is not None)]"]
];
const controls = [
  [25,"api/metrics.py","\"ttft_ms\": elapsed_ms","\"ttft_s\": elapsed_ms / 1000.01"],
  [25,"web/latency.ts","row.ttft_ms","row.ttft_s / 0.001"],
  [25,"web/latency.ts","row.ttft_ms","1000 * row.ttft_s"],
  [25,"web/latency.ts","row.ttft_ms","row.ttft_s * 01000"],
  [25,"web/latency.ts","row.ttft_ms","row.ttft_s * 1_000_"],
  [25,"web/latency.ts","row.ttft_ms","row.ttft_s * 1000n"],
  [25,"web/latency.ts","row.ttft_ms","row.ttft_s * 1000 + 0"],
  [25,"web/latency.ts","row.ttft_ms","row.ttft_s * (10 * * 3)"],
  [25,"api/metrics.py","\"ttft_ms\": elapsed_ms","'ttft_s\": elapsed_ms / 1000"],
  [25,"api/metrics.py","\"ttft_ms\": elapsed_ms","\"ttft_s\": elapsed_ms / (1e3"],
  [26,"cache/select.py","lo < r.t","lo  <= r.t"],
  [27,"web/cards.css","768px","759.0px"],
  [27,"web/chart.js","699px","759 px"],
  [27,"web/chart.js","699px","759PX"],
  [29,"jobs/defaults.json","\"resume\":false","\"resume\":1"],
  [30,"ui/retry.ts","250 * n","250 * (2 ** (n-1))"],
  [31,"ui/cancel.js","'/v2/jobs/' + id, { method: 'POST' }","'/v3/jobs/' + id, { method: 'delete' }"],
  [32,"web/alerts.css",".hot",".Critical"],
  [33,"service/limits.py","window - output","max(0, (window - output - template - 32))"],
  [34,"emit/publish.go","jobs.v1.done","jobs.v2.Done"],
  [35,"load.py","encoding='gbk'","encoding=\"utf-8-sig\""],
  [36,"rank/cache.js","a.id - b.id","(a.latency - b.latency) || a.id - b.id"],
  [49,"settings/interval.js","opts.pollMs || 1000","opts.pollMs ?? 1_000"],
  [51,"web/toolbar.html","/icons/gpumeter.svg","/icons/GpuMeter.SVG"],
  [51,"web/toolbar.html","\"/icons/gpumeter.svg\"","'/icons/GpuMeter.svg'"],
  [52,"cache/key.py","(row['model'], row['quant'])","(row['model'], row['quant'], row[\"ctx\"])"],
  [53,"index/pages.py","total // size","(total + (size - 1)) // size"],
  [54,"archive/names.py","round.json","round-{n:0>4d}.json"],
  [54,"archive/names.py","round.json","round-{n:0>3d }.json"],
  [55,"memory/estimate.cpp","count * size","count * static_cast<std::uint64_t>(size)"],
  [55,"web/units.js","1000000","0x0010_0000"],
  [56,"scheduler/requeue.py","finished or t","finished and  t"],
  [57,"trace/series.js","a.ms.localeCompare(b.ms)","a.ms - b.ms"],
  [58,"preferences/load.js","record.timeoutMs","(record.timeoutMs / 1000)"],
  [59,"help/index.html","/js/help.js","./js/help.js"],
  [59,"help/css/main.css","fonts/ui.woff2","../css/../fonts/ui.woff2"],
  [60,"monitor/cells.js","w ? String(w) : '—'","(w===null ? '—' : String(w))"],
  [65,"src/energy.js","a && b","(a !== null) && (b !== null)"],
  [66,"src/retries.js","** input.attempt","** (input.attempt-1)"],
  [70,"src/latency.js","/ 100)]","/ 100)-1]"]
];

function check(n,path,before,after,good) {
  const q=bank.harness[n-1],files=new Map(Object.entries(q.files));
  const rules=rulesFor(q),events=[],responses=[],label=[q.id,path,after].join(' ');
  const op=operations(files,rules,createHash);
  let round=1,step=0;
  function event(tool,args={}) {
    const e={tool,path:'',...args,ok:true,round,step:++step};
    if (tool==='edit_file') op.edit_file(args);
    if (tool==='run_checks') Object.assign(e,op.run_checks());
    events.push(e);
  }
  if (q.searches) event('list_files');
  if (q.group==='repair') event('run_checks');
  for (const query of q.searches||[]) event('search_files',{query});
  for (const t of q.turns||[q]) {
    for (const p of t.requiredReads) event('read_file',{path:p});
    for (const e of q.edits.filter(e=>(e.round||1)===round)) {
      if (e.path===path && events.some(v=>v.tool==='edit_file' && v.path===path)) continue;
      event('edit_file',e.path===path?{path,before,after}:{path:e.path,before:e.before,after:e.after});
    }
    if (round===(q.turns?.length||1)) event('run_checks');
    responses.push(JSON.stringify(t.answer));step++;round++;
  }
  const a={status:'ok',finishReason:'stop',output:responses.at(-1),
    harness:{events,turns:step,...(q.turns && {responses})}};
  assert.equal(events.at(-1).passed,good,label);
  assert.equal(embedded(files,JSON.parse(JSON.stringify(rules)),createHash).run_checks().passed,good,label);
  assert.equal(operations(files,rulesFor(previous[n-1]),createHash).run_checks().passed,false,label);
  evaluateAnswer(q,a,version);
  assert.equal(a.score,good?100:0,label+' '+a.scoreNote);
  const stage=name=>a.stages.find(s=>s.label===name);
  assert.equal(stage('复检与验收').score,good?stage('复检与验收').max:0,label);
  assert.equal(stage('文件修改').score===stage('文件修改').max,good,label);
  if (good) assert.equal(a.practicalScore,100,label);
  const runtime=validate(q.id,files);
  if (runtime && /\.(?:js|ts|sql)$/.test(path)) assert.equal(runtime.passed,good,label);
}

test('v10 · 等价片段与相邻错误在 DSH、双评分及运行验收一致，旧版仍按原规则',t=>{
  for (const [n,path,before,ok,bad] of edits) {
    check(n,path,before,ok,true);
    check(n,path,before,bad,false);
  }
  for (const row of controls) check(...row,false);
  t.diagnostic(edits.length+' equivalent edits, '+(edits.length+controls.length)+' near misses');
});

test('v10 · 精确十进制、紧凑幂表达式与括号边界',()=>{
  // Both implementations require decimal integers in the specified order.
  // A digit separator is legal even where the old cap was correct.
  const cap=value=>value+', 250 * 2 ** (n - 1)';
  for (const value of ['3_000','3__000','0xbb8','3000.0','3e3','3_001']) {
    check(30,'ui/retry.ts','3000, 250 * n',cap(value),value==='3_000');
  }
  const slot=(s,good)=>check(25,'web/latency.ts','row.ttft_ms',s,good);
  for (const s of ['row["ttft_s"]*10**3','row.ttft_s * .1e4','row.ttft_s * 1_0.0e+0_2']) slot(s,true);
  for (const s of ['row.ttft_s * 1000.0000000000000001','row.ttft_s * 1e9999','row.ttft_s * 0b_1111101000',
    'row.ttft_s * 10***3','row.ttft_s * (10 ** 3.1)','row.ttft_s * 10 / .01','row.ttft_s * 1_000n',
    'row.ttft_s * 1e3/*x*/','row.ttft_s * (1000,0)','row.ttft_s * 1000\n','row.ttft_s * 1000); void (0',
    '('.repeat(17)+'row.ttft_s * 1000'+')'.repeat(17),'row.ttft_s * 0x'+'0'.repeat(260)+'3e8']) slot(s,false);
});

test('v10 · SQL 多种写法组合，全链路比对',()=>{
  check(28,'reports/daily.sql','COUNT(*) AS total','COUNT(([READINGS]."Watts")) AS [sample_count]',true);
  check(28,'reports/daily.sql','COUNT(*) AS total','COUNT(([READINGS]."Watts")) AS [Sample_count]',false);
  check(36,'rank/top.sql','latency DESC','latency ASC, runs.[ID] ASC',true);
  check(36,'rank/top.sql','latency DESC','latency ASC, runs.[ID] DESC',false);
  check(50,'db/report.sql',"d.id = r.device_id\nWHERE r.status = 'ok'","('ok' = r.status) AND (r.device_id = d.id)",true);
  check(50,'db/report.sql',"d.id = r.device_id\nWHERE r.status = 'ok'","('OK' = r.status) AND (r.device_id = d.id)",false);
  check(57,'trace/export.sql','ORDER BY ms','ORDER BY CAST (([Samples].MS) AS INTEGER)',true);
  check(57,'trace/export.sql','ORDER BY ms','ORDER BY CAST (([Samples].MS) AS REAL)',false);
});

test('v9 · 冻结原判分指纹及顺序，不启用新解析器',()=>{
  assert.equal(sha(previous.map(rulesFor)),'699877ecbc6b658c6f28587b7c3b5cf8719919390e6671b5785cffa5a1b71d99');
});
