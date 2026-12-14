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

const BUILTIN_EXC = {
  BaseException: ['Exception','SystemExit','KeyboardInterrupt','GeneratorExit'],
  Exception: ['TypeError','ValueError','KeyError','IndexError','AttributeError','NameError',
    'ZeroDivisionError','FileNotFoundError','FileExistsError','PermissionError','OSError','IOError',
    'StopIteration','RuntimeError','RecursionError','NotImplementedError','AssertionError','EOFError',
    'ImportError','ModuleNotFoundError','OverflowError','ArithmeticError','LookupError',
    'UnicodeError','UnicodeDecodeError','TimeoutError','MemoryError','BlockingIOError','IndentationError','SyntaxError','UnicodeEncodeError'],
};
// 展开继承链: 子 → [父链]
const EXC_PARENTS = {};
for(const parent of Object.keys(BUILTIN_EXC)){
  EXC_PARENTS[parent] = EXC_PARENTS[parent] || [];
  for(const child of BUILTIN_EXC[parent]) EXC_PARENTS[child] = [parent];
}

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
  return fn;
}
function getAttr(obj, name, iv){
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
        const base = st.bases.length ? this.eval(st.bases[0], this.modEnv) : null;
        if(base && !(base instanceof PyClass)) throw new PyErr('TypeError', '类基类必须是类对象');
        const cls = new PyClass(st.name, base && base.__pyclass ? base : null);
        const cenv = new Env(this.modEnv); // 类体内可见全局/内建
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
        throw this.makeExc(v, st.line);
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
                  if(ex.name) env.setLocal(ex.name, e.val !== undefined ? e.val : e);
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

  makeExc(v, line){
    if(v instanceof PyErr) return v;
    if(typeof v === 'string'){
      const e = new PyErr('Exception', v); e.val = v; return e;
    }
    if(v && v.__pyinst){
      const cls = v.cls;
      const isBuiltinName = EXC_PARENTS.hasOwnProperty(cls.name) || cls.name === 'Exception' || cls.name === 'BaseException';
      const args = v.attrs.has('args') ? v.attrs.get('args') : [];
      const msg = Array.isArray(args) && args.length ? pyStr(args[0]) : '';
      if(!isBuiltinName){
        // 用户自定义异常: 检查是否继承 Exception
        let ok = false, c = cls;
        while(c){ if(EXC_PARENTS.hasOwnProperty(c.name) || c.name === 'Exception'){ ok = true; break; } c = c.base; }
        if(!ok) throw new PyErr('TypeError', 'exceptions must derive from BaseException');
      }
      const e = new PyErr(cls, msg);
      e.val = v;
      return e;
    }
    const e = new PyErr('TypeError', '异常必须是 Exception 的实例');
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
    // [fix] deque 可迭代：iterOf 缺 __deque 分支导致 list(d)/for x in d
    // 抛 TypeError: 'deque' object is not iterable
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
            catch(e){ if(e instanceof PyErr && (e.type === 'StopIteration' || (e.type && e.type.name === 'StopIteration'))) throw new StopIt(); throw e; }
          }};
        }
        return this.iterOf(raw, line);
      }
      const gm = lookupClass(v.cls, '__getitem__');
      if(gm){
        let i = 0;
        return {next(){
          try { return callValue(bindMethod(v, gm), [i++], {}, line); }
          catch(e){ if(e instanceof PyErr && (e.type === 'IndexError' || e.type === 'StopIteration')) throw new StopIt(); throw e; }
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
      case 'in': return pyContains(a, b, line);
      case 'not in': return !pyContains(a, b, line);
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

function pyContains(a, b, line){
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
    const im = lookupClass(b.cls, '__iter__');
    if(im){
      const raw = callValue(bindMethod(b, im), [], {}, line);
      const nx = raw && raw.__pyinst ? lookupClass(raw.cls, '__next__') : null;
      if(nx){
        while(true){
          try { if(pyEq(callValue(bindMethod(raw, nx), [], {}, line), a)) return true; }
          catch(e){ if(e instanceof PyErr && (e.type === 'StopIteration' || (e.type && e.type.name === 'StopIteration'))) return false; throw e; }
        }
      }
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
      throw new PyErr('KeyError', pyRepr(k));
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
        iv.genStack.push(collected);
        try {
          iv.execBlock(f.body, fenv);
        } finally {
          iv.genStack.pop();
        }
        return collected;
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
