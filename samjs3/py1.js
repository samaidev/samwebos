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
