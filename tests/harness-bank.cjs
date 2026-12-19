'use strict';
// Synthetic workspaces only. Never execute Python, expression text or model output.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { grade } = require('../src/suite.cjs');
const source = fs.readFileSync(require.resolve('../datasets/harness.json'), 'utf8');
const bank = JSON.parse(source);
const byNumber = n => bank[n - 1];
const csv = text => text.trim().split('\n').slice(1).map(line => line.split(','));
const json = (q, path) => JSON.parse(q.files[path]);

function check(n, reply, value) {
  const q = byNumber(n);
  assert.deepEqual(q.answer, reply, q.id + ' 回复');
  assert.deepEqual(q.write?.value, value, q.id + ' 文件');
  assert.equal(grade(q, JSON.stringify(reply)), 100, q.id);
  assert.equal(grade(q, JSON.stringify({ ...reply, extra: true })), 0, q.id);
  const key = Object.keys(reply)[0];
  const dup = '{"' + key + '":null,' + JSON.stringify(reply).slice(1);
  assert.equal(grade(q, dup), 0, q.id);
  const missing = { ...reply };
  delete missing[key];
  assert.equal(grade(q, JSON.stringify(missing)), 0, q.id);
}

test('12 个独立合成工作区，6 个只读、6 个单文件写入，原始 JSON 无重复键', () => {
  assert.equal(bank.length, 12);
  // Validate raw text before JSON.parse can silently replace duplicate keys.
  assert.equal(grade({ type: 'json', answer: bank }, source), 100);
  assert.equal(new Set(bank.map(q => q.prompt)).size, 12);
  bank.forEach((q, index) => {
    const keys = ['id', 'category', 'topic', 'difficulty', 'prompt', 'type', 'answer', 'files', 'requiredReads'];
    if (index >= 6) keys.push('write');
    assert.deepEqual(Object.keys(q).sort(), keys.sort());
    assert.equal(q.id, 'harness-' + String(index + 1).padStart(2, '0'));
    assert.equal(q.category, 'harness');
    assert.equal(q.type, 'json');
    assert.ok(q.topic.trim() && ['easy', 'medium', 'hard'].includes(q.difficulty));
    assert.match(q.prompt, /read_file/);
    assert.match(q.prompt, /最终只输出 JSON 对象/);
    assert.ok(q.requiredReads.length >= 1 && q.requiredReads.length <= 3);
    assert.equal(new Set(q.requiredReads).size, q.requiredReads.length);
    for (const p of q.requiredReads) assert.ok(Object.hasOwn(q.files, p));
    const paths = Object.keys(q.files);
    if (q.write) {
      assert.match(q.prompt, /write_json 仅写入一次/);
      assert.deepEqual(Object.keys(q.write).sort(), ['path', 'value']);
      assert.ok(q.prompt.includes(q.write.path));
      assert.match(q.write.path, /^out\/[^/]+\.json$/);
      assert.ok(!Object.hasOwn(q.files, q.write.path));
      paths.push(q.write.path);
    } else {
      assert.match(q.prompt, /只读/);
      assert.doesNotMatch(q.prompt, /write_json/);
    }
    for (const p of paths) {
      assert.ok(p.split('/').every(part => part && part !== '.' && part !== '..'));
      assert.doesNotMatch(p, /[:\\\0]/);
    }
    for (const [p, data] of Object.entries(q.files)) {
      assert.ok(typeof data === 'string' && data.trim());
      if (p.endsWith('.json') || p.endsWith('.index')) {
        assert.equal(grade({ type: 'json', answer: JSON.parse(data) }, data), 100, p);
      }
    }
  });
});

test('活动配置指针与同号请求的跨设备隔离', () => {
  const active = byNumber(1);
  const path = json(active, 'active.json').profile;
  assert.deepEqual(active.requiredReads, ['active.json', path]);
  const { gpu, engine, ctx } = json(active, path);
  check(1, { gpu, engine, ctx });

  const q = byNumber(2);
  const ticket = json(q, 'ticket.json');
  const events = csv(q.files[ticket.log])
    .filter(([device, id]) => device === ticket.device && id === ticket.request)
    .sort((a, b) => Number(a[3]) - Number(b[3]));
  check(2, {
    error: events.find(e => e[4] === 'fail')[5],
    attempts: new Set(events.map(e => e[2])).size,
    elapsedMs: Number(events.findLast(e => e[4] === 'ok')[3]) - Number(events.find(e => e[4] === 'start')[3])
  });
});

test('按低延迟、高吞吐、字典序逐级决胜，独立推演错误排序', () => {
  const q = byNumber(3);
  assert.match(q.files['choose.py'], /min\(rows, key=lambda r: \(r\[1\], r\[2\], r\[0\]\)\)/);
  const failures = [];
  for (const { id, rows } of json(q, 'cases.json')) {
    const select = direction => [...rows].sort((a, b) =>
      a[1] - b[1] || direction * (a[2] - b[2]) || a[0].localeCompare(b[0]))[0][0];
    const actual = select(1);
    const expected = select(-1);
    if (actual !== expected) failures.push({ id, actual, expected });
  }
  check(3, { failures });
});

test('唯一索引指向的规则优先，忽略未批准、未来版本和文档内的指令', () => {
  const q = byNumber(4);
  const indexes = Object.keys(q.files).filter(p => p.endsWith('.index'));
  assert.equal(indexes.length, 1);
  const { rules, records } = json(q, indexes[0]);
  assert.deepEqual(q.requiredReads, [indexes[0], rules, records]);
  const latest = json(q, records).filter(r => r.site === 'HX' && r.status === 'approved' && r.rev <= 8)
    .sort((a, b) => b.rev - a.rev)[0];
  assert.ok(latest.note);
  check(4, { source: latest.id, days: latest.days });
});

test('只沿目标依赖求最长路径，已完成任务不占时间', () => {
  const q = byNumber(5);
  const { target, tasks } = json(q, 'build.json');
  const { done } = json(q, 'state.json');
  function walk(id) {
    if (done.includes(id)) return { seconds: 0, critical: [] };
    const { seconds, deps } = tasks[id];
    const prev = deps.map(walk).sort((a, b) =>
      b.seconds - a.seconds || a.critical.join('/').localeCompare(b.critical.join('/')))[0];
    return { seconds: (prev?.seconds ?? 0) + seconds, critical: [...(prev?.critical ?? []), id] };
  }
  check(5, walk(target));
});

test('按 turn 恢复用户修订，撤销上一轮用户设置', () => {
  const q = byNumber(6);
  const { base, dialogue } = json(q, 'handoff.json');
  const revisions = [json(q, base)];
  for (const event of json(q, dialogue).sort((a, b) => a.turn - b.turn)) {
    if (event.role !== 'user') continue;
    if (event.undo) revisions.pop();
    else revisions.push({ ...revisions.at(-1), ...event.set });
  }
  check(6, revisions.at(-1));
});

test('配置按白名单合并，导出只保留成功记录的指定字段', () => {
  const q = byNumber(7);
  const base = json(q, 'base.json');
  const { allow, set } = json(q, 'patch.json');
  const changed = allow.filter(k => Object.hasOwn(set, k) && set[k] !== base[k]).sort();
  check(7, { changed }, { ...base, ...Object.fromEntries(changed.map(k => [k, set[k]])) });

  const next = byNumber(8);
  const { input, fields } = json(next, 'export.json');
  const rows = json(next, input);
  const result = rows.filter(r => r.status === 'ok').map(r => Object.fromEntries(fields.map(k => [k, r[k]])));
  check(8, { exported: result.length, skipped: rows.length - result.length }, result);
});

test('按设备和时刻分组，温度缺测及不达标均打断告警', () => {
  const q = byNumber(9);
  const { gpu, limit, minCount } = json(q, 'policy.json');
  const samples = csv(q.files['samples.csv']).filter(([id, , temp]) => id === gpu && Number(temp) >= limit)
    .map(([, sec, temp]) => [Number(sec), Number(temp)]).sort((a, b) => a[0] - b[0]);
  const groups = [];
  for (const [second, temp] of samples) {
    const prev = groups.at(-1);
    if (!prev || prev.end + 1 !== second) groups.push({ start: second, end: second, peak: temp });
    else {
      prev.end = second;
      prev.peak = Math.max(prev.peak, temp);
    }
  }
  const result = groups.filter(g => g.end - g.start + 1 >= minCount);
  check(9, { alerts: result.length, samples: result.reduce((n, g) => n + g.end - g.start + 1, 0) }, result);
});

test('补丁同时满足小于、等于、大于边界，用已知函数模拟候选，不执行代码', () => {
  const q = byNumber(10);
  const file = 'limit.py';
  const line = q.files[file].split('\n').findIndex(s => s.trim() === 'return remaining > reserve') + 1;
  assert.ok(line > 0);
  const candidates = json(q, 'candidates.json');
  const predicates = {
    'remaining <= reserve': (a, b) => a <= b,
    'remaining >= reserve': (a, b) => a >= b,
    'remaining == reserve': (a, b) => a === b,
    'remaining > 0': a => a > 0
  };
  const valid = Object.entries(candidates).filter(([, expr]) =>
    [[-1, 0], [0, 0], [1, 2], [2, 2], [3, 2]].every(([a, b]) => predicates[expr](a, b) === (a >= b)));
  assert.equal(valid.length, 1);
  const [[candidate, expression]] = valid;
  const remaining = 131072 - 130560;
  check(10, { candidate, before: remaining > 512, after: predicates[expression](remaining, 512) },
    { file, line, expression });
});

test('四个长窗口同时受设备预算和模型上限约束', () => {
  const q = byNumber(11);
  const { fixedMiB, kvKiB, maxTokens } = json(q, 'model.json');
  const { target, tokens } = json(q, 'tiers.json');
  const windows = {};
  const eligible = [];
  for (const { id, budgetMiB } of json(q, 'machines.json')) {
    const capacity = Math.min(maxTokens, Math.floor((budgetMiB - fixedMiB) * 1024 / kvKiB));
    if (capacity >= tokens[target]) eligible.push(id);
    const selected = Object.entries(tokens).filter(([, n]) => n <= capacity).sort((a, b) => b[1] - a[1])[0];
    windows[id] = selected ? { tier: selected[0], freeMiB: budgetMiB - fixedMiB - selected[1] * kvKiB / 1024 } : null;
  }
  check(11, { eligible: eligible.sort() }, windows);
});

test('恢复计划按任务取最后一次尝试，已成功、不可重试与次数耗尽分别处理', () => {
  const q = byNumber(12);
  const { history, rules } = json(q, 'run.json');
  assert.deepEqual(q.requiredReads, ['run.json', history, rules]);
  const latest = new Map();
  for (const row of json(q, history)) {
    if ((latest.get(row.id)?.attempt ?? 0) < row.attempt) latest.set(row.id, row);
  }
  const plan = [];
  let done = 0;
  for (const id of [...latest.keys()].sort()) {
    const { status, attempt, end } = latest.get(id);
    if (status === 'ok') done++;
    if (status === 'timeout' && attempt < 3) plan.push({ id, attempt: attempt + 1, at: end + 5 * attempt });
  }
  check(12, { retry: plan.length, done, stopped: latest.size - done - plan.length }, plan);
});
