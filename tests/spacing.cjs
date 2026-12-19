'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {fingerprint,operations,rulesFor,verifyProject}=require('../src/projects.cjs');
const {simulated}=require('../src/harness-fixtures.cjs');
const tasks=[...require('../datasets/harness-code.json'),...require('../datasets/harness-repair.json')];

// Change only spacing in a completed file. Check both the live virtual tool
// and a replay that falsely claims the original successful final check.
for (const [id,path,from,to] of [
  [26,'archive/export.sql',':hi',': hi'],
  [27,'web/cards.css','max-width','max - width'],
  [51,'web/toolbar.html','<img','< img'],
  [55,'memory/estimate.cpp','std::uint64_t>(count)','std: :uint64_t>(count)'],
  [55,'memory/estimate.cpp','<cstdint>','< cstdint >'],
  [59,'help/index.html','<script','< script'],
  [59,'help/css/main.css','url(','url ('],
]) {
  test('Harness '+id+' rejects a broken token in '+path+' ('+to+')',()=>{
    const q=tasks.find(t=>t.id==='harness-'+id);
    const {harness}=simulated(q);
    const files=new Map(Object.entries(q.files));
    const op=operations(files,rulesFor(q),createHash);
    for (const edit of q.edits) op.edit_file(edit);
    assert.equal(op.run_checks().passed,true);
    assert.equal(verifyProject(q,harness),'');
    op.edit_file({path,before:from,after:to});
    assert.equal(op.run_checks().passed,false);
    const event=harness.events.find(e=>e.tool==='edit_file' && e.path===path);
    event.before=q.files[path];
    event.after=files.get(path);
    assert.ok(verifyProject(q,harness));
  });
}

test('file-specific spacing preserves valid variants and significant whitespace',()=>{
  const digest=(path,text)=>fingerprint(text,createHash,path);
  for (const [path,left,right] of [
    ['report.sql','t < :hi','t<:hi'],
    ['layout.css','max-width: 759px','max-width:759px'],
    ['help.html','<script src="x">','<script src = "x">'],
    ['memory.cpp','#include <cstdint>\n','#include<cstdint>\r\n'],
    ['config.json','{"sample": true, "n": 0}','{"sample":true,"n":0}'],
    ['latency.ts','return n * 1000;','return n*1000;'],
  ]) assert.equal(digest(path,left),digest(path,right),path);
  for (const [path,left,right] of [
    ['report.sql',':lo',':\tlo'],
    ['a.py','    return x','  return x'],
    ['config.json','{"id":"a b"}','{"id":"a  b"}'],
    ['config.json','{"id":1}','{"id":\f1}'],
    ['a.js','a >= b','a > = b'],
    ['help.html','</script>','</ script>'],
    ['styles.css','flex-direction','flex- direction'],
  ]) assert.notEqual(digest(path,left),digest(path,right),path);
});
