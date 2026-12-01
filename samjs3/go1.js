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
