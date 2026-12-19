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
  const selected=groups.slice(0,v===1?1:v===2?5:6),total=selected.length*12;
  const h={passed:total,turns:total*10,toolCalls:total*9,toolErrors:0};
  if(v>1)h.groups=Object.fromEntries(selected.map(g=>[g,{total:12,passed:12,done:12}]));
  if(v>=3)h.runtime={checked:17,passed:17,cases:68};
  const row={model:'m',name:'Fixture '+v,status:'completed',score:100,total,done:total,metrics:{harness:h}};
  return {id:'job-'+v,profile,mode:'harness',version,suiteVersion:'harness-'+v+'-fixture',
    groups:v>1?selected:undefined,ctx:8192,timeout:300,source:'luma',dshVersion:'test',
    created:'2026-01-0'+v,rows:[row],status:'completed',total,done:total};
}
async function mount(t,j,...others){
  const actions={},shell={},outcomes={},dialog={
    dataset:{},showModal(){this.open=true},close(){this.open=false},addEventListener(){}
  };
  const root={querySelector:s=>({'.b-shell':shell,dialog,'.b-outcomes':outcomes})[s],
    addEventListener:(event,fn)=>{actions[event]=fn},contains:()=>true,remove(){}};
  const window={},state={jobs:[j,...others],profiles:[{id:profile}],version,models:[],categories:[]};
  const task=require('../datasets/harness-project.json')[0];
  const answer={question:task.id,model:'m',status:'ok',score:100,harness:{turns:15,events:[
    {tool:'run_checks',step:14,round:5,ok:true,passed:true}],
    runtime:{passed:true,cases:4,engines:['V8']},responses:Array(5).fill('{}')}};
  const fixtures={state,bank:{harness:[task]}};
  for(const record of state.jobs)fixtures['report/'+record.id]={job:record,answers:[answer]};
  runInNewContext(script,{window,document:{hidden:false},setTimeout(){},clearTimeout(){}});
  t.after(()=>window.LumaBench.unmount());
  window.LumaBench.mount({querySelector:()=>root},async (url,body)=>{
    assert.equal(body,undefined);
    return fixtures[url.replace('/api/bench/','')];
  },assert.fail);
  await new Promise(resolve=>setImmediate(resolve));
  return {shell,dialog,outcomes,actions};
}
for(const v of [3,4])test('v'+v+' projects show the correct round access rules alongside runtime checks',async t=>{
  const j=job(v),{shell,dialog,outcomes,actions}=await mount(t,j);
  assert.match(shell.innerHTML,/端到端任务 · 72 题/);
  assert.match(shell.innerHTML,/data-group="project"/);
  assert.match(shell.innerHTML,/68 个隐藏用例/);
  const target={dataset:{bAction:'answers',v:j.id,model:'m',group:'project'}};
  await actions.click({target:{closest:()=>target},stopPropagation(){}});
  assert.match(dialog.innerHTML,/5 轮对话 · 15 次模型调用/);
  assert.match(dialog.innerHTML,/执行引擎 <b>V8/);
  assert.match(dialog.innerHTML,/第 5 轮<\/small>\s*<small>步骤 14<\/small>\s*<span[^>]*>静态检查通过/);
  if(v===4){
    assert.match(shell.innerHTML,/v4 · 全部分组/);
    assert.match(shell.innerHTML,/按轮解锁文件/);
    assert.match(dialog.innerHTML,/第 3 轮解锁 · config\/offload\.json/);
    assert.match(dialog.innerHTML,/第 5 轮解锁 · src\/offload\.js/);
    assert.match(dialog.innerHTML,/单行紧凑格式和末尾换行/);
    assert.match(dialog.innerHTML,/检查提交的 JS 语法/);
  }else{
    assert.match(shell.innerHTML,/旧版 v3 · 全部分组/);
    assert.doesNotMatch(shell.innerHTML+dialog.innerHTML,/轮解锁|检查提交的 JS 语法|本版仅做静态检查/);
  }
  const filter=value=>actions.change({target:{dataset:{bChange:'answer-filter'},value}});
  filter('runtime');
  assert.match(outcomes.innerHTML,/harness-61/);
  filter('runtime-failed');
  assert.doesNotMatch(outcomes.innerHTML,/harness-61/);
});
test('v3 and v4 runs with identical groups and model IDs remain on separate leaderboards',async t=>{
  const {shell,actions}=await mount(t,job(4),job(3));
  assert.match(shell.innerHTML,/Fixture 4/);
  assert.doesNotMatch(shell.innerHTML,/Fixture 3/);
  const [,value]=shell.innerHTML.match(/<option value="([^"]*harness-3-fixture[^"]*)"[^>]*>旧版 v3/);
  actions.change({target:{dataset:{bChange:'protocol'},value:value.replaceAll('&quot;','"')}});
  assert.match(shell.innerHTML,/Fixture 3/);
  assert.doesNotMatch(shell.innerHTML,/Fixture 4|按轮解锁/);
  assert.match(shell.innerHTML,/68 个隐藏用例/);
});
test('import describes v4 trace checks without guaranteeing report authenticity',async t=>{
  const {dialog,actions}=await mount(t,job(4));
  await actions.click({target:{closest:()=>({dataset:{bAction:'import'}})},stopPropagation(){}});
  assert.match(dialog.innerHTML,/Harness v4.*成功记录.*轮次顺序/);
  assert.match(dialog.innerHTML,/无法证明报告来源/);
});
for(const v of [1,2])test('v'+v+' reports keep their original columns and labels',async t=>{
  const {shell}=await mount(t,job(v));
  assert.ok(shell.innerHTML.includes('旧版 v'+v));
  assert.ok(shell.innerHTML.includes('端到端任务 · '+(v===1?12:60)+' 题'));
  assert.doesNotMatch(shell.innerHTML,/data-group="project"|运行验收|个隐藏用例/);
});
