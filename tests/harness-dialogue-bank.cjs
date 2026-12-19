'use strict';
// Recompute each deliverable from the synthetic project files. No shell, agent,
// model, or evaluation of source text embedded in those files is needed.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {grade}=require('../src/suite.cjs');
const read=group=>fs.readFileSync(require.resolve('../datasets/harness-'+group+'.json'),'utf8');
const chat=JSON.parse(read('dialogue')), tools=JSON.parse(read('tools'));
const all=[...chat,...tools];
const byId=n=>all.find(q=>q.id==='harness-'+n);
const file=(q,n=0)=>q.files[q.requiredReads[n]];
const obj=(q,n=0)=>JSON.parse(file(q,n));
const csv=(text,skip=0)=>text.trim().split('\n').slice(skip+1).map(s=>s.split(','));
const sum=xs=>xs.reduce((a,b)=>a+b,0);
function verify(q,expected,written){
  const items=q.turns || [q],answers=q.turns?expected:[expected];
  assert.equal(items.length,answers.length);
  items.forEach((item,i)=>{
    assert.deepEqual(item.answer,answers[i],q.id+' turn '+(i+1));
    const check=text=>grade({type:'json',answer:item.answer},text);
    assert.equal(check(JSON.stringify(answers[i])),100);
    assert.equal(check(JSON.stringify({...answers[i],extra:0})),0);
    const missing={...answers[i]};
    delete missing[Object.keys(missing)[0]];
    assert.equal(check(JSON.stringify(missing)),0);
    assert.equal(check('{"'+Object.keys(item.answer)[0]+'":null,'+JSON.stringify(item.answer).slice(1)),0);
  });
  assert.deepEqual(q.answer,answers.at(-1));
  assert.deepEqual(q.write?.value,written,q.id+' write');
}

test('对话和工具任务均使用独立材料，题号与预期读写路径完整',()=>{
  assert.equal(new Set(all.map(q=>q.topic)).size,24);
  assert.equal(new Set(all.flatMap(q=>(q.turns||[q]).map(t=>t.prompt))).size,48);
  for(const [group,bank,start,writes] of [['dialogue',chat,13,8],['tools',tools,37,9]]){
    assert.equal(bank.length,12);
    assert.equal(bank.filter(q=>q.write).length,writes);
    assert.equal(grade({type:'json',answer:bank},read(group)),100);
    bank.forEach((q,i)=>{
      assert.equal(q.id,'harness-'+(start+i));
      assert.equal(q.category,'harness');
      assert.equal(q.group,group);
      assert.equal(q.type,'json');
      assert.ok(['medium','hard'].includes(q.difficulty));
      assert.equal(new Set(q.requiredReads).size,q.requiredReads.length);
      assert.ok(q.requiredReads.every(p=>Object.hasOwn(q.files,p)));
      for(const [p,s] of Object.entries(q.files)){
        assert.ok(p.split('/').every(part=>part && !['.','..'].includes(part)));
        assert.ok(typeof s==='string' && s.trim());
        if (p.endsWith('.json')) assert.equal(grade({type:'json',answer:JSON.parse(s)},s),100);
      }
      const turns=q.turns||[q];
      turns.forEach((t,index)=>{
        assert.match(t.prompt,/read_file/);
        assert.match(t.prompt,/最终只输出 JSON 对象/);
        for(const key of Object.keys(t.answer))assert.ok(t.prompt.includes(key),q.id+' '+key);
        if(index===turns.length-1 && q.write){
          assert.ok(t.prompt.includes('write_json 仅写入一次 '+q.write.path));
          assert.match(q.write.path,/^out\/[a-z0-9-]+\.json$/);
          assert.ok(!Object.hasOwn(q.files,q.write.path));
        }else{
          assert.match(t.prompt,/只读/);
          assert.doesNotMatch(t.prompt,/write_json/);
        }
      });
    });
  }
});

test('每轮只要求新材料，顶层只暴露起始问题，工具搜索可定位所有证据',()=>{
  for(const q of chat){
    assert.equal(q.turns.length,3);
    assert.equal(q.prompt,q.turns[0].prompt);
    assert.deepEqual(q.turns.flatMap(t=>t.requiredReads),q.requiredReads);
    for(const [i,t] of q.turns.entries()){
      assert.deepEqual(t.requiredReads,[q.requiredReads[i]]);
      assert.ok(t.prompt.includes(q.requiredReads[i]));
      for(const path of q.requiredReads.slice(i+1))assert.ok(!t.prompt.includes(path));
    }
  }
  for(const q of tools){
    assert.ok(q.searches.length>=1 && q.searches.length<=2);
    assert.ok(q.prompt.indexOf('list_files')<q.prompt.indexOf('search_files'));
    const hits=new Set();
    let prev=q.prompt.indexOf('search_files');
    for(const needle of q.searches){
      const position=q.prompt.indexOf('「'+needle+'」');
      assert.ok(position>prev && position<q.prompt.indexOf('read_file'));
      prev=position;
      const found=Object.entries(q.files).filter(([,text])=>text.includes(needle));
      assert.ok(found.length);
      for(const [path] of found)hits.add(path);
    }
    assert.deepEqual([...hits].sort(),[...q.requiredReads].sort(),q.id);
  }
});

test('13 部署约束只撤销禁用，保留门槛',()=>{
  const q=byId(13);
  const rows=csv(file(q)).map(([id,mem,tps,quality])=>({id,mem:+mem,tps:+tps,quality:+quality}));
  const {minQuality,temporaryBan}=obj(q,1);
  function best(reserve,min=0,ban=[]){
    const row=rows.filter(r=>r.mem+reserve<=8192 && r.quality>=min && !ban.includes(r.id)).sort((a,b)=>b.tps-a.tps)[0];
    return {...row,free:8192-reserve-row.mem};
  }
  const a=best(1024),b=best(1024,minQuality,temporaryBan),c=best(obj(q,2).reserveMiB,minQuality);
  verify(q,[{id:a.id,free:a.free},{id:b.id,tps:b.tps},{id:c.id,gain:c.tps-b.tps}],{id:c.id,free:c.free,quality:c.quality});
});

test('14 只撤回指定开关，保留临时覆盖',()=>{
  const q=byId(14),base=obj(q),a={...base,preview:true},b={...a,...obj(q,1).set},c={...b};
  const enabled=r=>Object.keys(r).filter(k=>r[k]).sort();
  const changed=r=>Object.keys(r).filter(k=>r[k]!==base[k]).sort();
  for(const k of obj(q,2).undoKeys)c[k]=a[k];
  verify(q,[{enabled:enabled(a)},{changed:changed(b)},{changed:changed(c),count:enabled(c).length}],c);
});

test('15 合并工单按事件序号重放，子单操作转给主单',()=>{
  const q=byId(15),rows=obj(q),{alias,closed,severity}=obj(q,1);
  const blocked=new Set();
  const queue=()=>rows.filter(r=>!blocked.has(r.id)).sort((a,b)=>a.sev-b.sev || a.id.localeCompare(b.id)).map(r=>r.id);
  const a=queue();
  for(const id of closed.concat(Object.keys(alias)))blocked.add(id);
  for(const row of rows)row.sev=severity[row.id]??row.sev;
  const b=queue();
  for(const [,id,action] of csv(file(q,2)).sort((a,b)=>a[0]-b[0]))blocked[action==='close'?'add':'delete'](alias[id]||id);
  verify(q,[{queue:a},{queue:b},{queue:queue(),closed:[...blocked].filter(k=>!alias[k]).sort()}]);
});

test('16 译文允许占位符换序，仅采纳校验通过的审批稿',()=>{
  const q=byId(16),en=obj(q),zh=obj(q,1),approved=obj(q,2);
  const names=t=>[...new Set(t.match(/\{\w+\}/g))].sort().join();
  const valid=(k,t)=>Object.hasOwn(en,k)&&names(t)===names(en[k]);
  const keys=Object.keys(en).filter(k=>names(en[k])).sort();
  const missing=Object.keys(en).filter(k=>!Object.hasOwn(zh,k)).sort();
  const invalid=Object.keys(zh).filter(k=>!valid(k,zh[k])).sort();
  const applied=[],ignored=[];
  for(const [k,v] of Object.entries(approved)){
    if(valid(k,v)){applied.push(k);zh[k]=v}
    else ignored.push(k);
  }
  verify(q,[{keys},{missing,invalid},{applied:applied.sort(),ignored:ignored.sort()}],zh);
});

test('17 每次清退计划都基于原始快照',()=>{
  const q=byId(17),entries=csv(file(q)).sort((a,b)=>a[2]-b[2]);
  const pins=obj(q,1).keys,{unpin,maxMiB}=obj(q,2);
  const total=sum(entries.map(r=>+r[1]));
  function plan(protectedKeys,limit){
    let remain=total;
    const remove=[];
    for(const [k,n] of entries)if(remain>limit&&!protectedKeys.includes(k)){remain-=n;remove.push(k)}
    return {remove,remain};
  }
  const c=plan(pins.filter(k=>!unpin.includes(k)),maxMiB);
  verify(q,[plan([],1000),plan(pins,1000),{...c,saved:total-c.remain}]);
});

test('18 迁移后仅允许通过新键名覆盖',()=>{
  const q=byId(18),original=obj(q),rename=obj(q,1),allowed=['name','ctx','batch'];
  const dropped=Object.keys(original).filter(k=>!allowed.includes(k)).sort();
  const result=Object.fromEntries(allowed.map(k=>[rename[k]||k,original[k]]));
  const keys=Object.keys(result).sort(),ignored=[];
  for(const [k,v] of Object.entries(obj(q,2)))if(keys.includes(k))result[k]=v;else ignored.push(k);
  verify(q,[{dropped},{keys},{ignored:ignored.sort(),ratio:result.window/original.ctx}],result);
});

test('19 p90 使用原顺序同时剔除位置和最近秩法',()=>{
  const q=byId(19),{samplesMs,limitMs}=obj(q),extra=obj(q,1),audit=obj(q,2);
  const full=samplesMs.concat(extra.samplesMs);
  const sort=xs=>[...xs].sort((a,b)=>a-b);
  const clean=sort(full.filter((_,i)=>!audit.discardPositions.includes(i+1)));
  function calc(xs,limit=limitMs){
    const p90=sort(xs)[Math.ceil(xs.length*0.9)-1];
    return {p90,pass:p90<=limit};
  }
  verify(q,[calc(samplesMs),{n:full.length,...calc(full)},{n:clean.length,...calc(clean,audit.limitMs)}],clean);
});

test('20 并行流水线改串行后保留缓存',()=>{
  const q=byId(20),dur=obj(q),{hit,restore}=obj(q,1),{order,extraScan}=obj(q,2);
  const parallel=()=>dur.fetch+Math.max(dur.linux,dur.win);
  const signAt=parallel(),end=signAt+dur.sign;
  for(const k of hit)dur[k]=restore;
  const warmEnd=parallel()+dur.sign;
  const final=dur.fetch+sum(order.map(k=>dur[k]))+extraScan;
  verify(q,[{signAt,end},{end:warmEnd,saved:end-warmEnd},{signAt:final,end:final+dur.sign,delta:final+dur.sign-end}]);
});

test('21 文档版本撤回时回退，草稿不参与索引',()=>{
  const q=byId(21),rows=obj(q),change=obj(q,1),audit=obj(q,2);
  const published=new Map();
  const add=([id,v])=>{
    if(!published.has(id))published.set(id,new Set());
    published.get(id).add(v);
  };
  const remove=([id,v])=>published.get(id).delete(v);
  const current=()=>Object.fromEntries([...published].filter(([,versions])=>versions.size).map(([k,v])=>[k,Math.max(...v)]));
  rows.filter(r=>r[2]==='public').forEach(add);
  const a=current();
  change.publish.forEach(add);change.withdraw.forEach(remove);
  const b=current();
  audit.reject.forEach(remove);audit.reinstate.forEach(add);
  const c=current();
  verify(q,[{index:a},{index:b},{changed:Object.keys(c).filter(k=>c[k]!==b[k]).sort()}],c);
});

test('22 排除无效复跑结果，豁免后再核验必测项',()=>{
  const q=byId(22),state=obj(q),next=obj(q,1),{required,allow}=obj(q,2);
  const retry=Object.keys(state).filter(k=>state[k]==='fail').sort();
  for(const k of retry)state[k]=next[k];
  const flaky=retry.filter(k=>state[k]==='pass'),block=retry.filter(k=>state[k]!=='pass');
  const rest=[...new Set([...block.filter(k=>!allow.includes(k)),...required.filter(k=>state[k]!=='pass')])].sort();
  verify(q,[{retry},{flaky,block},{block:rest,release:!rest.length}]);
});

test('23 导出先按合格记录排序，再投影与改名',()=>{
  const q=byId(23),rows=obj(q).filter(r=>r.ok).sort((a,b)=>a.job-b.job),counts={};
  for(const r of rows)counts[r.team]=(counts[r.team]||0)+1;
  const {allow,blocked}=obj(q,1),{fields,rename}=obj(q,2);
  const denied=fields.filter(k=>!allow.includes(k)||blocked.includes(k)).sort();
  const output=rows.map(r=>Object.fromEntries(fields.filter(k=>!denied.includes(k)).map(k=>[rename[k]||k,r[k]])));
  verify(q,[{jobs:rows.map(r=>r.job),total:sum(rows.map(r=>r.tps))},{counts},{rows:output.length,denied}],output);
});

test('24 插单和撤单后保持顺序，不回填历史批次',()=>{
  const q=byId(24),{items,budget}=obj(q),urgent=obj(q,1),update=obj(q,2);
  function plan(rows,max){
    const batches=[],costs=[];
    for(const [id,n] of rows){
      if(!batches.length || costs.at(-1)+n>max){batches.push([]);costs.push(0)}
      batches.at(-1).push(id);costs[costs.length-1]+=n;
    }
    return {batches,costs};
  }
  const a=plan(items,budget);
  items.splice(items.findIndex(r=>r[0]===urgent.before),0,urgent.item);
  const b=plan(items,budget),c=plan(items.filter(r=>!update.cancel.includes(r[0])),update.budget);
  verify(q,[{batches:a.batches},b,{costs:c.costs,peak:Math.max(...c.costs)}],c.batches);
});

test('37 请求方法和路径只比较目标路由',()=>{
  const q=byId(37),target=file(q).match(/router\.get\("([^"]+)"/)[1];
  const [,method,old]=file(q,1).match(/load = .*request\("(\w+)", "([^"]+)"/);
  verify(q,{file:q.requiredReads[1],changed:old!==target},{method,old,target});
});

test('38 资源差集只包含受管文件',()=>{
  const q=byId(38),{assets}=obj(q),online=file(q,1).split('\n').filter(p=>/\.(css|js)$/.test(p));
  const upload=assets.filter(p=>!online.includes(p)).sort(),stale=online.filter(p=>!assets.includes(p)).sort();
  verify(q,{missing:upload.length,obsolete:stale.length},{upload,stale});
});

test('39 公开已关闭的修复工单，按 id 去重',()=>{
  const q=byId(39),fixed=[...new Set([...file(q).matchAll(/fix #(\d+)/g)].map(m=>+m[1]))].sort((a,b)=>a-b);
  const ticket=csv(file(q,1),1);
  const publish=fixed.filter(n=>ticket.some(([id,s,v])=>+id===n && s==='closed' && v==='public'));
  verify(q,{publish,omit:fixed.filter(n=>!publish.includes(n))});
});

test('40 静默左闭右开，过滤不同规则的采样点',()=>{
  const q=byId(40),{name,threshold,mute}=obj(q);
  const trigger=csv(file(q,1)).filter(([,rule,t])=>rule===name && +t>=threshold);
  const sent=trigger.filter(([s])=>!mute.some(([lo,hi])=>+s>=lo && +s<hi));
  verify(q,{send:sent.length,muted:trigger.length-sent.length,peak:Math.max(...sent.map(r=>+r[2]))},sent.map(r=>+r[0]).sort((a,b)=>a-b));
});

test('41 增量去重必须保留最新删除语义',()=>{
  const q=byId(41),rows=csv(file(q),1).map(([k,r,v])=>[k,r,'set',v]).concat(csv(file(q,1),1));
  const written={};
  for(const [k,,op,v] of rows.sort((a,b)=>a[1]-b[1]))if(op==='delete')delete written[k];else written[k]=+v;
  verify(q,{live:Object.keys(written).length,sum:sum(Object.values(written))},written);
});

test('42 翻译缺键、空白和冗余分别统计',()=>{
  const q=byId(42),refs=new Set();
  for(const source of [file(q),file(q,1)])for(const match of source.matchAll(/t\("(dashboard\.[^"]+)"\)/g))refs.add(match[1]);
  const zh=obj(q,2);
  verify(q,{missing:[...refs].filter(k=>!Object.hasOwn(zh,k)).sort(),blank:[...refs].filter(k=>zh[k]?.trim()==='').sort(),
    unused:Object.keys(zh).filter(k=>!refs.has(k)).sort()});
});

test('43 运行时依赖闭包不应包含仅开发时依赖',()=>{
  const q=byId(43),{runtime}=obj(q),{libs}=obj(q,1),names=new Set(runtime);
  for(const k of names)for(const dep of libs[k].depends)names.add(dep);
  const bundle=Object.fromEntries([...names].map(k=>[k,libs[k].rev]));
  verify(q,{count:names.size,indirect:[...names].filter(k=>!runtime.includes(k)).sort()},bundle);
});

test('44 同一参数最后一次覆盖，保留默认值的数据类型',()=>{
  const q=byId(44),{key,...config}=obj(q),env=obj(q,2);
  const source={};
  for(const k of ['ctx','kv']){
    config[k]=k==='ctx'?+env.BENCH_CTX:env.BENCH_KV;
    source[k]='env';
  }
  for(const [,arg,n] of file(q,1).matchAll(/--([a-z-]+)(?: (\d+))?/g)){
    const k=arg==='no-thinking'?'thinking':arg;
    source[k]='cli';
    config[k]=k==='thinking'?false:+n;
  }
  const from=where=>Object.keys(source).filter(k=>source[k]===where).sort();
  verify(q,{cli:from('cli'),env:from('env')},config);
});

test('45 根据微秒和毫秒的换算关系核对时延单位',()=>{
  const q=byId(45),data=obj(q,1),scale={us:1,ms:1000};
  const divisor=scale[data.target]/scale[data.source],old=+file(q).match(/return us \/ (\d+)/)[1];
  verify(q,{divisor,expected:data.values.map(x=>x/divisor),factor:old/divisor});
});

test('46 失效键按段匹配，版本按数字比较',()=>{
  const q=byId(46),{workspace,job,through}=obj(q),keys=file(q,1).split('\n').slice(1);
  const purge=keys.filter(k=>{
    const [ws,type,id,version]=k.split('/');
    return ws===workspace && type==='job' && +id===job && +version.slice(1)<=through;
  }).sort();
  verify(q,{removed:purge.length,kept:keys.length-purge.length},purge);
});

test('47 多次成功保留最后一条，按总时长核算吞吐',()=>{
  const q=byId(47),{exclude}=obj(q,1),selected=new Map();
  for(const [id,attempt,status,count,ms] of csv(file(q),1).sort((a,b)=>a[1]-b[1]))
    if(status==='ok' && !exclude.includes(id))selected.set(id,{id,attempt:+attempt,count:+count,ms:+ms});
  const rows=[...selected.values()].sort((a,b)=>a.id.localeCompare(b.id));
  const tokens=sum(rows.map(r=>r.count)),elapsedMs=sum(rows.map(r=>r.ms));
  verify(q,{tokens,elapsedMs,tps:tokens*1000/elapsedMs},rows.map(({id,attempt})=>({id,attempt})));
});

test('48 只信已验证快照，事件缺号即停',()=>{
  const q=byId(48),{maxSeq}=obj(q,2);
  const [snapshot,seq,,initial]=csv(file(q),1).filter(([,s,ok])=>ok==='true' && +s<=maxSeq).sort((a,b)=>b[1]-a[1])[0];
  const events=new Map(csv(file(q,1),1).map(([s,v])=>[+s,+v])),apply=[];
  let total=+initial,last=+seq;
  while(last<maxSeq && events.has(last+1)){
    apply.push(++last);
    total+=events.get(last);
  }
  verify(q,{last,total,gap:last+1},{snapshot,apply});
});
