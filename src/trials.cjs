'use strict';

// Each attempt receives a fresh DSH profile. Retries keep the original seed.
// Retain the old key on the first pass for old clients and existing SQLite PKs.
const sampling=(trial=1)=>({temperature:0.2,seed:41+trial});
function expand(tasks,repeats) {
  return Array.from({length:repeats},(_,i)=>tasks.map(q=>({
    ...q,baseId:q.id,id:i?q.id+'#'+(i+1):q.id,trial:i+1
  }))).flat();
}
const round=x=>Math.round(x*100)/100;
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
function distribution(values) {
  const avg=mean(values);
  return {mean:round(avg),min:round(Math.min(...values)),max:round(Math.max(...values)),
    sd:round(Math.sqrt(mean(values.map(value=>(value-avg)**2))))};
}
function requestFailure(a) {
  if (a.inputTruncated || /上下文|窗口|context length/i.test(a.error)) return '上下文不足';
  if (a.status==='timeout') return '请求超时';
  if (/工具记录超过/.test(a.error)) return '工具记录超限';
  if (/工具调用格式/.test(a.error)) return '工具调用异常';
  if (/正文|输出/.test(a.error)) return '输出异常';
  return '引擎或接口异常';
}
function summarizeTrials(row,answers,job) {
  const h=row.metrics.harness;
  row.practicalScore=null;
  h.failures={};
  for (const a of answers) {
    const issue=a.status==='ok'?a.failure:requestFailure(a);
    if (issue) h.failures[issue]=(h.failures[issue]||0)+1;
  }
  if (answers.length!==row.total || answers.some(a=>a.status!=='ok' ||
      !Number.isFinite(a.score) || !Number.isFinite(a.practicalScore))) return;
  const trials=Array.from({length:job.repeats},()=>[]);
  for (const a of answers) trials[a.trial-1].push(a);
  if (trials.some(list=>list.length!==row.total/job.repeats)) return;
  const strict=trials.map(list=>mean(list.map(a=>a.score)));
  const practical=trials.map(list=>mean(list.map(a=>a.practicalScore)));
  h.stats={strict:distribution(strict),practical:distribution(practical),
    runs:strict.map((s,i)=>({trial:i+1,strict:round(s),practical:round(practical[i])}))};
  row.practicalScore=h.stats.practical.mean;
}
module.exports={sampling,expand,summarizeTrials,requestFailure};
