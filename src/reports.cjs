'use strict';
const { randomUUID } = require('node:crypto');
const { readTelemetry, validateWindows } = require('./energy.cjs');
const { tokenFields } = require('./usage.cjs');
const { budget,toolNames } = require('./projects.cjs');
const { current,numbered,staged,v7,v8,v9,evidenceError,eventLimit } = require('./evidence.cjs');
const {cutoffError,operationsError}=require('./stages.cjs');
const { sampling } = require('./trials.cjs');
const { options, version, versions, legacyVersion, ensure, evaluateAnswer, summarize, select, detect, settings } = require('./suite.cjs');

function newRow(item, total) {
  return { model: item.id, name: item.name, engine: item.engine, quant: item.quant || '',
    sizeBytes: item.sizeBytes, done: 0, total, status: 'waiting', score: null,
    performance: null, categories: {}, metrics: {} };
}
function create(config, machine, models) {
  const total = select(config).length;
  return { ...config, id: randomUUID(), source: 'luma', created: new Date().toISOString(), version: config.version ?? version,
    gpu: machine.gpu, hardware: machine.hardware, imported: false, status: 'running',
    done: 0, total: total * models.length, rows: models.map(m => newRow(m, total)) };
}
function safeNumber(n) { return Number.isFinite(n) && n >= 0 && n <= 1e12 ? n : null; }
function label(s, max = 250) { return typeof s === 'string' ? s.slice(0, max) : ''; }
const pick = (o, keys) => Object.fromEntries(keys.map(key => [key, safeNumber(o?.[key])]));
const runtime = value => ({ ...pick(value, ['ctx', 'ngl', 'threads', 'requestedCtx']),
  kvType: label(value?.kvType), build: label(value?.build), mode: label(value?.mode) });

// A rejected request may report the size of the *submitted* prompt, even
// when the server never evaluated it. Preserve that evidence across retries.
// Completion counts, including those reported before a failure, are bounded.
function checkedUsage(job,q,a,turns) {
  const fields=tokenFields(a);
  if (job.version!==version || (q.category==='harness' && !v8(q))) return fields;
  const cap=['performance','context'].includes(job.mode)?settings.perfMax:settings.maxTokens;
  const calls=q.category==='harness'?(Number.isInteger(turns)?turns:budget(q)):1;
  const rejected=a.inputTruncated===true || (a.status!=='ok' &&
    /HTTP (?:400|413|422)|上下文|截断|context (?:length|window)/i.test(label(a.error)));
  ensure(a.tokens==null || (fields.tokens!=null && fields.tokens<=cap*calls),'生成 Token 数超过调用预算');
  ensure(a.inputTokens==null || (fields.inputTokens!=null &&
    (rejected || fields.inputTokens<=(q.ctxTarget||job.ctx)*calls)),'输入 Token 数超过上下文预算');
  return fields;
}

// Never reuse an imported task ID for the local primary key or execute imported settings.
// Only ingest answer fields we can display. Re-grade all objective answers locally.
function importedReport(data) {
  const raw = data?.job;
  ensure(!data?.demo && !raw?.demo && raw?.source !== 'demo' && !String(raw?.id).startsWith('demo-'),
    '演示报告不能导入正式评测');
  ensure(raw && versions.includes(raw.version) && ['completed', 'incomplete', 'cancelled'].includes(raw.status),
    '只可导入已支持题库版本的已结束评测');
  const config = options(raw,true);
  if (config.mode==='harness' && /^harness-(?:[6-9]|10|11)-/.test(config.suiteVersion))
    ensure(raw.repeats===config.repeats,'缺少独立测试次数');
  ensure(raw.suiteVersion === config.suiteVersion && (!config.suiteVersion || raw.version === version),
    '专项题库版本不匹配');
  if (config.mode === 'context') ensure(raw.ctx === config.ctx && Array.isArray(raw.tiers), '档位与窗口不匹配');
  ensure(['luma', 'external'].includes(raw.source), '请使用从工作台或独立服务导出的报告');
  ensure(typeof raw.gpu === 'string' && detect(raw.gpu) === config.profile, '报告中的显卡与分组不符');
  ensure(Array.isArray(raw.rows) && raw.rows.length && raw.rows.length <= 32 && Array.isArray(data.answers), '报告内容无效');
  ensure(typeof raw.id === 'string' && /^[a-f\d-]{36}$/i.test(raw.id) && typeof raw.created === 'string' && Number.isFinite(Date.parse(raw.created)), '报告编号或日期异常');
  const models = raw.rows.map(r => {
    ensure(typeof r?.model === 'string' && /^model-[0-9a-f]{20}$/.test(r.model) && label(r.name) && label(r.engine), '报告中的模型信息无效');
    return { id: r.model, name: label(r.name), engine: label(r.engine), quant: label(r.quant), sizeBytes: safeNumber(r.sizeBytes) };
  });
  ensure(new Set(models.map(m => m.id)).size === models.length, '模型重复');
  const hardware = { driver: label(raw.hardware?.driver), cpu: label(raw.hardware?.cpu), ...pick(raw.hardware, ['totalMiB', 'ramMiB']) };
  const job = create({ ...config, version: raw.version }, { gpu: label(raw.gpu), hardware }, models);
  job.source = raw.source;
  if (job.mode === 'harness') {
    ensure(raw.harnessEngine === 'dsh' && typeof raw.dshVersion==='string' &&
      /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]{1,32})?$/.test(raw.dshVersion), 'DSH 版本无效');
    job.dshVersion=raw.dshVersion;
  }
  job.imported = true;
  ensure(!raw.sourceId || (typeof raw.sourceId === 'string' && /^[a-f\d-]{36}$/i.test(raw.sourceId)), '报告来源编号异常');
  job.sourceId = raw.sourceId || raw.id;
  job.created = new Date(raw.created).toISOString();
  const tasks = new Map(select(job).map(q => [q.id, q]));
  const seen = new Set();
  const answers = data.answers.map(a => {
    const q = tasks.get(a?.question);
    const key = a?.model + ':' + a?.question;
    ensure(q && models.some(m => m.id === a.model) && !seen.has(key), '报告包含未知或重复题目');
    seen.add(key);
    ensure((['ok', 'timeout', 'error'].includes(a.status) || (q.ctxTarget && a.status === 'unsupported')) &&
      typeof a.output === 'string' && a.output.length <= 32768,
      '答卷格式不正确');
    const clean = { model: a.model, question: q.id, status: a.status, output: a.output,
      error: label(a.error), finishReason: label(a.finishReason),
      ...pick(a, ['elapsedMs', 'tps', 'promptTps', 'ttftMs']), ...checkedUsage(job,q,a,a.harness?.turns) };
    ensure(a.notSent==null || typeof a.notSent==='boolean','未发送标记无效');
    ensure(!a.notSent || (q.ctxTarget && ['error','timeout'].includes(a.status)),'未发送请求不能包含推理结果');
    if (q.category!=='harness' || staged(q)) {
      ensure(a.inputTruncated==null || typeof a.inputTruncated==='boolean','输入截断标识无效');
      if (a.inputTruncated!=null) clean.inputTruncated=a.inputTruncated;
    }
    if (q.category==='harness' && staged(q)) {
      if (q.group==='control' || v8(q)) {
        ensure(a.trial===q.trial && a.seed===sampling(q.trial).seed,'缺少或不匹配的试次序号或种子');
        if (a.status==='ok') ensure(['stop','length','max_tokens'].includes(a.finishReason),'缺少有效结束原因');
      }
      ensure((a.trial==null || a.trial===q.trial) && (a.seed==null || a.seed===sampling(q.trial).seed),
        '独立测试序号或种子不匹配');
      ensure(a.limitReason==null || (['calls','output'].includes(a.limitReason) &&
        ['length','max_tokens'].includes(clean.finishReason)), '调用上限标记无效');
      if (a.limitReason) clean.limitReason=a.limitReason;
      if (v7(q)) {
        const cut=['length','max_tokens'].includes(clean.finishReason);
        ensure(!cut || (clean.limitReason && a.harness), '截断记录缺少原因或工具轨迹');
        if (clean.limitReason==='output') {
          ensure(Number.isSafeInteger(a.limitStep) && Number.isSafeInteger(a.limitRound),'缺少输出截断位置');
          clean.limitStep=a.limitStep;
          clean.limitRound=a.limitRound;
        } else ensure(a.limitStep==null && a.limitRound==null,'只有输出上限才能记录截断位置');
      }
    }
    // A response may have a complete tool log but be unscorable (e.g.
    // clipped input). Preserve and sanitize that log on every round trip.
    if (q.category==='harness' && (a.status==='ok' || a.harness!=null)) {
      const h=a.harness;
      ensure(h && Number.isInteger(h.turns) && h.turns>0 && h.turns<=budget(q) &&
        Array.isArray(h.events) && h.events.length<=eventLimit(q),'Harness 运行轨迹无效');
      clean.harness={turns:h.turns,events:h.events.map(e=>{
        ensure(typeof e?.tool==='string' && e.tool.length<=64 && typeof e.path==='string' &&
          e.path.length<=250 && typeof e.ok==='boolean','Harness 工具记录无效');
        const event={tool:e.tool,path:e.path,ok:e.ok};
        if (v8(q) && e.ambiguous!=null) {
          ensure((e.tool==='write_json' || v9(q)) && typeof e.ambiguous==='boolean','工具参数标记无效');
          if (e.ambiguous) event.ambiguous=true;
        }
        if (numbered(q)) {
          ensure(Number.isInteger(e.round) && e.round>=1 && e.round<=(q.turns?.length||1) &&
            Number.isInteger(e.step) && e.step>=1 && e.step<=h.turns,'工具调用轮次无效');
          Object.assign(event,{round:e.round,step:e.step});
          if (e.tool==='search_files') {
            if (current(q) && e.ok) ensure(typeof e.query==='string' && e.query.length<=256,'检索参数无效');
            event.query=label(e.query,256);
          }
          if (e.tool==='edit_file') {
            ensure([e.before,e.after].every(v=>typeof v==='string' && v.length<=4096),'编辑内容无效');
            Object.assign(event,{before:e.before,after:e.after});
          }
          if (e.tool==='run_checks' && e.ok) {
            ensure(typeof e.passed==='boolean' && Array.isArray(e.failures) && e.failures.length<=16 &&
              e.failures.every(f=>typeof f==='string' && f.length<=512),'静态检查记录无效');
            Object.assign(event,{passed:e.passed,failures:e.failures});
          }
        }
        if (e.tool==='write_json' && e.ok) {
          ensure(e.value && typeof e.value==='object' && JSON.stringify(e.value).length<=4096,'写入内容无效');
          event.value=e.value;
        }
        return event;
      })};
      if (q.turns) {
        ensure(Array.isArray(h.responses) && h.responses.length<=q.turns.length &&
          h.responses.every(s=>typeof s==='string' && s.length<=32768),'多轮回复无效');
        clean.harness.responses=h.responses;
      } else if (v7(q)) {
        ensure(h.responses==null || (Array.isArray(h.responses) && !h.responses.length),
          '单轮记录不能含额外回复');
      }
      // Empty or truncated answers can be genuine zeroes. Never promote an
      // impossible transcript to a completed attempt with a positive score.
      const cut=['length','max_tokens'].includes(clean.finishReason);
      if (v7(q) && cut) {
        const issue=cutoffError(q,clean);
        ensure(!issue,issue);
      } else if (current(q) && (h.events.length || v7(q)) && !cut) {
        const issue=evidenceError(q,clean.harness,toolNames(q),budget(q),true) ||
          (v7(q) && operationsError(q,clean.harness));
        ensure(!issue,issue);
        if (v7(q) && q.turns) ensure(clean.harness.responses.length===q.turns.length,
          '未截断的记录缺少对话轮次');
        if (q.turns && (q.group==='control' || v8(q)))
          ensure(clean.harness.responses.at(-1)===clean.output,'末轮答复与交卷不一致');
      }
    }
    if (q.ctxTarget) {
      ensure(a.inputTruncated == null || typeof a.inputTruncated === 'boolean', '输入截断标识无效');
      ensure(a.preparedTokens == null || (Number.isSafeInteger(a.preparedTokens) && a.preparedTokens > 0 &&
        a.preparedTokens <= q.ctxTarget), '校准长度无效');
      clean.inputTruncated = !!a.inputTruncated;
      clean.preparedTokens = a.preparedTokens ?? null;
      if (a.status === 'unsupported') {
        ensure(!a.output && !a.telemetry && !a.failedAttempts?.length && clean.inputTokens == null && clean.tokens == null,
          '跳过档位不能包含推理记录');
      } else {
        clean.runtime = runtime(a.runtime);
        const key = raw.source === 'luma' ? 'ctx' : 'requestedCtx';
        for (const field of ['ctx','requestedCtx']) {
          ensure(a.runtime?.[field]==null || a.runtime[field]===q.ctxTarget, '运行参数与专项档位不匹配');
        }
        ensure(clean.runtime[key] === q.ctxTarget && (q.ctxTarget < 1048576 || (raw.source === 'luma' &&
          models.find(m=>m.id===a.model).engine==='llama' && clean.runtime.ngl>0)),
          '运行参数与专项档位不匹配');
        if (a.notSent) {
          ensure(a.status !== 'ok' && !a.telemetry && !a.output && clean.inputTokens == null && clean.tokens == null,
            '未发送请求不能包含推理结果');
          clean.notSent = true;
        }
      }
    }
    if (a.telemetry !== undefined) {
      clean.telemetry = readTelemetry(a.telemetry, config.timeout, ensure);
      ensure(clean.elapsedMs == null || clean.telemetry.durationMs + 5 >= clean.elapsedMs,
        '采样时段短于请求时间');
    }
    if (raw.version !== legacyVersion) {
      ensure(a.finishReason == null || typeof a.finishReason === 'string', '异常终止标记');
      ensure(clean.ttftMs == null || clean.elapsedMs == null || clean.ttftMs <= clean.elapsedMs, '首字延迟超过整轮时间');
    }
    if (a.failedAttempts !== undefined) {
      ensure(Array.isArray(a.failedAttempts), '重试记录无效');
      clean.failedAttempts = a.failedAttempts.map(attempt => {
        ensure(['error', 'timeout'].includes(attempt?.status), '失败记录状态无效');
        return { status: attempt.status, elapsedMs: safeNumber(attempt.elapsedMs), error: label(attempt.error),
          ...checkedUsage(job,q,attempt) };
      });
    }
    evaluateAnswer(q, clean, job.version);
    return clean;
  });
  for (const [i, row] of job.rows.entries()) {
    const source = raw.rows[i];
    row.metrics = pick(source.metrics, ['loadMs', 'vramMiB', 'ramMiB', 'gpuPct']);
    row.runtime = runtime(source.runtime);
    ensure(row.metrics.gpuPct == null || row.metrics.gpuPct <= 100, 'GPU 利用率异常');
    for (const field of ['ctx','requestedCtx']) {
      ensure(source.runtime?.[field]==null || source.runtime[field]===job.ctx, '实测上下文与任务配置不匹配');
    }
    row.error = label(source.error);
    const list = answers.filter(a => a.model === row.model);
    if (job.mode === 'context') {
      delete row.runtime;
      for (const target of job.tiers) {
        const group = list.filter(a => a.question.startsWith('ctx-' + target + '-'));
        const ok = group.filter(a => a.status === 'ok');
        ensure(new Set(ok.map(a => JSON.stringify(a.runtime))).size <= 1 &&
          (!group.some(a => a.status === 'unsupported') || group.every(a => a.status === 'unsupported')),
          '同档位运行配置或状态不一致');
      }
    }
    validateWindows(list, ensure);
    summarize(row, list, job);
    row.status = row.done === row.total && list.every(a => ['ok','unsupported'].includes(a.status)) ? 'completed' : 'incomplete';
  }
  job.done = answers.length;
  job.status = job.rows.every(r => r.status === 'completed') ? 'completed' :
    raw.status === 'cancelled' ? 'cancelled' : 'incomplete';
  return { job, answers };
}
module.exports = { create, importedReport };
