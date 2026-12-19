'use strict';
const os = require('node:os');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);
const { setTimeout: delay } = require('node:timers/promises');
const { detect, ensure, sha, settings, legacyVersion, InputError } = require('./suite.cjs');

function snapshot(gpus, cpu, ram) {
  const gpu = gpus.length === 1 ? gpus[0] : null;
  return {
    gpu: gpu?.name || gpus.map(g => g.name).join(' + '), detected: detect(gpu?.name),
    hardware: { driver: gpu?.driver, cpu, totalMiB: gpu?.totalMiB, ramMiB: ram.totalMiB },
    vramMiB: gpu?.usedMiB, gpuPct: gpu?.utilPercent, ramMiB: ram.totalMiB - ram.freeMiB,
  };
}
function machineFromLuma(hw) {
  const gpus = hw?.gpus || (hw?.gpu ? [hw.gpu] : []);
  return snapshot(gpus, hw?.cpu?.model, hw?.ram || {});
}
async function machine() {
  const ram = { totalMiB: Math.round(os.totalmem() / 1048576), freeMiB: Math.round(os.freemem() / 1048576) };
  let gpus = [];
  try {
    const { stdout } = await run('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,driver_version,utilization.gpu',
      '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 4500 });
    gpus = stdout.trim().split(/\r?\n/).map(line => {
      const [name, total, used, driver, pct] = line.split(',').map(s => s.trim());
      return { name, totalMiB: +total, usedMiB: +used, driver, utilPercent: +pct };
    });
  } catch { /* An unverified device can view reports only. */ }
  return snapshot(gpus, os.cpus()[0]?.model, ram);
}
function describe(m) {
  const { name, engine, quant = '', sizeBytes = 0 } = m;
  const variant = engine === 'strata' ? (m.variant || 'Trunk 40') : '';
  const id = 'model-' + sha([name, engine, quant, sizeBytes, variant]).slice(0, 20);
  return { id, name: variant && !name.toLowerCase().includes(variant.toLowerCase()) ? name + ' · ' + variant : name, engine, quant, sizeBytes };
}
function luma(engine) {
  let owned;
  return {
    integrated: true,
    models: () => engine.models.map(describe),
    async inspect() { await engine.poll(); return machineFromLuma(engine.hw); },
    sample: machine,
    idle: () => !engine.busy && !engine.proc && !['ready', 'starting', 'stopping'].includes(engine.status),
    async open(row, job, signal) {
      const selected = engine.models.filter(m => describe(m).id === row.model);
      ensure(selected.length === 1, '无法唯一匹配模型，请核对模型库');
      const m = selected[0];
      const input = { model: m.id, ctx: job.ctx, ngl: -1, threads: 0, kvType: m.engine === 'strata' ? 'int8' : 'f16', vision: false };
      const plan = engine.plan(input);
      ensure(!plan.blocks.length, plan.blocks.join(' · '));
      ensure(plan.ngl > 0, '无法分配 GPU 层，纯 CPU 结果不纳入此榜');
      signal.throwIfAborted();
      await engine.start(input);
      owned = engine.proc;
      while (engine.status === 'starting' && engine.proc === owned) await delay(350, undefined, { signal });
      ensure(engine.status === 'ready' && owned && engine.proc === owned, '引擎未就绪，请查看 Luma 日志');
      const { ctx, ngl, threads, kvType, mode, name, port, readyAt, started } = engine.info;
      ensure(ngl > 0 && ctx === job.ctx, '实际配置与评测要求不符');
      return { port, name, key: engine.secret, loadMs: readyAt - started,
        runtime: { ngl, threads, kvType, ctx, mode, build: engine.runtimes[m.variant === 'Compact' ? 'compact' : m.engine] } };
    },
    async close() {
      if (owned && engine.proc === owned) await engine.stop();
      owned = null;
    },
  };
}

function external({ name, port = 8080, engine = 'openai-compatible', quant = '', key }) {
  ensure(Number.isInteger(port) && port >= 1024 && port <= 65535, '仅支持本机 1024–65535 端口');
  ensure(!name || (name.length <= 200 && !/[\\/][\\/]|[\r\n]/.test(name)), '模型名无效');
  const model = name && describe({ name, engine, quant });
  let cached;
  return {
    integrated: false, idle: () => true, sample: machine,
    models: () => model ? [model] : [],
    async inspect() {
      if (!model) return machineFromLuma();
      if (!cached || Date.now() - cached.time > 4000) cached = { time: Date.now(), result: machine() };
      return cached.result;
    },
    async open(row, job, signal) {
      ensure(row.model === model.id, '本机模型与评测记录不匹配');
      const response = await fetch('http://127.0.0.1:' + port + '/v1/models', {
        headers: key ? { Authorization: 'Bearer ' + key } : {}, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      });
      ensure(response.ok && (await response.json()).data?.some(m => m.id === name), '本机接口没有返回所选模型 ID');
      return { port, name, key, loadMs: null, runtime: { mode: 'external', requestedCtx: job.ctx } };
    },
    // A pre-existing service is never owned by the benchmark.
    async close() {},
  };
}

function positive(value) { return Number.isFinite(value) && value > 0 ? value : null; }
async function completion(endpoint, engine, job, content, signal, limit) {
  const body = { model: endpoint.name, messages: [{ role: 'user', content }],
    temperature: settings.temperature, seed: settings.seed, stream: true, stream_options: { include_usage: true },
    max_tokens: limit || (job.mode === 'performance' ? settings.perfMax : settings.maxTokens) };
  if (engine === 'strata') body.reasoning_effort = job.thinking ? 'high' : 'off';
  else body.chat_template_kwargs = { enable_thinking: job.thinking };
  const headers = { 'Content-Type': 'application/json' };
  if (endpoint.key) headers.Authorization = 'Bearer ' + endpoint.key;
  const start = performance.now();
  const response = await fetch('http://127.0.0.1:' + endpoint.port + '/v1/chat/completions',
    { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal });
  if (!response.ok) {
    await response.body?.cancel();
    throw new InputError('本机模型接口返回 HTTP ' + response.status);
  }
  let output = '', first = null, last = null, usage, timings, finished = false, finishReason;
  const stream = response.headers.get('content-type')?.includes('text/event-stream');
  function read(data) {
    if (data === '[DONE]') { finished = true; return; }
    const packet = JSON.parse(data);
    ensure(!packet.error, '推理服务返回异常');
    const choice = packet.choices?.[0];
    const delta = choice?.delta || choice?.message;
    if (choice?.finish_reason) { finished = true; finishReason = choice.finish_reason; }
    if (delta?.content || delta?.reasoning_content || delta?.reasoning) {
      last = performance.now();
      if (stream) first ??= last;
      if (typeof delta.content === 'string') output += delta.content;
      ensure(output.length <= 32768, '输出超出保存上限');
    }
    usage = packet.usage ?? usage;
    timings = packet.timings ?? timings;
  }
  const decoder = new TextDecoder();
  let pending = '', bytes = 0;
  function consume(line) {
    if (line.startsWith('data:')) read(line.slice(5).trim());
  }
  for await (const chunk of response.body) {
    bytes += chunk.length;
    ensure(bytes <= 8388608, '流式响应过大');
    pending += decoder.decode(chunk, { stream: true });
    if (stream) {
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const line of lines) consume(line.trim());
    }
  }
  pending += decoder.decode();
  if (stream) consume(pending.trim());
  else read(pending);
  ensure(finished || (!stream && last), '推理响应意外中断');
  ensure(last || finishReason === 'length' || (job.version !== legacyVersion && finishReason === 'max_tokens'), '未收到模型输出');
  const tokens = positive(usage?.completion_tokens ?? timings?.predicted_n);
  const fallback = first && last > first && tokens > 1 ? (tokens - 1) * 1000 / (last - first) : null;
  const cachedTokens = usage?.prompt_tokens_details?.cached_tokens ?? timings?.cache_n;
  const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens;
  const counted = Number.isSafeInteger(cachedTokens) && cachedTokens >= 0 ? cachedTokens : null;
  const total = job.version === legacyVersion ? timings?.prompt_n :
    counted !== null && Number.isSafeInteger(timings?.prompt_n) ? timings.prompt_n + counted : null;
  return { output: output.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, ''),
    finishReason, tokens, inputTokens: positive(usage?.prompt_tokens ?? total), cachedTokens: counted,
    reasoningTokens: Number.isSafeInteger(reasoningTokens) && reasoningTokens >= 0 ? reasoningTokens : null,
    elapsedMs: performance.now() - start, ttftMs: first ? first - start : null,
    tps: positive(timings?.predicted_per_second) || fallback, promptTps: positive(timings?.prompt_per_second) };
}

module.exports = { luma, external, machineFromLuma, completion, describe };
