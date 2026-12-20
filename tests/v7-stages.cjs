'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {assess,cutoffError,operationsError}=require('../src/stages.cjs');
const {verifyProject,budget}=require('../src/projects.cjs');
const {grade}=require('../src/suite.cjs');

const text='{"done":true}',fence='```json\n'+text+'\n```';
const task={category:'harness',type:'json',id:'synthetic-test',answer:{done:true},
  requiredReads:['a','b'],files:{a:'old',b:'old'}};
const code={...task,group:'code',edits:task.requiredReads.map(path=>({path,before:'old',after:'new'}))};
const event=(step,tool,path='',round=1)=>({tool,step,path,round,ok:true});
const read=(step,path,round)=>event(step,'read_file',path,round);
const edit=(step,path,round)=>({...event(step,'edit_file',path,round),before:'old',after:'new'});
const check=(step,round)=>({...event(step,'run_checks','',round),passed:true,failures:[]});
const attempt=(events,output=text,responses)=>({
  output,status:'ok',finishReason:'stop',
  harness:{events,turns:events.at(-1).step+1,...(responses && {responses})}
});
const cut=(a,round=1)=>({...a,output:'',finishReason:'length',limitReason:'output',
  limitStep:a.harness.turns,limitRound:round});
function score(q,a,validate) {
  const passed=a.finishReason==='stop' && grade(q,a.output) && !verifyProject(q,a.harness,grade);
  a.score=passed ? 100 : 0;
  const result=assess(q,a,grade,validate);
  return {strict:a.score,actual:result.practicalScore,detail:result.stages.map(s=>s.score),failure:result.failure};
}
const valid=[read(1,'a'),read(1,'b'),edit(2,'a'),edit(2,'b'),check(3)];
test('v7 report validation separates failed or missing work from impossible successful operations',()=>{
  for(const events of [[],valid,[read(1,'a')],[{...edit(1,'a'),before:'missing',ok:false}],
      [{...event(1,'write_json'),ok:false}],valid.slice(0,-1)]) {
    assert.equal(operationsError(code,{events}),'');
  }
  for(const events of [[check(1)],[{...edit(1,'a'),before:'missing'}],
      [...valid,{...check(4),passed:false}]]){
    assert.ok(operationsError(code,{events}));
    assert.equal(operationsError({...code,harnessV6:true},{events}),'');
  }
});

test('v7 only a standalone recheck can grant acceptance credit and run hidden checks',()=>{
  const mixed=[...valid,event(3,'list_files')];
  let runs=0;
  const run=()=>{runs++;return {passed:true,cases:2}};
  const current=score(code,attempt(mixed),run);
  assert.deepEqual(current.detail,[0,30,0,20]);
  assert.equal(current.strict,0);
  assert.equal(runs,0);
  assert.deepEqual(score(code,attempt([...mixed,check(4)]),run).detail,[0,30,30,20]);
  assert.equal(runs,1);
  assert.deepEqual(score({...code,harnessV6:true},attempt(mixed),run).detail,[0,30,30,20]);
  assert.equal(runs,2);
});

test('v7 cannot restore process credit by omitting or spoiling the reply after editing too early',()=>{
  const early=[{...edit(1,'a'),after:'partial'},read(2,'a'),read(2,'b'),
    {...edit(3,'a'),before:'partial'},edit(3,'b'),check(4)];
  for(const reply of [text,fence,'{}','not JSON']) {
    const result=score(code,attempt(early,reply));
    assert.deepEqual(result.detail.slice(0,3),[0,30,30]);
    assert.equal(result.actual,[text,fence].includes(reply)?80:60);
  }
  assert.deepEqual(score(code,cut(attempt(early))).detail,[0,30,30,0]);
  assert.deepEqual(score(code,attempt(valid,'{}')).detail,[20,30,30,0]);
  const old={...code,harnessV6:true};
  assert.deepEqual(score(old,attempt(early,'{}')).detail,[20,30,30,0]);
  assert.deepEqual(score(old,attempt(early)).detail,[0,30,30,20]);
});

function dialogue(n) {
  const paths=Array.from({length:n},(_,i)=>String(i+1));
  return {...task,group:'dialogue',files:Object.fromEntries(paths.map(path=>[path,'old'])),
    turns:paths.map(path=>({requiredReads:[path],answer:task.answer}))};
}

test('v7 five-turn project scores are monotone for all 32 reply combinations even after an extra edit',()=>{
  const q={...dialogue(5),group:'project',edits:[{path:'3',round:3,before:'old',after:'new'}]};
  const events=[read(1,'1',1),read(3,'2',2),read(5,'3',3),{...edit(6,'3',3),ok:false},
    edit(7,'3',3),read(9,'4',4),read(11,'5',5),check(12,5)];
  for(let mask=0;mask<32;mask++){
    const responses=Array.from({length:5},(_,i)=>mask & 1<<i ? text : '{}');
    const a=attempt(events,responses.at(-1),responses);
    const r=score(q,a);
    assert.deepEqual(r.detail.slice(0,3),[0,20,20]);
    assert.equal(r.strict,0);
    assert.equal(r.actual,40+8*responses.filter(s=>s===text).length);
  }
  const archived={...q,harnessV6:true};
  assert.equal(score(archived,attempt(events,text,Array(5).fill(text))).actual,80);
  assert.equal(score(archived,attempt(events,'{}',[text,text,text,text,'{}'])).actual,92);
});

test('v7 counts only completed dialogue rounds on output cutoff and checks their exact positions',()=>{
  const q=dialogue(3);
  for(let round=1;round<=3;round++){
    const events=Array.from({length:round},(_,i)=>read(i*2+1,String(i+1),i+1));
    const a=cut(attempt(events,'',Array(round-1).fill(text)),round);
    assert.equal(cutoffError(q,a),'');
    const result=score(q,a);
    assert.equal(result.failure,'输出上限');
    assert.equal(result.strict,0);
    assert.deepEqual(result.detail,[round===3?20:0,round>=2?27:0,round>=3?26:0,0]);
    for(const invalid of [{...a,limitRound:round+1},{...a,limitStep:a.limitStep-1},
        {...a,output:'{}'},{...a,limitReason:'calls'},
        {...a,harness:{...a.harness,responses:[...a.harness.responses,text]}},
        {...a,harness:{...a.harness,events:[...events,event(a.limitStep,'list_files','',round)]}}]){
      assert.ok(cutoffError(q,invalid));
      assert.equal(score(q,invalid).actual,0);
    }
  }
  const start=cut({harness:{events:[],turns:1,responses:[]}});
  assert.equal(cutoffError(q,start),'');
  assert.equal(score(q,start).actual,0);
});

test('v7 rejects early call caps and impossible tool evidence but allows exhaustion between rounds',()=>{
  const cap=(events,turns,extra={})=>({output:'',finishReason:'length',limitReason:'calls',
    harness:{events,turns,...extra}});
  const end=budget(code);
  const full=[...valid,...Array.from({length:end-3},(_,i)=>event(i+4,'list_files'))];
  const complete=cap(full,end);
  assert.equal(cutoffError(code,complete),'');
  assert.equal(score(code,complete).actual,80);
  for (const invalid of [cap(valid,3),{...cap(valid,4),output:text},{...complete,limitStep:end},
      {...complete,output:text},cap(full.slice(1,-1),end),
      cap(full.map(e=>e.tool==='run_checks'?{...e,passed:false}:e),end),
      cap(full.map(e=>e.tool==='edit_file'?{...e,before:'absent'}:e),end),
      cap(full.map(e=>e.step===7?{...e,tool:'unknown'}:e),end)]){
    assert.ok(cutoffError(code,invalid));
    assert.equal(score(code,invalid).actual,0);
  }
  const q=dialogue(3),pending=cap([read(1,'1'),...Array.from({length:46},(_,i)=>event(i+2,'list_files'))],
    48,{responses:[text]});
  assert.equal(cutoffError(q,pending),'');
  assert.equal(score(q,pending).actual,27);
  pending.harness.events[0].path='2';
  assert.ok(cutoffError(q,pending));
  assert.equal(score(q,pending).actual,0);
  assert.equal(cutoffError({...q,harnessV6:true},pending),'');
});

test('v7 a premature JSON delivery cannot earn process points even with incorrect replies',()=>{
  const q={...task,group:'tools',write:{path:'out',value:{id:5}}};
  const events=[read(1,'a'),{...event(2,'write_json','out'),value:{id:5}},read(3,'b')];
  for(const reply of [text,'{}']) assert.deepEqual(score(q,attempt(events,reply)).detail.slice(0,2),[0,0]);
});
