'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { compactPleArgument } = require('../src/compact-path.cjs');
const { prepare, changes } = require('../scripts/integrate.cjs');

function scratch(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), '评测 Compact-'));
  t.after(() => {
    assert.equal(path.dirname(base), path.resolve(os.tmpdir()));
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('Compact PLE can be opened from the child working directory under a Chinese parent', t => {
  const base = scratch(t);
  const cwd = path.join(base, 'runtime', 'engine');
  const models = path.join(base, 'models');
  const file = path.join(models, 'PLE table.gguf');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(models);
  fs.writeFileSync(file, 'dummy PLE');
  const arg = compactPleArgument(cwd, file);
  assert.equal(arg, path.join('..', '..', 'models', 'PLE table.gguf'));
  const child = spawnSync(process.execPath, ['-e',
    "process.stdout.write(require('node:fs').readFileSync(process.argv[1], 'utf8'))", arg],
    { cwd, windowsHide: true, encoding: 'utf8', timeout: 10000 });
  assert.equal(child.status, 0, child.stderr || String(child.error));
  assert.equal(child.stdout, 'dummy PLE');
});

test('Compact preserves ASCII targets and refuses ambiguous or unrepresentable paths', () => {
  const root = path.parse(process.cwd()).root;
  const cwd = path.join(root, '引擎', 'runtime');
  const file = path.join(root, 'models', 'PLE.gguf');
  assert.equal(compactPleArgument(cwd, file), file);
  assert.throws(() => compactPleArgument('.', file), /绝对路径/);
  assert.throws(() => compactPleArgument(cwd, 'PLE.gguf'), /绝对路径/);
  assert.throws(() => compactPleArgument(cwd, path.join(root, '专用表', 'PLE.gguf')), /ASCII/);
});

test('Compact integration is optional, idempotent and reversible, including BOM and CRLF', t => {
  const root = scratch(t);
  const base = path.join(root, 'workbench');
  const file = path.join(base, 'src', 'compact.cjs');
  for (const [name, pairs] of Object.entries(changes)) {
    const target = path.join(base, name);
    if (target === file) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, pairs.map(([, after]) => after).join('\n'));
  }
  assert.deepEqual(prepare(base), []); // A workbench without Compact.
  const original = '\ufeff' + [
    "const path=require('node:path'),fs=require('node:fs'),check=require('node:assert/strict');",
    "const exe=path.join(__dirname,'bin','example.exe'),ple=path.join(__dirname,'assets','PLE.gguf');",
    'function config(ctx,port){',
    "  return ['--ple-gguf',ple,'--max-ctx',ctx];",
    '}',
    'module.exports=config;',
  ].join('\r\n');
  fs.writeFileSync(file, original);
  const edits = prepare(base);
  assert.deepEqual(edits.map(e => e.file), [file]);
  assert.ok(edits[0].text.startsWith('\ufeff'));
  assert.doesNotMatch(edits[0].text, /(?<!\r)\n/);
  fs.writeFileSync(file, edits[0].text);
  assert.deepEqual(prepare(base), []);
  const config = require(file);
  const expected = ['--ple-gguf', path.join('..', 'assets', 'PLE.gguf'), '--max-ctx', 8192];
  assert.deepEqual(config(8192, 9000), expected);
  const helper = path.join(root, '05_Benchmark', 'src', 'compact-path.cjs');
  fs.mkdirSync(path.dirname(helper), { recursive: true });
  fs.copyFileSync(require.resolve('../src/compact-path.cjs'), helper);
  assert.deepEqual(config(8192, 9000), expected);
  assert.ok(require.cache[require.resolve(helper)]);
  const undo = prepare(base, true).find(e => e.file === file);
  assert.equal(undo.text, original);
  fs.writeFileSync(file, original.replace("'--ple-gguf'", "'--other'"));
  assert.throws(() => prepare(base), /版本不匹配/);
});
