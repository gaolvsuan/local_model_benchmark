'use strict';
// Only small fixtures, never execute code from the prompts or model outputs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { win32 } = require('node:path');
const { grade } = require('../src/suite.cjs');
const questions = require('../datasets/local.json');

const encode = value => typeof value === 'string' ? value : JSON.stringify(value);
function check(index, expected, wrong) {
  const q = questions[index - 1];
  assert.equal(grade(q, encode(expected)), 100, q.id + ' 正例');
  assert.equal(grade(q, encode(wrong)), 0, q.id + ' 错例');
  assert.equal(grade(q, '答案是 ' + encode(expected)), 0, q.id + ' 多余文本');
}

test('本地专题的编号连续，题干唯一，5 个主题各 4 题', () => {
  assert.equal(questions.length, 20);
  const topics = new Map();
  assert.equal(new Set(questions.map(q => q.prompt)).size, 20);
  questions.forEach((q, i) => {
    assert.equal(q.id, 'local-' + String(i + 1).padStart(2, '0'));
    assert.equal(q.category, 'local');
    assert.ok(['easy', 'medium', 'hard'].includes(q.difficulty));
    assert.ok(['json', 'number', 'exact'].includes(q.type));
    assert.ok(q.topic.trim() && q.prompt.includes('仅输出'));
    topics.set(q.topic, (topics.get(q.topic) || 0) + 1);
  });
  assert.deepEqual([...topics.values()], [4, 4, 4, 4, 4]);
});

test('显存预算计入量化元数据、共享开销、逐会话 KV 及层数上限', () => {
  const layers = (budget, fixed) => Math.min(40, Math.floor((budget - fixed) / 320));
  check(1, { desktop: layers(16384, 2816), laptop: layers(8192, 1536) }, { laptop: 20, desktop: 42 });
  const count = 2097152;
  check(2, (count / 2 + count / 128 * (2 + 2)) / 1024, count / 2 / 1024);
  const versions = [['Q4_A', 5010, 79], ['Q5_B', 6200, 83], ['Q6_C', 6220, 86], ['Q5_D', 6150, 83]];
  const best = versions.filter(([, size]) => size <= 6200)
    .sort((a, b) => b[2] - a[2] || a[1] - b[1])[0];
  check(3, best[0], 'Q5_B');
  const each = 128 + 12288 * 96 / 1024;
  check(4, Math.floor((16384 - 9728 - 640) / each), 5);
});

test('上下文预算含模板与输出，前缀按块，重试按实际用量，KV 按 KV 头', () => {
  check(5, 2 ** 17 - 920 - 420 - 132 - 1600, 129600);
  const before = [8, 6, 2, 4, 1, 3, 5, 7, 9, 2, 2, 2];
  const now = [8, 6, 2, 4, 1, 3, 0, 7, 9, 2, 2, 2, 5];
  const mismatch = now.findIndex((v, i) => v !== before[i]);
  check(6, now.length - Math.floor(mismatch / 4) * 4, now.length - mismatch);
  const usage = { fresh: 0, generated: 0, total: 0 };
  for (const [input, cached, generated] of [[1200, 800, 35], [1200, 1000, 90]]) {
    usage.fresh += input - cached;
    usage.generated += generated;
    usage.total += input + generated;
  }
  check(7, usage, { fresh: 200, generated: 90, total: 1290 });
  const perLayer = 8 * 128 * 2 * 2;
  check(8, perLayer * 32 * (256 * 1024) / 2 ** 30, 128);
});

test('功率积分按时间加权，温度缺测中断，能效用总量，解码速度扣首 token', () => {
  const watts = [80, 120, (120 + 100) / 2, 100, 90];
  check(9, watts.slice(1).reduce((sum, w, i) => sum + (watts[i] + w) / 2, 0), 390);
  const temp = [84, 86, 87, null, 88, 84, 85, 87, 86, 90];
  check(10, temp.findIndex((_, i) => i >= 2 && temp.slice(i - 2, i + 1).every(t => t >= 85)), 4);
  check(11, ((240 + 240) / (120 + 200)).toFixed(1), (240 / 120 + 240 / 200) / 2);
  assert.equal(grade(questions[10], '1.50'), 0);
  check(12, (101 - 1) * 1000 / (2800 - 300), 40.4);
});

test('Windows 路径、日志白名单、离线依赖和资料筛选', () => {
  const file = 'D:\\离线推理\\profiles\\lab\\chat.json';
  const target = win32.resolve(win32.dirname(file), '..\\..\\weights\\中文 助手\\agent-q4.gguf');
  check(13, target, target.replace(' ', ''));
  const log = JSON.parse(questions[13].prompt.split('\n').at(-1));
  const exported = { file: win32.basename(log.path), ms: log.ms, model: log.model };
  check(14, exported, { ...exported, session: log.session });
  const flows = [['A', false, true], ['B', true, true], ['C', true, false], ['D', true, true]];
  check(15, flows.filter(([, local, ready]) => local && ready).map(([id]) => id), ['B', 'C', 'D']);
  const rows = questions[15].prompt.split('\n').slice(1).map(line => line.split(' '));
  const row = rows.filter(([, site, status, date]) =>
    site === '北区' && status === '已批准' && date <= '2026-03-15')
    .sort((a, b) => b[3].localeCompare(a[3]))[0];
  check(16, { days: Number(row[5]), source: row[0] }, { source: row[0], days: 99 });
});

test('快照乱序、切片边界、模型切换排队、分设备匹配服务日志', () => {
  const events = questions[16].prompt.split('\n').slice(1, -1).map(line => line.split('|'));
  const snapshot = events.filter(([id, , value]) => id === 'A' && value !== '[DONE]')
    .sort((a, b) => Number(b[1]) - Number(a[1]))[0];
  check(17, snapshot[2], '离线模');
  const pick = n => [0, 1, 2, 3].slice(-n);
  check(18, { zero: pick(0), two: pick(2) }, { zero: [], two: [2, 3] });
  let clock = 0;
  let model = 'X';
  const tasks = [[0, 'X', 5], [2, 'Y', 3], [4, 'Y', 2], [15, 'X', 1]];
  const times = tasks.map(([arrival, next, seconds]) => {
    clock = Math.max(clock, arrival) + (model === next ? 0 : 4) + seconds;
    model = next;
    return clock;
  });
  check(19, times, [5, 12, 14, 19]);
  const start = new Map();
  const timesByDevice = { '4070': [], '5080': [] };
  for (const line of questions[19].prompt.split('\n').slice(1)) {
    const [gpu, request, event, ms] = line.split('|');
    const key = gpu + '/' + request;
    if (event === 'start') start.set(key, Number(ms));
    if (event === 'ok') timesByDevice[gpu].push(Number(ms) - start.get(key));
  }
  const mean = values => values.reduce((sum, v) => sum + v, 0) / values.length;
  check(20, Object.fromEntries(Object.entries(timesByDevice).map(([gpu, t]) => [gpu, mean(t)])),
    { '4070': 155, '5080': 160 });
});
