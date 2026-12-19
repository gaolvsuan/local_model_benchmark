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

module.exports = { counter, tokenFields, tokenUsage };
