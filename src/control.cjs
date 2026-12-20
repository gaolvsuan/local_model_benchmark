'use strict';
const {evidenceError,v9}=require('./evidence.cjs');
const {toolNames,budget}=require('./projects.cjs');
const {cutoffError}=require('./stages.cjs');

const cases=[...require('./control-classic.cjs'),...require('./control-advanced.cjs')];
const phases=['建模与推导','设计与分析','数值仿真'];
const weights=[25,25,40];
const tolerance=1e-4;
const round=n=>Math.round(n*100)/100;
const solutions=new Map();
if (cases.length!==12) throw Error('控制加赛应有 12 题');

// Only prompts and input material enter the public bank and DSH workspace.
// The reference trajectories are calculated by the authored solvers in Node.
const questions=cases.map(({topic,rounds},i)=>{
  const id='control-'+String(i+1).padStart(2,'0');
  if (!topic || rounds.length!==3) throw Error('控制加赛题目不完整 '+id);
  const files={};
  const turns=rounds.map(({file,material,task,expected},j)=>{
    if (!/^[A-Za-z0-9_./-]+\.json$/.test(file) || Object.hasOwn(files,file) || !material || !task)
      throw Error('控制材料无效 '+id);
    const valid=v=>typeof v==='boolean'||Number.isFinite(v);
    if (Object.keys(expected).length<2 || !Object.values(expected).every(v=>valid(v)||
        (Array.isArray(v) && v.length>0 && v.every(Number.isFinite))) ||
        (j===2 && !Object.values(expected).some(v=>Array.isArray(v)&&v.length>=3)))
      throw Error('控制加赛输出类型或轨迹无效 '+id);
    files[file]=JSON.stringify(material,null,2)+'\n';
    const prompt='控制加赛 · '+topic+' · 第 '+(j+1)+' 轮 / '+phases[j]+'。先用 read_file 读取 '+file+'。'+
      (j?'沿用先前轮次的系统与约定，除非新材料明确更改。':'')+task+
      '\n仅提交字段 '+Object.keys(expected).join('、')+'。按题意使用 JSON 数值、布尔值或数组，单位不要写入数值。中间计算不舍入，最终每个数的绝对误差不超过 0.0001。';
    return {prompt,requiredReads:[file]};
  });
  solutions.set(id,rounds.map(r=>r.expected));
  return {id,category:'harness',group:'control',type:'control',topic,files,turns,prompt:turns[0].prompt};
});

function equalNumber(value,target) {
  return Number.isFinite(value) && Math.abs(value-target)<=tolerance+
    Math.min(1e-10,Number.EPSILON*Math.max(1,Math.abs(target))*2);
}
function markReply(text,expected,repeatedKey,plot,requireFlat) {
  const miss=note=>({fraction:0,strict:false,note,invalid:true});
  if (typeof text!=='string') return miss('缺少回复');
  const fence=/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```$/i.exec(text.trim());
  const raw=fence?fence[1]:text.trim();
  let obj;
  try {
    obj=JSON.parse(raw);
    if (!obj || Array.isArray(obj) || typeof obj!=='object') return miss('应提交 JSON 对象');
    if (repeatedKey(raw)) return miss('重复键');
  } catch { return miss('JSON 格式错误'); }
  if (Object.keys(obj).some(k=>!Object.hasOwn(expected,k))) return miss('存在额外字段');
  const keys=Object.keys(expected),errors=[];
  let total=0,trace;
  for (const key of keys) {
    const ref=expected[key],value=obj[key];
    if (!Object.hasOwn(obj,key)) {errors.push(key+' 缺失');continue;}
    if (!Array.isArray(ref)) {
      const match=typeof ref==='boolean'?value===ref:equalNumber(value,ref);
      if (match) total++;
      else errors.push(key);
      continue;
    }
    if (!Array.isArray(value) || value.length!==ref.length || (requireFlat && value.some(Array.isArray))) {
      errors.push(key+' 维数');
      continue;
    }
    const matches=ref.map((v,i)=>equalNumber(value[i],v));
    const bad=matches.flatMap((ok,i)=>ok?[]:[i+1]);
    total+=matches.filter(Boolean).length/ref.length;
    if (bad.length) errors.push(key+' 第 '+bad.join('、')+' 项');
    if (plot && !trace && ref.length>=3)
      trace={field:key,values:value.map(v=>Number.isFinite(v)?v:null),matches};
  }
  if (fence) errors.push('多余代码围栏');
  return {fraction:total/keys.length,strict:!errors.length,note:errors.join('，'),trace,invalid:!!fence};
}

function assessControl(q,a,repeatedKey) {
  const h=a.harness;
  const stages=['取证与顺序',...phases].map((label,i)=>({label,max:[10,...weights][i],score:0}));
  const result=(failure,note)=>({score:failure?0:100,practicalScore:round(stages.reduce((n,s)=>n+s.score,0)),
    stages,failure,scoreNote:note});
  if (!h) return result('轨迹异常','缺少工具轨迹');
  const cut=['length','max_tokens'].includes(a.finishReason);
  const allowed=toolNames(q);
  const issue=cut?cutoffError(q,a):evidenceError(q,h,allowed,budget(q));
  if (issue) return result('轨迹异常',issue);
  if (!cut && (h.responses?.length!==3 || h.responses[2]!==a.output))
    return result('交卷不一致','末轮答复与交卷不相符');
  const expected=solutions.get(q.baseId||q.id);
  const details=[];
  let failure=cut?(a.limitReason==='calls'?'调用上限':'输出上限'):'';
  if (cut) details.push(failure);
  const forbidden=h.events.some(e=>!allowed.includes(e.tool));
  if (forbidden) {failure||='工具权限';details.push('调用未开放的工具');}
  const ambiguous=v9(q) && h.events.some(e=>e.ambiguous);
  if (ambiguous) {failure||='工具参数';details.push('工具参数含重复键或数值精度丢失');}
  let readCount=0;
  for (const [i,t] of q.turns.entries()) {
    if (cut && i>h.responses.length) break;
    const read=h.events.some(e=>e.ok && e.round===i+1 && e.tool==='read_file' && e.path===t.requiredReads[0]);
    if (!read) {
      if (!cut || i<h.responses.length) {
        failure||='缺少材料';
        details.push('第 '+(i+1)+' 轮未读材料');
      }
      continue;
    }
    readCount++;
    if (i>=h.responses.length) break;
    const mark=markReply(h.responses[i],expected[i],repeatedKey,i===2,v9(q));
    stages[i+1].score=round(stages[i+1].max*mark.fraction);
    if (mark.trace) a.controlTrace=mark.trace;
    if (!mark.strict) {
      failure||=mark.invalid?'输出格式':phases[i];
      details.push('第 '+(i+1)+' 轮核对 '+mark.note);
    }
  }
  stages[0].score=forbidden||ambiguous?0:round(10*readCount/3);
  return result(failure,details.join('。'));
}
module.exports={questions,assessControl};
