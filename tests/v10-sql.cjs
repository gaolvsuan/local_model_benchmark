'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const {runInNewContext}=require('node:vm');
const {canonicalSQL}=require('../src/equivalent-sql.cjs');
const {variantsFor}=require('../src/projects.cjs');

// Only the repository's normalizer crosses this boundary. All test inputs
// remain plain strings, including the deliberately invalid SQL.
const embedded=runInNewContext('('+canonicalSQL.toString()+')');
const tasks=['code','repair'].flatMap(group=>require('../datasets/harness-'+group+'.json')
  .map(q=>({...q,group}))).filter(q=>q.edits.some(e=>e.path.endsWith('.sql')));

function fixture(n) {
  const q=tasks.find(t=>t.id==='harness-'+n);
  const path=q.edits.find(e=>e.path.endsWith('.sql')).path;
  const templates=variantsFor({...q,harnessV9:true},path);
  const source=templates[0],key=canonicalSQL(q.id,path,source);
  assert.equal(typeof key,'string',path);
  function check(text,expected) {
    const actual=canonicalSQL(q.id,path,text);
    assert.equal(actual===key,expected,text);
    assert.equal(embedded(q.id,path,text),actual,text);
  }
  function replace(before,good,bad) {
    assert.ok(source.includes(before),before);
    for (const after of good) check(source.replace(before,()=>after),true);
    for (const after of bad) check(source.replace(before,()=>after),false);
  }
  return {q,path,templates,source,check,replace};
}

test('v10 SQL · 所有旧模板可比较，未修复文件、跨题、跨路径及外围空白不命中',()=>{
  const numbers=tasks.map(q=>Number(q.id.slice(-2)));
  assert.deepEqual(numbers,[26,28,36,50,57]);
  for (const n of numbers) {
    const {q,path,templates,source,check}=fixture(n);
    for (const text of templates) check(text,true);
    for (const text of [q.files[path],' '+source,source.trimEnd(),source+'\n',source.replace('FROM ','FROM  '),
      source.replaceAll('\n','\r\n'),source+'\0',source+'SELECT 0;',source.replace('SELECT','select')]) check(text,false);
    assert.equal(canonicalSQL('harness-00',path,source),null);
    assert.equal(canonicalSQL(q.id,'other.sql',source),null);
    assert.equal(canonicalSQL(q.id,path,undefined),null);
  }
});

test('v10 SQL · 26 只替换比较运算符',()=>{
  const {replace}=fixture(26);
  replace('t >= :lo AND t < :hi',[],[
    ':lo <= t AND t < :hi','t > :lo AND t < :hi','t >= :lo AND t  < :hi',
    't >= :lo AND t < : hi','t >= :LO AND t < :hi','t >= :lo AND t < :hi + 0',
  ]);
});

const quoted=s=>[s,'"'+s+'"','['+s+']','\x60'+s+'\x60'];
const fields=(table,name)=>['',...quoted(table).map(t=>t+'.')].flatMap(prefix=>quoted(name).map(s=>prefix+s));

test('v10 SQL · 28 限定名、列引号与括号可组合，输出别名区分大小写',()=>{
  const {replace}=fixture(28);
  for (const field of fields('ReAdInGs','WaTtS')) {
    replace('watts) AS sample_count',quoted('sample_count').map(alias=>' (( '+field+' )) ) AS '+alias),[]);
  }
  replace('watts',[],[
    '*','DISTINCT watts','model','other.watts','"readings.watts"','[readings.watts]',
    "'watts'",'readings.\'watts\'','"watts "',
    'readings..watts','watts COLLATE BINARY','watts IS NOT NULL','watts) FILTER (WHERE watts',
    '(watts','watts)','(watts]','((watts)())','wAttſ','\u00a0watts','watts\n','watts/**/',
    '('.repeat(17)+'watts'+')'.repeat(17),' '.repeat(300)+'watts',
  ]);
  replace('sample_count',[],['SAMPLE_COUNT','"Sample_count"','[sample_count ]','"sample_count]',' sample_count']);
  replace(') AS ',[],[') as ',')  AS ',') ',') AS\n']);
});

test('v10 SQL · 36 仅允许新增的末列使用等价标识符，顺序、空格和方向严格匹配',()=>{
  const {replace}=fixture(36);
  replace('id ASC',fields('RuNs','ID').map(s=>s+' ASC'),[
    'id','ID asc','id DESC','"runs.id" ASC',"'id' ASC",'other.id ASC','id  ASC','id ASC, score DESC',
  ]);
  replace('score DESC, latency ASC, id ASC',[],[
    'score DESC, latency ASC,id ASC','score DESC, latency ASC,  id ASC','score DESC, id ASC, latency ASC',
    'score DESC, latency DESC, id ASC','SCORE DESC, latency ASC, id ASC','score DESC, latency asc, id ASC',
  ]);
});

test('v10 SQL · 50 只允许交换或分组既有等式，保留单行连接、常量和统计表达式',()=>{
  const {replace}=fixture(50);
  replace("d.id = r.device_id AND r.status = 'ok'",[
    "(d.id = r.device_id) AND (r.status = 'ok')",
    "((('ok') = [R].\x60Status\x60) AND (\"R\".DEVICE_ID = (D.[ID])))",
    "('ok' = r.status AND d.id = r.device_id)",
  ],[
    "d.id = r.device_id AND r.status = 'OK'",'d.id = r.device_id AND r.status = "ok"',
    "d.id = r.device_id AND 'r.status' = 'ok'","d.id = r.id AND r.status = 'ok'",
    "d.id = r.device_id OR r.status = 'ok'","d.id = r.device_id and r.status = 'ok'",
    "d.id = r.device_id\nAND r.status = 'ok'","d.id = r.device_id  AND r.status = 'ok'",
    "d.id = r.device_id AND r.status='ok'","d.id = r.device_id AND r.status = 'ok' COLLATE NOCASE",
    "d.id = (r.device_id AND r.status) = 'ok'","(d.id = r.device_id AND r.status) = 'ok'",
    "d.id = r.device_id AND r.status = 'ok' AND 1","(d.id = r.device_id) AND (r.status = 'ok'",
    "d.id = r.device_id AND d.id = r.device_id","d.id = r.device_id AND r.status = 'ok' --",
  ]);
  replace('COUNT(r.id)',[],['COUNT(*)','COUNT(r.status)']);
  replace('LEFT JOIN',[],['JOIN','LEFT OUTER JOIN']);
});

test('v10 SQL · 57 只改排序表达式，保留标准大写 CAST、INTEGER 和 ASC',()=>{
  const {replace}=fixture(57);
  replace('CAST(ms AS INTEGER)',fields('SamPLes','mS').map(s=>'(CAST ( (('+s+')) AS INTEGER ))'),[
    'CAST("samples.ms" AS INTEGER)',"CAST('ms' AS INTEGER)",'CAST(label AS INTEGER)',
    'CAST(another.ms AS INTEGER)','CAST(ms AS INT)','CAST(ms AS integer)','CAST(ms as INTEGER)',
    'cast(ms AS INTEGER)','CAST(ms  AS INTEGER)','CAST(ms AS  INTEGER)','CAST(ms + 0 AS INTEGER)',
    'CAST((ms AS INTEGER))','CAST(ms AS INTEGER), label',
    'CAST(ms AS INTEGER) COLLATE NOCASE','CAST(ms AS INTEGER)\n','CAST(ms AS INTEGER) ',
    'CAST(\u00a0ms AS INTEGER)','CAST(ms AS INTEGER); SELECT 1',
  ]);
  replace(' ASC;',[],[' asc;',';',' DESC;','  ASC;']);
});
