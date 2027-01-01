// ═══════════════ lingxi/miniprogram/utils/pysam_engine.js ═══════════════
// [v1.21.18] SamJS 自研 Python 引擎（github.com/samaidev/samwebos samjs3/py.js
// 移植版）——替换 v1.17.35 起的自研 pyjs 四件（pyjs/pyjs_interp/pyjs_methods/
// pyjs_modules，共 196KB）为 samjs 引擎（181KB，能力更全：match 语句/装饰器/
// 异常链/完整 f-string/bytes/numpy/heapq/statistics 等）。
// 本文件三处 [sznm] 补丁：①Interp 步数预算（防死循环卡死主线程）②eval 入口
// tick ③importModule 本地 .py 兜底（wsLoader 桥）。其余 100% 上游原样。
// 上游同步：更新时重跑 scripts/integrate_pysam.py。
/* eslint-disable */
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
// [v1.21.71] SystemExit 统一构造：sys.exit()/exit()/quit() 共用一套归一
// 规则——数字=退出码；None/无参=0；其它（字符串）=消息原样 + 退出码 1。
// 此前统一走 pyToNum，sys.exit('done') 会先抛 TypeError，外层再也看不到
// SystemExit（CPython 里这是合法写法，消息打到 stderr、退出码 1）。
globalThis.__pyMkSystemExit = function mkSystemExit(args){
  if(!args || !args.length){ const e = new PyErr('SystemExit', '0'); e.val = 0; return e; }
  const v = args.length ? args[0] : null;
  if(typeof v === 'number'){ const e = new PyErr('SystemExit', String(v)); e.val = v; return e; }
  if(v === null || v === undefined || (v && (v.__none || v.__nonetype))){ const e = new PyErr('SystemExit', '0'); e.val = 0; return e; }
  const e = new PyErr('SystemExit', typeof v === 'string' ? v : pyStr(v));
  e.val = 1;
  return e;
}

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
      // [v1.21.56] 允许 Python 的尾点浮点写法：0. / 1. / 2.e3
      // （此前必须有点后数字，'0.' 直接报「需要 NAME 但遇到 undefined」）
      {
        const nx = src[i + 1] || '';
        const expAhead = (nx === 'e' || nx === 'E') && /[0-9+-]/.test(src[i + 2] || '');
        const dotOK = src[i] === '.' && (/[0-9]/.test(nx) || nx === '' || expAhead || !/[A-Za-z_.]/.test(nx));
        if(dotOK){
          isFloat = true; s += '.'; i++;
          while(i < src.length && /[0-9_]/.test(src[i])){ s += src[i]; i++; }
        }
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
        // [v1.21.43] 相对导入：from . import x / from ..pkg import y /
        // from .mod import f（此前直接 SyntaxError——site-packages 包里
        // __init__.py 的 from . import helper 首行即崩，用户实拍）。
        let level = 0;
        while(at('.')){ next(); level++; }
        while(at('...')){ next(); level += 3; }
        let mod = '';
        if(at('NAME')) mod = parseDottedName();
        if(level === 0 && !mod) err('语法错误: from 后需要模块名', t.line);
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
        return {t: 'from', mod, names, level, line: t.line};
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
    // [v1.21.70] lambda 支持 **kwargs（此前 `lambda x, **kw: ...` 直接 SyntaxError）
    while(at('NAME') || at('*') || at('**')){
      if(at('**')){ next(); const n = expect('NAME').v; params.push({name: n, def: null, dstar: true}); break; }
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
        // [v1.21.55] 多维下标 / 元组下标：a[i, j]、a[:, 1]、a[1:3, ::2]、a[...]
        // 旧实现只认「单表达式」或「单切片」，m[:, 1] 直接把冒号后半段当
        // 表达式解析 → 「意外的 undefined」SyntaxError（量化代码高频式）。
        const items = [];
        let sawComma = false;
        while(!at(']')){
          if(at(',')){ next(); sawComma = true; continue; }
          const it = {start: null, stop: null, step: null, isSlice: false, ellipsis: false, line};
          if(at('...')){ next(); it.ellipsis = true; }
          else {
            if(!at(':')) it.start = parseExpr();
            if(at(':')){
              it.isSlice = true; next();
              if(!at(']') && !at(':') && !at(',')) it.stop = parseExpr();
              if(at(':')){ next(); if(!at(']') && !at(',')) it.step = parseExpr(); }
            }
          }
          items.push(it);
          if(at(',')){ next(); sawComma = true; continue; }
          break;
        }
        expect(']');
        if(!sawComma && items.length <= 1){
          const it = items[0] || {start: null, stop: null, step: null, isSlice: false};
          e = it.isSlice ? {t: 'slice', o: e, start: it.start, stop: it.stop, step: it.step, line}
                         : {t: 'index', o: e, i: it.start, line};
        } else {
          e = {t: 'tupleidx', o: e, items, line};
        }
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
        // [v1.21.65] 字典解包字面量 {**a, 'k': v}：spread 项用 [null, expr] 表示
        if(at('**')){
          const a2 = [];
          while(true){
            if(at('**')){ next(); a2.push([null, parseExpr()]); }
            else { const kk = parseExpr(); expect(':'); a2.push([kk, parseExpr()]); }
            if(at(',')){ next(); if(at('}')) break; continue; }
            break;
          }
          expect('}');
          return {t: 'dict', a: a2, line: t.line};
        }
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
            if(at('**')){ next(); a.push([null, parseExpr()]); continue; }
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
        // [v1.21.44] 上游同步：自文档表达式 f'{x=}' → "x=" + repr(x)
        // （尾部 '=' 且前一字符非比较符；有 spec 时按 spec 格式化）
        let dbgText;
        {
          const trimmed = expr.replace(/\s+$/, '');
          if(trimmed.endsWith('=') && !/[=!<>+]$/.test(trimmed.slice(0, -1))){
            dbgText = expr.slice(0, expr.lastIndexOf('=')) ;
            expr = dbgText.trim();
            dbgText = dbgText + '=';
          }
        }
        parts.push({expr, spec, conv, dbgText});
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
  skipNew();
  const prog = parseProgram();
  return prog;
}

globalThis.__pyLex = lexPy;
// [v1.21.44] strToBytes 导出修正：原导出语句误置于 parsePy 函数体内
// （死代码），第 2/3 部分解构得 undefined——hashlib/hmac/zipfile 全受
// 影响。此处独立实现 UTF-8 编码（与 parsePy 内部版本逐字节一致）。
globalThis.__pyStrToBytes = function strToBytes(s){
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
};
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
// except Exception 兜底对它们全部失效（实盘脚本必炸）。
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
// 子名 → 直接父名数组（多父累积）。[v1.21.46] 此前该表把「父→子」直接当
// 「子→[父]」写入后又被当父表遍历，语义混淆导致层级链根本没建起来。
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

function typeName(v){
  if(v === null || v === undefined) return 'NoneType';
  if(typeof v === 'boolean') return 'bool';
  if(typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  if(typeof v === 'string') return 'str';
  if(v && v.__ndarray) return 'ndarray'; // [v1.21.55]
  if(Array.isArray(v)) return 'list';
  if(v && v.__tup) return 'tuple';
  if(v && v.__pydict) return 'dict';
  if(v && v.__pyset) return 'set';
  if(v && v.__tb) return 'traceback';   // [v1.21.73] type(tb).__name__ == 'traceback'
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
  // [v1.21.45] __pyobj__ 宿主对象哈希（enum 成员 __hash__ / 对象恒等）
  if(v && v.__pyobj__){
    if(v.__hash__ && v.__hash__.__native) return 'h:' + pyStr(callValue(v.__hash__, [], {}, 0));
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
  // [v1.21.55] ndarray 相等：返回布尔数组（numpy 语义）
  if(a && a.__ndarray && a.__eq__) return callValue(a.__eq__, [b], {}, 0);
  if(b && b.__ndarray && b.__eq__) return callValue(b.__eq__, [a], {}, 0);
  // [v1.21.45] __pyobj__ 宿主对象相等（Fraction/Decimal 等）
  if(a && a.__pyobj__ && a.__eq__ && a.__eq__.__native) return pyTruth(callValue(a.__eq__, [b], {}, 0));
  if(b && b.__pyobj__ && b.__eq__ && b.__eq__.__native) return pyTruth(callValue(b.__eq__, [a], {}, 0));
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
  // [v1.21.45] __pyobj__ 宿主对象真值
  if(v && v.__pyobj__){
    if(v.__bool__ && v.__bool__.__native) return pyTruth(callValue(v.__bool__, [], {}, 0));
    if(v.__len__){
      if(v.__len__.__native) return pyToNum(callValue(v.__len__, [], {}, 0)) > 0;
      if(typeof v.__len__ === 'function') return pyToNum(v.__len__()) > 0;
    }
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
  // [v1.21.45] __pyobj__ 宿主对象转数字（Decimal/Fraction __float__/__int__）
  if(v && v.__pyobj__){
    const f = (v.__int__ && v.__int__.__native) ? v.__int__ : ((v.__float__ && v.__float__.__native) ? v.__float__ : ((v.__index__ && v.__index__.__native) ? v.__index__ : null));
    if(f) return pyToNum(callValue(f, [], {}, 0));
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
  // 此前 binop/pyEq/ordCmp 里 lookupClass 拿到 PyNative 后直接
  // callValue([operand]) —— self 丢失 → dunder 实现里读不到实例
  // （datetime 算术/比较全崩的根因之一）。
  if(fn instanceof PyNative) return new PyNative(fn.name, (a, kw) => fn.fn([inst].concat(a || []), kw));
  return fn;
}
function getAttr(obj, name, iv){
  // [v1.21.46] 异常实例的 __cause__/__context__/__suppress_context__ 恒可读
  // （无则 None）——raise X from e 之外，库里的 e.__cause__ 直取不该崩
  if(obj && obj.__pyinst && (name === '__cause__' || name === '__context__' ||
     name === '__suppress_context__' || name === '__traceback__')){
    if(obj.attrs.has(name)) return obj.attrs.get(name);
    if(name === '__suppress_context__') return false;
    return null;
  }
  // [v1.21.44] PyNative 可挂属性（上游同步：chain.from_iterable 等命名空间成员）
  if(obj && obj.__native && obj.attrs && obj.attrs.has(name)) return obj.attrs.get(name);
  // [v1.21.44] __pyobj__ 宿主对象（zipfile/hmac/http 工厂产物）：
  // PyNative 成员直返，普通字段直读
  if(obj && obj.__pyobj__){
    if(Object.prototype.hasOwnProperty.call(obj, name)){
      const v = obj[name];
      if(v !== undefined) return v;
    }
    throw new PyErr('AttributeError', "object has no attribute '" + name + "'");
  }
  // [v1.21.21] 通用 __class__（实例→类对象；类→元类名 'type'）——
  // print(x.__class__.__name__) 是 AI 生成代码的调试惯用式。
  if(name === '__class__'){
    if(obj && obj.__pyinst) return obj.cls;
    if(obj && obj.__cls) return obj.__cls;   // [v1.21.73] 容器子类实例
    if(obj && obj.__pyclass) return 'type';
  }
  // [v1.21.73] 内建容器子类（原生数组/PyDict/PySet + __cls）：先查用户类，
  // 命中即按实例方法绑定；未命中继续走下面的内建方法分派（list.append 等）
  if(obj && obj.__cls && (Array.isArray(obj) || obj.__pydict || obj.__pyset)){
    const m0 = lookupClass(obj.__cls, name);
    if(m0 !== null){
      if(m0 instanceof PyFunc){
        if(m0.__staticmethod) return m0;
        if(m0.__classmethod) return new PyNative(name, (a, kw) => callValue(m0, [obj.__cls].concat(a), kw || {}, 0));
        return new PyBound(obj, m0);
      }
      if(m0 instanceof PyNative) return new PyNative(name, (a, kw) => m0.fn([obj].concat(a), kw));
      if(m0 && m0.__property) return m0.fget ? callValue(m0.fget, [obj], {}, 0) : null;
      return m0;
    }
  }
  if(obj && obj.__pyinst){
    if(obj.attrs.has(name)) return obj.attrs.get(name);
    const m = lookupClass(obj.cls, name);
    if(m !== null){
      // [v1.21.55] staticmethod 不绑 self；classmethod 绑到类；property 调 fget
      if(m instanceof PyFunc){
        if(m.__staticmethod) return m;
        if(m.__classmethod) return new PyNative(name, (a, kw) => callValue(m, [obj.cls].concat(a), kw || {}, 0));
        return new PyBound(obj, m);
      }
      if(m instanceof PyNative) return new PyNative(name, (a, kw) => m.fn([obj].concat(a), kw)); // 类方法原生函数自动绑定 self
      if(m && m.__property) return m.fget ? callValue(m.fget, [obj], {}, 0) : null;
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
      if(c.ns.has(name)){
        const m = c.ns.get(name);
        if(m instanceof PyFunc) return new PyBound(obj.inst, m);
        // [v1.21.73] 内建方法的 super() 也必须绑 self：此前直接 return m，
        // super().__init__(x) 的 x 被当成 self → 内容丢失（L 是空表）
        if(m instanceof PyNative) return new PyNative(name, (a, kw) => m.fn([obj.inst].concat(a || []), kw));
        return m;
      }
      c = c.base;
    }
    throw new PyErr('AttributeError', "'super' object has no attribute '" + name + "'");
  }
  if(obj && obj.__pymod){
    // [v1.21.43] 模块 dunder：__name__ 全限定名；__package__ 包上下文
    // （包自身=全名，普通模块=父包名）——相对导入解析的依据。
    if(name === '__name__') return obj.name;
    if(name === '__package__'){
      if(obj.__ispkg) return obj.name;
      const di = obj.name.lastIndexOf('.');
      return di > 0 ? obj.name.slice(0, di) : '';
    }
    if(name === '__file__') return (obj.name.replace(/\./g, '/')) + (obj.__ispkg ? '/__init__.py' : '.py');
    if(obj.ns.has(name)) return obj.ns.get(name);
    // [v1.21.43] 子模块属性兜底：import pkg.sub 后 pkg.sub 可见（引擎
    // importModule 已注册 modCache；此处按全名查缓存并挂回 ns）
    if(iv && iv.modCache && iv.modCache.has(obj.name + '.' + name)){
      const sm = iv.modCache.get(obj.name + '.' + name);
      obj.ns.set(name, sm);
      return sm;
    }
    throw new PyErr('AttributeError', "module '" + obj.name + "' has no attribute '" + name + "'");
  }
  if(obj && obj.__pyclass){
    if(obj.ns.has(name)){
      const cv = obj.ns.get(name);
      // [v1.21.55] classmethod：经类访问时绑到类自身
      if(cv instanceof PyFunc && cv.__classmethod)
        return new PyNative(name, (a, kw) => callValue(cv, [obj].concat(a), kw || {}, 0));
      return cv;
    }
    if(obj.base){ const m = lookupClass(obj.base, name); if(m !== null) return m; }
    // [v1.21.21] 内置类 __name__（str/int/list...）：AI 生成代码高频用
    // type(x).__name__/str.__name__，此前「type object 'str' has no
    // attribute '__name__'」（用户实拍报错）。
    if(name === '__name__') return obj.name;
    if(name === '__base__') return obj.base || null;
    // [v1.21.46] __mro__ / __dict__ 此前是恒 null 的占位（len()/in 直接 TypeError）
    if(name === '__mro__'){
      const chain = []; let c = obj; let g = 0;
      while(c && g++ < 32){ chain.push(c); c = c.base || null; }
      return chain;
    }
    if(name === '__dict__'){
      const d = new PyDict();
      for(const [k, v] of obj.ns) d.m.set(hashKey(k), [k, v]);
      return d;
    }
    if(name === '__qualname__') return obj.name;
    if(name === '__doc__') return obj.ns.has('__doc__') ? obj.ns.get('__doc__') : null;
    if(name === '__bases__') return obj.base ? [obj.base] : [];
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
  // [v1.21.45] __pyobj__ 宿主对象属性写（argparse ns / threading 等）
  if(obj && obj.__pyobj__){ obj[name] = val; return; }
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
  // [v1.21.45] __pyobj__ 宿主对象 repr
  if(v && v.__pyobj__){
    const rm = (v.__repr__ && v.__repr__.__native) ? v.__repr__ : ((v.__str__ && v.__str__.__native) ? v.__str__ : null);
    if(rm){ const s = callValue(rm, [], {}, null); return typeof s === 'string' ? s : pyStr(s); }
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
  // [v1.21.45] __pyobj__ 宿主对象 str（UUID/Decimal/Fraction/Path 等）
  if(v && v.__pyobj__){
    const sm = (v.__str__ && v.__str__.__native) ? v.__str__ : ((v.__repr__ && v.__repr__.__native) ? v.__repr__ : null);
    if(sm){ const s = callValue(sm, [], {}, null); return typeof s === 'string' ? s : pyStr(s); }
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
    // [v1.21.66] fsShared/touchedShared：exec 子解释器必须与主解释器共用同一文件表。
    // 此前 exec 传 fs: iv.fs，但构造里 Object.assign({}, ...) 是深一层拷贝 →
    // 子解释器里写的文件外层看不见（os.replace 报 FileNotFoundError、原子写只剩 .tmp）。
    this.fs = o.fsShared ? o.fsShared : Object.assign({}, o.fs || {});
    this.fsTouched = o.touchedShared ? o.touchedShared : {};
    // [v1.21.96] 删除清单：os.remove/os.rmdir/os.rename 删掉的工作区文件必须
    // 上报宿主，否则文件库（会话工作目录）里那条还在，下一轮 buildFsMap 又把它
    // 预载回来 —— 用户看到的就是「删了不报错，文件还在」。
    this.fsDeleted = o.deletedShared ? o.deletedShared : [];
    // [v1.21.99] 音频：Python 侧只发事件，真的播放在页面（wx.createInnerAudioContext）。
    // 事件→页面→回写状态(musicState)，模型可 audio.status(id) 查，别靠猜。
    this.__audio = o.audioShared ? o.audioShared : { events: [], seq: 0, states: {} };
    // [sznm] 步数预算（防 while True 卡死手机主线程；50M 步≈30-60s 上限）
    this.stepBudget = (o.stepBudget === undefined ? Infinity : o.stepBudget);
    this.steps = 0;
    // [sznm] 宿主注入位：NeedNetSig 挂起信号类 + 本地模块加载器
    this.NeedNetSig = o.NeedNetSig || null;
    this.wsLoader = o.wsLoader || null;
    this.replMode = !!o.repl;
    this.session = o.session || null;
    this.depth = 0;
    this.currentErr = null;
    // [v1.21.58] traceback 行号支持：活动调用栈 + 当前执行行 + 源码行表
    this.tb = [];          // [{func, line}] 由 callValue 压/弹
    this.curLine = 0;      // 当前正在执行的语句行号
    this.srcLines = [];    // 源码按行切分，用于 traceback 回显源码行
    // [v1.21.43] modCache 可由宿主传入共享（本地模块子解释器与主解释器
    // 同缓存——circ_a↔circ_b 循环导入此前各自缓存互不见 → 无限递归）
    this.modCache = o.modCache || new Map();
    // [v1.21.60] sys.modules：真表（用户/插件自注册模块的落地处）
    this.sysMods = o.sysMods || new PyDict();
    // [v1.21.61] 真 sys.path：import 时按目录扫描工作区
    // '' = 工作区根；plugins = 用户插件目录；site-packages = py_install 装的包
    this.sysPath = (o.sysPath && o.sysPath.length) ? o.sysPath.slice() : ['', 'plugins', 'site-packages'];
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

  // [v1.21.74] 常驻任务单次执行（svc 任务表的驱动单元）。
  // 与 runTop 的区别：不解析源码、复用现有函数对象、预算收紧到 120 万步
  // （≈0.3s），因为 tick 每 500ms 一次，任务函数一旦死循环就会把主线程拖死。
  callTask(fn, args){
    const sSteps = this.steps, sBudget = this.stepBudget;
    const sInTask = this.__inTask, sLine = this.curLine;
    const sTb = this.tb.slice(), sSrc = this.srcLines;
    this.steps = 0;
    this.stepBudget = Math.min(sBudget > 0 ? sBudget : 1200000, 1200000);
    this.__inTask = true;
    this.tb.length = 0;
    try {
      // [v1.21.90] 支持传参：3D 场景的 tap(x,y) / swipe(dx,dy) 回调要坐标
      callValue(fn, Array.isArray(args) ? args : [], {}, 0);
      return { ok: true };
    } catch(e){
      // [v1.21.74] 任务里发网络：requests 依赖宿主异步取数（NeedNetSig 挂起重放），
      // tick 是同步的单次调用，接不住重放 → 明确指路，而不是吐 [object Object]
      if(e && (e.__neednet || (this.NeedNetSig && e instanceof this.NeedNetSig))){
        return { ok: false, neednet: true, error: '常驻任务里不能直接发网络请求'
          + '（requests 需要宿主异步取数后整段重放，只在 python_exec 里可用）。'
          + '请在 python_exec 里先把数据取回来存进变量/文件，任务里只做本地计算整理。' };
      }
      let msg;
      try {
        msg = (e && e.__pyerr && typeof this.tbText === 'function') ? this.tbText(e)
          : (String((e && e.type) || 'Error') + ': ' + String((e && e.msg) || (e && e.message) || e));
      } catch(e2){ msg = String((e && e.message) || e); }
      return { ok: false, error: msg };
    } finally {
      this.steps = sSteps; this.stepBudget = sBudget;
      this.__inTask = sInTask; this.curLine = sLine;
      this.srcLines = sSrc;
      this.tb.length = 0;
      for(let i = 0; i < sTb.length; i++) this.tb.push(sTb[i]);
    }
  }

  runTop(code, isReplBlock, srcName){
    // [v1.21.58] 保存源码行表（traceback 回显用）
    // [v1.21.78] srcName：traceback 里的文件名（此前一律 <string>，跑
    // liveapp 脚本报错时看不出是哪个文件、行号也对不上源文件）
    // [v1.21.89] 不继承上一次的 srcName：python_exec 报错时曾显示成上一次
    // liveapp 的文件名（File "apps/racer3d/main.py", line 8），把人引到无关代码。
    this.srcName = srcName || '<python_exec>';
    this.srcLines = String(code == null ? '' : code).split('\n');
    this.curLine = 0;
    this.tb.length = 0;
    let prog;
    try { prog = parsePy(lexPy(code)); }
    catch(e){
      if(e instanceof LexErr){
        // [v1.21.58] 语法错误也回显出错源码行
        const ln = e.line || 1;
        const stx = this.srcLineText(ln);
        return {ok: false, code: 1, error: '  File "' + (this.srcName || '<string>') + '", line ' + ln + '\n'
          + (stx ? '    ' + stx + '\n' : '')
          + (e.msg.startsWith('invalid') || e.msg.startsWith('unindent') ? 'IndentationError: ' : 'SyntaxError: ') + e.msg + '\n'};
      }
      throw e;
    }
    if(this.session && isReplBlock && this.session.env){ this.modEnv = this.session.env; }
    else {
      this.modEnv = new Env(null);
      this.builtinsEnv = new Env(null);
      globalThis.__pyInstallBuiltins(this, this.builtinsEnv);
      // [v1.21.43] 本地模块子解释器：__modInit 预置模块身份（相对导入/
      // __main__ guard 依据）；普通执行仍是 __main__
      if(this.__modInit){
        this.builtinsEnv.setLocal('__name__', this.__modInit.name);
        this.builtinsEnv.setLocal('__package__', this.__modInit.package);
      } else {
        this.builtinsEnv.setLocal('__name__', '__main__');
      }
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
      return {ok: true, code: 0, written: this.fsTouched, deleted: this.fsDeleted};
    } catch(e){
      this.captureTb(e);   // [v1.21.58] 顶层语句错误也要带行号
      return this.formatError(e);
    }
  }

  // [v1.21.63] 统一 traceback 文本生成（formatError / traceback.format_exc 共用）
  tbText(e){
    if(!(e instanceof PyErr)){
      if(e && e.__pyinst) return 'Traceback (most recent call last):\n' + pyStr(e.__class__ && e.__class__.name || e.cls && e.cls.name || 'Exception') + ': ' + pyStr(e) + '\n';
      return 'Traceback (most recent call last):\n' + String((e && e.message) || e) + '\n';
    }
    let tn = typeof e.type === 'string' ? e.type : (e.type && e.type.name) || 'Exception';
    let lines = 'Traceback (most recent call last):\n';
    for(const fr of (e.tb || [])){
      lines += '  File "' + (fr.file || '<string>') + '", line ' + fr.line + (fr.func ? ', in ' + fr.func : '') + '\n';
      const src = (fr.line ? this.srcLineText(fr.line) : null);
      // [v1.21.64] 与 CPython 一致：源码行去原缩进后前置 4 空格
      //（此前原缩进 + 4 空格 → 8 空格，层级看着像多嵌了一层）
      if(src) lines += '    ' + String(src).replace(/^\s+/, '') + '\n';
    }
    let emsg = e.msg || '';
    if(tn === 'KeyError' && emsg && !/^['\"]/.test(emsg)) emsg = "'" + emsg + "'";
    lines += tn + ': ' + emsg + '\n';
    return lines;
  }

  formatError(e){
    // [sznm] NeedNetSig（requests 重放挂起）不是 Python 异常——原样上抛，
    // 由宿主（pysam/pysandbox 重放循环）捕获处理
    if(e && e.__neednet) throw e;
    // [v1.21.66] rethrow：exec 的子解释器不能把异常吞成 {ok:false, error}，
    // 否则 sys.exit(0) / raise Xxx 会被 exec 重新包成 RuntimeError 字符串，
    // 外层 except SystemExit / except ValueError 全部失效。原样冒泡。
    if(this.rethrow) throw e;
    if(e instanceof RetS) return {ok: true, code: 0, written: this.fsTouched, deleted: this.fsDeleted};
    if(e instanceof LexErr){
      return {ok: false, code: 1, error: '  File "' + (this.srcName || '<string>') + '", line ' + (e.line || 1) + '\nSyntaxError: ' + e.msg + '\n'};
    }
    if(e instanceof PyErr){
      // [v1.21.71] SystemExit 不是错误：CPython 里它是「进程退出」，不打
      // traceback，只给退出码。此前走通用分支 → 顶层返回
      // {ok:false, error:"...SystemExit: 0"}，宿主只能把字符串当错误，
      // 退出码得靠解析文本（用户实测踩到）。现在结构化返回 exitCode。
      const tn0 = typeof e.type === 'string' ? e.type : (e.type && e.type.name) || 'Exception';
      if(tn0 === 'SystemExit'){
        const raw0 = String(e.msg == null ? '' : e.msg).trim();
        let exitCode = 0;
        if(raw0 !== ''){
          exitCode = /^-?\d+$/.test(raw0) ? parseInt(raw0, 10)
            : (e.val !== undefined && e.val !== null && typeof e.val === 'number' ? e.val : 1);
        }
        return {ok: false, code: exitCode, exitCode: exitCode, systemExit: true,
          error: 'SystemExit: ' + (raw0 === '' ? '0' : raw0) + '\n', written: this.fsTouched, deleted: this.fsDeleted};
      }
      return {ok: false, code: 1, error: this.tbText(e), written: this.fsTouched, deleted: this.fsDeleted};
    }
    // [v1.21.21] JS 运行时崩（非 Python 语义错误）：压栈出手机语义——
    // 真机栈是微信运行时混淆名（d.fn/appservice.app.js:148）对用户和
    // 模型都无意义，只保留 JS 消息本体 + 一行指引。
    return {ok: false, code: 1, error: '引擎内部错误: ' + (e && e.message || e) + '\n（非源码语法问题，重试通常无效；请简化代码或改用其他实现）\n', written: this.fsTouched, deleted: this.fsDeleted};
  }

  /* --- 语句执行 --- */
  exec(st, env){
    // [v1.21.58] 每条语句执行前记录行号（traceback 定位）
    if(st && st.line) this.curLine = st.line;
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
        // 导致函数内 `class B(A)` 查不到同作用域的局部类 A
        //（NameError: name 'A' is not defined）。
        const base = st.bases.length ? this.eval(st.bases[0], env) : null;
        if(base && !(base instanceof PyClass)) throw new PyErr('TypeError', '类基类必须是类对象');
        const cls = new PyClass(st.name, base && base.__pyclass ? base : null);
        // 类体作用域父链：当前帧（可读到外层局部）→ 全局
        const cenv = new Env(env);
        cenv.v.set('__name__', st.name);
        this.execBlock(st.body, cenv);
        for(const [k2, v2] of cenv.v) if(v2 instanceof PyFunc) v2.__inClass = cls; // super() 支持
        cls.ns = cenv.v;
        // [v1.21.45] 类装饰器（@dataclass/@unique 等）——参照 def 路径
        let clsVal = cls;
        if(st.decos && st.decos.length){
          for(const d of st.decos){
            const dv = this.eval(d, env);
            clsVal = callValue(dv, [clsVal], {}, 0) || clsVal;
          }
        }
        env.setGlobalAware(st.name, clsVal, this.modEnv);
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
          // [v1.21.46] except 块里绑定的 e 可能是 PyErr 信号（e.val 为实例），
          // 统一归一成 PyInstance 再挂 __cause__
          if(cv && cv.__pyerr && !cv.__pyinst) cv = (cv.val && cv.val.__pyinst) ? cv.val : this.excInstance(cv);
          if(cv && cv.__pyerr && cv.__pyinst) cv = cv.val;
          errObj.cause = (cv && cv.__pyinst) ? cv : this.excInstance(this.makeExc(cv, st.line));
          errObj.suppressContext = true;
          // except 块绑定的是 e.val（原始实例），cause 必须同时写进该实例
          if(v && v.__pyinst){
            v.attrs.set('__cause__', errObj.cause);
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
                  // [v1.21.43] except as e 绑真实异常实例：内建异常引擎内部
                  // 是 PyErr 信号对象（非 PyInstance）——此前直接绑信号，
                  // type(e).__name__ 得 'object'、e.args 缺失（AI 调试惯用式
                  // 全崩）。现在按需包装成对应内建异常类的实例。
                  if(ex.name){
                    // [v1.21.65] 只有「真异常实例」才直接绑定；sys.exit(3) 这类
                    // e.val 是普通标量（int/str），绑标量会让 e.code / e.args 全崩
                    //（此前 except SystemExit as e 的 e 就是个 int）
                    const v0 = e.val;
                    const isInst = !!(v0 && (v0.__pyinst || (v0.__pyclass) ||
                      (v0.__pyobj__ && !v0.__pyerr)));
                    const bindVal = isInst ? v0 : this.excInstance(e);
                    // [v1.21.73] raise 时带的原始实例（用户自己 new 的异常）
                    // 不会过 excInstance → 这里补挂 tb，否则 e.__traceback__ 恒 None
                    if(bindVal && bindVal.__pyinst && e.tb && e.tb.length && !bindVal.attrs.has('__traceback__')){
                      bindVal.attrs.set('__traceback__', this.mkTbChain(e.tb));
                    }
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
          const bindM = (x) => (obj && obj.__pyobj__) ? x : ((x instanceof PyFunc || x instanceof PyNative) && !(x.__staticmethod) ? new PyBound(obj, x) : x);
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
            else if(o && o.__pydict){ const h = hashKey(k); if(!o.m.has(h)) throw new PyErr('KeyError', pyRepr(k)); o.m.delete(h); }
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
        if(st.as){
          env.setGlobalAware(st.as, mod, this.modEnv);
        } else {
          // [v1.21.43] CPython 语义：import a.b.c 绑定根包 a（此前绑 a 但
          // a.ns 无 b → a.b 属性崩）。importModule 已把子模块挂进父 ns。
          const rootName = st.mod.split('.')[0];
          const root = rootName === st.mod ? mod : this.importModule(rootName, st.line);
          env.setGlobalAware(rootName, root, this.modEnv);
        }
        return;
      }
      case 'from': {
        // [v1.21.43] 相对导入解析：level 个点从当前模块 __package__ 上溯
        let full = st.mod || '';
        if(st.level){
          let pkg = null;
          try { pkg = env.get('__package__'); } catch(eP){ pkg = null; }
          if(pkg === null || pkg === undefined) pkg = '';
          pkg = String(pkg);
          if(!pkg) throw new PyErr('ImportError', 'attempted relative import with no known parent package');
          const parts = pkg.split('.');
          const up = st.level - 1;
          if(up > parts.length) throw new PyErr('ImportError', 'attempted relative import beyond top-level package');
          const base = up ? parts.slice(0, parts.length - up).join('.') : pkg;
          full = base + (full ? '.' + full : '');
        }
        const mod = this.importModule(full, st.line);
        for(const [n, as] of st.names){
          if(n === '*'){
            for(const [k, v] of mod.ns) if(!k.startsWith('_')) env.setGlobalAware(k, v, this.modEnv);
            continue;
          }
          if(!mod.ns.has(n)){
            // [v1.21.43] from pkg import sub：sub 是子模块文件而非属性时
            // 尝试导入 pkg.sub（CPython 语义），成功则同时挂到父包 ns。
            let sm = null;
            try { sm = this.importModule(full + '.' + n, st.line); } catch(eS){ sm = null; }
            if(sm){ mod.ns.set(n, sm); env.setGlobalAware(as || n, sm, this.modEnv); continue; }
            throw new PyErr('ImportError', "cannot import name '" + n + "' from '" + full + "'");
          }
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
    // [v1.21.58] 最内层 execBlock 先于 callValue 的 finally 弹栈执行 →
    // 在此快照活动调用栈，异常才带得出行号（此前 tb 恒空）
    try {
      for(const s of body) this.exec(s, env);
    } catch(e){
      this.captureTb(e);
      throw e;
    }
  }

  // [v1.21.58] 把当前活动调用栈快照进 PyErr
  captureTb(e){
    if(!(e instanceof PyErr) || e.__tbOk) return;
    e.__tbOk = true;
    const frames = [];
    const n = this.tb.length;
    // 每个栈帧的 line = 该帧内“正在执行的那一行”：内层帧的调用点行号
    // （tb[i+1].line），最内层用 curLine；模块层用 tb[0].line
    if(n > 0) frames.push({file: this.srcName || '<string>', func: '<module>', line: this.tb[0].line || 1});
    for(let i = 0; i < n; i++){
      const fr = this.tb[i];
      const isTop = (i === n - 1);
      frames.push({file: this.srcName || '<string>', func: fr.func || '<module>',
                   line: isTop ? (this.curLine || fr.line || 1) : (this.tb[i + 1].line || fr.line || 1)});
    }
    if(!frames.length) frames.push({file: this.srcName || '<string>', func: '<module>', line: this.curLine || 1});
    e.tb = frames;
  }

  // [v1.21.58] 取源码第 n 行（traceback 回显）
  srcLineText(n){
    const t = this.srcLines[n - 1];
    if(t === undefined) return null;
    const s2 = String(t).replace(/\t/g, '    ').replace(/\s+$/, '');
    if(!s2.trim()) return null;
    return s2;
  }

  tryAttr(obj, name){
    if(obj && obj.__pyinst){ const m = lookupClass(obj.cls, name); return m; }
    // [v1.21.44] __pyobj__ 宿主对象（zipfile/hmac proxy）dunder 直取——
    // with zipfile.ZipFile(...) as z 的 __enter__/__exit__ 走此路
    if(obj && obj.__pyobj__ && obj[name] && obj[name].__native) return obj[name];
    return null;
  }

  // [v1.21.43] PyErr 信号 → Python 异常实例（except as e / raise 链用）
  excInstance(e){
    if(e && e.__pyinst) return e;
    if(!(e && e.__pyerr)) return e;
    const tn = typeof e.type === 'string' ? e.type : (e.type && e.type.name) || 'Exception';
    let cls = null;
    try { cls = this.builtinsEnv ? this.builtinsEnv.get(tn) : null; } catch(eG){ cls = null; }
    if(!cls || !cls.__pyclass){
      cls = new PyClass(tn, null);
      cls.builtinExc = true;
    }
    const inst = new PyInstance(cls);
    // [v1.21.46] args 用真 Tup（此前是裸 JS 数组，e.args 迭代/打印形态不对）
    inst.attrs.set('args', new Tup([e.msg || '']));
    inst.attrs.set('message', e.msg || '');
    if(e.cause) inst.attrs.set('__cause__', e.cause);
    if(e.context) inst.attrs.set('__context__', e.context);
    if(e.suppressContext) inst.attrs.set('__suppress_context__', true);
    // [v1.21.65] SystemExit.code：sys.exit(3) 捕获后 e.code 应为 3
    //（此前 errToInst 只塞 args，e.code 报 AttributeError）
    if(tn === 'SystemExit'){
      let code = e.val;
      if(code === undefined || code === null || code === ''){
        const a0 = (inst.attrs.has('args') ? inst.attrs.get('args') : null);
        const arr = a0 && a0.__tup ? a0.a : (Array.isArray(a0) ? a0 : []);
        code = arr.length ? arr[0] : 0;
      }
      inst.attrs.set('code', code);
    }
    // [v1.21.63 / v1.21.73] __traceback__ 为标准 tb 链表（见 mkTbChain）
    if(e.tb && e.tb.length){
      inst.attrs.set('__traceback__', this.mkTbChain(e.tb));
    }
    return inst;
  }

  // [v1.21.73] __traceback__ 升级为标准 tb 对象链：每节带 tb_lineno /
  // tb_next / tb_frame(f_lineno, f_code.co_filename/co_name) / tb_lasti，
  // 程序化遍历（while tb: tb = tb.tb_next / tb.tb_lineno）不再挂。
  // 此前是 (文件, 行号, 函数) 元组列表——只能打印，取属性报 AttributeError。
  mkTbChain(frames){
    let next = null;
    for(let i = frames.length - 1; i >= 0; i--){
      const fr = frames[i] || {};
      const node = {__pyobj__: true, __tb: true, tb_lineno: fr.line || 1, tb_lasti: 0, tb_next: next, tb_frame: null};
      node.tb_frame = {__pyobj__: true, __frame: true, f_lineno: fr.line || 1,
        f_code: {__pyobj__: true, __code: true, co_filename: fr.file || '<string>', co_name: fr.func || '<module>'},
        f_globals: null, f_locals: null, f_back: null};
      next = node;
    }
    return next;
  }

  // [v1.21.48] 类对象是否异常类（沿 base 链找，名链兜底）
  isExcClass(v){
    if(!(v && v.__pyclass)) return false;
    let c = v, g = 0;
    while(c && g++ < 32){
      if(c.name === 'BaseException') return true;
      c = c.base || null;
    }
    // 类引用链不通时回落异常名表
    const nm = v.name;
    return !!(EXC_PARENTS.hasOwnProperty(nm) || nm === 'Exception' || nm === 'BaseException');
  }

  makeExc(v, line){
    if(v instanceof PyErr) return v;
    if(typeof v === 'string'){
      const e = new PyErr('Exception', v); e.val = v; return e;
    }
    // [v1.21.48] raise SomeError（类对象，不带括号）——此前完全没有分支处理，
    // 直接掉进「异常必须是 Exception 的实例」兜底。CPython 里这是合法写法：
    // raise 一个异常类等价于 raise 该类无参实例。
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
      let args = v.attrs.has('args') ? v.attrs.get('args') : [];
      // [v1.21.58] args 是真 Tup（此前只认裸数组）→ raise ValueError('x')
      // 的 msg 恒空，traceback 只打出 “ValueError:”
      if(args && args.__tup) args = args.a;
      const msg = Array.isArray(args) && args.length ? pyStr(args[0]) : '';
      if(!isBuiltinName){
        // 用户自定义异常: 必须继承 BaseException（不是 Exception——
        // KeyboardInterrupt / SystemExit / GeneratorExit 这三个直系子类
        // 也该允许 raise，此前按 Exception 校验会把它们判非法）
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

  // [v1.21.60] 写 sys.modules（已有同名用户注册则不覆盖）
  regSysMod(name, mod){
    if(!this.sysMods || !this.sysMods.m) return;
    const h = hashKey(name);
    if(!this.sysMods.m.has(h)) this.sysMods.m.set(h, [name, mod]);
  }

  importModule(name, line){
    // [v1.21.60] sys.modules 优先：用户用 types.ModuleType 自造模块后
    // `sys.modules['x'] = m` 即可被 import（CPython 语义），扩展性来源
    if(this.sysMods && this.sysMods.m){
      const h0 = hashKey(name);
      if(this.sysMods.m.has(h0)) return this.sysMods.m.get(h0)[1];
    }
    if(this.modCache.has(name)) return this.modCache.get(name);
    const factories = globalThis.__pyModules || {};
    if(factories[name]){
      const mod = factories[name](this);
      this.modCache.set(name, mod);
      this.regSysMod(name, mod);
      return mod;
    }
    // 内置子模块: collections.abc → 先导入父模块, 再取其属性命名空间
    const dot = name.lastIndexOf('.');
    if(dot > 0){
      const parentName = name.slice(0, dot);
      try {
        const parent = this.importModule(parentName, line);
        const sub = parent.ns && parent.ns.get(name.slice(dot + 1));
        if(sub){ this.modCache.set(name, sub); this.regSysMod(name, sub); return sub; }
      } catch(e2){ /* 父模块不是内置/已加载 → 走本地文件加载 */ }
    }
    // [v1.21.43] 本地 .py 加载重写（此前仅支持顶层单文件——import
    // mypkg.helper / from mypkg import VALUE / 包内相对导入全崩，
    // test_pyjs_pkg A2/A3/A5/A6/A7/A10 六连败根因）：
    //   ① 点号全名直查 wsLoader/fs（mypkg.helper → mypkg/helper.py）
    //   ② 包形态：<path>/__init__.py（isPkg），先递归导入父包再执行自身
    //   ③ 子解释器 builtinsEnv 注入 __name__=全名 / __package__（相对
    //     导入解析依据）；模块级错误不再吞掉（此前 catch 后返回空模块，
    //     用户拿到的是莫名 AttributeError 而非真实 Traceback）
    //   ④ 加载成功挂接父包 ns（import a.b 后 a.b 属性可见）
    const loadLocal = (fullName) => {
      let hit = null;
      if(this.wsLoader) hit = this.wsLoader(fullName);
      // [v1.21.61] 按 sys.path 逐目录找（plugins/ 用户插件目录、site-packages/）
      if(!hit && this.fs){
        const base = fullName.replace(/\./g, '/');
        const roots = (this.sysPath && this.sysPath.length) ? this.sysPath : [''];
        for(const rt of roots){
          const pre = rt ? String(rt).replace(/^\/+|\/+$/g, '') + '/' : '';
          const f1 = this.fs[pre + base + '.py'];
          if(f1 !== undefined){ hit = {source: String(f1), path: pre + base + '.py'}; break; }
          const ini = this.fs[pre + base + '/__init__.py'];
          if(ini !== undefined){ hit = {source: String(ini), path: pre + base + '/__init__.py', isPkg: true}; break; }
        }
        if(!hit){
          const src = this.fs[base + '.py'];
          if(src !== undefined) hit = {source: String(src), path: base + '.py'};
        }
      }
      if(!hit || !hit.source){
        // [v1.21.43] 命名空间包（PEP 420）：目录无 __init__.py 但含 .py
        // 子文件——import sub.b 里 sub 本身可导入（空模块占位）。
        const base2 = fullName.replace(/\./g, '/');
        const pre = base2 + '/';
        let hasKids = false;
        if(this.fs){
          for(const k of Object.keys(this.fs)){ if(k.startsWith(pre)){ hasKids = true; break; } }
        }
        if(!hasKids && this.wsLoader){
          // wsLoader 探测子模块（site-packages 快照形态）
          try { hasKids = !!this.wsLoader(fullName + '.__probe__'); } catch(eX){ hasKids = false; }
        }
        if(!hasKids) return null;
        const nsm = new PyModule(fullName);
        nsm.__ispkg = true;
        this.modCache.set(fullName, nsm);
        const pd2 = fullName.lastIndexOf('.');
        if(pd2 > 0){
          try {
            const par = this.importModule(fullName.slice(0, pd2), line);
            if(par && par.ns) par.ns.set(fullName.slice(pd2 + 1), nsm);
          } catch(eQ){ /* 父包失败不阻断 */ }
        }
        return nsm;
      }
      const mod = new PyModule(fullName);
      if(hit.isPkg) mod.__ispkg = true;
      this.modCache.set(fullName, mod);   // 先注册防自环
      // 父包先行（a.b.c → 先 a 再 a.b；父包失败不阻断——命名空间包语义）
      const pd = fullName.lastIndexOf('.');
      let parentMod = null;
      if(pd > 0){
        try { parentMod = this.importModule(fullName.slice(0, pd), line); } catch(eP){ parentMod = null; }
      }
      const pkgName = hit.isPkg ? fullName : (pd > 0 ? fullName.slice(0, pd) : '');
      const sub = new globalThis.__pyInterp({
        out: () => {}, err: () => {},
        fs: this.fs, stepBudget: this.stepBudget, wsLoader: this.wsLoader,
        modCache: this.modCache   // [v1.21.43] 共享缓存：循环导入命中占位模块
      });
      // [v1.21.43] 执行前注入 __name__/__package__（runTop 会重建 env，
      // 借 session.env 通道预置——runTop 对 session 复用 env 不重置）：
      // 直接改 runTop 前置更稳——见下方 modInit 钩子。
      sub.__modInit = { name: fullName, package: pkgName };
      const rSub = sub.runTop(hit.source);
      if(rSub && rSub.ok === false){
        this.modCache.delete(fullName);
        const emsg = String(rSub.error || '').split('\n').filter(x => x.trim()).slice(-2).join(' ');
        throw new PyErr('ImportError', "导入 '" + fullName + "' 失败: " + emsg);
      }
      // 子解释器全局命名空间 → 模块属性（__name__/__package__ 已在
      // runTop 里按 __modInit 预置，随 modEnv 导出自然正确）
      for(const [k2, v2] of sub.modEnv.v) mod.ns.set(k2, v2);
      mod.ns.set('__name__', fullName);
      mod.ns.set('__package__', pkgName);
      if(parentMod && parentMod.ns) parentMod.ns.set(fullName.slice(pd + 1), mod);
      this.modCache.set(fullName, mod);
      this.regSysMod(fullName, mod);
      return mod;
    };
    const local = loadLocal(name);
    if(local) return local;
    throw new PyErr('ModuleNotFoundError', "No module named '" + name + "' (内置: math random json hashlib string time datetime re itertools collections functools os sys statistics numpy heapq svc gui liveapp; 或工作区/site-packages 本地 .py)");
  }

  /* --- 表达式求值 --- */
  eval(e, env){
    this.steps++;
    if(this.steps > this.stepBudget) throw new PyErr('RuntimeError',
      '步数预算耗尽（本次上限 ' + this.stepBudget + ' 步' +
      (this.__inTask
        ? '——常驻任务单次只有 120 万步（约 0.1 秒），重活请拆小分批，或改成每轮只处理一小块'
        : '，约 5000 万步≈主线程 30-60 秒') +
      '）——代码可能包含死循环或超大计算量，请改写为有界循环');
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
        for(const [k, v] of e.a){
          if(k === null){
            // [v1.21.65] {**mapping}：dict 直并；其它 mapping 走 keys()/__getitem__
            const sv = this.eval(v, env);
            if(sv && sv.__pydict){ for(const [hk, pair] of sv.m) d.m.set(hk, pair); }
            else if(sv && sv.__pyobj__ && sv.keys && sv.__getitem__){
              for(const kk of this.iterOf(sv.keys(), e.line)) d.m.set(hashKey(kk), [kk, this.getIndex(sv, kk, e.line)]);
            } else if(sv === null || sv === undefined){
              /* {**None} 在 CPython 报 TypeError，这里宽容跳过 */
            } else {
              throw new PyErr('TypeError', "'" + pyType(sv) + "' object is not a mapping");
            }
            continue;
          }
          const kv = this.eval(k, env), vv = this.eval(v, env);
          d.m.set(hashKey(kv), [kv, vv]);
        }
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
        // [v1.21.55] 单次比较直接返回结果对象（ndarray 布尔掩码依赖此语义）
        if(e.ops.length === 1) return this.cmpOne(e.ops[0], left, this.eval(e.rest[0], env), e.line);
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
      case 'tupleidx': {
        // [v1.21.55] 元组下标求值：每项可为整数/切片对象/省略号
        const o = this.eval(e.o, env);
        const parts = e.items.map(it => {
          if(it.ellipsis) return ELLIPSIS_OBJ;
          if(it.isSlice) return new PySliceObj(it.start ? this.eval(it.start, env) : null,
                                              it.stop ? this.eval(it.stop, env) : null,
                                              it.step ? this.eval(it.step, env) : null);
          return this.eval(it.start, env);
        });
        return pyGetIndex(o, new Tup(parts), e.line);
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
      // [v1.21.44] f'{x=}'：先输出 "expr="，无转换无 spec 时用 repr
      if(part.dbgText !== undefined){
        s += part.dbgText;
        if(!part.conv && !part.spec){ s += pyRepr(v, 0); continue; }
      }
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
    if(tg.t === 'tupleidx'){
      // [v1.21.55] 多维切片赋值 m[:, 0] = 1 / m[1:, :2] = x
      const o = this.eval(tg.o, env);
      const parts = tg.items.map(it => {
        if(it.ellipsis) return ELLIPSIS_OBJ;
        if(it.isSlice) return new PySliceObj(it.start ? this.eval(it.start, env) : null,
                                            it.stop ? this.eval(it.stop, env) : null,
                                            it.step ? this.eval(it.step, env) : null);
        return this.eval(it.start, env);
      });
      pySetIndex(o, new Tup(parts), val, tg.line);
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
      // 记住来源，使 iter(iter(x)) 幂等（CPython: 迭代器返回自身）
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
    // [v1.21.73] tb 链可迭代（for fr in e.__traceback__）
    if(v && v.__tb){
      let cur = v;
      return {next(){ if(!cur) throw new StopIt(); const x = cur; cur = cur.tb_next || null; return x; }};
    }
    // [v1.21.44] deque 可迭代（list(d)/for x in d——此前 TypeError）
    if(v && v.__deque){
      let i = 0;
      return {next(){ if(i >= v.a.length) throw new StopIt(); return v.a[i++]; }};
    }
    if(v && v.__pyinst){
      const im = lookupClass(v.cls, '__iter__');
      if(im){
        const raw = callValue(bindMethod(v, im), [], {}, line);
        if(raw && raw.__pyinst){
          const nx = lookupClass(raw.cls, '__next__');
          if(nx) return {next(){
            try { return callValue(bindMethod(raw, nx), [], {}, line); }
            catch(e){
              if(e instanceof PyErr){
                const tn2 = typeof e.type === 'string' ? e.type : (e.type && e.type.name);
                if(tn2 === 'StopIteration') throw new StopIt();
              }
              throw e;
            }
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
    // [v1.21.45] __pyobj__ 宿主对象迭代（array/xml Element/glob.iglob 等）
    if(v && v.__pyobj__ && v.__iter__){
      const raw = (typeof v.__iter__ === 'function') ? v.__iter__() : callValue(v.__iter__, [], {}, line);
      if(raw && raw.__isiter) return raw;
      return this.iterOf(raw, line);
    }
    if(v && v.__isiter) return v;
    // [sznm] 文件对象按行迭代（pyOpen 挂了 __iter__ PyNative；iterOf 直取
    // 其数据逐行产生——CPython 语义）
    if(v && v.__pyfile){
      let pos = 0;
      return {next(){
        if(pos >= v.data.length) throw new StopIt();
        const nl = v.data.indexOf('\n', pos);
        if(nl < 0){ const line = v.data.slice(pos); pos = v.data.length; return line; }
        const line = v.data.slice(pos, nl + 1);
        pos = nl + 1;
        return line;
      }};
    }
    throw new PyErr('TypeError', "'" + typeName(v) + "' object is not iterable");
  }

  binop(op, a, b, line){
    // [v1.21.70] bool 参与算术按 1/0（ok += (r.status_code == 200)、True + 1
    // 这类 Python 惯用式，此前一律 TypeError: 'int' and 'bool'）
    if(typeof a === 'boolean') a = a ? 1 : 0;
    if(typeof b === 'boolean') b = b ? 1 : 0;
    // 自定义实例的运算符
    if(a && a.__pyinst){
      const names = {'+': '__add__', '-': '__sub__', '*': '__mul__', '/': '__truediv__', '//': '__floordiv__', '%': '__mod__', '**': '__pow__', '&': '__and__', '|': '__or__', '^': '__xor__', '<<': '__lshift__', '>>': '__rshift__'};
      const nm = names[op];
      if(nm){
        const f = lookupClass(a.cls, nm);
        if(f) return callValue(bindMethod(a, f), [b], {}, line);
      }
    }
    // [v1.21.45] __pyobj__ 宿主对象运算符（fractions/decimal/pathlib 等）
    if(a && a.__pyobj__){
      const onames = {'+': '__add__', '-': '__sub__', '*': '__mul__', '/': '__truediv__', '//': '__floordiv__', '%': '__mod__', '**': '__pow__', '&': '__and__', '|': '__or__', '^': '__xor__', '<<': '__lshift__', '>>': '__rshift__'};
      const of = a[onames[op]];
      if(of && of.__native) return callValue(of, [b], {}, line);
    }
    if(b && b.__pyinst){
      const rnames = {'+': '__radd__', '-': '__rsub__', '*': '__rmul__', '/': '__rtruediv__', '//': '__rfloordiv__', '%': '__rmod__', '**': '__rpow__'};
      const nm = rnames[op];
      if(nm){
        const f = lookupClass(b.cls, nm);
        if(f) return callValue(bindMethod(b, f), [a], {}, line);
      }
    }
    // [v1.21.45] __pyobj__ 反向运算符（number + Fraction 等）
    if(b && b.__pyobj__){
      const rnames2 = {'+': '__radd__', '-': '__rsub__', '*': '__rmul__', '/': '__rtruediv__', '//': '__rfloordiv__', '%': '__rmod__', '**': '__rpow__'};
      const rf = b[rnames2[op]];
      if(rf && rf.__native) return callValue(rf, [a], {}, line);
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
      if(v && v.__pyobj__ && v.__neg__ && v.__neg__.__native) return callValue(v.__neg__, [], {}, line);
      typeErr('-', v, null, line);
    }
    if(op === '+'){
      if(typeof v === 'number') return v;
      if(v && v.__pyinst){
        const f = lookupClass(v.cls, '__pos__');
        if(f) return callValue(bindMethod(v, f), [], {}, line);
      }
      if(v && v.__pyobj__ && v.__pos__ && v.__pos__.__native) return callValue(v.__pos__, [], {}, line);
      typeErr('+', v, null, line);
    }
    if(op === '~'){
      if(typeof v === 'number') return ~v;
      if(v && v.__pyobj__ && v.__invert__ && v.__invert__.__native) return callValue(v.__invert__, [], {}, line);
      typeErr('~', v, null, line);
    }
    typeErr(op, v, null, line);
  }
  cmpOne(op, a, b, line){
    switch(op){
      case '==': return pyEq(a, b);
      case '!=':
        // [v1.21.63] ndarray 必须返回逐元素布尔数组（!pyEq 会把数组压成 false）
        if(a && a.__ndarray && a.__ne__) return callValue(a.__ne__, [b], {}, line);
        if(b && b.__ndarray && b.__ne__) return callValue(b.__ne__, [a], {}, line);
        return !pyEq(a, b);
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
    // [v1.21.55] ndarray 比较：必须返回布尔 ndarray，不能被 pyTruth 压成 bool
    {
      const cn = op === '<' ? '__lt__' : op === '<=' ? '__le__' : op === '>' ? '__gt__' : '__ge__';
      if(a && a.__ndarray && a[cn]) return callValue(a[cn], [b], {}, line);
      const swap = {'<': '__gt__', '<=': '__ge__', '>': '__lt__', '>=': '__le__'};
      if(b && b.__ndarray && b[swap[op]]) return callValue(b[swap[op]], [a], {}, line);
    }
    // [v1.21.45] __pyobj__ 宿主对象比较
    if(a && a.__pyobj__){
      const cn = op === '<' ? '__lt__' : op === '<=' ? '__le__' : op === '>' ? '__gt__' : '__ge__';
      if(a[cn] && a[cn].__native) return pyTruth(callValue(a[cn], [b], {}, line));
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
    // [v1.21.47] 统一走 iterOf：此前只认「__iter__ 返回 ___next__ 实例」这一条
    // 路径，__iter__ 返回裸生成器 / 只有 __getitem__ 的对象全被判为不可迭代。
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
    // 迭代器本身也可 in（CPython: 会消耗掉）
    while(true){
      let x;
      try { x = b.next(); }
      catch(e){ if(e instanceof StopIt) return false; throw e; }
      if(pyEq(x, a)) return true;
    }
  }
  // [v1.21.45] __pyobj__ 宿主对象包含
  if(b && b.__pyobj__){
    if(b.__contains__ && b.__contains__.__native) return pyTruth(callValue(b.__contains__, [a], {}, line));
    if(b.__iter__){
      const it = (typeof b.__iter__ === 'function') ? b.__iter__() : callValue(b.__iter__, [], {}, line);
      const nit = (it && it.__isiter) ? it : null;
      if(nit){ while(true){ try { if(pyEq(nit.next(), a)) return true; } catch(e){ if(e instanceof StopIt) return false; throw e; } } }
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
  // [v1.21.55] ndarray 优先（支持 m[:, 1] / m[mask] / m[i, j]）
  if(o && o.__ndarray) return ndGetItem(o, k, line);
  if(k && k.__tup && k.a.some(p => p && (p.__sliceobj || p.__ellipsis))){
    // 纯 Python 嵌套 list 当矩阵用：自动降级为 ndarray 视图（量化代码惯用）
    if(Array.isArray(o)) return ndGetItem(ndFromNested(o), k, line);
    throw new PyErr('TypeError', "'" + typeName(o) + "' object does not support numpy-style indexing");
  }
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
      // [v1.21.46] 传原始键，__str__ 统一加引号（此前传 pyRepr 双重转义）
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
    // [v1.21.107] 切片：d[:4] 取文件头是最基本的二进制操作，此前直接 TypeError
    if(k && k.__sliceobj){
      const n = o.b.length;
      let st = (k.start === null || k.start === undefined) ? 0 : pyToNum(k.start);
      let en = (k.stop === null || k.stop === undefined) ? n : pyToNum(k.stop);
      let sp = (k.step === null || k.step === undefined) ? 1 : pyToNum(k.step);
      if(sp === 0) throw new PyErr('ValueError', 'slice step cannot be zero');
      if(st < 0) st += n;
      if(en < 0) en += n;
      const out = [];
      if(sp > 0){
        st = Math.max(0, st); en = Math.min(n, en);
        for(let i = st; i < en; i += sp) out.push(o.b[i]);
      } else {
        st = Math.min(n - 1, st);
        if(en < 0) en = -1;
        for(let i = st; i > en; i += sp) out.push(o.b[i]);
      }
      return new PyBytes(out);
    }
  }
  if(o && o.__pyinst){
    const m = lookupClass(o.cls, '__getitem__');
    if(m) return callValue(bindMethod(o, m), [k], {}, line);
  }
  // [v1.21.44] __pyobj__ 宿主对象 dunder 下标（cookies.SimpleCookie 等）
  // [v1.21.45] 兼容裸函数形态（array.__getitem__ 直挂 function）
  if(o && o.__pyobj__ && o.__getitem__){
    if(o.__getitem__.__native) return callValue(o.__getitem__, [k], {}, line);
    if(typeof o.__getitem__ === 'function') return o.__getitem__(k);
  }
  throw new PyErr('TypeError', "'" + typeName(o) + "' object is not subscriptable");
}

function pySetIndex(o, k, v, line){
  // [v1.21.55] ndarray 写：m[:, 0] = x / m[mask] = v
  if(o && o.__ndarray){ ndSetItem(o, k, v, line); return; }
  if(Array.isArray(o)){ o[pyIndexNorm(k, o.length)] = v; return; }
  if(o && o.__pydict){ o.m.set(hashKey(k), [k, v]); return; }
  if(o && o.__pyinst){
    const m = lookupClass(o.cls, '__setitem__');
    if(m){ callValue(bindMethod(o, m), [k, v], {}, line); return; }
  }
  // [v1.21.44] __pyobj__ 宿主对象 dunder 下标写
  if(o && o.__pyobj__ && o.__setitem__){ callValue(o.__setitem__, [k, v], {}, line); return; }
  throw new PyErr('TypeError', "'" + typeName(o) + "' object does not support item assignment");
}

/* ═════ [v1.21.55] 切片对象 + ndarray 基座（numpy 真实现的地基） ═════
 * 旧实现的 numpy 是空壳：np.array 直接返回原 list，np.linalg 只有
 * matrix_power。量化脚本因此全部退化。这里补一套扁平数据 + shape 的
 * ndarray，并让 pyGetIndex/pySetIndex 识别它（m[:, 1] / m[mask] = v）。
 */
class PySliceObj {
  constructor(start, stop, step){
    this.__pyobj__ = true; this.__sliceobj = true;
    this.start = start === undefined ? null : start;
    this.stop = stop === undefined ? null : stop;
    this.step = step === undefined ? null : step;
    this.__repr__ = new PyNative('__repr__', () => 'slice(' + pyRepr(this.start) + ', ' + pyRepr(this.stop) + ', ' + pyRepr(this.step) + ')');
    this.__str__ = this.__repr__;
  }
}
const ELLIPSIS_OBJ = (function(){
  const o = {__pyobj__: true, __ellipsis: true};
  o.__repr__ = new PyNative('__repr__', () => 'Ellipsis');
  o.__str__ = o.__repr__;
  return o;
})();

function ndShapeOf(nested){ const s = []; let c = nested; while(Array.isArray(c)){ s.push(c.length); c = c.length ? c[0] : undefined; } return s; }
function ndFlatten(nested, out){ out = out || []; if(Array.isArray(nested)){ for(const x of nested) ndFlatten(x, out); } else out.push(nested); return out; }
function ndSizeOf(shape){ return shape.reduce((a, b) => a * b, 1); }
function ndStridesOf(shape){ const st = new Array(shape.length); let acc = 1; for(let i = shape.length - 1; i >= 0; i--){ st[i] = acc; acc *= shape[i]; } return st; }
function ndNum(v){
  // [v1.21.63] 单元素/0 维 ndarray 自动解包成标量。此前 Number(ndarray)=NaN，
  // 导致 V[t] = np.nanstd(seg, ddof=1) 这类「算标量→写回数组」全被存成 nan
  if(v && v.__ndarray){
    if(v.data.length === 1) return ndNum(v.data[0]);
    if(v.data.length === 0) return NaN;
    throw new PyErr('ValueError', 'only size-1 arrays can be converted to Python scalars');
  }
  return typeof v === 'number' ? v : (v === true ? 1 : v === false ? 0 : (v === null || v === undefined ? NaN : Number(v)));
}
function ndLooksInt(a){ for(const v of a) if(!Number.isInteger(v)) return false; return true; }

function mkNd(shape, data, dtype){
  // [v1.21.63] bool 数组内部存真布尔：repr/tolist 输出 True/False，掩码
  // 语义也与 numpy 一致（此前存 1/0，打印成 [1 0 0] 且 ~ 走整数路径）
  if(dtype === 'bool'){ data = data.map(v => !!v); }
  const nd = {__pyobj__: true, __ndarray: true, shape: shape.slice(), data: data, dtype: dtype || 'float64'};
  nd.size = ndSizeOf(nd.shape);
  nd.ndim = nd.shape.length;
  nd.strides = ndStridesOf(nd.shape);
  nd.__getitem__ = new PyNative('__getitem__', (a) => ndGetItem(nd, a[0], 0));
  nd.__setitem__ = new PyNative('__setitem__', (a) => { ndSetItem(nd, a[0], a[1], 0); return null; });
  nd.__len__ = new PyNative('__len__', () => nd.shape[0] || 0);
  // [v1.21.63] 真值必须看内容：size==1（含 0 维）取元素值判真，多元素按
  // numpy 抛 ValueError。此前恒 size>0=true → if np.isnan(x) 守卫全失效
  nd.__bool__ = new PyNative('__bool__', () => {
    if(nd.data.length === 0) return false;
    if(nd.data.length === 1) return pyTruth(nd.data[0]);
    throw new PyErr('ValueError', 'The truth value of an array with more than one element is ambiguous. Use a.any() or a.all()');
  });
  nd.__repr__ = new PyNative('__repr__', () => ndRepr(nd));
  nd.__str__ = nd.__repr__;
  nd.__iter__ = new PyNative('__iter__', () => ndIter(nd));
  // [v1.21.55] ndarray 方法面（.tolist() / .astype() / .mean() / .std() 等）
  // .T 转置（getter，读写都走 ndarray 视图计算）
  Object.defineProperty(nd, 'T', {enumerable: true, get(){
    if(nd.shape.length !== 2) return nd;
    const r = nd.shape[0], c = nd.shape[1], out = new Array(r * c);
    for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) out[j * r + i] = nd.data[i * c + j];
    return mkNd([c, r], out, nd.dtype);
  }});
  nd.tolist = new PyNative('tolist', () => ndToList(nd));
  nd.astype = new PyNative('astype', (a) => ndAstype(nd, a[0]));
  nd.copy = new PyNative('copy', () => mkNd(nd.shape.slice(), nd.data.slice(), nd.dtype));
  nd.flatten = new PyNative('flatten', () => mkNd([nd.size], nd.data.slice(), nd.dtype));
  nd.ravel = nd.flatten;
  nd.reshape = new PyNative('reshape', (a) => {
    const t = a[0];
    let sh;
    if(typeof t === 'number') sh = [Math.trunc(t)];
    else if(Array.isArray(t)) sh = t.map(v => Math.trunc(ndNum(v)));
    else if(t && t.__tup) sh = t.a.map(v => Math.trunc(ndNum(v)));
    else sh = nd.shape.slice();
    if(sh.includes(-1)){ const known = sh.filter(v => v !== -1).reduce((x, y) => x * y, 1); sh = sh.map(v => (v === -1 ? Math.round(nd.size / known) : v)); }
    if(ndSizeOf(sh) !== nd.size) throw new PyErr('ValueError', 'cannot reshape array of size ' + nd.size + ' into shape ' + JSON.stringify(sh));
    return mkNd(sh, nd.data.slice(), nd.dtype);
  });
  // [v1.21.70] 方法版也认 axis（此前 a.sum(axis=1) 恒返回标量，与 np.sum 不一致）。
  // reduceAlong/axisOf 定义在 numpy 模块闭包里，运行时经 globalThis 桥接。
  const ndAxisArgs = (a, kw) => {
    const R = globalThis.__ndReduceAlong, AX = globalThis.__ndAxisOf;
    if(!R || !AX) return null;
    if(!((a && a.length) || (kw && kw.axis !== undefined))) return null;
    return {R, ax: AX(a || [], kw || {})};
  };
  nd.mean = new PyNative('mean', (a, kw) => {
    const g = ndAxisArgs(a, kw);
    if(g){
      const s2 = g.R(nd, g.ax, (x, y) => x + y, false, 'float64');
      let ax = g.ax; if(ax !== null && ax < 0) ax += nd.shape.length;
      const cnt = ax === null ? nd.data.length : (nd.shape[ax] || 1);
      if(s2 && s2.__ndarray){ s2.data = s2.data.map(v => v / cnt); return s2; }
      return s2 / cnt;
    }
    return (nd.size ? nd.data.reduce((x, y) => x + y, 0) / nd.size : NaN);
  });
  nd.std = new PyNative('std', (a) => ndStd(nd, a.length ? ndNum(a[0]) : 0));
  nd.sum = new PyNative('sum', (a, kw) => {
    const g = ndAxisArgs(a, kw);
    if(g) return g.R(nd, g.ax, (x, y) => x + y, false, null);
    return nd.data.reduce((x, y) => x + y, 0);
  });
  nd.min = new PyNative('min', (a, kw) => {
    const g = ndAxisArgs(a, kw);
    if(g) return g.R(nd, g.ax, (x, y) => (x < y ? x : y), false, null);
    return nd.data.reduce((x, y) => (x < y ? x : y));
  });
  nd.max = new PyNative('max', (a, kw) => {
    const g = ndAxisArgs(a, kw);
    if(g) return g.R(nd, g.ax, (x, y) => (x > y ? x : y), false, null);
    return nd.data.reduce((x, y) => (x > y ? x : y));
  });
  nd.argmax = new PyNative('argmax', () => { let bi = 0; for(let i = 1; i < nd.size; i++) if(nd.data[i] > nd.data[bi]) bi = i; return bi; });
  // [v1.21.56] 方法面补齐
  nd.any = new PyNative('any', () => { for(const v of nd.data) if(pyTruth(v)) return true; return false; });
  nd.all = new PyNative('all', () => { for(const v of nd.data) if(!pyTruth(v)) return false; return true; });
  nd.sort = new PyNative('sort', () => { nd.data.sort((x, y) => (x < y ? -1 : (x > y ? 1 : 0))); return null; });
  nd.argsort = new PyNative('argsort', () => {
    const idx = nd.data.map((v, i) => i).sort((i, j) => (nd.data[i] < nd.data[j] ? -1 : (nd.data[i] > nd.data[j] ? 1 : i - j)));
    return mkNd(nd.shape.slice(), idx, 'int64');
  });
  nd.ptp = new PyNative('ptp', () => Math.max(...nd.data) - Math.min(...nd.data));
  nd.transpose = new PyNative('transpose', () => {
    if(nd.shape.length !== 2) return nd;
    const [r, c] = nd.shape; const out = new Array(r * c);
    for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) out[j * r + i] = nd.data[i * c + j];
    return mkNd([c, r], out, nd.dtype);
  });
  const bins = {'__add__': (x, y) => x + y, '__sub__': (x, y) => x - y, '__mul__': (x, y) => x * y,
                '__truediv__': (x, y) => x / y, '__floordiv__': (x, y) => Math.floor(x / y),
                '__mod__': (x, y) => ((x % y) + y) % y, '__pow__': (x, y) => Math.pow(x, y)};
  for(const k in bins){
    const f = bins[k];
    nd[k] = new PyNative(k, (a) => ndZip(nd, a[0], f));
    nd['__r' + k.slice(2)] = new PyNative('__r' + k.slice(2), (a) => ndZip(a[0], nd, (x, y) => f(y, x)));
  }
  const cmps = {'__eq__': (x, y) => x === y, '__ne__': (x, y) => x !== y, '__lt__': (x, y) => x < y,
                '__le__': (x, y) => x <= y, '__gt__': (x, y) => x > y, '__ge__': (x, y) => x >= y};
  for(const k in cmps){
    const f = cmps[k];
    nd[k] = new PyNative(k, (a) => ndZip(nd, a[0], f, 'bool'));
  }
  // [v1.21.63] 位运算 / 逻辑运算：bool 或整数数组逐元素 & | ^ << >>，
  // 布尔语义产出 bool（掩码 a & b、~mask 组合守卫都靠它）
  const isBoolish = (o) => !!(o && o.__ndarray && (o.dtype === 'bool' || o.dtype === 'int64'));
  const bitFn = (op) => (x, y) => {
    const xb = (x === true || x === false), yb = (y === true || y === false);
    const xn = xb ? (x ? 1 : 0) : x, yn = yb ? (y ? 1 : 0) : y;
    if(op === '&') return (xn !== 0 && yn !== 0) ? 1 : 0;
    if(op === '|') return (xn !== 0 || yn !== 0) ? 1 : 0;
    if(op === '^') return ((xn !== 0) !== (yn !== 0)) ? 1 : 0;
    if(op === '<<') return Math.trunc(xn) << Math.trunc(yn);
    return Math.trunc(xn) >> Math.trunc(yn);
  };
  const bitops = {'__and__': '&', '__or__': '|', '__xor__': '^', '__lshift__': '<<', '__rshift__': '>>'};
  for(const k in bitops){
    const f = bitFn(bitops[k]);
    const boolOut = (k === '__and__' || k === '__or__' || k === '__xor__');
    nd[k] = new PyNative(k, (a) => {
      const other = a[0];
      if(!(isBoolish(nd) || isBoolish(other)) && (k !== '__and__' && k !== '__or__' && k !== '__xor__')){
        throw new PyErr('TypeError', 'ufunc ' + k.slice(2, -2) + ' not supported for float arrays（先 astype(int64)）');
      }
      return ndZip(nd, other, f, boolOut ? (isBoolish(nd) && isBoolish(other) ? nd.dtype : 'int64') : 'int64');
    });
    if(!nd['__r' + k.slice(2)]) nd['__r' + k.slice(2)] = new PyNative('__r' + k.slice(2), (a) => ndZip(a[0], nd, (x, y) => f(y, x), boolOut ? 'int64' : 'int64'));
  }
  nd.__invert__ = new PyNative('__invert__', () => mkNd(nd.shape.slice(),
    nd.data.map(v => (nd.dtype === 'bool' || typeof v === 'boolean') ? ((pyTruth(v)) ? false : true) : ~Math.trunc(v)),
    (nd.dtype === 'bool') ? 'bool' : 'int64'));
  nd.__neg__ = new PyNative('__neg__', () => mkNd(nd.shape.slice(), nd.data.map(v => -ndNum(v)), nd.dtype));
  nd.__pos__ = new PyNative('__pos__', () => mkNd(nd.shape.slice(), nd.data.map(v => ndNum(v)), nd.dtype));
  nd.__abs__ = new PyNative('__abs__', () => mkNd(nd.shape.slice(), nd.data.map(v => Math.abs(ndNum(v))), nd.dtype));
  // [v1.21.63] 标量转换协议：float(arr) / int(arr) / int(0维)
  nd.__float__ = new PyNative('__float__', () => ndNum(nd));
  nd.__int__ = new PyNative('__int__', () => Math.trunc(ndNum(nd)));
  nd.__index__ = nd.__int__;
  return nd;
}

function ndFromNested(nested, dtype){
  const shape = ndShapeOf(nested);
  const flat = ndFlatten(nested);
  // [v1.21.63] 布尔源数组必须落成 dtype='bool'：此前 Bool→1/0→int64，
  // 于是 ~mask / mask&other 走整数位运算（~True 得 -2），掩码组合全废
  let isBool = flat.length > 0;
  for(const v of flat){ if(typeof v !== 'boolean'){ isBool = false; break; } }
  const data = flat.map(ndNum);
  return mkNd(shape, data, dtype || (isBool ? 'bool' : (ndLooksInt(data) ? 'int64' : 'float64')));
}
function ndScalar(v, dtype){
  const d = dtype || (typeof v === 'boolean' ? 'bool' : (Number.isInteger(v) ? 'int64' : 'float64'));
  return mkNd([], [ndNum(v)], d);
}
function ndToList(nd){
  if(!nd.shape.length) return nd.data[0];
  const build = (ax, base) => {
    const n = nd.shape[ax];
    const out = [];
    for(let i = 0; i < n; i++){
      if(ax === nd.shape.length - 1) out.push(nd.data[base + i]);
      else out.push(build(ax + 1, base + i * nd.strides[ax]));
    }
    return out;
  };
  return build(0, 0);
}
function ndPyList(nd){
  // 返回引擎可打印的嵌套结构（list / 标量）
  return ndToList(nd);
}
function ndRepr(nd){
  const fmt = (v) => (typeof v === 'boolean' ? (v ? 'True' : 'False')
    : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6)) : String(v));
  if(!nd.shape.length) return fmt(nd.data[0]);
  const build = (ax, base) => {
    const n = nd.shape[ax];
    const parts = [];
    for(let i = 0; i < n; i++){
      parts.push(ax === nd.shape.length - 1 ? fmt(nd.data[base + i]) : build(ax + 1, base + i * nd.strides[ax]));
    }
    return '[' + parts.join(ax === nd.shape.length - 1 ? ' ' : (nd.shape.length === 2 ? '\n ' : ' ')) + ']';
  };
  const body = build(0, 0);
  return nd.shape.length === 2 ? 'array(' + body + ')' : 'array(' + body + ')';
}
function ndIter(nd){
  const n = nd.shape[0] || 0;
  let i = 0;
  return {__isiter: true, next(){
    if(i >= n) throw new StopIt();
    const x = nd.shape.length === 1 ? nd.data[i] : ndGetItem(nd, i, 0);
    i++;
    return x;
  }};
}

// —— 索引：整数 / 切片对象 / 布尔掩码 / 元组 ——
function ndAxisSel(nd, ax, s, line){
  const n = nd.shape[ax] || 0;
  if(typeof s === 'number'){
    let i = s < 0 ? s + n : s;
    if(i < 0 || i >= n) throw new PyErr('IndexError', 'index ' + s + ' is out of bounds for axis ' + ax + ' with size ' + n);
    return {idx: [i], drop: true};
  }
  if(s === null || s === undefined) return {idx: Array.from({length: n}, (_, i) => i), drop: false};
  if(s && s.__sliceobj){
    let step = s.step === null || s.step === undefined ? 1 : pyToNum(s.step);
    if(step === 0) throw new PyErr('ValueError', 'slice step cannot be zero');
    const st = s.start === null || s.start === undefined ? (step > 0 ? 0 : n - 1) : pyToNum(s.start);
    const sp = s.stop === null || s.stop === undefined ? (step > 0 ? n : -1) : pyToNum(s.stop);
    let a = st < 0 ? Math.max(n + st, step > 0 ? 0 : -1) : Math.min(st, n);
    let b = sp < 0 ? Math.max(n + sp, step > 0 ? 0 : -1) : Math.min(sp, n);
    const idx = [];
    if(step > 0){ for(let i = a; i < b; i += step) idx.push(i); }
    else { for(let i = a; i > b; i += step) idx.push(i); }
    return {idx, drop: false};
  }
  if(s && s.__ndarray){
    if(s.dtype === 'bool' || s.data.every(v => v === 0 || v === 1)){
      if(s.size !== n) throw new PyErr('IndexError', 'boolean index did not match indexed array along axis ' + ax + '; size of axis is ' + n + ' but size of corresponding boolean axis is ' + s.size);
      return {idx: s.data.map((v, i) => [v, i]).filter(p => p[0]).map(p => p[1]), drop: false};
    }
    return {idx: s.data.map(v => { const i = v < 0 ? v + n : v; if(i < 0 || i >= n) throw new PyErr('IndexError', 'index out of bounds'); return i; }), drop: false};
  }
  if(Array.isArray(s)){
    if(s.length && s.every(v => typeof v === 'boolean' || v === 0 || v === 1) && s.length === n)
      return {idx: s.map((v, i) => [v, i]).filter(p => p[0]).map(p => p[1]), drop: false};
    return {idx: s.map(v => { const i = pyToNum(v); return i < 0 ? i + n : i; }), drop: false};
  }
  throw new PyErr('IndexError', 'only integers, slices (`:`), ellipsis (`...`), numpy.newaxis (`None`) and integer or boolean arrays are valid indices');
}

function ndSelectors(nd, key){
  let keys = (key && key.__tup) ? key.a.slice() : [key];
  const ei = keys.findIndex(k => k && k.__ellipsis);
  if(ei >= 0){
    const fill = nd.ndim - keys.length + 1;
    const pad = Array.from({length: Math.max(fill, 0)}, () => null);
    keys = keys.slice(0, ei).concat(pad, keys.slice(ei + 1));
  }
  while(keys.length < nd.ndim) keys.push(null);
  return keys;
}

function ndGetItem(nd, key, line){
  if(!nd.shape.length){
    if(key === null || key === undefined) return nd.data[0];
    if(typeof key === 'number' && (key === 0 || key === -1)) return nd.data[0];
    throw new PyErr('IndexError', 'too many indices for array');
  }
  // 布尔掩码整体索引（同形状）
  if(key && key.__ndarray && key.dtype === 'bool' && key.shape.length === nd.shape.length){
    if(key.size !== nd.size) throw new PyErr('IndexError', 'boolean index shape mismatch');
    const picks = [];
    for(let i = 0; i < key.size; i++) if(key.data[i]) picks.push(nd.data[i]);
    return mkNd([picks.length], picks, nd.dtype);
  }
  if(Array.isArray(key) && key.length && typeof key[0] === 'boolean' && nd.ndim === 1){
    return mkNd([key.filter(Boolean).length], nd.data.filter((_, i) => key[i]), nd.dtype);
  }
  const sels = ndSelectors(nd, key);
  const ranges = sels.map((s, ax) => ndAxisSel(nd, ax, s, line));
  const outShape = [];
  const axesMap = [];
  ranges.forEach((r, ax) => { if(!r.drop) { outShape.push(r.idx.length); axesMap.push(ax); } });
  if(!outShape.length){ // 全部被整数索引吃掉 → 标量
    let off = 0;
    for(let ax = 0; ax < ranges.length; ax++) off += ranges[ax].idx[0] * nd.strides[ax];
    return nd.data[off];
  }
  const out = [];
  const odStrides = ndStridesOf(outShape);
  const total = ndSizeOf(outShape);
  // [v1.21.55] 被整数索引「吃掉」的轴要贡献固定偏移（否则 m[:,1] 恒取第 0 列）
  let fixedOff = 0;
  ranges.forEach((r, ax) => { if(r.drop) fixedOff += r.idx[0] * nd.strides[ax]; });
  for(let oi = 0; oi < total; oi++){
    let rem = oi, off = fixedOff, ai = 0;
    for(let d = 0; d < outShape.length; d++){
      const pos = Math.floor(rem / odStrides[d]); rem %= odStrides[d];
      const ax = axesMap[d];
      off += ranges[ax].idx[pos] * nd.strides[ax];
    }
    out.push(nd.data[off]);
  }
  return mkNd(outShape, out, nd.dtype);
}

function ndSetItem(nd, key, val, line){
  if(key && key.__ndarray && key.dtype === 'bool' && key.shape.length === nd.shape.length){
    if(key.size !== nd.size) throw new PyErr('IndexError', 'boolean index shape mismatch');
    let vi = 0;
    const vs = val && val.__ndarray ? val.data : null;
    for(let i = 0; i < key.size; i++) if(key.data[i]) nd.data[i] = vs ? vs[vi++] : ndNum(val);
    return;
  }
  const sels = ndSelectors(nd, key);
  const ranges = sels.map((s, ax) => ndAxisSel(nd, ax, s, line));
  const outShape = [], axesMap = [];
  ranges.forEach((r, ax) => { if(!r.drop){ outShape.push(r.idx.length); axesMap.push(ax); } });
  if(!outShape.length){
    let off = 0;
    for(let ax = 0; ax < ranges.length; ax++) off += ranges[ax].idx[0] * nd.strides[ax];
    nd.data[off] = ndNum(val);
    return;
  }
  const odStrides = ndStridesOf(outShape);
  const total = ndSizeOf(outShape);
  const vs = val && val.__ndarray ? val.data : null;
  if(vs && vs.length !== total) throw new PyErr('ValueError', 'could not broadcast input array from shape ' + JSON.stringify(val.shape) + ' into shape ' + JSON.stringify(outShape));
  let fixedOff = 0;
  ranges.forEach((r, ax) => { if(r.drop) fixedOff += r.idx[0] * nd.strides[ax]; });
  for(let oi = 0; oi < total; oi++){
    let rem = oi, off = fixedOff;
    for(let d = 0; d < outShape.length; d++){
      const pos = Math.floor(rem / odStrides[d]); rem %= odStrides[d];
      off += ranges[axesMap[d]].idx[pos] * nd.strides[axesMap[d]];
    }
    nd.data[off] = vs ? vs[oi] : ndNum(val);
  }
}

// —— 逐元素运算 / 归约 ——
function ndBroadcastShape(a, b){
  const A = a && a.__ndarray ? a.shape : [], B = b && b.__ndarray ? b.shape : [];
  const n = Math.max(A.length, B.length);
  const out = [];
  for(let i = 0; i < n; i++){
    const x = A[A.length - 1 - i], y = B[B.length - 1 - i];
    if(x === undefined) out.unshift(y);
    else if(y === undefined || x === y) out.unshift(x);
    else throw new PyErr('ValueError', 'operands could not be broadcast together with shapes ' + JSON.stringify(A) + ' ' + JSON.stringify(B));
  }
  return out;
}
function ndZip(a, b, fn, dtype){
  // [v1.21.63] list/tuple 操作数自动升格（arr + [1,2,3] 这类广播写法）
  if(Array.isArray(a)) a = ndFromNested(a);
  else if(a && a.__tup) a = ndFromNested(a.a);
  if(Array.isArray(b)) b = ndFromNested(b);
  else if(b && b.__tup) b = ndFromNested(b.a);
  const isA = a && a.__ndarray, isB = b && b.__ndarray;
  if(!isA && !isB) return fn(ndNum(a), ndNum(b));
  const shape = ndBroadcastShape(a, b);
  const total = ndSizeOf(shape);
  const data = new Array(total);
  const idxOf = (i, sh) => { const r = []; let rem = i; const st = ndStridesOf(sh); for(let d = 0; d < sh.length; d++){ r.push(Math.floor(rem / st[d])); rem %= st[d]; } return r; };
  const offOf = (coords, sh) => {
    // 右对齐广播
    let off = 0; const pad = shape.length - sh.length;
    const st = ndStridesOf(sh);
    for(let d = 0; d < sh.length; d++) off += (sh[d] === 1 ? 0 : coords[d + pad]) * st[d];
    return off;
  };
  const coords = new Array(total);
  for(let i = 0; i < total; i++){
    const c = idxOf(i, shape);
    const va = isA ? a.data[offOf(c, a.shape)] : ndNum(a);
    const vb = isB ? b.data[offOf(c, b.shape)] : ndNum(b);
    data[i] = fn(va, vb);
  }
  const dt = dtype || (isA ? a.dtype : b.dtype) || 'float64';
  return mkNd(shape, data, dtype || (dt === 'bool' ? 'bool' : dt));
}
function ndUnary(nd, fn, dtype){
  const src = nd && nd.__ndarray ? nd : ndScalar(ndNum(nd));
  return mkNd(src.shape.slice(), src.data.map(fn), dtype || src.dtype);
}
function ndReduce(nd, fn, init){
  const src = nd && nd.__ndarray ? nd : ndScalar(ndNum(nd));
  let acc = init;
  for(let i = 0; i < src.data.length; i++){
    if(Number.isNaN(src.data[i])) continue;
    acc = acc === undefined ? src.data[i] : fn(acc, src.data[i]);
  }
  return acc === undefined ? NaN : acc;
}
function ndStd(nd, ddof){
  const src = nd && nd.__ndarray ? nd : ndScalar(ndNum(nd));
  const vals = src.data.filter(v => !Number.isNaN(v));
  const n = vals.length;
  if(!n) return NaN;
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  const den = n - (ddof || 0);
  if(den <= 0) return NaN;
  return Math.sqrt(vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / den);
}
function ndAstype(nd, t){
  const tn = pyStr(t);
  const isInt = /int|i\d|u\d/.test(tn), isBool = /bool/.test(tn);
  const data = nd.data.map(v => isBool ? (pyTruth(v) ? true : false) : (isInt ? Math.trunc(ndNum(v)) : Number(ndNum(v))));
  return mkNd(nd.shape.slice(), data, isBool ? 'bool' : (isInt ? 'int64' : 'float64'));
}

function pySlice(o, start, stop, step, line){
  // [v1.21.55] ndarray 切片走 nd 索引器
  if(o && o.__ndarray) return ndGetItem(o, new PySliceObj(start, stop, step), line);
  step = step === null || step === undefined ? 1 : (typeof step === 'number' ? Math.trunc(step) : typeErrSlice());
  if(step === 0) throw new PyErr('ValueError', 'slice step cannot be zero');
  // [v1.21.107] bytes 切片：d[1:3] / d[::-1] 返回 bytes（此前只有 pyGetIndex 支持
  // 数字下标，切片走的是这里 → TypeError: 'bytes' object is not subscriptable）
  if(Array.isArray(o) || typeof o === 'string' || (o && o.__tup) || (o && o.__pybytes)){
    const arr = Array.isArray(o) ? o : (typeof o === 'string' ? [...o] : (o.__pybytes ? o.b : o.a));
    const n = arr.length;
    let s = start === null || start === undefined ? (step > 0 ? 0 : n - 1) : (typeof start === 'number' ? (start < 0 ? Math.max(n + start, step > 0 ? 0 : -1) : Math.min(start, n)) : 0);
    let e = stop === null || stop === undefined ? (step > 0 ? n : -1) : (typeof stop === 'number' ? (stop < 0 ? Math.max(n + stop, step > 0 ? 0 : -1) : Math.min(stop, n)) : 0);
    const out = [];
    if(step > 0){ for(let i = s; i < e; i += step) out.push(arr[i]); }
    else { for(let i = s; i > e; i += step) out.push(arr[i]); }
    if(typeof o === 'string') return out.join('');
    if(o && o.__pybytes) return new PyBytes(out);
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
    if(iv.tb) iv.tb.push({ func: f.name || '<lambda>', line: line || iv.curLine || 0 });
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
        // 把已 yield 的值先吐完，耗尽后再抛原异常（延迟到使用方帧）
        let gi = 0;
        const giter = {
          __isiter: true, __iterroot: collected,
          next(){
            if(gi < collected.length) return collected[gi++];
            throw genErr;
          },
        };
        return giter;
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
      if(iv.tb) iv.tb.pop();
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
    // [v1.21.22] PyBound 包 PyNative（instantiate 的 __init__ 走此路）：
    // a2[0] 即实例——PyNative 侧应从 args[0] 取 self（curSelf 仅 PyFunc
    // 分支有设置，PyNative 路径不可依赖）。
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
  // [v1.21.73] 内建容器子类：实实例用原生容器承载（len/迭代/索引/打印天然可用），
  // 挂 __cls 后方法查找先走子类（getAttr 侧配套）
  let inst;
  const kind0 = globalThis.__pyBuiltinBaseKind ? globalThis.__pyBuiltinBaseKind(cls) : null;
  if(kind0 === 'list') inst = [];
  else if(kind0 === 'dict') inst = new PyDict();
  else if(kind0 === 'set') inst = new PySet();
  else inst = new PyInstance(cls);
  if(kind0) inst.__cls = cls;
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
globalThis.__pyErrCtor = PyErr;   // [v1.21.60] 插件侧抛 Python 异常用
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
// [v1.21.46] 异常首父表（part3 构建 PARENT_OF / 回填 base 用，跨 IIFE）
globalThis.__pyExcFirstParent = EXC_FIRST_PARENT;
// [v1.21.48] 异常表自检：凡不能顺着首父链走到 BaseException 的直接抛错，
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
  if(problems.length){
    throw new Error('[py-exc] 异常继承表存在断链: ' + problems.join(', '));
  }
})();
globalThis.__pyHashKey = hashKey;
// [v1.21.45] operator.getitem/setitem/delitem/contains 所需引擎引用
// （part2 已定义但未导出——operator.getitem 报 pyGetIndex is not defined）
globalThis.__pyGetIndex = pyGetIndex;
// [v1.21.55] 切片/ndarray 基座跨 IIFE 导出（第 3 部分 numpy 模块要用）
globalThis.__pyNd = {PySliceObj, ELLIPSIS_OBJ, mkNd, ndFromNested, ndScalar, ndToList, ndPyList, ndRepr, ndIter, ndGetItem, ndSetItem, ndAstype, ndReduce, ndStd, ndUnary, ndZip, ndShapeOf, ndFlatten, ndSizeOf, ndStridesOf, ndNum, ndLooksInt, ndAxisSel, ndSelectors, ndBroadcastShape};
globalThis.__pySetIndex = pySetIndex;
globalThis.__pyIndexNorm = pyIndexNorm;
globalThis.__pyContains = pyContains;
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
// [v1.21.45] operator 下标/包含引擎引用
const pyGetIndex = globalThis.__pyGetIndex, pySetIndex = globalThis.__pySetIndex,
      pyIndexNorm = globalThis.__pyIndexNorm, pyContains = globalThis.__pyContains;
// [v1.21.55] 切片/ndarray 基座（第 2 部分定义、此处引入）
const __nd = globalThis.__pyNd;
const PySliceObj = __nd.PySliceObj, ELLIPSIS_OBJ = __nd.ELLIPSIS_OBJ, mkNd = __nd.mkNd, ndFromNested = __nd.ndFromNested, ndScalar = __nd.ndScalar;
const ndToList = __nd.ndToList, ndPyList = __nd.ndPyList, ndRepr = __nd.ndRepr, ndIter = __nd.ndIter, ndGetItem = __nd.ndGetItem;
const ndSetItem = __nd.ndSetItem, ndAstype = __nd.ndAstype, ndReduce = __nd.ndReduce, ndStd = __nd.ndStd, ndUnary = __nd.ndUnary;
const ndZip = __nd.ndZip, ndShapeOf = __nd.ndShapeOf, ndFlatten = __nd.ndFlatten, ndSizeOf = __nd.ndSizeOf, ndStridesOf = __nd.ndStridesOf;
const ndNum = __nd.ndNum, ndLooksInt = __nd.ndLooksInt, ndAxisSel = __nd.ndAxisSel, ndSelectors = __nd.ndSelectors, ndBroadcastShape = __nd.ndBroadcastShape;
// [v1.21.44] ast/zipfile 模块所需引擎引用（上游同步引入）
const lexPy = globalThis.__pyLex, parsePy = globalThis.__pyParseRaw, LexErr = globalThis.__pyLexErr;
/* [v1.21.55] fmtTime 提升到模块级：datetime 与 time 两个工厂都要用 */
function pad2(n){ return String(n).padStart(2, '0'); }
    // [v1.21.70] 第三参 utc：gmtime 的 struct_time 必须按 UTC 字段格式化，
    // 否则 UTC+8（马来西亚旧时区 +7:30）下 strftime('%Y-%m-%d %H:%M', gmtime(0))
    // 会输出 1970-01-01 07:30 而不是 00:00，跨日边界直接算错日期。
    function fmtTime(fmt, d, utc){
      const g = (name) => (utc ? d['getUTC' + name]() : d['get' + name]());
      let out = '';
      for(let i = 0; i < fmt.length; i++){
        if(fmt[i] === '%'){
          const c = fmt[++i];
          switch(c){
            case 'Y': out += g('FullYear'); break;
            case 'y': out += pad2(g('FullYear') % 100); break;
            case 'm': out += pad2(g('Month') + 1); break;
            case 'd': out += pad2(g('Date')); break;
            case 'H': out += pad2(g('Hours')); break;
            case 'M': out += pad2(g('Minutes')); break;
            case 'S': out += pad2(g('Seconds')); break;
            case 'A': out += ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][(g('Day') + 6) % 7]; break;
            case 'a': out += ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][(g('Day') + 6) % 7]; break;
            case 'B': out += ['January','February','March','April','May','June','July','August','September','October','November','December'][g('Month')]; break;
            case 'b': out += ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][g('Month')]; break;
            case '%': out += '%'; break;
            case 'F': out += pad2(g('FullYear')) + '-' + pad2(g('Month') + 1) + '-' + pad2(g('Date')); break;
            case 'T': out += pad2(g('Hours')) + ':' + pad2(g('Minutes')) + ':' + pad2(g('Seconds')); break;
            default: out += '%' + c;
          }
          continue;
        }
        out += fmt[i];
      }
      return out;
    }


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
// [v1.21.21] 值类型名→类对象（builtinAttr 的 __class__ 应答表）
const VALUE_CLASS = {
  'int': T_INT, 'float': T_FLOAT, 'str': T_STR, 'bool': T_BOOL,
  'list': T_LIST, 'dict': T_DICT, 'set': T_SET, 'tuple': T_TUPLE,
  'range': T_RANGE, 'bytes': T_BYTES, 'NoneType': T_NONE,
  'function': T_FUNC, 'object': T_OBJECT, 'type': T_TYPE
};
// [v1.21.73] traceback 类对象（type(e.__traceback__).__name__ == 'traceback'）
const T_TB = makeType('traceback');
const BUILTIN_TYPE_FOR = {int: T_INT, float: T_FLOAT, str: T_STR, bool: T_BOOL, list: T_LIST,
  dict: T_DICT, set: T_SET, tuple: T_TUPLE, range: T_RANGE, bytes: T_BYTES,
  NoneType: T_NONE, function: T_FUNC, object: T_OBJECT, type: T_TYPE, traceback: T_TB,
  // [v1.21.55] np.ndarray 的 type() 映射（此前落到 object）
  ndarray: (() => { const c = new PyClass('ndarray', null); return c; })()};
for(const t of Object.values(BUILTIN_TYPE_FOR)) if(t !== T_OBJECT && !t.base) t.base = T_OBJECT;
// ═══ [v1.21.73] 内建容器子类（class L(list) / class D(dict) / class S(set)）═══
// 此前子类实例是纯 PyInstance：没有底层存储、list 类也没有 __init__ →
// __init__ 里 super().__init__(x) / list.__init__(self, x) 直接
// AttributeError: type object 'list' has no attribute '__init__'，
// 而且实例连 len()/迭代/打印都不具备。现在实例用原生容器承载并挂 __cls，
// 方法查找先走子类，再落回内建行为。
globalThis.__pyBuiltinBaseKind = function builtinBaseKind(cls){
  let c = cls ? cls.base : null, g = 0;
  while(c && g++ < 64){
    if(c === T_LIST) return 'list';
    if(c === T_DICT) return 'dict';
    if(c === T_SET) return 'set';
    c = c.base;
  }
  return null;
}
// 不依赖解释器实例的可迭代→数组（给 __init__ 用）
globalThis.__pyRawToList = function rawToList(v){
  if(v === null || v === undefined) return [];
  if(Array.isArray(v)) return v.slice();
  if(typeof v === 'string') return [...v];
  if(v && v.__tup) return v.a.slice();
  if(v && v.__pydict) return [...v.m.values()].map(q => q[0]);
  if(v && v.__pyset) return [...v.m.values()].map(q => q[0]);
  if(v && v.__range){ const out = []; let x = v.start; for(let n = 0; n < v.len; n++){ out.push(x); x += v.step; } return out; }
  if(v && v.__deque && v.a) return v.a.slice();
  if(v && v.__isiter){ const out = []; try { for(;;) out.push(v.next()); } catch(e){ if(!(e instanceof StopIt)) throw e; } return out; }
  if(v && v.__cls && typeof v.length === 'number') return Array.prototype.slice.call(v);
  throw new PyErr('TypeError', "'" + typeName(v) + "' object is not iterable");
}
// list.__init__(self, iterable=())：原地替换内容（self 可能是原生数组）
T_LIST.ns.set('__init__', new PyNative('__init__', (a) => {
  const self = a[0];
  const src = (a.length > 1 && a[1] !== null && a[1] !== undefined) ? globalThis.__pyRawToList(a[1]) : [];
  if(Array.isArray(self)){ self.length = 0; for(const x of src) self.push(x); return null; }
  if(self && self.attrs) self.attrs.set('__listdata', src);
  return null;
}));
// dict.__init__(self, mapping=(), **kwargs)
T_DICT.ns.set('__init__', new PyNative('__init__', (a, kw) => {
  const self = a[0];
  if(!self || !self.__pydict) return null;
  const src = a.length > 1 ? a[1] : null;
  if(src && src.__pydict){ for(const [h, q] of src.m) self.m.set(h, [q[0], q[1]]); }
  else if(src){
    if(src.__pyinst && src.attrs){ for(const [k, v] of src.attrs) self.m.set(hashKey(k), [k, v]); }
    else for(const k of globalThis.__pyRawToList(src)) self.m.set(hashKey(k), [k, null]);
  }
  for(const k of Object.keys(kw || {})) self.m.set(hashKey(k), [k, kw[k]]);
  return null;
}));
// set.__init__(self, iterable=())
T_SET.ns.set('__init__', new PyNative('__init__', (a) => {
  const self = a[0];
  if(!self || !self.__pyset) return null;
  if(a.length > 1 && a[1] !== null && a[1] !== undefined) for(const x of globalThis.__pyRawToList(a[1])) self.m.set(hashKey(x), [x, x]);
  return null;
}));


const PARENT_OF = {};
{
  PARENT_OF['BaseException'] = null;
  PARENT_OF['Exception'] = 'BaseException';
  // [v1.21.44] json.loads 抛的是字符串型 PyErr('JSONDecodeError')——
  // except ValueError 匹配走 PARENT_OF 链，需在此登记
  PARENT_OF['JSONDecodeError'] = 'ValueError';
  // [v1.21.45] 新模块异常父链（except Exception/OSError/ValueError 匹配）
  PARENT_OF['Empty'] = 'Exception';
  PARENT_OF['Full'] = 'Exception';
  PARENT_OF['NoSectionError'] = 'Exception';
  PARENT_OF['NoOptionError'] = 'Exception';
  PARENT_OF['ArgumentTypeError'] = 'Exception';
  PARENT_OF['URLError'] = 'OSError';
  PARENT_OF['HTTPError'] = 'URLError';
  PARENT_OF['StatisticsError'] = 'ValueError';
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
  // [v1.21.21] 值类型 __class__（'a'.__class__.__name__ 调试惯用式闭环）：
  // 返回对应内置类对象（T_* 常量表），其 __name__ 由 getAttr 的 __pyclass
  // 分支应答；typename→类映射见 VALUE_CLASS。
  if(name === '__class__'){
    const c = VALUE_CLASS[typeName(obj)];
    if(c) return c;
  }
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
  // [sznm] requests Response：普通 JS 对象属性直读（宿主预置字段
  // status_code/headers/text/ok 与函数 json()/raise_for_status()）
  if(obj && obj.__pyresp){
    const v = obj[name];
    if(v === undefined) {
      throw new PyErr('AttributeError', "'Response' object has no attribute '" + name + "'");
    }
    if(typeof v === 'function') return N((a, kw) => v(a || [], kw || {}));
    return v;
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
      case 'slice': return N((a) => {
        const n = arr.length;
        let s = a.length > 0 && a[0] != null ? pyToNum(a[0]) : 0;
        let e = a.length > 1 && a[1] != null ? pyToNum(a[1]) : n;
        if(s < 0) s = Math.max(0, n + s); else s = Math.min(s, n);
        if(e < 0) e = Math.max(0, n + e); else e = Math.min(e, n);
        return arr.slice(s, e);
      });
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
      // [v1.21.44] 上游同步：deque 新方法
      case 'extendleft': return N((a) => { const xs = collectIter(iv, a[0], 0); for(const x of xs){ q.a.unshift(x); if(q.maxlen && q.a.length > q.maxlen) q.a.pop(); } return null; });
      case 'count': return N((a) => q.a.filter(x => pyEq(x, a[0])).length);
      case 'index': return N((a) => { const i = q.a.findIndex(x => pyEq(x, a[0])); if(i < 0) throw new PyErr('ValueError', pyRepr(a[0], 0) + ' is not in deque'); return i; });
      case 'insert': return N((a) => { const i = Math.trunc(pyToNum(a[0])); q.a.splice(i, 0, a[1]); if(q.maxlen && q.a.length > q.maxlen){ if(i <= 0) q.a.pop(); else q.a.shift(); } return null; });
      case 'remove': return N((a) => { const i = q.a.findIndex(x => pyEq(x, a[0])); if(i < 0) throw new PyErr('ValueError', 'deque.remove(x): x not in deque'); q.a.splice(i, 1); return null; });
      case 'reverse': return N(() => { q.a.reverse(); return null; });
      case 'copy': return N(() => { const c = {__deque: true, a: q.a.slice(), maxlen: q.maxlen}; return c; });
      case '__getitem__': return N((a) => q.a[pyIndexNorm(pyToNum(a[0]), q.a.length)]);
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
    else if(a && a.__pyobj__ && a.__lt__ && a.__lt__.__native){
      // [v1.21.45] __pyobj__ 宿主对象排序（Fraction/Decimal 等）
      r = pyTruth(callValue(a.__lt__, [b], {}, 0)) ? -1 : (pyTruth(callValue(a.__lt__, [b], {}, 0)) === false && pyEq(a, b) ? 0 : (b && b.__pyobj__ && b.__lt__ && b.__lt__.__native && pyTruth(callValue(b.__lt__, [a], {}, 0)) ? 1 : 0));
    }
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
  // [v1.21.63] 记下内建环境，builtins 模块 import 时直接镜像它
  iv.builtinsEnvRef = env;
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
    // [v1.21.45] __pyobj__ 宿主对象 len（array/xml Element 等）
    if(v && v.__pyobj__ && v.__len__){
      if(v.__len__.__native) return pyToNum(callValue(v.__len__, [], {}, 0));
      if(typeof v.__len__ === 'function') return pyToNum(v.__len__());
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
    // [v1.21.45] __pyobj__ 宿主对象（Decimal/Fraction）__int__/__index__
    if(v && v.__pyobj__){
      const f = (v.__int__ && v.__int__.__native) ? v.__int__ : ((v.__index__ && v.__index__.__native) ? v.__index__ : null);
      if(f) return Math.trunc(pyToNum(callValue(f, [], {}, 0)));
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
    // [v1.21.45] __pyinst __float__ / __pyobj__ 宿主对象（Fraction/Decimal）
    if(v && v.__pyinst){
      const f = lookupClass(v.cls, '__float__');
      if(f) return pyToNum(callValue(bindMethod(v, f), [], {}, 0));
    }
    if(v && v.__pyobj__){
      const f = (v.__float__ && v.__float__.__native) ? v.__float__ : ((v.__int__ && v.__int__.__native) ? v.__int__ : null);
      if(f) return pyToNum(callValue(f, [], {}, 0));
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
  // （库兼容探测惯用式；此前带默认值也照抛，getattr(e,'__cause__',None) 崩）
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
  // [v1.21.82] dir() 补齐代理对象：此前只认 __pyinst/__pymod/str/list，
  // gui 窗口、scene3d 场景句柄、dict、set、数字一律返回 [] —— 模型没法自查
  // API（连 w 有哪些方法都要靠猜），报错时也无从确认对象到底支持什么。
  const DIR_NOISE = { '__name__': 1, '__qualname__': 1, '__module__': 1, '__doc__': 1 };
  const DIR_DICT = ['clear','copy','fromkeys','get','items','keys','pop','popitem','setdefault','update','values'];
  const DIR_SET = ['add','clear','copy','difference','difference_update','discard','intersection',
                   'intersection_update','isdisjoint','issubset','issuperset','pop','remove',
                   'symmetric_difference','union','update'];
  const DIR_NUM = ['bit_length','conjugate','denominator','imag','is_integer','numerator','real'];
  B('dir', (args) => {
    const v = args.length ? args[0] : undefined;
    // 无参 dir() = 当前作用域名（CPython 语义）
    if(args.length === 0 || v === undefined){
      const scope = iv.curEnv || iv.modEnv;
      const names = [];
      for(const [k] of scope.v) if(!DIR_NOISE[k]) names.push(k);
      return names.sort();
    }
    if(v === null) return [];
    // [v1.21.86] __dir__ 协议（CPython 语义）与宿主自陈名单：
    // 动态属性（__getattr__ 生成的方法）只有对象自己知道有哪些，
    // 此前 dir() 只列 attrs+类命名空间，模型看不到「实际能调」的方法。
    if(v && typeof v === 'object'){
      if(Array.isArray(v.__dirnames__)) return v.__dirnames__.map(function(x){ return String(x); }).sort();
      let df = null;
      try { df = getAttr(v, '__dir__', iv); } catch(e0){ df = null; }
      if(df){
        let res = null;
        try { res = callValue(df, [], {}, 0); } catch(e1){ res = null; }
        const arr = res ? (res.__tup ? res.a : (Array.isArray(res) ? res : null)) : null;
        if(arr) return arr.map(function(x){ return String(x); }).sort();
      }
    }
    if(v && v.__pyinst){
      const names = new Set();
      for(const k of v.attrs.keys()) names.add(k);
      let c = v.cls;
      while(c){ for(const k of c.ns.keys()) if(!DIR_NOISE[k]) names.add(k); c = c.base; }
      return [...names].sort();
    }
    if(v && v.__pymod) return [...v.ns.keys()].sort();
    if(v && v.__pydict) return DIR_DICT.slice();
    if(v && v.__pyset) return DIR_SET.slice();
    if(typeof v === 'string') return STR_METHODS.slice().sort();
    if(Array.isArray(v)) return ['append','clear','copy','count','extend','index','insert','pop','remove','reverse','slice','sort'];
    if(typeof v === 'number'){
      return (typeof v === 'number' && Number.isInteger(v)) ? DIR_NUM.slice()
        : ['conjugate','denominator','imag','is_integer','numerator','real'];
    }
    if(typeof v === 'boolean') return DIR_NUM.slice();
    if(typeof v === 'function' || (v && v.__native) || (v && v.__pyfunc))
      return ['__call__','__doc__','__name__'];
    // 其余内部类型给各自的方法名，绝不能把引擎内部字段（a/b/m/step）漏出去
    if(v && v.__tup) return ['count','index'];
    if(v && v.__pybytes) return ['count','decode','endswith','find','hex','index','join','lower','replace','split','startswith','strip','upper'];
    if(v && v.__range) return ['count','index','start','step','stop'];
    if(v && v.__pyobj__){
      // 代理门面（gui.win 窗口 / w.scene3d 场景 / liveapp 句柄等）：
      // 方法就是挂在其上的普通键，跳过 __ 开头的内部标记。
      const out = [];
      for(const k of Object.keys(v)) if(k.slice(0,2) !== '__') out.push(k);
      return out.sort();
    }
    if(typeof v === 'object') return [];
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
  // [v1.21.44] 上游同步：__import__（importlib.import_module 惯用式底座）
  B('__import__', (args) => iv.importModule(pyStr(args[0]), 0));
  // [v1.21.44] 上游同步：vars()——无参=locals()；实例→__dict__ 视图
  B('vars', (args) => {
    if(args.length && args[0] && args[0].__pyinst){
      const d = new PyDict();
      for(const [k, v] of args[0].attrs) d.m.set(hashKey(k), [k, v]);
      return d;
    }
    if(args.length && args[0] && args[0].__pydict) return args[0];
    const d = new PyDict();
    const scope = iv.curEnv || iv.modEnv;
    for(const [k, v] of scope.v) d.m.set(hashKey(k), [k, v]);
    return d;
  });
  B('super', () => ({__super: true, cls: iv.curClass || null, inst: iv.curSelf || null}));
  // [v1.21.55] 缺失的内建：slice / staticmethod / classmethod / property
  B('slice', (args) => new PySliceObj(args.length > 0 ? args[0] : null,
                                      args.length > 1 ? args[1] : null,
                                      args.length > 2 ? args[2] : null));
  B('staticmethod', (args) => { const f = args[0]; if(f && typeof f === 'object') f.__staticmethod = true; return f; });
  B('classmethod', (args) => { const f = args[0]; if(f && typeof f === 'object') f.__classmethod = true; return f; });
  B('property', (args) => ({__pyobj__: true, __property: true, fget: args[0] || null, fset: args[1] || null, fdel: args[2] || null}));
  B('open', (args, kw) => pyOpen(iv, args, kw));
  // [v1.21.65] exec 内建（此前 NameError）：支持 exec(code) / exec(code, ns)，
  // 把执行后的 def/赋值回填进 ns（PyDict 或 module 对象），这才是 exec 的语义
  B('exec', (args) => {
    const src = pyStr(args[0]);
    const g = args.length > 1 ? args[1] : null;
    // [v1.21.66] exec(code) 单参：CPython 用当前 globals/locals，此处用当前模块
    // 命名空间（此前一律丢进空子环境 → exec("os.replace(...)") 报 NameError: os）
    const outerEnv = (args.length > 1) ? null : iv.modEnv;
    const sub = new globalThis.__pyInterp({
      out: (s) => iv.out(s), err: (s) => iv.errOut(s),
      // [v1.21.66] 共用文件表：exec 内 open()/os.replace 与外部完全同图
      fsShared: iv.fs, touchedShared: iv.fsTouched, deletedShared: iv.fsDeleted,
      wsLoader: iv.wsLoader, modCache: iv.modCache,
      sysMods: iv.sysMods, sysPath: iv.sysPath,
    });
    // [v1.21.66] 异常原样冒泡（否则 SystemExit 变 RuntimeError 字符串）
    sub.rethrow = true;
    // 先跑空串把 modEnv/builtinsEnv 建好并挂到 session（之后 runTop 复用同一 env）
    sub.session = { env: null };
    sub.runTop('', false);
    const env = sub.session.env;
    if (!env) throw new PyErr('RuntimeError', 'exec 初始化失败');
    // 注入已有命名空间
    const put = (k, v) => { try { env.setLocal(String(k), v); } catch (e2) { /* 跳过非法名 */ } };
    if (outerEnv) {
      for (const [k, v] of outerEnv.v) put(k, v);
    } else if (g && g.__pydict) {
      for (const [, pair] of g.m) put(pyStr(pair[0]), pair[1]);
    } else if (g && g.__pyinst && g.attrs) {
      for (const [k, v] of g.attrs) put(k, v);
    } else if (g && g.__pymodule && g.ns) {
      for (const [k, v] of g.ns) put(k, v);
    }
    let r = null;
    try {
      r = sub.runTop(src, true);
    } catch (e3) {
      // return 出现在 exec 顶层：CPython 里是 SyntaxError，这里宽容当正常结束
      if (e3 && e3.__ret) r = { ok: true };
      else throw e3;   // 其余（SystemExit / ValueError / 任意 PyErr）原样交给调用方
    }
    if (r && r.ok === false) {
      throw new PyErr('RuntimeError', 'exec 执行失败: ' +
        String(r.error || '').trim().split('\n').slice(-1)[0]);
    }
    // 回填（跳过内建注入的 dunder）
    const keys = [];
    for (const [k, v] of env.v) if (!/^__/.test(k)) keys.push([k, v]);
    if (outerEnv) {
      for (const [k, v] of keys) { try { outerEnv.setLocal(k, v); } catch (e5) { /* 非法名跳过 */ } }
    } else if (g && g.__pydict) {
      for (const [k, v] of keys) g.m.set(hashKey(k), [k, v]);
    } else if (g && g.__pyinst && g.attrs) {
      for (const [k, v] of keys) g.attrs.set(k, v);
    } else if (g && g.__pymodule && g.ns) {
      for (const [k, v] of keys) g.ns.set(k, v);
    }
    return null;
  });
  // [v1.21.65] globals()/locals()：返回当前模块命名空间快照（exec 常用）
  B('globals', () => {
    const d = new PyDict();
    const env = iv.modEnv;
    if (env) {
      let e = env, g = 0;
      while (e && g++ < 64) {
        for (const [k, v] of e.v) d.m.set(hashKey(k), [k, v]);
        e = e.parent;
      }
    }
    return d;
  });
  B('locals', () => {
    const d = new PyDict();
    const env = iv.modEnv;
    if (env) for (const [k, v] of env.v) d.m.set(hashKey(k), [k, v]);
    return d;
  });
  // [v1.21.71] exit()/quit() 与 sys.exit 同归一逻辑（见 mkSystemExit）
  B('exit', (args) => { throw globalThis.__pyMkSystemExit(args); });
  B('quit', (args) => { throw globalThis.__pyMkSystemExit(args); });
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
  // （此前除 ValueError 外 str(e) 都是 '<XXXError object>'）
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
    // KeyError 的 str() 是 repr(args[0])（'k' 带引号），其余 str(args[0])
    const excArgText = (self, forceRepr) => {
      const a = self.attrs.get('args');
      const list = (a && a.__tup) ? a.a : (Array.isArray(a) ? a : []);
      if(!list.length) return '';
      const isKey = (self.cls && self.cls.name === 'KeyError');
      // KeyError('k') → str = "'k'"（字符串直接加引号，不做 pyRepr 二次转义）
      const one = (x) => {
        if(isKey && typeof x === 'string') return "'" + x + "'";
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
    if(v && v.__cls){   // [v1.21.73] 容器子类实例（原生数组/PyDict/PySet）
      let c0 = v.__cls;
      while(c0){ if(c0 === t) return true; c0 = c0.base; }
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
  // [v1.21.43] 路径归一：'./x'、'/x' 与 fs 相对键 'x' 同图（os.listdir('.')
  // 列出的名字直接 open 必须能读——此前 './x' 键不存在必 FileNotFoundError）
  let path = pyStr(args[0]).replace(/\\/g, '/');
  while(path.startsWith('./')) path = path.slice(2);
  while(path.startsWith('/')) path = path.slice(1);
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
  // [v1.21.107] 'wb' 写出来的字节必须标记成二进制：pysandbox 落库时按
  // latin1→base64 直映；不标记就会当 UTF-8 文本编码，0x80~0xFF 的字节被膨胀成
  // 两字节（wav/zip/png 全废）。此前只有 wave/zipfile 模块自己打过这个标记。
  if(mode.indexOf('b') >= 0 && /[wax]/.test(mode)){
    if(!iv.__binPaths) iv.__binPaths = {};
    iv.__binPaths[path] = 1;
  }
  if(mode.startsWith('w')){ f.data = ''; iv.write(path, ''); }
  // [v1.21.66] 'x' 独占创建：真 Python 会立刻建出空文件（此前不建 →
  // with open(p,'x') as f: ... 后 os.replace(p,...) 报 FileNotFoundError）
  if(mode.startsWith('x')){ f.data = ''; iv.write(path, ''); }
  // [v1.21.107] 'rb' 的 read 要给 bytes：旧实现一律返回 str，于是
  // d[:4] == b'RIFF' 这类校验永远 False（str 比 bytes），二进制自检全废。
  const asMode = function (str) {
    if(mode.indexOf('b') < 0) return str;
    const arr = new Array(str.length);
    for(let i = 0; i < str.length; i++) arr[i] = str.charCodeAt(i) & 0xff;
    return new PyBytes(arr);
  };
  f.read = (n) => {
    if(mode[0] !== 'r' && !mode.includes('+')) throw new PyErr('OSError', 'File not open for reading');
    if(n === undefined || n === null){ const rest = f.data.slice(f.pos); f.pos = f.data.length; return asMode(rest); }
    const rest = f.data.slice(f.pos, f.pos + pyToNum(n));
    f.pos += pyToNum(n);
    return asMode(rest);
  };
  f.readline = () => {
    const nl = f.data.indexOf('\n', f.pos);
    if(nl < 0){ const rest = f.data.slice(f.pos); f.pos = f.data.length; return asMode(rest); }
    const rest = f.data.slice(f.pos, nl + 1);
    f.pos = nl + 1;
    return asMode(rest);
  };
  f.readlines = () => {
    const rest = f.data.slice(f.pos);
    f.pos = f.data.length;
    return rest.split('\n').map((x, i, arr) => i < arr.length - 1 ? x + '\n' : x).filter(x => x !== '');
  };
  // [v1.21.107] bytes 写入必须按**字节**落盘。旧实现 f.data += pyStr(s) 把
  // PyBytes 走 repr 变成字面量 "b'RIFF\xe4...'"——wav/zip/png 全是这样写坏的
  // （头 4 字节成了 b'RI → 解码器必炸）。fs 内部用 latin1 一个字符存一个字节，
  // 与 open('w') 写 chr(b) 拼出的字符串完全同构，落盘走 latin1ToB64 无损。
  const binOf = function (v) {
    if(v && v.__pybytes){
      const b = v.b;
      let out = '';
      // 分块拼接：几十万字节时逐字符 += 会退化，先按 4096 切片再 join
      const CH = 4096;
      for(let i = 0; i < b.length; i += CH){
        const part = [];
        const end = Math.min(b.length, i + CH);
        for(let j = i; j < end; j++) part.push(String.fromCharCode(b[j] & 0xff));
        out += part.join('');
      }
      return out;
    }
    return pyStr(v);
  };
  f.write = (s) => {
    // [v1.21.66] 'x'（独占创建）同样是可写模式
    if(mode[0] !== 'w' && mode[0] !== 'a' && mode[0] !== 'x' && !mode.includes('+')) throw new PyErr('OSError', 'File not open for writing');
    const chunk = binOf(s);
    f.data += chunk;
    iv.write(path, f.data);
    return chunk.length;
  };
  f.writelines = (lines) => { for(const l of collectIter(iv, lines, 0)) f.write(l); return null; };
  f.seek = (n) => { f.pos = pyToNum(n); return f.pos; };
  f.tell = () => f.pos;
  // [sznm] close 仅写模式落盘（r 模式 close 回写会污染 fsTouched——
  // 旧 pyjs 语义：读句柄 close 不产生 writes）
  f.close = () => { if(mode[0] !== 'r' || mode.includes('+')) iv.write(path, f.data); return null; };
  f.flush = () => null;
  f.readable = () => true; f.writable = () => true;
  f.__enter__ = new PyNative('__enter__', () => f);
  // [v1.21.66] with 退出必须 close（此前 __exit__ 只 return false，
  // 缓冲内容靠 f.write 的即时写碰巧还在，但 close 语义/落盘钩子全跳过）
  f.__exit__ = new PyNative('__exit__', () => { try { f.close(); } catch (e4) { /* 忽略二次写失败 */ } return false; });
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
  // [v1.21.63] import builtins（此前 NameError：模块表里没有）
  builtins(iv){
    const m = new PyModule('builtins');
    const src = iv.builtinsEnvRef || iv.builtinsEnv;
    if(src && src.v){
      for(const [k, v] of src.v) m.ns.set(k, v);
      let par = src.parent;
      let guard = 0;
      while(par && guard++ < 8){
        for(const [k, v] of par.v) if(!m.ns.has(k)) m.ns.set(k, v);
        par = par.parent;
      }
    }
    return m;
  },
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
    // [v1.21.44] 上游同步：nsmallest/nlargest/merge
    N('nsmallest', (a) => { const n = Math.trunc(pyToNum(a[0])); const items = collectIter(iv, a[1], 0); return items.slice().sort((x, y) => heapLt(x, y) ? -1 : (heapLt(y, x) ? 1 : 0)).slice(0, n); });
    N('nlargest', (a) => { const n = Math.trunc(pyToNum(a[0])); const items = collectIter(iv, a[1], 0); return items.slice().sort((x, y) => heapLt(x, y) ? -1 : (heapLt(y, x) ? 1 : 0)).slice(-n).reverse(); });
    N('merge', (a) => {
      const rows = a.map(x => collectIter(iv, x, 0));
      const out = [];
      while(true){
        let best = null, bi = -1;
        for(let i = 0; i < rows.length; i++){
          if(rows[i].length && (best === null || heapLt(rows[i][0], best))){ best = rows[i][0]; bi = i; }
        }
        if(bi < 0) break;
        out.push(rows[bi].shift());
      }
      let i = 0;
      return {__isiter: true, next(){ if(i >= out.length) throw new StopIt(); return out[i++]; }};
    });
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
    const runFn = (a, kw) => {
      const stmt = a.length ? a[0] : (kw && kw.stmt !== undefined ? kw.stmt : null);
      const number = a.length > 1 && a[1] !== null && a[1] !== undefined ? pyToNum(a[1]) : (kw && kw.number !== undefined ? pyToNum(kw.number) : 1000000);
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
    // [v1.21.57] math 补件
    const toArr = (v) => (Array.isArray(v) ? v : (v && v.__tup ? v.a : (v && v.__ndarray ? v.data : (v && v.__range ? (() => { const o = []; for(let i2 = v.start; i2 < v.stop; i2 += v.step) o.push(i2); return o; })() : []))));
    N('fsum', (a) => { let t = 0, c = 0; for(const v of toArr(a[0])){ const x = pyToNum(v) - c; const y = t + x; c = (y - t) - x; t = y; } return t; });
    N('sinh', (a) => Math.sinh(pyToNum(a[0])));
    N('cosh', (a) => Math.cosh(pyToNum(a[0])));
    N('tanh', (a) => Math.tanh(pyToNum(a[0])));
    N('erf', (a) => { const x = pyToNum(a[0]); const t = 1 / (1 + 0.3275911 * Math.abs(x));
      const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
      return x >= 0 ? y : -y; });
    N('erfc', (a) => 1 - (function(x){ const t = 1 / (1 + 0.3275911 * Math.abs(x));
      const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
      return x >= 0 ? y : -y; })(pyToNum(a[0])));
    const gammaFn = (z) => { const g = 7;
      const C = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
                 -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
      if(z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gammaFn(1 - z));
      const zz = z - 1; let x = C[0];
      for(let i = 1; i < g + 2; i++) x += C[i] / (zz + i);
      const t = zz + g + 0.5;
      return Math.sqrt(2 * Math.PI) * Math.pow(t, zz + 0.5) * Math.exp(-t) * x; };
    N('gamma', (a) => gammaFn(pyToNum(a[0])));
    N('lgamma', (a) => Math.log(Math.abs(gammaFn(pyToNum(a[0])))));
    N('modf', (a) => { const v = pyToNum(a[0]); const ip = v < 0 ? Math.ceil(v) : Math.floor(v); return new Tup([v - ip, ip]); });
    N('frexp', (a) => { const v = pyToNum(a[0]); if(v === 0) return new Tup([0, 0]); const ex = Math.floor(Math.log2(Math.abs(v))) + 1; return new Tup([v / Math.pow(2, ex), ex]); });
    N('ldexp', (a) => pyToNum(a[0]) * Math.pow(2, pyToNum(a[1])));
    N('ulp', (a) => { const v = Math.abs(pyToNum(a[0])); return v >= 1 ? Number.EPSILON * v : Number.EPSILON; });
    N('nextafter', (a) => { const x = pyToNum(a[0]), y = pyToNum(a[1]); if(x === y) return y; return x + (y > x ? 1 : -1) * Math.abs(x || 1) * Number.EPSILON; });
    N('dist', (a) => { const p2 = toArr(a[0]).map(pyToNum), q2 = toArr(a[1]).map(pyToNum);
      let s2 = 0; for(let i = 0; i < Math.min(p2.length, q2.length); i++) s2 += (p2[i] - q2[i]) ** 2; return Math.sqrt(s2); });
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
    // [v1.21.44] 上游同步：math 新函数
    N('comb', (a) => { let n = Math.trunc(pyToNum(a[0])), k = Math.trunc(pyToNum(a[1])); if(k < 0 || k > n) return 0; k = Math.min(k, n - k); let r = 1; for(let i = 1; i <= k; i++) r = r * (n - k + i) / i; return Math.round(r); });
    N('perm', (a) => { const n = Math.trunc(pyToNum(a[0])), k = a.length > 1 ? Math.trunc(pyToNum(a[1])) : n; if(k < 0 || k > n) return 0; let r = 1; for(let i = n - k + 1; i <= n; i++) r *= i; return r; });
    // [v1.21.45] 上游同步：math.fmod（C 语义 x%y，符号随 x；上游 Math.fmod 不存在系 bug，自实现）
    N('fmod', (a) => { const x = pyToNum(a[0]), y = pyToNum(a[1]); if(y === 0) throw new PyErr('ValueError', 'math domain error'); return x % y; });
    N('remainder', (a) => { const x = pyToNum(a[0]), y = pyToNum(a[1]); let r = x % y; if(r !== 0 && Math.abs(r) > Math.abs(y) / 2) r -= Math.sign(r) * Math.abs(y); return r; });
    N('dist', (a) => { const p = collectIter(iv, a[0], 0).map(pyToNum), q = collectIter(iv, a[1], 0).map(pyToNum); return Math.hypot(...p.map((x, i) => x - q[i])); });
    N('isclose', (a, kw) => { const x = pyToNum(a[0]), y = pyToNum(a[1]); const rel = kw && kw.rel_tol !== undefined ? pyToNum(kw.rel_tol) : (a.length > 2 ? pyToNum(a[2]) : 1e-9); const abs = kw && kw.abs_tol !== undefined ? pyToNum(kw.abs_tol) : (a.length > 3 ? pyToNum(a[3]) : 0.0); return Math.abs(x - y) <= Math.max(rel * Math.max(Math.abs(x), Math.abs(y)), abs); });
    N('cbrt', (a) => Math.cbrt(pyToNum(a[0])));
    N('expm1', (a) => Math.expm1(pyToNum(a[0])));
    N('log1p', (a) => Math.log1p(pyToNum(a[0])));
    N('nextafter', (a) => { const x = pyToNum(a[0]), y = pyToNum(a[1]); if(x === y) return x; return x < y ? Math.min(x + Number.EPSILON * Math.max(Math.abs(x), 1), y) : Math.max(x - Number.EPSILON * Math.max(Math.abs(x), 1), y); });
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
    // [v1.21.57] random 补件
    N('uniform', (a) => pyToNum(a[0]) + rnd() * (pyToNum(a[1]) - pyToNum(a[0])));
    const gauss = (mu, sigma) => { let u = 0, v = 0; while(!u) u = rnd(); while(!v) v = rnd(); return mu + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    N('gauss', (a) => gauss(pyToNum(a[0]), pyToNum(a[1])));
    N('normalvariate', (a) => gauss(pyToNum(a[0]), pyToNum(a[1])));
    N('expovariate', (a) => { let u = 0; while(!u) u = rnd(); return -Math.log(u) / (pyToNum(a[0]) || 1); });
    N('triangular', (a) => { const lo = pyToNum(a[0]), hi = pyToNum(a[1]), md = a.length > 2 ? pyToNum(a[2]) : (lo + hi) / 2;
      const u = rnd(), c = (md - lo) / ((hi - lo) || 1);
      return u < c ? lo + Math.sqrt(u * (hi - lo) * (md - lo)) : hi - Math.sqrt((1 - u) * (hi - lo) * (hi - md)); });
    N('betavariate', (a) => { const al = pyToNum(a[0]), be = pyToNum(a[1]);
      const g = (k) => { let s2 = 0; for(let i = 0; i < Math.max(1, Math.round(k)); i++){ let u = 0; while(!u) u = rnd(); s2 -= Math.log(u); } return s2; };
      const x = g(al), y = g(be); return x / ((x + y) || 1); });
    N('gammavariate', (a) => { const al = pyToNum(a[0]), be = pyToNum(a[1]) || 1;
      let s2 = 0; for(let i = 0; i < Math.max(1, Math.round(al)); i++){ let u = 0; while(!u) u = rnd(); s2 -= Math.log(u); } return s2 * be; });
    N('choices', (a, kw) => {
      const items = collectIter(iv, a[0], 0).slice();
      const k = kw && kw.k !== undefined ? Math.trunc(pyToNum(kw.k)) : (a.length > 1 && typeof a[1] === 'number' ? Math.trunc(pyToNum(a[1])) : 1);
      const out = []; for(let i = 0; i < k; i++) out.push(items[Math.floor(rnd() * items.length)]); return out; });
    N('randrange', (a) => { const st = a.length > 1 ? Math.trunc(pyToNum(a[0])) : 0;
      const en = a.length > 1 ? Math.trunc(pyToNum(a[1])) : Math.trunc(pyToNum(a[0]));
      const sp = a.length > 2 ? Math.trunc(pyToNum(a[2])) : 1;
      const n = Math.max(1, Math.ceil((en - st) / sp)); return st + sp * Math.floor(rnd() * n); });
    N('binomialvariate', (a) => { const n = Math.trunc(pyToNum(a[0])), pr = pyToNum(a[1]); let c = 0; for(let i = 0; i < n; i++) if(rnd() < pr) c++; return c; });
    return m;
  },
  // [v1.21.61] samjs：用户插件傻瓜入口（注册 / 从文件加载 / 列插件）
  samjs(iv){
    const m = new PyModule('samjs');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const toMod = (name, obj) => {
      const mod = new PyModule(String(name));
      if(obj && obj.__pymod){ for(const [k, v] of obj.ns) mod.ns.set(k, v); return mod; }
      if(obj && obj.__pydict){ for(const [, p] of obj.m) mod.ns.set(String(p[0]), p[1]); return mod; }
      if(obj && obj.attrs){ for(const [k, v] of obj.attrs) mod.ns.set(k, v); return mod; }   // SimpleNamespace
      if(obj && typeof obj === 'object' && !Array.isArray(obj)){
        for(const k of Object.keys(obj)) if(!k.startsWith('__')) mod.ns.set(k, obj[k]);
      }
      return mod;
    };
    N('register', (a) => {
      const name = pyStr(a[0]);
      const mod = toMod(name, a.length > 1 ? a[1] : null);
      iv.modCache.set(name, mod);
      iv.regSysMod(name, mod);
      if(iv.sysMods && iv.sysMods.m) iv.sysMods.m.set(hashKey(name), [name, mod]);
      return mod;
    });
    N('unregister', (a) => {
      const name = pyStr(a[0]);
      iv.modCache.delete(name);
      if(iv.sysMods && iv.sysMods.m) iv.sysMods.m.delete(hashKey(name));
      return true;
    });
    N('modules', () => Object.keys(globalThis.__pyModules || {}).sort());
    N('registered', () => {
      const out = [];
      if(iv.sysMods && iv.sysMods.m) for(const [, p] of iv.sysMods.m) out.push(p[0]);
      return out;
    });
    // 从工作区文件加载并注册：samjs.load('plugins/x.py', 'x')
    N('load', (a) => {
      const path = pyStr(a[0]).replace(/^\/+/, '');
      const src = iv.fs ? iv.fs[path] : undefined;
      if(src === undefined) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + path + "'");
      let name = a.length > 1 ? pyStr(a[1]) : path.split('/').pop().replace(/\.py$/, '');
      const mod = new PyModule(name);
      iv.modCache.set(name, mod);
      const sub = iv.spawnChild ? iv.spawnChild() : new globalThis.__pyInterp({
        out: () => {}, err: () => {}, fsShared: iv.fs, fs: iv.fs, fsTouchedShared: iv.fsTouched, deletedShared: iv.fsDeleted, wsLoader: iv.wsLoader, modCache: iv.modCache,
        sysMods: iv.sysMods, sysPath: iv.sysPath
      });
      if(sub.__modInit === undefined) sub.__modInit = { name: name, package: '' };
      const r = sub.runTop(String(src));
      if(r && r.ok === false){
        iv.modCache.delete(name);
        throw new PyErr('ImportError', "加载 '" + path + "' 失败: " + String(r.error || '').split('\n').filter(x => x.trim()).slice(-1)[0]);
      }
      for(const [k, v] of sub.modEnv.v) mod.ns.set(k, v);
      mod.ns.set('__name__', name);
      mod.ns.set('__file__', path);
      iv.regSysMod(name, mod);
      if(iv.sysMods && iv.sysMods.m) iv.sysMods.m.set(hashKey(name), [name, mod]);
      return mod;
    });
    N('plugins', () => {
      const out = [];
      if(iv.fs) for(const k of Object.keys(iv.fs)){
        if(/^plugins\/.+\.py$/.test(k)) out.push(k);
        else if(/^plugins\/[^/]+\/__init__\.py$/.test(k)) out.push(k);
      }
      return out.sort();
    });
    N('path', (a) => {
      if(a.length && a[0] != null){ const p = pyStr(a[0]).replace(/^\/+|\/+$/g, ''); if(iv.sysPath.indexOf(p) < 0) iv.sysPath.push(p); }
      return iv.sysPath;
    });
    N('reload', (a) => {
      const nm = pyStr(a[0]);
      iv.modCache.delete(nm);
      if(iv.sysMods && iv.sysMods.m) iv.sysMods.m.delete(hashKey(nm));
      return iv.importModule(nm, 0);
    });
    m.ns.set('__name__', 'samjs');
    m.ns.set('VERSION', '1.21.61');
    return m;
  },
  // [v1.21.60] importlib：动态导入 / 重载，配合 sys.modules 做用户级扩展
  importlib(iv){
    const m = new PyModule('importlib');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('import_module', (a) => {
      const name = pyStr(a[0]);
      const pkg = a.length > 1 ? pyStr(a[1]) : '';
      const full = (pkg && name.charAt(0) === '.') ? (pkg + name) : name;
      return iv.importModule(full, 0);
    });
    N('invalidate_caches', () => null);
    N('reload', (a) => {
      const mod = a[0];
      const nm = (mod && (mod.name || (mod.ns && mod.ns.get('__name__')))) || '';
      if(!nm) throw new PyErr('TypeError', 'reload() argument must be a module');
      // 清掉缓存与 sys.modules 里的登记，强制重跑源码
      iv.modCache.delete(nm);
      if(iv.sysMods && iv.sysMods.m) iv.sysMods.m.delete(hashKey(nm));
      return iv.importModule(nm, 0);
    });
    // [v1.21.61] importlib.util：从任意工作区文件按 CPython 三段式加载
    //   spec = spec_from_file_location('m', 'plugins/m.py')
    //   mod = module_from_spec(spec); spec.loader.exec_module(mod)
    const util = new PyModule('importlib.util');
    const U = (n, f) => util.ns.set(n, new PyNative(n, f));
    U('spec_from_file_location', (a) => {
      const name = pyStr(a[0]);
      const path = pyStr(a[1]).replace(/^\/+/, '');
      const src = iv.fs ? iv.fs[path] : undefined;
      if(src === undefined) return null;
      const spec = {
        __pyobj__: true, name: name, origin: path, has_location: true,
        loader: {
          __pyobj__: true,
          exec_module: new PyNative('exec_module', (b) => {
            const mod = b[0];
            const sub = new globalThis.__pyInterp({
              out: () => {}, err: () => {}, fsShared: iv.fs, fs: iv.fs, fsTouchedShared: iv.fsTouched, deletedShared: iv.fsDeleted, wsLoader: iv.wsLoader,
              modCache: iv.modCache, sysMods: iv.sysMods, sysPath: iv.sysPath
            });
            sub.__modInit = { name: name, package: '' };
            const r = sub.runTop(String(src));
            if(r && r.ok === false){
              throw new PyErr('ImportError', "exec_module '" + path + "' 失败: " + String(r.error || '').split('\n').filter(x => x.trim()).slice(-1)[0]);
            }
            for(const [k, v] of sub.modEnv.v){
              if(k === '__name__' || k === '__builtins__') continue;
              if(mod && mod.ns) mod.ns.set(k, v);
            }
            if(mod && mod.ns){ mod.ns.set('__name__', name); mod.ns.set('__file__', path); }
            iv.modCache.set(name, mod);
            iv.regSysMod(name, mod);
            return null;
          }),
        },
      };
      return spec;
    });
    U('module_from_spec', (a) => {
      const spec = a[0];
      const mod = new PyModule((spec && spec.name) || 'module');
      if(spec && spec.origin) mod.ns.set('__file__', spec.origin);
      return mod;
    });
    U('find_spec', (a) => {
      const name = pyStr(a[0]);
      if((globalThis.__pyModules || {})[name]) return { __pyobj__: true, name: name, origin: 'builtin' };
      return null;
    });
    m.ns.set('util', util);
    m.ns.set('__name__', 'importlib');
    return m;
  },
  json(iv){
    // [sznm] jsonParse：JS 值 → samjs Python 值（上游缺失——json.loads/load
    // 引用了未定义的 jsonParse；对象→PyDict、数组→列表、bool→True/False）
    // [sznm] JSON.parse 一次 + 纯 JS→Python 值转换（递归分支不再 parse，
    // 字符串值原样保留——上游缺失此实现导致 json.loads/load 全废）
    const jsonToPy = (j) => {
      if (j === null || j === undefined) return null;
      if (typeof j === 'boolean' || typeof j === 'number' || typeof j === 'string') return j;
      if (Array.isArray(j)) return j.map(x => jsonToPy(x));
      if (typeof j === 'object') {
        const D = new PyDict();
        // 引擎约定：m.set(hashKey(k), [k, v])（键需归一，值是 [k,v] 对）
        for (const k of Object.keys(j)) D.m.set(hashKey(k), [k, jsonToPy(j[k])]);
        return D;
      }
      return null;
    };
    const jsonParse = (txt) => {
      let j;
      try { j = JSON.parse(String(txt)); } catch (e) {
        throw new PyErr('JSONDecodeError', 'Invalid JSON: ' + String(e.message).slice(0, 80));
      }
      return jsonToPy(j);
    };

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
    N('load', (a) => jsonParse((a[0] && a[0].data) || (a[0] && a[0].path && iv.fs[a[0].path]) || pyStr(a[0])));
    // [v1.21.44] base 接内建 ValueError 类（except ValueError 类对象匹配走
    // cls.base 链；字符串形态匹配走 PARENT_OF——两路都通）
    m.ns.set('JSONDecodeError', (() => {
      const c = new PyClass('JSONDecodeError', null);
      c.builtinExc = true;
      try { const ve = iv.builtinsEnv && iv.builtinsEnv.get('ValueError'); if(ve && ve.__pyclass) c.base = ve; } catch(eB){ /* 忽略 */ }
      return c;
    })());
    // [v1.21.57] json.encoder / json.scanner 占位（第三方库 import 时常用）
    const encMod = new PyModule('json.encoder');
    encMod.ns.set('JSONEncoder', new PyNative('JSONEncoder', () => ({__pyobj__: true, encode: new PyNative('encode', (a2) => m.ns.get('dumps').fn([a2[0]], {}))})));
    m.ns.set('encoder', encMod);
    const scMod = new PyModule('json.scanner');
    scMod.ns.set('make_scanner', new PyNative('make_scanner', (a2) => a2[0]));
    m.ns.set('scanner', scMod);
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
    // [v1.21.57] hashlib.new(name, data)
    N('new', (a) => {
      const nm = pyStr(a[0]).toLowerCase();
      const f = m.ns.get(nm);
      if(!f) throw new PyErr('ValueError', "unsupported hash type '" + nm + "'");
      return f.fn ? f.fn([a[1]], {}) : callValue(f, [a[1]], {}, 0);
    });
    return m;
  },
  string(iv){
    const m = new PyModule('string');
    m.ns.set('ascii_lowercase', 'abcdefghijklmnopqrstuvwxyz');
    m.ns.set('ascii_uppercase', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    m.ns.set('ascii_letters', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
    // [v1.21.57] string.Template（$var / ${var} 替换）
    m.ns.set('Template', new PyNative('Template', (a) => {
      const tpl = pyStr(a[0]);
      const sub = (kw) => tpl.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
        (mm, b1, b2) => { const key = b1 || b2;
          if(kw && kw[key] !== undefined) return pyStr(kw[key]);
          throw new PyErr('KeyError', key); });
      const o = {__pyobj__: true, template: tpl, pattern: tpl};
      o.substitute = new PyNative('substitute', (args, kw) => sub(kw));
      o.safe_substitute = new PyNative('safe_substitute', (args, kw) => tpl.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (mm, b1, b2) => { const key = b1 || b2; return kw && kw[key] !== undefined ? pyStr(kw[key]) : mm; }));
      return o; }));
    m.ns.set('digits', '0123456789');
    m.ns.set('hexdigits', '0123456789abcdefABCDEF');
    m.ns.set('octdigits', '01234567');
    m.ns.set('punctuation', '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');
    m.ns.set('whitespace', ' \t\n\r\x0b\x0c');
    m.ns.set('printable', '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~ \t\n\r\x0b\x0c');
    m.ns.set('capwords', new PyNative('capwords', (a) => pyStr(a[0]).trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')));
    return m;
  },
  // [v1.21.74] svc —— 端内常驻任务（「准服务」）
  // 定位：小程序不能监听端口、不能真开线程、切后台还会被挂起；所以「常驻」
  // 在这里 = 解释器会话级任务表 + 宿主每 500ms 驱动一次 tick。生命周期与
  // 当前 chat 页面（会话）一致，前台聊天期间可持续推进，页面销毁即回收。
  svc(iv){
    const m = new PyModule('svc');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const tbl = () => { if(!iv.__tasks) iv.__tasks = []; return iv.__tasks; };
    let seq = 0;
    const add = (sec, fn, repeat, name) => {
      if(!fn) throw new PyErr('TypeError', 'svc.every/svc.after 的第 2 个参数必须是可调用对象（函数）');      // [v1.21.74] 只有会被宿主 tick 驱动的顶层解释器才能登记任务：
      // exec/eval 的子解释器不在驱动链上，登记了就是「永不执行的孤儿任务」，
      // 与其静默失效，不如当场报错讲清楚。
      if(iv.__tasksDriver !== true) throw new PyErr('RuntimeError',
        'svc.every/svc.after 只能在顶层 python_exec 代码里登记（exec/eval 的子解释器不参与定时驱动）。'
        + '请把 svc.every(...) 写在 python_exec 的顶层，函数体里只放纯逻辑。');
      let s = 0.05;
      try { s = Number(pyToNum(sec)); } catch(e){ s = 0.05; }
      if(!isFinite(s) || s <= 0) s = 0.05;
      if(s < 0.05) s = 0.05;
      const id = ++seq;
      const t = {
        id: id, fn: fn, interval: repeat ? s * 1000 : 0,
        nextAt: Date.now() + s * 1000, repeat: !!repeat,
        name: String(name === undefined || name === null ? ('task' + id) : name),
        runs: 0, errors: 0, dead: false, slow: 0
      };
      tbl().push(t);
      return id;
    };
    N('every', (a) => add(a[0], a[1], true, a[2]));
    N('after', (a) => add(a[0], a[1], false, a[2]));
    N('cancel', (a) => {
      const id = Number(pyToNum(a[0]));
      const L = tbl();
      for(let i = 0; i < L.length; i++) if(L[i].id === id){ L.splice(i, 1); return true; }
      return false;
    });
    N('cancel_all', () => { tbl().length = 0; return null; });
    N('count', () => tbl().length);
    N('list', () => {
      const now = Date.now();
      return tbl().map(function(t){
        const eta = t.repeat ? (Math.round(Math.max(0, t.nextAt - now) / 100) / 10) : null;
        return '#' + t.id + ' ' + t.name + (t.repeat ? (' 每' + (t.interval / 1000) + 's')
          : ' 一次性') + (eta === null ? '' : (' 下次' + eta + 's后')) +
          ' 已跑' + t.runs + '次' + (t.errors ? (' 异常' + t.errors + '次') : '') +
          (t.dead ? (' [已停用：' + (t.deadReason || '未知原因') + ']') : '') +
          // [v1.21.89] 最近一次错误摘要：不用再猜「为什么不跑了」
          (t.lastError ? (' 最近错误：' + String(t.lastError).slice(0, 160)) : '');
      });
    });
    N('logs', (a) => {
      let n = Number(pyToNum(a[0]));
      if(!isFinite(n) || n <= 0) n = 50;
      n = Math.min(200, n);
      const L = iv.__taskLog || [];
      return L.slice(Math.max(0, L.length - n));
    });
    N('clear_logs', () => { if(iv.__taskLog) iv.__taskLog.length = 0; return null; });
    m.ns.set('__doc__', '端内常驻任务：svc.every(秒, 函数[, 名字]) / svc.after(秒, 函数) / '
      + 'svc.cancel(id) / svc.cancel_all() / svc.list() / svc.logs(n) / svc.count()');
    return m;
  },

  // [v1.21.75] gui —— 端内窗口层（Py 直接画界面）
  // 定位：不是「移植桌面」，而是给 Py 一个最小的窗口/控件协议。Py 描述界面，
  // 小程序用原生组件渲染（可拖动、可多开、叠在聊天页之上）。没有 wasm、没有
  // 网络、没有服务器参与：全部在主线程内存里生成，随会话解释器一起回收。
  // 限制：窗口内不支持任意 HTML/JS（微信没有可嵌入的 iframe），只提供原语控件。
  gui(iv){
    const m = new PyModule('gui');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // [v1.21.93] dirty：Python 侧任何界面改动都自增一次。页面在 svc tick 后比对它，
    // 变了才 setData 重绘——这是「3D 画面只在点击时刷新」的根因修复：
    // 此前 tick 驱动改了场景却没人通知页面，只有用户点一下（走 guiEvent）才重绘。
    const root = () => {
      if(!iv.__gui) iv.__gui = { seq: 0, wins: [], cbs: {}, dirty: 0, shots: [], shotSeq: 0, shotState: {} };
      // [v1.21.104] 老解释器对象补齐截图字段（跨版本热重载时不至于 undefined）
      const g = iv.__gui;
      if(!g.shots) g.shots = [];
      if(!g.shotSeq) g.shotSeq = 0;
      if(!g.shotState) g.shotState = {};
      return g;
    };
    const bumpUI = () => { try { root().dirty = (root().dirty || 0) + 1; } catch(e){} };
    // [v1.21.91] 窗口名额 4→6；liveapp 浮层不占这里的名额（两套分池计数）
    const MAXW = 6, MAXI = 60;
    const txt = (v) => (v === null || v === undefined) ? '' : (typeof v === 'string' ? v : String(v));
    const num = (v, d) => {
      if(v === null || v === undefined) return d;
      if(typeof v === 'number') return isFinite(v) ? v : d;
      let n;
      try { n = Number(pyToNum(v)); } catch(e){ return d; }   // pyToNum 对 list/None 会抛
      return isFinite(n) ? n : d;
    };
    const findWin = (id) => { const r = root(); for(let i=0;i<r.wins.length;i++) if(r.wins[i].id===id) return r.wins[i]; return null; };

    const mkWin = (title, w, h) => {
      const r = root();
      if(r.wins.length >= MAXW) {
        const names = r.wins.map((x) => '「' + x.title + '」').join(' ');
        throw new PyErr('RuntimeError',
          '已开 ' + r.wins.length + ' 个窗口：' + names + '（上限 ' + MAXW + '）。' +
          '先 w.close() 掉不用的；liveapp 浮层不占这个名额。');
      }
      const id = ++r.seq;
      const win = { id: id, title: txt(title) || ('窗口 ' + id),
        w: Math.max(200, Math.min(600, num(w, 320))),
        h: Math.max(140, Math.min(720, num(h, 320))),
        // [v1.21.105] 窗口 UI 状态：min/max 由页面按钮与 Python 双方控制，
        // uiRev 每次显式改就 +1，页面靠它判断「是 Python 改的还是自己改的」。
        min: false, max: false, uiRev: 0,
        items: [] };
      r.wins.push(win);
      const push = (it) => {
        const wv = findWin(id);
        if(!wv) throw new PyErr('RuntimeError', '窗口已关闭，无法再写入内容');
        if(wv.items.length >= MAXI) return null;
        wv.items.push(it);
        bumpUI();
        return it;
      };
      const obj = { __pyobj__: true, __guiwin__: id, id: id };
      // [v1.21.112] 原生控件的参数契约：白名单之外一律抛 TypeError。
      // 此前多余参数被静默吞掉 —— 传了 width/color/align 不报错也不生效，
      // 只能靠 snapshot 回读才发现字段根本没进渲染树。静默吞参数是最贵的沉默：
      // 开发者会反复试探、误以为「写对了只是没渲染」。
      const strictArgs = (fname, fn, maxArgc, allowedKw) => new PyNative(fname, (a, kw) => {
        const n = (a || []).length;
        if(n > maxArgc){
          throw new PyErr('TypeError', fname + '() 最多 ' + maxArgc + ' 个位置参数，收到 ' + n +
            ' 个。样式/宽高/并排用关键字参数（fg/bg/size/w/width/inline/align…），' +
            '网格/坐标/自由摆放用 scene3d。');
        }
        if(kw){
          const bad = Object.keys(kw).filter((k) => k !== '__pydict' && (!allowedKw || allowedKw.indexOf(k) < 0));
          if(bad.length){
            throw new PyErr('TypeError', fname + '() 不支持参数 ' + bad.join('/') + '；可用参数：' +
              ((allowedKw && allowedKw.length) ? allowedKw.join('/') : '无') +
              '。网格/坐标/自由摆放请用 scene3d。');
          }
        }
        return fn(a, kw);
      });
      // [v1.21.113] 统一样式/布局参数：所有原生控件共用一套，不各记一套。
      //   fg=文字色 / bg=背景 / size=sm|md|lg 或像素 / bold / italic
      //   align=left|center|right / w=像素宽 / width=比例 / inline=与相邻同行
      //   pad=内边距 / mt,mb=上下间距 / radius=圆角 / border=边框色
      // 颜色只接受 #hex 与 rgb()/rgba()——内联样式直接进 style 属性，
      // 放开任意字符串等于给自己开一个注入口子。
      const CSS_KEYS = ['fg', 'color', 'bg', 'size', 'bold', 'italic', 'align',
        'w', 'width', 'inline', 'pad', 'mt', 'mb', 'radius', 'border'];
      // 本模块自己的真值判断（audio 模块里也有一个，但那是后置的块级 const，这里取不到）
      const truthy = (v) => !!(v === true || v === 1 || txt(v) === 'True' || txt(v) === 'true');
      const colorOf = (v, fname) => {
        if(v == null || v === '' || v === false) return '';
        const c = txt(v).trim();
        if(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(c)) return c;
        if(/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/.test(c)) return c;
        throw new PyErr('ValueError', fname + ' 需要 #rrggbb / #rgb / rgb() / rgba() 颜色，收到 ' + c);
      };
      const clampN = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      const buildStyle = (k, fname, isText) => {
        const css = [];
        const align = (k.align == null) ? '' : txt(k.align).toLowerCase();
        if(align && ['left', 'center', 'right'].indexOf(align) < 0){
          throw new PyErr('ValueError', fname + '(align=...) 只支持 left/center/right，收到 ' + align);
        }
        const fg = colorOf(k.fg != null ? k.fg : k.color, fname + '(fg=...)');
        if(fg) css.push('color:' + fg);
        const bg = colorOf(k.bg, fname + '(bg=...)');
        if(bg) css.push('background:' + bg);
        if(k.size != null){
          const sz = txt(k.size).toLowerCase();
          const map = { sm: '11px', md: '12px', lg: '15px' };
          if(map[sz]) css.push('font-size:' + map[sz]);
          else {
            const px = num(k.size, 0);
            if(!(px >= 8 && px <= 40)) throw new PyErr('ValueError', fname + '(size=...) 只支持 sm/md/lg 或 8~40 的像素值');
            css.push('font-size:' + Math.round(px) + 'px');
          }
        }
        if(k.bold != null) css.push('font-weight:' + (truthy(k.bold) ? '700' : '400'));
        if(truthy(k.italic)) css.push('font-style:italic');
        if(k.pad != null) css.push('padding:' + Math.round(clampN(num(k.pad, 0), 0, 40)) + 'px');
        if(k.mt != null) css.push('margin-top:' + Math.round(clampN(num(k.mt, 0), 0, 60)) + 'px');
        if(k.mb != null) css.push('margin-bottom:' + Math.round(clampN(num(k.mb, 0), 0, 60)) + 'px');
        if(k.radius != null) css.push('border-radius:' + Math.round(clampN(num(k.radius, 0), 0, 40)) + 'px');
        const bd = colorOf(k.border === true ? '#E6E2D8' : k.border, fname + '(border=...)');
        if(bd) css.push('border:1px solid ' + bd);
        const inl = truthy(k.inline);
        let wpx = 0, wr = 0;
        if(k.w != null) wpx = Math.round(clampN(num(k.w, 0), 40, 600));
        if(k.width != null) wr = clampN(num(k.width, 0), 0.1, 1);
        // 布局：inline 的控件能并排；默认整行。宽度可以是像素或父宽比例。
        if(inl) css.push('display:inline-block;vertical-align:top');
        else if(isText) css.push('display:block');
        if(wpx) css.push('width:' + wpx + 'px');
        else if(wr) css.push('width:' + Math.round(wr * 100) + '%');
        else if(inl) css.push('width:auto');
        if(align && isText) css.push('text-align:' + align);
        return { css: css.join(';'), inl: inl ? 1 : 0, alg: align };
      };
      const withStyle = (item, k, fname, isText) => {
        const st = buildStyle(k || {}, fname, isText);
        item.style = st.css;
        item.inl = st.inl;
        item.alg = st.alg;
        return item;
      };
      obj.title = new PyNative('title', (a) => { const wv = findWin(id); if(wv) wv.title = txt(a[0]); return null; });
      obj.text = strictArgs('text', (a, kw) => { push(withStyle({ k: 'text', v: txt(a[0]).slice(0, 4000) }, kw, 'text', true)); return null; }, 1, CSS_KEYS);
      obj.heading = strictArgs('heading', (a, kw) => { push(withStyle({ k: 'heading', v: txt(a[0]).slice(0, 200) }, kw, 'heading', true)); return null; }, 1, CSS_KEYS);
      obj.divider = strictArgs('divider', (a, kw) => { push(withStyle({ k: 'divider' }, kw, 'divider', false)); return null; }, 0, CSS_KEYS);
      obj.progress = strictArgs('progress', (a, kw) => { push(withStyle({ k: 'progress', v: Math.max(0, Math.min(1, num(a[0], 0))) }, kw, 'progress', false)); return null; }, 1, CSS_KEYS);
      obj.image = strictArgs('image', (a, kw) => { push(withStyle({ k: 'image', src: txt(a[0]).slice(0, 400000) }, kw, 'image', false)); return null; }, 1, CSS_KEYS);
      obj.table = strictArgs('table', (a, kw) => {
        const rows = (a[0] && a[0].__tup) ? a[0].a : (Array.isArray(a[0]) ? a[0] : []);
        const out = [];
        for(let i = 0; i < rows.length && i < 60; i++){
          const row = rows[i];
          const cells = (row && row.__tup) ? row.a : (Array.isArray(row) ? row : [row]);
          out.push(cells.slice(0, 8).map((c) => txt(c).slice(0, 60)));
        }
        push(withStyle({ k: 'table', rows: out, head: a[1] === undefined ? true : !!a[1] }, kw, 'table', false));
        return null;
      }, 2, ['head', 'rows'].concat(CSS_KEYS));
      obj.chart = strictArgs('chart', (a, kw) => {
        // chart(kind, series, name=None)：kind = line/bar/pie/doughnut
        // series 按形状自动识别（不再要求用户猜写法）：
        //   1) [[x, y], ...]                       单序列；x 可以是数字，也可以是字符串标签
        //   2) [y1, y2, ...]                       单序列，x 自动取 0..n-1
        //   3) {"上证": [[x,y],...], "深证": [...]}  多序列（key = 系列名）
        //   4) {"name": "上证", "points": [...]}    单序列规格（也认 data/values/y）
        //   5) [[[x,y],...], [[x,y],...]]          多序列（无名，自动 系列1/2/3）
        // 之前三个坑：dict 名被当成 key 丢了、多组 pairs 只吃第一组、
        // 字符串 x 被 num() 换成索引（饼图不再显示「涨/跌/平」）—— 都在这里修。
        // [v1.21.112] kind 可以省略：w.chart([3,1,2]) 里的人人都以为第一个参数是数据。
        // 旧版会把它 txt() 成 "3,1,2" 当 kind，前端认不出就 fallback 画成折线、
        // series 还空着 —— 表现为「传了数据却是一条空线」。
        const isCont = (v) => !!(v && (v.__pydict || v.__tup || Array.isArray(v)));
        const kindWanted = (kw && kw.kind != null) ? txt(kw.kind)
          : (isCont(a[0]) ? '' : txt(a[0]));
        const kind = (kindWanted || 'line').toLowerCase();
        const KINDS_OK = ['line', 'bar', 'pie', 'doughnut'];
        if(KINDS_OK.indexOf(kind) < 0){
          throw new PyErr('ValueError', "chart(kind=...) 只支持 line/bar/pie/doughnut，收到 '" +
            kind + "'。第一个参数是数据时可以省略 kind（默认 line）。");
        }
        const series = [];
        const asList = (v) => {
          if(!v) return null;
          if(v.__tup) return v.a;
          if(Array.isArray(v)) return v;
          return null;
        };
        const isScalar = (v) => v === null || v === undefined ||
          typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean';
        const isPairLike = (v) => {
          const arr = asList(v);
          if(!arr || arr.length !== 2) return false;
          return isScalar(arr[0]) && isScalar(arr[1]);
        };
        const isPointSeq = (v) => {
          const arr = asList(v);
          if(!arr || !arr.length) return false;
          if(isPairLike(arr[0])) return true;
          const in0 = asList(arr[0]);
          return !!(in0 && in0.length === 1);   // [(x,), (x,)] 也当点集
        };
        const isSeriesSeq = (v) => {
          const arr = asList(v);
          if(!arr || !arr.length) return false;
          return isPointSeq(arr[0]);
        };
        // x 轴取值：数字/数字串 → 数字；其余 → 原字符串（分类标签）
        const xOf = (v, i) => {
          if(typeof v === 'number') return isFinite(v) ? v : i;
          if(typeof v === 'string'){
            const s = v.trim();
            if(s !== '' && isFinite(Number(s))) return Number(s);
            return v;
          }
          let n;
          try { n = Number(pyToNum(v)); } catch(e){ n = NaN; }
          if(isFinite(n)) return n;
          const t = txt(v);
          return t || i;
        };
        const addSeries = (pts, name) => {
          const arr = asList(pts);
          if(!arr || !arr.length) return;
          const out = [];
          for(let i = 0; i < arr.length && i < 800; i++){
            const p = arr[i];
            let xv, yv;
            if(isPairLike(p)){
              const pa = asList(p);
              xv = xOf(pa[0], i); yv = num(pa[1], 0);
            } else if(isScalar(p)){
              xv = i; yv = num(p, 0);
            } else {
              const pa = asList(p);
              if(!pa) continue;
              xv = xOf(pa[0], i); yv = num(pa[1], 0);
            }
            out.push([xv, yv]);
          }
          if(out.length) series.push({ name: String(name == null ? '' : name), points: out });
        };
        // PyDict 的 Map 键是 hashKey（'s:xxx'），值有时是 [原键, 真值] 二元组
        const dKey = (k) => (typeof k === 'string' && k.indexOf('s:') === 0) ? k.slice(2) : txt(k);
        const dVal = (k, v) => {
          const nm = dKey(k);
          if(Array.isArray(v) && v.length === 2 && v[0] === nm) return v[1];
          if(v && v.__tup && v.a && v.a.length === 2 && v.a[0] === nm) return v.a[1];
          return v;
        };
        // 数据源：chart(series) / chart(kind, series) 两种都认
        const contAt = isCont(a[0]) ? 0 : 1;
        let src0 = a[contAt];
        if(kw && kw.series != null && (src0 == null || src0 === undefined)) src0 = kw.series;
        // 位置参数：name/w/h 跟着数据走（chart(kind, s, name, w, h) 与老的 chart(kind, s, w, h)）
        let argName = '', argW = 0, argH = 0;
        const pName = contAt + 1;
        if(typeof a[pName] === 'number'){ argW = a[pName]; argH = num(a[pName + 1], 0); }
        else {
          if(a[pName] != null && !isCont(a[pName])) argName = txt(a[pName]);
          argW = num(a[pName + 1], 0); argH = num(a[pName + 2], 0);
        }
        // 关键字覆盖（同一件事只留一种写法即可）
        if(kw && kw.name != null) argName = txt(kw.name);
        if(kw && kw.w != null) argW = num(kw.w, 0);
        if(kw && kw.h != null) argH = num(kw.h, 0);
        const kwName = argName;
        if(src0 && src0.__pydict && src0.m){
          // 0) 最直觉的饼图写法：{"涨": 3, "跌": 1, "平": 2} —— 类别 → 数值
          let allScalar = true, anyScalar = false;
          for(const [hk, hv] of src0.m){
            const nm = dKey(hk);
            if(nm === 'name' || nm === 'title' || nm === 'label' || nm === 'points' ||
               nm === 'data' || nm === 'values' || nm === 'y' || nm === 'series'){
              allScalar = false; break;
            }
            if(isScalar(dVal(hk, hv))) anyScalar = true;
            else { allScalar = false; break; }
          }
          if(allScalar && anyScalar){
            const pts = [];
            for(const [hk, hv] of src0.m) pts.push([dKey(hk), dVal(hk, hv)]);
            addSeries(pts, kwName);
            push({ k: 'chart', kind: kind, series: series.slice(0, 6), w: argW, h: argH });
            return null;
          }
          // 先看是不是「单序列规格 dict」
          let specName = '', specPts = null, hasSpec = false;
          for(const [hk, hv] of src0.m){
            const nm = dKey(hk);
            if(nm === 'name' || nm === 'title' || nm === 'label'){
              specName = txt(dVal(hk, hv));
            } else if(nm === 'points' || nm === 'data' || nm === 'values' || nm === 'y' || nm === 'series'){
              const v = dVal(hk, hv);
              if(v && v.__pydict) continue;   // {series: {...按名}} 交给下面的映射分支
              specPts = v; hasSpec = true;
            }
          }
          if(hasSpec){
            addSeries(specPts, kwName || specName);
          } else {
            for(const [hk, hv] of src0.m){
              const nm = dKey(hk);
              const v = dVal(hk, hv);
              if(v && v.__pydict){
                // 嵌套规格：{'上证': {'points': [...], 'name': '...'}}
                let innerName = nm, innerPts = null;
                for(const [hk2, hv2] of v.m){
                  const nm2 = dKey(hk2);
                  if(nm2 === 'points' || nm2 === 'data' || nm2 === 'values' || nm2 === 'y') innerPts = dVal(hk2, hv2);
                  else if(nm2 === 'name' || nm2 === 'title') innerName = txt(dVal(hk2, hv2));
                }
                if(innerPts) addSeries(innerPts, innerName);
              } else {
                addSeries(v, nm);
              }
            }
          }
        } else if(src0 && isSeriesSeq(src0)){
          const arr = asList(src0);
          for(let i = 0; i < arr.length && i < 6; i++) addSeries(arr[i], '系列' + (i + 1));
        } else if(src0){
          addSeries(src0, kwName);
        }
        // [v1.21.112] 解析不出数据就抛错，别再画一张空图（饼图也不再塞占位）：
        // 「画出来了但是空的」比直接报错难排查得多。
        if(!series.length){
          let got = 'None';
          try {
            if(src0 && src0.__pydict) got = 'dict(' + Array.from(src0.m.keys()).slice(0, 5).join(', ') + ')';
            else if(src0 && src0.__tup) got = 'tuple(len=' + src0.a.length + ')';
            else if(Array.isArray(src0)) got = 'list(len=' + src0.length + ')';
            else if(src0 != null) got = typeof src0 + '(' + txt(src0).slice(0, 40) + ')';
          } catch(eG){ got = '未知'; }
          throw new PyErr('ValueError', 'chart() 没解析出数据点，收到 ' + got +
            '。支持的写法：{类别: 数值}、[y1,y2,...]、[(x,y),...]、{"系列名": [(x,y),...]}、[[(x,y),...],...]');
        }
        // 注意 chart 的 w/h 是画布尺寸，和统一样式里的 w/width（控件宽度）不是一回事：
        // 这里用 withStyle 之外单独合并，避免 w 被样式解析覆盖成像素宽度。
        const chStyle = buildStyle(Object.assign({}, kw, { w: undefined, width: undefined }), 'chart', false);
        // 老的 chart(w=, h=)：w 给容器宽度（以前是死参数，前端只认容器实宽），h 给画布高度
        let chCss = chStyle.css;
        if(argW > 0){
          chCss = (chCss ? chCss + ';' : '') + 'width:' + Math.round(Math.max(40, Math.min(600, argW))) + 'px';
        }
        push({ k: 'chart', kind: kind, series: series.slice(0, 6), w: argW, h: argH || 160,
               style: chCss, inl: chStyle.inl, alg: chStyle.alg });
        return null;
      }, 5, ['kind', 'series', 'name', 'w', 'h'].concat(CSS_KEYS));
      // [v1.21.113] 按钮除了统一样式，还能：size=sm/md/lg、disabled、块级靠边（align）
      obj.button = strictArgs('button', (a, kw) => {
        const r2 = root();
        const bid = ++r2.seq;
        if(typeof a[1] !== 'undefined' && a[1]) r2.cbs[bid] = a[1];
        const k = kw || {};
        const label = txt(a[0] != null ? a[0] : k.label).slice(0, 40) || '执行';
        const st = buildStyle(k, 'button', false);
        const item = {
          k: 'button', id: bid, label: label,
          style: st.css, inl: st.inl, alg: st.alg,
          size: (k.size == null ? '' : txt(k.size).toLowerCase()),
          dis: truthy(k.disabled) ? 1 : 0,
        };
        if(item.dis) delete r2.cbs[bid];     // 禁用就不该还能点
        item.hasCb = !!r2.cbs[bid];
        push(item);
        return bid;
      }, 2, ['label', 'cb', 'disabled'].concat(CSS_KEYS));
      // [v1.21.78] 入参校验：此前 keyval({'a':1}) 静默渲染成空控件（用户靠
      // snapshot 回读才发现）。现在 dict 直接吃，其它非法形态抛 TypeError。
      obj.keyval = strictArgs('keyval', (a, kw) => {
        const src = a[0];
        const out = [];
        const pushPair = (k, v) => {
          if(out.length >= 30) return;
          out.push([txt(k).slice(0, 40), txt(v).slice(0, 120)]);
        };
        if(src && src.__pydict){
          for(const [hk, hv] of src.m){
            const realK = (Array.isArray(hv) && hv.length === 2) ? hv[0] : hk;
            const realV = (Array.isArray(hv) && hv.length === 2) ? hv[1] : hv;
            pushPair(realK, realV);
          }
        } else {
          const rows = (src && src.__tup) ? src.a : (Array.isArray(src) ? src : null);
          if(!rows){
            throw new PyErr('TypeError',
              'keyval() 需要 dict 或 [(键, 值), ...] 序列，收到 ' +
              (src === null || src === undefined ? 'None' : (typeof src)) +
              '。例：w.keyval({"最高": "1.23", "涨幅": "+2%"})');
          }
          for(let i = 0; i < rows.length; i++){
            const p2 = rows[i];
            const pair = (p2 && p2.__tup) ? p2.a : (Array.isArray(p2) ? p2 : null);
            if(!pair || pair.length < 2){
              throw new PyErr('TypeError',
                'keyval() 的第 ' + (i + 1) + ' 项不是 (键, 值) 二元组，收到 ' +
                (pair ? '长度 ' + pair.length + ' 的序列' : '标量') +
                '。整表可直接传 dict：w.keyval({"键": "值"})');
            }
            pushPair(pair[0], pair[1]);
          }
        }
        if(!out.length){
          throw new PyErr('ValueError', 'keyval() 收到的内容为空（dict/序列长度为 0），画不出控件');
        }
        push(withStyle({ k: 'keyval', rows: out }, kw, 'keyval', false));
        return null;
      }, 1, CSS_KEYS);
      // [v1.21.79] scene3d —— 3D 场景描述协议（宿主用内置零依赖手写 WebGL 渲染）
      // 纯 JSON 描述树，零 DOM / 零网络依赖；支持链式调用与一次性 objects 声明。
      obj.scene3d = new PyNative('scene3d', (a, kw) => {
        const k = kw || {};
        const r2 = root();
        const sid = ++r2.seq;
        const MAX_OBJ = 300, MAX_PTS = 2000, MAX_VERTS = 2000, MAX_FACES = 4000, MAX_LIGHTS = 8;
        const asArr = (v) => (!v ? null : (v.__tup ? v.a : (Array.isArray(v) ? v : null)));
        const vec = (v, def) => {
          const arr = asArr(v);
          if(!arr || !arr.length) return def.slice();
          return def.map((d, i) => (i < arr.length ? num(arr[i], d) : d));
        };
        const col = (v, def) => {
          if(v === null || v === undefined || v === '') return def;
          if(typeof v === 'number' && isFinite(v)){
            return '#' + Math.max(0, Math.min(0xffffff, Math.floor(v))).toString(16).padStart(6, '0');
          }
          const s = txt(v).trim();
          return s ? s.slice(0, 32) : def;
        };
        const oidOf = (o) => (o && o.id !== undefined && o.id !== null && o.id !== '') ? txt(o.id).slice(0, 64) : '';
        // [v1.21.89] 参数白名单：未知 kwarg 直接报错（此前静默吞掉，
        // 例如 camera(pos=..., look={...}) 里的 look 被丢，target 仍是 [0,0,0]，
        // 表现为"相机怎么设都不动"——查两轮才发现，宁可报错不要静默）。
        const AL = {
          scene: ['h', 'height', 'w', 'width', 'bg', 'orbit', 'grid', 'axes', 'fog', 'camera', 'objects', 'lights'],
          box: ['pos', 'size', 'color', 'rot', 'wireframe', 'opacity', 'scale', 'id', 'texture'],
          sphere: ['pos', 'r', 'radius', 'color', 'segments', 'wireframe', 'opacity', 'scale', 'rot', 'id'],
          cylinder: ['pos', 'r', 'radius', 'r_top', 'h', 'height', 'color', 'segments', 'wireframe', 'opacity', 'scale', 'rot', 'id'],
          cone: ['pos', 'r', 'radius', 'h', 'height', 'color', 'segments', 'wireframe', 'opacity', 'scale', 'rot', 'id'],
          torus: ['pos', 'r', 'radius', 'tube', 'color', 'segments', 'tubular', 'rot', 'wireframe', 'opacity', 'scale', 'id'],
          plane: ['pos', 'size', 'color', 'rot', 'wireframe', 'opacity', 'scale', 'id', 'texture'],
          line: ['points', 'color', 'closed', 'id'],
          points: ['points', 'color', 'size', 'id'],
          mesh: ['vertices', 'faces', 'color', 'pos', 'rot', 'scale', 'wireframe', 'opacity', 'id'],
          camera: ['pos', 'target', 'fov', 'follow', 'offset'],
          light: ['kind', 'color', 'intensity', 'pos'],
          fog: ['color', 'near', 'far'],
          move: ['id', 'pos', 'rot', 'scale', 'color', 'opacity'],
          instances: ['t', 'type', 'items', 'pos', 'rot', 'scale', 'color', 'opacity', 'size',
            'r', 'radius', 'h', 'height', 'segments', 'tube', 'tubular', 'wireframe', 'id'],
          tween: ['id', 'pos', 'rot', 'scale', 'color', 'opacity', 'ms', 'delay', 'ease', 'loop', 'repeat'],
          text3d: ['text', 'pos', 'size', 'color', 'bg', 'opacity', 'id', 'rot', 'billboard', 'bold']
        };
        const TYPO = {
          look: 'target', lookat: 'target', look_at: 'target', targetPos: 'target', focus: 'target',
          positions: 'points', pts: 'points', points_list: 'points',
          colour: 'color', fill: 'color',
          heights: 'h', height: 'h',
          radius: 'r', rad: 'r',
          rotation: 'rot', rotate: 'rot',
          transparent: 'opacity', alpha: 'opacity',
          zoom: 'fov',
          wire: 'wireframe',
          scale3: 'scale',
          face: 'faces', vertex: 'vertices', verts: 'vertices'
        };
        const chk = (o, allow, fname) => {
          if(!o) return;
          const bad = [];
          for(const kk in o){
            if(!Object.prototype.hasOwnProperty.call(o, kk)) continue;
            if(allow.indexOf(kk) < 0) bad.push(kk);
          }
          if(!bad.length) return;
          const detail = bad.map(function(b){
            const alt = TYPO[b] || TYPO[String(b).toLowerCase()];
            return alt ? (b + '（是想用 ' + alt + ' 吗？）') : b;
          }).join('、');
          throw new PyErr('TypeError', fname + '() 不支持参数 ' + detail
            + '；可用参数：' + allow.join('/'));
        };
        const warn = (msg) => {
          if(!scene.warnings) scene.warnings = [];
          if(scene.warnings.length < 20 && scene.warnings.indexOf(msg) < 0) scene.warnings.push(msg);
        };
        const dKey = (kk) => (typeof kk === 'string' && kk.indexOf('s:') === 0) ? kk.slice(2) : txt(kk);
        const dVal = (kk, vv) => {
          const nm = dKey(kk);
          if(Array.isArray(vv) && vv.length === 2 && vv[0] === nm) return vv[1];
          if(vv && vv.__tup && vv.a && vv.a.length === 2 && vv.a[0] === nm) return vv.a[1];
          return vv;
        };
        const dictToObj = (d) => {
          const o = {};
          if(d && d.__pydict && d.m){
            for(const [hk, hv] of d.m) o[dKey(hk)] = dVal(hk, hv);
          }
          return o;
        };
        const argW = k.width !== undefined ? num(k.width, 0) : (k.w !== undefined ? num(k.w, 0) : num(a[0], 0));
        const argH = k.height !== undefined ? num(k.height, 240) : (k.h !== undefined ? num(k.h, 240) : num(a[1], 240));
        const scene = {
          k: 'scene3d',
          id: sid,
          w: argW > 0 ? Math.max(120, Math.min(800, argW)) : 0,
          h: Math.max(120, Math.min(600, argH || 240)),
          bg: col(k.bg !== undefined ? k.bg : a[2], '#11151d'),
          orbit: k.orbit === undefined ? true : !!k.orbit,
          grid: k.grid === undefined ? true : !!k.grid,
          axes: !!k.axes,
          fog: null,
          camera: { pos: [5, 4, 6], target: [0, 0, 0], fov: 45 },
          camVer: 0,
          lights: [],
          objects: [],
          warnings: [],
          ev: null,
          tweens: [],
          animVer: 0
        };
        const setFog = (color, near, far) => {
          if(color === false || color === null){ scene.fog = null; return sObj; }
          const n = Math.max(0.1, num(near, 20));
          const f = Math.max(n + 1, num(far, 90));
          scene.fog = { color: col(color === true ? scene.bg : color, scene.bg), near: n, far: f };
          return sObj;
        };
        const findObjIdx = (idStr) => {
          for(let i = 0; i < scene.objects.length; i++){
            if(scene.objects[i].id === idStr) return i;
          }
          return -1;
        };
        // [v1.21.89] 对象句柄：s.box(id="car", ...) 返回句柄而不是 scene，
        // 于是 car.move(...) / car.remove() / car.color = "#f00" 都能用，
        // 不必每帧 clear() 重建整棵树。句柄同时转发 scene 的全部图元方法，
        // 老写法 s.box(id="a").sphere(...) 保持可用（向后兼容）。
        const pushObj = (spec) => {
          if(spec.id){
            const ei = findObjIdx(spec.id);
            if(ei >= 0){ scene.objects[ei] = spec; bumpUI(); return handleOf(spec.id); }
          }
          if(scene.objects.length >= MAX_OBJ) return sObj;
          scene.objects.push(spec);
          bumpUI();
          return handleOf(spec && spec.id ? spec.id : '');
        };
        function handleOf(idStr){ return idStr ? mkHandle(idStr) : sObj; }
        function mkHandle(idStr){
          const h = { __pyobj__: true, __guiscene3d__: sid, __objId: idStr, id: idStr };
          h.__dir__ = new PyNative('__dir__', () => [
            'id', 'pos', 'rot', 'scale', 'color', 'opacity', 'move', 'set', 'remove',
            'box', 'sphere', 'cylinder', 'cone', 'torus', 'plane', 'line', 'points', 'mesh',
            'light', 'camera', 'fog', 'clear'
          ]);
          const cur = () => { const i = findObjIdx(idStr); return i < 0 ? null : scene.objects[i]; };
          const apply = (o, aa, fnName) => {
            bumpUI();   // [v1.21.93] 场景数据变了 → 通知页面重绘
            const t = cur();
            if(!t) throw new PyErr('ValueError', fnName + '(): id="' + idStr + '" 已不在场景里（可能已被 remove）');
            const p = o.pos !== undefined ? o.pos : aa[0];
            const r = o.rot !== undefined ? o.rot : aa[1];
            if(p !== undefined) t.pos = vec(p, t.pos || [0, 0, 0]);
            if(r !== undefined) t.rot = vec(r, t.rot || [0, 0, 0]);
            if(o.scale !== undefined) t.scale = vec(o.scale, t.scale || [1, 1, 1]);
            if(o.color !== undefined) t.color = col(o.color, t.color || '#4f8cff');
            if(o.opacity !== undefined) t.opacity = Math.max(0, Math.min(1, num(o.opacity, 1)));
            if(o.visible !== undefined) t.visible = !!o.visible;
            return h;
          };
          h.move = new PyNative('move', (aa, kw2) => apply(kw2 || {}, aa, 'move'));
          h.set = new PyNative('set', (aa, kw2) => apply(kw2 || {}, aa, 'set'));
          h.remove = new PyNative('remove', () => {
            const i = findObjIdx(idStr);
            if(i >= 0) scene.objects.splice(i, 1);
            return h;
          });
          const ro = (nm, get, set) => Object.defineProperty(h, nm, {
            get: get, set: set, enumerable: true, configurable: true
          });
          ro('pos',
            () => { const t = cur(); return t ? (t.pos || [0, 0, 0]).slice() : [0, 0, 0]; },
            (v) => { const t = cur(); if(t) t.pos = vec(v, t.pos || [0, 0, 0]); });
          ro('rot',
            () => { const t = cur(); return t ? (t.rot || [0, 0, 0]).slice() : [0, 0, 0]; },
            (v) => { const t = cur(); if(t) t.rot = vec(v, t.rot || [0, 0, 0]); });
          ro('scale',
            () => { const t = cur(); return t ? (t.scale || [1, 1, 1]).slice() : [1, 1, 1]; },
            (v) => { const t = cur(); if(t) t.scale = vec(v, t.scale || [1, 1, 1]); });
          ro('color',
            () => { const t = cur(); return t ? String(t.color || '') : ''; },
            (v) => { const t = cur(); if(t) t.color = col(v, t.color || '#4f8cff'); });
          ro('opacity',
            () => { const t = cur(); return t ? Number(t.opacity === undefined ? 1 : t.opacity) : 1; },
            (v) => { const t = cur(); if(t) t.opacity = Math.max(0, Math.min(1, num(v, 1))); });
          // 转发 scene 的图元方法，保持链式写法兼容
          for(const kk in sObj){
            if(kk.slice(0, 2) === '__') continue;
            if(kk in h) continue;
            h[kk] = sObj[kk];
          }
          return h;
        }
        const setCam = (pos, target, fov) => {
          if(pos !== undefined) scene.camera.pos = vec(pos, scene.camera.pos);
          if(target !== undefined) scene.camera.target = vec(target, scene.camera.target);
          if(fov !== undefined) scene.camera.fov = Math.max(15, Math.min(120, num(fov, 45)));
          scene.camVer = (scene.camVer || 0) + 1;
          return sObj;
        };
        // [v1.21.90] 跟随机：camera(follow="car", offset=[0,4.6,8.6]) 之后由渲染器
        // 每帧按 car 的世界坐标算相机，Python 不用再手算 pos/target。
        const setFollow = (fid, offset) => {
          if(fid === null || fid === undefined || fid === '' || fid === false){
            scene.camera.follow = null; scene.camera.offset = null;
          } else {
            scene.camera.follow = txt(fid).slice(0, 64);
            scene.camera.offset = vec(offset, [0, 4.6, 8.6]);
          }
          scene.camVer = (scene.camVer || 0) + 1;
          return sObj;
        };
        const addLight = (kind, color, intensity, pos) => {
          if(scene.lights.length >= MAX_LIGHTS) return sObj;
          const kd = (txt(kind) || 'directional').toLowerCase();
          // [v1.21.91] point / spot 已真实现：pos 是灯的位置，逐像素漫反射 + 距离衰减。
          // 渲染器为省性能只吃**第一盏**位置光，其余忽略并提示，不静默。
          if(kd === 'spot'){
            warn('light(kind="spot") 目前按点光源渲染（有位置与衰减，没有方向锥）');
          }
          if(kd === 'point' || kd === 'spot'){
            const pc = scene.lights.filter((x) => x.kind === 'point' || x.kind === 'spot').length;
            if(pc >= 1) warn('已有 1 盏位置光，再多的 point/spot 会被忽略（手机性能考虑）');
          }
          if(kd !== 'directional' && kd !== 'ambient' && kd !== 'point' && kd !== 'spot'){
            throw new PyErr('ValueError',
              'light(kind="' + kd + '") 不认识，可用: ambient / directional / point / spot');
          }
          scene.lights.push({
            kind: kd,
            color: col(color, '#ffffff'),
            intensity: Math.max(0, Math.min(10, num(intensity, 1))),
            pos: vec(pos, [5, 8, 5])
          });
          return sObj;
        };
        const ptsOf = (raw, limit) => {
          const arr = asArr(raw) || [];
          const out = [];
          for(let i = 0; i < arr.length && i < limit; i++){
            const p = asArr(arr[i]);
            if(!p || p.length < 2) continue;
            out.push([num(p[0], 0), num(p[1], 0), num(p[2], 0)]);
          }
          return out;
        };
        const sObj = { __pyobj__: true, __guiscene3d__: sid, id: sid };
        sObj.box = new PyNative('box', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.box, 'box');
          const sp = {
            t: 'box',
            pos: vec(o.pos !== undefined ? o.pos : aa[0], [0, 0, 0]),
            size: vec(o.size !== undefined ? o.size : aa[1], [1, 1, 1]),
            color: col(o.color !== undefined ? o.color : aa[2], '#4f8cff'),
            rot: vec(o.rot !== undefined ? o.rot : aa[3], [0, 0, 0]),
            wireframe: !!(o.wireframe !== undefined ? o.wireframe : false),
            opacity: Math.max(0, Math.min(1, num(o.opacity, 1)))
          };
          if(o.scale !== undefined) sp.scale = vec(o.scale, [1, 1, 1]);
          // [v1.21.92] box 也支持贴图（渲染器拆 6 个面，只认绕 Y 轴朝向）
          if(o.texture !== undefined && o.texture !== null && o.texture !== ''){
            const tx = txt(o.texture);
            if(!/^(https?:|data:image\/|wxfile:)/i.test(tx)) throw new PyErr('ValueError',
              'texture 需要图片 URL（https://… 或 data:image/…;base64,…），收到: ' + tx.slice(0, 40));
            sp.texture = tx.slice(0, 200000);
          }
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.sphere = new PyNative('sphere', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.sphere, 'sphere');
          const sp = {
            t: 'sphere',
            pos: vec(o.pos !== undefined ? o.pos : aa[0], [0, 0, 0]),
            r: Math.max(0.01, num(o.r !== undefined ? o.r : (o.radius !== undefined ? o.radius : aa[1]), 0.5)),
            color: col(o.color !== undefined ? o.color : aa[2], '#ff6b6b'),
            segments: Math.max(6, Math.min(64, Math.floor(num(o.segments, 24)))),
            wireframe: !!o.wireframe,
            opacity: Math.max(0, Math.min(1, num(o.opacity, 1)))
          };
          if(o.scale !== undefined) sp.scale = vec(o.scale, [1, 1, 1]);
          if(o.rot !== undefined) sp.rot = vec(o.rot, [0, 0, 0]);
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.cylinder = new PyNative('cylinder', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.cylinder, 'cylinder');
          const rb = Math.max(0.01, num(o.r !== undefined ? o.r : (o.radius !== undefined ? o.radius : aa[1]), 0.5));
          const rt = o.r_top !== undefined ? Math.max(0, num(o.r_top, rb)) : rb;
          const sp = {
            t: 'cylinder',
            pos: vec(o.pos !== undefined ? o.pos : aa[0], [0, 0, 0]),
            r: rb,
            r_top: rt,
            h: Math.max(0.01, num(o.h !== undefined ? o.h : (o.height !== undefined ? o.height : aa[2]), 1)),
            color: col(o.color !== undefined ? o.color : aa[3], '#2ec4b6'),
            segments: Math.max(6, Math.min(64, Math.floor(num(o.segments, 24)))),
            rot: vec(o.rot, [0, 0, 0]),
            wireframe: !!o.wireframe,
            opacity: Math.max(0, Math.min(1, num(o.opacity, 1)))
          };
          if(o.scale !== undefined) sp.scale = vec(o.scale, [1, 1, 1]);
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.cone = new PyNative('cone', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.cone, 'cone');
          const sp = {
            t: 'cone',
            pos: vec(o.pos !== undefined ? o.pos : aa[0], [0, 0, 0]),
            r: Math.max(0.01, num(o.r !== undefined ? o.r : (o.radius !== undefined ? o.radius : aa[1]), 0.5)),
            h: Math.max(0.01, num(o.h !== undefined ? o.h : (o.height !== undefined ? o.height : aa[2]), 1)),
            color: col(o.color !== undefined ? o.color : aa[3], '#ffb703'),
            segments: Math.max(6, Math.min(64, Math.floor(num(o.segments, 24)))),
            rot: vec(o.rot, [0, 0, 0]),
            wireframe: !!o.wireframe,
            opacity: Math.max(0, Math.min(1, num(o.opacity, 1)))
          };
          if(o.scale !== undefined) sp.scale = vec(o.scale, [1, 1, 1]);
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.torus = new PyNative('torus', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.torus, 'torus');
          const sp = {
            t: 'torus',
            pos: vec(o.pos !== undefined ? o.pos : aa[0], [0, 0, 0]),
            r: Math.max(0.02, num(o.r !== undefined ? o.r : (o.radius !== undefined ? o.radius : aa[1]), 0.6)),
            tube: Math.max(0.01, num(o.tube !== undefined ? o.tube : aa[2], 0.16)),
            color: col(o.color !== undefined ? o.color : aa[3], '#f59e0b'),
            segments: Math.max(6, Math.min(32, Math.floor(num(o.segments, 14)))),
            tubular: Math.max(8, Math.min(48, Math.floor(num(o.tubular, 24)))),
            rot: vec(o.rot, [0, 0, 0]),
            wireframe: !!o.wireframe,
            opacity: Math.max(0, Math.min(1, num(o.opacity, 1)))
          };
          if(o.scale !== undefined) sp.scale = vec(o.scale, [1, 1, 1]);
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.plane = new PyNative('plane', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.plane, 'plane');
          const sp = {
            t: 'plane',
            pos: vec(o.pos !== undefined ? o.pos : aa[0], [0, 0, 0]),
            size: vec(o.size !== undefined ? o.size : aa[1], [6, 6]),
            color: col(o.color !== undefined ? o.color : aa[2], '#243044'),
            rot: vec(o.rot !== undefined ? o.rot : aa[3], [-Math.PI / 2, 0, 0]),
            wireframe: !!o.wireframe,
            opacity: Math.max(0, Math.min(1, num(o.opacity, 1)))
          };
          if(o.scale !== undefined) sp.scale = vec(o.scale, [1, 1, 1]);
          // [v1.21.91] 贴图：texture="https://..." 或 "data:image/png;base64,..."
          if(o.texture !== undefined && o.texture !== null && o.texture !== ''){
            const tx = txt(o.texture);
            if(!/^(https?:|data:image\/|wxfile:)/i.test(tx)) throw new PyErr('ValueError',
              'texture 需要图片 URL（https://… 或 data:image/…;base64,…），收到: ' + tx.slice(0, 40));
            sp.texture = tx.slice(0, 200000);
          }
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.line = new PyNative('line', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.line, 'line');
          const pts = ptsOf(o.points !== undefined ? o.points : aa[0], MAX_PTS);
          if(pts.length < 2) throw new PyErr('ValueError', 'line() 至少需要 2 个点 [[x,y,z], ...]');
          const sp = {
            t: 'line',
            points: pts,
            color: col(o.color !== undefined ? o.color : aa[1], '#ffd166'),
            closed: !!o.closed
          };
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.points = new PyNative('points', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.points, 'points');
          const pts = ptsOf(o.points !== undefined ? o.points : aa[0], MAX_PTS);
          if(!pts.length) throw new PyErr('ValueError', 'points() 点集为空');
          const sp = {
            t: 'points',
            points: pts,
            color: col(o.color !== undefined ? o.color : aa[1], '#7bdff2'),
            size: Math.max(0.01, Math.min(5, num(o.size !== undefined ? o.size : aa[2], 0.12)))
          };
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.mesh = new PyNative('mesh', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.mesh, 'mesh');
          const verts = ptsOf(o.vertices !== undefined ? o.vertices : aa[0], MAX_VERTS);
          const rawFaces = asArr(o.faces !== undefined ? o.faces : aa[1]) || [];
          const faces = [];
          for(let i = 0; i < rawFaces.length && i < MAX_FACES; i++){
            const f = asArr(rawFaces[i]);
            if(!f || f.length < 3) continue;
            const i0 = Math.floor(num(f[0], -1)), i1 = Math.floor(num(f[1], -1)), i2 = Math.floor(num(f[2], -1));
            if(i0 >= 0 && i1 >= 0 && i2 >= 0 && i0 < verts.length && i1 < verts.length && i2 < verts.length){
              faces.push([i0, i1, i2]);
            }
          }
          if(!verts.length || !faces.length) throw new PyErr('ValueError', 'mesh() 需要非空的 vertices 和 faces');
          const sp = {
            t: 'mesh',
            vertices: verts,
            faces: faces,
            pos: vec(o.pos, [0, 0, 0]),
            rot: vec(o.rot, [0, 0, 0]),
            color: col(o.color !== undefined ? o.color : aa[2], '#a8dadc'),
            wireframe: !!o.wireframe,
            opacity: Math.max(0, Math.min(1, num(o.opacity, 1)))
          };
          if(o.scale !== undefined) sp.scale = vec(o.scale, [1, 1, 1]);
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });
        sObj.move = new PyNative('move', (aa, kw2) => {
          bumpUI();   // [v1.21.101] 数据变了就标脏：否则 liveapp/常驻窗口不重发场景，画面停在旧位置
          const o = kw2 || {};
          chk(o, AL.move, 'move');
          const idStr = txt(o.id !== undefined ? o.id : aa[0]).slice(0, 64);
          if(!idStr) throw new PyErr('TypeError', 'move() 需要 id：先 s.box(id="car", ...) 再 s.move("car", pos=[...])');
          const idx = findObjIdx(idStr);
          if(idx < 0){
            const known = scene.objects.map(function(x){ return x.id; }).filter(Boolean).slice(0, 10);
            throw new PyErr('ValueError', 'move() 找不到 id="' + idStr + '"'
              + (known.length ? ('；当前可用 id：' + known.join(', ')) : '（场景里还没有带 id 的对象）'));
          }
          const target = scene.objects[idx];
          const p = o.pos !== undefined ? o.pos : aa[1];
          const r = o.rot !== undefined ? o.rot : aa[2];
          if(p !== undefined) target.pos = vec(p, target.pos || [0, 0, 0]);
          if(r !== undefined) target.rot = vec(r, target.rot || [0, 0, 0]);
          if(o.scale !== undefined) target.scale = vec(o.scale, target.scale || [1, 1, 1]);
          if(o.color !== undefined) target.color = col(o.color, target.color || '#4f8cff');
          if(o.opacity !== undefined) target.opacity = Math.max(0, Math.min(1, num(o.opacity, 1)));
          return sObj;
        });
        sObj.remove = new PyNative('remove', (aa) => {
          const idStr = txt(aa[0]).slice(0, 64);
          const idx = findObjIdx(idStr);
          if(idx < 0){
            const known = scene.objects.map(function(x){ return x.id; }).filter(Boolean).slice(0, 10);
            throw new PyErr('ValueError', 'remove() 找不到 id="' + idStr + '"'
              + (known.length ? ('；当前可用 id：' + known.join(', ')) : '（场景里还没有带 id 的对象）'));
          }
          scene.objects.splice(idx, 1);
          bumpUI();
          return sObj;
        });
        sObj.fog = new PyNative('fog', (aa, kw2) => {
          bumpUI();   // [v1.21.101] 数据变了就标脏：否则 liveapp/常驻窗口不重发场景，画面停在旧位置
          const o = kw2 || {};
          chk(o, AL.fog, 'fog');
          return setFog(
            o.color !== undefined ? o.color : aa[0],
            o.near !== undefined ? o.near : aa[1],
            o.far !== undefined ? o.far : aa[2]
          );
        });
        sObj.light = new PyNative('light', (aa, kw2) => {
          bumpUI();   // [v1.21.101] 数据变了就标脏：否则 liveapp/常驻窗口不重发场景，画面停在旧位置
          const o = kw2 || {};
          chk(o, AL.light, 'light');
          return addLight(
            o.kind !== undefined ? o.kind : aa[0],
            o.color !== undefined ? o.color : aa[1],
            o.intensity !== undefined ? o.intensity : aa[2],
            o.pos !== undefined ? o.pos : aa[3]
          );
        });
        sObj.camera = new PyNative('camera', (aa, kw2) => {
          bumpUI();   // [v1.21.101] 数据变了就标脏：否则 liveapp/常驻窗口不重发场景，画面停在旧位置
          const o = kw2 || {};
          chk(o, AL.camera, 'camera');
          const r3 = setCam(
            o.pos !== undefined ? o.pos : aa[0],
            o.target !== undefined ? o.target : aa[1],
            o.fov !== undefined ? o.fov : aa[2]
          );
          if(o.follow !== undefined) setFollow(o.follow, o.offset);
          return r3;
        });
        // ── [v1.21.90] 场景交互事件：on_tap(fn) / on_swipe(fn) ──
        // 3D 场景此前只能看不能摸，交互全靠窗口按钮。现在把页面触摸桥回 Python：
        //   def tap(x, y)     x/y 是 0~1 归一化坐标（左上角原点）
        //   def swipe(dx, dy) dx/dy 是 -1~1 的滑动方向
        // 回调里可以改场景（move/set），下次刷新即可看到。
        const bindEv = (kind, fn) => {
          scene.ev = scene.ev || {};
          const old = scene.ev[kind];
          if(old && r2.cbs) delete r2.cbs[old];
          if(fn === null || fn === undefined || fn === false){
            scene.ev[kind] = null;
            return sObj;
          }
          const eid = 's3d' + sid + '_' + kind;
          r2.cbs[eid] = fn;
          scene.ev[kind] = eid;
          return sObj;
        };
        sObj.on_tap = new PyNative('on_tap', (aa) => bindEv('tap', aa[0]));
        sObj.on_swipe = new PyNative('on_swipe', (aa) => bindEv('swipe', aa[0]));

        // ── [v1.21.90] instances：同一几何体多份变换 ──
        // 路灯/楼群/车道线这种重复物体，一次声明 N 份；渲染器按颜色分组后
        // 合并成一个大 buffer，每组只发一次 drawElements。
        sObj.instances = new PyNative('instances', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.instances, 'instances');
          const MAX_INST = 600;
          const t = (txt(o.t !== undefined ? o.t : (o.type !== undefined ? o.type : aa[0])) || 'box').toLowerCase();
          const raw = asArr(o.items !== undefined ? o.items : aa[1]) || [];
          const list = [];
          for(let i = 0; i < raw.length && list.length < MAX_INST; i++){
            const it = raw[i];
            const io = (it && it.__pydict) ? dictToObj(it) : (asArr(it) ? { pos: it } : null);
            if(!io) continue;
            // [v1.21.102] color/opacity 未显式给出时**留空**，交给渲染器继承组色。
            // 写死颜色会让 s.move('grp', color=...) 整组改色永远不生效（item 自带旧色）。
            list.push({
              pos: vec(io.pos, [0, 0, 0]),
              rot: vec(io.rot, [0, 0, 0]),
              scale: vec(io.scale, [1, 1, 1]),
              color: io.color !== undefined ? col(io.color, '#4f8cff') : undefined,
              opacity: io.opacity !== undefined ? Math.max(0, Math.min(1, num(io.opacity, 1))) : undefined
            });
          }
          if(!list.length) throw new PyErr('ValueError', 'instances() 需要非空 items=[{pos:[x,y,z], ...}, ...]');
          const base = {
            t: t,
            size: vec(o.size, [1, 1, 1]),
            r: Math.max(0.01, num(o.r !== undefined ? o.r : o.radius, 0.5)),
            h: Math.max(0.01, num(o.h !== undefined ? o.h : o.height, 1)),
            r_top: o.r_top !== undefined ? Math.max(0, num(o.r_top, 0)) : undefined,
            segments: Math.max(6, Math.min(32, Math.floor(num(o.segments, 16)))),
            tube: Math.max(0.01, num(o.tube, 0.16)),
            tubular: Math.max(8, Math.min(32, Math.floor(num(o.tubular, 20)))),
            wireframe: !!o.wireframe
          };
          // [v1.21.100] 组对象带完整变换字段：渲染器按「组变换 × 单实例变换」合成。
          // 旧版这里没有 pos/rot/scale，`g.move(pos=...)` 写得进去但没人读 → 整组
          // 静默不动（用户实拍「instance 组的 move 被 3D 引擎忽略」）。
          const sp = {
            t: 'inst', base: base, items: list,
            pos: vec(o.pos, [0, 0, 0]),
            rot: vec(o.rot, [0, 0, 0]),
            scale: vec(o.scale, [1, 1, 1]),
            opacity: o.opacity !== undefined ? Math.max(0, Math.min(1, num(o.opacity, 1))) : 1
          };
          if(o.color !== undefined) sp.color = col(o.color, '#4f8cff');
          // [v1.21.100] 组对象必须拿得到句柄：没传 id 时 pushObj 会退回 scene 本身，
          // 于是 g.move(pos=...) 变成 scene.move() → 报「move() 需要 id」，整组永远动不了。
          const oid = oidOf(o);
          if(oid) sp.id = oid;
          else {
            scene.__instSeq = (scene.__instSeq || 0) + 1;
            sp.id = 'inst#' + scene.__instSeq;
          }
          return pushObj(sp);
        });

        // ── [v1.21.90] pick(nx, ny)：屏幕点选，返回命中的对象 id（没中就 ''）──
        // 用相机参数 + 每个对象的包围球做射线求交（够点选车辆/棋子/格子），
        // 不依赖渲染器回调，所以在 Python 里同步拿结果。
        // 只读：上一次 pick() 的详情（含实例组里命中的第几个）
        Object.defineProperty(sObj, 'last_pick', {
          enumerable: false, configurable: true,
          get: () => {
            const lp = scene.__lastPick;
            if(!lp) return '';
            const d = new PyDict();
            // PyDict 的 Map 存的是 [键, 值] 对，键用 hashKey —— 直接 set('id', v) 会
            // 让 Python 侧 s.last_pick['id'] 抛 KeyError（踩过一次，别改回去）
            d.m.set(hashKey('id'), ['id', lp.id]);
            d.m.set(hashKey('index'), ['index', lp.index]);
            d.m.set(hashKey('pos'), ['pos', lp.pos]);
            d.m.set(hashKey('kind'), ['kind', lp.base]);
            return d;
          }
        });
        sObj.pick = new PyNative('pick', (aa) => {
          const nx = Math.max(0, Math.min(1, num(aa[0], 0.5)));
          const ny = Math.max(0, Math.min(1, num(aa[1], 0.5)));
          const cam = scene.camera || {};
          const eye = cam.pos || [5, 4, 6];
          const tgt = cam.target || [0, 0, 0];
          const fov = Math.max(15, Math.min(120, num(cam.fov, 45)));
          const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
          const norm = (v) => { const L = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) || 1; return [v[0] / L, v[1] / L, v[2] / L]; };
          const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
          const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
          const fwd = norm(sub(tgt, eye));
          const right = norm(cross(fwd, [0, 1, 0]));
          const up = cross(right, fwd);
          const aspect = (scene.w && scene.h) ? (scene.w / scene.h) : 1;
          const th = Math.tan(fov * Math.PI / 360);
          const sx = (nx * 2 - 1) * th * aspect;
          const sy = (1 - ny * 2) * th;
          const dir = norm([
            fwd[0] + right[0] * sx + up[0] * sy,
            fwd[1] + right[1] * sx + up[1] * sy,
            fwd[2] + right[2] * sx + up[2] * sy
          ]);
          let best = null, bestT = Infinity;
          const objs = scene.objects || [];
          // [v1.21.102] 实例组的拾取：整组原来被 continue 跳过，路灯/棋子这类
          // `instances` 物体完全点不中。这里按「组变换 × 单实例变换」算出每个实例
          // 的世界球心，各自做球-射线求交；命中记录到 scene.__lastPick（s.last_pick）。
          const rotVec3 = (v, r) => {
            const x = v[0] || 0, y = v[1] || 0, z = v[2] || 0;
            const cx = Math.cos(r[0] || 0), sx = Math.sin(r[0] || 0);
            const cy = Math.cos(r[1] || 0), sy = Math.sin(r[1] || 0);
            const cz = Math.cos(r[2] || 0), sz = Math.sin(r[2] || 0);
            const ax = cz * x - sz * y, ay = sz * x + cz * y, az = z;       // RZ
            const bx = ax, by = cx * ay - sx * az, bz = sx * ay + cx * az;   // RX
            return [cy * bx + sy * bz, by, -sy * bx + cy * bz];              // RY
          };
          const specRadius = (b) => {
            const sz2 = b.size || [1, 1, 1];
            const t2 = String(b.t || 'box');
            if(t2 === 'box') return 0.5 * Math.sqrt(sz2[0] * sz2[0] + sz2[1] * sz2[1] + sz2[2] * sz2[2]);
            if(t2 === 'sphere') return num(b.r, 0.5);
            if(t2 === 'cylinder' || t2 === 'cone') return Math.sqrt(num(b.r, 0.5) * num(b.r, 0.5) + num(b.h, 1) * num(b.h, 1) * 0.25);
            if(t2 === 'torus') return num(b.r, 0.6) + num(b.tube, 0.16);
            if(t2 === 'plane') return 0.5 * Math.sqrt(sz2[0] * sz2[0] + sz2[1] * sz2[1]);
            return 0.5 * 1.73;
          };
          scene.__lastPick = null;
          const hitBall = (c, rad) => {
            const oc = sub(eye, c);
            const b = dot(oc, dir);
            const cc = dot(oc, oc) - rad * rad;
            const disc = b * b - cc;
            if(disc < 0) return -1;
            const sq = Math.sqrt(disc);
            const t0 = -b - sq;
            const t1 = -b + sq;
            return t0 >= 0 ? t0 : (t1 >= 0 ? t1 : -1);
          };
          for(let i = 0; i < objs.length; i++){
            const ob = objs[i];
            if(!ob || !ob.id) continue;
            if(ob.t === 'inst'){
              const gpos = ob.pos || [0, 0, 0], grot = ob.rot || [0, 0, 0], gsc = ob.scale || [1, 1, 1];
              const items0 = ob.items || [];
              const brad = specRadius(ob.base || {});
              for(let k = 0; k < items0.length; k++){
                const it = items0[k] || {};
                const ip = it.pos || [0, 0, 0], isc = it.scale || [1, 1, 1];
                const lp = rotVec3([ip[0] * gsc[0], ip[1] * gsc[1], ip[2] * gsc[2]], grot);
                const c = [gpos[0] + lp[0], gpos[1] + lp[1], gpos[2] + lp[2]];
                const mul = Math.max(Math.abs(isc[0]), Math.abs(isc[1]), Math.abs(isc[2])) *
                  Math.max(Math.abs(gsc[0]), Math.abs(gsc[1]), Math.abs(gsc[2]));
                const rad = Math.max(0.02, brad * mul);
                const th2 = hitBall(c, rad);
                if(th2 >= 0 && th2 < bestT){
                  bestT = th2;
                  best = ob.id;
                  scene.__lastPick = { id: ob.id, index: k, pos: c, base: String((ob.base || {}).t || 'box') };
                }
              }
              continue;
            }
            const c = ob.pos || [0, 0, 0];
            const sc = ob.scale || [1, 1, 1];
            let rad = 0.5;
            if(ob.t === 'box'){ const sz = ob.size || [1, 1, 1]; rad = 0.5 * Math.max(sz[0] * sc[0], sz[1] * sc[1], sz[2] * sc[2]) * 1.73; }
            else if(ob.t === 'sphere') rad = num(ob.r, 0.5) * Math.max(sc[0], sc[1], sc[2]);
            else if(ob.t === 'cylinder' || ob.t === 'cone') rad = Math.max(num(ob.r, 0.5), num(ob.h, 1) * 0.5) * Math.max(sc[0], sc[1], sc[2]);
            else if(ob.t === 'torus') rad = (num(ob.r, 0.6) + num(ob.tube, 0.16)) * Math.max(sc[0], sc[1], sc[2]);
            else if(ob.t === 'plane'){ const sz2 = ob.size || [6, 6]; rad = 0.5 * Math.max(sz2[0] * sc[0], sz2[1] * sc[1]); }
            else if(ob.t === 'mesh' || ob.t === 'line' || ob.t === 'points') continue;
            const oc = sub(eye, c);
            const b = dot(oc, dir);
            const cc = dot(oc, oc) - rad * rad;
            const disc = b * b - cc;
            if(disc < 0) continue;
            const sq = Math.sqrt(disc);
            const t0 = -b - sq;
            const tHit = t0 >= 0 ? t0 : (-b + sq);
            if(tHit < 0) continue;
            if(tHit < bestT){
              bestT = tHit; best = ob.id;
              scene.__lastPick = { id: ob.id, index: -1, pos: c, base: String(ob.t || '') };
            }
          }
          return best === null ? '' : best;
        });

        // ── [v1.21.91] tween：补间动画在渲染侧插值，Python 只发一次指令 ──
        // 变道、金币旋转这类"从 A 到 B 用 300ms"的动作，不用每帧算：
        //   s.tween("car", pos=[3,0,0], ms=260, ease="out")
        // ease: linear / in / out / inout；loop=True 一直来回。
        // 注意：动画值只在渲染侧生效，Python 里读 car.pos 仍是原值；
        // 需要读实时位置就用 s.move() 自己推进。
        sObj.tween = new PyNative('tween', (aa, kw2) => {
          bumpUI();   // [v1.21.101] 数据变了就标脏：否则 liveapp/常驻窗口不重发场景，画面停在旧位置
          const o = kw2 || {};
          chk(o, AL.tween, 'tween');
          const idStr = txt(o.id !== undefined ? o.id : aa[0]).slice(0, 64);
          if(!idStr) throw new PyErr('TypeError', 'tween() 需要 id：s.tween("car", pos=[3,0,0], ms=260)');
          if(findObjIdx(idStr) < 0){
            const known = scene.objects.map(function(x){ return x.id; }).filter(Boolean).slice(0, 10);
            throw new PyErr('ValueError', 'tween() 找不到 id="' + idStr + '"'
              + (known.length ? ('；当前可用 id：' + known.join(', ')) : '（场景里还没有带 id 的对象）'));
          }
          const ms = Math.max(16, Math.min(10000, num(o.ms !== undefined ? o.ms : o.duration, 300)));
          const tw = {
            seq: 'tw' + sid + '_' + (++scene.animVer),
            id: idStr,
            ms: ms,
            delay: Math.max(0, Math.min(5000, num(o.delay, 0))),
            ease: (txt(o.ease) || 'out').toLowerCase(),
            loop: !!(o.loop !== undefined ? o.loop : o.repeat)
          };
          if(o.pos !== undefined) tw.pos = vec(o.pos, [0, 0, 0]);
          if(o.rot !== undefined) tw.rot = vec(o.rot, [0, 0, 0]);
          if(o.scale !== undefined) tw.scale = vec(o.scale, [1, 1, 1]);
          if(o.color !== undefined) tw.color = col(o.color, '#4f8cff');
          if(o.opacity !== undefined) tw.opacity = Math.max(0, Math.min(1, num(o.opacity, 1)));
          if(tw.pos === undefined && tw.rot === undefined && tw.scale === undefined
            && tw.color === undefined && tw.opacity === undefined){
            throw new PyErr('TypeError', 'tween() 至少要给一个目标：pos= / rot= / scale= / color= / opacity=');
          }
          // 同一对象同一时刻只保留最后一条（避免队列堆积）
          scene.tweens = (scene.tweens || []).filter(function(t){ return t.id !== idStr; });
          if(scene.tweens.length >= 24) scene.tweens.shift();
          scene.tweens.push(tw);
          return sObj;
        });
        // ── [v1.21.91] text3d：3D 里的文字（飘字 / 金币 +25 / 标签）──
        // 用离屏 2D canvas 画字再上传成纹理，贴在永远面向相机的 quad 上。
        sObj.text3d = new PyNative('text3d', (aa, kw2) => {
          const o = kw2 || {};
          chk(o, AL.text3d, 'text3d');
          const body = txt(o.text !== undefined ? o.text : aa[0]);
          if(!body) throw new PyErr('ValueError', 'text3d() 需要 text="..."');
          const sp = {
            t: 'text3d',
            text: body.slice(0, 40),
            pos: vec(o.pos !== undefined ? o.pos : aa[1], [0, 1, 0]),
            size: Math.max(0.02, Math.min(4, num(o.size !== undefined ? o.size : aa[2], 0.5))),
            color: col(o.color !== undefined ? o.color : aa[3], '#ffd166'),
            bg: o.bg === undefined ? '' : col(o.bg, 'transparent'),
            opacity: Math.max(0, Math.min(1, num(o.opacity, 1))),
            bold: o.bold === undefined ? true : !!o.bold,
            billboard: o.billboard === undefined ? true : !!o.billboard,
            rot: vec(o.rot, [0, 0, 0])
          };
          const oid = oidOf(o); if(oid) sp.id = oid;
          return pushObj(sp);
        });

        // 停掉某个对象的补间（动画失控时兜底）
        sObj.untween = new PyNative('untween', (aa) => {
          const idStr = txt(aa[0]).slice(0, 64);
          scene.tweens = (scene.tweens || []).filter(function(t){ return t.id !== idStr; });
          bumpUI();
          return sObj;
        });

        sObj.clear = new PyNative('clear', () => {
          scene.objects = [];
          scene.lights = [];
          // 回调一起清掉，避免窗口关了还留着无人引用的函数
          if(scene.ev && r2.cbs){
            for(const ek in scene.ev) if(scene.ev[ek]) delete r2.cbs[scene.ev[ek]];
          }
          scene.ev = null;
          bumpUI();
          return sObj;
        });
        if(k.fog !== undefined){
          if(k.fog && k.fog.__pydict){
            const fo = dictToObj(k.fog);
            setFog(fo.color, fo.near, fo.far);
          } else {
            setFog(k.fog, 20, 90);
          }
        }
        if(k.camera && k.camera.__pydict){
          const co = dictToObj(k.camera);
          setCam(co.pos, co.target, co.fov);
        }
        if(k.objects){
          const list = asArr(k.objects) || [];
          for(let i = 0; i < list.length && i < MAX_OBJ; i++){
            const raw = list[i];
            if(!raw || !raw.__pydict) continue;
            const o = dictToObj(raw);
            const t = (txt(o.t !== undefined ? o.t : o.type) || 'box').toLowerCase();
            delete o.type; delete o.t;   // [v1.21.89] 声明式里 t/type 是图元类型键，别让白名单判它非法
            if(t === 'box') sObj.box.fn([], o);
            else if(t === 'sphere') sObj.sphere.fn([], o);
            else if(t === 'cylinder') sObj.cylinder.fn([], o);
            else if(t === 'cone') sObj.cone.fn([], o);
            else if(t === 'torus') sObj.torus.fn([], o);
            else if(t === 'plane') sObj.plane.fn([], o);
            else if(t === 'line') sObj.line.fn([], o);
            else if(t === 'points') sObj.points.fn([], o);
            else if(t === 'mesh') sObj.mesh.fn([], o);
          }
        }
        push(scene);
        return sObj;
      });
      obj.clear = new PyNative('clear', () => { const wv = findWin(id); if(wv) wv.items = []; return null; });
      obj.close = new PyNative('close', () => {
        const r2 = root();
        for(let i = 0; i < r2.wins.length; i++) if(r2.wins[i].id === id) { r2.wins.splice(i, 1); break; }
        return null;
      });
      // [v1.21.105] 最小化/最大化/还原：只改端内 UI 状态，窗口与内容都还在
      //（最小化后移到屏幕外，节点不销毁 → 仍能继续写入、仍能截图）
      const setUI = (fn) => {
        const wv = findWin(id);
        if(!wv) throw new PyErr('RuntimeError', '窗口已关闭');
        fn(wv);
        wv.uiRev = (wv.uiRev || 0) + 1;
        bumpUI();
        return null;
      };
      obj.minimize = new PyNative('minimize', (aa) => setUI((wv) => {
        wv.min = (aa[0] === undefined) ? true : !!aa[0];
      }));
      obj.maximize = new PyNative('maximize', (aa) => setUI((wv) => {
        wv.max = (aa[0] === undefined) ? true : !!aa[0];
        if(wv.max) wv.min = false;
      }));
      obj.restore = new PyNative('restore', () => setUI((wv) => { wv.min = false; wv.max = false; }));
      // 只读：当前是否最小化/最大化（页面点按钮也会变，模型可随时查）
      Object.defineProperty(obj, 'minimized', { get: () => { const wv = findWin(id); return wv ? !!wv.min : false; } });
      Object.defineProperty(obj, 'maximized', { get: () => { const wv = findWin(id); return wv ? !!wv.max : false; } });
      // [v1.21.104] 窗口截图：Python 只登记意图（页面才有 canvas），页面截完整理成 PNG
      // 存进文件库，状态回写 root().shotState[seq]；用 gui.shot_status(ref) 查。
      obj.screenshot = new PyNative('screenshot', (aa, kw2) => {
        const o = kw2 || {};
        const scale = Math.max(1, Math.min(3, num(o.scale, 2)));
        const r2 = root();
        r2.shotSeq += 1;
        const seq = r2.shotSeq;
        r2.shots.push({ seq: seq, id: id, scale: scale, at: Date.now() });
        r2.shotState[seq] = { state: 'pending', path: '', note: '', id: id, at: Date.now() };
        bumpUI();
        return 'shot#' + seq;
      });
      return obj;
    };

    // [v1.21.104] 整层截图：win_id 省略 → 所有窗口合成一张
    N('screenshot', (a, kw2) => {
      const o = kw2 || {};
      const widRaw = (o.win_id !== undefined) ? o.win_id : (o.id !== undefined ? o.id : a[0]);
      const wid = (widRaw === null || widRaw === undefined) ? null : num(widRaw, 0);
      const scale = Math.max(1, Math.min(3, num(o.scale, 2)));
      const r2 = root();
      r2.shotSeq += 1;
      const seq = r2.shotSeq;
      r2.shots.push({ seq: seq, id: wid, scale: scale, at: Date.now() });
      r2.shotState[seq] = { state: 'pending', path: '', note: '', id: wid, at: Date.now() };
      bumpUI();
      return 'shot#' + seq;
    });
    // 查截图结果：state = pending / ready / fail；path 是文件库路径
    N('shot_status', (a) => {
      const r2 = root();
      let ref = a[0];
      let seq = 0;
      if(typeof ref === 'string' && ref.indexOf('shot#') === 0) seq = Number(ref.slice(5)) || 0;
      else seq = Number(pyToNum(ref)) || 0;
      const st = r2.shotState[seq];
      const d = new PyDict();
      const put = (k, v) => d.m.set(hashKey(k), [k, v]);
      if(!st){
        put('state', 'unknown'); put('path', ''); put('note', '没有这个截图编号'); put('id', 0);
        return d;
      }
      put('state', st.state || 'pending');
      put('path', st.path || '');
      put('note', st.note || '');
      put('id', st.id === null || st.id === undefined ? 0 : st.id);
      return d;
    });
    N('win', (a) => mkWin(a[0], a[1], a[2]));
    N('close_all', () => { const r = root(); r.wins.length = 0; r.cbs = {}; return null; });
    N('count', () => root().wins.length);
    // 只读快照（给 Python 侧自检/调试用，形式和 JS 层收到的一致）
    // 快照：默认整个窗口树（放宽到 6 万字符，图表多点也不会被截断）；
    // 传 win_id 只取那一个窗口。仍然可能是合法 JSON 之外的截断，故用 JSON 序列化结果直接回传。
    N('snapshot', (a) => {
      const r = root();
      const wid = (a[0] === null || a[0] === undefined) ? null : Number(pyToNum(a[0]));
      let body;
      if(wid !== null){
        const wv = findWin(wid);
        if(!wv) return 'null';
        body = JSON.stringify(wv);
      } else {
        body = JSON.stringify(r.wins);
      }
      if(body.length <= 60000) return body;
      // 实在太大：按窗口切成数组仍然超限时，退化为「结构摘要」
      return JSON.stringify({ truncated: true, chars: body.length,
        wins: r.wins.map((w) => ({ id: w.id, title: w.title, items: w.items.length })) });
    });
    m.ns.set('__doc__', '端内窗口层：w = gui.win("标题", 宽, 高) → '
      + 'w.text/heading/keyval/table/image/progress/button/divider/scene3d/clear/close；'
      + '【1.21.112】原生控件只认白名单参数：多传位置参数或未知关键字一律抛 TypeError（不再静默忽略），'
      + '报错里会列出该控件全部可用参数。'
      + '【1.21.113】原生控件统一支持样式与布局（text/heading/divider/progress/image/table/chart/button/keyval 同一套）：'
      + 'fg（别名 color）文字色 / bg 背景 / size=sm|md|lg 或 8~40 像素 / bold / italic / '
      + 'align=left|center|right / w=像素宽(40~600) / width=父宽比例(0.1~1) / inline=True 与相邻控件同一行 / '
      + 'pad 内边距(0~40) / mt,mb 上下间距(0~60) / radius 圆角(0~40) / border=True 或颜色；'
      + '颜色只收 #hex（3/6/8 位）与 rgb()/rgba()，写 "red" 这种颜色名会抛 ValueError；'
      + '例：w.text("危险", fg="#C0392B", bold=True, size="lg")、w.heading("面板", align="center", bg="#F3F4F6", pad=8, radius=6)、'
      + 'w.text("温度", inline=True) 与 w.text("26°C", inline=True, bold=True) 并排、'
      + 'w.button("确定", bg="#3B7DDD", fg="#FFFFFF", radius=20)、w.button("是", inline=True)、w.button("下一步", align="right")。'
      + 'button 另有 size / disabled=True（置灰且不响应点击，回调会被摘掉）/ align。'
      + 'chart 的 w/h 是画布尺寸（容器宽与图表高，默认跟容器同宽、高 160），不是控件宽度。'
      + '只有三栏/网格/任意坐标这类真二维布局才需要 scene3d 自己画（box + text3d + s.pick）。'
      + 'w.chart(kind, series, name=None, w=0, h=0)，kind 可省略（第一个参数给数据时默认 line），series 支持 '
      + '[[x,y],...] / [y,...] / {"系列名": [[x,y],...]} / {"name":..,"points":[...]} / '
      + '[[[x,y],...],[[x,y],...]] / {"涨":3,"跌":1}（饼图的类别:数值）；'
      + 'x 可以是字符串标签（柱图/饼图会原样显示）；'
      + '【1.21.112】chart 也接受关键字：w.chart(series=[...], kind="bar")、w.chart("bar", data, w=300, h=160)；'
      + 'kind 只支持 line/bar/pie/doughnut（别的会抛 ValueError），数据解析不出点会抛 ValueError 并列出可用写法 —— '
      + '不会再画一张空图；'
      + 's = w.scene3d(h=240, bg="#11151d", grid=True, axes=False, fog=None) → '
      + 's.box/sphere/cylinder/cone/torus/plane/line/points/mesh/move/remove/fog/light/camera/clear'
      + '（支持 id= 与 scale=，配合 svc.every(0.05, tick) 做实时 3D 动画/游戏）；'
      + 'gui.snapshot(win_id=None) 取 JSON 结构；'
      + '窗口 UI：w.minimize()/maximize()/restore() 最小化（移出屏幕、内容不丢、仍可截图与写入）、'
      + '最大化、还原；w.minimized / w.maximized 只读查状态（用户点标题栏按钮也会改）。'
      + 'w.screenshot(scale=2) / gui.screenshot(win_id=None, scale=2) 让页面把窗口画成 PNG 存进'
      + '文件库（返回 "shot#N"），再用 gui.shot_status("shot#N") 查 state/path/note');
    return m;
  },

  // [v1.21.76] liveapp —— 应用展示层：把写好的一组 gui 窗口「发布」成一个可复用的小应用。
  // 定位：gui 解决「这一次能画界面」，liveapp 解决「下次还能一键打开、还能钉到九宫格」。
  // 全部是端内事件：Py 只登记意图（open/add/del/...），页面据此操作 UI/清单，
  // 没有网络请求、没有服务端渲染、脚本本体一直在小程序工作区里。
  // ── [v1.21.99] audio：端内音频播放（小程序唯一可靠的出声通道是 InnerAudioContext）──
  // 沙箱本身没有声卡，也没有后台线程：Python 只能「请页面播」，所以是事件式 API。
  // 状态（playing/paused/ended/error、current/duration）由页面回写，模型可查。
  audio(iv){
    const m = new PyModule('audio');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const root = () => {
      if(!iv.__audio) iv.__audio = { events: [], seq: 0, states: {} };
      return iv.__audio;
    };
    const txt = (v) => (v === null || v === undefined) ? '' : (typeof v === 'string' ? v : String(v));
    const numd = (v, d) => {
      if(v === undefined || v === null) return d;
      const x = Number(pyToNum(v));
      return isFinite(x) ? x : d;
    };
    const truthy = (v) => !!(v === true || v === 1 || txt(v) === 'True' || txt(v) === 'true');
    const fire = (action, id, extra) => {
      const r = root();
      const ev = Object.assign({ seq: ++r.seq, action: action, id: id }, extra || {});
      r.events.push(ev);
      if(r.events.length > 40) r.events.splice(0, r.events.length - 40);
      if(id){
        if(!r.states[id]) r.states[id] = { state: 'pending', current: 0, duration: 0, error: '', src: '' };
        r.states[id].updateAt = Date.now();
      }
      return ev;
    };
    // 播：src 可以是工作区相对路径（'out.wav'）、文件库路径、http(s)、wxfile://
    N('play', (a, kw) => {
      const src = txt(a[0]);
      if(!src) throw new PyErr('ValueError', 'audio.play(src)：需要工作区文件路径或 http(s) 地址');
      const k = kw || {};
      // [v1.21.109] bgm=True：常驻背景音乐走独立槽位（id 固定 'bgm'，默认 loop），
      // 不占 4 路音效配额，短音效连打也不会把 BGM 顶掉
      const isBgm = truthy(k.bgm);
      const id = isBgm ? 'bgm' : ('au#' + (root().seq + 1));
      const vol = numd(k.volume !== undefined ? k.volume : a[1], 1);
      const lp = k.loop !== undefined ? truthy(k.loop) : (isBgm || truthy(a[2]));
      const rate = Math.max(0.3, Math.min(4, numd(k.rate, 1)));
      fire('play', id, { src: src, volume: Math.max(0, Math.min(1, vol)), loop: lp, rate: rate, bgm: isBgm });
      root().states[id].src = src;
      return id;
    });
    // 停：给 id 停一个，不给就全停
    N('stop', (a) => {
      const id = a.length ? txt(a[0]) : '';
      if(id) fire('stop', id, {}); else fire('stop_all', '', {});
      return null;
    });
    N('pause', (a) => { const id = txt(a[0]); if(!id) throw new PyErr('ValueError', 'audio.pause(id)'); fire('pause', id, {}); return null; });
    N('resume', (a) => { const id = txt(a[0]); if(!id) throw new PyErr('ValueError', 'audio.resume(id)'); fire('resume', id, {}); return null; });
    N('seek', (a) => { const id = txt(a[0]); if(!id) throw new PyErr('ValueError', 'audio.seek(id, 秒)'); fire('seek', id, { at: Math.max(0, numd(a[1], 0)) }); return null; });
    N('volume', (a) => { const id = txt(a[0]); if(!id) throw new PyErr('ValueError', 'audio.volume(id, 0~1)'); fire('volume', id, { volume: Math.max(0, Math.min(1, numd(a[1], 1))) }); return null; });
    // 状态：页面回写后这里读（同步返回快照，不阻塞）
    N('status', (a) => {
      const id = txt(a[0]);
      const st = root().states[id] || { state: 'unknown', current: 0, duration: 0, error: '', src: '' };
      return { __pyobj__: true, id: id, state: st.state || 'unknown', current: st.current || 0,
        duration: st.duration || 0, error: st.error || '', src: st.src || '',
        playing: (st.state || '') === 'playing' };
    });
    // 正在播的 id 列表（做播放器时省事）
    N('playing', () => {
      const r = root(), out = [];
      for(const k2 of Object.keys(r.states)) if((r.states[k2].state || '') === 'playing') out.push(k2);
      return out;
    });
    return m;
  },
  liveapp(iv){
    const m = new PyModule('liveapp');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const root = () => {
      if(!iv.__la) iv.__la = {
        events: [], seq: 0, cache: [], opened: '', title: '',
        state: 'idle', statErr: '', shot: '', updateAt: 0
      };
      const r0 = iv.__la;
      if(r0.state === undefined) r0.state = 'idle';
      if(r0.statErr === undefined) r0.statErr = '';
      if(r0.shot === undefined) r0.shot = '';
      if(r0.title === undefined) r0.title = '';
      return r0;
    };
    const txt = (v) => (v === null || v === undefined) ? '' : (typeof v === 'string' ? v : String(v));
    const opt = (v) => { const s = txt(v); return s === 'None' ? '' : s; };
    const fire = (action, url, extra) => {
      const r = root();
      const ev = Object.assign({ seq: ++r.seq, action: action, url: txt(url) }, extra || {});
      r.events.push(ev);
      if(r.events.length > 30) r.events.splice(0, r.events.length - 30);
      // [v1.21.78] 状态机：页面消费事件后通过 liveappSetState 回写真实结果，
      // 模型可随时 liveapp.status() 查——此前 open 返回 None、count() 恒 0，
      // 断了三轮探测才知道「异步要等几秒」，中间误判成脚本执行失败。
      if(action === 'open'){
        r.opened = ev.url;
        r.title = ev.title || '';
        r.state = 'pending';
        r.statErr = '';
      }
      if(action === 'close'){ r.opened = ''; r.state = 'idle'; }
      if(action === 'refresh'){ r.state = 'pending'; r.statErr = ''; }
      if(action === 'screen'){ r.shot = 'pending'; }
      r.updateAt = Date.now();
      return ev;
    };

    // 打开一个 app：url 可以是工作区脚本路径（如 "apps/stock.py"），也可以是 http(s) 网页
    // 返回句柄字符串 "la#<seq>"（配合 liveapp.status() 判定 pending/ready/error）
    N('open', (a) => { const ev = fire('open', a[0], { title: opt(a[1]) }); return 'la#' + ev.seq; });
    // 关闭当前 liveapp 页面
    N('close', () => fire('close', ''));
    // 让页面重新执行脚本（相当于「重跑一次」）
    N('refresh', () => fire('refresh', ''));
    // 请求页面截一张当前应用界面。返回 True 表示「已请求」，是否成功要看
    // liveapp.status()['shot']（ready / fail）——此前一律返回 None，
    // 调用方无法判断到底有没有截成。
    N('screen', () => { fire('screen', ''); return true; });
    // 最大化/还原（True/False；不传默认最大化）
    N('maximize', (a) => fire('maximize', '', { on: (a[0] === undefined || a[0] === null) ? true : !!a[0] }));
    // 用内置浏览器打开某个 url（只对 http(s) 有意义）
    N('urlopen', (a) => fire('urlopen', a[0]));
    // 把这个 app 钉到九宫格（持久化；服务端有账号时同步到数据库）
    N('add', (a) => fire('add', a[0], { title: opt(a[1]), icon: opt(a[2]) }));
    N('pin', (a) => fire('add', a[0], { title: opt(a[1]), icon: opt(a[2]) }));
    // 从九宫格删掉（按 id、或按 url 都行）。注意 del 是 Python 关键字，
    // 写成 x.del() 本身就是语法错误，所以正式名用 remove / unpin
    N('del', (a) => fire('del', '', { id: txt(a[0]) }));
    N('remove', (a) => fire('del', '', { id: txt(a[0]) }));
    N('unpin', (a) => fire('del', '', { id: txt(a[0]) }));

    // 状态查询：{'state','url','title','count','seq','error','shot'}
    //   state: idle（未展示）/ pending（已请求，页面尚未渲染完）/ ready（已渲染）/
    //          error（脚本抛异常，error 里是带行号的 traceback）
    //   shot : ''（没截过）/ pending / ready / fail
    N('status', () => {
      const r = root();
      const d = new PyDict();
      const put = (k, v) => d.m.set(hashKey(k), [k, v]);
      put('state', r.state || 'idle');
      put('url', r.opened || '');
      put('title', r.title || '');
      put('count', r.cache.length);
      put('seq', r.seq);
      put('error', r.statErr || '');
      put('shot', r.shot || '');
      // [v1.21.89] 截图为什么失败 / png 存到哪了
      put('shot_note', r.shotNote || '');
      put('shot_path', r.shotPath || '');
      return d;
    });
    // 当前正在展示的 app url（没开则空串）
    N('current', () => root().opened);
    // 九宫格清单（页面注入的只读缓存）：[{'id','url','title','kind'}]
    N('list', () => {
      const r = root();
      return r.cache.map((x) => JSON.stringify(x)).slice(0, 24);
    });
    N('count', () => root().cache.length);

    m.ns.set('__doc__', '端内应用层：liveapp.open("apps/x.py", "标题") 把 gui 应用展示给用户'
      + '（返回句柄 "la#N"，渲染是异步的，用 liveapp.status() 查 state：'
      + 'pending/ready/error，error 字段是带行号的 traceback）；'
      + 'liveapp.add(url) 钉到九宫格 / del(id) 移除 / refresh() 重跑 / '
      + 'screen() 请求截图（是否成功看 status()["shot"]）/ maximize(True) 全屏 / '
      + 'urlopen(url) 内置浏览器打开 / close() 关闭当前页面');
    return m;
  },

  time(iv){
    const m = new PyModule('time');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('time', () => Date.now() / 1000);
    N('sleep', (a) => {
      // [v1.21.74] 主线程不可能真睡：任务上下文里直接让出本轮 tick；
      // 普通执行只允许极短忙等，长睡眠改为报错并指路常驻任务（svc）。
      const sec = Math.max(0, Number(pyToNum(a[0])) || 0);
      if(sec <= 0.001) return null;
      if(iv.__inTask) return null;   // 任务内 sleep = 结束本次 tick（下次定时再跑）
      if(sec > 0.08) throw new PyErr('RuntimeError',
        'time.sleep(' + sec + 's) 会把小程序主线程卡死 ' + sec + ' 秒（同步执行，连界面都会冻住）。\n' +
        '短等待（≤0.5 秒）用 time.sleep_ms(毫秒)。\n' +
        '要让逻辑「持续/周期性」跑起来，改用常驻任务：\n' +
        '    import svc\n' +
        '    def job(): ...\n' +
        '    svc.every(5, job)     # 每 5 秒跑一次\n' +
        '    svc.after(3, job)     # 3 秒后跑一次\n' +
        '任务里 print 的内容用 svc.logs() 取回；svc.list() 看任务状态。');
      const until = Date.now() + sec * 1000;
      while(Date.now() < until){}
      return null;
    });
    // [v1.21.78] sleep_ms：受控短等待（≤500ms）。用户实测「想等异步结果只能
    // svc.after 绕一圈」，因为 sleep 一超过 0.08s 就报错。给一条明确通道：
    // 上限 500ms 防冻界面，超了直接报错（不做静默截断，免得以为等够了）。
    N('sleep_ms', (a) => {
      const ms = Math.max(0, Math.round(Number(pyToNum(a[0])) || 0));
      if(ms <= 0) return null;
      if(iv.__inTask) return null;   // 任务内等待 = 让出本轮 tick
      if(ms > 500) throw new PyErr('ValueError',
        'time.sleep_ms(' + ms + ') 超上限：端内同步执行最多等 500ms（更久会冻住界面）。\n'
        + '要等更长时间 / 周期性跑，用端内常驻任务：\n'
        + '    import svc\n'
        + '    svc.after(3, job)     # 3 秒后跑一次\n'
        + '    svc.every(5, job)     # 每 5 秒跑一次\n'
        + '任务里的 print 用 svc.logs() 取回。');
      const untilMs = Date.now() + ms;
      while(Date.now() < untilMs){}
      return null;
    });
    // [v1.21.55] strftime 支持第二参（struct_time / 9 元组），此前只会格式化当前时刻
    const tupToDate = (t) => {
      // [v1.21.70] 支持 struct_time 对象（time.gmtime 的结果）——此前只认
      // tuple/数组，strftime('%Y-%m-%d', gmtime(0)) 会拿当前时刻去格式化
      if(t && t.__struct_time){
        const a2 = [t.tm_year, t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec];
        if(t.__utc) return new Date(Date.UTC(a2[0], a2[1] - 1, a2[2], a2[3], a2[4], a2[5]));
        return new Date(a2[0], a2[1] - 1, a2[2], a2[3], a2[4], a2[5]);
      }
      const arr = (t && t.__tup) ? t.a : (Array.isArray(t) ? t : null);
      if(!arr || arr.length < 6) return new Date();
      return new Date(pyToNum(arr[0]), pyToNum(arr[1]) - 1, pyToNum(arr[2]),
                      pyToNum(arr[3]), pyToNum(arr[4]), Math.floor(pyToNum(arr[5])));
    };
    // [v1.21.70] struct_time 必须是带属性的对象（此前返回裸 tuple →
    // g.tm_year 报 AttributeError），且 gmtime 必须真走 UTC（此前用
    // getFullYear 等本地方法，UTC+8 下跨日会算错日期）
    const structOf = (d, utc) => {
      const Y = utc ? d.getUTCFullYear() : d.getFullYear();
      const Mo = (utc ? d.getUTCMonth() : d.getMonth()) + 1;
      const Da = utc ? d.getUTCDate() : d.getDate();
      const H = utc ? d.getUTCHours() : d.getHours();
      const Mi = utc ? d.getUTCMinutes() : d.getMinutes();
      const Se = utc ? d.getUTCSeconds() : d.getSeconds();
      const Wd = ((utc ? d.getUTCDay() : d.getDay()) + 6) % 7;
      const o = {
        __pyobj__: true, __struct_time: true, __utc: !!utc,
        tm_year: Y, tm_mon: Mo, tm_mday: Da, tm_hour: H, tm_min: Mi, tm_sec: Se,
        tm_wday: Wd, tm_yday: dayOfYear(d, !!utc), tm_isdst: 0,
        tm_zone: utc ? 'UTC' : '', tm_gmtoff: 0,
      };
      // 同时支持下标（g[1] 取月）与解包（y, mo, d, ... = gmtime()）
      o.__len__ = new PyNative('__len__', () => 9);
      o.__getitem__ = new PyNative('__getitem__', (a) => {
        const k = pyToNum(a[0]);
        const arr = [Y, Mo, Da, H, Mi, Se, Wd, o.tm_yday, 0];
        if(k < 0) return arr[arr.length + k];
        if(k >= arr.length) throw new PyErr('IndexError', 'tuple index out of range');
        return arr[k];
      });
      return o;
    };
    N('strftime', (a) => {
      const arg = a.length > 1 ? a[1] : null;
      const utc = !!(arg && arg.__struct_time && arg.__utc);
      return fmtTime(pyStr(a[0]), a.length > 1 ? tupToDate(arg) : new Date(), utc);
    });
    N('gmtime', (a) => structOf(new Date((a.length ? pyToNum(a[0]) : Date.now() / 1000) * 1000), true));
    N('localtime', (a) => structOf(a.length ? new Date(pyToNum(a[0]) * 1000) : new Date(), false));
    N('monotonic', () => Date.now() / 1000);
    N('perf_counter', () => Date.now() / 1000);
    N('time_ns', () => Date.now() * 1e6);
    N('process_time', () => 0);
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
    // [v1.21.45] strptime 真解析：按 fmt 逐 token 匹配（此前 new Date(str)
    // 假解析——'2024-01-15' 配 '%d/%m/%Y' 也「成功」且值错）。
    function parseTime(s, fmt){
      const months = ['january','february','march','april','may','june','july','august','september','october','november','december'];
      const monAbbr = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
      let si = 0;
      const F = {year:1900, month:1, day:1, hour:0, minute:0, second:0};
      const num = (max) => { let j = si; while(j < s.length && j - si < max && s[j] >= '0' && s[j] <= '9') j++; if(j === si) return null; const v = parseInt(s.slice(si, j), 10); si = j; return v; };
      for(let i = 0; i < fmt.length; i++){
        if(fmt[i] !== '%'){ if(s[si] !== fmt[i]) return null; si++; continue; }
        const c = fmt[++i];
        if(c === '%'){ if(s[si] !== '%') return null; si++; continue; }
        if(c === 'Y'){ const v = num(4); if(v === null) return null; F.year = v; }
        else if(c === 'y'){ const v = num(2); if(v === null) return null; F.year = v < 69 ? 2000 + v : 1900 + v; }
        else if(c === 'm'){ const v = num(2); if(v === null || v < 1 || v > 12) return null; F.month = v; }
        else if(c === 'd'){ const v = num(2); if(v === null || v < 1 || v > 31) return null; F.day = v; }
        else if(c === 'H'){ const v = num(2); if(v === null || v > 23) return null; F.hour = v; }
        else if(c === 'M'){ const v = num(2); if(v === null || v > 59) return null; F.minute = v; }
        else if(c === 'S'){ const v = num(2); if(v === null || v > 60) return null; F.second = v; }
        else if(c === 'B' || c === 'b'){
          const rest = s.slice(si).toLowerCase();
          const list = c === 'B' ? months : monAbbr;
          let hit = -1;
          for(let k = 0; k < 12; k++){ if(rest.startsWith(list[k])){ hit = k; si += list[k].length; break; } }
          if(hit < 0) return null; F.month = hit + 1;
        }
        else if(c === 'A' || c === 'a'){ const rest = s.slice(si).toLowerCase(); const days = c === 'A' ? ['monday','tuesday','wednesday','thursday','friday','saturday','sunday'] : ['mon','tue','wed','thu','fri','sat','sun']; let ok = false; for(const dn of days){ if(rest.startsWith(dn)){ si += dn.length; ok = true; break; } } if(!ok) return null; }
        else if(c === 'F'){ const v = parseTime(s.slice(si), '%Y-%m-%d'); if(!v) return null; F.year = v.getFullYear(); F.month = v.getMonth() + 1; F.day = v.getDate(); si += 10; }
        else if(c === 'T'){ const v = parseTime(s.slice(si), '%H:%M:%S'); if(!v) return null; F.hour = v.getHours(); F.minute = v.getMinutes(); F.second = v.getSeconds(); si += 8; }
        else return null;
      }
      if(si !== s.length) return null;
      const d = new Date(F.year, F.month - 1, F.day, F.hour, F.minute, F.second);
      if(d.getFullYear() !== F.year || d.getMonth() !== F.month - 1 || d.getDate() !== F.day) return null;
      return d;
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
    // [v1.21.72] tz-aware 支持：实例真值仍是 _jsdate，但带 tz 时把 _jsdate
    // 平移成「目标时区的墙上时间」，本地 getter 直接给出年/月/日/时/分/秒，
    // strftime/isoformat/__str__ 全部不用改。真瞬时另存 _epochms。
    // 此前 fromtimestamp(0, timezone.utc) 得到本地 1970-01-01 08:00（第二参
    // 被完全忽略），utcnow() 也返回本地墙钟，日志时间偏移 8 小时。
    const localOffMin = () => -new Date().getTimezoneOffset();
    const tzOffMin = (tz) => {
      if(tz === null || tz === undefined) return null;
      if(tz && tz.__tz) return Math.round(py2(tz.offset_sec) / 60);
      return null;
    };
    const epochOf = (inst) => {
      const em = inst.attrs.get('_epochms');
      return (em === undefined || em === null) ? SELF(inst).getTime() : py2(em);
    };
    // 某瞬时在本机时区的实际偏移（分钟；1970 年吉隆坡是 +7:30，
    // 不能拿「当前」偏移硬套——否则 fromtimestamp(0, utc) 差 30 分钟）
    const histOffMin = (ms) => -new Date(ms).getTimezoneOffset();
    const mkDTAt = (ms, offMin, aware) => {
      const lo = localOffMin();
      const off = (offMin === null || offMin === undefined) ? lo : offMin;
      if(off === lo && !aware){
        const inst0 = mkDT(new Date(ms));
        inst0.attrs.set('_epochms', ms);
        inst0.attrs.set('_tzoff', lo);
        return inst0;
      }
      // 要让 _jsdate 的「本地字段」等于目标时区的墙上时间：解 t + histOff(t) = ms + off
      let t = ms + (off - histOffMin(ms)) * 60000;
      t = ms + (off - histOffMin(t)) * 60000;
      const inst = mkDT(new Date(t));
      inst.attrs.set('_epochms', ms);
      inst.attrs.set('_tzoff', off);
      if(aware) inst.attrs.set('_tzaware', true);
      return inst;
    };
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
    dtCls.ns.set('now', new PyNative('now', (a, kw) => {
      const tz = (kw && kw.tz !== undefined) ? kw.tz : (a.length ? a[0] : null);
      const off = tzOffMin(tz);
      return mkDTAt(Date.now(), off, off !== null);
    }));
    dtCls.ns.set('today', new PyNative('today', () => mkDT(new Date())));
    dtCls.ns.set('strptime', new PyNative('strptime', (a) => {
      const s = pyStr(a[0]), fmt = pyStr(a[1] !== undefined ? a[1] : '%Y-%m-%d %H:%M:%S');
      const d = parseTime(s, fmt);
      if(!d) throw new PyErr('ValueError', "time data '" + s + "' does not match format '" + fmt + "'");
      return mkDT(d);
    }));
    dtCls.ns.set('strftime', new PyNative('strftime', (a) => fmtTime(pyStr(a[1] !== undefined ? a[1] : a[0]), SELF(a[0]))));
    dtCls.ns.set('isoformat', new PyNative('isoformat', (a) => {
      const d = SELF(a[0]);
      const base = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
      // [v1.21.72] aware 实例带偏移后缀（CPython 语义）
      const off = a[0].attrs.get('_tzoff');
      if(a[0].attrs.get('_tzaware') === true && off !== undefined && off !== null){
        const m = py2(off), sign = m >= 0 ? '+' : '-', am = Math.abs(m);
        return base + sign + pad2(Math.floor(am / 60)) + ':' + pad2(am % 60);
      }
      return base;
    }));
    dtCls.ns.set('timestamp', new PyNative('timestamp', (a) => {
      const em = a[0].attrs.get('_epochms');
      return (em === undefined || em === null) ? Math.floor(SELF(a[0]).getTime() / 1000) : Math.floor(py2(em) / 1000);
    }));
    // [v1.21.55] 缺失：fromtimestamp / utcfromtimestamp / replace
    // [v1.21.72] 第二参 tz 生效：fromtimestamp(0, timezone.utc) → 1970-01-01 00:00
    dtCls.ns.set('fromtimestamp', new PyNative('fromtimestamp', (a) => {
      const tz = a.length > 1 ? a[1] : null;
      const off = tzOffMin(tz);
      return mkDTAt(py2(a[0]) * 1000, off, off !== null);
    }));
    dtCls.ns.set('utcfromtimestamp', new PyNative('utcfromtimestamp', (a) => mkDTAt(py2(a[0]) * 1000, 0, true)));
    // [v1.21.72] utcnow() 真给 UTC（此前用本地 getter → 与 now() 无差别）
    dtCls.ns.set('utcnow', new PyNative('utcnow', () => mkDTAt(Date.now(), 0, true)));
    // [v1.21.72] astimezone：换时区不改瞬时，只换墙上时间
    dtCls.ns.set('astimezone', new PyNative('astimezone', (a) => {
      const self = a[0];
      const tz = a.length > 1 ? a[1] : null;
      const off = tzOffMin(tz);
      return mkDTAt(epochOf(self), off === null ? localOffMin() : off, off !== null);
    }));
    dtCls.ns.set('utcoffset', new PyNative('utcoffset', (a) => {
      const off = a[0].attrs.get('_tzoff');
      return mkTDFromSec((off === undefined || off === null ? localOffMin() : py2(off)) * 60);
    }));
    dtCls.ns.set('tzinfo', new PyNative('tzinfo', (a) => {
      const t = a[0].attrs.get('_tzinfo');
      return t === undefined ? null : t;
    }));
    dtCls.ns.set('replace', new PyNative('replace', (a, kw) => {
      const self = a[0], d = SELF(self);
      const g = (n, cur) => (kw && kw[n] !== undefined ? py2(kw[n]) : cur);
      return mkDT(new Date(g('year', d.getFullYear()), g('month', d.getMonth() + 1) - 1, g('day', d.getDate()),
                           g('hour', d.getHours()), g('minute', d.getMinutes()), g('second', d.getSeconds())));
    }));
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
      // [v1.21.72] 用真瞬时 + 保留原时区（mkDT 会丢掉 _tzoff/_epochms）
      const off = self.attrs.get('_tzoff');
      return mkDTAt(epochOf(self) + tdSec(td) * 1000, off === undefined ? null : off, self.attrs.get('_tzaware') === true);
    }));
    dtCls.ns.set('__sub__', new PyNative('__sub__', (a) => {
      const self = a[0], o = a[1];
      if(isTD(o)) {
        const off = self.attrs.get('_tzoff');
        return mkDTAt(epochOf(self) - tdSec(o) * 1000, off === undefined ? null : off, self.attrs.get('_tzaware') === true);
      }
      if(isDT(o)) return mkTDFromSec((epochOf(self) - epochOf(o)) / 1000);
      throw new PyErr('TypeError', "unsupported operand type(s) for -: 'datetime' and '" + typeName(o) + "'");
    }));
    // 比较：datetime == datetime / < >（sorted/max 常用）
    const dtCmp = (self, o) => {
      if(!isDT(o)) return null;
      const x = epochOf(self), y = epochOf(o);   // [v1.21.72] 比真瞬时（跨时区可比）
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
    // [v1.21.45] date.strptime（返回 date 实例，仅年月日）
    dateCls.ns.set('strptime', new PyNative('strptime', (a) => {
      const s = pyStr(a[0]), fmt = pyStr(a[1] !== undefined ? a[1] : '%Y-%m-%d');
      const d = parseTime(s, fmt);
      if(!d) throw new PyErr('ValueError', "time data '" + s + "' does not match format '" + fmt + "'");
      return mkDate(d);
    }));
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
    // [v1.21.55] datetime.timezone（此前整体缺失，datetime.timezone.utc 直接 AttributeError）
    const mkTz = (offsetSec) => {
      const tz = {__pyobj__: true, __tz: true, offset_sec: offsetSec};
      tz.utcoffset = new PyNative('utcoffset', () => mkTDFromSec(offsetSec));
      tz.tzname = new PyNative('tzname', () => (offsetSec === 0 ? 'UTC' : 'UTC' + (offsetSec >= 0 ? '+' : '') + (offsetSec / 3600)));
      tz.__repr__ = new PyNative('__repr__', () => (offsetSec === 0 ? 'datetime.timezone.utc' : 'datetime.timezone(' + offsetSec + ')'));
      tz.__str__ = tz.__repr__;
      return tz;
    };
    const tzFactory = new PyNative('timezone', (a) => mkTz(a.length ? (isTD(a[0]) ? tdSec(a[0]) : py2(a[0])) : 0));
    tzFactory.attrs = new Map([['utc', mkTz(0)]]);
    m.ns.set('timezone', tzFactory);
    m.ns.set('UTC', mkTz(0));
    m.ns.set('MINYEAR', 1);
    m.ns.set('MAXYEAR', 9999);
    m.ns.set('tzinfo', mkTz(0));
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
    // [v1.21.70] Match 对象必须登记 __pyobj__ 且方法用 PyNative 包装，
    // 此前是裸 JS 对象（无 __pyobj__）→ m.group 报
    // AttributeError: 'object' object has no attribute 'group'
    function mkMatch(jsm){
      if(!jsm) return null;
      const o = { __pyobj__: true, __rematch: jsm, __rematchStr: jsm[0] };
      o.group = new PyNative('group', (a) => {
        if(!a.length) return jsm[0];
        const out = [];
        for(const g of a){
          if(typeof g === 'number'){
            out.push(jsm[g] === undefined ? null : jsm[g]);
          } else {
            const nm = pyStr(g);
            out.push(jsm.groups && jsm.groups[nm] !== undefined ? jsm.groups[nm] : null);
          }
        }
        return out.length === 1 ? out[0] : new Tup(out);
      });
      o.groups = new PyNative('groups', (a) => {
        const def = (a && a.length) ? a[0] : null;
        return new Tup(jsm.slice(1).map(x => x === undefined ? def : x));
      });
      o.groupdict = new PyNative('groupdict', () => {
        const d = new PyDict();
        if(jsm.groups) for(const k of Object.keys(jsm.groups)) d.m.set(hashKey(k), [k, jsm.groups[k] === undefined ? null : jsm.groups[k]]);
        return d;
      });
      o.start = new PyNative('start', (a) => {
        const n = (a && a.length) ? pyToNum(a[0]) : 0;
        if(!n) return jsm.index;
        const seg = jsm[n];
        if(seg === undefined) return -1;
        return jsm[0].indexOf(seg) + (jsm.index || 0);
      });
      o.end = new PyNative('end', (a) => {
        const n = (a && a.length) ? pyToNum(a[0]) : 0;
        if(!n) return jsm.index + jsm[0].length;
        const st = callValue(o.start, [n], {}, 0);
        return st < 0 ? -1 : st + String(jsm[n]).length;
      });
      o.span = new PyNative('span', (a) => {
        const n = (a && a.length) ? pyToNum(a[0]) : 0;
        return new Tup([callValue(o.start, [n], {}, 0), callValue(o.end, [n], {}, 0)]);
      });
      o.__str__ = new PyNative('__str__', () => jsm[0]);
      o.__getitem__ = new PyNative('__getitem__', (a) => callValue(o.group, [a[0]], {}, 0));
      return o;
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
        subn(repl, s, count){
          // [v1.21.63] subn：复用 sub 的结果并统计实际替换次数
          const str = pyStr(s);
          let n = count === undefined ? -1 : pyToNum(count);
          let hits = 0;
          rg.lastIndex = 0;
          const out = str.replace(rg, (...as) => {
            if(n === 0) return as[0];
            if(n > 0) n--;
            hits++;
            const groups = as.slice(0, -2);
            let r = pyStr(repl);
            r = r.replace(/\\(\d+)/g, (m2, d2) => groups[parseInt(d2)] !== undefined ? groups[parseInt(d2)] : m2);
            return r;
          });
          return new Tup([out, hits]);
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
    // [v1.21.63] re.subn 补齐：返回 (新串, 替换次数)
    N('subn', (a) => compile2(a[0], a.length > 3 ? pyToNum(a[3]) : 0).subn(a[1], a[2], a.length > 4 ? a[4] : undefined));
    N('split', (a) => pyStr(a[1]).split(convert(a[0], a.length > 2 ? pyToNum(a[2]) : 0)));
    N('escape', (a) => pyStr(a[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return m;
  },
  itertools(iv){
    const m = new PyModule('itertools');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // [v1.21.44] 上游同步：chain 挂 from_iterable 属性
    const chainFn = new PyNative('chain', (a) => {
      const items = [];
      for(const x of a) items.push(...collectIter(iv, x, 0));
      let i = 0;
      return {__isiter: true, next(){ if(i >= items.length) throw new StopIt(); return items[i++]; }};
    });
    chainFn.attrs = new Map([['from_iterable', new PyNative('from_iterable', (a) => {
      const items = [];
      for(const x of collectIter(iv, a[0], 0)) items.push(...collectIter(iv, x, 0));
      let i = 0;
      return {__isiter: true, next(){ if(i >= items.length) throw new StopIt(); return items[i++]; }};
    })]]);
    m.ns.set('chain', chainFn);
    // [v1.21.44] 上游同步：accumulate（默认累加，可传 func/initial）
    N('accumulate', (a, kw) => {
      const items = collectIter(iv, a[0], 0);
      const fn = a.length > 1 && a[1] !== null ? a[1] : null;
      const out = [];
      let acc = kw && kw.initial !== undefined ? kw.initial : (a.length > 2 ? a[2] : undefined);
      let started = acc !== undefined;
      if(started) out.push(acc);
      for(const x of items){
        if(!started){ acc = x; started = true; }
        else acc = fn ? callValue(fn, [acc, x], {}, 0) : ((typeof acc === 'number' && typeof x === 'number') ? acc + x : callValue(globalThis.__pyGetAttr(acc, '__add__', iv), [x], {}, 0));
        out.push(acc);
      }
      let i = 0;
      return {__isiter: true, next(){ if(i >= out.length) throw new StopIt(); return out[i++]; }};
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
    // [v1.21.45] 上游同步：itertools 新函数
    N('groupby', (a) => {
      const items = collectIter(iv, a[0], 0);
      const keyfn = a.length > 1 ? a[1] : null;
      const kf = (x) => keyfn ? callValue(keyfn, [x], {}, 0) : x;
      const groups = [];
      for(const x of items){
        const k = kf(x);
        if(groups.length && pyEq(groups[groups.length - 1][0], k)) groups[groups.length - 1][1].push(x);
        else groups.push([k, [x]]);
      }
      return groups.map(([k, g]) => new Tup([k, g]));
    });
    N('starmap', (a) => {
      const fn = a[0];
      const rows = collectIter(iv, a[1], 0);
      return rows.map(r => callValue(fn, r && r.__tup ? r.a : (Array.isArray(r) ? r : [r]), {}, 0));
    });
    N('tee', (a) => {
      const items = collectIter(iv, a[0], 0);
      const n = a.length > 1 ? pyToNum(a[1]) : 2;
      return Array.from({length: n}, () => { let i = 0; return {__isiter: true, next(){ if(i >= items.length) throw new StopIt(); return items[i++]; }}; });
    });
    N('cycle', (a) => {
      const items = collectIter(iv, a[0], 0);
      let i = 0;
      return {__isiter: true, next(){ if(!items.length) throw new StopIt(); const v = items[i % items.length]; i++; return v; }};
    });
    N('takewhile', (a) => {
      const items = collectIter(iv, a[1], 0);
      const out = [];
      for(const x of items){ if(!pyTruth(callValue(a[0], [x], {}, 0))) break; out.push(x); }
      let i = 0;
      return {__isiter: true, next(){ if(i >= out.length) throw new StopIt(); return out[i++]; }};
    });
    N('dropwhile', (a) => {
      const items = collectIter(iv, a[1], 0);
      let drop = true;
      const out = [];
      for(const x of items){ if(drop && pyTruth(callValue(a[0], [x], {}, 0))) continue; drop = false; out.push(x); }
      let i = 0;
      return {__isiter: true, next(){ if(i >= out.length) throw new StopIt(); return out[i++]; }};
    });
    N('filterfalse', (a) => {
      const items = collectIter(iv, a[1], 0);
      const pred = a[0];
      const out = items.filter(x => pred ? !pyTruth(callValue(pred, [x], {}, 0)) : !pyTruth(x));
      let i = 0;
      return {__isiter: true, next(){ if(i >= out.length) throw new StopIt(); return out[i++]; }};
    });
    N('compress', (a) => {
      const data = collectIter(iv, a[0], 0);
      const sel = collectIter(iv, a[1], 0);
      const out = [];
      for(let i = 0; i < Math.min(data.length, sel.length); i++) if(pyTruth(sel[i])) out.push(data[i]);
      let i = 0;
      return {__isiter: true, next(){ if(i >= out.length) throw new StopIt(); return out[i++]; }};
    });
    N('pairwise', (a) => {
      const items = collectIter(iv, a[0], 0);
      const out = [];
      for(let i = 0; i + 1 < items.length; i++) out.push(new Tup([items[i], items[i + 1]]));
      return out;
    });
    N('combinations_with_replacement', (a) => {
      const items = collectIter(iv, a[0], 0);
      const r = a.length > 1 ? pyToNum(a[1]) : 0;
      const out = [];
      const comb = (start, cur) => {
        if(cur.length === r){ out.push(new Tup(cur)); return; }
        for(let i = start; i < items.length; i++) comb(i, cur.concat([items[i]]));
      };
      comb(0, []);
      return out;
    });
    return m;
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
        // [v1.21.21] namedtuple 协议方法（AI 数据处理高频）：
        // _replace(**kw) 换值返回新实例 / _asdict() 字典 / _fields 元组
        obj.attrs.set('_replace', new PyNative('_replace', (ra, rkw) => {
          const out = {__named: true, name, fields, attrs: new Map()};
          for(const f of fields) out.attrs.set(f, obj.attrs.get(f));
          if(rkw) for(const k of Object.keys(rkw)){
            if(!fields.includes(k)) throw new PyErr('ValueError', "_replace: '" + k + "' 不是 " + name + " 的字段");
            out.attrs.set(k, rkw[k]);
          }
          if(ra && (Array.isArray(ra[0]))) {} // 位置参数忽略（kwargs 主用）
          return out;
        }));
        obj.attrs.set('_asdict', new PyNative('_asdict', () => {
          const {PyDict: D4} = globalThis.__pyTypes;
          const d = new D4();
          for(const f of fields) d.m.set('s:' + f, [f, obj.attrs.get(f)]);
          return d;
        }));
        obj.attrs.set('_fields', {__tup: true, a: fields.slice(), t: 'tuple'});
        return obj;
      });
      return factory;
    }));
    // [v1.21.57] ChainMap / UserDict
    m.ns.set('ChainMap', new PyNative('ChainMap', (args) => {
      const maps = (args.length && Array.isArray(args[0])) ? args[0].map(x => (x && x.__pydict ? x : new D2())) : args.filter(x => x && x.__pydict);
      const o = {__pyobj__: true, maps};
      o.get = new PyNative('get', (a2) => {
        const key = a2[0], dflt = a2.length > 1 ? a2[1] : null;
        for(const mp of maps){ const h2 = hashKey(key); if(mp.m.has(h2)) return mp.m.get(h2)[1]; }
        return dflt;
      });
      o.__getitem__ = new PyNative('__getitem__', (a2) => {
        const key = a2[0];
        for(const mp of maps){ const h2 = hashKey(key); if(mp.m.has(h2)) return mp.m.get(h2)[1]; }
        throw new PyErr('KeyError', key);
      });
      o.__setitem__ = new PyNative('__setitem__', (a2) => { const mp = maps[0] || new D2(); mp.m.set(hashKey(a2[0]), [a2[0], a2[1]]); return null; });
      o.keys = new PyNative('keys', () => { const seen = new Set(), out = []; for(const mp of maps) for(const [, p] of mp.m){ const kk = pyStr(p[0]); if(!seen.has(kk)){ seen.add(kk); out.push(p[0]); } } return out; });
      o.items = new PyNative('items', () => { const seen = new Set(), out = []; for(const mp of maps) for(const [, p] of mp.m){ const kk = pyStr(p[0]); if(!seen.has(kk)){ seen.add(kk); out.push(new Tup([p[0], p[1]])); } } return out; });
      o.values = new PyNative('values', () => o.items.fn([], {}).map(t => t.a[1]));
      return o;
    }));
    m.ns.set('UserDict', new PyNative('UserDict', (args) => {
      const d = new D2();
      if(args.length && args[0] && args[0].__pydict) for(const [h2, p] of args[0].m) d.m.set(h2, p);
      return d;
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
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    /* ── [v1.21.55] 真 ndarray 版 numpy ──
       旧实现 np.array 直接原样返回 Python list，导致 shape/std/dtype/多维切片
       全部缺失，量化脚本无法运行。这里全部走 mkNd 扁平+shape 实现。 */
    const asNd = (x, dtype) => {
      if(x && x.__ndarray) return dtype ? ndAstype(x, dtype) : x;
      if(x && x.__tup) x = x.a;
      if(Array.isArray(x)) return ndFromNested(x, dtype);
      if(x && x.__pyobj__ && x.__dt64) return ndScalar(x.ms, dtype || 'int64');
      return ndScalar(ndNum(x), dtype);
    };
    const shapeArg = (s) => {
      if(typeof s === 'number') return [Math.trunc(s)];
      if(Array.isArray(s)) return s.map(v => Math.trunc(ndNum(v)));
      if(s && s.__tup) return s.a.map(v => Math.trunc(ndNum(v)));
      if(s && s.__pyobj__ && s.__range) { const o = []; for(let i = s.start; i < s.stop; i += s.step) o.push(i); return o; }
      throw new PyErr('TypeError', 'shape 参数必须是 int 或 tuple');
    };
    const kwOf = (kw, k, dflt) => (kw && kw[k] !== undefined ? kw[k] : dflt);
    const fillNd = (shape, v, dtype) => {
      const total = ndSizeOf(shape);
      const data = new Array(total);
      for(let i = 0; i < total; i++) data[i] = typeof v === 'function' ? v(i) : v;
      return mkNd(shape, data, dtype || (typeof v === 'number' ? (Number.isInteger(v) ? 'int64' : 'float64') : 'float64'));
    };
    const axisOf = (a, kw) => {
      const ax = kw && kw.axis !== undefined ? kw.axis : (a.length > 1 ? a[1] : undefined);
      if(ax === undefined || ax === null) return null;
      if(ax !== null && typeof ax !== 'number') throw new PyErr('TypeError', 'axis 必须是 int');
      return ax;
    };
    // [v1.21.70] 桥给 mkNd 的方法版归约（a.sum(axis=1) 等）
    globalThis.__ndAxisOf = axisOf;
    const reduceAlong = (nd, axis, fn, skipNaN, dtype) => {
      const sh = nd.shape.slice();
      if(!sh.length) return nd.data[0];
      let ax = axis === null || axis === undefined ? null : axis;
      if(ax !== null && ax < 0) ax += sh.length;
      if(ax === null){
        let acc; for(const v of nd.data){ if(skipNaN && Number.isNaN(v)) continue; acc = acc === undefined ? v : fn(acc, v); }
        return acc === undefined ? NaN : acc;
      }
      const outShape = sh.filter((_, i) => i !== ax);
      const total = ndSizeOf(outShape);
      const oSt = ndStridesOf(outShape);
      const out = new Array(total);
      for(let oi = 0; oi < total; oi++){
        let rem = oi; const coords = [];
        for(let d = 0; d < outShape.length; d++){ coords.push(Math.floor(rem / oSt[d])); rem %= oSt[d]; }
        let acc; const n = sh[ax];
        for(let k = 0; k < n; k++){
          let off = 0, c = 0;
          for(let d = 0; d < sh.length; d++){
            const pos = d === ax ? k : coords[c++];
            off += pos * nd.strides[d];
          }
          const v = nd.data[off];
          if(skipNaN && Number.isNaN(v)) continue;
          acc = acc === undefined ? v : fn(acc, v);
        }
        out[oi] = acc === undefined ? NaN : acc;
      }
      if(!outShape.length) return out[0];
      return mkNd(outShape, out, dtype || (nd.dtype === 'bool' ? 'int64' : nd.dtype));
    };
    globalThis.__ndReduceAlong = reduceAlong;   // [v1.21.70] 供 mkNd 方法版归约使用
    const slicesAlong = (nd, ax) => {
      // 沿轴收集每一条 lane 的值，供 std/var/median 两遍算法用
      const sh = nd.shape.slice();
      if(ax < 0) ax += sh.length;
      const outShape = sh.filter((_, i) => i !== ax);
      const total = ndSizeOf(outShape), oSt = ndStridesOf(outShape);
      const out = new Array(total);
      for(let oi = 0; oi < total; oi++){
        let rem = oi; const coords = [];
        for(let d = 0; d < outShape.length; d++){ coords.push(Math.floor(rem / oSt[d])); rem %= oSt[d]; }
        const vals = new Array(sh[ax]);
        for(let k = 0; k < sh[ax]; k++){
          let off = 0, c = 0;
          for(let d = 0; d < sh.length; d++){
            const pos = d === ax ? k : coords[c++];
            off += pos * nd.strides[d];
          }
          vals[k] = nd.data[off];
        }
        out[oi] = vals;
      }
      return {lanes: out, outShape};
    };

    // —— 构造 ——
    N('array', (a) => asNd(a[0], kwOf(a[1], 'dtype', undefined) || (a.length > 1 ? a[1] : undefined)));
    N('asarray', (a) => asNd(a[0]));
    N('copy', (a) => { const x = asNd(a[0]); return mkNd(x.shape.slice(), x.data.slice(), x.dtype); });
    N('zeros', (a) => fillNd(shapeArg(a[0]), 0, kwOf(a[1], 'dtype', undefined) || 'float64'));
    N('ones', (a) => fillNd(shapeArg(a[0]), 1, kwOf(a[1], 'dtype', undefined) || 'float64'));
    N('empty', (a) => fillNd(shapeArg(a[0]), 0, 'float64'));
    N('full', (a) => { const v = ndNum(a[1]); return fillNd(shapeArg(a[0]), v); });
    N('zeros_like', (a) => { const x = asNd(a[0]); return fillNd(x.shape.slice(), 0, x.dtype); });
    N('ones_like', (a) => { const x = asNd(a[0]); return fillNd(x.shape.slice(), 1, x.dtype); });
    N('arange', (a) => {
      const st = a.length >= 3 ? ndNum(a[2]) : 1;
      const start = a.length === 1 ? 0 : ndNum(a[0]);
      const stop = a.length === 1 ? ndNum(a[0]) : ndNum(a[1]);
      if(st === 0) throw new PyErr('ValueError', 'arange step 不能为 0');
      const out = [];
      if(st > 0) for(let v = start; v < stop - 1e-12; v += st) out.push(Math.round(v * 1e10) / 1e10);
      else for(let v = start; v > stop + 1e-12; v += st) out.push(Math.round(v * 1e10) / 1e10);
      return mkNd([out.length], out, 'float64');
    });
    N('linspace', (a) => {
      const s = ndNum(a[0]), e = ndNum(a[1]);
      const n = a.length > 2 ? Math.trunc(ndNum(a[2])) : 50;
      const out = [];
      if(n === 1) out.push(s);
      else for(let i = 0; i < n; i++) out.push(s + (e - s) * i / (n - 1));
      return mkNd([n], out, 'float64');
    });
    N('eye', (a) => {
      const n = Math.trunc(ndNum(a[0])), m2 = a.length > 1 ? Math.trunc(ndNum(a[1])) : n;
      const out = [];
      for(let i = 0; i < n; i++) for(let j = 0; j < m2; j++) out.push(i === j ? 1 : 0);
      return mkNd([n, m2], out, 'float64');
    });
    m.ns.set('identity', new PyNative('identity', (a) => m.ns.get('eye').fn([a[0], a[0]], {})));

    // —— 属性 ——
    N('shape', (a) => { const x = asNd(a[0]); return new Tup(x.shape.slice()); });
    N('ndim', (a) => asNd(a[0]).shape.length);
    N('size', (a) => asNd(a[0]).size);
    N('dtype', (a) => asNd(a[0]).dtype);
    N('reshape', (a) => { const x = asNd(a[0]); return mkNd(shapeArg(a[1] !== undefined ? a[1] : (a[0] && a[0].__tup ? a[0].a : a[1])), x.data.slice(), x.dtype); });
    N('ravel', (a) => { const x = asNd(a[0]); return mkNd([x.size], x.data.slice(), x.dtype); });
    N('flatten', (a) => { const x = asNd(a[0]); return mkNd([x.size], x.data.slice(), x.dtype); });
    N('transpose', (a) => {
      const x = asNd(a[0]);
      if(x.shape.length !== 2) return x;
      const [r, c] = x.shape; const out = new Array(r * c);
      for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) out[j * r + i] = x.data[i * c + j];
      return mkNd([c, r], out, x.dtype);
    });
    N('atleast_1d', (a) => asNd(a[0]));

    // —— 归约 ——
    const mkRed = (fn, init, dtype, skipNaN) => (a, kw) => {
      const nd = asNd(a[0]); const ax = axisOf(a, kw);
      return reduceAlong(nd, ax, fn, skipNaN, dtype);
    };
    N('sum', mkRed((x, y) => x + y, 0, null, false));
    N('nansum', mkRed((x, y) => x + y, 0, null, true));
    N('prod', mkRed((x, y) => x * y, 1, null, false));
    N('min', mkRed((x, y) => (x < y ? x : y), undefined, null, false));
    N('amin', mkRed((x, y) => (x < y ? x : y), undefined, null, false));
    N('max', mkRed((x, y) => (x > y ? x : y), undefined, null, false));
    N('amax', mkRed((x, y) => (x > y ? x : y), undefined, null, false));
    N('nanmin', mkRed((x, y) => (x < y ? x : y), undefined, null, true));
    N('nanmax', mkRed((x, y) => (x > y ? x : y), undefined, null, true));
    N('mean', (a, kw) => {
      const nd = asNd(a[0]); const ax = axisOf(a, kw);
      const s2 = reduceAlong(nd, ax, (x, y) => x + y, false, 'float64');
      const cnt = ax === null ? nd.data.length : (nd.shape[ax < 0 ? ax + nd.shape.length : ax] || 1);
      if(s2 && s2.__ndarray){ s2.data = s2.data.map(v => v / cnt); return s2; }
      return s2 / cnt;
    });
    N('nanmean', (a, kw) => {
      const nd = asNd(a[0]); const ok = nd.data.filter(v => !Number.isNaN(v));
      return ok.length ? ok.reduce((x, y) => x + y, 0) / ok.length : NaN;
    });
    const mkStd = (skipNaN, ddofDefault) => (a, kw) => {
      const nd = asNd(a[0]); const ax = axisOf(a, kw);
      const ddof = kw && kw.ddof !== undefined ? kw.ddof : (a.length > 1 ? a[1] : (ddofDefault || 0));
      const one = (vals) => {
        const xs = skipNaN ? vals.filter(v => !Number.isNaN(v)) : vals.slice();
        const n = xs.length, den = n - (ddof || 0);
        if(den <= 0) return NaN;
        const mu = xs.reduce((x, y) => x + y, 0) / n;
        return Math.sqrt(xs.reduce((x, y) => x + (y - mu) * (y - mu), 0) / den);
      };
      if(nd.shape.length <= 1 || ax === null) return one(nd.data);
      const {lanes, outShape} = {lanes: slicesAlong(nd, ax).lanes, outShape: slicesAlong(nd, ax).outShape};
      const out = lanes.map(one);
      return outShape.length ? mkNd(outShape, out, 'float64') : out[0];
    };
    N('std', mkStd(false, 0));
    N('nanstd', mkStd(true, 1));
    N('var', (a, kw) => { const v = m.ns.get('std').fn([a[0], a[1]], kw); return typeof v === 'number' ? v * v : v; });
    N('nanvar', (a, kw) => { const v = m.ns.get('nanstd').fn([a[0], a[1]], kw); return typeof v === 'number' ? v * v : v; });
    N('argmax', (a, kw) => {
      const nd = asNd(a[0]); const ax = axisOf(a, kw);
      if(ax === null || nd.shape.length <= 1){ let bi = 0; for(let i = 1; i < nd.data.length; i++) if(nd.data[i] > nd.data[bi]) bi = i; return bi; }
      const {lanes, outShape} = slicesAlong(nd, ax);
      const out = lanes.map(vals => { let bi = 0; for(let i = 1; i < vals.length; i++) if(vals[i] > vals[bi]) bi = i; return bi; });
      return outShape.length ? mkNd(outShape, out, 'int64') : out[0];
    });
    N('argmin', (a, kw) => {
      const nd = asNd(a[0]); const ax = axisOf(a, kw);
      if(ax === null || nd.shape.length <= 1){ let bi = 0; for(let i = 1; i < nd.data.length; i++) if(nd.data[i] < nd.data[bi]) bi = i; return bi; }
      const {lanes, outShape} = slicesAlong(nd, ax);
      const out = lanes.map(vals => { let bi = 0; for(let i = 1; i < vals.length; i++) if(vals[i] < vals[bi]) bi = i; return bi; });
      return outShape.length ? mkNd(outShape, out, 'int64') : out[0];
    });
    N('nanargmax', (a, kw) => {
      const nd = asNd(a[0]); let bi = -1;
      for(let i = 0; i < nd.data.length; i++){ if(Number.isNaN(nd.data[i])) continue; if(bi < 0 || nd.data[i] > nd.data[bi]) bi = i; }
      return bi < 0 ? -1 : bi;
    });
    N('nanargmin', (a, kw) => {
      const nd = asNd(a[0]); let bi = -1;
      for(let i = 0; i < nd.data.length; i++){ if(Number.isNaN(nd.data[i])) continue; if(bi < 0 || nd.data[i] < nd.data[bi]) bi = i; }
      return bi < 0 ? -1 : bi;
    });
    N('cumsum', (a) => {
      const nd = asNd(a[0]); let acc = 0;
      return mkNd(nd.shape.slice(), nd.data.map(v => { acc += Number.isNaN(v) ? 0 : v; return acc; }), nd.dtype);
    });
    N('cumprod', (a) => {
      const nd = asNd(a[0]); let acc = 1;
      return mkNd(nd.shape.slice(), nd.data.map(v => { acc *= Number.isNaN(v) ? 1 : v; return acc; }), 'float64');
    });
    N('diff', (a) => {
      const nd = asNd(a[0]); const n = a.length > 1 ? Math.trunc(ndNum(a[1])) : 1;
      let cur = nd;
      for(let t = 0; t < n; t++){
        const d = []; for(let i = 1; i < cur.data.length; i++) d.push(cur.data[i] - cur.data[i - 1]);
        cur = mkNd([d.length], d, cur.dtype);
      }
      return cur;
    });
    N('percentile', (a, kw) => {
      const nd = asNd(a[0]); const qs = Array.isArray(a[1]) || (a[1] && a[1].__tup) ? (a[1].a || a[1]) : [a[1]];
      const xs = nd.data.filter(v => !Number.isNaN(v)).slice().sort((x, y) => x - y);
      const one = (q) => {
        if(!xs.length) return NaN;
        const pos = (q / 100) * (xs.length - 1);
        const lo = Math.floor(pos), hi = Math.ceil(pos);
        return lo === hi ? xs[lo] : xs[lo] + (xs[hi] - xs[lo]) * (pos - lo);
      };
      const out = qs.map(v => one(ndNum(v)));
      return out.length === 1 ? out[0] : mkNd([out.length], out, 'float64');
    });
    N('median', (a) => { const nd = asNd(a[0]); const xs = nd.data.slice().sort((x, y) => x - y); const n = xs.length; if(!n) return NaN; return n % 2 ? xs[(n - 1) / 2] : (xs[n / 2 - 1] + xs[n / 2]) / 2; });

    // ── [v1.21.56] 缺面补齐：any/all/count_nonzero/nonzero/sort/argsort/unique/
    //    array_equal/isclose/ptp/average/flip/expand_dims/squeeze/tile/repeat ──
    const ndMean = (x) => (x.size ? x.data.reduce((p, q) => p + q, 0) / x.size : NaN);
    const boolReduce = (a, kw, isAny) => {
      const nd = asNd(a[0]); const ax = axisOf(a, kw);
      const r = reduceAlong(nd, ax, (x, y) => (isAny ? (pyTruth(x) || pyTruth(y)) : (pyTruth(x) && pyTruth(y))), false, 'bool');
      if(r && r.__ndarray){ r.data = r.data.map(v => pyTruth(v)); return r; }
      return pyTruth(r);
    };
    // 带 axis 时返回布尔数组（此前一律 pyTruth 折成单个 bool）
    N('any', (a, kw) => { const r = boolReduce(a, kw, true); return (r && r.__ndarray) ? r : pyTruth(r); });
    N('all', (a, kw) => { const r = boolReduce(a, kw, false); return (r && r.__ndarray) ? r : pyTruth(r); });
    N('count_nonzero', (a, kw) => { const nd = asNd(a[0]); let c = 0; for(const v of nd.data) if(pyTruth(v)) c++; return c; });
    N('nonzero', (a) => {
      const nd = asNd(a[0]);
      if(nd.shape.length <= 1){
        const out = []; for(let i = 0; i < nd.size; i++) if(pyTruth(nd.data[i])) out.push(i);
        return new Tup([mkNd([out.length], out, 'int64')]);
      }
      // 多维：每轴一组下标
      const per = Array.from({length: nd.shape.length}, () => []);
      const coordsOf = (i) => { const r = []; let rem = i; for(let d = 0; d < nd.shape.length; d++){ r.push(Math.floor(rem / nd.strides[d])); rem %= nd.strides[d]; } return r; };
      for(let i = 0; i < nd.size; i++) if(pyTruth(nd.data[i])){ const c = coordsOf(i); c.forEach((v, d) => per[d].push(v)); }
      return new Tup(per.map(x => mkNd([x.length], x, 'int64')));
    });
    N('flatnonzero', (a) => {
      const nd = asNd(a[0]); const out = [];
      for(let i = 0; i < nd.size; i++) if(pyTruth(nd.data[i])) out.push(i);
      return mkNd([out.length], out, 'int64');
    });
    N('argwhere', (a) => {
      const nd = asNd(a[0]); const rows = []; const dim = nd.shape.length || 1;
      const coordsOf = (i) => { const r = []; let rem = i; for(let d = 0; d < nd.shape.length; d++){ r.push(Math.floor(rem / nd.strides[d])); rem %= nd.strides[d]; } return r; };
      for(let i = 0; i < nd.size; i++) if(pyTruth(nd.data[i])) rows.push(...coordsOf(i));
      return mkNd([rows.length / dim, dim], rows, 'int64');
    });
    N('sort', (a) => { const nd = asNd(a[0]); const d = nd.data.slice().sort((x, y) => (x < y ? -1 : (x > y ? 1 : 0))); return mkNd(nd.shape.slice(), d, nd.dtype); });
    N('argsort', (a) => {
      const nd = asNd(a[0]);
      const idx = nd.data.map((v, i) => i).sort((i, j) => (nd.data[i] < nd.data[j] ? -1 : (nd.data[i] > nd.data[j] ? 1 : i - j)));
      return mkNd(nd.shape.slice(), idx, 'int64');
    });
    N('unique', (a) => {
      const nd = asNd(a[0]);
      const out = []; for(const v of nd.data.slice().sort((x, y) => x - y)) if(!out.length || out[out.length - 1] !== v) out.push(v);
      return mkNd([out.length], out, nd.dtype);
    });
    N('array_equal', (a) => {
      const x = asNd(a[0]), y = asNd(a[1]);
      if(x.shape.length !== y.shape.length || x.size !== y.size) return false;
      for(let i = 0; i < x.shape.length; i++) if(x.shape[i] !== y.shape[i]) return false;
      for(let i = 0; i < x.size; i++) if(x.data[i] !== y.data[i]) return false;
      return true;
    });
    N('isclose', (a, kw) => {
      const rtol = (kw && kw.rtol !== undefined) ? ndNum(kw.rtol) : 1e-5;
      const atol = (kw && kw.atol !== undefined) ? ndNum(kw.atol) : 1e-8;
      return ndZip(a[0], a[1], (x, y) => (Math.abs(ndNum(x) - ndNum(y)) <= atol + rtol * Math.abs(ndNum(y)) ? 1 : 0), 'bool');
    });
    N('allclose', (a, kw) => {
      const r = m.ns.get('isclose').fn(a, kw || {});
      for(const v of (r && r.__ndarray ? r.data : [r])) if(!pyTruth(v)) return false;
      return true;
    });
    N('ptp', (a) => { const nd = asNd(a[0]); let lo = Infinity, hi = -Infinity; for(const v of nd.data){ if(v < lo) lo = v; if(v > hi) hi = v; } return hi - lo; });
    N('average', (a, kw) => {
      const nd = asNd(a[0]);
      const w = kw && kw.weights ? asNd(kw.weights) : null;
      if(w){
        let sw = 0, sv = 0;
        for(let i = 0; i < nd.size; i++){ sw += w.data[i]; sv += nd.data[i] * w.data[i]; }
        return sw ? sv / sw : NaN;
      }
      return nd.size ? nd.data.reduce((x, y) => x + y, 0) / nd.size : NaN;
    });
    N('flip', (a) => {
      const nd = asNd(a[0]); const ax = a.length > 1 ? ndNum(a[1]) : null;
      if(nd.shape.length <= 1 || ax === null || ax === 0){
        if(nd.shape.length <= 1) return mkNd(nd.shape.slice(), nd.data.slice().reverse(), nd.dtype);
      }
      if(nd.shape.length === 2){
        const [r, c] = nd.shape; const out = [];
        const a2 = ax === null ? 0 : ax;
        for(let i = 0; i < r; i++) for(let j = 0; j < c; j++){
          const si = a2 === 0 ? (r - 1 - i) : i, sj = a2 === 1 ? (c - 1 - j) : j;
          out.push(nd.data[si * c + sj]);
        }
        return mkNd([r, c], out, nd.dtype);
      }
      return mkNd(nd.shape.slice(), nd.data.slice().reverse(), nd.dtype);
    });
    N('expand_dims', (a) => {
      const nd = asNd(a[0]); const ax = Math.trunc(ndNum(a[1]));
      const sh = nd.shape.slice();
      const pos = ax < 0 ? sh.length + 1 + ax : ax;
      sh.splice(pos, 0, 1);
      return mkNd(sh, nd.data.slice(), nd.dtype);
    });
    N('squeeze', (a) => {
      const nd = asNd(a[0]);
      const sh = nd.shape.filter(s => s !== 1);
      return mkNd(sh.length ? sh : [], nd.data.slice(), nd.dtype);
    });
    N('tile', (a) => {
      const nd = asNd(a[0]); const rep = Array.isArray(a[1]) || (a[1] && a[1].__tup) ? (a[1].a || a[1]).map(v => Math.trunc(ndNum(v))) : [Math.trunc(ndNum(a[1]))];
      if(nd.shape.length <= 1){
        const n = rep.length > 1 ? rep.reduce((x, y) => x * y, 1) : rep[0];
        const out = []; for(let i = 0; i < n; i++) out.push(...nd.data);
        return mkNd([out.length], out, nd.dtype);
      }
      const [r, c] = nd.shape; const rr = rep[0] || 1, cc = rep.length > 1 ? rep[1] : 1;
      const out = [];
      for(let i = 0; i < r * rr; i++) for(let j = 0; j < c * cc; j++) out.push(nd.data[(i % r) * c + (j % c)]);
      return mkNd([r * rr, c * cc], out, nd.dtype);
    });
    N('repeat', (a) => {
      const nd = asNd(a[0]); const n = Math.trunc(ndNum(a[1]));
      const out = []; for(const v of nd.data) for(let k = 0; k < n; k++) out.push(v);
      return mkNd([out.length], out, nd.dtype);
    });
    N('full_like', (a) => { const x = asNd(a[0]); return fillNd(x.shape.slice(), ndNum(a[1]), x.dtype); });

    // —— 逐元素 ——
    const mkUn = (fn) => (a) => ndUnary(asNd(a[0]), fn, 'float64');
    N('sqrt', mkUn(Math.sqrt));
    N('exp', mkUn(Math.exp));
    N('log', mkUn(Math.log));
    N('log10', mkUn(Math.log10));
    N('log2', mkUn(Math.log2));
    N('log1p', mkUn(x => Math.log1p(x)));
    N('abs', (a) => ndUnary(asNd(a[0]), Math.abs, asNd(a[0]).dtype));
    m.ns.set('absolute', m.ns.get('abs'));
    N('fabs', mkUn(Math.abs));
    N('floor', (a) => ndUnary(asNd(a[0]), Math.floor, 'float64'));
    N('ceil', (a) => ndUnary(asNd(a[0]), Math.ceil, 'float64'));
    N('round', (a) => { const n = a.length > 1 ? Math.trunc(ndNum(a[1])) : 0; const k = Math.pow(10, n); return ndUnary(asNd(a[0]), x => Math.round(x * k) / k, asNd(a[0]).dtype); });
    N('sign', (a) => ndUnary(asNd(a[0]), x => (x > 0 ? 1 : (x < 0 ? -1 : 0)), asNd(a[0]).dtype));
    N('tanh', mkUn(Math.tanh));
    N('sin', mkUn(Math.sin));
    N('cos', mkUn(Math.cos));
    N('arcsin', mkUn(Math.asin));
    N('arctan', mkUn(Math.atan));
    N('isnan', (a) => ndUnary(asNd(a[0]), x => (Number.isNaN(x) ? 1 : 0), 'bool'));
    N('isinf', (a) => ndUnary(asNd(a[0]), x => (x === Infinity || x === -Infinity ? 1 : 0), 'bool'));
    N('isfinite', (a) => ndUnary(asNd(a[0]), x => (Number.isFinite(x) ? 1 : 0), 'bool'));
    N('nan_to_num', (a, kw) => {
      // [v1.21.63] 支持 nan=/posinf=/neginf= 关键字（此前一律填 0，nan=1.0 被忽略）
      const k = kw || {};
      const nanV = k.nan !== undefined && k.nan !== null ? ndNum(k.nan) : 0;
      const posV = k.posinf !== undefined && k.posinf !== null ? ndNum(k.posinf) : 1e308;
      const negV = k.neginf !== undefined && k.neginf !== null ? ndNum(k.neginf) : -1e308;
      const nd = asNd(a[0]);
      const dt = nd.dtype === 'bool' ? 'float64' : nd.dtype;
      const out = nd.data.map(v => Number.isNaN(v) ? nanV : (v === Infinity ? posV : (v === -Infinity ? negV : v)));
      return mkNd(nd.shape.slice(), out, dt);
    });
    const mkBin = (fn) => (a) => ndZip(a[0], a[1], (x, y) => fn(ndNum(x), ndNum(y)));
    N('add', mkBin((x, y) => x + y));
    N('subtract', mkBin((x, y) => x - y));
    N('multiply', mkBin((x, y) => x * y));
    N('divide', mkBin((x, y) => x / y));
    N('true_divide', mkBin((x, y) => x / y));
    N('floor_divide', mkBin((x, y) => Math.floor(x / y)));
    N('power', mkBin((x, y) => Math.pow(x, y)));
    N('maximum', mkBin((x, y) => (x > y ? x : y)));
    N('minimum', mkBin((x, y) => (x < y ? x : y)));
    // [v1.21.63] logical_* 返回 bool 数组（此前给 0/1 float，掩码再运算就漂）
    N('logical_and', (a) => ndZip(a[0], a[1], (x, y) => (pyTruth(x) && pyTruth(y)), 'bool'));
    N('logical_or', (a) => ndZip(a[0], a[1], (x, y) => (pyTruth(x) || pyTruth(y)), 'bool'));
    N('where', (a, kw) => {
      const cond = asNd(a[0]);
      if(a.length === 1){
        const out = []; for(let i = 0; i < cond.data.length; i++) if(cond.data[i]) out.push(i);
        return mkNd([out.length], out, 'int64');
      }
      const x = a[1], y = a[2];
      const xn = x && x.__ndarray ? x : null, yn = y && y.__ndarray ? y : null;
      const data = cond.data.map((c, i) => (c ? (xn ? xn.data[i] : ndNum(x)) : (yn ? yn.data[i] : ndNum(y))));
      return mkNd(cond.shape.slice(), data, xn ? xn.dtype : (yn ? yn.dtype : 'float64'));
    });
    N('clip', (a) => {
      const nd = asNd(a[0]); const lo = a.length > 1 ? ndNum(a[1]) : -Infinity, hi = a.length > 2 ? ndNum(a[2]) : Infinity;
      return mkNd(nd.shape.slice(), nd.data.map(v => Math.min(hi, Math.max(lo, v))), nd.dtype);
    });
    N('cumsum_axis', (a) => m.ns.get('cumsum').fn(a, {}));

    // —— 拼接 / 堆叠 ——
    N('concatenate', (a, kw) => {
      let arrs = a[0]; if(arrs && arrs.__tup) arrs = arrs.a;
      const axis = kw && kw.axis !== undefined ? kw.axis : 0;
      const list = arrs.map(x => asNd(x));
      if(list.length === 1) return list[0];
      if(axis === 0 || list[0].shape.length <= 1){
        const data = []; let n = 0;
        for(const x of list){ data.push(...x.data); n += x.size; }
        return mkNd([n], data, list[0].dtype);
      }
      // axis=1 二维
      const rows = list[0].shape[0];
      const out = []; let cols = 0;
      for(const x of list) cols += x.shape[1];
      for(let i = 0; i < rows; i++){
        for(const x of list) for(let j = 0; j < x.shape[1]; j++) out.push(x.data[i * x.shape[1] + j]);
      }
      return mkNd([rows, cols], out, list[0].dtype);
    });
    N('stack', (a, kw) => {
      let arrs = a[0]; if(arrs && arrs.__tup) arrs = arrs.a;
      const list = arrs.map(x => asNd(x));
      const n = list.length, m2 = list[0].size;
      const out = [];
      for(let i = 0; i < n; i++) out.push(...list[i].data);
      return mkNd([n, m2], out, list[0].dtype);
    });
    N('hstack', (a) => m.ns.get('concatenate').fn(a, {axis: 0}));
    N('vstack', (a) => m.ns.get('stack').fn(a, {}));

    // ══ [v1.21.56] numpy API 第二轮补齐（数学/拼接/集合/统计/线代小件）══
    const U = (fn) => (a) => ndUnary(asNd(a[0]), fn, 'float64');
    const UD = (fn) => (a) => { const x = asNd(a[0]); return ndUnary(x, fn, x.dtype); };
    const B2 = (fn, dt) => (a) => ndZip(a[0], a[1], (x, y) => fn(ndNum(x), ndNum(y)), dt);
    N('square', UD(x => x * x));
    N('cbrt', U(x => Math.cbrt(x)));
    N('expm1', U(x => Math.expm1(x)));
    N('exp2', U(x => Math.pow(2, x)));
    N('trunc', U(Math.trunc));
    N('rint', U(Math.round));
    N('fix', U(x => (x < 0 ? Math.ceil(x) : Math.floor(x))));
    N('around', (a) => { const n = a.length > 1 ? Math.trunc(ndNum(a[1])) : 0; const k = Math.pow(10, n); const x = asNd(a[0]); return ndUnary(x, v => Math.round(v * k) / k, x.dtype); });
    m.ns.set('round_', m.ns.get('around'));
    N('tan', U(Math.tan));
    N('arcsin', U(Math.asin));
    N('arccos', U(Math.acos));
    N('arctan2', B2((x, y) => Math.atan2(x, y)));
    N('sinh', U(Math.sinh));
    N('cosh', U(Math.cosh));
    N('arcsinh', U(Math.asinh));
    N('arccosh', U(Math.acosh));
    N('arctanh', U(Math.atanh));
    N('degrees', U(x => x * 180 / Math.PI));
    N('radians', U(x => x * Math.PI / 180));
    N('deg2rad', m.ns.get('radians'));
    N('rad2deg', m.ns.get('degrees'));
    N('hypot', B2((x, y) => Math.hypot(x, y)));
    N('fmax', B2((x, y) => Math.max(x, y)));
    N('fmin', B2((x, y) => Math.min(x, y)));
    N('mod', B2((x, y) => ((x % y) + y) % y));
    m.ns.set('remainder', m.ns.get('mod'));
    N('fmod', B2((x, y) => x % y));
    N('divmod', (a) => new Tup([ndZip(a[0], a[1], (x, y) => Math.floor(ndNum(x) / ndNum(y))), ndZip(a[0], a[1], (x, y) => ((ndNum(x) % ndNum(y)) + ndNum(y)) % ndNum(y))]));
    // 逐元素比较 → 布尔数组
    for(const [nm, f] of [['greater', (x, y) => x > y], ['greater_equal', (x, y) => x >= y],
                          ['less', (x, y) => x < y], ['less_equal', (x, y) => x <= y],
                          ['equal', (x, y) => x === y], ['not_equal', (x, y) => x !== y]])
      N(nm, B2(f, 'bool'));
    N('logical_not', (a) => ndUnary(asNd(a[0]), x => !pyTruth(x), 'bool'));
    N('logical_xor', B2((x, y) => (!!x !== !!y), 'bool'));
    N('bitwise_and', B2((x, y) => x & y));
    N('bitwise_or', B2((x, y) => x | y));
    N('bitwise_xor', B2((x, y) => x ^ y));
    N('invert', UD(x => ~x));
    N('left_shift', B2((x, y) => x << y));
    N('right_shift', B2((x, y) => x >> y));
    N('real', (a) => asNd(a[0]));
    N('conj', (a) => asNd(a[0]));
    N('imag', (a) => { const x = asNd(a[0]); return mkNd(x.shape.slice(), new Array(x.size).fill(0), 'float64'); });
    N('angle', (a) => { const x = asNd(a[0]); return mkNd(x.shape.slice(), x.data.map(v => (v < 0 ? Math.PI : 0)), 'float64'); });
    N('array_equiv', (a) => m.ns.get('array_equal').fn(a, {}));
    N('isscalar', (a) => !(a[0] && (a[0].__ndarray || Array.isArray(a[0]) || a[0].__tup)));
    // 形状变换
    N('swapaxes', (a) => {
      const x = asNd(a[0]); const i = Math.trunc(ndNum(a[1])), j = Math.trunc(ndNum(a[2]));
      if(x.shape.length !== 2) return x;
      const [r, c] = x.shape; const out = new Array(r * c);
      for(let p = 0; p < r; p++) for(let q = 0; q < c; q++) out[q * r + p] = x.data[p * c + q];
      return i === j ? x : mkNd([c, r], out, x.dtype);
    });
    N('roll', (a) => {
      const x = asNd(a[0]); const sh = Math.trunc(ndNum(a[1]));
      if(x.shape.length <= 1){
        const n = x.size, k = ((sh % n) + n) % n;
        return mkNd(x.shape.slice(), x.data.slice(n - k).concat(x.data.slice(0, n - k)), x.dtype);
      }
      const ax = a.length > 2 ? Math.trunc(ndNum(a[2])) : 0;
      const [r, c] = x.shape; const out = new Array(r * c);
      if(ax === 0){ const k = ((sh % r) + r) % r; for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) out[i * c + j] = x.data[((i - k + r) % r) * c + j]; return mkNd([r, c], out, x.dtype); }
      const k = ((sh % c) + c) % c;
      for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) out[i * c + j] = x.data[i * c + ((j - k + c) % c)];
      return mkNd([r, c], out, x.dtype);
    });
    N('fliplr', (a) => {
      const x = asNd(a[0]); if(x.shape.length !== 2) return x;
      const [r, c] = x.shape; const out = new Array(r * c);
      for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) out[i * c + j] = x.data[i * c + (c - 1 - j)];
      return mkNd([r, c], out, x.dtype);
    });
    N('flipud', (a) => {
      const x = asNd(a[0]); if(x.shape.length !== 2) return mkNd(x.shape.slice(), x.data.slice().reverse(), x.dtype);
      const [r, c] = x.shape; const out = new Array(r * c);
      for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) out[i * c + j] = x.data[(r - 1 - i) * c + j];
      return mkNd([r, c], out, x.dtype);
    });
    N('rot90', (a) => {
      const x = asNd(a[0]); if(x.shape.length !== 2) return x;
      const k = a.length > 1 ? ((Math.trunc(ndNum(a[1])) % 4) + 4) % 4 : 1;
      let cur = x;
      for(let t = 0; t < k; t++){
        const [r, c] = cur.shape; const out = new Array(r * c);
        for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) out[j * r + (r - 1 - i)] = cur.data[i * c + j];
        cur = mkNd([c, r], out, cur.dtype);
      }
      return cur;
    });
    N('atleast_2d', (a) => { const x = asNd(a[0]); return x.shape.length === 1 ? mkNd([1, x.size], x.data.slice(), x.dtype) : x; });
    N('atleast_1d', (a) => asNd(a[0]));
    N('column_stack', (a) => {
      let arrs = a[0]; if(arrs && arrs.__tup) arrs = arrs.a;
      const list = arrs.map(x => asNd(x));
      const n = list[0].size; const out = [];
      for(let i = 0; i < n; i++) for(const x of list) out.push(x.data[i]);
      return mkNd([n, list.length], out, list[0].dtype);
    });
    N('dstack', (a) => {
      let arrs = a[0]; if(arrs && arrs.__tup) arrs = arrs.a;
      const list = arrs.map(x => asNd(x));
      const out = []; for(const x of list) out.push(...x.data);
      return mkNd([1, list.length, list[0].size], out, list[0].dtype);
    });
    N('split', (a) => {
      const x = asNd(a[0]);
      const sec = Array.isArray(a[1]) || (a[1] && a[1].__tup) ? (a[1].a || a[1]).map(v => Math.trunc(ndNum(v))) : null;
      const k = sec ? null : Math.trunc(ndNum(a[1]));
      const parts = [];
      if(sec){
        let prev = 0;
        for(const s of sec){ parts.push(mkNd([s - prev], x.data.slice(prev, s), x.dtype)); prev = s; }
        parts.push(mkNd([x.size - prev], x.data.slice(prev), x.dtype));
      } else {
        const per = Math.ceil(x.size / k);
        for(let i = 0; i < k; i++) parts.push(mkNd([Math.min(per, x.size - i * per)], x.data.slice(i * per, (i + 1) * per), x.dtype));
      }
      return parts;
    });
    N('hsplit', (a) => m.ns.get('split').fn(a, {}));
    N('vsplit', (a) => m.ns.get('split').fn(a, {}));
    N('append', (a) => {
      const x = asNd(a[0]); const v = asNd(a[1]);
      return mkNd([x.size + v.size], x.data.concat(v.data), x.dtype);
    });
    N('insert', (a) => {
      const x = asNd(a[0]); const pos = Math.trunc(ndNum(a[1])); const v = asNd(a[2]);
      const d = x.data.slice(); d.splice(pos, 0, ...v.data);
      return mkNd([d.length], d, x.dtype);
    });
    N('delete', (a) => {
      const x = asNd(a[0]); const pos = Math.trunc(ndNum(a[1]));
      const d = x.data.slice(); d.splice(pos, 1);
      return mkNd([d.length], d, x.dtype);
    });
    N('take', (a) => {
      const x = asNd(a[0]); const idx = Array.isArray(a[1]) || (a[1] && a[1].__tup) ? (a[1].a || a[1]) : [a[1]];
      const out = idx.map(i => x.data[Math.trunc(ndNum(i))]);
      return idx.length === 1 && !(a[1] && (Array.isArray(a[1]) || a[1].__tup)) ? out[0] : mkNd([out.length], out, x.dtype);
    });
    N('put', (a) => {
      const x = asNd(a[0]);
      const idx = Array.isArray(a[1]) || (a[1] && a[1].__tup) ? (a[1].a || a[1]) : [a[1]];
      const v = asNd(a[2]);
      idx.forEach((i, k) => { x.data[Math.trunc(ndNum(i))] = v.data[k % Math.max(v.size, 1)]; });
      return null;
    });
    N('copyto', (a) => { const dst = asNd(a[0]); const src = asNd(a[1]); for(let i = 0; i < dst.size; i++) dst.data[i] = src.data[i % Math.max(src.size, 1)]; return null; });
    N('fill_diagonal', (a) => { const x = asNd(a[0]); const v = ndNum(a[1]); const n = x.shape[0] || 0; for(let i = 0; i < n; i++) x.data[i * n + i] = v; return null; });
    N('pad', (a) => {
      const x = asNd(a[0]); const pw = ndNum(Array.isArray(a[1]) || (a[1] && a[1].__tup) ? (a[1].a || a[1])[0] : a[1]);
      const cv = a.length > 3 ? ndNum(a[3]) : 0;
      const pad1 = (arr) => new Array(pw).fill(cv).concat(arr, new Array(pw).fill(cv));
      if(x.shape.length <= 1){ const d = pad1(x.data); return mkNd([d.length], d, x.dtype); }
      const [r, c] = x.shape; const out = [];
      const emptyRow = new Array(c + 2 * pw).fill(cv);
      for(let i = 0; i < pw; i++) out.push(...emptyRow);
      for(let i = 0; i < r; i++) out.push(...pad1(x.data.slice(i * c, (i + 1) * c)));
      for(let i = 0; i < pw; i++) out.push(...emptyRow);
      return mkNd([r + 2 * pw, c + 2 * pw], out, x.dtype);
    });
    // 集合
    const uniqSorted = (x) => { const d = x.data.slice().sort((p, q) => p - q); const o = []; for(const v of d) if(!o.length || o[o.length - 1] !== v) o.push(v); return o; };
    N('union1d', (a) => { const s = uniqSorted(asNd(a[0])).concat(uniqSorted(asNd(a[1]))).sort((p, q) => p - q); const o = []; for(const v of s) if(!o.length || o[o.length - 1] !== v) o.push(v); return mkNd([o.length], o, 'float64'); });
    N('intersect1d', (a) => { const y = new Set(uniqSorted(asNd(a[1]))); const o = uniqSorted(asNd(a[0])).filter(v => y.has(v)); return mkNd([o.length], o, 'float64'); });
    N('setdiff1d', (a) => { const y = new Set(asNd(a[1]).data); const o = uniqSorted(asNd(a[0])).filter(v => !y.has(v)); return mkNd([o.length], o, 'float64'); });
    N('in1d', (a) => { const y = new Set(asNd(a[1]).data); const x = asNd(a[0]); return mkNd([x.size], x.data.map(v => y.has(v)), 'bool'); });
    N('searchsorted', (a) => {
      const x = asNd(a[0]).data.slice().sort((p, q) => p - q);
      const vals = asNd(a[1]);
      const one = (v) => { let lo = 0, hi = x.length; while(lo < hi){ const mid = (lo + hi) >> 1; if(x[mid] < v) lo = mid + 1; else hi = mid; } return lo; };
      const out = vals.data.map(one);
      return out.length === 1 ? out[0] : mkNd([out.length], out, 'int64');
    });
    // 统计补件
    N('quantile', (a) => { const q = Array.isArray(a[1]) || (a[1] && a[1].__tup) ? (a[1].a || a[1]).map(v => ndNum(v) * 100) : [ndNum(a[1]) * 100]; const r = m.ns.get('percentile').fn([a[0], q.length === 1 ? q[0] : mkNd([q.length], q, 'float64')], {}); return r; });
    N('nanprod', (a) => { const nd = asNd(a[0]); let p = 1; for(const v of nd.data) if(!Number.isNaN(v)) p *= v; return p; });
    N('ediff1d', (a) => { const nd = asNd(a[0]); const d = []; for(let i = 1; i < nd.size; i++) d.push(nd.data[i] - nd.data[i - 1]); return mkNd([d.length], d, nd.dtype); });
    N('gradient', (a) => {
      const nd = asNd(a[0]); const d = [];
      for(let i = 0; i < nd.size; i++){
        if(nd.size === 1){ d.push(0); continue; }
        if(i === 0) d.push(nd.data[1] - nd.data[0]);
        else if(i === nd.size - 1) d.push(nd.data[i] - nd.data[i - 1]);
        else d.push((nd.data[i + 1] - nd.data[i - 1]) / 2);
      }
      return mkNd([d.length], d, 'float64');
    });
    N('cov', (a) => {
      const x = asNd(a[0]), y = asNd(a[1]);
      const n = Math.min(x.size, y.size);
      const mx = ndMean(x), my = ndMean(y);
      let s2 = 0; for(let i = 0; i < n; i++) s2 += (x.data[i] - mx) * (y.data[i] - my);
      return s2 / (n - 1);
    });
    N('corrcoef', (a) => {
      const x = asNd(a[0]), y = asNd(a[1]);
      const cov = m.ns.get('cov').fn(a, {});
      const sx = ndStd(x, 1), sy = ndStd(y, 1);
      const r = sx && sy ? cov / (sx * sy) : NaN;
      return mkNd([2, 2], [1, r, r, 1], 'float64');
    });
    N('histogram', (a) => {
      const x = asNd(a[0]);
      let bins = 10, lo = Math.min(...x.data), hi = Math.max(...x.data);
      if(a.length > 1){
        if(Array.isArray(a[1]) || (a[1] && a[1].__tup)) bins = (a[1].a || a[1]).map(v => ndNum(v));
        else bins = Math.trunc(ndNum(a[1]));
      }
      const edges = Array.isArray(bins) ? bins : Array.from({length: bins + 1}, (_, i) => lo + (hi - lo) * i / bins);
      const hist = new Array(edges.length - 1).fill(0);
      for(const v of x.data){
        for(let i = 0; i < hist.length; i++){ if(v >= edges[i] && (v < edges[i + 1] || (i === hist.length - 1 && v <= edges[i + 1]))){ hist[i]++; break; } }
      }
      return new Tup([mkNd([hist.length], hist, 'int64'), mkNd([edges.length], edges, 'float64')]);
    });
    N('bincount', (a) => {
      const x = asNd(a[0]); let mx = 0; for(const v of x.data) mx = Math.max(mx, Math.trunc(v));
      const out = new Array(mx + 1).fill(0);
      for(const v of x.data){ const i = Math.trunc(v); if(i >= 0) out[i]++; }
      return mkNd([out.length], out, 'int64');
    });
    N('digitize', (a) => {
      const x = asNd(a[0]); const bins = asNd(a[1]);
      return mkNd([x.size], x.data.map(v => { let i = 0; while(i < bins.size && v >= bins.data[i]) i++; return i; }), 'int64');
    });
    N('interp', (a) => {
      const x = asNd(a[0]), xp = asNd(a[1]), fp = asNd(a[2]);
      const out = x.data.map(v => {
        if(v <= xp.data[0]) return fp.data[0];
        if(v >= xp.data[xp.size - 1]) return fp.data[fp.size - 1];
        for(let i = 0; i < xp.size - 1; i++){
          if(v >= xp.data[i] && v <= xp.data[i + 1]){
            const t = (v - xp.data[i]) / ((xp.data[i + 1] - xp.data[i]) || 1);
            return fp.data[i] + t * (fp.data[i + 1] - fp.data[i]);
          }
        }
        return NaN;
      });
      return mkNd([out.length], out, 'float64');
    });
    // 线代小件
    N('vdot', (a) => { const x = asNd(a[0]), y = asNd(a[1]); let s2 = 0; for(let i = 0; i < Math.min(x.size, y.size); i++) s2 += x.data[i] * y.data[i]; return s2; });
    N('inner', (a) => m.ns.get('vdot').fn(a, {}));
    N('trace', (a) => { const x = asNd(a[0]); const n = Math.min(x.shape[0] || 0, x.shape[1] || 0); let s2 = 0; for(let i = 0; i < n; i++) s2 += x.data[i * (x.shape[1] || 0) + i]; return s2; });
    N('diag', (a) => {
      const x = asNd(a[0]);
      if(x.shape.length === 2){
        const n = Math.min(x.shape[0], x.shape[1]); const out = [];
        for(let i = 0; i < n; i++) out.push(x.data[i * x.shape[1] + i]);
        return mkNd([n], out, x.dtype);
      }
      const n = x.size, out = new Array(n * n).fill(0);
      for(let i = 0; i < n; i++) out[i * n + i] = x.data[i];
      return mkNd([n, n], out, x.dtype);
    });
    N('tril', (a) => { const x = asNd(a[0]); const [r, c] = x.shape; const out = x.data.slice(); for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) if(j > i) out[i * c + j] = 0; return mkNd([r, c], out, x.dtype); });
    N('triu', (a) => { const x = asNd(a[0]); const [r, c] = x.shape; const out = x.data.slice(); for(let i = 0; i < r; i++) for(let j = 0; j < c; j++) if(j < i) out[i * c + j] = 0; return mkNd([r, c], out, x.dtype); });
    N('cross', (a) => { const x = asNd(a[0]), y = asNd(a[1]); return mkNd([3], [x.data[1] * y.data[2] - x.data[2] * y.data[1], x.data[2] * y.data[0] - x.data[0] * y.data[2], x.data[0] * y.data[1] - x.data[1] * y.data[0]], 'float64'); });
    N('convolve', (a) => {
      const x = asNd(a[0]), y = asNd(a[1]);
      const n = x.size + y.size - 1; const out = new Array(n).fill(0);
      for(let i = 0; i < x.size; i++) for(let j = 0; j < y.size; j++) out[i + j] += x.data[i] * y.data[j];
      return mkNd([n], out, 'float64');
    });
    N('correlate', (a) => m.ns.get('convolve').fn([a[0], a[1]], {}));
    // 其它
    N('meshgrid', (a) => { const x = asNd(a[0]), y = asNd(a[1]); const X = [], Y = []; for(let i = 0; i < y.size; i++) for(let j = 0; j < x.size; j++){ X.push(x.data[j]); Y.push(y.data[i]); } return new Tup([mkNd([y.size, x.size], X, x.dtype), mkNd([y.size, x.size], Y, y.dtype)]); });
    N('fromfunction', (a, kw) => {
      const f = a[0]; const sh = shapeArg(a[1]);
      const total = ndSizeOf(sh); const st = ndStridesOf(sh); const out = new Array(total);
      for(let i = 0; i < total; i++){
        let rem = i; const coords = [];
        for(let d = 0; d < sh.length; d++){ coords.push(Math.floor(rem / st[d])); rem %= st[d]; }
        out[i] = ndNum(callValue(f, coords.map(c => c), {}, 0));
      }
      return mkNd(sh, out, 'float64');
    });
    N('vectorize', (a) => {
      const f = a[0];
      const fn = (args, kw) => { const x = asNd(args[0]); return mkNd(x.shape.slice(), x.data.map(v => callValue(f, [v], {}, 0)), 'float64'); };
      const nt = new PyNative('vectorized', fn);
      return nt;
    });
    N('unravel_index', (a) => {
      const idx = Math.trunc(ndNum(a[0])); const sh = shapeArg(a[1]);
      const st = ndStridesOf(sh); const out = [];
      let rem = idx;
      for(let d = 0; d < sh.length; d++){ out.push(Math.floor(rem / st[d])); rem %= st[d]; }
      return new Tup(out);
    });
    N('nan_to_num_', m.ns.get('nan_to_num'));
    // 打印/误差控制占位
    N('seterr', () => ({__pyobj__: true}));
    N('geterr', () => ({__pyobj__: true, divide: 'warn', invalid: 'warn', over: 'warn', under: 'ignore'}));
    N('errstate', (a, kw) => ({__pyobj__: true, __enter__: new PyNative('__enter__', () => null), __exit__: new PyNative('__exit__', () => false)}));
    N('finfo', (a) => ({__pyobj__: true, eps: Number.EPSILON, max: Number.MAX_VALUE, min: Number.MIN_VALUE, bits: 64, dtype: 'float64'}));
    N('iinfo', (a) => ({__pyobj__: true, min: -2147483648, max: 2147483647, bits: 32, dtype: 'int64'}));
    // 文本 IO（走虚拟 FS）
    const fsKey = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '');
    N('savetxt', (a) => {
      const fname = fsKey(pyStr(a[0]));
      const x = asNd(a[1]);
      const fmt = a.length > 2 && a[2] ? pyStr(a[2]) : '%s';
      const delim = a.length > 4 && a[4] ? pyStr(a[4]) : ' ';
      const num = (v) => {
        if(/%[0-9.]*[eEfgG]/.test(fmt)){
          const pr = fmt.match(/\.([0-9]+)/);
          return pr ? Number(v).toFixed(Number(pr[1])) : String(Number(v));
        }
        return String(v);
      };
      const lines = x.shape.length === 2
        ? Array.from({length: x.shape[0]}, (_, i) => x.data.slice(i * x.shape[1], (i + 1) * x.shape[1]).map(num).join(delim))
        : x.data.map(num);
      iv.fs[fname] = lines.join('\n');
      return null;
    });
    N('loadtxt', (a) => {
      const p0 = fsKey(pyStr(a[0]));
      const raw = iv.fs[p0] !== undefined ? String(iv.fs[p0]) : '';
      if(!raw) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + pyStr(a[0]) + "'");
      const delim = a.length > 1 && a[1] ? pyStr(a[1]) : null;
      const rows = raw.split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#'))
        .map(l => (delim ? l.split(delim) : l.trim().split(/[\s,]+/)).map(v => Number(v)));
      const w = rows[0] ? rows[0].length : 0;
      if(w === 1) return mkNd([rows.length], rows.map(r => r[0]), 'float64');
      return mkNd([rows.length, w], [].concat(...rows), 'float64');
    });
    N('genfromtxt', (a, kw) => m.ns.get('loadtxt').fn(a, kw || {}));

    // ══ [v1.21.56] 第三批小件 ══
    N('asanyarray', (a) => asNd(a[0]));
    N('logspace', (a) => {
      const s = ndNum(a[0]), e = ndNum(a[1]);
      const n = a.length > 2 ? Math.trunc(ndNum(a[2])) : 50;
      const out = []; for(let i = 0; i < n; i++) out.push(Math.pow(10, n === 1 ? s : s + (e - s) * i / (n - 1)));
      return mkNd([n], out, 'float64');
    });
    N('extract', (a) => { const c = asNd(a[0]), x = asNd(a[1]); const out = []; for(let i = 0; i < c.size; i++) if(pyTruth(c.data[i])) out.push(x.data[i]); return mkNd([out.length], out, x.dtype); });
    N('compress', (a) => { const c = asNd(a[0]), x = asNd(a[1]); const out = []; for(let i = 0; i < c.size; i++) if(pyTruth(c.data[i])) out.push(x.data[i]); return mkNd([out.length], out, x.dtype); });
    N('diagflat', (a) => { const x = asNd(a[0]); const n = x.size; const out = new Array(n * n).fill(0); for(let i = 0; i < n; i++) out[i * n + i] = x.data[i]; return mkNd([n, n], out, x.dtype); });
    N('polyval', (a) => {
      const co = asNd(a[0]); const x = asNd(a[1]);
      const evalAt = (v) => { let acc = 0; for(const c of co.data) acc = acc * v + c; return acc; };
      return mkNd(x.shape.slice(), x.data.map(evalAt), 'float64');
    });
    N('poly1d', (a) => {
      const co = asNd(a[0]);
      const o = {__pyobj__: true, coef: co};
      o.__call__ = new PyNative('__call__', (aa) => m.ns.get('polyval').fn([co, aa[0]], {}));
      o.__repr__ = new PyNative('__repr__', () => 'poly1d(' + ndRepr(co) + ')');
      return o;
    });
    N('binary_repr', (a) => { const v = Math.trunc(ndNum(a[0])); const w = a.length > 1 ? Math.trunc(ndNum(a[1])) : 0; let s2 = (v >>> 0).toString(2); if(w) s2 = s2.padStart(w, '0'); return s2; });
    N('result_type', () => 'float64');
    N('can_cast', () => true);
    N('ndenumerate', (a) => {
      const x = asNd(a[0]);
      const coordsOf = (i) => { const r = []; let rem = i; for(let d = 0; d < x.shape.length; d++){ r.push(Math.floor(rem / x.strides[d])); rem %= x.strides[d]; } return r; };
      const out = [];
      for(let i = 0; i < x.size; i++) out.push(new Tup([new Tup(coordsOf(i)), x.data[i]]));
      return out;
    });
    N('ndindex', (a) => { const sh = shapeArg(a[0]); const total = ndSizeOf(sh); const st = ndStridesOf(sh); const out = [];
      for(let i = 0; i < total; i++){ let rem = i; const c = []; for(let d = 0; d < sh.length; d++){ c.push(Math.floor(rem / st[d])); rem %= st[d]; } out.push(new Tup(c)); }
      return out; });
    N('apply_along_axis', (a, kw) => {
      const f = a[0], nd0 = asNd(a[1]); const ax = a.length > 2 ? Math.trunc(ndNum(a[2])) : -1;
      if(nd0.shape.length !== 2) throw new PyErr('NotImplementedError', 'apply_along_axis 目前仅支持二维');
      const axis = ax < 0 ? nd0.shape.length + ax : ax;
      const [r, c] = nd0.shape;
      if(axis === 0){ const out = []; for(let j = 0; j < c; j++){ const col = []; for(let i = 0; i < r; i++) col.push(nd0.data[i * c + j]); out.push(ndNum(callValue(f, [mkNd([r], col, nd0.dtype)], {}, 0))); } return mkNd([c], out, 'float64'); }
      const out = []; for(let i = 0; i < r; i++) out.push(ndNum(callValue(f, [mkNd([c], nd0.data.slice(i * c, (i + 1) * c), nd0.dtype)], {}, 0)));
      return mkNd([r], out, 'float64');
    });
    N('putmask', (a) => { const x = asNd(a[0]), msk = asNd(a[1]), v = asNd(a[2]); let k = 0; for(let i = 0; i < x.size; i++) if(pyTruth(msk.data[i])){ x.data[i] = v.data[k % Math.max(v.size, 1)]; k++; } return null; });
    N('ravel_multi_index', (a) => {
      const coords = a[0] && a[0].__tup ? a[0].a : a[0];
      const sh = shapeArg(a[1]); const st = ndStridesOf(sh);
      const axes = Array.isArray(coords) ? coords : [coords];
      const n = asNd(axes[0]).size; const out = [];
      for(let i = 0; i < n; i++){ let off = 0; for(let d = 0; d < sh.length; d++) off += ndNum(asNd(axes[d]).data[i]) * st[d]; out.push(off); }
      return mkNd([out.length], out, 'int64');
    });

    // —— 线代 ——
    N('dot', (a) => {
      const x = asNd(a[0]), y = asNd(a[1]);
      if(x.shape.length === 1 && y.shape.length === 1){
        let s2 = 0; for(let i = 0; i < Math.min(x.size, y.size); i++) s2 += x.data[i] * y.data[i]; return s2;
      }
      if(x.shape.length === 2 && y.shape.length === 2){
        const [r, k] = x.shape, [k2, c] = y.shape;
        if(k !== k2) throw new PyErr('ValueError', 'np.dot 维度不匹配: ' + JSON.stringify(x.shape) + ' × ' + JSON.stringify(y.shape));
        const out = new Array(r * c).fill(0);
        for(let i = 0; i < r; i++) for(let j = 0; j < c; j++){
          let s2 = 0; for(let t = 0; t < k; t++) s2 += x.data[i * k + t] * y.data[t * c + j];
          out[i * c + j] = s2;
        }
        return mkNd([r, c], out, 'float64');
      }
      if(x.shape.length === 2 && y.shape.length === 1){
        const [r, k] = x.shape; const out = new Array(r).fill(0);
        for(let i = 0; i < r; i++){ let s2 = 0; for(let t = 0; t < k; t++) s2 += x.data[i * k + t] * y.data[t]; out[i] = s2; }
        return mkNd([r], out, 'float64');
      }
      if(x.shape.length === 1 && y.shape.length === 2){
        const [r, c] = y.shape, k = x.size; const out = new Array(c).fill(0);
        for(let j = 0; j < c; j++){ let s2 = 0; for(let t = 0; t < r; t++) s2 += x.data[t] * y.data[t * c + j]; out[j] = s2; }
        return mkNd([c], out, 'float64');
      }
      throw new PyErr('ValueError', 'np.dot: 不支持的维度');
    });
    N('matmul', (a) => m.ns.get('dot').fn(a, {}));
    N('outer', (a) => {
      const x = asNd(a[0]), y = asNd(a[1]);
      const out = [];
      for(let i = 0; i < x.size; i++) for(let j = 0; j < y.size; j++) out.push(x.data[i] * y.data[j]);
      return mkNd([x.size, y.size], out, 'float64');
    });
    const linalg = new PyModule('numpy.linalg');
    const LN = (n, f) => linalg.ns.set(n, new PyNative(n, f));
    LN('matrix_power', (a) => {
      let base = asNd(a[0]); let n = Math.trunc(ndNum(a[1]));
      const dot = m.ns.get('dot');
      if(n === 0) return m.ns.get('eye').fn([base.shape[0]], {});
      const neg = n < 0; n = Math.abs(n);
      let result = null;
      while(n > 0){ if(n & 1) result = result ? dot.fn([result, base], {}) : base; base = dot.fn([base, base], {}); n >>= 1; }
      if(neg) result = linalg.ns.get('inv').fn([result], {});
      return result;
    });
    LN('det', (a) => {
      const x = asNd(a[0]); const n = x.shape[0]; const A = x.data.slice();
      let det = 1;
      for(let i = 0; i < n; i++){
        let p = i; for(let r = i + 1; r < n; r++) if(Math.abs(A[r * n + i]) > Math.abs(A[p * n + i])) p = r;
        if(Math.abs(A[p * n + i]) < 1e-15) return 0;
        if(p !== i){ for(let c = 0; c < n; c++){ const t = A[i * n + c]; A[i * n + c] = A[p * n + c]; A[p * n + c] = t; } det = -det; }
        det *= A[i * n + i];
        for(let r = i + 1; r < n; r++){ const f = A[r * n + i] / A[i * n + i]; for(let c = i; c < n; c++) A[r * n + c] -= f * A[i * n + c]; }
      }
      return det;
    });
    LN('inv', (a) => {
      const x = asNd(a[0]); const n = x.shape[0];
      const A = x.data.slice(); const I = new Array(n * n).fill(0);
      for(let i = 0; i < n; i++) I[i * n + i] = 1;
      for(let i = 0; i < n; i++){
        let p = i; for(let r = i + 1; r < n; r++) if(Math.abs(A[r * n + i]) > Math.abs(A[p * n + i])) p = r;
        if(Math.abs(A[p * n + i]) < 1e-15) throw new PyErr('LinAlgError', 'Singular matrix');
        if(p !== i) for(let c = 0; c < n; c++){ let t = A[i * n + c]; A[i * n + c] = A[p * n + c]; A[p * n + c] = t; t = I[i * n + c]; I[i * n + c] = I[p * n + c]; I[p * n + c] = t; }
        const piv = A[i * n + i];
        for(let c = 0; c < n; c++){ A[i * n + c] /= piv; I[i * n + c] /= piv; }
        for(let r = 0; r < n; r++){
          if(r === i) continue;
          const f = A[r * n + i];
          if(!f) continue;
          for(let c = 0; c < n; c++){ A[r * n + c] -= f * A[i * n + c]; I[r * n + c] -= f * I[i * n + c]; }
        }
      }
      return mkNd([n, n], I, 'float64');
    });
    LN('solve', (a) => {
      const A = asNd(a[0]), b = asNd(a[1]);
      const inv = linalg.ns.get('inv').fn([A], {});
      return m.ns.get('dot').fn([inv, b], {});
    });
    LN('norm', (a) => { const x = asNd(a[0]); let s2 = 0; for(const v of x.data) s2 += v * v; return Math.sqrt(s2); });
    m.ns.set('linalg', linalg);

    // —— datetime64 / timedelta64 ——
    const parseMs = (s) => {
      const t = String(s).trim().replace('T', ' ');
      const mo = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
      if(mo) return Date.UTC(+mo[1], +mo[2] - 1, +mo[3], +(mo[4] || 0), +(mo[5] || 0), +(mo[6] || 0));
      const p = Date.parse(t);
      if(Number.isNaN(p)) throw new PyErr('ValueError', '无法解析日期: ' + t);
      return p;
    };
    // [v1.21.70] 统一取毫秒：timedelta64 / datetime64 / 数字(天)。
    // 此前 dt + td 走 ndNum(td 对象) → NaN → mkDt(NaN) → toISOString 抛
    // "Invalid time value"，整批代码被引擎内部错误吞掉。
    const dtdMs = (v) => (v && v.__td64) ? v.ms : ((v && v.__dt64) ? v.ms : Math.round(ndNum(v) * 86400000));
    const mkDt = (ms) => {
      const o = {__pyobj__: true, __dt64: true, ms};
      o.__repr__ = new PyNative('__repr__', () => 'numpy.datetime64(\'' + new Date(ms).toISOString().slice(0, 10) + '\')');
      o.__str__ = new PyNative('__str__', () => new Date(ms).toISOString().slice(0, 10));
      o.__sub__ = new PyNative('__sub__', (a) => {
        const y = a[0];
        if(y && y.__dt64) return mkTd(ms - y.ms);
        return mkDt(ms - dtdMs(y));
      });
      o.__add__ = new PyNative('__add__', (a) => mkDt(ms + dtdMs(a[0])));
      o.__radd__ = new PyNative('__radd__', (a) => mkDt(ms + dtdMs(a[0])));
      o.__lt__ = new PyNative('__lt__', (a) => ms < a[0].ms);
      o.__le__ = new PyNative('__le__', (a) => ms <= a[0].ms);
      o.__gt__ = new PyNative('__gt__', (a) => ms > a[0].ms);
      o.__ge__ = new PyNative('__ge__', (a) => ms >= a[0].ms);
      o.astype = new PyNative('astype', (a) => ms);
      return o;
    };
    const mkTd = (ms) => {
      const o = {__pyobj__: true, __td64: true, ms};
      const days = ms / 86400000;
      o.days = Math.trunc(days);
      o.__repr__ = new PyNative('__repr__', () => 'numpy.timedelta64(' + Math.trunc(days) + ',\'D\')');
      o.astype = new PyNative('astype', () => Math.trunc(days));
      o.__sub__ = new PyNative('__sub__', (a) => mkTd(ms - dtdMs(a[0])));
      // td + dt = dt（CPython 语义），此前一律返回 timedelta
      o.__add__ = new PyNative('__add__', (a) => (a[0] && a[0].__dt64) ? mkDt(ms + a[0].ms) : mkTd(ms + dtdMs(a[0])));
      o.__radd__ = new PyNative('__radd__', (a) => (a[0] && a[0].__dt64) ? mkDt(ms + a[0].ms) : mkTd(ms + dtdMs(a[0])));
      o.__mul__ = new PyNative('__mul__', (a) => mkTd(ms * ndNum(a[0])));
      o.__rmul__ = new PyNative('__mul__', (a) => mkTd(ms * ndNum(a[0])));
      o.__truediv__ = new PyNative('__truediv__', (a) => mkTd(ms / ndNum(a[0])));
      o.__neg__ = new PyNative('__neg__', () => mkTd(-ms));
      o.total_seconds = new PyNative('total_seconds', () => ms / 1000);
      o.__eq__ = new PyNative('__eq__', (a) => ms === (a[0] && a[0].ms));
      o.__lt__ = new PyNative('__lt__', (a) => ms < (a[0] && a[0].ms));
      return o;
    };
    N('datetime64', (a) => {
      const v = a[0];
      if(typeof v === 'number') return mkDt(v * 86400000);
      if(v && v.__dt64) return v;
      if(v && v.__pyobj__ && v.ms !== undefined) return mkDt(v.ms);
      return mkDt(parseMs(pyStr(v)));
    });
    N('timedelta64', (a) => mkTd(Math.round(ndNum(a[0]) * 86400000)));

    // —— 常量 / dtype 别名 ——
    N('nan', () => NaN);
    N('inf', () => Infinity);
    N('e', () => Math.E);
    m.ns.set('pi', Math.PI);
    m.ns.set('newaxis', null);
    m.ns.set('nan', NaN);
    m.ns.set('inf', Infinity);
    m.ns.set('e', Math.E);
    for(const d of ['float64', 'float32', 'float16', 'int64', 'int32', 'int16', 'int8', 'uint8', 'uint16', 'uint32', 'bool_', 'bool', 'int_', 'float_'])
      m.ns.set(d, d.replace(/_$/, ''));
    m.ns.set('ndarray', new PyNative('ndarray', (a) => fillNd(shapeArg(a[0]), 0, 'float64')));

    // —— 随机（LCG，保证 seed 可复现）——
    const rnd = new PyModule('numpy.random');
    let seedState = 20240101;
    const nxt = () => { seedState = (seedState * 1103515245 + 12345) % 2147483648; return seedState / 2147483648; };
    const RN = (n, f) => rnd.ns.set(n, new PyNative(n, f));
    RN('seed', (a) => { seedState = Math.trunc(ndNum(a[0])) || 1; return null; });
    RN('random', (a) => { const n = a.length ? Math.trunc(ndNum(a[0])) : 1; return n === 1 ? nxt() : mkNd([n], Array.from({length: n}, nxt), 'float64'); });
    RN('rand', (a) => { const sh = a.length ? shapeArg(a.length === 1 ? a[0] : new Tup(a.map(v => Math.trunc(ndNum(v))))) : [1]; return fillNd(sh, () => nxt(), 'float64'); });
    RN('randn', (a) => {
      const gauss = () => { let u = 0, v = 0; while(!u) u = nxt(); while(!v) v = nxt(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
      const sh = a.length ? shapeArg(a.length === 1 ? a[0] : new Tup(a.map(v => Math.trunc(ndNum(v))))) : [1];
      return fillNd(sh, () => gauss(), 'float64');
    });
    RN('randint', (a) => {
      const lo = a.length >= 2 ? Math.trunc(ndNum(a[0])) : 0;
      const hi = a.length >= 2 ? Math.trunc(ndNum(a[1])) : Math.trunc(ndNum(a[0]));
      const n = a.length >= 3 ? Math.trunc(ndNum(a[2])) : 1;
      const one = () => lo + Math.floor(nxt() * (hi - lo));
      return n === 1 ? one() : mkNd([n], Array.from({length: n}, one), 'int64');
    });
    RN('normal', (a) => {
      const mu = a.length ? ndNum(a[0]) : 0, sd = a.length > 1 ? ndNum(a[1]) : 1;
      const gauss = () => { let u = 0, v = 0; while(!u) u = nxt(); while(!v) v = nxt(); return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
      const n = a.length > 2 ? Math.trunc(ndNum(a[2])) : 1;
      return n === 1 ? gauss() : mkNd([n], Array.from({length: n}, gauss), 'float64');
    });
    RN('choice', (a) => {
      const src = asNd(a[0]); const n = a.length > 1 ? Math.trunc(ndNum(a[1])) : 1;
      const one = () => src.data[Math.floor(nxt() * src.size)];
      return n === 1 ? one() : mkNd([n], Array.from({length: n}, one), src.dtype);
    });
    RN('shuffle', (a) => {
      const x = asNd(a[0]);
      for(let i = x.size - 1; i > 0; i--){ const j = Math.floor(nxt() * (i + 1)); const t = x.data[i]; x.data[i] = x.data[j]; x.data[j] = t; }
      return null;
    });
    RN('permutation', (a) => {
      const x = asNd(a[0]);
      const d = x.data.slice();
      for(let i = d.length - 1; i > 0; i--){ const j = Math.floor(nxt() * (i + 1)); const t = d[i]; d[i] = d[j]; d[j] = t; }
      return mkNd(x.shape.slice(), d, x.dtype);
    });
    m.ns.set('random', rnd);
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
    // [v1.21.57] functools 补件
    N('partialmethod', (a) => a[0]);
    N('cache', (a) => { const memo = new Map(); const fn = a[0];
      const w = new PyNative(fn && fn.name ? fn.name : 'cache', (aa, kw) => {
        const k2 = aa.map(x => pyStr(x)).join('\u0001') + (kw && Object.keys(kw).length ? '?' + JSON.stringify(kw) : '');
        if(memo.has(k2)) return memo.get(k2);
        const r = callValue(fn, aa, kw || {}, 0); memo.set(k2, r); return r; });
      w.cache_clear = new PyNative('cache_clear', () => { memo.clear(); return null; });
      return w; });
    // [v1.21.44] 上游同步：wraps（装饰器元信息保留）/cached_property/total_ordering
    N('wraps', (a) => {
      const orig = a[0];
      return new PyNative('wraps', (b) => {
        const fn = b[0];
        if(fn && orig && orig.name){
          try { fn.name = orig.name; } catch(e){ /* 不可写跳过 */ }
          if(fn.attrs) fn.attrs.set('__wrapped__', orig);
          else fn.attrs = new Map([['__wrapped__', orig]]);
        }
        return fn;
      });
    });
    N('cached_property', (a) => {
      const fn = a[0];
      const fname = fn && fn.name || 'prop';
      return new PyNative('cached_property', (aa) => {
        const inst = aa[0];
        if(inst && inst.attrs && inst.attrs.has(fname)) return inst.attrs.get(fname);
        const v = callValue(fn, aa, {}, 0);
        if(inst && inst.attrs) inst.attrs.set(fname, v);
        return v;
      });
    });
    N('total_ordering', (a) => a[0]);
    // [v1.21.45] 上游同步：functools.singledispatch
    N('singledispatch', (a) => {
      const fn = a[0];
      const reg = new Map();
      const disp = new PyNative(fn && fn.name || 'dispatch', (aa, kw) => {
        const x = aa[0];
        const tn2 = typeName(x);
        const f = reg.get(tn2) || reg.get('object');
        if(f) return callValue(f, aa, kw || {}, 0);
        return callValue(fn, aa, kw || {}, 0);
      });
      disp.attrs = new Map();
      disp.attrs.set('register', new PyNative('register', (b) => {
        if(b.length === 1 && b[0] && b[0].__pyclass){ const cn = b[0].name; return new PyNative('reg', (c) => { reg.set(cn, c[0]); return c[0]; }); }
        const cls = b[0];
        return new PyNative('reg', (c) => { const f2 = c[0]; reg.set(cls && cls.name || 'object', f2); return f2; });
      }));
      return disp;
    });
    return m;
  },
  fcntl(iv){
    // [v1.21.55] 新增 fcntl：虚拟 FS 无并发，锁一律 no-op 成功
    const m = new PyModule('fcntl');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('LOCK_EX', 2); m.ns.set('LOCK_SH', 1);
    m.ns.set('LOCK_NB', 4); m.ns.set('LOCK_UN', 8);
    N('flock', () => null);
    N('lockf', () => null);
    N('fcntl', () => 0);
    N('ioctl', () => 0);
    return m;
  },
  os(iv){
    const m = new PyModule('os');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('sep', '/');
    m.ns.set('linesep', '\n');
    N('getcwd', () => '/');
    // [v1.21.43] 工作区路径归一：fs 键是相对路径（'a/b.py'），而用户代码
    // 惯用 os.listdir('.') / open('./x') / '/x'——旧版 prefix='/' 或 './'
    // 与相对键永不匹配 → listdir 恒 []（用户实拍「文件系统完全隔离」）。
    // normWs：去 './' 前导、'/' 前导（沙箱根=工作区根）、尾 '/'。
    const normWs = (p) => {
      let t = String(p == null ? '' : p).replace(/\\/g, '/');
      while(t.startsWith('./')) t = t.slice(2);
      while(t.startsWith('/')) t = t.slice(1);
      while(t.endsWith('/')) t = t.slice(0, -1);
      return t === '.' ? '' : t;
    };
    const wsHas = (p) => iv.fs.hasOwnProperty(normWs(p));
    // [v1.21.96] 真删：fs 里删键 + 从待落盘里摘掉 + 记进删除清单（宿主据此
    // 静默文件库那条记录，否则下一轮预载又回来）
    const markDel = (b) => {
      if(!iv.fsDeleted) iv.fsDeleted = [];
      if(iv.fsDeleted.indexOf(b) < 0) iv.fsDeleted.push(b);
      if(iv.fsTouched && iv.fsTouched.hasOwnProperty(b)) delete iv.fsTouched[b];
      if(iv.fsmt && iv.fsmt.hasOwnProperty(b)) delete iv.fsmt[b];
    };
    const wsIsDir = (p) => {
      const b = normWs(p);
      if(b === '') return true;   // 根恒存在
      const pre = b + '/';
      for(const k of Object.keys(iv.fs)) if(k.startsWith(pre)) return true;
      return false;
    };
    // [v1.21.55] 文件 mtime：内容哈希变化即刷新（虚拟 FS 无真实 inode）
    const mtOf = (b) => {
      if(!iv.fsmt) iv.fsmt = {};
      const cur = String(iv.fs[b] == null ? '' : iv.fs[b]);
      let h = 0;
      for(let i = 0; i < cur.length; i++) h = (h * 131 + cur.charCodeAt(i)) % 1000000007;
      const prev = iv.fsmt[b];
      if(!prev || prev[0] !== h){
        const now = Math.floor(Date.now() / 1000);
        iv.fsmt[b] = [h, prev ? Math.max(now, prev[1] + 1) : now];
      }
      return iv.fsmt[b][1];
    };
    const mkStat = (p) => {
      const b = normWs(p);
      const isFile = wsHas(b), isDir = wsIsDir(b);
      if(!isFile && !isDir) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + pyStr(p) + "'");
      const size = isFile ? String(iv.fs[b] == null ? '' : iv.fs[b]).length : 0;
      const mt = isFile ? mtOf(b) : 1700000000;
      return {__pyobj__: true, st_mode: isFile ? 33188 : 16877, st_size: size,
              st_mtime: mt, st_atime: mt, st_ctime: mt, st_uid: 0, st_gid: 0, st_ino: 0, st_nlink: 1};
    };
    N('stat', (a) => mkStat(a[0]));
    N('lstat', (a) => mkStat(a[0]));
    N('getpid', () => 1);
    N('getppid', () => 0);
    N('cpu_count', () => 1);
    N('fsync', () => null);
    N('fdatasync', () => null);
    N('replace', (a) => {
      const from = normWs(pyStr(a[0])), to = normWs(pyStr(a[1]));
      // [v1.21.66] 视图兜底：文件只在 fsTouched（待落盘）里也认，先并回 fs 再搬。
      // 这是「同一次执行内刚写的文件 replace 报 FileNotFoundError」的最后一道保险。
      if(!wsHas(from) && iv.fsTouched && iv.fsTouched.hasOwnProperty(from)) iv.fs[from] = iv.fsTouched[from];
      if(!wsHas(from)) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + pyStr(a[0]) + "'");
      if(from === to) return null;
      iv.fs[to] = iv.fs[from]; delete iv.fs[from];
      if(iv.fsTouched){ if(iv.fsTouched.hasOwnProperty(from)) delete iv.fsTouched[from]; iv.fsTouched[to] = iv.fs[to]; }
      // [v1.21.96] 源路径要按删除上报，否则文件库里旧名的记录会一直留着
      // （git_pull/原子写 .tmp→正式名 后，文件页出现「x.tmp」幽灵条目）
      markDel(from);
      return null;
    });
    N('rename', (a) => m.ns.get('replace').fn(a, {}));
    // [v1.21.96] 旧实现恒返回 None（目录根本不会消失）。改为删整棵子树；
    // 不存在抛 FileNotFoundError、对文件抛 NotADirectoryError（同 CPython）。
    N('rmdir', (a) => {
      const raw = pyStr(a[0]);
      const b = normWs(raw);
      if(b === '') throw new PyErr('OSError', '不允许删除工作区根目录');
      if(!wsHas(b) && !wsIsDir(b))
        throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + raw + "'");
      if(wsHas(b) && !wsIsDir(b))
        throw new PyErr('NotADirectoryError', "[Errno 20] Not a directory: '" + raw + "'");
      const pre = b + '/';
      const hits = [];
      for(const k of Object.keys(iv.fs)) if(k === b || k.indexOf(pre) === 0) hits.push(k);
      if(!hits.length) throw new PyErr('OSError', "[Errno 39] Directory not empty: '" + raw + "'");
      for(const k of hits){ delete iv.fs[k]; markDel(k); }
      return null;
    });
    N('walk', (a) => {
      // [v1.21.55] os.walk：自顶向下生成 (root, dirs, files)
      const root = normWs(a.length ? pyStr(a[0]) : '');
      const out = [];
      const visit = (base) => {
        const prefix = base ? base + '/' : '';
        const dirs = new Set(), files = [];
        for(const p of Object.keys(iv.fs)){
          if(!p.startsWith(prefix)) continue;
          const rest = p.slice(prefix.length);
          if(!rest) continue;
          const si = rest.indexOf('/');
          if(si < 0) files.push(rest); else dirs.add(rest.slice(0, si));
        }
        const dn = [...dirs].sort();
        out.push(new Tup([base ? '/' + base : '.', dn, files.sort()]));
        for(const d of dn) visit(prefix + d);
      };
      visit(root);
      return out;
    });
    N('listdir', (a) => {
      const arg = a.length ? pyStr(a[0]) : '.';
      // [v1.21.55] 对文件调 listdir 必须抛 NotADirectoryError（旧版静默返回 []，
      // 导致文件/目录判定完全失效，遍历统计为 0）
      if(wsHas(arg) && !wsIsDir(arg))
        throw new PyErr('NotADirectoryError', "[Errno 20] Not a directory: '" + arg + "'");
      if(!wsHas(arg) && !wsIsDir(arg))
        throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + arg + "'");
      const base = normWs(a.length ? pyStr(a[0]) : '.');
      const prefix = base ? base + '/' : '';
      const names = new Set();
      for(const p of Object.keys(iv.fs)){
        if(p.startsWith(prefix)){
          const rest = p.slice(prefix.length);
          if(!rest) continue;
          const si = rest.indexOf('/');
          names.add(si < 0 ? rest : rest.slice(0, si));   // 子目录也列出
        }
      }
      return [...names].sort();
    });
    // [v1.21.96] 旧实现 `delete iv.fs[...]; return null` 三个毛病一起修：
    // ① 删纯 touched（本次执行刚写、还没落盘）的文件只删了 fs 视图，touched
    //    里还在 → 收尾同步把它写回，等于没删；② 文件不存在也静默成功（Python
    //    应抛 FileNotFoundError）；③ 不记删除清单，文件库那条永远留下。
    N('remove', (a) => {
      const raw = pyStr(a[0]);
      const b = normWs(raw);
      if(b === '') throw new PyErr('IsADirectoryError', "[Errno 21] Is a directory: '" + raw + "'");
      const inFs = iv.fs.hasOwnProperty(b);
      const inTouched = !!(iv.fsTouched && iv.fsTouched.hasOwnProperty(b));
      if(inFs && wsIsDir(b))
        throw new PyErr('IsADirectoryError', "[Errno 21] Is a directory: '" + raw + "'");
      if(!inFs && !inTouched){
        if(wsIsDir(b)) throw new PyErr('IsADirectoryError', "[Errno 21] Is a directory: '" + raw + "'");
        throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + raw + "'");
      }
      delete iv.fs[b];
      markDel(b);
      return null;
    });
    N('getenv', (a) => null);
    N('system', (a) => { throw new PyErr('OSError', '自研引擎不支持 os.system'); });
    N('makedirs', (a) => null);   // 虚拟 FS 目录隐式存在
    N('mkdir', (a) => null);
    const path = new PyModule('path');
    const NP = (n, f) => path.ns.set(n, new PyNative(n, f));
    NP('join', (a) => a.map(pyStr).join('/').replace(/\/+/g, '/'));
    NP('exists', (a) => { const p = pyStr(a[0]); return wsHas(p) || wsIsDir(p); });
    NP('basename', (a) => pyStr(a[0]).split('/').pop());
    NP('dirname', (a) => { const s = pyStr(a[0]); const i = s.lastIndexOf('/'); return i <= 0 ? '/' : s.slice(0, i); });
    NP('isfile', (a) => wsHas(pyStr(a[0])));
    NP('isdir', (a) => wsIsDir(pyStr(a[0])));
    NP('abspath', (a) => '/' + normWs(pyStr(a[0])));
    // [v1.21.55] 缺失的 os.path 函数
    NP('getmtime', (a) => { const b = normWs(pyStr(a[0])); if(!wsHas(b)) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + pyStr(a[0]) + "'"); return mtOf(b); });
    NP('getsize', (a) => { const b = normWs(pyStr(a[0])); if(!wsHas(b)) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + pyStr(a[0]) + "'"); return String(iv.fs[b] == null ? '' : iv.fs[b]).length; });
    NP('getctime', (a) => path.ns.get('getmtime').fn(a, {}));
    NP('isabs', (a) => pyStr(a[0]).startsWith('/'));
    NP('expanduser', (a) => pyStr(a[0]).replace(/^~/, '/home/user'));
    NP('realpath', (a) => '/' + normWs(pyStr(a[0])));
    NP('samefile', (a) => normWs(pyStr(a[0])) === normWs(pyStr(a[1])));
    NP('normpath', (a) => normWs(pyStr(a[0])) || '.');
    NP('splitext', (a) => {
      const s = pyStr(a[0]);
      const i = s.lastIndexOf('.');
      if(i <= s.lastIndexOf('/')) return new Tup([s, '']);
      return new Tup([s.slice(0, i), s.slice(i)]);
    });
    m.ns.set('path', path);
    // [v1.21.57] os 补件
    const envD = new PyDict();
    for(const k2 of Object.keys(iv.env || {})) envD.m.set(hashKey(k2), [k2, String(iv.env[k2])]);
    m.ns.set('environ', envD);
    m.ns.set('name', 'posix');
    m.ns.set('curdir', '.');
    m.ns.set('pardir', '..');
    N('urandom', (a) => { const n2 = Math.trunc(pyToNum(a[0])); const out = []; for(let i = 0; i < n2; i++) out.push(Math.floor(Math.random() * 256)); return out; });
    N('chdir', () => null);
    N('getlogin', () => 'user');
    N('uname', () => ({__pyobj__: true, sysname: 'Linux', nodename: 'samjs', release: '6.8.0', version: '#1', machine: 'x86_64'}));
    N('scandir', (a) => {
      const base = normWs(a.length ? pyStr(a[0]) : '');
      const prefix = base ? base + '/' : '';
      const seen = new Set(), out = [];
      for(const p of Object.keys(iv.fs)){
        if(!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        if(!rest) continue;
        const si = rest.indexOf('/');
        const nm = si < 0 ? rest : rest.slice(0, si);
        if(seen.has(nm)) continue;
        seen.add(nm);
        const isDir = si >= 0;
        out.push({__pyobj__: true, name: nm, path: (base ? '/' + base : '') + '/' + nm,
                  is_file: new PyNative('is_file', () => !isDir), is_dir: new PyNative('is_dir', () => isDir),
                  stat: new PyNative('stat', () => mkStat(nm)), __enter__: new PyNative('__enter__', () => null), __exit__: new PyNative('__exit__', () => false)});
      }
      return out;
    });
    N('popen', () => { throw new PyErr('OSError', '自研引擎不支持 os.popen'); });
    return m;
  },
  sys(iv){
    const m = new PyModule('sys');
    const argv = new Tup(iv.argv.map(x => x));
    m.ns.set('argv', argv);
    // [v1.21.57] sys 调试/元信息面（settrace 等此前全缺，一行 sys.settrace(None) 就炸）
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('settrace', () => null);
    N('gettrace', () => null);
    N('setprofile', () => null);
    N('getprofile', () => null);
    N('_getframe', () => ({__pyobj__: true,
      f_code: {__pyobj__: true, co_name: '<module>', co_filename: '<string>', co_firstlineno: 1},
      f_lineno: 1, f_back: null, f_globals: null, f_locals: null}));
    N('getsizeof', (a) => { const v = a[0]; if(typeof v === 'string') return 49 + 2 * v.length;
      if(Array.isArray(v)) return 56 + 8 * v.length; if(typeof v === 'number') return 28; return 48; });
    N('intern', (a) => a[0]);
    N('getrecursionlimit', () => 1000);
    N('setrecursionlimit', () => null);
    N('getdefaultencoding', () => 'utf-8');
    N('getfilesystemencoding', () => 'utf-8');
    N('displayhook', () => null);
    N('excepthook', () => null);
    N('is_finalizing', () => false);
    N('getwindowsversion', () => new Tup([10, 0, 0]));
    N('getrefcount', () => 2);
    m.ns.set('byteorder', 'little');
    m.ns.set('float_info', {__pyobj__: true, epsilon: Number.EPSILON, max: Number.MAX_VALUE, min: Number.MIN_VALUE, dig: 15, mant_dig: 53, max_exp: 1024, min_exp: -1021});
    m.ns.set('int_info', {__pyobj__: true, bits_per_digit: 30, sizeof_digit: 4, default_max_str_digits: 4300});
    m.ns.set('hash_info', {__pyobj__: true, width: 64, modulus: 2305843009213693951, inf: 314159, nan: 0});
    m.ns.set('stdout', {__pystdout: true});
    m.ns.set('stderr', {__pystderr: true});
    m.ns.set('stdin', {__pystdin: true});
    m.ns.set('version', '3.12.0 (SamJS 自研引擎, 手写词法/语法/解释器)');
    m.ns.set('version_info', new Tup([3, 12, 0, 'final', 0]));
    m.ns.set('maxsize', 2147483647);
    m.ns.set('platform', 'samjs');
    // [v1.21.71] 参数归一：数字→退出码；None/无参→0；其它（字符串等）
    // →消息原样 + 退出码 1（CPython 语义）。此前 pyToNum('boom') 抛
    // TypeError，sys.exit('msg') 直接崩成 TypeError 而非 SystemExit
    m.ns.set('exit', new PyNative('exit', (a) => {
      const e = globalThis.__pyMkSystemExit([a[0]]);
      throw e;
    }));
    // [v1.21.61] 真 sys.path（与解释器共享，append 后立即影响 import）
    m.ns.set('path', iv.sysPath || (iv.sysPath = ['', 'plugins', 'site-packages']));
    // [v1.21.60] 真 sys.modules（共享解释器实表）：用户 sys.modules['x']=m 生效
    m.ns.set('modules', iv.sysMods || (iv.sysMods = new PyDict()));
    return m;
  },
  statistics(iv){
    const m = new PyModule('statistics');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const nums = (a) => collectIter(iv, a[0], 0).map(pyToNum);
    N('mean', (a) => { const xs = nums(a); if(!xs.length) throw new PyErr('StatisticsError', 'mean requires at least one data point'); return xs.reduce((x, y) => x + y, 0) / xs.length; });
    N('median', (a) => { const xs = nums(a).sort((x, y) => x - y); if(!xs.length) throw new PyErr('StatisticsError', 'no median for empty data'); const mid = Math.floor(xs.length / 2); return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2; });
    // [v1.21.57] statistics 补件
    N('median_low', (a) => { const xs = nums(a).sort((x, y) => x - y); if(!xs.length) throw new PyErr('StatisticsError', 'no median for empty data'); return xs[Math.floor((xs.length - 1) / 2)]; });
    N('median_high', (a) => { const xs = nums(a).sort((x, y) => x - y); if(!xs.length) throw new PyErr('StatisticsError', 'no median for empty data'); return xs[Math.ceil((xs.length - 1) / 2)]; });
    N('fmean', (a) => { const xs = nums(a); if(!xs.length) throw new PyErr('StatisticsError', 'fmean requires at least one data point'); return xs.reduce((x, y) => x + y, 0) / xs.length; });
    N('geometric_mean', (a) => { const xs = nums(a); if(!xs.length) throw new PyErr('StatisticsError', 'empty'); let p2 = 1; for(const v of xs) p2 *= v; return Math.pow(p2, 1 / xs.length); });
    N('median_grouped', (a) => { const xs = nums(a).sort((x, y) => x - y); const mid = Math.floor(xs.length / 2); return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2; });
    N('mode', (a) => { const xs = collectIter(iv, a[0], 0); const c = new Map(); for(const v of xs){ const k2 = pyStr(v); c.set(k2, (c.get(k2) || 0) + 1); } let best = null, bc = 0; for(const [k2, v] of c) if(v > bc){ bc = v; best = k2; } return best; });
    N('mode', (a) => { const xs = nums(a); const cnt = new Map(); for(const x of xs) cnt.set(x, (cnt.get(x) || 0) + 1); let best = xs[0], bc = 0; for(const [k2, c] of cnt) if(c > bc){ bc = c; best = k2; } return best; });
    N('stdev', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1)); });
    N('pstdev', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / xs.length); });
    N('variance', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1); });
    N('pvariance', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return xs.reduce((s, x) => s + (x - mu) ** 2, 0) / xs.length; });
    // [v1.21.45] 上游同步：statistics 新函数
    N('multimode', (a) => { const xs = nums(a); const cnt = new Map(); for(const x of xs) cnt.set(x, (cnt.get(x) || 0) + 1); const mx = Math.max(...cnt.values()); return [...cnt.entries()].filter(([, c]) => c === mx).map(([k2]) => k2); });
    N('geometric_mean', (a) => { const xs = nums(a); return Math.exp(xs.reduce((s, x) => s + Math.log(x > 0 ? x : 1), 0) / (xs.length || 1)); });
    N('harmonic_mean', (a) => { const xs = nums(a); return xs.length ? xs.length / xs.reduce((s, x) => s + (x === 0 ? Infinity : 1 / x), 0) : 0; });
    N('quantiles', (a) => { const xs = nums(a).sort((x, y) => x - y); const n = a.length > 1 ? Math.trunc(pyToNum(a[1])) : 4; const out = []; for(let i = 1; i < n; i++){ const pos = (xs.length - 1) * i / n; const lo = Math.floor(pos); out.push(xs[lo] + (xs[Math.min(lo + 1, xs.length - 1)] - xs[lo]) * (pos - lo)); } return out; });
    return m;
  },
  // [v1.21.44] base64（AI 数据处理高频；bytes↔str 全 UTF-8 语义）
  base64(iv){
    const m = new PyModule('base64');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // [v1.21.57] encodebytes/decodebytes（PEM 常用）
    const encB = (v) => { const s2 = pyStr(v); const b = (typeof Buffer !== 'undefined') ? Buffer.from(s2, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(s2)));
      return b.replace(/(.{76})/g, '$1\n') + '\n'; };
    const decB = (v) => { const s2 = pyStr(v).replace(/\s+/g, '');
      return (typeof Buffer !== 'undefined') ? Buffer.from(s2, 'base64').toString('utf8') : decodeURIComponent(escape(atob(s2))); };
    N('encodebytes', (a) => encB(a[0]));
    N('decodebytes', (a) => decB(a[0]));
    const B64CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const toB = (v) => {
      if(v && v.__pybytes) return v.b.slice();
      return strToBytes(pyStr(v));
    };
    const enc = (bytes, urlsafe) => {
      const chars = urlsafe ? B64CHARS.slice(0, 62) + '-_' : B64CHARS;
      let out = '';
      for(let i = 0; i < bytes.length; i += 3){
        const b0 = bytes[i], b1 = bytes[i+1], b2 = bytes[i+2];
        out += chars[b0 >> 2];
        out += chars[((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4)];
        out += b1 === undefined ? '=' : chars[((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6)];
        out += b2 === undefined ? '=' : chars[b2 & 63];
      }
      return out;
    };
    const dec = (s, urlsafe) => {
      s = String(s).replace(/\s+/g, '');
      if(urlsafe) s = s.replace(/-/g, '+').replace(/_/g, '/');
      const clean = s.replace(/=+$/, '');
      if(/[^A-Za-z0-9+/]/.test(clean)) throw new PyErr('ValueError', 'Invalid base64-encoded string');
      const out = [];
      let buf = 0, bits = 0;
      for(const ch of clean){
        buf = (buf << 6) | B64CHARS.indexOf(ch);
        bits += 6;
        if(bits >= 8){ bits -= 8; out.push((buf >> bits) & 255); }
      }
      return out;
    };
    N('b64encode', (a) => new PyBytes(strToBytes(enc(toB(a[0]), false))));
    N('b64decode', (a) => new PyBytes(dec(pyStr(a[0] && a[0].__pybytes ? pyBytesToStr(a[0]) : a[0]), false)));
    N('urlsafe_b64encode', (a) => new PyBytes(strToBytes(enc(toB(a[0]), true))));
    N('urlsafe_b64decode', (a) => new PyBytes(dec(pyStr(a[0] && a[0].__pybytes ? pyBytesToStr(a[0]) : a[0]), true)));
    N('b32encode', () => { throw new PyErr('NotImplementedError', 'b32encode 暂不支持（可用 b64encode）'); });
    N('b16encode', (a) => new PyBytes(strToBytes(toB(a[0]).map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase())));
    N('b16decode', (a) => {
      const s = pyStr(a[0]).replace(/\s+/g, '');
      if(s.length % 2 || /[^0-9a-fA-F]/.test(s)) throw new PyErr('ValueError', 'Invalid base16 string');
      const out = [];
      for(let i = 0; i < s.length; i += 2) out.push(parseInt(s.substr(i, 2), 16));
      return new PyBytes(out);
    });
    return m;
  },
  // [v1.21.44] operator（sorted key=itemgetter / accumulate func 高频）
  operator(iv){
    const m = new PyModule('operator');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const num2 = (a) => [pyToNum(a[0]), pyToNum(a[1])];
    N('add', (a) => { const [x, y] = num2(a); return x + y; });
    N('sub', (a) => { const [x, y] = num2(a); return x - y; });
    N('mul', (a) => { const [x, y] = num2(a); return x * y; });
    N('truediv', (a) => { const [x, y] = num2(a); if(y === 0) throw new PyErr('ZeroDivisionError', 'division by zero'); return x / y; });
    N('floordiv', (a) => { const [x, y] = num2(a); if(y === 0) throw new PyErr('ZeroDivisionError', 'integer division or modulo by zero'); return Math.floor(x / y); });
    N('mod', (a) => { const [x, y] = num2(a); return ((x % y) + y) % y; });
    N('pow', (a) => { const [x, y] = num2(a); return Math.pow(x, y); });
    N('neg', (a) => -pyToNum(a[0]));
    N('abs', (a) => Math.abs(pyToNum(a[0])));
    N('and_', (a) => Math.trunc(pyToNum(a[0])) & Math.trunc(pyToNum(a[1])));
    N('or_', (a) => Math.trunc(pyToNum(a[0])) | Math.trunc(pyToNum(a[1])));
    N('xor', (a) => Math.trunc(pyToNum(a[0])) ^ Math.trunc(pyToNum(a[1])));
    N('lshift', (a) => Math.trunc(pyToNum(a[0])) << Math.trunc(pyToNum(a[1])));
    N('rshift', (a) => Math.trunc(pyToNum(a[0])) >> Math.trunc(pyToNum(a[1])));
    N('eq', (a) => pyEq(a[0], a[1]));
    N('ne', (a) => !pyEq(a[0], a[1]));
    N('lt', (a) => pyTruth(iv.cmpOne('<', a[0], a[1], 0)));
    N('le', (a) => pyTruth(iv.cmpOne('<=', a[0], a[1], 0)));
    N('gt', (a) => pyTruth(iv.cmpOne('>', a[0], a[1], 0)));
    N('ge', (a) => pyTruth(iv.cmpOne('>=', a[0], a[1], 0)));
    N('not_', (a) => !pyTruth(a[0]));
    N('truth', (a) => pyTruth(a[0]));
    N('getitem', (a) => pyGetIndex(a[0], a[1], 0));
    N('setitem', (a) => { pySetIndex(a[0], a[1], a[2], 0); return null; });
    N('itemgetter', (a) => {
      const keys = a.slice();
      return new PyNative('itemgetter', (aa) => {
        if(keys.length === 1) return pyGetIndex(aa[0], keys[0], 0);
        return new Tup(keys.map(k => pyGetIndex(aa[0], k, 0)));
      });
    });
    N('attrgetter', (a) => {
      const names = a.map(x => pyStr(x));
      return new PyNative('attrgetter', (aa) => {
        if(names.length === 1) return getAttr(aa[0], names[0], iv);
        return new Tup(names.map(n => getAttr(aa[0], n, iv)));
      });
    });
    N('methodcaller', (a) => {
      const nm = pyStr(a[0]), pre = a.slice(1);
      return new PyNative('methodcaller', (aa) => callValue(getAttr(aa[0], nm, iv), pre.concat(aa.slice(1)), {}, 0));
    });
    N('concat', (a) => iv.binop('+', a[0], a[1], 0));
    N('contains', (a) => {
      const items = collectIter(iv, a[0], 0);
      return items.some(x => pyEq(x, a[1]));
    });
    N('index', (a) => Math.trunc(pyToNum(a[0])));
    // [v1.21.45] 上游同步：operator 新函数
    N('matmul', (a) => { throw new PyErr('TypeError', 'matmul 不支持'); });
    N('pos', (a) => +pyToNum(a[0]));
    N('invert', (a) => ~Math.trunc(pyToNum(a[0])));
    N('index_', (a) => Math.trunc(pyToNum(a[0])));
    N('is_', (a) => a[0] === a[1]);
    N('is_not', (a) => a[0] !== a[1]);
    N('countOf', (a) => { const x = a[0], y = a[1]; if(typeof x === 'string') return x.split(pyStr(y)).length - 1; const items = collectIter(iv, x, 0); return items.filter(e => pyEq(e, y)).length; });
    N('indexOf', (a) => { const x = a[0], y = a[1]; if(typeof x === 'string'){ const i = x.indexOf(pyStr(y)); if(i < 0) throw new PyErr('ValueError', 'substring not found'); return i; } const items = collectIter(iv, x, 0); const i = items.findIndex(e => pyEq(e, y)); if(i < 0) throw new PyErr('ValueError', 'sequence.index(x): x not in sequence'); return i; });
    N('length_hint', (a) => { const v = a[0]; if(Array.isArray(v)) return v.length; if(v && v.__pydict) return v.m.size; if(typeof v === 'string') return v.length; if(v && v.__tup) return v.a.length; try { return pyToNum(callValue(getAttr(v, '__len__', iv), [], {}, 0)); } catch(e){ return 0; } });
    N('delitem', (a) => { const o = a[0], k = a[1]; if(Array.isArray(o)){ o.splice(pyIndexNorm(k, o.length), 1); return null; } if(o && o.__pydict){ o.m.delete(hashKey(k)); return null; } if(o && o.__pyinst){ const m = lookupClass(o.cls, '__delitem__'); if(m){ callValue(bindMethod(o, m), [k], {}, 0); return null; } } throw new PyErr('TypeError', "'" + typeName(o) + "' object doesn't support item deletion"); });
    return m;
  },
  // ═══════════ [v1.21.44] 上游 samjs3 py.js 同步：hmac/ast/http/zipfile ═══════════
  hmac(iv){
    const m = new PyModule('hmac');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // sznm 适配：上游依赖 globalThis.__samHash（宿主注入）——本引擎
    // hashlib 自带 md5hex/sha1hex/sha256hex（bytes→hex），直接闭包引用。
    const HASHES = { md5: md5hex, sha1: sha1hex, sha256: sha256hex };
    const toB = (v) => {
      if(v && v.__pybytes) return v.b.slice();
      if(typeof v === 'string') return strToBytes(v);
      return strToBytes(pyStr(v));
    };
    const hexToRaw = (hex) => { const out = []; for(let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16)); return out; };
    function hmacDigest(keyB, msgB, hashFn) {
      const blockSize = 64;
      let k = keyB.slice();
      if(k.length > blockSize) k = hexToRaw(hashFn(k));
      while(k.length < blockSize) k.push(0);
      const okp = [], ikp = [];
      for(let i = 0; i < blockSize; i++){ okp.push(k[i] ^ 0x5c); ikp.push(k[i] ^ 0x36); }
      const innerHex = hashFn(ikp.concat(msgB));
      return hexToRaw(hashFn(okp.concat(hexToRaw(innerHex))));
    }
    const resolveAlgo = (dm) => {
      let nm = dm;
      if(dm && dm.__native) nm = dm.name;         // digestmod=hashlib.sha256
      else if(typeof dm !== 'string') nm = pyStr(dm);
      nm = String(nm).toLowerCase().replace(/^hashlib\./, '');
      const fn = HASHES[nm];
      if(!fn) throw new PyErr('ValueError', 'unsupported hash type: ' + nm);
      return fn;
    };
    N('new', (a, kw) => {
      const keyB = toB(a[0]);
      const dm = (a.length > 2 ? a[2] : (kw && kw.digestmod)) || (a.length > 1 ? a[1] : 'sha256');
      const hashFn = resolveAlgo(dm);
      let msgB = a.length > 1 && a[1] !== null && !(a[1] && (a[1].__native || a[1].__pybytes === undefined && typeof a[1] !== 'string')) ? [] : [];
      // 参数形态：new(key, msg=None, digestmod='')——msg 是字符串/bytes 才收
      if(a.length > 1 && (typeof a[1] === 'string' || (a[1] && a[1].__pybytes))) msgB = toB(a[1]);
      const obj = {
        __pyobj__: true,
        update: new PyNative('update', (aa) => { msgB = msgB.concat(toB(aa[0])); return null; }),
        digest: new PyNative('digest', () => new PyBytes(hmacDigest(keyB, msgB, hashFn))),
        hexdigest: new PyNative('hexdigest', () => hmacDigest(keyB, msgB, hashFn).map(x => x.toString(16).padStart(2, '0')).join('')),
        copy: new PyNative('copy', () => {
          const saved = msgB.slice();
          const c = Object.assign({}, obj);
          c.update = new PyNative('update', (aa) => { saved.push(...toB(aa[0])); return null; });
          c.digest = new PyNative('digest', () => new PyBytes(hmacDigest(keyB, saved, hashFn)));
          c.hexdigest = new PyNative('hexdigest', () => hmacDigest(keyB, saved, hashFn).map(x => x.toString(16).padStart(2, '0')).join(''));
          return c;
        }),
      };
      return obj;
    });
    N('compare_digest', (a) => {
      const xa = a[0] && a[0].__pybytes ? a[0].b : strToBytes(pyStr(a[0]));
      const ya = a[1] && a[1].__pybytes ? a[1].b : strToBytes(pyStr(a[1]));
      if(xa.length !== ya.length) return false;
      let r = 0;
      for(let i = 0; i < xa.length; i++) r |= xa[i] ^ ya[i];
      return r === 0;
    });
    N('digest', (a) => {
      const keyB = toB(a[0]), msgB = toB(a[1]);
      const hashFn = resolveAlgo(a.length > 2 ? a[2] : 'sha256');
      return new PyBytes(hmacDigest(keyB, msgB, hashFn));
    });
    return m;
  },
  ast(iv){
    const m = new PyModule('ast');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // sznm 适配：上游 iv.tokenize/iv.parse 不存在——用引擎 lexPy/parsePy
    const parseSrc = (code) => {
      try { return parsePy(lexPy(code)); }
      catch(e){
        if(e instanceof LexErr) throw new PyErr('SyntaxError', e.msg + ' (line ' + (e.line || 1) + ')');
        throw e;
      }
    };
    N('parse', (a) => ({ __pyobj__: true, body: parseSrc(pyStr(a[0])), _type: 'Module' }));
    N('dump', (a) => {
      const node = a[0];
      const seen = new Set();
      const clean = (v) => {
        if(v === null || v === undefined) return null;
        if(typeof v !== 'object') return v;
        if(seen.has(v)) return '<cycle>';
        seen.add(v);
        if(Array.isArray(v)) return v.map(clean);
        const o = {};
        for(const k of Object.keys(v)){ if(k.startsWith('__')) continue; o[k] = clean(v[k]); }
        return o;
      };
      return JSON.stringify(clean(node && node.__pyobj__ ? node.body : node), null, 2);
    });
    N('walk', (a) => {
      const result = [];
      const seen = new Set();
      const walk = (n) => {
        if(!n || typeof n !== 'object' || seen.has(n)) return;
        seen.add(n);
        if(n.t) result.push({ __pyobj__: true, _type: n.t, node: n });
        for(const k of Object.keys(n)){
          const v = n[k];
          if(Array.isArray(v)) v.forEach(walk);
          else if(v && typeof v === 'object') walk(v);
        }
      };
      const root = a[0];
      walk(root && root.__pyobj__ ? root.body : root);
      return result;
    });
    N('literal_eval', (a) => {
      const src = pyStr(a[0]);
      // 安全字面量求值：解析单表达式，白名单节点（常量/容器/一元负号）
      let e;
      try { e = globalThis.__pyParseExprSnippet(src); }
      catch(e2){ throw new PyErr('ValueError', 'malformed node or string: ' + src.slice(0, 50)); }
      const ev = (n) => {
        switch(n.t){
          case 'num': return n.v;
          case 'str': return n.v;
          case 'fstr': throw new PyErr('ValueError', 'malformed node or string (f-string)');
          case 'const': return n.v;
          case 'name':
            if(n.v === 'True') return true;
            if(n.v === 'False') return false;
            if(n.v === 'None') return null;
            throw new PyErr('ValueError', 'malformed node or string: name ' + n.v);
          case 'list': return n.a.map(ev);
          case 'tup': return new Tup(n.a.map(ev));
          case 'dict': {
            const d = new PyDict();
            for(const pair of n.a){
              const k = ev(pair[0]);
              d.m.set(hashKey(k), [k, ev(pair[1])]);
            }
            return d;
          }
          case 'set': { const st = new PySet(); for(const it of n.a){ const v = ev(it); st.m.set(hashKey(v), [v, true]); } return st; }
          case 'unop':
            if(n.op === '-' || n.op === '+'){
              const v = ev(n.e);
              if(typeof v !== 'number') throw new PyErr('ValueError', 'malformed node or string (unary)');
              return n.op === '-' ? -v : v;
            }
            throw new PyErr('ValueError', 'malformed node or string (op)');
          case 'binop':
            if((n.op === '+' || n.op === '-') && n.l.t === 'num' && n.r.t === 'num'){
              return n.op === '+' ? n.l.v + n.r.v : n.l.v - n.r.v;   // 复数字面量
            }
            throw new PyErr('ValueError', 'malformed node or string (binop)');
          default: throw new PyErr('ValueError', 'malformed node or string: ' + n.t);
        }
      };
      return ev(e);
    });
    for(const nm of ['Module','FunctionDef','ClassDef','Return','Assign','If','For','While','Expr','Call','Name','Constant','List','Dict','Tuple','BinOp','Compare','Import','ImportFrom']){
      const c = new PyClass(nm, null);
      m.ns.set(nm, c);
    }
    return m;
  },
  http(iv){
    const m = new PyModule('http');
    m.ns.set('HTTPStatus', {
      __pyobj__: true,
      OK: 200, NOT_FOUND: 404, BAD_REQUEST: 400, INTERNAL_SERVER_ERROR: 500,
      FORBIDDEN: 403, UNAUTHORIZED: 401, MOVED_PERMANENTLY: 301, FOUND: 302,
      NOT_MODIFIED: 304, BAD_GATEWAY: 502, SERVICE_UNAVAILABLE: 503,
    });
    const serverMod = new PyModule('server');
    const NS = (n, f) => serverMod.ns.set(n, new PyNative(n, f));
    NS('HTTPServer', (a) => ({
      __pyobj__: true,
      serve_forever: new PyNative('serve_forever', () => {
        throw new PyErr('RuntimeError', 'http.server: 小程序沙箱不支持真实 HTTP 服务器（可用 requests 经中继发请求）');
      }),
      shutdown: new PyNative('shutdown', () => null),
      server_address: a.length ? a[0] : new Tup(['0.0.0.0', 8080]),
    }));
    NS('BaseHTTPRequestHandler', () => ({
      __pyobj__: true,
      do_GET: new PyNative('do_GET', () => null),
      do_POST: new PyNative('do_POST', () => null),
      send_response: new PyNative('send_response', () => null),
      send_header: new PyNative('send_header', () => null),
      end_headers: new PyNative('end_headers', () => null),
      wfile: { __pyobj__: true, write: new PyNative('write', () => null) },
      rfile: { __pyobj__: true, read: new PyNative('read', () => '') },
      path: '/', command: 'GET', headers: {},
    }));
    NS('SimpleHTTPRequestHandler', () => ({ __pyobj__: true, do_GET: new PyNative('do_GET', () => null) }));
    m.ns.set('server', serverMod);
    const clientMod = new PyModule('client');
    const NC = (n, f) => clientMod.ns.set(n, new PyNative(n, f));
    const noNet = () => { throw new PyErr('NotImplementedError', 'http.client: 沙箱不支持直连网络，请用 requests 模块（经服务端中继）'); };
    NC('HTTPConnection', () => ({
      __pyobj__: true,
      request: new PyNative('request', noNet),
      getresponse: new PyNative('getresponse', noNet),
      close: new PyNative('close', () => null),
    }));
    NC('HTTPSConnection', () => ({
      __pyobj__: true,
      request: new PyNative('request', noNet),
      getresponse: new PyNative('getresponse', noNet),
      close: new PyNative('close', () => null),
    }));
    m.ns.set('client', clientMod);
    const cookiesMod = new PyModule('cookies');
    const NK = (n, f) => cookiesMod.ns.set(n, new PyNative(n, f));
    NK('SimpleCookie', () => {
      const jar = new Map();
      return {
        __pyobj__: true,
        __setitem__: new PyNative('__setitem__', (args) => { jar.set(pyStr(args[0]), pyStr(args[1])); return null; }),
        __getitem__: new PyNative('__getitem__', (args) => {
          const k = pyStr(args[0]);
          if(!jar.has(k)) throw new PyErr('KeyError', k);
          return jar.get(k);
        }),
        output: new PyNative('output', () => [...jar.entries()].map(([k, v]) => 'Set-Cookie: ' + k + '=' + v).join('\r\n')),
        load: new PyNative('load', (args) => {
          const raw = pyStr(args[0]);
          for(const pair of raw.split(';')){
            const eq = pair.indexOf('=');
            if(eq > 0){ const k = pair.slice(0, eq).trim(); if(k) jar.set(k, pair.slice(eq + 1).trim()); }
          }
          return null;
        }),
        keys: new PyNative('keys', () => [...jar.keys()]),
        values: new PyNative('values', () => [...jar.values()]),
      };
    });
    m.ns.set('cookies', cookiesMod);
    return m;
  },
  zipfile(iv){
    const m = new PyModule('zipfile');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('ZIP_STORED', 0);
    m.ns.set('ZIP_DEFLATED', 8);
    // sznm 适配：上游 DEFLATE 直接返回压缩数据（假解压）——本引擎接
    // vendor/fflate（pyinstall 同款依赖）真解压；写侧 zipSync 真打包。
    let fflate = null;
    try { fflate = require('./vendor/fflate'); } catch(e){ fflate = globalThis.__fflate || null; }
    const bytesToStr = (u8) => { let s = ''; for(let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return s; };
    const crcTable = (() => { const t = new Uint32Array(256); for(let n = 0; n < 256; n++){ let c = n; for(let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[n] = c >>> 0; } return t; })();
    const crc32 = (u8) => { let c = 0xFFFFFFFF; for(let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
    // [v1.21.44] fs 字符串→字节必须 latin1 直映（每字符=1字节）。
    // strToBytes 是 UTF-8 编码，>127 的字节会膨胀成 2 字节——zip 二进制
    // 头全部错位（unknown compression type 513 的根因）。
    const latin1Bytes = (str) => { const u8 = new Uint8Array(str.length); for(let i = 0; i < str.length; i++) u8[i] = str.charCodeAt(i) & 0xFF; return u8; };
    const inputBytes = (file) => {
      // ZipFile(file)：路径（fs 内字符串）或 bytes
      if(file && file.__pybytes) return new Uint8Array(file.b);
      const p = pyStr(file);
      if(iv.fs.hasOwnProperty(p)) return latin1Bytes(iv.fs[p]);
      // 兼容 './x' '/x' 归一（与 pyOpen 同图）
      let np = p.replace(/\\/g, '/');
      while(np.startsWith('./')) np = np.slice(2);
      while(np.startsWith('/')) np = np.slice(1);
      if(iv.fs.hasOwnProperty(np)) return latin1Bytes(iv.fs[np]);
      throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + p + "'");
    };
    class ZipObj {
      constructor(file, mode){
        this.mode = mode || 'r';
        this.entries = new Map();   // name → Uint8Array（解压后）
        if(this.mode === 'r' || this.mode === 'a'){
          const u8 = inputBytes(file);
          if(fflate){
            const files = fflate.unzipSync(u8);
            for(const k of Object.keys(files)) this.entries.set(k, files[k]);
          } else {
            this._readStored(u8);
          }
        }
      }
      _readStored(u8){
        // 无 fflate 兜底：只解 STORED（中央目录扫描）
        let eocd = -1;
        for(let i = u8.length - 22; i >= 0; i--){
          if(u8[i] === 0x50 && u8[i+1] === 0x4B && u8[i+2] === 0x05 && u8[i+3] === 0x06){ eocd = i; break; }
        }
        if(eocd < 0) return;
        const cnt = u8[eocd+10] | (u8[eocd+11] << 8);
        let pos = u8[eocd+16] | (u8[eocd+17] << 8) | (u8[eocd+18] << 16) | (u8[eocd+19] << 24);
        for(let i = 0; i < cnt; i++){
          if(u8[pos] !== 0x50 || u8[pos+1] !== 0x4B || u8[pos+2] !== 0x01 || u8[pos+3] !== 0x02) break;
          const method = u8[pos+10] | (u8[pos+11] << 8);
          const compSize = u8[pos+20] | (u8[pos+21] << 8) | (u8[pos+22] << 16) | (u8[pos+23] << 24);
          const nameLen = u8[pos+28] | (u8[pos+29] << 8);
          const extraLen = u8[pos+30] | (u8[pos+31] << 8);
          const commentLen = u8[pos+32] | (u8[pos+33] << 8);
          const lfh = u8[pos+42] | (u8[pos+43] << 8) | (u8[pos+44] << 16) | (u8[pos+45] << 24);
          let name = ''; for(let j = 0; j < nameLen; j++) name += String.fromCharCode(u8[pos+46+j]);
          const nl = u8[lfh+26] | (u8[lfh+27] << 8), el = u8[lfh+28] | (u8[lfh+29] << 8);
          const start = lfh + 30 + nl + el;
          if(method === 0) this.entries.set(name, u8.slice(start, start + compSize));
          pos += 46 + nameLen + extraLen + commentLen;
        }
      }
      namelist(){ return [...this.entries.keys()]; }
      read(name){
        if(!this.entries.has(name)) throw new PyErr('KeyError', "There is no item named '" + name + "' in the archive");
        return new PyBytes([...this.entries.get(name)]);
      }
      writestr(name, data){
        const u8 = data && data.__pybytes ? new Uint8Array(data.b) : new Uint8Array(strToBytes(pyStr(data)));
        this.entries.set(name, u8);
      }
      save(path){
        // 落盘：fflate.zipSync（STORED level 0——纯 JS 快速）或手拼 STORED
        let out;
        const obj = {};
        for(const [k, v] of this.entries) obj[k] = v;
        if(fflate){
          out = fflate.zipSync(obj, { level: 0 });
        } else {
          // 手拼 STORED zip
          const parts = [], central = [];
          let offset = 0;
          for(const [name, data] of this.entries){
            const nb = strToBytes(name);
            const crc = crc32(data);
            const lh = new Uint8Array(30 + nb.length);
            const dv = new DataView(lh.buffer);
            dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true);
            dv.setUint16(6, 0, true); dv.setUint16(8, 0, true);
            dv.setUint32(14, crc, true); dv.setUint32(18, data.length, true); dv.setUint32(22, data.length, true);
            dv.setUint16(26, nb.length, true);
            lh.set(nb, 30);
            parts.push(lh, data);
            const ch = new Uint8Array(46 + nb.length);
            const cv = new DataView(ch.buffer);
            cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
            cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
            cv.setUint16(28, nb.length, true); cv.setUint32(42, offset, true);
            ch.set(nb, 46);
            central.push(ch);
            offset += lh.length + data.length;
          }
          const cdSize = central.reduce((s, c) => s + c.length, 0);
          const eocd = new Uint8Array(22);
          const ev = new DataView(eocd.buffer);
          ev.setUint32(0, 0x06054b50, true);
          ev.setUint16(8, this.entries.size, true); ev.setUint16(10, this.entries.size, true);
          ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
          const total = offset + cdSize + 22;
          out = new Uint8Array(total);
          let p = 0;
          for(const b of parts){ out.set(b, p); p += b.length; }
          for(const c of central){ out.set(c, p); p += c.length; }
          out.set(eocd, p);
        }
        iv.write(path, bytesToStr(out));
        // [v1.21.79] 二进制标记：落盘到文件库时不能按 UTF-8 编码（0x80-0xFF
        // 字节会被膨胀/替换，zip 直接报废）。pysandbox 见到这个标记就按
        // latin1 直映生成 base64。
        if(!iv.__binPaths) iv.__binPaths = {};
        iv.__binPaths[path] = 1;
      }
    }
    N('ZipFile', (a, kw) => {
      const file = a[0];
      const mode = a.length > 1 ? pyStr(a[1]) : 'r';
      // 路径目标：写模式 close 时落盘回 fs
      let targetPath = null;
      if(typeof file === 'string' || (file && !file.__pybytes)){
        targetPath = pyStr(file).replace(/\\/g, '/');
        while(targetPath.startsWith('./')) targetPath = targetPath.slice(2);
        while(targetPath.startsWith('/')) targetPath = targetPath.slice(1);
      }
      const obj = new ZipObj(file, mode);
      const proxy = {
        __pyobj__: true,
        namelist: new PyNative('namelist', () => obj.namelist()),
        infolist: new PyNative('infolist', () => obj.namelist().map(n => ({
          __pyobj__: true, filename: n, file_size: obj.entries.get(n).length,
          compress_type: 0, date_time: new Tup([1980, 1, 1, 0, 0, 0]),
        }))),
        getinfo: new PyNative('getinfo', (aa) => {
          const n = pyStr(aa[0]);
          if(!obj.entries.has(n)) throw new PyErr('KeyError', "There is no item named '" + n + "' in the archive");
          return { __pyobj__: true, filename: n, file_size: obj.entries.get(n).length, compress_type: 0, date_time: new Tup([1980, 1, 1, 0, 0, 0]) };
        }),
        read: new PyNative('read', (aa) => obj.read(pyStr(aa[0]))),
        extract: new PyNative('extract', (aa) => {
          const n = pyStr(aa[0]);
          const data = obj.read(n);
          const base = aa.length > 1 ? pyStr(aa[1]).replace(/\/+$/, '') + '/' : '';
          iv.write(base + n, pyBytesToStr(data));
          return base + n;
        }),
        extractall: new PyNative('extractall', (aa) => {
          const base = aa.length ? pyStr(aa[0]).replace(/\/+$/, '') + '/' : '';
          for(const n of obj.namelist()) iv.write(base + n, pyBytesToStr(obj.read(n)));
          return null;
        }),
        writestr: new PyNative('writestr', (aa) => { obj.writestr(pyStr(aa[0]), aa.length > 1 ? aa[1] : ''); return null; }),
        write: new PyNative('write', (aa) => {
          const fn = pyStr(aa[0]);
          if(!iv.fs.hasOwnProperty(fn)) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + fn + "'");
          obj.entries.set(aa.length > 1 ? pyStr(aa[1]) : fn, latin1Bytes(iv.fs[fn]));
          return null;
        }),
        close: new PyNative('close', () => {
          if(targetPath && (obj.mode === 'w' || obj.mode === 'a')) obj.save(targetPath);
          return null;
        }),
        __enter__: new PyNative('__enter__', () => proxy),
        __exit__: new PyNative('__exit__', () => {
          if(targetPath && (obj.mode === 'w' || obj.mode === 'a')) obj.save(targetPath);
          return false;
        }),
      };
      return proxy;
    });
    N('is_zipfile', (a) => {
      try {
        const f = a[0];
        let head = '';
        if(f && f.__pybytes) head = String.fromCharCode(f.b[0] || 0, f.b[1] || 0);
        else {
          const p = pyStr(f);
          const data = iv.fs.hasOwnProperty(p) ? iv.fs[p] : null;
          if(!data) return false;
          head = data.slice(0, 2);
        }
        return head.charCodeAt(0) === 0x50 && head.charCodeAt(1) === 0x4B;
      } catch(e){ return false; }
    });
    return m;
  },
// [v1.21.45] 上游同步：37 新模块（API 误用已修，见 patch_12145_b.py）
  csv(iv){
    const m = new PyModule('csv');
    const str = (x) => (x === null || x === undefined ? '' : String(x));
    const parse = (text, comma, quotechar) => {
      const rows = [];
      let row = [], field = '', inQ = false, i = 0, wasQ = false;
      const pushField = () => { row.push(field); field = ''; wasQ = false; };
      const pushRow = () => { if(field !== '' || inQ || wasQ) pushField(); rows.push(row); row = []; };
      while(i < text.length){
        const c = text[i];
        if(inQ){
          if(c === quotechar){
            if(text[i + 1] === quotechar){ field += quotechar; i += 2; continue; }
            inQ = false; wasQ = true; i++; continue;
          }
          field += c; i++; continue;
        }
        if(c === quotechar && field === ''){ inQ = true; i++; continue; }
        if(c === comma){ pushField(); i++; continue; }
        if(c === '\n'){ pushRow(); i++; continue; }
        if(c === '\r'){ if(text[i + 1] === '\n'){ pushRow(); i += 2; } else { pushRow(); i++; } continue; }
        field += c; i++;
      }
      if(field !== '' || inQ || wasQ || row.length) pushRow();
      return rows;
    };
    const quoteField = (f, comma, quotechar) => {
      f = str(f);
      const needs = f.includes(comma) || f.includes(quotechar) || f.includes('\n') || f.includes('\r');
      if(!needs) return f;
      return quotechar + f.split(quotechar).join(quotechar + quotechar) + quotechar;
    };
    const sinkText = (v) => {
      if(typeof v === 'string') return v;
      if(v && v.__pyinst){
        const buf = v.attrs.get('buf');
        if(typeof buf === 'string') return buf;
      }
      return str(v);
    };
    const readerCls = new PyClass('reader');
    readerCls.ns.set('__init__', new PyNative('__init__', (a) => {
      a[0].attrs.set('_f', sinkText(a[1]));
      a[0].attrs.set('_idx', 0);
      a[0].attrs.set('_comma', ',');
      a[0].attrs.set('_q', '"');
      return null;
    }));
    readerCls.ns.set('__iter__', new PyNative('__iter__', (a) => a[0]));
    const nextFn = new PyNative('__next__', (a) => {
      const self = a[0];
      const rows = parse(self.attrs.get('_f'), self.attrs.get('_comma'), self.attrs.get('_q'));
      const idx = self.attrs.get('_idx');
      if(idx >= rows.length) throw new PyErr('StopIteration', '');
      self.attrs.set('_idx', idx + 1);
      return rows[idx];
    });
    readerCls.ns.set('__next__', nextFn);
    readerCls.ns.set('next', nextFn);
    readerCls.ns.set('read', nextFn);
    readerCls.ns.set('readline', nextFn);
    const writerCls = new PyClass('writer');
    writerCls.ns.set('__init__', new PyNative('__init__', (a) => {
      a[0].attrs.set('_sink', a[1]);
      a[0].attrs.set('_comma', ',');
      a[0].attrs.set('_q', '"');
      return null;
    }));
    writerCls.ns.set('writerow', new PyNative('writerow', (a) => {
      const self = a[0];
      const q = self.attrs.get('_q'), cm = self.attrs.get('_comma');
      const row = a[1] && a[1].__pylist === undefined && Array.isArray(a[1]) ? a[1] : [];
      const line = row.map((f) => quoteField(f, cm, q)).join(cm) + '\n';
      const sink = self.attrs.get('_sink');
      if(sink && sink.__pyinst){
        const wf = getAttr(sink, 'write', iv);   // getAttr: PyNative 自动绑 self
        if(wf) callValue(wf, [line], {}, 0);
      } else if(sink && sink.__native){
        callValue(sink, [line], {}, 0);
      }
      return line.length;
    }));
    writerCls.ns.set('writerows', new PyNative('writerows', (a) => {
      const self = a[0];
      const rows = Array.isArray(a[1]) ? a[1] : [];
      for(const r of rows) callValue(getAttr(self, 'writerow', iv), [r], {}, 0);
      return null;
    }));
    m.ns.set('reader', new PyNative('reader', (a, kw) => {
      const inst = new PyInstance(readerCls);
      readerCls.ns.get('__init__').fn([inst, a[0]], kw || {});
      if(kw && kw.dialect !== undefined){
        // 方言简化: 分隔符/引号可经 dialect dict 覆盖
        const d = kw.dialect;
        if(d && d.__pydict){
          const dl = d.m || d;
          const cm = dl.get ? dl.get('delimiter') : undefined;
          if(cm !== undefined && cm !== null) inst.attrs.set('_comma', str(cm)[0] || ',');
          const qc = dl.get ? dl.get('quotechar') : undefined;
          if(qc !== undefined && qc !== null) inst.attrs.set('_q', str(qc)[0] || '"');
        }
      }
      return inst;
    }));
    m.ns.set('writer', new PyNative('writer', (a, kw) => {
      const inst = new PyInstance(writerCls);
      writerCls.ns.get('__init__').fn([inst, a[0]], kw || {});
      return inst;
    }));
    m.ns.set('excel', {delimiter: ',', quotechar: '"', doublequote: true, lineterminator: '\r\n', skipinitialspace: false});
    m.ns.set('excel_tab', {delimiter: '\t', quotechar: '"', doublequote: true, lineterminator: '\r\n', skipinitialspace: false});
    m.ns.set('QUOTE_MINIMAL', 0);
    m.ns.set('QUOTE_ALL', 1);
    m.ns.set('QUOTE_NONNUMERIC', 2);
    m.ns.set('QUOTE_NONE', 3);
    // [v1.21.45] base 接内建 Exception 真类（字符串 base 不进 cls.base 链，
    // except Exception 类对象匹配崩——参照 json.JSONDecodeError 模式）
    const errCls = new PyClass('Error', null);
    errCls.builtinExc = true;
    try { const ex = iv.builtinsEnv && iv.builtinsEnv.get('Exception'); if(ex && ex.__pyclass) errCls.base = ex; } catch(eB){ /* 忽略 */ }
    m.ns.set('Error', errCls);
    return m;
  },
  textwrap(iv){
    const m = new PyModule('textwrap');
    const wrapText = (text, width) => {
      width = width || 70;
      const out = [];
      for(const para of String(text).split('\n')){
        const words = para.split(' ').filter((w) => w !== '');
        let line = '';
        for(const w of words){
          if(line === ''){ line = w; continue; }
          if(line.length + 1 + w.length <= width){ line += ' ' + w; }
          else { out.push(line); line = w; }
        }
        if(line !== '') out.push(line);
        if(para === '') out.push('');
      }
      return out;
    };
    m.ns.set('wrap', new PyNative('wrap', (a) => wrapText(a[0], a.length > 1 ? pyToNum(a[1]) : 70)));
    m.ns.set('fill', new PyNative('fill', (a) => wrapText(a[0], a.length > 1 ? pyToNum(a[1]) : 70).join('\n')));
    m.ns.set('dedent', new PyNative('dedent', (a) => {
      const lines = String(a[0]).split('\n');
      let margin = null;
      for(const l of lines){
        if(l.trim() === '') continue;
        const ws = l.match(/^[ \t]*/)[0];
        if(margin === null || ws.length < margin.length) margin = ws;
      }
      if(!margin) return String(a[0]);
      return lines.map((l) => l.startsWith(margin) ? l.slice(margin.length) : l.replace(/^[ \t]*/, '')).join('\n');
    }));
    m.ns.set('indent', new PyNative('indent', (a) => {
      const prefix = a.length > 1 && a[1] !== null && a[1] !== undefined ? str2(a[1]) : '    ';
      return String(a[0]).split('\n').map((l) => l.trim() === '' ? l : prefix + l).join('\n');
    }));
    const str2 = (x) => (x === null || x === undefined ? '' : String(x));
    m.ns.set('shorten', new PyNative('shorten', (a) => {
      const width = a.length > 1 ? pyToNum(a[1]) : 70;
      const t = String(a[0]).replace(/\s+/g, ' ').trim();
      if(t.length <= width) return t;
      return t.slice(0, Math.max(0, width - 4)).replace(/\s+\S*$/, '') + '...';
    }));
    const twCls = new PyClass('TextWrapper');
    twCls.ns.set('__init__', new PyNative('__init__', (a) => {
      a[0].attrs.set('width', a.length > 1 ? pyToNum(a[1]) : 70);
      return null;
    }));
    twCls.ns.set('wrap', new PyNative('wrap', (a) => wrapText(a[1], a[0].attrs.get('width'))));
    twCls.ns.set('fill', new PyNative('fill', (a) => wrapText(a[1], a[0].attrs.get('width')).join('\n')));
    m.ns.set('TextWrapper', twCls);
    return m;
  },
  io(iv){
    const m = new PyModule('io');
    const mkStr = (name, isBytes) => {
      const c = new PyClass(name);
      c.ns.set('__init__', new PyNative('__init__', (a) => {
        const s = a.length > 1 && a[1] !== null && a[1] !== undefined ? (typeof a[1] === 'string' ? a[1] : pyStr(a[1])) : '';
        a[0].attrs.set('buf', isBytes ? [...s].map(x => x.charCodeAt(0)) : s);
        a[0].attrs.set('pos', 0);
        return null;
      }));
      c.ns.set('write', new PyNative('write', (a) => {
        const s = typeof a[1] === 'string' ? a[1] : pyStr(a[1]);
        if(isBytes){ const buf = a[0].attrs.get('buf'); for(const ch of s) buf.push(ch.charCodeAt(0)); }
        else a[0].attrs.set('buf', a[0].attrs.get('buf') + s);
        return s.length;
      }));
      c.ns.set('read', new PyNative('read', (a) => {
        const buf = a[0].attrs.get('buf'); const pos = a[0].attrs.get('pos');
        if(isBytes){ const rest = buf.slice(pos); const n = a.length > 1 ? Math.trunc(pyToNum(a[1])) : rest.length; a[0].attrs.set('pos', pos + n); return {__pybytes: true, b: rest.slice(0, n)}; }
        const n = a.length > 1 && a[1] !== null ? Math.trunc(pyToNum(a[1])) : buf.length - pos;
        a[0].attrs.set('pos', pos + n);
        return buf.substr(pos, n);
      }));
      c.ns.set('readline', new PyNative('readline', (a) => {
        const buf = a[0].attrs.get('buf'); const pos = a[0].attrs.get('pos');
        if(isBytes) throw new PyErr('TypeError', 'BytesIO.readline 暂不支持');
        const nl = buf.indexOf('\n', pos);
        const end = nl < 0 ? buf.length : nl + 1;
        a[0].attrs.set('pos', end);
        return buf.slice(pos, end);
      }));
      c.ns.set('readlines', new PyNative('readlines', (a) => {
        const buf = a[0].attrs.get('buf'); const pos = a[0].attrs.get('pos');
        const rest = buf.slice(pos);
        a[0].attrs.set('pos', buf.length);
        return rest.split('\n').map((l, i, arr) => i < arr.length - 1 ? l + '\n' : l).filter((l, i, arr) => i < arr.length - 1 || l !== '');
      }));
      c.ns.set('writelines', new PyNative('writelines', (a) => {
        const buf = a[0].attrs.get('buf');
        for(const l of collectIter(iv, a[1], 0)){ if(isBytes) for(const ch of pyStr(l)) buf.push(ch.charCodeAt(0)); else buf += pyStr(l); }
        return null;
      }));
      c.ns.set('getvalue', new PyNative('getvalue', (a) => isBytes ? {__pybytes: true, b: a[0].attrs.get('buf').slice()} : a[0].attrs.get('buf')));
      c.ns.set('seek', new PyNative('seek', (a) => { a[0].attrs.set('pos', Math.max(0, Math.trunc(pyToNum(a[1])))); return a[0].attrs.get('pos'); }));
      c.ns.set('tell', new PyNative('tell', (a) => a[0].attrs.get('pos')));
      c.ns.set('flush', new PyNative('flush', () => null));
      c.ns.set('close', new PyNative('close', () => null));
      c.ns.set('__iter__', new PyNative('__iter__', (a) => {
        const lines = (a[0].attrs.get('buf') || '').split('\n').map((l, i, arr) => i < arr.length - 1 ? l + '\n' : l).filter((l, i, arr) => i < arr.length - 1 || l !== '');
        let i = 0;
        return {__isiter: true, next(){ if(i >= lines.length) throw new StopIt(); return lines[i++]; }};
      }));
      return c;
    };
    m.ns.set('StringIO', mkStr('StringIO', false));
    m.ns.set('BytesIO', mkStr('BytesIO', true));
    m.ns.set('DEFAULT_BUFFER_SIZE', 8192);
    // [v1.21.45] io.open ≡ 内建 open（上游缺此别名）
    m.ns.set('open', new PyNative('open', (a, kw) => callValue(iv.builtinsEnv.get('open'), a, kw || {}, 0)));
    return m;
  },
  types(iv){
    const m = new PyModule('types');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const nsCls = new PyClass('SimpleNamespace');
    nsCls.ns.set('__init__', new PyNative('__init__', (a, kw) => { const inst = a[0]; if(kw) for(const k2 of Object.keys(kw)) inst.attrs.set(k2, kw[k2]); return null; }));
    nsCls.ns.set('__eq__', new PyNative('__eq__', (a) => {
      const o = a[1];
      if(!(o && o.__pyinst && o.cls === a[0].cls)) return false;
      if(a[0].attrs.size !== o.attrs.size) return false;
      for(const [k2, v] of a[0].attrs) if(!o.attrs.has(k2) || !pyEq(o.attrs.get(k2), v)) return false;
      return true;
    }));
    nsCls.ns.set('__repr__', new PyNative('__repr__', (a) => 'namespace(' + [...a[0].attrs.entries()].map(([k2, v]) => k2 + '=' + pyRepr(v, 1)).join(', ') + ')'));
    m.ns.set('SimpleNamespace', nsCls);
    // [v1.21.60] ModuleType('name') → 真模块对象（可 setattr，可塞 sys.modules）
    m.ns.set('ModuleType', new PyNative('ModuleType', (a) => new PyModule(a.length ? pyStr(a[0]) : 'module')));
    m.ns.set('TracebackType', (() => { const c = new PyClass('TracebackType'); c.kind = 'dummy'; return c; })());
    m.ns.set('FrameType', (() => { const c = new PyClass('FrameType'); c.kind = 'dummy'; return c; })());
    N('MethodType', (a) => new PyBound(a[1], a[0] instanceof PyFunc ? a[0] : (a[0] && a[0].fn ? a[0] : a[0])));
    return m;
  },
  copy(iv){
    const m = new PyModule('copy');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // copy.Error 作为异常类（except copy.Error 可捕获）
    const CopyError = new PyClass('Error', null);
    CopyError.builtinExc = true;
    m.ns.set('Error', CopyError);
    const shallow = (v) => {
      if(Array.isArray(v)) return v.slice();
      if(v && v.__pydict){ const d = new PyDict(); for(const [h, p] of v.m) d.m.set(h, p); return d; }
      if(v && v.__pyset){ const s = new PySet(); for(const [h, p] of v.m) s.m.set(h, p); return s; }
      if(v && v.__tup) return new Tup(v.a.slice());
      if(v && v.__deque) return {__deque: true, a: v.a.slice(), maxlen: v.maxlen};
      if(v && v.__pyinst){ const inst = new PyInstance(v.cls); for(const [k2, val] of v.attrs) inst.attrs.set(k2, val); return inst; }
      return v;
    };
    const deep = (v, memo) => {
      if(v === null || v === undefined || typeof v !== 'object') return v;
      if(memo.has(v)) return memo.get(v);
      let out;
      if(Array.isArray(v)) out = v.map(x => deep(x, memo));
      else if(v && v.__pydict){ out = new PyDict(); for(const [h, p] of v.m) out.m.set(h === undefined ? h : h, [deep(p[0], memo), deep(p[1], memo)]); }
      else if(v && v.__pyset){ out = new PySet(); for(const [h, p] of v.m) out.m.set(h, p); }
      else if(v && v.__tup) out = new Tup(v.a.map(x => deep(x, memo)));
      else if(v && v.__deque) out = {__deque: true, a: v.a.map(x => deep(x, memo)), maxlen: v.maxlen};
      else if(v && v.__pyinst){ out = new PyInstance(v.cls); memo.set(v, out); for(const [k2, val] of v.attrs) out.attrs.set(k2, deep(val, memo)); return out; }
      else out = v;
      memo.set(v, out);
      return out;
    };
    N('copy', (a) => shallow(a[0]));
    N('deepcopy', (a) => deep(a[0], new Map()));
    return m;
  },
  enum(iv){
    const m = new PyModule('enum');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    let autoSeq = 0;
    N('auto', () => ++autoSeq);
    const memberCls = (clsName) => {
      const c = new PyClass('__EnumMember__');
      c.ns.set('__init__', new PyNative('__init__', (a) => { const inst = a[0]; inst.attrs.set('name', a[1]); inst.attrs.set('value', a[2]); inst.attrs.set('cls', a[3] || null); return null; }));
      c.ns.set('__repr__', new PyNative('__repr__', (a) => '<' + (a[0].attrs.get('cls') ? a[0].attrs.get('cls').name : clsName) + '.' + a[0].attrs.get('name') + ': ' + pyRepr(a[0].attrs.get('value'), 1) + '>'));
      c.ns.set('__str__', new PyNative('__str__', (a) => (a[0].attrs.get('cls') ? a[0].attrs.get('cls').name : clsName) + '.' + a[0].attrs.get('name')));
      c.ns.set('__eq__', new PyNative('__eq__', (a) => a[0] === a[1] || (a[0] && a[1] && a[0].attrs && a[1].attrs && a[0].attrs.get('name') === a[1].attrs.get('name') && a[0].attrs.get('cls') === a[1].attrs.get('cls'))));
      c.ns.set('__hash__', new PyNative('__hash__', (a) => hashKey(a[0].attrs.get('name'))));
      return c;
    };
    const mkEnum = (clsName, items, values) => {
      const cls = new PyClass(clsName);
      const mc = memberCls(clsName);
      const names = typeof items === 'string' ? items.split(/\s+/).filter(x => x) : items.map((x) => x && x.__tup ? pyStr(x.a[0]) : (Array.isArray(x) ? pyStr(x[0]) : pyStr(x)));
      const mems = new PyDict();
      for(let i = 0; i < names.length; i++){
        const val = values && values[i] !== undefined ? values[i] : (typeof items[i] === 'object' && items[i] && (items[i].__tup || Array.isArray(items[i])) ? (items[i].__tup ? items[i].a[1] : items[i][1]) : i);
        const inst = new PyInstance(mc);
        inst.attrs.set('name', names[i]); inst.attrs.set('value', val); inst.attrs.set('cls', cls);
        cls.ns.set(names[i], inst);
        mems.m.set(hashKey(names[i]), [names[i], inst]);
      }
      cls.ns.set('__members__', mems);
      cls.ns.set('__enumvalues__', values || null);
      return cls;
    };
    N('Enum', (a) => mkEnum(pyStr(a[0]), a[1] && a[1].__pydict ? [...a[1].m.values()].map(p => p[0]) : a[1], a[1] && a[1].__pydict ? [...a[1].m.values()].map(p => p[1]) : null));
    N('IntEnum', (a) => mkEnum(pyStr(a[0]), a[1], null));
    N('Flag', (a) => mkEnum(pyStr(a[0]), a[1], null));
    N('IntFlag', (a) => mkEnum(pyStr(a[0]), a[1], null));
    N('unique', (a) => a[0]);
    m.ns.set('EnumMeta', (() => { const c = new PyClass('EnumMeta'); c.kind = 'dummy'; return c; })());
    m.ns.set('EnumType', (() => { const c = new PyClass('EnumType'); c.kind = 'dummy'; return c; })());
    return m;
  },
  queue(iv){
    const m = new PyModule('queue');
    const mkQ = (name, mode) => {
      // mode: 'fifo' | 'lifo' | 'prio'
      const c = new PyClass(name);
      c.ns.set('__init__', new PyNative('__init__', (a) => {
        const inst = a[0];
        inst.attrs.set('items', []);
        inst.attrs.set('maxsize', a.length > 1 ? Math.trunc(pyToNum(a[1])) : 0);
        inst.attrs.set('unfinished', 0);
        inst.attrs.set('mode', mode);
        return null;
      }));
      const insert = (items, v, mode2) => {
        if(mode2 === 'lifo'){ items.unshift(v); return; }
        if(mode2 === 'prio'){
          let i = 0;
          while(i < items.length && pyTruth(iv.cmpOne('<=', items[i], v, 0))) i++;
          items.splice(i, 0, v);
          return;
        }
        items.push(v);
      };
      c.ns.set('put', new PyNative('put', (a) => {
        const inst = a[0];
        const maxsize = pyToNum(inst.attrs.get('maxsize'));
        const items = inst.attrs.get('items');
        if(maxsize > 0 && items.length >= maxsize) throw new PyErr('Full', 'queue is full');
        insert(items, a[1], mode);
        inst.attrs.set('unfinished', pyToNum(inst.attrs.get('unfinished')) + 1);
        return null;
      }));
      c.ns.set('put_nowait', new PyNative('put_nowait', (a) => { a[0].cls && null; return callValue(lookupClass(a[0].cls, 'put'), [a[0], a[1]], {}, 0); }));
      c.ns.set('get', new PyNative('get', (a) => {
        const inst = a[0];
        const items = inst.attrs.get('items');
        if(!items.length) throw new PyErr('Empty', 'queue is empty');
        inst.attrs.set('unfinished', Math.max(0, pyToNum(inst.attrs.get('unfinished')) - 1));
        return mode === 'lifo' ? items.shift() : items.shift();
      }));
      c.ns.set('get_nowait', new PyNative('get_nowait', (a) => callValue(lookupClass(a[0].cls, 'get'), [a[0]], {}, 0)));
      c.ns.set('qsize', new PyNative('qsize', (a) => a[0].attrs.get('items').length));
      c.ns.set('empty', new PyNative('empty', (a) => !a[0].attrs.get('items').length));
      c.ns.set('full', new PyNative('full', (a) => { const ms = pyToNum(a[0].attrs.get('maxsize')); return ms > 0 && a[0].attrs.get('items').length >= ms; }));
      c.ns.set('task_done', new PyNative('task_done', () => null));
      c.ns.set('join', new PyNative('join', () => null));
      return c;
    };
    m.ns.set('Queue', mkQ('Queue', 'fifo'));
    m.ns.set('LifoQueue', mkQ('LifoQueue', 'lifo'));
    m.ns.set('PriorityQueue', mkQ('PriorityQueue', 'prio'));
    // [v1.21.45] 真异常类（PARENT_OF 已登记 Empty/Full ⊂ Exception）
    const mkQExc = (nm) => {
      const c = new PyClass(nm, null); c.builtinExc = true;
      try { const b2 = iv.builtinsEnv && iv.builtinsEnv.get('Exception'); if(b2 && b2.__pyclass) c.base = b2; } catch(eB){}
      return c;
    };
    m.ns.set('Empty', mkQExc('Empty'));
    m.ns.set('Full', mkQExc('Full'));
    return m;
  },
  bisect(iv){
    const m = new PyModule('bisect');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const lt = (p, q) => pyTruth(iv.cmpOne('<', p, q, 0));
    const norm = (a, dflt) => { const lo = a.length > 2 ? Math.trunc(pyToNum(a[2])) : 0; const hi = a.length > 3 && a[3] !== null && a[3] !== undefined ? Math.trunc(pyToNum(a[3])) : a[0].length; return [lo < 0 ? 0 : lo, hi < 0 ? a[0].length + hi : hi]; };
    const bl = (a) => { const [lo0, hi0] = norm(a); let lo = lo0, hi = hi0; const arr = a[0], x = a[1]; while(lo < hi){ const mid = (lo + hi) >> 1; if(lt(arr[mid], x)) lo = mid + 1; else hi = mid; } return lo; };
    const br = (a) => { const [lo0, hi0] = norm(a); let lo = lo0, hi = hi0; const arr = a[0], x = a[1]; while(lo < hi){ const mid = (lo + hi) >> 1; if(lt(x, arr[mid])) hi = mid; else lo = mid + 1; } return lo; };
    N('bisect_left', bl);
    N('bisect_right', br);
    N('bisect', br);
    N('insort_left', (a) => { const i = bl(a); a[0].splice(i, 0, a[1]); return null; });
    N('insort_right', (a) => { const i = br(a); a[0].splice(i, 0, a[1]); return null; });
    N('insort', (a) => { const i = br(a); a[0].splice(i, 0, a[1]); return null; });
    return m;
  },
  traceback(iv){
    const m = new PyModule('traceback');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // [v1.21.63] 此前返回 iv.currentErr.stack（不存在）→ '[object Object]'，
    // 现在用 Interp.tbText 出标准格式（含逐帧行号 + 源码行）
    const excOf = (a) => (a && a.length && a[0] ? a[0] : iv.currentErr);
    N('format_exc', () => {
      const e = iv.currentErr;
      if (!e) return 'NoneType: None\n';
      return iv.tbText(e);
    });
    N('print_exc', () => { if (iv.currentErr) iv.errOut(iv.tbText(iv.currentErr)); return null; });
    N('format_exception', (a) => {
      const e = excOf(a);
      if (!e) return ['NoneType: None\n'];
      return [iv.tbText(e)];
    });
    N('print_exception', (a) => {
      const e = excOf(a);
      if (e) iv.errOut(iv.tbText(e));
      return null;
    });
    // [v1.21.63] extract_tb：帧列表 [(filename, lineno, name, text), ...]
    N('extract_tb', (a) => {
      const arg0 = (a && a.length) ? a[0] : null;
      let frs;
      // [v1.21.73] 直接传 tb 对象（extract_tb(e.__traceback__)）也要能展开
      if(arg0 && arg0.__tb){
        frs = arg0;
      } else {
        const e = excOf(a);
        frs = (e && e.tb) || (e && e.attrs && e.attrs.get && e.attrs.get('__traceback__')) || [];
      }
      // [v1.21.73] __traceback__ 已是 tb 链：走 tb_next 展开
      if(frs && frs.__tb){
        const arr0 = []; let n0 = frs, g0 = 0;
        while(n0 && g0++ < 200){ arr0.push(n0); n0 = n0.tb_next; }
        frs = arr0;
      }
      return frs.map(fr => {
        if(fr && fr.__tb) return new Tup([fr.tb_frame.f_code.co_filename, fr.tb_lineno, fr.tb_frame.f_code.co_name, '']);
        return (fr && fr.__tup) ? new Tup([fr.a[0], fr.a[1], fr.a[2], '']) : new Tup([fr.file || '<string>', fr.line, fr.func || '<module>', '']);
      });
    });
    return m;
  },
  struct(iv){
    const m = new PyModule('struct');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    function packValue(fmt, val, offset) {
      const le = fmt.includes('<') || fmt.includes('!');
      let out = [];
      const typeChar = fmt.replace(/[<>=!]/g, '').charAt(offset);
      if (typeChar === 'i' || typeChar === 'I' || typeChar === 'l' || typeChar === 'L') {
        const v = pyToNum(val) | 0;
        for (let i = 0; i < 4; i++) out.push((v >>> (le ? i*8 : (3-i)*8)) & 0xFF);
      } else if (typeChar === 'h' || typeChar === 'H') {
        const v = pyToNum(val) | 0;
        for (let i = 0; i < 2; i++) out.push((v >>> (le ? i*8 : (1-i)*8)) & 0xFF);
      } else if (typeChar === 'b' || typeChar === 'B' || typeChar === 'c') {
        out.push(pyToNum(val) & 0xFF);
      } else if (typeChar === 'f') {
        const buf = new ArrayBuffer(4); const f32 = new Float32Array(buf); const u8 = new Uint8Array(buf);
        f32[0] = pyToNum(val);
        for (let i = 0; i < 4; i++) out.push(le ? u8[i] : u8[3-i]);
      } else if (typeChar === 'd') {
        const buf = new ArrayBuffer(8); const f64 = new Float64Array(buf); const u8 = new Uint8Array(buf);
        f64[0] = pyToNum(val);
        for (let i = 0; i < 8; i++) out.push(le ? u8[i] : u8[7-i]);
      } else if (typeChar === 's') {
        const s = pyStr(val);
        for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xFF);
      } else if (typeChar === '?') {
        out.push(pyTruth(val) ? 1 : 0);
      }
      return out;
    }
    N('pack', (a) => {
      const fmt = pyStr(a[0]);
      let out = [];
      const fmtChars = fmt.replace(/[<>=!]/g, '');
      for (let i = 0, fi = 0; i < fmtChars.length; i++) {
        if (fmtChars[i] === 'x') { out.push(0); continue; }
        if (/\d/.test(fmtChars[i])) continue;
        out = out.concat(packValue(fmt, a[1 + fi], fi));
        fi++;
      }
      // [v1.21.99] 返回真 bytes：CPython 的 struct.pack 就是 bytes。
      // 旧版返回 latin1 字符串，`b'' + struct.pack(...)` 直接 TypeError
      // （合成 WAV 的第一帧就炸），zipfile.writestr 等入口已兼容两种形态。
      return new PyBytes(out);
    });
    N('unpack', (a) => {
      const fmt = pyStr(a[0]);
      const data = (a[1] && a[1].__pybytes)
        ? String.fromCharCode.apply(null, a[1].b)
        : pyStr(a[1]);
      const le = fmt.includes('<') || fmt.includes('!');
      const fmtChars = fmt.replace(/[<>=!]/g, '');
      const result = [];
      let pos = 0;
      for (let i = 0; i < fmtChars.length; i++) {
        const c = fmtChars[i];
        if (c === 'x') { pos++; continue; }
        if (/\d/.test(c)) continue;
        if (c === 'i' || c === 'I' || c === 'l' || c === 'L') {
          let v = 0;
          for (let j = 0; j < 4; j++) v |= (data.charCodeAt(pos + (le ? j : 3-j)) & 0xFF) << (j * 8);
          result.push(v | 0); pos += 4;
        } else if (c === 'h' || c === 'H') {
          let v = 0;
          for (let j = 0; j < 2; j++) v |= (data.charCodeAt(pos + (le ? j : 1-j)) & 0xFF) << (j * 8);
          result.push(v); pos += 2;
        } else if (c === 'b' || c === 'B' || c === 'c') {
          result.push(data.charCodeAt(pos) & 0xFF); pos++;
        } else if (c === 'f') {
          const buf = new ArrayBuffer(4); const u8 = new Uint8Array(buf);
          for (let j = 0; j < 4; j++) u8[le ? j : 3-j] = data.charCodeAt(pos + j) & 0xFF;
          result.push(new Float32Array(buf)[0]); pos += 4;
        } else if (c === 'd') {
          const buf = new ArrayBuffer(8); const u8 = new Uint8Array(buf);
          for (let j = 0; j < 8; j++) u8[le ? j : 7-j] = data.charCodeAt(pos + j) & 0xFF;
          result.push(new Float64Array(buf)[0]); pos += 8;
        } else if (c === '?') {
          result.push(data.charCodeAt(pos) !== 0); pos++;
        } else if (c === 's') {
          result.push(data.slice(pos)); pos = data.length;
        }
      }
      return new Tup(result);
    });
    N('calcsize', (a) => {
      const fmt = pyStr(a[0]).replace(/[<>=!]/g, '');
      let size = 0;
      for (const c of fmt) {
        if (c === 'x') size++;
        else if ('iIlL'.includes(c)) size += 4;
        else if ('hH'.includes(c)) size += 2;
        else if ('bBc?'.includes(c)) size += 1;
        else if (c === 'f') size += 4;
        else if (c === 'd') size += 8;
        else if (c === 's') size += 1;
      }
      return size;
    });
    return m;
  },
  // ── [v1.21.99] wave：PCM WAV 读写（纯 JS，不依赖音频库）──
  // 有了它 + struct 就能在端内合成音频（正弦/和弦/节拍）→ 写成 .wav → audio.play 出声。
  // 帧数据按 latin1 字符串存（每字符=1 字节），与 zipfile 的二进制约定一致。
  wave(iv){
    const m = new PyModule('wave');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const txt = (v) => (v === null || v === undefined) ? '' : (typeof v === 'string' ? v : String(v));
    const u16 = (s, i) => (s.charCodeAt(i) & 0xFF) | ((s.charCodeAt(i + 1) & 0xFF) << 8);
    const u32 = (s, i) => (s.charCodeAt(i) & 0xFF) | ((s.charCodeAt(i + 1) & 0xFF) << 8) |
      ((s.charCodeAt(i + 2) & 0xFF) << 16) | ((s.charCodeAt(i + 3) & 0xFF) << 24);
    const p16 = (v) => String.fromCharCode(v & 0xFF, (v >> 8) & 0xFF);
    const p32 = (v) => String.fromCharCode(v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF);
    // PyBytes 内部是字节数组，必须按 latin1 逐字节还原（不能 String(array)——会变成
    // "1,2,3" 逗号串，一帧数据能膨胀三倍，读回帧数完全不对）
    const bytesToLatin1 = (arr) => {
      if(!arr || !arr.length) return '';
      let out = '';
      const CH = 8192;
      for(let i = 0; i < arr.length; i += CH){
        out += String.fromCharCode.apply(null, arr.slice(i, i + CH));
      }
      return out;
    };
    const asBytes = (v) => {
      if(v === null || v === undefined) return '';
      if(v && v.__pybytes) return bytesToLatin1(v.b);
      return txt(v);
    };

    // 读：解析 RIFF 头，跳过未知 chunk 找到 fmt/data
    function WaveRead(path, raw) {
      this.__pyobj__ = true;
      this.path = path;
      this.raw = raw;
      this.pos = 0;
      if(raw.slice(0, 4) !== 'RIFF' || raw.slice(8, 12) !== 'WAVE')
        throw new PyErr('wave.Error', 'file does not start with RIFF id: ' + path);
      let i = 12, fmt = null, dataOff = -1, dataLen = 0;
      while(i + 8 <= raw.length){
        const id = raw.slice(i, i + 4), sz = u32(raw, i + 4);
        if(id === 'fmt ') fmt = { ch: u16(raw, i + 10), sr: u32(raw, i + 12), sw: Math.max(1, u16(raw, i + 22) >> 3) };
        else if(id === 'data'){ dataOff = i + 8; dataLen = Math.min(sz, raw.length - dataOff); break; }
        i += 8 + sz + (sz & 1);
      }
      if(!fmt) throw new PyErr('wave.Error', 'fmt chunk not found: ' + path);
      if(dataOff < 0) throw new PyErr('wave.Error', 'data chunk not found: ' + path);
      this.ch = fmt.ch || 1;
      this.sw = fmt.sw || 2;
      this.sr = fmt.sr || 8000;
      this.dataOff = dataOff;
      this.dataLen = dataLen;
      this.blockAlign = this.ch * this.sw;
      this.nframes = Math.floor(dataLen / Math.max(1, this.blockAlign));
      const self = this;
      this.getnchannels = new PyNative('getnchannels', () => self.ch);
      this.getsampwidth = new PyNative('getsampwidth', () => self.sw);
      this.getframerate = new PyNative('getframerate', () => self.sr);
      this.getnframes = new PyNative('getnframes', () => self.nframes);
      this.getcomptype = new PyNative('getcomptype', () => 'NONE');
      this.getcompname = new PyNative('getcompname', () => 'not compressed');
      this.getparams = new PyNative('getparams', () => new Tup([self.ch, self.sw, self.sr, self.nframes, 'NONE', 'not compressed']));
      this.readframes = new PyNative('readframes', (a) => {
        const want = Math.max(0, Number(pyToNum(a[0] === undefined ? -1 : a[0])));
        const n = (want < 0 ? self.nframes - self.pos : Math.min(want, self.nframes - self.pos));
        if(n <= 0) return '';
        const from = self.dataOff + self.pos * self.blockAlign;
        const to = from + n * self.blockAlign;
        self.pos += n;
        return self.raw.slice(from, to);
      });
      this.tell = new PyNative('tell', () => self.pos);
      this.setpos = new PyNative('setpos', (a) => {
        const p = Math.max(0, Math.min(self.nframes, Math.floor(Number(pyToNum(a[0])))));
        self.pos = p; return null;
      });
      this.rewind = new PyNative('rewind', () => { self.pos = 0; return null; });
      this.close = new PyNative('close', () => null);
      this.__enter__ = new PyNative('__enter__', () => self);
      this.__exit__ = new PyNative('__exit__', () => null);
    }

    // 写：先攒帧，close 时补 44 字节标准头；标记 __binPaths 让落库走 latin1→base64
    function WaveWrite(path) {
      this.__pyobj__ = true;
      this.path = path;
      this.ch = 1; this.sw = 2; this.sr = 8000;
      this.frames = [];
      this.closed = false;
      const self = this;
      const set = (name, key) => new PyNative(name, (a) => {
        if(self.frames.length) throw new PyErr('wave.Error', name + ' 必须在 writeframes 之前调用');
        self[key] = Math.max(1, Math.floor(Number(pyToNum(a[0]))));
        return null;
      });
      this.setnchannels = set('setnchannels', 'ch');
      this.setsampwidth = set('setsampwidth', 'sw');
      this.setframerate = set('setframerate', 'sr');
      const append = (a) => { self.frames.push(asBytes(a[0])); return null; };
      this.writeframesraw = new PyNative('writeframesraw', append);
      this.writeframes = new PyNative('writeframes', append);
      this.tell = new PyNative('tell', () => {
        let n = 0;
        for(const f of self.frames) n += f.length;
        return Math.floor(n / Math.max(1, self.ch * self.sw));
      });
      this.close = new PyNative('close', () => {
        if(self.closed) return null;
        self.closed = true;
        const data = self.frames.join('');
        const dataLen = data.length;
        const byteRate = self.sr * self.ch * self.sw;
        const hdr = 'RIFF' + p32(36 + dataLen) + 'WAVE' + 'fmt ' + p32(16) + p16(1) +
          p16(self.ch) + p32(self.sr) + p32(byteRate) + p16(self.ch * self.sw) +
          p16(self.sw * 8) + 'data' + p32(dataLen);
        iv.fs[self.path] = hdr + data;
        if(!iv.__binPaths) iv.__binPaths = {};
        iv.__binPaths[self.path] = 1;   // 二进制：落库按 latin1→base64
        if(iv.fsTouched){ iv.fsTouched[self.path] = iv.fs[self.path]; }
        return null;
      });
      this.__enter__ = new PyNative('__enter__', () => self);
      this.__exit__ = new PyNative('__exit__', () => { try { self.close.fn([]); } catch (e) { /* 忽略 */ } return null; });
    }

    N('open', (a) => {
      const path = txt(a[0]);
      const mode = a.length > 1 ? txt(a[1]) : 'rb';
      if(!path) throw new PyErr('ValueError', 'wave.open(path, mode)');
      if(mode.indexOf('w') >= 0){
        if(!iv.fs) iv.fs = {};
        return new WaveWrite(path);
      }
      if(iv.fs[path] === undefined) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + path + "'");
      return new WaveRead(path, String(iv.fs[path]));
    });
    N('openfp', (a) => m.ns.get('open').fn(a, {}));
    return m;
  },
  shutil(iv){
    const m = new PyModule('shutil');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('copy', (a) => {
      const src = pyStr(a[0]); const dst = pyStr(a[1]);
      if (iv.fs[src] === undefined) throw new PyErr('FileNotFoundError', "No such file: " + src);
      iv.fs[dst] = iv.fs[src]; return dst;
    });
    N('copy2', (a) => {
      const src = pyStr(a[0]); const dst = pyStr(a[1]);
      if (iv.fs[src] === undefined) throw new PyErr('FileNotFoundError', "No such file: " + src);
      iv.fs[dst] = iv.fs[src]; return dst;
    });
    // [v1.21.96] 真删助手：fs 键 + touched + 删除清单一起处理（同 os.markDel）
    const erase = (b) => {
      delete iv.fs[b];
      if(iv.fsTouched && iv.fsTouched.hasOwnProperty(b)) delete iv.fsTouched[b];
      if(iv.fsmt && iv.fsmt.hasOwnProperty(b)) delete iv.fsmt[b];
      if(!iv.fsDeleted) iv.fsDeleted = [];
      if(iv.fsDeleted.indexOf(b) < 0) iv.fsDeleted.push(b);
    };
    N('move', (a) => {
      const src = pyStr(a[0]); const dst = pyStr(a[1]);
      if (iv.fs[src] === undefined) throw new PyErr('FileNotFoundError', "No such file: " + src);
      iv.fs[dst] = iv.fs[src]; erase(src); return dst;
    });
    // [v1.21.96] 旧实现 `k.startsWith(path)`：删 '报告' 会把 '报告会/a.txt' 一起
    // 删掉（前缀陷阱），且不记删除清单 → 文件页那条下一轮又被预载回来。
    N('rmtree', (a) => {
      const b = String(pyStr(a[0]) == null ? '' : pyStr(a[0]))
        .replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
      if (b === '') throw new PyErr('OSError', '不允许删除工作区根目录');
      const pre = b + '/';
      const hits = Object.keys(iv.fs).filter((k) => k === b || k.indexOf(pre) === 0);
      if (!hits.length) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + b + "'");
      hits.forEach(erase);
      return null;
    });
    N('which', (a) => {
      const cmd = pyStr(a[0]);
      const paths = ['/usr/bin/' + cmd, '/bin/' + cmd, '/usr/local/bin/' + cmd];
      return paths[0];
    });
    N('disk_usage', (a) => {
      return { __pyobj__: true, total: 1073741824, used: 536870912, free: 536870912,
        _total: new PyNative('_total', () => 1073741824) };
    });
    return m;
  },
  pathlib(iv){
    const m = new PyModule('pathlib');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    function PathObj(path) {
      this.path = path;
      this.__pyobj__ = true;
      this.name = path.split('/').pop() || path;
      this.stem = this.name.replace(/\.[^.]+$/, '');
      this.suffix = this.name.includes('.') ? '.' + this.name.split('.').pop() : '';
      // [v1.21.45] parent 惰性构造——上游 eager new PathObj('/') 自指无限递归
      let parentCache = null;
      Object.defineProperty(this, 'parent', { get: () => {
        if(parentCache === null){
          const pp = path.split('/').slice(0, -1).join('/');
          parentCache = (pp === path || pp === '') ? new PathObj('.') : new PathObj(pp);
          if(pp === '') parentCache = new PathObj('.');
        }
        return parentCache;
      }, enumerable: true });
      this.exists = new PyNative('exists', () => iv.fs.hasOwnProperty(path));
      this.is_file = new PyNative('is_file', () => iv.fs.hasOwnProperty(path));
      // [v1.21.96] 旧实现恒 False（目录永远认不出来）；按有没有子键判断
      this.is_dir = new PyNative('is_dir', () => {
        const pre = path.replace(/\/+$/, '') + '/';
        for (const k of Object.keys(iv.fs)) if (k.indexOf(pre) === 0) return true;
        return false;
      });
      this.read_text = new PyNative('read_text', () => { if (iv.fs[path] === undefined) throw new PyErr('FileNotFoundError', path); return iv.fs[path]; });
      this.write_text = new PyNative('write_text', (args) => { iv.fs[path] = pyStr(args[0]); return pyStr(args[0]).length; });
      this.mkdir = new PyNative('mkdir', () => null);
      // [v1.21.96] 真删 + 不存在报错（旧版静默 return None，删没删看不出来）
      this.unlink = new PyNative('unlink', () => {
        const b = String(path).replace(/^\.\//, '').replace(/^\/+/, '');
        if (!iv.fs.hasOwnProperty(b)) throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + path + "'");
        delete iv.fs[b];
        if(iv.fsTouched && iv.fsTouched.hasOwnProperty(b)) delete iv.fsTouched[b];
        if(iv.fsmt && iv.fsmt.hasOwnProperty(b)) delete iv.fsmt[b];
        if(!iv.fsDeleted) iv.fsDeleted = [];
        if(iv.fsDeleted.indexOf(b) < 0) iv.fsDeleted.push(b);
        return null;
      });
      this.__truediv__ = new PyNative('__truediv__', (args) => new PathObj(path + '/' + pyStr(args[0])));
      this.__str__ = new PyNative('__str__', () => path);
    }
    N('Path', (a) => new PathObj(pyStr(a[0])));
    N('PurePath', (a) => new PathObj(pyStr(a[0])));
    N('PurePosixPath', (a) => new PathObj(pyStr(a[0])));
    N('PureWindowsPath', (a) => new PathObj(pyStr(a[0])));
    return m;
  },
  uuid(iv){
    const m = new PyModule('uuid');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    function uuid4hex() {
      const hex = '0123456789abcdef';
      let s = '';
      for (let i = 0; i < 32; i++) {
        if (i === 12) s += '4';
        else if (i === 16) s += hex[(Math.random() * 4) | 8];
        else s += hex[(Math.random() * 16) | 0];
      }
      return s;
    }
    function UUIDObj(hex) {
      this.__pyobj__ = true;
      this.hex = hex;
      this.bytes = '';
      for (let i = 0; i < hex.length; i += 2) this.bytes += String.fromCharCode(parseInt(hex.slice(i, i+2), 16));
      this.str = hex.slice(0,8) + '-' + hex.slice(8,12) + '-' + hex.slice(12,16) + '-' + hex.slice(16,20) + '-' + hex.slice(20);
      this.__str__ = new PyNative('__str__', () => this.str);
      this.__repr__ = new PyNative('__repr__', () => "UUID('" + this.str + "')");
    }
    N('uuid4', () => new UUIDObj(uuid4hex()));
    N('uuid1', () => new UUIDObj(uuid4hex()));
    N('uuid3', (a) => new UUIDObj(uuid4hex()));
    N('uuid5', (a) => new UUIDObj(uuid4hex()));
    N('UUID', (a) => new UUIDObj(pyStr(a[0]).replace(/-/g, '')));
    return m;
  },
  pprint(iv){
    const m = new PyModule('pprint');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('pprint', (a) => {
      const obj = a[0]; const width = a.length > 1 ? pyToNum(a[1]) : 80;
      let s;
      if (obj && obj.__pydict) {
        s = '{';
        const items = [...obj.m.values()];
        for (let i = 0; i < items.length; i++) { if (i) s += ', '; s += pyRepr(items[i][0], 1) + ': ' + pyRepr(items[i][1], 1); }
        s += '}';
      } else if (Array.isArray(obj)) {
        s = '[' + obj.map(x => typeof x === 'object' ? JSON.stringify(x) : pyStr(x)).join(', ') + ']';
      } else s = pyStr(obj);
      iv.out(s + '\n');
      return null;
    });
    N('pformat', (a) => {
      const obj = a[0]; const width = a.length > 1 ? pyToNum(a[1]) : 80;
      let s;
      if (obj && obj.__pydict) {
        s = '{';
        const items = [...obj.m.values()];
        for (let i = 0; i < items.length; i++) { if (i) s += ', '; s += pyRepr(items[i][0], 1) + ': ' + pyRepr(items[i][1], 1); }
        s += '}';
      } else if (Array.isArray(obj)) {
        s = '[' + obj.map(x => typeof x === 'object' ? JSON.stringify(x) : pyStr(x)).join(', ') + ']';
      } else s = pyStr(obj);
      return s;
    });
    return m;
  },
  decimal(iv){
    const m = new PyModule('decimal');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    function DecimalObj(v) {
      this.__pyobj__ = true;
      this.val = typeof v === 'number' ? v : parseFloat(pyStr(v));
      this.__add__ = new PyNative('__add__', (args) => new DecimalObj(this.val + (args[0] && args[0].__pyobj__ ? args[0].val : pyToNum(args[0]))));
      this.__sub__ = new PyNative('__sub__', (args) => new DecimalObj(this.val - (args[0] && args[0].__pyobj__ ? args[0].val : pyToNum(args[0]))));
      this.__mul__ = new PyNative('__mul__', (args) => new DecimalObj(this.val * (args[0] && args[0].__pyobj__ ? args[0].val : pyToNum(args[0]))));
      this.__truediv__ = new PyNative('__truediv__', (args) => new DecimalObj(this.val / (args[0] && args[0].__pyobj__ ? args[0].val : pyToNum(args[0]))));
      this.__str__ = new PyNative('__str__', () => String(this.val));
      this.__repr__ = new PyNative('__repr__', () => "Decimal('" + this.val + "')");
      this.__float__ = new PyNative('__float__', () => this.val);
      this.__int__ = new PyNative('__int__', () => Math.floor(this.val));
      // [v1.21.45] 相等/序比较（宿主 pyEq/ordCmp 走 __eq__/__lt__）
      this.__eq__ = new PyNative('__eq__', (args) => this.val === (args[0] && args[0].__pyobj__ && args[0].val !== undefined ? args[0].val : pyToNum(args[0])));
      this.__lt__ = new PyNative('__lt__', (args) => this.val < (args[0] && args[0].__pyobj__ && args[0].val !== undefined ? args[0].val : pyToNum(args[0])));
    }
    N('Decimal', (a) => new DecimalObj(a.length ? a[0] : 0));
    m.ns.set('MAX_PREC', 999999);
    m.ns.set('MIN_DECIMAL', null);
    m.ns.set('DecimalTuple', {__pyobj__: true});
    N('getcontext', () => ({ __pyobj__: true, prec: 28, rounding: 'ROUND_HALF_EVEN' }));
    return m;
  },
  fractions(iv){
    const m = new PyModule('fractions');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    function gcd(a, b) { a = Math.abs(a); b = Math.abs(b); while (b) { [a, b] = [b, a % b]; } return a || 1; }
    function FractionObj(num, den) {
      den = den || 1;
      if (den === 0) throw new PyErr('ZeroDivisionError', 'Fraction with zero denominator');
      const g = gcd(num, den);
      this.__pyobj__ = true;
      this.num = num / g * Math.sign(den);
      this.den = Math.abs(den) / g;
      this.numerator = this.num;
      this.denominator = this.den;
      this.__add__ = new PyNative('__add__', (args) => {
        const o = args[0] && args[0].__pyobj__ ? args[0] : new FractionObj(pyToNum(args[0]), 1);
        return new FractionObj(this.num * o.den + o.num * this.den, this.den * o.den);
      });
      this.__sub__ = new PyNative('__sub__', (args) => {
        const o = args[0] && args[0].__pyobj__ ? args[0] : new FractionObj(pyToNum(args[0]), 1);
        return new FractionObj(this.num * o.den - o.num * this.den, this.den * o.den);
      });
      this.__mul__ = new PyNative('__mul__', (args) => {
        const o = args[0] && args[0].__pyobj__ ? args[0] : new FractionObj(pyToNum(args[0]), 1);
        return new FractionObj(this.num * o.num, this.den * o.den);
      });
      this.__truediv__ = new PyNative('__truediv__', (args) => {
        const o = args[0] && args[0].__pyobj__ ? args[0] : new FractionObj(pyToNum(args[0]), 1);
        return new FractionObj(this.num * o.den, this.den * o.num);
      });
      this.__float__ = new PyNative('__float__', () => this.num / this.den);
      this.__int__ = new PyNative('__int__', () => Math.floor(this.num / this.den));
      this.__str__ = new PyNative('__str__', () => this.den === 1 ? String(this.num) : this.num + '/' + this.den);
      this.__repr__ = new PyNative('__repr__', () => "Fraction(" + this.num + ", " + this.den + ")");
      // [v1.21.45] 相等/序比较（交叉乘法避免浮点误差）
      const toFrac = (x) => (x && x.__pyobj__ && x.num !== undefined) ? x : {num: pyToNum(x), den: 1};
      this.__eq__ = new PyNative('__eq__', (args) => { const o = toFrac(args[0]); return this.num * o.den === o.num * this.den; });
      this.__lt__ = new PyNative('__lt__', (args) => { const o = toFrac(args[0]); return this.num * o.den < o.num * this.den; });
    }
    N('Fraction', (a) => {
      if (a.length === 1) {
        if (a[0] && a[0].__pyobj__) return new FractionObj(a[0].num, a[0].den);
        const s = pyStr(a[0]);
        if (s.includes('/')) { const [n, d] = s.split('/').map(Number); return new FractionObj(n, d); }
        // [v1.21.45] 小数串按位转分数（'0.5' → 1/2，非 0.5/1）
        const fv = parseFloat(s);
        if(Number.isInteger(fv)) return new FractionObj(fv, 1);
        const dec = (s.split('.')[1] || '').length;
        const den10 = Math.pow(10, dec);
        return new FractionObj(Math.round(fv * den10), den10);
      }
      return new FractionObj(pyToNum(a[0]), a.length > 1 ? pyToNum(a[1]) : 1);
    });
    return m;
  },
  glob(iv){
    const m = new PyModule('glob');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('glob', (a) => {
      const pattern = pyStr(a[0]);
      const base = pattern.replace(/[*?].*/, '');
      const rx = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      return Object.keys(iv.fs).filter(p => rx.test(p));
    });
    N('iglob', (a) => {
      const pattern = pyStr(a[0]);
      const rx = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      const matches = Object.keys(iv.fs).filter(p => rx.test(p));
      let idx = 0;
      return { __isiter: true, next(){
        if (idx >= matches.length) throw new StopIt();
        return matches[idx++];
      }};
    });
    return m;
  },
  fnmatch(iv){
    const m = new PyModule('fnmatch');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('fnmatch', (a) => {
      const name = pyStr(a[0]); const pat = pyStr(a[1]);
      const rx = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      return rx.test(name);
    });
    N('filter', (a) => {
      const names = Array.isArray(a[0]) ? a[0] : [a[0]]; const pat = pyStr(a[1]);
      const rx = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
      return names.filter(n => rx.test(pyStr(n)));
    });
    N('translate', (a) => {
      const pat = pyStr(a[0]);
      return '^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$';
    });
    return m;
  },
  platform(iv){
    const m = new PyModule('platform');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('platform', () => 'samjs-linux-x86_64');
    N('system', () => 'Linux');
    N('release', () => '6.6.0-samjs');
    N('version', () => '#1 SMP SamJS');
    N('machine', () => 'x86_64');
    N('processor', () => 'x86_64');
    N('python_version', () => '3.12.0');
    N('python_implementation', () => 'SamJS');
    N('uname', () => ({ __pyobj__: true, system: 'Linux', node: 'samjs', release: '6.6.0', version: '#1', machine: 'x86_64', processor: 'x86_64' }));
    return m;
  },
  logging(iv){
    const m = new PyModule('logging');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const levels = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40, CRITICAL: 50 };
    let currentLevel = 30;
    function logMsg(level, msg) {
      if (level >= currentLevel) {
        const names = {}; for (const [k, v] of Object.entries(levels)) names[v] = k;
        iv.errOut(names[level] + ':' + msg + '\n');
      }
    }
    function Logger(name) {
      this.__pyobj__ = true;
      this.name = name || 'root';
      this.debug = new PyNative('debug', (a) => { logMsg(10, pyStr(a[0])); return null; });
      this.info = new PyNative('info', (a) => { logMsg(20, pyStr(a[0])); return null; });
      this.warning = new PyNative('warning', (a) => { logMsg(30, pyStr(a[0])); return null; });
      this.error = new PyNative('error', (a) => { logMsg(40, pyStr(a[0])); return null; });
      this.critical = new PyNative('critical', (a) => { logMsg(50, pyStr(a[0])); return null; });
      this.setLevel = new PyNative('setLevel', (a) => { currentLevel = pyToNum(a[0]); return null; });
    }
    N('getLogger', (a) => new Logger(a.length ? pyStr(a[0]) : 'root'));
    N('basicConfig', (a) => null);
    N('debug', (a) => { logMsg(10, pyStr(a[0])); return null; });
    N('info', (a) => { logMsg(20, pyStr(a[0])); return null; });
    N('warning', (a) => { logMsg(30, pyStr(a[0])); return null; });
    N('error', (a) => { logMsg(40, pyStr(a[0])); return null; });
    N('critical', (a) => { logMsg(50, pyStr(a[0])); return null; });
    m.ns.set('DEBUG', 10);
    m.ns.set('INFO', 20);
    m.ns.set('WARNING', 30);
    m.ns.set('ERROR', 40);
    m.ns.set('CRITICAL', 50);
    m.ns.set('NOTSET', 0);
    return m;
  },
  argparse(iv){
    const m = new PyModule('argparse');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('ArgumentParser', (a, kw0) => {
      // [v1.21.45] kwargs 在 kw 参数（引擎 evalCall 收进 kw dict，不占 a[0]）
      kw0 = kw0 || {};
      const progName = kw0.prog ? pyStr(kw0.prog) : 'prog';
      const args = {};
      const obj = {
        __pyobj__: true,
        add_argument: new PyNative('add_argument', (args2, kw2) => {
          const raw = pyStr(args2[0]);
          const name = raw.replace(/^--?/, '').replace(/-/g, '_');
          kw2 = kw2 || {};
          args[name] = { default: kw2.default !== undefined ? kw2.default : null,
            type: kw2.type || null, help: kw2.help ? pyStr(kw2.help) : '',
            action: kw2.action || null, positional: !raw.startsWith('-'),
            required: !!kw2.required, choices: kw2.choices || null, nargs: kw2.nargs || null };
          return null;
        }),
        // [v1.21.45] 真解析：--opt val / --opt=val / 位置参数 / store_true / type 转换
        parse_args: new PyNative('parse_args', (a2) => {
          const argv = a2.length ? collectIter(iv, a2[0], 0).map(pyStr) : iv.argv.slice(1);
          const ns = { __pyobj__: true };
          for (const [k, v] of Object.entries(args)) ns[k] = v.default;
          const posNames = Object.keys(args).filter(k => args[k].positional);
          let pi = 0;
          const conv = (spec, s) => {
            if (!spec.type) return s;
            try { return callValue(spec.type, [s], {}, 0); } catch(eC){ return s; }
          };
          for (let i2 = 0; i2 < argv.length; i2++) {
            const tok = argv[i2];
            if (tok.startsWith('--') || (tok.startsWith('-') && tok.length > 1 && !/^-[0-9.]/.test(tok))) {
              let key = tok.replace(/^--?/, '').replace(/-/g, '_'), val = null, hasVal = false;
              const eq = key.indexOf('=');
              if (eq >= 0) { val = key.slice(eq + 1); key = key.slice(0, eq); hasVal = true; }
              const spec = args[key];
              if (!spec) throw new PyErr('SystemExit', 'unrecognized arguments: ' + tok);
              if (spec.action === 'store_true') { ns[key] = true; continue; }
              if (spec.action === 'store_false') { ns[key] = false; continue; }
              if (!hasVal) { if (i2 + 1 >= argv.length) throw new PyErr('SystemExit', 'argument ' + tok + ': expected one argument'); val = argv[++i2]; }
              ns[key] = conv(spec, val);
            } else if (pi < posNames.length) {
              const key = posNames[pi++];
              ns[key] = conv(args[key], tok);
            }
          }
          for (const k of posNames.slice(pi)) if (args[k].required || ns[k] === null) throw new PyErr('SystemExit', 'the following arguments are required: ' + k);
          return ns;
        }),
        parse_known_args: new PyNative('parse_known_args', (a2) => new Tup([callValue(obj.parse_args, a2, {}, 0), []])),
      };
      return obj;
    });
    // [v1.21.45] 真异常类（except Exception 类对象匹配走 cls.base 链）
    m.ns.set('ArgumentTypeError', (() => {
      const c = new PyClass('ArgumentTypeError', null); c.builtinExc = true;
      try { const ex = iv.builtinsEnv && iv.builtinsEnv.get('Exception'); if(ex && ex.__pyclass) c.base = ex; } catch(eB){}
      return c;
    })());
    return m;
  },
  array(iv){
    const m = new PyModule('array');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('array', (a) => {
      const typeCode = pyStr(a[0]);
      const init = a.length > 1 ? (Array.isArray(a[1]) ? a[1] : collectIter(iv, a[1], 0)) : [];
      const obj = {
        __pyobj__: true,
        typecode: typeCode,
        _data: init.map(x => pyToNum(x)),
        append: new PyNative('append', (args) => { obj._data.push(pyToNum(args[0])); return null; }),
        extend: new PyNative('extend', (args) => { const items = Array.isArray(args[0]) ? args[0] : collectIter(iv, args[0], 0); obj._data.push(...items.map(pyToNum)); return null; }),
        insert: new PyNative('insert', (args) => { obj._data.splice(pyToNum(args[0]), 0, pyToNum(args[1])); return null; }),
        pop: new PyNative('pop', (args) => { const i = args.length ? pyToNum(args[0]) : obj._data.length - 1; return obj._data.splice(i, 1)[0]; }),
        remove: new PyNative('remove', (args) => { const v = pyToNum(args[0]); const i = obj._data.indexOf(v); if (i >= 0) obj._data.splice(i, 1); return null; }),
        reverse: new PyNative('reverse', () => { obj._data.reverse(); return null; }),
        tolist: new PyNative('tolist', () => obj._data.slice()),
        __len__: () => obj._data.length,
        __getitem__: (i) => { const n2 = obj._data.length; let j = pyToNum(i); if(j < 0) j += n2; if(j < 0 || j >= n2) throw new PyErr('IndexError', 'array index out of range'); return obj._data[j]; },
        __iter__: () => { let idx = 0; return { __isiter: true, next(){ if (idx >= obj._data.length) throw new StopIt(); return obj._data[idx++]; } }; },
        __str__: () => 'array(' + JSON.stringify(typeCode) + ', ' + JSON.stringify(obj._data) + ')',
      };
      return obj;
    });
    return m;
  },
  socket(iv){
    const m = new PyModule('socket');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('AF_INET', 2);
    m.ns.set('SOCK_STREAM', 1);
    m.ns.set('SOCK_DGRAM', 2);
    m.ns.set('SOL_SOCKET', 0xFFFF);
    m.ns.set('SO_REUSEADDR', 0x0004);
    N('socket', (a) => {
      const obj = {
        __pyobj__: true,
        connect: new PyNative('connect', (args) => { throw new PyErr('OSError', 'socket: SamJS 环境不支持网络连接'); }),
        send: new PyNative('send', () => { throw new PyErr('OSError', 'socket: not supported'); }),
        recv: new PyNative('recv', () => { throw new PyErr('OSError', 'socket: not supported'); }),
        close: new PyNative('close', () => null),
        bind: new PyNative('bind', () => null),
        listen: new PyNative('listen', () => null),
        accept: new PyNative('accept', () => { throw new PyErr('OSError', 'socket: not supported'); }),
      };
      return obj;
    });
    N('gethostname', () => 'samjs');
    N('gethostbyname', (a) => '127.0.0.1');
    return m;
  },
  subprocess(iv){
    const m = new PyModule('subprocess');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('run', (a) => {
      const cmd = Array.isArray(a[0]) ? a[0].map(pyStr).join(' ') : pyStr(a[0]);
      return { __pyobj__: true, returncode: 0, stdout: '', stderr: '', args: cmd };
    });
    N('Popen', (a) => {
      const cmd = Array.isArray(a[0]) ? a[0].map(pyStr).join(' ') : pyStr(a[0]);
      return {
        __pyobj__: true,
        communicate: new PyNative('communicate', () => new Tup(['', ''])),
        wait: new PyNative('wait', () => 0),
        poll: new PyNative('poll', () => 0),
        kill: new PyNative('kill', () => null),
        terminate: new PyNative('terminate', () => null),
      };
    });
    N('call', (a) => 0);
    N('check_call', (a) => 0);
    N('check_output', (a) => '');
    m.ns.set('PIPE', -1);
    m.ns.set('STDOUT', -2);
    m.ns.set('DEVNULL', -3);
    return m;
  },
  urllib(iv){
    const m = new PyModule('urllib');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // urllib.parse submodule
    const parseMod = new PyModule('parse');
    const NP = (n2, f2) => parseMod.ns.set(n2, new PyNative(n2, f2));
    NP('quote', (a) => encodeURIComponent(pyStr(a[0])).replace(/%20/g, '+'));
    NP('quote_plus', (a) => encodeURIComponent(pyStr(a[0])).replace(/%20/g, '+'));
    NP('unquote', (a) => decodeURIComponent(pyStr(a[0]).replace(/\+/g, ' ')));
    NP('unquote_plus', (a) => decodeURIComponent(pyStr(a[0]).replace(/\+/g, ' ')));
    NP('urlencode', (a) => {
      const params = a[0] && a[0].__pydict ? [...a[0].m.values()] : (Array.isArray(a[0]) ? a[0] : (a[0] && a[0].__tup ? a[0].a : []));
      return params.map(([k, v]) => encodeURIComponent(pyStr(k)) + '=' + encodeURIComponent(pyStr(v))).join('&');
    });
    NP('urlparse', (a) => {
      const url = pyStr(a[0]);
      const m2 = url.match(/^(?:(\w+):\/\/)?([^\/]+)?(\/[^?]*)?(?:\?([^#]*))?(?:#(.*))?$/);
      return { __pyobj__: true, scheme: m2[1]||'', netloc: m2[2]||'', path: m2[3]||'', query: m2[4]||'', fragment: m2[5]||'', params: '' };
    });
    NP('parse_qs', (a) => {
      const qs = pyStr(a[0]); const d = new PyDict();
      // [v1.21.45] PyDict 无 .set 方法——直写 m；同键多值累积成 list（CPython 语义）
      for (const pair of qs.split('&')) {
        if(!pair) continue;
        const eq = pair.indexOf('=');
        const k = decodeURIComponent((eq < 0 ? pair : pair.slice(0, eq)).replace(/\+/g, ' '));
        const v = decodeURIComponent((eq < 0 ? '' : pair.slice(eq + 1)).replace(/\+/g, ' '));
        if(!k) continue;
        const h = hashKey(k);
        if(d.m.has(h)) d.m.get(h)[1].push(v); else d.m.set(h, [k, [v]]);
      }
      return d;
    });
    NP('parse_qsl', (a) => {
      const qs = pyStr(a[0]);
      return qs.split('&').filter(p => p).map(p => { const [k, v] = p.split('='); return new Tup([decodeURIComponent(k), decodeURIComponent(v || '')]); });
    });
    NP('urljoin', (a) => {
      const base = pyStr(a[0]); const url = pyStr(a[1]);
      if (url.startsWith('http://') || url.startsWith('https://')) return url;
      if (url.startsWith('/')) { const m2 = base.match(/^(https?:\/\/[^\/]+)/); return m2 ? m2[1] + url : url; }
      const m2 = base.match(/^(.*\/)[^\/]*$/); return m2 ? m2[1] + url : url;
    });
    m.ns.set('parse', parseMod);
    // urllib.error submodule
    const errMod = new PyModule('error');
    // [v1.21.45] 真异常类：URLError ⊂ OSError、HTTPError ⊂ URLError（cls.base 链）
    const mkExc = (nm, baseNm) => {
      const c = new PyClass(nm, null); c.builtinExc = true;
      try { const b2 = iv.builtinsEnv && iv.builtinsEnv.get(baseNm); if(b2 && b2.__pyclass) c.base = b2; } catch(eB){}
      return c;
    };
    const urlErrCls = mkExc('URLError', 'OSError');
    const httpErrCls = mkExc('HTTPError', 'URLError'); httpErrCls.base = urlErrCls;
    errMod.ns.set('URLError', urlErrCls);
    errMod.ns.set('HTTPError', httpErrCls);
    m.ns.set('error', errMod);
    // urllib.request submodule
    // [v1.21.55] 桥到 requests 中继（此前直接抛 URLError，urllib 系代码全废）
    const reqMod = new PyModule('request');
    const NR = (n2, f2) => reqMod.ns.set(n2, new PyNative(n2, f2));
    const reqBridge = (meth, args, kw) => {
      const fac = globalThis.__pyModules && globalThis.__pyModules.requests;
      if(!fac) throw new PyErr('URLError', 'urllib.request: 网络桥未注入（requests 不可用）');
      const rm = fac(iv);
      const f = rm.ns.get(meth);
      if(!f) throw new PyErr('URLError', 'urllib.request: 中继不支持 ' + meth);
      return f.fn ? f.fn(args, kw || {}) : callValue(f, args, kw || {}, 0);
    };
    const wrapResp = (resp) => {
      if(!resp) throw new PyErr('URLError', 'urllib.request: 空响应');
      const o = {__pyobj__: true, status: resp.status_code, headers: resp.headers,
                 url: resp.url, text: resp.text, reason: resp.reason || 'OK'};
      o.read = new PyNative('read', () => (resp.text === undefined ? '' : String(resp.text)));
      o.getcode = new PyNative('getcode', () => resp.status_code);
      o.geturl = new PyNative('geturl', () => resp.url);
      o.info = new PyNative('info', () => resp.headers);
      o.close = new PyNative('close', () => null);
      o.__enter__ = new PyNative('__enter__', () => o);
      o.__exit__ = new PyNative('__exit__', () => false);
      return o;
    };
    NR('urlopen', (a, kw) => {
      const target = a[0];
      const url = (target && target.__pyobj__ && target.url) ? target.url : pyStr(target);
      const hdrs = (target && target.__pyobj__ && target.headers) ? {headers: target.headers} : {};
      const data = (target && target.__pyobj__ && target.data) ? target.data : (a.length > 1 ? a[1] : null);
      const method = (kw && kw.method) || (data ? 'post' : (target && target.__pyobj__ && target.method) || 'get');
      const args = [url];
      if(data !== null && data !== undefined) args.push(data);
      return wrapResp(reqBridge(String(method).toLowerCase(), args, hdrs));
    });
    NR('urlretrieve', (a, kw) => {
      const r = wrapResp(reqBridge('get', [pyStr(a[0])], {}));
      if(a.length > 1) iv.fs[String(a[1])] = r.text;
      return new Tup([pyStr(a[1] === undefined ? '' : a[1]), r.headers]);
    });
    NR('Request', (a, kw) => ({
      __pyobj__: true, url: pyStr(a[0]),
      headers: kw && kw.headers && kw.headers.__pydict ? Object.fromEntries([...kw.headers.m.values()].map(([k, v]) => [String(k), pyStr(v)])) : (kw && kw.headers) || {},
      data: (kw && kw.data !== undefined) ? kw.data : (a.length > 1 ? a[1] : null),
      method: (kw && kw.method) || 'GET'
    }));
    m.ns.set('request', reqMod);
    return m;
  },
  xml(iv){
    const m = new PyModule('xml');
    // xml.etree.ElementTree submodule
    const etMod = new PyModule('etree.ElementTree');
    const NE = (n2, f2) => etMod.ns.set(n2, new PyNative(n2, f2));
    function ElementObj(tag, attrib) {
      this.__pyobj__ = true;
      this.tag = tag;
      this.attrib = attrib && attrib.__pydict ? Object.fromEntries([...attrib.m.values()]) : {};
      this.text = null;
      this.tail = null;
      this._children = [];
      this.append = new PyNative('append', (args) => { this._children.push(args[0]); return null; });
      this.extend = new PyNative('extend', (args) => { const items = Array.isArray(args[0]) ? args[0] : []; this._children.push(...items); return null; });
      this.find = new PyNative('find', (args) => {
        const path = pyStr(args[0]);
        return this._children.find(c => c && c.tag === path) || null;
      });
      this.findall = new PyNative('findall', (args) => {
        const path = pyStr(args[0]);
        return this._children.filter(c => c && c.tag === path);
      });
      this.get = new PyNative('get', (args) => { const k = pyStr(args[0]); return this.attrib[k] || null; });
      this.set = new PyNative('set', (args) => { this.attrib[pyStr(args[0])] = pyStr(args[1]); return null; });
      this.__iter__ = () => { let idx = 0; const kids = this._children; return { __isiter: true, next(){ if (idx >= kids.length) throw new StopIt(); return kids[idx++]; } }; };
      this.__len__ = () => this._children.length;
    }
    NE('Element', (a) => new ElementObj(pyStr(a[0]), a.length > 1 ? a[1] : null));
    NE('SubElement', (a) => {
      const parent = a[0]; const tag = pyStr(a[1]);
      const child = new ElementObj(tag, a.length > 2 ? a[2] : null);
      if (parent && parent._children) parent._children.push(child);
      return child;
    });
    NE('parse', (a) => {
      const filename = pyStr(a[0]);
      const data = iv.fs[filename];
      if (!data) throw new PyErr('FileNotFoundError', filename);
      // Simple XML parser
      const root = new ElementObj('root');
      const tagRegex = /<(\w+)([^>]*)>([\s\S]*?)<\/\1>/g;
      let m2;
      while ((m2 = tagRegex.exec(data)) !== null) {
        const el = new ElementObj(m2[1]);
        const attrStr = m2[2];
        const attrRegex = /(\w+)="([^"]*)"/g; let am;
        while ((am = attrRegex.exec(attrStr)) !== null) el.attrib[am[1]] = am[2];
        el.text = m2[3].trim();
        root._children.push(el);
      }
      return { __pyobj__: true, getroot: new PyNative('getroot', () => root) };
    });
    NE('fromstring', (a) => {
      const data = pyStr(a[0]);
      const m2 = data.match(/<(\w+)([^>]*)>([\s\S]*?)<\/\1>/);
      if (!m2) return new ElementObj('root');
      const el = new ElementObj(m2[1]);
      const attrRegex = /(\w+)="([^"]*)"/g; let am;
      while ((am = attrRegex.exec(m2[2])) !== null) el.attrib[am[1]] = am[2];
      el.text = m2[3].trim();
      return el;
    });
    NE('tostring', (a) => {
      const el = a[0]; if (!el || !el.tag) return '';
      let attrs = Object.keys(el.attrib).map(k => ' ' + k + '="' + el.attrib[k] + '"').join('');
      let inner = el.text || '';
      for (const c of (el._children || [])) {
        let ca = Object.keys(c.attrib || {}).map(k => ' ' + k + '="' + c.attrib[k] + '"').join('');
        inner += '<' + c.tag + ca + '>' + (c.text || '') + '</' + c.tag + '>';
      }
      return '<' + el.tag + attrs + '>' + inner + '</' + el.tag + '>';
    });
    // [v1.21.45] dump 真输出（上游废码恒打印空串）
    NE('dump', (a) => { iv.out(pyStr(callValue(etMod.ns.get('tostring'), [a[0]], {}, 0))); return null; });
    // [v1.21.45] xml.etree.ElementTree 三级命名空间（上游 ns 键错挂）
    const etreeMod = new PyModule('etree');
    etreeMod.ns.set('ElementTree', etMod);
    m.ns.set('etree', etreeMod);
    m.ns.set('dom', new PyModule('dom'));
    return m;
  },
  configparser(iv){
    const m = new PyModule('configparser');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    function ConfigParserObj() {
      this.__pyobj__ = true;
      this._sections = {};
      this.read = new PyNative('read', (args) => {
        const filename = pyStr(args[0]);
        const data = iv.fs[filename];
        if (!data) return [];
        let curSection = null;
        for (const line of data.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
          if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
            curSection = trimmed.slice(1, -1);
            this._sections[curSection] = {};
          } else if (curSection && trimmed.includes('=')) {
            const [k, ...v] = trimmed.split('='); this._sections[curSection][k.trim()] = v.join('=').trim();
          }
        }
        return [filename];
      });
      this.sections = new PyNative('sections', () => Object.keys(this._sections));
      this.get = new PyNative('get', (args) => {
        const section = pyStr(args[0]); const key = pyStr(args[1]);
        if (!this._sections[section]) throw new PyErr('NoSectionError', section);
        if (!(key in this._sections[section])) throw new PyErr('NoOptionError', key);
        return this._sections[section][key];
      });
      // [v1.21.45] this.get 是 PyNative 不可直调——callValue 走统一调用路径
      this.getint = new PyNative('getint', (args) => parseInt(pyStr(callValue(this.get, [args[0], args[1]], {}, 0)), 10));
      this.getfloat = new PyNative('getfloat', (args) => parseFloat(pyStr(callValue(this.get, [args[0], args[1]], {}, 0))));
      this.getboolean = new PyNative('getboolean', (args) => /^(true|yes|1|on)$/i.test(pyStr(callValue(this.get, [args[0], args[1]], {}, 0))));
      this.has_section = new PyNative('has_section', (args) => pyStr(args[0]) in this._sections);
      this.has_option = new PyNative('has_option', (args) => {
        const s = pyStr(args[0]); const k = pyStr(args[1]);
        return s in this._sections && k in this._sections[s];
      });
      this.set = new PyNative('set', (args) => {
        const section = pyStr(args[0]); const key = pyStr(args[1]); const val = pyStr(args[2]);
        if (!this._sections[section]) this._sections[section] = {};
        this._sections[section][key] = val; return null;
      });
      this.add_section = new PyNative('add_section', (args) => {
        const s = pyStr(args[0]); if (!(s in this._sections)) this._sections[s] = {}; return null;
      });
      this.options = new PyNative('options', (args) => Object.keys(this._sections[pyStr(args[0])] || {}));
      this.items = new PyNative('items', (args) => {
        const s = pyStr(args[0]);
        return Object.entries(this._sections[s] || {}).map(([k, v]) => new Tup([k, v]));
      });
      this.write = new PyNative('write', (args) => {
        const filename = pyStr(args[0]); let out = '';
        for (const [section, opts] of Object.entries(this._sections)) {
          out += '[' + section + ']\n';
          for (const [k, v] of Object.entries(opts)) out += k + ' = ' + v + '\n';
          out += '\n';
        }
        iv.fs[filename] = out; return null;
      });
    }
    N('ConfigParser', () => new ConfigParserObj());
    // [v1.21.45] 真异常类（except configparser.NoSectionError 类对象匹配）
    const mkExc2 = (nm) => {
      const c = new PyClass(nm, null); c.builtinExc = true;
      try { const b2 = iv.builtinsEnv && iv.builtinsEnv.get('Exception'); if(b2 && b2.__pyclass) c.base = b2; } catch(eB){}
      return c;
    };
    m.ns.set('NoSectionError', mkExc2('NoSectionError'));
    m.ns.set('NoOptionError', mkExc2('NoOptionError'));
    m.ns.set('Error', mkExc2('Error'));
    return m;
  },
  select(iv){
    const m = new PyModule('select');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('select', (a) => new Tup([[], [], []]));
    N('poll', () => ({ __pyobj__: true, register: new PyNative('register', () => null), unregister: new PyNative('unregister', () => null), poll: new PyNative('poll', () => []) }));
    return m;
  },
  signal(iv){
    const m = new PyModule('signal');
    m.ns.set('SIGINT', 2);
    m.ns.set('SIGTERM', 15);
    m.ns.set('SIGKILL', 9);
    m.ns.set('SIGSEGV', 11);
    m.ns.set('SIGABRT', 6);
    m.ns.set('SIGALRM', 14);
    m.ns.set('SIGCHLD', 17);
    m.ns.set('SIGUSR1', 10);
    m.ns.set('SIGUSR2', 12);
    m.ns.set('SIG_IGN', 1);
    m.ns.set('SIG_DFL', 0);
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('signal', (a) => null);
    N('alarm', (a) => 0);
    return m;
  },
  threading(iv){
    const m = new PyModule('threading');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('Thread', (a, kw) => {
      // [v1.21.45] Thread(target=f, args=(...)) kwargs 在 kw 参数
      kw = kw || {};
      const target = kw.target !== undefined ? kw.target : (a.length ? a[0] : null);
      const args_list = kw.args !== undefined ? (kw.args.__tup ? kw.args.a : (Array.isArray(kw.args) ? kw.args : [])) : [];
      const obj = {
        __pyobj__: true,
        start: new PyNative('start', () => { if (target) { try { callValue(target, args_list, {}, 0); } catch(e) {} } return null; }),
        run: new PyNative('run', () => { if (target) { try { callValue(target, args_list, {}, 0); } catch(e) {} } return null; }),
        join: new PyNative('join', () => null),
        is_alive: new PyNative('is_alive', () => false),
        daemon: false,
        name: 'Thread-1',
      };
      return obj;
    });
    // [v1.21.45] 箭头函数 this 非锁对象——闭包 obj 引用（with lock as l 需返回锁自身）
    const mkLock = () => {
      let locked = false;
      const obj = {
        __pyobj__: true,
        acquire: new PyNative('acquire', () => { locked = true; return true; }),
        release: new PyNative('release', () => { locked = false; return null; }),
        __enter__: new PyNative('__enter__', () => obj),
        __exit__: new PyNative('__exit__', () => { locked = false; return false; }),
        locked: new PyNative('locked', () => locked),
      };
      return obj;
    };
    N('Lock', () => mkLock());
    N('RLock', () => mkLock());
    N('Event', () => ({
      __pyobj__: true,
      set: new PyNative('set', () => null),
      clear: new PyNative('clear', () => null),
      wait: new PyNative('wait', () => true),
      is_set: new PyNative('is_set', () => false),
    }));
    N('Semaphore', (a) => ({
      __pyobj__: true,
      acquire: new PyNative('acquire', () => true),
      release: new PyNative('release', () => null),
    }));
    N('current_thread', () => ({ __pyobj__: true, name: 'MainThread', ident: 1, daemon: false }));
    N('active_count', () => 1);
    N('enumerate', () => []);
    m.ns.set('TIMEOUT_MAX', 2**31 - 1);
    return m;
  },
  multiprocessing(iv){
    const m = new PyModule('multiprocessing');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('Process', (a) => ({
      __pyobj__: true,
      start: new PyNative('start', () => null),
      join: new PyNative('join', () => null),
      is_alive: new PyNative('is_alive', () => false),
      terminate: new PyNative('terminate', () => null),
    }));
    N('Queue', () => ({
      __pyobj__: true,
      put: new PyNative('put', (args) => null),
      get: new PyNative('get', () => null),
      empty: new PyNative('empty', () => true),
    }));
    N('Lock', () => ({
      __pyobj__: true,
      acquire: new PyNative('acquire', () => true),
      release: new PyNative('release', () => null),
    }));
    N('Pool', (a) => ({
      __pyobj__: true,
      map: new PyNative('map', (args) => Array.isArray(args[1]) ? args[1] : []),
      apply: new PyNative('apply', (args) => null),
      close: new PyNative('close', () => null),
      join: new PyNative('join', () => null),
    }));
    N('cpu_count', () => 1);
    N('current_process', () => ({ __pyobj__: true, name: 'MainProcess', pid: 1 }));
    return m;
  },
  secrets(iv){
    const m = new PyModule('secrets');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('token_bytes', (a) => {
      const n2 = a.length ? pyToNum(a[0]) : 32;
      const b = []; for (let i = 0; i < n2; i++) b.push(Math.floor(Math.random() * 256));
      return new PyBytes(b);
    });
    N('token_hex', (a) => {
      const n2 = a.length ? pyToNum(a[0]) : 32;
      let s = ''; for (let i = 0; i < n2; i++) s += Math.floor(Math.random() * 256).toString(16).padStart(2, '0');
      return s;
    });
    N('token_urlsafe', (a) => {
      const n2 = a.length ? pyToNum(a[0]) : 32;
      let s = ''; for (let i = 0; i < n2; i++) s += Math.floor(Math.random() * 256).toString(36);
      return s;
    });
    N('choice', (a) => {
      const seq = Array.isArray(a[0]) ? a[0] : collectIter(iv, a[0], 0);
      return seq[Math.floor(Math.random() * seq.length)];
    });
    N('randbelow', (a) => Math.floor(Math.random() * pyToNum(a[0])));
    return m;
  },
  calendar(iv){
    const m = new PyModule('calendar');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    N('isleap', (a) => { const y = pyToNum(a[0]); return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; });
    N('leapdays', (a) => { const y1 = pyToNum(a[0]); const y2 = pyToNum(a[1]); let c = 0; for (let y = y1; y < y2; y++) if ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) c++; return c; });
    // [v1.21.45] 上游 Zeller 变体公式错——Date.getDay 归一（周一=0）
    N('weekday', (a) => { const y = pyToNum(a[0]); const mo = pyToNum(a[1]); const d = pyToNum(a[2]); const dt = new Date(y, mo - 1, d); if(y >= 0 && y < 100) dt.setFullYear(y); return (dt.getDay() + 6) % 7; });
    N('month_name', (a) => a.length ? monthNames[pyToNum(a[0])-1] : monthNames);
    N('day_name', () => dayNames);
    N('monthrange', (a) => { const y = pyToNum(a[0]); const mo = pyToNum(a[1]); const dt = new Date(y, mo - 1, 1); if(y >= 0 && y < 100) dt.setFullYear(y); const first = (dt.getDay() + 6) % 7; const days = mo === 2 && ((y%4===0&&y%100!==0)||y%400===0) ? 29 : monthDays[mo-1]; return new Tup([first, days]); });
    N('timegm', (a) => { return Math.floor(Date.now() / 1000); });
    return m;
  },
  dataclasses(iv){
    const m = new PyModule('dataclasses');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('field', (a, kw) => {
      const spec = {__dcfield: true, default: kw && kw.default !== undefined ? kw.default : (a.length ? a[0] : undefined), default_factory: kw && kw.default_factory ? kw.default_factory : null};
      return spec;
    });
    N('dataclass', (a, kw) => {
      const cls = a[0];
      if(!(cls && cls.__pyclass)) return cls;
      cls.__dataclass__ = true;
      // [v1.21.45] 上游只打标记——P(3,4) 报 takes no arguments。
      // 真生成：字段=类体 ns 中的非函数非 dunder 项（注解赋值 x: int = 1
      // 解析后就是普通赋值），default_factory 经 field() spec 展开。
      if(cls.ns.has('__init__') && cls.ns.get('__init__').__dcgen) return cls;
      const fields = [];
      for(const [k2, v2] of cls.ns){
        if(k2.startsWith('__')) continue;
        if(v2 instanceof PyFunc || v2 instanceof PyNative || (v2 && v2.__pyclass)) continue;
        fields.push({name: k2, dflt: v2});
      }
      cls.__dcfields__ = fields;
      const init = new PyNative('__init__', (args, kw2) => {
        const inst = args[0];
        kw2 = kw2 || {};
        for(let i = 0; i < fields.length; i++){
          const f = fields[i];
          let v = args.length > i + 1 ? args[i + 1] : (kw2[f.name] !== undefined ? kw2[f.name] : f.dflt);
          if(v && v.__dcfield && v.default_factory) v = callValue(v.default_factory, [], {}, 0);
          else if(v && v.__dcfield) v = v.default !== undefined ? v.default : null;
          inst.attrs.set(f.name, v);
        }
        return null;
      });
      init.__dcgen = true;
      cls.ns.set('__init__', init);
      if(!cls.ns.has('__repr__')) cls.ns.set('__repr__', new PyNative('__repr__', (args) => cls.name + '(' + fields.map((f) => f.name + '=' + pyRepr(args[0].attrs.get(f.name), 1)).join(', ') + ')'));
      if(!cls.ns.has('__eq__')) cls.ns.set('__eq__', new PyNative('__eq__', (args) => {
        const o = args[1];
        if(!(o && o.__pyinst && o.cls === args[0].cls)) return false;
        return fields.every((f) => pyEq(args[0].attrs.get(f.name), o.attrs.get(f.name)));
      }));
      return cls;
    });
    N('make_dataclass', (a) => {
      const clsName = pyStr(a[0]);
      const specs = collectIter(iv, a[1], 0);
      const cls = new PyClass(clsName);
      const fields = specs.map((sp) => {
        if(typeof sp === 'string') return {name: sp, dflt: undefined};
        const arr = sp && sp.__tup ? sp.a : (Array.isArray(sp) ? sp : null);
        if(!arr) throw new PyErr('TypeError', 'make_dataclass: 字段必须是 str 或 (name, type[, default])');
        return {name: pyStr(arr[0]), dflt: arr.length > 2 ? arr[2] : undefined};
      });
      cls.ns.set('__init__', new PyNative('__init__', (args, kw) => {
        const inst = args[0];
        for(let i = 0; i < fields.length; i++){
          const f = fields[i];
          let v = args.length > i + 1 ? args[i + 1] : (kw && kw[f.name] !== undefined ? kw[f.name] : (f.dflt !== undefined ? f.dflt : null));
          if(v && v.__dcfield && v.default_factory) v = callValue(v.default_factory, [], {}, 0);
          else if(v && v.__dcfield) v = v.default !== undefined ? v.default : null;
          inst.attrs.set(f.name, v);
        }
        return null;
      }));
      cls.ns.set('__repr__', new PyNative('__repr__', (args) => clsName + '(' + fields.map((f) => f.name + '=' + pyRepr(args[0].attrs.get(f.name), 1)).join(', ') + ')'));
      cls.ns.set('__eq__', new PyNative('__eq__', (args) => {
        const o = args[1];
        if(!(o && o.__pyinst && o.cls === args[0].cls)) return false;
        return fields.every((f) => pyEq(args[0].attrs.get(f.name), o.attrs.get(f.name)));
      }));
      return cls;
    });
    N('fields', (a) => {
      const cls = a[0]; const c = cls && cls.__pyinst ? cls.cls : cls;
      const fs2 = (c && c.__dcfields__) || [];
      return fs2.map((f) => ({__pyobj__: true, name: f.name, default: f.dflt === undefined ? null : f.dflt}));
    });
    N('asdict', (a) => {
      const inst = a[0];
      const d = new PyDict();
      if(inst && inst.attrs) for(const [k2, v] of inst.attrs) d.m.set(hashKey(k2), [k2, v]);
      return d;
    });
    N('astuple', (a) => { const inst = a[0]; return new Tup(inst && inst.attrs ? [...inst.attrs.values()] : []); });
    N('replace', (a, kw) => {
      const inst = a[0];
      const out = new PyInstance(inst.cls);
      for(const [k2, v] of inst.attrs) out.attrs.set(k2, v);
      if(kw) for(const k2 of Object.keys(kw)) out.attrs.set(k2, kw[k2]);
      return out;
    });
    N('is_dataclass', (a) => { const x = a[0]; const c = x && x.__pyinst ? x.cls : x; return !!(c && c.__pyclass && c.__dataclass__); });
    return m;
  },
  contextlib(iv){
    const m = new PyModule('contextlib');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // suppress: 吞掉指定类型异常的上下文管理器
    const suppressCls = new PyClass('_suppress');
    suppressCls.ns.set('__init__', new PyNative('__init__', (a) => { a[0].attrs.set('types', a.slice(1)); return null; }));
    suppressCls.ns.set('__enter__', new PyNative('__enter__', () => null));
    suppressCls.ns.set('__exit__', new PyNative('__exit__', (a) => {
      const self = a[0], et = a[1];
      if(et === null || et === undefined) return false;
      const nameOf = (x) => x && x.__pyclass ? x.name : String(x);
      const etn = nameOf(et);
      const types = self.attrs.get('types') || [];
      for(const t of types){
        const tname = nameOf(t);
        if(tname === etn) return true;
        if(globalThis.__pyExcIsSub && et && et.type && globalThis.__pyExcIsSub(et, tname)) return true;
      }
      return false;
    }));
    m.ns.set('suppress', suppressCls);
    const closingCls = new PyClass('_closing');
    closingCls.ns.set('__init__', new PyNative('__init__', (a) => { a[0].attrs.set('thing', a[1]); return null; }));
    closingCls.ns.set('__enter__', new PyNative('__enter__', (a) => a[0].attrs.get('thing')));
    closingCls.ns.set('__exit__', new PyNative('__exit__', (a) => { const t = a[0].attrs.get('thing'); if(t && t.attrs) { /* 调用 close 若存在 */ } return false; }));
    m.ns.set('closing', closingCls);
    const nullCtx = new PyClass('nullcontext');
    nullCtx.ns.set('__init__', new PyNative('__init__', (a) => { a[0].attrs.set('val', a.length > 1 ? a[1] : null); return null; }));
    nullCtx.ns.set('__enter__', new PyNative('__enter__', (a) => a[0].attrs.get('val')));
    nullCtx.ns.set('__exit__', new PyNative('__exit__', () => false));
    m.ns.set('nullcontext', nullCtx);
    m.ns.set('ExitStack', (() => {
      const c = new PyClass('ExitStack');
      c.ns.set('__init__', new PyNative('__init__', (a) => { a[0].attrs.set('stack', []); return null; }));
      c.ns.set('__enter__', new PyNative('__enter__', () => null));
      c.ns.set('__exit__', new PyNative('__exit__', () => false));
      c.ns.set('callback', new PyNative('callback', (a) => { a[0].attrs.get('stack').push(a[1]); return null; }));
      c.ns.set('close', new PyNative('close', () => null));
      return c;
    })());
    return m;
  },
  warnings(iv){
    const m = new PyModule('warnings');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const filters = [];
    N('warn', (a) => {
      const msg = a.length && a[0] && a[0].__pyinst ? pyStr(a[0]) : pyStr(a[0]);
      const cat = a.length > 1 ? a[1] : null;
      iv.errOut('Warning: ' + msg + '\n');
      return null;
    });
    N('simplefilter', (a) => { filters.push(a); return null; });
    N('filterwarnings', (a) => { filters.push(a); return null; });
    N('resetwarnings', () => { filters.length = 0; return null; });
    // [v1.21.45] tryAttr 只认 PyNative dunder——裸函数 __enter__ 不进 with 通路
    N('catch_warnings', () => {
      const obj = { __pyobj__: true,
        __enter__: new PyNative('__enter__', () => obj),
        __exit__: new PyNative('__exit__', () => false) };
      return obj;
    });
    N('formatwarning', (a) => pyStr(a[0]) + '\n');
    return m;
  },
  abc(iv){
    const m = new PyModule('abc');
    m.ns.set('ABC', (() => { const c = new PyClass('ABC'); c.kind = 'dummy'; return c; })());
    m.ns.set('ABCMeta', (() => { const c = new PyClass('ABCMeta'); c.kind = 'dummy'; return c; })());
    m.ns.set('abstractmethod', new PyNative('abstractmethod', (a) => a[0]));
    m.ns.set('abstractproperty', new PyNative('abstractproperty', (a) => a[0]));
    m.ns.set('abstractclassmethod', new PyNative('abstractclassmethod', (a) => a[0]));
    m.ns.set('abstractstaticmethod', new PyNative('abstractstaticmethod', (a) => a[0]));
    m.ns.set('update_abstractmethods', new PyNative('update_abstractmethods', (a) => a[0]));
    return m;
  },
  // [TTS] 离线声码器 FFT：N=1024 基2 DIT（对齐 lvdou.cpp FFT），原地变换 re/im 两个 list。
  // 内核原型见 sznm-tts-native/fft_js.js，node 对照 numpy.fft 最大误差 1.97e-13。
  lvdfft(iv){
    const m = new PyModule('lvdfft');
    const N = 1024, N2 = N / 2;
    const COS = new Array(N2), SIN = new Array(N2), REV = new Array(N);
    for(let i = 0; i < N2; i++){
      COS[i] = Math.cos(2 * Math.PI * i / N);
      SIN[i] = -Math.sin(2 * Math.PI * i / N);
    }
    for(let i = 0; i < N; i++){
      let r = 0;
      for(let b = 0; b < 10; b++) r |= ((i >> b) & 1) << (9 - b);
      REV[i] = r;
    }
    const fft = (re, im) => {
      for(let i = 0; i < N; i++){
        const j = REV[i];
        if(j > i){ let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
      }
      for(let L = 1, st = N / 2; L < N; L <<= 1, st >>= 1){
        for(let i = 0; i < N; i += 2 * L){
          for(let k = 0; k < L; k++){
            const wr = COS[k * st], wi = SIN[k * st];
            const a = i + k, b = a + L;
            const xr = re[b] * wr - im[b] * wi;
            const xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi;
            re[a] += xr; im[a] += xi;
          }
        }
      }
    };
    const Nf = (n, f) => m.ns.set(n, new PyNative(n, f));
    Nf('fft', (a) => { fft(a[0], a[1]); return null; });
    m.ns.set('N', N);
    return m;
  },
  // [TTS] 多音字上下文 64 位 SplitMix64 哈希（对齐 lvdou g2p.cpp ctx_hash16）。
  // 必须原生 BigInt：pyjs 位运算 32 位有符号截断、无 BigInt 路径。原型 hash_js.js 三值对齐。
  lvdhash(iv){
    const m = new PyModule('lvdhash');
    const HAS = typeof BigInt !== 'undefined';
    const M0 = 0x9E3779B97F4A7C15n, M1 = 0xBF58476D1CE4E5B9n;
    const M2 = 0x94D049BB133111EBn, M3 = 0x517CC1B727220A95n;
    const MASK = (1n << 64n) - 1n;
    const hashBig = (tag, pp, cp, np) => {
      let h = BigInt(tag) * M0 + (BigInt(pp) + 1n) * M1 + (BigInt(cp) + 1n) * M2 + (BigInt(np) + 1n) * M3;
      h = h & MASK; h = h ^ (h >> 30n); h = (h * M1) & MASK;
      h = h ^ (h >> 27n); h = (h * M2) & MASK; h = h ^ (h >> 31n);
      return Number(h & 0xFFFFn);
    };
    const Nf = (n, f) => m.ns.set(n, new PyNative(n, f));
    Nf('ctx_hash16', (a) => {
      if (!HAS) throw new PyErr('RuntimeError', 'BigInt unavailable for lvdhash');
      return hashBig(a[0], a[1], a[2], a[3]);
    });
    m.ns.set('HAS_BIGINT', HAS);
    return m;
  },
  // [TTS] LVD2 自适应算术解码（原生 uint32 语义；pyjs 位运算有符号截断无法收敛）。
  // 内核原型 decoder_native.js；返回 PyDict 嵌套二维 Array，供 Python 侧 M['e_ph'][id] 访问。
  lvddec(iv){
    const m = new PyModule('lvddec');
    const VOCAB = 67, NBRK = 6, NTONE = 6;
    const LOG_E = 0.125 * 0.6931471805599453;
    class Bit { constructor(){ this.p = 32768; this.n = 0; } }
    class Dec {
      constructor(b, start){ this.b = b; this.i = start; this.e = b.length; this.range = 0xFFFFFFFF; this.code = 0;
        for(let k = 0; k < 4; k++) this.code = ((this.code << 8) | this.next()) >>> 0; }
      next(){ return this.i < this.e ? this.b[this.i++] : 0; }
      bit(p0){
        const bound = (this.range >>> 16) * p0; let r;
        if(this.code < bound){ this.range = bound; r = 0; }
        else { this.code -= bound; this.range -= bound; r = 1; }
        while(this.range < (1 << 24)){ this.range = (this.range << 8) >>> 0; this.code = ((this.code << 8) | this.next()) >>> 0; }
        return r;
      }
      bit_ctx(c){ const r = this.bit(c.p); let p = c.p; const d = c.n + 2;
        p += r ? -Math.floor(p / d) : Math.floor((65536 - p) / d);
        c.p = p < 64 ? 64 : (p > 65472 ? 65472 : p);
        if(c.n < 254) c.n++; return r; }
    }
    class IntCoder {
      constructor(){ this.z = new Bit(); this.s = new Bit(); this.u = Array.from({ length: 16 }, () => new Bit()); }
      get(dc, q){
        if(!dc.bit_ctx(this.z)) return 0;
        const neg = dc.bit_ctx(this.s); let mm = 1;
        if(q <= 15){ while(mm < q && dc.bit_ctx(this.u[mm])) mm++; }
        else { let k = 0; while(k < 8 && dc.bit_ctx(this.u[k])) k++; for(let t = 0; t < k; t++) mm = ((mm << 1) | dc.bit(32768)) >>> 0; }
        return neg ? -mm : mm;
      }
    }
    function tensor(dc, rows, cols, bits){
      const ci = new IntCoder(), cs = new IntCoder();
      const q = (1 << (bits - 1)) - 1; let e = -40.0;
      const w = new Array(rows);
      for(let r = 0; r < rows; r++){
        e += cs.get(dc, 255); const st = Math.exp(e * LOG_E);
        w[r] = new Array(cols);
        for(let c = 0; c < cols; c++) w[r][c] = st * ci.get(dc, q);
      }
      return w;
    }
    const toBytes = (v) => (v && v.__pybytes) ? v.b : (Array.isArray(v) ? v : []);
    const toPy = (v) => {
      if(v === null || v === undefined) return null;
      if(Array.isArray(v)) return v.map(toPy);
      if(typeof v === 'object'){ const D = new PyDict(); for(const k of Object.keys(v)) D.m.set(hashKey(k), [k, toPy(v[k])]); return D; }
      return v;
    };
    function loadBytes(data){
      const b = toBytes(data);
      if(b[0] !== 0x4C || b[1] !== 0x56 || b[2] !== 0x44 || b[3] !== 0x32) throw new PyErr('ValueError', 'not LVD2');
      const names = ['d','h','enc','pit','dec','dp','kh','kn','kp','ke','kd','bits']; const P = {};
      for(let k = 0; k < 12; k++) P[names[k]] = b[4 + k];
      const d = P.d, h = P.h, enc = P.enc, pit = P.pit, decN = P.dec, dp = P.dp;
      const kh = P.kh, kn = P.kn, kp = P.kp, ke = P.ke, kd = P.kd, B = P.bits;
      const nb = enc + pit + decN, mx = x => Math.max(x, B);
      const dc = new Dec(b, 16);
      const M = { P };
      M.e_ph = tensor(dc, VOCAB, d, mx(5));
      M.e_tone = tensor(dc, NTONE, d, mx(6));
      M.e_brk = tensor(dc, NBRK, d, mx(6));
      M.e_prev = tensor(dc, NBRK, d, mx(6));
      M.dur_w = tensor(dc, 1, d, mx(8));
      M.dur_b = tensor(dc, 1, 1, 8);
      M.p_in = tensor(dc, dp, d, B);
      M.p_pos = tensor(dc, dp, 4, mx(6));
      M.p_out = tensor(dc, 1, dp, mx(8));
      M.p_b = tensor(dc, 1, 1, 8);
      M.d_pos = tensor(dc, d, 5, mx(6));
      M.out = tensor(dc, kh + kn + kp, d, mx(6));
      M.out_b = tensor(dc, 1, kh + kn + kp, 8);
      M.blocks = [];
      for(let i = 0; i < nb; i++){
        const p = enc <= i && i < enc + pit;
        const D = p ? dp : d, H = p ? 2 * dp : h, k = i < enc ? ke : kd;
        M.blocks.push({
          dw: tensor(dc, D, k, mx(5)),
          w1: tensor(dc, H, D, B),
          w2: tensor(dc, D, H, B),
          g: tensor(dc, 1, D, 8),
          b: tensor(dc, 1, D, 8),
          b1: tensor(dc, 1, H, 8),
        });
      }
      M.phase = tensor(dc, 1, 16, 8);
      M.nmod = tensor(dc, 1, 2, 8);
      return toPy(M);
    }
    const Nf = (n, f) => m.ns.set(n, new PyNative(n, f));
    Nf('loadBytes', (a) => loadBytes(a[0]));
    m.ns.set('VOCAB', VOCAB); m.ns.set('NBRK', NBRK); m.ns.set('NTONE', NTONE);
    return m;
  },
  // [TTS] 声码器噪声源：32 位 LCG + Box-Muller 高斯。原生 >>>0 归一化（pyjs 位运算有符号截断会出负数）。
  lvdrng(iv){
    const m = new PyModule('lvdrng');
    // LCG 状态走 BigInt：number 乘 32 位常数会超 2^53 丢精度，导致序列偏离基准。
    let xb = 0x9E3779B9n, spare = 0.0, has = false;
    const next = () => {
      xb = (xb * 1103515245n + 12345n) & 0xFFFFFFFFn;
      return Number(xb);
    };
    const gauss = () => {
      if(has){ has = false; return spare; }
      let u, v, r;
      do {
        u = next() / 4294967296.0 * 2 - 1;
        v = next() / 4294967296.0 * 2 - 1;
        r = u * u + v * v;
      } while(!(r > 0 && r < 1));
      const f = Math.sqrt(-2 * Math.log(r) / r);
      spare = v * f; has = true;
      return u * f;
    };
    const Nf = (n, f) => m.ns.set(n, new PyNative(n, f));
    Nf('next', () => next());
    Nf('gauss', () => gauss());
    Nf('reset', () => { xb = 0x9E3779B9n; spare = 0.0; has = false; return null; });
    return m;
  },
  // [TTS] 神经网络张量热点下沉：标量点乘 + depthwise 卷积块（run_block）。
  // synth 前向最大头；纯 Python 逐元素推导步数爆炸，整块下沉原生 JS 逐元素同序累加。
  lvdbase(iv){
    const m = new PyModule('lvdbase');
    const dget = (d, k) => { const p = d.m.get(hashKey(k)); return p ? p[1] : null; };
    const dot = (a, b) => { let s = 0; for(let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
    const run_block = (a) => {
      const blk = a[0], x = a[1], T = a[2], D = a[3], H = a[4], k = a[5], dil = a[6];
      const dw = dget(blk, 'dw'), w1 = dget(blk, 'w1'), w2 = dget(blk, 'w2');
      const g = dget(blk, 'g')[0], b = dget(blk, 'b')[0], b1 = dget(blk, 'b1')[0];
      const y = new Array(T);
      for(let t = 0; t < T; t++){
        const acc = new Array(D);
        for(let c = 0; c < D; c++){
          let s = 0;
          const half = k >> 1;
          for(let j = 0; j < k; j++){
            const s2 = t + (j - half) * dil;
            if(s2 >= 0 && s2 < T) s += dw[c][j] * x[s2][c];
          }
          acc[c] = s;
        }
        const e = dot(acc, acc);
        const n = 1 / Math.sqrt(e / D + 1e-5);
        const yt = new Array(D);
        for(let c = 0; c < D; c++) yt[c] = acc[c] * n * g[c] + b[c];
        y[t] = yt;
      }
      for(let t = 0; t < T; t++){
        const yt = y[t];
        const hid = new Array(H);
        for(let r = 0; r < H; r++) hid[r] = dot(w1[r], yt) + b1[r];
        for(let r = 0; r < H; r++) if(hid[r] < 0) hid[r] = 0;
        const xt = x[t];
        for(let c = 0; c < D; c++) xt[c] = xt[c] + dot(w2[c], hid);
      }
      return null;
    };
    // 矩阵×向量：返回每行 dot(row,v)；mvb 加 bias；mv2 两路投影相加；mv_resid 逐路残差叠加 base。
    const mv = (W, v) => W.map(row => dot(row, v));
    const mvb = (W, v, b) => W.map((row, r) => dot(row, v) + b[r]);
    const mv2 = (W1, v1, W2, v2) => W1.map((row, r) => dot(row, v1) + dot(W2[r], v2));
    const mv_resid = (W, v, base) => W.map((row, c) => base[c] + dot(row, v));
    const Nf = (n, f) => m.ns.set(n, new PyNative(n, f));
    Nf('dot', (a) => dot(a[0], a[1]));
    Nf('run_block', run_block);
    Nf('mv', (a) => mv(a[0], a[1]));
    Nf('mvb', (a) => mvb(a[0], a[1], a[2]));
    Nf('mv2', (a) => mv2(a[0], a[1], a[2], a[3]));
    Nf('mv_resid', (a) => mv_resid(a[0], a[1], a[2]));
    return m;
  },
  // [TTS] 声码器 vocode 整块下沉：自持 FFT（lvdfft 蝶形）+ 自持 Rng（BigInt LCG/Box-Muller）。
  // 纯 Python 帧主循环 483 帧 × N=1024/BINS=513 标量装配方是最大性能瓶颈；逐元素同序照搬保浮点对齐。
  lvdvoc(iv){
    const m = new PyModule('lvdvoc');
    const dget = (d, k) => { const p = d.m.get(hashKey(k)); return p ? p[1] : null; };
    const SR = 24000, HOP = 256, SUB = 128, WIN = 512, N = 1024, BINS = N / 2 + 1, PI = Math.PI;
    // 自持 FFT（与 lvdfft 同构的基 2 DIT 原地蝶形）
    const N2 = N / 2, COS = new Array(N2), SIN = new Array(N2), REV = new Array(N);
    for(let i = 0; i < N2; i++){ COS[i] = Math.cos(2 * PI * i / N); SIN[i] = -Math.sin(2 * PI * i / N); }
    for(let i = 0; i < N; i++){ let r = 0; for(let b = 0; b < 10; b++) r |= ((i >> b) & 1) << (9 - b); REV[i] = r; }
    const fft = (re, im) => {
      for(let i = 0; i < N; i++){ const j = REV[i]; if(j > i){ let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for(let L = 1, st = N / 2; L < N; L <<= 1, st >>= 1){
        for(let i = 0; i < N; i += 2 * L){
          for(let k = 0; k < L; k++){
            const wr = COS[k * st], wi = SIN[k * st];
            const a = i + k, b = a + L;
            const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          }
        }
      }
    };
    // 自持 Rng（BigInt LCG + Box-Muller，与 lvdrng 同构）
    const rngNew = () => ({ xb: 0x9E3779B9n, spare: 0.0, has: false });
    const rngNext = (r) => { r.xb = (r.xb * 1103515245n + 12345n) & 0xFFFFFFFFn; return Number(r.xb); };
    const rngGauss = (r) => {
      if(r.has){ r.has = false; return r.spare; }
      let u, v, r2;
      do { u = rngNext(r) / 4294967296.0 * 2 - 1; v = rngNext(r) / 4294967296.0 * 2 - 1; r2 = u * u + v * v; } while(!(r2 > 0 && r2 < 1));
      const f = Math.sqrt(-2 * Math.log(r2) / r2); r.spare = v * f; r.has = true; return u * f;
    };
    function interpTable(k, idx, w){
      const top = 2595 * Math.log10(1 + SR / 2 / 700);
      const hz = j => 700 * (Math.pow(10, top * j / (k - 1) / 2595) - 1);
      let i = 1;
      for(let b = 0; b < BINS; b++){
        const f = SR / 2 * b / (BINS - 1);
        while(i < k - 1 && hz(i) <= f) i++;
        const a = (f - hz(i - 1)) / (hz(i) - hz(i - 1));
        idx[b] = i - 1; w[b] = a < 0 ? 0 : (a > 1 ? 1 : a);
      }
    }
    const vocode = (a) => {
      const M = a[0], lf0 = a[1], env = a[2], T = a[3];
      const P = dget(M, 'P');
      const dp = dget(P, 'dp'), kh = dget(P, 'kh'), kn = dget(P, 'kn'), kp = dget(P, 'kp');
      const K = kh + kn + kp;
      const n = T * HOP;
      const rng = rngNew();

      const f0 = new Array(T + 1);
      for(let t = 0; t < T; t++) f0[t] = 220.0 * Math.exp(lf0[t]);
      f0[T] = f0[T - 1];

      const nmod = dget(M, 'nmod')[0];
      const depth = 0.9 / (1 + Math.exp(-nmod[0]));
      const off = nmod[1];
      let ph0 = 0.0;
      const pul = new Array(n + WIN).fill(0.0);
      const noi = new Array(n + WIN).fill(0.0);
      for(let t = 0; t < T; t++){
        const aa = f0[t], df = f0[t + 1] - aa;
        for(let i = 0; i < HOP; i++){
          let ph = ph0 + (aa * i + df * i * (i - 1) / (2 * HOP)) / SR;
          ph -= Math.floor(ph);
          const h = 0.48 * SR / (aa + df * i / HOP);
          const nh = Math.floor(h);
          const d = ph > 0.5 ? ph - 1 : ph;
          const s = 2 * Math.sin(PI * d);
          const dk = Math.abs(s) < 1e-4 ? nh : Math.sin(2 * PI * (nh + 0.5) * d) / s - 0.5;
          const j = t * HOP + i;
          pul[j] = (dk + (h - nh) * Math.cos(2 * PI * (nh + 1) * d)) * Math.sqrt(2 / h);
          const g = rngGauss(rng);
          noi[j] = g * (1 + depth * Math.cos(2 * PI * ph + off));
        }
        ph0 += (aa * HOP + df * (HOP - 1) / 2.0) / SR;
        ph0 -= Math.floor(ph0);
      }

      const ih = new Array(BINS), inw = new Array(BINS);
      const wh = new Array(BINS), wn = new Array(BINS);
      interpTable(kh, ih, wh);
      interpTable(kn, inw, wn);

      const phase = dget(M, 'phase')[0];
      const gp = new Array(BINS);
      for(let b = 0; b < BINS; b++){
        let s = 0.0;
        for(let q = 1; q < 17; q++) s += phase[q - 1] * Math.sin(q * PI * b / (N / 2)) / (1 + q / 4.0);
        gp[b] = s;
      }
      const sf = new Array(kp * BINS + 1);
      for(let q = 1; q <= kp; q++)
        for(let b = 0; b < BINS; b++) sf[(q - 1) * BINS + b] = Math.sin(q * PI * b / (N / 2)) / (1 + q / 4.0);

      const win = new Array(WIN);
      for(let i = 0; i < WIN; i++) win[i] = 0.25 - 0.25 * Math.cos(2 * PI * i / WIN);
      const pcm = new Array(n).fill(0.0);

      const lg = new Array(2 * BINS).fill(0.0);
      const halfA = new Array(BINS), halfB = new Array(BINS);
      for(let m = 0; m < 2 * T + 1; m++){
        const i0 = m === 0 ? -1 : (m - 1) >> 1;
        const w = (m & 1) === 0 ? 0.5 : 0.0;
        const a = i0 < 0 ? 0 : (i0 > T - 1 ? T - 1 : i0);
        const b = i0 + 1 > T - 1 ? T - 1 : i0 + 1;
        const ea = env[a], eb = env[b];
        const fr = new Array(K);
        for(let kk = 0; kk < K; kk++) fr[kk] = ea[kk] * (1 - w) + eb[kk] * w;
        for(let kk = 0; kk < BINS; kk++){
          halfA[kk] = fr[ih[kk]] * (1 - wh[kk]) + fr[ih[kk] + 1] * wh[kk];
          halfB[kk] = fr[kh + inw[kk]] * (1 - wn[kk]) + fr[kh + inw[kk] + 1] * wn[kk];
        }
        const ex = gp.slice(0);
        for(let q = 0; q < kp; q++){
          const seg = sf.slice(q * BINS, (q + 1) * BINS);
          for(let kk = 0; kk < BINS; kk++) ex[kk] += fr[kh + kn + q] * seg[kk];
        }

        const re = new Array(N).fill(0.0), im = new Array(N).fill(0.0);
        for(let kk = 0; kk < N; kk++){
          const qq = kk < BINS ? kk : N - kk;
          re[kk] = halfA[qq] / N; im[kk] = halfB[qq] / N;
        }
        fft(re, im);
        for(let kk = 1; kk < N / 2; kk++){ re[kk] *= 2; im[kk] *= 2; re[N - kk] = 0; im[N - kk] = 0; }
        fft(re, im);

        const xr = new Array(N).fill(0.0), xi = new Array(N).fill(0.0);
        for(let i = 0; i < N; i++){
          const j = m * SUB - 2 * SUB + i;
          if(i < WIN && j >= 0 && j < n){ xr[i] = pul[j] * win[i]; xi[i] = noi[j] * win[i]; }
        }
        fft(xr, xi);

        for(let kk = 0; kk < BINS; kk++){
          const qq = (N - kk) & (N - 1);
          const ph = 0.5 * (im[kk] - im[qq]) + ex[kk];
          const pn = -0.5 * (re[kk] - re[qq]);
          const ar = 0.5 * (xr[kk] + xr[qq]), ai = 0.5 * (xi[kk] - xi[qq]);
          const br = 0.5 * (xi[kk] + xi[qq]), bi = -0.5 * (xr[kk] - xr[qq]);
          const cl = v => v < -14 ? -14 : (v > 6 ? 6 : v);
          const gh = Math.exp(cl(halfA[kk])), gn = Math.exp(cl(halfB[kk]));
          const hr = gh * Math.cos(ph), hi = gh * Math.sin(ph);
          const nr = gn * Math.cos(pn), ni = gn * Math.sin(pn);
          lg[kk] = ar * hr - ai * hi + br * nr - bi * ni;
          lg[BINS + kk] = ar * hi + ai * hr + br * ni + bi * nr;
        }

        const re2 = new Array(N).fill(0.0), im2 = new Array(N).fill(0.0);
        for(let kk = 0; kk < N; kk++){
          const qq = kk < BINS ? kk : N - kk;
          re2[kk] = lg[qq] / N;
          im2[kk] = (kk < BINS ? -1.0 : 1.0) * lg[BINS + qq] / N;
        }
        im2[0] = im2[N / 2] = 0;
        fft(re2, im2);
        for(let i = 0; i < N; i++){
          const j = m * SUB - 2 * SUB + i;
          if(j >= 0 && j < n) pcm[j] += re2[i];
        }
      }
      return pcm;
    };
    const Nf = (n, f) => m.ns.set(n, new PyNative(n, f));
    Nf('vocode', vocode);
    return m;
  },
  // [TTS] g2p 词典解码下沉：BitReader 变长组码 + 30 位窗口算术解码 + CDF 构建。
  // 纯 Python 词典解码 ~13564 次 decode，是全链路唯一大头；原生一次性跑完，输出 PyDict 词典数组。
  lvdg2p(iv){
    const m = new PyModule('lvdg2p');
    const N_PY = 419, MAX_CANDS = 3, CDF_TOT = 16384;
    const toBytes = (v) => (v && v.__pybytes) ? v.b : (Array.isArray(v) ? v : []);
    const toPy = (v) => {
      if (v === null || v === undefined) return null;
      if (Array.isArray(v)) return v.map(toPy);
      if (typeof v === 'object'){ const D = new PyDict(); for(const k of Object.keys(v)) D.m.set(hashKey(k), [k, toPy(v[k])]); return D; }
      return v;
    };
    // Python round：四舍六入五成双（banker's）
    const pyRound = (x) => {
      if (x >= 0){ const f = Math.floor(x), d = x - f; if (d < 0.5) return f; if (d > 0.5) return f + 1; return (f % 2 === 0) ? f : f + 1; }
      return -pyRound(-x);
    };
    function buildCdf(w, n){
      let tot = 0; for (let i = 0; i < n; i++) tot += w[i];
  let csum = 0, best = 0; const f = new Array(n);
      for (let i = 0; i < n; i++){
        const p = tot > 0 ? w[i] / tot : 1 / n;
        let c = pyRound(p * (CDF_TOT - n)); if (c < 1) c = 1;
        f[i] = c; csum += c; if (c > f[best]) best = i;
      }
      f[best] += CDF_TOT - csum;
      if (f[best] < 1){
        csum = 0; best = 0;
        for (let i = 0; i < n; i++){ if (f[i] < 1) f[i] = 1; csum += f[i]; if (f[i] > f[best]) best = i; }
        f[best] += CDF_TOT - csum;
      }
      const cdf = new Array(n + 1); cdf[0] = 0;
      for (let i = 0; i < n; i++) cdf[i + 1] = cdf[i] + f[i];
      return cdf;
    }
    const buildU8 = (q, n) => buildCdf(q.slice(0, n).map(x => x * x), n);
    const buildNibble = (q, n) => {
      const w = [];
      for (let i = 0; i < n; i++){
        const b = q[i >> 1];
  const v = (i & 1) ? ((b >> 4) & 0x0F) : (b & 0x0F);
        w.push(Math.pow(v < 1 ? 1 : v, 2.2));
      }
      return buildCdf(w, n);
    };
    class Bit {
      constructor(d){ this.d = d; this.bi = 0; this.nb = d.length * 8; }
      rawBit(){ return this.bi < this.nb ? (this.d[this.bi >> 3] >> (7 - (this.bi & 7))) & 1 : 0; }
      getBit(){ const b = this.rawBit(); this.bi++; return b; }
      getBits(k){ let v = 0; for (let i = 0; i < k; i++) v = (v << 1) | this.getBit(); return v; }
      getGr(count, k, base){ const out = []; let prev = base - 1; for (let e = 0; e < count; e++){ let q = 0; while (this.getBit() === 1) q++; const r = this.getBits(k); prev += 1 + ((q << k) | r); out.push(prev); } return out; }
    }
    class Adc {
      constructor(d){ this.d = d; this.bi = 0; this.nb = d.length * 8; this.lo = 0; this.hi = (1 << 30) - 1; this.val = 0; for (let k = 0; k < 30; k++) this.val = this.val * 2 + this.nextBit(); }
      nextBit(){ if (this.bi >= this.nb) return 0; const v = (this.d[this.bi >> 3] >> (7 - (this.bi & 7))) & 1; this.bi++; return v; }
      decode(cdf, n){
        const HALF = 1 << 29, QTR = 1 << 28;
        const rng = this.hi - this.lo + 1;
        const scaled = Math.floor(((this.val - this.lo + 1) * CDF_TOT - 1) / rng);
        let l = 0, r = n - 1;
        while (l < r){ const mr = (l + r + 1) >> 1; if (cdf[mr] <= scaled) l = mr; else r = mr - 1; }
        this.hi = this.lo + Math.floor(rng * cdf[l + 1] / CDF_TOT) - 1;
        this.lo = this.lo + Math.floor(rng * cdf[l] / CDF_TOT);
        while (true){
          if (this.hi < HALF){}
          else if (this.lo >= HALF){ this.val -= HALF; this.lo -= HALF; this.hi -= HALF; }
          else if (this.lo >= QTR && this.hi < 3 * QTR){ this.val -= QTR; this.lo -= QTR; this.hi -= QTR; }
          else break;
          this.lo = this.lo * 2; this.hi = this.hi * 2 + 1; this.val = this.val * 2 + this.nextBit();
        }
        return l;
      }
    }
    function decode(dp){
      const b = toBytes(dp);
      let at = 4;
      const rd16 = () => { const v = b[at] | (b[at + 1] << 8); at += 2; return v; };
      const n_k = rd16(), n_ov2 = rd16(), n_ov3 = rd16(), n_gr = rd16();
      const k_cp = b[at], k_ov2 = b[at + 1], k_ov3 = b[at + 2]; at += 3;
      const nc_q = b.slice(at, at + MAX_CANDS); at += MAX_CANDS;
      const t_q = b.slice(at, at + 5); at += 5;
      const pyNib = (N_PY + 1) >> 1; const py_q = b.slice(at, at + pyNib); at += pyNib;
      const gr_p = b.slice(at, at + n_gr); at += n_gr;
      const br = new Bit(gr_p);
      const cps = br.getGr(n_k, k_cp, 0x4E00);
      const ov2_keys = br.getGr(n_ov2, k_ov2, 0);
      const ov3_keys = br.getGr(n_ov3, k_ov3, 0);
      const ov3_vals = []; for (let e = 0; e < n_ov3; e++) ov3_vals.push(br.getBits(2));
      const ncCdf = buildU8(nc_q, MAX_CANDS);
      const tCdf = buildU8(t_q, 5);
      const pyCdf = buildNibble(py_q, N_PY);
      const ad = new Adc(b.slice(at));
      const k_nc = [], k_off = [], k_py = [], k_tone = [];
      let n_ent = 0;
      for (let e = 0; e < n_k; e++){ k_off.push(n_ent); const nc = ad.decode(ncCdf, MAX_CANDS) + 1; k_nc.push(nc); n_ent += nc; }
      for (let e = 0; e < n_ent; e++) k_py.push(ad.decode(pyCdf, N_PY));
      for (let e = 0; e < n_ent; e++) k_tone.push(ad.decode(tCdf, 5) + 1);
      return toPy({ cps, ov2_keys, ov3_keys, ov3_vals, k_nc, k_off, k_py, k_tone });
    }
    const Nf = (n, f) => m.ns.set(n, new PyNative(n, f));
    Nf('decode', (a) => decode(a[0]));
    return m;
  },
};

/* dayOfYear 辅助 */
function dayOfYear(d, utc){
  // [v1.21.70] utc=true 时按 UTC 年首计算（gmtime 的 tm_yday）
  const start = utc ? Date.UTC(d.getUTCFullYear(), 0, 1) : new Date(d.getFullYear(), 0, 0);
  const base = utc ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : d.getTime();
  if(utc) return Math.round((base - start) / 86400000) + 1;
  return Math.floor((d - start) / 86400000);
}

/* ---------------- 导出 ---------------- */
globalThis.Py = {
  version: '3.12.0-samjs',
  // ═══ [v1.21.60] 用户/插件级扩展口 ═══
  // registerModule(name, factory)：把自造的原生模块挂进模块表。
  //   factory(iv) → PyModule（可用引擎内部构造器 globalThis.__pyNative 包装）
  //   之后 python 侧 `import <name>` 即可用（sys.modules 同步登记）
  // registerBuiltin(name, value)：直接注册一个内建名（等价内建作用域）
  // modules()：列出当前可 import 的模块名（内置 + 已注册）
  // newInterp(o)：裸解释器（宿主可复用 fs/sysMods 做插件沙箱）
  registerModule(name, factory){
    if(!name || typeof factory !== 'function') throw new TypeError('registerModule(name, factory)');
    if(!globalThis.__pyModules) globalThis.__pyModules = {};
    globalThis.__pyModules[String(name)] = factory;
    return true;
  },
  unregisterModule(name){ if(globalThis.__pyModules) delete globalThis.__pyModules[String(name)]; return true; },
  modules(){
    const out = Object.keys(globalThis.__pyModules || {});
    if(globalThis.__pyUserModules) out.push(...Object.keys(globalThis.__pyUserModules));
    return out;
  },
  newInterp(o){ return new globalThis.__pyInterp(o || {}); },
  // 插件构造内建值的工具箱（写原生模块必需的最小集合）
  get kit(){
    const T = globalThis.__pyTypes || {};
    return {
      Native: (name, fn) => new T.PyNative(name, fn),
      Module: (name) => new T.PyModule(name),
      Dict: () => new T.PyDict(),
      Set: () => new T.PySet(),
      Tup: (a) => new T.Tup(a),
      Bytes: (a) => new T.PyBytes(a),
      Class: (name, base) => new T.PyClass(name, base || null),
      Instance: (cls) => new T.PyInstance(cls),
      Err: (type, msg) => { const E = globalThis.__pyErrCtor; return E ? new E(type, msg) : null; },
      num: (v) => Number(v),
      str: (v) => (v === null || v === undefined) ? '' : String(v),
    };
  },
  run(o){
    const interp = new globalThis.__pyInterp(o);
    // [v1.21.89] filename 透传：此前入口把 opts.filename 丢掉，traceback 里
    // 只能沿用上一次的 srcName（显示成别的文件）。
    const r = interp.runTop(o.code, !!o.repl, o.filename || undefined);
    if(r.written && Object.keys(r.written).length) r.written = r.written;
    return r;
  },
  supported(){ return true; },
};
})();
