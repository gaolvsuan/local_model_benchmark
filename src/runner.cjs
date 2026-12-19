'use strict';
const { InputError, ensure, version, versions, legacyVersion, bankFor, profiles, categories, options, prompt, evaluateAnswer, select, summarize } = require('./suite.cjs');
const { create, importedReport } = require('./reports.cjs');
const { completion } = require('./drivers.cjs');

const message = error => error instanceof InputError || error?.name === 'Notice'
  ? error.message : '本机服务或存储异常，请检查模型日志及磁盘空间';
function recordPeak(row, sample) {
  for (const key of ['vramMiB', 'ramMiB', 'gpuPct']) {
    if (Number.isFinite(sample[key])) row.metrics[key] = Math.max(row.metrics[key] || 0, sample[key]);
  }
}

class Runner {
  constructor(driver, store, infer = completion) {
    this.driver = driver;
    this.store = store;
    this.infer = infer;
    this.current = null;
    this.pending = false;
    this.closing = false;
  }
  get busy() { return this.pending || !!this.current; }
  async state() {
    const { gpu, detected, hardware } = await this.driver.inspect();
    return { gpu, detected, hardware, version, versions, profiles, categories, integrated: this.driver.integrated,
      models: this.driver.models(), active: this.current?.job.id || null, jobs: this.store.jobs() };
  }
  async request(method, route, body) {
    if (method === 'GET') {
      if (route === 'state') return this.state();
      if (route === 'bank') return bankFor();
      if (route.startsWith('bank/')) return bankFor(route.slice(5));
      if (route.startsWith('report/')) return this.store.report(route.slice(7));
    }
    ensure(method === 'POST', '未知的评测接口', 404);
    if (route === 'import') {
      const { job, answers } = importedReport(body);
      const previous = this.store.jobs().find(j => (j.sourceId || j.id) === job.sourceId);
      if (previous) {
        ensure(previous.imported && previous.status !== 'completed' &&
          job.status === 'completed' && previous.profile === job.profile &&
          previous.source === job.source && previous.version === job.version &&
          JSON.stringify(options(previous)) === JSON.stringify(options(job)) &&
          previous.rows.map(r => r.model).join() === job.rows.map(r => r.model).join(),
          '报告已存在，仅可用同一任务的完整报告补齐之前的导入', 409);
        job.id = previous.id;
      }
      this.store.save(job, answers);
      return { id: job.id };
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
        ensure(job.hardware.cpu === machine.hardware.cpu && job.hardware.driver === machine.hardware.driver &&
          job.hardware.totalMiB === machine.hardware.totalMiB, '硬件或驱动已变化，请新建任务');
      }
      ensure(machine.detected && machine.detected === job.profile, '检测到的 GPU 与所选显卡不一致，或存在多张显卡');
      ensure(!this.closing && this.driver.idle(), '引擎不可用', 409);
      job.status = 'running';
      delete job.error;
      this.store.save(job);
      const run = { job, controller: new AbortController(), stop: null };
      this.current = run;
      run.promise = this.work(run, answers).catch(error => {
        job.status = 'incomplete';
        job.error = message(error);
        try { this.store.save(job); } catch { console.error('评测记录未能持久化，请检查磁盘。'); }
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
  }
  async work(run, answers) {
    const { job, controller } = run;
    const signal = controller.signal;
    const tasks = select(job);
    for (const row of job.rows) {
      if (signal.aborted) break;
      if (row.status === 'completed') continue;
      const list = new Map(answers.filter(a => a.model === row.model).map(a => [a.question, a]));
      const todo = tasks.filter(q => list.get(q.id)?.status !== 'ok');
      row.status = 'running';
      delete row.error;
      this.store.save(job);
      let timer, sampling = false;
      const sample = async () => {
        if (sampling) return;
        sampling = true;
        try {
          const hw = await this.driver.sample();
          if (hw.detected === job.profile) recordPeak(row, hw);
        } catch { /* A missing sample is not a zero measurement. */ }
        finally { sampling = false; }
      };
      try {
        const hw = await this.driver.sample();
        ensure(hw.detected === job.profile && hw.hardware.driver === job.hardware.driver, 'GPU 或驱动与任务不一致');
        signal.throwIfAborted();
        timer = setInterval(sample, 2000);
        const endpoint = await this.driver.open(row, job, signal);
        if (todo.length < tasks.length) {
          const keys = ['ctx', 'ngl', 'threads', 'kvType', 'mode', 'build', 'requestedCtx'];
          ensure(keys.every(k => row.runtime?.[k] === endpoint.runtime?.[k]),
            '实际引擎版本、GPU 层数或推理配置已变化，请恢复配置或新建任务');
        } else {
          row.runtime = endpoint.runtime;
          row.metrics = { loadMs: endpoint.loadMs };
        }
        await sample();
        // No latency or scores from the warm-up enter the leaderboard.
        await this.infer(endpoint, row.engine, job, 'Reply with OK.', AbortSignal.any([signal, AbortSignal.timeout(job.timeout * 1000)]), 16);
        let failures = 0;
        for (const q of todo) {
          if (signal.aborted) break;
          const timeout = AbortSignal.timeout(job.timeout * 1000);
          const start = Date.now();
          const a = { model: row.model, question: q.id, output: '', score: null, status: 'ok' };
          const previous = list.get(q.id);
          if (previous && job.version !== legacyVersion) {
            const { status, error, elapsedMs } = previous;
            a.failedAttempts = [...(previous.failedAttempts || []), { status, error, elapsedMs }];
          }
          try {
            const result = await this.infer(endpoint, row.engine, job, prompt(q), AbortSignal.any([signal, timeout]));
            if (signal.aborted) break;
            Object.assign(a, result);
            evaluateAnswer(q, a, job.version);
            failures = a.status === 'ok' ? 0 : failures + 1;
          } catch (e) {
            if (signal.aborted) break;
            a.elapsedMs = Date.now() - start;
            a.status = timeout.aborted ? 'timeout' : 'error';
            a.error = timeout.aborted ? '超过单题时限' : message(e);
            failures++;
          }
          list.set(q.id, a);
          summarize(row, [...list.values()], job);
          job.done = job.rows.reduce((sum, r) => sum + r.done, 0);
          this.store.save(job, [a]);
          if (failures >= 3) { row.error = '连续 3 次请求异常，已跳至下一配置'; break; }
        }
        row.status = list.size === tasks.length && [...list.values()].every(a => a.status === 'ok') ? 'completed' : 'incomplete';
      } catch (e) {
        row.status = 'incomplete';
        if (!signal.aborted) row.error = e.name === 'TimeoutError' ? '预热请求超时' : message(e);
      } finally {
        clearInterval(timer);
        try { await this.driver.close(); }
        catch { job.error = '无法确认实例已释放，后续模型未启动'; run.stop ||= 'paused'; }
        if (run.stop && row.status !== 'completed') row.status = 'waiting';
        this.store.save(job);
      }
      if (run.stop) break;
    }
    job.status = run.stop || (job.rows.every(r => r.status === 'completed') ? 'completed' : 'incomplete');
    this.store.save(job);
  }
}
module.exports = { Runner };
