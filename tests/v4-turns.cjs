'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {bank,version,evaluateAnswer,options,select}=require('../src/suite.cjs');
const {installTools,toolFrames,makeProfile,supported}=require('../src/dsh.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {describe}=require('../src/drivers.cjs');
const multi=bank.harness.filter(q=>q.turns);
const cfg={profile:'5080-desktop',mode:'harness'};
const v3='harness-3-d58010165e';

function mount(q) {
  const frames=toolFrames(q);
  const api={};
  const advance=installTools({tools:{register:t=>{api[t.name]=t.execute}}},x=>x,frames[0]);
  assert(!api.advance);
  return {api,advance,frames};
}

test('later materials are absent from the initial DSH fixture, including their checks',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'v4-turn-test-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  for(const q of multi){
    makeProfile(home,q,8192,12345);
    const fixture=fs.readFileSync(path.join(home,'profiles/bench/fixture.json'),'utf8');
    const f=JSON.parse(fixture);
    assert.deepEqual(Object.keys(f.files),q.turns[0].requiredReads);
    assert.equal(f.output,undefined);
    assert.deepEqual(f.rules,{});
    for(const p of q.turns.slice(1).flatMap(t=>t.requiredReads)) assert(!fixture.includes(p));
    for(const e of q.edits||[]) assert(!fixture.includes(e.test));
    assert(!fixture.includes('expected'));
  }
});

test('all 84 later files remain hidden until their turn, including list, search, edit and checks',async()=>{
  let later=0,blocked=0;
  for(const q of multi){
    const {api,advance,frames}=mount(q);
    const visible=new Map();
    const list=async()=>JSON.parse(await api.list_files({}));
    assert.throws(()=>advance(frames[2]));
    for(const [i,t] of q.turns.entries()){
      if (i) advance(frames[i]);
      for(const p of t.requiredReads)visible.set(p,q.files[p]);
      assert.deepEqual(await list(),[...visible.keys()]);
      const future=q.turns.slice(i+1).flatMap(t=>t.requiredReads);
      if(i===0)later+=future.length;
      for(const path of future) {
        await assert.rejects(api.read_file({path}),/Unknown virtual file/);
        blocked++;
        if(api.search_files) {
          const query=q.files[path].trim().split('\n')[0].slice(0,255);
          const hits=JSON.parse(await api.search_files({query}));
          assert.ok(hits.every(h=>visible.has(h.path)));
        }
      }
      for (const [path,expected] of visible) assert.equal(await api.read_file({path}),expected);
      await assert.rejects(api.list_files({round:5}),/Unknown argument/);
      if(i<frames.length-1){
        if(api.run_checks)await assert.rejects(api.run_checks({}),/not available/);
        if(q.write)await assert.rejects(api.write_json(q.write),/refused/);
      }
      for(const e of q.edits||[]){
        const {path,before,after}=e;
        if(e.round!==i+1){
          const args=e.round>i+1?{path,before,after}:{path,before:after,after:before};
          await assert.rejects(api.edit_file(args),/not editable/);
        }else{
          await api.edit_file({path,before,after});
          visible.set(path,visible.get(path).replace(before,()=>after));
        }
      }
      assert.throws(()=>advance(frames[i]));
    }
    if (q.edits)assert.deepEqual(JSON.parse(await api.run_checks({})),{passed:true,failures:[]});
    if (q.write){
      await api.write_json(q.write);
      assert.deepEqual(JSON.parse(await api.read_file({path:q.write.path})),q.write.value);
    }
  }
  assert.equal(later,84);
  // 12 × (1+2) for dialogues and 12 × (1+2+3+4+4) for projects.
  assert.equal(blocked,204);
});

test('v3 remains separately selectable, uses its original results and ignores fake v4 options',()=>{
  const prior={...cfg,suiteVersion:v3,groups:options(cfg).groups};
  const legacy=options(prior,true);
  assert.equal(legacy.suiteVersion,v3);
  assert.match(options(prior).suiteVersion,/^harness-11-/);
  const tasks=select(legacy);
  assert.equal(tasks.length,72);
  assert.ok(tasks.every(q=>toolFrames(q).length===1));
  const model=describe({name:'archive',engine:'mock'});
  const job=create(legacy,{gpu:'RTX 5080',hardware:{}},[model]);
  Object.assign(job,{dshVersion:supported,status:'completed'});
  const answers=tasks.map(q=>({model:model.id,question:q.id,status:'ok',...simulated(q)}));
  assert.ok(!Object.hasOwn(answers[0].harness.events[0],'step'));
  const e=answers[64].harness.events.at(-2);
  e.after=e.after.replace('!==','! ==');
  assert(e.after.includes('! =='));
  const archived=importedReport({job,answers});
  const metrics=archived.job.rows[0].metrics.harness;
  assert.equal(metrics.passed,72);
  assert.equal(metrics.runtime.passed,26);
  assert.equal(importedReport(archived).job.suiteVersion,v3);
  const changed=structuredClone(answers[64]);
  changed.harnessV3=true;
  evaluateAnswer(bank.harness[64],changed,version);
  assert.equal(changed.score,0);
  assert.equal(changed.harness.runtime,undefined);
});
