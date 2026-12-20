'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { ensure } = require('./suite.cjs');
const { tokenUsage } = require('./usage.cjs');
const { energyMetrics } = require('./energy.cjs');

// One durable transaction per answer. A second copy may read this database,
// but cannot run another batch against the same model library.
class Store {
  constructor(filename) {
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS batch (
        id TEXT PRIMARY KEY, summary TEXT NOT NULL, owner INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_worker ON batch((1)) WHERE owner IS NOT NULL;
      CREATE TABLE IF NOT EXISTS answer (
        batch TEXT REFERENCES batch(id), model TEXT, question TEXT, payload TEXT NOT NULL,
        PRIMARY KEY (batch, model, question)
      );`);
    this.put = this.db.prepare('INSERT INTO batch VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET summary=excluded.summary,owner=excluded.owner');
    this.writeAnswer = this.db.prepare('INSERT OR REPLACE INTO answer VALUES (?,?,?,?)');
    this.usageCache = new Map();
    this.readUsage = this.db.prepare('SELECT payload FROM answer WHERE batch=? AND model=?');
    const previous = this.db.prepare('SELECT * FROM batch WHERE owner IS NOT NULL').get();
    if (previous) {
      try { process.kill(previous.owner, 0); }
      catch (error) {
        if (error.code === 'ESRCH') {
          const job = JSON.parse(previous.summary);
          job.status = 'paused';
          job.error = '上次运行中断，请手动继续';
          for (const r of job.rows) if (r.status === 'running') r.status = 'waiting';
          this.db.prepare('UPDATE batch SET summary=?,owner=NULL WHERE id=? AND owner=?')
            .run(JSON.stringify(job), job.id, previous.owner);
        }
      }
    }
  }
  // Backfill only the in-memory view of old results. Keep their saved grades intact.
  withUsage(job, answers) {
    for (const row of job.rows) {
      const recoverEnergy=job.mode==='performance' && row.metrics.tokensPerJ>0 &&
        !Object.hasOwn(row.metrics,'energyTokens');
      if (!row.done || (row.metrics.usage && !recoverEnergy)) continue;
      const key = job.id + '/' + row.model;
      if (!this.usageCache.has(key)) {
        const records = answers ? answers.filter(a => a.model === row.model) :
          this.readUsage.all(job.id, row.model).map(v => JSON.parse(v.payload));
        const view={usage:tokenUsage(records)};
        if (recoverEnergy) {
          const measured=energyMetrics(records.filter(a=>a.status==='ok'),row.total);
          view.energyTokens=measured.tokensPerJ===row.metrics.tokensPerJ ? measured.energyTokens : null;
        }
        this.usageCache.set(key,view);
      }
      const view=this.usageCache.get(key);
      row.metrics.usage ??= view.usage;
      if (recoverEnergy && view.energyTokens!=null) row.metrics.energyTokens=view.energyTokens;
    }
    return job;
  }
  jobs() {
    return this.db.prepare('SELECT summary FROM batch ORDER BY rowid DESC').all().map(r => this.withUsage(JSON.parse(r.summary)));
  }
  report(id,model) {
    ensure(typeof id === 'string', '任务编号无效');
    const data = this.db.prepare('SELECT summary FROM batch WHERE id=?').get(id);
    ensure(data, '任务不存在', 404);
    const job=JSON.parse(data.summary);
    const single=model!==undefined;
    if (single) {
      const row=job.rows.find(r=>r.model===model);
      ensure(row && job.rows.length>1,'请选择多模型任务中的一个模型',404);
      job.rows=[row];
      job.total=row.total;
      job.done=row.done;
    }
    // A per-model download should never parse or serialize the other models.
    const records=single ? this.db.prepare('SELECT payload FROM answer WHERE batch=? AND model=? ORDER BY rowid').all(id,model)
      : this.db.prepare('SELECT payload FROM answer WHERE batch=? ORDER BY rowid').all(id);
    const answers=records.map(r=>JSON.parse(r.payload));
    return { job: this.withUsage(job, answers), answers };
  }
  releaseInterrupted(id,mark) {
    const row=this.db.prepare('SELECT summary FROM batch WHERE id=? AND owner=?').get(id,process.pid);
    if (!row) return;
    const job=mark(JSON.parse(row.summary));
    const released=this.db.prepare('UPDATE batch SET summary=?,owner=NULL WHERE id=? AND owner=? AND summary=?')
      .run(JSON.stringify(job),id,process.pid,row.summary);
    ensure(released.changes===1,'任务状态恢复失败',500);
  }
  save(job, answers = []) {
    ensure(!job.demo && job.source !== 'demo' && !job.id.startsWith('demo-'), '不能保存演示任务');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const owner = job.status === 'running' ? process.pid : null;
      const other = this.db.prepare('SELECT id,owner FROM batch WHERE owner IS NOT NULL').get();
      ensure(!other || (!owner && other.id !== job.id) || (other.id === job.id && other.owner === process.pid),
        '另一进程正在评测，请先在原窗口停止', 409);
      ensure(this.put.run(job.id, JSON.stringify(job), owner).changes===1,'任务状态保存失败',500);
      for (const a of answers) {
        ensure(this.writeAnswer.run(job.id, a.model, a.question, JSON.stringify(a)).changes===1,'答卷保存失败',500);
        this.usageCache.delete(job.id + '/' + a.model);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      // SQLite may already have rolled back the transaction (e.g. disk full).
      try { this.db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }
  close() { this.db.close(); }
}
module.exports = { Store };
