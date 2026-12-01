/* ============================================================
 * SamJS 自研 C++ 引擎 — 第 3 部分：标准库 + 导出
 * iostream/iomanip/algorithm/cmath/cstdlib/string 工具 全手写
 * ============================================================ */
'use strict';
(function(){
const CppInterp = globalThis.__cppInterp;
const {CppObj, Cell, CppRef, CppFunc, CppNative, CppMap, CppSet, CppPair, CppIter, CppBoxed, ThrowSig, CppEnv} = globalThis.__cppValues;
const isNum = globalThis.__cppValues.isNum || ((v) => typeof v === 'number' && isFinite(v));

CppInterp.prototype.installStd = function(){
  const iv = this;
  const G = (name, v) => this.globals.declare(name, v);
  const N = (name, fn) => new CppNative(name, fn);

  /* ---------- iostream ---------- */
  const mkStream = (kind) => ({__ostream: kind, state: {prec: undefined, width: undefined, fixed: false, boolalpha: false}});
  const cout = mkStream('out');
  const cerr = mkStream('err');
  const clog = mkStream('out');
  const cin = {__cin: true};
  G('cout', cout);
  G('cerr', cerr);
  G('clog', clog);
  G('cin', cin);
  G('endl', {__endl: true});
  G('flush', {__endl: false, __flush: true});
  G('boolalpha', {__manip: (s) => { s.state.boolalpha = true; }});
  G('noboolalpha', {__manip: (s) => { s.state.boolalpha = false; }});
  G('fixed', {__manip: (s) => { s.state.fixed = true; }});
  G('defaultfloat', {__manip: (s) => { s.state.fixed = false; }});
  G('setw', N('setw', (a) => ({__manip: (s) => { s.state.width = iv.toInt(a[0]); }})));
  G('setprecision', N('setprecision', (a) => ({__manip: (s) => { s.state.prec = iv.toInt(a[0]); }})));
  G('setfill', N('setfill', () => ({__manip: () => {}})));
  // cin >> x
  cin.rshift = function(target, targetExpr, env){
    return iv.streamRead(cin, target, targetExpr, env);
  };

  /* ---------- string / 转换工具 ---------- */
  G('to_string', N('to_string', (a) => iv.toStr(a[0])));
  G('stoi', N('stoi', (a) => {
    const s = iv.toStr(a[0]).trim();
    const m2 = /^[-+]?(\d+)/.exec(s);
    if(!m2){ const e2 = new Error('stoi: 无效输入'); e2.__throw = true; throw e2; }
    return parseInt(m2[0], 10);
  }));
  G('stod', N('stod', (a) => parseFloat(iv.toStr(a[0]))));
  G('stol', N('stol', (a) => parseInt(iv.toStr(a[0]), 10)));
  G('getline', N('getline', (a) => {
    const line = iv.readLine();
    if(line === null){ const e2 = new Error('getline: 输入已结束'); e2.__throw = true; throw e2; }
    // getline(cin, s) — 第二参数是变量
    const target = a[1];
    iv.assignToRef(target, line);
    return a[0];
  }));
  G('swap', N('swap', (a) => {
    const x = a[0], y = a[1];
    const xv = iv.refGet(x), yv = iv.refGet(y);
    iv.refSet(x, yv);
    iv.refSet(y, xv);
    return undefined;
  }));
  G('make_pair', N('make_pair', (a) => new CppPair(iv.refGet(a[0]), iv.refGet(a[1]))));

  /* ---------- algorithm ---------- */
  const containerOf = (x) => {
    if(x && x.__iter) return x.v;
    return null;
  };
  const lessCmp = (a, b) => {
    if(isNum(a) && isNum(b)) return a < b;
    if(typeof a === 'string' && typeof b === 'string') return a < b;
    return false;
  };
  G('sort', N('sort', (a) => {
    const v = containerOf(a[0]);
    if(!v){ if(Array.isArray(a[0])){ v2sort(a[0], a[1]); return undefined; } return undefined; }
    const start = a[0].pos || 0, end = a.length > 1 && a[1] && a[1].__iter ? a[1].pos : v.length;
    const seg = v.slice(start, end);
    v2sort(seg, a.length > 2 ? a[2] : (a.length > 1 && typeof a[1] === 'object' && !a[1].__iter ? a[1] : null));
    for(let i = 0; i < seg.length; i++) v[start + i] = seg[i];
    return undefined;
  }));
  function v2sort(arr, cmp){
    if(cmp && (cmp.__cppfunc || cmp.__native)){
      arr.sort((x, y) => {
        const r = cmp.__cppfunc ? callSync(cmp, [x, y]) : cmp.fn([x, y]);
        return iv.truthy(r) ? -1 : 1;
      });
    } else {
      arr.sort((x, y) => {
        if(isNum(x) && isNum(y)) return x - y;
        if(typeof x === 'string' && typeof y === 'string') return x < y ? -1 : x > y ? 1 : 0;
        if(x && x.__pair && y && y.__pair) return lessCmp(x.first, y.first) ? -1 : 1;
        return 0;
      });
    }
  }
  function callSync(f, args){
    // 同步调用 CppFunc(用于 sort 比较器等回调)
    if(f.__native) return f.fn(args);
    const env = new CppEnv(f.env);
    let ai = 0;
    for(const pp of f.params || []){ env.declare(pp.name || 'a' + ai, args[ai]); ai++; }
    const run = (st, env2) => {
      switch(st.t){
        case 'return': return iv.evalSync(st.e, env2);
        case 'expr': return iv.evalSync(st.e, env2);
        case 'decl': { for(const sp of st.specs){ env2.declare(sp.name, sp.init ? iv.evalSync(sp.init, env2) : iv.defaultOf(st.type)); } return null; }
        case 'if': return iv.truthy(iv.evalSync(st.cond, env2)) ? run2(st.then, env2) : (st.els ? run2(st.els, env2) : null);
        case 'block': return run2(st.body, env2);
        default: return null;
      }
    };
    const run2 = (body, env2) => { for(const s of body){ const r2 = run(s, env2); if(r2 !== null && r2 !== undefined) return r2; } return null; };
    let result = null;
    try { for(const s of f.body || []){ const r2 = run(s, env); if(r2 !== null && r2 !== undefined) result = r2; } } catch(e2){}
    return result;
  }
  G('max', N('max', (a) => lessCmp(a[0], a[1]) ? iv.refGet(a[1]) : iv.refGet(a[0])));
  G('min', N('min', (a) => lessCmp(a[0], a[1]) ? iv.refGet(a[0]) : iv.refGet(a[1])));
  G('max_element', N('max_element', (a) => {
    const v = containerOf(a[0]);
    if(!Array.isArray(v)) return null;
    let best = 0;
    for(let i = 1; i < v.length; i++) if(lessCmp(v[best], v[i])) best = i;
    return new CppIter(v, best, 'vec');
  }));
  G('min_element', N('min_element', (a) => {
    const v = containerOf(a[0]);
    if(!Array.isArray(v)) return null;
    let best = 0;
    for(let i = 1; i < v.length; i++) if(lessCmp(v[i], v[best])) best = i;
    return new CppIter(v, best, 'vec');
  }));
  G('accumulate', N('accumulate', (a) => {
    const v = containerOf(a[0]);
    if(!Array.isArray(v)) return a.length > 2 ? a[2] : 0;
    let acc = a.length > 2 ? a[2] : 0;
    for(const x of v){
      if(a.length > 3 && a[3] && a[3].__cppfunc) acc = callSync(a[3], [acc, x]);
      else acc = acc + x;
    }
    return acc;
  }));
  G('reverse', N('reverse', (a) => {
    const v = containerOf(a[0]);
    if(Array.isArray(v)) v.reverse();
    return undefined;
  }));
  G('find', N('find', (a) => {
    const v = containerOf(a[0]);
    if(!Array.isArray(v)) return a[1];
    for(let i = 0; i < v.length; i++){ if(iv.cppEq(v[i], a[1])) return new CppIter(v, i, 'vec'); }
    return a.length > 1 && a[1] && a[1].__iter ? a[1] : new CppIter(v, v.length, 'vec');
  }));
  G('count', N('count', (a) => {
    const v = containerOf(a[0]);
    if(!Array.isArray(v)) return 0;
    let c = 0;
    for(const x of v) if(iv.cppEq(x, a[1])) c++;
    return c;
  }));
  G('abs', N('abs', (a) => Math.abs(iv.refGet(a[0]))));

  /* ---------- cmath ---------- */
  G('sqrt', N('sqrt', (a) => Math.sqrt(iv.refGet(a[0]))));
  G('pow', N('pow', (a) => Math.pow(iv.refGet(a[0]), iv.refGet(a[1]))));
  G('floor', N('floor', (a) => Math.floor(iv.refGet(a[0]))));
  G('ceil', N('ceil', (a) => Math.ceil(iv.refGet(a[0]))));
  G('sin', N('sin', (a) => Math.sin(iv.refGet(a[0]))));
  G('cos', N('cos', (a) => Math.cos(iv.refGet(a[0]))));
  G('tan', N('tan', (a) => Math.tan(iv.refGet(a[0]))));
  G('log', N('log', (a) => Math.log(iv.refGet(a[0]))));
  G('exp', N('exp', (a) => Math.exp(iv.refGet(a[0]))));
  G('fabs', N('fabs', (a) => Math.abs(iv.refGet(a[0]))));
  G('round', N('round', (a) => Math.round(iv.refGet(a[0]))));
  G('M_PI', Math.PI);
  G('M_E', Math.E);

  /* ---------- cstdlib ---------- */
  let randSeed = 12345;
  G('rand', N('rand', () => {
    randSeed = (randSeed * 1103515245 + 12345) & 0x7fffffff;
    return randSeed % 32768;
  }));
  G('srand', N('srand', (a) => { randSeed = (iv.toInt(iv.refGet(a[0])) || 1) & 0x7fffffff; return undefined; }));
  G('exit', N('exit', (a) => {
    const e2 = new Error('__exit:' + iv.toInt(a[0]));
    e2.__exit = iv.toInt(a[0]);
    throw e2;
  }));
  G('begin', N('begin', (a) => {
    const x = iv.refGet(a[0]);
    if(Array.isArray(x)) return new CppIter(x, 0, 'vec');
    if(x && x.__cppmap) return new CppIter(x, 0, 'map');
    if(x && x.__cppset) return new CppIter(x, 0, 'set');
    if(typeof x === 'string') return new CppIter(x, 0, 'str');
    return null;
  }));
  G('end', N('end', (a) => {
    const x = iv.refGet(a[0]);
    if(Array.isArray(x)) return new CppIter(x, x.length, 'vec');
    if(x && x.__cppmap) return new CppIter(x, x.m.size, 'map');
    if(x && x.__cppset) return new CppIter(x, x.m.size, 'set');
    if(typeof x === 'string') return new CppIter(x, x.length, 'str');
    return null;
  }));
  G('assert', N('assert', (a) => {
    if(!iv.truthy(a[0])){
      const e2 = new Error(a[1] ? iv.toStr(a[1]) : 'assertion failed');
      e2.__throw = true;
      throw e2;
    }
    return undefined;
  }));
  G('is_sorted', N('is_sorted', (a) => {
    const v = containerOf(a[0]);
    if(!Array.isArray(v)) return true;
    for(let i = 1; i < v.length; i++){
      const x = iv.refGet(v[i - 1]), y = iv.refGet(v[i]);
      if(isNum(x) && isNum(y)){ if(x > y) return false; }
      else if(typeof x === 'string' && typeof y === 'string'){ if(x > y) return false; }
    }
    return true;
  }));
  G('size', N('size', (a) => {
    const x = iv.refGet(a[0]);
    if(Array.isArray(x)) return x.length;
    if(x && x.__cppmap) return x.m.size;
    if(x && x.__cppset) return x.m.size;
    if(typeof x === 'string') return x.length;
    return 0;
  }));
  G('time', N('time', () => Math.floor(Date.now() / 1000)));
  G('NULL', null);
  G('EOF', -1);
  G('RAND_MAX', 32767);
  G('INT_MAX', 2147483647);
  G('INT_MIN', -2147483648);
  G('DBL_MAX', Number.MAX_VALUE);

  /* ---------- Ref 工具 ---------- */
  iv.refGet = (v) => (v && v.__ref ? v.get() : v);
  iv.refSet = (target, val) => {
    if(target && target.__ref){ target.set(val); return; }
    throw new ThrowSig('swap 目标不可写');
  };
  iv.assignToRef = (target, val) => {
    if(target && target.__ref){ target.set(val); return; }
    if(target && target.__cppfunc){ /* 表达式节点形式 */ }
    throw new ThrowSig('目标不可写');
  };
};

/* ---------- runTop 补丁: 处理 exit ---------- */
const origFormatErr = CppInterp.prototype.formatErr;
CppInterp.prototype.formatErr = function(e){
  if(e && e.__exit !== undefined){
    return {ok: e.__exit === 0, code: e.__exit};
  }
  if(e && e.__sigfpe){
    this.errOut('Segmentation fault (integer division by zero)\n');
    return {ok: false, code: 136};
  }
  return origFormatErr.call(this, e);
};

/* cin >> 特殊: evalCall 时 f 是 {__cin...}? — cin >> x 走 binop '>>', 已在 evalBin 处理 */

/* ---------- 导出 ---------- */
globalThis.Cpp = {
  version: '17-samjs',
  async run(o){
    const interp = new CppInterp(o);
    interp.installStd();
    const r = await interp.runTop(o.code);
    return r;
  },
  supported(){ return true; },
};
})();
