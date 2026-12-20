'use strict';

// Samples are offsets on a monotonic clock. The session changes at every
// model open, so a paused job cannot accumulate energy while it is stopped.
const periodMs = 1000;
const radiusMs = periodMs * 1.25;
const validPower = n => Number.isFinite(n) && n > 0 && n <= 2000;
const validTemp = n => Number.isFinite(n) && n >= 0 && n <= 150;
const measured = n => Math.round(n * 1e9) / 1e9;

function readTelemetry(raw, timeout, ensure) {
  ensure(raw && typeof raw === 'object', '采样记录无效');
  const { session, startMs, durationMs, powerSource, samples } = raw;
  ensure(typeof session === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(session), '采样会话无效');
  ensure(Number.isFinite(startMs) && startMs >= 0 && startMs <= 1e12 &&
    Number.isFinite(durationMs) && durationMs > 0 && durationMs <= timeout * 1000 + 30000, '采样时段无效');
  ensure(Array.isArray(samples) && samples.length <= Math.ceil(durationMs / periodMs) + 2, '采样数异常');
  ensure([null, 'instant', 'draw', 'mixed'].includes(powerSource), '功耗来源无效');
  let prev = -1, hasPower = false;
  const clean = samples.map(s => {
    ensure(Array.isArray(s) && s.length === 3, '采样点格式错误');
    const [offset, power, temp] = s;
    ensure(Number.isFinite(offset) && offset >= 0 && offset <= durationMs && offset > prev, '采样时刻无效');
    ensure((power === null || validPower(power)) && (temp === null || validTemp(temp)), '功耗或温度超出范围');
    prev = offset;
    hasPower ||= power !== null;
    return [offset, power, temp];
  });
  ensure(hasPower === (powerSource !== null), '功耗来源与读数不一致');
  return { session, startMs, durationMs, powerSource, samples: clean };
}

function validateWindows(answers, ensure) {
  const windows = answers.map(a => a.telemetry).filter(Boolean).sort((a,b) => a.startMs - b.startMs);
  const ends = new Map();
  for (const w of windows) {
    ensure(w.startMs >= (ends.get(w.session) ?? 0) - 0.001, '同一会话内的采样时段重叠');
    ends.set(w.session, w.startMs + w.durationMs);
  }
}

// Give each reading the time nearest to it, capped on both sides. Intersect
// these non-overlapping intervals with actual request windows. This also
// handles short consecutive requests which finish within one sampling tick.
function integrate(windows) {
  windows.sort((a,b) => a.startMs - b.startMs);
  const points = [];
  for (const w of windows) {
    for (const [t,power] of w.samples) {
      if (validPower(power)) points.push([w.startMs + t, power]);
    }
  }
  let covered = 0, joules = 0, first = 0;
  for (let i = 0; i < points.length; i++) {
    const [t, power] = points[i];
    const left = Math.max(t - radiusMs, i ? (t + points[i-1][0])/2 : -Infinity);
    const right = Math.min(t + radiusMs, i+1 < points.length ? (t + points[i+1][0])/2 : Infinity);
    while (first < windows.length && windows[first].startMs + windows[first].durationMs <= left) first++;
    for (let k = first; k < windows.length && windows[k].startMs < right; k++) {
      const w = windows[k];
      const dt = Math.max(0, Math.min(right, w.startMs + w.durationMs) - Math.max(left, w.startMs));
      covered += dt;
      joules += power * dt / 1000;
    }
  }
  return { covered, joules };
}

function energyMetrics(ok, total) {
  const sessions = new Map(), sources = new Set();
  let powerSamples = 0, tempSamples = 0, peakPowerW = null, peakTempC = null;
  let sumTemp = 0, duration = 0, tokens = 0, covered = 0, joules = 0;
  let timed = ok.length > 0, counted = true;
  for (const a of ok) {
    if (Number.isSafeInteger(a.tokens) && a.tokens > 0) tokens += a.tokens;
    else counted = false;
    const w = a.telemetry;
    if (!w) { timed = false; continue; }
    duration += w.durationMs;
    if (!sessions.has(w.session)) sessions.set(w.session, []);
    sessions.get(w.session).push(w);
    if (w.powerSource) sources.add(w.powerSource);
    for (const [,power,temp] of w.samples) {
      if (validPower(power)) {
        powerSamples++;
        peakPowerW = Math.max(peakPowerW ?? 0, power);
      }
      if (validTemp(temp)) {
        tempSamples++;
        sumTemp += temp;
        peakTempC = Math.max(peakTempC ?? 0, temp);
      }
    }
  }
  for (const windows of sessions.values()) {
    const partial = integrate(windows);
    covered += partial.covered;
    joules += partial.joules;
  }
  const powerSource = sources.size > 1 ? 'mixed' : [...sources][0] ?? null;
  const complete = timed && duration > 0 && Math.abs(duration - covered) < 0.001;
  const enough = complete && powerSamples >= 3 && joules > 0 && ['instant','draw'].includes(powerSource);
  const eligible = enough && counted && ok.length === total;
  return {
    powerSamples, tempSamples, powerSource, peakPowerW, peakTempC,
    avgPowerW: covered > 0 ? measured(joules * 1000 / covered) : null,
    avgTempC: tempSamples ? measured(sumTemp / tempSamples) : null,
    coveragePct: timed && duration > 0 ? (complete ? 100 : Math.min(99.99, Math.round(covered * 10000 / duration) / 100)) : null,
    energyWh: enough ? measured(joules / 3600) : null,
    energyTokens: eligible ? tokens : null,
    tokensPerJ: eligible ? measured(tokens / joules) : null,
    whPer1k: eligible ? measured(joules / 3.6 / tokens) : null,
  };
}

module.exports = { periodMs, validPower, validTemp, readTelemetry, validateWindows, energyMetrics };
