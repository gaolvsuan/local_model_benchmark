'use strict';
// Mount the real UI against read-only responses. No browser, driver or network.
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const script=readFileSync(require.resolve('../web/bench.js'),'utf8');
const profile='4070-laptop',version='1.2-example';
const groups=['base','dialogue','code','tools','repair','project'];
function job(v,repeats=v>=6?3:1){
  const selected=groups.slice(0,v===1?1:v===2?5:6),total=selected.length*12*repeats;
  const h={passed:total,turns:total*10,toolCalls:total*9,toolErrors:0};
  if(v>1)h.groups=Object.fromEntries(selected.map(g=>[g,{total:12*repeats,passed:12*repeats,done:12*repeats}]));
  if(v>=3)h.runtime={checked:17,passed:17,cases:68};
  const row={model:'m',name:'Fixture '+v,status:'completed',score:100,total,done:total,metrics:{harness:h}};
  if(v>=6){
    row.practicalScore=100;
    for(const g of selected)h.groups[g].practicalScore=100;
    const summary={mean:100,min:100,max:100,sd:0};
    h.stats={strict:summary,practical:summary,runs:Array.from({length:repeats},(_,i)=>({trial:i+1,strict:100,practical:100}))};
  }
  return {id:'job-'+v,profile,repeats,mode:'harness',version,suiteVersion:v===4?'harness-4-39e4a1913f':'harness-'+v+'-fixture',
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
  const fixtures={state,bank:mockBank('current'),'bank/harness-v5':mockBank('v5'),'bank/harness-legacy':{harness:mockBank('archived').harness}};
  for(const record of state.jobs)fixtures['report/'+record.id]={job:record,
    answers:record.groups?.includes('project')?[answer,base]:[base]};
  const downloads=[],requests=[];
  const URL={createObjectURL(blob){downloads.push(blob);return 'blob:fixture'}};
  class FormData {
    constructor(form){this.fields=form.elements}
    get(key){return this.fields[key]?.value}
    getAll(key){return this.get(key)??[]}
    has(key){return key in this.fields}
  }
  runInNewContext(script,{window,FormData,Blob,URL,document:{hidden:false,createElement(){return {click(){}}}},setTimeout(){},clearTimeout(){}});
  t.after(()=>window.LumaBench.unmount());
  window.LumaBench.mount({querySelector:()=>root},async (url,body)=>{
    if(body){assert.equal(url,'/api/bench/start');requests.push(body);return {id:'new'};}
    return fixtures[url.replace('/api/bench/','')];
  },(message,error)=>{if(error)assert.fail(message)});
  await new Promise(resolve=>setImmediate(resolve));
  return {shell,dialog,outcomes,actions,state,root,fixtures,downloads,requests};
}
for(const v of [3,4,5,6])test('v'+v+' projects show the correct round access rules alongside runtime checks',async t=>{
  const j=job(v),{shell,dialog,outcomes,actions}=await mount(t,j);
  assert.match(shell.innerHTML,/端到端任务 · 72 题/);
  assert.match(shell.innerHTML,/data-group="project"/);
  assert.match(shell.innerHTML,/68 个隐藏用例/);
  const target={dataset:{bAction:'answers',v:j.id,model:'m',group:'project'}};
  await actions.click({target:{closest:()=>target},stopPropagation(){}});
  assert.match(dialog.innerHTML,/5 轮对话 · 15 次模型调用/);
  assert.match(dialog.innerHTML,/执行引擎 <b>V8/);
  assert.match(dialog.innerHTML,/第 5 轮<\/small>\s*<small>步骤 14<\/small>\s*<span[^>]*>静态检查通过/);
  if(v>=5){
    assert.ok(shell.innerHTML.includes((v===5?'旧版 v5':'v6')+' · 全部分组'));
    assert.doesNotMatch(shell.innerHTML,/旧版 v6/);
    assert.match(shell.innerHTML,/5 题在末轮换用新输入/);
    assert.match(shell.innerHTML,/只读任务不提供写入或编辑工具/);
    assert.match(dialog.innerHTML,v===5?/v5 round 5/:/current round 5/);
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
test('v3–v6 keep scores and question banks separate for identical groups and model IDs',async t=>{
  const {shell,dialog,actions}=await mount(t,job(6),job(5),job(4),job(3));
  assert.match(shell.innerHTML,/Fixture 6/);
  for(const v of [4,3,5,6]){
    const option=[...shell.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>/g)].find(m=>m[1].includes(job(v).suiteVersion));
    actions.change({target:{dataset:{bChange:'protocol'},value:option[1].replaceAll('&quot;','"')}});
    assert.deepEqual([...new Set(shell.innerHTML.match(/Fixture \d/g))],['Fixture '+v]);
    if(v===3)assert.doesNotMatch(shell.innerHTML,/按轮解锁/);
    assert.match(shell.innerHTML,/68 个隐藏用例/);
    const target={dataset:{bAction:'answers',v:job(v).id,model:'m',group:'base'}};
    await actions.click({target:{closest:()=>target},stopPropagation(){}});
    assert.match(dialog.innerHTML,v===6?/current read only/:v===5?/v5 read only/:/archived read only/);
    assert.match(dialog.innerHTML,v>=5?/只读任务不提供写入或编辑工具/:/只读任务，禁止写入/);
    if(v<6)assert.doesNotMatch(shell.innerHTML+dialog.innerHTML,/实用均分|总体标准差|严格分按/);
  }
});
test('creating a task from an old leaderboard uses the current rules and six groups',async t=>{
  const {dialog,actions,state,root}=await mount(t,job(4));
  Object.assign(state,{detected:profile,models:[{id:'m',name:'Mock'}],dsh:{available:true}});
  const fields={mode:{value:'harness'},ctx:{},thinking:{},timeout:{},repeats:{},harnessRepeats:{value:'3'}};
  dialog.querySelector=()=>({elements:fields});
  dialog.querySelectorAll=()=>groups;
  const controls={};
  root.querySelector=s=>controls[s]??={};
  await actions.click({target:{closest:()=>({dataset:{bAction:'start'}})},stopPropagation(){}});
  assert.match(dialog.innerHTML,/DeepSeek Harness v6 端到端评测/);
  assert.match(dialog.innerHTML,/5 题在末轮换用新输入/);
  assert.match(dialog.innerHTML,/只读任务不提供写入或编辑工具/);
  assert.match(dialog.innerHTML,/除指定修改位置外，须保留原文格式/);
  assert.match(dialog.innerHTML,/只输出对象原文，不加 Markdown/);
  assert.doesNotMatch(dialog.innerHTML,/单行紧凑格式/);
  assert.match(dialog.innerHTML,/value="3" selected>3 次/);
  assert.match(dialog.innerHTML,/基础任务每题最多调用模型 24 次，其他任务最多 48 次/);
  assert.match(controls['[data-b-trial-note]'].textContent,/随机种子 42、43、44/);
  assert.equal(controls['[data-b-group-count]'].textContent,'已选 6 组 · 每个模型 72 题 × 3 次，共 216 题次');
  fields.harnessRepeats.value='1';
  actions.change({target:{dataset:{bChange:'start-group'},value:'1'}});
  assert.match(controls['[data-b-trial-note]'].textContent,/随机种子 42。/);
  assert.equal(controls['[data-b-group-count]'].textContent,'已选 6 组 · 每个模型 72 题 × 1 次，共 72 题次');
});
test('opening the current task library from an older leaderboard shows v6 rules and tasks',async t=>{
  const {shell,actions}=await mount(t,job(4));
  assert.match(shell.innerHTML,/查看 v6 任务/);
  await actions.click({target:{closest:()=>({dataset:{bAction:'category',v:''}})},stopPropagation(){}});
  assert.match(shell.innerHTML,/DeepSeek Harness v6/);
  assert.match(shell.innerHTML,/current round 5/);
  assert.doesNotMatch(shell.innerHTML,/archived round/);
  actions.change({target:{dataset:{bChange:'bank-group'},value:'base'}});
  assert.match(shell.innerHTML,/只读任务不提供写入或编辑工具/);
  assert.doesNotMatch(shell.innerHTML,/末轮换用新输入|除指定修改位置外/);
});
test('incomplete historical jobs distinguish recorded entries from graded attempts',async t=>{
  const example=job(4),row=example.rows[0];
  row.status=example.status='incomplete';
  row.score=null;
  row.metrics.harness.groups.base={done:9,total:12,passed:2};
  const {dialog,actions}=await mount(t,example);
  await actions.click({target:{closest:()=>({dataset:{bAction:'job',v:example.id}})},stopPropagation(){}});
  assert.match(dialog.innerHTML,/已记录 72\/72 · 已评分 69 · 待重试 3/);
});
test('import describes v4–v6 trace checks without guaranteeing report authenticity',async t=>{
  const {dialog,actions}=await mount(t,job(5));
  await actions.click({target:{closest:()=>({dataset:{bAction:'import'}})},stopPropagation(){}});
  assert.match(dialog.innerHTML,/Harness v4 至 v6.*成功记录.*轮次顺序/);
  assert.match(dialog.innerHTML,/无法证明报告来源/);
});
for(const n of [1,3])test('Harness start uses '+n+' independent run(s), ignoring performance repeats',async t=>{
  const {actions,state,requests}=await mount(t,job(6));
  state.dsh={available:true};
  const fields={mode:'harness',models:['m'],groups:['base'],ctx:'8192',timeout:'300',harnessRepeats:String(n),repeats:'5'};
  const target={dataset:{bForm:'start'},elements:Object.fromEntries(Object.entries(fields).map(([k,value])=>[k,{value}]))};
  await actions.submit({target,preventDefault(){},stopPropagation(){}});
  assert.equal(requests[0].repeats,n);
  assert.equal(requests[0].thinking,false);
});
test('v6 trial filters join the base question and export scores, stages and failures',async t=>{
  const j=job(6),row=j.rows[0],h=row.metrics.harness;
  h.failures={'输出格式':1};
  const {actions,shell,dialog,outcomes,fixtures,downloads}=await mount(t,j);
  const report=fixtures['report/'+j.id];
  report.answers.push({...report.answers[0],trial:2,question:'harness-61#2',score:0,practicalScore:75,
    failure:'输出格式',stages:[{label:'读取项目文件',score:25,max:25},{label:'修复',score:50,max:75}]});
  const click=(bAction,extra)=>actions.click({target:{closest:()=>({dataset:{bAction,...extra}})},stopPropagation(){}});
  const change=(bChange,value)=>actions.change({target:{dataset:{bChange},value}});
  assert.match(shell.innerHTML,/各次成绩与稳定性/);
  assert.match(shell.innerHTML,/输出格式 1/);
  await click('answers',{v:j.id,model:'m',group:'project'});
  assert.match(dialog.innerHTML,/阶段得分 · 实用分 75\.00/);
  assert.match(dialog.innerHTML,/读取项目文件/);
  assert.match(dialog.innerHTML,/第 2 次 · 种子 43/);
  assert.match(dialog.innerHTML,/总体标准差/);
  change('answer-trial','2');
  assert.match(outcomes.innerHTML,/current project/);
  assert.doesNotMatch(outcomes.innerHTML,/严格通过<\/span>/);
  change('answer-filter','fail/输出格式');
  assert.match(outcomes.innerHTML,/严格 0\.00 · 实用 75\.00/);
  change('answer-trial','1');
  assert.match(outcomes.innerHTML,/此筛选下没有结果/);
  change('answer-filter','gap');
  change('answer-trial','');
  assert.match(outcomes.innerHTML,/阶段得分/);
  await click('trial-csv');
  const csv=await downloads[0].text();
  assert.match(csv,/"harness-61","多轮项目","2","43","已作答","0","75","输出格式"/);
  assert.match(csv,/读取项目文件 25\/25/);
  await click('csv');
  const [fields,values]=(await downloads[1].text()).split('\r\n').map(s=>s.split('","'));
  assert.equal(values.length,fields.length);
  assert.equal(values[fields.indexOf('实用第2次')],'100');
  assert.equal(values[fields.indexOf('未通过原因')],'输出格式 1');
});
test('v6 protocols separate single from triple runs and preserve both scores in comparisons',async t=>{
  const triple=job(6),single=job(6,1);
  single.id='solo';
  single.rows[0].name='Solo';
  const r=triple.rows[0];
  r.score=50;
  triple.rows.push({...r,model:'m2',name:'Comparison',score:75,practicalScore:80});
  const {actions,shell}=await mount(t,triple,single);
  const click=(bAction,v)=>actions.click({target:{closest:()=>({dataset:{bAction,v}})},stopPropagation(){}});
  assert.doesNotMatch(shell.innerHTML,/Solo/);
  assert.ok(shell.innerHTML.indexOf('Comparison')<shell.innerHTML.indexOf('Fixture 6'));
  await click('dsh-sort','practicalScore');
  assert.ok(shell.innerHTML.indexOf('Comparison')>shell.innerHTML.indexOf('Fixture 6'));
  await click('page','compare');
  const change=(bChange,value)=>actions.change({target:{dataset:{bChange},value:value.replaceAll('&quot;','"')}});
  const selections=[...shell.innerHTML.matchAll(/data-b-change="compare" value="([^"]+)"/g)];
  assert.equal(selections.length,2);
  for(const m of selections)change('compare',m[1]);
  assert.match(shell.innerHTML,/多轮项目实用分/);
  assert.match(shell.innerHTML,/严格分标准差/);
  const option=[...shell.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)/g)].find(m=>m[2].includes('72 题 × 1 次'));
  change('protocol',option[1]);
  await click('page','harness');
  assert.match(shell.innerHTML,/Solo/);
  assert.doesNotMatch(shell.innerHTML,/各次成绩与稳定性|Fixture 6/);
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
