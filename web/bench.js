// Shared by the Luma workbench and the standalone localhost server.
(() => {
  'use strict';
  const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
  const iconPaths = {
    laptop:'M4 16V5h16v11M2 16h20l-1 3H3zM9 12l2-3 2 2 2-3',
    desktop:'M3 4h12v12H3zM9 16v4m-4 0h8m5-17h4v17h-4zM20 6h.1',
    add:'M5 12h14M12 5v14',
    save:'M12 3v11m-5-5 5 5 5-5M4 15v5h16v-5',
    open:'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
    rank:'M4 4v16h16M8 7h11M8 11h8M8 15h5',
    matrix:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    local:'M4 4h16v12H4zM8 20h8M12 16v4M7 9l3 3 6-5',
    context:'M3 4h18v16H3zM7 8h10M7 12h5M7 16h10M15 12h2',
    harness:'M5 8V3h5v5zM14 8V3h5v5zM10 21v-5h5v5zM7.5 8v4h9V8M12.5 12v4',
    perf:'M3 17a10 10 0 1 1 18 0M12 14l5-6m-6 7a1 1 0 1 0 2 0 1 1 0 1 0-2 0M5 19h14',
    energy:'M13 2L4 14h7l-1 8 10-13h-8z',
    usage:'M4 7l8-4 8 4-8 4zM4 12l8 4 8-4M4 17l8 4 8-4',
    demo:'M3 4h18v13H3zM10 8l5 2.5-5 2.5zM8 21h8m-4-4v4',
    compare:'M3 7h17l-4-4m5 14H4l4 4',
    bank:'M4 4h5v16H4zM12 6l5-1 3 14-5 1zM5 8h4m5 1 3-.6',
    history:'M3 4v5h5M3 9a9 9 0 1 1 .4 7M12 7v6l3 2',
    weights:'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4h4v4H8zM14 10h4v4h-4zM6 16h4v4H6z',
    close:'M6 6l12 12M18 6 6 18',
    refresh:'M4 11a8 8 0 1 1 1 5M4 5v6h6',
    next:'M9 6l6 6-6 6',
    play:'M6 4v16l13-8z',
    pause:'M8 5v14M16 5v14',
    stop:'M5 5h14v14H5z'
  };
  const icon = (name,size=16) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${iconPaths[name]}"/></svg>`;
  const btn = (action,title,symbol='',value='',className='',extra='') =>
    `<button type="button" class="${className}" data-b-action="${action}" data-v="${escape(value)}" ${extra}>${symbol?icon(symbol):''}${escape(title)}</button>`;
  const options = (items,selected) => items.map(([v,name]) =>
    `<option value="${escape(v)}" ${v===selected?'selected':''}>${escape(name)}</option>`).join('');
  const fmt = (x,n=1) => Number.isFinite(x) ? x.toFixed(n) : '—';
  const date = x => !x || Number.isNaN(+new Date(x)) ? '—' :
    new Date(x).toLocaleString('zh-CN',{hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  const meter = (value,max=100) => `<span class="b-track"><i style="width:${max>0&&Number.isFinite(value)?Math.min(100,Math.max(0,value/max*100)):0}%"></i></span>`;
  const empty = (title,text,symbol='rank') => `<div class="b-empty">${icon(symbol,28)}<b>${escape(title)}</b><p>${escape(text)}</p></div>`;
  const download = (filename,data,type) => {
    const url=URL.createObjectURL(new Blob([data],{type})),link=document.createElement('a');
    link.download=filename; link.href=url; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  };
  const MiB=1024*1024,compressedLimit=96*MiB,reportLimit=384*MiB;
  const reportSizes='JSON 最大 384 MiB，JSON.gz 压缩后最大 96 MiB、解压后最大 384 MiB。';
  // BEGIN report upload
  async function uploadReport(file,gzip) {
    const session=document.querySelector('meta[name="session"]').content;
    const response=await fetch('/api/bench/'+(gzip?'import-gzip':'import'),{
      method:'POST',mode:'same-origin',redirect:'error',body:file,
      headers:{'X-Luma-Session':session,'Content-Type':gzip?'application/gzip':'application/json'}
    });
    const result=await response.json().catch(()=>null);
    if(!response.ok||!result?.id)throw Error(result?.error?.message||'导入失败，请检查报告和服务状态。');
    return result;
  }
  // END report upload
  const csvCell = value => {
    let v=String(value??'');
    if (/^\s*[+@=\-]/.test(v)) v="'"+v;
    return '"'+v.replaceAll('"','""')+'"';
  };

  const pages = {
    rank:'能力总榜', matrix:'分类成绩', local:'本地实用', context:'长上下文', harness:'DeepSeek Harness', perf:'性能榜', energy:'能效榜',
    usage:'Token 用量', compare:'横向对比', bank:'题库', history:'评测记录'
  };
  const abilities = {quick:'快速 · 20 题',standard:'标准 · 100 题',deep:'深度 · 300 题'};
  const modes = {...abilities,performance:'性能测试',local:'本地实用 · 20 题',context:'长上下文 · 每档 3 题',harness:'DeepSeek Harness'};
  const generalGroups={base:'基础任务',dialogue:'多轮对话',code:'跨文件修改',tools:'工具协作',repair:'自主修复',project:'多轮项目'};
  const harnessGroups={...generalGroups,control:'控制推导与仿真 · 加赛'};
  // Only the original six groups use the numbered harness-01…72 blocks.
  const groupKeys=Object.keys(generalGroups);
  const groupSize=12;
  const isControl=j=>j?.mode==='harness'&&j.groups?.length===1&&j.groups[0]==='control';
  const selectedGroups=j=>j?j.groups??['base']:groupKeys;
  const currentHarness=11;
  const currentControl=4;
  const controlRevision=j=>Number(/^harness-\d+-control-(\d+)-/.exec(j?.suiteVersion)?.[1])||currentControl;
  const harnessRevision=j=>Number(/^harness-(\d+)-/.exec(j?.suiteVersion)?.[1])||
    (j?.mode==='harness'&&!j.groups?1:currentHarness);
  // The control suite retains its original harness-N prefix across general revisions.
  const isArchivedHarness=j=>j?.mode==='harness'&&
    (isControl(j)?controlRevision(j)<currentControl:harnessRevision(j)<currentHarness);
  function groupLabel(j) {
    if(!j.groups)return '旧版 v1 · 基础任务 · 12 题';
    const revision=harnessRevision(j);
    const names=j.groups.length===(revision===2?5:groupKeys.length)?'全部分组':j.groups.map(g=>harnessGroups[g]).join(' / ');
    const archived=isArchivedHarness(j);
    const label=isControl(j)?(archived?'旧版':'')+'加赛 v'+controlRevision(j):
      (archived?'旧版 ':'')+'v'+revision;
    return label+' · '+names+' · '+j.groups.length*groupSize+' 题'+
      (revision>=6?' × '+j.repeats+' 次':'');
  }
  const dualScores=j=>j?.mode==='harness'&&harnessRevision(j)>=6;
  const baseQuestion=a=>a.question.replace(/#[23]$/,'');
  const scoreSummary=row=>Number.isFinite(row.practicalScore)?
    `严格 ${fmt(row.score,2)} · 实用 ${fmt(row.practicalScore,2)}`:fmt(row.score)+' 分';
  const seeds=count=>count===3?'42、43、44':'42';
  const trialsNote=count=>`每题每次新建独立会话，温度 0.2，随机种子 ${seeds(count)}。`;
  const scoringNote='严格分按完整通过比例计算。实用分按各题的阶段得分计算，允许 JSON 外的一层代码围栏。两项均为百分制。';
  const controlNote='加赛独立排名，不计入通用 72 题成绩。涵盖经典控制、现代控制、非线性控制、最优控制、自适应控制及 MATLAB / Simulink 工程建模。';
  const eventNote='每题每次作答最多 192 条工具记录，同一步的多次调用分别计数。超出后该次作答记为异常，可重试。';
  const controlRules='材料仅供读取。系统用内置数值仿真验证结果，无需 MATLAB 或 Simulink 许可，也不会执行答卷代码。每题最多调用模型 48 次。'+eventNote;
  const controlScoring='严格分按整题通过比例计算。缺少或多出字段均不通过，数值绝对误差须 ≤ 0.0001。实用分由取证 10 分、推导 25 分、设计与分析 25 分和仿真 40 分组成。各阶段内字段等权，数值数组逐元素计分。';
  const v7Note='v7 修改后须单独调用复检工具。仅触发输出上限时标明轮次与步骤。';
  const processRules='须先读完必读材料，再尝试编辑或写入，提前调用即使失败也违规。相互依赖的编辑、编辑后读回和复检须分步进行。修改分按正确修改的文件比例计算。未授权的工具调用被拒后，实用分扣除流程分，保留其他已完成阶段的得分。';
  const hasEdits=groups=>groups.some(g=>['code','repair','project'].includes(g));
  function editRules(revision,groups) {
    if(revision<10||!hasEdits(groups))return '';
    return '仅在指定修改范围内接受部分等价写法。'+
      (revision>=11?'可识别的数值写法、字符串转义和 SQL 条件表达式因题而异。':'')+
      '含隐藏用例的题目还须在交卷后通过运行验收。';
  }
  const revisionRules=(revision=currentHarness,groups=groupKeys)=>revision>=8?'v'+revision+' '+processRules+
    (revision>=9?'工具参数不允许重复键。指定检索任务中的每次检索都须独立一步。':'')+
    editRules(revision,groups):revision===7?v7Note:'';
  const controlChecks=(revision=currentControl)=>'每题 3 轮，每轮先调用 read_file 读取新材料，再用 JSON 提交'+
    (revision>=4?'题面指定的数值、布尔值或一维数值数组。':'数值或布尔值。')+controlRules+
    (revision>=3?'工具参数含重复键会失去取证分。嵌套数组按维数错误处理。':'');
  const limitNote='基础任务每题最多调用模型 24 次，其他任务最多 48 次。'+eventNote;
  const failureEntries=h=>Object.entries(h?.failures??{}).sort((a,b)=>b[1]-a[1]);
  const failureText=h=>failureEntries(h).map(([name,n])=>name+' '+n).join('、');
  const groupResult=(row,group)=>{
    const h=row.metrics?.harness;
    // The original DSH reports have a single aggregate and no group metrics.
    return h?.groups?.[group]??(!h?.groups&&group==='base'&&row.total===12&&h?{passed:h.passed,total:row.total,done:row.done}:null);
  };
  const commonHarnessFields=[['passed','通过题数'],['turns','模型调用'],['toolCalls','工具调用'],['toolErrors','工具错误']];
  const generalHarnessFields=[...commonHarnessFields,['writes','成功写入'],['edits','成功编辑'],['checks','静态检查'],['recoveries','修复题通过']];
  const harnessFields=j=>isControl(j)?commonHarnessFields:generalHarnessFields;
  const acceptanceFields=[['checked','运行验收题数'],['passed','运行通过题数'],['cases','隐藏用例执行数']];
  const unlockNote='多轮任务按轮解锁文件，已解锁的材料可重读。需要写入结果或复检的任务在末轮开放对应工具。';
  const projectNote='多轮项目每题 5 轮。首轮搜索材料，第 3 轮修改配置，第 5 轮修改 JavaScript 并复检。';
  const v4FormatNote='配置须保留字段顺序、单行紧凑格式和末尾换行。';
  const projectInputNote='其中 5 题在末轮换用新输入，以区分正确结果和常见错误。';
  const readOnlyNote='只读任务不提供写入或编辑工具。';
  const formatNote='除指定修改位置外，须保留原文格式，包括空格和换行。';
  const jsonNote='回复 JSON 时只输出对象原文，不加 Markdown 代码围栏或说明文字。';
  function harnessRules(groups) {
    return (groups.includes('project')?projectInputNote:'')+
      (groups.some(g=>['base','dialogue','tools'].includes(g))?readOnlyNote:'')+
      (hasEdits(groups)?formatNote:'')+jsonNote;
  }
  function acceptanceNote(job,edits) {
    const revision=harnessRevision(job);
    if(revision<3)return '本版仅做静态检查。';
    const js=!edits||edits.some(e=>/\.[jt]s$/.test(e.path));
    const sql=!edits||edits.some(e=>e.path.endsWith('.sql'));
    if(!js&&!sql)return '本题对文件做静态检查，另核对操作记录和答复。';
    return '题内 run_checks 只做静态检查。'+
      (revision>=4&&js?'交卷后检查提交的 JS 语法，TS 先去掉类型标注再检查。':'')+
      '隐藏用例只运行与补丁匹配的内置程序。'+(sql?'SQL 查询在内存中执行。':'');
  }
  const contextTiers=[131072,262144,524288,1048576];
  const tierName=n=>n===1048576?'1M':n/1024+'K';
  const status = {
    running:'进行中',waiting:'等待中',paused:'已暂停',cancelled:'已取消',completed:'已完成',incomplete:'未完成',
    ok:'已作答',timeout:'超时',error:'异常',unverified:'长度未核验',unsupported:'不支持',partial:'部分完成',verified:'长度已核验'
  };
  const difficulties = {easy:'基础',medium:'提高',hard:'挑战'};
  const colors=['#66e6cb','#b9a6ff','#ffd18a','#72bdff'];
  const hardwareName = id => id==='4070-laptop'?'RTX 4070':'RTX 5080';
  const hardwareLabel = id => id==='4070-laptop'?'笔记本':'台式机';
  // The context matrix shows every task separately. Usage totals must also match the exact tier selection.
  const protocol = (j,matrix=false) => JSON.stringify([
    j.version,j.suiteVersion,j.source,j.mode,Number(j.thinking),j.timeout,j.mode==='performance'||dualScores(j)?j.repeats:1,
    j.mode==='context'?(matrix?null:j.tiers):j.ctx,j.harnessEngine,j.dshVersion,j.mode==='harness'?j.groups:null
  ]);
  function runtimeFields(row,job) {
    const h=job.hardware||{};
    const fields=(r={})=>[['模式',r.mode],['GPU 层',r.ngl],['线程',r.threads],['KV',r.kvType],['上下文',r.ctx],['请求窗口',r.requestedCtx],['构建',r.build]];
    const values=fields(row.runtime||{});
    // A context job may use a different deployment for each requested window.
    if(job.mode==='context'&&row.metrics){
      for(const target of job.tiers){
        const tier=row.metrics.context?.find(t=>t.target===target);
        const prefix=tierName(target)+' ';
        values.push([prefix+'状态',status[tier?.status]||tier?.status||'未记录']);
        if(tier?.runtime)values.push(...fields(tier.runtime).map(([k,v])=>[prefix+k,v]));
        else if(tier?.reason)values.push([prefix+'说明',tier.reason]);
      }
    }
    return [...values,['驱动',h.driver],['CPU',h.cpu]].filter(([,v])=>v!=null&&v!=='');
  }
  const runtimeText = (row,job) => runtimeFields(row,job).map(([k,v])=>k+' '+v).join(' · ');
  const source = j => j.imported?'<span class="b-badge">导入</span>':'';
  const modelLabel = (r,j,showDevice=false,showTiers=false) => `<div class="b-model"><b>${escape(r.name)}</b>
    <small>${escape([showDevice&&hardwareName(j.profile),r.engine,r.quant].filter(Boolean).join(' · '))} ${j?source(j):''}</small>
    ${j&&(!j.demo&&j.mode!=='context'||showTiers)?`<small>${escape(runtimeText(r,j)||'未记录运行参数')}</small>`:''}</div>`;
  const badge = s => `<span class="b-badge" data-state="${escape(s)}">${escape(status[s] || s)}</span>`;
  const canAct = (d,profile) => !d.demo && d.detected === profile && d.models.length>0 && !d.active;
  const viewer = d => !d.integrated && !d.models.length;
  const table = (heads,body) => `<div class="b-scroll"><table><thead><tr>${heads.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const stats = [
    ['loadMs','加载 ms',0,-1],['ttftMs','首 token ms',0,-1],
    ['tps','生成 t/s',1,1],['promptTps','输入 t/s',1,1],['vramMiB','显存 GiB',2,-1],
    ['ramMiB','内存 GiB',2,-1],['gpuPct','GPU %',1,0],['success','成功率 %',1,1]
  ];
  const sensors = [
    ['tokensPerJ','能效 tokens/J',4,1],['whPer1k','每千 token 耗电 Wh',4,-1],
    ['energyWh','估算耗电 Wh',4,0],['avgPowerW','平均功耗 W',1,-1],['peakPowerW','采样峰值 W',1,-1],
    ['avgTempC','平均温度 °C',1,0],['peakTempC','最高温度 °C',1,0],
    ['powerSamples','功耗样本',0,0],['tempSamples','温度样本',0,0],['coveragePct','功耗覆盖率 %',2,0]
  ];
  const powerSource = row => ({instant:'瞬时采样',draw:'驱动功耗',mixed:'混合来源'})[row.metrics?.powerSource] || '—';
  const usageFields=[
    ['totalTokens','合计',0],['inputTokens','输入',0],['tokens','输出',0],['cachedTokens','缓存输入',0],
    ['uncachedTokens','未缓存输入',0],['reasoningTokens','思考',0],['avgTokens','平均每次',1],['cachePct','缓存命中率 %',1]
  ];
  const countTokens=n=>Number.isFinite(n)?n.toLocaleString('zh-CN'):'—';
  const energyLabel='计入能效的输出 token';
  const totalOutputLabel='输出 token（含失败和重试）';
  const energyNote='能效仅统计最终成功请求的输出 token 和对应耗能。用量包含有记录的失败和重试，不能直接用于计算能效。旧报告缺少能效计数时显示“未记录”。';
  const energyCount=row=>metric(row,'energyTokens')??(metric(row,'tokensPerJ')>0?'未记录':'未计入');
  const energyDisplay=row=>{
    const n=energyCount(row);
    return Number.isFinite(n)?countTokens(n):n;
  };
  const usageLabel=(mode,key,label)=>key==='cachePct'?label:mode==='performance'&&key==='tokens'?totalOutputLabel:label+' token';
  const coverageKey=k=>k==='avgTokens'?'totalTokens':k==='cachePct'?'uncachedTokens':k;
  const coverage=(u,k='totalTokens')=>u?.requests?`${u.counts[coverageKey(k)]}/${u.requests}`:'—';
  function usageValue(u,k,n=0){
    const value=u?.[k];
    if(!Number.isFinite(value))return '—';
    const partial=u.counts[coverageKey(k)]<u.requests;
    const label=n?fmt(value,n):countTokens(value);
    return label+(partial?' *':'');
  }
  // Recorded entries include failed requests. Only scored attempts are
  // complete for Harness, even when every SQLite key already exists.
  function progressText(job,rows=job.rows) {
    const recorded=rows.reduce((n,r)=>n+r.done,0),total=rows.reduce((n,r)=>n+r.total,0);
    if (job.mode!=='harness' || !job.groups) return recorded+'/'+total;
    const scored=rows.reduce((n,r)=>n+Object.values(r.metrics?.harness?.groups||{})
      .reduce((sum,g)=>sum+g.done,0),0);
    if (scored===recorded) return recorded+'/'+total;
    return '已记录 '+recorded+'/'+total+' · 已评分 '+scored+' · 待重试 '+(recorded-scored);
  }
  function jobTokens(job){
    let total=0,count=0,requests=0;
    for(const r of job.rows){
      const u=r.metrics?.usage;
      requests+=u?.requests??r.done;
      if(Number.isFinite(u?.totalTokens)){total+=u.totalTokens;count+=u.counts.totalTokens}
    }
    return count?`${countTokens(total)} token${count<requests?'（部分）':''}`:'';
  }
  function metric(row,key) {
    const n=row.metrics?.[key];
    return Number.isFinite(n)?(key.endsWith('MiB')?n/1024:n):null;
  }
  function heat(x){
    if (!Number.isFinite(x)) return '<td>—</td>';
    const color=x>=70?'#52e5c9':x>=40?'#edc476':'#fa858f';
    return `<td><span class="b-heat" style="--cell:${color};--alpha:${Math.round(8+Math.abs(50-x)*0.45)}%">${fmt(x)}</span></td>`;
  }
  // Different challenge versions and decoding budgets never compete in a single ranking.
  function candidates(d,protocolKey,profiles,energyOnly=false) {
    const found = new Map();
    for (const job of d.jobs) {
      if (!profiles.includes(job.profile) || protocol(job)!==protocolKey) continue;
      for (const row of job.rows) {
        if (row.status!=='completed') continue;
        if (energyOnly && !(job.mode==='performance' && metric(row,'tokensPerJ')>0)) continue;
        const config=JSON.stringify([job.profile,row.model,runtimeFields(row,job)]);
        const key=energyOnly?config+'|'+row.metrics?.powerSource:config;
        if (!found.has(key) || found.get(key).job.created<job.created) found.set(key,{job,row,key,config});
      }
    }
    return Array.from(found.values());
  }
  function compareDesc(a,b){return (b??-Infinity)-(a??-Infinity)}
  function rankedEnergy(entries){
    entries.sort((a,b)=>compareDesc(metric(a.row,'tokensPerJ'),metric(b.row,'tokensPerJ')));
    let place=0;
    return entries.map((entry,i)=>{
      if (!i||metric(entry.row,'tokensPerJ')!==metric(entries[i-1].row,'tokensPerJ')) place=i+1;
      return {...entry,place};
    });
  }
  function plotRadar(list,categories) {
    if (!list.length || !categories.length) return '';
    const point=(i,r) => {
      const angle=2*Math.PI*i/categories.length;
      return [235+Math.sin(angle)*r,172-Math.cos(angle)*r];
    };
    const polygon=(getRadius,color,opacity,width) => `<polygon points="${categories.map((c,i)=>point(i,getRadius(c)).join(',')).join(' ')}"
      stroke="${color}" fill="${color}" fill-opacity="${opacity}" stroke-width="${width}"/>`;
    return `<svg class="b-radar" viewBox="0 0 470 346" role="img" aria-label="分类能力雷达图，数据见下表">
      ${[1,.75,.5,.25].map(x=>polygon(()=>120*x,'#364459',.07,1)).join('')}
      ${categories.map((c,i)=>{
        const [x,y]=point(i,143), [x2,y2]=point(i,120);
        return `<path stroke="#364459" d="M235 172L${x2} ${y2}"/><text x="${x}" y="${y+4}" fill="#c9d5e6" text-anchor="${x>240?'start':x<230?'end':'middle'}">${escape(c.name)}</text>`;
      }).join('')}
      ${list.map(({row},i)=>polygon(c=>(row.categories?.[c.id]??0)*1.2,colors[i],.09,2)).join('')}
    </svg>`;
  }
  function speedChart(list) {
    const lines=list.map(({row})=>row.metrics?.scenarios||[]);
    const labels=[...new Set(lines.flatMap(line=>line.map(s=>s.target)))].sort((a,b)=>a-b);
    const measured=lines.flatMap(line=>line.map(s=>s.speed?.median)).filter(Number.isFinite);
    if(labels.length<2||measured.length<2) return '';
    const max=Math.max(1,Math.ceil(Math.max(...measured)*1.05));
    const pos=i=>45+i*405/(labels.length-1);
    const curves=lines.map((line,index)=>{
      let previous=null;
      return labels.map((target,i)=>{
        const speed=line.find(s=>s.target===target)?.speed,value=speed?.median;
        if (!Number.isFinite(value)) {previous=null;return ''}
        const x=pos(i),y=160-135*value/max,color=colors[index%colors.length];
        const segment=previous?`<path d="M${previous} L${x} ${y}" fill="none" stroke="${color}" stroke-width="1.8"/>`:'';
        previous=[x,y].join(' ');
        return segment+`<circle cx="${x}" cy="${y}" r="3.7" fill="${color}">
          <title>${escape(list[index].row.name)} · ${target} · ${fmt(value)} t/s · 有效样本 ${fmt(speed.n,0)}/${fmt(list[index].job.repeats,0)}</title></circle>`;
      }).join('');
    }).join('');
    return `<svg class="b-curve" role="img" aria-label="不同目标输入档位下的生成速度中位数" viewBox="0 0 490 191">
      <text x="6" y="12">生成速度（tokens/s）</text>
      ${[0,.25,.5,.75,1].map(v=>`<path d="M45 ${160-v*135}H450" stroke="#364459"/>
        <text x="39" y="${164-135*v}" text-anchor="end">${fmt(max*v,1)}</text>`).join('')}
      ${labels.map((n,i)=>`<text x="${pos(i)}" y="179" text-anchor="middle">${n>=1024?n/1024+'K':n}</text>`).join('')}
      ${curves}</svg>`;
  }

  // The two lanes share elapsed request time. A missing reading breaks its own line.
  // Keep extrema when many samples fall into the same horizontal pixel.
  function telemetryChart(answers){
    const series=[];
    let duration=0,session,lastEnd;
    for(const {status,telemetry:t} of answers) {
      if(status!=='ok'||!t||!Number.isFinite(t.durationMs)||t.durationMs<=0) continue;
      if(t.session!==session||t.startMs<lastEnd||t.startMs>lastEnd+2000) series.push([duration,null,null]);
      for(const [offset,power,temp] of t.samples) series.push([duration+offset,power,temp]);
      session=t.session;
      lastEnd=t.startMs+t.durationMs;
      duration+=t.durationMs;
    }
    if(!duration||!series.length) return '';
    const axis=ms=>duration<=180000?fmt(ms/1000,1)+'s':fmt(ms/60000,1)+'min';
    const x=ms=>52+444*ms/duration;
    function lane(col,label,top,color){
      let lo=Infinity,hi=-Infinity,previous=null,segment=0;
      const bins=new Map();
      for(const sample of series){
        const ms=sample[0],v=sample[col];
        if(!Number.isFinite(v)){previous=null;continue}
        if(previous===null||ms-previous>2000) segment++;
        previous=ms;
        lo=Math.min(lo,v);hi=Math.max(hi,v);
        const bin=Math.floor(x(ms)),point={ms,v,segment};
        const b=bins.get(bin);
        if(!b) bins.set(bin,{min:point,max:point});
        else if(v<b.min.v) b.min=point;
        else if(v>b.max.v) b.max=point;
      }
      if(!bins.size)return '';
      const pad=Math.max(1,(hi-lo)*.1);
      const min=Math.floor(lo-pad),max=Math.ceil(hi+pad);
      const y=v=>top+64*(max-v)/(max-min);
      const ticks=[min,(min+max)/2,max].map(v=>
        `<path d="M52 ${y(v)}H496" stroke="#364459"/><text x="45" y="${y(v)+4}" text-anchor="end">${fmt(v)}</text>`).join('');
      let path='',dots='',last;
      for(const {min:a,max:b} of bins.values()){
        for(const p of a===b?[a]:a.ms<=b.ms?[a,b]:[b,a]){
          const cx=fmt(x(p.ms)),cy=fmt(y(p.v));
          path+=(p.segment===last?'L':'M')+cx+' '+cy;
          dots+=`<circle cx="${cx}" cy="${cy}" r="${bins.size<80?2.8:1.4}"><title>${axis(p.ms)} · ${label} ${fmt(p.v)}</title></circle>`;
          last=p.segment;
        }
      }
      return `<text x="52" y="${top-14}" style="fill:${color}">${label}</text>${ticks}
        <path d="${path}" stroke="${color}" stroke-width="1.6" fill="none"/><g fill="${color}">${dots}</g>`;
    }
    const power=lane(1,'GPU 功耗（W）',26,colors[0]);
    const temp=lane(2,'GPU 温度（°C）',power?136:26,colors[2]);
    if(!power&&!temp)return '';
    const bottom=power&&temp?220:110;
    return `<svg class="b-curve" viewBox="0 0 524 ${bottom+6}" role="img" aria-label="显卡功耗和温度随累计请求时间的变化">
      ${power}${temp}${[0,.25,.5,.75,1].map(f=>
        `<text x="${x(duration*f)}" y="${bottom}" text-anchor="middle">${axis(duration*f)}</text>`).join('')}
    </svg>`;
  }

  let detach;
  function unmount() { detach?.(); detach=null; }
  function mount(container,api,toast=()=>{},startDemo=false,onModeChange=()=>{}) {
    unmount();
    container.innerHTML='<div class="bench"><div class="b-shell"><div class="b-empty" role="status">正在读取本地评测记录…</div></div><dialog aria-labelledby="b-dialog-title"></dialog></div>';
    const root=container.querySelector('.bench'), shell=root.querySelector('.b-shell'), dialog=root.querySelector('dialog');
    const $=s=>root.querySelector(s);
    const call=(path,data,preview=d?.demo??startDemo)=>{
      if(preview&&data!==undefined) throw Error('演示模式只读');
      return api('/api/bench/'+(preview?'demo/':'')+path,data);
    };
    const demoReports=new Map();
    const demoTag='<span class="b-demo-tag">模拟数据</span>';
    let curveModel,realView;
    let d,profile,page='rank',mode='standard',key='',timer,liveExpiry,busy=false,alive=true,ticket=0,modalTicket=0;
    let bank,library='standard',category='',search='',limit=20,questionType='',bankGroup='',histAll=false;
    const archives=new Map();
    const supported=v=>v===d.version||d.versions?.includes(v);
    const versionLabel=j=>(j.version===d.version?'':'旧版 ')+j.version;
    const params=(j,matrix=false,brief=false)=>[
      j.mode==='harness'&&groupLabel(j),j.mode==='harness'&&'DSH '+(j.dshVersion||'版本未记录'),
      !(brief&&j.mode==='harness')&&(brief&&j.suiteVersion?'v'+j.version.split('-')[0]:versionLabel(j)),
      !(brief&&j.mode==='harness')&&(brief&&j.suiteVersion?j.suiteVersion.split('-').at(-1):j.suiteVersion),
      j.demo?'模拟数据':j.source==='external'?'外部服务 · GPU 使用未核验':'工作台',
      j.mode==='context'?(matrix?'分档测试':j.tiers.map(tierName).join(' / ')):tierName(j.ctx),
      !(brief&&j.mode==='harness')&&(j.thinking?'思考开':'思考关'),j.timeout+'s',j.mode==='performance'?'×'+j.repeats:''
    ].filter(Boolean).join(' · ');
    const legacy=v=>v.startsWith('1.0-');
    const successNote=j=>legacy(j.version)?'旧版成功率仅按每题或每次测试的最终结果计算。':'成功率按全部请求计算，含重试。';
    let custom=null,sort='score',perfSort='tps',dshSort='score',selected=new Set(),cross=false,energyOnly=false;
    const weights=()=>custom||Object.fromEntries(d.categories.map(c=>[c.id,c.weight]));
    const weightTotal=()=>Object.values(weights()).reduce((x,y)=>x+y,0);
    function score(row) {
      if (!custom || !Number.isFinite(row.score)) return row.score;
      if (d.categories.some(c=>!Number.isFinite(row.categories?.[c.id]))) return null;
      return d.categories.reduce((x,c)=>x+custom[c.id]*row.categories[c.id],0)/weightTotal();
    }
    function getJobs(){
      return d.jobs.filter(j=>j.profile===profile).sort((a,b)=>b.created.localeCompare(a.created));
    }
    function rows(both=false){
      return candidates(d,key,both?d.profiles.map(p=>p.id):[profile]);
    }
    function contextRows(){
      return getJobs().filter(j=>j.mode==='context'&&protocol(j,true)===key)
        .flatMap(job=>job.rows.map(row=>({job,row})));
    }
    function energyRows(both=false){
      return rankedEnergy(candidates(d,key,both?d.profiles.map(p=>p.id):[profile],true));
    }
    // Render and export use the same ordering, including active sort buttons and weights.
    function orderedRows(){
      if(page==='energy')return energyRows();
      const list=rows();
      let value;
      if(page==='harness'){
        const field=dualScores(list[0]?.job)?dshSort:'score';
        value=r=>r[field];
      }else if(page==='rank')value=score;
      else if(page==='matrix')value=sort==='score'?score:r=>r.categories?.[sort];
      else if(page==='local')value=r=>r.score;
      else if(page==='perf'){
        const dir=stats.find(s=>s[0]===perfSort)?.[3]||1;
        value=r=>{const n=metric(r,perfSort);return n===null?null:n*dir};
      }else return list;
      return list.sort((a,b)=>compareDesc(value(a.row),value(b.row)));
    }
    function show(title,content){
      ++modalTicket;
      if (!alive) return;
      delete dialog.dataset.job;
      dialog.innerHTML=`<div class="b-flex b-between"><h2 id="b-dialog-title">${escape(title)} ${d.demo?demoTag:''}</h2>
        ${btn('close','','close','','b-flat','aria-label="关闭"')}</div>
        <div class="b-modal-body">${content}</div><div role="alert" class="b-error"></div>`;
      if (!dialog.open) dialog.showModal();
      dialog.scrollTop=0;
    }
    function close(){++modalTicket;dialog.close()}
    function error(err) {
      if (!alive) return;
      if (dialog.open) {
        const box=dialog.querySelector('[role="alert"]');
        box.textContent=err.message;box.scrollIntoView({block:'nearest'});
      } else toast(err.message,true);
    }
    function controls() {
      const jobs=getJobs().filter(j=>j.mode===mode);
      const configs=new Map(jobs.map(j=>[protocol(j,page==='context'),params(j,page==='context',true)]));
      if (!configs.has(key)) key=configs.keys().next().value||'';
      const choices=Object.entries(modes).filter(([v])=>page==='usage'||abilities[v]||page==='compare'&&['performance','harness'].includes(v));
      return `<div class="b-flex b-controls">
        ${['perf','energy','local','context','harness'].includes(page)?'':`<select aria-label="测试模式" data-b-change="mode">${options(choices,mode)}</select>`}
        ${configs.size?`<select aria-label="评测参数与版本" title="${escape(params(jobs.find(j=>protocol(j,page==='context')===key),page==='context'))}" data-b-change="protocol">${options([...configs],key)}</select>`:''}
        ${abilities[mode]&&page!=='usage'?btn('weights',custom?'自定义权重':'调整权重','weights','','b-flat'):''}
        ${page!=='compare'?btn('csv',d.demo?'模拟 CSV':'CSV','save','','b-flat',(page==='context'?contextRows():page==='energy'?energyRows():rows()).length?'':'disabled'):''}
      </div>`;
    }
    function device(p) {
      const current=p.id===profile,local=p.id===d.detected, jobs=d.jobs.filter(j=>j.profile===p.id);
      const count=jobs.filter(j=>j.rows.some(r=>r.status==='completed')).length;
      return `<button type="button" data-b-action="device" data-v="${escape(p.id)}" class="b-device" aria-pressed="${current}" title="${escape(p.name)}">
        <span class="b-chip">${icon(p.id==='4070-laptop'?'laptop':'desktop',27)}</span>
        <span class="b-machine"><strong>${hardwareName(p.id)}</strong><small>${hardwareLabel(p.id)} · ${count} 份成绩</small></span>
        ${local?'<span class="b-local">本机</span>':''}
      </button>`;
    }
    function liveReading(){
      const live=d.live;
      if(!live) return '';
      const phase={loading:'加载中',warmup:'预热中',preparing:'校准材料中',running:'测量中'}[live.phase]||'监测中';
      const fresh=Number.isFinite(live.ageMs)&&live.ageMs<=2500;
      const value=(v,unit)=>fresh&&Number.isFinite(v)?fmt(v)+' '+unit:'—';
      return `<span class="b-live" title="${escape(d.models.find(m=>m.id===live.model)?.name)}">${icon('energy')}${phase}
        <span>GPU 功耗 <b>${value(live.powerW,'W')}</b></span>
        <span>温度 <b>${value(live.tempC,'°C')}</b></span></span>`;
    }
    function updateLive(){
      for(const node of root.querySelectorAll('[data-b-live]'))node.innerHTML=liveReading();
    }
    function notice(){
      if(d.demo) return `<div class="b-ribbon b-demo-notice b-flex" role="status">${demoTag}<span>虚拟模型与模拟读数 · 不调用推理服务，不写入正式评测记录</span></div>`;
      const job=d.jobs.find(j=>j.id===d.active);
      if (job) {
        const active=job.rows.find(r=>r.status==='running');
        const remaining=(active?.total-active?.done)*active?.metrics.elapsedMs;
        return `<div class="b-ribbon b-flex">${badge(job.status)}
        <span>${hardwareName(job.profile)} · ${modes[job.mode]} · ${escape(job.mode==='harness'?groupLabel(job):versionLabel(job))}　${escape(progressText(job))}</span>
        <span data-b-live>${liveReading()}</span><small>${jobTokens(job)}</small>
        ${meter(job.done,job.total)}${Number.isFinite(remaining)&&remaining>0&&!['performance','context'].includes(job.mode)?`<small>当前配置约余 ${Math.ceil(remaining/60000)} 分钟</small>`:''}
        ${btn('job','查看任务','next',job.id,'b-flat')}</div>`;
      }
      return '';
    }
    function draw() {
      if (!alive||!d) return;
      const hideControl=page==='history'||page==='bank';
      const lock=!canAct(d,profile);
      const reason=d.active?'当前有未结束的任务':viewer(d)?'浏览模式 · 可查阅题库及导入报告':!d.detected?'未匹配到已配置的显卡':profile!==d.detected?'请切回本机显卡新建任务':!d.models.length?'未连接本地模型':'';
      const tabs=Object.entries(pages).map(([id,name])=>btn('page',name,id,id,'',`aria-pressed="${id===page}"`)).join('');
      const filters=hideControl?'':controls();
      shell.innerHTML=`<div class="b-top">
        <div class="b-devices" role="group" aria-label="显卡分榜">${d.profiles.map(device).join('')}</div>
        <div class="b-utilities">
          <div class="b-flex">
            ${d.offlineDemo?'<b>4 个虚拟模型</b>':btn('demo',d.demo?'退出演示':'演示模式','demo','','b-demo-switch',d.active?'disabled title="请先等待当前任务结束"':'')}
            ${d.demo?'':btn('refresh','','refresh','','b-flat','aria-label="刷新" title="刷新"')+
              btn('import','导入','open')+btn('exports','导出','save')+btn('start','新建评测','add','','b-primary',lock?'disabled':'')}
          </div>
          <small>${d.demo?'只读演示 · 两台设备':escape(reason||(d.integrated?'工作台':'外部服务 · GPU 使用未核验')+' · '+d.models.length+' 个本地配置')}</small>
        </div>
      </div>
      ${notice()}
      <div class="b-sections" role="group" aria-label="评测页面">${tabs}</div>
      <div class="b-flex b-between b-title"><h2>${pages[page]}</h2>${filters}</div>
      ${({rank:ranking,matrix,local:localTable,context:contextTable,harness:harnessTable,perf:performanceTable,energy:energyTable,usage:usageTable,compare,history,bank:libraryView})[page]()}
      <div class="b-foot">${d.demo?'演示模式 · 模拟数据':escape(d.gpu||(viewer(d)?'未连接推理服务':'未识别本机显卡'))} <span>当前题库 ${escape(d.version)} · 本地评测</span></div>`;
      if(d.demo&&page==='energy') drawDemoCurves();
    }

    function notes() {
      const job=d.jobs.find(j=>protocol(j)===key);
      return `<p class="b-caption">${hardwareName(profile)} · ${modes[mode]}。同一版本、相同参数下，每种运行配置只展示最近一次完整成绩。${job&&mode==='performance'?successNote(job):''}${custom&&abilities[mode]?'按自定义权重计算，原始报告保持原分。':''}</p>`;
    }
    function modelLink({row,job},withUsage=false) {
      const u=row.metrics?.usage;
      return `<button class="b-link" type="button" data-b-action="answers" data-v="${escape(job.id)}" data-model="${escape(row.model)}">
        ${modelLabel(row,job,false,page==='usage'&&job.mode==='context')}${withUsage&&u?.totalTokens!=null?`<small class="b-row-usage">${usageValue(u,'totalTokens')} token</small>`:''}</button>`;
    }
    function categoryPanel() {
      const w=weights(),max=Math.max(...Object.values(w));
      return `<section class="b-card b-padding">
        <div class="b-flex b-between"><h3>能力权重</h3><small>${custom?'自定义':'默认'} · 100%</small></div>
        <div class="b-splitbar" aria-hidden="true">${d.categories.map((c,i)=>
          `<i style="flex:${w[c.id]};background:hsl(${168+i*10} 68% 68%)"></i>`).join('')}</div>
        <div class="b-weights">${d.categories.map((c,i)=>
          `<button type="button" class="b-weight" data-b-action="category" data-v="${escape(c.id)}" style="--accent:hsl(${168+i*10} 68% 68%)">
            <span>${escape(c.name)}</span>${meter(w[c.id],max)}<b>${fmt(100*w[c.id]/weightTotal(),0)}%</b></button>`).join('')}</div>
        <p class="b-caption">点选分类查看当前题库，旧版原题请在答卷内查看。实战与视觉专项单独列出，暂不合成综合分。</p>
      </section>`;
    }
    function rankRows(list) {
      const val=score;
      let place=0;
      return list.map((v,i)=>{
        const x=val(v.row);
        if (i===0||x!==val(list[i-1].row)) place=i+1;
        return `<div class="b-ranked">
          <span class="b-rank" data-rank="${place}">${Number.isFinite(x)?String(place).padStart(2,'0'):'—'}</span>
          ${modelLink(v,true)}${meter(x)}<strong>${fmt(x)}</strong>
          ${btn('select',selected.has(v.key)?'已选':'对比','',''+v.key,'b-flat',`aria-pressed="${selected.has(v.key)}"`)}
        </div>`;
      }).join('');
    }
    function ranking() {
      const list=orderedRows();
      const waiting=d.models.filter(m=>d.detected===profile&&!list.some(x=>x.row.model===m.id));
      return `<div class="b-grid"><section class="b-card b-ranking">
        <div class="b-flex b-between b-padding"><h3>能力得分 <small>满分 100</small></h3>
          ${selected.size?btn('page',`查看对比 · ${selected.size}`,'compare','compare','b-secondary'):
            `<small>${list.length} 个配置上榜</small>`}</div>
        ${list.length?rankRows(list):empty('暂无完整成绩',profile===d.detected?'可先浏览题库，或新建 20 题的快速测试。':'可导入这台设备的评测报告，两款显卡的成绩分开保存。')}
        ${!list.length&&!waiting.length?`<div class="b-flex b-center">${btn('page','浏览题库','bank','bank','b-secondary')}${btn('import','导入报告','open')}</div>`:''}
        ${waiting.length?`<div class="b-waiting">
          <div class="b-flex b-between"><h3>待测配置 <small>${waiting.length}</small></h3>
          ${btn('page','查看题库','bank','bank','b-flat')}</div>
          ${waiting.map(m=>`<div class="b-flex b-between b-line">${modelLabel(m)}<small>未上榜</small></div>`).join('')}
        </div>`:''}
        ${notes()}
      </section>${categoryPanel()}</div>${scatter(list,'tps','能力分与生成速度','生成速度（tokens/s）','vramMiB','能力分与显存','显存（GiB）')}`;
    }
    function scatter(list,...spec) {
      const cards=[];
      for(let i=0;i<spec.length;i+=3){
        const [name,title,axis]=spec.slice(i,i+3);
        const data=list.map(({row,job},index)=>({
          x:metric(row,name), y:score(row), name:row.name+' · '+runtimeText(row,job), index
        })).filter(v=>Number.isFinite(v.x)&&Number.isFinite(v.y));
        if (!data.length) continue;
        const max=Math.max(1,Math.ceil(Math.max(...data.map(v=>v.x))*1.1));
        cards.push(`<section class="b-card b-padding"><h3>${title}</h3>
          <svg viewBox="0 0 400 214" role="img" aria-label="${title}，纵轴为能力分，横轴为${axis}">
            ${[0,25,50,75,100].map(v=>`<path stroke="#364459" d="M34 ${173-v*1.56}H378"/>
            <text x="27" y="${177-v*1.56}" text-anchor="end">${v}</text><text x="${34+v*3.44}" y="190" text-anchor="middle">${fmt(max*v/100,1)}</text>`).join('')}
            ${data.map(p=>`<g transform="translate(${34+p.x/max*344} ${173-p.y*1.56})">
              <title>${escape(p.name)} · ${fmt(p.y)} 分 · ${fmt(p.x)}</title>
              <circle r="5" fill="${colors[p.index%4]}"/><text x="7" y="-4">${p.index+1}</text></g>`).join('')}
            <text x="205" y="210" text-anchor="middle">${axis}</text>
          </svg><small>图中编号对应榜单行序，悬停查看详情。</small></section>`);
      }
      return cards.length?`<div class="b-duo">${cards.join('')}</div>`:'';
    }
    function matrix(){
      const list=orderedRows();
      const fields=[['score','能力分'],...d.categories.map(c=>[c.id,c.name])];
      const heads=['模型',...fields.map(([id,name])=>btn('sort',name+(sort===id?' ↓':''),'',id,'b-flat'))];
      return `<section class="b-card">
        ${list.length?table(heads,list.map(item=>`<tr><td>${modelLink(item)}</td>${heat(score(item.row))}
          ${d.categories.map(c=>heat(item.row.categories?.[c.id])).join('')}</tr>`).join('')):
          empty('还没有分类成绩','完成能力测试后，可按任意分类排序并查看单题答卷。','matrix')}
        ${notes()}
      </section>`;
    }
    function localTable(){
      const list=orderedRows();
      const heads=['模型','实用分 / 100','答对 / 总题','首 token ms','生成 t/s','输入 token','输出 token','总 token'];
      const lines=list.map(item=>{
        const r=item.row,u=r.metrics?.usage;
        return `<tr><td>${modelLink(item)}</td><td><strong>${fmt(r.score)}</strong>${meter(r.score)}</td>
          <td>${Number.isFinite(r.score)?fmt(r.score*r.total/100,0):'—'}/${fmt(r.total,0)}</td><td>${fmt(metric(r,'ttftMs'),0)}</td><td>${fmt(metric(r,'tps'))}</td>
          <td>${usageValue(u,'inputTokens')}</td><td>${usageValue(u,'tokens')}</td><td>${usageValue(u,'totalTokens')}</td></tr>`;
      }).join('');
      return `<section class="b-card b-local-results">
        <div class="b-flex b-between b-padding"><p>20 道本地任务等权计分，满分 100 分，独立于能力总榜。</p>
          ${btn('category','查看实用题','bank','','b-flat')}</div>
        ${lines?table(heads,lines):empty('暂无本地实用成绩','选择「本地实用」完成评测或导入对应报告。','local')}
        ${notes()}${usageNote()}</section>`;
    }
    function dshStatus(){
      if(d.demo)return '<span class="b-demo-tag">模拟 DSH 会话</span>';
      const ok=d.dsh?.available;
      return `<span class="b-badge" data-state="${ok?'ok':'unsupported'}">${ok?'本机 DSH 已就绪':'未检测到兼容的 DSH'} ${escape(d.dsh?.version)}</span>`;
    }
    function harnessNote(job,groups){
      const archived=isArchivedHarness(job);
      if(isControl(job))return (archived?'旧版加赛按原规则单独排名。':'')+
        controlNote+controlChecks(controlRevision(job))+trialsNote(job.repeats);
      const revision=harnessRevision(job);
      if(revision<3)return job.groups?'旧版 v2 按原分组独立排名。该版本只做静态检查。':'旧版 12 题按原规则计分，单独排名。';
      return [
        archived&&`旧版 v${revision} 按原规则单独排名。`,
        revisionRules(revision,groups),
        dualScores(job)&&trialsNote(job.repeats)+limitNote,
        groups.includes('dialogue')&&'多轮对话每题 3 轮，逐轮判分。',
        groups.includes('repair')&&'自主修复要求先取得失败诊断，再改动文件并复检。',
        groups.includes('project')&&projectNote,
        revision>=5&&harnessRules(groups),
        revision>=4&&groups.some(g=>['dialogue','project'].includes(g))&&unlockNote,
        hasEdits(groups)&&acceptanceNote(job)
      ].filter(Boolean).join('');
    }
    function harnessTable(){
      const selected=getJobs().find(j=>protocol(j)===key);
      const control=isControl(selected),toolFields=harnessFields(selected).slice(3);
      const dual=dualScores(selected),repeated=dual&&selected.repeats>1;
      const metricName=dual?dshSort:'score';
      const list=orderedRows();
      const groups=selectedGroups(selected);
      const note=harnessNote(selected,groups);
      const hasRuntime=!control&&list.some(({row})=>row.metrics?.harness?.runtime?.checked>0);
      const scores=dual?[['score','严格分'],['practicalScore','实用分']].map(([id,label])=>
        btn('dsh-sort',label+(id===metricName?' ↓':''),'',id,'b-flat',`aria-pressed="${id===metricName}"`)):['任务分 / 100'];
      const heads=['模型',...scores,...groups.map(g=>harnessGroups[g]),...(hasRuntime?['运行验收']:[]),'模型调用','工具调用','总 token'];
      const lines=list.map(item=>{
        const {row:r,job}=item,u=r.metrics?.usage,h=r.metrics?.harness;
        const rt=h?.runtime;
        const cells=groups.map(g=>{
          const m=groupResult(r,g);
          if(!m||!m.total||!Number.isFinite(m.passed))return '<td>—</td>';
          const ratio=metricName==='practicalScore'?m.practicalScore/100:m.passed/m.total;
          return `<td><button type="button" class="b-dsh-cell" data-b-action="answers" data-v="${escape(job.id)}"
            data-model="${escape(r.model)}" data-group="${g}" data-band="${ratio>=.75?'high':ratio>=.5?'mid':'low'}"
            aria-label="${escape(r.name)} · ${harnessGroups[g]}答卷，${fmt(m.passed,0)} / ${fmt(m.total,0)} 题通过${dual?'，实用分 '+fmt(m.practicalScore,2):''}">
            ${dual?`<span>${m.passed}/${m.total}</span><small>${fmt(m.practicalScore,2)}</small>`:
              `${fmt(m.passed,0)}<small>/ ${fmt(m.total,0)}</small>`}</button></td>`;
        }).join('');
        return `<tr><td>${modelLink(item)}</td>
          <td><strong>${fmt(r.score,dual?2:1)}</strong><small class="b-dsh-count">${fmt(h?.passed,0)} / ${fmt(r.total,0)} 题</small></td>
          ${dual?`<td><strong class="b-practical">${fmt(r.practicalScore,2)}</strong>${meter(r.practicalScore)}</td>`:''}
          ${cells}${hasRuntime?`<td>${rt?.checked?`${fmt(rt.passed,0)} / ${fmt(rt.checked,0)}<small class="b-dsh-count">${fmt(rt.cases,0)} 个隐藏用例</small>`:'—'}</td>`:''}
          <td>${fmt(h?.turns,0)}</td>
          <td>${fmt(h?.toolCalls,0)}<small class="b-dsh-count">${fmt(h?.toolErrors,0)} 次错误</small></td>
          <td>${usageValue(u,'totalTokens')}</td></tr>`;
      }).join('');
      const details=list.map(item=>`<tr><td>${modelLink(item)}</td>
          ${toolFields.map(([k])=>`<td>${fmt(item.row.metrics?.harness?.[k],0)}</td>`).join('')}
          ${['inputTokens','tokens','totalTokens'].map(k=>`<td>${usageValue(item.row.metrics?.usage,k)}</td>`).join('')}</tr>`).join('');
      const stability=repeated?table(['模型','评分',...Array.from({length:selected.repeats},(_,i)=>`第 ${i+1} 次`),'均分','最低分','最高分','标准差'],
        list.map(item=>stabilityRows(item.row,modelLink(item))).join('')):'';
      const reasons=dual?list.map(item=>`<tr><td>${modelLink(item)}</td><td class="b-breakdown">${escape(failureText(item.row.metrics.harness)||'全部通过')}</td></tr>`).join(''):'';
      return `<section class="b-card b-local-results b-dsh-results${dual?' b-dual':''}">
        <div class="b-flex b-between b-padding">
          <div class="b-flex"><h3>${control?harnessGroups.control:'端到端任务'} · ${groups.length*groupSize} 题</h3>${dshStatus()}</div>
          <div class="b-flex">${control?'':btn('category',`查看 v${currentHarness} 任务`,'bank','','b-flat')}
            ${btn('category','查看控制加赛题 v'+currentControl,'bank','','b-flat','data-library="control"')}</div>
          <p>${dual?(control?controlScoring:scoringNote)+'点击分数列名切换排序。分组上行是严格通过数，下行是实用均分。':
            `每组 ${groupSize} 题，按通过题数等权计分。`}点击分组成绩查看答卷。仅比较分组、版本和参数相同的最近一次完整成绩。${hasRuntime?'运行验收显示通过题数 / 实际验收题数。':''}</p>
        </div>
        ${lines?table(heads,lines)+`${stability?`<details class="b-dsh-detail"><summary>各次成绩与稳定性</summary>${stability}
          <p class="b-caption">标准差按各次得分的总体标准差计算，越小越稳定。</p></details>`:''}
          ${dual?`<details class="b-dsh-detail"><summary>未通过原因</summary>${table(['模型','主要原因与题次'],reasons)}</details>`:''}
          <details class="b-dsh-detail"><summary>工具与 Token 明细</summary>
          ${table(['模型',...toolFields.map(([,label])=>label),'输入 token','输出 token','总 token'],details)}
          ${usageNote()}</details>`:empty('暂无 DeepSeek Harness 成绩',control?'当前参数下还没有完整的加赛成绩。':`新建评测可选通用 ${groupKeys.length*groupSize} 题、单独分组或控制加赛 ${groupSize} 题，也可以导入端到端报告。`,'harness')}
        ${note?`<p class="b-caption">${note}</p>`:''}
        </section>`;
    }
    function tierCell({job,row},target){
      const t=row.metrics?.context?.find(t=>t.target===target);
      if(!t&&!job.tiers.includes(target))return '<td><small>未选择</small></td>';
      const scored=Number.isFinite(t?.score);
      const title=[t?.reason,t&&runtimeText(t,job)].filter(Boolean).join(' · ');
      return `<td><button type="button" class="b-tier" data-b-action="answers" data-v="${escape(job.id)}"
        data-model="${escape(row.model)}" data-tier="${target}" title="${escape(title||'查看分档答卷')}"
        aria-label="${escape(row.name)} ${tierName(target)} 答卷">
        <span>${scored?`<strong class="${t.score===100?'b-best':''}">${fmt(t.score)} 分</strong>`:badge(t?.status||'waiting')}</span>
        ${t?`<small>${scored?'答对 '+fmt(t.passed,0):'已核验 '+fmt(t.verified,0)}/${fmt(t.total,0)}${scored?' · 长度已核验':''}</small>
          ${t.inputTokens!=null?`<small>输入 ${countTokens(t.inputTokens)} token</small>`:''}
          ${t.ttftMs!=null||t.tps!=null?`<small>${fmt(t.ttftMs,0)} ms · ${fmt(t.tps)} t/s</small>`:''}`:''}
      </button></td>`;
    }
    function contextTable(){
      const entries=contextRows();
      const heads=['模型 / 任务',...contextTiers.map(n=>`<b>${tierName(n)}</b> <small>${countTokens(n)}</small>`)];
      const lines=entries.map(item=>`<tr><td>${modelLink(item,true)}
        <small>${date(item.job.created)}</small>${item.row.status==='completed'?'':badge(item.row.status)}</td>
        ${contextTiers.map(n=>tierCell(item,n)).join('')}</tr>`).join('');
      return `<section class="b-card b-ctx-results">
        <div class="b-flex b-between b-padding"><p>每档独立测试三段检索、跨段关联和版本冲突与缓存核算。三题输入长度都通过核验后，按答对比例计分。</p>
          ${btn('category','查看样题','bank','','b-flat')}</div>
        ${lines?table(heads,lines):empty('暂无长上下文记录','新建评测时可单独选择 128K、256K、512K 或 1M，也可以多选。','context')}
        <p class="b-caption">每行保留一次任务的原始结果，各档互不推算。服务报告的输入须达到目标的 98% 至 100% 且无截断。有预分词结果时还会核对长度。未核验的档位不计分。</p>
        <p class="b-caption">实测输入、首 token 延迟（ms）和生成速度（t/s）显示中位数。点击档位查看本档答卷，点击模型查看全部档位。</p>
      </section>`;
    }
    function contextPanel(row,job){
      if(job.mode!=='context')return '';
      const tiers=row.metrics?.context||[];
      return `<section class="b-section b-ctx-panel"><h3>分档结果</h3>
        ${table(['窗口','状态','已核验','答对 / 已核验','分数','输入 token','首 token ms','生成 t/s'],tiers.map(t=>
          `<tr><td>${tierName(t.target)}</td><td>${badge(t.status)}</td><td>${fmt(t.verified,0)}/${fmt(t.total,0)}</td>
            <td>${t.verified?fmt(t.passed,0)+'/'+fmt(t.verified,0):'—'}</td><td>${fmt(t.score)}</td>
            <td>${countTokens(t.inputTokens)}</td><td>${fmt(t.ttftMs,0)}</td><td>${fmt(t.tps)}</td></tr>`).join(''))}
        ${tiers.map(t=>{
          const details=[t.reason,t.runtime&&runtimeText(t,job)].filter(Boolean);
          return details.length?`<p class="b-caption"><b>${tierName(t.target)}</b>　${escape(details.join(' · '))}</p>`:'';
        }).join('')}
      </section>`;
    }
    function performanceTable(){
      const list=orderedRows();
      const heads=['模型',...stats.map(([id,name,,sign])=>
        btn('perf-sort',name+(id===perfSort?(sign===-1?' ↑':' ↓'):''),'',id,'b-flat'))];
      heads.push('总 token');
      return `<section class="b-card">
        ${list.length?table(heads,list.map(item=>`<tr><td>${modelLink(item)}</td>
          ${stats.map(([id,,places])=>`<td>${fmt(metric(item.row,id),places)}</td>`).join('')}<td>${usageValue(item.row.metrics.usage,'totalTokens')}</td></tr>`).join('')):
          empty('未找到性能测试记录','选择性能测试可以单独测量响应延迟、吞吐量及硬件占用。','perf')}
        ${notes()}<p class="b-caption">速率与延迟展示中位数，点选模型查看每档有效样本数。显存、内存和 GPU 利用率为整机采样峰值。缺失值以 — 表示。性能分待标定。</p>
      </section>`;
    }
    function usageNote(testMode=mode){
      if(testMode==='harness')return '<p class="b-caption">每题的每次尝试单独统计，含重试。该次尝试的所有轮次均有输入和输出计数时才计入合计。* 表示部分尝试有读数，— 表示缺测。</p>';
      return '<p class="b-caption">合计只统计同时返回输入和输出计数的请求，含有记录的失败和重试，不含预热。缓存属于输入，思考属于输出，均不重复累加。* 表示部分请求有读数，— 表示缺测。</p>';
    }
    function usageTable(){
      const list=rows();
      if(!list.length)return `<section class="b-card">${empty('暂无 Token 用量','完成评测或导入报告后，可按模型查看用量。','usage')}</section>`;
      const unit=mode==='harness'?'任务尝试':'请求';
      const heads=['模型',...usageFields.map(([,title])=>title),'完整计数 / '+unit];
      const lines=list.map(item=>{
        const u=item.row.metrics.usage;
        return `<tr><td>${modelLink(item)}</td>${usageFields.map(([k,,n])=>
          `<td title="有读数的${unit} ${coverage(u,k)}">${usageValue(u,k,n)}</td>`).join('')}<td>${coverage(u)}</td></tr>`;
      }).join('');
      const paired=list.filter(({row})=>{
        const u=row.metrics.usage;
        return u?.totalTokens>0&&u.counts.totalTokens===u.requests;
      });
      const max=Math.max(1,...paired.map(x=>x.row.metrics.usage.totalTokens));
      const bars=paired.map(item=>{
        const {inputTokens:input,tokens:out,totalTokens:total}=item.row.metrics.usage;
        return `<div class="b-usage-row">${modelLink(item)}
          <div class="b-usage-track" role="img" aria-label="输入 ${input}，输出 ${out}">
            <i style="width:${input/max*100}%"></i><i style="width:${out/max*100}%"></i></div>
          <b>${countTokens(total)}</b></div>`;
      }).join('');
      return `<section class="b-card">
        ${bars?`<div class="b-padding b-usage-bars"><div class="b-flex b-between"><h3>每个配置的总用量</h3>
        <small class="b-token-legend"><i></i>输入 <i></i>输出</small></div>${bars}</div>`:''}
        ${table(heads,lines)}${usageNote()}
        <p class="b-caption">条形图仅展示计数完整的配置。不同模型的分词方式可能不同。点击模型查看各项统计覆盖的${unit}数。</p></section>`;
    }
    function usagePanel(row,testMode){
      const u=row.metrics?.usage;
      if(!u?.requests)return '';
      return `<section class="b-section"><h3>Token 用量 <small>${coverage(u)} 次${testMode==='harness'?'任务尝试':'请求'}有完整计数</small></h3>
        <div class="b-usage-details">${usageFields.map(([k,name,n])=>
          `<div><small>${name}</small><b>${usageValue(u,k,n)}</b><small>${coverage(u,k)} 次</small></div>`).join('')}</div>
        ${usageNote(testMode)}</section>`;
    }
    function energyTable(){
      const list=orderedRows(),best=list.length?metric(list[0].row,'tokensPerJ'):null;
      if(d.demo&&!list.some(x=>x.row.model===curveModel))curveModel=list[0]?.row.model;
      const headers=['名次 · 模型','能效 tokens/J ↓','Wh / 千 token','平均 / 峰值 W','平均 / 最高 °C',
        '估算耗电 Wh',energyLabel,totalOutputLabel,...(d.demo?['报告']:['功耗 / 温度样本','功耗覆盖率','功耗来源'])];
      const lines=list.map(item=>{
        const n=(key,places=1)=>fmt(metric(item.row,key),places);
        const current=curveModel===item.row.model;
        const link=d.demo?`<button class="b-link" type="button" data-b-action="curve" data-v="${escape(item.row.model)}" aria-pressed="${current}">${modelLabel(item.row,item.job)}</button>`:modelLink(item);
        return `<tr${d.demo?` data-b-curve="${escape(item.row.model)}" class="${current?'b-picked':''}"`:''}><td><div class="b-energy-model">
          <span class="b-rank" data-rank="${item.place}">${String(item.place).padStart(2,'0')}</span>${link}
          </div></td><td><strong class="b-best">${n('tokensPerJ',4)}</strong>${meter(metric(item.row,'tokensPerJ'),best)}</td>
          <td>${n('whPer1k',4)}</td><td>${n('avgPowerW')} / ${n('peakPowerW')}</td>
          <td>${n('avgTempC')} / ${n('peakTempC')}</td><td>${n('energyWh',4)}</td>
          <td>${energyDisplay(item.row)}</td><td>${usageValue(item.row.metrics.usage,'tokens')}</td>
          ${d.demo?`<td>${btn('answers','详情','next',item.job.id,'b-flat',`data-model="${escape(item.row.model)}"`)}</td>`:
            `<td>${n('powerSamples',0)} / ${n('tempSamples',0)}</td><td>${n('coveragePct',2)}%</td><td>${escape(powerSource(item.row))}</td>`}</tr>`;
      }).join('');
      const ranked=new Set(list.map(item=>item.config));
      const ineligible=rows().filter(x=>!ranked.has(x.config));
      return `<section class="b-card b-energy">
        <div class="b-flex b-between b-padding">
          <h3>${hardwareName(profile)} ${hardwareLabel(profile)} <small>每焦耳输出 token 数，越高越好</small></h3>
          <div class="b-flex"><small>${list.length} 个配置上榜</small>${list.length?btn('page','横向对比','compare','compare','b-secondary'):''}</div>
        </div>
        ${lines?table(headers,lines):empty('暂无可排名的能效记录','运行性能测试，或导入这台设备含功耗和输出 token 数的完整报告。','energy')}
        <p class="b-caption">${energyNote} * 表示只有部分请求有计数。</p>
        ${d.demo?'<p class="b-caption">选择模型查看两张显卡的模拟曲线。每秒采样一次，横轴为各自的累计请求时长。</p></section><section data-b-demo-curves aria-live="polite"></section>':`
        ${ineligible.length?`<details class="b-waiting"><summary>缺少有效能效数据 · ${ineligible.length} 个配置</summary>
         ${ineligible.map(item=>`<div class="b-flex b-between b-line">${modelLink(item)}<small>${escape(powerSource(item.row))} · 未上榜</small></div>`).join('')}</details>`:''}
        <p class="b-caption">按相同协议、配置及功耗来源的最近一份有效结果排序。能效为计入的输出 token 数除以对应的显卡估算耗能（J），等价于每瓦每秒的输出量。包含输入处理，排除加载、预热和请求之间的空闲时间。点击模型查看曲线。</p>
        <p class="b-caption">每秒采样一次。全部性能请求成功且有输出 token 计数、功耗覆盖完整、来源一致并有至少 3 个有效功耗样本才上榜。显卡读数包含其他程序的负载。请优先比较相同功耗来源的结果。</p>
      </section>`}`;
    }
    async function drawDemoCurves(){
      const host=$('[data-b-demo-curves]'),model=curveModel;
      if(!host||!model)return;
      const pair=energyRows(true).filter(x=>x.row.model===model).sort((a,b)=>a.job.profile.localeCompare(b.job.profile));
      const load=id=>{
        if(!demoReports.has(id))demoReports.set(id,call('report/'+encodeURIComponent(id)).catch(e=>{demoReports.delete(id);throw e}));
        return demoReports.get(id);
      };
      try{
        const reports=await Promise.all(pair.map(x=>load(x.job.id)));
        if(!alive||!host.isConnected||curveModel!==model||!d.demo)return;
        host.innerHTML=`<div class="b-flex b-between"><h3>功耗与温度</h3><b>${escape(pair[0].row.name)}</b></div>
          <div class="b-duo">${pair.map(({job,row},i)=>{
            const a=reports[i].answers.filter(x=>x.model===model),m=row.metrics;
            const seconds=a.reduce((s,x)=>s+x.telemetry.durationMs,0)/1000;
            return `<article class="b-card b-padding ${job.profile===profile?'b-current-gpu':''}">
              <div class="b-flex b-between"><b>${hardwareName(job.profile)} ${hardwareLabel(job.profile)}</b>
                <small>${m.powerSamples} 个模拟采样点 · ${fmt(seconds)} 秒</small></div>
              ${telemetryChart(a)}
              <div class="b-flex b-between b-curve-summary"><span>平均功耗 <b>${fmt(m.avgPowerW)} W</b></span><span>最高温度 <b>${fmt(m.peakTempC)} °C</b></span></div>
            </article>`;
          }).join('')}</div>`;
        host.querySelectorAll('article').forEach((article,i)=>{
          const svg=article.querySelector('.b-curve'),summary=article.querySelector('.b-curve-summary');
          if(!svg)return;
          const points=[],original=summary.innerHTML;
          let time=0;
          for(const a of reports[i].answers){
            if(a.model!==model||a.status!=='ok')continue;
            for(const [t,w,c] of a.telemetry.samples)points.push([time+t,w,c]);
            time+=a.telemetry.durationMs;
          }
          if(!points.length)return;
          const line=document.createElementNS('http://www.w3.org/2000/svg','path');
          line.setAttribute('stroke','#a4b2cb');
          line.setAttribute('stroke-dasharray','3 3');
          svg.appendChild(line);
          svg.addEventListener('pointermove',e=>{
            const screen=svg.getScreenCTM();
            if(!screen)return;
            const at=(new DOMPoint(e.clientX,e.clientY).matrixTransform(screen.inverse()).x-52)/444*time;
            const [ms,w,c]=points.reduce((p,q)=>Math.abs(at-p[0])<Math.abs(at-q[0])?p:q);
            const x=52+444*ms/time;
            line.setAttribute('d',`M${x} 26V90 M${x} 136V200`);
            summary.innerHTML=`<span>${fmt(ms/1000)} s</span><span>功耗 <b>${fmt(w)} W</b></span><span>温度 <b>${fmt(c)} °C</b></span>`;
          });
          svg.addEventListener('pointerleave',()=>{line.removeAttribute('d');summary.innerHTML=original});
        });
      }catch(err){if(host.isConnected)host.textContent=err.message}
    }
    function harnessComparison(job) {
      const dual=dualScores(job);
      const fields=[[dual?'严格均分':'端到端任务分',r=>r.score,2,1]];
      if(dual)fields.push(['实用均分',r=>r.practicalScore,2,1]);
      if(dual&&job.repeats>1)for(const [k,label] of [['strict','严格'],['practical','实用']]){
        fields.push([label+'分标准差',r=>r.metrics.harness?.stats?.[k]?.sd,2,-1]);
      }
      for(const group of selectedGroups(job)){
        const label=harnessGroups[group];
        fields.push([label+'通过率 %',r=>{
          const g=groupResult(r,group);
          return g?.total?g.passed/g.total*100:null;
        },2,1]);
        if(dual)fields.push([label+'实用分',r=>groupResult(r,group)?.practicalScore,2,1]);
      }
      return fields;
    }
    function compare() {
      const isPerf=mode==='performance',isHarness=mode==='harness';
      const list=isPerf&&energyOnly?energyRows(cross):rows(cross),chosen=list.filter(x=>selected.has(x.key));
      const fields=isPerf?[...stats,...sensors].map(([id,name,n,dir])=>[name,r=>metric(r,id),n,dir]):
        isHarness?harnessComparison(list[0]?.job):
        [['能力分',score,1,1],...d.categories.map(c=>[c.name,r=>r.categories?.[c.id],1,1])];
      for(const [k,label,n] of usageFields)fields.push([usageLabel(mode,k,label),r=>{
        const u=r.metrics?.usage;
        return u?.counts[coverageKey(k)]===u?.requests?u?.[k]:null;
      },n,0]);
      const comparison=fields.map(([label,get,places,dir])=>{
        const values=chosen.map(({row})=>get(row));
        const best=Math.max(...values.filter(Number.isFinite).map(x=>x*dir));
        return `<tr><td>${escape(label)}</td>${values.map((x,i)=>{
          const delta=Number.isFinite(x)&&i&&Number.isFinite(values[0])?x-values[0]:null;
          return `<td><b class="${dir&&Number.isFinite(x)&&x*dir===best?'b-best':''}">${fmt(x,places)}</b>
            ${delta===null?'':`<small> ${delta>0?'+':''}${fmt(delta,places)}</small>`}</td>`;
        }).join('')}</tr>`;
      }).join('')+(isPerf?`<tr><td>${energyLabel}</td>${chosen.map(v=>`<td>${energyDisplay(v.row)}</td>`).join('')}</tr>
        <tr><td>功耗来源</td>${chosen.map(v=>`<td>${escape(powerSource(v.row))}</td>`).join('')}</tr>`:'');
      return `<section class="b-card b-padding">
        <div class="b-flex b-between"><h3>选择 2 至 4 个配置</h3>
          <label class="b-check"><input type="checkbox" data-b-change="cross" ${cross?'checked':''}>跨显卡对比同版本、同评测参数的结果</label></div>
        ${isPerf?`<label class="b-check"><input type="checkbox" data-b-change="energy-only" ${energyOnly?'checked':''}>只比较能效榜中的配置</label>`:''}
        <div class="b-choices">${list.map(v=>
          `<label class="b-check"><input type="checkbox" data-b-change="compare" value="${escape(v.key)}" ${selected.has(v.key)?'checked':''}>
            ${modelLabel(v.row,v.job,true)}${isPerf?`<small>${escape(powerSource(v.row))}</small>`:''}</label>`).join('')}</div>
        ${chosen.length<2?empty('等待选择对比项','请先在当前模式下完成至少两组评测，或导入相同参数的报告。','compare'):
        `<div class="b-flex b-legend">${chosen.map((v,i)=>`<span style="color:${colors[i]}" title="${escape(runtimeText(v.row,v.job))}">● 第 ${i+1} 列 · ${escape(v.row.name)} · ${hardwareName(v.job.profile)}</span>`).join('')}</div>
         ${isPerf?speedChart(chosen):isHarness?'':plotRadar(chosen,d.categories)}
         ${table(['指标',...chosen.map((v,i)=>`<span style="color:${colors[i]}">${hardwareName(v.job.profile)}</span>${modelLink(v)}`)],comparison)}
         <p class="b-caption">浅色小字为与第一列配置的差值。${isPerf?successNote(chosen[0].job)+energyNote:''}${cross?'跨设备结果仅供参考，系统配置与散热也会影响表现。':''}</p>`}
      </section>`;
    }

    function editPreview(before,after) {
      return `<pre class="b-edit"><del>${escape(before)}</del><ins>${escape(after)}</ins></pre>`;
    }
    function roundReply(harness,i) {
      if(!harness)return '';
      const reply=harness.responses?.[i];
      return `<h4>模型回复</h4><pre>${typeof reply!=='string'?'未收到回复':reply.trim()?escape(reply):'空白回复'}</pre>`;
    }
    function controlPrompt(q,harness) {
      return q.turns.map((turn,i)=>`<div class="b-dialogue">
        <h4>第 ${i+1} 轮</h4><pre>${escape(turn.prompt)}</pre>
        ${(turn.requiredReads||[]).map(path=>`<details><summary>本轮必读 · ${escape(path)}</summary>
          <pre>${escape(q.files?.[path]??'材料缺失')}</pre></details>`).join('')}
        ${roundReply(harness,i)}
      </div>`).join('');
    }
    function numberedPrompt(q,version=d.version,harness,job) {
      if(q.group==='control')return controlPrompt(q,harness);
      const image=/^V0[1-6]\.svg$/.test(q.image||'')?
        `<img src="${escape(d.offlineDemo?d.images[q.image]:'/bench/vision/'+q.image)}" alt="${escape(q.name)}" loading="lazy">`:'';
      const fixed=q.type==='number'&&Number.isInteger(q.decimals);
      const ans=q.type==='json'?JSON.stringify(q.answer,null,2):fixed?Number(q.answer).toFixed(q.decimals):[q.answer].flat().join(' 或 ');
      const rule=q.type==='number'?`容差 ${q.tolerance??1e-8}${fixed?'，须保留 '+q.decimals+' 位小数':''}`:
        q.type==='choice'?(legacy(version)?'旧版不区分大小写':'仅接受大写字母'):
        q.type==='json'&&!legacy(version)?'不接受重复键':'';
      const files=q.files?Object.entries(q.files):[];
      const revision=harnessRevision(job);
      const staged=q.turns?.length&&revision>=4;
      const currentTask=(job?job.mode==='harness':library==='harness')&&revision>=5;
      const editFormat=currentTask?formatNote:q.group==='project'&&staged?v4FormatNote:'';
      return `${image}${q.context?`<details><summary>${q.ctxTarget?'查看合成日志节选':'阅读原文'}</summary><pre>${escape(q.context)}</pre></details>`:''}
        ${q.turns?.length?q.turns.map((turn,i)=>`<div class="b-dialogue">
          <h4>用户 · 第 ${i+1} 轮</h4><pre>${escape(turn.prompt)}</pre>
          ${roundReply(harness,i)}
        </div>`).join(''):`<pre>${escape(q.prompt)}</pre>`}
        ${files.length?`<details><summary>虚拟文件 · ${files.length} 份</summary>
          ${staged?`<p>${unlockNote}</p>`:''}
          ${files.map(([path,text])=>{
            const round=staged?q.turns.findIndex(t=>t.requiredReads?.includes(path))+1:0;
            return `<h4>${round?'第 '+round+' 轮解锁 · ':''}${escape(path)}</h4><pre>${escape(text)}</pre>`;
          }).join('')}</details>`:''}
        ${q.criteria?.length?`<ol>${q.criteria.map(c=>`<li>${escape(c)}</li>`).join('')}</ol>`:''}
        ${currentTask?`<p>${jsonNote}${revision>=6?scoringNote:''}</p>`:''}
        ${q.answer!==undefined?`<details><summary>查看标准答案${rule?' · '+escape(rule):''}</summary>
          ${q.turns?.length?q.turns.map((turn,i)=>`<h4>第 ${i+1} 轮</h4>
            ${turn.requiredReads?.length?`<p>本轮必读　${escape(turn.requiredReads.join('、'))}</p>`:''}
            <pre>${escape(JSON.stringify(turn.answer,null,2))}</pre>`).join(''):
            q.requiredReads?.length?`<p>必读文件　${escape(q.requiredReads.join('、'))}</p>`:''}
          ${q.searches?.length?`<p>先列出文件，再按原文搜索　${escape(q.searches.join('、'))}</p>`:''}
          ${q.id==='harness-01'?'<p>先读取 active.json，再读取其中指定的配置。</p>':''}
          ${q.id==='harness-04'?'<p>先调用 list_files 查找索引。</p>':''}
          ${q.edits?.length?`<h4>预期修改</h4>
            <p>${q.group==='repair'?'先运行 run_checks 获取失败诊断，修复后重新检查。':q.group==='project'?projectNote:'完成所有文件修改后运行 run_checks。'}${editFormat}${acceptanceNote(job,q.edits)}</p>
            ${q.edits.map(edit=>`<h4>${edit.round?'第 '+escape(edit.round)+' 轮 · ':''}${escape(edit.path)}</h4>
              <p>${escape(edit.test)} · ${escape(edit.error)}</p>
              ${editPreview(edit.before,edit.after)}
              ${edit.alternatives?.length?`<p>也接受以下替换</p><pre>${escape(edit.alternatives.join('\n'))}</pre>`:''}`).join('')}`:''}
          ${q.write?`<h4>须写入 ${escape(q.write.path)}，仅限一次</h4><pre>${escape(JSON.stringify(q.write.value,null,2))}</pre>`:
            files.length&&!q.edits?.length?`<p>${currentTask?readOnlyNote:'只读任务，禁止写入。'}</p>`:''}
          ${q.turns?.length?'':`${files.length?'<h4>最终答案</h4>':''}<pre>${escape(ans)}</pre>`}</details>`:''}`;
    }
    async function fetchBank(job) {
      // Older Harness reports share the main suite version, but retain their own prompts.
      const preview=!!d.demo;
      const revision=harnessRevision(job);
      const archivedHarness=isArchivedHarness(job);
      const version=archivedHarness?(revision>=5?'harness-v'+revision:'harness-legacy'):job?.version??d.version;
      const current=version===d.version;
      if(!archivedHarness&&!supported(version))return null;
      const cached=current?bank:archives.get(version);
      if(cached)return cached;
      const data=await call(current?'bank':'bank/'+encodeURIComponent(version));
      if(!alive||preview!==!!d.demo)return null;
      if(current)bank=data;
      else archives.set(version,data);
      return data;
    }
    function libraryView(){
      if (!bank) return empty('正在读取题库','正在加载题目与评分规则。','bank');
      const special=['practical','vision'].includes(library);
      const groups=bankGroup?[bankGroup]:groupKeys;
      const choices=[...Object.entries(abilities),['local',modes.local],['context',modes.context],['harness',modes.harness+' v'+currentHarness+' · '+bank.harness.length+' 题'],
        ...(bank.control?[['control',`${harnessGroups.control} v${currentControl} · ${bank.control.length} 题`]]:[]),
        ['practical',`实战 · ${bank.practical.length} 题`],['vision',`视觉 · ${bank.vision.length} 题`]];
      const topics=['local','harness','control'].includes(library)?[['','全部主题'],...[...new Set((bank[library]||[])
        .filter(q=>library!=='harness'||!bankGroup||(q.group||'base')===bankGroup).map(q=>q.topic))].map(t=>[t,t])]:
        library==='context'?[['','全部档位'],...contextTiers.map(n=>[String(n),tierName(n)])]:null;
      return `<section class="b-card b-padding">
        <div class="b-flex b-tools">
          <select aria-label="题库类型" data-b-change="library">${options(choices,library)}</select>
          ${library==='harness'?`<select aria-label="任务分组" data-b-change="bank-group">${options([['','全部分组'],...Object.entries(generalGroups)],bankGroup)}</select>`:''}
          ${topics?`<select aria-label="${library==='context'?'上下文档位':'题目主题'}" data-b-change="category">${options(topics,category)}</select>`:
            special?'':`<select aria-label="题目分类" data-b-change="category">${options([['','全部分类'],...d.categories.map(c=>[c.id,c.name])],category)}</select>
            <select aria-label="题目难度" data-b-change="difficulty">${options([['','全部难度'],...Object.entries(difficulties)],questionType)}</select>`}
          <input type="search" aria-label="搜索题目" placeholder="按题号、关键词查找" data-b-search value="${escape(search)}">
        </div>
        <p class="b-caption">${special?'专项任务提供题面与评分要点，暂不加入自动评测。':
          library==='local'?'5 个本地使用场景，各 4 题。数值按容差判分，文本精确匹配，JSON 比较结构和值。实用分单独统计。':
          library==='context'?'4 个独立档位，各 3 题。这里只展示合成日志节选，评测时生成完整材料。按顺序返回 JSON 数组，每档单独计分。':
          library==='control'?controlNote+controlChecks()+controlScoring:
          library==='harness'?`${groupKeys.length} 组各 ${groupSize} 题。${limitNote}${revisionRules(currentHarness,groups)}${scoringNote}${groups.includes('project')?projectNote:''}${harnessRules(groups)}`:
          '选择题只接受大写字母。数值题按容差判分，指定小数位数时须严格保留。文本题精确匹配，JSON 比较结构和值，重复键不得分。'}</p>
        <div class="b-bank">${questionList()}</div></section>`;
    }
    function questionList(){
      if(library==='control'&&!bank.control)return empty('未找到加赛题库','请使用包含控制加赛题的版本。','bank');
      const names=Object.fromEntries(d.categories.map(c=>[c.id,c.name]));
      const qs=(bank[library] || bank.questions.filter(q=>{
        const n=Number(q.id.split('-')[1]);
        return (!category||category===q.category)&&(!questionType||questionType===q.difficulty)&&
          (library==='deep'||(library==='quick'?n===1||n===6:n<=10));
      })).filter(q=>!category||!bank[library]||(library==='context'?String(q.ctxTarget):q.topic)===category)
        .filter(q=>library!=='harness'||!bankGroup||(q.group||'base')===bankGroup)
        .filter(q=>[q.id,q.name,q.topic,q.ctxTarget&&tierName(q.ctxTarget),q.prompt,q.context,q.files&&JSON.stringify(q.files),
          q.turns?.map(t=>t.prompt).join(' '),q.category==='harness'&&harnessGroups[q.group||'base']]
          .join(' ').toLowerCase().includes(search.trim().toLowerCase()));
      const head=`<small>共 ${qs.length} 道</small>`;
      if (!qs.length) return empty('没有匹配的题目','请尝试更换分类或关键词。','bank');
      return head+qs.slice(0,limit).map(q=>
        `<details class="b-question"><summary>
           <span class="b-id">${escape(q.id)}</span>
           ${q.category==='harness'?`<span class="b-tag">${escape(harnessGroups[q.group||'base'])}${q.turns?.length?' · '+q.turns.length+' 轮':''}</span>`:''}
           <span>${escape(q.name||q.topic||names[q.category])}</span>
           <small>${escape(q.ctxTarget?tierName(q.ctxTarget):q.group==='control'?'数值、布尔值与一维数值数组 JSON':difficulties[q.difficulty]||q.type)}</small>
           <span class="b-excerpt">${escape(q.prompt.slice(0,100))}</span>
         </summary>${numberedPrompt(q)}</details>`).join('')+
        (limit<qs.length?btn('more','再显示 20 道','','','b-flat'):'');
    }
    function actions(j){
      if (j.demo||j.imported) return '';
      const active=d.active===j.id;
      const mismatch=j.mode==='harness'&&(!d.dsh?.available||d.dsh.version!==j.dshVersion);
      const canResume=!mismatch&&canAct(d,j.profile)&&j.profile===profile&&supported(j.version)&&
        j.source===(d.integrated?'luma':'external')&&j.rows.every(r=>d.models.some(m=>m.id===r.model));
      return (active&&j.status==='running'?btn('pause','暂停','pause',j.id):'')+
        (mismatch&&['paused','incomplete','cancelled'].includes(j.status)?`<small>继续任务须使用 DSH ${escape(j.dshVersion)}</small>`:'')+
        (canResume&&j.status==='paused'?btn('resume','继续','play',j.id,'b-secondary'):'')+
        (canResume&&['incomplete','cancelled'].includes(j.status)?btn('retry','重试未完成项','refresh',j.id,'b-secondary'):'')+
        (active||j.status==='paused'?btn('cancel','取消任务','stop',j.id,'b-danger'):'');
    }
    function fileButtons(j) {
      return (d.demo?'':btn('json','导出 JSON','save',j.id,'b-flat'))+btn('job','详情','next',j.id,'b-secondary');
    }
    function history(){
      const list=getJobs(),subset=histAll?list:list.slice(0,10);
      return list.length?`<div class="b-stack">
        ${subset.map(j=>`<section class="b-card b-padding">
          <div class="b-flex b-between">
            <div class="b-stack b-small-gap">
              <div class="b-flex"><h3>${modes[j.mode]}${isControl(j)?' · '+harnessGroups.control:''}${j.mode==='harness'?' · '+selectedGroups(j).length*groupSize+' 题':''}</h3>${badge(j.status)}${source(j)}</div>
              <small>${date(j.created)} · ${escape(params(j))}</small>
            </div>
            <div class="b-flex">${actions(j)}${fileButtons(j)}</div>
          </div>
          <div class="b-flex b-progress">${meter(j.done,j.total)}<small>${escape(progressText(j))}　·　${j.rows.length} 个配置　${jobTokens(j)}</small></div>
          <div class="b-flex">${j.rows.map(r=>`<small class="b-tag">${escape(r.name)}　${Number.isFinite(r.score)?scoreSummary(r):status[r.status]}</small>`).join('')}</div>
          ${j.error?`<p class="b-error">${escape(j.error)}</p>`:''}
        </section>`).join('')}
        ${list.length>10?btn('all',histAll?'收起':'查看全部 '+list.length+' 条记录','','','b-flat'):''}
      </div>`:`<section class="b-card">${empty('暂无任务记录','本机运行和外部导入的任务会按创建时间排列。','history')}</section>`;
    }
    function info(items){
      const parts=items.filter(([,v])=>v!==null&&v!==undefined&&v!=='').map(([name,value])=>
        `<span>${escape(name)} <b>${escape(value)}</b></span>`).join('');
      return parts?`<div class="b-flex b-info">${parts}</div>`:'';
    }
    function stabilityRows(row,model=''){
      const stats=row.metrics?.harness?.stats;
      if(!stats)return '';
      return [['strict','严格分'],['practical','实用分']].map(([k,label],i)=>
        `<tr>${model&&!i?`<td rowspan="2">${model}</td>`:''}<td>${label}</td>${stats.runs.map(run=>`<td>${fmt(run[k],2)}</td>`).join('')}
        ${['mean','min','max','sd'].map(field=>`<td>${fmt(stats[k][field],2)}</td>`).join('')}</tr>`).join('');
    }
    function harnessStats(row,job){
      const control=isControl(job);
      const groups=selectedGroups(job).map(g=>{
        const m=groupResult(row,g);
        return [harnessGroups[g],m?`${m.passed}/${m.total}${m.done<m.total?'（已测 '+m.done+'）':''}${Number.isFinite(m.practicalScore)?' · 实用 '+fmt(m.practicalScore,2):''}`:null];
      });
      const h=row.metrics?.harness;
      const runs=h?.stats?.runs;
      const stability=runs?.length>1?table(['评分',...runs.map(r=>'第 '+r.trial+' 次'),'均分','最低分','最高分','总体标准差'],stabilityRows(row)):'';
      return stability+info(groups)+info([['未通过原因',failureText(h)]])+info(harnessFields(job).map(([k,label])=>[label,h?.[k]]))+
        (control?'':info(acceptanceFields.map(([k,label])=>[label,h?.runtime?.[k]])));
    }
    function harnessTrace(h){
      if(!h)return '';
      const trace=h.events?.map(e=>{
        const checked=e.tool==='run_checks'&&e.ok&&typeof e.passed==='boolean';
        const label=checked?(e.passed?'静态检查通过':'静态检查未过'):(e.ok?'成功':'失败');
        const state=checked&&!e.passed?'unverified':e.ok?'ok':'error';
        return `<li>
          ${h.responses?.length>1&&e.round?`<small>第 ${escape(e.round)} 轮</small>`:''}
          ${e.step?`<small>步骤 ${escape(e.step)}</small>`:''}
          <span class="b-badge" data-state="${state}">${label}</span>
          <code>${escape(e.tool)}</code> ${escape(e.path)}
          ${e.ambiguous?'<span class="b-badge" data-state="error">原始参数含重复键或精度丢失</span>':''}
          ${e.query!=null?`<code>${escape(e.query)}</code>`:''}
          ${e.tool==='edit_file'&&e.before!=null?editPreview(e.before,e.after):''}
          ${e.failures?.length?`<pre class="b-diagnostic">${escape(e.failures.join('\n'))}</pre>`:''}
          ${e.tool==='write_json'&&e.value!=null?`<details><summary>查看实际写入内容</summary><pre>${escape(JSON.stringify(e.value,null,2))}</pre></details>`:''}
        </li>`;
      }).join('');
      return `<h4>DSH 工具记录 · ${fmt(h.turns,0)} 次模型调用</h4>`+
        (trace?`<ol class="b-trace">${trace}</ol>`:'<p>没有工具调用记录。</p>');
    }
    function jobView(j){
      const h=j.hardware||{};
      return `<div class="b-flex">${badge(j.status)}${source(j)}<b>${escape(j.gpu)}</b><small>${date(j.created)}</small></div>
        <p>${escape(params(j))} · ${escape(progressText(j))}　${jobTokens(j)}</p>
        ${info([['驱动',h.driver],['CPU',h.cpu],['显存 MiB',h.totalMiB],['内存 MiB',h.ramMiB]])}
        ${j.id===d.active?`<div data-b-live>${liveReading()}</div>`:''}
        ${j.error?`<p class="b-error">${escape(j.error)}</p>`:''}
        ${j.rows.map(r=>`<div class="b-section">
          <div class="b-flex b-between">${modelLink({job:j,row:r},true)}${badge(r.status)}
          <span>${escape(progressText(j,[r]))}　${Number.isFinite(r.score)?scoreSummary(r):''}</span>
          ${btn('answers',j.mode==='performance'?'场景详情':'查看答卷','next',j.id,'b-secondary',`data-model="${escape(r.model)}"`)}</div>
          ${j.mode==='harness'?harnessStats(r,j):''}
          ${info(sensors.filter(([k])=>['avgPowerW','peakTempC','tokensPerJ'].includes(k)&&metric(r,k)!==null)
            .map(([k,label,n])=>[label,fmt(metric(r,k),n)]))}
          ${meter(r.done,r.total)}${r.error?`<p class="b-error">${escape(r.error)}</p>`:''}</div>`).join('')}
        <div class="b-flex">${actions(j)}${d.demo?'':btn('json','导出 JSON','save',j.id)}</div>`;
    }
    function scenarios(row,job) {
      const series=row.metrics?.scenarios||[];
      if(!series.length) return '';
      const count=n=>`${fmt(n,0)}/${fmt(job.repeats,0)}`;
      const cells=q=>`<td title="最小值 ${fmt(q?.min)}，最大值 ${fmt(q?.max)}">${fmt(q?.median)} <small>${count(q?.n)}</small></td>`;
      return `<h3>按输入档位对比</h3>${speedChart([{row,job}])}
        ${table(['目标','最终成功','实际 tokens','首 token ms','生成 t/s','输入 t/s'],series.map(s=>
          `<tr><td>${escape(s.target)}</td><td>${count(s.count)}</td>${cells(s.input)+cells(s.ttft)+cells(s.speed)+cells(s.prefill)}</tr>`).join(''))}
        <p>各指标显示中位数及有效样本数 / 每档预期次数，悬停查看最小值和最大值。${legacy(job.version)?'旧版未记录的样本数显示为 —。':'任一档样本不足时，对应的整体指标显示为 —。'}目标档位与实测输入长度可能不同。</p>`;
    }
    function sensorPanel(row,job,answers){
      if(!answers.some(a=>a.telemetry)&&!(metric(row,'tokensPerJ')>0))return '<p class="b-caption">此配置没有保存功耗和温度采样。</p>';
      const chart=telemetryChart(answers);
      return `<section class="b-section"><h3>显卡功耗与温度</h3>
        ${info([['功耗来源',powerSource(row)],...(job.mode==='performance'?[[energyLabel,energyDisplay(row)],[totalOutputLabel,usageValue(row.metrics.usage,'tokens')]]:[]),...sensors.map(([key,label,n])=>[label,fmt(metric(row,key),n)])])}
        ${chart}
        <p class="b-caption">${chart?'横轴为成功请求的累计时长。读数按每秒一次采集，悬停可查看采样值。':'暂无有效采样点。'}显卡耗电为估计值，包含其他应用的显卡负载。缺失读数以 — 表示。${job.mode==='performance'?energyNote:'能效榜只收录性能测试。'}</p>
      </section>`;
    }
    let lastReport,lastModel,lastQuestions,answerGroup='',answerTrial='',answerFilter='all';
    function trialFor(a) {
      return a.trial??Number(a.question.split('#')[1]||1);
    }
    function toolLimit(a) {
      const exceeded=entry=>entry.failure==='工具记录超限'||entry.error?.includes('工具记录超过');
      return exceeded(a)||a.failedAttempts?.some(exceeded);
    }
    function questionFor(a) {
      return lastQuestions.get(baseQuestion(a));
    }
    function groupFor(a) {
      const question=questionFor(a);
      if(question)return question.group||'base';
      if(isControl(lastReport.job))return 'control';
      // Reports keep the stable 12-question blocks even if the bank cannot be read.
      const id=/^harness-(\d{2})$/.exec(baseQuestion(a));
      return id?groupKeys[Math.floor((Number(id[1])-1)/groupSize)]:undefined;
    }
    function stageBreakdown(a) {
      if(!a.stages?.length)return '';
      return `<h4>阶段得分 · 实用分 ${fmt(a.practicalScore,2)} / 100</h4>
        <div class="b-stages">${a.stages.map(stage=>
          `<div><span>${escape(stage.label)}</span>${meter(stage.score,stage.max)}
            <b>${fmt(stage.score,2)} / ${fmt(stage.max,2)}</b></div>`).join('')}</div>`;
    }
    function controlCurve(trace){
      const {values,matches,field}=trace||{};
      if(!Array.isArray(values)||!values.length||!Array.isArray(matches)||values.length!==matches.length)return '';
      const points=values.map((v,i)=>{
        const present=Number.isFinite(v),ok=present&&matches[i]===true;
        const label=present?(ok?'正确':'错误'):'缺失';
        return {present,ok,label,value:present?v:'—',state:present?(ok?'ok':'error'):'unsupported'};
      });
      const heading=`<h4>末轮仿真轨迹 · ${escape(field)}</h4>`;
      const nums=values.filter(Number.isFinite);
      if(!nums.length)return heading+'<p>全部样本缺失，无法绘制轨迹。</p>';
      // Normalize before subtraction so extreme submitted values cannot overflow the SVG coordinates.
      const lo=Math.min(...nums),hi=Math.max(...nums),scale=Math.max(Math.abs(lo),Math.abs(hi))||1;
      const y=v=>hi===lo?58:102-88*(v/scale-lo/scale)/(hi/scale-lo/scale);
      let path='',join=false;
      const markers=points.map(({present,ok,label,value},i)=>{
        const x=values.length===1?290:74+434*i/(values.length-1);
        const cy=present?y(value):117;
        if(present)path+=(join?'L':'M')+x+' '+cy;
        join=present;
        const tick=i%Math.ceil(values.length/12)===0?`<text x="${x}" y="136" text-anchor="middle">${i+1}</text>`:'';
        const mark=!present?'<path d="M-4 0H4" stroke="#a4b2cb" stroke-width="2"/>':
          ok?'<circle r="4" fill="#65ead1"/>':'<path d="M-4 -4L4 4M4 -4L-4 4" stroke="#ffab9f" stroke-width="2.5"/>';
        return `${tick}<g transform="translate(${x} ${cy})"><title>样本 ${i+1} · ${value} · ${label}</title>${mark}</g>`;
      }).join('');
      const axis=(hi===lo?[hi]:[hi,lo]).map(v=>`<text x="62" y="${y(v)+4}" text-anchor="end">${v.toPrecision(4)}</text>
        <path d="M74 ${y(v)}H508" stroke="#364459"/>`).join('');
      return heading+`<svg class="b-curve" viewBox="0 0 524 146" role="img" aria-label="提交值随题面样本顺序变化">
          ${axis}<path d="${path}" fill="none" stroke="#9ebae7" stroke-width="1.6"/>${markers}</svg>
        <div class="b-flex b-legend"><small>横轴为题面样本序号</small><span style="color:#65ead1">● 正确</span>
          <span style="color:#ffab9f">× 错误</span><small>— 缺失</small></div>
        <details><summary>查看各样本提交值与判定</summary>
          ${table(['样本序号','提交值','判定'],points.map((p,i)=>`<tr><td>${i+1}</td><td>${p.value}</td>
            <td><span class="b-badge" data-state="${p.state}">${p.label}</span></td></tr>`).join(''))}</details>`;
    }
    async function answers(id,model,tier,group){
      show('读取报告',empty('正在读取本地报告','请稍候','history'));
      const n=modalTicket;
      const report=await call('report/'+encodeURIComponent(id));
      if (n!==modalTicket||!dialog.open) return;
      const {job:j}=report,row=j.rows.find(x=>x.model===model);
      if(!!j.demo!==!!d.demo||(report.demo!=null&&!!report.demo!==!!d.demo)||j.id!==id||!row)
        throw Error('报告来源或任务不一致，请刷新页面');
      const sourceBank=j.mode==='performance'?null:await fetchBank(j).catch(()=>null);
      if (n!==modalTicket||!dialog.open) return;
      lastReport=report;lastModel=model;
      const control=isControl(j);
      const qs=abilities[j.mode]?sourceBank?.questions:sourceBank?.[control?'control':j.mode];
      lastQuestions=new Map((qs||[]).map(q=>[q.id,q]));
      const long=j.mode==='context',harness=j.mode==='harness';
      const dual=dualScores(j);
      answerGroup=harness&&selectedGroups(j).includes(group)?group:'';
      answerTrial='';
      const scoreName=harness?'端到端任务分':j.mode==='local'?'实用分':'原始能力分';
      const filter=long&&tier?tier:'all';
      answerFilter=filter;
      const filters=[['all','全部'],['zero',dual?'严格分为零':'仅零分'],['error','异常和超时（含重试前）']];
      if(dual)filters.push(['gap','实用分高于严格分'],
        ...failureEntries(row.metrics.harness).map(([reason])=>['fail/'+reason,'未通过 · '+reason]));
      if(report.answers.some(a=>a.model===model&&a.inputTruncated))filters.push(['input-truncated','输入被截断']);
      if(long)filters.push(['unverified','长度未核验'],['unsupported','不支持'],...j.tiers.map(n=>[String(n),tierName(n)]));
      if(harness)filters.push(['tool-errors','工具调用失败']);
      if(harness&&report.answers.some(a=>a.model===model&&toolLimit(a)))
        filters.push(['tool-limit','工具记录超限（含重试前）']);
      if(harness&&!control)filters.push(['checks','静态检查出现失败']);
      if(harness&&!control&&row.metrics?.harness?.runtime?.checked)filters.push(['runtime','已运行验收'],['runtime-failed','运行验收失败']);
      const outcomes=`<div class="b-flex b-between">
          <h3>${harness?'逐题任务记录':'逐次结果'}</h3>
          <div class="b-flex">
          ${dual&&j.repeats>1?`<select data-b-change="answer-trial" aria-label="独立测试序号">${options([['','全部试次'],
            ...Array.from({length:j.repeats},(_,i)=>[String(i+1),`第 ${i+1} 次 · 种子 ${42+i}`])],answerTrial)}</select>`:''}
          ${harness?`<select data-b-change="answer-group" aria-label="答卷分组">${options([['','全部分组'],...selectedGroups(j).map(g=>[g,harnessGroups[g]])],answerGroup)}</select>`:''}
          <select data-b-change="answer-filter" aria-label="答案筛选">${options(filters,filter)}</select></div>
        </div><div class="b-outcomes">${answerList(filter)}</div>`;
      show(row.name,`<div class="b-flex">${badge(row.status)}${source(j)}
          <b>${escape(j.gpu)}</b><small>${modes[j.mode]} · ${date(j.created)}</small></div>
        <p>${escape(params(j))} · ${escape(progressText(j,[row]))} ${Number.isFinite(row.score)?' · '+(dual?scoreSummary(row):scoreName+' '+fmt(row.score)):''}</p>
        ${dual?`<p class="b-caption">${trialsNote(j.repeats)}${control?controlChecks(controlRevision(j))+controlScoring:scoringNote+limitNote+revisionRules(harnessRevision(j),selectedGroups(j))}</p>`:''}
        ${!qs&&j.mode!=='performance'?'<p class="b-error">未能读取该版本的题库，仅展示答卷和成绩。'+(harness?'按题号恢复分组。':'')+'</p>':''}
        ${info([['引擎',row.engine],['量化',row.quant],...(long?[]:runtimeFields(row,j))])}
        ${row.error?`<p class="b-error">${escape(row.error)}</p>`:''}
        ${long?contextPanel(row,j):harness?harnessStats(row,j):info([...stats.map(([id,name,places])=>[name,fmt(metric(row,id),places)]),['计入请求数',row.metrics?.attempts]])}
        <p class="b-caption">${long?'每档三次都通过长度核验才计分。下方用量和显卡采样汇总本次任务所选的全部档位。':
          control?'筛选只影响下方答卷。加赛成绩与用量覆盖所选模型的全部试次。':
          harness?'筛选只影响下方答卷。总分与用量覆盖本次任务的全部分组和试次。静态检查失败仍计作一次成功的工具调用。':
          successNote(j)+'成功率反映请求是否成功，与答案正确率分开统计。'}</p>
        ${long||harness?outcomes:''}
        ${usagePanel(row,j.mode)}
        ${sensorPanel(row,j,report.answers.filter(a=>a.model===model))}
        ${scenarios(row,j)}
        ${abilities[j.mode]&&Object.keys(row.categories||{}).length?info(d.categories.map(c=>[c.name,fmt(row.categories?.[c.id])])):''}
        ${long||harness?'':outcomes}
        <div class="b-flex">${btn('job','任务详情','history',j.id)}${dual?btn('trial-csv',d.demo?'模拟逐题 CSV':'全部试次逐题 CSV','save'):''}${d.demo?'':btn('json','导出整份报告','save',j.id)}</div>`);
    }
    function answerList(filter){
      const long=lastReport.job.mode==='context',tier=long&&contextTiers.includes(+filter),harness=lastReport.job.mode==='harness';
      const dual=dualScores(lastReport.job),control=isControl(lastReport.job);
      const all=lastReport.answers.filter(a=>a.model===lastModel&&(!tier||a.question.startsWith('ctx-'+filter+'-'))&&
        (!answerTrial||trialFor(a)===+answerTrial)&&(!answerGroup||groupFor(a)===answerGroup));
      const unverified=a=>long&&a.status==='ok'&&!a.contextVerified;
      const items=all.filter(a=>filter==='zero'?a.score===0:
        filter==='gap'?a.practicalScore>a.score:filter.startsWith('fail/')?a.failure===filter.slice(5):
        filter==='input-truncated'?a.inputTruncated:
        filter==='error'?['timeout','error'].includes(a.status)||a.failedAttempts?.length:
        filter==='tool-errors'?a.harness?.events?.some(e=>!e.ok):
        filter==='tool-limit'?toolLimit(a):
        filter==='checks'?a.harness?.events?.some(e=>e.tool==='run_checks'&&e.passed===false):
        filter==='runtime'?a.harness?.runtime!=null:filter==='runtime-failed'?a.harness?.runtime?.passed===false:
        filter==='unsupported'?a.status==='unsupported':filter==='unverified'?unverified(a):true);
      const truncated=a=>Boolean(a.limitReason)||['length','max_tokens'].includes(a.finishReason);
      const totals=info([['显示',items.length+'/'+all.length],[dual?'严格通过':harness?'通过':'最终成功',all.filter(a=>harness?a.score===100:a.status==='ok').length],
        ['长度未核验',long?all.filter(unverified).length:null],['不支持',long?all.filter(a=>a.status==='unsupported').length:null],
        [dual?'严格零分':'零分',all.filter(a=>a.score===0).length],[harness?'达到轮次或输出上限':'达到输出上限',all.filter(truncated).length],
        ['最终超时',all.filter(a=>a.status==='timeout').length],['最终异常',all.filter(a=>a.status==='error').length],
        ['重试前失败次数',legacy(lastReport.job.version)?null:all.reduce((n,a)=>n+(a.failedAttempts?.length||0),0)]]);
      return totals+(items.map(a=>{
        const q=questionFor(a),failures=a.failedAttempts||[],rt=!control&&a.harness?.runtime;
        return `<details class="b-question"><summary>
          <span class="b-id">${escape(dual?baseQuestion(a):a.question)}</span>
          ${dual?`<span class="b-tag">第 ${fmt(trialFor(a),0)} 次 · 种子 ${fmt(a.seed??41+trialFor(a),0)}</span>`:''}
          ${harness&&q?`<span>${escape(q.topic)}</span>`:''}
          ${harness&&a.status==='ok'?`<span class="b-badge" data-state="${a.score===100?'ok':'error'}">${dual?'严格':''}${a.score===100?'通过':'未通过'}</span>`:badge(a.status)}
          ${dual&&a.failure?`<span class="b-tag">${escape(a.failure)}</span>`:''}
          ${a.inputTruncated?'<span class="b-badge" data-state="error">输入被截断</span>':''}
          ${a.harness?`<small>${q?.turns?.length?q.turns.length+' 轮对话 · ':''}${fmt(a.harness.turns,0)} 次模型调用 · ${a.harness.events?.length||0} 次工具调用</small>`:''}
          ${long&&a.status==='ok'?badge(a.contextVerified?'verified':'unverified'):''}
          ${dual&&a.limitReason?`<span class="b-badge" data-state="error">${a.limitReason==='calls'?'达到调用次数上限':'达到输出上限'}${a.limitRound!=null?' · 第 '+fmt(a.limitRound,0)+' 轮':''}${a.limitStep!=null?' · 步骤 '+fmt(a.limitStep,0):''}</span>`:''}
          ${truncated(a)&&!(dual&&a.limitReason)?`<span class="b-badge">${harness?'达到轮次或输出上限':'达到输出上限'}</span>`:''}
          ${failures.length?`<span class="b-badge">重试 ${failures.length} 次</span>`:''}
          <b>${Number.isFinite(a.score)?dual?scoreSummary(a):fmt(a.score,0)+' 分':''}</b><small>${fmt(a.elapsedMs,0)} ms</small></summary>
          ${dual?stageBreakdown(a):''}
          ${control?controlCurve(a.controlTrace):''}
          ${long?info([['目标窗口',q&&tierName(q.ctxTarget)],['预分词 token',countTokens(a.preparedTokens)],['实收输入 token',countTokens(a.inputTokens)]]):''}
          ${rt?info([['运行验收',rt.passed?'通过':'未通过'],['执行引擎',rt.engines?.join(' / ')],['隐藏用例执行数',rt.cases],['验收异常',rt.error]]):''}
          ${q?numberedPrompt(q,lastReport.job.version,a.harness,lastReport.job):
            a.harness?.responses?.map((_,i)=>`<div class="b-dialogue"><h4>第 ${i+1} 轮</h4>${roundReply(a.harness,i)}</div>`).join('')||''}
          ${harnessTrace(a.harness)}
          ${a.scoreNote?`<p class="b-error">${escape(a.scoreNote)}</p>`:''}
          ${failures.length?`<h4>重试前的失败记录</h4><ol>${failures.map(f=>`<li>${badge(f.status)} ${fmt(f.elapsedMs,0)} ms　${escape(f.error)}
            ${info([['输入 tokens',f.inputTokens],['输出 tokens',f.tokens],['缓存 tokens',f.cachedTokens],['思考 tokens',f.reasoningTokens]])}</li>`).join('')}</ol>`:''}
          ${info([['终止原因',a.finishReason],['首 token ms',fmt(a.ttftMs)],['生成 t/s',fmt(a.tps)],['输入 t/s',fmt(a.promptTps)],
            ['合计 tokens',Number.isFinite(a.inputTokens)&&Number.isFinite(a.tokens)?a.inputTokens+a.tokens:'—'],
            ['输入 tokens',a.inputTokens],['缓存 tokens',a.cachedTokens],['输出 tokens',a.tokens],['思考 tokens',a.reasoningTokens]])}
          ${(q?.turns?.length||!q)&&a.harness?.responses?.length&&a.harness.responses.at(-1)===a.output?'':`<h4>模型输出</h4><pre>${escape(a.output||'—')}</pre>`}
          ${a.error?`<p class="b-error">${escape(a.error)}</p>`:''}
        </details>`;
      }).join('')||'<p>此筛选下没有结果。</p>');
    }

    function startView(){
      if (!canAct(d,profile)) throw Error('请先选择可用的本机显卡和模型，并结束当前任务。');
      const unique=d.models.filter((m,i,all)=>all.findIndex(x=>x.id===m.id)===i);
      show('新建评测',`<form data-b-form="start" class="b-stack">
        <p>${escape(d.gpu)} · 当前题库 ${escape(d.version)} · ${d.integrated?'按列表顺序逐个加载模型，测试结束后释放。':'外部服务 · GPU 使用未核验。请先核实服务的上下文配置与显卡使用情况。'}</p>
        <div class="b-flex b-between"><h3>选择配置</h3>${btn('toggle','全选 / 清空','','','b-flat')}</div>
        <div class="b-stack b-picker">${unique.map(m=>`<label class="b-check">
          <input type="checkbox" name="models" value="${escape(m.id)}" ${unique.length===1?'checked':''}>${modelLabel(m)}</label>`).join('')}</div>
        <div class="b-duo">
          <label>评测模式<select data-b-change="new-mode" name="mode">${options(Object.entries(modes),mode)}</select></label>
          <label data-b-window>上下文窗口<select name="ctx"></select></label>
          <label>单题时限（秒）<input type="number" name="timeout" min="10" max="1800" value="180" required></label>
          <label data-b-repeats>每档重复次数（正式对比建议 5 次）<input type="number" name="repeats" min="1" max="5" value="3" required></label>
          <label class="b-check" data-b-thinking><input type="checkbox" name="thinking">请求启用思考模式</label>
        </div>
        <fieldset data-b-tiers class="b-stack b-tiers" hidden disabled>
          <legend>上下文档位（可多选）</legend>
          <div class="b-tier-options">${contextTiers.map(n=>`<label class="b-check">
            <input type="checkbox" name="tiers" value="${n}" ${n<1048576?'checked':''}>
            <span>${tierName(n)}<small>${countTokens(n)} token</small></span></label>`).join('')}</div>
          <p>每档 3 题，关闭思考，每题最多输出 128 token。逐档运行并独立计分。长输入会增加显存、内存占用和等待时间。${d.integrated?'仅在模型声明支持且资源检查通过时测试 1M。':'1M 需要工作台核验模型和资源，外部服务会跳过该档。'}</p>
        </fieldset>
        <p data-b-local hidden>20 道等权题覆盖显存与量化、上下文与用量、运行监测、离线工作流和服务与代码。成绩独立于能力总榜。</p>
        <fieldset data-b-harness class="b-stack b-tiers" hidden disabled>
          <legend>DeepSeek Harness 端到端评测</legend>
          <div class="b-duo" role="radiogroup" aria-label="评测题集">
            <label class="b-check"><input type="radio" name="harnessSuite" value="general" data-b-change="start-group" checked>
              <span>通用 ${groupKeys.length*groupSize} 题<br><small>v${currentHarness} · ${groupKeys.length} 个分组，可多选</small></span></label>
            <label class="b-check"><input type="radio" name="harnessSuite" value="control" data-b-change="start-group">
              <span>${harnessGroups.control} ${groupSize} 题<br><small>加赛 v${currentControl} · 每题 3 轮，独立计分</small></span></label>
          </div>
          <label>独立测试次数<select name="harnessRepeats" data-b-change="start-group">
            <option value="3" selected>3 次 · 均分与稳定性</option>
            <option value="1">1 次 · 快速检查</option>
          </select></label>
          <p data-b-trial-note></p>
          <div class="b-flex">${dshStatus()}<b data-b-group-count aria-live="polite"></b></div>
          <fieldset data-b-general class="b-stack b-tiers">
            <div class="b-flex b-between"><b>通用任务分组</b>${btn('toggle-groups','全选 / 清空','','','b-flat')}</div>
            <div class="b-tier-options b-group-options">${Object.entries(generalGroups).map(([g,label])=>`<label class="b-check">
              <input type="checkbox" name="groups" value="${g}" data-b-change="start-group" checked>
              <span>${label}<small>${groupSize} 题${g==='project'?' · 每题 5 轮':g==='dialogue'?' · 每题 3 轮':''}</small></span></label>`).join('')}</div>
            <p>按版本、分组和测试次数分别排名。${revisionRules()}${limitNote}</p>
            <p>${scoringNote}</p>
            <p>${projectNote}${harnessRules(groupKeys)}${unlockNote}</p>
            <p>模型仅读写虚拟项目文件。${acceptanceNote()}</p>
          </fieldset>
          <div data-b-control class="b-stack b-small-gap" hidden>
            <p>${controlNote}</p><p>${controlChecks()}</p><p>${controlScoring}</p>
          </div>
          <p>单题时限覆盖该次作答的所有对话轮次。关闭思考，不更改日常 DSH 配置。</p>
          ${d.dsh?.available?'':'<p class="b-error">请先安装兼容的 DeepSeek Harness 并刷新。当前仍可选择其他模式直测模型。</p>'}
        </fieldset>
        <p>运行期间会占用本机 GPU 和内存，每秒读取一次显卡功耗及温度，并保存采样与原始回答。仅性能测试参与能效排名。思考设置以引擎实际支持为准。</p>
        <div class="b-flex b-end">${btn('close','暂不运行')}<button data-b-start type="submit" class="b-primary">${icon('play')}开始评测</button></div>
      </form>`);
      updateCtx();
    }
    function updateGroupCount(){
      const fields=dialog.querySelector('form').elements,control=fields.harnessSuite?.value==='control';
      const general=$('[data-b-general]');
      general.hidden=general.disabled=control;
      $('[data-b-control]').hidden=!control;
      const n=control?1:dialog.querySelectorAll('[name="groups"]:checked').length;
      const repeats=+fields.harnessRepeats.value;
      const label=control?'控制加赛':`已选 ${n} 组`;
      $('[data-b-group-count]').textContent=n?`${label} · 每个模型 ${n*groupSize} 题 × ${repeats} 次，共 ${n*groupSize*repeats} 题次`:'请至少选择一个任务分组';
      $('[data-b-trial-note]').textContent=trialsNote(repeats)+(repeats===3?'完成三次测试后展示均分、最低分、最高分和总体标准差。':'');
      $('[data-b-start]').disabled=!n||!d.dsh?.available;
    }
    function updateCtx(){
      const form=dialog.querySelector('form'),selectedMode=form.elements.mode.value;
      const perf=selectedMode==='performance',long=selectedMode==='context',harness=selectedMode==='harness',ctx=form.elements.ctx;
      const lengths=[2048,4096,8192,16384,32768,65536,131072].filter(n=>perf||n>=8192);
      ctx.innerHTML=options(lengths.map(n=>[String(n),n/1024+'K']),lengths.includes(+ctx.value)?ctx.value:'8192');
      $('[data-b-window]').hidden=ctx.disabled=long;
      $('[data-b-thinking]').hidden=form.elements.thinking.disabled=long||harness;
      const tiers=$('[data-b-tiers]');
      tiers.hidden=tiers.disabled=!long;
      $('[data-b-local]').hidden=selectedMode!=='local';
      const groupField=$('[data-b-harness]');
      groupField.hidden=groupField.disabled=!harness;
      if(harness)updateGroupCount();
      else $('[data-b-start]').disabled=false;
      const timeout=form.elements.timeout;
      if(timeout.value===timeout.defaultValue)timeout.value=timeout.defaultValue=long?'900':harness?'300':'180';
      $('[data-b-repeats]').hidden=!perf;
      form.elements.repeats.disabled=!perf;
    }
    function weightView(){
      const w=weights();
      show('调整分类权重',`<form data-b-form="weights" class="b-stack">
        <p>各项合计须为 100%。调整只影响当前页面显示和 CSV，JSON 始终保留原始成绩。</p>
        <div class="b-duo">${d.categories.map(c=>
          `<label>${escape(c.name)}（%）<input type="number" data-b-weight name="${escape(c.id)}" min="0" max="100" value="${w[c.id]}" required></label>`).join('')}</div>
        <div class="b-flex b-between"><b data-b-total>合计 100%</b>
        <div class="b-flex">${btn('reset','恢复默认')}<button type="submit" class="b-primary">应用权重</button></div></div>
      </form>`);
    }
    function saveCSV(headers,data,name=profile+'-'+page+'-'+mode){
      const csvText=[headers,...data].map(line=>line.map(csvCell).join(',')).join('\r\n');
      download((d.demo?'DEMO-':'')+'luma-'+name+'.csv','\uFEFF'+csvText,'text/csv;charset=utf-8');
    }
    function trialCSV(){
      const j=lastReport.job,r=j.rows.find(item=>item.model===lastModel);
      if(!dualScores(j)||!r)return;
      const headers=['任务编号','评测来源','设备分组','专项版本','DSH 版本','模型','题号','题组','试次','种子',
        '状态','严格分','实用分','未通过原因','判分说明','阶段得分与满分','输入 token','输出 token','截断原因','截断轮次','截断步骤'];
      const data=lastReport.answers.filter(a=>a.model===lastModel).map(a=>[
        j.id,j.demo?'模拟数据':j.imported?'导入':'本机',j.profile,j.suiteVersion,j.dshVersion,r.name,baseQuestion(a),
        harnessGroups[groupFor(a)],trialFor(a),a.seed??41+trialFor(a),
        status[a.status],a.score,a.practicalScore,a.failure,a.scoreNote||a.error,
        a.stages?.map(s=>s.label+' '+s.score+'/'+s.max).join('、'),a.inputTokens,a.tokens,a.limitReason,a.limitRound,a.limitStep
      ]);
      saveCSV(headers,data,j.profile+'-harness-'+j.id+'-'+r.model);
    }
    function csv(){
      const energy=page==='energy',fields=[...stats,...sensors];
      const headers=['显卡','设备分组','时间','模型','引擎','量化','来源','模式','条件','实际运行配置','任务编号'];
      const base=(j,r,config=r)=>[j.gpu,j.profile,j.created,r.name,r.engine,r.quant,j.demo?'模拟数据':j.imported?'导入':'本机',
        modes[j.mode],params(j),runtimeText(config,j),j.id];
      if(page==='context'){
        headers.push('档位','目标 token','状态','已处理','已核验','答对','总题数','分数','输入 token 中位数','首 token ms','生成 t/s','说明');
        const data=contextRows().flatMap(({job:j,row:r})=>j.tiers.map(target=>{
          const t=r.metrics?.context?.find(t=>t.target===target)||{status:'waiting'};
          return [...base(j,r,t),tierName(target),target,status[t.status],t.done,t.verified,t.passed,t.total,t.score,t.inputTokens,t.ttftMs,t.tps,t.reason];
        }));
        return saveCSV(headers,data);
      }
      if(energy)headers.unshift('能效名次');
      if(abilities[mode])headers.push('能力分',...d.categories.map(c=>c.name+' '+weights()[c.id]+'%'));
      if(mode==='local')headers.push('实用分');
      const job=mode==='harness'&&getJobs().find(j=>protocol(j)===key);
      const dual=dualScores(job),control=isControl(job);
      const tools=harnessFields(job),checks=control?[]:acceptanceFields;
      const groups=control?['control']:groupKeys;
      if(mode==='harness')headers.push('专项版本','DSH 版本','任务分组',dual?'严格均分':'端到端任务分',
        ...(dual?['实用均分','测试次数','随机种子','未通过原因',
          ...['严格','实用'].flatMap(label=>['最低分','最高分','总体标准差','第1次','第2次','第3次'].map(field=>label+field))]:[]),
        ...tools.map(([,label])=>label),
        ...checks.map(([,label])=>label),
        ...groups.flatMap(g=>['通过题数','总题数',...(dual?['实用分']:[])].map(label=>harnessGroups[g]+' '+label)));
      const unit=mode==='harness'?'任务尝试':'请求';
      headers.push('功耗来源',...fields.map(([,label])=>label),...(mode==='performance'?[energyLabel]:[]),'记录'+unit+'数',
        ...usageFields.flatMap(([key,label])=>[usageLabel(mode,key,label),label+' 有效'+unit+'数']));
      const data=orderedRows().map(({job:j,row:r,place})=>[
        ...(energy?[place]:[]),
        ...base(j,r),
        ...(abilities[mode]?[score(r),...d.categories.map(c=>r.categories?.[c.id])]:mode==='local'?[r.score]:[]),
        ...(mode==='harness'?[j.suiteVersion,j.dshVersion,groupLabel(j),r.score,
          ...(dual?[r.practicalScore,j.repeats,seeds(j.repeats),failureText(r.metrics.harness),...['strict','practical'].flatMap(k=>{
            const stats=r.metrics.harness?.stats;
            return [stats?.[k].min,stats?.[k].max,stats?.[k].sd,...[0,1,2].map(i=>stats?.runs[i]?.[k])];
          })]:[]),
          ...tools.map(([k])=>r.metrics?.harness?.[k]),
          ...checks.map(([k])=>r.metrics?.harness?.runtime?.[k]),
          ...groups.flatMap(g=>{const m=groupResult(r,g);return [m?.passed,m?.total,...(dual?[m?.practicalScore]:[])]})]:[]),
        powerSource(r),...fields.map(([field])=>metric(r,field)),...(mode==='performance'?[energyCount(r)]:[]),r.metrics.usage?.requests,
        ...usageFields.flatMap(([k])=>[r.metrics.usage?.[k],r.metrics.usage?.counts[coverageKey(k)]])
      ]);
      saveCSV(headers,data);
    }
    function exportView(){
      const jobs=getJobs();
      show('导出评测报告',`<p>JSON 包含设备信息、显卡采样与逐题原始输出，可在另一台设备导入。榜单页支持导出当前条件下的 CSV。</p>
        <p>导入时，${reportSizes}超过 96 MiB 的可导入报告会尝试压缩为 .json.gz。</p>
        <p>大批次可展开「逐模型导出」，单独下载各模型的完整答卷和工具记录。超过 384 MiB 的报告仅可备份为原始 JSON，无法整份导入。</p>
        <p>桌面版如未弹出下载，请按 Ctrl+B 在浏览器中导出。运行中或暂停的报告无法导入。</p>
        ${jobs.map(j=>`<div class="b-flex b-between b-line"><span>${date(j.created)} · ${modes[j.mode]} · ${escape(j.mode==='harness'?groupLabel(j):versionLabel(j))} · ${escape(j.done)}/${escape(j.total)}</span>
          ${btn('json','JSON','save',j.id)}</div>
          ${j.rows.length>1?`<details class="b-waiting"><summary>逐模型导出 · ${j.rows.length} 个模型</summary>
            ${j.rows.map(r=>`<div class="b-flex b-between b-line">${modelLabel(r,j)}
              ${btn('json-model','单模型 JSON','save',j.id,'b-secondary',`data-model="${escape(r.model)}"`)}</div>`).join('')}
          </details>`:''}`).join('')||empty('还没有可导出的报告','请先完成评测或导入已有结果。','save')}`);
    }
    async function exportJSON(id,model){
      if(d.demo)return;
      const path=model?'report-model/'+encodeURIComponent(id)+'/'+encodeURIComponent(model):'report/'+encodeURIComponent(id);
      const data=await call(path);
      if(!alive||d.demo||data.demo||data.job.demo)return;
      const name='luma-'+data.job.profile+'-'+id+(model?'-'+model:'')+'.json';
      const json=new Blob([JSON.stringify(data)],{type:'application/json;charset=utf-8'});
      if(json.size>reportLimit){
        download(name,json,json.type);
        const hint=data.job.rows.length>1?'请在「导出」中展开「逐模型导出」分别下载。':'请妥善保存该文件以备查阅。';
        return error(Error('此报告超过 384 MiB，已请求下载原始 JSON 备份，暂不支持整份导入。'+hint));
      }
      if(json.size>compressedLimit&&typeof CompressionStream==='function'){
        const gzip=await new Response(json.stream().pipeThrough(new CompressionStream('gzip'))).blob().catch(()=>null);
        if(!alive||d.demo)return;
        if(gzip&&gzip.size<=compressedLimit)return download(name+'.gz',gzip,'application/gzip');
      }
      download(name,json,json.type);
    }
    function importView(){
      show('导入评测报告',`<form class="b-stack" data-b-form="import">
        <p>选择另一台设备导出的 JSON 或 .json.gz 报告。${reportSizes}仅接受已完成、未完成或已取消的任务。导入前会验证显卡分组，导入后仅供查看。</p>
        <p>支持题库 ${escape((d.versions||[d.version]).join('、'))}。旧版答卷按原题和原规则重新评分，与新版分榜展示。</p>
        <p>Harness v4 至 v${currentHarness} 会核对工具调用的成功记录、文件可见范围和轮次顺序。控制加赛按独立版本分榜。记录一致无法证明报告来源，请只导入可信文件。</p>
        <input name="report" type="file" accept="application/json,.json,.json.gz,.gz,application/gzip" required aria-label="评测报告">
        <div class="b-flex b-end">${btn('close','取消')}<button type="submit" class="b-primary">确认导入</button></div>
      </form>`);
    }
    function setPage(next){
      if(next==='compare'&&(page==='energy'||page==='perf')){
        energyOnly=page==='energy';selected.clear();
      }
      page=next;
      const prev=mode;
      if (next==='perf'||next==='energy') mode='performance';
      else if (['local','context','harness'].includes(next)) mode=next;
      else if (['rank','matrix','compare'].includes(next)&&!abilities[mode]&&!(next==='compare'&&['performance','harness'].includes(mode))) mode='standard';
      if(prev!==mode) clearFilter();
      draw();
    }
    function clearFilter(){
      key='';selected.clear();cross=false;energyOnly=false;
    }
    async function getLibrary(){
      const prev=page;
      if (await fetchBank()&&page===prev) setPage('bank');
    }
    function toggleSelection(value){
      if (selected.has(value)) selected.delete(value);
      else if(selected.size<4) selected.add(value);
      else toast('最多同时对比 4 个配置。');
      draw();
    }
    async function toggleDemo(){
      if(busy||d.active||d.offlineDemo)return;
      busy=true;
      try { await refresh(true,!d.demo); }
      finally { busy=false; }
    }
    async function refresh(force=true,preview=d?.demo??startDemo){
      const serial=++ticket,prev=d,next=await call('state',undefined,preview);
      if(!alive||serial!==ticket) return;
      if(!!next.demo!==preview||next.jobs.some(j=>!!j.demo!==preview))throw Error('数据来源不一致，请刷新页面');
      if(prev&&!!prev.demo!==preview){
        if(preview)realView={page,mode,profile,key,custom,sort,perfSort,dshSort,bank,library,category,search,limit,questionType,bankGroup};
        close();
        dialog.replaceChildren();
        delete dialog.dataset.job;
        clearFilter();
        demoReports.clear();
        archives.clear();
        bank=undefined;library='standard';category=search=questionType=bankGroup='';limit=20;
        lastReport=lastModel=lastQuestions=curveModel=null;
        histAll=false;custom=null;sort='score';perfSort='tps';dshSort='score';
        mode='standard';page='rank';
        if(!preview&&realView)({page,mode,profile,key,custom,sort,perfSort,dshSort,bank,library,category,search,limit,questionType,bankGroup}=realView);
        else profile=preview?profile:undefined;
        onModeChange(preview);
      }
      d=next;
      if (!prev && d.offlineDemo && window.location?.hash==='#control') {
        await fetchBank();
        if (!alive || serial!==ticket) return;
        if (bank?.control) {library='control';page='bank';}
      }
      clearTimeout(liveExpiry);
      if(d.live&&Number.isFinite(d.live.ageMs)&&d.live.ageMs<=2500){
        liveExpiry=setTimeout(()=>{
          if(!alive||d!==next)return;
          d.live={...d.live,ageMs:Infinity};
          updateLive();
        },2500-d.live.ageMs);
      }
      if(!profile) {
        profile=d.detected||d.profiles[0].id;
        const recent=!d.demo&&getJobs().find(j=>j.rows.some(r=>r.status==='completed'));
        if(recent) {
          mode=recent.mode;
          page=mode==='performance'?'perf':abilities[mode]?'rank':mode;
          key=protocol(recent,page==='context');
        }
      }
      if(force||!prev||prev.active!==d.active||JSON.stringify(prev.jobs)!==JSON.stringify(d.jobs)) {
        if (page!=='bank'||force||!prev) draw();
        else {
          // Keep a user's expanded questions intact while background tasks progress.
          const ribbon=$('.b-ribbon');
          if(ribbon)ribbon.outerHTML=notice();
          if(!d.active) {
            const start=$('[data-b-action="start"]');
            if(start)start.disabled=!canAct(d,profile);
          }
        }
        if(dialog.open&&dialog.dataset.job){
          const job=d.jobs.find(j=>j.id===dialog.dataset.job);
          if(job)dialog.querySelector('.b-modal-body').innerHTML=jobView(job);
        }
      } else if (d.active) updateLive();
    }
    async function runAction(kind,payload,file,gzip) {
      if (busy||d.demo||d.offlineDemo) return;
      busy=true;
      try {
        const result=file?await uploadReport(file,gzip):await call(kind,payload);
        const {id}=result;
        if (!alive) return;
        close();
        const target=kind==='import'?(result.profile&&result.mode?result:payload?.job):kind==='start'?payload:null;
        if(target) { profile=target.profile;mode=target.mode;clearFilter(); }
        page='history';
        await refresh();
        const j=d.jobs.find(x=>x.id===id);
        if(j&&target) key=protocol(j);
        toast(kind==='import'?'报告已导入':kind==='start'?'已启动评测':'任务状态已更新');
      } finally {busy=false}
    }
    async function submit(e){
      e.preventDefault();e.stopPropagation();
      const form=e.target,submitter=e.submitter,data=new FormData(form);
      if (submitter) submitter.disabled=true;
      try {
        switch(form.dataset.bForm){
          case 'weights': {
            const next=Object.fromEntries(d.categories.map(c=>[c.id,+data.get(c.id)]));
            if (Object.values(next).reduce((x,y)=>x+y,0)!==100) throw Error('权重合计须为 100%。');
            custom=next;close();draw();break;
          }
          case 'start': {
            const models=data.getAll('models');
            if(!models.length) throw Error('请选择至少一个模型配置。');
            const long=data.get('mode')==='context',harness=data.get('mode')==='harness',tiers=data.getAll('tiers').map(Number);
            const groups=data.get('harnessSuite')==='control'?['control']:data.getAll('groups').filter(g=>groupKeys.includes(g));
            if(long&&!tiers.length)throw Error('请至少选择一个上下文档位。');
            if(harness&&!d.dsh?.available)throw Error('未检测到兼容的 DeepSeek Harness。');
            if(harness&&!groups.length)throw Error('请至少选择一个任务分组。');
            await runAction('start',{profile,models,mode:data.get('mode'),
              ...(long?{tiers,ctx:Math.max(...tiers)}:{ctx:+data.get('ctx')}),
              ...(harness?{harnessEngine:'dsh',groups}:{}),
              timeout:+data.get('timeout'),thinking:!long&&!harness&&data.has('thinking'),
              repeats:harness?+data.get('harnessRepeats'):+data.get('repeats')||1});
            break;
          }
          case 'import': {
            const file=data.get('report');
            const gzip=/\.gz$/i.test(file?.name)||file?.type==='application/gzip';
            if(!file?.size||file.size>(gzip?compressedLimit:reportLimit))throw Error('请选择有效的报告。'+reportSizes);
            if(gzip||file.size>compressedLimit){
              if(alive&&dialog.open&&form.isConnected)await runAction('import',null,file,gzip);
              break;
            }
            let report;
            try {report=JSON.parse((await file.text()).replace(/^\uFEFF/,''))}
            catch {throw Error('文件不是有效的 JSON。')}
            if(!report?.job||!Array.isArray(report.answers)) throw Error('请选择从本评测页导出的 JSON 报告。');
            if (alive&&dialog.open&&form.isConnected) await runAction('import',report);
            break;
          }
        }
      } catch(err){ error(err) }
      finally {if(submitter)submitter.disabled=false}
    }
    async function click(e) {
      const target=e.target.closest('button[data-b-action]')||e.target.closest('[data-b-curve]')?.querySelector('[data-b-action="curve"]');
      if(!target||!root.contains(target)) return;
      e.stopPropagation();
      if(target.disabled||busy) return;
      const {bAction:action,v,model}=target.dataset;
      target.disabled=true;
      try {
        switch(action){
          case 'demo': await toggleDemo();break;
          case 'curve':
            if(d.demo){
              curveModel=v;
              for(const row of root.querySelectorAll('[data-b-curve]')){
                const on=row.dataset.bCurve===v;
                row.classList.toggle('b-picked',on);
                row.querySelector('[data-b-action="curve"]').setAttribute('aria-pressed',on);
              }
              await drawDemoCurves();
            }
            break;
          case 'close': close();break;
          case 'refresh': await refresh();break;
          case 'device': profile=v;clearFilter();draw();break;
          case 'page': if(v==='bank')await getLibrary();else setPage(v);break;
          case 'all': histAll=!histAll;draw();break;
          case 'category': category=v;library=target.dataset.library||mode;search='';limit=20;questionType='';bankGroup='';await getLibrary();break;
          case 'more': {
            limit+=20;
            const box=$('.b-bank'),open=[...box.querySelectorAll('details')].map(node=>node.open);
            box.innerHTML=questionList();
            box.querySelectorAll('details').forEach((node,i)=>node.open=!!open[i]); break;
          }
          case 'select': toggleSelection(v);break;
          case 'sort': sort=v;draw();break;
          case 'perf-sort': perfSort=v;draw();break;
          case 'dsh-sort': dshSort=v;draw();break;
          case 'start': startView();break;
          case 'toggle': {
            const checks=[...dialog.querySelectorAll('[name="models"]')],all=checks.every(x=>x.checked);
            checks.forEach(x=>x.checked=!all);break;
          }
          case 'toggle-groups': {
            const checks=[...dialog.querySelectorAll('[name="groups"]')],all=checks.every(x=>x.checked);
            checks.forEach(x=>x.checked=!all);updateGroupCount();break;
          }
          case 'weights': weightView();break;
          case 'reset': custom=null;close();draw();break;
          case 'exports': exportView();break;
          case 'json': await exportJSON(v);break;
          case 'json-model': await exportJSON(v,model);break;
          case 'csv': csv();break;
          case 'trial-csv': trialCSV();break;
          case 'import': importView();break;
          case 'answers': await answers(v,model,target.dataset.tier,target.dataset.group);break;
          case 'job': {
            const j=d.jobs.find(x=>x.id===v);
            if(j) { show(modes[j.mode]+' · 任务详情',jobView(j));dialog.dataset.job=j.id; }
            break;
          }
          case 'cancel': show('取消当前任务',`<p>停止后将保留已有记录，未完成的模型不会计入排名。</p>
            <div class="b-flex b-end">${btn('close','返回')}${btn('confirm-cancel','确认取消','stop',v,'b-danger')}</div>`);break;
          case 'confirm-cancel': await runAction('cancel',{id:v});break;
          case 'pause': case 'resume': case 'retry': await runAction(action,{id:v});break;
        }
      } catch(err){ error(err) }
      finally {target.disabled=false}
    }
    function change(e){
      const input=e.target,v=input.value;
      switch(input.dataset.bChange){
        case 'new-mode': updateCtx();return;
        case 'start-group': updateGroupCount();return;
        case 'mode': mode=v;clearFilter();break;
        case 'protocol': clearFilter();key=v;break;
        case 'category': category=v;limit=20;break;
        case 'difficulty': questionType=v;limit=20;break;
        case 'library': library=v;category='';questionType='';bankGroup='';search='';limit=20;break;
        case 'bank-group': bankGroup=v;category='';limit=20;break;
        case 'compare': toggleSelection(v);return;
        case 'cross': cross=input.checked;selected.clear();break;
        case 'energy-only': energyOnly=input.checked;selected.clear();break;
        case 'answer-filter': answerFilter=v;$('.b-outcomes').innerHTML=answerList(answerFilter);return;
        case 'answer-group': answerGroup=v;$('.b-outcomes').innerHTML=answerList(answerFilter);return;
        case 'answer-trial': answerTrial=v;$('.b-outcomes').innerHTML=answerList(answerFilter);return;
        default:return;
      }
      draw();
    }
    function input(e){
      if(e.target.matches('[data-b-search]')){
        search=e.target.value;limit=20;$('.b-bank').innerHTML=questionList();
      } else if(e.target.matches('[data-b-weight]')) {
        const sum=[...dialog.querySelectorAll('[data-b-weight]')].reduce((x,y)=>x+Number(y.value),0);
        $('[data-b-total]').textContent='合计 '+sum+'%';
      }
    }
    root.addEventListener('click',click);
    root.addEventListener('submit',submit);
    root.addEventListener('change',change);
    root.addEventListener('input',input);
    root.addEventListener('keydown',e=>{ if(dialog.open)e.stopPropagation() });
    dialog.addEventListener('cancel',()=>{++modalTicket});
    detach=()=>{alive=false;clearTimeout(timer);clearTimeout(liveExpiry);++ticket;++modalTicket;dialog.close();root.remove()};
    async function poll(){
      if(!alive) return;
      try{ if (!document.hidden&&!busy&&(!d||d.active)) await refresh(false) }
      catch(err){
        if(!alive) return;
        if(!d) shell.innerHTML=`<section class="b-card b-padding">${empty('读取评测数据失败',err.message)}${btn('refresh','重新连接','refresh')}</section>`;
        else toast('无法刷新任务状态，请检查本地服务。',true);
      }
      if(alive) timer=setTimeout(poll,1000);
    }
    poll();
  }
  window.LumaBench={mount,unmount};
})();
