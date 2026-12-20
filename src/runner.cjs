'use strict';
const { isDeepStrictEqual } = require('node:util');
const { InputError, UnsupportedContext, ensure, version, versions, bankFor, profiles, categories, options, prompt,
  evaluateAnswer, select, summarize, sha } = require('./suite.cjs');
const { tokenFields } = require('./usage.cjs');
const { create, importedReport } = require('./reports.cjs');
const { completion } = require('./drivers.cjs');
const { Monitor } = require('./monitor.cjs');
const { buildPrompt } = require('./context.cjs');
const dsh = require('./dsh.cjs');

// Keep the library and offline demo in sync with what the local agent sees.
// Do not modify the tasks used for scoring or append v5 rules to old reports.
function displayBank(v) {
  const source=bankFor(v);
  if (v && v!==version && v!=='harness-v5' && v!=='harness-v6' && v!=='harness-v7') return source;
  const visible=q=>{
    const prompts=dsh.promptsFor(q);
    return {...q,prompt:prompts[0],...(q.turns&&{turns:q.turns.map((t,i)=>({...t,prompt:prompts[i]}))})};
  };
  return {...source,harness:source.harness.map(visible),...(source.control&&{control:source.control.map(visible)})};
}

const message = error => error instanceof InputError || error?.name === 'Notice'
  ? error.message : '本机服务或存储异常，请检查模型日志及磁盘空间';

function interrupted(job) {
  job.status='incomplete';
  job.error='任务因存储异常已停止，进度以已保存的答卷为准。请检查磁盘空间和写入权限后重试。';
  for (const row of job.rows) if (row.status==='running') row.status='incomplete';
  return job;
}

// An import has already been sanitized and regraded. Compare the evidence,
// without depending on cached marks, diagnostics, or locally rerun checks.
function recordedAttempt(answer) {
  const { score, scoreNote, failure, practicalScore, stages, contextVerified, controlTrace,
    harness, failedAttempts = [], inputTruncated = false, ...record } = answer;
  if (harness) {
    const { runtime, ...log } = harness;
    record.harness = log;
  }
  return { ...record, failedAttempts, inputTruncated };
}

function verifyCompletion(store, previous, job, answers) {
  const identity = ({model,name,engine,quant,sizeBytes}) => ({model,name,engine,quant,sizeBytes});
  ensure(previous.imported && previous.status !== 'completed' && job.status === 'completed' &&
    previous.created === job.created && previous.gpu === job.gpu && isDeepStrictEqual(previous.hardware,job.hardware) &&
    previous.source === job.source && previous.version === job.version && previous.dshVersion === job.dshVersion &&
    isDeepStrictEqual(options(previous,true),options(job,true)) &&
    isDeepStrictEqual(previous.rows.map(identity),job.rows.map(identity)),
    '报告已存在，仅可用同一任务的完整报告补齐之前的导入', 409);

  // Read one model at a time. Large imports already hold the incoming batch in memory.
  for (const [i,row] of previous.rows.entries()) {
    const saved = store.report(previous.id,previous.rows.length>1 ? row.model : undefined).answers;
    const incoming = new Map(answers.filter(a => a.model === row.model).map(a => [a.question,a]));
    const nextRow = job.rows[i];
    // The monitor keeps maxima across retries, and completed rows are never reopened.
    if (saved.length) {
      ensure(['vramMiB','ramMiB','gpuPct'].every(key => {
        const before = row.metrics[key], after = nextRow.metrics[key];
        return row.status === 'completed' ? before === after : before == null || (after != null && after >= before);
      }), '补齐报告不能更改已完成模型的峰值或降低已记录的峰值', 409);
    }
    if (saved.some(a => a.status === 'ok')) {
      ensure(isDeepStrictEqual(row.runtime,nextRow.runtime) && row.metrics.loadMs === nextRow.metrics.loadMs,
        '补齐报告不能更改已作答模型的运行配置或加载记录', 409);
    }
    for (const old of saved) {
      const next = incoming.get(old.question);
      ensure(next, '补齐报告缺少原任务中的题目', 409);
      if (old.status === 'ok' || old.status === 'unsupported') {
        ensure(isDeepStrictEqual(recordedAttempt(old),recordedAttempt(next)),
          '补齐报告不能更改已完成的答卷或跳过记录', 409);
      } else {
        // Match session(): only requests actually sent become retry history.
        const history = [...(old.failedAttempts || [])];
        if (!old.notSent) history.push(failedAttempt(old));
        ensure(next.status === 'ok' && isDeepStrictEqual(history,(next.failedAttempts || []).slice(0,history.length)),
          '补齐报告缺少原有的失败尝试或更改了重试记录', 409);
      }
    }
  }
}

function failedAttempt(answer) {
  const { status, error, elapsedMs } = answer;
  return { status, error, elapsedMs, ...tokenFields(answer) };
}

class Runner {
  constructor(driver, store, infer = completion, harness = dsh) {
    this.harness = harness;
    this.driver = driver;
    this.store = store;
    this.infer = infer;
    this.current = null;
    this.pending = false;
    this.failedWrite = null;
    this.closing = false;
  }
  get busy() { return this.pending || !!this.current; }
  // A persistent disk error may also prevent the terminal status write.
  // Only the runner that stopped can release its own persisted lease.
  recoverWrite() {
    if (!this.failedWrite || this.current) return;
    try {
      this.store.releaseInterrupted(this.failedWrite,interrupted);
      this.failedWrite=null;
    } catch {
      // Leave the marker in place until a later refresh or retry can save.
    }
  }
  visible(job) {
    return job.id===this.failedWrite && job.status==='running' ? interrupted(job) : job;
  }
  async state() {
    const { gpu, detected, hardware } = this.current?.machine ?? await this.driver.inspect();
    this.recoverWrite();
    return { gpu, detected, hardware, version, versions, profiles, categories, integrated: this.driver.integrated,
      models: this.driver.models(), active: this.current?.job.id || null, live: this.current?.monitor?.live() ?? null,
      jobs: this.store.jobs().map(job=>this.visible(job)), dsh:this.harness.detectDSH() };
  }
  async request(method, route, body) {
    if (method === 'GET') {
      if (route === 'state') return this.state();
      if (route === 'bank') return displayBank();
      if (route.startsWith('bank/')) return displayBank(route.slice(5));
      if (route.startsWith('report/') || route.startsWith('report-model/')) {
        this.recoverWrite();
        const single=route.startsWith('report-model/');
        const parts=route.split('/');
        ensure(parts.length===(single?3:2),'报告路径无效',404);
        const data=this.store.report(parts[1],parts[2]);
        const job=this.visible(data.job);
        if (single) {
          // Bind the slice to its original batch, even after cross-machine
          // import, so a later complete copy can replace this exact slice.
          const hex=sha(['model-report',job.sourceId||job.id,parts[2]]);
          job.id=job.sourceId=[hex.slice(0,8),hex.slice(8,12),'8'+hex.slice(13,16),
            '8'+hex.slice(17,20),hex.slice(20,32)].join('-');
          if (['cancelled','incomplete'].includes(job.status) && job.rows[0].status==='completed')
            job.status='completed';
        }
        return data;
      }
    }
    ensure(method === 'POST', '未知的评测接口', 404);
    this.recoverWrite();
    ensure(!this.failedWrite,'存储仍不可用，请检查磁盘空间和写入权限后重试',503);
    if (route === 'import') {
      const { job, answers } = importedReport(body);
      const previous = this.store.jobs().find(j => (j.sourceId || j.id) === job.sourceId);
      if (previous) {
        verifyCompletion(this.store,previous,job,answers);
        job.id = previous.id;
      }
      this.store.save(job, answers);
      return { id: job.id, profile:job.profile, mode:job.mode };
    }
    if (route === 'start' || route === 'resume' || route === 'retry') return this.launch(route, body);
    if (route === 'pause' || route === 'cancel') {
      if (route === 'cancel' && this.current?.job.id !== body.id) {
        const { job } = this.store.report(body.id);
        ensure(!job.imported && job.status === 'paused', '仅可取消本机运行或暂停的任务');
        job.status = 'cancelled';
        this.store.save(job);
      } else {
        ensure(this.current && this.current.job.id === body.id, '当前没有匹配的任务', 409);
        await this.interrupt(route);
      }
      return { id: body.id };
    }
    throw new InputError('未知的评测操作', 404);
  }
  async launch(action, body) {
    ensure(!this.busy && !this.closing && this.driver.idle(), '请先停止正在运行的实例或任务', 409);
    this.pending = true;
    try {
      const machine = await this.driver.inspect();
      const all = this.driver.models();
      let job, answers = [];
      if (action === 'start') {
        const config = options(body);
        const ids = body.models;
        ensure(Array.isArray(ids) && ids.length > 0 && ids.length <= 32 &&
          new Set(ids).size === ids.length, '请勾选 1–32 个不同的模型');
        const models = ids.map(id => {
          const matches = all.filter(m => m.id === id);
          ensure(matches.length === 1, '模型不存在或名称、规格重复');
          return matches[0];
        });
        job = create(config, machine, models);
        job.source = this.driver.integrated ? 'luma' : 'external';
      } else {
        ({ job, answers } = this.store.report(body.id));
        ensure(!job.imported && versions.includes(job.version) && job.source === (this.driver.integrated ? 'luma' : 'external') &&
          (action === 'retry' ? ['incomplete','cancelled'].includes(job.status) : job.status === 'paused'),
        '该任务无法继续。请核对版本、来源和任务状态', 409);
        ensure(job.rows.every(row => all.some(m => m.id === row.model)), '原模型已不在模型库中');
        ensure(job.suiteVersion === options(job,true).suiteVersion, '专项题库已更新，请新建评测');
        select(job);
        ensure(job.hardware.cpu === machine.hardware.cpu && job.hardware.driver === machine.hardware.driver &&
          job.hardware.totalMiB === machine.hardware.totalMiB, '硬件或驱动已变化，请新建任务');
      }
      if (job.mode === 'harness') {
        const client = this.harness.detectDSH();
        ensure(client.available && (action === 'start' || job.dshVersion === client.version),
          '未检测到匹配版本的 DeepSeek Harness，请检查安装');
        job.dshVersion = client.version;
      }
      ensure(machine.detected && machine.detected === job.profile, '检测到的 GPU 与所选显卡不一致，或存在多张显卡');
      ensure(!this.closing && this.driver.idle(), '引擎不可用', 409);
      job.status = 'running';
      delete job.error;
      this.store.save(job);
      const run = { job, machine, controller: new AbortController(), stop: null };
      this.current = run;
      run.promise = this.work(run, answers).catch(error => {
        job.status = 'incomplete';
        job.error = message(error);
        for (const row of job.rows) if (row.status==='running') row.status='incomplete';
        try { this.store.save(job); } catch { this.failedWrite=job.id; }
      }).finally(() => { this.current = null; });
      return { id: job.id };
    } finally { this.pending = false; }
  }

  async interrupt(action = 'pause') {
    const run = this.current;
    if (!run) return;
    run.stop = action === 'cancel' ? 'cancelled' : 'paused';
    run.controller.abort();
    await run.promise;
  }
  async shutdown() {
    this.closing = true;
    await this.interrupt();
    this.recoverWrite();
  }
  async work(run, answers) {
    const { job, controller } = run;
    const tasks = select(job);
    const context = job.mode === 'context';
    for (const row of job.rows) {
      if (run.stop || controller.signal.aborted) break;
      if (row.status === 'completed') continue;
      const list = new Map(answers.filter(a => a.model === row.model).map(a => [a.question, a]));
      if (!list.size) row.metrics = {};
      row.status = 'running';
      delete row.error;
      const save = (...records) => {
        // A failed INSERT (including the last retry) must not leak a score,
        // progress or a completion flag into the next summary-only save.
        const next=new Map(list);
        for (const a of records) next.set(a.question,a);
        const pending=structuredClone(row);
        summarize(pending,[...next.values()],job);
        const rows=job.rows.map(r=>r===row?pending:r);
        const done=rows.reduce((sum,r)=>sum+r.done,0);
        try {
          this.store.save({...job,rows,done},records);
        } catch {
          run.stop='incomplete';
          throw new InputError('答卷保存失败，已停止评测。请检查磁盘后重试未保存的题次。',500);
        }
        for (const a of records) list.set(a.question,a);
        Object.assign(row,pending);
        job.done=done;
      };
      if (context) summarize(row,[...list.values()],job);
      this.store.save(job);
      for (const ctx of context ? job.tiers : [job.ctx]) {
        if (run.stop || controller.signal.aborted) break;
        const group = context ? tasks.filter(q => q.ctxTarget === ctx) : tasks;
        const todo = group.filter(q => !['ok','unsupported'].includes(list.get(q.id)?.status));
        if (!todo.length) continue;
        const skipTier=error=>save(...todo.map(q=>({model:row.model,question:q.id,
          status:'unsupported',output:'',error,score:null,contextVerified:false})));
        // A previous release could persist only part of a skipped tier.
        // Complete its original decision without mixing in measured answers.
        const skipped=context && group.map(q=>list.get(q.id)).find(a=>a?.status==='unsupported');
        if (skipped) {
          skipTier(skipped.error);
          continue;
        }
        const active = context ? { ...job,ctx } : job;
        const prior = group.map(q => list.get(q.id)).find(a => a?.status === 'ok');
        const monitor = run.monitor = new Monitor(this.driver,active,row);
        try {
          await this.session(active,row,controller.signal,monitor,todo,list,prior,save);
        } catch (e) {
          if (controller.signal.aborted) break;
          if (context && e instanceof UnsupportedContext && !prior && !todo.some(q => list.has(q.id))) {
            skipTier(e.message);
          } else {
            row.error = e.name === 'TimeoutError' ? '预热请求超时' : message(e);
            break;
          }
        } finally {
          monitor.stop();
          try { await this.driver.close(); }
          catch { job.error = '无法确认实例已释放，后续模型未启动'; run.stop ||= 'paused'; }
        }
      }
      row.status = list.size === tasks.length && [...list.values()].every(a => ['ok','unsupported'].includes(a.status))
        ? 'completed' : run.stop && run.stop!=='incomplete' ? 'waiting' : 'incomplete';
      this.store.save(job);
    }
    job.status = run.stop || (job.rows.every(r => r.status === 'completed') ? 'completed' : 'incomplete');
    this.store.save(job);
  }

  async session(job,row,signal,monitor,todo,list,prior,save) {
    const hw = await this.driver.sample();
    ensure(hw.detected === job.profile && hw.hardware.driver === job.hardware.driver, 'GPU 或驱动与任务不一致');
    signal.throwIfAborted();
    monitor.start(hw);
    const endpoint = await this.driver.open(row,job,signal);
    const context = job.mode === 'context';
    if (prior) {
      const runtime = context ? prior.runtime : row.runtime;
      const keys = ['ctx', 'ngl', 'threads', 'kvType', 'mode', 'build', 'requestedCtx'];
      ensure(keys.every(k => runtime?.[k] === endpoint.runtime?.[k]),
        '实际引擎版本、GPU 层数或推理配置已变化，请恢复配置或新建任务');
    } else if (!context) {
      row.runtime = endpoint.runtime;
      row.metrics.loadMs = endpoint.loadMs;
    }
    monitor.phase = 'warmup';
    await this.infer(endpoint,row.engine,job,'Reply with OK.',AbortSignal.any([signal,AbortSignal.timeout(job.timeout*1000)]),16);
    let failures = 0;
    for (const q of todo) {
      if (signal.aborted) break;
      const timeout = AbortSignal.timeout(job.timeout * 1000);
      const request = AbortSignal.any([signal,timeout]);
      const a = { model:row.model, question:q.id, output:'', score:null, status:'ok' };
      const previous = list.get(q.id);
      if (previous) {
        a.failedAttempts = [...(previous.failedAttempts || [])];
        if (!previous.notSent) a.failedAttempts.push(failedAttempt(previous));
      }
      try {
        let content;
        if (context) {
          a.runtime = endpoint.runtime;
          monitor.phase = 'preparing';
          const count = this.driver.tokenize && ((text,sig) => this.driver.tokenize(endpoint,text,sig));
          const material = await buildPrompt(q,count,request);
          a.preparedTokens = material.measuredTokens;
          content = material.content;
        } else content = prompt(q);
        request.throwIfAborted();
        monitor.begin();
        const update = usage => Object.assign(a,usage);
        const result = job.mode === 'harness'
          ? await this.harness.runHarness(endpoint,row.engine,job,q,request,update)
          : await this.infer(endpoint,row.engine,job,content,request,undefined,update);
        if (signal.aborted) break;
        Object.assign(a,result);
      } catch (e) {
        if (signal.aborted) break;
        a.status = timeout.aborted ? 'timeout' : 'error';
        if (!monitor.current) a.notSent = true;
        a.error = timeout.aborted ? '超过单题时限' : a.notSent ? '材料校准失败，未发送推理请求' : message(e);
      }
      if (monitor.current) {
        a.telemetry = monitor.finish();
        if (a.status !== 'ok') a.elapsedMs = a.telemetry.durationMs;
      }
      evaluateAnswer(q,a,job.version);
      failures = a.status === 'ok' ? 0 : failures + 1;
      save(a);
      if (failures >= 3) { row.error = '连续 3 次请求异常，已跳至下一配置'; break; }
    }
  }
}
module.exports = { Runner,displayBank };
