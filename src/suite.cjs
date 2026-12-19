'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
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
const bank = { questions, practical: read('practical'), vision: read('vision') };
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
const version = '1.0-' + sha([questions, categories, settings, 'strict-v1', 'perf-v1']).slice(0, 10);

function options(input) {
  const { profile, mode, ctx = 8192, timeout = 180, thinking = false } = input;
  const repeats = mode === 'performance' ? input.repeats ?? 3 : 1;
  ensure(profiles.some(p => p.id === profile), '未知的显卡分组');
  ensure(['quick', 'standard', 'deep', 'performance'].includes(mode), '未知的评测模式');
  ensure(Number.isInteger(ctx) && ctx >= (mode === 'performance' ? 2048 : 8192) && ctx <= 131072, '上下文长度无效');
  ensure(Number.isInteger(timeout) && timeout >= 10 && timeout <= 1800, '单题时限应为 10–1800 秒');
  ensure(typeof thinking === 'boolean' && Number.isInteger(repeats) && repeats >= 1 && repeats <= 5, '评测参数无效');
  return { profile, mode, ctx, timeout, thinking, repeats };
}

function select(job) {
  if (job.mode === 'performance') {
    // The nominal context window reserves space for the chat template and generation.
    return [128, 1024, 4096, 8192, 16384, 32768, 65536, 131072]
      .filter(n => n <= job.ctx)
      .flatMap(n => Array.from({ length: job.repeats }, (_, i) => ({
        id: 'perf-' + n + '-' + (i + 1), target: n, trial: i + 1,
      })));
  }
  return questions.filter(q => {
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

function grade(q, answer) {
  const out = String(answer).trim();
  if (q.type === 'json') {
    try { return isDeepStrictEqual(JSON.parse(out), q.answer) ? 100 : 0; }
    catch { return 0; }
  }
  if (q.type === 'number') {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(out)) return 0;
    const target = Number(q.answer);
    return Number.isFinite(target) && Math.abs(Number(out) - target) <= (q.tolerance ?? 1e-8) ? 100 : 0;
  }
  if (q.type === 'choice') return out.toUpperCase() === q.answer ? 100 : 0;
  return [q.answer].flat().some(a => String(a).trim() === out) ? 100 : 0;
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
  const metrics = row.metrics;
  row.done = answers.length;
  metrics.success = answers.length ? round(ok.length / answers.length * 100) : null;
  for (const key of ['ttftMs', 'tps', 'promptTps', 'elapsedMs']) metrics[key] = median(ok.map(a => a[key]));
  row.categories = {};
  row.score = row.performance = null;
  if (job.mode === 'performance') {
    metrics.scenarios = [...new Set(answers.map(a => a.question.split('-')[1]))].map(target => {
      const sample = ok.filter(a => a.question.split('-')[1] === target);
      const summarizeKey = key => {
        const values = sample.map(a => a[key]).filter(Number.isFinite);
        return { median: median(values), min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null };
      };
      return { target: Number(target), count: sample.length, input: summarizeKey('inputTokens'),
        ttft: summarizeKey('ttftMs'), speed: summarizeKey('tps'), prefill: summarizeKey('promptTps') };
    });
    return;
  }
  const per = row.total / categories.length;
  let sum = 0;
  for (const c of categories) {
    const scores = ok.filter(a => byId.get(a.question)?.category === c.id).map(a => a.score);
    if (scores.length !== per) continue;
    const value = mean(scores);
    row.categories[c.id] = round(value);
    sum += value * c.weight / 100;
  }
  if (ok.length === row.total) row.score = round(sum);
}

module.exports = { profiles, detect, categories, bank, version, options, settings, select, prompt,
  grade, summarize, ensure, InputError, sha };
