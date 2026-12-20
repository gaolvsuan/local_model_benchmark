'use strict';

// A release is additive. Earlier files keep their edits between user turns.
// This schedule is shared by the live tool host and the report verifier.
const current=q=>!q.legacyHarness && !q.harnessV3;
const modern=q=>current(q) && !q.harnessV4;
const staged=q=>modern(q) && !q.harnessV5;
const v7=q=>staged(q) && !q.harnessV6;
const v8=q=>v7(q) && !q.harnessV7;
const v9=q=>v8(q) && !q.harnessV8;
const v10=q=>v9(q) && !q.harnessV9;
const v11=q=>v10(q) && !q.harnessV10;
const eventLimit=q=>staged(q)?192:64;
const numbered=q=>!!q.group || (q.category==='harness' && current(q));
function releases(q) {
  if (!q.turns || !current(q)) return;
  const seen=new Set();
  return q.turns.map((turn,i)=>{
    const paths=turn.requiredReads.filter(path=>!seen.has(path));
    for (const path of paths) {
      if (!Object.hasOwn(q.files,path)) throw Error('Missing turn material '+q.id);
      seen.add(path);
    }
    const final=i===q.turns.length-1;
    return {paths,final,edits:(q.edits||[]).filter(e=>e.round===i+1).map(e=>e.path)};
  });
}

// A model step may request several independent tools. Each completed round
// consumes one further step for its reply, including the final round.
function evidenceError(q,h,allowed,limit,importing=false) {
  if (!current(q)) return '';
  if (!Array.isArray(h.events) || h.events.length>eventLimit(q) || !Number.isInteger(h.turns) ||
      h.turns<1 || h.turns>limit) return '工具记录或调用次数无效';
  const schedule=releases(q),rounds=schedule?.length||1;
  const visible=new Map((schedule?[]:Object.keys(q.files)).map(p=>[p,0]));
  let round=0,step=0;
  for (const e of h.events) {
    if (!e || typeof e.tool!=='string' || e.tool.length>64 || typeof e.path!=='string' || typeof e.ok!=='boolean' ||
        !Number.isInteger(e.round) || e.round<1 || !Number.isInteger(e.step) || e.step<1 || e.step>=h.turns)
      return '工具记录内容无效';
    if (e.round!==round) {
      // A reply with no tools (e.g. an incorrect early answer) is still a
      // real model step. Required reads are graded separately.
      const replies=round ? e.round-round : e.round-1;
      if (e.round<=round || e.round>rounds || e.step!==step+replies+1)
        return '对话轮次或回复步骤不完整';
      while (round<e.round) {
        for (const p of schedule?.[round].paths||[]) visible.set(p,0);
        round++;
      }
    } else if (e.step!==step && e.step!==step+1) return '工具调用步骤不连续';
    step=e.step;
    // DSH also records rejected tool names. Keep such attempts importable
    // as zeroes. The grader disallows them even when the model later retries.
    if (!e.ok) continue;
    if (!allowed.includes(e.tool)) return '未授权的工具不能成功执行';
    if (!['read_file','edit_file','write_json'].includes(e.tool) && e.path!=='')
      return '无路径参数的工具携带了路径';
    switch (e.tool) {
      case 'read_file':
        // DSH can execute a write followed by a read in one tool batch. The
        // read is possible, but cannot prove a dependency. Grade it separately.
        if (!visible.has(e.path) || (visible.get(e.path)===step && !staged(q) && !importing))
          return '读取了不存在、尚未生成或未开放的文件';
        break;
      case 'search_files':
        if (typeof e.query!=='string' || !e.query.trim() || e.query.length>256) return '检索参数无效';
        break;
      case 'write_json':
        if (!q.write || e.path!==q.write.path || visible.has(e.path) || round!==rounds ||
            !e.value || typeof e.value!=='object' || JSON.stringify(e.value).length>4096)
          return '写入记录与工作区不符';
        visible.set(e.path,step);
        break;
      case 'edit_file':
        if (!visible.has(e.path) || (schedule && !schedule[round-1].edits.includes(e.path)))
          return '本轮不允许编辑该文件';
        break;
      case 'run_checks':
        if (round!==rounds) return '末轮之前不能验收项目';
        break;
    }
  }
  if (step+(round?rounds-round+1:rounds)!==h.turns) return '工具记录与回复步数不符';
  return '';
}

module.exports={current,modern,staged,v7,v8,v9,v10,v11,eventLimit,numbered,releases,evidenceError};
