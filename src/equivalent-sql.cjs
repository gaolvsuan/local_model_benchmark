'use strict';

// Shared verbatim with DSH. Parse only the editable SQL fragments. The
// result is a comparison key, never executable text. A key still needs to
// match a local template for the same question and path.
function canonicalSQL(id,path,text,extended=false) {
  if (typeof text!=='string' || text.length>16384) return null;
  function fragment(start,end) {
    if (!text.startsWith(start) || !text.endsWith(end)) return null;
    const slot=text.slice(start.length,-end.length);
    // The four editable fragments are single-line. In particular, JS
    // trim() must never erase non-ASCII characters in a SQL identifier.
    return slot.length>256 || /[^\x20-\x7e\t]/.test(slot)?null:slot;
  }
  // SQLite folds ASCII in column and table names, not in result keys or
  // strings. Validate the whole identifier BEFORE removing one quote pair.
  function name(s) {
    if (!s) return null;
    const close={'"':'"','[':']','\x60':'\x60'}[s[0]];
    if (close) {
      if (s.at(-1)!==close) return null;
      s=s.slice(1,-1);
    }
    return /^[A-Za-z_][A-Za-z_0-9]*$/.test(s)?s:null;
  }
  function column(s,table) {
    if (!s) return null;
    const parts=s.split('.');
    if (parts.length>2) return null;
    const field=name(parts.pop())?.toLowerCase();
    if (!field) return null;
    if (!parts.length) return field;
    const qualifier=name(parts[0])?.toLowerCase();
    if (!qualifier) return null;
    // Only the single-table queries can omit a qualifier.
    return qualifier===table?field:qualifier+'.'+field;
  }
  // The grammar admits no parentheses inside identifiers or strings.
  // Peel only pairs enclosing the WHOLE expression. Never strip the left
  // '(' and right ')' in e.g. (a = b) AND (c = d).
  function ungroup(s,padded=false) {
    if (!s) return null;
    let depth=0;
    for (let i=0;i<s.length;i++) {
      if (s[i]==='(' && ++depth>16) return null;
      if (s[i]===')' && --depth<0) return null;
    }
    if (depth) return null;
    if (padded) s=s.trim();
    while (s.startsWith('(') && s.endsWith(')')) {
      let i=0;
      do {
        if (s[i]==='(') depth++;
        if (s[i]===')') depth--;
        i++;
      } while (depth);
      if (i!==s.length) break;
      s=s.slice(1,-1).trim();
    }
    return s||null;
  }
  // COUNT ignores NULL but counts both zero and nonzero values. Accept a
  // CASE only when its NULL branch stays NULL and its non-NULL branch is a
  // constant integer or the tested column. No arbitrary SQL evaluation.
  function counted(s) {
    if (!s) return null;
    // ALL belongs directly to COUNT. It is not an expression, so it
    // cannot occur inside a parenthesized argument.
    s=ungroup(s.trim().replace(/^ALL[ \t]+/i,''));
    const plain=column(s,'readings');
    if (plain || !s) return plain;
    const match=/^CASE WHEN (.+?) THEN (.+?)(?: ELSE (.+?))? END$/i.exec(s);
    if (!match) return null;
    let condition=ungroup(match[1]),negated=false;
    while (condition && /^NOT(?: |\()/i.test(condition)) {
      condition=ungroup(condition.slice(3),true);
      negated=!negated;
    }
    const test=/^(.+?) IS (NOT )?NULL$/i.exec(condition||'');
    if (!test) return null;
    const key=column(ungroup(test[1]),'readings');
    if (!key) return null;
    const yes=ungroup(match[2]),no=match[3]===undefined?'NULL':ungroup(match[3]);
    if (!yes || !no) return null;
    const matchesNonNull=Boolean(test[2])!==negated;
    const [present,missing]=matchesNonNull?[yes,no]:[no,yes];
    if (!/^NULL$/i.test(missing) && column(missing,'readings')!==key) return null;
    return /^[0-9]+$/.test(present) || column(present,'readings')===key?key:null;
  }
  // 26 allows an operator substitution only. Its existing exact lookup is
  // exhaustive. No other question may fall back to generic SQL rewriting.
  if (id==='harness-26' && path==='archive/export.sql') return text;

  if (id==='harness-28' && path==='reports/daily.sql') {
    const slot=fragment('SELECT model, COUNT(','\nFROM readings GROUP BY model ORDER BY model;\n');
    const parts=slot?.split(') AS ');
    if (parts?.length!==2) return null;
    const alias=name(parts[1]);
    const field=extended?counted(parts[0]):column(ungroup(parts[0],true),'readings');
    return field && alias ? JSON.stringify([field,alias]) : null;
  }

  if (id==='harness-36' && path==='rank/top.sql') {
    if (extended) {
      const slot=fragment('SELECT id, score, latency FROM runs\nORDER BY score DESC, ',';\n');
      const match=slot && /^([^ ]+) (ASC|DESC), ([^ ]+) (ASC|DESC)$/.exec(slot);
      if (!match) return null;
      const first=column(match[1],'runs'),second=column(match[3],'runs');
      return first && second?JSON.stringify([first,match[2],second,match[4]]):null;
    }
    const slot=fragment('SELECT id, score, latency FROM runs\nORDER BY score DESC, latency ',';\n');
    const match=slot && /^(ASC|DESC), ([^ ]+) (ASC|DESC)$/.exec(slot);
    const field=match && column(match[2],'runs');
    return field ? JSON.stringify([match[1],field,match[3]]) : null;
  }

  if (id==='harness-50' && path==='db/report.sql') {
    const slot=fragment('SELECT d.id, COUNT(r.id) AS ok_count\nFROM devices d\nLEFT JOIN runs r ON ',
      '\nGROUP BY d.id ORDER BY d.id;\n');
    const clauses=ungroup(slot)?.split(' AND ');
    if (clauses?.length!==2) return null;
    const keys=[];
    for (const clause of clauses) {
      const pair=ungroup(clause)?.split(' = ');
      if (pair?.length!==2) return null;
      const values=pair.map(side=>{
        const s=ungroup(side);
        return s && /^'[A-Za-z_0-9]+'$/.test(s)?s:column(s);
      });
      if (values.includes(null)) return null;
      // The fixture uses ordinary equality with default collation. No
      // expressions, function calls or COLLATE clauses enter this branch.
      keys.push(JSON.stringify(values.sort()));
    }
    return JSON.stringify(keys.sort());
  }

  if (id==='harness-57' && path==='trace/export.sql') {
    const slot=fragment('SELECT label, ms FROM samples ORDER BY ',' ASC;\n');
    const expr=ungroup(slot);
    const match=expr && /^CAST[ \t]*\((.+) AS INTEGER[ \t]*\)$/.exec(expr);
    // Padding may follow the opening parenthesis. Leave the separator
    // immediately before AS exact, just like the one after AS.
    return match ? column(ungroup(match[1].trimStart()),'samples') : null;
  }
  return null;
}

module.exports={canonicalSQL};
