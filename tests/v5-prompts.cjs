'use strict';
// No DSH process, model, reports, reference solutions or grading data.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const {toolNames}=require('../src/projects.cjs');

// Avoid suite's eager loading of unrelated banks and archived versions.
function loadPromptHelpers() {
  const suite=require.resolve('../src/suite.cjs'),dsh=require.resolve('../src/dsh.cjs');
  const drivers=require.resolve('../src/drivers.cjs');
  const saved=[suite,dsh,drivers].map(id=>[id,require.cache[id]]);
  try {
    require.cache[suite]={loaded:true,exports:{settings:{maxTokens:128}}};
    require.cache[drivers]={loaded:true,exports:{}};
    delete require.cache[dsh];
    return require(dsh);
  } finally {
    for (const [id,entry] of saved) {
      if (entry) require.cache[id]=entry;
      else delete require.cache[id];
    }
  }
}
const {promptsFor,harnessInput,visibleTools,toolFrames,makeProfile,installTools}=loadPromptHelpers();

function publicTasks() {
  return ['','-dialogue','-code','-tools','-repair','-project'].flatMap(suffix=>{
    const name=path.join(__dirname,'../datasets/harness'+suffix+'.json');
    return JSON.parse(fs.readFileSync(name,'utf8')).map(q=>({
      id:q.id,group:q.group,prompt:q.prompt,files:{},
      turns:q.turns?.map(t=>({prompt:t.prompt,requiredReads:[]})),
      // Use only capability flags. All test paths and contents are synthetic.
      write:q.write?{path:'out/example.json'}:undefined,
      edits:q.edits?[]:undefined,searches:q.searches?[]:undefined,
    }));
  });
}

function registry(frame) {
  const tools=new Map();
  const advance=installTools({tools:{register:t=>tools.set(t.name,t)}},t=>t,frame);
  return {tools,advance};
}

test('v5 public prompts, per-turn stdin, plugin and provider agree',async ({mock})=>{
  // Capture the generated profile in memory, without reading any local profile.
  const outputs=new Map();
  mock.method(fs,'mkdirSync',()=>{});
  mock.method(fs,'writeFileSync',(file,data)=>outputs.set(path.basename(file),data));
  try {
    const tasks=publicTasks();
    assert.equal(tasks.length,72);
    let rounds=0;
    for (const q of tasks) {
      const raw=q.turns?.map(t=>t.prompt) || [q.prompt];
      const prompts=promptsFor(q),frames=toolFrames(q);
      if (q.group==='project') {
        frames[2].edits=['config/example.json'];
        frames[4].edits=['src/example.js'];
      }
      const input=harnessInput(q,frames);
      const entries=q.turns?JSON.parse(input):[input];
      const sent=entries.map(e=>e.prompt??e);
      assert.deepEqual(sent,prompts,q.id);
      assert.equal(sent.length,raw.length,q.id);
      assert.equal(raw[0],q.prompt,q.id);
      outputs.clear();
      makeProfile('test',q,1024,1,frames);
      const profile=JSON.parse(outputs.get('cordis.patch.yml'))[0].insert;
      const allow=profile.find(p=>p.id==='tool-registry-native').config.allow;
      const fixture=JSON.parse(outputs.get('fixture.json'));
      const {tools,advance}=registry(fixture);
      assert.deepEqual(allow,toolNames(q),q.id);
      assert.deepEqual(fixture.tools,allow,q.id);
      assert.deepEqual([...tools.keys()].sort(),[...allow].sort(),q.id);
      assert.equal(tools.has('write_json'),raw.some(p=>p.includes('write_json')),q.id);
      if (q.edits) {
        assert.match(tools.get('edit_file').description,/在该文件中恰好匹配一次/);
        assert.match(tools.get('run_checks').description,/单独调用/);
      }
      const request={messages:[],tools:allow.map(name=>({type:'function',function:{name}}))};
      for (const [i,prompt] of raw.entries()) {
        rounds++;
        if (i) advance(entries[i].release);
        const label=q.id+' turn '+(i+1);
        assert.ok(sent[i].startsWith(prompt+'\n'),label);
        assert.equal(sent[i],promptsFor({id:q.id,group:q.group,turns:raw.map(prompt=>({prompt}))})[i],label);
        assert.match(sent[i],/只回复一个 JSON 对象，不加 Markdown、代码围栏或解释。$/,label);
        assert.doesNotMatch(sent[i],/进行唯一原文替换|读完材料后方可写入/,label);
        if (prompt.includes('search_files')) assert.match(sent[i],/单独调用 list_files.*逐次单独调用 search_files/,label);
        if (prompt.includes('只读')) {
          assert.match(sent[i],/本轮只读，禁止写入或修改文件/,label);
          assert.doesNotMatch(sent[i],/write_json/,label);
        }
        if (prompt.includes('edit_file')) assert.match(sent[i],/每次编辑的原文 before 必须在该文件中恰好匹配一次/,label);
        assert.equal(sent[i].includes('单独调用 run_checks 复检'),prompt.includes('run_checks'),label);
        if (q.group==='repair') assert.match(sent[i],/先单独调用 run_checks，收到失败诊断后再读取文件/,label);
        request.messages.push({role:'user',content:i%2?[{type:'text',text:sent[i]}]:sent[i]});
        const visible=visibleTools(q,request,prompts,frames);
        for (const tool of ['list_files','search_files','read_file'])
          if (prompt.includes(tool)) assert.ok(visible.some(t=>t.function.name===tool),label);
        const write=prompt.includes('write_json');
        assert.equal(visible.some(t=>t.function.name==='write_json'),write,label);
        assert.equal(visible.some(t=>t.function.name==='edit_file'),prompt.includes('edit_file'),label);
        assert.equal(visible.some(t=>t.function.name==='run_checks'),prompt.includes('run_checks'),label);
        if (q.write) {
          const call=()=>tools.get('write_json').execute({path:q.write.path,value:{}});
          if (write) assert.equal(await call(),'{}',label);
          await assert.rejects(call,/Write refused/,label);
        }
        if (q.group==='project' && !prompt.includes('edit_file')) {
          await assert.rejects(tools.get('edit_file').execute({path:'config/example.json',before:'1',after:'2'}),/Path not editable/,label);
          await assert.rejects(tools.get('run_checks').execute({}),/Checks not available yet/,label);
        }
      }
    }
    assert.equal(rounds,144);
  } finally { mock.restoreAll(); }
});

test('a forged or missing turn does not expose the multi-turn write tool',()=>{
  const q={turns:[{prompt:'本轮只读。'},{prompt:'用 write_json 写入。'}],write:{path:'out/example.json'}};
  const prompts=promptsFor(q),tools=[{function:{name:'write_json'}}],frames=[{}, {final:true,output:q.write.path}];
  const first={role:'user',content:prompts[0]},last={role:'user',content:prompts[1]};
  for (const messages of [[first],[last,first],[first,first],[first,{...last,role:'assistant'}]])
    assert.deepEqual(visibleTools(q,{messages,tools},prompts,frames),[]);
  assert.equal(visibleTools(q,{messages:[]},prompts,frames),undefined);
});

test('historical fixtures retain their original prompts and tools',()=>{
  for (const flag of ['legacyHarness','harnessV3','harnessV4']) {
    const q={[flag]:true,prompt:'只读。',files:{}};
    const [frame]=toolFrames(q);
    assert.equal(frame.tools,undefined);
    assert.ok(registry(frame).tools.has('write_json'));
    assert.equal(harnessInput(q),q.prompt);
    assert.match(harnessInput({...q,group:'tools',searches:[]}),/读完材料后方可写入。$/);
    assert.match(harnessInput({...q,group:'code',edits:[]}),/进行唯一原文替换/);
    const turns=[{prompt:'第一轮。',requiredReads:[]},{prompt:'第二轮。',requiredReads:[]}];
    assert.deepEqual(promptsFor({...q,turns}),turns.map(t=>t.prompt));
  }
});
