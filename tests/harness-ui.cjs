'use strict';
// Mount the real UI against read-only responses. No browser, driver or network.
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const script=readFileSync(require.resolve('../web/bench.js'),'utf8');
const profile='4070-laptop',version='1.2-example';
const groups=['base','dialogue','code','tools','repair','project'];
const projectVersions=[3,4,5,6,7,8,9,10,11];
const currentHarness=projectVersions.at(-1);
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
    created:'2026-01-'+String(v).padStart(2,'0'),rows:[row],status:'completed',total,done:total};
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
function controlJob(revision=4){
  const j=job(revision+6);
  const suiteVersion=revision===4?'harness-10-control-4-a1a531c39f':'harness-'+(revision+6)+'-control-'+revision+'-fixture';
  Object.assign(j,{groups:['control'],id:'bonus-'+revision,suiteVersion,total:36,done:36});
  Object.assign(j.rows[0],{name:'Bonus model',total:36,done:36,score:50,practicalScore:75});
  Object.assign(j.rows[0].metrics.harness,{passed:18,groups:{control:{done:36,total:36,passed:18,practicalScore:75}},failures:{仿真:1}});
  return j;
}
function mockControlBank(){
  return Array.from({length:12},(_,i)=>{
    const id='control-'+String(i+1).padStart(2,'0');
    const turns=[1,2,3].map(n=>({prompt:id+' prompt '+n,requiredReads:['sample-'+n+'.txt'],answer:'private fixture'}));
    return {id,category:'harness',type:'control',group:'control',topic:'Topic '+i,prompt:turns[0].prompt,turns,answer:'private fixture',
      files:Object.fromEntries(turns.map((turn,i)=>[turn.requiredReads[0],'<material '+(i+1)+'>']))};
  });
}
async function mount(t,j,...others){
  const actions={},shell={},outcomes={},dialog={
    dataset:{},showModal(){this.open=true},close(){this.open=false},addEventListener(){},replaceChildren(){this.innerHTML=''}
  };
  const root={querySelector:s=>({'.b-shell':shell,dialog,'.b-outcomes':outcomes})[s],
    addEventListener:(event,fn)=>{actions[event]=fn},contains:()=>true,remove(){}};
  const window={},state={jobs:[j,...others],profiles:[{id:profile}],version,models:[],categories:[],demo:!!j.demo,offlineDemo:!!j.demo};
  const answer={question:'harness-61',model:'m',status:'ok',score:100,harness:{turns:15,events:[
    {tool:'run_checks',step:14,round:5,ok:true,passed:true}],
    runtime:{passed:true,cases:4,engines:['V8']},responses:Array(5).fill('{}')}};
  const base={question:'example-base',model:'m',status:'ok',score:100};
  const fixtures={state,bank:mockBank('current'),'bank/harness-legacy':{harness:mockBank('archived').harness}};
  for(let v=5;v<currentHarness;v++)fixtures['bank/harness-v'+v]=mockBank('v'+v);
  if (j.openControl) {
    window.location={hash:'#control'};
    fixtures.bank.control=mockControlBank();
  }
  for(const record of state.jobs)fixtures['report/'+record.id]={job:record,
    answers:record.groups?.includes('project')?[answer,base]:[base]};
  const downloads=[],requests=[],uploads=[],filenames=[],bankRequests=[];
  const fetch=async (path,init)=>{
    uploads.push({path,...init});
    return {ok:true,json:async()=>({id:j.id,profile:j.profile,mode:j.mode})};
  };
  const URL={createObjectURL(blob){downloads.push(blob);return 'blob:fixture'}};
  class FormData {
    constructor(form){this.fields=form.elements}
    get(key){return this.fields[key]?.value}
    getAll(key){return this.get(key)??[]}
    has(key){return key in this.fields}
  }
  const context={window,FormData,Blob,URL,fetch,Response,CompressionStream,
    document:{hidden:false,querySelector:()=>({content:'mock-session'}),createElement(){return {click(){filenames.push(this.download)}}}},
    setTimeout(){},clearTimeout(){}};
  runInNewContext(script,context);
  t.after(()=>window.LumaBench.unmount());
  window.LumaBench.mount({querySelector:()=>root},async (url,body)=>{
    if(body){assert.equal(url,'/api/bench/start');requests.push(body);return {id:'new'};}
    const path=url.replace(j.demo?'/api/bench/demo/':'/api/bench/','');
    if(path.startsWith('bank'))bankRequests.push(path);
    return fixtures[path];
  },(message,error)=>{if(error)assert.fail(message)},!!j.demo);
  await new Promise(resolve=>setImmediate(resolve));
  const click=(bAction,v,options={})=>actions.click({target:{closest:()=>({dataset:{bAction,v,...options}})},stopPropagation(){}});
  const csv=async()=>{
    await click('csv');
    const [fields,...rows]=(await downloads.at(-1).text()).split('\r\n').map(line=>line.slice(1,-1).split('","'));
    return rows.map(row=>{
      assert.equal(row.length,fields.length);
      return Object.fromEntries(fields.map((field,index)=>[field,row[index]]));
    });
  };
  return {shell,dialog,outcomes,actions,state,root,fixtures,downloads,requests,uploads,filenames,bankRequests,context,click,csv};
}
for(const v of projectVersions)test('v'+v+' projects show the correct round access rules alongside runtime checks',async t=>{
  const j=job(v),{shell,dialog,outcomes,actions}=await mount(t,j);
  assert.match(shell.innerHTML,/端到端任务 · 72 题/);
  assert.match(shell.innerHTML,/data-group="project"/);
  assert.match(shell.innerHTML,/68 个隐藏用例/);
  const target={dataset:{bAction:'answers',v:j.id,model:'m',group:'project'}};
  await actions.click({target:{closest:()=>target},stopPropagation(){}});
  assert.match(dialog.innerHTML,/5 轮对话 · 15 次模型调用/);
  assert.match(dialog.innerHTML,/执行引擎 <b>V8/);
  assert.match(dialog.innerHTML,/第 5 轮<\/small>\s*<small>步骤 14<\/small>\s*<span[^>]*>静态检查通过/);
  assert.ok(shell.innerHTML.includes((v<currentHarness?'旧版 ':'')+'v'+v+' · 全部分组'));
  assert.equal(shell.innerHTML.includes('旧版 v'+v+' 按原规则单独排名'),v<currentHarness);
  assert.doesNotMatch(shell.innerHTML,/旧版 v11/);
  for(const view of [shell,dialog]){
    assert.equal(view.innerHTML.includes('仅在指定修改范围内接受部分等价写法'),v>=10);
    assert.equal(view.innerHTML.includes('数值写法、字符串转义和 SQL 条件表达式因题而异'),v>=11);
    assert.equal(view.innerHTML.includes('含隐藏用例的题目还须在交卷后通过运行验收'),v>=10);
  }
  if(v>=5){
    if(v>=8){
      for(const view of [shell,dialog]){
        assert.ok(view.innerHTML.includes('v'+v+' 须先读完必读材料'));
        assert.equal(view.innerHTML.includes('指定检索任务中的每次检索都须独立一步'),v>=9);
        assert.match(view.innerHTML,/提前调用即使失败也违规.*相互依赖的编辑、编辑后读回和复检须分步/);
        assert.match(view.innerHTML,/正确修改的文件比例.*未授权.*保留其他已完成阶段/);
        assert.match(view.innerHTML,/最多 192 条工具记录/);
      }
    }else assert.doesNotMatch(shell.innerHTML+dialog.innerHTML,/提前调用即使失败也违规/);
    assert.match(shell.innerHTML,/5 题在末轮换用新输入/);
    assert.match(shell.innerHTML,/只读任务不提供写入或编辑工具/);
    assert.match(dialog.innerHTML,v===currentHarness?/current round 5/:new RegExp('v'+v+' round 5'));
    assert.match(dialog.innerHTML,/除指定修改位置外，须保留原文格式/);
    assert.match(dialog.innerHTML,/只输出对象原文，不加 Markdown/);
    assert.doesNotMatch(dialog.innerHTML,/单行紧凑格式|archived round/);
  }else{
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

for(const v of [9,10,11])test('v'+v+' falls back to question IDs when the bank fails and exports the triggering step',async t=>{
  const j=job(v),{dialog,fixtures,click,actions,outcomes,downloads}=await mount(t,j);
  delete fixtures[v===currentHarness?'bank':'bank/harness-v'+v];
  const [a,b]=fixtures['report/'+j.id].answers;
  Object.assign(a,{question:'harness-72#3',limitReason:'output',limitRound:4,limitStep:19,finishReason:'length'});
  b.question='harness-12#2';
  await click('answers',j.id,{model:'m',group:'project'});
  assert.match(dialog.innerHTML,/按题号恢复分组/);
  assert.match(dialog.innerHTML,/达到输出上限 · 第 4 轮 · 步骤 19/);
  assert.doesNotMatch(dialog.innerHTML,/harness-12/);
  actions.change({target:{dataset:{bChange:'answer-group'},value:'base'}});
  assert.match(outcomes.innerHTML,/harness-12/);
  assert.doesNotMatch(outcomes.innerHTML,/harness-72/);
  await click('trial-csv');
  const csv=await downloads[0].text();
  assert.match(csv,/"harness-72","多轮项目","3","44".*"output","4","19"/);
  assert.match(csv,/"harness-12","基础任务","2","43"/);
});

test('event overflow remains a retryable error in filters and per-trial exports',async t=>{
  const j=job(currentHarness),{dialog,fixtures,actions,click,outcomes,downloads}=await mount(t,j);
  const issue='工具记录超过 192 条';
  fixtures['report/'+j.id].answers[0].failedAttempts=[{status:'error',error:issue}];
  fixtures['report/'+j.id].answers.push({question:'harness-02#2',model:'m',trial:2,seed:43,status:'error',error:issue});
  await click('answers',j.id,{model:'m'});
  assert.match(dialog.innerHTML,/最多 192 条工具记录.*记为异常，可重试/);
  assert.match(dialog.innerHTML,/工具记录超限（含重试前）/);
  const filter=value=>actions.change({target:{dataset:{bChange:'answer-filter'},value}});
  filter('error');
  assert.ok(outcomes.innerHTML.includes(issue));
  assert.doesNotMatch(outcomes.innerHTML,/达到调用次数上限|达到输出上限/);
  filter('tool-limit');
  assert.match(outcomes.innerHTML,/harness-61/);
  assert.match(outcomes.innerHTML,/harness-02/);
  assert.doesNotMatch(outcomes.innerHTML,/example-base/);
  filter('zero');
  assert.ok(!outcomes.innerHTML.includes(issue));
  await click('trial-csv');
  assert.match(await downloads.at(-1).text(),/"harness-02","基础任务","2","43","异常","","","","工具记录超过 192 条"/);
});

test('answer review rejects a report from another data source or task before showing responses',async t=>{
  const j=job(currentHarness),{dialog,fixtures,click}=await mount(t,j);
  const alert={scrollIntoView(){}};
  dialog.querySelector=()=>alert;
  for(const extra of [{demo:true},{job:{...j,demo:true}},{job:{...j,id:'other'}}]){
    fixtures['report/'+j.id]={job:j,answers:[{model:'m',question:'harness-61',output:'foreign response'}],...extra};
    alert.textContent='';
    await click('answers',j.id,{model:'m'});
    assert.match(alert.textContent,/报告来源或任务不一致/);
    assert.doesNotMatch(dialog.innerHTML,/foreign response/);
  }
});

function sample(mode,id='fixture'){
  const row=(name,score,metric)=>({name,model:name,status:'completed',score,total:20,done:20,
    categories:{logic:metric},metrics:{ttftMs:metric,tps:metric,tokensPerJ:metric,usage:{requests:2,tokens:290,counts:{tokens:2}}}});
  return {mode,profile,id,version,status:'completed',created:'2026-02-01',ctx:8192,timeout:120,repeats:1,
    rows:[row('Alpha',55,10),row('Beta',90,5)]};
}
test('rank, matrix, local and performance CSV follow page ordering, including ascending latency',async t=>{
  const {state,click,csv}=await mount(t,sample('standard'),sample('local','local'),sample('performance','perf'));
  state.categories=[{id:'logic',name:'逻辑',weight:100}];
  const order=async()=> (await csv()).map(r=>r.模型);
  assert.deepEqual(await order(),['Beta','Alpha']);
  await click('page','matrix');
  await click('sort','logic');
  assert.deepEqual(await order(),['Alpha','Beta']);
  await click('page','local');
  assert.deepEqual(await order(),['Beta','Alpha']);
  await click('page','perf');
  assert.deepEqual(await order(),['Alpha','Beta']);
  await click('perf-sort','ttftMs');
  assert.deepEqual(await order(),['Beta','Alpha']);
});
test('energy page and details distinguish eligible generation from failed attempt usage',async t=>{
  const j=sample('performance');
  j.rows[1].metrics.energyTokens=205;
  j.rows[1].metrics.tokensPerJ=25;
  const {shell,dialog,click,csv}=await mount(t,j);
  await click('page','energy');
  assert.match(shell.innerHTML,/计入能效的输出 token/);
  assert.match(shell.innerHTML,/<td>205<\/td><td>290<\/td>/);
  assert.match(shell.innerHTML,/<td>未记录<\/td>/);
  const rows=await csv();
  assert.deepEqual(rows.map(row=>row.模型),['Beta','Alpha']);
  assert.deepEqual(rows.map(row=>row['计入能效的输出 token']),['205','未记录']);
  assert.equal(rows[0]['输出 token（含失败和重试）'],'290');
  await click('answers',j.id,{model:'Beta'});
  assert.match(dialog.innerHTML,/计入能效的输出 token <b>205/);
});
test('usage and CSV keep separate context deployments, newest duplicates and unsupported tiers',async t=>{
  const create=(id,ngl,day)=>{
    const j=sample('context',id);
    j.created='2026-02-0'+day;
    j.tiers=[131072,262144];
    j.rows.length=1;
    j.rows[0].metrics.context=j.tiers.map(target=>ngl==null?{target,status:'unsupported'}:
      {target,status:'completed',runtime:{ngl:target===131072?90:ngl,ctx:target}});
    return j;
  };
  const {shell,click,csv}=await mount(t,create('old',32,1),create('current',32,2),create('other',0,3),create('skipped',null,4));
  await click('page','usage');
  assert.match(shell.innerHTML,/256K GPU 层 0/);
  assert.match(shell.innerHTML,/256K GPU 层 32/);
  assert.match(shell.innerHTML,/128K 状态 不支持/);
  const rows=await csv();
  assert.deepEqual(rows.map(r=>r.任务编号).sort(),['current','other','skipped']);
  assert.match(rows.find(r=>r.任务编号==='current').实际运行配置,/256K GPU 层 32/);
});
test('split downloads fetch only the selected model and preserve the full export',async t=>{
  const j=job(7);
  j.rows.push({...j.rows[0],name:'Another model',model:'model-2'});
  const {click,dialog,fixtures,filenames,downloads}=await mount(t,j);
  const paths=[];
  for(const row of j.rows){
    const path='report-model/'+j.id+'/'+row.model;
    Object.defineProperty(fixtures,path,{get(){
      paths.push(path);
      return {job:{...j,id:'split-'+row.model,rows:[row]},answers:[{model:row.model,trace:'synthetic'}]};
    }});
  }
  const full=fixtures['report/'+j.id];
  Object.defineProperty(fixtures,'report/'+j.id,{get(){paths.push('full');return full}});
  await click('exports');
  assert.match(dialog.innerHTML,/逐模型导出 · 2 个模型/);
  assert.match(dialog.innerHTML,/data-b-action="json-model"[^>]+data-model="model-2"/);
  assert.deepEqual(paths,[]);
  for(const {model} of j.rows){
    await click('json-model',j.id,{model});
    assert.ok(filenames.at(-1).endsWith('-'+model+'.json'));
    const value=JSON.parse(await downloads.at(-1).text());
    assert.deepEqual(value.answers,[{model,trace:'synthetic'}]);
  }
  assert.deepEqual(paths,['report-model/job-7/m','report-model/job-7/model-2']);
  await click('json',j.id);
  assert.equal(paths.at(-1),'full');
  assert.equal(JSON.parse(await downloads.at(-1).text()).job.rows.length,2);
  assert.equal(new Set(filenames).size,3);
});
test('oversized exports preserve raw JSON and explain the import limit',async t=>{
  const j=job(7),{context,click,downloads,filenames,dialog,fixtures}=await mount(t,j);
  const box={scrollIntoView(){}};
  dialog.querySelector=()=>box;
  context.Blob=class extends Blob {get size(){return 385*1024*1024}};
  await click('exports');
  assert.doesNotMatch(dialog.innerHTML,/data-b-action="json-model"/);
  await click('json',j.id);
  assert.match(box.textContent,/超过 384 MiB.*原始 JSON 备份.*不支持整份导入/);
  assert.doesNotMatch(box.textContent,/逐模型导出/);
  assert.match(filenames[0],/\.json$/);
  assert.deepEqual(JSON.parse(await downloads[0].text()).answers,fixtures['report/'+j.id].answers);
  j.rows.push({...j.rows[0],name:'Second',model:'second'});
  await click('json',j.id);
  assert.match(box.textContent,/逐模型导出/);
});
test('large reports export as gzip and both large JSON and gzip imports post raw bytes with session',async t=>{
  const j=job(7),{context,click,downloads,filenames,actions,uploads}=await mount(t,j);
  // Simulate the size threshold without allocating a 97 MiB string. Compression is real.
  context.Blob=class extends Blob {get size(){return this.type.startsWith('application/json')?97*1024*1024:super.size}};
  await click('json',j.id);
  assert.match(filenames[0],/\.json\.gz$/);
  const {gunzipSync}=require('node:zlib');
  const plain=gunzipSync(Buffer.from(await downloads[0].arrayBuffer()));
  assert.equal(JSON.parse(plain).job.id,j.id);
  for(const file of [downloads[0],new context.Blob([plain],{type:'application/json'})]){
    await click('import');
    const target={dataset:{bForm:'import'},isConnected:true,elements:{report:{value:file}}};
    await actions.submit({target,preventDefault(){},stopPropagation(){}});
    const req=uploads.at(-1);
    assert.equal(req.method,'POST');
    assert.equal(req.body,file);
    assert.equal(req.headers['Content-Type'],file.type);
    assert.equal(req.headers['X-Luma-Session'],'mock-session');
  }
  assert.deepEqual(uploads.map(r=>r.path),['/api/bench/import-gzip','/api/bench/import']);
});
test('v3–v11 keep scores and question banks separate for identical groups and model IDs',async t=>{
  const {shell,dialog,actions,csv}=await mount(t,...projectVersions.map(v=>job(v)).reverse());
  assert.match(shell.innerHTML,/Fixture 11/);
  for(const v of [4,6,3,5,7,8,9,10,11,10,9,7,6]){
    const option=[...shell.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>/g)].find(m=>m[1].includes(job(v).suiteVersion));
    actions.change({target:{dataset:{bChange:'protocol'},value:option[1].replaceAll('&quot;','"')}});
    assert.deepEqual([...new Set(shell.innerHTML.match(/Fixture \d+/g))],['Fixture '+v]);
    if(v===3)assert.doesNotMatch(shell.innerHTML,/按轮解锁/);
    assert.match(shell.innerHTML,/68 个隐藏用例/);
    const target={dataset:{bAction:'answers',v:job(v).id,model:'m',group:'base'}};
    await actions.click({target:{closest:()=>target},stopPropagation(){}});
    assert.match(dialog.innerHTML,v===currentHarness?/current read only/:v>=5?new RegExp('v'+v+' read only'):/archived read only/);
    const rows=await csv();
    assert.deepEqual(rows.map(r=>r.专项版本),[job(v).suiteVersion]);
    assert.ok(rows[0].任务分组.startsWith((v<currentHarness?'旧版 ':'')+'v'+v+' · 全部分组'));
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
  assert.match(dialog.innerHTML,/通用 72 题<br><small>v11/);
  assert.match(dialog.innerHTML,/v11 须先读完必读材料/);
  assert.match(dialog.innerHTML,/指定修改范围内接受部分等价写法.*交卷后通过运行验收/);
  assert.match(dialog.innerHTML,/提前调用即使失败也违规/);
  assert.match(dialog.innerHTML,/最多 192 条工具记录/);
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
test('opening the current task library from an older leaderboard shows v11 rules and tasks',async t=>{
  const {shell,actions}=await mount(t,job(10));
  assert.match(shell.innerHTML,/查看 v11 任务/);
  await actions.click({target:{closest:()=>({dataset:{bAction:'category',v:''}})},stopPropagation(){}});
  assert.match(shell.innerHTML,/DeepSeek Harness v11/);
  assert.match(shell.innerHTML,/v11 须先读完必读材料/);
  assert.match(shell.innerHTML,/指定修改范围内接受部分等价写法.*交卷后通过运行验收/);
  assert.match(shell.innerHTML,/最多 192 条工具记录/);
  assert.match(shell.innerHTML,/current round 5/);
  assert.doesNotMatch(shell.innerHTML,/archived round/);
  actions.change({target:{dataset:{bChange:'bank-group'},value:'base'}});
  assert.match(shell.innerHTML,/只读任务不提供写入或编辑工具/);
  assert.doesNotMatch(shell.innerHTML,/末轮换用新输入|除指定修改位置外|等价写法|字符串转义/);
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
test('import describes v4–v11 trace checks without guaranteeing report authenticity',async t=>{
  const {dialog,actions}=await mount(t,job(5));
  await actions.click({target:{closest:()=>({dataset:{bAction:'import'}})},stopPropagation(){}});
  assert.match(dialog.innerHTML,/Harness v4 至 v11.*成功记录.*轮次顺序/);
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
for(const n of [1,3])test('control bonus starts '+n+' isolated run(s) with the selected deployment',async t=>{
  const {dialog,actions,state,root,requests,click}=await mount(t,job(7));
  Object.assign(state,{detected:profile,models:[{id:'m',name:'Mock'}],dsh:{available:true}});
  const fields={mode:'harness',models:['m'],groups,ctx:'16384',timeout:'456',harnessRepeats:String(n),harnessSuite:'general',repeats:'5',thinking:true};
  const elements=Object.fromEntries(Object.entries(fields).map(([k,value])=>[k,{value}]));
  const target={dataset:{bForm:'start'},elements};
  dialog.querySelector=()=>target;
  dialog.querySelectorAll=()=>groups;
  const controls={};
  root.querySelector=s=>controls[s]??={};
  await click('start');
  assert.match(dialog.innerHTML,/name="harnessSuite" value="general"[^>]*checked/);
  assert.equal(dialog.innerHTML.match(/name="groups"/g).length,6);
  assert.match(dialog.innerHTML,/通用 72 题/);
  assert.match(dialog.innerHTML,/控制推导与仿真 · 加赛 12 题/);
  assert.match(dialog.innerHTML,/加赛 v4 · 每题 3 轮/);
  assert.match(dialog.innerHTML,/每轮先调用 read_file.*数值、布尔值或一维数值数组/);
  assert.match(dialog.innerHTML,/嵌套数组按维数错误/);
  const select=value=>{
    elements.harnessSuite.value=value;
    actions.change({target:{dataset:{bChange:'start-group'},value}});
  };
  select('control');
  assert.equal(controls['[data-b-general]'].disabled,true);
  assert.equal(controls['[data-b-general]'].hidden,true);
  assert.equal(controls['[data-b-control]'].hidden,false);
  assert.equal(controls['[data-b-group-count]'].textContent,`控制加赛 · 每个模型 12 题 × ${n} 次，共 ${n*12} 题次`);
  select('general');
  assert.equal(controls['[data-b-general]'].disabled,false);
  assert.match(controls['[data-b-group-count]'].textContent,/已选 6 组/);
  select('control');
  await actions.submit({target,preventDefault(){},stopPropagation(){}});
  assert.deepEqual({...requests[0],groups:[...requests[0].groups]},
    {profile,mode:'harness',models:['m'],groups:['control'],ctx:16384,timeout:456,harnessEngine:'dsh',thinking:false,repeats:n});
});
test('offline bonus library shows each round and material without exposing answers or project rules',async t=>{
  const {shell,actions,fixtures,click}=await mount(t,{...job(7),demo:true});
  fixtures.bank.control=mockControlBank();
  await click('page','harness');
  assert.match(shell.innerHTML,/查看控制加赛题 v4/);
  assert.match(shell.innerHTML,/data-library="control"/);
  await click('category','',{library:'control'});
  assert.match(shell.innerHTML,/value="control" selected/);
  assert.match(shell.innerHTML,/共 12 道/);
  assert.match(shell.innerHTML,/control-12 prompt 3/);
  assert.match(shell.innerHTML,/本轮必读 · sample-2.txt/);
  assert.match(shell.innerHTML,/控制推导与仿真 · 加赛 v4 · 12 题/);
  assert.match(shell.innerHTML,/每轮先调用 read_file.*数值、布尔值或一维数值数组/);
  assert.match(shell.innerHTML,/最多调用模型 48 次.*最多 192 条工具记录/);
  assert.match(shell.innerHTML,/&lt;material 2&gt;/);
  assert.doesNotMatch(shell.innerHTML,/查看标准答案|private fixture|run_checks|harness-61|静态检查|单行紧凑/);
  const change=(bChange,value)=>actions.change({target:{dataset:{bChange},value}});
  change('category','Topic 3');
  assert.match(shell.innerHTML,/共 1 道/);
  assert.match(shell.innerHTML,/control-04 prompt 1/);
  change('library','harness');
  assert.match(shell.innerHTML,/harness-61/);
  assert.doesNotMatch(shell.innerHTML,/control-04/);
  change('library','control');
  assert.match(shell.innerHTML,/共 12 道/);
});
test('bonus leaderboard, answer filters and CSV remain separate from general Harness for the same model',async t=>{
  const j={...controlJob(),created:'2026-01-12'};
  const {shell,dialog,actions,fixtures,click,csv,downloads,outcomes,bankRequests}=await mount(t,j,job(11),job(10));
  fixtures.bank.control=mockControlBank();
  const a={question:'control-12#2',model:'m',status:'ok',score:0,practicalScore:60,failure:'仿真',scoreNote:'sample <3>',
    stages:[{label:'Fixture stage',score:0,max:40}],harness:{turns:6,events:[],responses:['first','second','last']},
    controlTrace:{field:'x<k>',values:[0,null,1.5],matches:[true,false,false]}};
  fixtures['report/'+j.id].answers=[a];
  const change=(bChange,value)=>actions.change({target:{dataset:{bChange},value}});
  assert.match(shell.innerHTML,/data-group="control"/);
  assert.doesNotMatch(shell.innerHTML,/Fixture 1[01]|data-group="base"|静态检查|运行验收|run_checks|修复题通过|旧版加赛|提前调用/);
  const [row]=await csv();
  assert.equal(row.专项版本,j.suiteVersion);
  assert.equal(row['控制推导与仿真 · 加赛 通过题数'],'18');
  assert.equal(row['控制推导与仿真 · 加赛 实用分'],'75');
  assert.ok(!('运行验收题数' in row)&&!('基础任务 总题数' in row));
  await click('answers',j.id,{model:'m',group:'control'});
  assert.deepEqual(bankRequests,['bank']);
  assert.match(dialog.innerHTML,/control-12 prompt 3/);
  assert.match(dialog.innerHTML,/模型回复<\/h4><pre>last/);
  assert.match(dialog.innerHTML,/Fixture stage/);
  assert.match(dialog.innerHTML,/sample &lt;3&gt;/);
  assert.match(dialog.innerHTML,/末轮仿真轨迹 · x&lt;k&gt;/);
  assert.match(dialog.innerHTML,/样本 1 · 0 · 正确/);
  assert.match(dialog.innerHTML,/样本 2 · — · 缺失/);
  assert.match(dialog.innerHTML,/样本 3 · 1.5 · 错误/);
  assert.doesNotMatch(dialog.innerHTML,/NaN|Infinity|private fixture|静态检查|运行验收|修复题通过/);
  change('answer-trial','3');
  assert.match(outcomes.innerHTML,/此筛选下没有结果/);
  change('answer-trial','2');
  change('answer-filter','fail/仿真');
  assert.match(outcomes.innerHTML,/control-12 prompt 3/);
  await click('trial-csv');
  assert.match(await downloads.at(-1).text(),/"control-12","控制推导与仿真 · 加赛","2","43".*Fixture stage 0\/40/);
  for(const v of [10,11]){
    const record=job(v);
    const option=[...shell.innerHTML.matchAll(/<option value="([^"]*)"/g)].find(m=>m[1].includes(record.suiteVersion));
    change('protocol',option[1].replaceAll('&quot;','"'));
    assert.ok(shell.innerHTML.includes('Fixture '+v));
    assert.doesNotMatch(shell.innerHTML,/Bonus model|data-group="control"/);
    const [general]=await csv();
    assert.equal(general.专项版本,record.suiteVersion);
    assert.equal(general['多轮项目 总题数'],'36');
    assert.ok(!('控制推导与仿真 · 加赛 总题数' in general));
    await click('answers',record.id,{model:'m',group:'project'});
    assert.match(dialog.innerHTML,v===10?/v10 round 5/:/current round 5/);
  }
  assert.deepEqual(bankRequests,['bank','bank/harness-v10']);
  await click('page','history');
  assert.match(shell.innerHTML,/控制推导与仿真 · 加赛 · 12 题/);
  assert.match(shell.innerHTML,/旧版 v10 · 全部分组/);
  assert.doesNotMatch(shell.innerHTML,/旧版加赛|旧版 v11/);
});
test('control v1 through v4 use the matching prompts and distinct CSV labels alongside general v7 through v11',async t=>{
  const records=[1,2,3,4].map(v=>controlJob(v));
  const {shell,dialog,actions,fixtures,click,csv,downloads}=await mount(t,...records,job(7),job(8),job(9),job(10),job(11));
  const banks=['bank/harness-v7','bank/harness-v8','bank/harness-v9','bank'];
  for(const [i,record] of records.entries()){
    const bank=fixtures[banks[i]];
    bank.control=mockControlBank();
    bank.control[0].turns[0].prompt='prompt for '+record.id;
    fixtures['report/'+record.id].answers=[{question:'control-01#3',model:'m',status:'ok',score:0,practicalScore:0}];
  }
  for(const v of [1,4,2,3,4,3,1]){
    const record=records[v-1];
    const option=[...shell.innerHTML.matchAll(/<option value="([^"]*)"/g)].find(m=>m[1].includes(record.suiteVersion));
    actions.change({target:{dataset:{bChange:'protocol'},value:option[1].replaceAll('&quot;','"')}});
    const rows=await csv();
    assert.deepEqual(rows.map(row=>row.专项版本),[record.suiteVersion]);
    assert.ok(rows[0].任务分组.startsWith((v<4?'旧版':'')+'加赛 v'+v+' · '));
    assert.equal(shell.innerHTML.includes('旧版加赛按原规则单独排名'),v<4);
    await click('answers',record.id,{model:'m',group:'control'});
    assert.ok(dialog.innerHTML.includes('prompt for '+record.id));
    for(const view of [shell,dialog]){
      assert.equal(view.innerHTML.includes('嵌套数组按维数错误'),v>=3);
      assert.equal(view.innerHTML.includes('一维数值数组'),v===4);
      assert.doesNotMatch(view.innerHTML,/current round|v\d+ round|private fixture|提前调用|等价写法|字符串转义|未能读取/);
    }
    await click('trial-csv');
    assert.ok((await downloads.at(-1).text()).includes(record.suiteVersion));
  }
});
test('switching to demo uses a separate library and restores the real control library and filters on return',async t=>{
  const {shell,click,fixtures,state,actions}=await mount(t,job(10));
  fixtures.bank.control=mockControlBank();
  fixtures['demo/state']={...state,demo:true,jobs:[]};
  fixtures['demo/bank']={...mockBank('demo'),control:mockControlBank()};
  fixtures['demo/bank'].control[0].turns[0].prompt='Demo-only material';
  await click('category','',{library:'control'});
  actions.change({target:{dataset:{bChange:'category'},value:'Topic 0'}});
  assert.match(shell.innerHTML,/共 1 道/);
  await click('demo');
  await click('category','',{library:'control'});
  assert.match(shell.innerHTML,/Demo-only material/);
  assert.match(shell.innerHTML,/共 12 道/);
  await click('demo');
  assert.match(shell.innerHTML,/control-01 prompt 1/);
  assert.match(shell.innerHTML,/共 1 道/);
  assert.doesNotMatch(shell.innerHTML,/Demo-only material|模拟数据/);
});
test('portable preview can open directly on all twelve public control cases',async t=>{
  const {shell}=await mount(t,{...job(7),demo:true,openControl:true});
  assert.match(shell.innerHTML,/共 12 道/);
  assert.match(shell.innerHTML,/control-12 prompt 3/);
  assert.doesNotMatch(shell.innerHTML,/private fixture/);
});

test('control answer review tolerates an unavailable bank and missing or constant samples',async t=>{
  const j=controlJob(),{dialog,fixtures,click,downloads}=await mount(t,j);
  delete fixtures.bank;
  fixtures['report/'+j.id].answers=[undefined,[null,null],[0,0],[-Number.MAX_VALUE,Number.MAX_VALUE]].map((values,i)=>({
    question:'control-0'+(i+1),model:'m',status:'ok',score:0,practicalScore:0,
    harness:{turns:3,events:[],responses:['<first>','   ','last']},output:'last',
    controlTrace:values&&{field:'x',values,matches:[false,false]}}));
  await click('answers',j.id,{model:'m',group:'control'});
  assert.match(dialog.innerHTML,/按题号恢复分组/);
  assert.match(dialog.innerHTML,/全部样本缺失/);
  assert.match(dialog.innerHTML,/&lt;first&gt;.*第 2 轮.*空白回复.*第 3 轮.*last/);
  assert.doesNotMatch(dialog.innerHTML,/<first>|未收到回复|模型输出/);
  assert.doesNotMatch(dialog.innerHTML,/NaN|Infinity/);
  await click('trial-csv');
  assert.match(await downloads.at(-1).text(),/"control-01","控制推导与仿真 · 加赛"/);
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
  assert.match(outcomes.innerHTML,/v6 project/);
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
  const {actions,shell,csv}=await mount(t,triple,single);
  const click=(bAction,v)=>actions.click({target:{closest:()=>({dataset:{bAction,v}})},stopPropagation(){}});
  assert.doesNotMatch(shell.innerHTML,/Solo/);
  assert.ok(shell.innerHTML.indexOf('Comparison')<shell.innerHTML.indexOf('Fixture 6'));
  assert.deepEqual((await csv()).map(row=>row.模型),['Comparison','Fixture 6']);
  await click('dsh-sort','practicalScore');
  assert.deepEqual((await csv()).map(row=>row.模型),['Fixture 6','Comparison']);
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
