/* ============================================================
 * SamJS 自研 C++ 引擎 — 第 2 部分：解释器核心
 * 类与继承(虚函数) / 构造析构 / 异常栈展开 / 引用 / 运算符重载
 * ============================================================ */
'use strict';
(function(){
const lexCpp = globalThis.__cppLex, parseCppRaw = globalThis.__cppParseRaw, CLexErr = globalThis.__cppLexErr;

function CppObj(clsName, classDef){ this.__cppobj = true; this.clsName = clsName; this.def = classDef; this.f = new Map(); this.__id = CppObj.seq++; }
CppObj.seq = 1;
function Cell(v){ this.v = v; }
function CppRef(get, set){ this.__ref = true; this.get = get; this.set = set; }
function CppFunc(o){ this.__cppfunc = true; Object.assign(this, o); }
function CppNative(name, fn){ this.__native = true; this.name = name; this.fn = fn; }
function CppMap(){ this.__cppmap = true; this.m = new Map(); }
function CppSet(){ this.__cppset = true; this.m = new Map(); }
function CppPair(a, b){ this.__pair = true; this.first = a; this.second = b; }
function CppIter(v, pos, kind){ this.__iter = true; this.v = v; this.pos = pos; this.kind = kind || 'vec'; }
function CppBoxed(cell){ this.__boxed = true; this.cell = cell; }
class BreakSig { constructor(){ this.__brk = true; } }
class ContSig { constructor(){ this.__cnt = true; } }
class RetSig { constructor(v){ this.__ret = true; this.v = v; } }
class ThrowSig { constructor(v){ this.__throw = true; this.v = v; } }
class CppEnv {
  constructor(parent){ this.v = new Map(); this.dtors = []; this.parent = parent; }
  cell(n, create){
    let e = this;
    while(e){ if(e.v.has(n)) return e.v.get(n); e = e.parent; }
    if(create){ const c = new Cell(undefined); this.v.set(n, c); return c; }
    return null;
  }
  declare(n, v){ const c = new Cell(v); this.v.set(n, c); return c; }
  trackDtor(obj){ this.dtors.push(obj); }
  get(n){
    const c = this.cell(n);
    if(!c){ const e = new Error("': " + n + "' was not declared in this scope"); e.__cnameerr = true; throw e; }
    return c.v;
  }
}
function derefRef(v){ if(v && v.__ref) return v.get(); return v; }
function isNum(v){ return typeof v === 'number' && isFinite(v); }

class CppInterp {
  constructor(o){
    o = o || {};
    this.out = o.out || (() => {});
    this.errOut = o.err || this.out;
    this.stdin = String(o.stdin == null ? '' : o.stdin);
    this.ipos = 0;
    this.globals = new CppEnv(null);
    this.classes = new Map();      // name → {def, methods: Map(name→[defs]), ctors:[], dtor, statics: Map, base}
    this.funcs = new Map();
    this.funcTemplates = new Map();
    this.classTemplates = new Map();
    this.depth = 0;
    this.currentThis = null;
  }
  readLine(){
    if(this.ipos >= this.stdin.length) return null;
    const nl = this.stdin.indexOf('\n', this.ipos);
    if(nl < 0){ const s = this.stdin.slice(this.ipos); this.ipos = this.stdin.length; return s; }
    const s = this.stdin.slice(this.ipos, nl);
    this.ipos = nl + 1;
    return s;
  }
  readToken(){
    // cin >> : 空白分隔的 token
    while(this.ipos < this.stdin.length && /\s/.test(this.stdin[this.ipos])) this.ipos++;
    if(this.ipos >= this.stdin.length) return null;
    let j = this.ipos;
    while(j < this.stdin.length && !/\s/.test(this.stdin[j])) j++;
    const tok = this.stdin.slice(this.ipos, j);
    this.ipos = j;
    return tok;
  }

  async runTop(src){
    let prog;
    try { prog = parseCppRaw(src, new Set()); }
    catch(e){
      if(e && e.__clexerr) return {ok: false, code: 1, error: 'main.cpp:' + (e.line || 1) + ': error: ' + e.msg + '\n'};
      return {ok: false, code: 1, error: '编译错误: ' + (e && e.message || e) + '\n'};
    }
    try {
      for(const d of prog.decls){
        if(!d) continue;
        if(d.t === 'class'){
          this.registerClass(d);
        } else if(d.t === 'func'){
          const mk = () => new CppFunc({name: d.name, params: d.params, body: d.body, env: this.globals, iv: this, template: !!d.template});
          if(d.template) this.funcTemplates.set(d.name, d);
          const prev = this.funcs.get(d.name);
          let holder;
          if(prev && prev.__overloads){ prev.list.push(mk()); holder = prev; }
          else if(prev){ holder = {__overloads: true, list: [prev, mk()]}; }
          else holder = {__overloads: true, list: [mk()]};
          this.funcs.set(d.name, holder);
          this.globals.declare(d.name, holder);
        } else if(d.t === 'globalvar'){
          await this.exec(d.decl, this.globals, true);
        }
      }
      const main = this.funcs.get('main');
      if(!main) return {ok: false, code: 1, error: 'main.cpp: undefined reference to main\n'};
      try { await this.callFunc(main, []); }
      catch(e){
        if(e && e.__throw){
          const vd = typeof e.v === 'string' ? ' (' + e.v + ')' : '';
          const dbg = ' v=' + (e.v === null ? 'null' : e.v === undefined ? 'undef' : (e.v.message ? String(e.v.message).slice(0, 60) : this.cppTypeName(e.v))) + (e.__nativename ? ' [native:' + e.__nativename + ']' : '') + (e.stack ? ' [JS@' + e.stack.split('\n').slice(1, 6).map(x => x.trim().replace(/^at /, '').slice(0, 55)).join(' <- ') + ']' : '');
          this.errOut('terminate called after throwing an instance of ' + this.excDesc(e.v) + vd + dbg + '\n');
          return {ok: false, code: 134};
        }
        throw e;
      }
      return {ok: true, code: 0};
    } catch(e){
      return this.formatErr(e);
    }
  }
  excDesc(v){
    if(v && v.__cppobj){
      const w = this.findMethod(v.clsName, 'what');
      if(w) return "class " + v.clsName;
      return "class " + v.clsName;
    }
    if(typeof v === 'string') return 'char const*';
    return this.cppTypeName(v);
  }
  formatErr(e){
    if(e && e.__throw){
      const valDesc = typeof e.v === 'string' && !e.v.__cppobj ? ' (' + e.v + ')' : '';
      this.errOut('terminate called after throwing an instance of ' + this.excDesc(e.v) + valDesc + '\n');
      return {ok: false, code: 134};
    }
    if(e && e.__cnameerr) return {ok: false, code: 1, error: 'main.cpp: error: ' + e.message + '\n'};
    if(e && e.__clexerr) return {ok: false, code: 1, error: 'main.cpp:' + (e.line || 1) + ': error: ' + e.msg + '\n'};
    return {ok: false, code: 1, error: '引擎内部错误: ' + (e && e.message || e) + '\n'};
  }

  /* ---------- 类系统 ---------- */
  registerClass(def, tparams){
    const info = {def, methods: new Map(), ctors: [], dtor: null, statics: new Map(), base: def.base || null, template: tparams || def.template || null};
    for(const m of def.members){
      if(m.kind === 'method'){
        if(!info.methods.has(m.name)) info.methods.set(m.name, []);
        info.methods.get(m.name).push(m);
      } else if(m.kind === 'ctor'){
        info.ctors.push(m);
      } else if(m.kind === 'dtor'){
        info.dtor = m;
      } else if(m.kind === 'field' && m.isStatic){
        for(const sp of m.specs) info.statics.set(sp.name, m.init ? this.evalSyncLike(m.init) : this.defaultOf(m.type));
      }
    }
    this.classes.set(def.name, info);
    // 继承链复制基类方法(动态查找已走链, 这里主要为 operator 重载与嵌入)
    return info;
  }
  evalSyncLike(e){
    // 静态成员初始化(常量表达式): 走同步快速求值
    try { return this.evalSync(e, this.globals); } catch(err){ return null; }
  }
  findClass(name){
    let c = this.classes.get(name);
    return c || null;
  }
  findMethod(clsName, name){
    let c = this.findClass(clsName);
    while(c){
      const arr = c.methods.get(name);
      if(arr && arr.length) return arr;
      c = c.base ? this.findClass(c.base) : null;
    }
    return null;
  }
  pickOverload(arr, args){
    if(!arr || !arr.length) return null;
    for(const m of arr){ if((m.params || []).length === args.length) return m; }
    return arr[0];
  }
  defaultOf(ty){
    if(!ty) return null;
    const n = ty.name;
    if(['int','long','short','unsigned','signed','size_t'].includes(n)) return 0;
    if(n === 'double' || n === 'float') return 0.0;
    if(n === 'bool') return false;
    if(n === 'char') return '\0';
    if(n === 'string') return '';
    if(['vector','map','set','pair','stack','queue','priority_queue','deque'].includes(n)) return this.makeContainer(n);
    if(ty.ptr || ty.ref) return null;
    const c = this.findClass(n);
    if(c) return this.newInstance(n, []);
    return null;
  }
  makeContainer(name){
    if(name === 'vector') return [];
    if(name === 'map') return new CppMap();
    if(name === 'set') return new CppSet();
    if(name === 'pair') return new CppPair(null, null);
    if(name === 'stack') return {__stack: true, a: []};
    if(name === 'queue') return {__queue: true, a: []};
    if(name === 'priority_queue') return {__pq: true, a: []};
    if(name === 'deque') return [];
    return null;
  }
  newInstance(clsName, args, argExprs, env){
    const info = this.findClass(clsName);
    if(!info){ const e = new Error("': " + clsName + "' was not declared in this scope"); e.__cnameerr = true; throw e; }
    const obj = new CppObj(clsName, info.def);
    // 基类子对象
    if(info.base){
      const b = this.newInstance(info.base, [], null, env);
      obj.baseObj = b;
    }
    // 字段默认值
    this.initFields(obj, info);
    return obj;
  }
  initFields(obj, info){
    let c = info;
    const chain = [];
    while(c){ chain.unshift(c); c = c.base ? this.findClass(c.base) : null; }
    for(const ci of chain){
      for(const m of ci.def.members){
        if(m.kind === 'field' && !m.isStatic){
          for(const sp of m.specs){
            let fv;
            if(sp.isArray){
              const n2 = sp.arrSize ? this.toInt(this.evalSyncLike(sp.arrSize)) || 0 : 0;
              fv = new Array(n2).fill(null);
            } else fv = sp.init ? this.evalFieldInit(sp.init, obj) : this.defaultOf(m.type);
            obj.f.set(sp.name, new Cell(fv));
          }
        }
      }
    }
  }
  evalFieldInit(init, obj){
    if(init.t === 'braceinit') return init.items.map(x => this.evalSyncLike(x));
    const v = this.evalSyncLike(init);
    return v;
  }
  bindFields(obj, cenv){
    for(const [fname, fcell] of obj.f){
      cenv.declare(fname, new CppRef(() => fcell.v, (nv) => { fcell.v = nv; }));
    }
    // 静态成员(沿继承链)
    let info = this.findClass(obj.clsName);
    while(info){
      const infoHere = info;
      for(const [sn, sv] of info.statics){
        if(!cenv.v.has(sn)) cenv.declare(sn, new CppRef(() => infoHere.statics.get(sn), (nv) => { infoHere.statics.set(sn, nv); }));
      }
      info = info.base ? this.findClass(info.base) : null;
    }
  }
  async runCtor(obj, ctor, args, env){
    const saved = this.currentThis;
    this.currentThis = obj;
    const cenv = new CppEnv(this.globals);
    cenv.declare('this', new CppRef(() => obj, () => {}));
    this.bindFields(obj, cenv);
    let ai = 0;
    for(const pp of ctor.params || []){
      cenv.declare(pp.name || 'arg' + ai, args[ai] !== undefined ? args[ai] : this.defaultOf(pp.type));
      ai++;
    }
    // 成员初始化列表(参数可见)
    for(const ini of ctor.inits || []){
      const vals = [];
      for(const a of ini.args) vals.push(await this.eval(a, cenv));
      if(obj.f.has(ini.name)) obj.f.get(ini.name).v = vals[0];
      else if(obj.baseObj){
        const binfo = this.findClass(obj.baseObj.clsName);
        const bc = binfo ? this.pickOverload(binfo.ctors, vals) : null;
        if(bc) await this.runCtor(obj.baseObj, bc, vals, env);
      }
    }
    try {
      if(ctor.body) await this.execBlockSyncLike(ctor.body, cenv);
    } finally { this.currentThis = saved; }
  }
  async runDtor(obj){
    if(!obj || !obj.__cppobj) return;
    const info = this.findClass(obj.clsName);
    if(!info) return;
    if(obj.__dtored) return;
    obj.__dtored = true;
    const dtor = info.dtor;
    if(dtor && dtor.body){
      const saved = this.currentThis;
      this.currentThis = obj;
      const cenv = new CppEnv(this.globals);
      cenv.declare('this', new CppRef(() => obj, () => {}));
      this.bindFields(obj, cenv);
      const buf = [];
      const savedOut = this.out, savedErr = this.errOut;
      this.out = (t) => buf.push(t);
      this.errOut = this.out;
      try { await this.execBlockSyncLike(dtor.body, cenv); }
      catch(e){ console.error('DTOR-ERR:', e && e.message || e); }
      finally {
        this.currentThis = saved;
        this.out = savedOut;
        this.errOut = savedErr;
        if(buf.length) savedOut(buf.join(''));
      }
    }
    if(obj.baseObj) this.runDtor(obj.baseObj);
  }

  /* ---------- 语句 ---------- */
  async exec(st, env, isGlobal){
    switch(st.t){
      case 'empty': return;
      case 'block': {
        const be = new CppEnv(env);
        try {
          for(const s of st.body) await this.exec(s, be);
        } finally {
          // 栈展开: 逆序析构局部对象
          while(be.dtors.length) await this.runDtor(be.dtors.pop());
        }
        return;
      }
      case 'decl': {
        for(const sp of st.specs){
          // 类静态成员定义: int Counter::count = 0;
          if(sp.name.includes('::')){
            const parts = sp.name.split('::');
            const cls = this.findClass(parts[0]);
            if(cls){
              let v0 = sp.init ? await this.eval(sp.init, env) : this.defaultOf(st.type);
              cls.statics.set(parts[1], v0);
              continue;
            }
          }
          let v;
          if(sp.isArray && sp.init && sp.init.t === 'braceinit'){
            // C 风格数组带初始化: int arr[5] = {1, 2, 3};
            const arr2 = [];
            for(const it of sp.init.items) arr2.push(await this.eval(it, env));
            const n2 = sp.arrSize ? this.toInt(await this.eval(sp.arrSize, env)) : arr2.length;
            while(arr2.length < n2) arr2.push(this.defaultOf(st.type));
            v = arr2;
          } else if(sp.init){
            if(sp.init.t === 'ctorinit') v = await this.evalCtorInit(sp.init.args, st.type, env);
            else if(sp.init.t === 'braceinit') v = st.type && ['vector','map','set','string'].includes(st.type.name) ? await this.evalBraceContainer(st.type, sp.init.items, env) : await this.eval(sp.init.items[0], env);
            else v = await this.eval(sp.init, env);
          } else if(sp.isArray){
            v = new Array(sp.arrSize ? this.toInt(await this.eval(sp.arrSize, env)) : 0).fill(this.defaultOf(st.type));
            v.__carray = true;
          } else if(st.type && !st.type.ptr && !st.type.ref && this.findClass(st.type.name)){
            v = await this.construct(st.type.name, [], st.type);
          } else if(st.type && !st.type.ptr && !st.type.ref && ['vector','map','set','pair','stack','queue','priority_queue','deque'].includes(st.type.name)){
            v = this.constructContainer(st.type.name, [], st.type);
          } else v = this.defaultOf(st.type);
          const c = env.declare(sp.name, v);
          if(v && v.__cppobj && !st.isStatic) env.trackDtor(v);
        }
        return;
      }
      case 'expr': await this.eval(st.e, env); return;
      case 'commaexpr': { let last2 = null; for(const ce of st.exprs) last2 = await this.eval(ce, env); return; }
      case 'if': {
        if(this.truthy(await this.eval(st.cond, env))) await this.exec(st.then, env);
        else if(st.els) await this.exec(st.els, env);
        return;
      }
      case 'while': {
        while(this.truthy(await this.eval(st.cond, env))){
          try { await this.exec(st.body, env); }
          catch(e){ if(e instanceof BreakSig) break; if(e instanceof ContSig) continue; throw e; }
        }
        return;
      }
      case 'dowhile': {
        do {
          try { await this.exec(st.body, env); }
          catch(e){ if(e instanceof BreakSig) break; if(e instanceof ContSig) continue; throw e; }
        } while(this.truthy(await this.eval(st.cond, env)));
        return;
      }
      case 'for': {
        const fe = new CppEnv(env);
        if(st.init) await this.exec(st.init, fe);
        while(st.cond === null || this.truthy(await this.eval(st.cond, fe))){
          try {
            await this.exec(st.body, fe);
            if(st.post) await this.eval(st.post, fe);
          } catch(e){
            if(e instanceof BreakSig) break;
            if(e instanceof ContSig){ if(st.post) await this.eval(st.post, fe); continue; }
            throw e;
          }
        }
        return;
      }
      case 'foreach': {
        const it = await this.eval(st.iter, env);
        if(Array.isArray(it)){
          for(let i = 0; i < it.length; i++){
            const fe = new CppEnv(env);
            if(st.isRef) fe.declare(st.name, new CppRef(() => it[i], (nv) => { it[i] = nv; }));
            else fe.declare(st.name, it[i]);
            try { await this.exec(st.body, fe); }
            catch(e){ if(e instanceof BreakSig) return; if(e instanceof ContSig) continue; throw e; }
          }
          return;
        }
        if(it && it.__cppmap){
          const entries = [...it.m.values()];
          for(const pair of entries){
            const fe = new CppEnv(env);
            fe.declare(st.name, new CppPair(pair[0], pair[1]));
            try { await this.exec(st.body, fe); }
            catch(e){ if(e instanceof BreakSig) return; if(e instanceof ContSig) continue; throw e; }
          }
          return;
        }
        if(it && it.__cppset){
          const vals = [...it.m.values()].map(p => p[0]);
          for(const v of vals){
            const fe = new CppEnv(env);
            fe.declare(st.name, st.isRef ? new CppRef(() => v, () => {}) : v);
            try { await this.exec(st.body, fe); }
            catch(e){ if(e instanceof BreakSig) return; if(e instanceof ContSig) continue; throw e; }
          }
          return;
        }
        if(typeof it === 'string'){
          for(const ch of it){
            const fe = new CppEnv(env);
            if(st.isRef) throw new ThrowSig('字符串字符引用不可写');
            fe.declare(st.name, ch);
            try { await this.exec(st.body, fe); }
            catch(e){ if(e instanceof BreakSig) return; if(e instanceof ContSig) continue; throw e; }
          }
          return;
        }
        throw new ThrowSig('range-for 不支持该类型');
      }
      case 'return': throw new RetSig(st.e ? await this.eval(st.e, env) : undefined);
      case 'break': throw new BreakSig();
      case 'continue': throw new ContSig();
      case 'throw': throw new ThrowSig(st.e ? await this.eval(st.e, env) : null);
      case 'try': {
        try {
          const tb = new CppEnv(env);
          for(const s of st.body) await this.exec(s, tb);
        } catch(e){
          if(e && e.__throw){
            for(const c of st.catches){
              if(this.catchMatches(e.v, c.type)){
                const ce = new CppEnv(env);
                if(c.name){
                  const v = e.v;
                  if(v && v.__cppobj && c.type && !c.type.ref) ce.declare(c.name, v);
                  else if(v && v.__cppobj) ce.declare(c.name, new CppRef(() => v, () => {}));
                  else ce.declare(c.name, v);
                }
                for(const s of c.body) await this.exec(s, ce);
                return;
              }
            }
            throw e; // 未捕获 → 继续向上
          }
          throw e;
        }
        return;
      }
      case 'switch': {
        const d = await this.eval(st.disc, env);
        const se = new CppEnv(env);
        let started = false;
        for(const cs of st.cases){
          if(!started && cs.vals !== null){
            for(const ve of cs.vals){
              if(this.cppEq(d, await this.eval(ve, se))){ started = true; break; }
            }
          }
          if(!started && cs.vals === null) started = true;
          if(started){
            try {
              for(const s of cs.body) await this.exec(s, se);
            } catch(e){
              if(e instanceof BreakSig) return;
              throw e; // 无 fallthrough 支持 — break 结束
            }
            return;
          }
        }
        return;
      }
    }
    throw new ThrowSig('未知语句: ' + st.t);
  }
  async execBlockSyncLike(body, env){ const be = new CppEnv(env); for(const s of body) await this.exec(s, be); }
  async evalCtorInit(args, type, env){
    const vals = [];
    for(const a of args){
      if(a.t === 'bracelit'){
        const arr = [];
        for(const it of a.items) arr.push(await this.eval(it, env));
        vals.push(arr);
      } else vals.push(await this.eval(a, env));
    }
    return await this.construct(type ? type.name : null, vals, type);
  }
  async evalBraceContainer(type, items, env){
    if(type.name === 'vector' || type.name === 'deque'){
      const arr = [];
      for(const it of items) arr.push(await this.eval(it, env));
      return arr;
    }
    if(type.name === 'map'){
      const m = new CppMap();
      for(const it of items){
        const pair = await this.eval(it, env);
        if(pair && pair.__pair) m.m.set(this.mapKey(pair.first), [pair.first, pair.second]);
      }
      return m;
    }
    if(type.name === 'set'){
      const s = new CppSet();
      for(const it of items){ const v = await this.eval(it, env); s.m.set(this.mapKey(v), [v]); }
      return s;
    }
    if(type.name === 'string') return await this.eval(items[0], env);
    return null;
  }
  async construct(clsName, args, ty){
    if(['vector','map','set','pair','stack','queue','priority_queue','deque'].includes(clsName)) return this.constructContainer(clsName, args, ty);
    if(clsName === 'string') return args.length ? this.toStr(args[0]) : '';
    const info = this.findClass(clsName);
    if(info) return this.initInstance(clsName, args);
    return null;
  }
  async initInstance(clsName, args){
    const info = this.findClass(clsName);
    const obj = this.newInstance(clsName, args);
    let ctor = this.pickOverload(info.ctors, args);
    if(!ctor && info.ctors.length) ctor = info.ctors[0];
    if(ctor) await this.runCtor(obj, ctor, args, this.globals);
    return obj;
  }
  deepCopyValue(v){
    if(Array.isArray(v)) return v.map((x) => this.deepCopyValue(x));
    if(v && v.__pair) return new CppPair(this.deepCopyValue(v.first), this.deepCopyValue(v.second));
    if(v && v.__cppmap){
      const m = new CppMap();
      for(const [h, kv] of v.m) m.m.set(h, [kv[0], this.deepCopyValue(kv[1])]);
      return m;
    }
    if(v && v.__cppset){
      const st2 = new CppSet();
      for(const h of v.s) st2.s.add(h);
      return st2;
    }
    return v;
  }
  constructContainer(name, args, ty){
    if(name === 'vector'){
      // vector<int> v(arr + l, arr + l + n) — 指针区间构造
      if(args.length === 2 && args[0] && args[0].__ptrarith && args[1] && args[1].__ptrarith && args[0].__ptrarith === args[1].__ptrarith){
        return args[0].__ptrarith.slice(args[0].off, args[1].off);
      }
      // vector<int> v(n) / vector<int> v(n, x) / vector<int> v{...}
      if(args.length === 1 && Array.isArray(args[0])) return args[0].slice();
      if(args.length >= 1 && isNum(args[0])){
        const n = this.toInt(args[0]);
        let fill = args.length > 1 ? args[1] : 0;
        if(args.length === 1 && ty && ty.args && ty.args[0] && ty.args[0].type){
          const targ = ty.args[0].type;
          if(['vector','map','set','pair','stack','queue','priority_queue','deque'].includes(targ.name)) fill = this.makeContainer(targ.name);
          else if(targ.name === 'string') fill = '';
        }
        // C++ 语义: 每个元素独立拷贝 (Array.fill 会共享同一引用)
        return Array.from({length: n}, () => this.deepCopyValue(fill));
      }
      return [];
    }
    if(name === 'map') return new CppMap();
    if(name === 'set') return new CppSet();
    if(name === 'pair') return new CppPair(args[0], args[1]);
    if(name === 'stack') return {__stack: true, a: args[0] && Array.isArray(args[0]) ? args[0].slice() : []};
    if(name === 'queue') return {__queue: true, a: []};
    if(name === 'priority_queue'){
      // 第3个模板实参为比较器: std::greater<T> → 最小堆; 默认 less<T> → 最大堆
      if(globalThis.__PQDBG) console.error('[pq] ty=' + JSON.stringify(ty && ty.args ? ty.args.map(a => a.t === 'targ' && a.type ? a.type.name : String(a.t)) : null));
      const targs = ty && ty.args;
      const typed = targs ? targs.filter(x => x && x.t === 'targ') : [];
      const third = typed[2];
      const cmpName = (third && third.type && third.type.name) || '';
      return {__pq: true, a: [], __pqmin: /greater/.test(cmpName), __pqcmp: cmpName};
    }
    if(name === 'deque') return [];
    return null;
  }

  catchMatches(v, ctype){
    if(!ctype) return true; // catch(...)
    const n = ctype.name;
    if(typeof v === 'string') return n === 'char' || n === 'string';
    if(isNum(v)) return n === 'int' || n === 'double' || n === 'float';
    if(typeof v === 'boolean') return n === 'bool';
    if(v && v.__cppobj){
      let c = this.findClass(v.clsName);
      while(c){
        if(c.def.name === n) return true;
        // std::exception 家族: 有 what() 方法即可匹配 exception/std::exception
        if(n === 'exception' && c.methods.has('what')) return true;
        c = c.base ? this.findClass(c.base) : null;
      }
      return false;
    }
    return false;
  }

  /* ---------- 表达式 ---------- */
  async eval(e, env){
    switch(e.t){
      case 'num': return e.v;
      case 'str': return e.v;
      case 'chr': return e.v;
      case 'bool': return e.v;
      case 'nullptr': return null;
      case 'ident': {
        const c = env.cell(e.name);
        if(c){ let v = c.v; if(v && v.__ref && !v.__ptrflag) v = v.get(); return v; }
        if(typeof globalThis.__cppTraceName === 'function') globalThis.__cppTraceName(e.name);
        if(e.name.endsWith('::ctor')){
          const bn = e.name.slice(0, -6);
          if(bn === 'vector' || bn === 'priority_queue' || bn === 'queue' || bn === 'stack' || bn === 'deque' || bn === 'list' || bn === 'set' || bn === 'map') return {__emptyctor: bn};
        }
        if(e.name.includes('numeric_limits')){
          const mnl = /numeric_limits<([^>]*)>/.exec(e.name);
          return {__nlim: mnl ? mnl[1] : 'int'};
        }
        if(e.name.includes('::')){
          const parts = e.name.split('::');
          const cls = this.findClass(parts[0]);
          if(cls && cls.statics.has(parts[1])) return cls.statics.get(parts[1]);
        }
        // 类静态成员/类名
        const cls = this.findClass(e.name);
        if(cls) return {__classref: e.name};
        if(this.modules && this.modules.has(e.name)) return this.modules.get(e.name);
        const err2 = new Error("': " + e.name + "' was not declared in this scope");
        err2.__cnameerr = true;
        throw err2;
      }
      case 'this': {
        return new CppRef(() => this.currentThis, () => {});
      }
      case 'endl': return {__endl: true};
      case 'bin': return this.evalBin(e, env);
      case 'un': {
        if(e.op === '&'){
          // 取地址 → 引用; 非变量左值(如 &vec)求值后包 Cell
          const addr = this.evalAddressable(e.e, env);
          if(addr && addr.__ref) return addr;
          const rv = await this.eval(e.e, env);
          const rc = new Cell(rv);
          return new CppRef(() => rc.v, (nv) => { rc.v = nv; });
        }
        if(e.op === '*'){
          const v = derefRef(await this.eval(e.e, env));
          if(v && v.__ref) return v.get();
          if(v && v.__boxed) return v.cell.v;
          return v;
        }
        const v = await this.eval(e.e, env);
        if(e.op === '!') return !this.truthy(v);
        if(e.op === '-') return -v;
        if(e.op === '+') return v;
        if(e.op === '~') return ~this.toInt(v);
        return v;
      }
      case 'pre': {
        const cur = await this.eval(e.e, env);
        const nv = this.numAdd(cur, e.op === '++' ? 1 : -1);
        await this.assignTo(e.e, nv, env);
        return nv;
      }
      case 'post': {
        const cur = await this.eval(e.e, env);
        const nv = this.numAdd(cur, e.op === '++' ? 1 : -1);
        await this.assignTo(e.e, nv, env);
        return cur;
      }
      case 'assign': {
        let v = await this.eval(e.r, env);
        if(e.op !== '='){
          const cur = await this.eval(e.l, env);
          v = this.binopRaw(e.op.slice(0, -1), cur, v);
        }
        await this.assignTo(e.l, v, env);
        return v;
      }
      case 'ternary': return this.truthy(await this.eval(e.c, env)) ? await this.eval(e.a, env) : await this.eval(e.b, env);
      case 'call': return this.evalCall(e, env);
      case 'index': {
        let xr = await this.eval(e.x, env);
        // 指针参数: 指向容器对象时 arr[0] 即 *arr; 指向裸 C 数组时 arr[0] 即首元素
        if(xr && xr.__ref && this.toInt(await this.eval(e.i, env)) === 0){
          const derefed = xr.get();
          // 指向容器(vector/map/set/对象)的指针: p[0] 即 *p; 指向 C 数组(int* + new[])的指针: p[0] 即首元素
          if(derefed && (Array.isArray(derefed) && !derefed.__carray || derefed.__cppmap || derefed.__cppset || (derefed.__cppobj && !derefed.__carray))) return derefed;
        }
        let x = derefRef(xr);
        let dd2 = 0;
        while(x && x.__ref && x.__ptrflag && dd2++ < 4) x = derefRef(x); // 指针参数 ref 链产物
        const rawKey2 = await this.eval(e.i, env);
        const i = x && x.__cppmap ? rawKey2 : this.toInt(rawKey2);
        if(Array.isArray(x)){
          if(i < 0 || i >= x.length){
            const err2 = new Error('vector::_M_range_check: __n (which is ' + i + ') >= this->size() (which is ' + x.length + ')');
            err2.__throw = true;
            throw err2;
          }
          return x[i];
        }
        if(typeof x === 'string') return x[i] || '\0';
        if(x && x.__cppmap){
          const h = this.mapKey(i);
          if(!x.m.has(h)){ const nv = this.defaultOf(this.mapValueType(x)); x.m.set(h, [i, nv]); }
          return x.m.get(h)[1];
        }
        if(x && x.__pair) return i === 0 ? x.first : x.second;
        if(x && x.__cppobj){
          // operator[] 重载
          const ov = this.findMethod(x.clsName, 'operator[]');
          if(ov){ const m = this.pickOverload(ov, [i]); return this.invokeMethod(x, m, [i]); }
        }
        { let inner2 = null; try { inner2 = x && x.__ref ? x.get() : null; } catch(e4) {}
        throw new ThrowSig('该类型不支持下标 (实际类型: ' + (x === null ? 'null' : x === undefined ? 'undefined' : Array.isArray(x) ? 'array' : x.__cppbox ? 'boxed' : x.__ref ? 'ref' : x.__ptrarith ? 'ptrarith' : typeof x) + (x && x.constructor ? '/' + x.constructor.name : '') + ' inner=' + (inner2 === null ? 'null' : Array.isArray(inner2) ? 'array(' + inner2.length + ')' : typeof inner2 + (inner2 && typeof inner2 === 'object' ? ':' + Object.keys(inner2).slice(0, 6).join(',') + (inner2.__carray ? ' CARRAY' : '') : '')) + ')'); }
      }
      case 'member': {
        if(e.scope) return await this.memberScoped(e, env);
        const raw = await this.eval(e.x, env);
        const obj = derefRef(raw);
        return this.memberValue(obj, e.name);
      }
      case 'lambda': {
        return new CppFunc({name: '<lambda>', params: e.params, body: e.body, env, iv: this});
      }
      case 'new': {
        const vals = [];
        for(const a of e.args) vals.push(await this.eval(a, env));
        const tn = e.type && e.type.name;
        if(tn && ['int','long','short','double','float','bool','char'].includes(tn)){
          return new CppBoxed(new Cell(vals.length ? vals[0] : this.defaultOf(e.type)));
        }
        if(e.type && e.type.ptr){ /* new T → 指针语义用 Boxed */ return new CppBoxed(new Cell(this.construct(tn, vals))); }
        return await this.construct(tn, vals);
      }
      case 'newarr': {
        const n = this.toInt(await this.eval(e.size, env));
        const tn = e.type && e.type.name;
        if(tn === 'char') return new Array(n).fill('\0').map(() => '\0');
        const raw2 = new Array(n).fill(this.defaultOf(e.type));
        raw2.__carray = true;
        return raw2;
      }
      case 'delete': {
        const p = await this.eval(e.e, env);
        if(p && p.__boxed){ if(p.cell.v && p.cell.v.__cppobj) this.runDtor(p.cell.v); p.cell.v = null; return; }
        if(p && p.__cppobj) await this.runDtor(p);
        return;
      }
      case 'sizeof': {
        if(e.type) return 4;
        const v = await this.eval(e.e, env);
        if(Array.isArray(v)) return v.length * 4;
        return 4;
      }
      case 'cast': {
        const v = await this.eval(e.e, env);
        return this.convertTo(v, e.type);
      }
      case 'convert': {
        // T(x, ...) — 直接取实参求值, 不把 T 当变量
        if(e.e && e.e.t === 'call'){
          const vals3 = [];
          for(const a of e.e.args) vals3.push(await this.eval(a, env));
          return this.convertTo(vals3[0], e.type);
        }
        const v = await this.eval(e.e, env);
        return this.convertTo(v, e.type);
      }
      case 'braceinit': {
        return this.evalBraceContainer(e.type ? {name: e.type.name} : {name: 'vector'}, e.items, env);
      }
      case 'bracelit': {
        const vals2 = [];
        for(const it of e.items) vals2.push(await this.eval(it, env));
        if(vals2.length === 2) return new CppPair(vals2[0], vals2[1]);
        if(vals2.length === 1) return vals2[0];
        return vals2;
      }
      case 'typeexpr': return this.defaultOf(e.ty);
      case 'throwexpr': throw new ThrowSig(await this.eval(e.e, env));
    }
    throw new ThrowSig('未知表达式: ' + e.t);
  }

  async evalBin(e, env){
    const op = e.op;
    if(op === '&&'){
      if(!this.truthy(await this.eval(e.l, env))) return false;
      return this.truthy(await this.eval(e.r, env));
    }
    if(op === '||'){
      if(this.truthy(await this.eval(e.l, env))) return true;
      return this.truthy(await this.eval(e.r, env));
    }
    const l = await this.eval(e.l, env);
    const r = await this.eval(e.r, env);
    // ostream 链
    if(op === '<<' && l && l.__ostream !== undefined){
      this.streamWrite(l, r);
      return l;
    }
    if(op === '>>' && l && l.__cin){
      return this.streamRead(l, r, e.r, env);
    }
    // 运算符重载
    const lo = derefRef(l), ro = derefRef(r);
    if(lo && lo.__cppobj){
      const ov = this.findMethod(lo.clsName, 'operator' + op);
      if(ov){ const m = this.pickOverload(ov, [r]); if(m) return this.invokeMethod(lo, m, [r]); }
    }
    if(!this.sameObj(lo, ro) && ro && ro.__cppobj){
      const ov = this.findMethod(ro.clsName, 'operator' + op);
      if(ov){ const m = this.pickOverload(ov, [l]); if(m && ['+','-','*','==','!=','<'].includes(op)) return this.invokeMethod(ro, m, [l]); }
    }
    return this.binopRaw(op, lo, ro);
  }
  sameObj(a, b){ return a === b || (a && b && a.__id && a.__id === b.__id); }

  binopRaw(op, a, b){
    const an = a && a.__ref ? a.get() : a, bn = b && b.__ref ? b.get() : b;
    switch(op){
      case '+': {
        if(typeof an === 'string' && typeof bn === 'string') return an + bn;
        if(typeof an === 'string' && bn && bn.__endl !== true && bn.length === 1 && isNum(0) === false){}
        // char 算术: 1字符string + number
        if(typeof an === 'string' && an.length === 1 && isNum(bn)) return an.charCodeAt(0) + bn;
        if(typeof bn === 'string' && bn.length === 1 && isNum(an)) return an + bn.charCodeAt(0);
        if(typeof an === 'string' && typeof bn === 'number') return an; // string + int 非法 — 宽容: 返回原串
        if(Array.isArray(an) && Array.isArray(bn)) return an.concat(bn);
        if(Array.isArray(an) && isNum(bn)) return {__ptrarith: an, off: bn}; // 指针算术 arr + n
        if(Array.isArray(bn) && isNum(an)) return {__ptrarith: bn, off: an};
        return an + bn;
      }
      case '-': return an - bn;
      case '*': return an * bn;
      case '/': {
        if(bn === 0){
          if(Number.isInteger(an) && Number.isInteger(bn)){
            const e2 = new Error('integer division by zero'); e2.__sigfpe = true;
            throw e2;
          }
          return an / bn;
        }
        if(Number.isInteger(an) && Number.isInteger(bn)) return Math.trunc(an / bn);
        return an / bn;
      }
      case '%': return an % bn;
      case '==': return this.cppEq(an, bn);
      case '!=': return !this.cppEq(an, bn);
      case '<': case '<=': case '>': case '>=': {
        if(typeof an === 'string' && typeof bn === 'string') return op === '<' ? an < bn : op === '<=' ? an <= bn : op === '>' ? an > bn : an >= bn;
        return op === '<' ? an < bn : op === '<=' ? an <= bn : op === '>' ? an > bn : an >= bn;
      }
      case '<<': return this.toInt(an) << this.toInt(bn);
      case '>>': return this.toInt(an) >> this.toInt(bn);
      case '&': return this.toInt(an) & this.toInt(bn);
      case '|': return this.toInt(an) | this.toInt(bn);
      case '^': return this.toInt(an) ^ this.toInt(bn);
      case '&&': return this.truthy(an) && this.truthy(bn);
      case '||': return this.truthy(an) || this.truthy(bn);
      case ',': return bn;
    }
    throw new ThrowSig('未知运算符 ' + op);
  }
  cppEq(a, b){
    if(a === b) return true;
    if(isNum(a) && isNum(b)) return a === b;
    if(typeof a === 'string' && typeof b === 'string') return a === b;
    if((a === null && b === undefined) || (a === undefined && b === null)) return true;
    if(a && a.__pair && b && b.__pair) return this.cppEq(a.first, b.first) && this.cppEq(a.second, b.second);
    if(a && a.__cppobj && b && b.__cppobj){
      const ov = this.findMethod(a.clsName, 'operator==');
      if(ov){ const m = this.pickOverload(ov, [b]); if(m) return this.truthy(this.invokeMethod(a, m, [b])); }
    }
    return false;
  }
  numAdd(v, d){
    if(typeof v === 'string' && v.length === 1) return String.fromCharCode(v.charCodeAt(0) + d);
    return v + d;
  }
  toInt(v){
    const x = typeof v === 'string' && v.length === 1 ? v.charCodeAt(0) : v;
    if(typeof x === 'boolean') return x ? 1 : 0;
    return Math.trunc(x);
  }
  truthy(v){
    const x = v && v.__ref ? v.get() : v;
    if(typeof x === 'boolean') return x;
    if(isNum(x)) return x !== 0;
    if(typeof x === 'string') return x.length > 0;
    if(Array.isArray(x)) return true; // vector 始终真(无显式转换)
    if(x && (x.__cppobj || x.__cppmap || x.__cppset || x.__pair || x.__ref || x.__iter || x.__cppfunc || x.__native)) return true;
    return false;
  }
  cppTypeName(v){
    if(v === null || v === undefined) return 'nullptr';
    if(typeof v === 'number') return Number.isInteger(v) ? 'int' : 'double';
    if(typeof v === 'boolean') return 'bool';
    if(typeof v === 'string') return v.length === 1 ? 'char' : 'string';
    if(Array.isArray(v)) return 'vector';
    if(v && v.__cppobj) return v.clsName;
    if(v && v.__cppmap) return 'map';
    if(v && v.__cppset) return 'set';
    if(v && v.__pair) return 'pair';
    if(v && v.__cppfunc) return 'lambda';
    return 'object';
  }
  toStr(v){
    const x = v && v.__ref ? v.get() : v;
    if(typeof x === 'string') return x;
    if(x === null || x === undefined) return '';
    if(typeof x === 'number') return String(x);
    if(typeof x === 'boolean') return x ? '1' : '0';
    return String(x);
  }

  /* 可取地址的表达式 → CppRef */
  evalAddressable(e, env){
    if(e.t === 'ident'){
      const c = env.cell(e.name, true);
      return new CppRef(() => c.v, (nv) => { c.v = nv; });
    }
    return null; // 其它左值由调用方处理
  }

  async assignTo(lhs, val, env){
    if(lhs.t === 'ident'){
      const c = env.cell(lhs.name, true);
      const cur = c.v;
      if(cur && cur.__ref){ cur.set(val); return; }
      c.v = val;
      return;
    }
    if(lhs.t === 'un' && lhs.op === '*'){
      const p = await this.eval(lhs.e, env);
      if(p && p.__boxed){ p.cell.v = val; return; }
      if(p && p.__ref){ p.set(val); return; }
      throw new ThrowSig('无效的解引用赋值');
    }
    if(lhs.t === 'index'){
      let x = derefRef(await this.eval(lhs.x, env));
        let dd3 = 0;
        while(x && x.__ref && x.__ptrflag && dd3++ < 4) x = derefRef(x);
      const rawKey = await this.eval(lhs.i, env);
      const i = x && x.__cppmap ? rawKey : this.toInt(rawKey);
      if(Array.isArray(x)){
        if(i < 0 || i >= x.length){
          const e2 = new Error('vector::_M_range_check: __n (which is ' + i + ') >= this->size() (which is ' + x.length + ')');
          e2.__throw = true;
          throw e2;
        }
        x[i] = val;
        return;
      }
      if(typeof x === 'string') throw new ThrowSig('字符串不可按下标修改');
      if(x && x.__cppmap){ x.m.set(this.mapKey(i), [i, val]); return; }
      if(x && x.__cppobj){
        const ov = this.findMethod(x.clsName, 'operator[]');
        if(ov){ const m = this.pickOverload(ov, [i]); if(m){ this.invokeMethod(x, m, [i]); return; } }
      }
      throw new ThrowSig('该类型不支持下标赋值');
    }
    if(lhs.t === 'member'){
      const raw = await this.eval(lhs.x, env);
      const obj = derefRef(raw);
      if(obj && obj.__cppobj){
        if(obj.f.has(lhs.name)){ obj.f.get(lhs.name).v = val; return; }
        // 静态成员赋值
        const info = this.findClass(obj.clsName);
        if(info && info.statics.has(lhs.name)){ info.statics.set(lhs.name, val); return; }
        obj.f.set(lhs.name, new Cell(val));
        return;
      }
      throw new ThrowSig('无法设置成员 ' + lhs.name);
    }
    throw new ThrowSig('无法赋值到该表达式');
  }

  async memberScoped(e, env){
    // e.x 是 numeric_limits<int64_t> 之类的 typeexpr/convert 链
    const raw = e.x;
    if(raw && (raw.t === 'typeexpr' || raw.t === 'convert' || raw.t === 'ident') && e.name && e.scope){
      const base = raw.t === 'ident' ? raw.name : (raw.type && raw.type.name) || raw.name;
      if(base === 'numeric_limits'){
        const tn = raw.type && raw.type.name || 'int';
        if(e.name === 'max' || e.name === 'lowest') return new CppNative('max', () => tn === 'int' ? 2147483647 : Number.MAX_SAFE_INTEGER);
        if(e.name === 'min') return new CppNative('min', () => tn === 'int' ? -2147483648 : -Number.MAX_SAFE_INTEGER);
      }
    }
    const obj = await this.eval(raw, env);
    return this.memberValue(obj, e.name);
  }
  memberValue(obj, name){
    if(obj && obj.__cppobj){
      if(obj.f.has(name)) return obj.f.get(name).v;
      const info = this.findClass(obj.clsName);
      if(info && info.statics.has(name)) return info.statics.get(name);
      const arr = this.findMethod(obj.clsName, name);
      if(arr){
        const m = arr[0];
        return {__bound: obj, method: m};
      }
      // 基类成员提升
      let base = info && info.base ? this.findClass(info.base) : null;
      while(base){
        if(base.statics.has(name)) return base.statics.get(name);
        base = base.base ? this.findClass(base.base) : null;
      }
      throw new ThrowSig("class " + obj.clsName + " 没有成员 '" + name + "'");
    }
    if(typeof obj === 'string') return this.stringMember(obj, name);
    if(Array.isArray(obj)) return this.vectorMember(obj, name);
    if(obj && obj.__cppmap) return this.mapMember(obj, name);
    if(obj && obj.__cppset) return this.setMember(obj, name);
    if(obj && obj.__pair) return name === 'first' ? obj.first : name === 'second' ? obj.second : null;
    if(obj && (obj.__stack || obj.__queue || obj.__pq)) return this.adapterMember(obj, name);
    if(obj === null || obj === undefined){
      const e2 = new Error('Segmentation fault (对空对象访问成员 ' + name + ')');
      e2.__throw = true;
      throw e2;
    }
    throw new ThrowSig('类型 ' + this.cppTypeName(obj) + " 没有成员 '" + name + "'");
  }

  unwrapArg(a){
    if(a && a.__ref) return a.get();
    return a && a.__argcell ? a.__val : a;
  }
  convertTo(v, ty){
    const n = ty && ty.name;
    if(n === 'int' || n === 'long' || n === 'short' || n === 'unsigned' || n === 'size_t') return Math.trunc(this.toNumLike(v));
    if(n === 'double' || n === 'float') return Number(this.toNumLike(v));
    if(n === 'bool') return this.truthy(v);
    if(n === 'char') return typeof v === 'string' ? v[0] || '\0' : String.fromCharCode(Math.trunc(this.toNumLike(v)));
    if(n === 'string') return this.toStr(v);
    return v;
  }
  toNumLike(v){
    const x = typeof v === 'string' && v.length === 1 ? v.charCodeAt(0) : v;
    if(typeof x === 'boolean') return x ? 1 : 0;
    if(isNum(x)) return x;
    if(x === null || x === undefined) return 0;
    const n2 = parseFloat(x);
    return isNaN(n2) ? 0 : n2;
  }
  async evalCall(e, env){
    let f = await this.eval(e.f, env);
    if(f && f.__emptyctor) return [];
    if(f && f.__nlim){
      const tn = f.__nlim;
      const fn = /(::)(\w+)$/.exec(e.f.name || '');
      const op = fn ? fn[2] : (e.f.name || '').endsWith('max') ? 'max' : 'min';
      if(op === 'max' || op === 'lowest') return tn === 'int' ? 2147483647 : Number.MAX_SAFE_INTEGER;
      return tn === 'int' ? -2147483648 : -Number.MAX_SAFE_INTEGER;
    }
    const args = [];
    for(const a of e.args){
      // 左值参数包装: 引用形参可绑定, 值形参取 __val
      if(a.t === 'ident'){
        const c = env.cell(a.name);
        if(c){ const val = c.v && c.v.__ref ? c.v.get() : c.v; args.push({__argcell: c, __val: val}); continue; }
      }
      if(a.t === 'index'){
        // 下标左值 → 引用 (swap(v[i], v[j]) 等)
        const x = derefRef(await this.eval(a.x, env));
        const rawKey = await this.eval(a.i, env);
        const i = x && x.__cppmap ? rawKey : this.toInt(rawKey);
        if(Array.isArray(x)){ args.push(new CppRef(() => x[i], (nv) => { x[i] = nv; })); continue; }
        if(typeof x === 'string'){ args.push(new CppRef(() => x[i], () => {})); continue; }
        if(x && x.__cppmap){ args.push(new CppRef(() => { const h = this.mapKey(i); if(!x.m.has(h)) x.m.set(h, [i, this.defaultOf(this.mapValueType(x))]); return x.m.get(h)[1]; }, (nv) => { x.m.set(this.mapKey(i), [i, nv]); })); continue; }
        args.push(await this.eval(a, env));
        continue;
      }
      if(a.t === 'member'){
        const obj = derefRef(await this.eval(a.x, env));
        if(obj && obj.__cppobj && obj.f.has(a.name)){
          const cell = obj.f.get(a.name);
          args.push(new CppRef(() => cell.v, (nv) => { cell.v = nv; }));
          continue;
        }
        const sv = await this.eval(a, env);
        args.push(sv);
        continue;
      }
      args.push(await this.eval(a, env));
    }
    // getline(cin, s) — s 需要引用语义
    if(f && f.__native && f.name === 'getline' && e.args[1]){
      const line = this.readLine();
      if(line === null){ const e2 = new Error('getline: 输入已结束'); e2.__throw = true; throw e2; }
      await this.assignTo(e.args[1], line, env);
      return e.args[0] && e.args[0].t === 'ident' ? env.get(e.args[0].name) : args[0];
    }
    return this.callValue(f, args);
  }
  pickOverloadFns(holder, args){
    if(holder && holder.__overloads){
      const list = holder.list;
      for(const f of list){ if((f.params || []).length === args.length) return f; }
      return list[0];
    }
    return holder;
  }
  async callFunc(f, args){
    if(this.depth > 800){ const e2 = new Error('stack overflow (递归过深)'); e2.__throw = true; throw e2; }
    this.depth++;
    try {
      f = this.pickOverloadFns(f, args) || f;
      const env = new CppEnv(f.env);
      let ai = 0;
      for(const pp of f.params || []){
        let v = ai < args.length ? this.unwrapArg(args[ai]) : this.defaultOf(pp.type);
        if(pp.type && pp.type.ref){
          const a = ai < args.length ? args[ai] : null;
          if(a && a.__ref) v = a;
          else if(a && a.__argcell) v = new CppRef(() => a.__argcell.v, (nv) => { a.__argcell.v = nv; });
          else if(a && a.__cppobj) v = new CppRef(() => a, () => {});
          else { const tmp = new Cell(this.unwrapArg(a)); v = new CppRef(() => tmp.v, (nv) => { tmp.v = nv; }); }
        } else if(ai < args.length && args[ai] && args[ai].__argcell){
          v = args[ai].__val;
        }
        if(pp.type && pp.type.ptr && !pp.type.ref){
          // 指针参数: 保留引用语义 (arr[0] 即 *arr)
          const a = ai < args.length ? args[ai] : null;
          if(a && a.__ref) v = a;
          else if(a && a.__argcell) v = new CppRef(() => a.__argcell.v, (nv) => { a.__argcell.v = nv; });
          else { const tmp = new Cell(this.unwrapArg(a)); v = new CppRef(() => tmp.v, (nv) => { tmp.v = nv; }); }
          v.__ptrflag = true;
        }
        env.declare(pp.name || 'arg' + ai, v);
        ai++;
      }
      try {
        for(const s of f.body || []) await this.exec(s, env);
        return undefined;
      } catch(e2){
        if(e2 instanceof RetSig) return e2.v;
        throw e2;
      } finally {
        while(env.dtors.length) await this.runDtor(env.dtors.pop());
      }
    } finally { this.depth--; }
  }
  async callValue(f, args){
    // 注意: 不在此处解包 __argcell — 引用形参需要它绑定实参单元格
    if(f && f.__bound){
      const m = f.method;
      return this.invokeMethod(f.__bound, m, args);
    }
    if(f && (f.__cppfunc || f.__overloads)){
      f = this.pickOverloadFns(f, args) || f;
      if(this.depth > 800){ const e2 = new Error('stack overflow (递归过深)'); e2.__throw = true; throw e2; }
      this.depth++;
      try {
        const env = new CppEnv(f.env);
        let ai = 0;
        for(const pp of f.params || []){
          let v = ai < args.length ? this.unwrapArg(args[ai]) : this.defaultOf(pp.type);
          if(pp.type && pp.type.ref){
            const a = ai < args.length ? args[ai] : null;
            if(a && a.__ref) v = a;
            else if(a && a.__argcell) v = new CppRef(() => a.__argcell.v, (nv) => { a.__argcell.v = nv; });
            else if(a && a.__cppobj) v = new CppRef(() => a, () => {});
            else { const tmp = new Cell(this.unwrapArg(a)); v = new CppRef(() => tmp.v, (nv) => { tmp.v = nv; }); }
          } else if(ai < args.length && args[ai] && args[ai].__argcell){
            v = args[ai].__val;
          }
          if(pp.type && pp.type.ptr && !pp.type.ref){
            const a = ai < args.length ? args[ai] : null;
            if(a && a.__ref) v = a;
            else if(a && a.__argcell) v = new CppRef(() => a.__argcell.v, (nv) => { a.__argcell.v = nv; });
            else { const tmp = new Cell(this.unwrapArg(a)); v = new CppRef(() => tmp.v, (nv) => { tmp.v = nv; }); }
            v.__ptrflag = true;
          }
          env.declare(pp.name || 'arg' + ai, v);
          ai++;
        }
        try {
          for(const s of f.body || []) await this.exec(s, env);
          return undefined;
        } catch(e2){
          if(e2 instanceof RetSig) return e2.v;
          throw e2;
        } finally {
          while(env.dtors.length) await this.runDtor(env.dtors.pop());
        }
      } finally { this.depth--; }
    }
    if(f && f.__native){
      try { return f.fn(args.map(a => (a && a.__argcell) ? a.__val : a)); }
      catch(e3){ if(e3 && e3.__throw && !e3.__nativename){ e3.__nativename = f.name; e3.stack = new Error().stack; } throw e3; }
    }
    if(f && f.__classref){
      return await this.construct(f.__classref, args);
    }
    throw new ThrowSig('调用了不可调用的值 (' + this.cppTypeName(f) + ')');
  }
  async invokeMethod(obj, m, args){
    if(args && args.some(a => a && a.__argcell)) args = args.map(a => this.unwrapArg(a));
    if(m.isPure){ const e2 = new Error('pure virtual method call'); e2.__throw = true; throw e2; }
    if(!m.body) return undefined;
    if(m.isStatic){
      const cenv = new CppEnv(this.globals);
      let ai = 0;
      for(const pp of m.params || []){ cenv.declare(pp.name || 'arg' + ai, args[ai]); ai++; }
      try {
        for(const s of m.body) await this.exec(s, cenv);
        return undefined;
      } catch(e2){ if(e2 instanceof RetSig) return e2.v; throw e2; }
    }
    const saved = this.currentThis;
    this.currentThis = obj;
    const cenv = new CppEnv(this.globals);
    cenv.declare('this', new CppRef(() => obj, () => {}));
    this.bindFields(obj, cenv);
    let ai = 0;
    for(const pp of m.params || []){
      let v = ai < args.length ? this.unwrapArg(args[ai]) : this.defaultOf(pp.type);
      if(pp.type && pp.type.ref){
        const a = ai < args.length ? args[ai] : null;
        if(a && a.__ref) v = a;
        else if(a && a.__cppobj) v = new CppRef(() => a, () => {});
        else { const tmp = new Cell(a); v = new CppRef(() => tmp.v, (nv) => { tmp.v = nv; }); }
      }
      cenv.declare(pp.name || 'arg' + ai, v);
      ai++;
    }
    try {
      const self = this;
      return await (async () => {
        try {
          for(const s of m.body) await self.exec(s, cenv);
          return undefined;
        } catch(e2){
          if(e2 instanceof RetSig) return e2.v;
          throw e2;
        } finally {
          while(cenv.dtors.length) await self.runDtor(cenv.dtors.pop());
        }
      })();
    } finally { this.currentThis = saved; }
  }

  /* 同步快速求值(常量/默认值) */
  evalSync(e, env){
    try {
      switch(e.t){
        case 'num': return e.v;
        case 'str': return e.v;
        case 'chr': return e.v;
        case 'bool': return e.v;
        case 'nullptr': return null;
        case 'ident': { const c = env.cell(e.name); return c ? c.v : null; }
        case 'bin': {
          if(e.op === '&&') return this.truthy(this.evalSync(e.l, env)) && this.truthy(this.evalSync(e.r, env));
          if(e.op === '||') return this.truthy(this.evalSync(e.l, env)) || this.truthy(this.evalSync(e.r, env));
          return this.binopRaw(e.op, this.evalSync(e.l, env), this.evalSync(e.r, env));
        }
        case 'un': {
          const v = this.evalSync(e.e, env);
          if(e.op === '-') return -v;
          if(e.op === '!') return !this.truthy(v);
          return v;
        }
        case 'call': {
          const f = this.evalSync(e.f, env);
          const args = e.args.map(a => this.evalSync(a, env));
          if(f && f.__native){
            try { return f.fn(args.map(a => (a && a.__argcell) ? a.__val : a)); }
            catch(e3){ if(e3 && e3.__throw && !e3.__nativename){ e3.__nativename = f.name; e3.stack = new Error().stack; } throw e3; }
          }
          return null;
        }
        default: return null;
      }
    } catch(err){ return null; }
  }

  /* ---------- 流与容器成员 ---------- */
  streamWrite(stream, v){
    let text;
    if(v && v.__endl){ text = '\n'; }
    else if(v && v.__manip){ v.__manip(stream); text = ''; }
    else text = this.fmtStream(v, stream);
    if(stream.__ostream === 'err') this.errOut(text);
    else this.out(text);
  }
  fmtStream(v, stream){
    const x = v && v.__ref ? v.get() : v;
    if(x === null || x === undefined) return '0';
    if(typeof x === 'boolean') return stream && stream.state && stream.state.boolalpha ? (x ? 'true' : 'false') : (x ? '1' : '0');
    if(typeof x === 'number'){
      if(stream && stream.state){
        if(stream.state.fixed && stream.state.prec !== undefined) return x.toFixed(stream.state.prec);
        if(stream.state.prec !== undefined) return parseFloat(x.toPrecision(stream.state.prec)).toString();
      }
      if(Number.isInteger(x)) return String(x);
      if(!isFinite(x)) return x > 0 ? 'inf' : (isNaN(x) ? 'nan' : '-inf');
      return parseFloat(x.toPrecision(6)).toString();
    }
    if(typeof x === 'string') return x;
    if(x && x.__pair) return '(' + this.fmtStream(x.first, stream) + ', ' + this.fmtStream(x.second, stream) + ')';
    if(Array.isArray(x)) return '[' + x.map(v2 => this.fmtStream(v2, stream)).join(', ') + ']';
    if(x && x.__cppobj){
      const ov = this.findMethod(x.clsName, 'operator<<');
      if(ov){ /* 自定义输出流 — 简化: 调用 toString 语义 */ }
      const parts = [];
      for(const [k, c] of x.f) parts.push(this.fmtStream(c.v, stream));
      return '{' + parts.join(', ') + '}';
    }
    if(x && x.__cppmap) return '{' + [...x.m.values()].map(p => this.fmtStream(p[0], stream) + ': ' + this.fmtStream(p[1], stream)).join(', ') + '}';
    return String(x);
  }
  async streamRead(cin, target, targetExpr, env){
    const tok = this.readToken();
    if(tok === null){
      // C++11 语义: 提取失败置 0 (cin 进入 fail 态), 不抛出
      try { await this.assignTo(targetExpr, 0, env); } catch(e3) {}
      return cin;
    }
    const cur = derefRef(await this.eval(targetExpr, env));
    let v = tok;
    if(isNum(cur)) v = /^-?\d+$/.test(tok) ? parseInt(tok, 10) : parseFloat(tok);
    if(typeof cur === 'boolean') v = tok === '1' || tok === 'true';
    if(cur && cur.__cppobj) v = tok; // string 对象
    await this.assignTo(targetExpr, v, env);
    return cin;
  }

  mapKey(v){
    if(v === null || v === undefined) return 'N';
    if(typeof v === 'string') return 's:' + v;
    if(typeof v === 'number') return 'n:' + v;
    if(typeof v === 'boolean') return 'b:' + v;
    return 'o:' + (v.__id || (v.__id = CppObj.seq++));
  }
  mapValueType(m){ return m.__vtype || {t: 'type', name: 'int'}; }

  stringMember(s, name){
    const N = (fn) => new CppNative(name, fn);
    switch(name){
      case 'size': case 'length': return N(() => s.length);
      case 'substr': return N((a) => { const st = this.toInt(a[0]); const len = a.length > 1 ? this.toInt(a[1]) : s.length - st; return s.substr(st, len); });
      case 'find': return N((a) => s.indexOf(this.toStr(a[0])));
      case 'rfind': return N((a) => s.lastIndexOf(this.toStr(a[0])));
      case 'replace': return N((a) => { const st = this.toInt(a[0]), len = this.toInt(a[1]); return s.slice(0, st) + this.toStr(a[2]) + s.slice(st + len); });
      case 'append': return N((a) => s + this.toStr(a[0]));
      case 'insert': return N((a) => s.slice(0, this.toInt(a[0])) + this.toStr(a[1]) + s.slice(this.toInt(a[0])));
      case 'erase': return N((a) => { const st = this.toInt(a[0]); const len = a.length > 1 ? this.toInt(a[1]) : s.length - st; return s.slice(0, st) + s.slice(st + len); });
      case 'push_back': return N((a) => s + this.toStr(a[0]));
      case 'at': return N((a) => s[this.toInt(a[0])]);
      case 'c_str': return N(() => s);
      case 'empty': return N(() => s.length === 0);
      case 'clear': return N(() => '');
      case 'front': return N(() => s[0]);
      case 'back': return N(() => s[s.length - 1]);
      case 'begin': return N(() => new CppIter(s, 0, 'str'));
      case 'end': return N(() => new CppIter(s, s.length, 'str'));
      case 'compare': return N((a) => s < this.toStr(a[0]) ? -1 : s > this.toStr(a[0]) ? 1 : 0);
    }
    throw new ThrowSig('string 没有方法 ' + name);
  }
  vectorMember(v, name){
    const N = (fn) => new CppNative(name, fn);
    switch(name){
      case 'push_back': return N((a) => { v.push(a[0] && a[0].__ref ? a[0].get() : a[0]); return undefined; });
      case 'pop_back': return N(() => v.pop());
      case 'size': return N(() => v.length);
      case 'empty': return N(() => v.length === 0);
      case 'clear': return N(() => { v.length = 0; return undefined; });
      case 'front': return N(() => v[0]);
      case 'back': return N(() => v[v.length - 1]);
      case 'at': return N((a) => { const i = this.toInt(a[0]); if(i < 0 || i >= v.length){ const e2 = new Error('vector::_M_range_check'); e2.__throw = true; throw e2; } return v[i]; });
      case 'resize': return N((a) => { const n = this.toInt(a[0]); const fill = a.length > 1 ? a[1] : 0; while(v.length < n) v.push(fill); v.length = Math.min(v.length, n); return undefined; });
      case 'insert': return N((a) => { const it = a[0]; const pos = it && it.__iter ? it.pos : this.toInt(a[0]); v.splice(pos, 0, a[1] && a[1].__ref ? a[1].get() : a[1]); return undefined; });
      case 'erase': return N((a) => { const it = a[0]; if(it && it.__iter){ v.splice(it.pos, 1); return undefined; } const pos = this.toInt(a[0]); v.splice(pos, a.length > 1 ? this.toInt(a[1]) : 1); return undefined; });
      case 'begin': return N(() => new CppIter(v, 0, 'vec'));
      case 'end': return N(() => new CppIter(v, v.length, 'vec'));
    }
    throw new ThrowSig('vector 没有方法 ' + name);
  }
  mapMember(m, name){
    const N = (fn) => new CppNative(name, fn);
    const sorted = () => [...m.m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    switch(name){
      case 'size': return N(() => m.m.size);
      case 'empty': return N(() => m.m.size === 0);
      case 'clear': return N(() => { m.m.clear(); return undefined; });
      case 'count': return N((a) => m.m.has(this.mapKey(a[0])) ? 1 : 0);
      case 'find': return N((a) => { const h = this.mapKey(a[0]); if(m.m.has(h)){ const p = m.m.get(h); return new CppPair(p[0], p[1]); } return m.end ? new CppIter(m, m.m.size, 'map') : null; });
      case 'erase': return N((a) => { const h = this.mapKey(a[0]); const had = m.m.has(h); m.m.delete(h); return had ? 1 : 0; });
      case 'begin': return N(() => new CppIter(m, 0, 'map'));
      case 'end': return N(() => new CppIter(m, m.m.size, 'map'));
    }
    throw new ThrowSig('map 没有方法 ' + name);
  }
  setMember(s, name){
    const N = (fn) => new CppNative(name, fn);
    switch(name){
      case 'insert': return N((a) => { const v = a[0] && a[0].__ref ? a[0].get() : a[0]; s.m.set(this.mapKey(v), [v]); return undefined; });
      case 'size': return N(() => s.m.size);
      case 'count': return N((a) => s.m.has(this.mapKey(a[0])) ? 1 : 0);
      case 'find': return N((a) => s.m.has(this.mapKey(a[0])));
      case 'erase': return N((a) => { const had = s.m.has(this.mapKey(a[0])); s.m.delete(this.mapKey(a[0])); return had ? 1 : 0; });
      case 'clear': return N(() => { s.m.clear(); return undefined; });
      case 'empty': return N(() => s.m.size === 0);
      case 'begin': return N(() => new CppIter(s, 0, 'set'));
      case 'end': return N(() => new CppIter(s, s.m.size, 'set'));
    }
    throw new ThrowSig('set 没有方法 ' + name);
  }
  adapterMember(a, name){
    const N = (fn) => new CppNative(name, fn);
    if(a.__stack){
      switch(name){
        case 'push': return N((x) => { a.a.push(x[0]); return undefined; });
        case 'pop': return N(() => a.a.pop());
        case 'top': return N(() => a.a[a.a.length - 1]);
        case 'empty': return N(() => a.a.length === 0);
        case 'size': return N(() => a.a.length);
      }
    }
    if(a.__queue){
      switch(name){
        case 'push': return N((x) => { a.a.push(x[0]); return undefined; });
        case 'pop': return N(() => a.a.shift());
        case 'front': return N(() => a.a[0]);
        case 'back': return N(() => a.a[a.a.length - 1]);
        case 'empty': return N(() => a.a.length === 0);
        case 'size': return N(() => a.a.length);
      }
    }
    if(a.__pq){
      // pair/数值的字典序比较 (pair 先比 first 再比 second)
      const cmpV = (x, y) => {
        if(x && x.__pair && y && y.__pair){
          const c = cmpV(x.first, y.first);
          return c !== 0 ? c : cmpV(x.second, y.second);
        }
        const nx = typeof x === 'number' ? x : Number(x);
        const ny = typeof y === 'number' ? y : Number(y);
        return nx < ny ? -1 : nx > ny ? 1 : 0;
      };
      switch(name){
        case 'push': {
          const cmpFn = a.__pqmin
            ? (p, q) => cmpV(p, q)                        // greater → 升序, top 为最小
            : (p, q) => -cmpV(p, q);                      // less → 降序, top 为最大
          return N((x) => { a.a.push(x[0]); a.a.sort(cmpFn); return undefined; });
        }
        case 'pop': return N(() => a.a.shift());
        case 'top': return N(() => a.a[0]);
        case 'empty': return N(() => a.a.length === 0);
        case 'size': return N(() => a.a.length);
      }
    }
    throw new ThrowSig('容器没有方法 ' + name);
  }
}


globalThis.__cppInterp = CppInterp;
globalThis.__cppValues = {CppObj, Cell, CppRef, CppFunc, CppNative, CppMap, CppSet, CppPair, CppIter, CppBoxed, BreakSig, ContSig, RetSig, ThrowSig, CppEnv, derefRef, isNum};
})();
