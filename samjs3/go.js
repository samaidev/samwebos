/* ============================================================
 * SamJS 自研 Go 引擎 — 第 1 部分：词法分析器 + 语法分析器
 * 手写实现: struct/method/defer/panic/goroutine/channel/select
 * ============================================================ */
'use strict';
(function(){
class GLexErr { constructor(msg, line){ this.__glexerr = true; this.msg = msg; this.line = line; } }
class GPanic { constructor(v, msg){ this.__gpanic = true; this.v = v; this.msg = msg; } }
function gerr(msg, line){ throw new GLexErr(msg, line || 0); }

const GO_TYPE_NAMES = new Set(['int','int8','int16','int32','int64','uint','uint8','uint16','uint32','uint64','byte','rune','float32','float64','string','bool','uintptr','error','any']);
const GKW = new Set(['break','case','chan','const','continue','default','defer','else','fallthrough',
  'for','func','go','goto','if','import','interface','map','package','range','return','select',
  'struct','switch','type','var']);
const GTYPES = new Set(['bool','byte','complex64','complex128','error','float32','float64','int',
  'int8','int16','int32','int64','rune','string','uint','uint8','uint16','uint32','uint64','uintptr','any']);

function lexGo(src){
  const toks = [];
  let i = 0, line = 1;
  // 自动插入分号: 行尾 / ) ] } 前
  const last = () => toks.length ? toks[toks.length - 1].t : null;
  const autoSemi = () => {
    const t = last();
    if(t && (t === 'NAME' || t === 'INT' || t === 'FLOAT' || t === 'STRING' || t === 'CHAR' ||
      t === ')' || t === ']' || t === '}' || t === '++' || t === '--' ||
      GKW.has(t) && ['break','continue','fallthrough','return'].includes(t))){
      toks.push({t: ';', line});
    }
  };
  while(i < src.length){
    const c = src[i];
    if(c === '\n'){ autoSemi(); line++; i++; continue; }
    if(c === ' ' || c === '\t' || c === '\r'){ i++; continue; }
    if(c === '/' && src[i+1] === '/'){ while(i < src.length && src[i] !== '\n') i++; continue; }
    if(c === '/' && src[i+1] === '*'){
      i += 2;
      while(i < src.length && !(src[i] === '*' && src[i+1] === '/')){ if(src[i] === '\n') line++; i++; }
      i += 2; continue;
    }
    // 字符串
    if(c === '"'){
      i++; let s = '';
      while(i < src.length && src[i] !== '"'){
        if(src[i] === '\\'){
          const e = src[i+1];
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e === '\\' ? '\\' : e === '"' ? '"' : e === '0' ? '\0' : e;
          i += 2; continue;
        }
        if(src[i] === '\n') gerr('字符串未闭合', line);
        s += src[i]; i++;
      }
      if(i >= src.length) gerr('字符串未闭合', line);
      i++;
      toks.push({t: 'STRING', v: s, line});
      continue;
    }
    if(c === '`'){
      i++; let s = '';
      while(i < src.length && src[i] !== '`'){ if(src[i] === '\n') line++; s += src[i]; i++; }
      i++;
      toks.push({t: 'STRING', v: s, line});
      continue;
    }
    if(c === "'"){
      i++; let r = '';
      if(src[i] === '\\'){
        const e = src[i+1];
        r = e === 'n' ? '\n' : e === 't' ? '\t' : e === '\\' ? '\\' : e === "'" ? "'" : e;
        i += 2;
      } else { r = src[i]; i++; }
      if(src[i] !== "'") gerr('字符字面量未闭合', line);
      i++;
      toks.push({t: 'CHAR', v: r, line});
      continue;
    }
    // 数字
    if(/[0-9]/.test(c)){
      let s = '';
      if(c === '0' && /[xX]/.test(src[i+1] || '')){
        i += 2;
        while(i < src.length && /[0-9a-fA-F_]/.test(src[i])){ s += src[i]; i++; }
        toks.push({t: 'INT', v: parseInt(s.replace(/_/g, ''), 16), line});
        continue;
      }
      if(c === '0' && /[bB]/.test(src[i+1] || '')){
        i += 2;
        while(i < src.length && /[01_]/.test(src[i])){ s += src[i]; i++; }
        toks.push({t: 'INT', v: parseInt(s.replace(/_/g, ''), 2), line});
        continue;
      }
      if(c === '0' && /[oO_]/.test(src[i+1] || '')){
        i += 2;
        while(i < src.length && /[0-7_]/.test(src[i])){ s += src[i]; i++; }
        toks.push({t: 'INT', v: parseInt(s.replace(/_/g, ''), 8), line});
        continue;
      }
      let isFloat = false;
      while(i < src.length && /[0-9_]/.test(src[i])){ s += src[i]; i++; }
      if(src[i] === '.' && /[0-9]/.test(src[i+1] || '')){ isFloat = true; s += '.'; i++; while(i < src.length && /[0-9_]/.test(src[i])){ s += src[i]; i++; } }
      if(/[eE]/.test(src[i] || '') && /[0-9+-]/.test(src[i+1] || '')){ isFloat = true; s += src[i]; i++; if(/[+-]/.test(src[i])){ s += src[i]; i++; } while(i < src.length && /[0-9_]/.test(src[i])){ s += src[i]; i++; } }
      const clean = s.replace(/_/g, '');
      toks.push(isFloat ? {t: 'FLOAT', v: parseFloat(clean), line} : {t: 'INT', v: parseInt(clean, 10), line});
      continue;
    }
    // 标识符
    if(/[A-Za-z_]/.test(c)){
      let s = '';
      while(i < src.length && /[A-Za-z0-9_]/.test(src[i])){ s += src[i]; i++; }
      toks.push({t: GKW.has(s) ? s : 'NAME', v: s, line});
      continue;
    }
    // 运算符
    const OPS3 = ['<<=', '>>=', '&^=', '...'];
    const OPS2 = ['==','!=','<=','>=','&&','||','<-','++','--','+=','-=','*=','/=','%=','&=','|=','^=','<<','>>','&^',':=','..'];
    let matched = null;
    for(const op of OPS3){ if(src.startsWith(op, i)){ matched = op; break; } }
    if(!matched) for(const op of OPS2){ if(src.startsWith(op, i)){ matched = op; break; } }
    if(matched){ toks.push({t: matched, line}); i += matched.length; continue; }
    if('+-*/%<>=!&|^()[]{},;:.'.includes(c)){
      toks.push({t: c, line}); i++; continue;
    }
    gerr('无法识别的字符: ' + JSON.stringify(c), line);
  }
  autoSemi();
  toks.push({t: 'EOF', line});
  return toks;
}

function parseGo(src){
  const toks = lexGo(src);
  let p = 0;
  let valueCtx = 0; // >0 表示处于"值位置"(赋值右值/实参/return 等), { 才可能是复合字面量
  let complitOff = 0; // >0 表示 if/for/switch 头部 — Go 规定此处复合字面量必须加括号, { 是语句块
  const peek = () => toks[p];
  const at = (t) => toks[p].t === t;
  const atv = (t, v) => toks[p].t === t && toks[p].v === v;
  const next = () => toks[p++];
  const expect = (t) => {
    if(toks[p].t !== t) gerr('语法错误: 需要 ' + t + ' 但遇到 ' + tokDesc(toks[p]), toks[p].line);
    return toks[p++];
  };
  function tokDesc(t){
    if(t.t === 'EOF') return '文件结束';
    return JSON.stringify(t.v !== undefined ? String(t.v) : t.t);
  }
  const skipSemis = () => { while(at(';')) next(); };

  function parseProgram(){
    let pkg = 'main';
    if(at('package')){ next(); pkg = expect('NAME').v; skipSemis(); }
    const decls = [];
    while(!at('EOF')){
      const d = parseTopDecl();
      if(d) decls.push(d);
      skipSemis();
    }
    return {pkg, decls};
  }

  function parseTopDecl(){
    switch(peek().t){
      case 'import': return parseImport();
      case 'func': return parseFunc();
      case 'var': return parseVar(false);
      case 'const': return parseConst();
      case 'type': return parseTypeDecl();
      case ';': next(); return null;
      default: gerr('语法错误: 顶层声明应为 func/var/const/type/import, 遇到 ' + tokDesc(peek()), peek().line);
    }
  }

  function parseImport(){
    next();
    const specs = [];
    if(at('(')){
      next();
      while(!at(')')){ specs.push(parseImportSpec()); skipSemis(); }
      next();
    } else { specs.push(parseImportSpec()); }
    return {t: 'import', specs};
  }
  function parseImportSpec(){
    let alias = null;
    if(at('NAME') && toks[p+1].t === 'STRING'){ alias = next().v; }
    else if(at('.') || at('_')){ alias = next().t === '.' ? '.' : '_'; }
    const path = expect('STRING').v;
    return {alias: alias !== null ? alias : path.split('/').pop().replace(/\.go$/, ''), path};
  }

  function parseType(){
    const t = peek();
    if(at('*')){ next(); return {t: 'ptr', el: parseType()}; }
    if(at('[')){
      next();
      if(at(']')){ next(); return {t: 'slice', el: parseType()}; }
      // 数组 [N]T
      const n = parseExpr();
      expect(']');
      return {t: 'array', el: parseType()};
    }
    if(at('map')){
      next();
      expect('[');
      const k = parseType();
      expect(']');
      const v = parseType();
      return {t: 'map', k, v};
    }
    if(at('<-') && toks[p+1] && toks[p+1].t === 'chan'){ next(); } // <-chan int
    if(at('chan')){
      next();
      if(at('<-')) next(); // chan<- int
      return {t: 'chan', el: parseType()};
    }
    if(at('func')){
      next();
      const params = parseParams();
      const results = parseResults();
      return {t: 'functype', params, results};
    }
    if(at('(')){
      next();
      const ty = parseType();
      expect(')');
      return ty;
    }
    if(at('struct')) return parseStructType();
    if(at('interface')) return parseInterfaceType();
    if(at('...')){ next(); return {t: 'variadic', el: parseType()}; }
    // 命名类型(含限定名 pkg.T) + 泛型实参 Box[T]
    let name = expect('NAME').v;
    while(at('.') && toks[p+1].t === 'NAME'){ next(); name += '.' + next().v; }
    while(at('[') && !at(']')){
      next();
      let d = 1;
      while(d > 0 && !at('EOF')){ if(at('[')) d++; else if(at(']')) d--; next(); }
    }
    return {t: 'named', name};
  }

  function parseStructType(){
    expect('struct');
    expect('{');
    const fields = [];
    while(!at('}')){
      if(at('*')){ /* 嵌入 *T */ next(); const tn = parseTypeName(); fields.push({embed: tn}); skipSemis(); continue; }
      if(at('NAME') && (toks[p+1].t === 'NAME' || toks[p+1].t === ',' || isTypeStart(toks[p+1]))){
        const names = [expect('NAME').v];
        while(at(',') && toks[p+1].t === 'NAME'){ next(); names.push(expect('NAME').v); }
        const ty = parseType();
        fields.push({names, type: ty});
      } else if(isTypeStart(peek())){
        const tn = parseTypeName();
        fields.push({embed: tn});
      } else gerr('struct 字段语法错误: ' + tokDesc(peek()), peek().line);
      skipSemis();
    }
    next();
    return {t: 'struct', fields};
  }
  function isTypeStart(tok){
    return tok.t === '*' || tok.t === '[' || tok.t === 'map' || tok.t === 'chan' || tok.t === 'func' ||
      tok.t === 'struct' || tok.t === 'interface' || (tok.t === 'NAME' && GTYPES.has(tok.v));
  }
  function parseTypeName(){
    let s = expect('NAME').v;
    while(at('.') && toks[p+1].t === 'NAME'){ next(); s += '.' + next().v; }
    // 泛型类型实参: Box[T] / Map[K, V] — 类型位置上类型名后跟 [ 必为泛型实参
    while(at('[') && !at(']')){
      next();
      let d = 1;
      while(d > 0 && !at('EOF')){ if(at('[')) d++; else if(at(']')) d--; next(); }
    }
    return s;
  }
  function parseInterfaceType(){
    expect('interface');
    expect('{');
    const methods = [], embeds = [];
    while(!at('}')){
      if(at('NAME') && toks[p+1].t === '('){
        const name = next().v;
        const params = parseParams();
        const results = parseResults();
        methods.push({name, params, results});
      } else if(at('NAME')){
        embeds.push(next().v);
      } else if(at('}')) break;
      else if(at(';')) next();
      else gerr('interface 语法错误: ' + tokDesc(peek()), peek().line);
    }
    next();
    return {t: 'interface', methods, embeds};
  }

  function parseParams(){
    expect('(');
    const params = [];
    let prevNames = null;
    while(!at(')')){
      // 可能: name type / type / name ...T
      if(at('...')){ next(); const el = parseType(); params.push({name: prevNames && prevNames.length ? prevNames[prevNames.length-1] : null, type: {t:'variadic', el}, variadic: true}); prevNames = null; }
      else if(at('NAME') && (isTypeStart(toks[p+1]) || toks[p+1].t === 'NAME' || toks[p+1].t === ',' || toks[p+1].t === ')' || toks[p+1].t === '...' || toks[p+1].t === '<-') && toks[p+1].t !== '.' && toks[p+1].t !== '('){
        const names = [next().v];
        while(at(',') && toks[p+1].t === 'NAME' && (isTypeStart(toks[p+2]) || toks[p+2].t === 'NAME')){ next(); names.push(next().v); }
        if(at(',') || at(')')){ // 仅名字(无类型) — 参数列表
          for(const n of names) params.push({name: n, type: null});
          if(at(',')){ next(); continue; }
          break;
        }
        if(at('...')){
          next();
          const el = parseType();
          for(const n of names) params.push({name: n, type: {t: 'variadic', el: el}, variadic: true});
          if(at(',')){ next(); continue; }
          break;
        }
        prevNames = names;
        const ty = parseType();
        for(const n of names) params.push({name: n, type: ty});
      } else {
        const ty = parseType();
        params.push({name: null, type: ty});
      }
      if(at(',')){ next(); continue; }
      break;
    }
    expect(')');
    return params;
  }
  function parseResults(){
    if(at('(')){ const rs = parseParams(); return rs; }
    if(isTypeStart(peek()) || at('NAME')){
      // 单个无名结果 — Go 语法规定无括号结果只能是单个类型
      const ty = parseType();
      return [{name: null, type: ty}];
    }
    return [];
  }

  function parseFunc(){
    const line = next().line;
    let recv = null;
    if(at('(')){
      // 方法接收者
      next();
      let rname = expect('NAME').v;
      let rtype = null;
      if(at('*')){ next(); rtype = '*' + parseTypeName(); }
      else rtype = parseTypeName();
      expect(')');
      recv = {name: rname, type: rtype};
    }
    const name = expect('NAME').v;
    // 泛型类型参数: func Bubble[T constraints.Ordered](...)
    if(at('[')){
      next();
      let d = 1;
      while(d > 0 && !at('EOF')){
        if(at('[')) d++;
        else if(at(']')) d--;
        next();
      }
    }
    const params = parseParams();
    const results = parseResults();
    let body = null;
    if(at('{')) body = parseBlock();
    else expect(';');
    return {t: 'func', name, recv, params, results, body, line};
  }

  function parseVar(isConst){
    next(); // var/const
    const specs = [];
    if(at('(')){
      next();
      while(!at(')')){ specs.push(...parseVarSpec(isConst)); skipSemis(); }
      next();
    } else specs.push(...parseVarSpec(isConst));
    return isConst ? {t: 'const', specs} : {t: 'var', specs};
  }
  function parseConst(){ return parseVar(true); }
  function parseVarSpec(isConst){
    const names = [expect('NAME').v];
    while(at(',') && toks[p+1].t === 'NAME'){ next(); names.push(expect('NAME').v); }
    let ty = null;
    if(isTypeStart(peek()) || (at('NAME') && !at('='))) ty = parseType();
    const values = [];
    if(at('=')){
      next();
      valueCtx++;
      values.push(parseExpr());
      while(at(',') && toks[p+1].t !== ')' && toks[p+1].t !== ';'){ next(); values.push(parseExpr()); }
      valueCtx--;
    }
    return [{names, type: ty, values, isConst}];
  }

  function parseTypeDecl(){
    next(); // type
    const specs = [];
    if(at('(')){
      next();
      while(!at(')')){ specs.push(parseTypeSpec()); skipSemis(); }
      next();
    } else specs.push(parseTypeSpec());
    return {t: 'typedecl', specs};
  }
  function parseTypeSpec(){
    const name = expect('NAME').v;
    // 泛型类型参数: type Singly[T any] struct
    if(at('[')){
      next();
      let d = 1;
      while(d > 0 && !at('EOF')){ if(at('[')) d++; else if(at(']')) d--; next(); }
    }
    let ty = parseType();
    // type MyInt int — 别名/定义
    return {name, type: ty};
  }

  function parseBlock(){
    expect('{');
    const stmts = [];
    while(!at('}')){
      if(at(';')){ next(); continue; }
      stmts.push(parseStmt());
    }
    next();
    return stmts;
  }

  function parseStmt(){
    const t = peek();
    switch(t.t){
      case '{': return {t: 'block', body: parseBlock()};
      case 'var': return parseVar(false);
      case 'const': return parseConst();
      case 'type': return parseTypeDecl();
      case 'if': return parseIf();
      case 'for': return parseFor();
      case 'switch': return parseSwitch();
      case 'select': return parseSelect();
      case 'go': { next(); const call = parseExpr(); return {t: 'go', call, line: t.line}; }
      case 'defer': { next(); const call = parseExpr(); return {t: 'defer', call, line: t.line}; }
      case 'return': {
        next();
        const exprs = [];
        if(!at(';') && !at('}')){
          valueCtx++;
          exprs.push(parseExpr());
          while(at(',')){ next(); exprs.push(parseExpr()); }
          valueCtx--;
        }
        return {t: 'return', exprs, line: t.line};
      }
      case 'break': next(); return {t: 'break'};
      case 'continue': next(); return {t: 'continue'};
      case 'goto': next(); expect('NAME'); return {t: 'goto'};
      case 'fallthrough': next(); return {t: 'fallthrough'};
      case ';': next(); return {t: 'empty'};
      case 'func': {
        // func 字面量赋值 f := func(){...} 由表达式处理; 此处 func 开头的语句是闭包调用? 罕见 — 走表达式
        const e = parseExpr();
        return parseStmtTail(e);
      }
    }
    // 简单语句: 表达式/赋值/短声明
    // 先试探: NAME := / NAME, NAME := / NAME[...] = 等
    const e = parseExpr();
    return parseStmtTail(e);
  }

  function parseStmtTail(lhs){
    // 通道发送语句: ch <- v
    if(at('<-')){
      next();
      const v = parseExpr();
      return {t: 'chsend', ch: lhs, v};
    }
    // lhs 可能是 expr / expr list (逗号开头已在 parseExpr 处理? 不 — parseExpr 单个)
    if(at(',')){
      const lhsList = [lhs];
      while(at(',')){ next(); lhsList.push(parseExpr()); }
      if(at(':=') || at('=')){
        const op = next().t;
        const rhs = [];
        valueCtx++;
        rhs.push(parseExpr());
        while(at(',')){ next(); rhs.push(parseExpr()); }
        valueCtx--;
        if(op === ':=') return {t: 'shortvar', lhs: lhsList, rhs};
        return {t: 'assign', op, lhs: lhsList, rhs};
      }
      // range 语法在 for 中处理
      return {t: 'expr', e: lhsList.length === 1 ? lhs : {t: 'tuple', items: lhsList}};
    }
    if(at(':=')){
      next();
      const rhs = [];
      valueCtx++;
      rhs.push(parseExpr());
      while(at(',')){ next(); rhs.push(parseExpr()); }
      valueCtx--;
      return {t: 'shortvar', lhs: [lhs], rhs};
    }
    const ASSIGN_OPS = ['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '&^='];
    if(ASSIGN_OPS.includes(peek().t)){
      const op = next().t;
      const rhs = [];
      valueCtx++;
      rhs.push(parseExpr());
      while(at(',')){ next(); rhs.push(parseExpr()); }
      valueCtx--;
      return {t: 'assign', op, lhs: [lhs], rhs};
    }
    if(at('++') || at('--')){
      const op = next().t;
      return {t: 'incdec', op, e: lhs};
    }
    return {t: 'expr', e: lhs};
  }

  function parseIf(){
    next();
    complitOff++;
    let init = null;
    const condOrInit = parseExprOrVarDecl();
    if(at(';')){ next(); init = condOrInit; var _cond = parseExpr(); complitOff--; return finishIf(init, _cond); }
    complitOff--;
    return finishIf(null, condOrInit);
    function finishIf(init, cond){
      const then = parseBlock();
      let els = null;
      if(at('else')){
        next();
        if(at('if')) els = [parseIf()];
        else els = parseBlock();
      }
      return {t: 'if', init, cond, then, els};
    }
  }
  function parseExprOrVarDecl(){
    // NAME := expr / NAME, NAME := expr / expr
    const save = p;
    if(at('NAME')){
      try {
        const names = [expect('NAME').v];
        while(at(',') && toks[p+1].t === 'NAME'){ next(); names.push(expect('NAME').v); }
        if(at(':=')){
          next();
          const rhs = [parseExpr()];
          while(at(',')){ next(); rhs.push(parseExpr()); }
          return {t: 'shortvar', lhs: names, rhs};
        }
        p = save;
      } catch(e){ if(!e || !e.__glexerr) throw e; p = save; }
    }
    return parseExpr();
  }

  function parseFor(){
    next();
    complitOff++;
    if(at('{')){ complitOff--; return {t: 'for', init: null, cond: null, post: null, body: parseBlock()}; }
    if(at(';')){
      next();
      const cond0 = at(';') ? null : parseExpr();
      expect(';');
      const post0 = at('{') ? null : parseStmt();
      complitOff--;
      return {t: 'for', init: null, cond: cond0, post: post0, body: parseBlock()};
    }
    const save = p;
    // range 探测: for k, v := range x / for v = range ch
    if(at('NAME') || at('_') || at(',')){
      try {
        let key = null, val = null;
        const first0 = peek().t === '_' ? (next(), {t: 'blank'}) : expect('NAME').v;
        if(at(',')){
          next();
          const second0 = peek().t === '_' ? (next(), {t: 'blank'}) : expect('NAME').v;
          key = first0; val = second0;
        } else { key = first0; val = null; }
        if((at(':=') || at('=')) && toks[p+1].t === 'range'){
          const decl = at(':=');
          next(); next();
          const iter = parseExpr();
          complitOff--;
          return {t: 'range', key, val, iter, body: parseBlock(), decl};
        }
        p = save;
      } catch(e){ if(!e || !e.__glexerr) throw e; p = save; }
    }
    // init 语句(可以是 := 赋值) ; cond ; post
    const init = parseStmtTail(parseExpr());
    if(at(';')){
      next();
      const cond = at(';') ? null : parseExpr();
      expect(';');
      const post = at('{') ? null : parseStmt();
      complitOff--;
      return {t: 'for', init, cond, post, body: parseBlock()};
    }
    // for cond {} — 条件是语句包装 {t:'expr'}, 求值时需解包
    complitOff--;
    return {t: 'for', init: null, cond: init && init.t === 'expr' ? init.e : init, post: null, body: parseBlock()};
  }

  function parseSwitch(){
    next();
    complitOff++;
    let init = null;
    let tag = null;
    let isTypeSwitch = false;
    let guardVar = null;
    if(!at('{')){
      const first = parseExprOrVarDecl();
      if(at(';')){
        next();
        init = first;
        if(atv('NAME', 'x') && false){}
        if(peek().t === 'NAME' && toks[p+1].t === ':=' && toks[p+2].t === '.' && toks[p+3].t === '(' && toks[p+4].t === 'type'){
          // v := x.(type)
          guardVar = next().v;
          expect(':=');
          next(); // .
          expect('(');
          expect('type');
          expect(')');
          isTypeSwitch = true;
        } else if(!at('{')) tag = parseExpr();
      } else {
        if(first && first.t === 'shortvar' && first.rhs && first.rhs[0] && first.rhs[0].t === 'typeassert' && first.rhs[0].isTypeSwitch){
          isTypeSwitch = true;
          guardVar = typeof first.lhs[0] === 'string' ? first.lhs[0] : (first.lhs[0] && first.lhs[0].name);
          tag = first.rhs[0].x;
        } else if(first && first.t === 'expr' && first.e && first.e.t === 'typeassert' && first.e.isTypeSwitch){
          isTypeSwitch = true;
          tag = first.e.x;
        } else tag = first;
      }
    }
    complitOff--;
    expect('{');
    const cases = [];
    while(!at('}')){
      if(at('case')){
        next();
        const conds = [];
        if(isTypeSwitch){
          while(!at(':')){
            if(at('nil')){ next(); conds.push({t: 'nilcase'}); }
            else conds.push({t: 'typecase', type: parseType()});
            if(at(',')){ next(); continue; }
            break;
          }
        } else {
          conds.push({t: 'exprcase', e: parseExpr()});
          while(at(',')){ next(); conds.push({t: 'exprcase', e: parseExpr()}); }
        }
        expect(':');
        const body = [];
        while(!at('case') && !at('default') && !at('}')){ if(at(';')){ next(); continue; } body.push(parseStmt()); }
        cases.push({conds, body});
      } else if(at('default')){
        next();
        expect(':');
        const body = [];
        while(!at('case') && !at('default') && !at('}')){ if(at(';')){ next(); continue; } body.push(parseStmt()); }
        cases.push({conds: null, body});
      } else if(at(';')) next();
      else gerr('switch 语法错误: ' + tokDesc(peek()), peek().line);
    }
    next();
    return {t: isTypeSwitch ? 'typeswitch' : 'switch', init, tag, guardVar, cases};
  }

  function parseSelect(){
    next();
    expect('{');
    const cases = [];
    while(!at('}')){
      if(at('case')){
        next();
        // comm 语句: v := <-ch / v, ok := <-ch / ch <- v / <-ch
        const comm = parseSelectComm();
        expect(':');
        const body = [];
        while(!at('case') && !at('default') && !at('}')){ if(at(';')){ next(); continue; } body.push(parseStmt()); }
        cases.push({comm, body});
      } else if(at('default')){
        next(); expect(':');
        const body = [];
        while(!at('case') && !at('default') && !at('}')){ if(at(';')){ next(); continue; } body.push(parseStmt()); }
        cases.push({comm: null, body});
      } else if(at(';')) next();
      else gerr('select 语法错误', peek().line);
    }
    next();
    return {t: 'select', cases};
  }
  function parseSelectComm(){
    // 在 case 表达式位置: v := <-ch / ch <- v / <-ch
    const save = p;
    if(at('NAME') || at('_')){
      try {
        const n1 = next().v !== undefined ? next === null ? null : toks[p-1].v : null;
      } catch(e){}
      p = save;
      try {
        let n1 = peek().t === '_' ? {t: 'blank'} : expect('NAME').v;
        let n2 = null;
        if(at(',')){ next(); n2 = peek().t === '_' ? {t: 'blank'} : expect('NAME').v; }
        if(at(':=') || at('=')){
          const op = next().t;
          expect('<-');
          const ch = parseExpr();
          return {kind: 'recv', key: n1, val: n2, ch, decl: op === ':='};
        }
        p = save;
      } catch(e){ if(!e || !e.__glexerr) throw e; p = save; }
    }
    if(at('<-')){
      next();
      const ch = parseExpr();
      return {kind: 'recvonly', ch};
    }
    // 发送: ch <- v
    const ch = parseExpr();
    expect('<-');
    const v = parseExpr();
    return {kind: 'send', ch, v};
  }

  /* --- 表达式 (优先级, 低到高) ---
     1 ||  2 &&  3 == != < <= > >=  4 + - | ^  5 * / % << >> & &^
     6 一元: + - ! ^ * <- &  7 后缀: () [] . <-  8 原子 */
  function parseExpr(){ return parseBinary(1); }
  const BIN_LEVELS = [
    ['||'],
    ['&&'],
    ['==','!=','<','<=','>','>='],
    ['+','-','|','^'],
    ['*','/','%','<<','>>','&','&^'],
  ];
  function parseBinary(level){
    if(level >= BIN_LEVELS.length) return parseUnary();
    let e = parseBinary(level + 1);
    while(BIN_LEVELS[level].includes(peek().t)){
      const op = next().t;
      const r = parseBinary(level + 1);
      e = {t: 'bin', op, l: e, r};
    }
    return e;
  }
  function parseUnary(){
    const t = peek();
    if(t.t === '+' || t.t === '-' || t.t === '!' || t.t === '^' || t.t === '*' || t.t === '&' || t.t === '<-'){
      next();
      const e = parseUnary();
      return {t: 'un', op: t.t, e};
    }
    return parsePostfix();
  }
  function parsePostfix(){
    let e = parseAtom();
    while(true){
      if(at('(')) e = parseCall(e);
      else if(at('[') && (e.t === 'ident' || e.t === 'sel') && toks[p+1].t === 'NAME' && (/^[A-Z]/.test(toks[p+1].v || '') || GO_TYPE_NAMES.has(toks[p+1].v)) && toks[p+2].t === ']'){
        // 泛型实例化类型实参: NewStack[int](...) / NewStack[int]{...} — 跳过
        next(); next(); next();
        continue;
      }
      else if(at('[')) e = parseIndex(e);
      else if(at('.')){
        next();
        if(at('(')){
          // 类型断言 x.(T) / x.(type)
          next();
          if(at('type')){ next(); expect(')'); e = {t: 'typeassert', x: e, isTypeSwitch: true}; }
          else { const ty = parseType(); expect(')'); e = {t: 'typeassert', x: e, type: ty}; }
        } else {
          const name = expect('NAME').v;
          e = {t: 'sel', x: e, name};
        }
      }
      else if(at('{') && valueCtx > 0 && complitOff === 0 && (e.t === 'ident' || e.t === 'sel')) e = parseComposite(e);
      else break;
    }
    return e;
  }
  function parseCall(f){
    expect('(');
    const args = [];
    let spread = false;
    while(!at(')')){
      if(at('...')){ next(); spread = true; }
      valueCtx++;
      args.push(parseExpr());
      valueCtx--;
      if(at(',')){ next(); continue; }
      break;
    }
    expect(')');
    return {t: 'call', f, args, spread};
  }
  function parseIndex(x){
    expect('[');
    // 可能是切片 a[i:j] a[i:] a[:j] a[:] a[i:j:k]
    let low = null, high = null, max = null, isSlice = false;
    if(!at(':')) low = parseExpr();
    if(at(':')){
      isSlice = true; next();
      if(!at(']') && !at(':')) high = parseExpr();
      if(at(':')){ next(); if(!at(']')) max = parseExpr(); }
    }
    expect(']');
    return isSlice ? {t: 'slice', x, low, high, max} : {t: 'index', x, i: low};
  }
  function parseComposite(x){
    // x 必须是命名类型: []T{...} map[K]V{...} / T{...}
    // x 已解析为 expr: []T 会解析为 index? — 特殊处理: 在 parseAtom/parseUnary 层拦截
    // 此处仅处理命名类型 T{...} — x 是 sel/name
    expect('{');
    const items = [];
    while(!at('}')){
      if(at('NAME') && toks[p+1].t === ':'){
        const key = next().v;
        next();
        valueCtx++;
        items.push({key, v: parseExpr()});
        valueCtx--;
      } else {
        valueCtx++;
        items.push({v: parseExpr()});
        valueCtx--;
      }
      if(at(',')){ next(); if(at('}')) break; continue; }
      break;
    }
    expect('}');
    return {t: 'complit', typeExpr: x, items};
  }

  function parseAtom(){
    const t = peek();
    switch(t.t){
      case 'INT': next(); return {t: 'int', v: t.v};
      case 'FLOAT': next(); return {t: 'float', v: t.v};
      case 'STRING': next(); return {t: 'str', v: t.v};
      case 'CHAR': next(); return {t: 'char', v: t.v};
      case 'NAME': {
        next();
        let e = {t: 'ident', name: t.v};
        while(at('.') && toks[p+1].t === 'NAME' && toks[p+2] && (toks[p+2].t === 'STRING' || true) && false){ /* 不处理 */ break; }
        return e;
      }
      case '(': {
        next();
        const e = parseExpr();
        expect(')');
        return e;
      }
      case 'func': {
        next();
        const params = parseParams();
        const results = parseResults();
        const body = parseBlock();
        return {t: 'func lit', params, results, body};
      }
      case '[': {
        // []T{...} 或 [N]T{...} 类型 + 复合字面量
        next();
        let el;
        if(at(']')){ next(); el = parseType(); }
        else { const n = parseExpr(); expect(']'); el = parseType(); }
        if(at('{')){
          next();
          const items = [];
          while(!at('}')){
            if(at('NAME') && toks[p+1].t === ':'){ const k = next().v; next(); items.push({key: k, v: parseExpr()}); }
            else items.push({v: parseExpr()});
            if(at(',')){ next(); if(at('}')) break; continue; }
            break;
          }
          expect('}');
          return {t: 'complit', typeExpr: {t: 'slice', el}, items};
        }
        return {t: 'typeexpr', ty: {t: 'slice', el}};
      }
      case 'map': {
        next();
        expect('[');
        const k = parseType();
        expect(']');
        const v = parseType();
        if(at('{')){
          next();
          const items = [];
          while(!at('}')){
            const kk = parseExpr();
            expect(':');
            const vv = parseExpr();
            items.push({keyExpr: kk, v: vv});
            if(at(',')){ next(); if(at('}')) break; continue; }
            break;
          }
          expect('}');
          return {t: 'complit', typeExpr: {t: 'map', k, v}, items};
        }
        return {t: 'typeexpr', ty: {t: 'map', k, v}};
      }
      case 'struct': {
        const ty = parseStructType();
        if(at('{')){ /* 匿名 struct 字面量 — 罕见 */ }
        return {t: 'typeexpr', ty};
      }
      case 'interface': { const ty = parseInterfaceType(); return {t: 'typeexpr', ty}; }
      case 'chan': { next(); const el = parseType(); return {t: 'typeexpr', ty: {t: 'chan', el}}; }
      case '*': { next(); const el = parseType(); return {t: 'typeexpr', ty: {t: 'ptr', el}}; }
    }
    gerr('语法错误: 意外的 ' + tokDesc(t), t.line);
    return null;
  }

  skipSemis();
  return parseProgram();
}

globalThis.__goLex = lexGo;
  globalThis.__goParseRaw = parseGo;
  globalThis.__goParse = (src) => parseGo(src);
  globalThis.__goLexErr = GLexErr;
  globalThis.__goPanicCls = GPanic;
  globalThis.__goTypesSet = GTYPES;
})();
/* ============================================================
 * SamJS 自研 Go 引擎 — 第 2 部分：异步解释器核心(整合版)
 * goroutine / channel / select / defer / panic / recover / 指针
 * ============================================================ */
'use strict';
(function(){
const lexGo = globalThis.__goLex, parseGo = globalThis.__goParseRaw;
const GLexErr = globalThis.__goLexErr;
const GPanic = globalThis.__goPanicCls;

function isNum(v){ return typeof v === 'number' && !isNaN(v); }
function GStruct(typeName){ this.__struct = typeName || 'struct'; this.f = new Map(); }
function GChan(cap){ this.__chan = true; this.cap = cap || 0; this.buf = []; this.closed = false; this.sendQ = []; this.recvQ = []; }
function GPtr(cell){ this.__ptr = true; this.cell = cell; }
function GFuncVal(o){ this.__gfunc = true; Object.assign(this, o); }
function GError(msg){ this.__gerr = true; this.msg = msg; }
function Cell(v){ this.v = v; }
function GTuple(a){ this.__gtuple = true; this.a = a; }
function GMap(){ this.__gmap = true; this.m = new Map(); }
GMap.idSeq = 1;
function hashGKey(v){
  if(v === null || v === undefined) return 'N';
  if(typeof v === 'boolean') return 'b:' + v;
  if(typeof v === 'number') return 'n:' + v;
  if(typeof v === 'string') return 's:' + v;
  return 'o:' + (v.__id || (v.__id = ++GMap.idSeq));
}
class GEnv {
  constructor(parent){ this.v = new Map(); this.parent = parent; }
  cell(n, create){
    let e = this;
    while(e){ if(e.v.has(n)) return e.v.get(n); e = e.parent; }
    if(create){ const c = new Cell(undefined); this.v.set(n, c); return c; }
    return null;
  }
  declare(n, v){ const c = new Cell(v); this.v.set(n, c); return c; }
  get(n){
    const c = this.cell(n);
    if(!c){ const e = new Error('undefined: ' + n); e.__gnameerr = true; throw e; }
    return c.v;
  }
  set(n, v){
    const c = this.cell(n);
    if(!c){ const e = new Error('undefined: ' + n); e.__gnameerr = true; throw e; }
    c.v = v;
  }
}
class GBreak { constructor(){ this.__gbrk = true; } }
class GContinue { constructor(){ this.__gcnt = true; } }
class GReturn { constructor(vals){ this.__gret = true; this.vals = vals; } }
class GFall { constructor(){ this.__gfall = true; } }
const GTYPES_STR = new Set(['bool','byte','error','float32','float64','int','int8','int16','int32','int64',
  'rune','string','uint','uint8','uint16','uint32','uint64','uintptr','any']);

class GoInterp {
  constructor(o){
    o = o || {};
    this.out = o.out || (() => {});
    this.errOut = o.err || this.out;
    this.stdin = String(o.stdin == null ? '' : o.stdin);
    this.ipos = 0;
    this.globals = new GEnv(null);
    this.types = new Map();
    this.methods = new Map();
    this.funcs = new Map();
    this.defers = [];
    this.goroutines = new Set();
    this.modules = new Map();
    this._currentPanic = null;
    this.depth = 0;
  }
  readLine(){
    if(this.ipos >= this.stdin.length) return null;
    const nl = this.stdin.indexOf('\n', this.ipos);
    if(nl < 0){ const s = this.stdin.slice(this.ipos); this.ipos = this.stdin.length; return s; }
    const s = this.stdin.slice(this.ipos, nl);
    this.ipos = nl + 1;
    return s;
  }

  async runTop(src){
    let prog;
    try { prog = parseGo(src); }
    catch(e){
      if(e && (e.__glexerr || e instanceof GLexErr)) return {ok: false, code: 1, error: './main.go:' + (e.line || 1) + ': ' + e.msg + '\n'};
      return {ok: false, code: 1, error: '解析错误: ' + (e && e.message || e) + '\n'};
    }
    try {
      for(const d of prog.decls){
        if(d.t === 'func' && !d.recv){
          const f = new GFuncVal({name: d.name, params: d.params, results: d.results, body: d.body, env: this.globals, iv: this});
          this.funcs.set(d.name, f);
          this.globals.declare(d.name, f);
        } else if(d.t === 'func' && d.recv){
          const clean = d.recv.type.replace(/^\*/, '');
          if(!this.methods.has(clean)) this.methods.set(clean, new Map());
          this.methods.get(clean).set(d.name, new GFuncVal({
            name: d.recv.name, params: d.params, results: d.results, body: d.body, env: this.globals, iv: this,
            recvName: d.recv.name, recvPtr: d.recv.type.startsWith('*'),
          }));
        } else if(d.t === 'typedecl'){
          for(const spec of d.specs) this.types.set(spec.name, spec.type);
        } else if(d.t === 'var' || d.t === 'const'){
          for(const spec of d.specs){
            if(spec.values.length){
              const vals = [];
              for(const v of spec.values) vals.push(await this.eval(v, this.globals));
              for(let i = 0; i < spec.names.length; i++) this.globals.declare(spec.names[i], vals[i % vals.length]);
            } else {
              for(const n of spec.names) this.globals.declare(n, this.zeroValue(spec.type));
            }
          }
        }
      }
      const main = this.funcs.get('main');
      if(!main) return {ok: false, code: 1, error: '# command-line-arguments\n./main.go: undefined: main\n'};
      // 看门狗: 主协程独自阻塞在 channel 上 → deadlock
      const mainTask = this.callFunc(main, []);
      const watchdog = new Promise((res) => {
        const check = setInterval(() => {
          if(this.goroutines.size === 0 && this._mainPending){
            clearInterval(check);
            res('deadlock');
          }
        }, 1500);
        setTimeout(() => clearInterval(check), 60000);
      });
      this._mainPending = true;
      const raced = await Promise.race([mainTask, watchdog]);
      this._mainPending = false;
      if(raced === 'deadlock'){
        this.errOut('fatal error: all goroutines are asleep - deadlock!\n');
        return {ok: false, code: 2, deadlock: true};
      }
      let spins = 0;
      while(this.goroutines.size && spins < 3000){
        await new Promise((res) => setTimeout(res, 8));
        spins++;
        let allBlocked = true;
        for(const g of this.goroutines){ if(!g.__blocked){ allBlocked = false; break; } }
        if(allBlocked && this.goroutines.size > 0){
          await new Promise((res) => setTimeout(res, 30));
          allBlocked = true;
          for(const g of this.goroutines){ if(!g.__blocked){ allBlocked = false; break; } }
          if(allBlocked){
            this.errOut('fatal error: all goroutines are asleep - deadlock!\n');
            return {ok: false, code: 2, deadlock: true};
          }
        }
      }
      return {ok: true, code: 0};
    } catch(e){
      return this.formatErr(e);
    }
  }

  formatErr(e){
    if(e && e.__gpanic){
      this.errOut('panic: ' + (e.msg || this.gStr(e.v)) + '\n\ngoroutine 1 [running]:\nmain.main()\n\t./main.go:1 +0x1a\n');
      return {ok: false, code: 2};
    }
    if(e && e.__gnameerr){
      return {ok: false, code: 1, error: './main.go:1:1: ' + e.message + '\n'};
    }
    if(e && (e.__glexerr || e instanceof GLexErr)){
      return {ok: false, code: 1, error: './main.go:' + (e.line || 1) + ': ' + e.msg + '\n'};
    }
    return {ok: false, code: 1, error: '引擎内部错误: ' + (e && e.message || e) + '\n'};
  }

  zeroValue(ty){
    if(!ty) return null;
    if(ty.t === 'named'){
      if(GTYPES_STR.has(ty.name)) return this.zeroValue({t: 'builtin', name: ty.name});
      if(this.types.has(ty.name)){
        const def = this.types.get(ty.name);
        if(def.t === 'struct') return this.newStruct(def);
        if(def.t === 'interface') return null;
        return this.zeroValue(def);
      }
      // 包限定类型: sync.WaitGroup / bytes.Buffer 等 → 调用包内同名构造器
      if(ty.name.includes('.')){
        const parts = ty.name.split('.');
        const mod = this.modules.get(parts[0]);
        if(mod && mod.ns.has(parts[1])){
          const f = mod.ns.get(parts[1]);
          if(f && f.__gnative){
            const r = f.fn([]);
            return r && r.then ? null : r;
          }
        }
      }
      return null;
    }
    if(ty.t === 'builtin'){
      const n = ty.name;
      if(['int','int8','int16','int32','int64','uint','uint8','uint16','uint32','uint64','byte','rune','uintptr'].includes(n)) return 0;
      if(n === 'float32' || n === 'float64') return 0.0;
      if(n === 'string') return '';
      if(n === 'bool') return false;
      return null;
    }
    if(ty.t === 'slice' || ty.t === 'array') return [];
    if(ty.t === 'map') return new GMap();
    if(ty.t === 'struct') return this.newStruct(ty);
    if(ty.t === 'variadic') return [];
    return null;
  }
  newStruct(def){
    let name = 'struct';
    for(const [n, ty] of this.types){ if(ty === def){ name = n; break; } }
    const s = new GStruct(name);
    for(const f of def.fields){
      for(const n of f.names || []) s.f.set(n, new Cell(this.zeroValue(f.type)));
    }
    return s;
  }

  /* ---------- channel ---------- */
  async chanSend(ch, v){
    if(ch.closed) throw new GPanic(null, 'send on closed channel');
    if(ch.recvQ.length){ ch.recvQ.shift().res({v, closed: false}); return; }
    if(ch.buf.length < ch.cap){ ch.buf.push(v); return; }
    return new Promise((res) => { ch.sendQ.push({v, res}); });
  }
  async chanRecv(ch){
    if(ch.buf.length){
      const v = ch.buf.shift();
      if(ch.sendQ.length){ const s = ch.sendQ.shift(); ch.buf.push(s.v); if(s.res) s.res(); }
      return {v, closed: false};
    }
    if(ch.sendQ.length){ const s = ch.sendQ.shift(); if(s.res) s.res(); return {v: s.v, closed: false}; }
    if(ch.closed) return {v: null, closed: true};
    return new Promise((res) => { ch.recvQ.push({res}); });
  }
  chanClose(ch){
    if(ch.closed) throw new GPanic(null, 'close of closed channel');
    ch.closed = true;
    while(ch.recvQ.length) ch.recvQ.shift().res({v: null, closed: true});
    while(ch.sendQ.length){ const s = ch.sendQ.shift(); if(s.res) s.res(); }
  }

  /* ---------- 语句 ---------- */
  async exec(st, env){
    switch(st.t){
      case 'empty': return;
      case 'block': { const be = new GEnv(env); for(const s of st.body) await this.exec(s, be); return; }
      case 'expr': {
        const items = Array.isArray(st.e) ? st.e : [st.e];
        for(const e of items) await this.eval(e, env);
        return;
      }
      case 'chsend': {
        const ch = await this.eval(st.ch, env);
        await this.chanSend(ch, await this.eval(st.v, env));
        return;
      }
      case 'shortvar': {
        if(st.rhs.length === 1 && st.lhs.length === 2 && st.rhs[0].t === 'un' && st.rhs[0].op === '<-'){
          const ch = await this.eval(st.rhs[0].e, env);
          const r = await this.chanRecv(ch);
          this.bindNames(st.lhs, [r.v, !r.closed], env);
          return;
        }
        // v, ok := m[k] — map 双值读
        if(st.rhs.length === 1 && st.lhs.length === 2 && st.rhs[0].t === 'index'){
          const mobj = await this.eval(st.rhs[0].x, env);
          if(mobj && mobj.__gmap){
            const mkey = await this.eval(st.rhs[0].i, env);
            const mh = hashGKey(mkey);
            const mhas = mobj.m.has(mh);
            this.bindNames(st.lhs, [mhas ? mobj.m.get(mh)[1] : (mobj.valType ? this.zeroValue(mobj.valType) : null), mhas], env);
            return;
          }
        }
        if(st.rhs.length === 1 && st.lhs.length > 1){
          const v = await this.eval(st.rhs[0], env);
          const parts = v && v.__gtuple ? v.a : [v];
          this.bindNames(st.lhs, parts, env);
          return;
        }
        // Go 语义: 先全部求值 RHS (支持 a, b := b, a)
        const svVals = [];
        for(let i = 0; i < st.rhs.length; i++) svVals.push(await this.eval(st.rhs[i], env));
        for(let i = 0; i < st.lhs.length; i++){
          const nm = this.lhsName(st.lhs[i]);
          if(nm === '_') continue;
          env.declare(nm || ('tmp' + i), svVals[i]);
        }
        return;
      }
      case 'assign': {
        if(st.rhs.length === 1 && st.lhs.length === 2 && st.rhs[0].t === 'un' && st.rhs[0].op === '<-'){
          const ch = await this.eval(st.rhs[0].e, env);
          const r = await this.chanRecv(ch);
          await this.assignTo(st.lhs[0], r.v, env);
          await this.assignTo(st.lhs[1], !r.closed, env);
          return;
        }
        // v, ok = m[k] — map 双值读
        if(st.rhs.length === 1 && st.lhs.length === 2 && st.rhs[0].t === 'index'){
          const mobj = await this.eval(st.rhs[0].x, env);
          if(mobj && mobj.__gmap){
            const mkey = await this.eval(st.rhs[0].i, env);
            const mh = hashGKey(mkey);
            const mhas = mobj.m.has(mh);
            await this.assignTo(st.lhs[0], mhas ? mobj.m.get(mh)[1] : (mobj.valType ? this.zeroValue(mobj.valType) : null), env);
            await this.assignTo(st.lhs[1], mhas, env);
            return;
          }
        }
        if(st.rhs.length === 1 && st.lhs.length > 1){
          const v = await this.eval(st.rhs[0], env);
          const parts = v && v.__gtuple ? v.a : [v];
          for(let i = 0; i < st.lhs.length; i++) await this.assignTo(st.lhs[i], parts[i] !== undefined ? parts[i] : null, env);
          return;
        }
        // Go 语义: 多重赋值先全部求值 RHS 再逐个赋值 (支持 a, b = b, a 交换)
        const rhVals = st.rhs.map((r) => (st.op === '=' ? null : r));
        if(st.op === '='){
          for(let i = 0; i < st.rhs.length; i++) rhVals[i] = await this.eval(st.rhs[i], env);
        }
        for(let i = 0; i < st.lhs.length; i++){
          if(st.op === '='){ await this.assignTo(st.lhs[i], rhVals[i], env); }
          else {
            const op = st.op.slice(0, -1);
            const cur = await this.eval(st.lhs[i], env);
            await this.assignTo(st.lhs[i], this.binop(op, cur, await this.eval(st.rhs[i], env)), env);
          }
        }
        return;
      }
      case 'incdec': {
        const cur = await this.eval(st.e, env);
        await this.assignTo(st.e, cur + (st.op === '++' ? 1 : -1), env);
        return;
      }
      case 'var': case 'const': {
        for(const spec of st.specs){
          if(spec.values.length){
            for(let i = 0; i < spec.names.length; i++) env.declare(spec.names[i], await this.eval(spec.values[i], env));
          } else {
            for(const n of spec.names) env.declare(n, this.zeroValue(spec.type));
          }
        }
        return;
      }
      case 'typedecl': {
        for(const spec of st.specs) this.types.set(spec.name, spec.type);
        return;
      }
      case 'if': {
        const ie = st.init ? new GEnv(env) : env;
        if(st.init) await this.exec(st.init, ie);
        if(this.truthy(await this.eval(st.cond, ie))) await this.execBlock(st.then, ie);
        else if(st.els) for(const s of st.els) await this.exec(s, ie);
        return;
      }
      case 'for': {
        const fe = new GEnv(env);
        if(st.init) await this.exec(st.init, fe);
        while(st.cond === null || this.truthy(await this.eval(st.cond, fe))){
          try {
            await this.execBlock(st.body, fe);
            if(st.post) await this.exec(st.post, fe);
          } catch(e){
            if(e instanceof GBreak) break;
            if(e instanceof GContinue) continue;
            throw e;
          }
        }
        return;
      }
      case 'range': {
        const re = new GEnv(env);
        const iter = await this.eval(st.iter, re);
        await this.execRange(st, iter, re);
        return;
      }
      case 'switch': {
        const se = new GEnv(env);
        if(st.init) await this.exec(st.init, se);
        const tag = st.tag ? await this.eval(st.tag, se) : null;
        for(let ci = 0; ci < st.cases.length; ci++){
          const cs = st.cases[ci];
          if(cs.conds === null) continue;
          let matched = false;
          for(const cd of cs.conds){
            if(this.gEq(tag, await this.eval(cd.e, se))){ matched = true; break; }
          }
          if(!matched) continue;
          try { await this.execCaseBody(cs.body, se); }
          catch(e){
            if(e instanceof GBreak) return;
            if(e instanceof GFall){
              const next2 = st.cases[ci + 1];
              if(next2){ try { await this.execCaseBody(next2.body, se); } catch(e2){ if(!(e2 instanceof GBreak)) throw e2; } }
              return;
            }
            throw e;
          }
          return;
        }
        for(const cs of st.cases){
          if(cs.conds === null){
            try { await this.execCaseBody(cs.body, se); } catch(e){ if(e instanceof GBreak) return; throw e; }
            return;
          }
        }
        return;
      }
      case 'typeswitch': {
        const te = new GEnv(env);
        if(st.init) await this.exec(st.init, te);
        const x = await this.eval(st.tag, te);
        for(const cs of st.cases){
          if(cs.conds === null){
            if(st.guardVar) te.declare(st.guardVar, x);
            try { await this.execCaseBody(cs.body, te); } catch(e){ if(e instanceof GBreak) return; throw e; }
            return;
          }
          for(const cd of cs.conds){
            let hit = false;
            if(cd.t === 'nilcase') hit = (x === null || x === undefined);
            else hit = this.typeMatches(x, cd.type);
            if(hit){
              if(st.guardVar) te.declare(st.guardVar, x);
              try { await this.execCaseBody(cs.body, te); } catch(e){ if(e instanceof GBreak) return; throw e; }
              return;
            }
          }
        }
        return;
      }
      case 'select': {
        await this.execSelect(st, env);
        return;
      }
      case 'go': {
        // Go 语义: go 语句的函数与实参立即求值
        const preFn = await this.eval(st.call.f, env);
        const preArgs = [];
        for(const a of st.call.args) preArgs.push(await this.eval(a, env));
        this.spawnGoroutinePre(preFn, preArgs);
        return;
      }
      case 'defer': {
        const preFn = await this.eval(st.call.f, env);
        const preArgs = [];
        for(const a of st.call.args) preArgs.push(await this.eval(a, env));
        this.defers.push({call: st.call, env, preFn, preArgs});
        return;
      }
      case 'return': {
        const vals = [];
        if(st.exprs.length){
          if(st.exprs.length === 1){
            const v = await this.eval(st.exprs[0], env);
            const parts = v && v.__gtuple ? v.a : null;
            if(parts) vals.push(...parts);
            else vals.push(v);
          } else {
            for(const e of st.exprs) vals.push(await this.eval(e, env));
          }
        }
        throw new GReturn(vals);
      }
      case 'break': throw new GBreak();
      case 'continue': throw new GContinue();
      case 'fallthrough': throw new GFall();
      case 'goto': return;
      case 'import': return;
    }
    throw new GPanic(null, '未知语句: ' + st.t);
  }

  lhsName(lhs){
    if(typeof lhs === 'string') return lhs;
    if(lhs && lhs.t === 'ident') return lhs.name;
    if(lhs && lhs.t === 'blank') return '_';
    return null;
  }
  bindNames(lhsList, vals, env){
    for(let i = 0; i < lhsList.length; i++){
      const nm = this.lhsName(lhsList[i]);
      if(nm === '_') continue;
      env.declare(nm || ('tmp' + i), vals[i] !== undefined ? vals[i] : null);
    }
  }
  async execCaseBody(body, env){
    const ce = new GEnv(env);
    for(const s of body) await this.exec(s, ce);
  }
  async execBlock(body, env){
    const be = new GEnv(env);
    for(const s of body) await this.exec(s, be);
  }

  async execRange(st, iter, env){
    const emit = async (k, v) => {
      try {
        if(st.key !== null && st.key !== undefined && st.key !== '_') env.declare(typeof st.key === 'string' ? st.key : this.lhsName(st.key) || 'k', k);
        if(st.val !== null && st.val !== undefined && st.val !== '_') env.declare(typeof st.val === 'string' ? st.val : this.lhsName(st.val) || 'v', v);
        await this.execBlock(st.body, env);
      } catch(e){
        if(e instanceof GBreak) return 'break';
        if(e instanceof GContinue) return 'cont';
        throw e;
      }
      return null;
    };
    if(Array.isArray(iter)){
      for(let i = 0; i < iter.length; i++){
        const r = await emit(i, iter[i]);
        if(r === 'break') return;
      }
      return;
    }
    if(typeof iter === 'string'){
      const chars = [...iter];
      for(let i = 0; i < chars.length; i++){
        const r = await emit(i, chars[i].charCodeAt(0));
        if(r === 'break') return;
      }
      return;
    }
    if(iter && iter.__gmap){
      const entries = [...iter.m.values()];
      for(const pair of entries){
        const r = await emit(pair[0], pair[1]);
        if(r === 'break') return;
      }
      return;
    }
    if(iter && iter.__chan){
      while(true){
        const r = await this.chanRecv(iter);
        if(r.closed) return;
        const rr = await emit(r.v, r.v);
        if(rr === 'break') return;
      }
    }
    if(isNum(iter)){
      for(let i = 0; i < iter; i++){
        const r = await emit(i, i);
        if(r === 'break') return;
      }
      return;
    }
    throw new GPanic(null, 'range 无法遍历该类型');
  }

  async execSelect(st, env){
    const ready = [];
    for(const cs of st.cases){
      if(cs.comm === null){ ready.push({cs, kind: 'default'}); continue; }
      const comm = cs.comm;
      const ch = await this.eval(comm.ch, env);
      if(!(ch && ch.__chan)) continue;
      if(comm.kind === 'send'){
        if(!ch.closed && (ch.buf.length < ch.cap || ch.recvQ.length)) ready.push({cs, kind: 'send', ch, v: await this.eval(comm.v, env)});
      } else {
        if(ch.buf.length || ch.sendQ.length || ch.closed) ready.push({cs, kind: 'recv', ch});
      }
    }
    if(ready.length){
      const pick = ready[Math.floor(Math.random() * ready.length)];
      await this.execSelectCase(pick, env);
      return;
    }
    for(const cs of st.cases){
      if(cs.comm === null){ await this.execCaseBody(cs.body, env); return; }
    }
    const registrations = [];
    const winner = new Promise((res) => { this._selectWinner = res; });
    let done = false;
    for(const cs of st.cases){
      const comm = cs.comm;
      const ch = await this.eval(comm.ch, env);
      if(comm.kind === 'send'){
        const v = await this.eval(comm.v, env);
        const entry = {v, res: () => {
          if(done) return;
          done = true;
          registrations.forEach(({cancel}) => cancel());
          this.chanSendDirect(ch, v);
          res({cs, kind: 'send'});
        }};
        ch.sendQ.push(entry);
        registrations.push({cancel: () => { const i = ch.sendQ.indexOf(entry); if(i >= 0) ch.sendQ.splice(i, 1); }});
      } else {
        const entry = {res: (r) => {
          if(done) return;
          done = true;
          registrations.forEach(({cancel}) => cancel());
          res({cs, kind: 'recv', r});
        }};
        ch.recvQ.push(entry);
        registrations.push({cancel: () => { const i = ch.recvQ.indexOf(entry); if(i >= 0) ch.recvQ.splice(i, 1); }});
      }
    }
    const picked = await winner;
    if(!picked) return;
    if(picked.kind === 'send'){ await this.execCaseBody(picked.cs.body, env); return; }
    const comm = picked.cs.comm;
    const r = picked.r;
    if(comm.kind === 'recv'){
      const n1 = comm.key, n2 = comm.val;
      if(n2 !== null && n2 !== undefined){
        if(n1 !== '_') env.declare(n1 === undefined ? 'v' : n1, r.v);
        if(n2 !== '_') env.declare(n2 === undefined ? 'ok' : n2, !r.closed);
      } else if(n1 !== undefined && n1 !== '_') env.declare(n1, r.v);
    }
    await this.execCaseBody(picked.cs.body, env);
  }
  async execSelectCase(pick, env){
    const comm = pick.cs.comm;
    if(pick.kind === 'default'){ await this.execCaseBody(pick.cs.body, env); return; }
    if(pick.kind === 'send'){
      await this.chanSend(pick.ch, pick.v);
      await this.execCaseBody(pick.cs.body, env);
      return;
    }
    const r = pick.r || await this.chanRecv(pick.ch);
    if(comm && comm.kind === 'recv' && comm.key !== undefined){
      const n1 = comm.key, n2 = comm.val;
      if(n2 !== null && n2 !== undefined){
        if(n1 !== '_') env.declare(n1 === undefined ? 'v' : n1, r.v);
        if(n2 !== '_') env.declare(n2 === undefined ? 'ok' : n2, !r.closed);
      } else if(n1 !== undefined && n1 !== '_') env.declare(n1, r.v);
    }
    await this.execCaseBody(pick.cs.body, env);
  }
  chanSendDirect(ch, v){
    if(ch.recvQ.length){ ch.recvQ.shift().res({v, closed: false}); return; }
    if(!ch.closed && ch.buf.length < ch.cap) ch.buf.push(v);
  }

  spawnGoroutinePre(preFn, preArgs){
    const g = {__blocked: false};
    const task = (async () => {
      this.goroutines.add(g);
      try {
        await this.callValue(preFn, preArgs.slice(), false);
      } catch(e){
        if(e && e.__gpanic) this.errOut('panic: ' + (e.msg || this.gStr(e.v)) + '\n');
      }
      finally { this.goroutines.delete(g); }
    })();
    return task;
  }

  async assignTo(lhs, val, env){
    if(lhs.t === 'ident'){
      const c = env.cell(lhs.name, true);
      c.v = val;
      return;
    }
    if(lhs.t === 'blank') return;
    if(lhs.t === 'index'){
      const obj = await this.eval(lhs.x, env);
      const idx = await this.eval(lhs.i, env);
      if(Array.isArray(obj)) obj[typeof idx === 'number' ? idx : parseInt(idx)] = val;
      else if(obj && obj.__gmap) obj.m.set(hashGKey(idx), [idx, val]);
      else if(typeof obj === 'string') throw new GPanic(null, '无法修改字符串内容');
      return;
    }
    if(lhs.t === 'sel'){
      const raw = await this.eval(lhs.x, env);
      const obj = raw && raw.__ptr ? raw.cell.v : raw;
      if(obj && obj.__struct){
        if(obj.f.has(lhs.name)) obj.f.get(lhs.name).v = val;
        else obj.f.set(lhs.name, new Cell(val));
        return;
      }
      throw new GPanic(null, '无法设置字段 ' + lhs.name);
    }
    if(lhs.t === 'un' && lhs.op === '*'){
      const p = await this.eval(lhs.e, env);
      if(p && p.__ptr){ p.cell.v = val; return; }
      throw new GPanic(null, 'runtime error: invalid memory address or nil pointer dereference');
    }
    throw new GPanic(null, '无法赋值到该表达式');
  }

  deref(v){
    if(v && v.__ptr) return v.cell.v;
    return v;
  }

  typeMatches(v, ty){
    if(!ty) return false;
    if(ty.t === 'named'){
      const n = ty.name;
      if(n === 'string') return typeof v === 'string';
      if(['int','int8','int16','int32','int64'].includes(n)) return isNum(v) && Number.isInteger(v);
      if(['float32','float64'].includes(n)) return isNum(v);
      if(n === 'bool') return typeof v === 'boolean';
      if(n === 'error') return !!(v && (v.__gerr || (v.__struct && this.methods.has(v.__struct) && this.methods.get(v.__struct).has('Error'))));
      if(n === 'any') return true;
      if(v && v.__struct && v.__struct === n) return true;
      return false;
    }
    if(ty.t === 'slice') return Array.isArray(v);
    if(ty.t === 'map') return !!(v && v.__gmap);
    if(ty.t === 'ptr') return !!(v && v.__ptr);
    if(ty.t === 'chan') return !!(v && v.__chan);
    if(ty.t === 'struct') return !!(v && v.__struct);
    return false;
  }

  truthy(v){ return v === true; }
  gEq(a, b){
    if(a === b) return true;
    if(isNum(a) && isNum(b)) return a === b;
    if(typeof a === 'string' && typeof b === 'string') return a === b;
    if(typeof a === 'boolean' && typeof b === 'boolean') return a === b;
    if((a === null && b === undefined) || (a === undefined && b === null)) return true;
    if(a && a.__gerr && b && b.__gerr) return a.msg === b.msg;
    return false;
  }
  binop(op, a, b){
    if(op === '+'){
      if(typeof a === 'string' && typeof b === 'string') return a + b;
      if(typeof a === 'number' && typeof b === 'number') return a + b;
      throw new GPanic(null, 'invalid operation: 类型不匹配');
    }
    if(op === '-') return a - b;
    if(op === '*') return a * b;
    if(op === '/'){
      if(b === 0) throw new GPanic(null, 'runtime error: integer divide by zero');
      if(Number.isInteger(a) && Number.isInteger(b)) return Math.trunc(a / b);
      return a / b;
    }
    if(op === '%'){
      if(b === 0) throw new GPanic(null, 'runtime error: integer divide by zero');
      return a % b;
    }
    if(op === '==') return this.gEq(a, b);
    if(op === '!=') return !this.gEq(a, b);
    if(op === '<') return a < b;
    if(op === '<=') return a <= b;
    if(op === '>') return a > b;
    if(op === '>=') return a >= b;
    if(op === '&&') return this.truthy(a) && this.truthy(b);
    if(op === '||') return this.truthy(a) || this.truthy(b);
    if(op === '&') return a & b;
    if(op === '|') return a | b;
    if(op === '^') return a ^ b;
    if(op === '&^') return a & ~b;
    if(op === '<<') return a << b;
    if(op === '>>') return a >> b;
    throw new GPanic(null, '未知运算符 ' + op);
  }

  gStr(v){
    if(v === null || v === undefined) return '<nil>';
    if(typeof v === 'string') return v;
    if(typeof v === 'number') return String(v);
    if(typeof v === 'boolean') return v ? 'true' : 'false';
    if(Array.isArray(v)) return '[' + v.map(x => this.gStr(x)).join(' ') + ']';
    if(v && v.__gerr) return v.msg;
    if(v && v.__struct){
      const m = this.methods.get(v.__struct);
      if(m && (m.has('String') || m.has('Error'))){
        const mn = m.has('String') ? 'String' : 'Error';
        const f = m.get(mn);
        try {
          const r = this.callFuncSyncGeneric({...f, recvVal: v}, []);
          if(typeof r === 'string') return r;
        } catch(e){}
      }
      const parts = [];
      for(const [k, c] of v.f) parts.push(k + ':' + this.gStr(c.v));
      return '{' + parts.join(' ') + '}';
    }
    if(v && v.__gmap) return 'map[' + [...v.m.values()].map(p => this.gStr(p[0]) + ':' + this.gStr(p[1])).join(' ') + ']';
    if(v && v.__chan) return v.cap ? 'chan with buffer ' + v.cap : 'unbuffered chan';
    if(v && v.__ptr) return '0x' + (v.__id || (v.__id = ++GMap.idSeq)).toString(16);
    if(v && v.__gtuple) return '(' + v.a.map(x => this.gStr(x)).join(', ') + ')';
    return String(v);
  }
  callFuncSyncGeneric(f, args){
    const env = new GEnv(f.env);
    let ai = 0;
    for(const pp of f.params || []){
      env.declare(pp.name || ('a' + ai), args[ai] !== undefined ? args[ai] : (f.recvVal !== undefined ? f.recvVal : null));
      ai++;
    }
    if(f.recvName) env.declare(f.recvName, f.recvVal);
    const run = (st, env2) => {
      switch(st.t){
        case 'return': {
          const v = this.evalSync(st.exprs[0], env2);
          return v && v.__gtuple ? v.a : [v];
        }
        case 'expr': return this.evalSync(st.e, env2);
        case 'shortvar': {
          if(st.rhs.length === 1 && st.lhs.length > 1){
            const parts = this.evalSync(st.rhs[0], env2);
            for(let i = 0; i < st.lhs.length; i++) env2.declare(this.lhsName(st.lhs[i]) || ('t' + i), parts[i] !== undefined ? parts[i] : null);
            return null;
          }
          env2.declare(this.lhsName(st.lhs[0]) || 't0', this.evalSync(st.rhs[0], env2));
          return null;
        }
        case 'assign': {
          const c = env2.cell(this.lhsName(st.lhs[0]), true);
          if(c) c.v = this.evalSync(st.rhs[0], env2);
          return null;
        }
        case 'incdec': {
          const c = env2.cell(this.lhsName(st.e), true);
          if(c) c.v += st.op === '++' ? 1 : -1;
          return null;
        }
        case 'if': return this.truthy(this.evalSync(st.cond, env2)) ? runBlock(st.then, new GEnv(env2)) : (st.els ? runBlock(st.els, new GEnv(env2)) : null);
        case 'block': return runBlock(st.body, new GEnv(env2));
        case 'for': {
          const fe = new GEnv(env2);
          if(st.init) run(st.init, fe);
          let guard = 0;
          while((st.cond === null || this.evalSync(st.cond, fe)) && guard++ < 100000){
            runBlock(st.body, fe);
            if(st.post) run(st.post, fe);
          }
          return null;
        }
        case 'range': {
          const iter = this.evalSync(st.iter, env2);
          if(Array.isArray(iter)){
            for(let i = 0; i < iter.length; i++){
              const r2 = new GEnv(env2);
              if(st.key !== '_') r2.declare(this.lhsName(st.key) || 'k', i);
              if(st.val !== '_') r2.declare(this.lhsName(st.val) || 'v', iter[i]);
              runBlock(st.body, r2);
            }
          }
          return null;
        }
        default: return null;
      }
    };
    const runBlock = (body, env2) => { for(const s of body) run(s, env2); };
    let result = null;
    try {
      for(const s of f.body || []){
        const r2 = run(s, env);
        if(r2 !== null && r2 !== undefined){
          if(Array.isArray(r2)) result = r2.length === 1 ? r2[0] : new GTuple(r2);
          else if(r2 && r2.__gtuple) result = r2.a.length === 1 ? r2.a[0] : r2;
          else result = r2;
        }
      }
    } catch(e){ return null; }
    return result;
  }
  evalSync(e, env){
    switch(e.t){
      case 'int': case 'float': return e.v;
      case 'str': return e.v;
      case 'char': return typeof e.v === 'string' ? e.v.charCodeAt(0) : e.v;
      case 'ident': { if(e.name === 'nil') return null; if(e.name === 'true') return true; if(e.name === 'false') return false; const c = env.cell(e.name); return c ? c.v : (this.modules.get(e.name) || null); }
      case 'sel': {
        const raw = this.evalSync(e.x, env);
        const obj = raw && raw.__ptr ? raw.cell.v : raw;
        if(obj && obj.__struct){
          if(obj.f.has(e.name)) return obj.f.get(e.name).v;
          const ms = this.methods.get(obj.__struct);
          if(ms && ms.has(e.name)) return {...ms.get(e.name), recvVal: obj};
        }
        if(obj && obj.__gomod) return obj.ns.get(e.name) || null;
        return null;
      }
      case 'bin': {
        if(e.op === '&&') return this.truthy(this.evalSync(e.l, env)) && this.truthy(this.evalSync(e.r, env));
        if(e.op === '||') return this.truthy(this.evalSync(e.l, env)) || this.truthy(this.evalSync(e.r, env));
        return this.binop(e.op, this.evalSync(e.l, env), this.evalSync(e.r, env));
      }
      case 'un': {
        const v = this.evalSync(e.e, env);
        if(e.op === '-') return -v;
        if(e.op === '!') return !this.truthy(v);
        if(e.op === '^') return ~v;
        if(e.op === '*') return v && v.__ptr ? v.cell.v : v;
        return v;
      }
      case 'index': {
        const obj = this.evalSync(e.x, env);
        const idx = this.evalSync(e.i, env);
        if(Array.isArray(obj)) return obj[idx];
        if(obj && obj.__gmap){ const h = hashGKey(idx); return obj.m.has(h) ? obj.m.get(h)[1] : 0; }
        if(typeof obj === 'string') return obj.charCodeAt(idx);
        return null;
      }
      case 'call': {
        const f = this.evalSync(e.f, env);
        const args = e.args.map(a => this.evalSync(a, env));
        if(f && f.__gfunc) return this.callFuncSyncGeneric(f, args);
        if(f && f.__gnative) return f.fn(args);
        return null;
      }
      case 'complit': {
        const ty = e.typeExpr;
        if(ty.t === 'slice' || ty.t === 'array') return e.items.map(it => this.evalSync(it.v, env));
        if(ty.t === 'map'){
          const m = new GMap();
          for(const it of e.items){
            const k = it.keyExpr ? this.evalSync(it.keyExpr, env) : it.key;
            m.m.set(hashGKey(k), [k, this.evalSync(it.v, env)]);
          }
          return m;
        }
        if(ty.t === 'named' || ty.t === 'sel'){
          const def = this.types.get(ty.name);
          if(def && def.t === 'struct'){
            const s = new GStruct(ty.name);
            // 先按声明播种全部字段(位置式字面量/零值访问)
            const ordered = [];
            for(const fd of def.fields || []){
              if(fd.embed){ continue; }
              const nm = (fd.names && fd.names[0]) || fd.name;
              if(nm){ s.f.set(nm, new Cell(null)); ordered.push(nm); }
            }
            let pos = 0;
            for(const it of e.items){
              if(it.key !== undefined) s.f.set(it.key, new Cell(this.evalSync(it.v, env)));
              else { const nm = ordered[pos++]; if(nm) s.f.set(nm, new Cell(this.evalSync(it.v, env))); }
            }
            return s;
          }
        }
        return null;
      }
      default: return null;
    }
  }
}

globalThis.__goInterp = GoInterp;
globalThis.__goValues = {GStruct, GChan, GPtr, GFuncVal, GError, Cell, GMap, GTuple, GTYPES_STR, GEnv, GReturn, hashGKey, isNum, GBreak, GContinue, GFall};
})();
/* ============================================================
 * SamJS 自研 Go 引擎 — 第 3 部分：表达式求值 / 调用 / 标准库
 * fmt(strings/strconv/sort/math/errors/time/sync) 全部手写
 * ============================================================ */
'use strict';
(function(){
const GoInterp = globalThis.__goInterp;
const {GStruct, GChan, GPtr, GFuncVal, GError, Cell, GMap, GTypeDecl, GTuple, GTYPES_STR, GEnv, GReturn, hashGKey, GNameError} = globalThis.__goValues;
const GLexErr = globalThis.__goLexErr;
const GPanic = globalThis.__goPanicCls;

function GNative(name, fn){ this.__gnative = true; this.name = name; this.fn = fn; }
const isNum = (v) => typeof v === 'number' && !isNaN(v);
function GModule(name){ this.__gomod = true; this.name = name; this.ns = new Map(); }

/* ---------------- Cell 读写辅助 ---------------- */
function ptrGet(p){ const c = p.cell; return c.get ? c.get() : c.v; }
function ptrSet(p, v){ const c = p.cell; if(c.set) c.set(v); else c.v = v; }
function makeCell(getter, setter){ return {get: getter, set: setter}; }

GoInterp.prototype.eval = async function(e, env){
  switch(e.t){
    case 'int': case 'float': return e.v;
    case 'str': return e.v;
    case 'char': return e.v.charCodeAt ? e.v.charCodeAt(0) : e.v;
    case 'ident': {
      // 预声明常量优先: nil/true/false(Go 中不可遮蔽)
      if(e.name === 'nil') return null;
      if(e.name === 'true') return true;
      if(e.name === 'false') return false;
      const c = env.cell(e.name);
      if(c) return c.v;
      if(e.name === 'iota') return this.iotaVal || 0;
      if(this.modules.has(e.name)) return this.modules.get(e.name);
      { const e2 = new Error('undefined: ' + e.name); e2.__gnameerr = true; throw e2; }
    }
    case 'tuple': {
      // 逗号表达式(仅 select/多赋值场景出现)
      return e.items;
    }
    case 'bin': {
      if(e.op === '&&'){
        const l = await this.eval(e.l, env);
        if(!this.truthy(l)) return false;
        return this.truthy(await this.eval(e.r, env));
      }
      if(e.op === '||'){
        const l = await this.eval(e.l, env);
        if(this.truthy(l)) return true;
        return this.truthy(await this.eval(e.r, env));
      }
      return this.binop(e.op, await this.eval(e.l, env), await this.eval(e.r, env));
    }
    case 'un': {
      if(e.op === '&'){
        // 取地址: ident / sel / index / 复合字面量(&T{...})
        const x = e.e;
        if(x.t === 'complit' || x.t === 'braceinit'){
          const obj = await this.eval(x, env);
          return new GPtr(new Cell(obj));
        }
        if(x.t === 'ident'){
          const c = env.cell(x.name, true);
          return new GPtr(c);
        }
        if(x.t === 'sel'){
          const obj = this.deref(await this.eval(x.x, env));
          if(obj && obj.__struct){
            if(!obj.f.has(x.name)) obj.f.set(x.name, new Cell(null));
            return new GPtr(obj.f.get(x.name));
          }
        }
        if(x.t === 'index'){
          const arr = await this.eval(x.x, env);
          const idx = await this.eval(x.i, env);
          if(Array.isArray(arr)) return new GPtr(makeCell(() => arr[idx], (v) => { arr[idx] = v; }));
        }
        throw new GPanic(null, '无法取该表达式的地址');
      }
      if(e.op === '*'){
        const p = await this.eval(e.e, env);
        if(p && p.__ptr) return ptrGet(p);
        if(p === null || p === undefined) throw new GPanic(null, 'runtime error: invalid memory address or nil pointer dereference');
        return p;
      }
      if(e.op === '<-'){
        const ch = await this.eval(e.e, env);
        if(ch && ch.__chan){
          const r = await this.chanRecv(ch);
          return r.v;
        }
        return null;
      }
      const v = await this.eval(e.e, env);
      if(e.op === '-') return -v;
      if(e.op === '+') return v;
      if(e.op === '!') return !this.truthy(v);
      if(e.op === '^') return ~v;
      return v;
    }
    case 'sel': {
      const raw = await this.eval(e.x, env);
      const obj = this.deref(raw);
      // 方法调用绑定
      if(obj && obj.__struct){
        if(obj.f.has(e.name)) return obj.f.get(e.name).v;
        const ms = this.methods.get(obj.__struct);
        if(ms && ms.has(e.name)){
          const f = ms.get(e.name);
          return {...f, recvVal: obj, name: e.name};
        }
        // 嵌入结构体提升字段
        const def = this.types.get(obj.__struct);
        if(def && def.t === 'struct'){
          for(const fd of def.fields){
            if(fd.embed && fd.embed === e.name){
              const embedded = obj.f.get(e.name) ? obj.f.get(e.name).v : null;
              if(embedded) return embedded;
            }
          }
        }
        throw new GPanic(null, obj.__struct + ' 没有字段或方法 ' + e.name);
      }
      if(obj && obj.__gomod){
        if(!obj.ns.has(e.name)) throw new GNameError(obj.name + '.' + e.name);
        return obj.ns.get(e.name);
      }
      if(obj && obj.__gerr){
        if(e.name === 'Error') return new GNative('Error', () => obj.msg);
        return null;
      }
      // WaitGroup / Buffer / Mutex 等带方法属性的对象
      if(obj && typeof obj === 'object' && typeof obj[e.name] === 'function'){
        const target = obj;
        return new GNative(e.name, (a) => target[e.name](...a));
      }
      if(obj && obj.__ptr) return this.eval({t: 'sel', x: {t: 'un', op: '*', e: e.x}, name: e.name}, env);
      if(obj === null || obj === undefined) throw new GPanic(null, 'runtime error: invalid memory address or nil pointer dereference');
      if(Array.isArray(obj) && e.name === 'len') return obj.length;
      throw new GPanic(null, '类型 ' + this.gStr(obj) + ' 没有成员 ' + e.name);
    }
    case 'index': {
      const obj = await this.eval(e.x, env);
      const idx = await this.eval(e.i, env);
      if(Array.isArray(obj)){
        const i = typeof idx === 'number' ? idx : parseInt(idx);
        if(i < 0 || i >= obj.length) throw new GPanic(null, 'runtime error: index out of range [' + i + '] with length ' + obj.length);
        return obj[i];
      }
      if(typeof obj === 'string'){
        const i = typeof idx === 'number' ? idx : parseInt(idx);
        if(i < 0 || i >= obj.length) throw new GPanic(null, 'runtime error: index out of range [' + i + '] with length ' + obj.length);
        return obj.charCodeAt(i);
      }
      if(obj && obj.__gmap){
        const h = hashGKey(idx);
        if(obj.m.has(h)) return obj.m.get(h)[1];
        // 缺键返回零值: 值类型为指针时是 nil
        if(obj.valType) return this.zeroValue(obj.valType);
        return null;
      }
      if(obj && obj.__ptr) return this.eval({t: 'index', x: {t: 'un', op: '*', e: e.x}, i: e.i}, env);
      throw new GPanic(null, '该类型不支持下标');
    }
    case 'slice': {
      const obj = await this.eval(e.x, env);
      const low = e.low ? await this.eval(e.low, env) : 0;
      const high = e.high ? await this.eval(e.high, env) : (Array.isArray(obj) ? obj.length : obj.length);
      if(Array.isArray(obj)){
        if(low > high || high > obj.length) throw new GPanic(null, 'runtime error: slice bounds out of range [' + low + ':' + high + ']');
        return obj.slice(low, high);
      }
      if(typeof obj === 'string') return obj.slice(low, high);
      throw new GPanic(null, '该类型不支持切片');
    }
    case 'typeassert': {
      const x = await this.eval(e.x, env);
      if(e.isTypeSwitch) return x;
      if(this.typeMatches(x, e.type)) return x;
      throw new GPanic(null, 'interface conversion: 类型断言失败');
    }
    case 'func lit': {
      return new GFuncVal({name: '<closure>', params: e.params, results: e.results, body: e.body, env, iv: this});
    }
    case 'complit': {
      const ty = e.typeExpr;
      if(ty.t === 'slice' || ty.t === 'array'){
        const arr = [];
        for(const item of e.items){
          if(item.key !== undefined && item.keyExpr === undefined){
            // index: value 形式
            const idx = parseInt(item.key);
            arr[idx] = await this.eval(item.v, env);
          } else arr.push(await this.eval(item.v, env));
        }
        return arr;
      }
      if(ty.t === 'map'){
        const m = new GMap();
        m.valType = ty.v;
        for(const item of e.items){
          const k = item.keyExpr ? await this.eval(item.keyExpr, env) : item.key;
          m.m.set(hashGKey(k), [k, await this.eval(item.v, env)]);
        }
        return m;
      }
      const tname = ty.t === 'named' ? ty.name : (ty.t === 'ident' ? ty.name : (ty.t === 'sel' ? ty.name : null));
      if(tname){
        const def = this.types.get(tname);
        if(def && def.t === 'struct'){
          const s = this.newStruct(def);
          // 位置式复合字面量: 按声明顺序映射到字段
          const ordered = (def.fields || []).filter(fd => !fd.embed).map(fd => (fd.names && fd.names[0]) || fd.name).filter(Boolean);
          let posIdx = 0;
          for(const item of e.items){
            if(item.key !== undefined) s.f.set(item.key, new Cell(await this.eval(item.v, env)));
            else { const nm = ordered[posIdx++]; if(nm) s.f.set(nm, new Cell(await this.eval(item.v, env))); }
          }
          return s;
        }
        if(def && (def.t === 'slice' || def.t === 'map')){
          return this.eval({t: 'complit', typeExpr: def, items: e.items}, env);
        }
        // 自定义命名类型包装基础值
        if(def) return this.eval(e.items[0].v, env);
      }
      if(ty.t === 'struct'){
        const s = new GStruct('struct');
        for(const item of e.items) if(item.key !== undefined) s.f.set(item.key, new Cell(await this.eval(item.v, env)));
        return s;
      }
      return null;
    }
    case 'typeexpr': return {t: 'typeexpr', ty: e.ty};
    case 'call': return this.evalCall(e, env);
  }
  throw new GLexErr('未知表达式: ' + e.t, 0);
};

const GO_BUILTIN_TYPES = new Set(['int','int8','int16','int32','int64','uint','uint8','uint16','uint32','uint64','byte','rune','float32','float64','string','bool','uintptr','complex64','complex128']);
GoInterp.prototype.evalCall = async function(e, env){
  let f;
  if(e.f && e.f.t === 'ident' && GO_BUILTIN_TYPES.has(e.f.name) && !env.cell(e.f.name)){
    f = {t: 'named', name: e.f.name}; // 类型转换 uint(2)
  } else {
    f = await this.eval(e.f, env);
  }
  const args = [];
  for(const a of e.args) args.push(await this.eval(a, env));
  return this.callValue(f, args, e.spread);
};

/* go/defer/select 复用: call 已预求值 */
GoInterp.prototype.evalCallExpr = async function(call, env, preArgs, preFn, isGo){
  const f = preFn !== undefined && preFn !== null ? preFn : await this.eval(call.f, env);
  const args = preArgs || [];
  if(!preArgs){
    for(const a of call.args) args.push(await this.eval(a, env));
  }
  return this.callValue(f, args, false);
};

GoInterp.prototype.callValue = async function(f, args, spread){
  if(globalThis.__goDbg && f && f.name === 'Push') globalThis.__goDbg('PUSH arg0 node=' + (args[0] && args[0].f && args[0].f.has && args[0].f.has('node') ? args[0].f.get('node').v : '?') + ' dist=' + (args[0] && args[0].f && args[0].f.has && args[0].f.has('dist') ? args[0].f.get('dist').v : '?'));
  if(f && f.__gfunc){
    if(spread && args.length === 1 && Array.isArray(args[0])) args = args[0].slice();
    return this.callFunc(f, args);
  }
  if(f && f.__gnative){
    if(spread && args.length === 1 && Array.isArray(args[0])) args = args[0].slice();
    return await f.fn(args);
  }
  if(f && f.__gomod){ const e2 = new Error('包不能直接调用'); e2.__gnameerr = true; throw e2; }
  if(f && f.t === 'typeexpr'){
    // 类型转换
    const ty = f.ty;
    const v = args[0];
    return this.convert(ty, v);
  }
  if(f && f.t === 'named') return this.convert(f, args[0]);
  if(f && f.t === 'ident' && ['int','int8','int16','int32','int64','uint','uint8','uint16','uint32','uint64','byte','rune','float32','float64','string','bool','uintptr','complex64','complex128'].includes(f.name)){
    return this.convert({t: 'named', name: f.name}, args[0]);
  }
  if(typeof f === 'number' || typeof f === 'string') throw new GPanic(null, '该值不可调用');
  throw new GPanic(null, '调用了一个不可调用的值');
};

GoInterp.prototype.convert = function(ty, v){
  const name = ty.t === 'named' ? ty.name : null;
  if(ty.t === 'slice' && ty.el && ty.el.t === 'named' && ty.el.name === 'byte'){
    if(typeof v === 'string') return [...v].map(c => c.charCodeAt(0));
    if(Array.isArray(v)) return v.slice();
  }
  if(ty.t === 'named' && name === 'string'){
    if(Array.isArray(v)) return v.map(x => typeof x === 'number' ? String.fromCharCode(x) : String(x)).join('');
    if(isNum(v)) return String.fromCharCode(v);
    return this.gStr(v);
  }
  if(ty.t === 'named' && ['int','int8','int16','int32','int64','uint','uint8','uint16','uint32','uint64','byte','rune'].includes(name)){
    return Math.trunc(this.toNum(v));
  }
  if(ty.t === 'named' && (name === 'float32' || name === 'float64')) return this.toNum(v);
  if(ty.t === 'named' && name === 'bool') return this.truthy(v);
  if(ty.t === 'ptr' || ty.t === 'chan' || ty.t === 'map') return v;
  return v;
};
GoInterp.prototype.toNum = function(v){
  if(isNum(v)) return v;
  if(typeof v === 'boolean') return v ? 1 : 0;
  if(typeof v === 'string'){
    const n = parseFloat(v);
    if(isNaN(n)) throw new GPanic(null, 'strconvParseFloat: parsing ' + JSON.stringify(v) + ': invalid syntax');
    return n;
  }
  if(v && v.__ptr) return this.toNum(ptrGet(v));
  return 0;
};

/* ---------------- 函数调用 + defer/recover ---------------- */
GoInterp.prototype.callFunc = async function(f, args){
  const env = new GEnv(f.env);
  let ai = 0;
  for(const pp of f.params || []){
    if(pp.type && pp.type.t === 'variadic'){
      env.declare(pp.name || 'args', args.slice(ai));
      ai = args.length;
      continue;
    }
    const v = ai < args.length ? args[ai] : this.zeroValue(pp.type);
    env.declare(pp.name || ('a' + ai), v);
    ai++;
  }
  if(f.recvName !== undefined && f.recvName !== null){
    env.declare(f.recvName, f.recvVal);
  }
  const localDefers = [];
  const savedDefers = this.defers;
  this.defers = localDefers;
  try {
    for(const st of f.body || []) await this.exec(st, env);
    await this.runDefersList(localDefers);
    return null;
  } catch(e){
    if(e instanceof GReturn){
      await this.runDefersList(localDefers);
      return e.vals.length === 0 ? null : e.vals.length === 1 ? e.vals[0] : new GTuple(e.vals);
    }
    if(e && e.__gpanic){
      this._currentPanic = e;
      await this.runDefersList(localDefers);
      const recovered = e.__recovered;
      this._currentPanic = null;
      if(recovered) return null;
      throw e;
    }
    await this.runDefersList(localDefers);
    throw e;
  } finally {
    this.defers = savedDefers;
  }
};
GoInterp.prototype.runDefersList = async function(list){
  while(list.length){
    const df = list.pop();
    try { await this.evalCallExpr(df.call, df.env, df.preArgs, df.preFn); }
    catch(e2){ /* defer 内 panic: 继续 */ }
  }
};
GoInterp.prototype.recoverNow = function(){
  if(this._currentPanic){
    const p = this._currentPanic;
    p.__recovered = true;
    this._currentPanic = null;
    return p.v !== undefined && p.v !== null ? p.v : (p.msg || '');
  }
  return null;
};

/* ---------------- 格式化 ---------------- */
GoInterp.prototype.gFormat = function(v, verb, spec){
  let s;
  const hasPrec = /\.\d+/.test(spec || '');
  const prec = hasPrec ? parseInt((spec.match(/\.(\d+)/) || [0, '6'])[1]) : 6;
  switch(verb){
    case 'v': s = this.gStr(v); break;
    case 's': s = typeof v === 'string' ? v : this.gStr(v); break;
    case 'd': s = String(Math.trunc(this.toNum(v))); break;
    case 'f': s = this.toNum(v).toFixed(prec); break;
    case 'e': s = this.toNum(v).toExponential(prec); break;
    case 'g': {
      const n = this.toNum(v);
      s = parseFloat(n.toPrecision(6)).toString();
      break;
    }
    case 't': s = this.truthy(v) ? 'true' : 'false'; break;
    case 'q': s = '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'; break;
    case 'x': s = isNum(v) ? (Math.trunc(v) >>> 0).toString(16) : [...String(v)].map(c => c.charCodeAt(0).toString(16)).join(''); break;
    case 'X': s = isNum(v) ? (Math.trunc(v) >>> 0).toString(16).toUpperCase() : [...String(v)].map(c => c.charCodeAt(0).toString(16).toUpperCase()).join(''); break;
    case 'o': s = Math.trunc(this.toNum(v)).toString(8); break;
    case 'b': s = Math.trunc(this.toNum(v)).toString(2); break;
    case 'c': s = String.fromCharCode(this.toNum(v)); break;
    case 'T': s = gTypeName(v); break;
    case '%': s = '%'; break;
    default: s = this.gStr(v);
  }
  // 宽度
  const wm = (spec || '').match(/(^|[^.0-9])(\d+)$/);
  if(wm){
    const w = parseInt(wm[2]);
    if(s.length < w){
      if(spec.includes('-')) s = s.padEnd(w);
      else if(spec.includes('0') && (verb === 'd' || verb === 'f')) s = (s.startsWith('-') ? '-' : '') + s.replace('-', '').padStart(w - (s.startsWith('-') ? 1 : 0), '0');
      else s = s.padStart(w);
    }
  }
  return s;
};

/* ---------------- spawnGoroutine 覆写(等待更优雅) ---------------- */
GoInterp.prototype.spawnGoroutine = function(callExpr, env){
  const g = {blocked: false};
  const task = (async () => {
    this.goroutines.add(g);
    try {
      const f = await this.eval(callExpr.f, env);
      const args = [];
      for(const a of callExpr.args) args.push(await this.eval(a, env));
      await this.callValue(f, args, false);
    } catch(e){
      if(e && e.__gpanic) this.errOut('panic: ' + (e.msg || this.gStr(e.v)) + '\n\ngoroutine [running]:\n\t./main.go:1\n');
      else if(e && e.__gnameerr) this.errOut('goroutine error: ' + e.message + '\n');
    }
    finally { this.goroutines.delete(g); }
  })();
  return task;
};

/* ---------------- 标准库注册 ---------------- */
GoInterp.prototype.installStd = function(){
  const iv = this;
  const reg = (name, factory) => this.modules.set(name, factory());
  const mkMod = (name) => {
    const m = new GModule(name);
    const N = (n, fn) => m.ns.set(n, new GNative(n, fn));
    return {m, N};
  };

  // ---- fmt ----
  reg('fmt', () => {
    const {m, N} = mkMod('fmt');
    const sprintf = (args) => {
      const f = String(args[0]);
      let out = '', ai = 1, i = 0;
      while(i < f.length){
        const c = f[i];
        if(c !== '%'){ out += c; i++; continue; }
        let j = i + 1, spec = '';
        while(j < f.length && '0123456789.+-# '.includes(f[j])){ spec += f[j]; j++; }
        const verb = f[j]; j++;
        if(verb === '%'){ out += '%'; i = j; continue; }
        if(ai > args.length){ out += '%!' + verb + '(MISSING)'; i = j; continue; }
        out += iv.gFormat(args[ai++], verb, spec);
        i = j;
      }
      return out;
    };
    N('Printf', (a) => { iv.out(sprintf(a)); return null; });
    N('Println', (a) => { iv.out(a.map(x => iv.gStr(x)).join(' ') + '\n'); return null; });
    N('Print', (a) => { iv.out(a.map(x => iv.gStr(x)).join('')); return null; });
    N('Sprintf', (a) => sprintf(a));
    N('Sprint', (a) => a.map(x => iv.gStr(x)).join(''));
    N('Sprintln', (a) => a.map(x => iv.gStr(x)).join(' ') + '\n');
    N('Errorf', (a) => new GError(sprintf(a)));
    N('Fprintf', (a) => { iv.out(sprintf([a[1], ...a.slice(2)])); return null; });
    return m;
  });

  // ---- strings ----
  reg('strings', () => {
    const {m, N} = mkMod('strings');
    const str = (v) => typeof v === 'string' ? v : iv.gStr(v);
    N('Contains', (a) => str(a[0]).includes(str(a[1])));
    N('HasPrefix', (a) => str(a[0]).startsWith(str(a[1])));
    N('HasSuffix', (a) => str(a[0]).endsWith(str(a[1])));
    N('Join', (a) => (Array.isArray(a[0]) ? a[0] : []).map(str).join(str(a[1])));
    N('Split', (a) => str(a[0]).split(str(a[1])));
    N('SplitN', (a) => { const parts = str(a[0]).split(str(a[1])); const n = iv.toNum(a[2]); if(n > 0 && parts.length > n){ const head = parts.slice(0, n - 1); head.push(parts.slice(n - 1).join(str(a[1]))); return head; } return parts; });
    N('Fields', (a) => str(a[0]).trim().split(/\s+/).filter(x => x !== ''));
    N('Repeat', (a) => str(a[0]).repeat(iv.toNum(a[1])));
    N('Replace', (a) => { const s = str(a[0]); const old = str(a[1]); const nw = str(a[2]); const n = a.length > 3 ? iv.toNum(a[3]) : -1; if(n < 0) return s.split(old).join(nw); let out = '', from = 0, cnt = 0; while(cnt < n){ const idx = s.indexOf(old, from); if(idx < 0){ out += s.slice(from); return out; } out += s.slice(from, idx) + nw; from = idx + old.length; cnt++; } return out + s.slice(from); });
    N('ToUpper', (a) => str(a[0]).toUpperCase());
    N('ToLower', (a) => str(a[0]).toLowerCase());
    N('TrimSpace', (a) => str(a[0]).trim());
    N('Trim', (a) => { const cut = str(a[1]); let s = str(a[0]); while(s.startsWith(cut)) s = s.slice(cut.length); while(s.endsWith(cut)) s = s.slice(0, -cut.length); return s; });
    N('Index', (a) => str(a[0]).indexOf(str(a[1])));
    N('Count', (a) => { const s = str(a[0]), sub = str(a[1]); if(!sub) return s.length + 1; let c = 0, idx = 0; while((idx = s.indexOf(sub, idx)) >= 0){ c++; idx += sub.length; } return c; });
    N('Title', (a) => str(a[0]).toLowerCase().replace(/(^|\s)([a-z])/g, (m, p1, p2) => p1 + p2.toUpperCase()));
    N('EqualFold', (a) => str(a[0]).toLowerCase() === str(a[1]).toLowerCase());
    N('NewReader', (a) => ({__stringsReader: true, s: str(a[0]), pos: 0}));
    N('Builder', () => ({__stringsBuilder: true, parts: []}));
    N('Compare', (a) => str(a[0]) < str(a[1]) ? -1 : str(a[0]) > str(a[1]) ? 1 : 0);
    return m;
  });

  // ---- strconv ----
  reg('strconv', () => {
    const {m, N} = mkMod('strconv');
    N('Atoi', (a) => {
      const s = String(a[0]).trim();
      if(!/^-?\d+$/.test(s)) return new GTuple([0, new GError('strconv.Atoi: parsing ' + JSON.stringify(s) + ': invalid syntax')]);
      return new GTuple([parseInt(s, 10), null]);
    });
    N('Itoa', (a) => String(iv.toNum(a[0])));
    N('ParseFloat', (a) => { const n = parseFloat(String(a[0])); if(isNaN(n)) return new GTuple([0, new GError('invalid syntax')]); return new GTuple([n, null]); });
    N('FormatFloat', (a) => { const f = iv.toNum(a[0]); const fmtc = String(a[1]); const prec = iv.toNum(a[2]); return fmtc === 'f' ? f.toFixed(prec) : fmtc === 'e' ? f.toExponential(prec) : String(parseFloat(f.toPrecision(6))); });
    N('Quote', (a) => '"' + String(a[0]).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"');
    N('ParseInt', (a) => { const s2 = String(a[0]).trim(); const base = iv.toNum(a[1]); const n = parseInt(s2, base || 10); if(isNaN(n)) return new GTuple([0, new GError('invalid syntax')]); return new GTuple([n, null]); });
    N('FormatInt', (a) => Math.trunc(iv.toNum(a[0])).toString(iv.toNum(a[1]) || 10));
    N('ParseBool', (a) => { const s2 = String(a[0]); if(s2 === 'true' || s2 === '1') return new GTuple([true, null]); if(s2 === 'false' || s2 === '0') return new GTuple([false, null]); return new GTuple([false, new GError('invalid syntax')]); });
    return m;
  });

  // ---- sort ----
  reg('sort', () => {
    const {m, N} = mkMod('sort');
    N('Ints', (a) => { (a[0] || []).sort((x, y) => x - y); return null; });
    N('Strings', (a) => { (a[0] || []).sort(); return null; });
    N('Float64s', (a) => { (a[0] || []).sort((x, y) => x - y); return null; });
    N('Reverse', (a) => ({__sortiface: true, data: a[0], reversed: true}));
    N('Slice', (a) => { const arr = a[0]; const less = a[1]; arr.sort((x, y) => { const lv = iv.callSync2 ? null : null; return iv.truthyLess(less, x, y); }); return null; });
    N('SearchInts', (a) => { const arr = a[0]; const x = iv.toNum(a[1]); let lo = 0, hi = arr.length; while(lo < hi){ const mid = (lo + hi) >> 1; if(arr[mid] < x) lo = mid + 1; else hi = mid; } return lo; });
    N('SliceIsSorted', (a) => { const arr = a[0], less = a[1]; for(let i = 1; i < arr.length; i++) if(iv.truthy2(less, arr[i], arr[i-1])) return false; return true; });
    return m;
  });

  // ---- math ----
  reg('math', () => {
    const {m, N} = mkMod('math');
    m.ns.set('Pi', Math.PI); m.ns.set('E', Math.E); m.ns.set('Phi', (1 + Math.sqrt(5)) / 2);
    m.ns.set('MaxFloat64', Number.MAX_VALUE); m.ns.set('SmallestNonzeroFloat64', Number.MIN_VALUE);
    m.ns.set('MaxInt', 2147483647); m.ns.set('MinInt', -2147483648);
    N('Sqrt', (a) => Math.sqrt(iv.toNum(a[0])));
    N('Abs', (a) => Math.abs(iv.toNum(a[0])));
    N('Floor', (a) => Math.floor(iv.toNum(a[0])));
    N('Ceil', (a) => Math.ceil(iv.toNum(a[0])));
    N('Round', (a) => Math.round(iv.toNum(a[0])));
    N('Trunc', (a) => Math.trunc(iv.toNum(a[0])));
    N('Pow', (a) => Math.pow(iv.toNum(a[0]), iv.toNum(a[1])));
    N('Max', (a) => Math.max(iv.toNum(a[0]), iv.toNum(a[1])));
    N('Min', (a) => Math.min(iv.toNum(a[0]), iv.toNum(a[1])));
    N('Sin', (a) => Math.sin(iv.toNum(a[0])));
    N('Cos', (a) => Math.cos(iv.toNum(a[0])));
    N('Tan', (a) => Math.tan(iv.toNum(a[0])));
    N('Log', (a) => Math.log(iv.toNum(a[0])));
    N('Log2', (a) => Math.log2(iv.toNum(a[0])));
    N('Log10', (a) => Math.log10(iv.toNum(a[0])));
    N('Exp', (a) => Math.exp(iv.toNum(a[0])));
    N('Mod', (a) => iv.toNum(a[0]) % iv.toNum(a[1]));
    N('Sqrt2', () => Math.SQRT2);
    N('IsNaN', (a) => isNaN(iv.toNum(a[0])));
    N('Inf', () => Infinity);
    N('Hypot', (a) => Math.hypot(iv.toNum(a[0]), iv.toNum(a[1])));
    return m;
  });

  // ---- errors ----
  reg('errors', () => {
    const {m, N} = mkMod('errors');
    N('New', (a) => new GError(String(a[0])));
    N('Is', (a) => a[0] === a[1] || (a[0] && a[1] && a[0].msg === a[1].msg));
    N('As', () => false);
    return m;
  });

  // ---- time ----
  reg('time', () => {
    const {m, N} = mkMod('time');
    m.ns.set('Second', 1000000000);
    m.ns.set('Millisecond', 1000000);
    m.ns.set('Minute', 60000000000);
    m.ns.set('Hour', 3600000000000);
    N('Now', () => ({__gtime: true, ns: Date.now() * 1000000, Unix(){ return Math.floor(Date.now() / 1000); }, UnixMilli(){ return Date.now(); }}));
    N('Since', () => 0);
    N('Sleep', (a) => new Promise((res) => {
      const ns = iv.toNum(a[0]);
      const ms = ns >= 1000000 ? ns / 1000000 : ns / 1000000;
      setTimeout(res, Math.min(ms, 5000));
    }));
    N('Duration', () => 0);
    return m;
  });

  // ---- sync ----
  reg('sync', () => {
    const {m, N} = mkMod('sync');
    N('WaitGroup', () => ({__waitgroup: true, count: 0, waiters: [],
      Add(n){ this.count += iv.toNum(n); if(this.count <= 0){ this.count = 0; while(this.waiters.length) this.waiters.shift()(); } },
      Done(){ this.Add(-1); },
      Wait(){ if(this.count <= 0) return Promise.resolve(); return new Promise((res) => this.waiters.push(res)); },
    }));
    N('Mutex', () => ({__mutex: true,
      Lock(){ return Promise.resolve(); },
      Unlock(){ return null; },
    }));
    return m;
  });

  // ---- bytes ----
  reg('bytes', () => {
    const {m, N} = mkMod('bytes');
    N('NewBuffer', (a) => ({__gbuffer: true, data: Array.isArray(a[0]) ? a[0].slice() : [],
      Write(p){ this.data.push(...(Array.isArray(p) ? p : [])); return Array.isArray(p) ? p.length : 0; },
      WriteString(s){ for(const c of String(s)) this.data.push(c.charCodeAt(0)); return String(s).length; },
      Bytes(){ return this.data; },
      String(){ return this.data.map(x => String.fromCharCode(x)).join(''); },
      Len(){ return this.data.length; },
      Reset(){ this.data = []; return null; },
    }));
    N('NewBufferString', (a) => ({__gbuffer: true, data: [...String(a[0])].map(c => c.charCodeAt(0)),
      Write(p){ this.data.push(...(Array.isArray(p) ? p : [])); return 0; },
      WriteString(s){ for(const c of String(s)) this.data.push(c.charCodeAt(0)); return String(s).length; },
      Bytes(){ return this.data; },
      String(){ return this.data.map(x => String.fromCharCode(x)).join(''); },
      Len(){ return this.data.length; },
      Reset(){ this.data = []; return null; },
    }));
    N('Contains', (a) => { const hay = a[0] || [], needle = a[1] || []; const hs = hay.map(String.fromCharCode).join(''), ns = needle.map(String.fromCharCode).join(''); return hs.includes(ns); });
    return m;
  });

  // ---- os (常用子集) ----
  reg('os', () => {
    const {m, N} = mkMod('os');
    m.ns.set('Args', []);
    m.ns.set('Stdout', {__pystdoutG: true});
    m.ns.set('Stderr', {__pystderrG: true});
    N('Exit', (a) => { const e = new GPanic(null, '__osExit:' + iv.toNum(a[0])); e.__osExit = iv.toNum(a[0]); throw e; });
    N('Getenv', () => '');
    return m;
  });

  // ---- unicode (常用) ----
  reg('unicode', () => {
    const {m, N} = mkMod('unicode');
    N('IsLetter', (a) => /[A-Za-z]/.test(String.fromCharCode(iv.toNum(a[0]))));
    N('IsDigit', (a) => /[0-9]/.test(String.fromCharCode(iv.toNum(a[0]))));
    N('IsUpper', (a) => /[A-Z]/.test(String.fromCharCode(iv.toNum(a[0]))));
    N('IsLower', (a) => /[a-z]/.test(String.fromCharCode(iv.toNum(a[0]))));
    N('ToUpper', (a) => String.fromCharCode(iv.toNum(a[0])).toUpperCase().charCodeAt(0));
    N('ToLower', (a) => String.fromCharCode(iv.toNum(a[0])).toLowerCase().charCodeAt(0));
    return m;
  });
};

GoInterp.prototype.truthyLess = function(less, x, y){
  // sort.Slice 的 less 闭包(异步) — 简化为同步快速求值
  if(less && less.__gfunc){
    const r = this.callFuncSyncGeneric({...less, recvVal: less.recvVal}, [x, y]);
    return r === true;
  }
  return false;
};
GoInterp.prototype.truthy2 = function(less, x, y){ return this.truthyLess(less, y, x); };

/* ---------------- 表达式求值走主 eval, 上面已定义 ---------------- */
/* builtins: make/new/append/len/cap/delete/close/panic/recover/copy */
GoInterp.prototype.evalCallBuiltin = null; // 占位: 内建直接走 modules? 不 — 内建是全局 ident
GoInterp.prototype.installBuiltins = function(){
  const iv = this;
  const B = (name, fn) => this.globals.declare(name, new GNative(name, fn));
  B('make', (a) => {
    const ty = a[0];
    if(!ty || ty.t !== 'typeexpr') {
      // make(chan int) — chan 类型表达式
      if(ty && ty.t === 'typeexpr' && ty.ty.t === 'chan') return new GChan(0);
      throw new GPanic(null, 'make 需要类型参数');
    }
    const t = ty.ty;
    if(t.t === 'chan'){
      const cap = a.length > 1 ? iv.toNum(a[1]) : 0;
      return new GChan(cap);
    }
    if(t.t === 'slice'){
      const len = a.length > 1 ? iv.toNum(a[1]) : 0;
      const capv = a.length > 2 ? iv.toNum(a[2]) : len;
      const arr = new Array(len).fill(iv.zeroValue(t.el));
      arr.__cap = capv;
      return arr;
    }
    if(t.t === 'map'){ const m = new GMap(); m.valType = t.v; return m; }
    throw new GPanic(null, 'make 不支持该类型');
  });
  B('new', (a) => new GPtr(new Cell(iv.zeroValue(a[0] && a[0].ty ? a[0].ty : null))));
  B('append', (a) => {
    const arr = a[0];
    if(!Array.isArray(arr)) throw new GPanic(null, 'append 的第一个参数必须是切片');
    const out = arr.slice();
    for(let i = 1; i < a.length; i++){
      const v = a[i];
      if(Array.isArray(v) && i === a.length - 1 && arr.__spreading) out.push(...v);
      else out.push(v);
    }
    return out;
  });
  B('len', (a) => {
    const v = a[0];
    if(Array.isArray(v)) return v.length;
    if(typeof v === 'string') return v.length;
    if(v && v.__gmap) return v.m.size;
    if(v && v.__chan) return v.buf.length;
    if(v && v.__gbuffer) return v.Len();
    return 0;
  });
  B('cap', (a) => {
    const v = a[0];
    if(Array.isArray(v)) return v.__cap !== undefined ? v.__cap : v.length;
    if(v && v.__chan) return v.cap;
    return 0;
  });
  B('delete', (a) => { if(a[0] && a[0].__gmap) a[0].m.delete(hashGKey(a[1])); return null; });
  B('close', (a) => { iv.chanClose(a[0]); return null; });
  B('panic', (a) => { throw new GPanic(a[0], iv.gStr(a[0])); });
  B('recover', () => iv.recoverNow());
  B('copy', (a) => { const dst = a[0], src = a[1]; if(Array.isArray(dst) && Array.isArray(src)){ const n = Math.min(dst.length, src.length); for(let i = 0; i < n; i++) dst[i] = src[i]; return n; } return 0; });
  B('print', (a) => { iv.errOut(a.map(x => iv.gStr(x)).join('')); return null; });
  B('println', (a) => { iv.errOut(a.map(x => iv.gStr(x)).join(' ') + '\n'); return null; });
  B('Print', (a) => { iv.out(a.map(x => iv.gStr(x)).join('')); return null; });
  B('Println', (a) => { iv.out(a.map(x => iv.gStr(x)).join(' ') + '\n'); return null; });
  B('error', () => null);
  // 错误接口方法
  B('nil', () => null);
};

/* ---------------- 导出 ---------------- */
GoInterp.prototype.runTopPatched = null;
globalThis.Go3 = {
  version: '1.23-samjs',
  async run(o){
    const interp = new GoInterp(o);
    interp.installStd();
    interp.installBuiltins();
    // methods/goroutine 的 sel 解析增强: sel.x 是方法调用链
    const r = await interp.runTop(o.code);
    return r;
  },
  supported(){ return true; },
};
})();
