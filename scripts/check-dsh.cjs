'use strict';
// Explicit integration smoke test. Starts DSH with deterministic in-process
// replies. No model ID, model port, credentials, GPU or database needed.
const assert=require('node:assert/strict');
const {runHarness,supported}=require('../src/dsh.cjs');
const tasks=require('../datasets/harness.json');
const {evaluateAnswer,version}=require('../src/suite.cjs');
async function check(q) {
  const plan=[['list_files',{}],...q.requiredReads.map(path=>['read_file',{path}])];
  if (q.write) plan.push(['write_json',q.write]);
  let n=0;
  async function fixture(endpoint,body) {
    assert.equal(endpoint.port,undefined);
    assert.equal(body.model,'offline-fixture');
    assert.deepEqual(body.tools.map(t=>t.function.name).sort(),['list_files','read_file','write_json']);
    assert.equal(body.messages.filter(m=>m.role==='tool').length,n);
    const step=plan[n++], id='c'+n;
    const chunk=(delta,finish_reason=null)=>({id,object:'chat.completion.chunk',created:1,model:'local-bench',
      choices:[{index:0,delta,finish_reason}]});
    const delta=step ? {tool_calls:[{index:0,id:'call_'+n,type:'function',
      function:{name:step[0],arguments:JSON.stringify(step[1])}}]} : {content:JSON.stringify(q.answer)};
    const packets=[chunk({role:'assistant'}),chunk(delta),chunk({},step?'tool_calls':'stop'),
      {id,object:'chat.completion.chunk',model:'local-bench',created:1,choices:[],
        usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}}];
    return new Response(packets.map(p=>'data: '+JSON.stringify(p)+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'Content-Type':'text/event-stream'}});
  }
  const result=await runHarness({name:'offline-fixture'},'mock',{ctx:8192,dshVersion:supported},q,
    AbortSignal.timeout(25000),undefined,fixture,process.argv.includes('--debug') ?
      ({code,stderr,stdout})=>console.log(code,stderr,stdout.slice(-1500)) : undefined);
  assert.equal(result.output,JSON.stringify(q.answer));
  assert.equal(result.harness.turns,plan.length+1);
  assert.equal(result.inputTokens,100*n);
  assert.equal(result.tokens,20*n);
  assert.equal(result.harness.events.length,plan.length);
  assert.ok(result.harness.events.every(e=>e.ok));
  if(q.write) assert.deepEqual(result.harness.events.at(-1).value,q.write.value);
  result.status='ok';
  evaluateAnswer(q,result,version);
  assert.equal(result.score,100);
  console.log(q.id,'OK',n,'steps',plan.length,'virtual tool calls');
}
(async()=>{
  for (const q of process.argv.includes('--all') ? tasks : [tasks[7]]) await check(q);
})().catch(e=>{console.error(e);process.exitCode=1});
