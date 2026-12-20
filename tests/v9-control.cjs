'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {bank,bankFor,evaluateAnswer}=require('../src/suite.cjs');

// Independent checks for the third-order loop and the adaptive controller.
const loop=[
  {poly:[1,4,3,4],routh:[1,4,2,4],stable:true},
  {bounds:[0,3],omega:Math.sqrt(3),realPole:-4},
  {output:[1/16,3/16,93/256,147/256],rate:[1/2,45/64,27/32,937/1024],acc:1/256},
];
const adaptive=[
  {k:2,coeff:[-2,-1],u0:-2},
  {b:2,C:-2,dhat0:4,guaranteed:false},
  {e:[1,1,.5,-.125,-.36328125],hat:[0,1,2,2.375,2.3203125],u:[-2,-4,-4,-1.828125]},
];
const current=bank.control[1];
const archived=['harness-v7','harness-v8'].map(v=>bankFor(v).control[1]);
function record(q=current,replies=loop) {
  const responses=replies.map(r=>JSON.stringify(r));
  const events=q.turns.map((t,i)=>({round:i+1,step:2*i+1,tool:'read_file',path:t.requiredReads[0],ok:true}));
  return {status:'ok',finishReason:'stop',output:responses.at(-1),harness:{events,turns:6,responses}};
}
function check(q,a,strict,scores) {
  evaluateAnswer(q,a);
  assert.equal(a.score,strict,a.scoreNote);
  assert.deepEqual(a.stages.map(stage=>stage.score),scores,a.scoreNote);
  assert.equal(a.practicalScore,Math.round(scores.reduce((x,y)=>x+y)*100)/100);
}

test('control v9 rejects a nested value as a dimension error in each round, preserving v7/v8 scoring',()=>{
  for (const [i,key] of ['poly','bounds','output'].entries()) {
    const replies=structuredClone(loop);
    const values=replies[i][key];
    values[1]=[values[1]];
    const scores=[10,25,25,40];
    scores[i+1]=[16.67,16.67,26.67][i];
    const a=record(current,replies);
    check(current,a,0,scores);
    assert.ok(a.scoreNote.includes(key+' 维数'));
    if (i===2) assert.equal(a.controlTrace.field,'rate');
    scores[i+1]=[22.92,20.83,36.67][i];
    for (const q of archived) check(q,record(q,replies),0,scores);
  }
});

test('control v9 keeps scalar tolerance inclusive and grades flat numeric arrays point by point',()=>{
  for (const sign of [-1,1]) {
    const replies=structuredClone(loop);
    replies[0].poly[0]+=sign*1e-4;
    replies[1].omega+=sign*1e-4;
    replies[2].acc+=sign*1e-4;
    check(current,record(current,replies),100,[10,25,25,40]);
    replies[0].poly[0]+=sign*1e-9;
    replies[1].omega+=sign*1e-9;
    replies[2].acc+=sign*1e-9;
    check(current,record(current,replies),0,[10,22.92,16.67,26.67]);
  }
  const replies=structuredClone(loop);
  replies[2].output[2]=String(replies[2].output[2]);
  const a=record(current,replies);
  check(current,a,0,[10,25,25,36.67]);
  assert.deepEqual(a.controlTrace.matches,[true,true,false,true]);
});

test('control v9 requires real booleans for true and false responses',()=>{
  const q=bank.control[8];
  check(q,record(q,adaptive),100,[10,25,25,40]);
  for (const value of [1,'true',false]) {
    const replies=structuredClone(loop);
    replies[0].stable=value;
    check(current,record(current,replies),0,[10,16.67,25,40]);
  }
  for (const value of [0,'false',true]) {
    const replies=structuredClone(adaptive);
    replies[1].guaranteed=value;
    check(q,record(q,replies),0,[10,25,18.75,40]);
  }
});

test('control v9 scores evidence separately for unread material and ambiguous tool arguments',()=>{
  for (let i=0;i<3;i++) {
    const a=record(),scores=[6.67,25,25,40];
    a.harness.events[i].ok=false;
    scores[i+1]=0;
    check(current,a,0,scores);
    for (const q of [current,...archived]) {
      const b=record(q);
      b.harness.events[i].ambiguous=true;
      if (q===current) {
        check(q,b,0,[0,25,25,40]);
        assert.equal(b.failure,'工具参数');
      } else check(q,b,100,[10,25,25,40]);
    }
  }
});

test('control v9 retains completed rounds and reads at output and call cutoffs',()=>{
  for (let done=0;done<3;done++) for (const read of [0,1]) {
    const a=record(),h=a.harness;
    h.responses.length=done;
    h.events.length=done+read;
    h.turns=2*done+read+1;
    Object.assign(a,{output:'',finishReason:'length',limitReason:'output',limitRound:done+1,limitStep:h.turns});
    check(current,a,0,[[0,3.33,6.67,10][done+read],done>=1?25:0,done===2?25:0,0]);
    assert.equal(a.failure,'输出上限');
  }
  const a=record(),h=a.harness;
  h.responses.length=2;
  h.turns=48;
  for (let step=6;step<=48;step++) h.events.push({...h.events[2],step});
  Object.assign(a,{output:'',finishReason:'max_tokens',limitReason:'calls'});
  check(current,a,0,[10,25,25,0]);
  assert.equal(a.failure,'调用上限');
});
