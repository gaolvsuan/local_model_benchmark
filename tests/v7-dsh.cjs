'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {exchangeStep,rollup,limitedRecord}=require('../src/dsh.cjs');
const {evaluateAnswer,version}=require('../src/suite.cjs');

const base={id:'test-read',type:'json',category:'harness',requiredReads:['a'],files:{a:'example'},answer:{}};
const multi={...base,group:'dialogue',files:{a:'1',b:'2',c:'3'},
  turns:['a','b','c'].map(path=>({requiredReads:[path],answer:{}}))};
const log=(...events)=>events.flat().map(p=>JSON.stringify(p)).join('\n');
const turn=turn=>({type:'status',phase:'turn_start',turn});
const step={type:'status',phase:'step_start'};
const reply=turn=>[step,{type:'reply',turn,text:'{}'}];
const read=path=>[step,{type:'tool_call',tool:'read_file',callId:'test',input:{path}},
  {type:'tool_result',callId:'test',status:'completed'}];
const calls=n=>Array.from({length:n},()=>({}));
const prefix=log(turn(1),read('a'),reply(1),turn(2),read('b'),step);
const tokenCap={outputLimit:true};

test('v7 token cutoff keeps only earlier replies and cannot execute a partial tool',()=>{
  const steps=[...calls(3),tokenCap];
  const a=limitedRecord(multi,steps,prefix,'output');
  assert.deepEqual(a.harness.responses,['{}']);
  assert.deepEqual(a.harness.events.map(e=>[e.step,e.round]),[[1,1],[3,2]]);
  assert.equal(a.harness.turns,4);
  assert.equal(a.limitStep,4);
  assert.equal(a.limitRound,2);
  assert.equal(a.output,'');
  assert.equal(a.limitReason,'output');
  a.status='ok';
  evaluateAnswer(multi,a,version);
  assert.equal(a.status,'ok');
  assert.equal(a.score,0);
  assert.equal(a.failure,'输出上限');
  assert.equal(a.practicalScore,27);
  assert.throws(()=>limitedRecord(multi,steps,prefix+'\n'+log(read('b').slice(1)),'output'));
  assert.throws(()=>limitedRecord(multi,steps,prefix+'\n'+log({type:'reply',turn:2,text:'{}'}),'output'));
});

test('v7 an output cutoff on the first call is still a measured attempt',async()=>{
  for (const finish_reason of ['length','max_tokens']) {
    const steps=[];
    const response=Response.json({choices:[{finish_reason}],usage:{prompt_tokens:123,completion_tokens:8}});
    await exchangeStep(steps,null,()=>response);
    const a=limitedRecord(base,steps,log(step),'output');
    assert.equal(a.harness.turns,1);
    assert.equal(a.limitRound,1);
    assert.equal(a.limitStep,1);
    assert.equal(a.limitReason,'output');
    assert.equal(a.harness.responses,undefined);
    assert.equal(rollup(steps).tokens,8);
    assert.equal(rollup(steps).inputTokens,123);
    a.status='ok';
    evaluateAnswer(base,a,version);
    assert.equal(a.score,0);
    assert.equal(a.practicalScore,0);
  }
});

test('v7 input clipping stays an error even when generation also hit its output budget',()=>{
  const a=limitedRecord(base,[{inputTruncated:true,outputLimit:true}],log(step),'output');
  a.status='ok';
  evaluateAnswer(base,a,version);
  assert.equal(a.status,'error');
  assert.equal(a.failure,'上下文不足');
  assert.equal(a.score,null);
  assert.equal(a.practicalScore,null);
});

test('v7 budget stops at a turn boundary or after a tool, counting only model exchanges',()=>{
  const reads=n=>Array.from({length:n},()=>read('a'));
  const full=limitedRecord(multi,calls(48),log(turn(1),...reads(47),reply(1),turn(2),step),'calls');
  assert.equal(full.limitReason,'calls');
  assert.deepEqual(full.harness.responses,['{}']);
  assert.equal(full.harness.events.length,47);
  assert.equal(full.harness.turns,48);
  assert.equal(full.limitRound,undefined);
  assert.equal(full.limitStep,undefined);
  const a=limitedRecord(base,calls(24),log(...reads(24),step),'calls');
  assert.equal(a.harness.events.length,24);
  assert.equal(a.output,'');
  assert.throws(()=>limitedRecord(base,calls(23),log(...reads(23)),'calls'));
  assert.throws(()=>limitedRecord(base,calls(24),log(...reads(23)),'calls'));
  assert.throws(()=>limitedRecord(base,calls(25),log(...reads(25)),'calls'));
});

test('v7 a malformed trace, a client error or a legacy request cannot manufacture a cutoff',()=>{
  assert.throws(()=>limitedRecord(base,[{}],log(step),'output'));
  assert.throws(()=>limitedRecord(base,[tokenCap,{}],log(read('a'),step),'output'));
  assert.throws(()=>limitedRecord(base,[tokenCap],log(step),'calls'));
  assert.throws(()=>limitedRecord({...base,harnessV6:true},[tokenCap],log(step),'output'));
  assert.throws(()=>limitedRecord(base,[{},tokenCap],log(read('a').slice(0,-1),step),'output'));
});
