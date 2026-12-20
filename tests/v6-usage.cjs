'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {completion}=require('../src/drivers.cjs');
const {exchangeStep,rollup,finishFields}=require('../src/dsh.cjs');
const {tokenUsage}=require('../src/usage.cjs');

const counts={usage:{prompt_tokens:100,completion_tokens:12,prompt_tokens_details:{cached_tokens:60},
  completion_tokens_details:{reasoning_tokens:4}}};
const sparse={usage:{prompt_tokens:null,completion_tokens:-1,prompt_tokens_details:{cached_tokens:999},
  completion_tokens_details:{reasoning_tokens:null}}};
const text=packets=>packets.map(x=>'data: '+JSON.stringify(x)+'\r\n\r\n').join('')+'data: [DONE]\n\n';
const stream=(...packets)=>new Response(text(packets),{headers:{'Content-Type':'text/event-stream'}});
const single={inputTokens:100,tokens:12,cachedTokens:60,reasoningTokens:4};

test('v6 direct requests preserve valid counters, timings and input truncation across packets',async t=>{
  const timing={timings:{predicted_per_second:40,prompt_per_second:800}};
  const end={choices:[{delta:{content:'ok'},finish_reason:'stop'}],timings:{predicted_per_second:null}};
  let flag;
  t.mock.method(globalThis,'fetch',async()=>stream(counts,timing,flag,sparse,end));
  for (const [mode,meta] of [['performance',{input_truncated:true}],['context',{truncated:true}],
    ['local',{choices:[{truncated:true}]}],['quick',{choices:[{input_truncated:true}]}],['performance',{}]]) {
    flag=meta;
    const usage=[];
    const result=await completion({name:'sample'},'llama',{mode},'test',undefined,128,u=>usage.push(u));
    assert.equal(result.inputTruncated,Object.keys(flag).length>0);
    assert.equal(result.tps,40);
    assert.equal(result.promptTps,800);
    assert.deepEqual(usage.at(-1),single);
  }
});

test('v6 direct HTTP errors retain JSON and SSE counters without exposing provider text',async t=>{
  const replies=[Response.json({...counts,error:'private'},{status:429}),
    new Response(text([counts,sparse,{error:'private'}]),{status:429,headers:{'content-type':'text/event-stream'}})];
  t.mock.method(globalThis,'fetch',async()=>replies.shift());
  for (let i=0;i<2;i++) {
    let last;
    await assert.rejects(completion({name:'sample'},'llama',{mode:'performance'},'test',undefined,128,u=>last=u),
      e=>e.message.includes('HTTP 429') && !e.message.includes('private'));
    assert.deepEqual(last,single);
  }
});

test('v6 Harness a late failure without counters clears earlier complete coverage',async()=>{
  const steps=[],usage=[];
  const send=f=>exchangeStep(steps,u=>usage.push(u),f);
  await send(()=>stream(counts));
  assert.deepEqual(usage.at(-1),single);
  await assert.rejects(send(()=>new Response('busy',{status:503})),/HTTP 503/);
  assert.deepEqual(usage.at(-1),rollup(steps));
  assert.equal(usage.at(-1).tokens,null);
  assert.equal(usage.at(-1).inputTokens,null);
  const total=tokenUsage([usage.at(-1)]);
  assert.equal(total.counts.totalTokens,0);
  assert.equal(total.totalTokens,null);
});

test('v6 Harness HTTP errors retain reported counters and avoid disclosing provider messages',async()=>{
  const steps=[];
  let last;
  const send=f=>exchangeStep(steps,u=>last=u,f);
  await send(()=>stream(counts));
  const error={error:'sensitive provider detail',usage:{input_tokens:5,output_tokens:0}};
  await assert.rejects(send(()=>Response.json(error,{status:429})),
    e=>e.message.includes('HTTP 429') && !e.message.includes('sensitive'));
  assert.deepEqual(last,{inputTokens:105,tokens:12,cachedTokens:null,reasoningTokens:null});
  await assert.rejects(send(()=>{ throw new Error('timeout'); }),/timeout/);
  assert.equal(last.inputTokens,null);
});

test('v6 Harness a broken SSE connection retains the last valid snapshot across chunk boundaries',async()=>{
  const steps=[];
  let last;
  const bytes=Buffer.from(text([counts,sparse]));
  const response={ok:true,headers:new Headers({'content-type':'text/event-stream'}),
    body:(async function*(){yield bytes.subarray(0,19);yield bytes.subarray(19);throw Error('broken');})()};
  await assert.rejects(exchangeStep(steps,u=>last=u,()=>response),/broken/);
  assert.deepEqual(last,single);
});

test('v6 Harness separates server input clipping, model output clipping and the step budget',async()=>{
  const steps=[];
  const transfer=await exchangeStep(steps,null,()=>stream({input_truncated:true},counts,sparse));
  assert.equal(transfer.bytes.toString('utf8'),text([{input_truncated:true},counts,sparse]));
  assert.deepEqual(rollup(steps),single);
  assert.deepEqual(finishFields({},steps,false),{inputTruncated:true,finishReason:'stop'});
  assert.deepEqual(finishFields({harnessV5:true},steps,false),{finishReason:'stop'});
  await exchangeStep(steps,null,()=>Response.json({truncated:true}));
  assert.deepEqual(finishFields({harnessV5:true},steps,false),{finishReason:'length'});
  assert.deepEqual(finishFields({},steps,false),{inputTruncated:true,finishReason:'stop'});
  const output=[];
  await exchangeStep(output,null,()=>stream({choices:[{finish_reason:'length'}]}));
  assert.deepEqual(finishFields({harnessV6:true},output,false),{inputTruncated:false,finishReason:'length',limitReason:'output'});
  assert.deepEqual(finishFields({harnessV6:true},output,true),{inputTruncated:false,finishReason:'length',limitReason:'calls'});
});

test('v6 counters can switch aliases, keep timing fallbacks and preserve measured zeroes',async()=>{
  const steps=[];
  await exchangeStep(steps,null,()=>stream(counts,{usage:{input_tokens:150,output_tokens:13}},
    {usage:{prompt_tokens_details:{cached_tokens:0}}}));
  assert.deepEqual(rollup(steps),{inputTokens:150,tokens:13,cachedTokens:0,reasoningTokens:4});
  const fromTiming=[];
  await exchangeStep(fromTiming,null,()=>stream(
    {timings:{prompt_n:75,cache_n:25,predicted_n:10}},
    {timings:{prompt_n:-1,cache_n:null,predicted_n:1.5}}));
  assert.deepEqual(rollup(fromTiming),{inputTokens:100,tokens:10,cachedTokens:25,reasoningTokens:null});
});
