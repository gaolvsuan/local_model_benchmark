'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {bank,grade,version,evaluateAnswer}=require('../src/suite.cjs');
const {promptsFor,exchangeStep,readEvents}=require('../src/dsh.cjs');
const {sequenceError}=require('../src/projects.cjs');
const {requestFailure}=require('../src/trials.cjs');

const json={category:'harness',id:'synthetic',type:'json',answer:{n:2},requiredReads:['in'],files:{in:'{}'}};
const write={...json,write:{path:'result',value:{n:2}}};
const read=(path='in',step=1,round=1)=>({tool:'read_file',ok:true,path,step,round});
const put=(step,ok=true)=>({tool:'write_json',ok,path:'result',step,round:1,value:{n:2}});
function mark(q,events,output='{"n":2}',responses) {
  const a={status:'ok',output,finishReason:'stop',harness:{events,responses,turns:1+(events.at(-1)?.step??0)}};
  evaluateAnswer(q,a,version);
  return a;
}

test('v8 exact decimals do not round a wrong answer into a correct one',()=>{
  for (const value of ['2','2.0','2.000e0','20e-1','0.2e1'])
    assert.equal(grade(json,'{"n":'+value+'}'),100);
  const imprecise='{"n":2.00000000000000001}';
  assert.equal(grade({...json,harnessV7:true},imprecise),100);
  assert.equal(mark(json,[read()],imprecise).practicalScore,20);
  const zero={...json,answer:{n:0}};
  assert.equal(grade(zero,'{"n":-0.00}'),100);
  assert.equal(grade(zero,'{"n":1e-400}'),0);
  assert.equal(grade(zero,'{"n":1e400}'),0);
  assert.equal(grade(json,'{"n":7,"\\u006e":2}'),0);
});

test('v8 detects duplicate keys and rounding before DSH normalizes fragmented tool arguments',async()=>{
  for (const [args,bad] of [
    ['{"path":"result","value":{"n":2}}',false],
    ['{"path":"result","value":{"n":8,"\\u006e":2}}',true],
    ['{"path":"result","value":{"n":2.000000000000000001}}',true]
  ]) {
    const steps=[{}];
    const packet=fn=>'data: '+JSON.stringify({choices:[{delta:{tool_calls:[{index:0,function:fn}]}}]})+'\n\n';
    const raw=packet({name:'write_json',arguments:args.slice(0,-4)})+packet({arguments:args.slice(-4)});
    await exchangeStep(steps,null,async()=>new Response(raw,{headers:{'content-type':'text/event-stream'}}));
    const start={type:'status',phase:'step_start'};
    const stdout=[start,start,{type:'tool_call',tool:'write_json',input:JSON.parse(args),callId:1},
      {type:'tool_result',callId:1,status:'completed',result:'{"n":2}'},
      {type:'final',text:'{}',reason:{kind:'completed'}}].map(r=>JSON.stringify(r)).join('\n');
    const e=readEvents(stdout,3,false,write,steps).harness.events[0];
    assert.equal(!!e.ambiguous,bad);
    const a=mark(write,[read(),e]);
    assert.deepEqual([a.score,a.practicalScore],bad?[0,80]:[100,100]);
    assert.equal(mark({...write,harnessV7:true},[read(),e]).score,100);
  }
});

test('failed writes distinguish missing, rejected, early and repeated calls',()=>{
  assert.match(mark(write,[read()]).scoreNote,/缺少/);
  assert.match(mark(write,[read(),put(2,false)]).scoreNote,/被拒/);
  assert.match(mark(write,[read(),put(2,false),put(3)]).scoreNote,/一次/);
  const early=[put(1,false),read('in',2)];
  assert.equal(mark(write,early).practicalScore,60);
  assert.equal(mark({...write,harnessV7:true},early).practicalScore,80);
  assert.equal(mark(write,[read(),put(1)]).practicalScore,60);
  assert.equal(mark(write,[read(),put(2)]).score,100);
  assert.match(promptsFor(bank.harness[1])[0],/收到结果后再按 log/);
});

test('all editable and write tasks account for rejected attempts before required reads',()=>{
  let edits=0,writes=0;
  for (const q of bank.harness) {
    if (!q.edits && !q.write) continue;
    const events=[];
    function add(tool,extra={}) {events.push({tool,round:1,step:events.length+1,ok:true,path:'',...extra});}
    if (q.group==='repair') add('run_checks',{passed:false});
    if (q.searches) {
      add('list_files');
      for (const query of q.searches) add('search_files',{query});
    }
    if (q.edits) {
      add('edit_file',{round:q.edits[0].round||1,ok:false});
      edits++;
    } else {
      add('write_json',{round:q.turns?.length||1,ok:false});
      writes++;
    }
    assert.match(sequenceError(q,{events}),/未读完/,q.id);
    assert.equal(sequenceError({...q,harnessV7:true},{events}),'',q.id);
  }
  assert.deepEqual([edits,writes],[36,23]);
});

test('v8 blocks reading an edited file or editing it twice in a single batch, keeping independent writes',()=>{
  const q=bank.harness[48],events=[{tool:'run_checks',step:1,round:1,ok:true,passed:false,path:''},
    ...q.requiredReads.map(p=>read(p,2))];
  const change={...read('a.js',3),tool:'edit_file'};
  const order=e=>sequenceError(q,{events:[...events,change,e]});
  assert.match(order(change),/分步/);
  assert.match(order(read('a.js',3)),/分步/);
  assert.equal(order({...change,path:'b.js'}),'');
  assert.equal(order(read('a.js',4)),'');
});

test('rejected unregistered tools cost process points, and whitespace on any turn costs only its reply',()=>{
  const t={requiredReads:['in'],answer:{n:2}};
  const q={...json,group:'dialogue',turns:[t,t]};
  const good='{"n":2}';
  for (const turn of [0,1]) {
    const responses=[good,good];
    responses[turn]='   ';
    const a=mark(q,[read(),read('in',3,2)],responses[1],responses);
    assert.deepEqual([a.status,a.score,a.practicalScore],['ok',0,60]);
  }
  const events=[read(),{...read('',2),tool:'run_checks',ok:false}];
  const rejected=mark(json,events);
  assert.deepEqual([rejected.score,rejected.practicalScore,rejected.failure],[0,80,'工具权限']);
  assert.equal(mark({...json,harnessV7:true},events).practicalScore,0);
});

test('the event limit has a distinct cause, independent of step and completion limits',()=>{
  const events=Array.from({length:193},(_,callId)=>JSON.stringify({type:'tool_call',callId,tool:'list_files'}));
  assert.throws(()=>readEvents(events.join('\n'),2,false,json),error=>
    requestFailure({error:error.message})==='工具记录超限');
});
