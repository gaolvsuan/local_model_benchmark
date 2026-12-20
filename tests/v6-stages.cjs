'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {grade}=require('../src/suite.cjs');
const {assess}=require('../src/stages.cjs');

const ok='{"value":3}';
const quote=s=>'```json\n'+s+'\n```';
const read=(path='in',step=1,round=1)=>({path,step,round,tool:'read_file',ok:true});
const base={id:'stage-unit',harnessV6:true,category:'harness',type:'json',prompt:'',answer:{value:3},
  requiredReads:['in'],files:{in:'3',other:'4'}};
const record=(events,output=ok,props={})=>({
  status:'ok',score:0,output,finishReason:'stop',harness:{events,turns:(events.at(-1)?.step??0)+1},...props,
});
function score(q,a,validate=()=>undefined) {
  const result=assess(q,a,grade,validate);
  assert.equal(result.stages.reduce((n,s)=>n+s.max,0),100);
  assert.equal(result.stages.reduce((n,s)=>n+s.score,0),result.practicalScore);
  assert(result.stages.every(s=>s.score>=0 && s.score<=s.max));
  return result;
}

test('v6 practical credit only unwraps a single complete JSON fence and leaves strict scores intact',()=>{
  for (const text of [quote(ok),'  ```JSON\r\n'+ok+'\r\n```\n','```\n'+ok+'\n```']) {
    const a=record([read()],text);
    const r=score(base,a);
    assert.equal(r.practicalScore,100);
    assert.equal(r.failure,'输出格式');
    assert.equal(a.score,0);
    assert.equal(a.output,text);
  }
  for (const text of ['intro '+quote(ok),quote(ok)+' tail',quote(ok)+'\n'+quote(ok),
    quote('{"value":1,"value":3}'),quote('{"value":"3"}'),quote(ok).replace('json','js')])
    assert.equal(score(base,record([read()],text)).practicalScore,20);
  const full=score(base,record([read()],ok,{score:100}));
  assert.equal(full.practicalScore,100);
  assert.equal(full.failure,'');
});

test('v6 delivery, required evidence and final reply are scored separately',()=>{
  const write={step:2,tool:'write_json',path:'out',value:{done:true},ok:true,round:1};
  const task={...base,write:{path:'out',value:write.value}};
  assert.equal(score(task,record([read(),write],'{}')).practicalScore,40);
  assert.equal(score(task,record([read(),{...write,value:{done:false}}])).practicalScore,80);
  assert.equal(score(task,record([read('other'),write])).practicalScore,0);
  assert.equal(score(base,record([read(),{...write,ok:false}],quote(ok))).practicalScore,0);
  assert.equal(score(base,record([read('missing')],quote(ok))).practicalScore,0);
  assert.equal(score(base,record([read('in',2)],quote(ok))).practicalScore,0);
});

test('v6 dialogue scores each submitted round once and verifies released file access',()=>{
  const turns=['in','other','last'].map(key=>({requiredReads:[key],answer:base.answer}));
  const task={...base,group:'dialogue',files:{...base.files,last:'5'},turns};
  const events=[read(),read('other',3,2),read('last',5,3)];
  const a=record(events,ok);
  a.harness.responses=[quote(ok),'{}',ok];
  const r=score(task,a);
  assert.equal(r.stages[2].score,0);
  assert.equal(r.practicalScore,100-r.stages[2].max);
  a.harness.responses[1]=ok;
  assert.equal(score(task,a).practicalScore,100);
  a.harness.responses[2]='{}';
  assert.equal(score(task,a).practicalScore,0);
  a.harness.responses[2]=ok;
  a.harness.events[0]=read('last');
  assert.equal(score(task,a).practicalScore,0);
});

test('v6 call limits preserve completed work but never award an unfinished reply',()=>{
  const turns=['in','other','last'].map(key=>({requiredReads:[key],answer:base.answer}));
  const task={...base,group:'dialogue',files:{...base.files,last:'5'},turns};
  const events=[read(),read('other',3,2)];
  const a=record(events,'',{finishReason:'length',limitReason:'calls'});
  a.harness.turns=3;
  a.harness.responses=[ok];
  const r=score(task,a);
  assert.equal(r.practicalScore,r.stages[1].max);
  assert.equal(r.failure,'调用上限');
  a.harness.responses=[ok,ok];
  assert.equal(score(task,a).practicalScore,0);
  const cut=score(base,record([read()],ok,{finishReason:'max_tokens'}));
  assert.equal(cut.practicalScore,20);
  assert.equal(cut.failure,'输出上限');
});

test('v6 patch credit is per file, static checks are recomputed and hidden tests gate verification',()=>{
  const edits=['in','other'].map(path=>({path,before:base.files[path],after:'5',test:path,error:'wrong'}));
  const q={...base,group:'code',requiredReads:['in','other'],edits};
  const events=[read(),read('other'),...edits.map(e=>({...e,tool:'edit_file',round:1,step:2,ok:true}))];
  const check={step:3,ok:true,tool:'run_checks',path:'',round:1,passed:true,failures:[]};
  assert.equal(score(q,record(events.slice(0,3),'{}')).practicalScore,35);
  assert.equal(score(q,record(events,'{}')).practicalScore,50);
  assert.equal(score(q,record([...events.slice(0,3),check],'{}')).practicalScore,0);
  const a=record([...events,check],'{}');
  const passed=score(q,a,files=>{
    assert.equal(files.get('in'),'5');
    return {cases:2,passed:true};
  });
  assert.equal(passed.practicalScore,80);
  assert.equal(a.harness.runtime.cases,2);
  const failed=score(q,record([...events,check]),()=>({cases:2,passed:false}));
  assert.equal(failed.practicalScore,70);
  assert.equal(failed.failure,'运行验收');
  const bad=record([...events,check,{step:3,round:1,tool:'list_files',ok:true,path:''}],quote(ok));
  assert(score(q,bad).practicalScore<100);
});

test('v6 five-round projects keep earlier milestones when a later reply misses a requirement',()=>{
  const paths=['a','b','c','d','e'];
  const files=Object.fromEntries(paths.map(p=>[p,'before']));
  const turns=paths.map(p=>({requiredReads:[p],answer:base.answer}));
  const edits=[{path:'c',round:3},{path:'d',round:4}].map(e=>({
    ...e,before:'before',after:'after',test:e.path,error:'wrong',
  }));
  const q={...base,group:'project',turns,files,edits,searches:['before']};
  const events=[
    {tool:'list_files',path:'',step:1,round:1,ok:true},
    {tool:'search_files',query:'before',path:'',step:2,round:1,ok:true},
    read('a',3),read('b',5,2),read('c',7,3),
    {...edits[0],tool:'edit_file',step:8,ok:true},read('d',10,4),
    {...edits[1],tool:'edit_file',step:11,ok:true},read('e',13,5),
    {tool:'run_checks',path:'',step:14,round:5,ok:true,passed:true,failures:[]},
  ];
  const a=record(events,ok);
  a.harness.responses=[ok,ok,ok,'{}',ok];
  const r=score(q,a,()=>({cases:3,passed:true}));
  assert.equal(r.practicalScore,92);
  assert.equal(r.stages.at(-2).score,0);
  assert.equal(a.harness.runtime.passed,true);
  a.harness.responses=[ok,ok,quote(ok),ok,ok];
  assert.equal(score(q,a,()=>({cases:3,passed:true})).practicalScore,100);
  a.harness.events[5].round=2;
  assert.equal(score(q,a).practicalScore,0);
});
