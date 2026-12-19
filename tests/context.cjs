'use strict';
// No server, engine, model, GPU probe or on-disk Store. Even the HTTP adapter
// tests intercept fetch and both hardware methods before starting a Runner.
const test = require('node:test');
const assert = require('node:assert/strict');
const { tiers } = require('../src/context.cjs');
const { bank, options, select, version, evaluateAnswer, UnsupportedContext } = require('../src/suite.cjs');
const { Runner } = require('../src/runner.cjs');
const { Store } = require('../src/store.cjs');
const { luma, external, completion } = require('../src/drivers.cjs');
const { importedReport } = require('../src/reports.cjs');
const { demoRequest } = require('../src/demo.cjs');

const [small, medium, large, million] = tiers;
const profile = '5080-desktop';
const config = { profile, mode:'context' };
const machine = { gpu:'RTX 5080', detected:profile, hardware:{ cpu:'mock', driver:'mock', totalMiB:16384, ramMiB:65536 } };
const count = text => Math.ceil(text.length / 2);
const encode = q => q.type === 'json' ? JSON.stringify(q.answer) : String(q.answer);
const find = text => [...bank.context,...bank.local].find(q => text.endsWith(q.prompt));
const correct = async (_endpoint,_engine,job,text,_signal,limit) => limit ? { output:'OK' } :
  { output:encode(find(text)), inputTokens:job.mode === 'context' ? count(text)+25 : 99, tokens:8, finishReason:'stop' };

function fixture() {
  const calls = [];
  const model = { id:'original', name:'Offline fixture', engine:'llama', contextTrain:million };
  const engine = {
    models:[model], runtimes:{ llama:'mock-1' }, ngl:12, blocks:[],
    plan({ctx}) { calls.push(['plan',ctx]); return { ngl:this.ngl, blocks:this.blocks }; },
    start(input) {
      calls.push(['start',input.ctx]);
      this.proc = {};
      this.status = 'ready';
      this.info = { ...input, ngl:this.ngl, readyAt:2, started:1, mode:'test', name:model.name };
    },
    planBenchmark(input) { calls.push(['dedicated',input.ctx]); return this.plan(input); },
    startBenchmark(input) { calls.push(['launch',input.ctx]); this.start(input); },
    stop() { calls.push(['stop',this.info.ctx]); this.proc = null; this.status = 'idle'; },
  };
  const driver = luma(engine);
  driver.tokenize = async (_endpoint,text) => count(text);
  return { engine, model, driver, calls };
}

function setup(t,driver,infer = correct) {
  const store = new Store(':memory:');
  driver.inspect = driver.sample = async () => machine;
  const runner = new Runner(driver,store,infer);
  t.after(async () => { await runner.shutdown(); store.close(); });
  const launch = body => runner.request('POST','start',{ ...config, models:[driver.models()[0].id], ...body });
  async function finish(body, action = 'start') {
    const { id } = await (action === 'start' ? launch(body) : runner.request('POST',action,body));
    await runner.current?.promise;
    return store.report(id);
  }
  return { launch, finish, runner, store };
}

test('context and local questions are versioned separately and 1M requires explicit selection', () => {
  assert.deepEqual(options(config).tiers,[small,medium,large]);
  assert.deepEqual(options({ ...config,ctx:medium }).tiers,[medium]);
  const full = options({ ...config,tiers:tiers.toReversed() });
  assert.deepEqual(full.tiers,tiers);
  assert.equal(full.ctx,million);
  assert.deepEqual(select(full).map(q => q.id),bank.context.map(q => q.id));
  const local = options({ profile,mode:'local' });
  assert.notEqual(local.suiteVersion,full.suiteVersion);
  assert.equal(select(local).length,20);
  assert.throws(() => select({ ...full,suiteVersion:local.suiteVersion }));
  for (const bad of [{ tiers:[] },{ tiers:[small,small] },{ tiers:[128000] },{ thinking:true },{ ctx:8192 }]) {
    assert.throws(() => options({ ...config,...bad }));
  }
  for (const mode of ['performance','local','standard']) {
    assert.throws(() => options({ profile,mode,ctx:million }));
    assert.ok(select(options({ profile,mode })).every(q => !q.ctxTarget && q.category !== 'context'));
  }
});

test('actual usage verifies a window, preparation alone cannot certify it', () => {
  for (const target of tiers) {
    const q = bank.context.find(p => p.ctxTarget === target);
    const threshold = Math.ceil(target * 0.98);
    const check = (tokens,attrs,score) => {
      const answer = { status:'ok',output:encode(q),inputTokens:tokens,...attrs };
      evaluateAnswer(q,answer,version);
      assert.equal(answer.contextVerified,score !== null);
      assert.equal(answer.score,score);
    };
    check(threshold,{},100);
    check(target,{},100);
    check(target-800,{ preparedTokens:target-768 },100);
    check(target-801,{ preparedTokens:target-768 },null);
    check(target-768,{ finishReason:'length' },0);
    check(target-768,{ inputTruncated:true },null);
    check(null,{ preparedTokens:target-768 },null);
    for (const n of [threshold-1,target+1,target-0.5,undefined]) check(n,{},null);
  }
});

test('Luma isolates all four windows, warmups, runtime records and grading on import', async t => {
  const { driver,calls } = fixture();
  const warmups = [];
  const { finish } = setup(t,driver,async (...args) => {
    if (args[5]) warmups.push(args[2].ctx);
    const reply = await correct(...args);
    if (!args[5] && find(args[3]).id === 'ctx-262144-2') reply.output = '[0,0,0]';
    return reply;
  });
  const report = await finish({ tiers:tiers.toReversed() });
  const { job,answers } = report, [row] = job.rows;
  assert.equal(job.status,'completed');
  assert.equal(job.done,12);
  assert.deepEqual(warmups,tiers);
  assert.deepEqual(calls,tiers.flatMap(n => ['dedicated','plan','launch','start','stop'].map(x => [x,n])));
  assert.equal(row.metrics.usage.requests,12);
  assert.equal(row.score,null);
  assert.deepEqual(row.categories,{});
  assert.deepEqual(row.metrics.context.map(s => s.score),[100,66.67,100,100]);
  assert.deepEqual(row.metrics.context.map(s => s.runtime.ctx),tiers);
  assert.ok(answers.every(a => a.contextVerified && a.preparedTokens + 25 === a.inputTokens));
  assert.ok(JSON.stringify(report).length < 50000);
  row.metrics.context = [];
  answers[0].score = 0;
  answers[1].inputTruncated = true;
  const clean = importedReport(report);
  assert.deepEqual(clean.job.rows[0].metrics.context.map(s => s.score),[null,66.67,100,100]);
  assert.equal(clean.answers[0].score,100);
  assert.equal(clean.answers[1].contextVerified,false);
  for (const change of [
    r => { r.job.ctx = small; },
    r => { r.job.suiteVersion += 'x'; },
    r => { r.answers[2].runtime.ngl--; },
    r => { r.answers[0].runtime.ctx = medium; },
    r => { r.answers[3].preparedTokens = million; },
    r => { r.answers[3].status = 'unsupported'; },
    r => { r.job.rows[0].engine = 'strata'; },
    r => { for (const a of r.answers) if (a.runtime.ctx === million) a.runtime.ngl = 0; },
    r => { r.job.source = 'external'; for (const a of r.answers) a.runtime.requestedCtx = a.runtime.ctx; },
  ]) {
    const bad = structuredClone(report);
    change(bad);
    assert.throws(() => importedReport(bad));
  }
});

test('1M preflight refuses missing capabilities and resource failures before starting even a warmup', async () => {
  for (const change of [
    ({model}) => { delete model.contextTrain; }, ({model}) => { model.contextTrain = large; },
    ({model}) => { model.engine = 'strata'; }, ({engine}) => { delete engine.planBenchmark; },
    ({engine}) => { delete engine.startBenchmark; }, ({engine}) => { engine.ngl = 0; },
    ({engine}) => { engine.blocks = ['budget exceeded']; },
  ]) {
    const f = fixture();
    change(f);
    const row = { model:f.driver.models()[0].id };
    await assert.rejects(f.driver.open(row,{ ...config,ctx:million },new AbortController().signal),UnsupportedContext);
    assert.ok(f.calls.every(([op]) => op === 'dedicated' || op === 'plan'));
  }
});

test('a fully skipped model has no accuracy, usage or success percentage', async t => {
  const { driver,model,calls } = fixture();
  model.contextTrain = 8192;
  const { finish } = setup(t,driver);
  const report = await finish({tiers});
  assert.deepEqual(calls,[]);
  assert.equal(report.answers.length,12);
  assert.ok(report.answers.every(a => a.status === 'unsupported' && !a.telemetry && !a.contextVerified));
  const { metrics } = importedReport(report).job.rows[0];
  assert.equal(metrics.attempts,0);
  assert.equal(metrics.success,null);
  assert.equal(metrics.usage.requests,0);
  assert.equal(metrics.usage.totalTokens,null);
  assert.ok(metrics.context.every(s => s.status === 'unsupported' && s.score === null && !s.verified));
});

test('external adapter skips 1M without HTTP and separates rejected and unverified tiers', async t => {
  const driver = external({ name:'fixture' });
  let models = 0, tokenizers = 0, chats = 0;
  t.mock.method(globalThis,'fetch',async (url,init) => {
    if (url.endsWith('/v1/models')) {
      models++;
      return Response.json({data:[{id:'fixture',meta:{n_ctx_train:medium}}]});
    }
    if (url.endsWith('/tokenize')) { tokenizers++; return new Response(null,{status:404}); }
    const body = JSON.parse(init.body);
    chats++;
    if (body.max_tokens === 16) return Response.json({ choices:[{message:{content:'OK'},finish_reason:'stop'}] });
    const q = find(body.messages[0].content);
    const packet = {choices:[{ delta:{content:encode(q)},finish_reason:'stop' }]};
    if (q.ctxTarget === medium && q.trial === 1) packet.input_truncated = true;
    const usage = q.ctxTarget === medium && q.trial === 2 ? {} :
      { prompt_tokens:q.ctxTarget-768,completion_tokens:9 };
    return new Response('data: '+JSON.stringify(packet)+'\n\ndata: '+JSON.stringify({usage})+'\n\ndata: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
  });
  const { finish } = setup(t,driver,completion);
  const report = await finish({tiers});
  assert.deepEqual([models,tokenizers,chats],[3,2,8]);
  const { metrics } = report.job.rows[0];
  assert.deepEqual(metrics.context.map(s => s.status),['completed','unverified','unsupported','unsupported']);
  assert.deepEqual(metrics.context.map(s => s.score),[100,null,null,null]);
  assert.equal(metrics.context[1].verified,1);
  assert.equal(metrics.usage.requests,6);
  assert.equal(metrics.usage.counts.inputTokens,5);
  assert.equal(metrics.attempts,6);
  assert.equal(metrics.success,100);
  assert.equal(report.answers[0].preparedTokens,null);
  assert.equal(importedReport(report).job.rows[0].metrics.usage.requests,6);
});

test('tokenize uses the local engine token list without adding special tokens or following redirects', async t => {
  const driver = external({ name:'fixture' });
  const endpoint = { port:8081,key:'fixture' };
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis,'fetch',async () => Response.json({tokens:[7,9,10]}));
  assert.equal(await driver.tokenize(endpoint,'短文本',signal),3);
  const [url,init] = fetch.mock.calls[0].arguments;
  assert.equal(url,'http://127.0.0.1:8081/tokenize');
  assert.equal(init.redirect,'error');
  assert.equal(init.method,'POST');
  assert.equal(init.headers.Authorization,'Bearer fixture');
  assert.deepEqual(JSON.parse(init.body),{content:'短文本',add_special:false,parse_special:false});
});

test('pause during calibration discards pending input, resume rejects a changed build, retry runs only unfinished probes', async t => {
  const { engine,driver } = fixture();
  const paused = Promise.withResolvers();
  let block = true;
  const sent = [];
  driver.tokenize = async (_endpoint,text,signal) => {
    if (block && sent.length === 1) {
      paused.resolve();
      return new Promise((_,reject) => signal.addEventListener('abort',() => reject(signal.reason),{ once:true }));
    }
    return count(text);
  };
  const { runner,store,launch,finish } = setup(t,driver,async (...args) => {
    if (!args[5]) sent.push(find(args[3]).trial);
    return correct(...args);
  });
  const task = await launch({tiers:[small]});
  await Promise.race([paused.promise,runner.current.promise]);
  await runner.request('POST','pause',task);
  const saved = store.report(task.id);
  assert.equal(saved.job.status,'paused');
  assert.equal(saved.job.rows[0].metrics.context[0].status,'partial');
  assert.equal(saved.answers.length,1);
  block = false;
  engine.runtimes.llama = 'mock-2';
  const changed = await finish(task,'resume');
  assert.equal(changed.job.status,'incomplete');
  assert.match(changed.job.rows[0].error,/配置已变化/);
  engine.runtimes.llama = 'mock-1';
  const final = await finish(task,'retry');
  assert.deepEqual(sent,[1,2,3]);
  assert.equal(final.job.rows[0].metrics.context[0].score,100);
});

test('calibration failures do not consume requests, failed generations retain usage on retry', async t => {
  const { driver } = fixture();
  let attempt = 0;
  driver.tokenize = async (_endpoint,text) => {
    if (attempt === 0 && find(text).trial === 1) throw Error('mock calibration error');
    return count(text);
  };
  const { finish } = setup(t,driver,async (...args) => {
    if (!args[5] && attempt === 0 && find(args[3]).trial === 2) {
      args[6]({inputTokens:111,tokens:1});
      throw Error('mock stream error');
    }
    return correct(...args);
  });
  const first = await finish({tiers:[small]});
  assert.equal(first.job.status,'incomplete');
  assert.equal(first.answers[0].notSent,true);
  assert.equal(first.answers[0].telemetry,undefined);
  assert.equal(importedReport(first).job.rows[0].metrics.usage.requests,2);
  attempt++;
  const final = await finish({id:first.job.id},'retry');
  const { metrics } = importedReport(final).job.rows[0];
  assert.equal(metrics.context[0].score,100);
  assert.equal(metrics.attempts,4);
  assert.equal(metrics.success,75);
  assert.equal(metrics.usage.requests,4);
  assert.equal(metrics.usage.tokens,25);
  assert.equal(metrics.usage.inputTokens,111+final.answers.reduce((sum,a) => sum+a.inputTokens,0));
});

test('local specialty uses its own twenty scores, and both synthetic device histories stay isolated', async t => {
  const { driver,calls } = fixture();
  const { finish } = setup(t,driver);
  const report = await finish({mode:'local'});
  assert.deepEqual(calls.map(([op]) => op),['plan','start','stop']);
  assert.equal(report.job.total,20);
  assert.deepEqual(report.job.rows[0].categories,{local:100});
  report.answers[0].output = '{}';
  const [row] = importedReport(report).job.rows;
  assert.equal(row.score,95);
  assert.deepEqual(row.categories,{local:95});
  for (const device of ['4070-laptop','5080-desktop']) {
    const context = demoRequest('demo/report/demo-'+device+'-context');
    const local = demoRequest('demo/report/demo-'+device+'-local');
    assert.throws(() => importedReport(context));
    assert.throws(() => importedReport(local));
    assert.ok(local.job.rows.every(row => row.categories.local === row.score && row.total === 20));
    const results = context.job.rows.flatMap(row => row.metrics.context);
    assert.deepEqual(new Set(results.map(s => s.status)),new Set(['completed','unsupported','unverified']));
    assert.ok(results.every(s => (s.status === 'completed') === Number.isFinite(s.score)));
    assert.ok(context.job.rows.every(row => row.score === null));
    assert.deepEqual(context.job.tiers,tiers);
  }
});
