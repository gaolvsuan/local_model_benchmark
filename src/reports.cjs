'use strict';
const { randomUUID } = require('node:crypto');
const { readTelemetry, validateWindows } = require('./energy.cjs');
const { tokenFields } = require('./usage.cjs');
const { options, version, versions, legacyVersion, ensure, evaluateAnswer, summarize, select, detect } = require('./suite.cjs');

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

// Never reuse an imported task ID for the local primary key or execute imported settings.
// Only ingest answer fields we can display. Re-grade all objective answers locally.
function importedReport(data) {
  const raw = data?.job;
  ensure(!data?.demo && !raw?.demo && raw?.source !== 'demo' && !String(raw?.id).startsWith('demo-'),
    '演示报告不能导入正式评测');
  ensure(raw && versions.includes(raw.version) && ['completed', 'incomplete', 'cancelled'].includes(raw.status),
    '只可导入已支持题库版本的已结束评测');
  const config = options(raw);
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
    ensure(['ok', 'timeout', 'error'].includes(a.status) && typeof a.output === 'string' && a.output.length <= 32768,
      '答卷格式不正确');
    const clean = { model: a.model, question: q.id, status: a.status, output: a.output,
      error: label(a.error), finishReason: label(a.finishReason),
      ...pick(a, ['elapsedMs', 'tps', 'promptTps', 'ttftMs']), ...tokenFields(a) };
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
          ...tokenFields(attempt) };
      });
    }
    evaluateAnswer(q, clean, job.version);
    return clean;
  });
  for (const [i, row] of job.rows.entries()) {
    const source = raw.rows[i];
    row.metrics = pick(source.metrics, ['loadMs', 'vramMiB', 'ramMiB', 'gpuPct']);
    row.runtime = { ...pick(source.runtime, ['ctx', 'ngl', 'threads', 'requestedCtx']),
      kvType: label(source.runtime?.kvType), build: label(source.runtime?.build), mode: label(source.runtime?.mode) };
    ensure(row.metrics.gpuPct == null || row.metrics.gpuPct <= 100, 'GPU 利用率异常');
    ensure(row.runtime.ctx == null || row.runtime.ctx === job.ctx, '实测上下文与任务配置不匹配');
    row.error = label(source.error);
    const list = answers.filter(a => a.model === row.model);
    validateWindows(list, ensure);
    summarize(row, list, job);
    row.status = row.done === row.total && list.every(a => a.status === 'ok') ? 'completed' : 'incomplete';
  }
  job.done = answers.length;
  job.status = job.rows.every(r => r.status === 'completed') ? 'completed' :
    raw.status === 'cancelled' ? 'cancelled' : 'incomplete';
  return { job, answers };
}
module.exports = { create, importedReport };
