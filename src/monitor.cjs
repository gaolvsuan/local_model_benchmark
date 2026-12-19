'use strict';
const { randomUUID } = require('node:crypto');
const { periodMs, validPower, validTemp } = require('./energy.cjs');

// One clock and one sampler per opened model. Refreshing the UI never triggers
// extra hardware queries. Samples belong to the request active on receipt.
class Monitor {
  constructor(driver, job, row, now = () => performance.now()) {
    this.driver = driver;
    this.job = job;
    this.row = row;
    this.now = now;
    this.origin = now();
    this.session = randomUUID();
    this.phase = 'loading';
    this.latest = null;
    this.current = null;
    this.closed = false;
    this.busy = false;
  }
  start(initial) {
    this.update(initial, false);
    this.timer = setInterval(() => this.poll(), periodMs);
  }
  async poll() {
    if (this.closed || this.busy) return;
    this.busy = true;
    const duringRun = this.phase === 'running';
    let hw;
    try { hw = await this.driver.sample(); }
    catch { /* A failed poll leaves a gap, not a zero reading. */ }
    finally { this.busy = false; }
    if (!this.closed) this.update(hw, duringRun);
  }
  update(hw, duringRun) {
    const time = this.now() - this.origin;
    const match = hw?.detected === this.job.profile && hw.hardware?.driver === this.job.hardware.driver;
    const source = match && ['instant','draw'].includes(hw.powerSource) ? hw.powerSource : null;
    const powerW = source && validPower(hw.powerW) ? hw.powerW : null;
    const tempC = match && validTemp(hw.tempC) ? hw.tempC : null;
    this.latest = { time, powerW, tempC, powerSource: powerW === null ? null : source };
    if (match) {
      for (const key of ['vramMiB', 'ramMiB', 'gpuPct']) {
        if (Number.isFinite(hw[key])) this.row.metrics[key] = Math.max(this.row.metrics[key] || 0, hw[key]);
      }
    }
    const w = this.current;
    if (!w || !duringRun) return;
    if (powerW !== null) w.powerSource = w.powerSource && w.powerSource !== source ? 'mixed' : source;
    w.samples.push([time - w.startMs, powerW, tempC]);
  }
  begin() {
    this.phase = 'running';
    this.current = { session: this.session, startMs: this.now() - this.origin, powerSource: null, samples: [] };
  }
  finish() {
    const w = this.current;
    this.current = null;
    w.durationMs = Math.max(0.001, this.now() - this.origin - w.startMs);
    return w;
  }
  live() {
    if (this.closed || !this.latest) return null;
    const { time, ...fields } = this.latest;
    return { model: this.row.model, phase: this.phase, ...fields, ageMs: this.now() - this.origin - time };
  }
  stop() {
    this.closed = true;
    clearInterval(this.timer);
    this.current = null;
  }
}

module.exports = { Monitor };
