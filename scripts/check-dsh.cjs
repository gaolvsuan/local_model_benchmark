'use strict';
// Explicit integration smoke test. Starts DSH with deterministic in-process
// replies. No model ID, model port, credentials, GPU or database needed.
const assert=require('node:assert/strict');
const {runHarness,supported}=require('../src/dsh.cjs');
const {reference}=require('../src/harness-fixtures.cjs');
const {toolNames}=require('../src/projects.cjs');
const {modern,releases}=require('../src/evidence.cjs');
const {evaluateAnswer,version,bank}=require('../src/suite.cjs');
const tasks=bank.harness;
async function check(q,retry=false,isolation=false) {
  const plan=reference(q);
  if (isolation) {
    // Probe the actual DSH plugin, including the model-visible tool output.
    const at=plan.findIndex(e=>e.response!==undefined);
    const later=q.turns.at(-1).requiredReads[0];
    plan.splice(at,0,
      {round:1,tool:'list_files',args:{},listing:true},
      {round:1,tool:'read_file',args:{path:later},blocked:true},
      ...(q.edits ? [
        {round:1,tool:'search_files',args:{query:'export function solve'},empty:true},
        {round:1,tool:'run_checks',args:{},blocked:true},
      ] : []));
  }
  if (retry) {
    const edit=plan.findIndex(e=>e.tool==='edit_file');
    const first=plan[edit];
    const temporary='opts.pollMs || 500';
    plan.splice(edit,1,{...first,args:{...first.args,after:temporary}},
      {tool:'run_checks',args:{},round:1},{...first,args:{...first.args,before:temporary}});
  }
  let n=0;
  async function fixture(endpoint,body) {
    assert.equal(endpoint.port,undefined);
    assert.equal(body.model,'offline-fixture');
    const stage=modern(q) && releases(q)?.[plan[n].round-1];
    const allowed=toolNames(q).filter(name=>!stage || (
      name==='edit_file'?stage.edits.length>0:['run_checks','write_json'].includes(name)?stage.final:true));
    assert.deepEqual(body.tools.map(t=>t.function.name).sort(),allowed.sort());
    assert.equal(body.messages.filter(m=>m.role==='tool').length,plan.slice(0,n).filter(s=>s.tool).length);
    const step=plan[n++], id='c'+n;
    if(isolation && n>1) {
      const prev=plan[n-2];
      if(prev.listing||prev.empty) {
        const content=body.messages.filter(m=>m.role==='tool').at(-1).content;
        const text=typeof content==='string'?content:content.map(b=>b.text).join('');
        assert.deepEqual(JSON.parse(text),prev.empty?[]:q.turns[0].requiredReads);
      }
    }
    if (q.group==='repair' && n===2) {
      const diagnostic=JSON.stringify(body.messages.filter(m=>m.role==='tool'));
      assert.ok(diagnostic.includes(q.edits[0].test),'failure must reach the agent before repair');
    }
    if(q.turns) {
      const user=body.messages.filter(m=>m.role==='user');
      assert.equal(user.length,step.round);
      for (const [i,t] of q.turns.entries()) {
        const text=user.map(m=>typeof m.content==='string'?m.content:m.content.map(b=>b.text).join('')).join('\n');
        assert.equal(text.includes(t.prompt),i<step.round,'user messages must arrive one at a time');
        if (i+1<step.round) assert.ok(body.messages.some(m=>m.role==='assistant' && m.content===JSON.stringify(t.answer)));
      }
    }
    const chunk=(delta,finish_reason=null)=>({id,object:'chat.completion.chunk',created:1,model:'local-bench',
      choices:[{index:0,delta,finish_reason}]});
    const delta=step.tool ? {tool_calls:[{index:0,id:'call_'+n,type:'function',
      function:{name:step.tool,arguments:JSON.stringify(step.args)}}]} : {content:step.response};
    const packets=[chunk({role:'assistant'}),chunk(delta),chunk({},step.tool?'tool_calls':'stop'),
      {id,object:'chat.completion.chunk',model:'local-bench',created:1,choices:[],
        usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}}];
    return new Response(packets.map(p=>'data: '+JSON.stringify(p)+'\n\n').join('')+'data: [DONE]\n\n',
      {headers:{'Content-Type':'text/event-stream'}});
  }
  const result=await runHarness({name:'offline-fixture'},'mock',{ctx:8192,dshVersion:supported},q,
    AbortSignal.timeout(25000),undefined,fixture,process.argv.includes('--debug') ?
      ({code,stderr,stdout})=>console.log(code,stderr,stdout.slice(-1500)) : undefined);
  assert.equal(result.output,JSON.stringify(q.answer));
  assert.equal(result.harness.turns,plan.length);
  assert.equal(result.inputTokens,100*n);
  assert.equal(result.tokens,20*n);
  assert.equal(result.harness.events.length,plan.filter(s=>s.tool).length);
  const calls=plan.filter(s=>s.tool);
  assert.deepEqual(result.harness.events.map(e=>e.ok),calls.map(s=>!s.blocked));
  assert.deepEqual(result.harness.events.map(e=>e.round),calls.map(s=>s.round));
  if(q.group==='repair') assert.deepEqual(result.harness.events.filter(e=>e.tool==='run_checks').map(e=>e.passed),
    retry?[false,false,true]:[false,true]);
  if(q.write) assert.deepEqual(result.harness.events.at(-1).value,q.write.value);
  result.status='ok';
  evaluateAnswer(q,result,version);
  // The project probe deliberately requests a forbidden early check.
  assert.equal(result.score,isolation && q.edits ? 0 : 100,result.scoreNote);
  if (isolation && q.edits) assert.equal(result.failure,'工具权限');
  console.log(q.id,'OK',n,'steps',result.harness.events.length,'virtual tool calls');
}
(async()=>{
  if (process.argv.includes('--isolation')) {
    for (const q of [tasks[12],tasks[60]]) await check(q,false,true);
    return;
  }
  if (process.argv.includes('--recheck')) return check(tasks[48],true);
  for (const q of process.argv.includes('--all') ? tasks : [tasks[7],tasks[12],tasks[24],tasks[36],tasks[48],tasks[60]]) await check(q);
})().catch(e=>{console.error(e);process.exitCode=1});
