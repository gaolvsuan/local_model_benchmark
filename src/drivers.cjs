'use strict';
const os = require('node:os');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);
const { setTimeout: delay } = require('node:timers/promises');
const { detect, ensure, sha, settings, legacyVersion, InputError, UnsupportedContext } = require('./suite.cjs');
const { counter, tokenFields, updateSnapshot, truncatedInput } = require('./usage.cjs');

function snapshot(gpus, cpu, ram) {
  const gpu = gpus.length === 1 ? gpus[0] : null;
  return {
    gpu: gpu?.name || gpus.map(g => g.name).join(' + '), detected: detect(gpu?.name),
    hardware: { driver: gpu?.driver, cpu, totalMiB: gpu?.totalMiB, ramMiB: ram.totalMiB },
    vramMiB: gpu?.usedMiB, gpuPct: gpu?.utilPercent, ramMiB: ram.totalMiB - ram.freeMiB,
    powerW: gpu?.powerW ?? null, tempC: gpu?.tempC ?? null, powerSource: gpu?.powerSource ?? null,
  };
}
function machineFromLuma(hw) {
  const gpus = hw?.gpus || (hw?.gpu ? [hw.gpu] : []);
  return snapshot(gpus, hw?.cpu?.model, hw?.ram || {});
}

const basic = ['name', 'memory.total', 'memory.used', 'driver_version', 'utilization.gpu'];
const temp = 'temperature.gpu', draw = 'power.draw', instant = 'power.draw.instant';
const sensorSets = [[temp, draw, instant], [temp, draw], [draw, instant], [draw], [temp], []];
function reading(value, max = Number.MAX_SAFE_INTEGER) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
  const n = Number(value);
  return n <= max ? n : null;
}
function gpuRow(line, sensors) {
  const [name, total, used, driver, pct, ...values] = line.split(',').map(s => s.trim());
  const sensor = (field, max) => reading(values[sensors.indexOf(field)], max);
  const now = sensor(instant, 2000);
  const powerW = now || sensor(draw, 2000) || null;
  return { name, totalMiB: reading(total), usedMiB: reading(used), driver, utilPercent: reading(pct, 100),
    tempC: sensor(temp, 150), powerW, powerSource: now ? 'instant' : powerW ? 'draw' : null };
}
function createGpuReader(execute = run) {
  // Older drivers reject an unknown query field. Remember the working subset
  // so normal sampling needs only one process, including when a value is N/A.
  let preferred = 0;
  return async () => {
    for (let i = preferred; i < sensorSets.length; i++) {
      const sensors = sensorSets[i];
      try {
        const { stdout } = await execute('nvidia-smi', [
          '--query-gpu=' + basic.concat(sensors).join(','), '--format=csv,noheader,nounits',
        ], { windowsHide: true, timeout: 4500 });
        preferred = i;
        return stdout.trim().split(/\r?\n/).filter(Boolean).map(line => gpuRow(line, sensors));
      } catch (error) {
        // Missing executable, timeout or driver failure: don't chain retries.
        if (error.killed || error.signal || (error.code !== 2 &&
            !/invalid field|not a valid field|unknown field/i.test([error.message,error.stdout,error.stderr].join(' ')))) break;
      }
    }
    return [];
  };
}
const readGpus = createGpuReader();
async function machine() {
  const ram = { totalMiB: Math.round(os.totalmem() / 1048576), freeMiB: Math.round(os.freemem() / 1048576) };
  return snapshot(await readGpus(), os.cpus()[0]?.model, ram);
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
    integrated: true, tokenize,
    models: () => engine.models.map(describe),
    async inspect() { await engine.poll(); return machineFromLuma(engine.hw); },
    sample: machine,
    idle: () => !engine.busy && !engine.proc && !['ready', 'starting', 'stopping'].includes(engine.status),
    async open(row, job, signal) {
      const selected = engine.models.filter(m => describe(m).id === row.model);
      ensure(selected.length === 1, '无法唯一匹配模型，请核对模型库');
      const m = selected[0];
      const input = { model: m.id, ctx: job.ctx, ngl: -1, threads: 0, kvType: m.engine === 'strata' ? 'int8' : 'f16', vision: false };
      const context = job.mode === 'context';
      const dedicated = context && engine.planBenchmark && engine.startBenchmark;
      if (context && m.contextTrain > 0 && job.ctx > m.contextTrain)
        throw new UnsupportedContext('超出模型声明的 ' + m.contextTrain + ' Token 上限');
      if (job.ctx > 524288 && (!dedicated || job.ctx !== 1048576 || m.engine !== 'llama' ||
          !Number.isSafeInteger(m.contextTrain) || m.contextTrain < job.ctx))
        throw new UnsupportedContext('1M 需要模型声明支持并安装 Luma 评测专用集成');
      const plan = dedicated ? engine.planBenchmark(input) : engine.plan(input);
      if (context && (plan.blocks.length || !(plan.ngl > 0)))
        throw new UnsupportedContext(plan.blocks.join(' · ') || '显存预算不足，无法分配 GPU 层');
      ensure(!plan.blocks.length, plan.blocks.join(' · '));
      ensure(plan.ngl > 0, '无法分配 GPU 层，纯 CPU 结果不纳入此榜');
      signal.throwIfAborted();
      if (dedicated) await engine.startBenchmark(input);
      else await engine.start(input);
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
    integrated: false, idle: () => true, sample: machine, tokenize,
    models: () => model ? [model] : [],
    async inspect() {
      if (!model) return machineFromLuma();
      if (!cached || Date.now() - cached.time > 4000) cached = { time: Date.now(), result: machine() };
      return cached.result;
    },
    async open(row, job, signal) {
      ensure(row.model === model.id, '本机模型与评测记录不匹配');
      if (job.ctx > 524288) throw new UnsupportedContext('1M 需要 Luma 核验模型、显存及内存，独立服务跳过');
      const response = await fetch('http://127.0.0.1:' + port + '/v1/models', {
        headers: key ? { Authorization: 'Bearer ' + key } : {}, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      });
      const record = response.ok && (await response.json()).data?.find(m => m.id === name);
      ensure(record, '本机接口没有返回所选模型 ID');
      if (job.mode === 'context' && [record.max_model_len, record.context_length, record.meta?.n_ctx_train,
          record.n_ctx_train, record.n_ctx].some(n => Number.isSafeInteger(n) && n > 0 && n < job.ctx))
        throw new UnsupportedContext('接口声明的窗口低于所选档位');
      return { port, name, key, loadMs: null, runtime: { mode: 'external', requestedCtx: job.ctx } };
    },
    // A pre-existing service is never owned by the benchmark.
    async close() {},
  };
}

// Calibration is optional. Its result is never used as a substitute for usage.
async function tokenize(endpoint, content, signal) {
  if (endpoint.noTokenizer) return null;
  const headers = { 'Content-Type':'application/json' };
  if (endpoint.key) headers.Authorization = 'Bearer ' + endpoint.key;
  try {
    const response = await fetch('http://127.0.0.1:' + endpoint.port + '/tokenize', {
      method:'POST', headers, redirect:'error', signal:AbortSignal.any([signal,AbortSignal.timeout(60000)]),
      body:JSON.stringify({ content, add_special:false, parse_special:false }),
    });
    if (!response.ok) {
      if ([404,405,501].includes(response.status)) endpoint.noTokenizer = true;
      await response.body?.cancel();
      return null;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 24 * 1024 * 1024) return null;
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return Array.isArray(data.tokens) ? data.tokens.length : null;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

function positive(value) { return Number.isFinite(value) && value > 0 ? value : null; }
function reportedTokens(usage, timings, version) {
  const cachedTokens = counter(usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens ?? timings.cache_n);
  const prompt = counter(timings.prompt_n);
  const fallback = version === legacyVersion ? prompt :
    prompt !== null && cachedTokens !== null ? prompt + cachedTokens : null;
  return tokenFields({ inputTokens: usage.prompt_tokens ?? usage.input_tokens ?? fallback,
    tokens: usage.completion_tokens ?? usage.output_tokens ?? timings.predicted_n, cachedTokens,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? usage.output_tokens_details?.reasoning_tokens });
}
async function completion(endpoint, engine, job, content, signal, limit, onUsage) {
  const body = { model: endpoint.name, messages: [{ role: 'user', content }],
    temperature: settings.temperature, seed: settings.seed, stream: true, stream_options: { include_usage: true },
    max_tokens: limit || (['performance','context'].includes(job.mode) ? settings.perfMax : settings.maxTokens) };
  if (engine === 'strata') body.reasoning_effort = job.thinking ? 'high' : 'off';
  else body.chat_template_kwargs = { enable_thinking: job.thinking };
  const headers = { 'Content-Type': 'application/json' };
  if (endpoint.key) headers.Authorization = 'Bearer ' + endpoint.key;
  const start = performance.now();
  const response = await fetch('http://127.0.0.1:' + endpoint.port + '/v1/chat/completions',
    { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal });
  const type=response.headers.get('content-type') || '';
  const stream=type.includes('text/event-stream');
  const usage = Object.create(null), timings = Object.create(null);
  function observe(packet) {
    if (!packet?.usage && !packet?.timings) return;
    updateSnapshot(usage,timings,packet);
    onUsage?.(reportedTokens(usage,timings,job.version));
  }
  if (!response.ok) {
    // Some local adapters include usage even for rejected requests. Preserve
    // only those counters, never the response body or provider error text.
    if (onUsage && (stream || type.includes('application/json'))) {
      try {
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > 65536) break;
          chunks.push(chunk);
        }
        if (size <= 65536) {
          const text=Buffer.concat(chunks).toString('utf8');
          if (!stream) observe(JSON.parse(text));
          else for (const line of text.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            const data=line.slice(5).trim();
            if (data && data!=='[DONE]') observe(JSON.parse(data));
          }
        }
      } catch { /* Retain the HTTP status if no usable counts were returned. */ }
    } else await response.body?.cancel();
    throw new InputError('本机模型接口返回 HTTP ' + response.status);
  }
  let output = '', first = null, last = null, finished = false, finishReason, inputTruncated = false;
  function read(data) {
    if (data === '[DONE]') { finished = true; return; }
    const packet = JSON.parse(data);
    // Each usage packet is a snapshot. Keep the latest counters even if the
    // stream subsequently ends in a timeout, invalid JSON or a server error.
    observe(packet);
    ensure(!packet.error, '推理服务返回异常');
    const choice = packet.choices?.[0];
    inputTruncated ||= truncatedInput(packet);
    const delta = choice?.delta || choice?.message;
    if (choice?.finish_reason) { finished = true; finishReason = choice.finish_reason; }
    if (delta?.content || delta?.reasoning_content || delta?.reasoning) {
      last = performance.now();
      if (stream) first ??= last;
      if (typeof delta.content === 'string') output += delta.content;
      ensure(output.length <= 32768, '输出超出保存上限');
    }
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
  const fields = reportedTokens(usage, timings, job.version);
  const { tokens } = fields;
  const fallback = first && last > first && tokens > 1 ? (tokens - 1) * 1000 / (last - first) : null;
  return { output: output.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, ''),
    finishReason, ...fields, inputTruncated,
    elapsedMs: performance.now() - start, ttftMs: first ? first - start : null,
    tps: positive(timings?.predicted_per_second) || fallback, promptTps: positive(timings?.prompt_per_second) };
}

module.exports = { luma, external, machineFromLuma, completion, describe, createGpuReader, reportedTokens };
