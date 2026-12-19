'use strict';
// Mount the real UI against read-only responses. No browser, driver or network.
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const script=readFileSync(require.resolve('../web/bench.js'),'utf8');
const profile='4070-laptop',version='1.2-example';
const groups=['base','dialogue','code','tools','repair','project'];
function job(v){
  const selected=groups.slice(0,[0,1,5,6][v]),total=selected.length*12;
  const h={passed:total,turns:total*10,toolCalls:total*9,toolErrors:0};
  if(v>1)h.groups=Object.fromEntries(selected.map(g=>[g,{total:12,passed:12,done:12}]));
  if(v===3)h.runtime={checked:17,passed:17,cases:68};
  const row={model:'m',name:'Fixture '+v,status:'completed',score:100,total,done:total,metrics:{harness:h}};
  return {id:'job-'+v,profile,mode:'harness',version,suiteVersion:'harness-'+v+'-fixture',
    groups:v>1?selected:undefined,ctx:8192,timeout:300,source:'luma',dshVersion:'test',
    created:'2026-01-0'+v,rows:[row],status:'completed',total,done:total};
}
async function mount(t,j){
  const actions={},shell={},outcomes={},dialog={
    dataset:{},showModal(){this.open=true},close(){this.open=false},addEventListener(){}
  };
  const root={querySelector:s=>({'.b-shell':shell,dialog,'.b-outcomes':outcomes})[s],
    addEventListener:(event,fn)=>{actions[event]=fn},contains:()=>true,remove(){}};
  const window={},state={jobs:[j],profiles:[{id:profile}],version,models:[],categories:[]};
  const task={id:'harness-61',group:'project',topic:'跨轮变更',prompt:'初始需求',
    turns:Array.from({length:5},(_,i)=>({prompt:'第 '+(i+1)+' 条指令'}))};
  const answer={question:task.id,model:'m',status:'ok',score:100,harness:{turns:15,events:[],
    runtime:{passed:true,cases:4,engines:['V8']},responses:Array(5).fill('{}')}};
  const fixtures={state,bank:{harness:[task]},['report/'+j.id]:{job:j,answers:[answer]}};
  runInNewContext(script,{window,document:{hidden:false},setTimeout(){},clearTimeout(){}});
  t.after(()=>window.LumaBench.unmount());
  window.LumaBench.mount({querySelector:()=>root},async (url,body)=>{
    assert.equal(body,undefined);
    return fixtures[url.replace('/api/bench/','')];
  },assert.fail);
  await new Promise(resolve=>setImmediate(resolve));
  return {shell,dialog,outcomes,actions};
}
test('Harness ranking and project answers distinguish model calls, conversation rounds and runtime checks',async t=>{
  const j=job(3),{shell,dialog,outcomes,actions}=await mount(t,j);
  assert.match(shell.innerHTML,/端到端任务 · 72 题/);
  assert.match(shell.innerHTML,/data-group="project"/);
  assert.match(shell.innerHTML,/68 个隐藏用例/);
  const target={dataset:{bAction:'answers',v:j.id,model:'m',group:'project'}};
  await actions.click({target:{closest:()=>target},stopPropagation(){}});
  assert.match(dialog.innerHTML,/5 轮对话 · 15 次模型调用/);
  assert.match(dialog.innerHTML,/执行引擎 <b>V8/);
  const filter=value=>actions.change({target:{dataset:{bChange:'answer-filter'},value}});
  filter('runtime');
  assert.match(outcomes.innerHTML,/harness-61/);
  filter('runtime-failed');
  assert.doesNotMatch(outcomes.innerHTML,/harness-61/);
});
for(const v of [1,2])test('v'+v+' reports keep their original columns and labels',async t=>{
  const {shell}=await mount(t,job(v));
  assert.ok(shell.innerHTML.includes('旧版 v'+v));
  assert.ok(shell.innerHTML.includes('端到端任务 · '+(v===1?12:60)+' 题'));
  assert.doesNotMatch(shell.innerHTML,/data-group="project"|运行验收|个隐藏用例/);
});
