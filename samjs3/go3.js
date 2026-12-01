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
