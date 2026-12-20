'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { bankFor } = require('../src/suite.cjs');
const { operations, rulesFor } = require('../src/projects.cjs');
const { makeValidator } = require('../src/runtime-checks.cjs');

// Exercise only the virtual editor and the public pass/fail result. Every
// candidate starts from the question's original files, including whitespace.
function grader(number, v4 = false) {
  const id = `harness-${number}`;
  const q = bankFor().harness.find(item => item.id === id);
  assert.ok(q, id);
  const rules = rulesFor(v4 ? { ...q, harnessV4: true } : q);
  const validate = !v4 && makeValidator([q]);
  return (...edits) => {
    const files = new Map(Object.entries(q.files));
    const tools = operations(files, rules, createHash);
    assert.equal(tools.run_checks().passed, false, `${id} 初始文件`);
    for (const [path, before, after] of edits) tools.edit_file({ path, before, after });
    const ok = tools.run_checks().passed;
    if (ok && validate) {
      const result = validate(q.id, files);
      if (result) assert.ok(result.passed && result.cases>0, id+' runtime');
    }
    return ok;
  };
}

test('25 · 秒与毫秒换算分别接受等值常量，拒绝错误倍率和非法分隔符', () => {
  const check = grader(25);
  const api = n => ['api/metrics.py', '"ttft_ms": elapsed_ms', `"ttft_s": elapsed_ms / ${n}`];
  const web = n => ['web/latency.ts', 'row.ttft_ms', `row.ttft_s * ${n}`];
  assert.equal(grader(25, true)(api('1_000'), web('1000')), false, 'v4');
  for (const n of ['1000', '1_000', '1e3']) {
    assert.equal(check(api(n), web('1000')), true, `Python ${n}`);
    assert.equal(check(api('1000'), web(n)), true, `TypeScript ${n}`);
  }
  for (const n of ['100', '1e-3', '1__000', '1_000_', '1e_3']) {
    assert.equal(check(api(n), web('1000')), false, `Python ${n}`);
    assert.equal(check(api('1000'), web(n)), false, `TypeScript ${n}`);
  }
  assert.equal(check(api('1e3'), web('1_000'), ['web/latency.ts', 'string, number', 'string,  number']), false);
});

function checkScope(number, fixes, whitespaceEdits) {
  const check = grader(number);
  assert.equal(grader(number, true)(...fixes, whitespaceEdits[0]), true, 'v4');
  assert.equal(check(...fixes), true, '仅改指定位置');
  for (const edit of whitespaceEdits) {
    assert.equal(check(...fixes, edit), false, `${edit[0]} 额外改动空白`);
  }
}

test('26 · 比较运算符以外的空白必须保留', () => {
  checkScope(26, [
    ['archive/export.sql', '<= :hi', '< :hi'],
    ['cache/select.py', 'lo < r.t', 'lo <= r.t'],
  ], [
    ['archive/export.sql', 'FROM events', 'FROM  events'],
    ['cache/select.py', 'rows, lo', 'rows,  lo'],
    ['archive/export.sql', 't < :hi', 't  < :hi'],
    ['cache/select.py', 'lo <= r.t', 'lo <=  r.t'],
  ]);
});

test('27 · 媒体查询整数以外的空白必须保留', () => {
  checkScope(27, [
    ['web/cards.css', '768px', '759px'],
    ['web/chart.js', '699px', '759px'],
  ], [
    ['web/cards.css', 'gap: 24px', 'gap:  24px'],
    ['web/chart.js', 'stacked =', 'stacked  ='],
    ['web/cards.css', 'width: 759', 'width:  759'],
    ['web/chart.js', 'width: 759', 'width:  759'],
  ]);
});

test('28 · COUNT 允许列限定和标识符引号，拒绝错误表、字符串和无效引号', () => {
  const check = grader(28);
  const sql = column => ['reports/daily.sql', 'COUNT(*) AS total', `COUNT(${column}) AS sample_count`];
  const row = ['reports/map.py', 'row["total"]', 'row["sample_count"]'];
  assert.equal(grader(28, true)(sql('"watts"'), row), false, 'v4');
  for (const column of ['watts', '"watts"', 'readings.watts', 'readings."watts"', '"readings".watts', '"readings"."watts"']) {
    assert.equal(check(sql(column), row), true, column);
  }
  for (const column of ['*', 'DISTINCT watts', "'watts'", 'other.watts', '"readings.watts"', 'readings."watts', 'readings.."watts"']) {
    assert.equal(check(sql(column), row), false, column);
  }
  assert.equal(check(sql('readings.watts'), row, ['reports/daily.sql', 'GROUP BY', 'GROUP  BY']), false);
});

test('29 · 布尔默认值以外的空白必须保留', () => {
  checkScope(29, [
    ['cli/main.py', 'default=False', 'default=True'],
    ['jobs/defaults.json', '"resume":false', '"resume":true'],
  ], [
    ['cli/main.py', 'action=argparse', 'action = argparse'],
    ['jobs/defaults.json', '"parallel":2', '"parallel": 2'],
    ['cli/main.py', 'default=True', 'default= True'],
    ['jobs/defaults.json', '"resume":true', '"resume": true'],
  ]);
});

test('54 · 轮次必须用十进制整数格式左补零至至少三位', () => {
  const check = grader(54);
  const name = format => ['archive/names.py', 'round.json', `round-{n:${format}}.json`];
  assert.equal(grader(54, true)(name('0=3d')), false, 'v4');
  for (const format of ['03d', '0=3d', '0>3d']) assert.equal(check(name(format)), true, format);
  for (const format of ['3d', '03', '03f', '02d', '0<3d', '0=>3d']) {
    assert.equal(check(name(format)), false, format);
  }
  assert.equal(check(name('0>3d'), ['archive/names.py', 'device, n', 'device,  n']), false);
});

test('55 · MiB 除数接受十六进制，仍校验整数形式和乘法前的类型提升', () => {
  const check = grader(55);
  const cast = ['memory/estimate.cpp', 'count * size', 'static_cast<std::uint64_t>(count) * size'];
  const divisor = n => ['web/units.js', '1000000', n];
  assert.equal(grader(55, true)(cast, divisor('0x100000')), false, 'v4');
  for (const n of ['1048576', '0x100000']) assert.equal(check(cast, divisor(n)), true, n);
  for (const n of ['0x100001', '0x10_0000', '1_048_576', '0x100000n', '0x10000g']) {
    assert.equal(check(cast, divisor(n)), false, n);
  }
  const late = ['memory/estimate.cpp', 'count * size', 'static_cast<std::uint64_t>(count * size)'];
  assert.equal(check(late, divisor('0x100000')), false);
  assert.equal(check(cast, divisor('0x100000'), ['web/units.js', 'bytes /', 'bytes  /']), false);
});

test('60 · 严格比较可交换操作数，保留零值、分支和空格风格', () => {
  const check = grader(60);
  const python = ['monitor/avg.py', 'if w]', 'if w is not None]'];
  const cells = expression => ['monitor/cells.js', "w ? String(w) : '—'", expression];
  assert.equal(grader(60, true)(python, cells("null === w ? '—' : String(w)")), false, 'v4');
  for (const condition of ['w === null', 'null === w']) {
    assert.equal(check(python, cells(`${condition} ? '—' : String(w)`)), true, condition);
  }
  for (const condition of ['null == w', 'null !== w', 'null===w', 'undefined === w']) {
    assert.equal(check(python, cells(`${condition} ? '—' : String(w)`)), false, condition);
  }
  assert.equal(check(python, cells("null === w ? String(w) : '—'")), false);
  assert.equal(check(cells("null === w ? '—' : String(w)")), false);
});
