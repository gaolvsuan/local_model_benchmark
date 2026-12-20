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
  return {id:'job-'+v,profile,mode:'harness',version,suiteVersion:v===4?'harness-4-39e4a1913f':'harness-'+v+'-fixture',
    groups:v>1?selected:undefined,ctx:8192,timeout:300,source:'luma',dshVersion:'test',
    created:'2026-01-0'+v,rows:[row],status:'completed',total,done:total};
}
function mockBank(label){
  const paths=['config/example.json','src/example.js'];
  const project={category:'harness',id:'harness-61',group:'project',topic:label+' project',prompt:'Example',answer:{},
    files:Object.fromEntries(paths.map(path=>[path,''])),
    edits:paths.map((path,i)=>({round:i?5:3,path,before:'A',after:'B'})),
    turns:Array.from({length:5},(_,i)=>({prompt:label+' round '+(i+1),answer:{},
      requiredReads:i===2?[paths[0]]:i===4?[paths[1]]:[]}))};
  const base={category:'harness',id:'example-base',group:'base',topic:label+' base',
    prompt:label+' read only',files:{'sample.txt':''},answer:{}};
  return {harness:[project,base],practical:[],vision:[]};
}
async function mount(t,j,...others){
  const actions={},shell={},outcomes={},dialog={
    dataset:{},showModal(){this.open=true},close(){this.open=false},addEventListener(){}
  };
  const root={querySelector:s=>({'.b-shell':shell,dialog,'.b-outcomes':outcomes})[s],
    addEventListener:(event,fn)=>{actions[event]=fn},contains:()=>true,remove(){}};
  const window={},state={jobs:[j,...others],profiles:[{id:profile}],version,models:[],categories:[]};
  const answer={question:'harness-61',model:'m',status:'ok',score:100,harness:{turns:15,events:[
    {tool:'run_checks',step:14,round:5,ok:true,passed:true}],
    runtime:{passed:true,cases:4,engines:['V8']},responses:Array(5).fill('{}')}};
  const base={question:'example-base',model:'m',status:'ok',score:100};
  const fixtures={state,bank:mockBank('current'),'bank/harness-legacy':{harness:mockBank('archived').harness}};
  for(const record of state.jobs)fixtures['report/'+record.id]={job:record,
    answers:record.groups?.includes('project')?[answer,base]:[base]};
  runInNewContext(script,{window,document:{hidden:false},setTimeout(){},clearTimeout(){}});
  t.after(()=>window.LumaBench.unmount());
  window.LumaBench.mount({querySelector:()=>root},async (url,body)=>{
    assert.equal(body,undefined);
    return fixtures[url.replace('/api/bench/','')];
  },assert.fail);
  await new Promise(resolve=>setImmediate(resolve));
  return {shell,dialog,outcomes,actions,state,root};
}
for(const v of [3,4,5])test('v'+v+' projects show the correct round access rules alongside runtime checks',async t=>{
  const j=job(v),{shell,dialog,outcomes,actions}=await mount(t,j);
  assert.match(shell.innerHTML,/端到端任务 · 72 题/);
  assert.match(shell.innerHTML,/data-group="project"/);
  assert.match(shell.innerHTML,/68 个隐藏用例/);
  const target={dataset:{bAction:'answers',v:j.id,model:'m',group:'project'}};
  await actions.click({target:{closest:()=>target},stopPropagation(){}});
  assert.match(dialog.innerHTML,/5 轮对话 · 15 次模型调用/);
  assert.match(dialog.innerHTML,/执行引擎 <b>V8/);
  assert.match(dialog.innerHTML,/第 5 轮<\/small>\s*<small>步骤 14<\/small>\s*<span[^>]*>静态检查通过/);
  if(v===5){
    assert.match(shell.innerHTML,/v5 · 全部分组/);
    assert.doesNotMatch(shell.innerHTML,/旧版 v5/);
    assert.match(shell.innerHTML,/5 题在末轮换用新输入/);
    assert.match(shell.innerHTML,/只读任务不提供写入或编辑工具/);
    assert.match(dialog.innerHTML,/current round 5/);
    assert.match(dialog.innerHTML,/除指定修改位置外，须保留原文格式/);
    assert.match(dialog.innerHTML,/只输出对象原文，不加 Markdown/);
    assert.doesNotMatch(dialog.innerHTML,/单行紧凑格式|archived round/);
  }else{
    assert.ok(shell.innerHTML.includes('旧版 v'+v+' · 全部分组'));
    assert.ok(shell.innerHTML.includes('旧版 v'+v+' 按原规则单独排名'));
    assert.match(dialog.innerHTML,/archived round 5/);
    assert.doesNotMatch(shell.innerHTML+dialog.innerHTML,/末轮换用新输入|只输出对象原文|除指定修改位置外|current round/);
  }
  if(v>=4){
    assert.match(shell.innerHTML,/按轮解锁文件/);
    assert.match(dialog.innerHTML,/第 3 轮解锁 · config\/example\.json/);
    assert.match(dialog.innerHTML,/第 5 轮解锁 · src\/example\.js/);
    if(v===4)assert.match(dialog.innerHTML,/单行紧凑格式和末尾换行/);
    assert.match(dialog.innerHTML,/检查提交的 JS 语法/);
  }else{
    assert.doesNotMatch(shell.innerHTML+dialog.innerHTML,/轮解锁|检查提交的 JS 语法|本版仅做静态检查/);
  }
  const filter=value=>actions.change({target:{dataset:{bChange:'answer-filter'},value}});
  filter('runtime');
  assert.match(outcomes.innerHTML,/harness-61/);
  filter('runtime-failed');
  assert.doesNotMatch(outcomes.innerHTML,/harness-61/);
});
test('v3, v4 and v5 keep scores and question banks separate for identical groups and model IDs',async t=>{
  const {shell,dialog,actions}=await mount(t,job(5),job(4),job(3));
  assert.match(shell.innerHTML,/Fixture 5/);
  for(const v of [4,3,5]){
    const option=[...shell.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>/g)].find(m=>m[1].includes(job(v).suiteVersion));
    actions.change({target:{dataset:{bChange:'protocol'},value:option[1].replaceAll('&quot;','"')}});
    assert.deepEqual([...new Set(shell.innerHTML.match(/Fixture \d/g))],['Fixture '+v]);
    if(v===3)assert.doesNotMatch(shell.innerHTML,/按轮解锁/);
    assert.match(shell.innerHTML,/68 个隐藏用例/);
    const target={dataset:{bAction:'answers',v:job(v).id,model:'m',group:'base'}};
    await actions.click({target:{closest:()=>target},stopPropagation(){}});
    assert.match(dialog.innerHTML,v===5?/current read only/:/archived read only/);
    assert.match(dialog.innerHTML,v===5?/只读任务不提供写入或编辑工具/:/只读任务，禁止写入/);
  }
});
test('creating a task from an old leaderboard uses the current rules and six groups',async t=>{
  const {dialog,actions,state,root}=await mount(t,job(4));
  Object.assign(state,{detected:profile,models:[{id:'m',name:'Mock'}],dsh:{available:true}});
  const fields={mode:{value:'harness'},ctx:{},thinking:{},timeout:{},repeats:{}};
  dialog.querySelector=()=>({elements:fields});
  dialog.querySelectorAll=()=>groups;
  const controls={};
  root.querySelector=s=>controls[s]??={};
  await actions.click({target:{closest:()=>({dataset:{bAction:'start'}})},stopPropagation(){}});
  assert.match(dialog.innerHTML,/DeepSeek Harness v5 端到端评测/);
  assert.match(dialog.innerHTML,/5 题在末轮换用新输入/);
  assert.match(dialog.innerHTML,/只读任务不提供写入或编辑工具/);
  assert.match(dialog.innerHTML,/除指定修改位置外，须保留原文格式/);
  assert.match(dialog.innerHTML,/只输出对象原文，不加 Markdown/);
  assert.doesNotMatch(dialog.innerHTML,/单行紧凑格式/);
  assert.equal(controls['[data-b-group-count]'].textContent,'已选 6 组 · 每个模型 72 题');
});
test('opening the current task library from an older leaderboard shows v5 rules and tasks',async t=>{
  const {shell,actions}=await mount(t,job(4));
  assert.match(shell.innerHTML,/查看 v5 任务/);
  await actions.click({target:{closest:()=>({dataset:{bAction:'category',v:''}})},stopPropagation(){}});
  assert.match(shell.innerHTML,/DeepSeek Harness v5/);
  assert.match(shell.innerHTML,/current round 5/);
  assert.doesNotMatch(shell.innerHTML,/archived round/);
  actions.change({target:{dataset:{bChange:'bank-group'},value:'base'}});
  assert.match(shell.innerHTML,/只读任务不提供写入或编辑工具/);
  assert.doesNotMatch(shell.innerHTML,/末轮换用新输入|除指定修改位置外/);
});
test('import describes v4 and v5 trace checks without guaranteeing report authenticity',async t=>{
  const {dialog,actions}=await mount(t,job(5));
  await actions.click({target:{closest:()=>({dataset:{bAction:'import'}})},stopPropagation(){}});
  assert.match(dialog.innerHTML,/Harness v4 和 v5.*成功记录.*轮次顺序/);
  assert.match(dialog.innerHTML,/无法证明报告来源/);
});
for(const v of [1,2])test('v'+v+' reports keep their original columns and labels',async t=>{
  const record=job(v);
  if(v===1)delete record.suiteVersion;
  const {shell,dialog,actions}=await mount(t,record);
  assert.ok(shell.innerHTML.includes('旧版 v'+v));
  assert.ok(shell.innerHTML.includes('端到端任务 · '+(v===1?12:60)+' 题'));
  assert.doesNotMatch(shell.innerHTML,/data-group="project"|运行验收|个隐藏用例/);
  const target={dataset:{bAction:'answers',v:job(v).id,model:'m',group:'base'}};
  await actions.click({target:{closest:()=>target},stopPropagation(){}});
  assert.match(dialog.innerHTML,/archived read only/);
  assert.doesNotMatch(dialog.innerHTML,/只输出对象原文|只读任务不提供写入或编辑工具/);
});
