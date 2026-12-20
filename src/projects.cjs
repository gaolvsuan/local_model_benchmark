'use strict';
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {evidenceError,modern,staged,v8,v9,v10,v11}=require('./evidence.cjs');
const {canonicalSQL}=require('./equivalent-sql.cjs');
const {canonicalCode}=require('./equivalent-code.cjs');

const groups=['base','dialogue','code','tools','repair','project'];
const groupOf=q=>q.group || 'base';
const budget=q=>(q.group ? 24 : 12)*(staged(q)?2:1);
const toolNames=q=>q.edits ? ['list_files','read_file','search_files','edit_file','run_checks'] :
  ['list_files','read_file',...(!modern(q)||q.write?['write_json']:[]),...(q.searches?['search_files']:[])];

// Shared with the DSH virtual filesystem via function.toString(). Preserve
// strings and indentation. Only ignore horizontal space near punctuation
// known to admit it in the respective fixtures. This is not a code sandbox.
function fingerprint(text,hash,path='',legacy=false,spacing) {
  // Exact templates prescribe the whitespace too, including the final newline.
  if (spacing==='exact') return hash('sha256').update(text).digest('hex');
  if (legacy) path='';
  const operator=legacy || spacing==='v3' ? /[=+*/<>%-]/ : /[!&|?^~.=+*/<>%-]/;
  const css=path.endsWith('.css'),sql=path.endsWith('.sql');
  // A space can split a tag, a CSS identifier or a CSS function token.
  const flexible=css ? /,/ : path.endsWith('.html') ? /=/ : /[,:()=+*/<>%-]/;
  const normalized=text.replaceAll('\r\n','\n').replace(/\n$/,'').split('\n').map(line=>{
    // Header names include every character between < and >.
    if (path.endsWith('.cpp') && /^[ \t]*#include/.test(line))
      return line.replace(/#include[ \t]*</,'#include<').replace(/[ \t]+$/,'');
    const indent=line.match(/^[ \t]*/)[0];
    const parts=line.slice(indent.length).match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60|[^\s"'`]+?(?=["'\x60\s]|$)|\s+|./g) || [];
    return indent+parts.map((part,i)=>{
      if (!(legacy?/^\s+$/:/^[ \t]+$/).test(part)) return part;
      const left=parts[i-1]?.at(-1),right=parts[i+1]?.[0];
      if (!right) return '';
      // Keep bound parameters and the C++ scope operator indivisible.
      if (!legacy && left===':' && (sql || right===':')) return ' ';
      if (css && left===':') return '';
      // Never join separate operators, e.g. "! ==" must not become "!==".
      if ((flexible.test(left) || flexible.test(right)) &&
          !(operator.test(left) && operator.test(right))) return '';
      return ' ';
    }).join('');
  }).join('\n');
  return hash('sha256').update(normalized).digest('hex');
}
// These bounded alternatives are eligible for execution, NOT automatic
// credit. Include plausible mistakes and equivalent expressions. The private
// suite decides whether the selected implementation actually works.
const executableChoices={
  'harness-61':['Math.round','Math.trunc'],
  'harness-62':['r.n === config.minTokens','r.n <= config.minTokens'],
  'harness-63':['Math.floor'],
  'harness-64':['b[1] - b[1]'],
  'harness-65':['a !== null && b','a && b !== null'],
  'harness-66':['** (input.attempt + 1)'],
  'harness-67':['[...new Set(ids)].slice(1, config.k)'],
  'harness-68':['a[2] - a[2]'],
  'harness-69':['input.turns[i] < left'],
  'harness-70':['Math.ceil(xs.length * config.percent / 100) - 2'],
  'harness-71':['i !== config.limit','i > config.limit'],
  'harness-72':['b[3] - a[3]'],
};
// Expand only an approved literal or expression in a trusted file. v5
// compares the resulting files byte-for-byte, including unrelated layout.
// Nothing in this list is substituted into model-supplied text.
function spellings(id,path,text) {
  const replace=(token,choices)=>choices.map(value=>text.replace(token,()=>value));
  if (id==='harness-25') {
    const py=path==='api/metrics.py';
    if (!py && path!=='web/latency.ts') return [];
    const op=py?'/':'*';
    const values=['1000','1000.0','1_000','1_000.0','1e3','1E3','1e+3','1E+3'];
    return replace(/ [*/] 1000(?:\.0)?\b/,values.flatMap(x=>[' '+op+' '+x,op+x]));
  }
  if (id==='harness-28' && path==='reports/daily.sql') {
    const names=['watts','"watts"'];
    return replace('COUNT(watts)',['','readings.','"readings".'].flatMap(prefix=>
      names.map(name=>'COUNT('+prefix+name+')')));
  }
  if (id==='harness-54' && path==='archive/names.py')
    return replace('{n:03d}',['{n:0=3d}','{n:0>3d}']);
  if (id==='harness-55' && path==='web/units.js')
    return replace('1048576',['0x100000','0X100000','0o4000000','0O4000000','0b100000000000000000000','0B100000000000000000000']);
  if (id==='harness-60' && path==='monitor/cells.js') return replace('w === null',['null === w']);
  if (id==='harness-60' && path==='monitor/avg.py') return replace('w is not None',['None is not w']);
  return [];
}
// Expand only the expression being repaired. Keep every byte outside these
// literals exact. In particular, do not normalize arbitrary submitted text.
function spellingsV8(id,path,text) {
  const replace=(token,choices)=>choices.map(value=>text.replace(token,()=>value));
  const access=(obj,key)=>[obj+'.'+key,obj+"['"+key+"']",obj+'["'+key+'"]'];
  const identifiers=name=>[name,'"'+name+'"','['+name+']','`'+name+'`'];
  const column=(table,name)=>['',...identifiers(table).map(t=>t+'.')].flatMap(prefix=>
    identifiers(name).map(field=>prefix+field));
  const thousand=['1000','1_000','10_00','100_0','1_0_00','1_00_0','10_0_0','1_0_0_0',
    '0x3e8','0x3E8','0X3E8','0X3e8','0o1750','0O1750','0b1111101000','0B1111101000'];
  if (id==='harness-25' && (path==='api/metrics.py' || path==='web/latency.ts')) {
    const py=path.endsWith('.py'),op=py?'/':'*';
    const values=[...thousand,...['1000','1_000'].flatMap(n=>['.','.0','.00','.000'].map(s=>n+s)),
      ...['1','1.0'].flatMap(n=>['e3','E3','e+3','E+3'].map(s=>n+s))];
    const lhs=py?['elapsed_ms']:access('row','ttft_s');
    const token=py?/elapsed_ms \/ 1000(?:\.0)?\b/:/row\.ttft_s \* 1000(?:\.0)?\b/;
    return replace(token,lhs.flatMap(left=>values.flatMap(n=>[left+' '+op+' '+n,left+op+n])));
  }
  if (id==='harness-28' && path==='reports/daily.sql')
    return replace('COUNT(watts) AS sample_count',column('readings','watts').flatMap(field=>
      identifiers('sample_count').map(alias=>'COUNT('+field+') AS '+alias)));
  if (id==='harness-28' && path==='reports/map.py')
    return replace('row["sample_count"]',["row['sample_count']"]);
  if (id==='harness-36' && path==='rank/cache.js')
    return replace('a.latency - b.latency',access('a','latency').flatMap(a=>
      access('b','latency').map(b=>a+' - '+b)));
  if (id==='harness-50' && path==='db/report.sql')
    return replace("d.id = r.device_id AND r.status = 'ok'",["r.status = 'ok' AND d.id = r.device_id"]);
  if (id==='harness-54' && path==='archive/names.py')
    return replace('{n:03d}',['{n:=03d}','{n:>03d}','{n:0=03d}','{n:0>03d}']);
  if (id==='harness-55' && path==='memory/estimate.cpp')
    return replace('static_cast<std::uint64_t>',['static_cast< std::uint64_t >',
      'static_cast< std::uint64_t>','static_cast<std::uint64_t >']);
  if (id==='harness-57' && path==='trace/export.sql')
    return replace('CAST(ms AS INTEGER)',column('samples','ms').map(field=>'CAST('+field+' AS INTEGER)'));
  if (id==='harness-57' && path==='trace/series.js')
    return replace('Number(a.ms) - Number(b.ms)',access('a','ms').flatMap(a=>
      access('b','ms').map(b=>'Number('+a+') - Number('+b+')')));
  if (id==='harness-58' && path==='preferences/save.js')
    return replace('seconds * 1000',thousand.map(n=>'seconds * '+n));
  if (id==='harness-58' && path==='preferences/load.js')
    return replace('record.timeoutMs / 1000',access('record','timeoutMs').flatMap(left=>
      thousand.map(n=>left+' / '+n)));
  if (id==='harness-60' && path==='monitor/avg.py')
    return replace('w is not None',['not (w is None)','not (None is w)','not w is None','not None is w',
      '(w is not None)','(None is not w)']);
  if (id==='harness-60' && path==='monitor/cells.js')
    return replace("w === null ? '—' : String(w)",["w !== null ? String(w) : '—'","null !== w ? String(w) : '—'"]);
  if (id==='harness-65' && path==='src/energy.js')
    return replace('a !== null && b !== null',['null !== a && null !== b',
      'null !== a && b !== null','a !== null && null !== b']);
  if (id==='harness-71' && path==='src/journal.js')
    return replace('i < config.limit',['i != config.limit']);
  return [];
}
// Expand only the changed expression in the trusted v8 files. Grouping a
// conversion, for example, must not relax whitespace in the surrounding code.
function spellingsV9(id,path,approved) {
  const replace=(text,token,choices)=>choices.map(value=>text.replace(token,()=>value));
  const base=approved[0];
  if (id==='harness-25' && (path==='api/metrics.py' || path==='web/latency.ts')) {
    const py=path.endsWith('.py');
    const token=py?/elapsed_ms *\/ *[^\s}]+/:/row(?:\.ttft_s|\[['"]ttft_s['"]\]) *\* *[^\s)]+/;
    const result=approved.map(text=>text.replace(token,'($&)'));
    // Use an exact power of ten. Dividing by 0.001 instead of multiplying
    // by 1000 can change rounding near a half millisecond.
    const left=py?'elapsed_ms / ':'row.ttft_s * ';
    return result.concat(replace(base,token,['(1000)','(1_000)','10 ** 3','10**3','(10 ** 3)','(10**3)']
      .map(value=>left+value)));
  }
  if (id==='harness-28' && path==='reports/daily.sql') {
    // SQLite folds ASCII field names, but the alias is a case-sensitive
    // key in the consumer. Keep the original alias and surrounding query.
    const names=[...'watts'].reduce((xs,c)=>xs.flatMap(x=>[x+c,x+c.toUpperCase()]),['']);
    const fields=['','readings.','READINGS.'].flatMap(prefix=>names.map(name=>prefix+name));
    return replace(base,'COUNT(watts)',[...fields,'(watts)',' watts ',' readings.watts '].map(s=>'COUNT('+s+')'));
  }
  if (id==='harness-30' && (path==='worker/retry.py' || path==='ui/retry.ts'))
    return replace(base,'250 * 2 ** (n - 1)',['250 * (2 ** (n - 1))','(250 * 2 ** (n - 1))','(250 * (2 ** (n - 1)))']);
  if (id==='harness-54' && path==='archive/names.py')
    return replace(base,'{n:03d}',['{n:003d}','{(n):03d}','{n :03d}','{ n:03d}','{ n :03d}']);
  if (id==='harness-57' && path==='trace/export.sql')
    return approved.flatMap(text=>{
      const cast=/CAST\(([^()]+) AS INTEGER\)/,field=cast.exec(text)?.[1];
      if (!field) return [];
      return replace(text,cast,['CAST ('+field+' AS INTEGER)','CAST( '+field+' AS INTEGER )',
        'CAST ( '+field+' AS INTEGER )','CAST(('+field+') AS INTEGER)']);
    });
  if (id==='harness-57' && path==='trace/series.js')
    return approved.map(text=>text.replace(/Number\([^)]+\) - Number\([^)]+\)/,'($&)'));
  if (id==='harness-60' && path==='monitor/avg.py')
    return replace(base,'w is not None',['w != None','None != w','(w != None)','(None != w)']);
  if (id==='harness-60' && path==='monitor/cells.js')
    return approved.map(text=>text.replace(/(?:w [!=]== null|null [!=]== w)/,'($&)'));
  return [];
}
// Enumerate source variants from local fixtures only. The grader resolves a
// matching program here again, never trusting a submitted digest or source.
function variantsFor(q,path) {
  let variants=[q.files[path]];
  for (const edit of q.edits.filter(e=>e.path===path)) {
    const candidates=q.group==='project' && edit.round===5 ? executableChoices[q.baseId||q.id] : [];
    variants=variants.flatMap(text=>[edit.after,...(edit.alternatives||[]),...candidates].map(value=>
      text.replace(edit.before,()=>value)));
  }
  if (!modern(q)) return variants;
  const id=q.baseId||q.id;
  const approved=new Set([...variants,...variants.flatMap(text=>spellings(id,path,text)),
    ...(v8(q)?variants.flatMap(text=>spellingsV8(id,path,text)):[])]);
  if (v9(q)) for (const text of spellingsV9(id,path,[...approved])) approved.add(text);
  return [...approved];
}
// The DSH profile contains digests, not solutions or hidden tests. The
// runtime repeats the same lookup using the repository's own rules.
function formKey(id,path,text,hash,extended=false) {
  const parse=path.endsWith('.sql')?canonicalSQL:canonicalCode;
  const form=parse(id,path,text,extended);
  return form===null?null:hash('sha256').update(JSON.stringify([id,path,form])).digest('hex');
}
function resolvedIndex(text,path,rule,hash) {
  const exact=rule.accepted.indexOf(fingerprint(text,hash,path,rule.legacy,rule.spacing));
  if (exact!==-1 || !rule.forms) return exact;
  const key=formKey(rule.id,path,text,hash,rule.extended);
  return key && Object.hasOwn(rule.forms,key)?rule.forms[key]:-1;
}
const resolverSource=[fingerprint,canonicalSQL,canonicalCode,formKey,resolvedIndex].join('\n');
function rulesFor(q) {
  if (!q.edits) return;
  const rules={};
  const legacy=q.legacyHarness===true;
  // Old jobs must keep their historical whitespace policy.
  const exact=modern(q) || q.group==='project' || /空格/.test(q.prompt);
  const spacing=legacy ? undefined : q.harnessV3 ? 'v3' : exact ? 'exact' : undefined;
  for (const path of new Set(q.edits.map(e=>e.path))) {
    const changes=q.edits.filter(e=>e.path===path);
    const variants=variantsFor(q,path),id=q.baseId||q.id;
    const forms={};
    // For projects, only the intended repair is eligible for additional
    // spellings. Wrong executable choices remain subject to hidden tests.
    if (v10(q)) for (const [i,text] of variants.entries()) {
      if (i && q.group==='project' &&
          !(v11(q) && id==='harness-61' && text.includes('Math.trunc('))) continue;
      const key=formKey(id,path,text,createHash,v11(q));
      if (key && !Object.hasOwn(forms,key)) forms[key]=i;
    }
    rules[path]={...(Object.keys(forms).length && {id,forms,...(v11(q)&&{extended:true})}),...(legacy && {legacy}),...(spacing && {spacing}),
      accepted:variants.map(s=>fingerprint(s,createHash,path,legacy,spacing)),
      errors:changes.map(e=>e.test+' · '+e.error)};
  }
  return rules;
}

// Virtual files only. No import, evaluation or execution of a submitted patch.
// The same code replays saved edits without trusting an imported pass flag.
function operations(files,rules,hash) {
  return {
    search_files({query}) {
      if (typeof query!=='string' || !query.trim() || query.length>256) throw Error('Invalid search');
      const hits=[];
      for (const [path,text] of files) text.split('\n').forEach((line,index)=>{
        if (hits.length<40 && line.includes(query)) hits.push({path,line:index+1,text:line.slice(0,600)});
      });
      return hits;
    },
    edit_file({path,before,after}) {
      if (!rules || !Object.hasOwn(rules,path) || !files.has(path)) throw Error('Path not editable');
      const text=files.get(path);
      if (typeof before!=='string' || !before || before.length>4096 || typeof after!=='string' ||
          after.length>4096 || after===before || text.indexOf(before)<0 ||
          text.indexOf(before)!==text.lastIndexOf(before)) throw Error('Expected one exact match. Re-read file.');
      const out=text.replace(before,()=>after);
      if (out.length>16384) throw Error('File too large');
      files.set(path,out);
      return {updated:path};
    },
    run_checks() {
      if (!rules) throw Error('No checks');
      const failures=[];
      for (const [path,rule] of Object.entries(rules)) {
        if (resolvedIndex(files.get(path),path,rule,hash)<0) failures.push(...rule.errors);
      }
      return {passed:failures.length===0,failures};
    },
  };
}

// Successful tools can share a step only when no required dependency or
// explicit standalone action is involved. Rejected probes still count as
// attempts, even when a later call succeeds.
function sequenceError(q,h) {
  if (!staged(q)) return '';
  const events=h.events,allowed=toolNames(q),final=q.turns?.length||1;
  const id=q.baseId||q.id;
  const strict=v8(q),seen=new Map(),modified=new Map();
  const writeSteps=v9(q) && q.write && new Set(events.filter(e=>e.tool==='write_json').map(e=>e.step));
  const counts=new Map();
  for (const e of events) counts.set(e.step,(counts.get(e.step)||0)+1);
  let written=0,search=0;
  for (const [i,e] of events.entries()) {
    if (!allowed.includes(e.tool) ||
        (['write_json','run_checks'].includes(e.tool) && e.round!==final) ||
        (e.tool==='edit_file' && q.turns && !q.edits?.some(t=>t.round===e.round)))
      return '调用本轮未开放的工具';
    if (strict) {
      if (v9(q) && e.ambiguous && e.tool!=='write_json') return '工具参数含重复键或数值精度丢失';
      if (writeSteps && e.tool==='read_file' && e.path===q.write.path && writeSteps.has(e.step))
        return '读写交付文件须分步调用';
      if (modified.get(e.path)===e.step && ['read_file','edit_file'].includes(e.tool))
        return '同一文件编辑后须分步读取或再次编辑';
      if (e.tool==='read_file' && e.ok && seen.get(e.path)?.round!==e.round) seen.set(e.path,e);
      if (e.tool==='edit_file' || e.tool==='write_json') {
        const required=(q.turns?.[e.round-1]||q).requiredReads;
        if (required.some(path=>seen.get(path)?.round!==e.round || seen.get(path).step>=e.step))
          return e.tool==='edit_file'?'编辑前未读完本轮材料':'写入前未读完本轮材料';
        if (e.tool==='edit_file' && e.ok) modified.set(e.path,e.step);
      }
    }
    if (e.tool==='write_json' && e.ok) written=e.step;
    if (e.tool==='read_file' && e.path===q.write?.path && e.step===written)
      return '需要分步写入再读取交付物';
    if (e.tool==='run_checks' && counts.get(e.step)!==1) return '需单独调用 run_checks';
    if (q.searches) {
      if (v9(q) && e.tool==='search_files' && counts.get(e.step)!==1)
        return '每次检索都须单独调用 search_files';
      if (!i && (e.tool!=='list_files' || !e.ok || e.round!==1 || counts.get(e.step)!==1))
        return '需先单独列出目录';
      if (search<q.searches.length && i) {
        if (e.tool!=='search_files' || e.round!==1 || counts.get(e.step)!==1 || e.query!==q.searches[search])
          return '需逐次单独检索后再读取材料';
        if (e.ok) search++;
      }
    }
  }
  if (q.searches && (!events.length || search!==q.searches.length)) return '缺少指定检索';
  const reads=events.filter(e=>e.tool==='read_file' && e.ok);
  if (q.group==='repair') {
    const first=events[0];
    if (first?.tool!=='run_checks' || !first.ok || first.passed) return '需要先取得失败报告';
  }
  if (!q.group) {
    const first=reads.find(e=>e.path===q.requiredReads[0]);
    if (v9(q) && ['harness-01','harness-02','harness-04'].includes(id) && reads.length &&
        (reads[0]!==first || reads.some(e=>e.step===first.step && e.path!==first.path)))
      return '首次成功读取的文件不符合要求';
    if (['harness-01','harness-02','harness-04','harness-06','harness-08','harness-12'].includes(id) &&
        reads.some(e=>q.requiredReads.slice(1).includes(e.path) && (!first || e.step<=first.step)))
      return '需先读取指向其他材料的文件';
    if (id==='harness-04' && !events.some(e=>e.tool==='list_files' && e.ok && e.step<first?.step))
      return '未先查找索引';
  }
  return '';
}

function verifyProject(q,h,grade,validate) {
  const events=h.events;
  const allowed=toolNames(q);
  const invalid=evidenceError(q,h,allowed,budget(q));
  if (invalid) return invalid;
  const order=sequenceError(q,h);
  if (order) return order;
  if (events.some(e=>!allowed.includes(e.tool))) return '调用未授权工具';
  const rounds=q.turns?.length || 1;
  if (q.turns && (!Array.isArray(h.responses) || h.responses.length!==rounds)) return '对话未完成';
  let step=0,round=1;
  for (const e of events) {
    if (!Number.isInteger(e.step) || e.step<1 || e.step<step || e.step>=h.turns ||
        !Number.isInteger(e.round) || e.round<round || e.round>rounds || (e.round!==round && e.step<=step))
      return '工具步骤或对话轮次不完整';
    round=e.round;
    step=e.step;
  }
  const first=(tool,test=()=>true)=>events.find(e=>e.ok && e.tool===tool && test(e));
  const reads=[],roundReads=[];
  for (const [i,t] of (q.turns || [q]).entries()) {
    let last=0;
    for (const path of t.requiredReads) {
      const e=first('read_file',e=>e.path===path && e.round===i+1);
      if (!e) return '第 '+(i+1)+' 轮缺少材料 '+path;
      reads.push(e.step);
      last=Math.max(last,e.step);
    }
    roundReads.push(last);
    if (q.turns && !grade({type:'json',answer:t.answer},h.responses[i])) return '第 '+(i+1)+' 轮答复不符';
  }
  if (q.searches) {
    const listing=first('list_files');
    if (!listing || events[0]!==listing) return '请先用工具列出文件';
    if (q.group==='project' && listing.round!==1) return '首轮未列出文件';
    let cursor=listing.step;
    for (const query of q.searches) {
      const hit=first('search_files',e=>e.step>cursor && e.query===query);
      if (!hit) return '未按顺序执行指定检索';
      if (q.group==='project' && hit.round!==1) return '首轮未检索项目';
      cursor=hit.step;
    }
    if (Math.min(...reads)<=cursor) return '未根据搜索结果读取证据';
  }
  const lastRead=Math.max(...reads);
  const writes=events.filter(e=>e.tool==='write_json');
  if (q.write) {
    const e=writes[0];
    if (v8(q) && e?.ambiguous) return '写入参数含重复键或数值精度丢失';
    if (writes.length!==1 || !e.ok || e.round!==rounds || e.step<=lastRead ||
        e.path!==q.write.path || !isDeepStrictEqual(e.value,q.write.value)) return '写入时机、路径或交付内容不符';
  } else if (writes.length) return '只读任务尝试写入';
  if (!q.edits) return '';
  if (q.group==='project' && events.filter(e=>e.tool==='edit_file').length!==q.edits.length)
    return '需在指定轮次各编辑一次';
  if (q.group==='repair' && (events[0]?.tool!=='run_checks' || !events[0].ok || events[0].passed ||
      Math.min(...reads)<=events[0].step)) return '需要先取得失败报告，再读取项目并定位问题';

  const files=new Map(Object.entries(q.files));
  const op=operations(files,rulesFor(q),createHash);
  const edited=new Set();
  let failedAt=0,lastEdit=0,passedAt=0;
  for (const e of events) {
    if (e.tool==='edit_file' && e.ok) {
      if (q.group==='repair' && (!failedAt || failedAt>=e.step)) return '编辑前没有取得失败诊断';
      const requiredRound=q.edits.find(change=>change.path===e.path)?.round;
      if (requiredRound && e.round!==requiredRound) return '未在指定轮次修改文件';
      if (e.step<=(requiredRound?roundReads[requiredRound-1]:lastRead)) return '编辑前未读完项目材料';
      try { op.edit_file(e); } catch { return '补丁无法应用到原始文件'; }
      lastEdit=e.step;
      edited.add(e.path);
    }
    if (e.tool==='run_checks' && e.ok) {
      const actual=op.run_checks();
      if (e.passed!==actual.passed || !isDeepStrictEqual(e.failures,actual.failures)) return '检查记录和文件内容不一致';
      if (actual.passed) passedAt=e.step;
      else if (!lastEdit && !failedAt) failedAt=e.step;
    }
  }
  if (q.group==='repair' && !failedAt) return '缺少修改前的失败记录';
  if (!q.edits.every(e=>edited.has(e.path))) return '尚未完成所有目标文件的修改';
  if (!op.run_checks().passed) return '修改后的文件未通过静态验收';
  if (passedAt<=lastEdit) return '最后一次修改后未重新检查并通过';
  return validate?.(files) || '';
}

module.exports={groups,groupOf,budget,toolNames,fingerprint,resolverSource,resolvedIndex,variantsFor,rulesFor,operations,verifyProject,sequenceError};
