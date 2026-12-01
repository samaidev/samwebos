/* ============================================================
 * SamJS 自研 C++ 引擎 — 第 1 部分：词法分析器 + 语法分析器
 * 手写实现: 类/继承/虚函数/模板/引用/lambda/异常/STL 类型
 * ============================================================ */
'use strict';
(function(){
class CLexErr { constructor(msg, line){ this.__clexerr = true; this.msg = msg; this.line = line; } }
function cerr2(msg, line){ throw new CLexErr(msg, line || 0); }

const CKW = new Set(['alignas','alignof','and','asm','auto','bool','break','case','catch','char',
  'class','const','constexpr','continue','decltype','default','delete','do','double','else','enum',
  'explicit','export','extern','false','float','for','friend','goto','if','inline','int','long',
  'mutable','namespace','new','noexcept','nullptr','operator','private','protected','public',
  'register','return','short','signed','sizeof','static','static_cast','dynamic_cast',
  'const_cast','reinterpret_cast','struct','switch','template','this','throw','true','try',
  'typedef','typeid','typename','union','unsigned','using','virtual','void','volatile','while',
  'override','std','string','vector','map','set','pair','stack','queue','priority_queue','deque',
  'size_t','endl','cin','cout','cerr']);

function lexCpp(src){
  const toks = [];
  let i = 0, line = 1;
  while(i < src.length){
    const c = src[i];
    if(c === '\n'){ line++; i++; continue; }
    if(c === ' ' || c === '\t' || c === '\r'){ i++; continue; }
    if(c === '/' && src[i+1] === '/'){ while(i < src.length && src[i] !== '\n') i++; continue; }
    if(c === '#'){ while(i < src.length && src[i] !== '\n') i++; continue; }
    if(c === '/' && src[i+1] === '*'){
      i += 2;
      while(i < src.length && !(src[i] === '*' && src[i+1] === '/')){ if(src[i] === '\n') line++; i++; }
      i += 2; continue;
    }
    if(c === '"'){
      i++; let s = '';
      while(i < src.length && src[i] !== '"'){
        if(src[i] === '\\'){
          const e = src[i+1];
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e === '\\' ? '\\' : e === '"' ? '"' : e === '0' ? '\0' : e;
          i += 2; continue;
        }
        if(src[i] === '\n') cerr2('字符串未闭合', line);
        s += src[i]; i++;
      }
      if(i >= src.length) cerr2('字符串未闭合', line);
      i++;
      toks.push({t: 'STR', v: s, line});
      continue;
    }
    if(c === "'"){
      i++; let ch = '';
      if(src[i] === '\\'){
        const e = src[i+1];
        ch = e === 'n' ? '\n' : e === 't' ? '\t' : e === '\\' ? '\\' : e === "'" ? "'" : e === '0' ? '\0' : e;
        i += 2;
      } else { ch = src[i]; i++; }
      if(src[i] !== "'") cerr2('字符字面量未闭合', line);
      i++;
      toks.push({t: 'CHR', v: ch, line});
      continue;
    }
    if(/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i+1] || ''))){
      let s = '', isFloat = false;
      if(c === '0' && /[xX]/.test(src[i+1] || '')){
        i += 2;
        while(i < src.length && /[0-9a-fA-F]/.test(src[i])){ s += src[i]; i++; }
        toks.push({t: 'INT', v: parseInt(s, 16), line});
        continue;
      }
      while(i < src.length && /[0-9]/.test(src[i])){ s += src[i]; i++; }
      if(src[i] === '.' && /[0-9]/.test(src[i+1] || '')){ isFloat = true; s += '.'; i++; while(i < src.length && /[0-9]/.test(src[i])){ s += src[i]; i++; } }
      else if(src[i] === '.' && /[fF]/.test(src[i+1] || '')){ isFloat = true; i += 2; }
      if(/[eE]/.test(src[i] || '') && /[0-9+-]/.test(src[i+1] || '')){ isFloat = true; s += src[i]; i++; if(/[+-]/.test(src[i])){ s += src[i]; i++; } while(i < src.length && /[0-9]/.test(src[i])){ s += src[i]; i++; } }
      // 后缀
      while(i < src.length && /[uUlLfF]/.test(src[i])){ if(/[fF]/.test(src[i])) isFloat = true; i++; }
      toks.push(isFloat ? {t: 'FLOAT', v: parseFloat(s), line} : {t: 'INT', v: parseInt(s, 10), line});
      continue;
    }
    if(/[A-Za-z_]/.test(c)){
      let s = '';
      while(i < src.length && /[A-Za-z0-9_]/.test(src[i])){ s += src[i]; i++; }
      // std::xxx → 去 std:: 前缀
      if(s === 'std' && src[i] === ':' && src[i+1] === ':'){
        i += 2;
        let s2 = '';
        while(i < src.length && /[A-Za-z0-9_]/.test(src[i])){ s2 += src[i]; i++; }
        toks.push({t: 'NAME', v: s2, line});
        continue;
      }
      toks.push({t: CKW.has(s) ? s : 'NAME', v: s, line});
      continue;
    }
    const OPS3 = ['<<=', '>>=', '->*'];
    const OPS2 = ['::','->','++','--','<<','>>','<=','>=','==','!=','&&','||','+=','-=','*=','/=','%=','&=','|=','^='];
    let matched = null;
    for(const op of OPS3){ if(src.startsWith(op, i)){ matched = op; break; } }
    if(!matched) for(const op of OPS2){ if(src.startsWith(op, i)){ matched = op; break; } }
    if(matched){ toks.push({t: matched, line}); i += matched.length; continue; }
    if('+-*/%<>=!&|^~()[]{},;:.?#'.includes(c)){ toks.push({t: c, line}); i++; continue; }
    cerr2('无法识别的字符: ' + JSON.stringify(c), line);
  }
  toks.push({t: 'EOF', line});
  return toks;
}

/* 类型名(用于声明识别) */
const BUILTIN_TYPES = new Set(['int','double','float','bool','char','void','long','short','unsigned','signed','auto','size_t','string','vector','map','set','pair','stack','queue','priority_queue','deque','int64_t','uint64_t','int32_t','uint32_t','int16_t','uint16_t','int8_t','uint8_t','ssize_t','intptr_t','uintptr_t','long_long','long_long_int']);

function parseCpp(src, knownClasses){
  const toks = lexCpp(src);
  let p = 0;
  const classSet = knownClasses || new Set();
  const peek = () => toks[p];
  const at = (t) => toks[p].t === t;
  const atv = (t, v) => toks[p].t === t && toks[p].v === v;
  const next = () => toks[p++];
  const expect = (t) => {
    if(toks[p].t !== t) cerr2('语法错误: 需要 ' + t + ' 但遇到 ' + tokDesc(toks[p]), toks[p].line);
    return toks[p++];
  };
  function tokDesc(t){
    if(t.t === 'EOF') return '文件结束';
    return JSON.stringify(t.v !== undefined ? String(t.v) : t.t);
  }
  const isTypeName = (tok) => (tok.t === 'NAME' && (BUILTIN_TYPES.has(tok.v) || classSet.has(tok.v))) ||
    BUILTIN_TYPES.has(tok.t);

  /* --- 类型解析 --- */
  function parseType(){
    let isConst = false, isRef = false, isPtr = false;
    while(at('const')){ next(); isConst = true; }
    if(at('unsigned') || at('signed') || at('long') || at('short')){ next(); while(at('int') || at('long') || at('unsigned') || at('short')) next(); return {t: 'type', name: 'int', const_: isConst, ref: false, ptr: false}; }
    let base;
    const t0 = peek();
    if(t0.t === 'NAME' && (BUILTIN_TYPES.has(t0.v) || classSet.has(t0.v)) || isTypeName(t0)){
      next();
      base = t0.v;
    } else if(t0.t === 'auto'){
      next();
      base = 'auto';
    } else if(t0.t === 'string' || t0.t === 'vector' || t0.t === 'map' || t0.t === 'set' || t0.t === 'pair' || t0.t === 'stack' || t0.t === 'queue' || t0.t === 'priority_queue' || t0.t === 'deque'){
      next();
      base = t0.t;
    } else if(t0.t === 'int' || t0.t === 'double' || t0.t === 'float' || t0.t === 'bool' || t0.t === 'char' || t0.t === 'void'){
      next();
      base = t0.t;
    } else if(t0.t === 'NAME' && toks[p+1] && toks[p+1].t === '<'){
      // 模板 id 作类型 (greater<T> / less<T> 等比较器)
      next();
      base = t0.v;
    } else cerr2('语法错误: 期望类型, 遇到 ' + tokDesc(t0), t0.line);
    // 模板实参 vector<int> / map<string,int>
    const targs = [];
    let targsDepth = 0;
    if(at('<')){
      next();
      let depth = 1;
      while(true){
        if(at('<')){ depth++; next(); targs.push('<'); continue; }
        if(at('>')){ depth--; targsDepth = depth; if(depth === 0){ next(); break; } next(); targs.push('>'); continue; }
        if(at('>>')){ // '>>' 分裂: 拆成两个完整 '>' 令牌 (各层各消一个, 不丢闭合)
          toks[p] = {t: '>', line: peek().line};
          toks.splice(p + 1, 0, {t: '>', line: peek().line});
          continue;
        }
        if(at(',')){ next(); targs.push(','); continue; }
        // 实参: 类型或字面量
        // NAME 后跟 '<' 视为模板 id (greater<pair<int,int>> 等比较器)
        if(isTypeName(peek()) || at('int') || at('double') || at('string') || (peek().t === 'NAME' && toks[p+1] && toks[p+1].t === '<')){ const ty = parseType(); targs.push({t: 'targ', type: ty}); }
        else targs.push(parseExpr());
        // 内层类型可能已消耗 >> — 外层若见非模板标记则结束
        if(!at('<') && !at('>') && !at('>>') && !at(',')) break;
        continue;
      }
    }
    while(targsDepth < 0 && at('>')){ next(); targsDepth++; } // 多重闭合 >>>
    // 指针/引用
    while(at('*')){ next(); isPtr = true; }
    if(at('&')){ next(); isRef = true; }
    while(at('const')){ next(); }
    return {t: 'type', name: base, const_: isConst, ref: isRef, ptr: isPtr, args: targs.length ? targs : null};
  }

  /* --- 表达式 --- */
  function parseExpr(){ return parseAssign(); }
  function parseAssign(){
    const lhs = parseTernary();
    if(['=','+=','-=','*=','/=','%=','&=','|=','^=','<<=','>>='].includes(peek().t)){
      const op = next().t;
      const r = parseAssign();
      return {t: 'assign', op, l: lhs, r};
    }
    return lhs;
  }
  function parseTernary(){
    const c = parseBin(0);
    if(at('?')){
      next();
      const a = parseExpr();
      expect(':');
      const b = parseAssign();
      return {t: 'ternary', c, a, b};
    }
    return c;
  }
  const BIN_LEVELS = [
    ['||'], ['&&'], ['|'], ['^'], ['&'],
    ['==','!='], ['<','>','<=','>='], ['<<','>>'],
    ['+','-'], ['*','/','%'],
  ];
  function parseBin(level){
    if(level >= BIN_LEVELS.length) return parseUnary();
    let e = parseBin(level + 1);
    while(BIN_LEVELS[level].includes(peek().t)){
      // 模板实参里的 < 不当小于号: 若左值是类型名后跟 <NAME>, 留给声明层处理 — 运行时少见
      const op = next().t;
      const r = parseBin(level + 1);
      e = {t: 'bin', op, l: e, r};
    }
    return e;
  }
  function parseUnary(){
    const t = peek();
    if(t.t === '!'){ next(); return {t: 'un', op: '!', e: parseUnary()}; }
    if(t.t === '-'){ next(); return {t: 'un', op: '-', e: parseUnary()}; }
    if(t.t === '+'){ next(); return {t: 'un', op: '+', e: parseUnary()}; }
    if(t.t === '~'){ next(); return {t: 'un', op: '~', e: parseUnary()}; }
    if(t.t === '*'){ next(); return {t: 'un', op: '*', e: parseUnary()}; }
    if(t.t === '&'){ next(); return {t: 'un', op: '&', e: parseUnary()}; }
    if(t.t === '++'){ next(); return {t: 'pre', op: '++', e: parseUnary()}; }
    if(t.t === '--'){ next(); return {t: 'pre', op: '--', e: parseUnary()}; }
    if(t.t === 'new') return parseNew();
    if(t.t === 'delete'){ next(); if(at('[')){ next(); expect(']'); } let e = parseUnary(); return {t: 'delete', e}; }
    if(t.t === 'throw'){ next(); const e = at(';') || at(')') ? null : parseExpr(); return {t: 'throwexpr', e}; }
    if(t.t === 'sizeof'){
      next();
      if(at('(')){
        next();
        if(isTypeName(peek()) || at('int') || at('double') || at('char') || at('bool')){
          const ty = parseType();
          expect(')');
          return {t: 'sizeof', type: ty};
        }
        const e = parseExpr();
        expect(')');
        return {t: 'sizeof', e};
      }
      return {t: 'sizeof', e: parseUnary()};
    }
    if(t.t === 'static_cast' || t.t === 'dynamic_cast' || t.t === 'const_cast' || t.t === 'reinterpret_cast'){
      next();
      expect('<');
      const ty = parseType();
      expect('>');
      expect('(');
      const e = parseExpr();
      expect(')');
      return {t: 'cast', type: ty, e};
    }
    return parsePostfix();
  }
  function parseNew(){
    next(); // new
    const ty = parseType();
    if(at('[')){ next(); const sz = parseExpr(); expect(']'); return {t: 'newarr', type: ty, size: sz}; }
    if(at('(')){
      next();
      const args = [];
      while(!at(')')){
        args.push(parseExpr());
        if(at(',')){ next(); continue; }
        break;
      }
      expect(')');
      return {t: 'new', type: ty, args};
    }
    if(at('{')){
      next();
      const args = [];
      while(!at('}')){ args.push(parseExpr()); if(at(',')){ next(); continue; } break; }
      expect('}');
      return {t: 'new', type: ty, args};
    }
    return {t: 'new', type: ty, args: []};
  }
  function parsePostfix(){
    let e = parsePrimary();
    // 表达式位置的模板构造: std::vector<int>() — 剥前缀后是 vector < 类型表 > ( )
    if(e.t === 'ident' && !e.name.includes('::') && at('<')){
      const saveT = p;
      try {
        next();
        let d2 = 1, typeish = true;
        while(d2 > 0 && !at('EOF')){
          if(at('<')){ d2++; next(); continue; }
          if(at('>')){ d2--; next(); continue; }
          if(at('>>')){ d2 -= 2; next(); continue; }
          const tk = peek();
          if(!(tk.t === 'NAME' || tk.t === ',' || isTypeName(tk) || BUILTIN_TYPES.has(tk.t))){ typeish = false; break; }
          next();
        }
        if(typeish && d2 === 0 && at('(') ){
          // 确认是临时对象构造: 模板实参表后跟调用括号
          e = {t: 'ident', name: e.name + '::ctor'};
        } else {
          p = saveT;
        }
      } catch(e2){ if(!e2 || !e2.__clexerr) throw e2; p = saveT; }
    }
    while(true){
      if(at('(')){ e = parseCall(e); continue; }
      if(at('[')){ next(); const i = parseExpr(); expect(']'); e = {t: 'index', x: e, i}; continue; }
      if(at('.') || at('->')){
        const arrow = at('->');
        next();
        if(at('template')){ next(); }
        const name = expect('NAME').v;
        e = {t: 'member', x: e, name, arrow};
        continue;
      }
      if(at('::') && toks[p+1] && toks[p+1].t === 'NAME'){
        next();
        const name = expect('NAME').v;
        if(e.t === 'ident'){
          // 命名空间/类静态 → 限定名扁平化: sorting::bubble_sort
          e = {t: 'ident', name: e.name + '::' + name};
          continue;
        }
        e = {t: 'member', x: e, name, arrow: true, scope: true};
        continue;
      }
      if(at('++')){ next(); e = {t: 'post', op: '++', e}; continue; }
      if(at('--')){ next(); e = {t: 'post', op: '--', e}; continue; }
      if(at('<') && (e.t === 'ident' || e.t === 'member')){
        // 可能是模板实参 numeric_limits<int64_t>::max / make_pair<int, char>(...)
        const save3 = p;
        next();
        let d3 = 1, ok3 = true;
        while(d3 > 0 && !at('EOF')){
          if(at('<')) d3++;
          else if(at('>')) d3--;
          else if(at('>>')) d3 -= 2;
          if(d3 <= 0){ break; }
          next();
        }
        if(at('EOF')){ ok3 = false; }
        else {
          next(); // 消耗 > 或 >>
          if(at('::') || at('(') || at('{') || at('.')){
            continue; // 确认是类型实参 — 已跳过
          }
        }
        p = save3; // 是小于号 — 回退
      }
      if(at('{') && (e.t === 'ident') && classSet.has(e.name) && !BUILTIN_TYPES.has(e.name)){
        // 自定义类 T{...} 复合初始化(仅自定义类型)
        e = parseBraceInit(e);
        continue;
      }
      break;
    }
    return e;
  }
  function parseBraceInit(typeExpr){
    expect('{');
    const items = [];
    while(!at('}')){
      items.push(parseExpr());
      if(at(',')){ next(); continue; }
      break;
    }
    expect('}');
    return {t: 'braceinit', type: typeExpr, items};
  }
  function parseCall(f){
    expect('(');
    const args = [];
    while(!at(')')){
      args.push(parseExpr());
      if(at(',')){ next(); continue; }
      break;
    }
    expect(')');
    return {t: 'call', f, args};
  }
  function parsePrimary(){
    const t = peek();
    switch(t.t){
      case 'INT': next(); return {t: 'num', v: t.v};
      case 'FLOAT': next(); return {t: 'num', v: t.v};
      case 'STR': next(); return {t: 'str', v: t.v};
      case 'CHR': next(); return {t: 'chr', v: t.v};
      case 'true': next(); return {t: 'bool', v: true};
      case 'false': next(); return {t: 'bool', v: false};
      case 'nullptr': next(); return {t: 'nullptr'};
      case 'this': next(); return {t: 'this'};
      case 'NAME':
      case 'cout': case 'cin': case 'cerr': case 'std':
      case 'string': case 'vector': case 'map': case 'set': case 'pair':
      case 'stack': case 'queue': case 'priority_queue': case 'deque': case 'size_t': case 'auto': {
        next();
        let e = {t: 'ident', name: t.v};
        // 类静态成员: Counter::count
        while(at('::') && toks[p+1].t === 'NAME'){
          next();
          e.name += '::' + next().v;
        }
        // 类型转换 T(x)
        if(at('(') && BUILTIN_TYPES.has(t.v) && !e.name.includes('::')){
          e = parseCall(e);
          e = {t: 'convert', type: {t: 'type', name: t.v}, e};
        } else if(at('{') && classSet.has(t.v) && !e.name.includes('::')){
          e = parseBraceInit(e);
        }
        return e;
      }
      case 'string': case 'vector': case 'map': case 'set': case 'pair': case 'stack': case 'queue': case 'priority_queue': case 'deque': case 'auto': case 'size_t': {
        // 类型名出现在表达式: T(...) 构造 / T{...}
        next();
        const ty = parseType();
        if(at('(')){
          const c = parseCall({t: 'ident', name: ty.name});
          return {t: 'convert', type: ty, e: c};
        }
        if(at('{')) return parseBraceInit({t: 'ident', name: ty.name});
        return {t: 'typeexpr', ty};
      }
      case 'int': case 'double': case 'float': case 'bool': case 'char': {
        next();
        const ty = {t: 'type', name: t.t};
        if(at('(')){
          const c = parseCall({t: 'ident', name: ty.name});
          return {t: 'convert', type: ty, e: c};
        }
        return {t: 'typeexpr', ty};
      }
      case '{': {
        // 花括号字面量: {10, 'c'} / {1, 2, 3} — 求值成 pair/数组
        next();
        const items = [];
        while(!at('}')){ items.push(parseExpr()); if(at(',')){ next(); continue; } break; }
        expect('}');
        return {t: 'bracelit', items, line: t.line};
      }
      case '(': {
        next();
        // lambda: [捕获](参数){body}
        if(at('[')) return parseLambda();
        // C 风格转换: (int)x / (double)x
        if((BUILTIN_TYPES.has(peek().t) || isTypeName(peek()) || at('const')) && !at('NAME')){
          const save2 = p;
          try {
            const ty = parseType();
            if(at(')')){
              next();
              const operand = parseUnary();
              return {t: 'cast', type: ty, e: operand};
            }
            p = save2;
          } catch(e){ if(!e || !e.__clexerr) throw e; p = save2; }
        }
        const e = parseExpr();
        expect(')');
        return e;
      }
      case '[': {
        return parseLambda();
      }
      case 'endl': next(); return {t: 'endl'};
    }
    cerr2('语法错误: 意外的 ' + tokDesc(t), t.line);
    return null;
  }
  function parseLambda(){
    expect('[');
    // 捕获: 忽略细节
    while(!at(']')){
      next();
    }
    expect(']');
    let params = [];
    if(at('(')) params = parseParams();
    if(at('->')){ next(); parseType(); }
    if(at('mutable') || at('noexcept')){ next(); }
    const body = parseBlock();
    return {t: 'lambda', params, body};
  }

  /* --- 语句 --- */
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
  function looksLikeDecl(){
    // 当前位置是否声明语句: 任何类型 token 开头
    const t = peek();
    if(t.t === 'const' || t.t === 'static' || t.t === 'constexpr' || t.t === 'inline') return true;
    if(t.t === 'NAME' && (BUILTIN_TYPES.has(t.v) || classSet.has(t.v))) return true;
    if(BUILTIN_TYPES.has(t.t)){
      // 类型关键字后须跟 变量名/</*/&/:: 才是声明; 否则可能是同名变量的表达式 (queue.t[...])
      const n1 = toks[p+1];
      if(n1 && (n1.t === 'NAME' || (n1.v && CKW.has(n1.t)) || n1.t === '<' || n1.t === '*' || n1.t === '&' || n1.t === '::')) return true;
      return false;
    }
    return false;
  }
  function parseDeclStmt(){
    let isStatic = false;
    while(at('const') || at('constexpr')){ next(); }
    if(at('static')){ next(); isStatic = true; while(at('const') || at('constexpr')) next(); }
    const ty = parseType();
    const specs = [];
    while(true){
      const nameTok = peek();
      if(nameTok.t !== 'NAME' && !(nameTok.v && CKW.has(nameTok.t))) cerr2('语法错误: 需要 NAME 但遇到 ' + tokDesc(nameTok), nameTok.line);
      let name = next().v;
      while(at('::')){ next(); name += '::' + expect('NAME').v; }
      let init = null, isArray = false, arrSize = null;
      if(at('[')){ next(); arrSize = at(']') ? null : parseExpr(); expect(']'); isArray = true; }
      if(at('(')){
        // 构造初始化 T x(1, 2)
        next();
        const args = [];
        while(!at(')')){ args.push(parseExpr()); if(at(',')){ next(); continue; } break; }
        expect(')');
        init = {t: 'ctorinit', args};
      } else if(at('{')){
        next();
        const items = [];
        while(!at('}')){ items.push(parseExpr()); if(at(',')){ next(); continue; } break; }
        expect('}');
        init = {t: 'braceinit', type: {t: 'ident', name: ty.name}, items};
      } else if(at('=')){
        next();
        if(at('{')){
          next();
          const items = [];
          while(!at('}')){ items.push(parseExpr()); if(at(',')){ next(); continue; } break; }
          expect('}');
          init = {t: 'braceinit', type: {t: 'ident', name: ty.name}, items};
        } else init = parseExpr();
      }
      specs.push({name, init, isArray, arrSize});
      if(at(',')){ next(); continue; }
      break;
    }
    expect(';');
    return {t: 'decl', type: ty, specs, isStatic};
  }
  function parseStmt(){
    const t = peek();
    switch(t.t){
      case '{': return {t: 'block', body: parseBlock()};
      case ';': next(); return {t: 'empty'};
      case 'if': {
        next();
        expect('(');
        const cond = parseExpr();
        expect(')');
        const then = parseStmt();
        let els = null;
        if(at('else')){ next(); els = parseStmt(); }
        return {t: 'if', cond, then, els};
      }
      case 'while': {
        next();
        expect('(');
        const cond = parseExpr();
        expect(')');
        const body = parseStmt();
        return {t: 'while', cond, body};
      }
      case 'do': {
        next();
        const body = parseStmt();
        expect('while');
        expect('(');
        const cond = parseExpr();
        expect(')');
        expect(';');
        return {t: 'dowhile', cond, body};
      }
      case 'for': {
        next();
        expect('(');
        // range-for: for (T x : expr) / for (auto& x : expr)
        const save = p;
        try {
          if(isTypeName(peek()) || at('const') || BUILTIN_TYPES.has(peek().t)){
            let isRef = false;
            while(at('const')) next();
            const ty = parseType();
            if(at('&') || ty.ref){ if(at('&')) next(); isRef = true; }
            const name = expect('NAME').v;
            if(at(':')){
              next();
              const iter = parseExpr();
              expect(')');
              const body = parseStmt();
              return {t: 'foreach', name, isRef, iter, body};
            }
            p = save;
          }
        } catch(e){ if(!e || !e.__clexerr) throw e; p = save; }
        // C 风格 for
        let init = null;
        if(!at(';')){
          if(looksLikeDecl()) init = parseDeclStmt();
          else { init = {t: 'expr', e: parseExpr()}; expect(';'); }
        } else next();
        const cond = at(';') ? null : parseExpr();
        expect(';');
        const post = at(')') ? null : parseExpr();
        expect(')');
        const body = parseStmt();
        return {t: 'for', init, cond, post, body};
      }
      case 'return': {
        next();
        const e = at(';') ? null : parseExpr();
        expect(';');
        return {t: 'return', e};
      }
      case 'break': next(); expect(';'); return {t: 'break'};
      case 'continue': next(); expect(';'); return {t: 'continue'};
      case 'throw': {
        next();
        const e = at(';') ? null : parseExpr();
        expect(';');
        return {t: 'throw', e};
      }
      case 'try': {
        next();
        const body = parseBlock();
        const catches = [];
        while(at('catch')){
          next();
          expect('(');
          let ctype = null, cname = null;
          if(!at(')')){
            if(at('...')){ next(); }
            else {
              ctype = parseType();
              if(at('NAME')) cname = next().v;
            }
          }
          expect(')');
          catches.push({type: ctype, name: cname, body: parseBlock()});
        }
        return {t: 'try', body, catches};
      }
      case 'switch': {
        next();
        expect('(');
        const disc = parseExpr();
        expect(')');
        expect('{');
        const cases = [];
        while(!at('}')){
          if(at('case')){
            next();
            const vals = [parseExpr()];
            while(at(',') || at(':') && false){ if(at(',')){ next(); vals.push(parseExpr()); } else break; }
            expect(':');
            const body = [];
            while(!at('case') && !at('default') && !at('}')){ if(at(';')){ next(); continue; } body.push(parseStmt()); }
            cases.push({vals, body});
          } else if(at('default')){
            next();
            expect(':');
            const body = [];
            while(!at('case') && !at('default') && !at('}')){ if(at(';')){ next(); continue; } body.push(parseStmt()); }
            cases.push({vals: null, body});
          } else if(at(';')) next();
          else cerr2('switch 语法错误: ' + tokDesc(peek()), peek().line);
        }
        next();
        return {t: 'switch', disc, cases};
      }
      case 'using': {
        // using namespace std; — 跳过
        while(!at(';') && !at('EOF')) next();
        if(at(';')) next();
        return {t: 'empty'};
      }
      case 'namespace': {
        // namespace a::b { ... } — 返回节点, 由 parseProgram 递归展平
        next();
        let nsName = at('NAME') ? next().v : '';
        while(at('::')){ next(); nsName += '::' + expect('NAME').v; }
        // 体内容是"声明序列": 函数/变量/嵌套 namespace — 复用函数探测, 避免把 T f(...) 当构造初始化
        expect('{');
        const body = [];
        while(!at('}') && !at('EOF')){
          const save2 = p;
          let handled = false;
          if(isTypeName(peek()) || at('const') || at('constexpr') || at('static') || at('inline')){
            try {
              const probe2 = parseType();
              if((at('NAME') || (peek().v && CKW.has(peek().t)))){
                const nname2 = next().v;
                if(at('(')){
                  p = save2;
                  body.push(parseFunc());
                  handled = true;
                } else if(at(';') || at('=') || at(',') || at('[')){
                  p = save2;
                  const gv2 = parseDeclStmt();
                  body.push(gv2);
                  handled = true;
                } else { p = save2; }
              } else { p = save2; }
            } catch(e2){ if(!e2 || !e2.__clexerr) throw e2; p = save2; }
          }
          if(!handled){
            const st2 = parseStmt();
            if(Array.isArray(st2)) body.push(...st2); else body.push(st2);
          }
          while(at(';')) next();
        }
        expect('}');
        return {t: 'namespace', name: nsName, body};
      }
      case 'template': return parseTemplate();
      case 'class': case 'struct': return parseClass();
      case 'typedef': { while(!at(';') && !at('EOF')) next(); if(at(';')) next(); return {t: 'empty'}; }
    }
    if(looksLikeDecl()) return parseDeclStmt();
    // 表达式语句
    const e = parseExpr();
    if(at(',')){
      // 逗号运算符: s = 4, t = 3 — 顺序求值取最后一个
      const exprs = [e];
      while(at(',')){ next(); exprs.push(parseExpr()); }
      expect(';');
      return {t: 'commaexpr', exprs};
    }
    expect(';');
    return {t: 'expr', e};
  }

  function parseParams(){
    expect('(');
    const params = [];
    while(!at(')') && !at('EOF')){
      if(at('...')){ next(); continue; }
      while(at('const')) next();
      let ty = null;
      try { ty = parseType(); } catch(e){ if(e && e.__clexerr) cerr2('参数类型解析失败: ' + e.msg, e.line); throw e; }
      let name = null;
      if(at('NAME') || at('this')){ if(at('this')){ next(); } name = expect('NAME').v; }
      if(at('[')){ next(); if(!at(']')) parseExpr(); expect(']'); ty = {t: 'type', name: 'vector', ref: true}; }
      params.push({name, type: ty});
      if(at(',')){ next(); continue; }
      break;
    }
    expect(')');
    return params;
  }

  function parseClass(){
    next(); // class/struct
    const name = expect('NAME').v;
    classSet.add(name);
    let base = null;
    if(at(':')){
      next();
      while(at('public') || at('private') || at('protected') || at('virtual')) next();
      base = expect('NAME').v;
      while(at('<')){ // 基类模板参数 — 跳过
        next();
        let d = 1;
        while(d > 0){ if(at('<')) d++; if(at('>')) d--; if(at('>>')) d -= 2; next(); }
      }
    }
    expect('{');
    const members = [];
    let access = 'public';
    while(!at('}') && !at('EOF')){
      if(at('public')){ next(); expect(':'); access = 'public'; continue; }
      if(at('private')){ next(); expect(':'); access = 'private'; continue; }
      if(at('protected')){ next(); expect(':'); access = 'protected'; continue; }
      if(at(';')){ next(); continue; }
      if(at('template')){
        // 成员模板 — 跳过整个声明
        while(!at(';') && !at('}') && !at('EOF')){ if(at('{')){ let d = 1; next(); while(d > 0 && !at('EOF')){ if(at('{')) d++; if(at('}')) d--; next(); } break; } next(); }
        if(at(';')) next();
        continue;
      }
      const m = parseMember(name);
      if(m) members.push({...m, access});
    }
    expect('}');
    if(at(';')) next();
    return {t: 'class', name, base, members};
  }
  function parseMember(clsName){
    let isStatic = false, isVirtual = false, isInline = false, isPure = false, isExplicit = false;
    while(true){
      if(at('virtual')){ isVirtual = true; next(); continue; }
      if(at('static')){ isStatic = true; next(); continue; }
      if(at('inline')){ isInline = true; next(); continue; }
      if(at('explicit')){ isExplicit = true; next(); continue; }
      if(at('const')){ /* 顶层 const 会在 parseType 处理 */ break; }
      break;
    }
    // 构造/析构: ClassName(...) / ~ClassName()
    if(at('~')){
      next();
      expect('NAME');
      expect('(');
      while(!at(')')) next();
      expect(')');
      let body = null;
      if(at('{')) body = parseBlock();
      else if(at('=') ){ next(); if(at('default') || at('delete')) next(); expect(';'); }
      else expect(';');
      return {kind: 'dtor', body};
    }
    if(atv('NAME', clsName) && toks[p+1].t === '('){
      next();
      const params = parseParams();
      // 成员初始化列表
      const inits = [];
      if(at(':')){
        next();
        while(!at('{')){
          const iname = expect('NAME').v;
          if(at('(')){ next(); const args = []; while(!at(')')){ args.push(parseExpr()); if(at(',')){ next(); continue; } break; } expect(')'); inits.push({name: iname, args}); }
          else if(at('{')){ next(); const args = []; while(!at('}')){ args.push(parseExpr()); if(at(',')){ next(); continue; } break; } expect('}'); inits.push({name: iname, args}); }
          if(at(',')){ next(); continue; }
          break;
        }
      }
      let body = null;
      if(at('{')) body = parseBlock();
      else expect(';');
      return {kind: 'ctor', params, body, inits};
    }
    // 返回类型 (含模板返回 vector<T> 等)
    let ret = null;
    try { ret = parseType(); } catch(e){ throw e; }
    // operator 重载
    if(at('operator')){
      next();
      let op = null;
      const OPTOKS = ['+','-','*','/','%','==','!=','<','<=','>','>=','<<','>>','&&','||','++','--','+=','-=','()','[]'];
      const t1 = peek();
      if(t1.t === '(' && toks[p+1].t === ')'){ next(); next(); op = '()'; }
      else if(t1.t === '[' && toks[p+1].t === ']'){ next(); next(); op = '[]'; }
      else if(OPTOKS.includes(t1.t)){ next(); op = t1.t; }
      else if(t1.t === 'NAME'){ next(); op = t1.v; } // operator new 等 — 罕见
      if(at('<') && op && op !== '()' ){ /* operator<< 模板? 跳过 */ }
      const params = parseParams();
      let body = null;
      if(at('{')) body = parseBlock();
      else if(at('=') && toks[p+1].t === 'INT' && toks[p+1].v === 0){ next(); next(); isPure = true; expect(';'); }
      else expect(';');
      return {kind: 'method', name: 'operator' + (op || ''), ret, params, body, isStatic, isVirtual, isPure};
    }
    const name = peek().t === 'NAME' || CKW.has(peek().t) ? next().v : expect('NAME').v;
    // 方法
    if(at('(')){
      const params = parseParams();
      // 尾置返回类型
      if(at('->')){ next(); parseType(); }
      if(at('override') || at('noexcept') || at('const')){ while(at('override') || at('noexcept') || at('const')) next(); }
      let body = null;
      if(at('{')) body = parseBlock();
      else if(at('=') && toks[p+1].t === 'INT' && toks[p+1].v === 0){ next(); next(); isPure = true; expect(';'); }
      else expect(';');
      return {kind: 'method', name, ret, params, body, isStatic, isVirtual, isPure};
    }
    // 字段
    let isArray2 = false, arrSize2 = null;
    if(at('[')){ next(); arrSize2 = at(']') ? null : parseExpr(); expect(']'); isArray2 = true; }
    let init = null;
    if(at('=')){
      next();
      init = at('{') ? (() => { next(); const items = []; while(!at('}')){ items.push(parseExpr()); if(at(',')){ next(); continue; } break; } expect('}'); return {t: 'braceinit', type: {t: 'ident', name: ret.name}, items}; })() : parseExpr();
    } else if(at('{')){
      next();
      const items = [];
      while(!at('}')){ items.push(parseExpr()); if(at(',')){ next(); continue; } break; }
      expect('}');
      init = {t: 'braceinit', type: {t: 'ident', name: ret.name}, items};
    }
    const specs = [{name, init, isArray: isArray2, arrSize: arrSize2}];
    while(at(',') && toks[p+1].t === 'NAME'){ next(); specs.push({name: expect('NAME').v, init: null}); }
    expect(';');
    return {kind: 'field', type: ret, specs, isStatic};
  }

  function parseTemplate(){
    next(); // template
    expect('<');
    const tparams = [];
    while(!at('>')){
      if(at('typename') || at('class')){ next(); if(at('NAME')){ const tp = next().v; tparams.push(tp); classSet.add(tp); } }
      if(at(',')){ next(); continue; }
      break;
    }
    expect('>');
    while(at('static') || at('inline') || at('constexpr')) next();
    // 模板函数或模板类
    if(at('class') || at('struct')){
      const cls = parseClass();
      return {t: 'class', name: cls.name, base: cls.base, members: cls.members, template: tparams};
    }
    // 模板函数 — 消耗到函数体
    let ret = parseType();
    const name = peek().t === 'NAME' || CKW.has(peek().t) ? next().v : expect('NAME').v;
    const params = parseParams();
    let body = null;
    if(at('{')) body = parseBlock();
    else expect(';');
    return {t: 'func', ret, name, params, body, template: tparams};
  }

  function parseProgram(){
    const decls = [];
    while(!at('EOF')){
      if(at(';')){ next(); continue; }
      if(at('using')){ parseStmt(); continue; }
      if(at('typedef')){ parseStmt(); continue; }
      if(at('template')){ decls.push(parseTemplate()); continue; }
      if(at('class') || at('struct')){ decls.push(parseClass()); continue; }
      if(at('namespace')){
        const d2 = parseStmt();
        flattenNamespace(d2, '', decls);
        continue;
      }
      if(at('#')){ next(); continue; }
      // 函数或全局变量
      const save = p;
      if(isTypeName(peek()) || at('const') || at('constexpr') || at('static') || at('inline') || BUILTIN_TYPES.has(peek().t)){
        while(at('constexpr') || at('inline') || at('static')) next();
        // 试探: T NAME ( → 函数; T NAME =/;/,/[ → 全局变量
        try {
          const probe = parseType();
          if(at('NAME') || (peek().v && CKW.has(peek().t))){
            const nname = next().v;
            if(at('(')){
              p = save;
              const f = parseFunc();
              decls.push(f);
              continue;
            }
            p = save;
            const gv = parseStmt(); // 全局变量
            if(gv && gv.t === 'decl') decls.push({t: 'globalvar', decl: gv});
            continue;
          }
          p = save;
        } catch(e){ if(!e || !e.__clexerr) throw e; p = save; }
      }
      // main 或其他函数
      const f = parseFunc();
      decls.push(f);
    }
    return {decls};
  }
  function flattenNamespace(node, prefix, decls){
    if(!node) return;
    if(node.t === 'namespace'){
      const full = prefix ? prefix + '::' + node.name : node.name;
      for(const d3 of node.body || []) flattenNamespace(d3, full, decls);
      return;
    }
    if(node.t === 'block'){
      for(const d3 of node.body || []) flattenNamespace(d3, prefix, decls);
      return;
    }
    if(prefix && node.t === 'func') node.name = prefix + '::' + node.name;
    if(prefix && node.t === 'class') node.name = prefix + '::' + node.name;
    decls.push(node);
  }
  function parseFunc(){
    while(at('constexpr') || at('inline') || at('static')) next();
    let isTemplate = null;
    if(at('template')){
      next();
      expect('<');
      const tparams = [];
      while(!at('>')){ if(at('typename') || at('class')){ next(); if(at('NAME')) tparams.push(next().v); } if(at(',')){ next(); continue; } break; }
      expect('>');
      isTemplate = tparams;
    }
    while(at('inline') || at('static') || at('constexpr')) next();
    while(at('const')) next();
    const ret = parseType();
    const name = peek().t === 'NAME' || CKW.has(peek().t) ? next().v : expect('NAME').v;
    const params = parseParams();
    let body = null;
    if(at('{')) body = parseBlock();
    else if(at('=') && toks[p+1].t === 'INT' && toks[p+1].v === 0){ next(); next(); expect(';'); }
    else expect(';');
    return {t: 'func', ret, name, params, body, template: isTemplate};
  }

  return parseProgram();
}

globalThis.__cppLex = lexCpp;
  globalThis.__cppParseRaw = parseCpp;
  globalThis.__cppParse = (src) => parseCpp(src, new Set());
  globalThis.__cppLexErr = CLexErr;
  globalThis.__cppBuiltinTypes = BUILTIN_TYPES;
})();
