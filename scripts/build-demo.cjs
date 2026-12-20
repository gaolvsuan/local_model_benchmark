'use strict';
// Create a portable, read-only copy of the same UI. Only synthetic data and
// authored assets are inputs. Do not start the server, open a store or probe hardware.
const fs = require('node:fs');
const path = require('node:path');
const { demoRequest } = require('../src/demo.cjs');
const { displayBank } = require('../src/runner.cjs');
const root = path.resolve(__dirname,'..');
const read = file => fs.readFileSync(path.join(root,file),'utf8');

function openDemo(data) {
  const get = async (url, body) => {
    if (body !== undefined || !Object.hasOwn(data,url)) throw Error('离线演示只读');
    return data[url];
  };
  function notify(message) {
    const el = document.getElementById('notice');
    el.textContent = message;
    el.hidden = false;
    setTimeout(()=>{ el.hidden=true; },3500);
  }
  window.LumaBench.mount(document.getElementById('root'),get,notify,true);
}

function buildDemo() {
  const state = demoRequest('demo/state');
  const bank = displayBank();
  state.offlineDemo = true;
  state.images = {};
  for (const { image } of bank.vision) {
    if (!/^V0[1-6]\.svg$/.test(image)) throw Error('未知图题素材');
    state.images[image] = 'data:image/svg+xml;base64,' + Buffer.from(read('datasets/vision/'+image)).toString('base64');
  }
  const data = { '/api/bench/demo/state':state, '/api/bench/demo/bank':bank };
  for (const j of state.jobs) {
    const key = 'demo/report/' + j.id;
    data['/api/bench/'+key] = demoRequest(key);
  }
  const embedded = JSON.stringify(data).replaceAll('<','\\u003c');
  // Offline packages never need the raw upload API or a session token.
  const ui = read('web/bench.js').replace(/  \/\/ BEGIN report upload[\s\S]*?  \/\/ END report upload/, '');
  const script = ui + '\n(' + openDemo.toString() + ')(' + embedded + ');';
  const page = read('web/index.html')
    .replace('<meta name="session" content="__SESSION__">',
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; connect-src \'none\'; base-uri \'none\'">')
    .replace('<link rel="stylesheet" href="/bench/bench.css">',()=>'<style>'+read('web/bench.css')+'</style>')
    .replace('<script defer src="/bench/bench.js"></script>','')
    .replace('<script defer src="/standalone.js"></script>','')
    .replace('本地模型评测 · 离线工作台','离线演示 · 模拟数据')
    .replace('<title>','<title>演示模式 · ')
    .replace('</body>',()=>'<script>'+script+'</script></body>');
  if (page.includes('__SESSION__') || page.includes('<script defer src=') || !page.includes(embedded))
    throw Error('网页入口已变化，请检查演示构建脚本');
  return page;
}
if (require.main === module) {
  const file = path.join(root,'dist','local_model_benchmark-demo.html');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,buildDemo(),'utf8');
  console.log(file);
}
module.exports = { buildDemo };
