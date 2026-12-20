'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {isDeepStrictEqual}=require('node:util');
const {bank,options,select,version}=require('../src/suite.cjs');
const {Runner}=require('../src/runner.cjs');
const {create,importedReport}=require('../src/reports.cjs');
const {describe}=require('../src/drivers.cjs');
const {supported,promptsFor,toolFrames}=require('../src/dsh.cjs');
const v4='harness-4-39e4a1913f';
const cfg=options({mode:'harness',profile:'4070-laptop',repeats:1});
const previous=options({...cfg,suiteVersion:v4},true);
const read=(q,prefix)=>JSON.parse(Object.entries(q.files).find(([p])=>p.startsWith(prefix+'/'))[1]);

// Two independent calculations on the public input, with the same approved
// configuration. Neither path uses the answer key or executes project files.
function distinguish(q,bug){
  const x=read(q,'test'),base=read(q,'tickets'),ops=read(q,'ops');
  switch(q.id){
    case 'harness-61':{
      const free=ops.total-base.display-ops.fixed;
      return Math.min(base.layers,(bug?Math.ceil:Math.floor)(free/x.perLayer));
    }
    case 'harness-62':{
      const rows=x.runs.slice(ops.warmup).filter(r=>bug?r.n>ops.minTokens:r.n>=ops.minTokens);
      const sum=k=>rows.reduce((s,r)=>s+r[k],0);
      return sum('n')*1000/sum('ms');
    }
    case 'harness-63':{
      const cap=x.mode==='chat'?base.modeLimit:ops.modeLimit;
      const memory=(bug?Math.max:Math.min)(x.ramLimit,x.vramLimit);
      return x.target<=Math.min(cap,x.modelLimit,memory);
    }
    case 'harness-64':
      return x.jobs.filter(([id,p])=>!base.frozen.includes(id) && p>=ops.floor)
        .sort((a,b)=>(bug?1:-1)*(a[1]-b[1])).slice(0,ops.limit).map(r=>r[0]);
    case 'harness-65':{
      let joules=0;
      for(let i=1;i<x.points.length;i++){
        const [s,a]=x.points[i-1],[t,b]=x.points[i];
        if((bug?a&&b:a!==null&&b!==null)&&t-s<=ops.maxGap) joules+=(t-s)*(a+b)/2;
      }
      return joules;
    }
    case 'harness-66':{
      const enabled=new Set([...base.status,...ops.add]);
      enabled.delete(504);
      if(!enabled.has(x.status)||x.attempt>ops.tries)return null;
      return Math.min(base.cap,ops.base*2**(x.attempt-(bug?0:1)));
    }
    case 'harness-67':{
      const groups=new Set([...base.groups,...ops.add]);
      const ids=x.rows.filter(r=>groups.has(r[1])&&r[2]>=ops.min).map(r=>r[0]);
      return [...new Set(bug?ids.slice(0,ops.k):ids)].slice(0,ops.k);
    }
    case 'harness-68':{
      const chosen=[];
      let free=x.free;
      for(const [id,size] of x.rows.filter(r=>!base.pin.includes(r[0])).sort((a,b)=>(bug?-1:1)*(a[2]-b[2]))){
        if(free>=ops.need)break;
        chosen.push(id);free+=size;
      }
      return chosen;
    }
    case 'harness-69':{
      let free=ops.window-ops.reply-ops.tools-x.system,count=0;
      for(const size of x.turns.reverse()){
        if(bug?size>=free:size>free)break;
        free-=size;count++;
      }
      return count;
    }
    case 'harness-70':{
      const times=x.times.filter(t=>t!==null).sort((a,b)=>a-b);
      return times.length<ops.min?null:times[Math.ceil(times.length*ops.percent/100)-(bug?0:1)];
    }
    case 'harness-71':{
      const events=new Map(x.events);
      let last=base.cursor,total=base.total;
      for(let i=0;i<ops.limit+(bug?1:0)&&events.has(last+1);i++)total+=events.get(++last);
      return [last,total];
    }
    case 'harness-72':
      return x.models.filter(r=>r[1]>=ops.minScore&&r[2]<=ops.maxW)
        .sort((a,b)=>b[1]-a[1]||(bug?1:-1)*(a[3]/a[2]-b[3]/b[2]))[0]?.[0];
    default: throw Error(q.id);
  }
}
test('all twelve v5 final examples expose the original defect with no hidden data',()=>{
  const gaps=tasks=>tasks.filter(q=>q.group==='project'&&isDeepStrictEqual(distinguish(q,true),distinguish(q,false))).map(q=>q.id);
  assert.deepEqual(gaps(select(previous)),[61,63,66,71,72].map(n=>'harness-'+n));
  assert.deepEqual(gaps(select(cfg)),[]);
});

test('the v5 preview shows actual DSH prompts while v3/v4 show archived inputs',async()=>{
  const runner=new Runner({},{}),view=await runner.request('GET','bank');
  const old=await runner.request('GET','bank/harness-legacy');
  assert.equal(old.harness.length,72);
  for(const [i,q] of bank.harness.entries()){
    const item=view.harness[i],messages=promptsFor(q);
    assert.deepEqual((item.turns||[item]).map(t=>t.prompt),messages);
    assert.equal(item.prompt,messages[0]);
    if(i>=60) assert.deepEqual(read(old.harness[i],'test'),read(select(previous)[i],'test'));
  }
  const archived=select(previous);
  assert.match(archived[65].turns[1].prompt,/尚未重启/);
  assert.match(view.harness[65].turns[1].prompt,/拟上线/);
  assert(!toolFrames(archived[0])[0].tools);
  assert(!toolFrames(bank.harness[0])[0].tools.includes('write_json'));
  assert.equal(options(previous).suiteVersion,cfg.suiteVersion);
  assert.match(cfg.suiteVersion,/^harness-10-/);
  assert.equal(archived.filter(q=>q.harnessV4).length,72);
});

test('in-memory v4 reports stay v4, including incomplete attempts and failures',()=>{
  const m=describe({name:'v4-synthetic',engine:'mock'});
  const job=create(previous,{gpu:'RTX 4070 Laptop GPU',hardware:{}},[m]);
  Object.assign(job,{version,status:'incomplete',dshVersion:supported});
  const answers=[{model:m.id,question:'harness-66',output:'',status:'error',error:'offline test'},
    {model:m.id,question:'harness-01',output:'{}',status:'ok',harness:{turns:1,events:[]}}];
  const first=importedReport({job,answers}),second=importedReport(first);
  assert.equal(second.job.suiteVersion,v4);
  assert.equal(second.job.status,'incomplete');
  assert.equal(second.answers[1].score,0);
  assert.equal(second.answers[0].status,'error');
});
