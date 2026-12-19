'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {isDeepStrictEqual}=require('node:util');
const bank=require('../datasets/harness-project.json');
const hidden=require('../src/project-cases.cjs');
const {budget,verifyProject}=require('../src/projects.cjs');
const {makeValidator}=require('../src/runtime-checks.cjs');
const {reference,simulated}=require('../src/harness-fixtures.cjs');

test('五轮项目中的证据、检索和补丁各自对应本轮交付',()=>{
  assert.equal(bank.length,12);
  assert.equal(new Set(bank.map(q=>q.topic)).size,12);
  assert.deepEqual(Object.keys(hidden),bank.map(q=>q.id));
  for(const [i,q] of bank.entries()){
    assert.equal(q.id,'harness-'+(61+i));
    assert.equal(q.group,'project');
    assert.equal(q.turns.length,5);
    assert.equal(q.prompt,q.turns[0].prompt);
    assert.deepEqual(q.answer,q.turns.at(-1).answer);
    assert.deepEqual(q.turns.flatMap(t=>t.requiredReads),q.requiredReads);
    assert.deepEqual(Object.keys(q.files),q.requiredReads);
    assert.equal(q.searches.length,1);
    assert.match(q.prompt,/list_files.*search_files.*read_file/);
    assert.ok(q.prompt.includes('「'+q.searches[0]+'」'));
    assert.deepEqual(q.requiredReads.filter(p=>q.files[p].includes(q.searches[0])),q.turns[0].requiredReads);
    for(const [i,t] of q.turns.entries()){
      assert.ok(t.requiredReads.length);
      for(const p of t.requiredReads) assert.ok(t.prompt.includes(p));
      for(const key of Object.keys(t.answer)) assert.ok(t.prompt.includes(key),q.id+' '+key);
      assert.match(t.prompt,/最终只输出 JSON 对象/);
      assert.match(t.prompt,[2,4].includes(i)?/edit_file/:/只读/);
    }
    assert.deepEqual(q.edits.map(e=>e.round),[3,5]);
    for(const e of q.edits){
      assert.ok(q.turns[e.round-1].requiredReads.includes(e.path));
      assert.equal(q.files[e.path].split(e.before).length,2);
      assert.notEqual(e.after,e.before);
    }
    assert.equal(reference(q).length,16);
    assert.ok(reference(q).length<=budget(q));
  }
});

test('第三轮不能跳过配置审核，第五轮不能先改再读，跨轮重放也不能补交',()=>{
  const grade=(q,s)=>isDeepStrictEqual(q.answer,JSON.parse(s));
  for(const q of bank){
    const run=fn=>{
      const {harness}=simulated(q);
      fn(harness.events,harness);
      return verifyProject(q,harness,grade);
    };
    assert.equal(run(()=>{}),'');
    for(let i=0;i<5;i++){
      assert.ok(run((e,h)=>{h.responses[i]='{}'}));
      assert.ok(run(e=>{e.splice(e.findIndex(v=>v.round===i+1&&v.tool==='read_file'),1)}));
    }
    for(const n of [3,5]){
      assert.ok(run(e=>{e.find(v=>v.round===n&&v.tool==='edit_file').round=4}));
      assert.ok(run(e=>{
        const edit=e.find(v=>v.round===n&&v.tool==='edit_file');
        edit.step=e.filter(v=>v.round===n&&v.tool==='read_file').at(-1).step;
      }));
    }
    assert.ok(run(e=>e.pop()));
  }
});

test('独立隐藏输入能分别查出旧配置和旧算法，静态结果不能代替编译与执行',()=>{
  for(const q of bank){
    const cases=hidden[q.id];
    assert.ok(cases.length>=4);
    assert.equal(new Set(cases.map(c=>JSON.stringify(c.input))).size,cases.length);
    for(const c of cases) assert.ok(!Object.values(q.files).some(text=>text.includes(JSON.stringify(c.input))));
    for(const mask of [0,1,2,3]){
      // Use only immutable files shipped in the local question bank. Mark the
      // obsolete forms as approved here to exercise the runtime stage alone.
      const record=structuredClone(q);
      const files=new Map(Object.entries(record.files));
      record.edits.forEach((e,i)=>{
        if(mask&(1<<i)) e.after=e.before;
        files.set(e.path,files.get(e.path).replace(e.before,()=>e.after));
      });
      const result=makeValidator([record])(q.id,files);
      assert.deepEqual(result.engines,['V8']);
      if (!mask) assert.equal(result.cases,cases.length);
      assert.equal(result.passed,mask===0,q.id+' mask '+mask);
    }
  }
});

// Independently derive each answer from the public project data, without
// trusting the reference patches or running source supplied by a completion.
function check(n,compute){
  const q=bank[n-61];
  const [ticket,change,config,incident,sample]=q.requiredReads.filter(p=>p.endsWith('.json')).map(p=>JSON.parse(q.files[p]));
  const [approved,...answers]=compute(ticket,change,config,incident,sample);
  assert.equal(JSON.stringify(approved),q.edits[0].after,q.id+' configuration');
  assert.deepEqual(answers,q.turns.map(t=>t.answer),q.id);
}

test('61–64 验算显存、解码、窗口、队列的变更与回退',()=>{
  check(61,(a,b,c,d,e)=>{
    const approved={...c,device:b.device,total:b.total,fixed:b.fixed};
    function calc(cfg,per,cap=a.layers){
      const free=cfg.total-cfg.display-cfg.fixed,loaded=Math.min(cap,Math.trunc(free/per));
      return {loaded,left:free-loaded*per};
    }
    const diag=calc(approved,d.perLayer);
    return [approved,calc(a,a.perLayer),calc(b,b.perLayer,b.pilotCap),calc(approved,b.perLayer),
      {expected:diag.loaded,over:(d.observed-diag.loaded)*d.perLayer-diag.left},calc(approved,e.perLayer)];
  });
  check(62,(a,b,c,d,e)=>{
    const approved={...c,warmup:b.warmup,minTokens:b.minTokens,ignore:[]};
    function calc(rows){
      let tokens=0,ms=0;
      for(const r of rows){tokens+=r.n;ms+=r.ms}
      return {tokens,tps:tokens*1000/ms};
    }
    const keep=rows=>rows.filter((r,i)=>i>=b.warmup&&r.n>=b.minTokens);
    const revised=keep(a.runs.map(r=>r.id===b.correct.id?{...r,...b.correct}:r));
    const ids=rows=>rows.map(r=>r.id),summary=rows=>({ids:ids(rows),tps:calc(rows).tps});
    const {tps}=calc(keep(d.runs));
    return [approved,calc(a.runs),summary(revised.filter(r=>!b.ignore.includes(r.id))),
      {ids:ids(revised),tokens:calc(revised).tokens},{tps,excess:d.observed-tps},summary(keep(e.runs))];
  });
  check(63,(a,b,c,d,e)=>{
    const approved={...c,modeLimit:b.modeLimit,audit:b.audit};
    const levels=cfg=>a.levels.filter(x=>x<=Math.min(cfg.modeLimit,a.modelLimit,cfg.ramLimit,cfg.vramLimit));
    const initial=levels(a),later=levels(b).filter(x=>!b.block.includes(x));
    const limits=x=>[x.mode==='chat'?'chatLimit':'modeLimit','modelLimit','ramLimit','vramLimit']
      .filter(k=>({...approved,...x})[k]<x.target).sort();
    return [approved,{allowed:initial,top:initial.at(-1)},{allowed:later,added:later.filter(x=>!initial.includes(x))},
      {count:levels(b).length,chatLimit:c.chatLimit},{allow:!limits(d).length,gap:d.target-Math.min(d.ramLimit,d.vramLimit)},
      {allow:!limits(e).length,limits:limits(e)}];
  });
  check(64,(a,b,c,d,e)=>{
    const approved={...c,floor:b.floor,limit:b.limit};
    function pick(rows,cfg=approved){
      const top=rows.filter(([id,p])=>p>=cfg.floor&&!cfg.frozen.includes(id)).sort((x,y)=>y[1]-x[1]).slice(0,cfg.limit);
      return {queue:top.map(r=>r[0]),total:top.reduce((s,r)=>s+r[1],0)};
    }
    const jobs=a.jobs.map(([id,p])=>[id,p+(b.boost[id]||0)]),{queue}=pick(d.jobs);
    return [approved,{queue:pick(a.jobs,c).queue},pick(jobs,{...approved,frozen:a.frozen.concat(b.freeze)}),
      pick(jobs),{queue,missed:queue.filter(id=>!d.observed.includes(id))},pick(e.jobs)];
  });
});

test('65–68 验算功耗、重试、检索、清理的变更与回退',()=>{
  check(65,(a,b,c,d,e)=>{
    const approved={...c,maxGap:b.maxGap,trace:b.trace};
    function integrate(points,gap=b.maxGap){
      let segments=0,joules=0;
      points.slice(1).forEach(([t,w],i)=>{
        const [prev,p]=points[i],dt=t-prev;
        if (p===null||w===null||dt>gap) return;
        segments++;joules+=dt*(p+w)/2;
      });
      return {segments,joules};
    }
    const fixed=a.points.map(p=>p[0]===b.replace[0]?b.replace:p);
    const {joules}=integrate(d.points);
    return [approved,integrate(a.points,a.maxGap),integrate(fixed.map(p=>b.drop.includes(p[0])?[p[0],null]:p)),
      integrate(fixed),{joules,lost:joules-d.observed},integrate(e.points)];
  });
  check(66,(a,b,c,d,e)=>{
    const status=a.status.concat(b.add),approved={...c,base:b.base,tries:b.tries,status:status.filter(s=>s!==504).sort()};
    function series(cfg){
      const delays=[cfg.base];
      while(delays.length<cfg.tries) delays.push(Math.min(cfg.cap,2*delays.at(-1)));
      return {delays,sum:delays.reduce((s,t)=>s+t,0)};
    }
    const current=series(approved),delay=current.delays[d.attempt-1];
    const retry=approved.status.includes(e.status)&&e.attempt<=approved.tries;
    return [approved,series(a),{sum:series(b).sum,count:status.length},current,
      {delay,extra:d.observed-delay},{delay:retry?current.delays[e.attempt-1]:null,retry}];
  });
  check(67,(a,b,c,d,e)=>{
    const approved={...c,k:b.k,min:b.min,groups:a.groups.concat(b.add).sort()};
    function pick(rows,cfg=approved){
      const valid=[];
      for(const [id,group,score] of rows) if(cfg.groups.includes(group)&&score>=cfg.min&&!valid.includes(id)) valid.push(id);
      return {ids:valid.slice(0,cfg.k),unique:valid.length};
    }
    const {ids}=pick(d.rows);
    return [approved,pick(a.rows,a),pick(a.rows,{...approved,groups:approved.groups.filter(g=>!b.remove.includes(g))}),
      pick(a.rows),{ids,missing:ids.filter(x=>!d.observed.includes(x))},pick(e.rows)];
  });
  check(68,(a,b,c,d,e)=>{
    const approved={...c,reserve:b.need};
    function plan({rows,free=0},pin=a.pin,need=b.need){
      const ids=[];
      for(const [id,size] of [...rows].sort((x,y)=>x[2]-y[2])){
        if(!pin.includes(id)&&free<need){ids.push(id);free+=size}
      }
      return {ids,free};
    }
    const revised={...a,free:b.free};
    return [approved,plan(a,a.pin,a.need),plan(revised,a.pin.concat(b.pinMore)),plan(revised),plan(d),plan(e)];
  });
});

test('69–72 验算历史、分位数、日志、发布排序的变更与回退',()=>{
  check(69,(a,b,c,d,e)=>{
    const approved={...c,window:b.window,reply:b.reply,tools:b.tools};
    function fit({turns,system},cfg=approved){
      const budget=cfg.window-cfg.tools-cfg.reply-system-(cfg.temp||0);
      const history=turns.slice();
      const sum=()=>history.reduce((s,t)=>s+t,0);
      while(history.length&&sum()>budget) history.shift();
      return {count:history.length,left:budget-sum()};
    }
    const {count}=fit(d);
    return [approved,fit(a,a),fit({...a,...b},b),fit({...a,...b}),
      {count,lost:d.turns.slice(-count).reduce((s,t)=>s+t,0)-d.observed},fit(e)];
  });
  check(70,(a,b,c,d,e)=>{
    const approved={...c,percent:b.percent,min:b.min};
    function quantile(times,cfg=approved){
      const data=times.filter(t=>t!==null&&!cfg.drop?.includes(t)).sort((u,v)=>u-v),n=data.length;
      return {n,value:n<cfg.min?null:data[Math.ceil(n*cfg.percent/100)-1]};
    }
    const joined=a.times.concat(b.append),{value}=quantile(d.times);
    return [approved,quantile(a.times,a),quantile(joined,b),quantile(joined),{value,excess:d.observed-value},quantile(e.times)];
  });
  check(71,(a,b,c,d,e)=>{
    const approved={...c,stop:null,limit:b.limit};
    function replay(events,cfg=approved){
      let {total,cursor:last}=a;
      for(const [n,delta] of [...events].sort(([x],[y])=>x-y)){
        if(n<=last) continue;
        if(n!==last+1||n>a.cursor+cfg.limit||n>(cfg.stop??Infinity)) break;
        last=n;total+=delta;
      }
      return {last,total};
    }
    const merged=a.events.concat(b.append),{last,total}=replay(d.events);
    return [approved,replay(a.events,a),replay(merged,b),replay(merged),{last,excess:d.observed-total},replay(e.events)];
  });
  check(72,(a,b,c,d,e)=>{
    const approved={...c,hold:[],minScore:b.minScore,maxW:b.maxW};
    const ratio=r=>r[3]/r[2];
    function pick(models,cfg=approved){
      const pool=models.filter(([id,s,w])=>s>=cfg.minScore&&w<=cfg.maxW&&!cfg.hold?.includes(id));
      const best=pool.reduce((r,m)=>m[1]>r[1]||(m[1]===r[1]&&ratio(m)>ratio(r))?m:r);
      return {eligible:pool.map(r=>r[0]),winner:best[0]};
    }
    const revised=a.models.map(r=>r[0]===b.update[0]?b.update:r);
    const rate=(rows,id)=>ratio(rows.find(r=>r[0]===id));
    const {winner}=pick(revised),diag=pick(d.models);
    return [approved,pick(a.models,a),pick(revised,b),{winner,efficiency:rate(revised,winner)},
      {winner:diag.winner,gain:+(rate(d.models,diag.winner)-rate(d.models,d.observed)).toFixed(2)},pick(e.models)];
  });
});
