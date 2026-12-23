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
    this.stepBudget = (o.stepBudget === undefined ? 50000000 : o.stepBudget);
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
