'use strict';
// Reference traces for the read-only demo and explicit offline checks only.
// The real DSH driver never imports or forwards this answer plan.
const {createHash}=require('node:crypto');
const {operations,rulesFor}=require('./projects.cjs');
const {numbered}=require('./evidence.cjs');

function reference(q) {
  const plan=[];
  const call=(tool,args={},round=1)=>plan.push({tool,args,round,step:plan.length+1});
  if (!q.group || q.searches) call('list_files');
  if (q.group==='repair') call('run_checks');
  for (const query of q.searches||[]) call('search_files',{query});
  const turns=q.turns||[q];
  for (const [i,t] of turns.entries()) {
    const round=i+1;
    for (const path of t.requiredReads) call('read_file',{path},round);
    for (const {path,before,after,round:when} of q.edits||[]) {
      if (round===(when??turns.length)) call('edit_file',{path,before,after},round);
    }
    if (round===turns.length) {
      if (q.edits) call('run_checks',{},round);
      if (q.write) call('write_json',q.write,round);
    }
    plan.push({round,step:plan.length+1,response:JSON.stringify(t.answer)});
  }
  return plan;
}

function simulated(q,wrong=false,seed=0) {
  const plan=reference(q);
  const op=operations(new Map(Object.entries(q.files)),rulesFor(q),createHash);
  const events=[],responses=[];
  for (const {round,step,tool,args,response} of plan) {
    if (response!==undefined) {
      responses.push(wrong && (q.turns ? round===2 : !q.edits && !q.searches) ? '{}' : response);
      continue;
    }
    const event={tool,path:'',...args,ok:true,...(numbered(q) && {round,step})};
    if (wrong && q.searches && tool==='search_files') event.query='unused.flag';
    if (tool==='edit_file') {
      if (wrong && step===plan.length-2) event.after='null';
      op.edit_file(event);
    }
    if (tool==='run_checks') Object.assign(event,op.run_checks());
    events.push(event);
  }
  if (!q.group && seed%4===1) events.splice(1,0,{tool:'read_file',path:'notes.txt',ok:false});
  if (!q.group && numbered(q)) events.forEach((e,i)=>Object.assign(e,{round:1,step:i+1}));
  const turns=events.length+responses.length;
  return {output:responses.at(-1),trial:q.trial||1,seed:41+(q.trial||1),finishReason:'stop',
    harness:{events,turns,...(q.turns && {responses})}};
}
module.exports={reference,simulated};
