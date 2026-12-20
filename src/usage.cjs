'use strict';

const counter = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12 ? value : null;
function subset(value, total) {
  const n = counter(value);
  return total !== null && n > total ? null : n;
}

function tokenFields(record) {
  const inputTokens = counter(record.inputTokens), tokens = counter(record.tokens);
  return { inputTokens, tokens, cachedTokens: subset(record.cachedTokens, inputTokens),
    reasoningTokens: subset(record.reasoningTokens, tokens) };
}

// These are snapshots, never deltas. Only update fields with a usable
// reading, even when the provider switches aliases between packets.
function updateSnapshot(usage,timings,packet) {
  const u=packet.usage,t=packet.timings;
  const input=counter(u?.prompt_tokens) ?? counter(u?.input_tokens);
  const output=counter(u?.completion_tokens) ?? counter(u?.output_tokens);
  if (input!==null) usage.prompt_tokens=input;
  if (output!==null) usage.completion_tokens=output;
  const cached=subset(u?.prompt_tokens_details?.cached_tokens,usage.prompt_tokens) ??
    subset(u?.input_tokens_details?.cached_tokens,usage.prompt_tokens);
  const reasoning=subset(u?.completion_tokens_details?.reasoning_tokens,usage.completion_tokens) ??
    subset(u?.output_tokens_details?.reasoning_tokens,usage.completion_tokens);
  if (cached!==null) usage.prompt_tokens_details={cached_tokens:cached};
  if (reasoning!==null) usage.completion_tokens_details={reasoning_tokens:reasoning};
  for (const key of ['cache_n','prompt_n','predicted_n']) {
    if (counter(t?.[key])!==null) timings[key]=t[key];
  }
  for (const key of ['predicted_per_second','prompt_per_second']) {
    if (Number.isFinite(t?.[key]) && t[key]>0) timings[key]=t[key];
  }
}
function truncatedInput(packet) {
  const choice=packet.choices?.[0];
  return packet.truncated===true || packet.input_truncated===true ||
    choice?.truncated===true || choice?.input_truncated===true;
}

// Missing counters do not mean zero. Combine paired fields only within one
// attempt, even if a later retry reports the counter the first one omitted.
function tokenUsage(answers) {
  const sums = { inputTokens: 0, tokens: 0, totalTokens: 0, cachedTokens: 0, reasoningTokens: 0, uncachedTokens: 0 };
  const counts = { ...sums };
  let requests = 0, cacheInput = 0;
  function add(key, value) {
    if (value !== null) { sums[key] += value; counts[key]++; }
  }
  function record(attempt) {
    requests++;
    const fields = tokenFields(attempt);
    for (const key of Object.keys(fields)) add(key, fields[key]);
    const { inputTokens, tokens, cachedTokens } = fields;
    if (inputTokens !== null && tokens !== null) add('totalTokens', inputTokens + tokens);
    if (inputTokens !== null && cachedTokens !== null) {
      cacheInput += inputTokens;
      add('uncachedTokens', inputTokens - cachedTokens);
    }
  }
  for (const answer of answers) {
    for (const previous of answer.failedAttempts ?? []) record(previous);
    if (answer.status !== 'unsupported' && !answer.notSent) record(answer);
  }
  for (const key of Object.keys(sums)) {
    if (!counts[key] || !Number.isSafeInteger(sums[key])) sums[key] = null;
  }
  const avgTokens = sums.totalTokens === null ? null : Math.round(sums.totalTokens / counts.totalTokens * 100) / 100;
  const cachePct = cacheInput > 0 && Number.isSafeInteger(cacheInput)
    ? Math.round((cacheInput - sums.uncachedTokens) / cacheInput * 10000) / 100 : null;
  return { ...sums, cachePct, avgTokens, requests, counts };
}

module.exports = { counter, tokenFields, tokenUsage, updateSnapshot, truncatedInput };
