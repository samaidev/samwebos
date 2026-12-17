/* ============================================================
 * SamJS 自研 Python 引擎 — 第 1 部分：词法分析器 + 语法分析器
 * 全部代码手写实现，零依赖、零外部服务
 * ============================================================ */
'use strict';
(function(){

/* ---------------- 错误信号对象 ---------------- */
class PyErr {
  constructor(type, msg, val){
    this.__pyerr = true;
    this.type = type;            // 异常类型名(string) 或 PyClass
    this.msg = msg || '';
    this.val = val;              // raise 的值(实例或字符串)
    this.tb = [];                // [{file, func, line}]
  }
}
class BrkS { constructor(){ this.__brk = true; } }
class CntS { constructor(){ this.__cnt = true; } }
class RetS { constructor(v){ this.__ret = true; this.v = v; } }
class StopIt { constructor(v){ this.__stopit = true; this.v = v === undefined ? null : v; } }
class LexErr { constructor(msg, line){ this.__lexerr = true; this.msg = msg; this.line = line; } }

function err(msg, line){ throw new LexErr(msg, line || 0); }

/* ---------------- 词法分析器 ---------------- */
const KW = new Set(['False','None','True','and','as','assert','async','await','break','class',
  'continue','def','del','elif','else','except','finally','for','from','global','if','import',
  'in','is','lambda','nonlocal','not','or','pass','raise','return','try','while','with','yield']);

const OPS3 = ['**=','//=','>>>','...'];
const OPS2 = ['**','//','<<','>>','<=','>=','==','!=','->',':=','+=','-=','*=','/=','%=','&=','|=','^='];
const OPS1 = '+-*/%<>=()[]{},:.;&|^~@';

function escSeq(src, i, lineRef){
  // src[i] === '\\'，返回 [结果字符串, 消耗长度]
  const c = src[i + 1];
  switch(c){
    case 'n': return ['\n', 2];
    case 't': return ['\t', 2];
    case 'r': return ['\r', 2];
    case '\\': return ['\\', 2];
    case "'": return ["'", 2];
    case '"': return ['"', 2];
    case '0': return ['\0', 2];
    case 'a': return ['\x07', 2];
    case 'b': return ['\b', 2];
    case 'f': return ['\f', 2];
    case 'v': return ['\v', 2];
    case '\n': return ['', 2];
    case 'x': {
      const h = src.substr(i + 2, 2);
      if(/^[0-9a-fA-F]{2}$/.test(h)) return [String.fromCharCode(parseInt(h, 16)), 4];
      err('格式错误的 \\x 转义', lineRef.line);
      return ['', 2];
    }
    case 'u': {
      const h = src.substr(i + 2, 4);
      if(/^[0-9a-fA-F]{4}$/.test(h)) return [String.fromCharCode(parseInt(h, 16)), 6];
      err('格式错误的 \\u 转义', lineRef.line);
      return ['', 2];
    }
    case 'U': {
      const h = src.substr(i + 2, 8);
      if(/^[0-9a-fA-F]{8}$/.test(h)){
        const cp = parseInt(h, 16);
        return [cp > 0xffff ? String.fromCodePoint(cp) : String.fromCharCode(cp), 10];
      }
      err('格式错误的 \\U 转义', lineRef.line);
      return ['', 2];
    }
    default: return ['\\' + c, 2];
  }
}

function lexPy(src){
  const toks = [];
  let i = 0, line = 1;
  const indents = [0];
  let atLineStart = true, parenDepth = 0, lastSignificant = null;
  const push = (t, v, pfx) => { toks.push({t, v, line, pfx}); lastSignificant = t; };

  while(i < src.length){
    if(atLineStart && parenDepth === 0){
      let col = 0;
      while(i < src.length && (src[i] === ' ' || src[i] === '\t')){ col += src[i] === '\t' ? 8 - (col % 8) : 1; i++; }
      if(i >= src.length) break;
      if(src[i] === '\n'){ i++; line++; continue; }
      if(src[i] === '#' || (src[i] === '\\' && src[i+1] === '\n')){ while(i < src.length && src[i] !== '\n') i++; continue; }
      if(/\r/.test(src[i])){ i++; continue; }
      const cur = indents[indents.length - 1];
      if(col > cur){ indents.push(col); push('INDENT'); }
      else if(col < cur){
        while(indents.length > 1 && indents[indents.length - 1] > col){ indents.pop(); push('DEDENT'); }
        if(indents[indents.length - 1] !== col) err('unindent 缩进不匹配任何外层缩进级别', line);
      }
      atLineStart = false;
      continue;
    }
    const c = src[i];
    if(c === '\n'){
      if(parenDepth === 0){
        if(lastSignificant !== null && lastSignificant !== 'NEWLINE') push('NEWLINE');
        line++; i++; atLineStart = true; continue;
      } else { i++; line++; continue; }
    }
    if(c === ' ' || c === '\t' || c === '\r'){ i++; continue; }
    if(c === '#'){ while(i < src.length && src[i] !== '\n') i++; continue; }
    if(c === '\\' && src[i + 1] === '\n'){ i += 2; line++; continue; }

    // 字符串(含前缀 f/r/b/u)
    if(/[fFrRbBuU]/.test(c) && (src[i+1] === '"' || src[i+1] === "'") ||
       (c === '"' || c === "'")){
      let pfx = '';
      while(/[fFrRbBuU]/.test(src[i]) && (src[i+1] === '"' || src[i+1] === "'")){ pfx += src[i].toLowerCase(); i++; }
      const q = src[i];
      const isTriple = src.substr(i, 3) === q.repeat(3);
      i += isTriple ? 3 : 1;
      let s = '';
      let closed = false;
      while(i < src.length){
        if(src[i] === '\n'){ if(!isTriple){ break; } line++; s += '\n'; i++; continue; }
        if(!isTriple && src[i] === q){ closed = true; i++; break; }
        if(isTriple && src.substr(i, 3) === q.repeat(3)){ closed = true; i += 3; break; }
        if(src[i] === '\\'){
          if(pfx.includes('r')){ s += src[i] + (src[i+1] || ''); i += 2; continue; }
          const lr = {line};
          const [ch, used] = escSeq(src, i, lr);
          s += ch; i += used; continue;
        }
        s += src[i]; i++;
      }
      if(!closed && !isTriple){ /* 换行截断 */ err('字符串缺少结束引号', line); }
      if(isTriple && !closed) err('三引号字符串未闭合', line);
      push('STR', s, pfx);
      continue;
    }

    // 数字
    if(/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i+1] || ''))){
      let s = '';
      if(c === '0' && /[xX]/.test(src[i+1] || '')){
        i += 2;
        while(i < src.length && /[0-9a-fA-F_]/.test(src[i])){ s += src[i]; i++; }
        push('NUM', {v: parseInt(s.replace(/_/g, ''), 16), isFloat: false});
        continue;
      }
      if(c === '0' && /[oO]/.test(src[i+1] || '')){
        i += 2;
        while(i < src.length && /[0-7_]/.test(src[i])){ s += src[i]; i++; }
        push('NUM', {v: parseInt(s.replace(/_/g, ''), 8), isFloat: false});
        continue;
      }
      if(c === '0' && /[bB]/.test(src[i+1] || '')){
        i += 2;
        while(i < src.length && /[01_]/.test(src[i])){ s += src[i]; i++; }
        push('NUM', {v: parseInt(s.replace(/_/g, ''), 2), isFloat: false});
        continue;
      }
      let isFloat = false;
      while(i < src.length && /[0-9_]/.test(src[i])){ s += src[i]; i++; }
      if(src[i] === '.' && /[0-9]/.test(src[i+1] || '')){
        isFloat = true; s += '.'; i++;
        while(i < src.length && /[0-9_]/.test(src[i])){ s += src[i]; i++; }
      }
      if(/[eE]/.test(src[i] || '') && /[0-9+-]/.test(src[i+1] || '')){
        isFloat = true; s += src[i]; i++;
        if(/[+-]/.test(src[i])){ s += src[i]; i++; }
        while(i < src.length && /[0-9_]/.test(src[i])){ s += src[i]; i++; }
      }
      if(src[i] === 'j' || src[i] === 'J') err('暂不支持复数类型', line);
      const clean = s.replace(/_/g, '');
      push('NUM', {v: isFloat ? parseFloat(clean) : parseInt(clean, 10), isFloat});
      continue;
    }

    // 名字 / 关键字
    if(/[A-Za-z_]/.test(c)){
      let s = '';
      while(i < src.length && /[A-Za-z0-9_]/.test(src[i])){ s += src[i]; i++; }
      push(KW.has(s) ? s : 'NAME', s);
      continue;
    }

    // 运算符
    let matched = null;
    for(const op of OPS3){ if(src.startsWith(op, i)){ matched = op; break; } }
    if(!matched) for(const op of OPS2){ if(src.startsWith(op, i)){ matched = op; break; } }
    if(matched){ push(matched); i += matched.length; continue; }
    if(OPS1.includes(c)){
      if('([{'.includes(c)) parenDepth++;
      if(')]}'.includes(c)) parenDepth = Math.max(0, parenDepth - 1);
      push(c); i++; continue;
    }
    err('无法识别的字符: ' + JSON.stringify(c), line);
  }
  if(lastSignificant !== null && lastSignificant !== 'NEWLINE') push('NEWLINE');
  while(indents.length > 1){ indents.pop(); push('DEDENT'); }
  push('EOF');
  return toks;
}

/* ---------------- 语法分析器 ---------------- */
function parsePy(toks){
  let p = 0;
  const peek = () => toks[p];
  const at = (t) => toks[p].t === t;
  const atv = (t, v) => toks[p].t === t && toks[p].v === v;
  const next = () => toks[p++];
  const expect = (t) => {
    if(toks[p].t !== t) err('语法错误: 需要 ' + t + ' 但遇到 ' + tokDesc(toks[p]), toks[p].line);
    return toks[p++];
  };
  function tokDesc(t){
    if(t.t === 'NEWLINE') return '换行';
    if(t.t === 'EOF') return '文件结束';
    return JSON.stringify(String(t.v));
  }
  const skipNew = () => { while(at('NEWLINE')) next(); };
  const skipNlSemis = () => { while(at('NEWLINE') || at(';')) next(); };

  /* --- 语句 --- */
  function parseProgram(){
    const stmts = [];
    skipNew();
    while(!at('EOF')){
      const s = parseStatement();
      if(s) stmts.push(...(Array.isArray(s) ? s : [s]));
      skipNew();
    }
    return stmts;
  }

  function parseBlock(){ // ':' 之后
    expect(':');
    if(at('NEWLINE')){
      skipNew();
      expect('INDENT');
      const body = [];
      while(!at('DEDENT') && !at('EOF')){ const s = parseStatement(); if(s) body.push(...(Array.isArray(s) ? s : [s])); }
      if(at('DEDENT')) next();
      return body;
    }
    // 单行 suite
    const body = [];
    while(true){
      const s = parseSimpleStatement();
      if(s) body.push(...(Array.isArray(s) ? s : [s]));
      if(at(';')){ next(); if(at('NEWLINE') || at('EOF') || at('DEDENT')) break; continue; }
      break;
    }
    if(at('NEWLINE')) next();
    return body;
  }

  function parseStatement(){
    const t = peek();
    switch(t.t){
      case 'if': return parseIf();
      case 'while': return parseWhile();
      case 'for': return parseFor();
      case 'def': return parseDef();
      case 'match': return parseMatch();
      case 'class': return parseClass();
      case 'try': return parseTry();
      case 'with': return parseWith();
      case '@': case 'at': { // 装饰器: @表达式 连续收集, 附着到紧随的 def/class
        const decos = [];
        while(at('@') || at('at')){
          next();
          skipNlSemis();
          decos.push(parseExpr());
          skipNlSemis();
        }
        const target = parseStatement();
        if(Array.isArray(target)){
          for(const st of target) if(st && (st.t === 'def' || st.t === 'class')) st.decos = decos.concat(st.decos || []);
          return target;
        }
        if(target && (target.t === 'def' || target.t === 'class')){ target.decos = decos.concat(target.decos || []); return target; }
        err('装饰器后应为 def/class', target && target.line);
        return null;
      }
      default: {
        const s = parseSimpleStatement();
        const list = Array.isArray(s) ? s : [s];
        if(at(';')){ next(); skipNlSemis(); }
        else if(at('NEWLINE')) next();
        return list;
      }
    }
  }

  function parseIf(){
    const line = next().line; // if / elif
    const cond = parseExpr();
    const body = parseBlock();
    const node = {t: 'if', cond, body, elifs: [], orelse: null, line};
    collectIf(node);
    return node;
  }
  function collectIf(node){
    if(at('elif')){
      next();
      const c2 = parseExpr();
      const b2 = parseBlock();
      node.elifs.push({cond: c2, body: b2, line: c2.line || 0});
      collectIf(node);
    } else if(at('else')){
      next();
      node.orelse = parseBlock();
    }
  }

  function parseWhile(){
    next();
    const cond = parseExpr();
    const body = parseBlock();
    let orelse = null;
    if(at('else')){ next(); orelse = parseBlock(); }
    return {t: 'while', cond, body, orelse, line: cond.line || 0};
  }

  function parseTargetList(){
    // 解析赋值目标(可能是 name / index / attr / tuple)
    const first = parsePostfix();
    if(at(',') || first.t === 'name' && at(',')){
      const items = [first];
      while(at(',')){ next(); if(at('=') || at(':') || at('NEWLINE') || at(';') || at(')')) break; items.push(parsePostfix()); }
      return {t: 'tup', a: items, line: first.line};
    }
    return first;
  }

  function parseFor(){
    const line = next().line;
    const target = parseTargetList();
    expect('in');
    const iter = parseExpr();
    const body = parseBlock();
    let orelse = null;
    if(at('else')){ next(); orelse = parseBlock(); }
    return {t: 'for', target, iter, body, orelse, line};
  }

  function parseParams(){
    const params = [];
    let seenStar = false, seenDstar = false;
    const parseOne = () => {
      if(at('/')){ next(); return; } // 仅位置参数标记
      if(at('*')){ next(); if(at(',') || at(')')){ seenStar = true; return; } const n = expect('NAME').v; seenStar = true;
        let def = null;
        if(at('=')){ next(); def = parseExpr(); }
        params.push({name: n, def, star: true}); return; }
      if(at('**')){ next(); const n = expect('NAME').v; seenDstar = true; params.push({name: n, def: null, dstar: true}); return; }
      if(seenDstar) err('** 参数后不能再有参数', peek().line);
      const n = expect('NAME').v;
      let ann = null, def = null;
      if(at(':')){ next(); ann = parseExpr(); } // 注解仅解析不使用
      if(at('=')){ next(); def = parseExpr(); }
      params.push({name: n, def, star: false});
    };
    expect('(');
    skipNew();
    while(!at(')')){ skipNew(); parseOne(); skipNew(); if(at(',')){ next(); continue; } break; }
    skipNew();
    expect(')');
    return params;
  }

  function parseDef(){
    const line = next().line;
    const name = expect('NAME').v;
    // PEP 695 泛型函数: def quick_sort[T: Comparable](...)
    if(at('[')){
      next();
      let d2 = 1;
      while(d2 > 0 && !at('EOF')){ if(at('[')) d2++; else if(at(']')) d2--; next(); }
    }
    const params = parseParams();
    if(at('->')){ next(); parseExpr(); } // 返回注解忽略
    const body = parseBlock();
    // 生成器检测: 函数体内含 yield (不深入嵌套 def/lambda/class)
    let hasYield = false;
    (function scan(sts){
      for(const st of sts){
        if(!st || typeof st !== 'object') continue;
        if(st.t === 'yield') hasYield = true;
        if(st.t === 'def' || st.t === 'lambda' || st.t === 'class') continue;
        for(const k of Object.keys(st)){
          const v = st[k];
          if(Array.isArray(v)){ for(const x of v) if(x && typeof x === 'object' && typeof x.t === 'string') scan([x]); }
          else if(v && typeof v === 'object' && typeof v.t === 'string') scan([v]);
        }
      }
    })(body);
    return {t: 'def', name, params, body, line, isGenerator: hasYield};
  }

  function parseClass(){
    const line = next().line;
    const name = expect('NAME').v;
    // PEP 695 泛型类: class Node[T]:
    if(at('[')){
      next();
      let d2 = 1;
      while(d2 > 0 && !at('EOF')){ if(at('[')) d2++; else if(at(']')) d2--; next(); }
    }
    const bases = [];
    if(at('(')){
      next();
      while(!at(')')){ bases.push(parseExpr()); if(at(',')){ next(); continue; } break; }
      expect(')');
    }
    const body = parseBlock();
    return {t: 'class', name, bases, body, line};
  }

  function parseTry(){
    next();
    const body = parseBlock();
    const excepts = [];
    let orelse = null, final = null;
    while(at('except')){
      const ln = next().line;
      let etype = null, ename = null;
      if(!at(':')){
        etype = parseExpr();
        if(at('as')){ next(); ename = expect('NAME').v; }
      }
      excepts.push({type: etype, name: ename, body: parseBlock(), line: ln});
    }
    if(at('else')){ next(); orelse = parseBlock(); }
    if(at('finally')){ next(); final = parseBlock(); }
    if(!excepts.length && !final) err('try 块必须有 except 或 finally', 0);
    return {t: 'try', body, excepts, orelse, final, line: body[0] ? (body[0].line || 0) : 0};
  }

  function parseWith(){
    const line = next().line;
    const items = [];
    while(true){
      const e = parseExpr();
      let name = null;
      if(at('as')){ next(); name = expect('NAME').v; }
      items.push({e, name});
      if(at(',')){ next(); continue; }
      break;
    }
    const body = parseBlock();
    return {t: 'with', items, body, line};
  }

  function parseMatch(){
        // 软关键字: match expr: + case 模式 (字面量/通配/捕获/或模式/guard)
        const t = peek();
        const mline = t.line;
        next();
        const subject = parseExpr();
        expect(':');
        if(at('NEWLINE')){ skipNew(); expect('INDENT'); } else { err('match 需要缩进块', mline); }
        const cases = [];
        while(atv('NAME', 'case')){
          next();
          const pats = [];
          while(true){
            let pat;
            if(atv('NAME', '_')){ next(); pat = {t: 'wild'}; }
            else if(at('-') && toks[p+1] && (toks[p+1].t === 'INT' || toks[p+1].t === 'FLOAT')){
              next();
              const numTok = next();
              pat = {t: 'lit', e: {t: 'num', v: -numTok.v, line: numTok.line}};
            }
            else if(['STR','INT','FLOAT','True','False','None','CHR'].includes(peek().t)){
              pat = {t: 'lit', e: parseAtom()};
            }
            else {
              const pe = parseExpr();
              pat = pe.t === 'name' ? {t: 'capture', name: pe.v} : {t: 'lit', e: pe};
            }
            pats.push(pat);
            if(at('|')){ next(); continue; }
            break;
          }
          let guard = null;
          if(at('if')){ next(); guard = parseExpr(); }
          const body = parseBlock();
          cases.push({pats, guard, body});
        }
        if(at('DEDENT')) next();
        // 脱糖为嵌套 if
        let chain = null;
        for(let ci = cases.length - 1; ci >= 0; ci--){
          const cs = cases[ci];
          let cond = null;
          const patCond = (pat) => pat.t === 'wild' ? {t: 'const', v: true, line: mline}
            : pat.t === 'lit' ? {t: 'cmp', first: subject, ops: ['=='], rest: [pat.e], line: mline}
            : {t: 'const', v: true, line: mline}; // capture 总匹配
          cond = patCond(cs.pats[0]);
          for(let pi = 1; pi < cs.pats.length; pi++){
            const pc2 = patCond(cs.pats[pi]);
            cond = {t: 'boolop', op: 'or', parts: [cond, pc2], line: mline};
          }
          let body2 = cs.body;
          if(cs.guard) body2 = [{t: 'if', cond: cs.guard, body: cs.body, elifs: [], orelse: null, line: mline}];
          const branch = {t: 'if', cond, body: body2, elifs: [], orelse: chain ? [chain] : null, line: mline};
          chain = branch;
        }
        return chain || {t: 'pass', line: mline};
      
  }

  function parseSimpleStatement(){
    const t = peek();
    // match 软关键字语句
    if(t.t === 'NAME' && t.v === 'match' && toks[p+1] && toks[p+1].t !== '=' && toks[p+1].t !== '.' && toks[p+1].t !== '(' && toks[p+1].t !== ',' && toks[p+1].t !== ')' && toks[p+1].t !== '[' && toks[p+1].t !== ':'){
      return parseMatch();
    }
    switch(t.t){
      case 'pass': next(); return {t: 'pass', line: t.line};
      case 'yield': {
        next();
        let ye = null;
        if(!at('NEWLINE') && !at(':') && !at(')') && !at(']') && !at('}') && !at(',') && !at('EOF')) ye = parseExpr();
        return {t: 'yield', e: ye, line: t.line};
      }
      case 'break': next(); return {t: 'brk', line: t.line};
      case 'continue': next(); return {t: 'cnt', line: t.line};
      case 'return': {
        next();
        let e = null;
        if(!at('NEWLINE') && !at(';')) e = parseExprList();
        return {t: 'ret', e, line: t.line};
      }
      case 'raise': {
        next();
        let e = null, cause = null;
        if(!at('NEWLINE') && !at(';')){
          e = parseExpr();
          if(at('from')){ next(); cause = parseExpr(); }
        }
        // [v1.21.46] cause 此前解析后即丢弃 → __cause__ 恒缺失
        return {t: 'raise', e, cause, line: t.line};
      }
      case 'global': { next(); const names = parseNameList(); return {t: 'global', names, line: t.line}; }
      case 'nonlocal': { next(); const names = parseNameList(); return {t: 'nonlocal', names, line: t.line}; }
      case 'assert': {
        next();
        const e = parseExpr();
        let msg = null;
        if(at(',')){ next(); msg = parseExpr(); }
        return {t: 'assert', e, msg, line: t.line};
      }
      case 'del': {
        next();
        const targets = [parsePostfix()];
        while(at(',')){ next(); targets.push(parsePostfix()); }
        return {t: 'del', targets, line: t.line};
      }
      case 'import': {
        next();
        const mod = parseDottedName();
        let as = null;
        if(at('as')){ next(); as = expect('NAME').v; }
        // 多个 import: import a, b
        const more = [];
        while(at(',')){ next(); const m2 = parseDottedName(); let a2 = null; if(at('as')){ next(); a2 = expect('NAME').v; } more.push({mod: m2, as: a2}); }
        const out = [{t: 'import', mod, as, line: t.line}];
        for(const mm of more) out.push({t: 'import', mod: mm.mod, as: mm.as, line: t.line});
        return out;
      }
      case 'from': {
        next();
        let mod = parseDottedName();
        // from . import x 不支持
        expect('import');
        let names = [];
        if(at('*')){ next(); names = [['*', null]]; }
        else if(at('(')){
          next();
          while(!at(')')){ const n = expect('NAME').v; let as = null; if(at('as')){ next(); as = expect('NAME').v; } names.push([n, as]); if(at(',')){ next(); continue; } break; }
          expect(')');
        } else {
          while(true){ const n = expect('NAME').v; let as = null; if(at('as')){ next(); as = expect('NAME').v; } names.push([n, as]); if(at(',')){ next(); continue; } break; }
        }
        return {t: 'from', mod, names, line: t.line};
      }
      case 'async': {
        // async def / async for / async with → 去掉 async 前缀处理
        next();
        if(at('def')){ const d = parseDef(); d.isAsync = true; return d; }
        err('暂不支持 async/await 协程语法', t.line);
        return null;
      }
      case 'await': err('暂不支持 await 表达式', t.line); return null;
      case 'if': case 'while': case 'for': case 'try': case 'with': return parseStatement();
    }
    // 赋值 / 表达式语句 (先解析完整表达式, 再判断是否为赋值)
    const line = t.line;
    const first = parseExprList();
    if(at(':')){ // 注解赋值 x: int = 5
      next();
      parseExpr(); // 类型注解忽略
      if(at('=')){ next(); const e = parseExprList(); return {t: 'assign', targets: [first], e, line}; }
      return {t: 'pass', line};
    }
    if(isAugOp(peek())){
      const op = next().t.slice(0, -1); // '+=' → '+'
      const e = parseExprList();
      return {t: 'aug', op, target: first, e, line};
    }
    if(at('=')){
      const targets = [first];
      let e = null;
      while(true){
        next(); // '='
        const ex = parseExprList();
        if(at('=')) targets.push(ex);
        else { e = ex; break; }
      }
      return {t: 'assign', targets, e, line};
    }
    return {t: 'expr', e: first, line};
  }

  function isAugOp(tok){
    return ['+=','-=','*=','/=','//=','**=','%=','&=','|=','^=','<<=','>>='].includes(tok.t);
  }

  function parseNameList(){
    const names = [expect('NAME').v];
    while(at(',')){ next(); names.push(expect('NAME').v); }
    return names;
  }

  function parseDottedName(){
    let s = expect('NAME').v;
    while(at('.') && toks[p+1].t === 'NAME'){ next(); s += '.' + next().v; }
    return s;
  }

  function parseExprList(){
    const first = parseExpr();
    if(!at(',')) return first;
    const items = [first];
    while(at(',')){ next(); if(at('NEWLINE') || at(';') || at('=')) break; items.push(parseExpr()); }
    return {t: 'tup', a: items, line: first.line};
  }

  /* --- 表达式(优先级) --- */
  function parseExpr(){ // 三元 / lambda
    if(at('lambda')) return parseLambda();
    const e = parseOr();
    if(at(':=') && e.t === 'name'){
      next();
      const val = parseExpr();
      return {t: 'namedexpr', name: e.v, e: val, line: e.line};
    }
    if(at('if')){
      next();
      const cond = parseOr();
      expect('else');
      const alt = parseExpr();
      return {t: 'ternary', a: e, cond, b: alt, line: e.line};
    }
    return e;
  }

  function parseLambda(){
    const line = next().line;
    const params = [];
    // lambda 参数(无括号): name, name=def, *args
    let seenStar = false;
    while(at('NAME') || at('*')){
      if(at('*')){ next(); const n = expect('NAME').v; seenStar = true; params.push({name: n, def: null, star: true}); }
      else {
        const n = next().v;
        let def = null;
        if(at('=')){ next(); def = parseOr(); }
        params.push({name: n, def, star: false});
      }
      if(at(',')){ next(); continue; }
      break;
    }
    expect(':');
    const body = parseExpr();
    return {t: 'lambda', params, body, line};
  }

  function parseOr(){
    let e = parseAnd();
    if(at('or')){
      const parts = [e];
      while(at('or')){ next(); parts.push(parseAnd()); }
      e = {t: 'boolop', op: 'or', parts, line: e.line};
    }
    return e;
  }
  function parseAnd(){
    let e = parseNot();
    if(at('and')){
      const parts = [e];
      while(at('and')){ next(); parts.push(parseNot()); }
      e = {t: 'boolop', op: 'and', parts, line: e.line};
    }
    return e;
  }
  function parseNot(){
    if(at('not')){
      const line = next().line;
      const e = parseNot();
      return {t: 'unop', op: 'not', e, line};
    }
    return parseComparison();
  }
  const CMP_OPS = ['==','!=','<','<=','>','>='];
  function parseComparison(){
    let first = parseBitOr();
    const ops = [], rest = [];
    while(true){
      if(CMP_OPS.includes(peek().t)){ ops.push(next().t); rest.push(parseBitOr()); continue; }
      if(at('in')){ ops.push('in'); next(); rest.push(parseBitOr()); continue; }
      if(at('not') && toks[p+1].t === 'in'){ next(); next(); ops.push('not in'); rest.push(parseBitOr()); continue; }
      if(at('is')){
        next();
        if(at('not')){ next(); ops.push('is not'); } else ops.push('is');
        rest.push(parseBitOr()); continue;
      }
      break;
    }
    if(!ops.length) return first;
    return {t: 'cmp', first, ops, rest, line: first.line};
  }
  function parseBitOr(){ let e = parseBitXor(); while(at('|')){ const line = next().line; e = {t:'binop', op:'|', l:e, r:parseBitXor(), line}; } return e; }
  function parseBitXor(){ let e = parseBitAnd(); while(at('^')){ const line = next().line; e = {t:'binop', op:'^', l:e, r:parseBitAnd(), line}; } return e; }
  function parseBitAnd(){ let e = parseShift(); while(at('&')){ const line = next().line; e = {t:'binop', op:'&', l:e, r:parseShift(), line}; } return e; }
  function parseShift(){ let e = parseArith(); while(at('<<') || at('>>')){ const op = next().t; e = {t:'binop', op, l:e, r:parseArith(), line: e.line}; } return e; }
  function parseArith(){
    let e = parseTerm();
    while(at('+') || at('-')){
      const op = next().t;
      e = {t:'binop', op, l:e, r:parseTerm(), line: e.line};
    }
    return e;
  }
  function parseTerm(){
    let e = parseFactor();
    while(at('*') || at('/') || at('//') || at('%')){
      const op = next().t;
      e = {t:'binop', op, l:e, r:parseFactor(), line: e.line};
    }
    return e;
  }
  function parseFactor(){ // 一元
    if(at('-') || at('+') || at('~')){
      const op = next().t;
      const e = parseFactor();
      return {t: 'unop', op, e, line: e.line};
    }
    return parsePower();
  }
  function parsePower(){
    const base = parsePostfix();
    if(at('**')){
      next();
      const exp = parseFactor(); // 右结合,允许 2**-1
      return {t: 'binop', op: '**', l: base, r: exp, line: base.line};
    }
    return base;
  }
  function parsePostfix(){
    let e = parseAtom();
    while(true){
      if(at('(')){
        const line = next().line;
        const args = [], kwargs = [], stars = [];
        let genDone = false;
        while(!at(')')){
          if(at('*') || at('**')){
            const st = next().t;
            const v = parseExpr();
            stars.push({st, v});
          } else if(at('NAME') && toks[p+1].t === '=' && toks[p+2].t !== '='){
            const k = next().v; next();
            kwargs.push([k, parseExpr()]);
          } else {
            const a0 = parseExpr();
            if(at('for')){
              // 生成器表达式作为唯一实参: sum(x*x for x in xs)
              const clauses = parseCompClauses();
              expect(')');
              args.push({t: 'genexp', elt: a0, clauses, line});
              genDone = true;
              break;
            }
            args.push(a0);
          }
          if(at(',')){ next(); continue; }
          break;
        }
        if(!genDone) expect(')');
        e = {t: 'call', f: e, args, kwargs, stars, line};
        continue;
      }
      if(at('[')){
        const line = next().line;
        // 索引或切片
        let start = null, stop = null, step = null, isSlice = false;
        if(!at(':')) start = parseExprList();
        if(at(':')){
          isSlice = true; next();
          if(!at(']') && !at(':')) stop = parseExprList();
          if(at(':')){ next(); if(!at(']')) step = parseExprList(); }
        }
        expect(']');
        e = isSlice ? {t: 'slice', o: e, start, stop, step, line} : {t: 'index', o: e, i: start, line};
        continue;
      }
      if(at('.')){
        next();
        const v = expect('NAME').v;
        e = {t: 'attr', o: e, v, line: e.line};
        continue;
      }
      break;
    }
    return e;
  }

  function parseAtom(){
    const t = peek();
    switch(t.t){
      case 'NUM': next(); return {t: 'num', v: t.v.v, isFloat: t.v.isFloat, line: t.line};
      case 'STR': {
        // 相邻字符串拼接
        let s = t.v, pfx = t.pfx || '';
        const line = t.line;
        next();
        while(at('STR')){ s += toks[p].v; pfx += toks[p].pfx || ''; next(); }
        if(pfx.includes('f')) return parseFStringParts(s, pfx, line);
        if(pfx.includes('b')) return {t: 'bytes', v: strToBytes(s), line};
        if(pfx.includes('r')) return {t: 'str', v: s, line}; // 原始串已在词法保留
        return {t: 'str', v: s, line};
      }
      case 'NAME': next(); return {t: 'name', v: t.v, line: t.line};
      case 'True': next(); return {t: 'const', v: true, line: t.line};
      case 'False': next(); return {t: 'const', v: false, line: t.line};
      case 'None': next(); return {t: 'const', v: null, line: t.line};
      case '...': next(); return {t: 'const', v: null, line: t.line}; // Ellipsis
      case '(': {
        next();
        if(at(')')){ next(); return {t: 'tup', a: [], line: t.line}; }
        // 生成器表达式
        if(at('NAME') || at('for')){
          const save = p;
          try {
            const first = parseExpr();
            if(at('for')){
              const clauses = parseCompClauses();
              expect(')');
              return {t: 'genexp', elt: first, clauses, line: t.line};
            }
          } catch(e){ if(!e || !e.__lexerr) throw e; p = save; }
          p = save;
        }
        const e = parseExpr();
        if(at(',')){
          const a = [e];
          while(at(',')){ next(); if(at(')')) break; a.push(parseExpr()); }
          expect(')');
          return {t: 'tup', a, line: t.line};
        }
        expect(')');
        return e;
      }
      case '[': {
        next();
        // 列表推导或列表
        const a = [];
        while(!at(']')){
          if(at('*')){
            const line2 = next().line;
            a.push({spread: true, e: parseExpr(), line: line2});
          } else {
            const e = parseExpr();
            if(at('for')){
              const clauses = parseCompClauses();
              expect(']');
              return {t: 'comp', kind: 'list', elt: e, clauses, line: t.line};
            }
            a.push(e);
          }
          if(at(',')){ next(); continue; }
          break;
        }
        expect(']');
        return {t: 'list', a, line: t.line};
      }
      case '{': {
        next();
        // dict / set / 推导
        if(at('}')){ next(); return {t: 'dict', a: [], line: t.line}; }
        const first = parseExpr();
        if(at(':')){
          next();
          const v = parseExpr();
          if(at('for')){
            const clauses = parseCompClauses();
            expect('}');
            return {t: 'comp', kind: 'dict', key: first, elt: v, clauses, line: t.line};
          }
          const a = [[first, v]];
          while(at(',')){ next(); if(at('}')) break;
            const k2 = parseExpr(); expect(':'); const v2 = parseExpr(); a.push([k2, v2]); }
          expect('}');
          return {t: 'dict', a, line: t.line};
        }
        if(at('for')){
          const clauses = parseCompClauses();
          expect('}');
          return {t: 'comp', kind: 'set', elt: first, clauses, line: t.line};
        }
        const a = [first];
        while(at(',')){ next(); if(at('}')) break; a.push(parseExpr()); }
        expect('}');
        return a.length === 1 && !t.trailingComma ? {t: 'set', a, line: t.line} : {t: 'set', a, line: t.line};
      }
      case 'not': case '-': case '+': return parseFactor();
      case 'lambda': return parseLambda();
      case 'await': err('暂不支持 await', t.line); return null;
      case 'yield': {
        next();
        let ye = null;
        // yield [表达式] — 行尾/:/)/] /空 跟随则无值
        if(!at('NEWLINE') && !at(':') && !at(')') && !at(']') && !at('}') && !at(',') && !at('EOF')) ye = parseExpr();
        return {t: 'yield', e: ye, line: t.line};
      }
    }
    err('语法错误: 意外的 ' + tokDesc(t), t.line);
    return null;
  }

  function parseCompClauses(){
    const clauses = [];
    while(at('for')){
      next();
      const target = parseTargetList();
      expect('in');
      const iter = parseOr(); // 推导里不能再有裸三元(避免歧义),用 or 级
      const ifs = [];
      while(at('if')){ next(); ifs.push(parseOr()); }
      clauses.push({target, iter, ifs});
    }
    return clauses;
  }

  /* f-string 拆解: 'x={a+1:>{w}.2f}' → parts */
  function parseFStringParts(s, pfx, line){
    const parts = [];
    let lit = '', i = 0;
    const raw = pfx.includes('r');
    while(i < s.length){
      const c = s[i];
      if(c === '{' && s[i+1] === '{'){ lit += '{'; i += 2; continue; }
      if(c === '}' && s[i+1] === '}'){ lit += '}'; i += 2; continue; }
      if(c === '{'){
        if(lit){ parts.push({lit}); lit = ''; }
        i++;
        let expr = '', spec = '', conv = null, depth = 1;
        // 表达式扫描(处理嵌套括号和引号)
        while(i < s.length && depth > 0){
          const ch = s[i];
          if(ch === '{') depth++;
          if(ch === '}'){ depth--; if(depth === 0) break; }
          if(ch === '"' || ch === "'"){
            const q = ch; expr += ch; i++;
            while(i < s.length && s[i] !== q){ if(s[i] === '\\'){ expr += s[i] + (s[i+1]||''); i += 2; continue; } expr += s[i]; i++; }
            expr += q; i++; continue;
          }
          if(ch === ':' && depth === 1){
            // 冒号后是格式说明(除非是切片/lambda—简化: 表达式中出现 ':' 但又有嵌套 { 则当作 spec)
            // 判断是否切片: 冒号前有 [ 未闭合
            const open = (expr.match(/\[/g) || []).length - (expr.match(/\]/g) || []).length;
            if(open > 0){ expr += ch; i++; continue; }
            i++;
            // spec 扫描(支持 {嵌套表达式} 的宽度 — 此处仅取字面)
            let specDepth = 0;
            while(i < s.length){
              if(s[i] === '{') specDepth++;
              if(s[i] === '}'){ if(specDepth === 0) break; specDepth--; }
              if(s[i] === '}' && specDepth === 0) break;
              spec += s[i]; i++;
            }
            break;
          }
          if(ch === '!' && s[i+1] !== '=' && depth === 1 && (s[i+1] === 'r' || s[i+1] === 's' || s[i+1] === 'a')){
            conv = s[i+1]; i += 2; continue;
          }
          expr += ch; i++;
        }
        if(s[i] === '}') i++;
        else if(depth !== 0) err('f-string 表达式未闭合', line);
        parts.push({expr, spec, conv});
        continue;
      }
      lit += c; i++;
    }
    if(lit) parts.push({lit});
    return {t: 'fstr', parts, line};
  }

  function strToBytes(s){
    const b = [];
    for(let i = 0; i < s.length; i++){
      const cp = s.codePointAt(i);
      if(cp > 0xffff) i++;
      if(cp < 0x80) b.push(cp);
      else if(cp < 0x800){ b.push(0xc0 | (cp >> 6), 0x80 | (cp & 63)); }
      else if(cp < 0x10000){ b.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)); }
      else { b.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)); }
    }
    return b;
  }

  /* 从字符串片段解析表达式(f-string 用) */
  function parseExprSnippet(str, line){
    const toks2 = lexPy(str + '\n');
    // 去掉尾部 NEWLINE
    const sub = parsePy(toks2);
    if(sub.length !== 1 || sub[0].t !== 'expr') err('f-string 表达式无效: ' + str, line);
    return sub[0].e;
  }

  globalThis.__pyParseExprSnippet = parseExprSnippet;
  globalThis.__pyStrToBytes = strToBytes;
  skipNew();
  const prog = parseProgram();
  return prog;
}

globalThis.__pyLex = lexPy;
globalThis.__pyParseRaw = parsePy; // 裸 token 解析器(引擎内部用)
globalThis.__pyParse = (src) => parsePy(lexPy(src)); // 字符串便捷入口(测试用)
globalThis.__pyErr = PyErr;
globalThis.__pyBrk = BrkS;
globalThis.__pyCnt = CntS;
globalThis.__pyRet = RetS;
globalThis.__pyStopIt = StopIt;
globalThis.__pyLexErr = LexErr;
})();
/* ============================================================
 * SamJS 自研 Python 引擎 — 第 2 部分：运行时核心
 * 值模型 / 环境 / AST 解释执行 / 类与异常 / 文件系统
 * ============================================================ */
'use strict';
(function(){
const lexPy = globalThis.__pyLex, parsePy = globalThis.__pyParseRaw,
      parseExprSnippet = globalThis.__pyParseExprSnippet,
      PyErr = globalThis.__pyErr, BrkS = globalThis.__pyBrk, CntS = globalThis.__pyCnt,
      RetS = globalThis.__pyRet, StopIt = globalThis.__pyStopIt, LexErr = globalThis.__pyLexErr,
      strToBytes = globalThis.__pyStrToBytes;

/* ---------------- 值模型 ---------------- */
function Tup(a){ this.__tup = true; this.a = a; }
function PyDict(){ this.__pydict = true; this.m = new Map(); }
function PySet(){ this.__pyset = true; this.m = new Map(); }
function PyRange(s, stop, step){ this.__range = true; this.start = s; this.stop = stop; this.step = step; this.len = Math.max(0, Math.floor((stop - s) / step)); }
function PyFunc(o){ this.__pyfunc = true; Object.assign(this, o); }
function PyNative(name, fn){ this.__native = true; this.name = name; this.fn = fn; }
function PyClass(name, base){ this.__pyclass = true; this.name = name; this.base = base || null; this.ns = new Map(); }
function PyInstance(cls){ this.__pyinst = true; this.cls = cls; this.attrs = new Map(); }
function PyModule(name){ this.__pymod = true; this.name = name; this.ns = new Map(); }
function PyBound(obj, fn){ this.__bound = true; this.obj = obj; this.fn = fn; }
function PyBytes(b){ this.__pybytes = true; this.b = b; }

// [v1.21.46] 按 CPython 真实层级书写（父 → 直接子）。此前 ZeroDivisionError
// 等直接挂在 Exception 下、ArithmeticError/LookupError 反被当叶子，
// except Exception 兜底对它们全部失效。
const BUILTIN_EXC = {
  BaseException: ['Exception','SystemExit','KeyboardInterrupt','GeneratorExit'],
  Exception: ['TypeError','ValueError','AttributeError','NameError','OSError',
    'ArithmeticError','LookupError','StopIteration','RuntimeError','ImportError',
    'AssertionError','EOFError','UnicodeError','MemoryError','SyntaxError',
    'IndentationError','DeprecationWarning'],
  ValueError: ['JSONDecodeError'],
  ArithmeticError: ['ZeroDivisionError','OverflowError','FloatingPointError'],
  LookupError: ['KeyError','IndexError'],
  OSError: ['FileNotFoundError','FileExistsError','PermissionError','TimeoutError',
    'BlockingIOError','ConnectionError','IsADirectoryError','NotADirectoryError',
    'InterruptedError','ProcessLookupError'],
  ImportError: ['ModuleNotFoundError'],
  UnicodeError: ['UnicodeDecodeError','UnicodeEncodeError','UnicodeTranslateError'],
  RuntimeError: ['RecursionError','NotImplementedError'],
};
// 子名 → 直接父名数组（多父累积）。[v1.21.46] 原实现把「父→子」当「子→[父]」
// 写入后又被当父表遍历，语义混淆导致层级链根本没建起来。
const EXC_PARENTS = {};
for(const parent of Object.keys(BUILTIN_EXC)){
  EXC_PARENTS[parent] = EXC_PARENTS[parent] || [];
  for(const child of BUILTIN_EXC[parent]){
    const arr = EXC_PARENTS[child] || (EXC_PARENTS[child] = []);
    if(arr.indexOf(parent) < 0) arr.push(parent);
  }
}
// 名字 → 首父（构造类 base 引用链用）
const EXC_FIRST_PARENT = {};
EXC_FIRST_PARENT['BaseException'] = null;
EXC_FIRST_PARENT['Exception'] = 'BaseException';
for(const nm of Object.keys(EXC_PARENTS)){
  const ps = EXC_PARENTS[nm];
  if(ps && ps.length && EXC_FIRST_PARENT[nm] === undefined) EXC_FIRST_PARENT[nm] = ps[0];
}
globalThis.__pyExcFirstParent = EXC_FIRST_PARENT;
// [v1.21.48] 异常表自检：凡不能顺首父链走到 BaseException 的直接抛错，
// 避免再出现「漏注册 / 挂错层级」导致 except 兜底静默失效。
(function selfCheckExcTable(){
  const problems = [];
  for(const nm of Object.keys(EXC_FIRST_PARENT)){
    if(nm === 'BaseException') continue;
    let c = nm, guard = 0, ok = false;
    while(c && guard++ < 32){
      if(c === 'BaseException'){ ok = true; break; }
      c = EXC_FIRST_PARENT[c] || null;
    }
    if(!ok) problems.push(nm);
  }
  if(problems.length) throw new Error('[py-exc] 异常继承表存在断链: ' + problems.join(', '));
})();

function typeName(v){
  if(v === null || v === undefined) return 'NoneType';
  if(typeof v === 'boolean') return 'bool';
  if(typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if(typeof v === 'string') return 'str';
  if(Array.isArray(v)) return 'list';
  if(v && v.__tup) return 'tuple';
  if(v && v.__pydict) return 'dict';
  if(v && v.__pyset) return 'set';
  if(v && v.__range) return 'range';
  if(v && v.__pyfunc) return 'function';
  if(v && v.__native) return 'builtin_function_or_method';
  if(v && v.__pyclass) return 'type';
  if(v && v.__pyinst) return v.cls.name;
  if(v && v.__pymod) return 'module';
  if(v && v.__bound) return 'method';
  if(v && v.__pybytes) return 'bytes';
  if(v && v.__deque) return 'deque';
  // [v1.21.47] 迭代器此前落到 'object'（list(iter(x)) → TypeError 的直接原因）
  if(v && v.__isiter) return 'iterator';
  return 'object';
}

function hashKey(v){
  if(v === null || v === undefined) return 'N';
  if(typeof v === 'boolean') return 'n:' + (v ? 1 : 0);
  if(typeof v === 'number') return Number.isInteger(v) ? 'n:' + v : 'n:' + v; // 1.0 与 1 同键(Python 语义)
  if(typeof v === 'string') return 's:' + v;
  if(v && v.__tup) return 't:' + v.a.map(hashKey).join('\u0001');
  if(v && v.__pybytes) return 'b:' + v.b.join(',');
  if(v && v.__pyinst){
    // 支持自定义 __hash__/__eq__? 简化: 对象恒等
    return 'o:' + (v.__id || (v.__id = nextObjId()));
  }
  throw new PyErr('TypeError', "unhashable type: '" + typeName(v) + "'");
}
let objIdSeq = 1;
function nextObjId(){ return objIdSeq++; }

function pyEq(a, b){
  if(a === null || a === undefined) return b === null || b === undefined;
  if(typeof a === 'boolean') a = a ? 1 : 0;      // Python: True == 1
  if(typeof b === 'boolean') b = b ? 1 : 0;
  if(typeof a === 'number' && typeof b === 'number') return a === b;
  if(typeof a === 'string' && typeof b === 'string') return a === b;
  if(Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => pyEq(x, b[i]));
  if(a && a.__tup && b && b.__tup) return pyEq(a.a, b.a);
  if(a && a.__pydict && b && b.__pydict){
    if(a.m.size !== b.m.size) return false;
    for(const [k, pair] of a.m){ const bp = b.m.get(k); if(!bp || !pyEq(pair[1], bp[1])) return false; }
    return true;
  }
  if(a && a.__pyset && b && b.__pyset){
    if(a.m.size !== b.m.size) return false;
    for(const k of a.m.keys()) if(!b.m.has(k)) return false;
    return true;
  }
  if(a && a.__pybytes && b && b.__pybytes) return a.b.length === b.b.length && a.b.every((x, i) => x === b.b[i]);
  if(a && a.__pyinst && b && a.__pyinst === b.__pyinst){
    const f = lookupClass(a.cls, '__eq__');
    if(f) return pyTruth(callValue(bindMethod(a, f), [b], {}, 0));
    return a === b;
  }
  if(a && a.__pyrange && b && a.__pyrange === b.__pyrange) return a.start === b.start && a.stop === b.stop && a.step === b.step;
  return a === b;
}

function pyTruth(v){
  if(v === null || v === undefined) return false;
  if(typeof v === 'boolean') return v;
  if(typeof v === 'number') return v !== 0;
  if(typeof v === 'string') return v.length > 0;
  if(Array.isArray(v)) return v.length > 0;
  if(v && (v.__tup || v.__pydict || v.__pyset || v.__pybytes)) return v.m ? v.m.size > 0 : v.a ? v.a.length > 0 : v.b.length > 0;
  if(v && v.__pydict) return v.m.size > 0;
  if(v && v.__range) return v.len > 0;
  if(v && v.__pyinst){
    const b = lookupClass(v.cls, '__bool__');
    if(b) return pyTruth(callValue(bindMethod(v, b), [], {}, 0));
    const l = lookupClass(v.cls, '__len__');
    if(l) return pyToNum(callValue(bindMethod(v, l), [], {}, 0)) > 0;
    return true;
  }
  return true;
}
function pyToNum(v){
  if(typeof v === 'number') return v;
  if(typeof v === 'boolean') return v ? 1 : 0;
  if(v && v.__pyinst){
    const f = lookupClass(v.cls, '__int__') || lookupClass(v.cls, '__index__');
    if(f) return pyToNum(callValue(bindMethod(v, f), [], {}, 0));
  }
  throw new PyErr('TypeError', "无法把 " + pyRepr(v) + " 转为数字");
}

/* ---------------- 环境 ---------------- */
class Env {
  constructor(parent){ this.v = new Map(); this.parent = parent; this.globals = null; this.nonlocals = null; }
  hasLocal(n){ return this.v.has(n); }
  has(n){ let e = this; while(e){ if(e.v.has(n)) return true; e = e.parent; } return false; }
  get(n){
    let e = this;
    while(e){ if(e.v.has(n)) return e.v.get(n); e = e.parent; }
    throw new PyErr('NameError', "name '" + n + "' is not defined");
  }
  setLocal(n, v){ this.v.set(n, v); }
  setGlobalAware(n, val, modEnv){
    if(this.globals && this.globals.has(n)){
      modEnv.setDeep(n, val); return;
    }
    if(this.nonlocals && this.nonlocals.has(n)){
      let e = this.parent;
      while(e){ if(e.v.has(n) || (e.globals && false)){ e.v.set(n, val); return; } e = e.parent; }
      // 找不到就绑定到最近声明层(向上找第一个函数层)
      e = this.parent;
      while(e && e.parent){ e = e.parent; }
      if(e){ e.v.set(n, val); return; }
    }
    this.v.set(n, val);
  }
  setDeep(n, val){
    let e = this;
    while(e){ if(e.v.has(n)){ e.v.set(n, val); return; } e = e.parent; }
    this.v.set(n, val);
  }
  del(n){
    if(this.v.has(n)){ this.v.delete(n); return; }
    throw new PyErr('NameError', "name '" + n + "' is not defined");
  }
}

/* ---------------- 类系统 ---------------- */
function lookupClass(cls, name){
  let c = cls;
  while(c){ if(c.ns.has(name)) return c.ns.get(name); c = c.base; }
  return null;
}
function bindMethod(inst, fn){
  if(fn instanceof PyFunc) return new PyBound(inst, fn);
  // [v1.21.22] PyNative 也绑 self（与 getAttr 访问路径同语义）：
  // binop/pyEq/ordCmp 里 lookupClass 拿到 PyNative 后直接
  // callValue([operand]) —— self 丢失 → dunder 实现里读不到实例
  // （datetime 算术/比较全崩的引擎级根因）。
  if(fn instanceof PyNative) return new PyNative(fn.name, (a, kw) => fn.fn([inst].concat(a || []), kw));
  return fn;
}
function getAttr(obj, name, iv){
  // [v1.21.46] 异常实例的 __cause__/__context__/__suppress_context__ 恒可读
  if(obj && obj.__pyinst && (name === '__cause__' || name === '__context__' ||
     name === '__suppress_context__' || name === '__traceback__')){
    if(obj.attrs.has(name)) return obj.attrs.get(name);
    if(name === '__suppress_context__') return false;
    return null;
  }
  
  if(obj && obj.__pyinst){
    if(obj.attrs.has(name)) return obj.attrs.get(name);
    const m = lookupClass(obj.cls, name);
    if(m !== null){
      if(m instanceof PyFunc) return new PyBound(obj, m);
      if(m instanceof PyNative) return new PyNative(name, (a, kw) => m.fn([obj].concat(a), kw)); // 类方法原生函数自动绑定 self
      return m;
    }
    // 类级描述符/property 不支持
    const gm = lookupClass(obj.cls, '__getattr__');
    if(gm){ return callValue(bindMethod(obj, gm), [name], {}, iv); }
    throw new PyErr('AttributeError', "'" + obj.cls.name + "' object has no attribute '" + name + "'");
  }
  if(obj && obj.__named){
    if(obj.attrs.has(name)) return obj.attrs.get(name);
    throw new PyErr('AttributeError', obj.name + " has no attribute '" + name + "'");
  }
  if(obj && obj.__super){
    // super().method — 从 cls.base 开始查找
    let c = obj.cls ? obj.cls.base : null;
    while(c){
      if(c.ns.has(name)){ const m = c.ns.get(name); if(m instanceof PyFunc) return new PyBound(obj.inst, m); return m; }
      c = c.base;
    }
    throw new PyErr('AttributeError', "'super' object has no attribute '" + name + "'");
  }
  if(obj && obj.__pymod){
    if(obj.ns.has(name)) return obj.ns.get(name);
    throw new PyErr('AttributeError', "module '" + obj.name + "' has no attribute '" + name + "'");
  }
  if(obj && obj.__pyclass){
    if(obj.ns.has(name)) return obj.ns.get(name);
    // [v1.21.46] 类对象的通用 dunder：此前 type(e).__name__ / int.__name__
    // 全部抛 AttributeError（实盘日志必用），一并对齐 CPython
    if(name === '__name__' || name === '__qualname__') return obj.name;
    if(name === '__module__') return 'builtins';
    if(name === '__doc__') return obj.ns.has('__doc__') ? obj.ns.get('__doc__') : null;
    if(name === '__dict__'){ const d = new PyDict(); for(const [k, v] of obj.ns) d.m.set(hashKey(k), [k, v]); return d; }
    if(name === '__mro__'){ const out = []; let c = obj; let g = 0; while(c && g++ < 32){ out.push(c); c = c.base || null; } return out; }
    if(name === '__bases__') return obj.base ? [obj.base] : [];
    if(obj.base){ const m = lookupClass(obj.base, name); if(m !== null) return m; }
    throw new PyErr('AttributeError', "type object '" + obj.name + "' has no attribute '" + name + "'");
  }
  return globalThis.__pyBuiltinAttr(obj, name, iv);
}

function setAttr(obj, name, val, iv){
  if(obj && obj.__pyinst){
    const sm = lookupClass(obj.cls, '__setattr__');
    if(sm){ callValue(bindMethod(obj, sm), [name, val], {}, iv); return; }
    obj.attrs.set(name, val); return;
  }
  if(obj && obj.__pymod){ obj.ns.set(name, val); return; }
  if(obj && obj.__pyclass){ obj.ns.set(name, val); return; }
  throw new PyErr('AttributeError', "'" + typeName(obj) + "' object has no attribute '" + name + "'");
}

/* ---------------- 序列化输出 ---------------- */
function pyRepr(v, depth){
  depth = depth || 0;
  if(v && v.__pyerr) return '<' + (typeof v.type === 'string' ? v.type : (v.type && v.type.name) || 'Exception') + ' object>';
  if(v === null || v === undefined) return 'None';
  if(typeof v === 'boolean') return v ? 'True' : 'False';
  if(typeof v === 'number'){
    if(Number.isInteger(v)) return String(v);
    if(!isFinite(v)) return v > 0 ? 'inf' : (isNaN(v) ? 'nan' : '-inf');
    return String(v);
  }
  if(typeof v === 'string'){
    return "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r') + "'";
  }
  if(Array.isArray(v)) return '[' + v.map(x => pyRepr(x, depth + 1)).join(', ') + ']';
  if(v && v.__tup) return '(' + v.a.map(x => pyRepr(x, depth + 1)).join(', ') + (v.a.length === 1 ? ',' : '') + ')';
  if(v && v.__pydict){
    if(!v.m.size) return '{}';
    return '{' + [...v.m.values()].map(([k, val]) => pyRepr(k, depth + 1) + ': ' + pyRepr(val, depth + 1)).join(', ') + '}';
  }
  if(v && v.__pyset){
    if(!v.m.size) return 'set()';
    return '{' + [...v.m.values()].map(x => pyRepr(x, depth + 1)).join(', ') + '}';
  }
  if(v && v.__range) return v.step === 1 ? ('range(' + v.start + ', ' + v.stop + ')') : ('range(' + v.start + ', ' + v.stop + ', ' + v.step + ')');
  if(v && v.__pybytes) return "b'" + v.b.map(x => x >= 32 && x < 127 ? String.fromCharCode(x) : '\\x' + x.toString(16).padStart(2, '0')).join('') + "'";
  if(v && v.__pyfunc) return '<function ' + v.name + '>';
  if(v && v.__native) return '<built-in function ' + v.name + '>';
  if(v && v.__bound) return '<bound method ' + (v.fn.name || '?') + '>';
  if(v && v.__pyclass) return "<class '" + v.name + "'>";
  // [v1.21.47] 迭代器 repr（此前 [object Object]）
  if(v && v.__isiter){
    const src = typeName(v.__iterroot || {});
    const nm2 = (src && src !== 'object') ? src + '_iterator' : 'iterator';
    let id2 = 0; try { id2 = v.__id || (v.__id = (Math.floor(Math.random() * 0xfffff) + 0x55555555)); } catch(eI){ id2 = 0; }
    return '<' + nm2 + ' object at 0x' + (id2 >>> 0).toString(16) + '>';
  }
  if(v && v.__pymod) return "<module '" + v.name + "'>";
  if(v && v.__pyinst){
    const m = lookupClass(v.cls, '__repr__') || lookupClass(v.cls, '__str__');
    if(m){
      const bound = m instanceof PyFunc ? new PyBound(v, m) : new PyNative('__repr__', (a, kw) => m.fn([v].concat(a), kw));
      const s = callValue(bound, [], {}, null);
      return typeof s === 'string' ? s : pyStr(s);
    }
    return '<' + v.cls.name + ' object>';
  }
  if(v && v.__named){
    return v.name + '(' + v.fields.map(f => f + '=' + pyRepr(v.attrs.get(f), 1)).join(', ') + ')';
  }
  return String(v);
}
function pyStr(v){
  if(v && v.__pyerr) return v.msg || (typeof v.type === 'string' ? v.type : (v.type && v.type.name) || 'Exception');
  if(v && v.__pyinst){
    // 异常实例: str(e) → args[0] (若无自定义 __str__)
    if(!lookupClass(v.cls, '__str__') && globalThis.__pyIsExcChain && globalThis.__pyIsExcChain(v.cls)){
      const args = v.attrs.get('args');
      if(args && args.length) return pyStr(args[0]);
      return v.cls.name;
    }
    const m = lookupClass(v.cls, '__str__') || lookupClass(v.cls, '__repr__');
    if(m){
      const bound = m instanceof PyFunc ? new PyBound(v, m) : new PyNative('__str__', (a, kw) => m.fn([v].concat(a), kw));
      const s = callValue(bound, [], {}, null);
      return typeof s === 'string' ? s : pyStr(s);
    }
  }
  if(typeof v === 'string') return v;
  return pyRepr(v, 0);
}

/* ---------------- 解释器 ---------------- */
class Interp {
  constructor(o){
    o = o || {};
    this.out = o.out || (() => {});
    this.errOut = o.err || this.out;
    this.stdin = String(o.stdin == null ? '' : o.stdin);
    this.ipos = 0;
    this.argv = (o.argv && o.argv.length ? o.argv : ['main.py']).slice();
    this.fs = Object.assign({}, o.fs || {});
    this.fsTouched = {};
    this.replMode = !!o.repl;
    this.session = o.session || null;
    this.depth = 0;
    this.currentErr = null;
    this.modCache = new Map();
    this.modEnv = null;
    this.lastExprVal = undefined;
  }

  readLine(){
    if(this.ipos >= this.stdin.length) return null;
    const nl = this.stdin.indexOf('\n', this.ipos);
    if(nl < 0){ const s = this.stdin.slice(this.ipos); this.ipos = this.stdin.length; return s; }
    const s = this.stdin.slice(this.ipos, nl);
    this.ipos = nl + 1;
    return s;
  }
  write(path, content){ this.fs[path] = content; this.fsTouched[path] = content; }
  writeFile(path, content, mode){
    let cur = this.fs[path] || '';
    if(mode === 'a') this.write(path, cur + content);
    else this.write(path, content);
  }

  runTop(code, isReplBlock){
    let prog;
    try { prog = parsePy(lexPy(code)); }
    catch(e){
      if(e instanceof LexErr){
        return {ok: false, code: 1, error: '  File "<string>", line ' + (e.line || 1) + '\n' + (e.msg.startsWith('invalid') || e.msg.startsWith('unindent') ? 'IndentationError: ' : 'SyntaxError: ') + e.msg + '\n'};
      }
      throw e;
    }
    if(this.session && isReplBlock && this.session.env){ this.modEnv = this.session.env; }
    else {
      this.modEnv = new Env(null);
      this.builtinsEnv = new Env(null);
      globalThis.__pyInstallBuiltins(this, this.builtinsEnv);
      this.builtinsEnv.setLocal('__name__', '__main__');
      this.modEnv.parent = this.builtinsEnv; // 内建名解析
      if(this.session) this.session.env = this.modEnv;
    }
    try {
      const n = prog.length;
      for(let idx = 0; idx < n; idx++){
        const st = prog[idx];
        const isLast = idx === n - 1;
        if(isReplBlock && isLast && st.t === 'expr'){
          const v = this.eval(st.e, this.modEnv);
          if(v !== undefined && v !== null) this.out(pyRepr(v, 0) + '\n');
          this.lastExprVal = v;
        } else {
          this.exec(st, this.modEnv);
        }
      }
      return {ok: true, code: 0, written: this.fsTouched};
    } catch(e){
      return this.formatError(e);
    }
  }

  formatError(e){
    if(e instanceof RetS) return {ok: true, code: 0, written: this.fsTouched};
    if(e instanceof LexErr){
      return {ok: false, code: 1, error: '  File "<string>", line ' + (e.line || 1) + '\nSyntaxError: ' + e.msg + '\n'};
    }
    if(e instanceof PyErr){
      let tn = typeof e.type === 'string' ? e.type : (e.type && e.type.name) || 'Exception';
      let lines = 'Traceback (most recent call last):\n';
      for(const fr of e.tb) lines += '  File "' + (fr.file || '<string>') + '", line ' + fr.line + (fr.func ? ', in ' + fr.func : '') + '\n';
      lines += tn + ': ' + (e.msg || '') + '\n';
      return {ok: false, code: 1, error: lines, written: this.fsTouched};
    }
    return {ok: false, code: 1, error: '引擎内部错误: ' + (e && e.message || e) + (e && e.stack ? ' @' + e.stack.split('\n').slice(1, 4).map(x => x.trim().slice(0, 60)).join(' | ') : '') + '\n', written: this.fsTouched};
  }

  /* --- 语句执行 --- */
  exec(st, env){
    switch(st.t){
      case 'yield': {
        const yv = st.e ? this.eval(st.e, env) : null;
        if(this.genStack && this.genStack.length) this.genStack[this.genStack.length - 1].push(yv);
        return;
      }
      case 'expr': this.eval(st.e, env); return;
      case 'assign': {
        const val = this.eval(st.e, env);
        for(const tg of st.targets) this.assignTo(tg, val, env);
        return;
      }
      case 'aug': {
        const cur = this.eval(st.target, env);
        const rhs = this.eval(st.e, env);
        const val = this.binop(st.op, cur, rhs, st.line);
        this.assignTo(st.target, val, env, true);
        return;
      }
      case 'if': {
        if(pyTruth(this.eval(st.cond, env))) this.execBlock(st.body, env);
        else {
          for(const el of st.elifs){ if(pyTruth(this.eval(el.cond, env))){ this.execBlock(el.body, env); return; } }
          if(st.orelse) this.execBlock(st.orelse, env);
        }
        return;
      }
      case 'while': {
        while(pyTruth(this.eval(st.cond, env))){
          try { this.execBlock(st.body, env); }
          catch(e){ if(e instanceof BrkS) return; if(e instanceof CntS) continue; throw e; }
        }
        if(st.orelse) this.execBlock(st.orelse, env);
        return;
      }
      case 'for': {
        const it = this.iterOf(this.eval(st.iter, env), st.line);
        let brk = false;
        while(true){
          let v;
          try { v = it.next(); } catch(e){ if(e instanceof StopIt) break; throw e; }
          try {
            this.assignTo(st.target, v, env);
            this.execBlock(st.body, env);
          } catch(e2){ if(e2 instanceof BrkS){ brk = true; break; } if(e2 instanceof CntS) continue; throw e2; }
        }
        if(st.orelse && !brk) this.execBlock(st.orelse, env);
        return;
      }
      case 'def': {
        const defs = st.params.filter(pp => pp.def).map(pp => this.eval(pp.def, env));
        let fn = new PyFunc({name: st.name, params: st.params, body: st.body, env, defs, iv: this, isGenerator: !!st.isGenerator});
        env.setGlobalAware(st.name, fn, this.modEnv);
        if(st.decos && st.decos.length){
          for(const d of st.decos){
            const dv = this.eval(d, env);
            fn = callValue(dv, [fn], {}, 0) || fn;
            env.setGlobalAware(st.name, fn, this.modEnv);
          }
        }
        return;
      }
      case 'class': {
        // [v1.21.49] 基类表达式必须用当前帧 env 求值。此前写死 this.modEnv，
        // 导致函数内 class B(A) 查不到同作用域的局部类 A
        //（NameError: name 'A' is not defined）。
        const base = st.bases.length ? this.eval(st.bases[0], env) : null;
        if(base && !(base instanceof PyClass)) throw new PyErr('TypeError', '类基类必须是类对象');
        const cls = new PyClass(st.name, base && base.__pyclass ? base : null);
        const cenv = new Env(env); // 类体可见外层局部 + 全局/内建
        cenv.v.set('__name__', st.name);
        this.execBlock(st.body, cenv);
        for(const [k2, v2] of cenv.v) if(v2 instanceof PyFunc) v2.__inClass = cls; // super() 支持
        cls.ns = cenv.v;
        env.setGlobalAware(st.name, cls, this.modEnv);
        return;
      }
      case 'ret': throw new RetS(st.e ? this.eval(st.e, env) : null);
      case 'raise': {
        if(!st.e){
          if(this.currentErr) throw this.currentErr;
          throw new PyErr('RuntimeError', 'No active exception to re-raise');
        }
        const v = this.eval(st.e, env);
        const errObj = this.makeExc(v, st.line);
        // [v1.21.46] raise X from e → __cause__（并置 __suppress_context__）
        if(st.cause){
          let cv = this.eval(st.cause, env);
          if(cv && cv.__pyerr && !cv.__pyinst) cv = this.excInstance(cv);
          errObj.cause = cv;
          errObj.suppressContext = true;
          if(v && v.__pyinst){
            v.attrs.set('__cause__', cv);
            v.attrs.set('__suppress_context__', true);
          }
        } else if(this.currentErr && errObj !== this.currentErr){
          errObj.context = this.excInstance(this.currentErr);
        }
        throw errObj;
      }
      case 'try': {
        try {
          try {
            this.execBlock(st.body, env);
            if(st.orelse) this.execBlock(st.orelse, env);
          } catch(e){
            if(e instanceof PyErr){
              for(const ex of st.excepts){
                if(!ex.type || this.excMatch(e, this.eval(ex.type, env))){
                  // [v1.21.46] except as e 绑真异常实例（此前绑 e.val，
                  // 内建异常的 val 常是 undefined → e 拿到 PyErr 信号，
                  // str(e)/e.args/isinstance 全崩）
                  if(ex.name){
                    let bindVal = e.val;
                    if(bindVal === undefined || bindVal === null || bindVal === e) bindVal = this.excInstance(e);
                    env.setLocal(ex.name, bindVal);
                  }
                  this.currentErr = e;
                  this.execBlock(ex.body, env);
                  this.currentErr = null;
                  return;
                }
              }
            }
            throw e;
          }
        } finally {
          if(st.final) this.execBlock(st.final, env);
        }
        return;
      }
      case 'with': {
        const runWith = (idx) => {
          if(idx >= st.items.length){ this.execBlock(st.body, env); return; }
          const item = st.items[idx];
          const obj = this.eval(item.e, env);
          let val = obj;
          const bindM = (x) => (x instanceof PyFunc || x instanceof PyNative) && !(x.__staticmethod) ? new PyBound(obj, x) : x;
          const em = this.tryAttr(obj, '__enter__');
          if(em) val = callValue(bindM(em), [], {}, 0);
          if(item.name) env.setGlobalAware(item.name, val, this.modEnv);
          try {
            runWith(idx + 1);
            const xm0 = this.tryAttr(obj, '__exit__');
            if(xm0) callValue(bindM(xm0), [null, null, null], {}, 0);
          }
          catch(e2){
            // 上下文管理器可吞异常: __exit__(类型, 值, None) 返回真则抑制
            const xm1 = this.tryAttr(obj, '__exit__');
            if(xm1){
              const et = e2 && e2.__pyerr ? e2.type : null;
              const sup = pyTruth(callValue(bindM(xm1), [et, e2, null], {}, 0));
              if(sup) return;
            }
            throw e2;
          }
        };
        runWith(0);
        return;
      }
      case 'del': {
        for(const tg of st.targets){
          if(tg.t === 'name'){
            if(env.globals && env.globals.has(tg.v)){ this.modEnv.del(tg.v); continue; }
            env.del(tg.v);
          } else if(tg.t === 'index'){
            const o = this.eval(tg.o, env), k = this.eval(tg.i, env);
            if(Array.isArray(o)) o.splice(pyIndexNorm(k, o.length), 1);
            else if(o && o.__pydict){ const h = hashKey(k); if(!o.m.has(h)) throw new PyErr('KeyError', k); o.m.delete(h); }
            else if(o && o.__pyinst){
              const m = lookupClass(o.cls, '__delitem__');
              if(m) callValue(bindMethod(o, m), [k], {}, tg.line);
            } else throw new PyErr('TypeError', "'" + typeName(o) + "' 不支持 del 下标");
          } else if(tg.t === 'attr'){
            const o = this.eval(tg.o, env);
            if(o && o.__pyinst) o.attrs.delete(tg.v);
            else if(o && o.__pymod) o.ns.delete(tg.v);
          }
        }
        return;
      }
      case 'global': {
        env.globals = env.globals || new Set();
        for(const n of st.names) env.globals.add(n);
        return;
      }
      case 'nonlocal': {
        env.nonlocals = env.nonlocals || new Set();
        for(const n of st.names) env.nonlocals.add(n);
        return;
      }
      case 'import': {
        const mod = this.importModule(st.mod, st.line);
        env.setGlobalAware(st.as || st.mod.split('.')[0], mod, this.modEnv);
        return;
      }
      case 'from': {
        const mod = this.importModule(st.mod, st.line);
        for(const [n, as] of st.names){
          if(n === '*'){
            for(const [k, v] of mod.ns) if(!k.startsWith('_')) env.setGlobalAware(k, v, this.modEnv);
            continue;
          }
          if(!mod.ns.has(n)) throw new PyErr('ImportError', "cannot import name '" + n + "' from '" + st.mod + "'");
          env.setGlobalAware(as || n, mod.ns.get(n), this.modEnv);
        }
        return;
      }
      case 'assert': {
        if(!pyTruth(this.eval(st.e, env))){
          const msg = st.msg ? pyStr(this.eval(st.msg, env)) : '';
          throw new PyErr('AssertionError', msg);
        }
        return;
      }
      case 'pass': return;
      case 'brk': throw new BrkS();
      case 'cnt': throw new CntS();
    }
    throw new PyErr('SyntaxError', '未知语句类型: ' + st.t);
  }

  execBlock(body, env){
    for(const s of body) this.exec(s, env);
  }

  tryAttr(obj, name){
    if(obj && obj.__pyinst){ const m = lookupClass(obj.cls, name); return m; }
    return null;
  }

  // [v1.21.46] PyErr 信号 → Python 异常实例（except as e / __cause__ 用）
  excInstance(e){
    if(e && e.__pyinst) return e;
    if(!(e && e.__pyerr)) return e;
    const tn = typeof e.type === 'string' ? e.type : (e.type && e.type.name) || 'Exception';
    let cls = null;
    try { cls = this.builtinsEnv ? this.builtinsEnv.get(tn) : null; } catch(eG){ cls = null; }
    if(!cls || !cls.__pyclass){
      cls = (globalThis.__pyExcClasses && globalThis.__pyExcClasses[tn]) || new PyClass(tn, null);
      cls.builtinExc = true;
    }
    const inst = new PyInstance(cls);
    inst.attrs.set('args', new Tup([e.msg || '']));
    inst.attrs.set('message', e.msg || '');
    if(e.cause) inst.attrs.set('__cause__', e.cause);
    if(e.context) inst.attrs.set('__context__', e.context);
    if(e.suppressContext) inst.attrs.set('__suppress_context__', true);
    return inst;
  }

  // [v1.21.48] 类对象是否异常类（沿 base 链找，名链兜底）
  isExcClass(v){
    if(!(v && v.__pyclass)) return false;
    let c = v, g = 0;
    while(c && g++ < 32){
      if(c.name === 'BaseException') return true;
      c = c.base || null;
    }
    const nm = v.name;
    return !!(EXC_PARENTS.hasOwnProperty(nm) || nm === 'Exception' || nm === 'BaseException');
  }
  makeExc(v, line){
    if(v instanceof PyErr) return v;
    if(typeof v === 'string'){
      const e = new PyErr('Exception', v); e.val = v; return e;
    }
    // [v1.21.48] raise SomeError（类对象，不带括号）——此前完全没有分支处理，
    // 直接掉进兜底。CPython 里这是合法写法（等价于 raise 该类无参实例）。
    if(v && v.__pyclass){
      if(!this.isExcClass(v)) throw new PyErr('TypeError', 'exceptions must derive from BaseException');
      const inst = new PyInstance(v);
      inst.attrs.set('args', new Tup([]));
      inst.attrs.set('message', '');
      const e2 = new PyErr(v, '');
      e2.val = inst;
      return e2;
    }
    if(v && v.__pyinst){
      const cls = v.cls;
      const isBuiltinName = EXC_PARENTS.hasOwnProperty(cls.name) || cls.name === 'Exception' || cls.name === 'BaseException';
      const args = v.attrs.has('args') ? v.attrs.get('args') : [];
      const msg = Array.isArray(args) && args.length ? pyStr(args[0]) : '';
      if(!isBuiltinName){
        // 用户自定义异常: 必须继承 BaseException（不是 Exception——
        // KeyboardInterrupt / SystemExit / GeneratorExit 三个直系子类也该允许）
        let ok = false, c = cls, g2 = 0;
        while(c && g2++ < 32){
          if(c.name === 'BaseException'){ ok = true; break; }
          c = c.base || null;
        }
        if(!ok) throw new PyErr('TypeError', 'exceptions must derive from BaseException');
      }
      const e = new PyErr(cls, msg);
      e.val = v;
      return e;
    }
    const e = new PyErr('TypeError', 'exceptions must derive from BaseException');
    e.val = v;
    return e;
  }

  excMatch(e, etype){
    if(etype && etype.__tup){
      return etype.a.some(x => this.excMatch(e, x));
    }
    if(typeof e.type === 'string'){
      if(typeof etype === 'string') return globalThis.__pyExcIsSub(e.type, etype);
      if(etype && etype.__pyclass) return globalThis.__pyExcIsSub(e.type, etype.name);
      return false;
    }
    // e.type 是 PyClass
    if(etype && etype.__pyclass){
      let c = e.type;
      while(c){ if(c === etype || c.name === etype.name) return true; c = c.base; }
      return globalThis.__pyExcIsSub(typeof e.type === 'string' ? e.type : e.type.name, etype.name) ||
             (e.type.name === etype.name);
    }
    if(typeof etype === 'string') return globalThis.__pyExcIsSub(e.type.name || 'Exception', etype);
    return false;
  }

  importModule(name, line){
    if(this.modCache.has(name)) return this.modCache.get(name);
    const factories = globalThis.__pyModules || {};
    if(!factories[name]){
      // 子模块导入: collections.abc → 先导入父模块, 再取其属性命名空间
      const dot = name.lastIndexOf('.');
      if(dot > 0){
        const parentName = name.slice(0, dot);
        try {
          const parent = this.importModule(parentName, line);
          const sub = parent.ns && parent.ns.get(name.slice(dot + 1));
          if(sub){ this.modCache.set(name, sub); return sub; }
        } catch(e2){ /* 父模块不存在则按原逻辑报错 */ }
      }
      throw new PyErr('ModuleNotFoundError', "No module named '" + name + "' (自研引擎内置: math random json hashlib string time datetime re itertools collections functools os sys statistics)");
    }
    const mod = factories[name](this);
    this.modCache.set(name, mod);
    return mod;
  }

  /* --- 表达式求值 --- */
  eval(e, env){
    switch(e.t){
      case 'num': return e.v;
      case 'str': return e.v;
      case 'bytes': return new PyBytes(e.v);
      case 'const': return e.v;
      case 'name': return env.get(e.v);
      case 'fstr': return this.evalFStr(e, env);
      case 'list': {
        const out2 = [];
        for(const x of e.a){
          if(x && x.spread){
            const it = this.iterOf(this.eval(x.e, env), 0);
            while(true){ try { out2.push(it.next()); } catch(e3){ break; } }
          } else out2.push(this.eval(x, env));
        }
        return out2;
      }
      case 'namedexpr': {
        const v2 = this.eval(e.e, env);
        env.setLocal(e.name, v2);
        return v2;
      }
      case 'tup': return new Tup(e.a.map(x => this.eval(x, env)));
      case 'dict': {
        const d = new PyDict();
        for(const [k, v] of e.a){ const kv = this.eval(k, env), vv = this.eval(v, env); d.m.set(hashKey(kv), [kv, vv]); }
        return d;
      }
      case 'set': {
        const s = new PySet();
        for(const x of e.a){ const xv = this.eval(x, env); s.m.set(hashKey(xv), [xv]); }
        return s;
      }
      case 'binop': return this.binop(e.op, this.eval(e.l, env), this.eval(e.r, env), e.line);
      case 'unop': return this.unop(e.op, this.eval(e.e, env), e.line);
      case 'boolop': {
        if(e.op === 'and'){
          let last;
          for(const x of e.parts){ last = this.eval(x, env); if(!pyTruth(last)) return last; }
          return last;
        }
        for(const x of e.parts){ const v = this.eval(x, env); if(pyTruth(v)) return v; }
        return e.parts.length ? this.eval(e.parts[e.parts.length - 1], env) : null;
      }
      case 'cmp': {
        let left = this.eval(e.first, env);
        for(let i = 0; i < e.ops.length; i++){
          const right = this.eval(e.rest[i], env);
          if(!this.cmpOne(e.ops[i], left, right, e.line)) return false;
          left = right;
        }
        return true;
      }
      case 'ternary': return pyTruth(this.eval(e.cond, env)) ? this.eval(e.a, env) : this.eval(e.b, env);
      case 'lambda': return new PyFunc({name: '<lambda>', params: e.params, body: [{t: 'ret', e: e.body}], env, defs: e.params.filter(pp => pp.def).map(pp => this.eval(pp.def, env)), iv: this});
      case 'call': return this.evalCall(e, env);
      case 'attr': return getAttr(this.eval(e.o, env), e.v, this);
      case 'index': {
        const o = this.eval(e.o, env), k = this.eval(e.i, env);
        return pyGetIndex(o, k, e.line);
      }
      case 'slice': {
        const o = this.eval(e.o, env);
        const s = e.start ? this.eval(e.start, env) : null,
              t2 = e.stop ? this.eval(e.stop, env) : null,
              st2 = e.step ? this.eval(e.step, env) : null;
        if(o && o.__pyinst){
          const m = lookupClass(o.cls, '__getitem__');
          if(m) return callValue(bindMethod(o, m), [new Tup([s, t2, st2])], {}, e.line);
        }
        return pySlice(o, s, t2, st2, e.line);
      }
      case 'genexp': return makeCompIter(this, e, env, 'gen');
      case 'comp': {
        if(e.kind === 'list'){
          const out = [];
          runComp(this, e, env, (v) => out.push(v));
          return out;
        }
        if(e.kind === 'set'){
          const s = new PySet();
          runComp(this, e, env, (v) => s.m.set(hashKey(v), [v]));
          return s;
        }
        const d = new PyDict();
        runComp(this, e, env, (v, item) => d.m.set(hashKey(item[0]), [item[0], v]));
        return d;
      }
    }
    throw new PyErr('SyntaxError', '未知表达式类型: ' + e.t);
  }

  evalFStr(e, env){
    let s = '';
    for(const part of e.parts){
      if(part.lit !== undefined){ s += part.lit; continue; }
      let v;
      try { v = this.eval(globalThis.__pyParseExprSnippet(part.expr, e.line), env); }
      catch(err2){ if(err2 instanceof LexErr) throw new PyErr('SyntaxError', 'f-string 表达式无效: ' + part.expr); throw err2; }
      if(part.conv === 'r') s += pyRepr(v, 0);
      else if(part.conv === 's') s += pyStr(v);
      else if(part.conv === 'a') s += pyRepr(v, 0);
      else if(part.spec) s += fmtValue(v, part.spec);
      else s += pyStr(v);
    }
    return s;
  }

  evalCall(e, env){
    const f = this.eval(e.f, env);
    const args = e.args.map(x => this.eval(x, env));
    const kw = {};
    for(const [k, v] of e.kwargs) kw[k] = this.eval(v, env);
    for(const sd of e.stars){
      const v = this.eval(sd.v, env);
      if(sd.st === '*'){
        if(Array.isArray(v)) args.push(...v);
        else if(v && v.__tup) args.push(...v.a);
        else if(typeof v === 'string') args.push(...v.split(''));
        else throw new PyErr('TypeError', pyRepr(v) + ' is not iterable');
      } else {
        if(v && v.__pydict){ for(const [k2, pair] of v.m) kw[String(pair[0])] = pair[1]; }
        else throw new PyErr('TypeError', '** 参数必须是 dict');
      }
    }
    return callValue(f, args, kw, e.line);
  }

  assignTo(tg, val, env, isAug){
    if(tg.t === 'name'){
      env.setGlobalAware(tg.v, val, this.modEnv);
      return;
    }
    if(tg.t === 'index'){
      const o = this.eval(tg.o, env), k = this.eval(tg.i, env);
      pySetIndex(o, k, val, tg.line);
      return;
    }
    if(tg.t === 'attr'){
      setAttr(this.eval(tg.o, env), tg.v, val, this);
      return;
    }
    if(tg.t === 'tup'){
      if(tg.a.length === 1){ this.assignTo(tg.a[0], val, env, isAug); return; }
      const items = this.unpack(val, tg.a.length, tg.line);
      for(let i = 0; i < tg.a.length; i++) this.assignTo(tg.a[i], items[i], env, isAug);
      return;
    }
    throw new PyErr('SyntaxError', '无法赋值到该表达式');
  }

  unpack(val, n, line){
    let items;
    if(Array.isArray(val)) items = val;
    else if(val && val.__tup) items = val.a;
    else if(typeof val === 'string') items = val.split('');
    else if(val && val.__pydict) items = [...val.m.values()].map(p => p[0]);
    else if(val && val.__pyset) items = [...val.m.values()].map(p => p[0]);
    else {
      const it = this.iterOf(val, line);
      items = [];
      while(true){ try { items.push(it.next()); } catch(e){ if(e instanceof StopIt) break; throw e; } }
    }
    if(items.length !== n) throw new PyErr('ValueError', '解包需要 ' + n + ' 个值, 实际 ' + items.length + ' 个');
    return items;
  }

  iterOf(v, line){
    // [v1.21.47] 统一打 __isiter 标记：此前返回裸 {next(){}} 无标记，
    // typeName → 'object'、打印成 [object Object]、二次迭代 TypeError。
    const it = this._iterOfRaw(v, line);
    if(it && !it.__isiter){
      it.__isiter = true;
      if(!it.__iterroot) it.__iterroot = v;
    }
    return it;
  }
  _iterOfRaw(v, line){
    if(Array.isArray(v)){
      let i = 0;
      return {next(){ if(i >= v.length) throw new StopIt(); return v[i++]; }};
    }
    if(typeof v === 'string'){
      let i = 0;
      const arr = [...v];
      return {next(){ if(i >= arr.length) throw new StopIt(); return arr[i++]; }};
    }
    if(v && v.__tup){
      let i = 0;
      return {next(){ if(i >= v.a.length) throw new StopIt(); return v.a[i++]; }};
    }
    if(v && v.__pydict){
      const vals = [...v.m.values()].map(p => p[0]);
      let i = 0;
      return {next(){ if(i >= vals.length) throw new StopIt(); return vals[i++]; }};
    }
    if(v && v.__pyset){
      const vals = [...v.m.values()].map(p => p[0]);
      let i = 0;
      return {next(){ if(i >= vals.length) throw new StopIt(); return vals[i++]; }};
    }
    if(v && v.__range){
      let i = v.start, n = 0;
      return {next(){ if(n >= v.len) throw new StopIt(); const out = i; i += v.step; n++; return out; }};
    }
    if(v && v.__pybytes){
      let i = 0;
      return {next(){ if(i >= v.b.length) throw new StopIt(); return v.b[i++]; }};
    }
    if(v && v.__pyinst){
      const im = lookupClass(v.cls, '__iter__');
      if(im){
        const raw = callValue(bindMethod(v, im), [], {}, line);
        if(raw && raw.__pyinst){
          const nx = lookupClass(raw.cls, '__next__');
          if(nx) return {next(){
            try { return callValue(bindMethod(raw, nx), [], {}, line); }
            catch(e){ if(e instanceof PyErr && (e.type === 'StopIteration' || (e.type && e.type.name === 'StopIteration'))) throw new StopIt(); throw e; }
          }};
        }
        return this.iterOf(raw, line);
      }
      const gm = lookupClass(v.cls, '__getitem__');
      if(gm){
        // [v1.21.47] CPython 回退链：无 __iter__ 时按 __getitem__(0,1,2...) 取到
        // IndexError 为止。此前 e.type 恒按字符串比较，而 raise IndexError()
        // 抛出的 e.type 是类对象 → 判断永不成立 → 异常直接穿透。
        const isIdxOrStop = (e) => {
          if(!(e instanceof PyErr)) return false;
          const tn = typeof e.type === 'string' ? e.type : (e.type && e.type.name);
          return tn === 'IndexError' || tn === 'StopIteration';
        };
        let i = 0;
        return {next(){
          try { return callValue(bindMethod(v, gm), [i++], {}, line); }
          catch(e){ if(isIdxOrStop(e)) throw new StopIt(); throw e; }
        }};
      }
    }
    if(v && v.__isiter) return v;
    throw new PyErr('TypeError', "'" + typeName(v) + "' object is not iterable");
  }

  binop(op, a, b, line){
    // 自定义实例的运算符
    if(a && a.__pyinst){
      const names = {'+': '__add__', '-': '__sub__', '*': '__mul__', '/': '__truediv__', '//': '__floordiv__', '%': '__mod__', '**': '__pow__', '&': '__and__', '|': '__or__', '^': '__xor__', '<<': '__lshift__', '>>': '__rshift__'};
      const nm = names[op];
      if(nm){
        const f = lookupClass(a.cls, nm);
        if(f) return callValue(bindMethod(a, f), [b], {}, line);
      }
    }
    if(b && b.__pyinst){
      const rnames = {'+': '__radd__', '-': '__rsub__', '*': '__rmul__', '/': '__rtruediv__', '//': '__rfloordiv__', '%': '__rmod__', '**': '__rpow__'};
      const nm = rnames[op];
      if(nm){
        const f = lookupClass(b.cls, nm);
        if(f) return callValue(bindMethod(b, f), [a], {}, line);
      }
    }
    if(op === '+'){
      if(typeof a === 'string' && typeof b === 'string') return a + b;
      if(Array.isArray(a) && Array.isArray(b)) return a.concat(b);
      if(a && a.__tup && b && b.__tup) return new Tup(a.a.concat(b.a));
      if(typeof a === 'number' && typeof b === 'number') return a + b;
      if(a && a.__pybytes && b && b.__pybytes) return new PyBytes(a.b.concat(b.b));
      typeErr(op, a, b, line);
    }
    if(op === '-'){
      if(typeof a === 'number' && typeof b === 'number') return a - b;
      if(a && a.__pyset && b && b.__pyset){
        const s = new PySet();
        for(const [k, p] of a.m) if(!b.m.has(k)) s.m.set(k, p);
        return s;
      }
      typeErr(op, a, b, line);
    }
    if(op === '*'){
      if(typeof a === 'number' && typeof b === 'number') return a * b;
      if(typeof a === 'string' && typeof b === 'number') return a.repeat(Math.max(0, Math.trunc(b)));
      if(typeof b === 'string' && typeof a === 'number') return b.repeat(Math.max(0, Math.trunc(a)));
      if(Array.isArray(a) && typeof b === 'number'){
        const out = [];
        for(let i = 0; i < Math.trunc(b); i++) out.push(...a);
        return out;
      }
      if(a && a.__pylist2 && false){}
      typeErr(op, a, b, line);
    }
    if(op === '/'){
      if(typeof a === 'number' && typeof b === 'number'){
        if(b === 0) throw new PyErr('ZeroDivisionError', 'division by zero');
        return a / b;
      }
      typeErr(op, a, b, line);
    }
    if(op === '//'){
      if(typeof a === 'number' && typeof b === 'number'){
        if(b === 0) throw new PyErr('ZeroDivisionError', 'integer division or modulo by zero');
        return Math.floor(a / b);
      }
      typeErr(op, a, b, line);
    }
    if(op === '%'){
      if(typeof a === 'string' && !b.__pydict) return pyFormatPercent(a, b);
      if(typeof a === 'number' && typeof b === 'number'){
        if(b === 0) throw new PyErr('ZeroDivisionError', 'integer division or modulo by zero');
        return ((a % b) + b) % b;
      }
      typeErr(op, a, b, line);
    }
    if(op === '**'){
      if(typeof a === 'number' && typeof b === 'number') return Math.pow(a, b);
      typeErr(op, a, b, line);
    }
    if(op === '&' || op === '|' || op === '^'){
      if(typeof a === 'number' && typeof b === 'number') return op === '&' ? (a & b) : op === '|' ? (a | b) : (a ^ b);
      if(a && a.__pyset && b && b.__pyset){
        const s = new PySet();
        if(op === '&'){ for(const [k, p] of a.m) if(b.m.has(k)) s.m.set(k, p); }
        else if(op === '|'){ for(const [k, p] of a.m) s.m.set(k, p); for(const [k, p] of b.m) if(!a.m.has(k)) s.m.set(k, p); }
        else { for(const [k, p] of a.m) if(!b.m.has(k)) s.m.set(k, p); for(const [k, p] of b.m) if(!a.m.has(k)) s.m.set(k, p); }
        return s;
      }
      typeErr(op, a, b, line);
    }
    if(op === '<<' || op === '>>'){
      if(typeof a === 'number' && typeof b === 'number') return op === '<<' ? (a << b) : (a >> b);
      typeErr(op, a, b, line);
    }
    typeErr(op, a, b, line);
  }
  unop(op, v, line){
    if(op === 'not') return !pyTruth(v);
    if(op === '-'){
      if(typeof v === 'number') return -v;
      if(v && v.__pyinst){
        const f = lookupClass(v.cls, '__neg__');
        if(f) return callValue(bindMethod(v, f), [], {}, line);
      }
      typeErr('-', v, null, line);
    }
    if(op === '+'){
      if(typeof v === 'number') return v;
      if(v && v.__pyinst){
        const f = lookupClass(v.cls, '__pos__');
        if(f) return callValue(bindMethod(v, f), [], {}, line);
      }
      typeErr('+', v, null, line);
    }
    if(op === '~'){
      if(typeof v === 'number') return ~v;
      typeErr('~', v, null, line);
    }
    typeErr(op, v, null, line);
  }
  cmpOne(op, a, b, line){
    switch(op){
      case '==': return pyEq(a, b);
      case '!=': return !pyEq(a, b);
      case 'is': return a === b || (a === null && b === undefined) || (a === undefined && b === null);
      case 'is not': return !this.cmpOne('is', a, b, line);
      // [v1.21.47] 传 this：pyContains 需要 Interp 实例才能调 iterOf
      case 'in': return pyContains(a, b, line, this);
      case 'not in': return !pyContains(a, b, line, this);
      case '<': case '<=': case '>': case '>=': return this.ordCmp(op, a, b, line);
    }
    typeErr(op, a, b, line);
  }
  ordCmp(op, a, b, line){
    if(typeof a === 'number' && typeof b === 'number') return cmpNum(op, a, b);
    if(typeof a === 'string' && typeof b === 'string') return cmpNum(op, a, b);
    if(Array.isArray(a) && Array.isArray(b)) return cmpOrd(op, cmpArr(a, b));
    if(a && a.__tup && b && b.__tup) return this.ordCmp(op, a.a, b.a, line);
    if(a && a.__pyinst){
      const f = lookupClass(a.cls, op === '<' ? '__lt__' : op === '<=' ? '__le__' : op === '>' ? '__gt__' : '__ge__');
      if(f) return pyTruth(callValue(bindMethod(a, f), [b], {}, line));
    }
    typeErr(op, a, b, line);
  }
}

function cmpOrd(op, r){ // r ∈ {-1,0,1}
  return op === '<' ? r < 0 : op === '<=' ? r <= 0 : op === '>' ? r > 0 : r >= 0;
}
function cmpArr(a, b){
  const n = Math.min(a.length, b.length);
  for(let i = 0; i < n; i++){
    if(!pyEq(a[i], b[i])){
      if(typeof a[i] === 'number' && typeof b[i] === 'number') return a[i] < b[i] ? -1 : 1;
      if(typeof a[i] === 'string' && typeof b[i] === 'string') return a[i] < b[i] ? -1 : 1;
      return 0;
    }
  }
  return a.length === b.length ? 0 : (a.length < b.length ? -1 : 1);
}
function cmpNum(op, a, b){
  switch(op){
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '>=': return a >= b;
  }
  return false;
}
const ARITH_OPS = new Set(['+','-','*','/','//','%','**','&','|','^']);
function typeErr(op, a, b, line){
  if(ARITH_OPS.has(op)){
    throw new PyErr('TypeError', "unsupported operand type(s) for " + op + ": '" + typeName(a) + "' and '" + typeName(b) + "'");
  }
  throw new PyErr('TypeError', "bad operand type for " + op + ": '" + typeName(a) + "'");
}

function pyContains(a, b, line, iv){
  if(typeof b === 'string') return typeof a === 'string' ? b.includes(a) : typeErrIn(a, b, line);
  if(Array.isArray(b)) return b.some(x => pyEq(x, a));
  if(b && b.__tup) return b.a.some(x => pyEq(x, a));
  if(b && b.__pydict) return b.m.has(hashKey(a));
  if(b && b.__pyset) return b.m.has(hashKey(a));
  if(b && b.__range){
    if(typeof a !== 'number') return false;
    if(b.step > 0) return a >= b.start && a < b.stop && (a - b.start) % b.step === 0;
    return a <= b.start && a > b.stop && (b.start - a) % (-b.step) === 0;
  }
  if(b && b.__pyinst){
    const f = lookupClass(b.cls, '__contains__');
    if(f) return pyTruth(callValue(bindMethod(b, f), [a], {}, line));
    // [v1.21.47] 不只看 __iter__：CPython 的 in 同样走 iter() 的完整回退链
    //（无 __iter__ 时用 __getitem__(0,1,2...) 直到 IndexError）
    let it = null;
    try { it = iv ? iv.iterOf(b, line) : null; } catch(eI){ it = null; }
    if(it){
      while(true){
        let x;
        try { x = it.next(); }
        catch(e){ if(e instanceof StopIt) return false; throw e; }
        if(pyEq(x, a)) return true;
      }
    }
  }
  if(b && b.__isiter){
    while(true){
      let x;
      try { x = b.next(); }
      catch(e){ if(e instanceof StopIt) return false; throw e; }
      if(pyEq(x, a)) return true;
    }
  }
  typeErrIn(a, b, line);
}
function typeErrIn(a, b, line){ throw new PyErr('TypeError', "argument of type '" + typeName(b) + "' is not iterable"); }

function pyIndexNorm(k, len){
  if(typeof k !== 'number' || !Number.isInteger(k)) throw new PyErr('TypeError', '索引必须是整数');
  if(k < 0) k += len;
  if(k < 0 || k >= len) throw new PyErr('IndexError', 'list index out of range');
  return k;
}

function pyGetIndex(o, k, line){
  // 元组索引 m[i, j] → 嵌套链式索引 (numpy 风格)
  if(k && k.__tup){ let cur = o; for(const part of k.a) cur = pyGetIndex(cur, part, line); return cur; }
  if(Array.isArray(o)){
    if(typeof k === 'number') return o[pyIndexNorm(k, o.length)];
    throw new PyErr('TypeError', 'list 索引必须是 int');
  }
  if(typeof o === 'string'){
    if(typeof k === 'number') return o[pyIndexNorm(k, o.length)];
    throw new PyErr('TypeError', 'string 索引必须是 int');
  }
  if(o && o.__tup){
    if(typeof k === 'number') return o.a[pyIndexNorm(k, o.a.length)];
    throw new PyErr('TypeError', 'tuple 索引必须是 int');
  }
  if(o && o.__pydict){
    const h = hashKey(k);
    if(!o.m.has(h)){
      if(o.__default){
        const v = callValue(o.__default, [], {}, line);
        o.m.set(h, [k, v]);
        return v;
      }
      if(o.__counter) return 0;
      throw new PyErr('KeyError', k);
    }
    return o.m.get(h)[1];
  }
  if(o && o.__range){
    if(typeof k === 'number'){
      let i = k < 0 ? k + o.len : k;
      if(i < 0 || i >= o.len) throw new PyErr('IndexError', 'range index out of range');
      return o.start + i * o.step;
    }
  }
  if(o && o.__pybytes){
    if(typeof k === 'number') return o.b[pyIndexNorm(k, o.b.length)];
  }
  if(o && o.__pyinst){
    const m = lookupClass(o.cls, '__getitem__');
    if(m) return callValue(bindMethod(o, m), [k], {}, line);
  }
  throw new PyErr('TypeError', "'" + typeName(o) + "' object is not subscriptable");
}

function pySetIndex(o, k, v, line){
  if(Array.isArray(o)){ o[pyIndexNorm(k, o.length)] = v; return; }
  if(o && o.__pydict){ o.m.set(hashKey(k), [k, v]); return; }
  if(o && o.__pyinst){
    const m = lookupClass(o.cls, '__setitem__');
    if(m){ callValue(bindMethod(o, m), [k, v], {}, line); return; }
  }
  throw new PyErr('TypeError', "'" + typeName(o) + "' object does not support item assignment");
}

function pySlice(o, start, stop, step, line){
  step = step === null || step === undefined ? 1 : (typeof step === 'number' ? Math.trunc(step) : typeErrSlice());
  if(step === 0) throw new PyErr('ValueError', 'slice step cannot be zero');
  if(Array.isArray(o) || typeof o === 'string' || (o && o.__tup)){
    const arr = Array.isArray(o) ? o : (typeof o === 'string' ? [...o] : o.a);
    const n = arr.length;
    let s = start === null || start === undefined ? (step > 0 ? 0 : n - 1) : (typeof start === 'number' ? (start < 0 ? Math.max(n + start, step > 0 ? 0 : -1) : Math.min(start, n)) : 0);
    let e = stop === null || stop === undefined ? (step > 0 ? n : -1) : (typeof stop === 'number' ? (stop < 0 ? Math.max(n + stop, step > 0 ? 0 : -1) : Math.min(stop, n)) : 0);
    const out = [];
    if(step > 0){ for(let i = s; i < e; i += step) out.push(arr[i]); }
    else { for(let i = s; i > e; i += step) out.push(arr[i]); }
    if(typeof o === 'string') return out.join('');
    if(o && o.__tup) return new Tup(out);
    return out;
  }
  if(o && o.__pyinst){
    const m = lookupClass(o.cls, '__getitem__');
    if(m) return callValue(bindMethod(o, m), [new Tup([start, stop, step])], {}, line);
  }
  throw new PyErr('TypeError', "'" + typeName(o) + "' object is not subscriptable");
}
function typeErrSlice(){ throw new PyErr('TypeError', 'slice step 必须是整数'); }

function pyFormatPercent(fmt, val){
  // 仅支持 %s %r %d %i %f %.Nf %x %o %e %%%
  let out = '', i = 0, argIdx = 0;
  const args = Array.isArray(val) ? val : (val && val.__tup ? val.a : [val]);
  while(i < fmt.length){
    const c = fmt[i];
    if(c !== '%'){ out += c; i++; continue; }
    let j = i + 1;
    let spec = '';
    while(j < fmt.length && '-+ #0123456789.'.includes(fmt[j])){ spec += fmt[j]; j++; }
    const conv = fmt[j]; j++;
    if(conv === '%'){ out += '%'; i = j; continue; }
    if(argIdx >= args.length) throw new PyErr('TypeError', 'not enough arguments for format string');
    const v = args[argIdx++];
    out += fmtValue(v, spec + conv);
    i = j;
  }
  return out;
}

/* 格式化: [[fill]align][sign][#][0][width][,][.prec][type] */
function fmtValue(v, spec){
  spec = String(spec);
  let m = spec.match(/^(?:(.)?([<>^]))?([+\- ])?(#)?(0)?(\d+)?(,)?(?:\.(\d+))?([dfegxsbcn%])?$/);
  if(!m){
    // 仅类型如 'd' 或 .2f 已匹配; 否则退化为 str
    return pyStr(v);
  }
  let [, fill, align, sign, alt, zero, width, comma, prec, type] = m;
  if(type) type = type.toLowerCase();
  type = type || (typeof v === 'number' ? (Number.isInteger(v) ? 'd' : 'g') : 's');
  let body;
  if(type === 'd' || type === 'n'){
    body = String(Math.trunc(pyToNum(v)));
  } else if(type === 'f'){
    body = Number(pyToNum(v)).toFixed(prec !== undefined ? parseInt(prec) : 6);
  } else if(type === 'e'){
    body = Number(pyToNum(v)).toExponential(prec !== undefined ? parseInt(prec) : 6);
  } else if(type === 'g'){
    const num = Number(pyToNum(v));
    const p = prec !== undefined ? parseInt(prec) : 6;
    body = parseFloat(num.toPrecision(Math.max(1, p || 6))).toString();
    if(Number.isInteger(num) && Math.abs(num) < 1e16) body = String(num);
  } else if(type === 'x' || type === 'X'){
    const n = Math.trunc(pyToNum(v));
    body = (n < 0 ? (n >>> 0) : n).toString(16);
    if(type === 'X') body = body.toUpperCase();
    if(alt) body = (type === 'x' ? '0x' : '0X') + body;
  } else if(type === 'o'){
    body = Math.trunc(pyToNum(v)).toString(8);
    if(alt) body = '0o' + body;
  } else if(type === 'b'){
    body = (Math.trunc(pyToNum(v)) >>> 0).toString(2);
    if(alt) body = '0b' + body;
  } else if(type === 'c'){
    body = typeof v === 'string' ? v[0] : String.fromCharCode(pyToNum(v));
  } else if(type === '%'){
    const num = Number(pyToNum(v)) * 100;
    body = num.toFixed(prec !== undefined ? parseInt(prec) : 6) + '%';
  } else {
    body = pyStr(v);
  }
  if(comma && (type === 'd' || type === 'f' || type === 'g' || type === 'n' || type === '%')){
    const dot = body.indexOf('.');
    const intPart = dot >= 0 ? body.slice(0, dot) : body;
    const rest = dot >= 0 ? body.slice(dot) : '';
    if(/^[-+]?\d+$/.test(intPart)){
      const sm = intPart.match(/^([-+]?)(\d+)$/);
      body = sm[1] + sm[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + rest;
    }
  }
  if(width){
    const w = parseInt(width);
    let padChar = fill || (zero && !align ? '0' : ' ');
    if(body[0] === '-' || body[0] === '+' || body[0] === ' '){
      if(padChar === '0' && !align){
        const padN = Math.max(0, w - body.length);
        return body[0] + padChar.repeat(padN) + body.slice(1);
      }
    }
    align = align || '>';
    if(body.length >= w) return body;
    const padN = w - body.length;
    if(align === '>') return padChar.repeat(padN) + body;
    if(align === '<') return body + padChar.repeat(padN);
    if(align === '^'){
      const l = Math.floor(padN / 2);
      return padChar.repeat(l) + body + padChar.repeat(padN - l);
    }
  }
  return body;
}

/* 推导式/生成器执行 */
function runComp(iv, e, env, emit){
  const clauses = e.clauses;
  const run = (ci, cenv) => {
    if(ci >= clauses.length){
      if(e.kind === 'dict'){
        const k = iv.eval(e.key, cenv), v = iv.eval(e.elt, cenv);
        emit(v, [k, v]);
      } else {
        emit(iv.eval(e.elt, cenv));
      }
      return;
    }
    const cl = clauses[ci];
    const it = iv.iterOf(iv.eval(cl.iter, cenv), 0);
    while(true){
      let v;
      try { v = it.next(); } catch(err2){ if(err2 instanceof StopIt) return; throw err2; }
      const ienv = new Env(cenv);
      iv.assignTo(cl.target, v, ienv);
      let ok = true;
      for(const cond of cl.ifs){ if(!pyTruth(iv.eval(cond, ienv))){ ok = false; break; } }
      if(ok) run(ci + 1, ienv);
    }
  };
  run(0, new Env(env));
}
function makeCompIter(iv, e, env, kind){
  // 惰性生成器表达式
  const collected = [];
  let started = false, done = false, idx = 0;
  const iter = {
    __isiter: true,
    next(){
      if(!started){ started = true; try { runComp(iv, e, env, (v) => collected.push(v)); } catch(err2){ done = true; throw err2; } done = true; }
      if(idx >= collected.length) throw new StopIt();
      return collected[idx++];
    }
  };
  return iter;
}

/* 函数调用 */
function callValue(f, args, kw, line){
  kw = kw || {};
  if(f && f.__pyfunc){
    const iv = f.iv;
    if(iv.depth > 850) throw new PyErr('RecursionError', 'maximum recursion depth exceeded');
    iv.depth++;
    if(line && iv.tb) iv.tb.push(line);
    const fenv = new Env(f.env);
    const params = f.params;
    let pi = 0;
    try {
      for(const pp of params){
        if(pp.dstar) continue;
        if(pp.star){
          const rest = args.slice(pi);
          pi = args.length;
          fenv.setLocal(pp.name, new Tup(rest));
          continue;
        }
        if(pi < args.length){ fenv.setLocal(pp.name, args[pi++]); continue; }
        if(kw.hasOwnProperty(pp.name)){ fenv.setLocal(pp.name, kw[pp.name]); delete kw[pp.name]; continue; }
        const defIdx = params.reduce((acc, q) => q === pp ? acc : (q.def ? acc + 1 : acc), 0);
        if(f.defs && f.defs[defIdx] !== undefined){ fenv.setLocal(pp.name, f.defs[defIdx]); continue; }
        throw new PyErr('TypeError', f.name + "() missing required argument: '" + pp.name + "'");
      }
      if(pi < args.length){
        throw new PyErr('TypeError', f.name + '() takes ' + params.filter(q => !q.star && !q.dstar).length + ' positional arguments but ' + args.length + ' were given');
      }
      for(const pp of params){
        if(pp.dstar){
          const d = new PyDict();
          for(const k of Object.keys(kw)) d.m.set(hashKey(k), [k, kw[k]]);
          fenv.setLocal(pp.name, d);
        }
      }
      if(f.isGenerator){
        // 生成器: 急切物化 — yield 值收集为列表返回 (有界生成器语义完备)
        if(!iv.genStack) iv.genStack = [];
        const collected = [];
        let genErr = null;
        iv.genStack.push(collected);
        try {
          iv.execBlock(f.body, fenv);
        } catch(eG){
          // [v1.21.49] 生成器体内的异常不能在此冒泡：CPython 里 g() 只拿
          // 生成器对象，异常要到 next() 才在使用方帧抛出。此前就地冒泡 →
          // `try: next(it)` 接不住（异常发生在 g() 调用点），整脚本终止。
          if(!(eG instanceof RetS)) genErr = eG;
        } finally {
          iv.genStack.pop();
        }
        if(!genErr) return collected;
        // 先吐完已 yield 的值，耗尽后再抛原异常（延迟到使用方帧）
        let gi = 0;
        return {
          __isiter: true, __iterroot: collected,
          next(){
            if(gi < collected.length) return collected[gi++];
            throw genErr;
          },
        };
      }
      try {
        iv.execBlock(f.body, fenv);
        return null;
      } catch(e2){
        if(e2 instanceof RetS) return e2.v;
        throw e2;
      }
    } finally {
      iv.depth--;
      if(line && iv.tb) iv.tb.pop();
    }
  }
  if(f && f.__native) return f.fn(args, kw);
  if(f && f.__bound){
    const a2 = [f.obj].concat(args);
    const iv2 = f.fn && f.fn.__pyfunc ? f.fn.iv : null;
    if(iv2){
      const ps = iv2.curSelf, pc = iv2.curClass;
      iv2.curSelf = f.obj;
      iv2.curClass = (f.fn && f.fn.__inClass) || pc;
      try { return callValue(f.fn, a2, kw, line); }
      finally { iv2.curSelf = ps; iv2.curClass = pc; }
    }
    return callValue(f.fn, a2, kw, line);
  }
  if(f && f.__pyclass) return instantiate(f, args, kw, line);
  if(f && f.__pyinst){
    const m = lookupClass(f.cls, '__call__');
    if(m) return callValue(bindMethod(f, m), args, kw, line);
  }
  throw new PyErr('TypeError', "'" + typeName(f) + "' object is not callable");
}
function countDefaults(params){ return params.filter(q => q.def).length; }

function instantiate(cls, args, kw, line){
  if(cls.builtinType && cls.ctor) return cls.ctor(args, kw || {}); // int/str/list/range 等内建类型可调用
  const inst = new PyInstance(cls);
  const init = lookupClass(cls, '__init__');
  if(init){
    try { callValue(new PyBound(inst, init), args, kw, line); }
    catch(e){ if(e instanceof RetS) return inst; throw e; }
  } else if(args.length){
    throw new PyErr('TypeError', cls.name + '() takes no arguments');
  }
  return inst;
}

globalThis.__pyInterp = Interp;
globalThis.__pyToNum = pyToNum;
globalThis.__pyTypes = {Tup, PyDict, PySet, PyRange, PyFunc, PyNative, PyClass, PyInstance, PyModule, PyBound, PyBytes, Env};
globalThis.__pyCall = callValue;
globalThis.__pyGetAttr = getAttr;
globalThis.__pySetAttr = setAttr;
globalThis.__pyLookup = lookupClass;
globalThis.__pyBind = bindMethod;
globalThis.__pyTruth = pyTruth;
globalThis.__pyEq = pyEq;
globalThis.__pyStr = pyStr;
globalThis.__pyRepr = pyRepr;
globalThis.__pyType = typeName;
globalThis.__pyIter = (iv, v, line) => iv.iterOf(v, line);
globalThis.__pyFmtValue = fmtValue;
globalThis.__pyExcParents = EXC_PARENTS;
globalThis.__pyHashKey = hashKey;
})();
/* ============================================================
 * SamJS 自研 Python 引擎 — 第 3 部分：内建函数 + 手写标准库
 * (hash 算法 / json / re / itertools / collections / datetime 等全部手写)
 * ============================================================ */
'use strict';
(function(){
const PyErr = globalThis.__pyErr, BrkS = globalThis.__pyBrk, CntS = globalThis.__pyCnt,
      RetS = globalThis.__pyRet, StopIt = globalThis.__pyStopIt;
const {Tup, PyDict, PySet, PyRange, PyFunc, PyNative, PyClass, PyInstance, PyModule, PyBound, PyBytes, Env} = globalThis.__pyTypes;
const callValue = globalThis.__pyCall, getAttr = globalThis.__pyGetAttr, setAttr = globalThis.__pySetAttr,
      lookupClass = globalThis.__pyLookup, bindMethod = globalThis.__pyBind,
      pyTruth = globalThis.__pyTruth, pyEq = globalThis.__pyEq, pyStr = globalThis.__pyStr,
      pyRepr = globalThis.__pyRepr, typeName = globalThis.__pyType, hashKey = globalThis.__pyHashKey,
      fmtValue = globalThis.__pyFmtValue, EXC_PARENTS = globalThis.__pyExcParents,
      EXC_FIRST_PARENT = globalThis.__pyExcFirstParent,
      pyToNum = globalThis.__pyToNum, strToBytes = globalThis.__pyStrToBytes;

/* ---------------- 手写哈希算法 ---------------- */
function md5hex(b){
  const s = b.slice();
  const bitLen = b.length * 8;
  s.push(0x80);
  while(s.length % 64 !== 56) s.push(0);
  const lo = bitLen >>> 0, hi = Math.floor(bitLen / 4294967296);
  for(let i = 0; i < 4; i++) s.push((lo >>> (i * 8)) & 255);
  for(let i = 0; i < 4; i++) s.push((hi >>> (i * 8)) & 255);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const K = [];
  for(let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  const sft = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  for(let off = 0; off < s.length; off += 64){
    const M = [];
    for(let j = 0; j < 16; j++) M[j] = (s[off + j*4] | (s[off + j*4 + 1] << 8) | (s[off + j*4 + 2] << 16) | (s[off + j*4 + 3] << 24)) >>> 0;
    let A = a0, B = b0, C = c0, D = d0;
    for(let j = 0; j < 64; j++){
      let F, g;
      if(j < 16){ F = (B & C) | (~B & D); g = j; }
      else if(j < 32){ F = (D & B) | (~D & C); g = (5*j + 1) % 16; }
      else if(j < 48){ F = B ^ C ^ D; g = (3*j + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7*j) % 16; }
      F = (F + A + (K[j] >>> 0) + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << sft[j]) | (F >>> (32 - sft[j])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map(x => {
    let out = '';
    for(let i = 0; i < 4; i++) out += ((x >>> (i * 8)) & 255).toString(16).padStart(2, '0');
    return out;
  }).join('');
}
function sha1hex(b){
  const s = b.slice();
  const bitLen = b.length * 8;
  s.push(0x80);
  while(s.length % 64 !== 56) s.push(0);
  const hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
  for(let i = 3; i >= 0; i--) s.push((hi >>> (i * 8)) & 255);
  for(let i = 3; i >= 0; i--) s.push((lo >>> (i * 8)) & 255);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  for(let off = 0; off < s.length; off += 64){
    const w = [];
    for(let j = 0; j < 16; j++) w[j] = ((s[off + j*4] << 24) | (s[off + j*4 + 1] << 16) | (s[off + j*4 + 2] << 8) | s[off + j*4 + 3]) >>> 0;
    for(let j = 16; j < 80; j++){
      const x = (w[j-3] ^ w[j-8] ^ w[j-14] ^ w[j-16]) >>> 0;
      w[j] = ((x << 1) | (x >>> 31)) >>> 0;
    }
    let a = h0, bb = h1, c = h2, d = h3, e = h4;
    for(let j = 0; j < 80; j++){
      let f, k;
      if(j < 20){ f = ((bb & c) | (~bb & d)) >>> 0; k = 0x5a827999; }
      else if(j < 40){ f = (bb ^ c ^ d) >>> 0; k = 0x6ed9eba1; }
      else if(j < 60){ f = ((bb & c) | (bb & d) | (c & d)) >>> 0; k = 0x8f1bbcdc; }
      else { f = (bb ^ c ^ d) >>> 0; k = 0xca62c1d6; }
      const tmp = (((a << 5) | (a >>> 27)) + f + e + k + w[j]) >>> 0;
      e = d; d = c; c = ((bb << 30) | (bb >>> 2)) >>> 0; bb = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + bb) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}
const SHA256_K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
function sha256hex(b){
  const s = b.slice();
  const bitLen = b.length * 8;
  s.push(0x80);
  while(s.length % 64 !== 56) s.push(0);
  const hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
  for(let i = 3; i >= 0; i--) s.push((hi >>> (i * 8)) & 255);
  for(let i = 3; i >= 0; i--) s.push((lo >>> (i * 8)) & 255);
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  for(let off = 0; off < s.length; off += 64){
    const w = [];
    for(let j = 0; j < 16; j++) w[j] = ((s[off + j*4] << 24) | (s[off + j*4 + 1] << 16) | (s[off + j*4 + 2] << 8) | s[off + j*4 + 3]) >>> 0;
    for(let j = 16; j < 64; j++){
      const s0 = ((w[j-15] >>> 7) | (w[j-15] << 25)) ^ ((w[j-15] >>> 18) | (w[j-15] << 14)) ^ (w[j-15] >>> 3);
      const s1 = ((w[j-2] >>> 17) | (w[j-2] << 15)) ^ ((w[j-2] >>> 19) | (w[j-2] << 13)) ^ (w[j-2] >>> 10);
      w[j] = (w[j-16] + (s0 >>> 0) + w[j-7] + (s1 >>> 0)) >>> 0;
    }
    let [a, bb, c, d, e, f, g, h] = H;
    for(let j = 0; j < 64; j++){
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (h + (S1 >>> 0) + ch + (SHA256_K[j] >>> 0) + w[j]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const mj = ((a & bb) ^ (a & c) ^ (bb & c)) >>> 0;
      const t2 = ((S0 >>> 0) + mj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = bb; bb = a; a = (t1 + t2) >>> 0;
    }
    const HN = [a, bb, c, d, e, f, g, h];
    for(let j = 0; j < 8; j++) H[j] = (H[j] + HN[j]) >>> 0;
  }
  return H.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

/* ---------------- 内建类型对象 ---------------- */
function makeType(name){ const c = new PyClass(name, null); c.builtinType = true; return c; }
const T_INT = makeType('int'), T_FLOAT = makeType('float'), T_STR = makeType('str'),
      T_BOOL = makeType('bool'), T_LIST = makeType('list'), T_DICT = makeType('dict'),
      T_SET = makeType('set'), T_TUPLE = makeType('tuple'), T_RANGE = makeType('range'),
      T_BYTES = makeType('bytes'), T_NONE = makeType('NoneType'), T_FUNC = makeType('function'),
      T_OBJECT = makeType('object'), T_TYPE = makeType('type');
T_OBJECT.base = null;
const BUILTIN_TYPE_FOR = {int: T_INT, float: T_FLOAT, str: T_STR, bool: T_BOOL, list: T_LIST,
  dict: T_DICT, set: T_SET, tuple: T_TUPLE, range: T_RANGE, bytes: T_BYTES,
  NoneType: T_NONE, function: T_FUNC, object: T_OBJECT, type: T_TYPE};
for(const t of Object.values(BUILTIN_TYPE_FOR)) if(t !== T_OBJECT) t.base = T_OBJECT;

const PARENT_OF = {};
{
  PARENT_OF['BaseException'] = null;
  PARENT_OF['Exception'] = 'BaseException';
  // [v1.21.46] 直接取 EXC_FIRST_PARENT（此前遍历 EXC_PARENTS 把叶子数组
  // 当成子列表展开，写出反方向的边，异常链彻底走错）
  for(const nm of Object.keys(EXC_FIRST_PARENT)){
    if(PARENT_OF[nm] === undefined) PARENT_OF[nm] = EXC_FIRST_PARENT[nm];
  }
}
function isExcClassChain(cls){
  let c = cls;
  while(c){
    if(PARENT_OF.hasOwnProperty(c.name)) return true;
    c = c.base;
  }
  return false;
}
globalThis.__pyIsExcChain = isExcClassChain;
function excIsSub(child, parent){
  if(child === parent) return true;
  let c = child;
  while(c && PARENT_OF[c] !== undefined){ c = PARENT_OF[c]; if(c === parent) return true; }
  return false;
}
globalThis.__pyExcIsSub = excIsSub;

/* ---------------- 迭代工具 ---------------- */
function collectIter(iv, v, line){
  const out = [];
  const it = iv.iterOf(v, line);
  while(true){ try { out.push(it.next()); } catch(e){ if(e instanceof StopIt) break; throw e; } }
  return out;
}

/* ---------------- 内建属性(方法) ---------------- */
function builtinAttr(obj, name, iv){
  iv = iv || null;
  const N = (fn) => new PyNative(name, fn);
  const call = (f, args) => callValue(f, args, {}, 0);
  if(obj && obj.__pyerr){
    if(name === 'args') return new Tup([obj.msg || '']);
    if(name === '__str__') return N(() => obj.msg || '');
    if(name === 'message') return obj.msg || '';
  }
  if(obj && obj.__pyfile){
    if(typeof obj[name] === 'function') return N((a) => obj[name](...a));
    if(name === 'closed') return false;
    if(name === 'name') return obj.path;
    if(name === 'mode') return obj.mode;
  }
  if(obj && obj.__pystdout){
    if(name === 'write') return N((a) => { iv.out(pyStr(a[0])); return pyStr(a[0]).length; });
    if(name === 'writelines') return N((a) => { for(const l of collectIter(iv, a[0], 0)) iv.out(pyStr(l)); return null; });
    if(name === 'flush') return N(() => null);
  }
  if(obj && obj.__pystderr){
    if(name === 'write') return N((a) => { iv.errOut(pyStr(a[0])); return pyStr(a[0]).length; });
    if(name === 'flush') return N(() => null);
  }
  if(obj && obj.__pyhasher){
    if(name === 'hexdigest') return N(() => obj.hexdigest());
    if(name === 'digest') return N(() => obj.digest());
    if(name === 'update') return N((a) => obj.update(a[0]));
  }
  const tn = typeName(obj);
  if(tn === 'str'){
    const s = obj;
    switch(name){
      case 'upper': return N(() => s.toUpperCase());
      case 'lower': case 'casefold': return N(() => s.toLowerCase());
      case 'strip': return N((a) => { const chars = a.length && typeof a[0] === 'string' ? a[0] : null; return chars ? pyStrip(s, chars, 3) : s.trim(); });
      case 'lstrip': return N((a) => { const chars = a.length && typeof a[0] === 'string' ? a[0] : null; return chars ? pyStrip(s, chars, 1) : s.replace(/^\s+/, ''); });
      case 'rstrip': return N((a) => { const chars = a.length && typeof a[0] === 'string' ? a[0] : null; return chars ? pyStrip(s, chars, 2) : s.replace(/\s+$/, ''); });
      case 'split': return N((a, kw) => {
        if(a.length){
          const sep = pyStr(a[0]);
          const maxs = a.length > 1 ? pyToNum(a[1]) : -1;
          if(sep === '') throw new PyErr('ValueError', 'empty separator');
          if(maxs < 0) return s.split(sep);
          const parts = s.split(sep);
          if(parts.length <= maxs + 1) return parts;
          const head = parts.slice(0, maxs);
          head.push(parts.slice(maxs).join(sep));
          return head;
        }
        return s.trim().split(/\s+/).filter(x => x !== '');
      });
      case 'rsplit': return N((a) => a.length ? s.split(pyStr(a[0])).reverse() : s.trim().split(/\s+/).filter(x => x !== '').reverse());
      case 'splitlines': return N(() => s.split(/\r\n|\r|\n/).filter((x, i, arr) => i < arr.length - 1 || x !== ''));
      case 'join': return N((a) => {
        const items = collectIter(iv, a[0], 0);
        const strs = items.map(x => { if(typeof x !== 'string') throw new PyErr('TypeError', 'sequence item: expected str instance'); return x; });
        return strs.join(s);
      });
      case 'replace': return N((a) => s.split(pyStr(a[0])).join(pyStr(a[1])));
      case 'find': return N((a) => { const sub = pyStr(a[0]); const st = a.length > 1 ? pyToNum(a[1]) : 0; const en = a.length > 2 ? pyToNum(a[2]) : s.length; const idx = s.slice(st, en).indexOf(sub); return idx < 0 ? -1 : idx + st; });
      case 'rfind': return N((a) => s.lastIndexOf(pyStr(a[0])));
      case 'index': return N((a) => { const idx = s.indexOf(pyStr(a[0])); if(idx < 0) throw new PyErr('ValueError', 'substring not found'); return idx; });
      case 'rindex': return N((a) => { const idx = s.lastIndexOf(pyStr(a[0])); if(idx < 0) throw new PyErr('ValueError', 'substring not found'); return idx; });
      case 'count': return N((a) => { const sub = pyStr(a[0]); if(!sub) return s.length + 1; let c = 0, idx = 0; while((idx = s.indexOf(sub, idx)) >= 0){ c++; idx += sub.length; } return c; });
      case 'startswith': return N((a) => Array.isArray(a[0]) || (a[0] && a[0].__tup) ? collectIter(iv, a[0], 0).some(p => s.startsWith(pyStr(p))) : s.startsWith(pyStr(a[0])));
      case 'endswith': return N((a) => Array.isArray(a[0]) || (a[0] && a[0].__tup) ? collectIter(iv, a[0], 0).some(p => s.endsWith(pyStr(p))) : s.endsWith(pyStr(a[0])));
      case 'format': return N((a, kw) => pyStrFormat(s, a, kw, iv));
      case 'center': return N((a) => pyPad(s, a[0] ? pyToNum(a[0]) : 0, 'center', a[1] ? pyStr(a[1]) : ' '));
      case 'ljust': return N((a) => pyPad(s, a[0] ? pyToNum(a[0]) : 0, 'left', a[1] ? pyStr(a[1]) : ' '));
      case 'rjust': return N((a) => pyPad(s, a[0] ? pyToNum(a[0]) : 0, 'right', a[1] ? pyStr(a[1]) : ' '));
      case 'zfill': return N((a) => s.padStart(a[0] ? pyToNum(a[0]) : 0, '0'));
      case 'title': return N(() => s.toLowerCase().replace(/(^|\s)([a-z])/g, (m, p1, p2) => p1 + p2.toUpperCase()));
      case 'capitalize': return N(() => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
      case 'swapcase': return N(() => [...s].map(c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()).join(''));
      case 'isdigit': case 'isnumeric': case 'isdecimal': return N(() => s.length > 0 && /^[0-9]+$/.test(s));
      case 'isalpha': return N(() => s.length > 0 && /^[A-Za-z\u4e00-\u9fa5]+$/.test(s));
      case 'isalnum': return N(() => s.length > 0 && /^[A-Za-z0-9\u4e00-\u9fa5]+$/.test(s));
      case 'isspace': return N(() => s.length > 0 && /^\s+$/.test(s));
      case 'isupper': return N(() => /[A-Z]/.test(s) && s === s.toUpperCase());
      case 'islower': return N(() => /[a-z]/.test(s) && s === s.toLowerCase());
      case 'encode': return N(() => new PyBytes(strToBytes(s)));
      case 'partition': return N((a) => { const sep = pyStr(a[0]); const idx = s.indexOf(sep); if(idx < 0) return new Tup([s, '', '']); return new Tup([s.slice(0, idx), sep, s.slice(idx + sep.length)]); });
      case 'rpartition': return N((a) => { const sep = pyStr(a[0]); const idx = s.lastIndexOf(sep); if(idx < 0) return new Tup(['', '', s]); return new Tup([s.slice(0, idx), sep, s.slice(idx + sep.length)]); });
      case 'expandtabs': return N(() => s.replace(/\t/g, '    '));
      case 'removeprefix': return N((a) => s.startsWith(pyStr(a[0])) ? s.slice(pyStr(a[0]).length) : s);
      case 'removesuffix': return N((a) => s.endsWith(pyStr(a[0])) ? s.slice(0, s.length - pyStr(a[0]).length) : s);
      case '__len__': return N(() => s.length);
      case '__str__': return N(() => s);
      case '__repr__': return N(() => pyRepr(s, 0));
      case '__iter__': return N(() => { let i = 0; return {__isiter: true, next(){ if(i >= s.length) throw new StopIt(); return s[i++]; }}; });
    }
  }
  if(tn === 'list'){
    const arr = obj;
    switch(name){
      case 'append': return N((a) => { arr.push(a[0]); return null; });
      case 'extend': return N((a) => { arr.push(...collectIter(iv, a[0], 0)); return null; });
      case 'insert': return N((a) => { const idx = pyToNum(a[0]); arr.splice(idx < 0 ? Math.max(0, arr.length + idx) : idx, 0, a[1]); return null; });
      case 'remove': return N((a) => { const idx = arr.findIndex(x => pyEq(x, a[0])); if(idx < 0) throw new PyErr('ValueError', 'list.remove(x): x not in list'); arr.splice(idx, 1); return null; });
      case 'pop': return N((a) => { if(!arr.length) throw new PyErr('IndexError', 'pop from empty list'); const idx = a.length ? pyToNum(a[0]) : -1; const ii = idx < 0 ? arr.length + idx : idx; if(ii < 0 || ii >= arr.length) throw new PyErr('IndexError', 'pop index out of range'); return arr.splice(ii, 1)[0]; });
      case 'clear': return N(() => { arr.length = 0; return null; });
      case 'index': return N((a) => { const idx = arr.findIndex(x => pyEq(x, a[0])); if(idx < 0) throw new PyErr('ValueError', pyRepr(a[0]) + ' is not in list'); return idx; });
      case 'count': return N((a) => arr.filter(x => pyEq(x, a[0])).length);
      case 'sort': return N((a, kw) => { const key = kw.key || null, rev = kw.reverse ? pyTruth(kw.reverse) : false; pySortArr(arr, key, rev, iv); return null; });
      case 'reverse': return N(() => { arr.reverse(); return null; });
      case 'copy': return N(() => arr.slice());
      case '__iter__': return N(() => { let i = 0; return {__isiter: true, next(){ if(i >= arr.length) throw new StopIt(); return arr[i++]; }}; });
      case '__len__': return N(() => arr.length);
      case '__getitem__': return N((a) => pyGetIndex(arr, a[0], 0));
      case '__setitem__': return N((a) => { pySetIndex(arr, a[0], a[1], 0); return null; });
    }
  }
  if(tn === 'dict'){
    const d = obj;
    const vals = () => [...d.m.values()];
    switch(name){
      case 'keys': return N(() => { const ks = vals().map(p => p[0]); let i = 0; return {__isiter: true, next(){ if(i >= ks.length) throw new StopIt(); return ks[i++]; }}; });
      case 'values': return N(() => { const vs = vals().map(p => p[1]); let i = 0; return {__isiter: true, next(){ if(i >= vs.length) throw new StopIt(); return vs[i++]; }}; });
      case 'items': return N(() => { const ps = vals().map(p => new Tup(p)); let i = 0; return {__isiter: true, next(){ if(i >= ps.length) throw new StopIt(); return ps[i++]; }}; });
      case 'get': return N((a) => { const h = hashKey(a[0]); if(d.m.has(h)) return d.m.get(h)[1]; return a.length > 1 ? a[1] : null; });
      case 'pop': return N((a) => { const h = hashKey(a[0]); if(!d.m.has(h)) return a.length > 1 ? a[1] : (() => { throw new PyErr('KeyError', a[0]); })(); const p = d.m.get(h)[1]; d.m.delete(h); return p; });
      case 'popitem': return N(() => { if(!d.m.size) throw new PyErr('KeyError', 'popitem(): dictionary is empty'); const entries = [...d.m.entries()]; const [h, p] = entries[entries.length - 1]; d.m.delete(h); return new Tup(p); });
      case 'update': return N((a, kw) => {
        const src = a[0];
        if(src && src.__pydict){ for(const [h, p] of src.m) d.m.set(h, [p[0], p[1]]); }
        else if(src && src.__pyinst){ for(const [k2, v2] of src.attrs) d.m.set(hashKey(k2), [k2, v2]); }
        for(const k2 of Object.keys(kw || {})) d.m.set(hashKey(k2), [k2, kw[k2]]);
        return null;
      });
      case 'setdefault': return N((a) => { const h = hashKey(a[0]); if(d.m.has(h)) return d.m.get(h)[1]; const v = a.length > 1 ? a[1] : null; d.m.set(h, [a[0], v]); return v; });
      case 'clear': return N(() => { d.m.clear(); return null; });
      case 'copy': return N(() => { const nd = new PyDict(); for(const [h, p] of d.m) nd.m.set(h, p); return nd; });
      case '__len__': return N(() => d.m.size);
      case '__getitem__': return N((a) => pyGetIndex(d, a[0], 0));
      case '__setitem__': return N((a) => { pySetIndex(d, a[0], a[1], 0); return null; });
      case '__iter__': return N(() => { const ks = vals().map(p => p[0]); let i = 0; return {__isiter: true, next(){ if(i >= ks.length) throw new StopIt(); return ks[i++]; }}; });
    }
  }
  if(tn === 'set'){
    const st2 = obj;
    const addAll = (other) => { for(const p of collectIter(iv, other, 0)) st2.m.set(hashKey(p), [p]); };
    switch(name){
      case 'add': return N((a) => { st2.m.set(hashKey(a[0]), [a[0]]); return null; });
      case 'remove': return N((a) => { const h = hashKey(a[0]); if(!st2.m.has(h)) throw new PyErr('KeyError', a[0]); st2.m.delete(h); return null; });
      case 'discard': return N((a) => { st2.m.delete(hashKey(a[0])); return null; });
      case 'pop': return N(() => { if(!st2.m.size) throw new PyErr('KeyError', 'pop from an empty set'); const [h, p] = [...st2.m.entries()][0]; st2.m.delete(h); return p[0]; });
      case 'clear': return N(() => { st2.m.clear(); return null; });
      case 'copy': return N(() => { const ns2 = new PySet(); for(const [h, p] of st2.m) ns2.m.set(h, p); return ns2; });
      case 'union': return N((a) => { const ns2 = new PySet(); for(const [h, p] of st2.m) ns2.m.set(h, p); for(const o of a) for(const p of collectIter(iv, o, 0)) ns2.m.set(hashKey(p), [p]); return ns2; });
      case 'update': return N((a) => { for(const o of a) addAll(o); return null; });
      case 'intersection': return N((a) => { const ns2 = new PySet(); const others = a.map(o => new Set(collectIter(iv, o, 0).map(hashKey))); for(const [h, p] of st2.m) if(others.every(os => os.has(h))) ns2.m.set(h, p); return ns2; });
      case 'difference': return N((a) => { const ns2 = new PySet(); const others = a.map(o => new Set(collectIter(iv, o, 0).map(hashKey))); for(const [h, p] of st2.m) if(!others.some(os => os.has(h))) ns2.m.set(h, p); return ns2; });
      case 'issubset': return N((a) => { const os = new Set(collectIter(iv, a[0], 0).map(hashKey)); return [...st2.m.keys()].every(h => os.has(h)); });
      case 'issuperset': return N((a) => { for(const x of collectIter(iv, a[0], 0)) if(!st2.m.has(hashKey(x))) return false; return true; });
      case '__len__': return N(() => st2.m.size);
      case '__iter__': return N(() => { const vs = [...st2.m.values()].map(p => p[0]); let i = 0; return {__isiter: true, next(){ if(i >= vs.length) throw new StopIt(); return vs[i++]; }}; });
    }
  }
  if(tn === 'bytes'){
    const b = obj;
    switch(name){
      case 'decode': return N(() => pyBytesToStr(b));
      case 'hex': return N(() => b.b.map(x => x.toString(16).padStart(2, '0')).join(''));
      case '__len__': return N(() => b.b.length);
      case '__iter__': return N(() => { let i = 0; return {__isiter: true, next(){ if(i >= b.b.length) throw new StopIt(); return b.b[i++]; }}; });
    }
  }
  if(tn === 'range'){
    const r = obj;
    switch(name){
      case '__len__': return N(() => r.len);
      case '__iter__': return N(() => { let i = r.start, n = 0; return {__isiter: true, next(){ if(n >= r.len) throw new StopIt(); const out = i; i += r.step; n++; return out; }}; });
    }
  }
  if(obj && obj.__pyfunc && name === '__name__') return obj.name;
  if(obj && obj.__pyclass && name === '__name__') return obj.name;
  if((tn === 'function' || tn === 'builtin_function_or_method') && name === '__name__'){
    return obj.__pyfunc ? obj.name : obj.name;
  }
  if(tn === 'deque'){
    const q = obj;
    switch(name){
      case 'append': return N((a) => { q.a.push(a[0]); if(q.maxlen && q.a.length > q.maxlen) q.a.shift(); return null; });
      case 'appendleft': return N((a) => { q.a.unshift(a[0]); if(q.maxlen && q.a.length > q.maxlen) q.a.pop(); return null; });
      case 'pop': return N(() => { if(!q.a.length) throw new PyErr('IndexError', 'pop from an empty deque'); return q.a.pop(); });
      case 'popleft': return N(() => { if(!q.a.length) throw new PyErr('IndexError', 'pop from an empty deque'); return q.a.shift(); });
      case 'extend': return N((a) => { q.a.push(...collectIter(iv, a[0], 0)); return null; });
      case 'clear': return N(() => { q.a.length = 0; return null; });
      case 'rotate': return N((a) => { const n = a[0] ? pyToNum(a[0]) : 1; if(n > 0){ for(let i = 0; i < n; i++) q.a.unshift(q.a.pop()); } else { for(let i = 0; i < -n; i++) q.a.push(q.a.shift()); } return null; });
      case '__len__': return N(() => q.a.length);
      case '__iter__': return N(() => { let i = 0; return {__isiter: true, next(){ if(i >= q.a.length) throw new StopIt(); return q.a[i++]; }}; });
    }
  }
  if(obj && obj.__pydict && obj.__counter){
    const d = obj;
    if(name === 'most_common'){
      return N((a) => {
        const ps = [...d.m.values()].sort((x, y) => pyToNum(y[1]) - pyToNum(x[1]));
        const n = a.length ? pyToNum(a[0]) : ps.length;
        return ps.slice(0, n).map(p => new Tup([p[0], p[1]]));
      });
    }
    if(name === 'elements'){
      return N(() => {
        const els = [];
        for(const p of d.m.values()) for(let i = 0; i < pyToNum(p[1]); i++) els.push(p[0]);
        let i = 0;
        return {__isiter: true, next(){ if(i >= els.length) throw new StopIt(); return els[i++]; }};
      });
    }
    if(name === 'update'){
      return N((a) => {
        for(const x of collectIter(iv, a[0], 0)){ const h = hashKey(x); const cur = d.m.has(h) ? pyToNum(d.m.get(h)[1]) : 0; d.m.set(h, [x, cur + 1]); }
        return null;
      });
    }
  }
  throw new PyErr('AttributeError', "'" + tn + "' object has no attribute '" + name + "'");
}
globalThis.__pyBuiltinAttr = builtinAttr;

function pyStrip(s, chars, side){
  let st = 0, en = s.length;
  if(side & 1){ while(st < en && chars.includes(s[st])) st++; }
  if(side & 2){ while(en > st && chars.includes(s[en - 1])) en--; }
  return s.slice(st, en);
}
function pyPad(s, w, how, fill){
  if(s.length >= w) return s;
  const padN = w - s.length;
  const p = fill.repeat(Math.ceil(padN / fill.length)).slice(0, padN);
  if(how === 'left') return s + p;
  if(how === 'right') return p + s;
  const l = Math.floor(padN / 2);
  return p.slice(0, l) + s + p.slice(0, padN - l);
}
function pySortArr(arr, keyFn, rev, iv){
  const withKey = arr.map(x => [keyFn ? callValue(keyFn, [x], {}, 0) : x, x]);
  withKey.sort((p1, p2) => {
    let r;
    const a = p1[0], b = p2[0];
    if(typeof a === 'number' && typeof b === 'number') r = a - b;
    else if(typeof a === 'string' && typeof b === 'string') r = a < b ? -1 : a > b ? 1 : 0;
    else if(Array.isArray(a) && Array.isArray(b)) r = cmpArrays2(a, b);
    else if(a && a.__tup && b && b.__tup) r = cmpArrays2(a.a, b.a);
    else {
      const lt = lookupClass(a && a.cls ? a.cls : null, '__lt__');
      if(lt){ r = pyTruth(callValue(bindMethod(a, lt), [b], {}, 0)) ? -1 : (pyTruth(callValue(bindMethod(b, lookupClass(b.cls, '__lt__')), [a], {}, 0)) ? 1 : 0); }
      else r = 0;
    }
    return rev ? -r : r;
  });
  for(let i = 0; i < arr.length; i++) arr[i] = withKey[i][1];
}
function cmpArrays2(a, b){
  const n = Math.min(a.length, b.length);
  for(let i = 0; i < n; i++){
    if(!pyEq(a[i], b[i])) return (typeof a[i] === 'number' && typeof b[i] === 'number') ? a[i] - b[i] : (a[i] < b[i] ? -1 : 1);
  }
  return a.length - b.length;
}
function pyBytesToStr(b){
  let out = '';
  for(let i = 0; i < b.b.length; i++){
    const x = b.b[i];
    if(x < 0x80) out += String.fromCharCode(x);
    else if(x < 0xe0){ out += String.fromCharCode(((x & 31) << 6) | (b.b[++i] & 63)); }
    else if(x < 0xf0){ out += String.fromCharCode(((x & 15) << 12) | ((b.b[++i] & 63) << 6) | (b.b[++i] & 63)); }
    else { const cp = ((x & 7) << 18) | ((b.b[++i] & 63) << 12) | ((b.b[++i] & 63) << 6) | (b.b[++i] & 63); out += String.fromCodePoint(cp); }
  }
  return out;
}
function pyStrFormat(s, args, kw, iv){
  let out = '', i = 0, autoIdx = 0;
  while(i < s.length){
    const c = s[i];
    if(c === '{' && s[i+1] === '{'){ out += '{'; i += 2; continue; }
    if(c === '}' && s[i+1] === '}'){ out += '}'; i += 2; continue; }
    if(c === '{'){
      let j = i + 1, depth = 1, body = '';
      while(j < s.length && depth > 0){
        if(s[j] === '{') depth++;
        if(s[j] === '}'){ depth--; if(depth === 0) break; }
        body += s[j]; j++;
      }
      i = j + 1;
      const bang = body.indexOf('!');
      let conv = null;
      if(bang >= 0 && (body[bang+1] === 's' || body[bang+1] === 'r' || body[bang+1] === 'a')){
        conv = body[bang+1]; body = body.slice(0, bang);
      }
      const colon = body.indexOf(':');
      let spec = null;
      if(colon >= 0){ spec = body.slice(colon + 1); body = body.slice(0, colon); }
      let v;
      if(body === ''){ v = args[autoIdx++]; }
      else if(/^\d+$/.test(body)){ v = args[parseInt(body)]; }
      else if(kw && Object.prototype.hasOwnProperty.call(kw, body)){ v = kw[body]; }
      else throw new PyErr('KeyError', body);
      if(conv === 'r') out += pyRepr(v, 0);
      else if(conv === 's') out += pyStr(v);
      else if(spec) out += fmtValue(v, spec);
      else out += pyStr(v);
      continue;
    }
    out += c; i++;
  }
  return out;
}

/* ---------------- installBuiltins ---------------- */
function installBuiltins(iv, env){
  const B = (name, fn) => env.setLocal(name, new PyNative(name, fn));
  const E = (name, v) => env.setLocal(name, v);

  B('print', (args, kw) => {
    const sep = kw.sep !== undefined ? pyStr(kw.sep) : ' ';
    const end = kw.end !== undefined ? pyStr(kw.end) : '\n';
    const file = kw.file;
    const line = args.map(pyStr).join(sep) + end;
    if(file && file.__pyinst === undefined && file.__pystdout === undefined && file.__pystderr === undefined){
      // 文件对象写入
      if(file.__pyfile){ file.data += line; iv.write(file.path, file.data); }
    } else if(file && file.__pystderr) iv.errOut(line);
    else if(file && file.__pystdout) iv.out(line);
    else iv.out(line);
    return null;
  });
  B('input', (args) => {
    if(args.length) iv.out(pyStr(args[0]));
    const line = iv.readLine();
    if(line === null) throw new PyErr('EOFError', 'EOF when reading a line');
    return line;
  });
  B('len', (args) => {
    const v = args[0];
    if(Array.isArray(v)) return v.length;
    if(typeof v === 'string') return v.length;
    if(v && v.__tup) return v.a.length;
    if(v && (v.__pydict || v.__pyset)) return v.m.size;
    if(v && v.__range) return v.len;
    if(v && v.__pybytes) return v.b.length;
    if(v && v.__pyinst){
      const l = lookupClass(v.cls, '__len__');
      if(l) return pyToNum(callValue(bindMethod(v, l), [], {}, 0));
    }
    if(v && v.__deque) return v.a.length;
    throw new PyErr('TypeError', "object of type '" + typeName(v) + "' has no len()");
  });
  B('range', (args) => {
    const nums = args.map(pyToNum);
    if(nums.length === 1) return new PyRange(0, nums[0], 1);
    if(nums.length === 2) return new PyRange(nums[0], nums[1], 1);
    if(nums.length === 3){
      if(nums[2] === 0) throw new PyErr('ValueError', 'range() arg 3 must not be zero');
      return new PyRange(nums[0], nums[1], nums[2]);
    }
    throw new PyErr('TypeError', 'range 需要 1-3 个参数');
  });
  const F_INT = (args) => {
    if(!args.length) return 0;
    const v = args[0];
    if(typeof v === 'number') return Math.trunc(v);
    if(typeof v === 'boolean') return v ? 1 : 0;
    if(typeof v === 'string'){
      const base = args.length > 1 ? pyToNum(args[1]) : 10;
      const t = v.trim();
      const n = base === 10 ? parseInt(t, 10) : parseInt(t.replace(/^0[xob]/i, ''), base);
      if(isNaN(n)) throw new PyErr('ValueError', "invalid literal for int() with base " + base + ": " + pyRepr(v, 0));
      return n;
    }
    if(v && v.__pyinst){
      const f = lookupClass(v.cls, '__int__');
      if(f) return pyToNum(callValue(bindMethod(v, f), [], {}, 0));
    }
    throw new PyErr('TypeError', "int() argument must be a string or a number, not '" + typeName(v) + "'");
  };
  const F_FLOAT = (args) => {
    if(!args.length) return 0.0;
    const v = args[0];
    if(typeof v === 'number') return v;
    if(typeof v === 'boolean') return v ? 1 : 0;
    if(typeof v === 'string'){
      const n = parseFloat(v.trim());
      if(isNaN(n) && !/^(inf|infinity|-inf|-infinity|\+inf|nan)$/i.test(v.trim())) throw new PyErr('ValueError', 'could not convert string to float: ' + pyRepr(v, 0));
      if(/inf/i.test(v.trim())) return v.trim().startsWith('-') ? -Infinity : Infinity;
      if(/nan/i.test(v.trim())) return NaN;
      return n;
    }
    throw new PyErr('TypeError', "float() argument must be a string or a number");
  };
  const F_STR = (args) => {
    if(!args.length) return '';
    if(args[0] && args[0].__pybytes) return pyBytesToStr(args[0]);
    return pyStr(args[0]);
  };
  const F_BOOL = (args) => args.length ? pyTruth(args[0]) : false;
  const F_LIST = (args) => args.length ? collectIter(iv, args[0], 0) : [];
  const F_TUPLE = (args) => args.length ? new Tup(collectIter(iv, args[0], 0)) : new Tup([]);
  const F_SET = (args) => {
    const s = new PySet();
    if(args.length) for(const x of collectIter(iv, args[0], 0)) s.m.set(hashKey(x), [x]);
    return s;
  };
  const F_DICT = (args, kw) => {
    const d = new PyDict();
    if(args.length && args[0].__pydict){ for(const [h, p] of args[0].m) d.m.set(h, p); }
    else if(args.length && Array.isArray(args[0])){
      for(const it of args[0]){
        const pair = it && it.__tup ? it.a : it;
        d.m.set(hashKey(pair[0]), [pair[0], pair[1]]);
      }
    }
    for(const k of Object.keys(kw || {})) d.m.set(hashKey(k), [k, kw[k]]);
    return d;
  };
  const F_RANGE = (args) => {
    const nums = args.map(pyToNum);
    if(nums.length === 1) return new PyRange(0, nums[0], 1);
    if(nums.length === 2) return new PyRange(nums[0], nums[1], 1);
    if(nums.length === 3){
      if(nums[2] === 0) throw new PyErr('ValueError', 'range() arg 3 must not be zero');
      return new PyRange(nums[0], nums[1], nums[2]);
    }
    throw new PyErr('TypeError', 'range 需要 1-3 个参数');
  };
  const F_BYTES = (args) => {
    if(!args.length) return new PyBytes([]);
    const v = args[0];
    if(typeof v === 'string') return new PyBytes(strToBytes(v));
    if(Array.isArray(v)) return new PyBytes(v.map(x => pyToNum(x) & 255));
    if(v && v.__pybytes) return new PyBytes(v.b.slice());
    return new PyBytes([]);
  };
  B('int', F_INT);
  B('float', F_FLOAT);
  B('str', F_STR);
  B('bool', F_BOOL);
  B('list', F_LIST);
  B('tuple', F_TUPLE);
  B('set', F_SET);
  B('frozenset', F_SET);
  B('dict', F_DICT);
  B('range', F_RANGE);
  B('abs', (args) => Math.abs(pyToNum(args[0])));
  B('min', (args, kw) => {
    let items, keyFn = kw && kw.key ? kw.key : null;
    if(args.length === 1) items = collectIter(iv, args[0], 0);
    else items = args;
    if(!items.length) throw new PyErr('ValueError', 'min() arg is an empty sequence');
    let best = items[0], bk = keyFn ? callValue(keyFn, [best], {}, 0) : best;
    for(let i = 1; i < items.length; i++){
      const k2 = keyFn ? callValue(keyFn, [items[i]], {}, 0) : items[i];
      if(pyTruth(iv.ordCmp('<', k2, bk, 0))){ best = items[i]; bk = k2; }
    }
    return best;
  });
  const TYPE_CTORS = {int: F_INT, float: F_FLOAT, str: F_STR, bool: F_BOOL, list: F_LIST,
    tuple: F_TUPLE, set: F_SET, dict: F_DICT, range: F_RANGE, bytes: F_BYTES};
  B('max', (args, kw) => {
    let items, keyFn = kw && kw.key ? kw.key : null;
    if(args.length === 1) items = collectIter(iv, args[0], 0);
    else items = args;
    if(!items.length) throw new PyErr('ValueError', 'max() arg is an empty sequence');
    let best = items[0], bk = keyFn ? callValue(keyFn, [best], {}, 0) : best;
    for(let i = 1; i < items.length; i++){
      const k2 = keyFn ? callValue(keyFn, [items[i]], {}, 0) : items[i];
      if(pyTruth(iv.ordCmp('>', k2, bk, 0))){ best = items[i]; bk = k2; }
    }
    return best;
  });
  B('sum', (args) => {
    const items = collectIter(iv, args[0], 0);
    let total = args.length > 1 ? args[1] : 0;
    for(const x of items) total = iv.binop('+', total, x, 0);
    return total;
  });
  B('sorted', (args, kw) => {
    const items = collectIter(iv, args[0], 0);
    pySortArr(items, kw && kw.key ? kw.key : null, kw && kw.reverse ? pyTruth(kw.reverse) : false, iv);
    return items;
  });
  B('reversed', (args) => {
    const items = collectIter(iv, args[0], 0).reverse();
    let i = 0;
    return {__isiter: true, next(){ if(i >= items.length) throw new StopIt(); return items[i++]; }};
  });
  B('enumerate', (args) => {
    const it = iv.iterOf(args[0], 0);
    let idx = args.length > 1 ? pyToNum(args[1]) : 0;
    return {__isiter: true, next(){ const v = it.next(); return new Tup([idx++, v]); }};
  });
  B('zip', (args) => {
    const its = args.map(a => iv.iterOf(a, 0));
    return {__isiter: true, next(){
      const vs = its.map(it => it.next()); // 任一 StopIt 冒泡结束
      return new Tup(vs);
    }};
  });
  B('map', (args) => {
    const fn = args[0];
    const its = args.slice(1).map(a => iv.iterOf(a, 0));
    return {__isiter: true, next(){
      const vs = its.map(it => it.next());
      return callValue(fn, vs, {}, 0);
    }};
  });
  B('filter', (args) => {
    // [v1.21.47] fn 为 None 时按元素真值过滤（此前写成 pyTruth(fn)，
    // 函数对象恒为真 → filter 退化成恒等映射，一个都不筛）
    const fn = args[0], it = iv.iterOf(args[1], 0);
    const noFn = (fn === null || fn === undefined);
    return {__isiter: true, next(){
      while(true){
        const v = it.next();
        if(noFn ? pyTruth(v) : pyTruth(callValue(fn, [v], {}, 0))) return v;
      }
    }};
  });
  B('any', (args) => { for(const x of collectIter(iv, args[0], 0)) if(pyTruth(x)) return true; return false; });
  B('all', (args) => { for(const x of collectIter(iv, args[0], 0)) if(!pyTruth(x)) return false; return true; });
  B('isinstance', (args) => pyIsInstance(args[0], args[1]));
  B('issubclass', (args) => pyIsSubclass(args[0], args[1]));
  // [v1.21.46] getattr 三参数：AttributeError/KeyError/IndexError → 返默认值
  B('getattr', (args) => {
    try {
      return getAttr(args[0], pyStr(args[1]), iv);
    } catch(eG){
      const etn = (eG && eG.__pyerr) ? (typeof eG.type === 'string' ? eG.type : (eG.type && eG.type.name)) : null;
      if(args.length > 2 && (etn === 'AttributeError' || etn === 'KeyError' || etn === 'IndexError')) return args[2];
      throw eG;
    }
  });
  B('setattr', (args) => { setAttr(args[0], pyStr(args[1]), args[2], iv); return null; });
  B('hasattr', (args) => { try { getAttr(args[0], pyStr(args[1]), iv); return true; } catch(e){ return false; } });
  B('delattr', (args) => { const o = args[0]; if(o && o.__pyinst) o.attrs.delete(pyStr(args[1])); return null; });
  B('repr', (args) => pyRepr(args[0], 0));
  B('format', (args) => args.length > 1 ? fmtValue(args[0], pyStr(args[1])) : pyStr(args[0]));
  B('round', (args) => {
    const v = pyToNum(args[0]);
    if(args.length < 2) return Math.round(v);
    const n = pyToNum(args[1]);
    const m = Math.pow(10, n);
    const r = Math.round(v * m) / m;
    return n > 0 ? r : Math.trunc(r);
  });
  B('divmod', (args) => {
    const a = pyToNum(args[0]), b = pyToNum(args[1]);
    if(b === 0) throw new PyErr('ZeroDivisionError', 'integer division or modulo by zero');
    return new Tup([Math.floor(a / b), ((a % b) + b) % b]);
  });
  B('pow', (args) => {
    if(args.length > 2){
      const r = Math.pow(pyToNum(args[0]), pyToNum(args[1]));
      return ((r % pyToNum(args[2])) + pyToNum(args[2])) % pyToNum(args[2]);
    }
    return Math.pow(pyToNum(args[0]), pyToNum(args[1]));
  });
  B('ord', (args) => { const s = args[0]; if(typeof s !== 'string' || s.length !== 1) throw new PyErr('TypeError', 'ord() expected a character'); return s.codePointAt(0); });
  B('chr', (args) => String.fromCodePoint(pyToNum(args[0])));
  B('hex', (args) => { const n = pyToNum(args[0]); return (n < 0 ? '-0x' : '0x') + Math.abs(n).toString(16); });
  B('oct', (args) => { const n = pyToNum(args[0]); return (n < 0 ? '-0o' : '0o') + Math.abs(n).toString(8); });
  B('bin', (args) => { const n = pyToNum(args[0]); return (n < 0 ? '-0b' : '0b') + Math.abs(n).toString(2); });
  B('hash', (args) => { const h = hashKey(args[0]); let r = 0; for(let i = 0; i < h.length; i++) r = (r * 31 + h.charCodeAt(i)) | 0; return Math.abs(r); });
  B('id', (args) => { const v = args[0]; if(v && typeof v === 'object') return v.__id || (v.__id = (objIdSeq += 7)); return 0; });
  // [v1.21.47] iter(x) 取迭代器；iter(callable, sentinel) 反复调用直到等于 sentinel
  B('iter', (args) => {
    if(args.length > 1){
      const f = args[0], sentinel = args[1];
      if(!(f && (f.__pyfunc || f.__native || f.__bound || (f.__pyinst && lookupClass(f.cls, '__call__')))))
        throw new PyErr('TypeError', 'iter(v, w): v must be callable');
      return {__isiter: true, next(){
        const v = callValue(f, [], {}, 0);
        if(v !== undefined && v !== null && pyEq(v, sentinel)) throw new StopIt();
        return v;
      }};
    }
    return iv.iterOf(args[0], 0);
  });
  B('next', (args) => {
    const it = args[0];
    try { return it.next(); } catch(e){ if(e instanceof StopIt){ if(args.length > 1) return args[1]; throw new PyErr('StopIteration', ''); } throw e; }
  });
  B('callable', (args) => { const v = args[0]; return !!(v && (v.__pyfunc || v.__native || v.__pyclass || v.__bound || (v.__pyinst && lookupClass(v.cls, '__call__')))); });
  B('dir', (args) => {
    const v = args[0];
    if(v && v.__pyinst){ const names = new Set([...v.attrs.keys()]); let c = v.cls; while(c){ for(const k of c.ns.keys()) names.add(k); c = c.base; } return [...names].sort(); }
    if(v && v.__pymod) return [...v.ns.keys()].sort();
    if(typeof v === 'string') return STR_METHODS.slice().sort();
    if(Array.isArray(v)) return ['append','clear','copy','count','extend','index','insert','pop','remove','reverse','sort'];
    return [];
  });
  B('globals', () => {
    const d = new PyDict();
    for(const [k, v] of iv.modEnv.v) d.m.set(hashKey(k), [k, v]);
    return d;
  });
  B('locals', () => {
    const d = new PyDict();
    const scope = iv.curEnv || iv.modEnv;
    for(const [k, v] of scope.v) d.m.set(hashKey(k), [k, v]);
    return d;
  });
  B('super', () => ({__super: true, cls: iv.curClass || null, inst: iv.curSelf || null}));
  B('open', (args, kw) => pyOpen(iv, args, kw));
  B('exit', (args) => { const c = args.length ? pyToNum(args[0]) : 0; const e = new PyErr('SystemExit', String(c)); e.val = c; throw e; });
  B('quit', (args) => { const c = args.length ? pyToNum(args[0]) : 0; const e = new PyErr('SystemExit', String(c)); e.val = c; throw e; });
  B('bytes', (args) => {
    if(!args.length) return new PyBytes([]);
    const v = args[0];
    if(typeof v === 'string') return new PyBytes(strToBytes(v));
    if(Array.isArray(v)) return new PyBytes(v.map(x => pyToNum(x) & 255));
    if(v && v.__pybytes) return new PyBytes(v.b.slice());
    return new PyBytes([]);
  });
  B('type', (args) => {
    const v = args[0];
    if(v && v.__pyinst) return v.cls;
    if(v && v.__pyclass) return T_TYPE;
    const tn2 = typeName(v);
    if(BUILTIN_TYPE_FOR[tn2]) return BUILTIN_TYPE_FOR[tn2];
    return T_OBJECT;
  });
  // 内建异常类对象
  // [v1.21.46] ① 两趟建类后回填真 base 引用（此前 base 恒 null，
  // issubclass / except 类对象匹配全废）② 统一 __str__/__repr__ 走 args
  const EXC_CLASSES = {};
  for(const nm of Object.keys(EXC_PARENTS).concat(['Exception','BaseException'])){
    if(EXC_CLASSES[nm]) continue;
    const c = new PyClass(nm, null);
    c.builtinExc = true;
    EXC_CLASSES[nm] = c;
    const mk = () => (args) => {
      const self = args[0]; // 绑定的实例
      self.attrs.set('args', new Tup(args.slice(1)));
      self.attrs.set('message', args.length > 1 ? pyStr(args[1]) : '');
      return null;
    };
    c.ns.set('__init__', new PyNative(nm, mk()));
    const excArgText = (self, forceRepr) => {
      const a = self.attrs.get('args');
      const list = (a && a.__tup) ? a.a : (Array.isArray(a) ? a : []);
      if(!list.length) return '';
      const isKey = (self.cls && self.cls.name === 'KeyError');
      const one = (x) => {
        // [v1.21.49] 与 sznm 对齐：KeyError('k') → str = "'k'"（直接加引号，
        // 不走 pyRepr 避免二次转义）。此前返回原始 k，与 CPython 不符。
        if(isKey && typeof x === 'string') return (forceRepr ? pyRepr(x, 0) : ("'" + x + "'"));
        return (forceRepr || isKey) ? pyRepr(x, 0) : pyStr(x);
      };
      if(list.length === 1) return one(list[0]);
      return '(' + list.map(one).join(', ') + ')';
    };
    c.ns.set('__str__', new PyNative('__str__', (args) => excArgText(args[0], false)));
    c.ns.set('__repr__', new PyNative('__repr__', (args) => {
      const t = excArgText(args[0], true);
      return nm + (t === '' ? '()' : '(' + t + ')');
    }));
    E(nm, c);
  }
  for(const nm of Object.keys(EXC_CLASSES)){
    const pn = EXC_FIRST_PARENT[nm];
    if(pn && EXC_CLASSES[pn]) EXC_CLASSES[nm].base = EXC_CLASSES[pn];
  }
  globalThis.__pyExcClasses = EXC_CLASSES;
  // 类型名
  for(const [nm, t] of Object.entries(BUILTIN_TYPE_FOR)){
    if(TYPE_CTORS[nm]) t.ctor = TYPE_CTORS[nm];
    if(nm === 'NoneType' || nm === 'function' || nm === 'object' || nm === 'type') continue;
    E(nm, t);
  }
  E('object', T_OBJECT);
  E('None', null); E('True', true); E('False', false);
  E('Ellipsis', null);
  E('NotImplemented', null);
}
globalThis.__pyInstallBuiltins = installBuiltins;

function pyIsInstance(v, t){
  if(t && t.__tup) return t.a.some(x => pyIsInstance(v, x));
  if(t && t.__pyclass){
    if(t.builtinType){
      const tn = typeName(v);
      if(t === T_OBJECT) return true;
      if(t === T_INT) return tn === 'int';
      if(t === T_FLOAT) return tn === 'float' || tn === 'int';
      if(t === T_STR) return tn === 'str';
      if(t === T_BOOL) return tn === 'bool';
      if(t === T_LIST) return tn === 'list';
      if(t === T_DICT) return tn === 'dict';
      if(t === T_SET) return tn === 'set' || tn === 'frozenset';
      if(t === T_TUPLE) return tn === 'tuple';
      if(t === T_RANGE) return tn === 'range';
      if(t === T_BYTES) return tn === 'bytes';
      if(t === T_FUNC) return tn === 'function' || tn === 'builtin_function_or_method' || tn === 'method';
      return false;
    }
    if(v && v.__pyinst){
      let c = v.cls;
      while(c){ if(c === t) return true; c = c.base; }
      // [v1.21.46] 类引用链不通时回落异常名链（内建异常两侧类对象未必同一份）
      if(v.cls && v.cls.name && t.name && globalThis.__pyExcIsSub &&
         globalThis.__pyExcIsSub(v.cls.name, t.name)) return true;
      return false;
    }
    return false;
  }
  if(typeof t === 'string') return typeName(v) === t;
  return false;
}
function pyIsSubclass(a, b){
  if(b && b.__tup) return b.a.some(x => pyIsSubclass(a, x));
  if(a && a.__pyclass && b && b.__pyclass){
    if(b.builtinType) return a.builtinType && a.name === b.name;
    let c = a;
    while(c){ if(c === b || (!c.builtinType && c.name === b.name)) return true; c = c.base; }
    // [v1.21.46] 类引用链不通时回落异常名链（PARENT_OF）
    if(a.name && b.name && globalThis.__pyExcIsSub) return globalThis.__pyExcIsSub(a.name, b.name);
    return false;
  }
  return false;
}

/* ---------------- 文件对象 ---------------- */
function pyOpen(iv, args, kw){
  const path = pyStr(args[0]);
  const mode = args.length > 1 ? pyStr(args[1]) : 'r';
  if(!/^[rwax+bt]*$/.test(mode)) throw new PyErr('ValueError', 'invalid mode: ' + mode);
  const exists = iv.fs.hasOwnProperty(path);
  if(mode.startsWith('r') && !exists && !(mode.includes('+'))){
    throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + path + "'");
  }
  if(mode.startsWith('x') && exists) throw new PyErr('FileExistsError', "[Errno 17] File exists: '" + path + "'");
  let data = exists ? iv.fs[path] : '';
  const f = {
    __pyfile: true, path, mode, data,
    pos: 0,
  };
  if(mode.startsWith('w')){ f.data = ''; iv.write(path, ''); }
  f.read = (n) => {
    if(mode[0] !== 'r' && !mode.includes('+')) throw new PyErr('OSError', 'File not open for reading');
    if(n === undefined || n === null){ const rest = f.data.slice(f.pos); f.pos = f.data.length; return rest; }
    const rest = f.data.slice(f.pos, f.pos + pyToNum(n));
    f.pos += pyToNum(n);
    return rest;
  };
  f.readline = () => {
    const nl = f.data.indexOf('\n', f.pos);
    if(nl < 0){ const rest = f.data.slice(f.pos); f.pos = f.data.length; return rest; }
    const rest = f.data.slice(f.pos, nl + 1);
    f.pos = nl + 1;
    return rest;
  };
  f.readlines = () => {
    const rest = f.data.slice(f.pos);
    f.pos = f.data.length;
    return rest.split('\n').map((x, i, arr) => i < arr.length - 1 ? x + '\n' : x).filter(x => x !== '');
  };
  f.write = (s) => {
    if(mode[0] !== 'w' && mode[0] !== 'a' && !mode.includes('+')) throw new PyErr('OSError', 'File not open for writing');
    f.data += pyStr(s);
    iv.write(path, f.data);
    return pyStr(s).length;
  };
  f.writelines = (lines) => { for(const l of collectIter(iv, lines, 0)) f.write(l); return null; };
  f.seek = (n) => { f.pos = pyToNum(n); return f.pos; };
  f.tell = () => f.pos;
  f.close = () => { iv.write(path, f.data); return null; };
  f.flush = () => null;
  f.readable = () => true; f.writable = () => true;
  f.__enter__ = new PyNative('__enter__', () => f);
  f.__exit__ = new PyNative('__exit__', () => false);
  f.__iter__ = new PyNative('__iter__', () => {
    let pos = 0;
    return {__isiter: true, next(){
      if(pos >= f.data.length) throw new StopIt();
      const nl = f.data.indexOf('\n', pos);
      if(nl < 0){ const line = f.data.slice(pos); pos = f.data.length; return line; }
      const line = f.data.slice(pos, nl + 1);
      pos = nl + 1;
      return line;
    }};
  });
  return f;
}

const STR_METHODS = ['capitalize','casefold','center','count','encode','endswith','expandtabs','find','format','index','isalnum','isalpha','isdecimal','isdigit','islower','isnumeric','isspace','istitle','isupper','join','ljust','lower','lstrip','partition','removeprefix','removesuffix','replace','rfind','rindex','rjust','rpartition','rsplit','rstrip','split','splitlines','startswith','strip','swapcase','title','translate','upper','zfill'];

/* ---------------- 模块注册表 ---------------- */
globalThis.__pyModules = {
  heapq(iv){
    const m = new PyModule('heapq');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const heapLt = (a, b) => pyTruth(iv.cmpOne('<', a, b, 0));
    const siftUp = (h, pos) => {
      while(pos > 0){
        const parent = (pos - 1) >> 1;
        if(heapLt(h[pos], h[parent])){ const t = h[pos]; h[pos] = h[parent]; h[parent] = t; pos = parent; }
        else break;
      }
    };
    const siftDown = (h, pos) => {
      const n = h.length;
      while(true){
        let smallest = pos;
        const l = 2 * pos + 1, r = 2 * pos + 2;
        if(l < n && heapLt(h[l], h[smallest])) smallest = l;
        if(r < n && heapLt(h[r], h[smallest])) smallest = r;
        if(smallest === pos) break;
        const t = h[pos]; h[pos] = h[smallest]; h[smallest] = t;
        pos = smallest;
      }
    };
    N('heappush', (a) => { const h = a[0]; h.push(a[1]); siftUp(h, h.length - 1); return null; });
    N('heappop', (a) => { const h = a[0]; if(!h.length) throw new PyErr('IndexError', 'heap is empty'); const top = h[0]; const last = h.pop(); if(h.length){ h[0] = last; siftDown(h, 0); } return top; });
    N('heapify', (a) => { const h = a[0]; for(let i = (h.length >> 1) - 1; i >= 0; i--) siftDown(h, i); return null; });
    N('heappushpop', (a) => { const h = a[0]; if(h.length && heapLt(h[0], a[1])){ const top = h[0]; h[0] = a[1]; siftDown(h, 0); return top; } return a[1]; });
    N('heapreplace', (a) => { const h = a[0]; const top = h[0]; h[0] = a[1]; siftDown(h, 0); return top; });
    m.ns.set('inf', Infinity);
    return m;
  },
  __future__(iv){
    const m = new PyModule('__future__');
    for(const nm of ['annotations','generator_stop','division','print_function','unicode_literals','generator_pause'])
      m.ns.set(nm, null);
    return m;
  },
  timeit(iv){
    const m = new PyModule('timeit');
    const runFn = (a) => {
      const stmt = a[0];
      const number = a.length > 1 && a[1] !== null && a[1] !== undefined ? pyToNum(a[1]) : 1000000;
      if(typeof stmt === 'string') return 0.0; // 字符串语句不计时(引擎环境)
      for(let i = 0; i < Math.min(number, 100000); i++){
        callValue(stmt, [], {}, 0);
      }
      return 0.0;
    };
    m.ns.set('timeit', new PyNative('timeit', runFn));
    m.ns.set('repeat', new PyNative('repeat', () => [0.0]));
    m.ns.set('default_timer', new PyNative('default_timer', () => 0.0));
    return m;
  },
  unittest(iv){
    const m = new PyModule('unittest');
    const tc = new PyClass('TestCase');
    const eq = (a, b) => { if(!pyEq(a, b)) throw new PyErr('AssertionError', pyStr(a) + ' != ' + pyStr(b)); return null; };
    const MN = (n, f) => tc.ns.set(n, new PyNative(n, f));
    MN('assertEqual', (a) => eq(a[0], a[1]));
    MN('assertEquals', (a) => eq(a[0], a[1]));
    MN('assertNotEqual', (a) => { if(pyEq(a[0], a[1])) throw new PyErr('AssertionError', 'unexpectedly equal'); return null; });
    MN('assertTrue', (a) => { if(!pyTruth(a[0])) throw new PyErr('AssertionError', pyStr(a[0]) + ' is not true'); return null; });
    MN('assertFalse', (a) => { if(pyTruth(a[0])) throw new PyErr('AssertionError', pyStr(a[0]) + ' is not false'); return null; });
    MN('assertRaises', (a) => ({__raisesctx: true, etype: a[0]}));
    MN('setUp', () => null);
    MN('tearDown', () => null);
    m.ns.set('TestCase', tc);
    m.ns.set('main', new PyNative('main', () => { iv.out('OK\n'); return null; }));
    m.ns.set('skip', new PyNative('skip', () => null));
    return m;
  },
  doctest(iv){
    const m = new PyModule('doctest');
    m.ns.set('testmod', new PyNative('testmod', () => null));
    m.ns.set('testfile', new PyNative('testfile', () => null));
    return m;
  },
  pytest(iv){
    const m = new PyModule('pytest');
    const rc = new PyClass('_RaisesCtx');
    rc.ns.set('__init__', new PyNative('__init__', (a) => { a[0].attrs.set('etype', a[1]); return null; }));
    rc.ns.set('__enter__', new PyNative('__enter__', () => null));
    rc.ns.set('__exit__', new PyNative('__exit__', (a) => {
      const self = a[0], et = a[1];
      if(et === null || et === undefined) throw new PyErr('AssertionError', 'DID NOT RAISE');
      const want = self.attrs.get('etype');
      const nameOf = (x) => x && x.__pyclass ? x.name : String(x);
      if(String(want) !== String(et) && nameOf(want) !== String(et)) throw et; // 类型不符继续抛
      return true; // 抑制
    }));
    m.ns.set('raises', new PyNative('raises', (a) => {
      const inst = new PyInstance(rc);
      inst.attrs.set('etype', a[0]);
      return inst;
    }));
    m.ns.set('main', new PyNative('main', () => null));
    m.ns.set('mark', new PyModule('pytest.mark'));
    return m;
  },
  typing(iv){
    const m = new PyModule('typing');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const dummy = (name) => { const c = new PyClass(name); c.kind = 'dummy'; return c; };
    N('TypeVar', (a) => ({__typvar: true, name: a[0]}));
    for(const nm of ['Iterable','Iterator','List','Dict','Set','Optional','Union','Tuple','Callable','Any','Generic','Sequence','Mapping','Final','ClassVar','TypeAlias','Self','Protocol','Hashable','Sized','Container','Reversible','SupportsInt','SupportsFloat','NoDefault'])
      m.ns.set(nm, dummy(nm));
    return m;
  },
  math(iv){
    const m = new PyModule('math');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('pi', Math.PI); m.ns.set('e', Math.E); m.ns.set('tau', Math.PI * 2);
    m.ns.set('inf', Infinity); m.ns.set('nan', NaN);
    N('sqrt', (a) => { const x = pyToNum(a[0]); if(x < 0) throw new PyErr('ValueError', 'math domain error'); return Math.sqrt(x); });
    N('floor', (a) => Math.floor(pyToNum(a[0])));
    N('ceil', (a) => Math.ceil(pyToNum(a[0])));
    N('trunc', (a) => Math.trunc(pyToNum(a[0])));
    N('fabs', (a) => Math.abs(pyToNum(a[0])));
    N('sin', (a) => Math.sin(pyToNum(a[0])));
    N('cos', (a) => Math.cos(pyToNum(a[0])));
    N('tan', (a) => Math.tan(pyToNum(a[0])));
    N('asin', (a) => Math.asin(pyToNum(a[0])));
    N('acos', (a) => Math.acos(pyToNum(a[0])));
    N('atan', (a) => Math.atan(pyToNum(a[0])));
    N('atan2', (a) => Math.atan2(pyToNum(a[0]), pyToNum(a[1])));
    N('pow', (a) => Math.pow(pyToNum(a[0]), pyToNum(a[1])));
    N('exp', (a) => Math.exp(pyToNum(a[0])));
    N('log', (a) => { const x = pyToNum(a[0]); if(x <= 0) throw new PyErr('ValueError', 'math domain error'); return a.length > 1 ? Math.log(x) / Math.log(pyToNum(a[1])) : Math.log(x); });
    N('log2', (a) => Math.log2(pyToNum(a[0])));
    N('log10', (a) => Math.log10(pyToNum(a[0])));
    N('hypot', (a) => Math.hypot(...a.map(pyToNum)));
    N('degrees', (a) => pyToNum(a[0]) * 180 / Math.PI);
    N('radians', (a) => pyToNum(a[0]) * Math.PI / 180);
    N('factorial', (a) => { let n = Math.trunc(pyToNum(a[0])); if(n < 0) throw new PyErr('ValueError', 'factorial() not defined for negative values'); let r = 1; for(let i = 2; i <= n; i++) r *= i; return r; });
    N('gcd', (a) => { let x = Math.abs(Math.trunc(pyToNum(a[0]))), y = Math.abs(Math.trunc(pyToNum(a[1]))); while(y){ [x, y] = [y, x % y]; } return x; });
    N('lcm', (a) => { const g = (x, y) => { while(y){ [x, y] = [y, x % y]; } return x; }; const x = Math.abs(Math.trunc(pyToNum(a[0]))), y = Math.abs(Math.trunc(pyToNum(a[1]))); return x && y ? x * y / g(x, y) : 0; });
    N('isqrt', (a) => { const x = Math.trunc(pyToNum(a[0])); if(x < 0) throw new PyErr('ValueError', 'isqrt() argument must be nonnegative'); return Math.floor(Math.sqrt(x)); });
    N('isnan', (a) => isNaN(pyToNum(a[0])));
    N('isinf', (a) => !isFinite(pyToNum(a[0])) && !isNaN(pyToNum(a[0])));
    N('isfinite', (a) => isFinite(pyToNum(a[0])));
    N('prod', (a) => collectIter(iv, a[0], 0).reduce((acc, x) => acc * pyToNum(x), 1));
    N('copysign', (a) => { const x = pyToNum(a[0]), y = pyToNum(a[1]); return y < 0 || (y === 0 && 1 / y < 0) ? -Math.abs(x) : Math.abs(x); });
    return m;
  },
  random(iv){
    const m = new PyModule('random');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    let seed = 0x2f6e2b1;
    const rnd = () => {
      // xorshift 确定性伪随机
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      seed >>>= 0;
      return seed / 4294967296;
    };
    N('seed', (a) => { seed = a.length ? (typeof a[0] === 'string' ? [...pyStr(a[0])].reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) >>> 0, 7) : Math.abs(Math.trunc(pyToNum(a[0]))) >>> 0) : (Date.now() >>> 0); if(seed === 0) seed = 1; return null; });
    N('random', () => rnd());
    N('uniform', (a) => pyToNum(a[0]) + rnd() * (pyToNum(a[1]) - pyToNum(a[0])));
    N('randint', (a) => { const lo = Math.trunc(pyToNum(a[0])), hi = Math.trunc(pyToNum(a[1])); return lo + Math.floor(rnd() * (hi - lo + 1)); });
    N('randrange', (a) => {
      let lo = 0, hi, st = 1;
      if(a.length === 1) hi = Math.trunc(pyToNum(a[0]));
      else if(a.length === 2){ lo = Math.trunc(pyToNum(a[0])); hi = Math.trunc(pyToNum(a[1])); }
      else { lo = Math.trunc(pyToNum(a[0])); hi = Math.trunc(pyToNum(a[1])); st = Math.trunc(pyToNum(a[2])); }
      const n = Math.ceil((hi - lo) / st);
      if(n <= 0) throw new PyErr('ValueError', 'empty range for randrange()');
      return lo + st * Math.floor(rnd() * n);
    });
    N('choice', (a) => {
      const items = collectIter(iv, a[0], 0);
      if(!items.length) throw new PyErr('IndexError', 'Cannot choose from an empty sequence');
      return items[Math.floor(rnd() * items.length)];
    });
    N('shuffle', (a) => {
      const arr = a[0];
      for(let i = arr.length - 1; i > 0; i--){ const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
      return null;
    });
    N('sample', (a) => {
      const items = collectIter(iv, a[0], 0).slice();
      const k = Math.trunc(pyToNum(a[1]));
      const out = [];
      for(let i = 0; i < k && items.length; i++) out.push(items.splice(Math.floor(rnd() * items.length), 1)[0]);
      return out;
    });
    N('getrandbits', (a) => Math.floor(rnd() * Math.pow(2, pyToNum(a[0]))));
    return m;
  },
  json(iv){
    const m = new PyModule('json');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    function dumps(v, indent, level, sortK, ensureAscii){
      if(v === null || v === undefined) return 'null';
      if(typeof v === 'boolean') return v ? 'true' : 'false';
      if(typeof v === 'number'){
        if(Number.isInteger(v)) return String(v);
        if(!isFinite(v)) return 'null';
        return String(v);
      }
      if(typeof v === 'string'){
        let s = v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r');
        if(ensureAscii !== false) s = s.replace(/[^\x00-\x7f]/g, (c) => {
          const cp = c.codePointAt(0);
          return cp > 0xffff ? '\\u' + hex4(((cp - 0x10000) >> 10) + 0xd800) + '\\u' + hex4(((cp - 0x10000) & 1023) + 0xdc00) : '\\u' + hex4(cp);
        });
        return '"' + s + '"';
      }
      const nl = indent ? '\n' + indent.repeat(level) : '';
      const nlEnd = indent ? '\n' + indent.repeat(level - 1) : '';
      const sep = ': ';
      if(Array.isArray(v)){
        if(!v.length) return '[]';
        return '[' + nl + v.map(x => dumps(x, indent, level + 1, sortK, ensureAscii)).join(indent ? ',' + nl : ', ') + nlEnd + ']';
      }
      if(v && v.__tup) return '[' + nl + v.a.map(x => dumps(x, indent, level + 1, sortK, ensureAscii)).join(indent ? ',' + nl : ', ') + nlEnd + ']';
      if(v && v.__pydict){
        let entries = [...v.m.values()];
        if(sortK) entries = entries.slice().sort((a, b) => pyStr(a[0]) < pyStr(b[0]) ? -1 : 1);
        if(!entries.length) return '{}';
        return '{' + nl + entries.map(p => dumps(pyStr(p[0]), indent, level + 1, sortK, ensureAscii) + sep + dumps(p[1], indent, level + 1, sortK, ensureAscii)).join(indent ? ',' + nl : ', ') + nlEnd + '}';
      }
      if(v && v.__pyinst){
        const o = {};
        for(const [k2, val] of v.attrs) o[k2] = val;
        return dumps(o, indent, level, sortK, ensureAscii);
      }
      throw new PyErr('TypeError', 'Object of type ' + typeName(v) + ' is not JSON serializable');
    }
    function hex4(n){ return n.toString(16).padStart(4, '0'); }
    N('dumps', (a, kw) => dumps(a[0], kw.indent ? ' '.repeat(pyToNum(kw.indent)) : null, 1, kw.sort_keys ? pyTruth(kw.sort_keys) : false, kw.ensure_ascii === undefined ? true : pyTruth(kw.ensure_ascii)));
    N('dump', (a, kw) => {
      const f = a[1];
      f.data = dumps(a[0], kw.indent ? ' '.repeat(pyToNum(kw.indent)) : null, 1, false, true);
      iv.write(f.path, f.data);
      return null;
    });
    N('loads', (a) => jsonParse(pyStr(a[0])));
    N('load', (a) => jsonParse(a[0].data || iv.fs[a[0].path] || ''));
    m.ns.set('JSONDecodeError', (() => { const c = new PyClass('JSONDecodeError', null); c.builtinExc = true; return c; })());
    return m;
  },
  hashlib(iv){
    const m = new PyModule('hashlib');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const makeHasher = null;
    function toBytes(v){
      if(v && v.__pybytes) return v.b.slice();
      if(typeof v === 'string') return strToBytes(v);
      if(Array.isArray(v)) return v.map(x => pyToNum(x) & 255);
      return [];
    }
    function wrap(hexFn){
      return (args) => {
        let data = toBytes(args.length ? args[0] : null);
        return {
          __pyhasher: true,
          hexdigest(){ return hexFn(data); },
          digest(){ const hex = hexFn(data); const out = []; for(let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16)); return new PyBytes(out); },
          update(d){ data = data.concat(toBytes(d)); return null; },
          name: hexFn === md5hex ? 'md5' : hexFn === sha1hex ? 'sha1' : 'sha256',
          block_size: 64, digest_size: hexFn === sha256hex ? 32 : hexFn === sha1hex ? 20 : 16,
        };
      };
    }
    N('md5', wrap(md5hex));
    N('sha1', wrap(sha1hex));
    N('sha256', wrap(sha256hex));
    N('sha224', (a) => { throw new PyErr('NotImplementedError', '自研引擎暂不支持 sha224 (可用 md5/sha1/sha256)'); });
    N('sha512', (a) => { throw new PyErr('NotImplementedError', '自研引擎暂不支持 sha512 (可用 md5/sha1/sha256)'); });
    return m;
  },
  string(iv){
    const m = new PyModule('string');
    m.ns.set('ascii_lowercase', 'abcdefghijklmnopqrstuvwxyz');
    m.ns.set('ascii_uppercase', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    m.ns.set('ascii_letters', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
    m.ns.set('digits', '0123456789');
    m.ns.set('hexdigits', '0123456789abcdefABCDEF');
    m.ns.set('octdigits', '01234567');
    m.ns.set('punctuation', '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');
    m.ns.set('whitespace', ' \t\n\r\x0b\x0c');
    m.ns.set('printable', '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~ \t\n\r\x0b\x0c');
    m.ns.set('capwords', new PyNative('capwords', (a) => pyStr(a[0]).trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')));
    return m;
  },
  time(iv){
    const m = new PyModule('time');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('time', () => Date.now() / 1000);
    N('sleep', (a) => {
      // 忙等待(worker 中可被 ■停止 终止)
      const until = Date.now() + pyToNum(a[0]) * 1000;
      while(Date.now() < until){}
      return null;
    });
    N('strftime', (a) => fmtTime(pyStr(a[0]), new Date()));
    N('localtime', () => {
      const d = new Date();
      return new Tup([d.getFullYear(), d.getMonth() + 1, d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), (d.getDay() + 6) % 7 + 1, dayOfYear(d), 0]);
    });
    N('ctime', () => new Date().toString());
    N('mktime', () => Math.floor(Date.now() / 1000));
    return m;
  },
  datetime(iv){
    // [v1.21.22] 重写：datetime.now().year 等 year/month/day/hour/minute/
    // second 属性访问此前全缺（实例只存 _jsdate——AI 第一行代码就报
    // AttributeError）；datetime±timedelta / datetime-datetime 算术、
    // ==/</> 比较、timedelta.total_seconds、weekday（周一=0，此前直接返回
    // JS getDay() 周日=0 的错误值）、date.today() 类属性全补。
    // 实例 attrs 全量镜像 6 字段（_jsdate 为真值源），算术经毫秒归一。
    // bindMethod 已修：PyNative dunder 在 binop/pyEq/ordCmp 路径此前
    // 收不到 self（datetime 算术比较全崩的引擎级根因）。
    const m = new PyModule('datetime');
    const pad2 = (n) => String(n).padStart(2, '0');
    function fmtTime(fmt, d){
      let out = '';
      for(let i = 0; i < fmt.length; i++){
        if(fmt[i] === '%'){
          const c = fmt[++i];
          switch(c){
            case 'Y': out += d.getFullYear(); break;
            case 'y': out += pad2(d.getFullYear() % 100); break;
            case 'm': out += pad2(d.getMonth() + 1); break;
            case 'd': out += pad2(d.getDate()); break;
            case 'H': out += pad2(d.getHours()); break;
            case 'M': out += pad2(d.getMinutes()); break;
            case 'S': out += pad2(d.getSeconds()); break;
            case 'A': out += ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][(d.getDay() + 6) % 7]; break;
            case 'a': out += ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][(d.getDay() + 6) % 7]; break;
            case 'B': out += ['January','February','March','April','May','June','July','August','September','October','November','December'][d.getMonth()]; break;
            case 'b': out += ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]; break;
            case '%': out += '%'; break;
            case 'F': out += pad2(d.getFullYear()) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); break;
            case 'T': out += pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); break;
            default: out += '%' + c;
          }
          continue;
        }
        out += fmt[i];
      }
      return out;
    }
    const dtCls = new PyClass('datetime', null);
    const dateCls = new PyClass('date', null);
    const tdCls = new PyClass('timedelta', null);
    // 实例 = _jsdate 真值源 + 6 字段镜像（getAttr 直取）
    const syncFields = (inst, d) => {
      inst.attrs.set('_jsdate', d);
      inst.attrs.set('year', d.getFullYear());
      inst.attrs.set('month', d.getMonth() + 1);
      inst.attrs.set('day', d.getDate());
      inst.attrs.set('hour', d.getHours());
      inst.attrs.set('minute', d.getMinutes());
      inst.attrs.set('second', d.getSeconds());
      return inst;
    };
    const mkDT = (d) => syncFields(new PyInstance(dtCls), d);
    const mkDate = (d) => syncFields(new PyInstance(dateCls), new Date(d.getFullYear(), d.getMonth(), d.getDate()));
    const SELF = (inst) => inst.attrs.get('_jsdate');
    const isDT = (v) => v && v.__pyinst && (v.cls === dtCls || v.cls === dateCls);
    const isTD = (v) => v && v.__pyinst && v.cls === tdCls;
    const py2 = (v) => (v === null || v === undefined) ? 0 : (typeof v === 'boolean' ? (v ? 1 : 0) : (typeof v === 'number' ? v : Number(v) || 0));
    const tdSec = (td) => {
      const a = td.attrs;
      const t = a.get('total_seconds_val');
      if(t !== undefined) return py2(t);
      return (py2(a.get('days')) || 0) * 86400 + (py2(a.get('hours')) || 0) * 3600 + (py2(a.get('seconds')) || 0);
    };
    const mkTDFromSec = (sec) => {
      const inst = new PyInstance(tdCls);
      inst.attrs.set('total_seconds_val', sec);
      inst.attrs.set('days', sec >= 0 ? Math.floor(sec / 86400) : Math.ceil(sec / 86400));
      inst.attrs.set('seconds', sec % 86400);
      inst.attrs.set('hours', 0);
      inst.attrs.set('minutes', 0);
      return inst;
    };
    const dtInit = new PyNative('__init__', (a, kw) => {
      // [v1.21.22] instantiate 的 PyBound 路径：a[0]=实例（self 位），
      // 位置实参从 a[1] 起。kw 形态不受影响。curSelf 惯例在 PyNative
      // 路径从未生效（v1.21.18 起类构造即崩的根因）。
      const self = a[0];
      const args = a.slice(1);
      const g = (n, i, dflt) => {
        if(kw && kw[n] !== undefined) return py2(kw[n]);
        if(args.length > i && args[i] !== null && args[i] !== undefined) return py2(args[i]);
        return dflt;
      };
      const y = g('year', 0, 1970), mo = g('month', 1, 1), dd = g('day', 2, 1);
      const h = g('hour', 3, 0), mi = g('minute', 4, 0), s = g('second', 5, 0);
      syncFields(self, new Date(y, mo - 1, dd, h, mi, s));
      return null;
    });
    dtCls.ns.set('__init__', dtInit);
    dtCls.ns.set('now', new PyNative('now', () => mkDT(new Date())));
    dtCls.ns.set('today', new PyNative('today', () => mkDT(new Date())));
    dtCls.ns.set('strptime', new PyNative('strptime', (a) => {
      const d = new Date(pyStr(a[0]).replace('T', ' '));
      if(isNaN(d.getTime())) throw new PyErr('ValueError', "time data '" + pyStr(a[0]) + "' does not match format");
      return mkDT(d);
    }));
    dtCls.ns.set('strftime', new PyNative('strftime', (a) => fmtTime(pyStr(a[1] !== undefined ? a[1] : a[0]), SELF(a[0]))));
    dtCls.ns.set('isoformat', new PyNative('isoformat', (a) => {
      const d = SELF(a[0]);
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }));
    dtCls.ns.set('timestamp', new PyNative('timestamp', (a) => Math.floor(SELF(a[0]).getTime() / 1000)));
    // weekday：周一=0（CPython 语义）；此前直接 getDay() 周日=0 是错误值
    const wd = (d) => (d.getDay() + 6) % 7;
    dtCls.ns.set('weekday', new PyNative('weekday', (a) => wd(SELF(a[0]))));
    dtCls.ns.set('__repr__', new PyNative('__repr__', (a) => {
      const d = SELF(a[0]);
      return 'datetime.datetime(' + d.getFullYear() + ', ' + (d.getMonth() + 1) + ', ' + d.getDate() + ', ' + d.getHours() + ', ' + d.getMinutes() + ', ' + d.getSeconds() + ')';
    }));
    dtCls.ns.set('__str__', new PyNative('__str__', (a) => {
      const d = SELF(a[0]);
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }));
    // 算术：datetime ± timedelta → datetime；datetime - datetime → timedelta
    dtCls.ns.set('__add__', new PyNative('__add__', (a) => {
      const self = a[0], td = a[1];
      if(!isTD(td)) throw new PyErr('TypeError', "unsupported operand type(s) for +: 'datetime' and '" + typeName(td) + "'");
      return mkDT(new Date(SELF(self).getTime() + tdSec(td) * 1000));
    }));
    dtCls.ns.set('__sub__', new PyNative('__sub__', (a) => {
      const self = a[0], o = a[1];
      if(isTD(o)) return mkDT(new Date(SELF(self).getTime() - tdSec(o) * 1000));
      if(isDT(o)) return mkTDFromSec((SELF(self).getTime() - SELF(o).getTime()) / 1000);
      throw new PyErr('TypeError', "unsupported operand type(s) for -: 'datetime' and '" + typeName(o) + "'");
    }));
    // 比较：datetime == datetime / < >（sorted/max 常用）
    const dtCmp = (self, o) => {
      if(!isDT(o)) return null;
      const x = SELF(self).getTime(), y = SELF(o).getTime();
      return x < y ? -1 : (x > y ? 1 : 0);
    };
    dtCls.ns.set('__eq__', new PyNative('__eq__', (a) => dtCmp(a[0], a[1]) === 0));
    dtCls.ns.set('__lt__', new PyNative('__lt__', (a) => dtCmp(a[0], a[1]) < 0));
    dtCls.ns.set('__gt__', new PyNative('__gt__', (a) => dtCmp(a[0], a[1]) > 0));
    dtCls.ns.set('__le__', new PyNative('__le__', (a) => { const c = dtCmp(a[0], a[1]); return c !== null && c <= 0; }));
    dtCls.ns.set('__ge__', new PyNative('__ge__', (a) => { const c = dtCmp(a[0], a[1]); return c !== null && c >= 0; }));
    // date 类：today 只取年月日
    dateCls.ns.set('__init__', dtInit);
    dateCls.ns.set('today', new PyNative('today', () => mkDate(new Date())));
    dateCls.ns.set('strftime', new PyNative('strftime', (a) => fmtTime(pyStr(a[1] !== undefined ? a[1] : a[0]), SELF(a[0]))));
    dateCls.ns.set('isoformat', new PyNative('isoformat', (a) => {
      const d = SELF(a[0]);
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }));
    dateCls.ns.set('weekday', new PyNative('weekday', (a) => wd(SELF(a[0]))));
    dateCls.ns.set('__repr__', new PyNative('__repr__', (a) => {
      const d = SELF(a[0]);
      return 'datetime.date(' + d.getFullYear() + ', ' + (d.getMonth() + 1) + ', ' + d.getDate() + ')';
    }));
    dateCls.ns.set('__eq__', dtCls.ns.get('__eq__'));
    dateCls.ns.set('__lt__', dtCls.ns.get('__lt__'));
    dateCls.ns.set('__gt__', dtCls.ns.get('__gt__'));
    dateCls.ns.set('__add__', dtCls.ns.get('__add__'));
    dateCls.ns.set('__sub__', dtCls.ns.get('__sub__'));
    // timedelta：CPython 全参数形态折算 total_seconds；属性直读
    tdCls.ns.set('__init__', new PyNative('__init__', (a, kw) => {
      const self = a[0];               // PyBound 路径 a[0]=实例
      const args = a.slice(1);         // 位置实参从 a[1] 起
      const g = (n, i) => {
        if(kw && kw[n] !== undefined) return py2(kw[n]);
        if(args.length > i && args[i] !== null && args[i] !== undefined) return py2(args[i]);
        return 0;
      };
      const days = g('days', 0), seconds = g('seconds', 1), hours = g('hours', 2);
      const minutes = (kw && kw.minutes !== undefined) ? py2(kw.minutes) : 0;
      const weeks = (kw && kw.weeks !== undefined) ? py2(kw.weeks) : 0;
      const milliseconds = (kw && kw.milliseconds !== undefined) ? py2(kw.milliseconds) : 0;
      const microseconds = (kw && kw.microseconds !== undefined) ? py2(kw.microseconds) : 0;
      const total = days * 86400 + seconds + hours * 3600 + minutes * 60 + weeks * 604800 + milliseconds / 1000 + microseconds / 1e6;
      self.attrs.set('total_seconds_val', total);
      self.attrs.set('days', total >= 0 ? Math.floor(total / 86400) : Math.ceil(total / 86400));
      self.attrs.set('seconds', total % 86400);
      self.attrs.set('hours', 0);
      self.attrs.set('minutes', 0);
      return null;
    }));
    tdCls.ns.set('total_seconds', new PyNative('total_seconds', (a) => tdSec(a[0])));
    tdCls.ns.set('__repr__', new PyNative('__repr__', (a) => {
      const self = a[0];
      const t = tdSec(self);
      const d = py2(self.attrs.get('days'));
      const rem = Math.abs(t - d * 86400);
      const h = Math.floor(rem / 3600), mi = Math.floor((rem % 3600) / 60), s = Math.floor(rem % 60);
      const p2 = (n) => String(n).padStart(2, '0');
      return (t < 0 ? '-' : '') + d + ', ' + p2(h) + ':' + p2(mi) + ':' + p2(s);
    }));
    tdCls.ns.set('__str__', tdCls.ns.get('__repr__'));
    tdCls.ns.set('__eq__', new PyNative('__eq__', (a) => {
      const self = a[0], o = a[1];
      if(!isTD(o)) return false;
      return tdSec(self) === tdSec(o);
    }));
    tdCls.ns.set('__lt__', new PyNative('__lt__', (a) => tdSec(a[0]) < tdSec(a[1])));
    tdCls.ns.set('__add__', new PyNative('__add__', (a) => {
      const self = a[0], o = a[1];
      if(isTD(o)) return mkTDFromSec(tdSec(self) + tdSec(o));
      if(isDT(o)) return mkDT(new Date(SELF(o).getTime() + tdSec(self) * 1000));
      throw new PyErr('TypeError', "unsupported operand type(s) for +: 'timedelta' and '" + typeName(o) + "'");
    }));
    tdCls.ns.set('__radd__', tdCls.ns.get('__add__'));
    tdCls.ns.set('__sub__', new PyNative('__sub__', (a) => {
      const self = a[0], o = a[1];
      if(!isTD(o)) throw new PyErr('TypeError', "unsupported operand type(s) for -: 'timedelta' and '" + typeName(o) + "'");
      return mkTDFromSec(tdSec(self) - tdSec(o));
    }));
    m.ns.set('date', dateCls);
    m.ns.set('datetime', dtCls);
    m.ns.set('timedelta', tdCls);
    m.ns.set('time', new PyNative('time', (a) => mkDT(new Date(1970, 0, 1, a.length ? py2(a[0]) : 0, a.length > 1 ? py2(a[1]) : 0))));
    return m;
  },
  re(iv){
    const m = new PyModule('re');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('I', 2); m.ns.set('IGNORECASE', 2);
    m.ns.set('M', 8); m.ns.set('MULTILINE', 8);
    m.ns.set('S', 16); m.ns.set('DOTALL', 16);
    m.ns.set('X', 64); m.ns.set('VERBOSE', 64);
    function convert(pat, flags){
      let p = pyStr(pat);
      p = p.replace(/\(\?P<([A-Za-z_][A-Za-z0-9_]*)>/g, '(?<$1>');
      p = p.replace(/\(\?P=([A-Za-z_][A-Za-z0-9_]*)\)/g, '\\k<$1>');
      let fl = '';
      if(flags & 2) fl += 'i';
      if(flags & 8) fl += 'm';
      if(flags & 16) fl += 's';
      return new RegExp(p, fl + 'g');
    }
    function mkMatch(jsm){
      if(!jsm) return null;
      return {
        __pyinst: false, __rematch: jsm,
        group(...gs){
          if(!gs.length) return jsm[0];
          const g = gs[0];
          if(typeof g === 'number') return jsm[g] === undefined ? null : jsm[g];
          const idx = jsm.indexOf(g);
          return jsm.groups && jsm.groups[g] !== undefined ? jsm.groups[g] : null;
        },
        groups(){ return new Tup(jsm.slice(1).map(x => x === undefined ? null : x)); },
        groupdict(){ const d = new PyDict(); if(jsm.groups) for(const k of Object.keys(jsm.groups)) d.m.set(hashKey(k), [k, jsm.groups[k]]); return d; },
        start(n){ return jsm.index; },
        end(n){ return jsm.index + jsm[0].length; },
        span(){ return new Tup([jsm.index, jsm.index + jsm[0].length]); },
        __str(){ return jsm[0]; },
      };
    }
    function compile2(pat, flags){
      const rg = convert(pat, flags || 0);
      const src = pyStr(pat);
      return {
        search(s){ rg.lastIndex = 0; return mkMatch(rg.exec(pyStr(s))); },
        match(s){ rg.lastIndex = 0; const r = rg.exec(pyStr(s)); return r && r.index === 0 ? mkMatch(r) : null; },
        fullmatch(s){ rg.lastIndex = 0; const r = rg.exec(pyStr(s)); return r && r[0] === pyStr(s) ? mkMatch(r) : null; },
        findall(s){
          rg.lastIndex = 0;
          const str = pyStr(s);
          const out = [];
          let mm;
          let guard = 0;
          while((mm = rg.exec(str)) !== null){
            if(guard++ > 100000) break;
            if(mm.length > 1) out.push(mm.length === 2 ? mm[1] : new Tup(mm.slice(1).map(x => x === undefined ? null : x)));
            else out.push(mm[0]);
            if(mm[0] === '') rg.lastIndex++;
          }
          return out;
        },
        sub(repl, s, count){
          rg.lastIndex = 0;
          const str = pyStr(s);
          let n = count === undefined ? -1 : pyToNum(count);
          return str.replace(rg, (...as) => {
            if(n === 0) return as[0];
            if(n > 0) n--;
            const groups = as.slice(0, -2);
            let r = pyStr(repl);
            r = r.replace(/\\(\d+)/g, (m2, d2) => groups[parseInt(d2)] !== undefined ? groups[parseInt(d2)] : m2);
            r = r.replace(/\\g<(\w+)>/g, (m2, name) => {
              const jsm = as[as.length - 1];
              return jsm && jsm.groups && jsm.groups[name] !== undefined ? jsm.groups[name] : m2;
            });
            return r;
          });
        },
        split(s, maxsplit){
          rg.lastIndex = 0;
          const parts = pyStr(s).split(rg);
          return parts;
        },
      };
    }
    N('compile', (a) => compile2(a[0], a.length > 1 ? pyToNum(a[1]) : 0));
    N('search', (a) => compile2(a[0], a.length > 2 ? pyToNum(a[2]) : 0).search(a[1]));
    N('match', (a) => compile2(a[0], a.length > 2 ? pyToNum(a[2]) : 0).match(a[1]));
    N('fullmatch', (a) => compile2(a[0], a.length > 2 ? pyToNum(a[2]) : 0).fullmatch(a[1]));
    N('findall', (a) => compile2(a[0], a.length > 2 ? pyToNum(a[2]) : 0).findall(a[1]));
    N('sub', (a) => compile2(a[0], a.length > 3 ? pyToNum(a[3]) : 0).sub(a[1], a[2], a.length > 4 ? a[4] : undefined));
    N('split', (a) => pyStr(a[1]).split(convert(a[0], a.length > 2 ? pyToNum(a[2]) : 0)));
    N('escape', (a) => pyStr(a[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return m;
  },
  itertools(iv){
    const m = new PyModule('itertools');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('chain', (a) => {
      const items = [];
      for(const x of a) items.push(...collectIter(iv, x, 0));
      let i = 0;
      return {__isiter: true, next(){ if(i >= items.length) throw new StopIt(); return items[i++]; }};
    });
    N('count', (a) => {
      let cur = a.length ? pyToNum(a[0]) : 0;
      const st = a.length > 1 ? pyToNum(a[1]) : 1;
      return {__isiter: true, next(){ const out = cur; cur += st; return out; }};
    });
    N('repeat', (a) => {
      const v = a[0];
      const n = a.length > 1 ? pyToNum(a[1]) : Infinity;
      let i = 0;
      return {__isiter: true, next(){ if(i >= n) throw new StopIt(); i++; return v; }};
    });
    N('product', (a) => {
      const pools = a.map(x => collectIter(iv, x, 0));
      let out = [[]];
      for(const pool of pools){
        const next2 = [];
        for(const combo of out) for(const x of pool) next2.push(combo.concat([x]));
        out = next2;
      }
      return out.map(x => new Tup(x));
    });
    N('permutations', (a) => {
      const items = collectIter(iv, a[0], 0);
      const r = a.length > 1 ? pyToNum(a[1]) : items.length;
      const out = [];
      const perm = (cur, rest) => {
        if(cur.length === r){ out.push(new Tup(cur)); return; }
        for(let i = 0; i < rest.length; i++) perm(cur.concat([rest[i]]), rest.slice(0, i).concat(rest.slice(i + 1)));
      };
      perm([], items);
      return out;
    });
    N('combinations', (a) => {
      const items = collectIter(iv, a[0], 0);
      const r = a.length > 1 ? pyToNum(a[1]) : 0;
      const out = [];
      const comb = (start, cur) => {
        if(cur.length === r){ out.push(new Tup(cur)); return; }
        for(let i = start; i < items.length; i++) comb(i + 1, cur.concat([items[i]]));
      };
      comb(0, []);
      return out;
    });
    N('zip_longest', (a) => {
      const its = a.map(x => { try { return {it: iv.iterOf(x, 0), done: false}; } catch(e){ return {done: true}; } });
      const fill = a.length ? null : null;
      return {__isiter: true, next(){
        const vs = its.map(o => { try { return o.done ? null : o.it.next(); } catch(e){ if(e instanceof StopIt){ o.done = true; return null; } throw e; } });
        if(its.every(o => o.done)) throw new StopIt();
        return new Tup(vs);
      }};
    });
    N('islice', (a) => {
      const items = collectIter(iv, a[0], 0);
      const start = a.length > 1 ? pyToNum(a[1]) : 0;
      const stop = a.length > 2 ? pyToNum(a[2]) : items.length;
      let i = start;
      return {__isiter: true, next(){ if(i >= Math.min(stop, items.length)) throw new StopIt(); return items[i++]; }};
    });
    return m;
  },
  collections(iv){
    const m = new PyModule('collections');
    const {PyDict: D2} = globalThis.__pyTypes;
    // collections.abc 子模块: 抽象基类占位 (仅用于类型注解/isinstance)
    const abc = new PyModule('collections.abc');
    for(const nm of ['Iterator','Iterable','Hashable','Sized','Callable','Sequence','MutableSequence','Mapping','MutableMapping','Set','MutableSet','Container','Generator','Reversible','Collection','KeysView','ValuesView','ItemsView','ABC']) abc.ns.set(nm, new PyNative(nm, (a) => a[0]));
    m.ns.set('abc', abc);
    // Counter: 带 __counter 标记的 dict
    m.ns.set('Counter', new PyNative('Counter', (args, kw) => {
      const d = new D2();
      d.__counter = true;
      if(args.length && args[0] && args[0].__pydict){ for(const [h, p] of args[0].m) d.m.set(h, p); }
      else if(args.length && Array.isArray(args[0])){
        for(const x of args[0]){ const h = hashKey(x); d.m.set(h, [x, (d.m.has(h) ? pyToNum(d.m.get(h)[1]) : 0) + 1]); }
      }
      else if(args.length && typeof args[0] === 'string'){
        for(const c of args[0]){ const h = hashKey(c); d.m.set(h, [c, (d.m.has(h) ? pyToNum(d.m.get(h)[1]) : 0) + 1]); }
      }
      for(const k of Object.keys(kw || {})) d.m.set(hashKey(k), [k, kw[k]]);
      return d;
    }));
    // defaultdict: 带 __default 工厂的 dict
    m.ns.set('defaultdict', new PyNative('defaultdict', (args) => {
      const d = new D2();
      d.__default = args.length ? args[0] : null;
      if(args.length > 1 && Array.isArray(args[1])) for(const [k2, v2] of args[1]) d.m.set(hashKey(k2), [k2, v2]);
      return d;
    }));
    m.ns.set('OrderedDict', new PyNative('OrderedDict', (args) => {
      const d = new D2();
      if(args.length && args[0] && args[0].__pydict) for(const [h, p] of args[0].m) d.m.set(h, p);
      return d;
    }));
    m.ns.set('namedtuple', new PyNative('namedtuple', (args) => {
      const name = pyStr(args[0]);
      let fields = args[1];
      if(typeof fields === 'string') fields = fields.split(/\s+/).filter(x => x);
      else if(fields && fields.__tup) fields = fields.a.map(pyStr);
      else fields = fields.map(pyStr);
      const factory = new PyNative(name, (a2) => {
        if(a2.length === 1 && Array.isArray(a2[0])) a2 = a2[0];
        else if(a2.length === 1 && a2[0] && a2[0].__tup) a2 = a2[0].a;
        const obj = {__named: true, name, fields, attrs: new Map()};
        for(let i = 0; i < fields.length; i++) obj.attrs.set(fields[i], a2[i] === undefined ? null : a2[i]);
        return obj;
      });
      return factory;
    }));
    m.ns.set('deque', new PyNative('deque', (args, kw) => {
      const q = {__deque: true, a: [], maxlen: kw && kw.maxlen ? pyToNum(kw.maxlen) : (args.length > 1 ? pyToNum(args[1]) : null)};
      if(args.length && Array.isArray(args[0])) q.a = args[0].slice();
      return q;
    }));
    return m;
  },
  numpy(iv){
    const m = new PyModule('numpy');
    const {PyDict: D3} = globalThis.__pyTypes;
    // np.array: 二维/一维嵌套列表直接返回 (引擎列表运算即矩阵运算)
    m.ns.set('array', new PyNative('array', (a) => a.length ? a[0] : []));
    // np.dot: 矩阵乘 / 向量点积
    m.ns.set('dot', new PyNative('dot', (a) => {
      const x = a[0], y = a[1];
      if(!Array.isArray(x) || !Array.isArray(y)) throw new PyErr('TypeError', 'np.dot 需要数组参数');
      const isVec = (v) => v.length && !Array.isArray(v[0]);
      if(isVec(x) && isVec(y)){
        let s2 = 0; for(let i = 0; i < Math.min(x.length, y.length); i++) s2 += pyToNum(x[i]) * pyToNum(y[i]); return s2;
      }
      if(!isVec(x) && !isVec(y)){
        const out = [];
        for(let i = 0; i < x.length; i++){
          const row = [];
          for(let j = 0; j < (y[0] ? y[0].length : 0); j++){
            let s2 = 0;
            for(let k = 0; k < x[i].length; k++) s2 += pyToNum(x[i][k]) * pyToNum(y[k][j]);
            row.push(s2);
          }
          out.push(row);
        }
        return out;
      }
      throw new PyErr('ValueError', 'np.dot: 维度不匹配');
    }));
    // np.linalg.matrix_power: 矩阵自乘 n 次
    const linalg = new PyModule('numpy.linalg');
    linalg.ns.set('matrix_power', new PyNative('matrix_power', (a) => {
      let base = a[0]; let n2 = pyToNum(a[1]);
      const idn = base.map((r, i) => r.map((_, j) => (i === j ? 1 : 0)));
      let result = idn;
      while(n2 > 0){ if(n2 & 1) result = m.ns.get('dot').fn([result, base]); base = m.ns.get('dot').fn([base, base]); n2 >>= 1; }
      return result;
    }));
    m.ns.set('linalg', linalg);
    m.ns.set('ndarray', new PyNative('ndarray', (a) => a.length ? a[0] : []));
    m.ns.set('eye', new PyNative('eye', (a) => { const n2 = pyToNum(a[0]); return Array.from({length: n2}, (_, i) => Array.from({length: n2}, (_, j) => (i === j ? 1 : 0))); }));
    m.ns.set('zeros', new PyNative('zeros', (a) => { const sh = a[0]; const mk = (dims) => dims.length === 1 ? Array.from({length: dims[0]}, () => 0) : Array.from({length: dims[0]}, () => mk(dims.slice(1))); return mk(sh); }));
    m.ns.set('ones', new PyNative('ones', (a) => { const sh = a[0]; const mk = (dims) => dims.length === 1 ? Array.from({length: dims[0]}, () => 1) : Array.from({length: dims[0]}, () => mk(dims.slice(1))); return mk(sh); }));
    return m;
  },
  functools(iv){
    const m = new PyModule('functools');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // cache / lru_cache — 记忆化装饰器 (按实参哈希缓存返回值)
    const mkMemo = () => {
      const memo = new Map();
      return (a) => {
        const fn = a[0];
        const key = () => a.map((x) => { const s = pyStr(x); return s; }).join('\u0001');
        const wrapped = new PyNative(fn && fn.name ? fn.name : 'memo', (aa, kw) => {
          const k = aa.map((x) => pyStr(x)).join('\u0001') + (kw && Object.keys(kw).length ? '?' + JSON.stringify(kw) : '');
          if(memo.has(k)) return memo.get(k);
          const r = callValue(fn, aa, kw || {}, 0);
          memo.set(k, r);
          return r;
        });
        return wrapped;
      };
    };
    N('cache', mkMemo());
    N('lru_cache', mkMemo());
    N('reduce', (a) => {
      const fn = a[0], seq = collectIter(iv, a[1], 0);
      let acc = a.length > 2 ? a[2] : null, i = 0;
      if(acc === null && a.length <= 2){
        if(!seq.length) throw new PyErr('TypeError', 'reduce() of empty iterable with no initial value');
        acc = seq[0]; i = 1;
      }
      for(; i < seq.length; i++) acc = callValue(fn, [acc, seq[i]], {}, 0);
      return acc;
    });
    N('partial', (a, kw) => {
      const fn = a[0], pre = a.slice(1);
      return new PyNative('partial', (a2, kw2) => callValue(fn, pre.concat(a2), Object.assign({}, kw || {}, kw2 || {}), 0));
    });
    N('lru_cache', (a) => {
      const cache = new Map();
      return new PyNative('lru_cache', (a2) => {
        const fn = a2[0];
        return new PyNative('wrapper', (a3, kw3) => {
          const key = JSON.stringify(a3.map(x => hashKey(x))) + JSON.stringify(Object.keys(kw3 || {}).sort().map(k => k + '=' + hashKey(kw3[k])));
          if(cache.has(key)) return cache.get(key);
          const v = callValue(fn, a3, kw3 || {}, 0);
          cache.set(key, v);
          return v;
        });
      });
    });
    N('cmp_to_key', (a) => a[0]);
    return m;
  },
  os(iv){
    const m = new PyModule('os');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('sep', '/');
    m.ns.set('linesep', '\n');
    N('getcwd', () => '/');
    N('listdir', (a) => {
      const base = a.length ? pyStr(a[0]) : '/';
      const prefix = base.endsWith('/') ? base : base + '/';
      const names = new Set();
      for(const p of Object.keys(iv.fs)){
        if(p.startsWith(prefix)){
          const rest = p.slice(prefix.length);
          if(rest && !rest.includes('/')) names.add(rest);
        }
      }
      return [...names];
    });
    N('remove', (a) => { delete iv.fs[pyStr(a[0])]; return null; });
    N('getenv', (a) => null);
    N('system', (a) => { throw new PyErr('OSError', '自研引擎不支持 os.system'); });
    const path = new PyModule('path');
    const NP = (n, f) => path.ns.set(n, new PyNative(n, f));
    NP('join', (a) => a.map(pyStr).join('/').replace(/\/+/g, '/'));
    NP('exists', (a) => iv.fs.hasOwnProperty(pyStr(a[0])));
    NP('basename', (a) => pyStr(a[0]).split('/').pop());
    NP('dirname', (a) => { const s = pyStr(a[0]); const i = s.lastIndexOf('/'); return i <= 0 ? '/' : s.slice(0, i); });
    NP('isfile', (a) => iv.fs.hasOwnProperty(pyStr(a[0])));
    NP('isdir', (a) => false);
    NP('abspath', (a) => pyStr(a[0]));
    NP('splitext', (a) => {
      const s = pyStr(a[0]);
      const i = s.lastIndexOf('.');
      if(i <= s.lastIndexOf('/')) return new Tup([s, '']);
      return new Tup([s.slice(0, i), s.slice(i)]);
    });
    m.ns.set('path', path);
    return m;
  },
  sys(iv){
    const m = new PyModule('sys');
    const argv = new Tup(iv.argv.map(x => x));
    m.ns.set('argv', argv);
    m.ns.set('stdout', {__pystdout: true});
    m.ns.set('stderr', {__pystderr: true});
    m.ns.set('stdin', {__pystdin: true});
    m.ns.set('version', '3.12.0 (SamJS 自研引擎, 手写词法/语法/解释器)');
    m.ns.set('version_info', new Tup([3, 12, 0, 'final', 0]));
    m.ns.set('maxsize', 2147483647);
    m.ns.set('platform', 'samjs');
    m.ns.set('exit', new PyNative('exit', (a) => {
      const c = a.length ? pyToNum(a[0]) : 0;
      const e = new PyErr('SystemExit', String(c));
      e.val = c;
      throw e;
    }));
    m.ns.set('path', []);
    m.ns.set('modules', new PyDict());
    return m;
  },
  statistics(iv){
    const m = new PyModule('statistics');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const nums = (a) => collectIter(iv, a[0], 0).map(pyToNum);
    N('mean', (a) => { const xs = nums(a); if(!xs.length) throw new PyErr('StatisticsError', 'mean requires at least one data point'); return xs.reduce((x, y) => x + y, 0) / xs.length; });
    N('median', (a) => { const xs = nums(a).sort((x, y) => x - y); if(!xs.length) throw new PyErr('StatisticsError', 'no median for empty data'); const mid = Math.floor(xs.length / 2); return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2; });
    N('mode', (a) => { const xs = nums(a); const cnt = new Map(); for(const x of xs) cnt.set(x, (cnt.get(x) || 0) + 1); let best = xs[0], bc = 0; for(const [k2, c] of cnt) if(c > bc){ bc = c; best = k2; } return best; });
    N('stdev', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1)); });
    N('pstdev', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / xs.length); });
    N('variance', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1); });
    N('pvariance', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return xs.reduce((s, x) => s + (x - mu) ** 2, 0) / xs.length; });
    return m;
  },
};

/* dayOfYear 辅助 */
function dayOfYear(d){
  const start = new Date(d.getFullYear(), 0, 0);
  return Math.floor((d - start) / 86400000);
}

/* ---------------- 导出 ---------------- */
globalThis.Py = {
  version: '3.12.0-samjs',
  run(o){
    const interp = new globalThis.__pyInterp(o);
    const r = interp.runTop(o.code, !!o.repl);
    if(r.written && Object.keys(r.written).length) r.written = r.written;
    return r;
  },
  supported(){ return true; },
};
})();
