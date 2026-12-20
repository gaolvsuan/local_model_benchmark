'use strict';

// Serialized into the DSH tool process. Parse one bounded slot, never
// rewrite or run submitted code. The immutable prefix/suffix, the operand
// order and the operator tree are all part of the lookup key.
function canonicalCode(id,path,text,extended=false) {
  if (typeof text!=='string' || text.length>16384) return null;
  const py=path.endsWith('.py');
  // Encode each slot and the literal separators separately. In particular
  // two unrelated substitutions cannot compensate for a changed delimiter.
  function slots(left,parts) {
    let at=text.indexOf(left);
    if (at<0) return null;
    at+=left.length;
    const key=[text.slice(0,at)];
    for (const [right,parse] of parts) {
      const end=text.indexOf(right,at);
      if (end<=at || end-at>256) return null;
      const s=text.slice(at,end);
      if (/[^\x20-\x7e—]/.test(s)) return null;
      let depth=0;
      for (const ch of s) {
        if (ch==='(' && ++depth>16) return null;
        if (ch===')' && --depth<0) return null;
      }
      if (depth) return null;
      const tree=parse(s);
      if (tree==null) return null;
      key.push(tree,right);
      at=end+right.length;
    }
    key[key.length-1]+=text.slice(at);
    return JSON.stringify(key);
  }
  const slot=(left,right,parse)=>slots(left,[[right,parse]]);
  // No quoted token in this grammar may itself contain a parenthesis.
  function group(s,pad=false) {
    if (pad) s=s.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
      let depth=0,i=0;
      do {
        if (s[i]==='(') depth++;
        if (s[i]===')') depth--;
        i++;
      } while (depth && i<s.length);
      if (depth || i!==s.length) break;
      s=s.slice(1,-1);
      if (pad) s=s.trim();
    }
    return s;
  }
  // Split on a single operator at depth zero. The operands must be
  // independently well grouped. Whitespace is part of the operator.
  function pair(s,op,parseLeft,parseRight) {
    let depth=0,at=-1;
    for (let i=0;i<s.length;i++) {
      if (s[i]==='(') depth++;
      if (s[i]===')' && --depth<0) return null;
      if (op==='*' && s.startsWith('**',i)) { i++;continue; }
      if (!depth && s.startsWith(op,i)) {
        if (at!==-1) return null;
        at=i;
        i+=op.length-1;
      }
    }
    if (at<=0 || depth) return null;
    const a=parseLeft(s.slice(0,at)),b=parseRight(s.slice(at+op.length));
    return a==null || b==null?null:[a,b];
  }
  const ident=s=>/^[A-Za-z_][A-Za-z_0-9]*$/.test(s)?s:null;
  // Decode only identifier-like text in a delimited literal. Validate the
  // complete escape in its own language before joining Python literals.
  // Nothing decoded here is ever rescanned for syntax or interpolation.
  function letters(s,lang) {
    let out='';
    for (let i=0;i<s.length;) {
      if (s[i]!=='\\') { out+=s[i++];continue; }
      const rest=s.slice(i+1);
      if (lang==='py' && rest.startsWith('N{')) {
        const name=/^N\{LATIN (SMALL|CAPITAL) LETTER ([A-Z])\}/i.exec(rest);
        if (!name) return null;
        out+=name[1].toUpperCase()==='SMALL'?name[2].toLowerCase():name[2].toUpperCase();
        i+=1+name[0].length;
        continue;
      }
      let m=/^u([\da-fA-F]{4})/.exec(rest),base=16;
      if (lang!=='json' && lang!=='identifier') m??=/^x([\da-fA-F]{2})/.exec(rest);
      if (lang==='js'||lang==='identifier') m??=/^u\{([\da-fA-F]{1,6})\}/.exec(rest);
      if (lang==='py'||lang==='go') {
        m??=/^U([\da-fA-F]{8})/.exec(rest);
        if (!m) { m=(lang==='go'?/^([0-7]{3})/:/^([0-7]{1,3})/).exec(rest);base=8; }
      }
      if (!m) return null;
      const n=parseInt(m[1],base);
      if (n>127 && n!==0x2014) return null;
      out+=String.fromCharCode(n);
      i+=1+m[0].length;
    }
    return /^[.A-Za-z_0-9/;—-]*$/.test(out)?out:null;
  }
  function literal(s,lang,single=false) {
    if (!s) return null;
    let out='';
    while (s) {
      if (lang==='py' && /^[uU]/.test(s)) s=s.slice(1);
      const quote=s[0];
      if (quote!=='"' && quote!=="'" && quote!=='\x60') return null;
      if (single && quote!=="'" || quote==='\x60' && !['go','js'].includes(lang) ||
          quote==="'" && ['go','json'].includes(lang)) return null;
      const end=s.indexOf(quote,1);
      if (end<0) return null;
      const body=s.slice(1,end);
      const part=lang==='go' && quote==='\x60'?body:letters(body,lang);
      if (part===null) return null;
      out+=part;
      s=s.slice(end+1);
      if (s) {
        // Requiring a space between tokens excludes triple-quoted strings.
        if (lang!=='py' || s[0]!==' ' || !s.trimStart()) return null;
        s=s.trimStart();
      }
    }
    return out;
  }
  function cssName(s) {
    // CSS consumes up to six hex digits, then at most one separator.
    // A space after an escape can belong to the escape, not the selector.
    const decoded=s.replace(/\\([\da-fA-F]{1,6}) ?/g,(_,digits)=>{
      const point=parseInt(digits,16);
      return point<=127?String.fromCharCode(point):'\0';
    });
    return ident(decoded);
  }
  function method(s) {
    const name=letters(s,'identifier');
    return name && ident(name);
  }
  function tuple(s) {
    const parts=group(s).split(', ');
    if (parts.length!==3) return null;
    const result=[];
    for (const part of parts) {
      const m=/^([a-z]+)\[(.+)\]$/.exec(group(part));
      const key=m && literal(group(m[2]),'py',true);
      if (!key) return null;
      result.push([m[1],key]);
    }
    return result;
  }
  function field(s) {
    if (extended) {
      const m=/^([A-Za-z_]\w*)(?:\.([^ ]+)|\[(.+)\])$/.exec(s);
      if (!m) return null;
      const key=m[2]?letters(m[2],'identifier'):literal(m[3],'js');
      return key && ident(key)?[m[1],key]:null;
    }
    const m=/^([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*)|\[(['"])([A-Za-z_]\w*)\3\])$/.exec(s);
    return m?[m[1],m[2]||m[4]]:null;
  }
  // Avoid rounding an almost-correct constant to its target. Numeric
  // separators may only occur between digits of the appropriate radix.
  function integer(s,decimal=false) {
    if (!s || s.length>64) return null;
    if (/^(?:0|[1-9](?:_?[0-9])*)$/.test(s)) return s.replaceAll('_','');
    if (decimal) return null;
    if (py) s=s.replace(/^(0[xXbBoO])_/,'$1');
    if (!/^(?:0[xX][\da-fA-F](?:_?[\da-fA-F])*|0[bB][01](?:_?[01])*|0[oO][0-7](?:_?[0-7])*)$/.test(s)) return null;
    return BigInt(s.replaceAll('_','')).toString();
  }
  function magnitude(s) {
    s=group(s);
    const whole=integer(s);
    if (whole!==null) return whole;
    if (s.length>64) return null;
    if (/^\.[0-9]/.test(s)) s='0'+s;
    const m=/^(0|[1-9](?:_?[0-9])*)(?:\.([0-9](?:_?[0-9])*)?)?(?:[eE]([+-]?[0-9](?:_?[0-9])*))?$/.exec(s);
    if (!m) return null;
    const fraction=(m[2]||'').replaceAll('_','');
    const digits=(m[1].replaceAll('_','')+fraction).replace(/^0+/,'');
    const exp=Number((m[3]||'0').replaceAll('_',''))-fraction.length;
    if (!digits || Math.abs(exp)>64 || (exp<0 && !digits.endsWith('0'.repeat(-exp)))) return null;
    return exp<0?digits.slice(0,exp):digits+'0'.repeat(exp);
  }
  function scale(s) {
    s=group(s);
    return magnitude(s)??pair(s,' ** ',magnitude,magnitude)??pair(s,'**',magnitude,magnitude);
  }
  // Project configurations must stay compact and keep their key order.
  // Validate JSON, then compare the original tokens. A parse/stringify
  // round trip could drop duplicate keys or round a near miss to an integer.
  if (extended && /^harness-(?:6[1-9]|7[0-2])$/.test(id) && /^config\/\w+\.json$/.test(path)) {
    if (text.length>256) return null;
    try { JSON.parse(text); } catch { return null; }
    let valid=true;
    const compact=text.replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,token=>{
      if (token.startsWith('"')) return JSON.stringify(JSON.parse(token));
      if (/^-?0(?:\.0+)?(?:[eE][+-]?\d+)?$/.test(token)) return '0';
      const value=magnitude(token);
      if (value===null) valid=false;
      return value;
    });
    return valid?compact:null;
  }
  switch (id+'/'+path) {
    case 'harness-25/api/metrics.py':
    case 'harness-25/web/latency.ts':
      return slot(py?'return {':'Math.round(',py?'}\n':") + ' ms';",s=>{
        const m=py?/^(.+?): (.+)$/.exec(s):null;
        const key=m && (extended?literal(m[1],'py'):/^(['"])(\w+)\1$/.exec(m[1])?.[2]);
        if (py && !key) return null;
        const body=group(py?m[2]:s),op=py?'/':'*';
        const left=x=>py?ident(group(x)):field(group(x));
        const expr=pair(body,' '+op+' ',left,scale)??pair(body,op,left,scale);
        return expr && [key,expr];
      });
    case 'harness-27/web/cards.css':
    case 'harness-27/web/chart.js':
      return slot('max-width: ','px)',s=>/^\+?\d+$/.test(s)?s.replace(/^\+?0*/,''):null);
    case 'harness-28/reports/map.py':
      return extended?slot('"samples": row[',']}\n',s=>literal(group(s),'py')):null;
    case 'harness-30/worker/retry.py':
    case 'harness-30/ui/retry.ts': {
      const dec=s=>integer(group(s),true);
      const exponent=s=>s.startsWith('(')&&s.endsWith(')')&&group(s)!==s?
        pair(group(s),' - ',x=>ident(group(x)),dec):null;
      const power=s=>pair(group(s),' ** ',dec,exponent);
      return slot(py?'return min(':'Math.min(',py?')\n':');\n',
        s=>pair(s,', ',x=>integer(x,true),x=>pair(group(x),' * ',dec,power)));
    }
    case 'harness-31/ui/cancel.js':
      return extended?slots('fetch(',[
        [' + id, { method: ',s=>literal(s,'js',true)],
        [' });',s=>literal(s,'js',true)]
      ]):null;
    case 'harness-32/web/zh.json':
      return extended?slot('{"normal":"正常",',':"偏热",',s=>literal(s,'json')):null;
    case 'harness-32/web/alerts.css':
      return extended?slot('orange; }\n.',' { color: red; }',cssName):null;
    case 'harness-33/service/limits.py':
    case 'harness-33/web/limits.ts':
      return extended?slots(py?'return max(':'return Math.max(',[
        [py?', window - output - template - ':', ctx - reply - overhead - ',integer],
        [py?')\n':');\n',integer]
      ]):null;
    case 'harness-34/dash/subscription.json':
      return extended?slot('{"topic":',',"retry":',s=>literal(s,'json')):null;
    case 'harness-34/emit/publish.go':
      if (extended) return slot('    return ','\n}',s=>literal(s,'go'));
      return slot('    return ','\n}',s=>/^(["\x60])([\w.]+)\1$/.exec(s)?.[2]);
    case 'harness-35/export.py':
    case 'harness-35/load.py': {
      const token=s=>literal(s,'py',true),write=path==='export.py';
      return extended?slots('encoding=',[
        [write?') as f:\n        csv.writer(f, delimiter=':') as f:\n        return list(csv.reader(f, delimiter=',token],
        [write?').writerows(rows)':'))\n',token]
      ]):null;
    }
    case 'harness-36/rank/cache.js':
      return extended?slot('b.score - a.score || ',' || a.id - b.id;',s=>pair(s,' - ',field,field)):null;
    case 'harness-52/cache/purge.py':
      return extended?slot('del cache[',']\n',tuple):null;
    case 'harness-51/web/toolbar.html':
      return extended?slot('src="/icons/','.svg"',s=>{
        const decoded=s.replace(/&#(?:[xX]([0-9a-fA-F]{1,6})|([0-9]{1,7}));/g,(_,hex,dec)=>{
          const point=hex?parseInt(hex,16):Number(dec);
          return point<=127?String.fromCharCode(point):'\0';
        });
        return ident(decoded);
      }):null;
    case 'harness-51/build/precache.json':
      return extended?slot('{"entries":["public/icons/','.svg",',s=>letters(s,'json')):null;
    case 'harness-52/cache/key.py':
      if (extended) return slot('return ','\n',tuple);
      return slot('return ','\n',s=>group(s));
    case 'harness-53/index/pages.py':
      return slot('return ',' // size\n',s=>{
        if (group(s)===s) return null;
        const name=x=>ident(group(x));
        return pair(group(s),' - ',x=>pair(group(x),' + ',name,name),x=>integer(group(x)));
      });
    case 'harness-54/archive/names.py':
      return slot('/round-','json\'\n',s=>{
        // A nested format width can be a literal Python integer. No
        // variable, function, conversion flag or format of its own.
        if (extended) s=s.replace(/\{([^{}]+)\}(?=d\}\.$)/,(raw,width)=>
          integer(group(width,true))??raw);
        const m=/^\{([^:]+):((?:[=>]0+|0[=>]0*|0+)[1-9][0-9]*d)\}\.$/.exec(s);
        const name=m&&ident(group(m[1],true));
        return name?[name,m[2].replace(/^[0=>]+/,'')]:null;
      });
    case 'harness-55/memory/estimate.cpp':
      return slot('return ',' * size;',s=>{
        const m=/^static_cast *< *(?::: *)?std *:: *(\w+) *> *\((.+)\)$/.exec(s);
        const name=m&&ident(group(m[2],true));
        return name?[name,m[1]]:null;
      });
    case 'harness-55/web/units.js':
      return slot('bytes / ',';\n',s=>s.includes('_')?null:integer(s));
    case 'harness-57/trace/series.js': {
      const convert=s=>{
        const match=/^Number *\((.+)\)$/.exec(group(s));
        return match&&field(group(match[1],true));
      };
      return slot('return ',';\n',s=>pair(group(s),' - ',convert,convert));
    }
    case 'harness-58/preferences/save.js':
      return slot('timeoutMs: ',' });',s=>pair(s,' * ',ident,integer));
    case 'harness-58/preferences/load.js':
      return slot('=> ',';\n',s=>pair(s,' / ',field,integer));
    case 'harness-60/monitor/avg.py':
      return slot('samples if ',']\n',s=>{
        const expr=group(s),neg=expr.startsWith('not ');
        const test=neg?group(expr.slice(4)):expr;
        const name=x=>ident(group(x));
        for (const op of neg?[' is ',' == ']:[' is not ',' != ']) {
          const operands=pair(test,op,name,name);
          if (operands) return operands.sort();
        }
        return null;
      });
    case 'harness-60/monitor/cells.js':
      return slot('=> ',';\n',s=>{
        const name=x=>ident(group(x));
        const branch=x=>/^('[^'()]*'|String\(\w+\))$/.test(group(x))?group(x):null;
        for (const op of [' === ',' !== ']) {
          const expr=pair(group(s),' ? ',x=>pair(group(x),op,name,name),x=>pair(x,' : ',branch,branch));
          if (expr) return [expr[0].sort(),op===' !== '?expr[1].reverse():expr[1]];
        }
        return null;
      });
    case 'harness-61/src/offload.js':
      return extended?slot('config.maxLayers, Math.','(free / input.perLayer)',method):null;
    case 'harness-63/src/window.js':
      return extended?slot('const resources = Math.','(input.ramLimit, input.vramLimit)',method):null;
    case 'harness-66/src/retries.js':
      return slot(' ** ',');\n',s=>group(s)===s?null:
        pair(group(s),' - ',x=>field(group(x)),extended?magnitude:x=>integer(group(x))));
    case 'harness-70/src/latency.js':
      return slot(' / 100) - ','];\n',integer);
    default: return null;
  }
}

module.exports={canonicalCode};
