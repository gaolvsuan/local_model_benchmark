'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { parseArgs } = require('node:util');
const { external } = require('./drivers.cjs');
const { service, json } = require('./api.cjs');

function start(config) {
  const port = Number(config.port || 8770);
  if (!(Number.isInteger(port) && port >= 1024 && port <= 65535)) throw Error('网页端口无效');
  const host = '127.0.0.1:' + port;
  const origin = 'http://' + host;
  const token = randomBytes(32).toString('hex');
  const bench = service(external({ name: config.model, port: Number(config['model-port'] || 8080),
    engine: config.engine, quant: config.quant, key: process.env.LOCAL_BENCH_KEY }));
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    const route = req.url.split('?')[0];
    const reject = () => json(res, { error: { message: '请从当前本机页面访问或刷新页面' } }, 403);
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin) ||
        !['none', 'same-origin', undefined].includes(req.headers['sec-fetch-site'])) return reject();
    try {
      if (req.method === 'GET') {
        if (bench.asset(route, res)) return;
        if (route === '/' || route === '/standalone.js') {
          const html = route === '/';
          const text = fs.readFileSync(path.join(__dirname, '../web', html ? 'index.html' : 'standalone.js'), 'utf8');
          res.writeHead(200, { 'Content-Type': (html ? 'text/html' : 'text/javascript') + '; charset=utf-8' });
          return res.end(html ? text.replace('__SESSION__', token) : text);
        }
      }
      if (!route.startsWith('/api/bench/')) return json(res, {}, 404);
      if (req.headers['x-luma-session'] !== token) return reject();
      await bench.handle(req, res, route, origin);
    } catch { if (!res.headersSent) json(res, { error: { message: '无法读取资源' } }, 500); else res.destroy(); }
  });
  server.listen(port, '127.0.0.1', () => console.log('local_model_benchmark  ' + origin + '/'));
  async function shutdown() {
    server.close();
    await bench.shutdown();
    server.closeAllConnections();
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return server;
}
if (require.main === module) {
  const { values } = parseArgs({ options: Object.fromEntries(['port', 'model', 'model-port', 'engine', 'quant']
    .map(k => [k, { type: 'string' }])) });
  start(values);
}
module.exports = { start };
