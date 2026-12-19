'use strict';
// Work with the synthetic source as text only. Never execute proposed patches.
const test = require('node:test');
const assert = require('node:assert/strict');
const { posix } = require('node:path');
const code = require('../datasets/harness-code.json');
const repair = require('../datasets/harness-repair.json');
const questions = [...code, ...repair];
const byId = n => questions.find(q => q.id === 'harness-' + n);
const parse = (n, path) => JSON.parse(byId(n).files[path]);
const rows = (s, sep = ',') => s.trim().split('\n').map(line => line.split(sep));

function patched(q, edits = q.edits) {
  const out = { ...q.files };
  for (const { path, before, after } of edits) {
    assert.ok(Object.hasOwn(out, path) && q.requiredReads.includes(path), q.id + ' ' + path);
    assert.equal(out[path].split(before).length, 2, q.id + ' unique literal: ' + before);
    out[path] = out[path].replace(before, () => after);
  }
  return out;
}

function check(n, answer, snippets) {
  const q = byId(n);
  assert.deepEqual(q.answer, answer, q.id + ' independent sample');
  const results = patched(q);
  assert.deepEqual(Object.keys(snippets).sort(), [...new Set(q.edits.map(e => e.path))].sort(), q.id);
  for (const [file, snippet] of Object.entries(snippets)) {
    for (const part of [snippet].flat()) {
      assert.ok(!q.files[file].includes(part), q.id + ' unchanged fixture: ' + part);
      assert.ok(results[file].includes(part), q.id + ' missing change: ' + part);
    }
  }
}

test('24 projects have distinct prompts, unique anchors, stable edit order and no redundant changes', () => {
  assert.equal(code.length, 12);
  assert.equal(repair.length, 12);
  assert.equal(new Set(questions.map(q => q.prompt)).size, 24);
  const cases = new Set();
  for (const [i, q] of questions.entries()) {
    const isCode = i < 12;
    assert.equal(q.id, 'harness-' + (isCode ? i + 25 : i + 37));
    assert.equal(q.category, 'harness');
    assert.equal(q.group, isCode ? 'code' : 'repair');
    assert.equal(q.type, 'json');
    assert.ok(['medium', 'hard'].includes(q.difficulty));
    assert.ok(q.topic.length && Object.keys(q.answer).length);
    assert.ok(q.requiredReads.length >= 2 && q.requiredReads.length <= 4);
    assert.equal(q.requiredReads.length, new Set(q.requiredReads).size);
    assert.match(q.prompt, /read_file.*edit_file.*run_checks.*最终只输出 JSON 对象/);
    if (!isCode) assert.match(q.prompt, /^先运行 run_checks/);
    for (const p of q.requiredReads) {
      assert.ok(q.prompt.includes(p) && q.files[p].length);
      assert.equal(posix.normalize(p), p);
      assert.ok(!posix.isAbsolute(p) && !p.startsWith('..'));
    }
    const paths = new Set(q.edits.map(e => e.path));
    assert.ok(paths.size >= (isCode ? 2 : 1) && paths.size <= 3);
    const fixed = patched(q);
    assert.deepEqual(patched(q, [...q.edits].reverse()), fixed);
    for (const p of paths) assert.ok(q.edits.filter(e => e.path === p).length <= 2);
    for (const [p, data] of Object.entries(fixed)) {
      if (p.endsWith('.json')) {
        JSON.parse(q.files[p]);
        JSON.parse(data);
      }
    }
    for (const e of q.edits) {
      assert.ok(e.before && e.after && e.error && e.test && !cases.has(e.test));
      cases.add(e.test);
      assert.notDeepEqual(patched(q, q.edits.filter(x => x !== e)), fixed, q.id + ' missing edit');
      const variants = [e.before, e.after, ...(e.alternatives || [])];
      assert.equal(new Set(variants).size, variants.length);
      for (const after of e.alternatives || []) {
        const edits = q.edits.map(x => x === e ? { ...e, after } : x);
        assert.deepEqual(patched(q, edits), patched(q, [...edits].reverse()));
      }
    }
  }
});

test('25–28: transport round trip, disjoint windows, layout threshold and nullable SQL data', () => {
  const wire = 1375 / 1000;
  check(25, { key:'ttft_s', wire, caption:Math.round(wire * 1000) + ' ms' }, {
    'api/metrics.py':'"ttft_s": elapsed_ms / 1000', 'web/latency.ts':'Math.round(row.ttft_s * 1000)',
  });
  const events = [['A',0],['B',59],['C',60],['D',105],['E',120]];
  const at = period => events.filter(([,t]) => Math.floor(t / 60) === period).map(([id]) => id);
  check(26, { first:at(0), second:at(1) }, {
    'archive/export.sql':'t >= :lo AND t < :hi', 'cache/select.py':'lo <= r.t < hi',
  });
  const minWide = 340 * 2 + 24 + 28 * 2;
  check(27, { minWide, stacked:[759,760,800].map(w => w < minWide) }, {
    'web/cards.css':'max-width: 759px', 'web/chart.js':'max-width: 759px',
  });
  const watts = { A:[0,null,77], B:[null] };
  check(28, { rows:Object.entries(watts).map(([name, values]) => ({ name, samples:values.filter(Number.isFinite).length })) }, {
    'reports/daily.sql':'COUNT(watts) AS sample_count', 'reports/map.py':'"samples": row["sample_count"]',
  });
});

test('29–32: CLI defaults, capped exponential backoff, route migration and temperature transitions', () => {
  check(29, { defaultResume:true, overrideResume:false, parallel:parse(29, 'jobs/defaults.json').parallel }, {
    'cli/main.py':'BooleanOptionalAction, default=True', 'jobs/defaults.json':'"resume":true',
  });
  const waits = [250];
  while (waits.length < 10) waits.push(Math.min(waits.at(-1) * 2, 3000));
  const delay = 'min(3000, 250 * 2 ** (n - 1))';
  check(30, { ms:[1,2,4,5,10].map(n => waits[n - 1]) }, { 'worker/retry.py':delay, 'ui/retry.ts':'Math.' + delay });
  const legacy = 'legacy/cancel.js';
  assert.equal(patched(byId(31))[legacy], byId(31).files[legacy]);
  check(31, { method:'DELETE', url:'/v3/jobs/' + 'G-19' }, {
    'api/cancel.py':"@app.delete('/v3/jobs/<job_id>')", 'ui/cancel.js':["'/v3/jobs/' + id","method: 'DELETE'"],
  });
  const label = t => t < 75 ? '正常' : t < 85 ? '偏热' : '过热';
  check(32, { labels:[74,75,84,85].map(label) }, {
    'alert/state.py':'temp >= 85', 'web/zh.json':'"warm":"偏热"', 'web/alerts.css':'.critical { color: red; }',
  });
});

test('33–36: input budget, delivery channels, CSV round trip and stable ordering', () => {
  const cases = [[8192,768,192],[256,224,16],[131072,1024,192]];
  check(33, { budgets:cases.map(([w,o,t]) => Math.max(w - (o + t + 32), 0)) }, {
    'service/limits.py':'max(0, window - output - template - 32)', 'web/limits.ts':'Math.max(0, ctx - reply - overhead - 32)',
  });
  const events = ['done','preview','error','done'];
  check(34, { topic:'jobs.v2.done', received:events.flatMap((event,i) => event === 'done' ? ['N'+(i+1)] : []) }, {
    'emit/publish.go':'return "jobs.v2.done"', 'dash/subscription.json':'"topic":"jobs.v2.done"',
  });
  const [,header,...data] = rows(byId(35).files['exchange/format.txt'], ';');
  assert.ok(data.every(row => row.length === header.length));
  check(35, { header, count:data.length }, {
    'export.py':["encoding='utf-8-sig'","delimiter=';'"], 'load.py':"encoding='utf-8-sig'",
  });
  const ordered = [[21,92,150],[3,92,230],[7,89,90],[12,92,150]];
  ordered.sort((a,b) => a[0] - b[0]).sort((a,b) => a[2] - b[2]).sort((a,b) => b[1] - a[1]);
  check(36, { ids:ordered.map(r => r[0]) }, {
    'rank/top.sql':'ORDER BY score DESC, latency ASC, id ASC',
    'rank/cache.js':'b.score - a.score || a.latency - b.latency || a.id - b.id',
  });
});

test('49–52: explicit zero, empty joins, case-sensitive asset lookup and cache collision', () => {
  const opts = parse(49, 'settings/cases.json');
  check(49, { intervals:opts.cases.map(r => Number.isFinite(r.pollMs) ? r.pollMs : 1000) }, {
    'settings/interval.js':'opts.pollMs ?? 1000',
  });
  const { devices, runs } = parse(50, 'db/example.json');
  const counts = devices.toSorted((a,b) => a - b).map(d => runs.filter(r => r.device_id === d && r.status === 'ok').length);
  check(50, { counts }, { 'db/report.sql':"ON d.id = r.device_id AND r.status = 'ok'\nGROUP BY" });
  const asset = parse(51, 'assets.json').entries.find(e => /gpumeter/i.test(e.path));
  check(51, { asset:asset.path, bytes:asset.bytes }, {
    'web/toolbar.html':asset.path.slice('public'.length), 'build/precache.json':asset.path,
  });
  const cache = new Map();
  for (const [op, model, quant, ctx, value] of rows(byId(52).files['sample.csv']).slice(1)) {
    const key = JSON.stringify([model,quant,ctx]);
    if (op === 'del') cache.delete(key);
    else cache.set(key, value);
  }
  check(52, { remaining:[...cache.values()] }, {
    'cache/key.py':"return (row['model'], row['quant'], row['ctx'])",
    'cache/purge.py':"del cache[item['model'], item['quant'], item['ctx']]",
  });
});

test('53–56: tail pages, identifier formatting, 64-bit sizing and recovery deduplication', () => {
  const sizes = parse(53, 'index/fixtures.json');
  check(53, { pages:sizes.totals.map(n => Math.ceil(n / sizes.size)) }, {
    'index/pages.py':'(total + size - 1) // size',
  });
  const { examples } = parse(54, 'archive/spec.json');
  check(54, { paths:examples.map(([device,n]) => 'reports/' + device + '/round-' + String(n).padStart(3,'0') + '.json') }, {
    'archive/names.py':'round-{n:03d}.json',
  });
  const bytes = Number(524288n * 12288n);
  assert.ok(bytes > 0xffffffff);
  check(55, { bytes, mib:bytes / 2 ** 20 }, {
    'memory/estimate.cpp':'static_cast<std::uint64_t>(count) * size', 'web/units.js':'bytes / 1048576',
  });
  const state = parse(56, 'scheduler/state.json');
  const skip = new Set([...state.finished, ...state.active]);
  check(56, { enqueue:state.tasks.filter(t => !skip.has(t)) }, {
    'scheduler/requeue.py':'if t not in finished and t not in active',
  });
});

test('57–60: numeric ordering, timeout units, offline package paths and missing readings', () => {
  const tags = { A:'10', B:'2', C:'120', D:'33' };
  check(57, { sequence:Object.keys(tags).sort((a,b) => +tags[a] - +tags[b]) }, {
    'trace/series.js':'Number(a.ms) - Number(b.ms)', 'trace/export.sql':'CAST(ms AS INTEGER) ASC',
  });
  check(58, { stored:12.5 * 1e3, displayed:45000 / 1e3 }, {
    'preferences/save.js':'seconds * 1000', 'preferences/load.js':'record.timeoutMs / 1000',
  });
  const [html,scriptPath,css,fontPath] = parse(59, 'bundle.json').files;
  const script = posix.relative(posix.dirname(html), scriptPath);
  const font = posix.relative(posix.dirname(css), fontPath);
  check(59, { script, font }, { [html]:'src="' + script + '"', [css]:"url('" + font + "')" });
  const watts = parse(60, 'monitor/fixture.json').watts;
  const valid = watts.filter(Number.isFinite);
  check(60, { mean:valid.reduce((s,v) => s+v,0) / valid.length, cells:watts.map(w => Number.isFinite(w) ? String(w) : '—') }, {
    'monitor/avg.py':'if w is not None]', 'monitor/cells.js':"w === null ? '—' : String(w)",
  });
});
