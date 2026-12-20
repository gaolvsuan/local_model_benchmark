'use strict';
// Transport-only smoke test. No model, external service, dataset answer,
// credentials, database or GPU are needed. Each loop runs a fresh DSH CLI.
const assert=require('node:assert/strict');
const {runHarness,supported}=require('../src/dsh.cjs');
const {evaluateAnswer,version}=require('../src/suite.cjs');
const {expand}=require('../src/trials.cjs');

const fixture={id:'smoke',category:'harness',type:'json',files:{'id.txt':'test'},
  prompt:'读取 id.txt，调用 write_json 写入 out.json，回复一个空对象。',
  write:{path:'out.json',value:{id:'test'}},requiredReads:['id.txt'],answer:{}};
const tool=(name,args,index=0)=>({index,id:'call-'+name,type:'function',function:{name,arguments:JSON.stringify(args)}});
async function exercise(q,ambiguous='') {
  let calls=0;
  const reply=async (endpoint,body)=>{
    assert.equal(endpoint.port,undefined);
    assert.equal(endpoint.key,undefined);
    assert.equal(body.model,'smoke');
    assert.equal(body.seed,41+q.trial);
    assert.equal(body.temperature,0.2);
    const step=++calls;
    const list=step===1?[tool('read_file',{path:'id.txt'})]:
      step===2?[tool('write_json',{path:'out.json',value:{id:'test'}})]:[];
    if (step===1) assert.ok(!body.messages.some(m=>m.role==='tool'));
    if (step===1 && ambiguous==='read_file')
      list[0].function.arguments='{"path":"wrong","path":"id.txt"}';
    if (step===2 && ambiguous==='write_json')
      list[0].function.arguments='{"path":"out.json","value":{"id":"wrong","id":"test"}}';
    if (step===2 && q.trial===3) list.push(tool('read_file',{path:'out.json'},1));
    const packet=(delta,finish_reason=null)=>({id:'probe-'+step,model:'local-bench',created:1,
      object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]});
    const content=q.trial===2?['```json','{}','```'].join('\n'):'{}';
    const packets=[packet({role:'assistant'}),packet(list.length?{tool_calls:list}:{content}),
      packet({},list.length?'tool_calls':'stop')];
    return new Response(packets.map(p=>'data: '+JSON.stringify(p)+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'Content-Type':'text/event-stream'}});
  };
  const record=await runHarness({name:'smoke'},'offline',{ctx:8192,dshVersion:supported},q,
    AbortSignal.timeout(30000),undefined,reply);
  assert.equal(calls,3);
  assert.equal(record.harness.events.length,q.trial===3?3:2);
  assert.ok(record.harness.events.every(e=>e.ok));
  record.status='ok';
  evaluateAnswer(q,record,version);
  assert.deepEqual(record.harness.events.filter(e=>e.ambiguous).map(e=>e.tool),ambiguous?[ambiguous]:[]);
  assert.equal(record.score,q.trial===1 && !ambiguous?100:0);
  assert.equal(record.practicalScore,q.trial===3 || ambiguous?80:100);
  assert.equal(record.failure,ambiguous==='write_json'?'文件交付':ambiguous==='read_file'?'工具参数':
    ['','输出格式','工具顺序'][q.trial-1]);
  return {trial:q.trial,seed:record.seed,calls,strict:record.score,practical:record.practicalScore};
}
async function main(){
  const results=[];
  for(const q of expand([fixture],3))results.push(await exercise(q));
  for (const name of ['write_json','read_file']) {
    const duplicate=await exercise(expand([fixture],1)[0],name);
    console.log('Duplicate key rejected',name,duplicate.strict,duplicate.practical);
  }
  console.log(JSON.stringify(results));
}
main().catch(error=>{console.error(error);process.exitCode=1});
