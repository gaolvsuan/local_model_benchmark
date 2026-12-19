'use strict';
const { randomUUID } = require('node:crypto');
const { options, version, ensure, grade, summarize, select, detect } = require('./suite.cjs');

function newRow(item, total) {
  return { model: item.id, name: item.name, engine: item.engine, quant: item.quant || '',
    sizeBytes: item.sizeBytes, done: 0, total, status: 'waiting', score: null,
    performance: null, categories: {}, metrics: {} };
}
function create(config, machine, models) {
  const total = select(config).length;
  return { ...config, id: randomUUID(), source: 'luma', created: new Date().toISOString(), version,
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
  ensure(raw && raw.version === version && ['completed', 'incomplete', 'cancelled'].includes(raw.status),
    '只可导入版本相同且已结束的评测');
  const config = options(raw);
  ensure(['luma', 'external'].includes(raw.source), '请使用从工作台或独立服务导出的报告');
  ensure(detect(raw.gpu) === config.profile, '报告中的显卡与分组不符');
  ensure(Array.isArray(raw.rows) && raw.rows.length && raw.rows.length <= 32 && Array.isArray(data.answers), '报告内容无效');
  ensure(typeof raw.id === 'string' && /^[a-f\d-]{36}$/i.test(raw.id) && Number.isFinite(Date.parse(raw.created)), '报告编号或日期异常');
  const models = raw.rows.map(r => {
    ensure(/^model-[0-9a-f]{20}$/.test(r?.model) && label(r.name) && label(r.engine), '报告中的模型信息无效');
    return { id: r.model, name: label(r.name), engine: label(r.engine), quant: label(r.quant), sizeBytes: safeNumber(r.sizeBytes) };
  });
  ensure(new Set(models.map(m => m.id)).size === models.length, '模型重复');
  const hardware = { driver: label(raw.hardware?.driver), cpu: label(raw.hardware?.cpu), ...pick(raw.hardware, ['totalMiB', 'ramMiB']) };
  const job = create(config, { gpu: label(raw.gpu), hardware }, models);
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
    return { model: a.model, question: q.id, status: a.status, output: a.output,
      error: label(a.error), finishReason: label(a.finishReason), score: !q.target && a.status === 'ok' ? grade(q, a.output) : null,
      ...pick(a, ['elapsedMs', 'tps', 'promptTps', 'ttftMs', 'tokens', 'inputTokens']) };
  });
  for (const [i, row] of job.rows.entries()) {
    const source = raw.rows[i];
    row.metrics = pick(source.metrics, ['loadMs', 'vramMiB', 'ramMiB', 'gpuPct']);
    row.runtime = { ...pick(source.runtime, ['ctx', 'ngl', 'threads', 'requestedCtx']),
      kvType: label(source.runtime?.kvType), build: label(source.runtime?.build), mode: label(source.runtime?.mode) };
    row.error = label(source.error);
    const list = answers.filter(a => a.model === row.model);
    summarize(row, list, job);
    row.status = row.done === row.total && list.every(a => a.status === 'ok') ? 'completed' : 'incomplete';
  }
  job.done = answers.length;
  job.status = job.rows.every(r => r.status === 'completed') ? 'completed' :
    raw.status === 'cancelled' ? 'cancelled' : 'incomplete';
  return { job, answers };
}
module.exports = { create, importedReport };
