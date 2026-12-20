'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { energyMetrics } = require('./energy.cjs');
const { tokenUsage } = require('./usage.cjs');
const context = require('./context.cjs');
const {groups,groupOf,verifyProject,toolNames,budget,sequenceError}=require('./projects.cjs');
const {current,staged,v8,v9,v10,v11,evidenceError}=require('./evidence.cjs');
const {expand,summarizeTrials,requestFailure,sampling}=require('./trials.cjs');
const {assess}=require('./stages.cjs');
const {makeValidator}=require('./runtime-checks.cjs');
const {questions:control,assessControl}=require('./control.cjs');

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
class UnsupportedContext extends InputError {}
function ensure(condition, message, status) {
  if (!condition) throw new InputError(message, status);
}
const categories = [
  ['zh', '中文理解', 10], ['en', '英文理解', 5], ['math', '数学计算', 10],
  ['logic', '逻辑推理', 15], ['code', '代码能力', 15], ['debug', '代码调试', 10],
  ['instruction', '指令遵循', 10], ['science', '科研与工程', 10],
  ['long', '长文本理解', 10], ['fact', '事实准确性', 5],
].map(([id, name, weight]) => ({ id, name, weight }));
const profiles = [
  { id: '4070-laptop', name: 'RTX 4070 Laptop GPU · 笔记本' },
  { id: '5080-desktop', name: 'RTX 5080 · 台式机' },
];
function detect(name) {
  const gpu = String(name).trim().replace(/\s+/g, ' ');
  if (/^(?:NVIDIA )?(?:GeForce )?RTX 4070 Laptop GPU$/i.test(gpu)) return '4070-laptop';
  if (/^(?:NVIDIA )?(?:GeForce )?RTX 5080$/i.test(gpu)) return '5080-desktop';
  return null;
}
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const read = file => JSON.parse(fs.readFileSync(path.join(__dirname, '../datasets', file + '.json'), 'utf8'));
const questions = ['core-a', 'core-b', 'deep-a', 'deep-b'].flatMap(read);
const core = { questions, practical: read('practical'), vision: read('vision') };
const probes = context.tasks(context.tiers);
const baseHarness=read('harness');
const currentTasks=groups.flatMap(group=>group==='base'?baseHarness:read('harness-'+group));
// v5–v8 shared a shorter instruction in the final window task. Reconstruct
// only that sentence and verify the entire archived dataset digest below.
const harness=currentTasks.map(q=>q.id!=='harness-63'?q:{...q,turns:q.turns.map((turn,i)=>
  i!==4?turn:{...turn,prompt:turn.prompt.replace(
    '只检查本轮请求实际适用的模式、模型、内存和显存上限，列出其中所有严格低于目标的上限字段名，不计其他模式的上限。',
    '检查本轮测试请求，列出所有严格低于目标的上限字段名。')})});
// v3 and v4 shared the same 72 tasks. Never substitute a new public example
// into an old report or a resumed session.
const previousHarness=[...harness.slice(0,60),...read('archive/harness-project-v4')];
ensure(harness.length===72 && harness.every((q,i)=>q.id==='harness-'+String(i+1).padStart(2,'0') &&
  groupOf(q)===groups[Math.floor(i/12)]),'Harness 题号或分组不完整');
const forV7=items=>items.map(q=>({...q,harnessV7:true}));
const forV8=items=>items.map(q=>({...q,harnessV8:true}));
const forV9=items=>items.map(q=>({...q,harnessV9:true}));
const forV10=items=>items.map(q=>({...q,harnessV10:true}));
const validateCode=makeValidator(currentTasks);
const validateV10=makeValidator(forV10(currentTasks));
const validateV9=makeValidator(forV9(currentTasks));
const validateV8=makeValidator(forV8(harness));
const validateArchived=makeValidator(forV7(harness));
const validatePrevious=makeValidator(previousHarness.map(q=>({...q,harnessV4:true})));
const validator=q=>q.harnessV3||q.harnessV4?validatePrevious:v11(q)?validateCode:v10(q)?validateV10:v9(q)?validateV9:v8(q)?validateV8:validateArchived;
const bank = { ...core, local:read('local'), harness:currentTasks,control,
  context:probes.map(q => ({ ...q, context:context.sample(q) })) };
const byId = new Map(questions.map(q => [q.id, q]));
ensure(questions.length === 300 && byId.size === 300, '题库条数或编号不正确');
for (const c of categories) {
  for (let i = 1; i <= 30; i++) {
    const q = byId.get(c.id + '-' + String(i).padStart(2, '0'));
    ensure(q?.category === c.id && q.prompt && q.answer !== undefined &&
      ['choice', 'number', 'exact', 'json'].includes(q.type), '题库缺失或格式异常 ' + c.id + '-' + i);
  }
}
const settings = { temperature: 0, seed: 42, maxTokens: 1024, perfMax: 128 };
// Preserve the exact ordered input to the original version digest. Never interpret
// an imported version as a path or re-grade an old answer with the current rubric.
const original = read('archive/1.0');
const originalById = new Map(original.questions.map(q => [q.id, q]));
const legacyVersion = '1.0-fe537ac32f';
ensure('1.0-' + sha([original.questions, original.categories, original.settings, 'strict-v1', 'perf-v1']).slice(0, 10)
  === legacyVersion, '历史题库内容与版本不符');
const revision = items => sha([items, categories, settings, 'strict-v2', 'perf-v2']).slice(0, 10);
const previousVersion = '1.1-c8a64dab2e';
const archived = new Map(read('archive/1.1').map(q => [q.id,q]));
const previous = { ...core, questions:questions.map(q => archived.get(q.id) ?? q) };
ensure('1.1-' + revision(previous.questions) === previousVersion, '1.1 题库存档校验失败');
const version = '1.2-' + revision(questions);
const versions = [version, previousVersion, legacyVersion];
const oldHarness='harness-1-163c9b65e0';
ensure('harness-1-'+sha([baseHarness,settings,'dsh-native-12-v1']).slice(0,10)===oldHarness,'旧版 Harness 题库不匹配');
const v2Harness='harness-2-f21a6e3abc';
const v2Tasks=harness.slice(0,60);
ensure('harness-2-'+sha([v2Tasks,settings,'dsh-project-24-v2']).slice(0,10)===v2Harness,'第 2 版 Harness 题库不匹配');
const v3Harness='harness-3-d58010165e';
const v4Harness='harness-4-39e4a1913f';
const v5Harness='harness-5-8b1cbe11a0';
const v6Harness='harness-6-c0a555fda3';
ensure(sha(harness)==='cf334b443cfebd5f0361b477b54c8057e7e348bb44d091604e92be0eb97a50b7','第 5 版 Harness 题库不匹配');
ensure(sha(previousHarness)==='495b4432e3a983d4198737927bd47eb84dbbbb366d97ce1990b5cc7b6fee1ba2','第 3、4 版 Harness 题库不匹配');
const v7Harness='harness-7-9158a98df0';
const v7Control='harness-7-control-1-2d735d36ba';
const v8Harness='harness-8-0ba226ba35';
const v8Control='harness-8-control-2-9a67ee4165';
const v9Harness='harness-9-d1cc635b35';
const v9Control='harness-9-control-3-4782af0236';
ensure(sha(currentTasks)==='909e78a398bbc6071b48735b515eb501f34486a3e71987ad9dab1ece9f110b25','第 9 版 Harness 题库不匹配');
const v10Harness='harness-10-224f363e53';
const archives=new Map([[v6Harness,'harness-v6'],[v7Harness,'harness-v7'],[v8Harness,'harness-v8'],[v9Harness,'harness-v9'],[v10Harness,'harness-v10']]);
const rubric=['structured.cjs','projects.cjs','equivalent-code.cjs','equivalent-sql.cjs','runtime-checks.cjs','project-cases.cjs','evidence.cjs','dsh.cjs','stages.cjs','trials.cjs'].map(file=>
  fs.readFileSync(path.join(__dirname,file),'utf8').replaceAll('\r\n','\n'));
// A patch-matching revision does not change any read-only control task.
// Keep the released v4 identity and guard the control and shared sources
// independently of the code-specific parsers. Hash source, not trajectories.
const controlSources=['control.cjs','control-classic.cjs','control-advanced.cjs',
  'structured.cjs','dsh.cjs','stages.cjs','trials.cjs'].map(file=>
  fs.readFileSync(path.join(__dirname,file),'utf8').replaceAll('\r\n','\n'));
const controlVersion='harness-10-control-4-a1a531c39f';
ensure(sha([settings,controlSources])==='b5320a7cf375ce90852e17b151a624670bad997371a7c45ab28608658987d7c2',
  '控制加赛第 4 版来源已变化，请核对兼容性及版本');
const controlVersions=[v7Control,v8Control,v9Control,controlVersion];
const suites = {
  harness:'harness-11-' + sha([bank.harness,settings,'dsh-stage-48-v11',rubric]).slice(0,10),
  local:'local-1-' + sha([bank.local,settings,'strict-v2']).slice(0,10),
  context:'context-1-' + sha([probes,settings,'usage-98-v1',
    fs.readFileSync(path.join(__dirname,'context.cjs'),'utf8').replaceAll('\r\n','\n')]).slice(0,10),
};
function bankFor(v = version) {
  if (v==='harness-v10') return {harness:forV10(currentTasks),control};
  if (v==='harness-v9') return {harness:forV9(currentTasks),control:forV9(control)};
  if (v==='harness-v8') return {harness:forV8(harness),control:forV8(control)};
  if (v==='harness-v7') return {harness:forV7(harness),control:forV7(control)};
  if (v==='harness-v6') return {harness:harness.map(q=>({...q,harnessV6:true}))};
  if (v==='harness-v5') return {harness:harness.map(q=>({...q,harnessV5:true}))};
  if (v==='harness-legacy') return {harness:previousHarness};
  ensure(versions.includes(v), '未知的题库版本');
  return v === legacyVersion ? original : v === previousVersion ? previous : bank;
}

function options(input, saved=false) {
  const { profile, mode, ctx = 8192, timeout = mode === 'context' ? 900 : mode === 'harness' ? 300 : 180, thinking = false } = input;
  const repeats = mode === 'performance' ? input.repeats ?? 3 : 1;
  ensure(profiles.some(p => p.id === profile), '未知的显卡分组');
  ensure(['quick', 'standard', 'deep', 'performance','local','context','harness'].includes(mode), '未知的评测模式');
  ensure(Number.isInteger(timeout) && timeout >= 10 && timeout <= 1800, '单题时限应为 10–1800 秒');
  ensure(typeof thinking === 'boolean' && Number.isInteger(repeats) && repeats >= 1 && repeats <= 5, '评测参数无效');
  if (mode === 'context') {
    const selected = input.tiers ?? (input.ctx === undefined ? context.tiers.slice(0,3) : [ctx]);
    ensure(Array.isArray(selected) && selected.length && selected.length <= 4 && !thinking &&
      selected.every(t => context.tiers.includes(t)) && new Set(selected).size === selected.length,
      '请勾选有效的上下文档位并关闭思考');
    const tiers = [...selected].sort((a,b) => a-b);
    return { profile, mode, tiers, ctx:tiers.at(-1), timeout, thinking, repeats, suiteVersion:suites.context };
  }
  ensure(Number.isInteger(ctx) && ctx >= (mode === 'performance' ? 2048 : 8192) && ctx <= 131072, '上下文长度无效');
  if (mode === 'harness') {
    ensure(!thinking && (input.harnessEngine ?? 'dsh') === 'dsh', 'Harness 专项固定使用 DSH 并关闭思考');
    const old=saved && [oldHarness,v2Harness,v3Harness,v4Harness,v5Harness].includes(input.suiteVersion);
    const count=old?1:(input.repeats??3);
    ensure(count===1 || count===3, 'Harness 请选择单次或三次独立测试');
    const common={profile,mode,ctx,timeout,thinking,repeats:count,harnessEngine:'dsh'};
    if (Array.isArray(input.groups) && input.groups.includes('control')) {
      ensure(input.groups.length===1,'控制加赛单独计分，请勿和其他题组混选');
      ensure(!saved || controlVersions.includes(input.suiteVersion),'控制加赛版本不匹配');
      return {...common,groups:['control'],suiteVersion:saved?input.suiteVersion:controlVersion};
    }
    if (saved && input.suiteVersion===oldHarness && input.groups===undefined) return {...common,suiteVersion:oldHarness};
    const v2=saved && input.suiteVersion===v2Harness;
    const v3=saved && input.suiteVersion===v3Harness;
    const v4=saved && input.suiteVersion===v4Harness;
    const v5=saved && input.suiteVersion===v5Harness;
    const allowed=v2?groups.slice(0,5):groups;
    const chosen=input.groups===undefined && !saved ? allowed : input.groups;
    ensure(Array.isArray(chosen) && chosen.length>0 && chosen.length<=allowed.length &&
      chosen.every(g=>allowed.includes(g)) && new Set(chosen).size===chosen.length,'请选择有效的 Harness 题组');
    const suiteVersion=v2?v2Harness:v3?v3Harness:v4?v4Harness:v5?v5Harness:
      saved && archives.has(input.suiteVersion)?input.suiteVersion:suites.harness;
    return { ...common,groups:allowed.filter(g=>chosen.includes(g)),suiteVersion };
  }
  return { profile, mode, ctx, timeout, thinking, repeats, ...(suites[mode] && {suiteVersion:suites[mode]}) };
}

function select(job) {
  const source = bankFor(job.version);
  if (job.mode==='harness' && (controlVersions.includes(job.suiteVersion) || job.groups?.includes('control'))) {
    ensure(source===bank && controlVersions.includes(job.suiteVersion) && job.groups?.length===1 &&
      job.groups[0]==='control','控制加赛版本或分组不匹配');
    const items=job.suiteVersion===v7Control?forV7(control):job.suiteVersion===v8Control?forV8(control):
      job.suiteVersion===v9Control?forV9(control):control;
    return expand(items,options(job,true).repeats);
  }
  if (Object.hasOwn(suites,job.mode)) {
    if (source===bank && job.mode==='harness' && job.suiteVersion===oldHarness && job.groups===undefined)
      return baseHarness.map(q=>({...q,legacyHarness:true}));
    if (source===bank && job.mode==='harness' && [v3Harness,v4Harness].includes(job.suiteVersion)) {
      const config=options(job,true);
      const revision=job.suiteVersion===v3Harness?{harnessV3:true}:{harnessV4:true};
      return previousHarness.filter(q=>config.groups.includes(groupOf(q))).map(q=>({...q,...revision}));
    }
    if (source===bank && job.mode==='harness' && job.suiteVersion===v2Harness) {
      const config=options(job,true);
      return v2Tasks.filter(q=>config.groups.includes(groupOf(q))).map(q=>({...q,legacyHarness:true}));
    }
    if (source===bank && job.mode==='harness' && job.suiteVersion===v5Harness) {
      const config=options(job,true);
      return harness.filter(q=>config.groups.includes(groupOf(q))).map(q=>({...q,harnessV5:true}));
    }
    if (source===bank && job.mode==='harness' && archives.has(job.suiteVersion)) {
      const config=options(job,true);
      return expand(bankFor(archives.get(job.suiteVersion)).harness.filter(q=>config.groups.includes(groupOf(q))),config.repeats);
    }
    ensure(source === bank && job.suiteVersion === suites[job.mode], '专项题库版本不匹配');
    if (job.mode==='harness') return expand(currentTasks.filter(q=>job.groups.includes(groupOf(q))),job.repeats);
    return job.mode === 'context' ? context.tasks(job.tiers) : bank[job.mode];
  }
  if (job.mode === 'performance') {
    // The nominal context window reserves space for the chat template and generation.
    return [128, 1024, 4096, 8192, 16384, 32768, 65536, 131072]
      .filter(n => n <= job.ctx)
      .flatMap(n => Array.from({ length: job.repeats }, (_, i) => ({
        id: 'perf-' + n + '-' + (i + 1), target: n, trial: i + 1,
      })));
  }
  return source.questions.filter(q => {
    const n = Number(q.id.split('-')[1]);
    return job.mode === 'deep' || (job.mode === 'quick' ? n === 1 || n === 6 : n <= 10);
  });
}

function prompt(q) {
  if (q.target) {
    const n = Math.min(q.target, 130560);
    return 'Sample ' + q.target + '/' + q.trial + '. Ignore the filler below.\n' +
      ' x'.repeat(Math.max(1, n - Math.min(512, Math.ceil(n / 4)))) +
      '\nWrite the integers from 1 to 300 in order, separated by spaces. Output only the numbers.';
  }
  return (q.context ? q.context + '\n\n' : '') + q.prompt;
}

// JSON.parse keeps only the last of repeated keys. Scan validated tokens to
// reject conflicting answers even when a key is expressed as a Unicode escape.
const {exactJSON,repeatedKey}=require('./structured.cjs');
const grader=q=>v8(q)?(task,text)=>grade(task,text,version,true):grade;

function grade(q, answer, v = version, exact = q.category==='harness' && v8(q)) {
  const legacy = v === legacyVersion;
  const out = String(answer).trim();
  if (q.type === 'json') {
    try {
      if (exact) return isDeepStrictEqual(exactJSON(out),q.answer)?100:0;
      return isDeepStrictEqual(JSON.parse(out), q.answer) && (legacy || !repeatedKey(out)) ? 100 : 0; }
    catch { return 0; }
  }
  if (q.type === 'number') {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(out)) return 0;
    if (!legacy && q.decimals !== undefined &&
        (!/^[+-]?\d+\.\d+$/.test(out) || out.split('.')[1].length !== q.decimals)) return 0;
    const target = Number(q.answer);
    return Number.isFinite(target) && Math.abs(Number(out) - target) <= (q.tolerance ?? 1e-8) ? 100 : 0;
  }
  if (q.type === 'choice') return (legacy ? out.toUpperCase() : out) === q.answer ? 100 : 0;
  return [q.answer].flat().some(a => String(a).trim() === out) ? 100 : 0;
}

function workflowError(q, h) {
  if (!h) return '缺少 Harness 轨迹';
  if (q.group) return verifyProject(q,h,grader(q),files=>{
    if (q.legacyHarness) return;
    const validate=validator(q);
    const result=validate(q.id,files,q.harnessV3===true);
    if (!result) return;
    h.runtime=result;
    if (!result.passed) return result.error || '未通过隐藏运行用例';
  });
  const invalid=evidenceError(q,h,toolNames(q),budget(q));
  if (invalid) return invalid;
  const order=sequenceError(q,h);
  if (order) return order;
  const first = (tool,path) => h.events.findIndex(e => e.ok && e.tool===tool && (path===undefined || e.path===path));
  const reads = q.requiredReads.map(p=>first('read_file',p));
  if (reads.includes(-1)) return '缺少必读材料';
  if (current(q)) {
    const steps=reads.map(i=>h.events[i].step);
    if (['harness-01','harness-02','harness-04','harness-06','harness-08','harness-12'].includes(q.id) &&
        steps.slice(1).some(step=>step<=steps[0])) return '需先读取指向其他材料的文件';
    if (q.id==='harness-04' && !(h.events[first('list_files')]?.step<steps[0])) return '未先查找索引';
    if (q.write && !v8(q) && !(h.events[first('write_json',q.write.path)]?.step>Math.max(...steps))) return '需读完材料再写入';
  }
  if (q.id === 'harness-01' && reads[0] > reads[1]) return '未先读取生效配置';
  if (q.id === 'harness-04' && (first('list_files') < 0 || first('list_files') > reads[0])) return '未先查找索引';
  if (h.events.some(e => !['list_files','read_file','write_json'].includes(e.tool))) return '调用未授权工具';
  const writes = h.events.filter(e=>e.tool==='write_json');
  if (!q.write) return writes.length ? '只读任务尝试写入' : '';
  if (v8(q)) {
    if (!writes.length) return '缺少 write_json 文件交付';
    if (writes.length!==1) return '只允许尝试写入一次';
    if (!writes[0].ok) return '写入被拒，请检查文件路径和参数';
    if (writes[0].ambiguous) return '写入参数含重复键或数值精度丢失';
  }
  if (writes.length !== 1 || first('write_json',q.write.path) < Math.max(...reads)) return '需读完材料后按要求写入一次';
  return isDeepStrictEqual(writes[0].value,q.write.value) ? '' : '写入的 JSON 内容不正确';
}

function evaluateAnswer(q, a, v) {
  if (a.inputTruncated && a.status==='ok' && q.category!=='harness' && !q.target && !q.ctxTarget &&
      (v===undefined || v===version)) {
    a.status='error';
    a.error='模型输入上下文被截断，请检查窗口设置';
  } else if (q.target && a.inputTruncated && a.status==='ok') {
    a.status='error';
    a.error='性能测试输入被截断，需以足够的上下文重试';
  }
  if (q.category!=='harness' || !staged(q)) return evaluateStrict(q,a,v);
  const task=q.baseId?{...q,id:q.baseId}:q;
  a.trial=q.trial||1;
  a.seed=sampling(a.trial).seed;
  if (a.inputTruncated && a.status==='ok') {
    a.status='error';
    a.error='模型输入上下文被截断，请检查窗口设置';
  }
  if (q.group==='control') {
    a.score=null;
    delete a.controlTrace;
    delete a.scoreNote;
    if (a.harness) delete a.harness.runtime;
    if (a.status==='ok' && !['stop','length','max_tokens'].includes(a.finishReason)) {
      a.status='error';
      a.error='控制加赛异常终止';
    }
    if (a.status==='ok') return Object.assign(a,assessControl(task,a,repeatedKey));
  } else evaluateStrict(task,a,v);
  if (a.status!=='ok') {
    a.practicalScore=null;
    a.stages=[];
    a.failure=requestFailure(a);
    return;
  }
  Object.assign(a,assess(task,a,grader(task),files=>validator(task)(task.id,files)));
}

function evaluateStrict(q, a, v) {
  a.score = null;
  if (q.category==='harness' && a.harness) {
    delete a.harness.runtime;
    delete a.scoreNote;
  }
  if (q.ctxTarget) {
    a.contextVerified = a.status === 'ok' && !a.inputTruncated && Number.isSafeInteger(a.inputTokens) &&
      a.inputTokens >= Math.ceil(q.ctxTarget * 0.98) && a.inputTokens <= q.ctxTarget &&
      (a.preparedTokens == null || a.inputTokens + 32 >= a.preparedTokens);
    if (a.status === 'ok' && !a.contextVerified) {
      a.scoreNote = a.inputTruncated ? '服务端报告输入截断' : a.inputTokens == null ?
        '缺少实际输入 Token 数' : '实际输入长度与目标档位或校准结果不符';
      return;
    }
  }
  if (a.status !== 'ok') return;
  if (v !== legacyVersion) {
    const truncated = ['length', 'max_tokens'].includes(a.finishReason);
    const generated=q.category==='harness' && v8(q) && a.finishReason==='stop' &&
      (a.output.length>0 || (v9(q) && q.turns && a.harness?.responses?.length===q.turns.length &&
        a.harness.responses.at(-1)===a.output));
    const blank = !generated && (!a.output.trim() || /^\s*<think>(?![\s\S]*?<\/think>)/i.test(a.output));
    if (truncated && !q.target) {
      a.score = 0;
      a.scoreNote = q.category === 'harness' ? (staged(q) && a.limitReason ?
        (a.limitReason==='calls'?'达到模型调用上限':'达到输出上限'):'达到轮次或输出上限') : '输出达到上限，未完整交卷';
      return;
    }
    if (blank || (a.finishReason && !truncated && !['stop', 'end_turn', 'eos', 'eos_token'].includes(a.finishReason))) {
      a.status = 'error';
      if (q.ctxTarget) a.contextVerified = false;
      a.error = blank ? '未收到有效正文' : '模型异常终止';
      return;
    }
  }
  if (!q.target) {
    a.score = grade(q, a.output, v);
    if (q.category === 'harness') {
      const issue = q.turns && a.harness?.responses?.at(-1)!==a.output ? '末轮回答与交付不一致' : workflowError(q,a.harness);
      if (issue || !a.score) {
        a.score = 0;
        a.scoreNote = issue || '最终 JSON 与要求不符';
      }
      return;
    }
    if (a.score === 0 && v !== legacyVersion) {
      if (q.type === 'choice' && !/^[A-D]$/.test(a.output.trim())) a.scoreNote = '只接受单个大写选项字母';
      if (q.type === 'number' && q.decimals && Number(a.output) === Number(q.answer)) a.scoreNote = '小数位数不符';
      if (q.type === 'json') {
        try { JSON.parse(a.output); if (repeatedKey(a.output)) a.scoreNote = 'JSON 含重复键'; }
        catch { a.scoreNote = '不是完整的 JSON'; }
      }
    }
  }
}

const round = n => Math.round(n * 100) / 100;
const mean = ns => ns.reduce((a, n) => a + n, 0) / ns.length;
function median(ns) {
  const sorted = ns.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  return n ? round((sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2) : null;
}
function summarize(row, answers, job) {
  const ok = answers.filter(a => a.status === 'ok');
  const attempts = answers.filter(a => a.status !== 'unsupported' && !a.notSent);
  const metrics = row.metrics;
  metrics.usage = tokenUsage(answers);
  Object.assign(metrics, energyMetrics(ok, row.total));
  row.done = answers.length;
  const legacy = job.version === legacyVersion;
  const retries = legacy ? 0 : answers.reduce((n, a) => n + (a.failedAttempts?.length || 0), 0);
  metrics.attempts = attempts.length + retries;
  metrics.success = metrics.attempts ? round(ok.length / metrics.attempts * 100) : null;
  for (const key of ['ttftMs', 'tps', 'promptTps', 'elapsedMs']) {
    const values = ok.map(a => a[key]).filter(Number.isFinite);
    metrics[key] = !legacy && job.mode === 'performance' && values.length !== row.total ? null : median(values);
  }
  row.categories = {};
  row.score = row.performance = null;
  if (job.mode === 'local' || job.mode === 'harness') {
    if (ok.length === row.total) row.categories[job.mode] = row.score = round(mean(ok.map(a => a.score)));
    if (job.mode === 'harness') {
      const events = ok.flatMap(a=>a.harness.events);
      metrics.harness = { passed:ok.filter(a=>a.score===100).length,turns:ok.reduce((n,a)=>n+a.harness.turns,0),
        toolCalls:events.length, toolErrors:events.filter(e=>!e.ok).length,
        writes:events.filter(e=>e.tool==='write_json' && e.ok).length };
      if (job.groups) {
        const stats={};
        for (const group of job.groups) {
          const items=controlVersions.includes(job.suiteVersion)?control:harness;
          const ids=new Set(items.filter(q=>groupOf(q)===group).map(q=>q.id));
          const currentSuite=archives.has(job.suiteVersion) || [suites.harness,...controlVersions].includes(job.suiteVersion);
          const done=ok.filter(a=>ids.has(a.question.split('#')[0]));
          const total=ids.size*(currentSuite?job.repeats:1);
          stats[group]={total,done:done.length,passed:done.filter(a=>a.score===100).length};
          if (currentSuite) stats[group].practicalScore=done.length===total &&
            done.every(a=>Number.isFinite(a.practicalScore))?round(mean(done.map(a=>a.practicalScore))):null;
        }
        Object.assign(metrics.harness,{groups:stats,checks:events.filter(e=>e.tool==='run_checks' && e.ok).length,
          edits:events.filter(e=>e.tool==='edit_file' && e.ok).length,recoveries:stats.repair?.passed??0});
        const validated=ok.map(a=>a.harness.runtime).filter(Boolean);
        if ([v3Harness,v4Harness,v5Harness,...archives.keys(),suites.harness].includes(job.suiteVersion) && validated.length) metrics.harness.runtime={
          checked:validated.length,passed:validated.filter(r=>r.passed).length,cases:validated.reduce((n,r)=>n+r.cases,0),
        };
        if (archives.has(job.suiteVersion) || [suites.harness,...controlVersions].includes(job.suiteVersion)) summarizeTrials(row,answers,job);
      }
    }
    return;
  }
  if (job.mode === 'context') {
    metrics.context = job.tiers.map(target => {
      const group = answers.filter(a => a.question.startsWith('ctx-' + target + '-'));
      const valid = group.filter(a => a.contextVerified);
      const failed = group.find(a => ['timeout','error'].includes(a.status));
      const skipped = group.find(a => a.status === 'unsupported');
      const missing = group.find(a => a.status === 'ok' && !a.contextVerified);
      const total = probes.filter(q => q.ctxTarget === target).length;
      const status = failed ? 'error' : !group.length ? 'waiting' : group.length < total ? 'partial' :
        skipped ? 'unsupported' : missing ? 'unverified' : 'completed';
      const passed = valid.filter(a => a.score === 100).length;
      return { target, total, done:group.length, verified:valid.length, passed, status,
        score:valid.length === total ? round(100 * passed / total) : null,
        inputTokens:median((valid.length ? valid : group).map(a => a.inputTokens)),
        ttftMs:median(valid.map(a => a.ttftMs)), tps:median(valid.map(a => a.tps)),
        reason:failed?.error || skipped?.error || missing?.scoreNote || '',
        runtime:group.find(a => a.runtime)?.runtime };
    });
    return;
  }
  if (job.mode === 'performance') {
    metrics.scenarios = [...new Set(answers.map(a => a.question.split('-')[1]))].map(target => {
      const sample = ok.filter(a => a.question.split('-')[1] === target);
      const summarizeKey = key => {
        const values = sample.map(a => a[key]).filter(Number.isFinite);
        return { n: values.length, median: median(values), min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null };
      };
      return { target: Number(target), count: sample.length, input: summarizeKey('inputTokens'),
        ttft: summarizeKey('ttftMs'), speed: summarizeKey('tps'), prefill: summarizeKey('promptTps') };
    });
    return;
  }
  const dims = legacy ? original.categories : categories;
  const index = legacy ? originalById : byId;
  const per = row.total / dims.length;
  let sum = 0;
  for (const c of dims) {
    const scores = ok.filter(a => index.get(a.question)?.category === c.id).map(a => a.score);
    if (scores.length !== per) continue;
    const value = mean(scores);
    row.categories[c.id] = round(value);
    sum += value * c.weight / 100;
  }
  if (ok.length === row.total) row.score = round(sum);
}

module.exports = { profiles, detect, categories, bank, bankFor, version, legacyVersion, versions, options, settings, select, prompt,
  grade, evaluateAnswer, summarize, ensure, InputError, UnsupportedContext, sha };
