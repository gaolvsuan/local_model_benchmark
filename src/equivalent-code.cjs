'use strict';

// Serialized into the DSH tool process. Parse one bounded slot, never
// rewrite or run submitted code. The immutable prefix/suffix, the operand
// order and the operator tree are all part of the lookup key.
function canonicalCode(id,path,text) {
  if (typeof text!=='string' || text.length>16384) return null;
  const py=path.endsWith('.py');
  // Each path has just one slot. Its delimiters occur once in the template.
  function slot(left,right,parse) {
    const i=text.indexOf(left),start=i+left.length,end=text.indexOf(right,start);
    if (i<0 || end<=start || end-start>256) return null;
    const s=text.slice(start,end);
    if (/[^\x20-\x7e—]/.test(s)) return null;
    let depth=0;
    for (const ch of s) {
      if (ch==='(' && ++depth>16) return null;
      if (ch===')' && --depth<0) return null;
    }
    if (depth) return null;
    const tree=parse(s);
    return tree==null?null:JSON.stringify([text.slice(0,start),tree,text.slice(end)]);
  }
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
  function field(s) {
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
  switch (id+'/'+path) {
    case 'harness-25/api/metrics.py':
    case 'harness-25/web/latency.ts':
      return slot(py?'return {':'Math.round(',py?'}\n':") + ' ms';",s=>{
        const m=py?/^(['"])(\w+)\1: (.+)$/.exec(s):null;
        if (py && !m) return null;
        const body=group(py?m[3]:s),op=py?'/':'*';
        const left=x=>py?ident(group(x)):field(group(x));
        const expr=pair(body,' '+op+' ',left,scale)??pair(body,op,left,scale);
        return expr && [m?.[2],expr];
      });
    case 'harness-27/web/cards.css':
    case 'harness-27/web/chart.js':
      return slot('max-width: ','px)',s=>/^\+?\d+$/.test(s)?s.replace(/^\+?0*/,''):null);
    case 'harness-30/worker/retry.py':
    case 'harness-30/ui/retry.ts': {
      const dec=s=>integer(group(s),true);
      const exponent=s=>s.startsWith('(')&&s.endsWith(')')&&group(s)!==s?
        pair(group(s),' - ',x=>ident(group(x)),dec):null;
      const power=s=>pair(group(s),' ** ',dec,exponent);
      return slot(py?'return min(':'Math.min(',py?')\n':');\n',
        s=>pair(s,', ',x=>integer(x,true),x=>pair(group(x),' * ',dec,power)));
    }
    case 'harness-34/emit/publish.go':
      return slot('    return ','\n}',s=>/^(["\x60])([\w.]+)\1$/.exec(s)?.[2]);
    case 'harness-52/cache/key.py':
      return slot('return ','\n',s=>group(s));
    case 'harness-53/index/pages.py':
      return slot('return ',' // size\n',s=>{
        if (group(s)===s) return null;
        const name=x=>ident(group(x));
        return pair(group(s),' - ',x=>pair(group(x),' + ',name,name),x=>integer(group(x)));
      });
    case 'harness-54/archive/names.py':
      return slot('/round-','json\'\n',s=>{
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
    case 'harness-66/src/retries.js':
      return slot(' ** ',');\n',s=>group(s)===s?null:
        pair(group(s),' - ',x=>field(group(x)),x=>integer(group(x))));
    case 'harness-70/src/latency.js':
      return slot(' / 100) - ','];\n',integer);
    default: return null;
  }
}

module.exports={canonicalCode};
