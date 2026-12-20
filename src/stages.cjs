'use strict';

const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {budget,toolNames,sequenceError,rulesFor,operations,verifyProject,variantsFor}=require('./projects.cjs');
const {evidenceError,v7,v8,v9,v10}=require('./evidence.cjs');
const {exactJSON}=require('./structured.cjs');

// Only one complete fenced JSON document is a recoverable formatting error.
// Do not extract snippets from prose or parse/re-serialize before grade(),
// which checks duplicate keys and JSON types on the original text.
function unwrap(text) {
  const match=/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```$/i.exec(text.trim());
  return match ? match[1] : text;
}

function plan(q) {
  const stages=[];
  function add(label,max) {
    const stage={label,max,score:0};
    stages.push(stage);
    return stage;
  }
  const process=add('取证与顺序',20);
  const delivery=q.write && add('文件交付',20);
  const size=q.group==='project'?20:30;
  const patch=q.edits && add('文件修改',size);
  const check=q.edits && add('复检与验收',size);
  const points=100-stages.reduce((n,s)=>n+s.max,0);
  const rounds=q.turns?.length || 1;
  const replies=Array.from({length:rounds},(_,i)=>add(rounds===1?'最终回复':'第 '+(i+1)+' 轮回复',
    Math.round(points*(i+1)/rounds)-Math.round(points*i/rounds)));
  return {stages,process,delivery,patch,check,replies};
}

// Count finished replies separately from steps that requested tools. A run
// stopped at the budget can have a prefix of the rounds and no final answer.
// Check that prefix against the same release schedule as a full transcript.
// The missing replies are accounted for in the step bound only, never graded.
function validTrace(q,h,allowed,cut) {
  if (!Array.isArray(h?.events) || !Number.isInteger(h.turns) || h.turns<1 || h.turns>budget(q)) return false;
  const rounds=q.turns?.length || 1;
  if (q.turns && (!Array.isArray(h.responses) || !h.responses.every(r=>typeof r==='string'))) return false;
  const tools=new Set(h.events.map(e=>e?.step)).size;
  const answered=q.turns?h.responses.length:h.turns-tools;
  const missing=rounds-answered;
  if (answered<0 || missing<0 || (!cut && missing) || tools+answered!==h.turns ||
      h.events.some(e=>!e || e.step>h.turns || e.round>answered+1)) return false;
  return !evidenceError(q,{...h,turns:h.turns+missing},allowed,budget(q)+missing);
}

// Only completed tool batches and replies are evidence. A token cutoff uses
// one additional model call. A rejected attempt to exceed the call budget
// does not. Neither can have a final answer or any later round.
function prefixError(q,a) {
  const h=a.harness,limit=budget(q),rounds=q.turns?.length||1;
  if (!['length','max_tokens'].includes(a.finishReason) || a.output!=='' ||
      !Array.isArray(h?.events) || !Number.isInteger(h.turns) || h.turns<1 || h.turns>limit)
    return '截断记录缺少有效调用次数或包含最终答复';
  const responses=q.turns?h.responses:(h.responses??[]);
  if (!Array.isArray(responses) || responses.length>=rounds ||
      responses.some(r=>typeof r!=='string' || r.length>32768)) return '截断前的回复轮次无效';
  const output=a.limitReason==='output';
  if (output) {
    if (a.limitStep!==h.turns || a.limitRound!==responses.length+1)
      return '输出上限与最后调用的步骤或轮次不一致';
  } else if (a.limitReason!=='calls' || h.turns!==limit || a.limitStep!=null || a.limitRound!=null) {
    return '调用上限必须用满整题预算且不得伪造输出截断位置';
  }
  const completed=h.turns-Number(output);
  if (h.events.some(e=>!e || e.step>completed || e.round>responses.length+1) ||
      new Set(h.events.map(e=>e.step)).size+responses.length!==completed)
    return '截断前的工具步骤和已完成答复与调用次数不符';
  // Supply only the missing turn count to the normal file-release and
  // step validator. Keep the actual, unpadded transcript for scoring.
  const missing=rounds-responses.length;
  return evidenceError(q,{...h,turns:completed+missing},toolNames(q),limit+missing);
}
function operationsError(q,h) {
  if (!v7(q) || !q.edits) return '';
  return changes(q,h.events,[]) ? '' : '编辑或复检记录与文件不一致';
}
function cutoffError(q,a) {
  if (!v7(q)) return '';
  return prefixError(q,a) || operationsError(q,a.harness);
}

// Judge the order of work from the tool trace alone. In particular an
// incorrect, missing or fenced reply can never restore lost process points.
function processError(q,h,readSteps) {
  const invalid=sequenceError(q,h);
  if (invalid || !v7(q)) return invalid;
  const lastRead=Math.max(...readSteps);
  let writes=0;
  const attempts=new Map();
  for (const e of h.events) {
    if (e.tool==='write_json' && (++writes>1 || (e.ok && (!v9(q) || Number.isFinite(lastRead)) &&
        e.step<=lastRead))) return '写入顺序错误';
    if (e.tool!=='edit_file') continue;
    if (q.group==='project') {
      const count=(attempts.get(e.round)||0)+1;
      attempts.set(e.round,count);
      if (count>q.edits.filter(edit=>edit.round===e.round).length) return '未按轮次限制编辑';
    }
    if (e.ok && e.step<=(q.turns?readSteps[e.round-1]:lastRead)) return '编辑前未读完材料';
  }
  return '';
}

// Compute patch credit from the actual edited files, including partial work
// on a multi-file change. A forged edit or diagnostic invalidates the trace.
function changes(q,events,readSteps,validate) {
  const files=new Map(Object.entries(q.files)),rules=rulesFor(q);
  const op=operations(files,rules,createHash);
  const edited=new Set();
  const counts=new Map();
  if (v7(q)) for (const e of events) counts.set(e.step,(counts.get(e.step)||0)+1);
  let last=0,checked=0;
  for (const e of events) {
    if (!e.ok) continue;
    if (e.tool==='edit_file') {
      try { op.edit_file(e); } catch { return null; }
      if (readSteps[e.round-1]<e.step) edited.add(e.path);
      last=e.step;
    }
    if (e.tool==='run_checks') {
      const result=op.run_checks();
      if (e.passed!==result.passed || !isDeepStrictEqual(e.failures,result.failures)) return null;
      if (result.passed && (!v7(q) || counts.get(e.step)===1)) checked=e.step;
    }
  }
  const paths=Object.keys(rules);
  const correct=paths.filter(p=>edited.has(p) &&
    operations(files,{[p]:rules[p]},createHash).run_checks().passed);
  const complete=correct.length===paths.length && checked>last;
  const runtime=complete ? validate?.(files) : undefined;
  if (v8(q) && q.group==='project' && validate) {
    // Static rules include plausible but incorrect implementations. Attribute
    // the code point independently, even without a config or a final check.
    const js=correct.findIndex(p=>p.endsWith('.js'));
    if (js>=0) {
      const isolated=new Map(files);
      for (const p of paths) if (p.endsWith('.json')) isolated.set(p,variantsFor(q,p)[0]);
      if (!(runtime||validate(isolated))?.passed) correct.splice(js,1);
    }
  }
  return {fraction:correct.length/paths.length,passed:complete && (!runtime || runtime.passed),runtime};
}

// Called from v6 onward, after the original binary task grade was recomputed.
// The two scores are separate. Partial credit never changes the strict pass.
function assess(q,a,grade,validate) {
  const {stages,process,delivery,patch,check,replies}=plan(q);
  const result=failure=>({practicalScore:stages.reduce((sum,s)=>sum+s.score,0),stages,failure});
  const h=a.harness,allowed=toolNames(q),cut=['length','max_tokens'].includes(a.finishReason);
  if (cut && v7(q) && prefixError(q,a)) return result('轨迹异常');
  if (a.score===100) {
    for (const s of stages) s.score=s.max;
    return result('');
  }
  let failure=cut?(a.limitReason==='calls'?'调用上限':'输出上限'):'';
  if (!(cut && v7(q)) && !validTrace(q,h,allowed,cut)) return result(failure || '轨迹异常');
  if (q.turns && h.responses.length===replies.length && h.responses.at(-1)!==a.output)
    return result('交卷不一致');
  const events=h.events;
  if (!v8(q) && events.some(e=>!allowed.includes(e.tool))) return result(failure || '工具权限');
  const readSteps=(q.turns || [q]).map((turn,i)=>Math.max(0,...turn.requiredReads.map(p=>
    events.find(e=>e.ok && e.tool==='read_file' && e.path===p && e.round===i+1)?.step ?? Infinity)));
  const work=q.edits && changes(q,events,readSteps,validate);
  if (q.edits && !work) return result('轨迹异常');
  const order=processError(q,h,readSteps);
  if (order) failure ||= /权限|未授权|未开放|不允许/.test(order)?'工具权限':order.includes('工具参数')?'工具参数':'工具顺序';
  else if (!readSteps.every(Number.isFinite)) failure ||= '缺少材料';
  else process.score=process.max;
  if (delivery) {
    const writes=events.filter(e=>e.tool==='write_json');
    const e=writes[0];
    if (writes.length===1 && e.ok && !(v8(q) && e.ambiguous) && e.step>Math.max(...readSteps) && isDeepStrictEqual(e.value,q.write.value))
      delivery.score=delivery.max;
    else failure ||= '文件交付';
  }
  if (work) {
    patch.score=Math.round(patch.max*work.fraction);
    if (work.runtime) h.runtime=work.runtime;
    if (work.passed) check.score=check.max;
    else if (v10(q) && work.runtime?.passed===false) failure ||= '运行验收';
    else failure ||= work.fraction<1?'代码修改':work.runtime?'运行验收':'缺少复检';
  }
  let formatted=false;
  for (const [i,stage] of replies.entries()) {
    if (!Number.isFinite(readSteps[i]) || (cut && i===replies.length-1)) continue;
    const text=q.turns?h.responses[i]:a.output;
    if (typeof text!=='string') continue;
    const body=unwrap(text);
    const task=q.turns?{type:'json',answer:q.turns[i].answer}:q;
    const final=i===replies.length-1;
    if (grade(task,body)===100 && (!q.turns || !final || grade(q,body)===100)) {
      stage.score=stage.max;
      formatted ||= body!==text;
    } else {
      try {
        const value=v9(q)?exactJSON(body):JSON.parse(body);
        failure ||= v9(q) && (!value || typeof value!=='object' || Array.isArray(value))?'输出格式':'回复内容';
      }
      catch { failure ||= '输出格式'; }
    }
  }
  // Preserve the v6 fallback for archived jobs only. V7 checks tool order
  // before scoring replies and never changes process credit afterwards.
  if (!v7(q) && !failure && (!formatted || (q.group && verifyProject(q,h,(task,s)=>grade(task,unwrap(s)))))) {
    process.score=0;
    failure='工具流程';
  }
  return result(failure || '输出格式');
}

module.exports={assess,cutoffError,operationsError};
