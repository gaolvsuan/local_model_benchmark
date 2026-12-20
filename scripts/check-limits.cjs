'use strict';
// Run a real DSH CLI with in-memory synthetic replies. No model server,
// GPU probing, credential, dataset solution or benchmark database is used.
const assert=require('node:assert/strict');
const {runHarness,supported}=require('../src/dsh.cjs');
const {budget}=require('../src/projects.cjs');
const {evaluateAnswer,version}=require('../src/suite.cjs');

const single={category:'harness',type:'json',id:'single-probe',requiredReads:['first'],
  files:{first:'fixture'},prompt:'读取 first，再回复一个空 JSON 对象。',answer:{}};
const multiple={...single,id:'dialogue-probe',group:'dialogue',
  files:{first:'fixture',second:'next',third:'last'},
  turns:['first','second','third'].map(path=>({
    prompt:'读取 '+path+'，再回复一个空 JSON 对象。',requiredReads:[path],answer:{}
  }))};
function packet(step,delta,finish_reason=null) {
  return {id:'probe-'+step,object:'chat.completion.chunk',created:1,model:'local-bench',
    choices:[{index:0,delta,finish_reason}]};
}
async function check(q,round,reason) {
  let calls=0;
  const capped=reason==='calls',last=reason==='last';
  async function synthetic(endpoint,body) {
    assert.equal(endpoint.port,undefined);
    assert.equal(endpoint.key,undefined);
    assert.equal(body.model,'offline-test');
    const step=++calls;
    const r=body.messages.filter(m=>m.role==='user').length;
    const read=body.messages.at(-1).role==='user' || (capped && r===round) || (last && step<budget(q));
    const path=(q.turns?.[r-1]||q).requiredReads[0];
    const tool={index:0,id:'call-'+step,type:'function',
      function:{name:'read_file',arguments:JSON.stringify({path})}};
    const stop=!read && r===round && !capped && !last;
    const delta=read || (stop && reason==='max_tokens') ? {tool_calls:[tool]}:{content:stop?'{':'{}'};
    const chunks=[packet(step,{role:'assistant'}),packet(step,delta),
      packet(step,{},stop?reason:read?'tool_calls':'stop'),
      {usage:{prompt_tokens:10,completion_tokens:2}}];
    return new Response(chunks.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'Content-Type':'text/event-stream'}});
  }
  const record=await runHarness({name:'offline-test'},'offline',{ctx:32768,dshVersion:supported},q,
    AbortSignal.timeout(30000),undefined,synthetic);
  const steps=capped||last?budget(q):round*2;
  assert.equal(calls,steps);
  assert.equal(record.inputTokens,10*steps);
  assert.equal(record.tokens,2*steps);
  assert.equal(record.harness.turns,steps);
  assert.equal(record.harness.events.length,capped?steps-round+1:last?steps-1:round);
  assert.ok(record.harness.events.every(e=>e.ok));
  assert.deepEqual(record.harness.responses,q.turns?Array(round-1).fill('{}'):undefined);
  record.status='ok';
  evaluateAnswer(q,record,version);
  if (last) {
    assert.equal(record.finishReason,'stop');
    assert.equal(record.output,'{}');
    assert.equal(record.limitReason,undefined);
    assert.equal(record.score,100);
    assert.equal(record.practicalScore,100);
    console.log(JSON.stringify({fixture:q.id,round,reason,calls,strict:record.score,practical:record.practicalScore}));
    return;
  }
  assert.equal(record.output,'');
  assert.equal(record.finishReason,'length');
  assert.equal(record.limitReason,capped?'calls':'output');
  assert.equal(record.limitStep,capped?undefined:steps);
  assert.equal(record.limitRound,capped?undefined:round);
  assert.equal(record.status,'ok');
  assert.equal(record.score,0);
  assert.equal(record.failure,capped?'调用上限':'输出上限');
  for (let i=0;i<round-1;i++)
    assert.ok(record.stages[i+1].score===record.stages[i+1].max && record.stages[i+1].score>0);
  assert.equal(record.stages[round].score,0);
  console.log(JSON.stringify({fixture:q.id,round,reason,calls,strict:record.score,practical:record.practicalScore}));
}

async function main() {
  await check(single,1,'length');
  await check(multiple,2,'max_tokens');
  await check(multiple,3,'length');
  await check(single,1,'calls');
  await check(multiple,3,'calls');
  await check(single,1,'last');
  // A provider error must not become a completed, partial-credit test,
  // even if an adapter also emits a limit flag in the same response.
  let usage;
  const failed=async()=>Response.json({error:{message:'private failure'},
    choices:[{finish_reason:'length'}],usage:{prompt_tokens:10,completion_tokens:1}});
  await assert.rejects(runHarness({name:'offline-test'},'offline',{ctx:8192,dshVersion:supported},
    single,AbortSignal.timeout(30000),u=>{usage=u},failed),
    e=>e.message.includes('推理服务返回异常') && !e.message.includes('private failure'));
  assert.equal(usage.tokens,1);
  console.log(JSON.stringify({fixture:single.id,providerError:'preserved',usage:usage.tokens}));
}
main().catch(error=>{console.error(error);process.exitCode=1});
