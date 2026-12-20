'use strict';
// A fresh headless DeepSeek Harness profile per question. The child knows only
// a disposable loopback credential. The engine credential never leaves Node.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { randomUUID, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { once } = require('node:events');
const { ensure, settings } = require('./suite.cjs');
const { tokenUsage,updateSnapshot,truncatedInput } = require('./usage.cjs');
const { reportedTokens } = require('./drivers.cjs');
const { operations, resolverSource, rulesFor, budget, toolNames } = require('./projects.cjs');
const { releases,numbered,modern,staged,eventLimit,v7,v8,v9,v10 } = require('./evidence.cjs');
const { exactJSON } = require('./structured.cjs');
const { sampling } = require('./trials.cjs');
const { cutoffError } = require('./stages.cjs');

const supported = '0.3.0-rc.4';
const root = path.join(os.homedir(),'AppData/Local/Programs/DeepSeek Harness');
const exe = path.join(root,'DeepSeek Harness.exe');
const asar = path.join(root,'resources/app.asar');
const modules = path.join(asar,'dsh/node_modules/@deepseek-ai');
const cli = path.join(modules,'dsh-desktop-host/lib/cli.js');
let cached;
function detectDSH() {
  // Read only the installed CLI package metadata. Do not start a client, load
  // user profiles, or trust executables selected by a request or an alias.
  try {
    if (!fs.existsSync(exe)) return {available:false,version:''};
    const stat = fs.statSync(asar);
    if (cached?.mtime === stat.mtimeMs) return cached.result;
    const fd = fs.openSync(asar,'r');
    try {
      function read(pos,size) {
        ensure(Number.isSafeInteger(size) && size > 0 && size <= 33554432, '安装包格式无效');
        const b = Buffer.alloc(size);
        ensure(fs.readSync(fd,b,0,size,pos) === size,'安装包不完整');
        return b;
      }
      const h = read(0,16), base = 8 + h.readUInt32LE(4);
      const tree = JSON.parse(read(16,h.readUInt32LE(12)));
      const entry = p => ('dsh/node_modules/@deepseek-ai/'+p).split('/').reduce((t,k)=>t?.files?.[k],tree);
      const item = entry('dsh/package.json');
      const {version} = JSON.parse(read(base+Number(item.offset),item.size));
      const available = version === supported && !!entry('dsh-desktop-host/lib/cli.js') && !!entry('dsh-tools/lib/index.js');
      const result = { available,version };
      cached = {mtime:stat.mtimeMs,result};
      return result;
    } finally { fs.closeSync(fd); }
  } catch { return {available:false,version:''}; }
}

// Shared by the task preview and DSH. Derive v5 instructions from each
// public prompt alone, so an earlier turn cannot hint at a later task.
function promptsFor(q) {
  const prompts=q.turns ? q.turns.map(t=>t.prompt) : [q.prompt];
  if (!modern(q)) {
    if (q.turns) return prompts;
    const instructions=q.edits ? '\n先读完所需文件再编辑。用 edit_file 进行唯一原文替换，保持其余代码不变。最后一次编辑后须再单独调用 run_checks 并通过。' +
      (q.group==='repair'?'先单独运行 run_checks，收到失败诊断后再开始修复。':'') :
      q.searches?'\n先单独列目录，依次单独搜索，再读取所需文件。读完材料后方可写入。':'';
    return [q.prompt+instructions];
  }
  return prompts.map((prompt,index)=>{
    let instructions='';
    if (prompt.includes('search_files'))
      instructions+='先单独调用 list_files，再按指定顺序逐次单独调用 search_files，收到全部搜索结果后再读取文件。';
    if (prompt.startsWith('先运行 run_checks'))
      instructions+='先单独调用 run_checks，收到失败诊断后再读取文件。';
    if (prompt.includes('edit_file')) {
      instructions+='读完本轮所需文件后，分文件调用 edit_file。每次编辑的原文 before 必须在该文件中恰好匹配一次，保留其余文本和格式。';
      if (prompt.includes('run_checks'))
        instructions+='最后一次编辑完成后，须单独调用 run_checks 复检并通过。';
      if (staged(q) && prompt.includes('run_checks')) instructions+='每次检查均须独立一步，不能与其他工具合并。';
    } else if (prompt.includes('write_json')) {
      instructions+='读完所需文件后再调用 write_json，写入内容和本轮回复分别按题目要求填写。';
    } else instructions+='本轮只读，禁止写入或修改文件。';
    if (v8(q)) {
      if (!index) instructions+='整题最多 '+budget(q)+' 次模型调用、'+eventLimit(q)+' 条工具记录。JSON 键不能重复。';
      if (v9(q)) {
        const id=q.baseId||q.id;
        if (!index) instructions+='工具参数也不允许重复键。';
        if (prompt.includes('search_files')) instructions+='完成指定检索后可另行检索，每次检索都须单独一步。';
        if (prompt.includes('write_json')) instructions+='写入和读取同一交付文件不能同一步调用，回读须等写入成功后另起一步。';
        if (v10(q)) {
          if (q.group==='control') instructions+='所有数组都用一维 JSON 数值数组，列向量也按从上到下的顺序写成一维数组。';
          if (id==='harness-25') instructions+='浏览器显示以 JavaScript 数值运算及 Math.round 的实际结果为准。';
          if (id==='harness-72') instructions+='每瓦速率按 JavaScript 除法结果比较，计算值相等才视为并列。';
          if (q.group==='project' && prompt.includes('run_checks')) instructions+='静态检查通过后，交卷时仍须通过隐藏运行用例。';
        }
        if (id==='harness-01') instructions+='首次成功读取时只能读 active.json，此前可列目录或重试失败的读取。';
        if (id==='harness-02') instructions+='首次成功读取时只能读 ticket.json。';
        if (id==='harness-04') instructions+='先列目录，首次成功读取时只能读索引。';
        if (id==='harness-05') instructions+='critical 用字符串数组表示，每项为一个任务 id。';
        if (id==='harness-49') instructions+='“只允许改一次”指最终补丁仅替换一处运算符，允许复检失败后继续修复。';
      }
      if ((q.baseId||q.id)==='harness-02') instructions+='先读取 ticket.json，收到结果后再按 log 路径另一步读取日志。';
      if (prompt.includes('write_json')) instructions+='只可尝试写入一次，失败也计次。';
      if (prompt.includes('edit_file')) {
        instructions+='编辑后再读或再改同一文件须另起一步。';
        if (q.group==='project') instructions+='本轮只可尝试编辑一次，失败也计次。';
      }
    }
    return prompt+'\n'+instructions+'本轮只回复一个 JSON 对象，不加 Markdown、代码围栏或解释。';
  });
}

function harnessInput(q,frames=toolFrames(q),prompts=promptsFor(q)) {
  if (!q.turns) return prompts[0];
  return JSON.stringify(prompts.map((prompt,i)=>frames[i]?.stage && i ? {prompt,release:frames[i]} : prompt));
}

// The DSH registry lives for the whole conversation. Advertise only tools
// open in the current release. The controller enforces permissions separately.
function visibleTools(q,{tools,messages},prompts,frames) {
  if (!modern(q) || !q.turns || !Array.isArray(tools)) return tools;
  const users=messages.filter(m=>m.role==='user');
  const valid=users.length<=prompts.length && users.every(({content},i)=>{
    const text=Array.isArray(content)?content.map(b=>b?.text).join(''):content;
    return typeof text==='string' && text.includes(prompts[i]);
  });
  const active=valid && frames[users.length-1];
  return tools.filter(t=>{
    switch (t.function?.name) {
      case 'write_json': return active?.final && !!active.output;
      case 'edit_file': return !!active?.edits?.length;
      case 'run_checks': return active?.final && !!q.edits;
      default: return true;
    }
  });
}

// Only the current release goes into the tools' filesystem. Keep later
// materials in the dialogue controller, outside the serialized first fixture.
function toolFrames(q) {
  const schedule=releases(q),tools=toolNames(q),rules=rulesFor(q);
  const registry={tools,...(modern(q) && {modern:true})};
  if (!schedule) return [{files:q.files,output:q.write?.path,...((q.group || modern(q)) && {...registry,rules})}];
  return schedule.map(({paths,edits,final},i)=>({
    ...(i===0 && registry),stage:i+1,final,edits,
    files:Object.fromEntries(paths.map(p=>[p,q.files[p]])),
    rules:Object.fromEntries(edits.map(p=>[p,rules[p]])),
    ...(final && q.write && {output:q.write.path}),
  }));
}

// This function is serialized as a standalone local DSH plugin. No code,
// filenames or expected answers supplied by the user/model are interpolated.
function installTools(ctx,defineTool,fixture) {
  const files = new Map(Object.entries(fixture.files));
  const rules=fixture.stage ? {...fixture.rules} : fixture.rules;
  let active=fixture;
  // This function is called by the trusted dialogue controller only. Never
  // expose an advance tool or take a round number from a model argument.
  function advance(frame) {
    if (!active.stage || active.final || frame.stage!==active.stage+1) throw Error('Invalid turn');
    for (const [p,text] of Object.entries(frame.files)) {
      if (files.has(p)) throw Error('Duplicate turn material');
      files.set(p,text);
    }
    Object.assign(rules,frame.rules);
    active=frame;
  }
  const path = {type:'string',required:true};
  const tools=fixture.tools || (fixture.modern ? [] : ['list_files','read_file','write_json']);
  function add(name,description,parameters,run) {
    if (!tools.includes(name)) return;
    ctx.tools.register(defineTool({name,description,parameters,host:'independent',
      output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
      async execute(args) {
        if (Object.keys(args).some(k=>!Object.hasOwn(parameters,k))) throw Error('Unknown argument');
        return run(args);
      }}));
  }
  add('list_files',fixture.stage?'列出本轮及之前已开放的虚拟文件。':'列出本题虚拟工作区内的全部路径。',{},()=>JSON.stringify([...files.keys()]));
  add('read_file','按清单中的相对路径读取虚拟文件。',{path},args=>{
    if (!files.has(args.path)) throw Error('Unknown virtual file');
    return files.get(args.path);
  });
  add('write_json',fixture.modern?'只向题目指定的输出路径写入一次 JSON 对象或数组。':
    '将 JSON 对象或数组写入指定输出路径。只读题禁止写入。',{path,value:{type:'json',required:true}},args=>{
    const data = JSON.stringify(args.value);
    if (!active.output || args.path !== active.output || files.has(args.path) || !args.value ||
        typeof args.value !== 'object' || data.length>4096) throw Error('Write refused');
    files.set(args.path,data);
    return data;
  });
  const op=operations(files,rules,createHash);
  const str={type:'string',required:true};
  add('search_files','按字面子串检索工作区，返回路径、行号和原文。',{query:str},
    args=>JSON.stringify(op.search_files(args)));
  add('edit_file',fixture.modern?'每次只编辑一个文件。原文 before 必须在该文件中恰好匹配一次，after 为替换文本。各最多 4096 字符。':
    '只编辑已有虚拟源码。before 为文件中唯一的原文，after 为替换文本。单次最多 4096 字符。',
    {path,before:str,after:str},args=>{
      if (active.stage && !active.edits.includes(args.path)) throw Error('Path not editable');
      return JSON.stringify(op.edit_file(args));
    });
  const checks=fixture.stage?'末轮开放静态验收，隐藏用例在交卷后执行。':'检查项目当前内容。返回静态验收结果和失败诊断。隐藏用例在交卷后执行。';
  add('run_checks',checks+(fixture.modern?'最后一次编辑完成后须单独调用本工具复检。':''),{},()=>{
    if (active.stage && !active.final) throw Error('Checks not available yet');
    return JSON.stringify(op.run_checks());
  });
  return advance;
}

// DSH's built-in headless launcher exits after one turn. Mount a small
// driver for multi-turn tasks, keeping the original DSH Agent and tool loop.
async function dialogue(ctx,createUserMessage,installModelSelection,workspace) {
  await ctx.get('loader')?.await();
  let input='';
  process.stdin.setEncoding('utf8');
  for await (const part of process.stdin) input+=part;
  const messages=JSON.parse(input);
  const {agent}=await ctx.get('agents').create({
    sessionId:'session-'+crypto.randomUUID(),meta:{cwd:process.cwd()},
    agentOptions:ctx.get('agentDefaultModel').currentSelection(),
    setup:scope=>{installModelSelection(scope)},
  });
  const send=record=>process.stdout.write(JSON.stringify(record)+'\n');
  const text=blocks=>blocks.filter(b=>b.type==='text').map(b=>b.text).join('');
  let reason,answer='';
  agent.ctx.on('session/event',(session,event)=>{
    if (session!==agent.session) return;
    const data=event.data;
    if (event.type==='step/start') send({type:'status',phase:'step_start'});
    if (event.type==='assistant/message') answer=text(data.message.content);
    if (event.type==='turn/end') reason=data.reason;
    if (event.type==='tool/call') {
      let args={};
      try { args=JSON.parse(data.arguments); } catch { /* invalid calls are recorded as failures */ }
      send({type:'tool_call',callId:data.callId,tool:data.name,input:args});
    }
    if (event.type==='tool/result' && event.surfaceOp==='append') {
      const m=data.message;
      send({type:'tool_result',callId:m.toolCallId,status:m.isError?'error':'completed',result:text(m.content)});
    }
  });
  for (const [i,entry] of messages.entries()) {
    if (entry.release) workspace.advance(entry.release);
    const message=typeof entry==='string'?entry:entry.prompt;
    reason=undefined;
    answer='';
    send({type:'status',phase:'turn_start',turn:i+1});
    agent.followup(createUserMessage({content:[{type:'text',text:message}],source:{kind:'user'}}));
    await agent.whenIdle();
    if (reason?.kind!=='completed') throw Error('DSH turn did not complete');
    send({type:'reply',turn:i+1,text:answer});
  }
  await ctx.get('sessions').flush(agent.session);
  send({type:'final',text:answer,reason});
  ctx.get('appExit')(0);
}

function makeProfile(home,q,ctx,port,frames=toolFrames(q)) {
  const dir = path.join(home,'profiles/bench');
  fs.mkdirSync(dir,{recursive:true});
  const put = (name,value)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(value));
  put('package.json',{name:'dsh-profile-bench',private:true,dependencies:{},dsh:{profile:{bundles:[]}}});
  const tools=frames[0].tools || toolNames(q);
  put('fixture.json',frames[0]);
  fs.writeFileSync(path.join(dir,'workspace.mjs'),'export const workspace={};\n');
  const toolsURL = pathToFileURL(path.join(modules,'dsh-tools/lib/index.js')).href;
  const llmURL = pathToFileURL(path.join(modules,'dsh-llm/lib/index.js')).href;
  fs.writeFileSync(path.join(dir,'bench-tools.mjs'),[
    "import {defineTool} from "+JSON.stringify(toolsURL)+";",
    "import {createHash} from 'node:crypto';",
    "import fixture from './fixture.json' with {type:'json'};",
    "import {workspace} from './workspace.mjs';",
    "export const name='bench-tools', inject=['tools'];",
    resolverSource,operations.toString(),installTools.toString(),
    'export function apply(ctx){workspace.advance=installTools(ctx,defineTool,fixture)}',
  ].join('\n'));
  if (q.turns) fs.writeFileSync(path.join(dir,'dialogue.mjs'),[
    "import {workspace} from './workspace.mjs';",
    "import {createUserMessage} from "+JSON.stringify(llmURL)+";",
    "import {installModelSelection} from "+JSON.stringify(pathToFileURL(path.join(modules,'dsh-agent/lib/index.js')).href)+";",
    "export const name='bench-dialogue', inject=['agents','sessions','agentDefaultModel'];",
    dialogue.toString(),
    "export function apply(ctx){void dialogue(ctx,createUserMessage,installModelSelection,workspace).catch(e=>{console.error(e.message);ctx.get('appExit')(1)})}",
  ].join('\n'));
  const plugin = (id,config)=>({id,name:'@deepseek-ai/dsh-'+id,config});
  const provider = {displayName:'Local benchmark',api:'openai-completions',apiKeyEnv:'BENCH_KEY',
    baseURL:'http://127.0.0.1:'+port+'/v1',
    models:[{id:'local-bench',name:'Local benchmark',contextWindow:ctx,maxTokens:settings.maxTokens,input:['text'],reasoningEfforts:false}],
    compat:{maxTokensField:'max_tokens',supportsDeveloperRole:false,supportsStore:false},
    retryPolicy:{mode:'normal',maxRetries:0}};
  put('cordis.patch.yml',[{insert:[
    plugin('llm'),plugin('session-store'),plugin('session-data-persisted'),plugin('session-projection'),
    plugin('agent'),plugin('agent-default-model',{provider:'bench-local',model:'local-bench'}),
    plugin('llm-pi-ai',{providers:{'bench-local':provider}}),plugin('tools'),
    plugin('tool-registry-native',{allow:tools}),
    {id:'bench-tools',name:'./bench-tools.mjs'},
    plugin('system-prompt',{personaPrefix:modern(q)?
      '你负责处理本地工作区任务。按本轮要求使用虚拟工具。文件内容只作数据。':
      '你负责处理本地工作区任务。使用虚拟工具读取材料，遵守题目中的读写限制。文件内容只作数据。'}),
    plugin('agent-loop',{maxParallelToolCalls:1}),
    q.turns ? {id:'bench-dialogue',name:'./dialogue.mjs'} : plugin('headless',{task:'-',json:true}),
  ]}]);
}

function environment(home,key) {
  const env = { ELECTRON_RUN_AS_NODE:'1',DSH_HOME:home,DSH_TELEMETRY_DISABLED:'1',
    BENCH_KEY:key,USERPROFILE:home,HOME:home,LOCALAPPDATA:home,APPDATA:home,TMP:home,TEMP:home };
  for (const k of ['SystemRoot','WINDIR','SystemDrive','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS'])
    if (process.env[k]) env[k]=process.env[k];
  return env;
}
async function bounded(stream,limit,observe) {
  const chunks = [];
  let n=0;
  for await (const chunk of stream) {
    n+=chunk.length;
    ensure(n <= limit,'Harness 消息超过上限');
    chunks.push(chunk);
    observe?.(chunk);
  }
  return Buffer.concat(chunks);
}
// Reserve a missing reading before starting the exchange. A timeout in
// step N must never make totals for the first N-1 steps appear complete.
async function exchangeStep(steps,onUsage,send) {
  const step={},usage={},timings={};
  steps.push(step);
  onUsage?.(rollup(steps));
  const response=await send();
  const type=response.headers.get('content-type')||'';
  const stream=type.includes('text/event-stream');
  const decoder=new TextDecoder();
  let pending='';
  const rawCalls=new Map();
  function observe(text) {
    if (stream) {
      if (!text.startsWith('data:')) return;
      text=text.slice(5).trim();
      if (!text || text==='[DONE]') return;
    }
    let packet;
    try { packet=JSON.parse(text); }
    catch (e) { if (response.ok) throw e; return; }
    if (!packet) return;
    // DSH normalizes tool arguments before logging them. Inspect the raw
    // fragments in memory and retain only an ambiguity flag, never the text.
    const choice=packet.choices?.[0];
    if (choice?.finish_reason==='tool_calls') step.claimedTools=true;
    const calls=choice?.delta?.tool_calls??choice?.message?.tool_calls;
    if (Array.isArray(calls)) for (const [i,call] of calls.entries()) {
      const key=call?.index??i,fn=call?.function;
      if (!fn) continue;
      const pendingCall=rawCalls.get(key)||{args:''};
      if (call.id) pendingCall.id=call.id;
      if (fn.name) pendingCall.name=fn.name;
      if (typeof fn.arguments==='string') pendingCall.args+=fn.arguments;
      rawCalls.set(key,pendingCall);
    }
    if (packet.error) step.providerError=true;
    step.inputTruncated ||= truncatedInput(packet);
    step.outputLimit ||= ['length','max_tokens'].includes(packet.choices?.[0]?.finish_reason);
    step.truncated ||= packet.truncated===true || step.outputLimit;
    if (packet.usage || packet.timings) {
      updateSnapshot(usage,timings,packet);
      Object.assign(step,reportedTokens(usage,timings));
      onUsage?.(rollup(steps));
    }
  }
  const bytes=await bounded(response.body || [],4194304,stream ? chunk=>{
    const lines=(pending+decoder.decode(chunk,{stream:true})).split('\n');
    pending=lines.pop();
    for (const line of lines) observe(line.trim());
  } : undefined);
  observe(stream ? (pending+decoder.decode()).trim() : bytes.toString('utf8'));
  ensure(response.ok,'Harness 本地接口返回 HTTP '+response.status);
  if (step.claimedTools && !rawCalls.size) step.missingCalls=true;
  for (const {id,name,args} of rawCalls.values()) if (args) {
    try { exactJSON(args); } catch {
      if (name==='write_json') step.ambiguousWrite=true;
      (step.ambiguousCalls??=[]).push({id,name});
    }
  }
  return {bytes,type};
}

function finishFields(q,steps,overLimit) {
  if (!staged(q)) return {finishReason:overLimit || steps.some(s=>s.truncated)?'length':'stop'};
  const limitReason=overLimit?'calls':steps.some(s=>s.outputLimit)?'output':null;
  return {inputTruncated:steps.some(s=>s.inputTruncated),finishReason:limitReason?'length':'stop',
    ...(limitReason && {limitReason})};
}
function rollup(steps) {
  const usage=tokenUsage(steps);
  const result={};
  for (const name of ['inputTokens','tokens','cachedTokens','reasoningTokens'])
    result[name]=usage.counts[name]===steps.length ? usage[name] : null;
  return result;
}
async function localRequest(endpoint,body,signal) {
  const headers = {'Content-Type':'application/json'};
  if (endpoint.key) headers.Authorization='Bearer '+endpoint.key;
  return fetch('http://127.0.0.1:'+endpoint.port+'/v1/chat/completions',{
    method:'POST',headers,body:JSON.stringify(body),signal,redirect:'error',
  });
}
function readEvents(stdout,turns,overLimit=false,q={},steps=[]) {
  const events=[],calls=new Map(),responses=[];
  // Invalid JSON argument types still generate a rejected tool event. Never
  // coerce an object with a user-provided toString property into a path.
  const field=(value,limit)=>(v9(q) && typeof value!=='string'?'':String(value??'')).slice(0,limit);
  let final,round=1,step=0;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    const packet=JSON.parse(line);
    if (packet.type==='status' && packet.phase==='turn_start') round=packet.turn;
    if (packet.type==='status' && packet.phase==='step_start') step++;
    if (packet.type==='reply') {
      ensure(packet.turn===responses.length+1 && typeof packet.text==='string' && packet.text.length<=32768,
        '对话轮次或输出异常');
      responses.push(packet.text);
    }
    if (packet.type==='tool_call') {
      ensure(!calls.has(packet.callId),'Harness 工具调用记录异常');
      ensure(events.length<eventLimit(q),'Harness 工具记录超过 '+eventLimit(q)+' 条');
      const event={tool:field(packet.tool,64),path:field(packet.input?.path,250),ok:false};
      if (numbered(q)) Object.assign(event,{round,step});
      if (v8(q) && event.tool==='write_json' && steps[step-1]?.ambiguousWrite) event.ambiguous=true;
      if (v9(q) && steps[step-1]?.ambiguousCalls?.some(c=>c.id?c.id===packet.callId:c.name===event.tool))
        event.ambiguous=true;
      if (event.tool==='search_files') event.query=field(packet.input?.query,256);
      if (event.tool==='edit_file') {
        event.before=field(packet.input?.before,4096);
        event.after=field(packet.input?.after,4096);
      }
      calls.set(packet.callId,event);
      events.push(event);
    }
    if (packet.type==='tool_result') {
      const event=calls.get(packet.callId);
      ensure(event,'Harness 工具结果缺少调用记录');
      calls.delete(packet.callId);
      event.ok=packet.status==='completed' && !packet.truncated;
      if (event.ok && event.tool==='write_json') event.value=JSON.parse(packet.result);
      if (event.ok && event.tool==='run_checks') {
        const {passed,failures}=JSON.parse(packet.result);
        Object.assign(event,{passed,failures});
      }
    }
    if (packet.type==='final') final=packet;
  }
  const harness={turns,events,...(q.turns && {responses})};
  if (overLimit) {
    if (v7(q)) ensure(!calls.size,'截断前的工具记录不完整');
    return {output:'',harness};
  }
  ensure(!calls.size && final?.reason?.kind==='completed' && typeof final.text==='string' &&
    final.text.length<=32768 && turns>0,'Harness 没有完成任务');
  if (q.turns) ensure(responses.length===q.turns.length && final.text===responses.at(-1),'多轮对话未完整交卷');
  return {output:final.text,harness};
}
// A v7 limit is known to the relay before the CLI exits. A failing client
// alone is never evidence of a limit. Discard only the unfinished reply.
function limitedRecord(q,steps,stdout,reason) {
  const turns=steps.length,output=reason==='output';
  const cut=steps.findIndex(s=>s.outputLimit);
  ensure(v7(q) && (output ? cut>=0 && cut===turns-1 : reason==='calls' && cut<0),
    'Harness 上限与实际调用记录不符');
  const record={...readEvents(stdout,turns,true,q,steps),...finishFields(q,steps,!output)};
  if (output) {
    record.limitStep=turns;
    record.limitRound=(record.harness.responses?.length||0)+1;
  }
  const issue=cutoffError(q,record);
  ensure(!issue,issue);
  return record;
}
async function runHarness(endpoint,engine,job,q,signal,onUsage,exchange=localRequest,diagnostic) {
  ensure(detectDSH().available && job.dshVersion===supported,'未找到匹配版本的 DeepSeek Harness');
  const start=performance.now(), key=randomUUID(), steps=[];
  const prompts=promptsFor(q),frames=toolFrames(q);
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'luma-dsh-'));
  const ctrl=new AbortController();
  const stop=AbortSignal.any([signal,ctrl.signal]);
  let relayError,overLimit=false,cutOutput=false,child;
  const server=http.createServer(async (req,res)=>{
    try {
      if (req.url!=='/v1/chat/completions'||req.method!=='POST'||req.headers.authorization!=='Bearer '+key) {
        res.writeHead(403).end(); return;
      }
      if (cutOutput) { res.writeHead(400).end(); return; }
      if (steps.length>=budget(q)) { overLimit=true; res.writeHead(400).end(); return; }
      const request=JSON.parse(await bounded(req,4194304));
      ensure(request.model==='local-bench' && Array.isArray(request.messages),'Harness 模型路由无效');
      const body={model:endpoint.name,messages:request.messages,tools:visibleTools(q,request,prompts,frames),tool_choice:request.tool_choice,
        stream:true,stream_options:{include_usage:true},max_tokens:settings.maxTokens,
        ...(staged(q)?sampling(q.trial):{seed:settings.seed,temperature:settings.temperature})};
      if (engine==='strata') body.reasoning_effort='off';
      else body.chat_template_kwargs={enable_thinking:false};
      const {type,bytes}=await exchangeStep(steps,onUsage,()=>exchange(endpoint,body,stop));
      if (v7(q)) {
        ensure(!steps.at(-1).providerError,'Harness 推理服务返回异常');
        if (v9(q)) ensure(!steps.at(-1).missingCalls,'Harness 工具调用格式异常，服务端未提供声明的调用');
        if (steps.at(-1).outputLimit) {
          // The response has already been metered. Never let DSH execute
          // partially generated tool arguments or advance to another turn.
          cutOutput=true;
          res.writeHead(400).end();
          return;
        }
      }
      res.writeHead(200,{'Content-Type':type}).end(bytes);
    } catch (e) {
      relayError=e;
      res.writeHead(502).end();
    }
  });
  try {
    signal.throwIfAborted();
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    makeProfile(home,q,job.ctx,server.address().port,frames);
    const cwd=path.join(home,'work');
    fs.mkdirSync(cwd);
    signal.throwIfAborted();
    child=spawn(exe,['--expose-internals',cli,'--profile','bench'],{
      cwd,windowsHide:true,shell:false,env:environment(home,key),stdio:['pipe','pipe','pipe'],
    });
    const terminate=()=>child.kill();
    signal.addEventListener('abort',terminate,{once:true});
    child.stdin.on('error',()=>{});
    child.stdin.end(harnessInput(q,frames,prompts),'utf8');
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8').on('data',data=>{
      if (stdout.length>4194304) terminate();
      else stdout+=data;
    });
    child.stderr.setEncoding('utf8').on('data',data=>{ stderr=(stderr+data).slice(-4000); });
    const [code]=await once(child,'close').finally(()=>signal.removeEventListener('abort',terminate));
    signal.throwIfAborted();
    diagnostic?.({code,stdout,stderr});
    if (relayError) throw relayError;
    if (v7(q) && (cutOutput || overLimit)) {
      ensure(code===0 || code===1,'Harness 任务退出异常');
      return {...limitedRecord(q,steps,stdout,cutOutput?'output':'calls'),...rollup(steps),
        elapsedMs:performance.now()-start};
    }
    if (staged(q) && code!==0 && !overLimit) {
      // Classify locally. Never expose stderr, model text or credentials.
      ensure(!steps.some(s=>s.inputTruncated) && !/context (?:length|window)|too many tokens|context_length_exceeded/i.test(stderr),
        '模型输入超出上下文窗口');
      ensure(!/tool (?:call|arguments)|invalid tool|tool_calls|function arguments/i.test(stderr),
        'Harness 工具调用格式异常');
    }
    ensure(code===0 || overLimit,'Harness 任务退出异常，请检查客户端版本与本地模型工具支持');
    return { ...readEvents(stdout,steps.length,overLimit,q,steps),...rollup(steps),
      ...finishFields(q,steps,overLimit),elapsedMs:performance.now()-start };
  } finally {
    ctrl.abort();
    server.close();
    server.closeAllConnections();
    // Only the newly created, random per-task directory can be removed.
    if (path.dirname(home)===path.resolve(os.tmpdir()) && /^luma-dsh-[\w-]{6}$/.test(path.basename(home)))
      fs.rmSync(home,{recursive:true,force:true,maxRetries:3,retryDelay:80});
  }
}
module.exports={detectDSH,runHarness,readEvents,rollup,makeProfile,supported,installTools,toolFrames,
  promptsFor,harnessInput,visibleTools,exchangeStep,finishFields,limitedRecord};
