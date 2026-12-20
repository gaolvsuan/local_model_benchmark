'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Script}=require('node:vm');
const {DatabaseSync}=require('node:sqlite');
const {stripTypeScriptTypes}=require('node:module');
const {createHash}=require('node:crypto');
const {fingerprint,resolvedIndex,operations,rulesFor,variantsFor}=require('../src/projects.cjs');
const {makeValidator}=require('../src/runtime-checks.cjs');
const tasks=['code','repair','project'].flatMap(group=>require('../datasets/harness-'+group+'.json'));
const validate=makeValidator(tasks);
const byNumber=n=>tasks.find(q=>q.id==='harness-'+n);
function complete(q) {
  const files=new Map(Object.entries(q.files));
  const op=operations(files,rulesFor(q),createHash);
  for(const edit of q.edits) op.edit_file(edit);
  assert.equal(op.run_checks().passed,true,q.id);
  return {files,op};
}
function substitute(q,path,from,to) {
  const {files,op}=complete(q);
  op.edit_file({path,before:from,after:to});
  return {files,check:op.run_checks()};
}

test('v4 blocks split JS operators in the live checker and the runtime catalog',()=>{
  for (const [n,from,to] of [
    [65,'a !== null','a ! == null'],
    [65,'b !== null','b ! == null'],
    [70,'t !== null','t ! == null'],
    [71,'i < config.limit','i ! == config.limit'],
  ]) {
    const q=byNumber(n),path=q.edits[1].path;
    const {files,check}=substitute(q,path,from,to);
    assert.throws(()=>new Script(files.get(path).replace(/^export /,'')),SyntaxError);
    assert.equal(check.passed,false,path);
    const result=validate(q.id,files);
    assert.equal(result.passed,false);
    assert.equal(result.cases,0);
    // The original v3 behavior remains reproducible for archived reports.
    assert.equal(substitute({...q,harnessV3:true},path,from,to).check.passed,true);
    assert.equal(validate(q.id,files,true).passed,true);
  }
});

test('v4 never merges separated multi-character operators, even outside strict tasks',()=>{
  const digest=text=>fingerprint(text,createHash,'a.js');
  for(const op of ['!==','!=','===','>=','<=','=>','??','?.','&&','||','**','++','--','+=','-=','//','/*','*/','<<','>>>','??=','&&=','||=','...']){
    for(let i=1;i<op.length;i++)for(const gap of [' ','\t']){
      assert.notEqual(digest('x'+op+'y'),digest('x'+op.slice(0,i)+gap+op.slice(i)+'y'),op);
    }
  }
});

test('all 12 project configs preserve compact text, key order and final newline',()=>{
  for(const q of tasks.filter(q=>q.group==='project')){
    const path=q.edits[0].path;
    const [s]=variantsFor(q,path);
    assert.ok(s.endsWith('\n'));
    for(const after of [s.slice(0,-1),s.replace(':',': '),s.replace(',',',\t'),s.replace('\n',' \n'),s+'\n']){
      const {files,check}=substitute(q,path,s,after);
      assert.equal(check.passed,false,q.id);
      assert.equal(validate(q.id,files).passed,false);
    }
    for(const after of [s.slice(0,-1),s.replace(':',': ')]){
      const {files,check}=substitute({...q,harnessV3:true},path,s,after);
      assert.equal(check.passed,true,q.id);
      assert.equal(validate(q.id,files,true).passed,true);
    }
  }
});

test('explicit operator and comma spacing rules apply to the full modified file',()=>{
  for(const [n,part,wrong] of [
    [30,'n - 1','n-1'],[33,'max(0, ','max(0,'],[36,'latency ASC, id','latency ASC,id'],
    [52,"'], row['ctx']","'],row['ctx']"],[53,'total + size - 1','total+size-1'],
    [57,'Number(a.ms) - Number','Number(a.ms)-Number'],[58,'seconds * 1000','seconds  * 1000'],
    [60,'w === null','w===null'],[64,'b[1] - a[1]','b[1]-a[1]'],
    [65,'b !== null','b !==  null'],[66,'input.attempt - 1','input.attempt-1'],
    [67,'0, config.k','0,config.k'],[68,'a[2] - b[2]','a[2]-b[2]'],
    [70,'100) - 1','100)-1'],[72,'b[3] / b[2]','b[3]/b[2]'],
  ]){
    const q=byNumber(n);
    const paths=q.edits.map(e=>e.path).filter(path=>variantsFor(q,path)[0].includes(part));
    assert.ok(paths.length,n+' '+part);
    for(const path of paths) assert.equal(substitute(q,path,part,wrong).check.passed,false,n+' '+path);
  }
});

test('V8 parses the submitted module body separately before running the trusted case driver',()=>{
  // A return at module scope fails parsing. If it were only parsed inside the
  // harness array callback it would compile and return the correct value.
  const q=structuredClone(byNumber(49)),edit=q.edits[0];
  q.files[edit.path]='return x.pollMs || 1000;\n';
  edit.before='||';edit.after='??';
  const work=new Map([[edit.path,'return x.pollMs ?? 1000;\n']]);
  const check=makeValidator([q]);
  assert.equal(check(q.id,work,true).passed,true);
  assert.equal(check(q.id,work).passed,false);
  assert.equal(check(q.id,work).cases,0);
});

test('v4 still accepts declared alternatives and non-prescriptive spacing in TS',()=>{
  for(const n of [25,52,61,71]){
    const q=byNumber(n),{files,op}=complete(q);
    const path=q.edits.find(e=>e.alternatives || e.round===5).path;
    const alternative=variantsFor(q,path).find((s,i)=>i>0&&(n<61||s.includes(n===61?'Math.trunc':'i !== config.limit')));
    op.edit_file({path,before:files.get(path),after:alternative});
    assert.equal(op.run_checks().passed,true,q.id);
    if(n!==52)assert.equal(validate(q.id,files).passed,true,q.id);
  }
  const q=byNumber(25);
  const {files,check}=substitute(q,'web/latency.ts','row.ttft_s * 1000','row.ttft_s*1000');
  assert.equal(check.passed,true);
  assert.equal(validate(q.id,files).passed,true);
});

for (const revision of [4,5,8,9,10,11]) test('v'+revision+' single-space mutations on JS, TS, JSON and SQL fixtures',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE events(id,t); CREATE TABLE readings(model,watts); '+
    'CREATE TABLE runs(id,score,latency,device_id,status); CREATE TABLE devices(id); '+
    'CREATE TABLE samples(label,ms TEXT); PRAGMA query_only=ON');
  let files=0,probes=0,accepted=0;
  const bank=revision===11?tasks:tasks.map(q=>({...q,['harnessV'+revision]:true}));
  for (const q of bank) for (const [path,rule] of Object.entries(rulesFor(q))) {
    if (!/\.(js|ts|sql|json)$/.test(path)) continue;
    for (const source of variantsFor(q,path)) {
      files++;
      for (let i=0;i<source.length;i++) {
        probes++;
        const changed=source.slice(0,i)+(source[i]===' '?source.slice(i+1):' '+source.slice(i));
        if (resolvedIndex(changed,path,rule,createHash)<0) continue;
        if (revision!==4 && revision<10) assert.ok(variantsFor(q,path).includes(changed));
        if (revision===9) {
          // The sole permitted single-space toggle is CAST( vs CAST (.
          assert.equal(path,'trace/export.sql');
          assert.equal(i,source.indexOf('CAST')+4);
          assert.equal(source.replace('CAST (','CAST('),changed.replace('CAST (','CAST('));
        }
        accepted++;
        if (path.endsWith('.json')) JSON.parse(changed);
        else if (path.endsWith('.sql')) db.prepare(changed);
        else {
          const js=path.endsWith('.ts')?stripTypeScriptTypes(changed):changed;
          new Script('"use strict";\n'+js.replace(/^export[ \t]+/gm,''),{filename:path});
        }
      }
    }
  }
  assert.ok(files>=61 && probes>=9294 && accepted<probes);
  if (revision===4) assert.ok(accepted>0);
  else assert.equal(accepted,revision>=10?928:revision===9?80:0);
  t.diagnostic(files+' variants, '+probes+' whitespace changes, '+accepted+' permitted and parsed');
});
