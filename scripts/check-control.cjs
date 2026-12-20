'use strict';
// Exercise the installed DSH CLI with deterministic packets. The callback
// below is the only upstream, and no engine, GPU or official store is used.
const assert=require('node:assert/strict');
const {options,select,evaluateAnswer,version}=require('../src/suite.cjs');
const {runHarness,supported,promptsFor}=require('../src/dsh.cjs');
const cases=[...require('../src/control-classic.cjs'),...require('../src/control-advanced.cjs')];

async function check(q,item,job) {
  const prompts=promptsFor(q);
  const files=Object.keys(q.files);
  let calls=0;
  async function scripted(endpoint,body) {
    assert.equal(endpoint.port,undefined);
    assert.equal(body.model,'offline-control');
    const index=Math.floor(calls/2),read=calls++%2===0;
    assert(index<3);
    const messages=body.messages.filter(m=>m.role==='user');
    assert.equal(messages.length,index+1);
    assert(JSON.stringify(messages.at(-1)).includes(JSON.stringify(prompts[index]).slice(1,-1)));
    assert.deepEqual(body.tools.map(t=>t.function.name).sort(),['list_files','read_file']);
    if (!read) {
      const response=body.messages.filter(m=>m.role==='tool').at(-1);
      assert(response && JSON.stringify(response.content).includes(JSON.stringify(q.files[files[index]].trim()).slice(1,-1)));
    }
    const id=q.id+'-'+calls;
    const delta=read?{tool_calls:[{index:0,id,type:'function',function:{name:'read_file',
      arguments:JSON.stringify({path:files[index]})}}]}:{content:JSON.stringify(item.rounds[index].expected)};
    const packet=(delta,finish_reason=null)=>({id,object:'chat.completion.chunk',created:1,model:'local-bench',
      choices:[{index:0,delta,finish_reason}]});
    const frames=[packet({role:'assistant'}),packet(delta),packet({},read?'tool_calls':'stop')];
    return new Response(frames.map(v=>'data: '+JSON.stringify(v)+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'Content-Type':'text/event-stream'}});
  }
  const record=await runHarness({name:'offline-control'},'mock',job,q,AbortSignal.timeout(60000),undefined,scripted)
    .catch(e=>{throw Error(q.id+' (step '+calls+'): '+e.message);});
  record.status='ok';
  evaluateAnswer(q,record,version);
  assert.equal(calls,6);
  assert.equal(record.score,100,q.id+' '+record.scoreNote);
  assert.equal(record.practicalScore,100);
  assert(record.controlTrace.matches.every(Boolean));
  assert.deepEqual(record.harness.events.map(e=>e.round),[1,2,3]);
  return calls;
}

async function main() {
  const job={...options({profile:'4070-laptop',mode:'harness',groups:['control'],repeats:1}),dshVersion:supported};
  const tasks=select(job);
  assert.equal(tasks.length,12);
  let calls=0;
  for (const [i,q] of tasks.entries()) calls+=await check(q,cases[i],job);
  console.log({suite:job.suiteVersion,scriptedTasks:tasks.length,replies:calls/2,virtualReads:calls/2});
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
