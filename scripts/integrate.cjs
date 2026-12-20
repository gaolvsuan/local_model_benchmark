'use strict';
// Apply a minimal, reversible integration to a sibling Luma 2.0 workbench.
// Validate all anchors first. Retain BOM, line endings and unrelated local changes.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const changes = {
  'src/compact.cjs': [
    ["function config(ctx,port){", [
      "function pleArgument(){",
      "  const cwd=path.dirname(exe);",
      "  const moduleFile=path.resolve(__dirname,'../../05_Benchmark/src/compact-path.cjs');",
      "  // Keep standalone workbenches working if the benchmark was not installed.",
      "  const arg=fs.existsSync(moduleFile)?require(moduleFile).compactPleArgument(cwd,ple):path.relative(cwd,ple);",
      "  check(/^[\\x20-\\x7e]+$/.test(arg)&&path.resolve(cwd,arg)===ple,'Compact PLE 路径无法安全传给引擎');",
      "  return arg;",
      "}",
      "function config(ctx,port){",
    ].join('\n')],
    ["'--ple-gguf',ple,", "'--ple-gguf',pleArgument(),"],
  ],
  'src/engine.cjs': [
    ["const {llamaPlan,limitFor,defaultsFor}=require('./sizing.cjs');",
      "const {llamaPlan,limitFor,defaultsFor}=require('./sizing.cjs');\nconst benchmarkWindow=Symbol('benchmarkWindow');"],
    ["  plan(input,hw=this.probe(),m=this.model(input.model)){", [
      "  planBenchmark(input){return this.plan({...input,[benchmarkWindow]:true})}",
      "  startBenchmark(input){return this.start({...input,[benchmarkWindow]:true})}",
      "  plan(input,hw=this.probe(),m=this.model(input.model)){",
    ].join('\n')],
    ["    integer(ctx,512,limitFor(m),'上下文');", [
      "    const longBench=input[benchmarkWindow]===true&&ctx===1048576&&m.engine==='llama'&&Number.isSafeInteger(m.contextTrain)&&m.contextTrain>=ctx;",
      "    integer(ctx,512,longBench?1048576:limitFor(m),'上下文');",
    ].join('\n')],
    ["    if(!this.runtimes.llama)p.blocks.push('未找到可用的 llama-server');", [
      "    if(input[benchmarkWindow]&&!(p.ngl>0))p.blocks.push('显存预算不足，无法分配 GPU 层');",
      "    if(longBench&&![p.budgetMiB,p.ramBudgetMiB,p.estimate.vramMiB,p.estimate.ramMiB].every(Number.isFinite))p.blocks.push('无法核验 1M 显存和内存预算');",
      "    if(!this.runtimes.llama)p.blocks.push('未找到可用的 llama-server');",
    ].join('\n')],
  ],
  'src/server.cjs': [
    ["  const csrf=", [
      "  const benchFile=path.resolve(app,'../05_Benchmark/src/api.cjs');",
      "  let bench;",
      "  const benchmark=()=>bench??=require(benchFile).attach(engine);",
      "  const csrf=",
    ].join('\n')],
    ["      const m=/^", [
      "      if(req.method==='GET'&&route.startsWith('/bench/')&&fs.existsSync(benchFile)&&benchmark().asset(route,res))return;",
      "      if(bench?.busy&&route.startsWith('/bridge/local/'))throw new Notice('评测期间本机推理接口暂时占用',409);",
      "      const m=/^",
    ].join('\n')],
    ['      const overview=', [
      "      if(route.startsWith('/api/bench/'))return await benchmark().handle(req,res,route,origin);",
      "      const overview=",
    ].join('\n')],
    ['      const current=store.value;', [
      "      if(bench?.busy&&(['/api/scan','/api/roots','/api/start','/api/stop'].includes(route)||(route==='/api/chat'&&id==='local')))",
      "        throw new Notice('请先在模型评测中暂停或取消任务',409);",
      "      const current=store.value;",
    ].join('\n')],
    ['  return {server,engine,port};','  return {server,engine,port,stopBenchmark:()=>bench?.shutdown()};'],
    ['    const {server,engine,port}=init();','    const {server,engine,port,stopBenchmark}=init();'],
    ['      try{await engine.stop()}finally{process.exit(0)}','      try{await stopBenchmark()}finally{try{await engine.stop()}finally{process.exit(0)}}'],
  ],
  'web/index.html': [
    ['<script defer src="/main.js"></script>',
      '<link rel="stylesheet" href="/bench/bench.css">\n<script defer src="/bench/bench.js"></script>\n<script defer src="/main.js"></script>'],
  ],
  'web/visual.js': [
    ["  pulse:'M2 12", "  bench:'M3 4v16h18M7 15v-4m5 4V5m5 10V8',\n  pulse:'M2 12"],
  ],
  'web/main.js': [
    ["chat:'对话测试',keys:", "chat:'对话测试',bench:'模型评测',keys:"],
    ["+nav('chat')+", "+nav('chat')+(window.LumaBench?nav('bench'):'')+"],
    ["  const moved=page!==dest;", "  if(page==='bench')window.LumaBench?.unmount();\n  const moved=page!==dest;"],
    ["  $('#content').innerHTML=({library,pulse,", [
      "  if(page==='bench'){",
      "    $('#content').innerHTML='';",
      "    window.LumaBench.mount($('#content'),(url,body)=>api(url.slice(5),body),toast);return;",
      "  }",
      "  $('#content').innerHTML=({library,pulse,",
    ].join('\n')],
    ["  const button=e.target.closest('button');", "  if(e.target.closest('.bench'))return;\n  const button=e.target.closest('button');"],
  ],
};
function prepare(base, reverse = false) {
  const edits = [];
  for (const [name, pairs] of Object.entries(changes)) {
    const file = path.join(base, name);
    // Older workbenches predate the optional Compact package.
    if (name === 'src/compact.cjs' && !fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file);
    const source = raw.toString('utf8');
    if (!Buffer.from(source).equals(raw)) throw Error('文件不是 UTF-8 ' + name);
    const nl = source.includes('\r\n') ? '\r\n' : '\n';
    let text = source;
    for (const pair of pairs) {
      const [old, added] = pair.map(s => s.replaceAll('\n', nl));
      if (!reverse && text.includes(added)) continue;
      const from = reverse ? added : old;
      if (!text.includes(from) && reverse && text.includes(old)) continue;
      if (text.split(from).length !== 2) throw Error('Luma 版本不匹配，未写入。请检查 ' + name + ' 中的 ' + from.slice(0, 48));
      text = text.replace(from, () => reverse ? old : added);
    }
    if (text !== source) edits.push({ file, raw, text });
  }
  return edits;
}

if (require.main === module) {
  if (path.basename(path.resolve(__dirname, '..')) !== '05_Benchmark') throw Error('请先把项目放在 05_Benchmark 目录');
  const base = path.resolve(__dirname, '../../01_工作台');
  const edits = prepare(base, process.argv.includes('--remove'));
  for (const {file, raw, text} of edits) {
    if (!fs.readFileSync(file).equals(raw)) throw Error('目标文件已更改，请重新执行');
    const temp = file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(temp, text, { flag: 'wx' });
    fs.renameSync(temp, file);
    console.log(path.relative(base, file));
  }
  console.log('Luma 集成文件变更数 ' + edits.length);
}
module.exports = { prepare, changes };
