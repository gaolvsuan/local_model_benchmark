'use strict';

function repeatedKey(text) {
  const stack = [];
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"|[{}]/g)) {
    const t = token[0];
    if (t === '{') stack.push(new Set());
    else if (t === '}') stack.pop();
    else if (stack.length) {
      let i = token.index + t.length;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] !== ':') continue;
      const key = JSON.parse(t), keys = stack.at(-1);
      if (keys.has(key)) return true;
      keys.add(key);
    }
  }
  return false;
}

// A JSON number can round to an integer before a normal type check sees it.
// Compare significant decimal digits and scale, accepting e.g. 20e-1 and -0.
// Node >=22.13 exposes the original token in the reviver context.
function decimal(source) {
  const [mantissa,exp='0']=source.toLowerCase().split('e');
  const [whole,fraction='']=mantissa.replace(/^-/,'').split('.');
  const digits=(whole+fraction).replace(/^0+/,'');
  if (!digits) return '0';
  const significant=digits.replace(/0+$/,'');
  return significant+'e'+(Number(exp)-fraction.length+digits.length-significant.length);
}

function exactJSON(text) {
  const parsed=JSON.parse(text,(_,value,context)=>{
    if (typeof value!=='number') return value;
    if (!Number.isFinite(value) || decimal(context.source)!==decimal(String(value)))
      throw Error('JSON 数值超出精确表示范围');
    return value===0 ? 0 : value;
  });
  if (repeatedKey(text)) throw Error('JSON 含重复键');
  return parsed;
}

module.exports={exactJSON,repeatedKey};
