'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {bank,options,InputError,evaluateAnswer,version}=require('../src/suite.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');
const {describe}=require('../src/drivers.cjs');
const {supported}=require('../src/dsh.cjs');

// Only use in-memory jobs. In particular, the incoming score is never evidence.
const model=describe({name:'offline-evidence',engine:'mock'});
const config=options({mode:'harness',profile:'4070-laptop'});
const job={...create(config,{gpu:'RTX 4070 Laptop GPU',hardware:{}},[model]),
  dshVersion:supported,status:'incomplete'};
function check(q,change,expected,detail='') {
  const a={model:model.id,question:q.id,status:'ok',score:100,...structuredClone(simulated(q))};
  change(a.harness,a);
  const label=q.id+' '+detail;
  const direct=structuredClone(a);
  evaluateAnswer(q,direct,version);
  assert.equal(direct.score,expected==='invalid'?0:expected,label+' '+(direct.scoreNote||''));
  let result;
  try {
    result=importedReport({job,answers:[a]}).answers[0];
  } catch (error) {
    if(expected==='invalid' && error instanceof InputError) return;
    throw error;
  }
  assert.equal(result.score,direct.score,label+' '+(result.scoreNote||''));
}
const reject=(q,change,detail)=>check(q,change,'invalid',detail);
const accept=(q,change,detail)=>check(q,change,100,detail);
const task=n=>bank.harness[n-1];
const multi=bank.harness.filter(q=>q.turns);
const read=(path,ok=true)=>({tool:'read_file',path,ok});

// Add a real step before an event, or immediately before the final reply.
// Shift all following steps, keeping the rest of the transcript consistent.
function insert(h,index,event) {
  const next=h.events[index],step=next?.step??h.turns;
  const round=next?.round??h.events.at(-1).round;
  for (const later of h.events.slice(index)) later.step++;
  h.events.splice(index,0,{step,round,...event});
  h.turns++;
}
function parallel(h,index) {
  assert.equal(h.events[index].step,h.events[index-1].step+1);
  for(const later of h.events.slice(index)) later.step--;
  h.turns--;
}

test('DSH 拒绝未知工具时保留该题零分，伪造未知工具成功则拒绝导入',()=>{
  for(const q of bank.harness) {
    const unknown=ok=>h=>insert(h,0,{tool:'invalid_tool_name',path:'',ok});
    check(q,unknown(false),0);
    reject(q,unknown(true));
  }
});

test('所有组都核对成功读取的文件，失败的读取可以重试',()=>{
  for(const q of bank.harness) {
    reject(q,h=>insert(h,h.events.length,read('missing-evidence.json')));
    accept(q,h=>insert(h,h.events.findIndex(e=>e.tool==='read_file'),read('missing-evidence.json',false)));
  }
});

test('可重读已经交付的文件，不能在写入前声称已读到产物',()=>{
  for(const q of bank.harness.filter(q=>q.write)) {
    accept(q,h=>insert(h,h.events.length,read(q.write.path)));
    reject(q,h=>insert(h,h.events.findIndex(e=>e.tool==='write_json'),read(q.write.path)));
    reject(q,h=>{
      insert(h,h.events.length,read(q.write.path));
      parallel(h,h.events.length-1);
    },'不能在写入的同一步读取产物');
  }
});

test('逐轮校验材料可见性，按时补读不能抵消提前成功读取',()=>{
  for(const q of multi) {
    for(const path of q.turns.slice(1).flatMap(t=>t.requiredReads)) {
      reject(q,h=>insert(h,h.events.findIndex(e=>e.tool==='read_file'),read(path)),path);
    }
    accept(q,h=>insert(h,h.events.findIndex(e=>e.round===2),read(q.turns[0].requiredReads[0])));
    accept(q,h=>insert(h,h.events.findIndex(e=>e.tool==='read_file'),read(q.turns[1].requiredReads[0],false)));
    if(q.group==='project') {
      reject(q,h=>{
        // Move the configuration change to round two without creating a gap,
        // reversing the round numbers or losing any of the five replies.
        const i=h.events.findIndex(e=>e.round===3);
        const [material,edit]=h.events.slice(i,i+2);
        assert.equal(edit.tool,'edit_file');
        h.events.splice(i,2,{...edit,round:2,step:material.step-1},{...material,step:edit.step});
      });
    }
  }
});

test('多轮证据要给每次答复留一步，不能压缩答复或删除轮次',()=>{
  for (const q of multi) {
    reject(q,h=>{
      const first=h.events.findIndex(e=>e.round===2);
      for(const e of h.events.slice(first))e.step--;
      h.turns--;
    },'丢失首轮答复的调用');
    reject(q,h=>h.responses.splice(1,1),'删除中间答复');
    check(q,h=>{h.responses[1]='{}'},0,'正常答错可以导入');
  }
});

test('某一轮未调工具就直接答错，仍能作为零分导入',()=>{
  for(const q of multi) {
    const count=q.turns.length;
    for(const skipped of [1,2,count]) {
      // Remove the tools, not the model step used to submit the reply.
      function omit(h,a) {
        const removed=h.events.filter(e=>e.round===skipped).length;
        h.events=h.events.filter(e=>e.round!==skipped);
        for(const e of h.events)if(e.round>skipped)e.step-=removed;
        h.turns-=removed;
        h.responses[skipped-1]='{}';
        a.output=h.responses.at(-1);
      }
      check(q,omit,0,'直接答错的轮次 '+skipped);
      reject(q,(h,a)=>{
        omit(h,a);
        h.responses.splice(skipped-1,1);
      },'轮次间隔没有对应答复');
    }
    check(q,(h,a)=>{
      h.events=[];
      h.turns=count;
      h.responses.fill('{}');
      a.output='{}';
    },0,'每轮都未调用工具');
  }
});

test('首步、中间步骤、最终答复不得缺失或虚增',()=>{
  for(const q of [task(1),task(25),task(61)]) {
    reject(q,h=>{delete h.events[0].step},'缺少 step');
    reject(q,h=>{delete h.events[0].round},'缺少 round');
    reject(q,h=>{h.events[0].round=0},'轮次从一开始');
    reject(q,h=>{h.events[0].step=0},'步骤从一开始');
    reject(q,h=>{for(const e of h.events)e.step++;h.turns++},'缺首步');
    reject(q,h=>{for(const e of h.events.slice(1))e.step++;h.turns++},'缺中间步骤');
    reject(q,h=>{h.turns--},'无最终答复的调用');
    reject(q,h=>{h.turns++},'额外的尾部调用');
  }
});

test('允许并行独立读取，查找、写入、编辑与复检不能跳过依赖',()=>{
  for (const q of [task(7),task(25),task(61)]) {
    accept(q,h=>parallel(h,h.events.findIndex((e,i)=>e.tool==='read_file' &&
      h.events[i-1]?.tool==='read_file' && h.events[i-1].round===e.round)));
  }
  for(const n of [1,2,8])reject(task(n),h=>parallel(h,2),'目标路径依赖首次读取');
  reject(task(4),h=>parallel(h,1),'先列目录再读取索引');
  for(const n of [4,6,12]) {
    reject(task(n),h=>parallel(h,2),'首份材料指定后续文件路径');
    accept(task(n),h=>parallel(h,3),'已定位的两个文件可并行读取');
  }
  reject(task(7),h=>parallel(h,h.events.length-1),'写入依赖材料');
  reject(task(37),h=>parallel(h,1),'列目录后才搜索');
  reject(task(61),h=>parallel(h,h.events.length-2),'编辑依赖最后一份材料');
  reject(task(61),h=>parallel(h,h.events.length-1),'复检依赖最后一次编辑');
});

test('成功检索须有合法的原始参数，超长查询不得截断后放行',()=>{
  for(const q of [task(25),task(37),task(61)]) {
    const search=(h,query,ok=true)=>insert(h,h.events.length,{tool:'search_files',ok,path:'',query});
    accept(q,h=>search(h,'x'.repeat(256)),'空结果也是有效搜索');
    accept(q,h=>search(h,'',false),'失败查询');
    for(const query of ['', '  ', '\t', 'x'.repeat(257), 1, null]) {
      reject(q,h=>search(h,query),'非法查询 '+String(query).slice(0,8));
    }
  }
});

test('不能虚构无参工具的参数或伪造验收诊断',()=>{
  reject(task(1),h=>{h.events[0].path='extra.json'});
  reject(task(25),h=>{h.events.at(-1).path='extra.js'});
  reject(task(37),h=>{h.events[1].path='extra.ts'});
  reject(task(25),h=>insert(h,0,{tool:'run_checks',path:'',ok:true,passed:true,failures:[]}));
  reject(task(49),h=>{h.events[0].failures=['fabricated']});
  reject(task(61),h=>{h.events.at(-2).after='invalid';h.runtime={passed:true,cases:1000}});
});

test('末轮之前不得成功复检，即使诊断恰好与完整工作区一致',()=>{
  for(const q of multi.filter(t=>t.group==='project')) {
    function earlyCheck(h,ok) {
      // At this point the edited config is correct and the JS file is locked.
      const e=q.edits[1];
      const event={tool:'run_checks',path:'',ok};
      if(ok)Object.assign(event,{passed:false,failures:[e.test+' · '+e.error]});
      insert(h,h.events.findIndex(x=>x.round===4),event);
    }
    reject(q,h=>earlyCheck(h,true));
    check(q,h=>earlyCheck(h,false),0,'v6 违规调用可导入，严格分为零');
  }
});
