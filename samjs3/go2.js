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
