'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createGunzip } = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { InputError, ensure } = require('./suite.cjs');
const { demoRequest } = require('./demo.cjs');
const { Runner,displayBank } = require('./runner.cjs');
const { Store } = require('./store.cjs');
const { luma } = require('./drivers.cjs');

const assets = new Map([
  ['/bench/bench.js', ['web/bench.js', 'text/javascript']],
  ['/bench/bench.css', ['web/bench.css', 'text/css']],
  ...Array.from({ length: 6 }, (_, i) => {
    const filename = 'V0' + (i + 1) + '.svg';
    return ['/bench/vision/' + filename, ['datasets/vision/' + filename, 'image/svg+xml']];
  }),
]);
function asset(route, response) {
  if (!assets.has(route)) return false;
  const [filename, type] = assets.get(route);
  const bytes = fs.readFileSync(path.resolve(__dirname, '..', filename));
  response.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
  response.end(bytes);
  return true;
}
function json(response, value, status = 200) {
  let body;
  try { body=JSON.stringify(value); }
  catch (e) {
    if (e.code==='ERR_STRING_TOO_LONG') throw new InputError('报告过大，请从导出窗口按模型分别导出',413);
    throw e;
  }
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(body);
}
const limits = { json: 384 * 1024 * 1024, gzip: 96 * 1024 * 1024 };
async function readBody(req, action, caps = limits) {
  const gzip = action === 'import-gzip';
  const mime = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  ensure(mime === (gzip ? 'application/gzip' : 'application/json'),
    gzip ? '需要 gzip 报告' : '需要 JSON 请求', 415);
  const max = gzip || action === 'import' ? caps.json : 64 * 1024;
  const wire = gzip ? caps.gzip : max;
  ensure(!(Number(req.headers['content-length']) > wire), '请求超过大小限制', 413);
  async function* measured() {
    let bytes = 0;
    // Keep the HTTP socket available for a 413 even when a chunked upload
    // is rejected before EOF.
    const body = req.iterator?.({ destroyOnReturn: false }) ?? req;
    for await (const chunk of body) {
      bytes += Buffer.byteLength(chunk);
      ensure(bytes <= wire, '请求超过大小限制', 413);
      yield chunk;
    }
  }
  let bytes = 0, raw = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let value;
  try {
    await pipeline(measured, ...(gzip ? [createGunzip()] : []), async source => {
      for await (const chunk of source) {
        bytes += Buffer.byteLength(chunk);
        ensure(bytes <= max, '报告解压后超过大小限制', 413);
        raw += decoder.decode(typeof chunk === 'string' ? Buffer.from(chunk) : chunk, { stream: true });
      }
    });
    value = JSON.parse(raw + decoder.decode());
  } catch (e) {
    if (e instanceof InputError) throw e;
    throw new InputError(gzip ? '无效的 gzip 或 JSON 报告' : '无效的 JSON');
  }
  ensure(value && typeof value === 'object' && !Array.isArray(value), '请求格式不正确');
  return value;
}
function service(driver, file = path.resolve(__dirname, '../results/benchmark.sqlite')) {
  let runner;
  return {
    asset,
    get busy() { return !!runner?.busy; },
    async handle(req, res, route, origin) {
      try {
        ensure(req.method === 'GET' || (req.method === 'POST' && req.headers.origin === origin), '只允许同源请求', 403);
        const action = route.slice('/api/bench/'.length);
        // A demo-only session must not initialize SQLite or inspect the local driver.
        if (action === 'demo' || action.startsWith('demo/')) {
          ensure(req.method === 'GET', '演示模式只允许读取模拟数据', 405);
          const result = action === 'demo/bank' ? displayBank() : demoRequest(action);
          return json(res, result);
        }
        const data = req.method === 'POST' ? await readBody(req, action) : {};
        runner ??= new Runner(driver, new Store(file));
        json(res, await runner.request(req.method, action === 'import-gzip' ? 'import' : action, data));
      } catch (e) {
        const known = e instanceof InputError;
        json(res, { error: { message: known ? e.message : '无法处理评测请求，请检查数据格式或存储权限' } }, known ? e.status : 500);
      }
    },
    async shutdown() { await runner?.shutdown(); },
  };
}
module.exports = { service, attach: engine => service(luma(engine)), json, readBody };
