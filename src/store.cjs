'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const { ensure } = require('./suite.cjs');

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
  jobs() {
    return this.db.prepare('SELECT summary FROM batch ORDER BY rowid DESC').all().map(r => JSON.parse(r.summary));
  }
  report(id) {
    ensure(typeof id === 'string', '任务编号无效');
    const data = this.db.prepare('SELECT summary FROM batch WHERE id=?').get(id);
    ensure(data, '任务不存在', 404);
    const answers = this.db.prepare('SELECT payload FROM answer WHERE batch=? ORDER BY rowid').all(id)
      .map(r => JSON.parse(r.payload));
    return { job: JSON.parse(data.summary), answers };
  }
  save(job, answers = []) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const owner = job.status === 'running' ? process.pid : null;
      const other = this.db.prepare('SELECT id,owner FROM batch WHERE owner IS NOT NULL').get();
      ensure(!other || (!owner && other.id !== job.id) || (other.id === job.id && other.owner === process.pid),
        '另一进程正在评测，请先在原窗口停止', 409);
      this.put.run(job.id, JSON.stringify(job), owner);
      for (const a of answers) this.writeAnswer.run(job.id, a.model, a.question, JSON.stringify(a));
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  close() { this.db.close(); }
}
module.exports = { Store };
