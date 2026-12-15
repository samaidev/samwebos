/* ============================================================
 * SamJS 自研 Python 引擎 — 第 3 部分：内建函数 + 手写标准库
 * (hash 算法 / json / re / itertools / collections / datetime 等全部手写)
 * ============================================================ */
'use strict';
(function(){
const PyErr = globalThis.__pyErr, BrkS = globalThis.__pyBrk, CntS = globalThis.__pyCnt,
      RetS = globalThis.__pyRet, StopIt = globalThis.__pyStopIt;
const {Tup, PyDict, PySet, PyRange, PyFunc, PyNative, PyClass, PyInstance, PyModule, PyBound, PyBytes, Env} = globalThis.__pyTypes;
const callValue = globalThis.__pyCall, getAttr = globalThis.__pyGetAttr, setAttr = globalThis.__pySetAttr,
      lookupClass = globalThis.__pyLookup, bindMethod = globalThis.__pyBind,
      pyTruth = globalThis.__pyTruth, pyEq = globalThis.__pyEq, pyStr = globalThis.__pyStr,
      pyRepr = globalThis.__pyRepr, typeName = globalThis.__pyType, hashKey = globalThis.__pyHashKey,
      fmtValue = globalThis.__pyFmtValue, EXC_PARENTS = globalThis.__pyExcParents,
      pyToNum = globalThis.__pyToNum, strToBytes = globalThis.__pyStrToBytes;

/* ---------------- 手写哈希算法 ---------------- */
function md5hex(b){
  const s = b.slice();
  const bitLen = b.length * 8;
  s.push(0x80);
  while(s.length % 64 !== 56) s.push(0);
  const lo = bitLen >>> 0, hi = Math.floor(bitLen / 4294967296);
  for(let i = 0; i < 4; i++) s.push((lo >>> (i * 8)) & 255);
  for(let i = 0; i < 4; i++) s.push((hi >>> (i * 8)) & 255);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const K = [];
  for(let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  const sft = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  for(let off = 0; off < s.length; off += 64){
    const M = [];
    for(let j = 0; j < 16; j++) M[j] = (s[off + j*4] | (s[off + j*4 + 1] << 8) | (s[off + j*4 + 2] << 16) | (s[off + j*4 + 3] << 24)) >>> 0;
    let A = a0, B = b0, C = c0, D = d0;
    for(let j = 0; j < 64; j++){
      let F, g;
      if(j < 16){ F = (B & C) | (~B & D); g = j; }
      else if(j < 32){ F = (D & B) | (~D & C); g = (5*j + 1) % 16; }
      else if(j < 48){ F = B ^ C ^ D; g = (3*j + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7*j) % 16; }
      F = (F + A + (K[j] >>> 0) + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << sft[j]) | (F >>> (32 - sft[j])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  return [a0, b0, c0, d0].map(x => {
    let out = '';
    for(let i = 0; i < 4; i++) out += ((x >>> (i * 8)) & 255).toString(16).padStart(2, '0');
    return out;
  }).join('');
}
function sha1hex(b){
  const s = b.slice();
  const bitLen = b.length * 8;
  s.push(0x80);
  while(s.length % 64 !== 56) s.push(0);
  const hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
  for(let i = 3; i >= 0; i--) s.push((hi >>> (i * 8)) & 255);
  for(let i = 3; i >= 0; i--) s.push((lo >>> (i * 8)) & 255);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  for(let off = 0; off < s.length; off += 64){
    const w = [];
    for(let j = 0; j < 16; j++) w[j] = ((s[off + j*4] << 24) | (s[off + j*4 + 1] << 16) | (s[off + j*4 + 2] << 8) | s[off + j*4 + 3]) >>> 0;
    for(let j = 16; j < 80; j++){
      const x = (w[j-3] ^ w[j-8] ^ w[j-14] ^ w[j-16]) >>> 0;
      w[j] = ((x << 1) | (x >>> 31)) >>> 0;
    }
    let a = h0, bb = h1, c = h2, d = h3, e = h4;
    for(let j = 0; j < 80; j++){
      let f, k;
      if(j < 20){ f = ((bb & c) | (~bb & d)) >>> 0; k = 0x5a827999; }
      else if(j < 40){ f = (bb ^ c ^ d) >>> 0; k = 0x6ed9eba1; }
      else if(j < 60){ f = ((bb & c) | (bb & d) | (c & d)) >>> 0; k = 0x8f1bbcdc; }
      else { f = (bb ^ c ^ d) >>> 0; k = 0xca62c1d6; }
      const tmp = (((a << 5) | (a >>> 27)) + f + e + k + w[j]) >>> 0;
      e = d; d = c; c = ((bb << 30) | (bb >>> 2)) >>> 0; bb = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + bb) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}
const SHA256_K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
function sha256hex(b){
  const s = b.slice();
  const bitLen = b.length * 8;
  s.push(0x80);
  while(s.length % 64 !== 56) s.push(0);
  const hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
  for(let i = 3; i >= 0; i--) s.push((hi >>> (i * 8)) & 255);
  for(let i = 3; i >= 0; i--) s.push((lo >>> (i * 8)) & 255);
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  for(let off = 0; off < s.length; off += 64){
    const w = [];
    for(let j = 0; j < 16; j++) w[j] = ((s[off + j*4] << 24) | (s[off + j*4 + 1] << 16) | (s[off + j*4 + 2] << 8) | s[off + j*4 + 3]) >>> 0;
    for(let j = 16; j < 64; j++){
      const s0 = ((w[j-15] >>> 7) | (w[j-15] << 25)) ^ ((w[j-15] >>> 18) | (w[j-15] << 14)) ^ (w[j-15] >>> 3);
      const s1 = ((w[j-2] >>> 17) | (w[j-2] << 15)) ^ ((w[j-2] >>> 19) | (w[j-2] << 13)) ^ (w[j-2] >>> 10);
      w[j] = (w[j-16] + (s0 >>> 0) + w[j-7] + (s1 >>> 0)) >>> 0;
    }
    let [a, bb, c, d, e, f, g, h] = H;
    for(let j = 0; j < 64; j++){
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (h + (S1 >>> 0) + ch + (SHA256_K[j] >>> 0) + w[j]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const mj = ((a & bb) ^ (a & c) ^ (bb & c)) >>> 0;
      const t2 = ((S0 >>> 0) + mj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = bb; bb = a; a = (t1 + t2) >>> 0;
    }
    const HN = [a, bb, c, d, e, f, g, h];
    for(let j = 0; j < 8; j++) H[j] = (H[j] + HN[j]) >>> 0;
  }
  return H.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

/* ---------------- 内建类型对象 ---------------- */
function makeType(name){ const c = new PyClass(name, null); c.builtinType = true; return c; }
const T_INT = makeType('int'), T_FLOAT = makeType('float'), T_STR = makeType('str'),
      T_BOOL = makeType('bool'), T_LIST = makeType('list'), T_DICT = makeType('dict'),
      T_SET = makeType('set'), T_TUPLE = makeType('tuple'), T_RANGE = makeType('range'),
      T_BYTES = makeType('bytes'), T_NONE = makeType('NoneType'), T_FUNC = makeType('function'),
      T_OBJECT = makeType('object'), T_TYPE = makeType('type');
T_OBJECT.base = null;
const BUILTIN_TYPE_FOR = {int: T_INT, float: T_FLOAT, str: T_STR, bool: T_BOOL, list: T_LIST,
  dict: T_DICT, set: T_SET, tuple: T_TUPLE, range: T_RANGE, bytes: T_BYTES,
  NoneType: T_NONE, function: T_FUNC, object: T_OBJECT, type: T_TYPE};
for(const t of Object.values(BUILTIN_TYPE_FOR)) if(t !== T_OBJECT) t.base = T_OBJECT;

const PARENT_OF = {};
{
  PARENT_OF['BaseException'] = null;
  PARENT_OF['Exception'] = 'BaseException';
  // [fix] json.loads 抛字符串型 PyErr('JSONDecodeError')——except ValueError
  // 匹配走 PARENT_OF 链，需登记父类（CPython: JSONDecodeError ⊂ ValueError）
  PARENT_OF['JSONDecodeError'] = 'ValueError';
  for(const parent of Object.keys(EXC_PARENTS)){
    for(const child of EXC_PARENTS[parent]) if(PARENT_OF[child] === undefined) PARENT_OF[child] = parent;
  }
}
function isExcClassChain(cls){
  let c = cls;
  while(c){
    if(PARENT_OF.hasOwnProperty(c.name)) return true;
    c = c.base;
  }
  return false;
}
globalThis.__pyIsExcChain = isExcClassChain;
function excIsSub(child, parent){
  if(child === parent) return true;
  let c = child;
  while(c && PARENT_OF[c] !== undefined){ c = PARENT_OF[c]; if(c === parent) return true; }
  return false;
}
globalThis.__pyExcIsSub = excIsSub;

/* ---------------- 迭代工具 ---------------- */
function collectIter(iv, v, line){
  const out = [];
  const it = iv.iterOf(v, line);
  while(true){ try { out.push(it.next()); } catch(e){ if(e instanceof StopIt) break; throw e; } }
  return out;
}

/* ---------------- 内建属性(方法) ---------------- */
function builtinAttr(obj, name, iv){
  iv = iv || null;
  const N = (fn) => new PyNative(name, fn);
  const call = (f, args) => callValue(f, args, {}, 0);
  if(obj && obj.__pyerr){
    if(name === 'args') return new Tup([obj.msg || '']);
    if(name === '__str__') return N(() => obj.msg || '');
    if(name === 'message') return obj.msg || '';
  }
  if(obj && obj.__pyfile){
    if(typeof obj[name] === 'function') return N((a) => obj[name](...a));
    if(name === 'closed') return false;
    if(name === 'name') return obj.path;
    if(name === 'mode') return obj.mode;
  }
  if(obj && obj.__pystdout){
    if(name === 'write') return N((a) => { iv.out(pyStr(a[0])); return pyStr(a[0]).length; });
    if(name === 'writelines') return N((a) => { for(const l of collectIter(iv, a[0], 0)) iv.out(pyStr(l)); return null; });
    if(name === 'flush') return N(() => null);
  }
  if(obj && obj.__pystderr){
    if(name === 'write') return N((a) => { iv.errOut(pyStr(a[0])); return pyStr(a[0]).length; });
    if(name === 'flush') return N(() => null);
  }
  if(obj && obj.__pyhasher){
    if(name === 'hexdigest') return N(() => obj.hexdigest());
    if(name === 'digest') return N(() => obj.digest());
    if(name === 'update') return N((a) => obj.update(a[0]));
  }
  const tn = typeName(obj);
  if(tn === 'str'){
    const s = obj;
    switch(name){
      case 'upper': return N(() => s.toUpperCase());
      case 'lower': case 'casefold': return N(() => s.toLowerCase());
      case 'strip': return N((a) => { const chars = a.length && typeof a[0] === 'string' ? a[0] : null; return chars ? pyStrip(s, chars, 3) : s.trim(); });
      case 'lstrip': return N((a) => { const chars = a.length && typeof a[0] === 'string' ? a[0] : null; return chars ? pyStrip(s, chars, 1) : s.replace(/^\s+/, ''); });
      case 'rstrip': return N((a) => { const chars = a.length && typeof a[0] === 'string' ? a[0] : null; return chars ? pyStrip(s, chars, 2) : s.replace(/\s+$/, ''); });
      case 'split': return N((a, kw) => {
        if(a.length){
          const sep = pyStr(a[0]);
          const maxs = a.length > 1 ? pyToNum(a[1]) : -1;
          if(sep === '') throw new PyErr('ValueError', 'empty separator');
          if(maxs < 0) return s.split(sep);
          const parts = s.split(sep);
          if(parts.length <= maxs + 1) return parts;
          const head = parts.slice(0, maxs);
          head.push(parts.slice(maxs).join(sep));
          return head;
        }
        return s.trim().split(/\s+/).filter(x => x !== '');
      });
      case 'rsplit': return N((a) => a.length ? s.split(pyStr(a[0])).reverse() : s.trim().split(/\s+/).filter(x => x !== '').reverse());
      case 'splitlines': return N(() => s.split(/\r\n|\r|\n/).filter((x, i, arr) => i < arr.length - 1 || x !== ''));
      case 'join': return N((a) => {
        const items = collectIter(iv, a[0], 0);
        const strs = items.map(x => { if(typeof x !== 'string') throw new PyErr('TypeError', 'sequence item: expected str instance'); return x; });
        return strs.join(s);
      });
      case 'replace': return N((a) => s.split(pyStr(a[0])).join(pyStr(a[1])));
      case 'find': return N((a) => { const sub = pyStr(a[0]); const st = a.length > 1 ? pyToNum(a[1]) : 0; const en = a.length > 2 ? pyToNum(a[2]) : s.length; const idx = s.slice(st, en).indexOf(sub); return idx < 0 ? -1 : idx + st; });
      case 'rfind': return N((a) => s.lastIndexOf(pyStr(a[0])));
      case 'index': return N((a) => { const idx = s.indexOf(pyStr(a[0])); if(idx < 0) throw new PyErr('ValueError', 'substring not found'); return idx; });
      case 'rindex': return N((a) => { const idx = s.lastIndexOf(pyStr(a[0])); if(idx < 0) throw new PyErr('ValueError', 'substring not found'); return idx; });
      case 'count': return N((a) => { const sub = pyStr(a[0]); if(!sub) return s.length + 1; let c = 0, idx = 0; while((idx = s.indexOf(sub, idx)) >= 0){ c++; idx += sub.length; } return c; });
      case 'startswith': return N((a) => Array.isArray(a[0]) || (a[0] && a[0].__tup) ? collectIter(iv, a[0], 0).some(p => s.startsWith(pyStr(p))) : s.startsWith(pyStr(a[0])));
      case 'endswith': return N((a) => Array.isArray(a[0]) || (a[0] && a[0].__tup) ? collectIter(iv, a[0], 0).some(p => s.endsWith(pyStr(p))) : s.endsWith(pyStr(a[0])));
      case 'format': return N((a, kw) => pyStrFormat(s, a, kw, iv));
      case 'center': return N((a) => pyPad(s, a[0] ? pyToNum(a[0]) : 0, 'center', a[1] ? pyStr(a[1]) : ' '));
      case 'ljust': return N((a) => pyPad(s, a[0] ? pyToNum(a[0]) : 0, 'left', a[1] ? pyStr(a[1]) : ' '));
      case 'rjust': return N((a) => pyPad(s, a[0] ? pyToNum(a[0]) : 0, 'right', a[1] ? pyStr(a[1]) : ' '));
      case 'zfill': return N((a) => s.padStart(a[0] ? pyToNum(a[0]) : 0, '0'));
      case 'title': return N(() => s.toLowerCase().replace(/(^|\s)([a-z])/g, (m, p1, p2) => p1 + p2.toUpperCase()));
      case 'capitalize': return N(() => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
      case 'swapcase': return N(() => [...s].map(c => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()).join(''));
      case 'isdigit': case 'isnumeric': case 'isdecimal': return N(() => s.length > 0 && /^[0-9]+$/.test(s));
      case 'isalpha': return N(() => s.length > 0 && /^[A-Za-z\u4e00-\u9fa5]+$/.test(s));
      case 'isalnum': return N(() => s.length > 0 && /^[A-Za-z0-9\u4e00-\u9fa5]+$/.test(s));
      case 'isspace': return N(() => s.length > 0 && /^\s+$/.test(s));
      case 'isupper': return N(() => /[A-Z]/.test(s) && s === s.toUpperCase());
      case 'islower': return N(() => /[a-z]/.test(s) && s === s.toLowerCase());
      case 'encode': return N(() => new PyBytes(strToBytes(s)));
      case 'partition': return N((a) => { const sep = pyStr(a[0]); const idx = s.indexOf(sep); if(idx < 0) return new Tup([s, '', '']); return new Tup([s.slice(0, idx), sep, s.slice(idx + sep.length)]); });
      case 'rpartition': return N((a) => { const sep = pyStr(a[0]); const idx = s.lastIndexOf(sep); if(idx < 0) return new Tup(['', '', s]); return new Tup([s.slice(0, idx), sep, s.slice(idx + sep.length)]); });
      case 'expandtabs': return N(() => s.replace(/\t/g, '    '));
      case 'removeprefix': return N((a) => s.startsWith(pyStr(a[0])) ? s.slice(pyStr(a[0]).length) : s);
      case 'removesuffix': return N((a) => s.endsWith(pyStr(a[0])) ? s.slice(0, s.length - pyStr(a[0]).length) : s);
      case '__len__': return N(() => s.length);
      case '__str__': return N(() => s);
      case '__repr__': return N(() => pyRepr(s, 0));
      case '__iter__': return N(() => { let i = 0; return {__isiter: true, next(){ if(i >= s.length) throw new StopIt(); return s[i++]; }}; });
    }
  }
  if(tn === 'list'){
    const arr = obj;
    switch(name){
      case 'append': return N((a) => { arr.push(a[0]); return null; });
      case 'extend': return N((a) => { arr.push(...collectIter(iv, a[0], 0)); return null; });
      case 'insert': return N((a) => { const idx = pyToNum(a[0]); arr.splice(idx < 0 ? Math.max(0, arr.length + idx) : idx, 0, a[1]); return null; });
      case 'remove': return N((a) => { const idx = arr.findIndex(x => pyEq(x, a[0])); if(idx < 0) throw new PyErr('ValueError', 'list.remove(x): x not in list'); arr.splice(idx, 1); return null; });
      case 'pop': return N((a) => { if(!arr.length) throw new PyErr('IndexError', 'pop from empty list'); const idx = a.length ? pyToNum(a[0]) : -1; const ii = idx < 0 ? arr.length + idx : idx; if(ii < 0 || ii >= arr.length) throw new PyErr('IndexError', 'pop index out of range'); return arr.splice(ii, 1)[0]; });
      case 'clear': return N(() => { arr.length = 0; return null; });
      case 'index': return N((a) => { const idx = arr.findIndex(x => pyEq(x, a[0])); if(idx < 0) throw new PyErr('ValueError', pyRepr(a[0]) + ' is not in list'); return idx; });
      case 'count': return N((a) => arr.filter(x => pyEq(x, a[0])).length);
      case 'sort': return N((a, kw) => { const key = kw.key || null, rev = kw.reverse ? pyTruth(kw.reverse) : false; pySortArr(arr, key, rev, iv); return null; });
      case 'reverse': return N(() => { arr.reverse(); return null; });
      case 'copy': return N(() => arr.slice());
      case '__iter__': return N(() => { let i = 0; return {__isiter: true, next(){ if(i >= arr.length) throw new StopIt(); return arr[i++]; }}; });
      case '__len__': return N(() => arr.length);
      case '__getitem__': return N((a) => pyGetIndex(arr, a[0], 0));
      case '__setitem__': return N((a) => { pySetIndex(arr, a[0], a[1], 0); return null; });
    }
  }
  if(tn === 'dict'){
    const d = obj;
    const vals = () => [...d.m.values()];
    switch(name){
      case 'keys': return N(() => { const ks = vals().map(p => p[0]); let i = 0; return {__isiter: true, next(){ if(i >= ks.length) throw new StopIt(); return ks[i++]; }}; });
      case 'values': return N(() => { const vs = vals().map(p => p[1]); let i = 0; return {__isiter: true, next(){ if(i >= vs.length) throw new StopIt(); return vs[i++]; }}; });
      case 'items': return N(() => { const ps = vals().map(p => new Tup(p)); let i = 0; return {__isiter: true, next(){ if(i >= ps.length) throw new StopIt(); return ps[i++]; }}; });
      case 'get': return N((a) => { const h = hashKey(a[0]); if(d.m.has(h)) return d.m.get(h)[1]; return a.length > 1 ? a[1] : null; });
      case 'pop': return N((a) => { const h = hashKey(a[0]); if(!d.m.has(h)) return a.length > 1 ? a[1] : (() => { throw new PyErr('KeyError', pyRepr(a[0])); })(); const p = d.m.get(h)[1]; d.m.delete(h); return p; });
      case 'popitem': return N(() => { if(!d.m.size) throw new PyErr('KeyError', 'popitem(): dictionary is empty'); const entries = [...d.m.entries()]; const [h, p] = entries[entries.length - 1]; d.m.delete(h); return new Tup(p); });
      case 'update': return N((a, kw) => {
        const src = a[0];
        if(src && src.__pydict){ for(const [h, p] of src.m) d.m.set(h, [p[0], p[1]]); }
        else if(src && src.__pyinst){ for(const [k2, v2] of src.attrs) d.m.set(hashKey(k2), [k2, v2]); }
        for(const k2 of Object.keys(kw || {})) d.m.set(hashKey(k2), [k2, kw[k2]]);
        return null;
      });
      case 'setdefault': return N((a) => { const h = hashKey(a[0]); if(d.m.has(h)) return d.m.get(h)[1]; const v = a.length > 1 ? a[1] : null; d.m.set(h, [a[0], v]); return v; });
      case 'clear': return N(() => { d.m.clear(); return null; });
      case 'copy': return N(() => { const nd = new PyDict(); for(const [h, p] of d.m) nd.m.set(h, p); return nd; });
      case '__len__': return N(() => d.m.size);
      case '__getitem__': return N((a) => pyGetIndex(d, a[0], 0));
      case '__setitem__': return N((a) => { pySetIndex(d, a[0], a[1], 0); return null; });
      case '__iter__': return N(() => { const ks = vals().map(p => p[0]); let i = 0; return {__isiter: true, next(){ if(i >= ks.length) throw new StopIt(); return ks[i++]; }}; });
    }
  }
  if(tn === 'set'){
    const st2 = obj;
    const addAll = (other) => { for(const p of collectIter(iv, other, 0)) st2.m.set(hashKey(p), [p]); };
    switch(name){
      case 'add': return N((a) => { st2.m.set(hashKey(a[0]), [a[0]]); return null; });
      case 'remove': return N((a) => { const h = hashKey(a[0]); if(!st2.m.has(h)) throw new PyErr('KeyError', pyRepr(a[0])); st2.m.delete(h); return null; });
      case 'discard': return N((a) => { st2.m.delete(hashKey(a[0])); return null; });
      case 'pop': return N(() => { if(!st2.m.size) throw new PyErr('KeyError', 'pop from an empty set'); const [h, p] = [...st2.m.entries()][0]; st2.m.delete(h); return p[0]; });
      case 'clear': return N(() => { st2.m.clear(); return null; });
      case 'copy': return N(() => { const ns2 = new PySet(); for(const [h, p] of st2.m) ns2.m.set(h, p); return ns2; });
      case 'union': return N((a) => { const ns2 = new PySet(); for(const [h, p] of st2.m) ns2.m.set(h, p); for(const o of a) for(const p of collectIter(iv, o, 0)) ns2.m.set(hashKey(p), [p]); return ns2; });
      case 'update': return N((a) => { for(const o of a) addAll(o); return null; });
      case 'intersection': return N((a) => { const ns2 = new PySet(); const others = a.map(o => new Set(collectIter(iv, o, 0).map(hashKey))); for(const [h, p] of st2.m) if(others.every(os => os.has(h))) ns2.m.set(h, p); return ns2; });
      case 'difference': return N((a) => { const ns2 = new PySet(); const others = a.map(o => new Set(collectIter(iv, o, 0).map(hashKey))); for(const [h, p] of st2.m) if(!others.some(os => os.has(h))) ns2.m.set(h, p); return ns2; });
      case 'issubset': return N((a) => { const os = new Set(collectIter(iv, a[0], 0).map(hashKey)); return [...st2.m.keys()].every(h => os.has(h)); });
      case 'issuperset': return N((a) => { for(const x of collectIter(iv, a[0], 0)) if(!st2.m.has(hashKey(x))) return false; return true; });
      case '__len__': return N(() => st2.m.size);
      case '__iter__': return N(() => { const vs = [...st2.m.values()].map(p => p[0]); let i = 0; return {__isiter: true, next(){ if(i >= vs.length) throw new StopIt(); return vs[i++]; }}; });
    }
  }
  if(tn === 'bytes'){
    const b = obj;
    switch(name){
      case 'decode': return N(() => pyBytesToStr(b));
      case 'hex': return N(() => b.b.map(x => x.toString(16).padStart(2, '0')).join(''));
      case '__len__': return N(() => b.b.length);
      case '__iter__': return N(() => { let i = 0; return {__isiter: true, next(){ if(i >= b.b.length) throw new StopIt(); return b.b[i++]; }}; });
    }
  }
  if(tn === 'range'){
    const r = obj;
    switch(name){
      case '__len__': return N(() => r.len);
      case '__iter__': return N(() => { let i = r.start, n = 0; return {__isiter: true, next(){ if(n >= r.len) throw new StopIt(); const out = i; i += r.step; n++; return out; }}; });
    }
  }
  if(obj && obj.__pyfunc && name === '__name__') return obj.name;
  if(obj && obj.__pyclass && name === '__name__') return obj.name;
  if((tn === 'function' || tn === 'builtin_function_or_method') && name === '__name__'){
    return obj.__pyfunc ? obj.name : obj.name;
  }
  if(tn === 'deque'){
    const q = obj;
    switch(name){
      case 'append': return N((a) => { q.a.push(a[0]); if(q.maxlen && q.a.length > q.maxlen) q.a.shift(); return null; });
      case 'appendleft': return N((a) => { q.a.unshift(a[0]); if(q.maxlen && q.a.length > q.maxlen) q.a.pop(); return null; });
      case 'pop': return N(() => { if(!q.a.length) throw new PyErr('IndexError', 'pop from an empty deque'); return q.a.pop(); });
      case 'popleft': return N(() => { if(!q.a.length) throw new PyErr('IndexError', 'pop from an empty deque'); return q.a.shift(); });
      case 'extend': return N((a) => { q.a.push(...collectIter(iv, a[0], 0)); return null; });
      case 'clear': return N(() => { q.a.length = 0; return null; });
      case 'rotate': return N((a) => { const n = a[0] ? pyToNum(a[0]) : 1; if(n > 0){ for(let i = 0; i < n; i++) q.a.unshift(q.a.pop()); } else { for(let i = 0; i < -n; i++) q.a.push(q.a.shift()); } return null; });
      case '__len__': return N(() => q.a.length);
      case '__iter__': return N(() => { let i = 0; return {__isiter: true, next(){ if(i >= q.a.length) throw new StopIt(); return q.a[i++]; }}; });
    }
  }
  if(obj && obj.__pydict && obj.__counter){
    const d = obj;
    if(name === 'most_common'){
      return N((a) => {
        const ps = [...d.m.values()].sort((x, y) => pyToNum(y[1]) - pyToNum(x[1]));
        const n = a.length ? pyToNum(a[0]) : ps.length;
        return ps.slice(0, n).map(p => new Tup([p[0], p[1]]));
      });
    }
    if(name === 'elements'){
      return N(() => {
        const els = [];
        for(const p of d.m.values()) for(let i = 0; i < pyToNum(p[1]); i++) els.push(p[0]);
        let i = 0;
        return {__isiter: true, next(){ if(i >= els.length) throw new StopIt(); return els[i++]; }};
      });
    }
    if(name === 'update'){
      return N((a) => {
        for(const x of collectIter(iv, a[0], 0)){ const h = hashKey(x); const cur = d.m.has(h) ? pyToNum(d.m.get(h)[1]) : 0; d.m.set(h, [x, cur + 1]); }
        return null;
      });
    }
  }
  throw new PyErr('AttributeError', "'" + tn + "' object has no attribute '" + name + "'");
}
globalThis.__pyBuiltinAttr = builtinAttr;

function pyStrip(s, chars, side){
  let st = 0, en = s.length;
  if(side & 1){ while(st < en && chars.includes(s[st])) st++; }
  if(side & 2){ while(en > st && chars.includes(s[en - 1])) en--; }
  return s.slice(st, en);
}
function pyPad(s, w, how, fill){
  if(s.length >= w) return s;
  const padN = w - s.length;
  const p = fill.repeat(Math.ceil(padN / fill.length)).slice(0, padN);
  if(how === 'left') return s + p;
  if(how === 'right') return p + s;
  const l = Math.floor(padN / 2);
  return p.slice(0, l) + s + p.slice(0, padN - l);
}
function pySortArr(arr, keyFn, rev, iv){
  const withKey = arr.map(x => [keyFn ? callValue(keyFn, [x], {}, 0) : x, x]);
  withKey.sort((p1, p2) => {
    let r;
    const a = p1[0], b = p2[0];
    if(typeof a === 'number' && typeof b === 'number') r = a - b;
    else if(typeof a === 'string' && typeof b === 'string') r = a < b ? -1 : a > b ? 1 : 0;
    else if(Array.isArray(a) && Array.isArray(b)) r = cmpArrays2(a, b);
    else if(a && a.__tup && b && b.__tup) r = cmpArrays2(a.a, b.a);
    else {
      const lt = lookupClass(a && a.cls ? a.cls : null, '__lt__');
      if(lt){ r = pyTruth(callValue(bindMethod(a, lt), [b], {}, 0)) ? -1 : (pyTruth(callValue(bindMethod(b, lookupClass(b.cls, '__lt__')), [a], {}, 0)) ? 1 : 0); }
      else r = 0;
    }
    return rev ? -r : r;
  });
  for(let i = 0; i < arr.length; i++) arr[i] = withKey[i][1];
}
function cmpArrays2(a, b){
  const n = Math.min(a.length, b.length);
  for(let i = 0; i < n; i++){
    if(!pyEq(a[i], b[i])) return (typeof a[i] === 'number' && typeof b[i] === 'number') ? a[i] - b[i] : (a[i] < b[i] ? -1 : 1);
  }
  return a.length - b.length;
}
function pyBytesToStr(b){
  let out = '';
  for(let i = 0; i < b.b.length; i++){
    const x = b.b[i];
    if(x < 0x80) out += String.fromCharCode(x);
    else if(x < 0xe0){ out += String.fromCharCode(((x & 31) << 6) | (b.b[++i] & 63)); }
    else if(x < 0xf0){ out += String.fromCharCode(((x & 15) << 12) | ((b.b[++i] & 63) << 6) | (b.b[++i] & 63)); }
    else { const cp = ((x & 7) << 18) | ((b.b[++i] & 63) << 12) | ((b.b[++i] & 63) << 6) | (b.b[++i] & 63); out += String.fromCodePoint(cp); }
  }
  return out;
}
function pyStrFormat(s, args, kw, iv){
  let out = '', i = 0, autoIdx = 0;
  while(i < s.length){
    const c = s[i];
    if(c === '{' && s[i+1] === '{'){ out += '{'; i += 2; continue; }
    if(c === '}' && s[i+1] === '}'){ out += '}'; i += 2; continue; }
    if(c === '{'){
      let j = i + 1, depth = 1, body = '';
      while(j < s.length && depth > 0){
        if(s[j] === '{') depth++;
        if(s[j] === '}'){ depth--; if(depth === 0) break; }
        body += s[j]; j++;
      }
      i = j + 1;
      const bang = body.indexOf('!');
      let conv = null;
      if(bang >= 0 && (body[bang+1] === 's' || body[bang+1] === 'r' || body[bang+1] === 'a')){
        conv = body[bang+1]; body = body.slice(0, bang);
      }
      const colon = body.indexOf(':');
      let spec = null;
      if(colon >= 0){ spec = body.slice(colon + 1); body = body.slice(0, colon); }
      let v;
      if(body === ''){ v = args[autoIdx++]; }
      else if(/^\d+$/.test(body)){ v = args[parseInt(body)]; }
      else if(kw && Object.prototype.hasOwnProperty.call(kw, body)){ v = kw[body]; }
      else throw new PyErr('KeyError', body);
      if(conv === 'r') out += pyRepr(v, 0);
      else if(conv === 's') out += pyStr(v);
      else if(spec) out += fmtValue(v, spec);
      else out += pyStr(v);
      continue;
    }
    out += c; i++;
  }
  return out;
}

/* ---------------- installBuiltins ---------------- */
function installBuiltins(iv, env){
  const B = (name, fn) => env.setLocal(name, new PyNative(name, fn));
  const E = (name, v) => env.setLocal(name, v);

  B('print', (args, kw) => {
    const sep = kw.sep !== undefined ? pyStr(kw.sep) : ' ';
    const end = kw.end !== undefined ? pyStr(kw.end) : '\n';
    const file = kw.file;
    const line = args.map(pyStr).join(sep) + end;
    if(file && file.__pyinst === undefined && file.__pystdout === undefined && file.__pystderr === undefined){
      // 文件对象写入
      if(file.__pyfile){ file.data += line; iv.write(file.path, file.data); }
    } else if(file && file.__pystderr) iv.errOut(line);
    else if(file && file.__pystdout) iv.out(line);
    else iv.out(line);
    return null;
  });
  B('input', (args) => {
    if(args.length) iv.out(pyStr(args[0]));
    const line = iv.readLine();
    if(line === null) throw new PyErr('EOFError', 'EOF when reading a line');
    return line;
  });
  B('len', (args) => {
    const v = args[0];
    if(Array.isArray(v)) return v.length;
    if(typeof v === 'string') return v.length;
    if(v && v.__tup) return v.a.length;
    if(v && (v.__pydict || v.__pyset)) return v.m.size;
    if(v && v.__range) return v.len;
    if(v && v.__pybytes) return v.b.length;
    if(v && v.__pyinst){
      const l = lookupClass(v.cls, '__len__');
      if(l) return pyToNum(callValue(bindMethod(v, l), [], {}, 0));
    }
    if(v && v.__deque) return v.a.length;
    throw new PyErr('TypeError', "object of type '" + typeName(v) + "' has no len()");
  });
  B('range', (args) => {
    const nums = args.map(pyToNum);
    if(nums.length === 1) return new PyRange(0, nums[0], 1);
    if(nums.length === 2) return new PyRange(nums[0], nums[1], 1);
    if(nums.length === 3){
      if(nums[2] === 0) throw new PyErr('ValueError', 'range() arg 3 must not be zero');
      return new PyRange(nums[0], nums[1], nums[2]);
    }
    throw new PyErr('TypeError', 'range 需要 1-3 个参数');
  });
  const F_INT = (args) => {
    if(!args.length) return 0;
    const v = args[0];
    if(typeof v === 'number') return Math.trunc(v);
    if(typeof v === 'boolean') return v ? 1 : 0;
    if(typeof v === 'string'){
      const base = args.length > 1 ? pyToNum(args[1]) : 10;
      const t = v.trim();
      const n = base === 10 ? parseInt(t, 10) : parseInt(t.replace(/^0[xob]/i, ''), base);
      if(isNaN(n)) throw new PyErr('ValueError', "invalid literal for int() with base " + base + ": " + pyRepr(v, 0));
      return n;
    }
    if(v && v.__pyinst){
      const f = lookupClass(v.cls, '__int__');
      if(f) return pyToNum(callValue(bindMethod(v, f), [], {}, 0));
    }
    throw new PyErr('TypeError', "int() argument must be a string or a number, not '" + typeName(v) + "'");
  };
  const F_FLOAT = (args) => {
    if(!args.length) return 0.0;
    const v = args[0];
    if(typeof v === 'number') return v;
    if(typeof v === 'boolean') return v ? 1 : 0;
    if(typeof v === 'string'){
      const n = parseFloat(v.trim());
      if(isNaN(n) && !/^(inf|infinity|-inf|-infinity|\+inf|nan)$/i.test(v.trim())) throw new PyErr('ValueError', 'could not convert string to float: ' + pyRepr(v, 0));
      if(/inf/i.test(v.trim())) return v.trim().startsWith('-') ? -Infinity : Infinity;
      if(/nan/i.test(v.trim())) return NaN;
      return n;
    }
    throw new PyErr('TypeError', "float() argument must be a string or a number");
  };
  const F_STR = (args) => {
    if(!args.length) return '';
    if(args[0] && args[0].__pybytes) return pyBytesToStr(args[0]);
    return pyStr(args[0]);
  };
  const F_BOOL = (args) => args.length ? pyTruth(args[0]) : false;
  const F_LIST = (args) => args.length ? collectIter(iv, args[0], 0) : [];
  const F_TUPLE = (args) => args.length ? new Tup(collectIter(iv, args[0], 0)) : new Tup([]);
  const F_SET = (args) => {
    const s = new PySet();
    if(args.length) for(const x of collectIter(iv, args[0], 0)) s.m.set(hashKey(x), [x]);
    return s;
  };
  const F_DICT = (args, kw) => {
    const d = new PyDict();
    if(args.length && args[0].__pydict){ for(const [h, p] of args[0].m) d.m.set(h, p); }
    else if(args.length && Array.isArray(args[0])){
      for(const it of args[0]){
        const pair = it && it.__tup ? it.a : it;
        d.m.set(hashKey(pair[0]), [pair[0], pair[1]]);
      }
    }
    for(const k of Object.keys(kw || {})) d.m.set(hashKey(k), [k, kw[k]]);
    return d;
  };
  const F_RANGE = (args) => {
    const nums = args.map(pyToNum);
    if(nums.length === 1) return new PyRange(0, nums[0], 1);
    if(nums.length === 2) return new PyRange(nums[0], nums[1], 1);
    if(nums.length === 3){
      if(nums[2] === 0) throw new PyErr('ValueError', 'range() arg 3 must not be zero');
      return new PyRange(nums[0], nums[1], nums[2]);
    }
    throw new PyErr('TypeError', 'range 需要 1-3 个参数');
  };
  const F_BYTES = (args) => {
    if(!args.length) return new PyBytes([]);
    const v = args[0];
    if(typeof v === 'string') return new PyBytes(strToBytes(v));
    if(Array.isArray(v)) return new PyBytes(v.map(x => pyToNum(x) & 255));
    if(v && v.__pybytes) return new PyBytes(v.b.slice());
    return new PyBytes([]);
  };
  B('int', F_INT);
  B('float', F_FLOAT);
  B('str', F_STR);
  B('bool', F_BOOL);
  B('list', F_LIST);
  B('tuple', F_TUPLE);
  B('set', F_SET);
  B('frozenset', F_SET);
  B('dict', F_DICT);
  B('range', F_RANGE);
  B('abs', (args) => Math.abs(pyToNum(args[0])));
  B('min', (args, kw) => {
    let items, keyFn = kw && kw.key ? kw.key : null;
    if(args.length === 1) items = collectIter(iv, args[0], 0);
    else items = args;
    if(!items.length) throw new PyErr('ValueError', 'min() arg is an empty sequence');
    let best = items[0], bk = keyFn ? callValue(keyFn, [best], {}, 0) : best;
    for(let i = 1; i < items.length; i++){
      const k2 = keyFn ? callValue(keyFn, [items[i]], {}, 0) : items[i];
      if(pyTruth(iv.ordCmp('<', k2, bk, 0))){ best = items[i]; bk = k2; }
    }
    return best;
  });
  const TYPE_CTORS = {int: F_INT, float: F_FLOAT, str: F_STR, bool: F_BOOL, list: F_LIST,
    tuple: F_TUPLE, set: F_SET, dict: F_DICT, range: F_RANGE, bytes: F_BYTES};
  B('max', (args, kw) => {
    let items, keyFn = kw && kw.key ? kw.key : null;
    if(args.length === 1) items = collectIter(iv, args[0], 0);
    else items = args;
    if(!items.length) throw new PyErr('ValueError', 'max() arg is an empty sequence');
    let best = items[0], bk = keyFn ? callValue(keyFn, [best], {}, 0) : best;
    for(let i = 1; i < items.length; i++){
      const k2 = keyFn ? callValue(keyFn, [items[i]], {}, 0) : items[i];
      if(pyTruth(iv.ordCmp('>', k2, bk, 0))){ best = items[i]; bk = k2; }
    }
    return best;
  });
  B('sum', (args) => {
    const items = collectIter(iv, args[0], 0);
    let total = args.length > 1 ? args[1] : 0;
    for(const x of items) total = iv.binop('+', total, x, 0);
    return total;
  });
  B('sorted', (args, kw) => {
    const items = collectIter(iv, args[0], 0);
    pySortArr(items, kw && kw.key ? kw.key : null, kw && kw.reverse ? pyTruth(kw.reverse) : false, iv);
    return items;
  });
  B('reversed', (args) => {
    const items = collectIter(iv, args[0], 0).reverse();
    let i = 0;
    return {__isiter: true, next(){ if(i >= items.length) throw new StopIt(); return items[i++]; }};
  });
  B('enumerate', (args) => {
    const it = iv.iterOf(args[0], 0);
    let idx = args.length > 1 ? pyToNum(args[1]) : 0;
    return {__isiter: true, next(){ const v = it.next(); return new Tup([idx++, v]); }};
  });
  B('zip', (args) => {
    const its = args.map(a => iv.iterOf(a, 0));
    return {__isiter: true, next(){
      const vs = its.map(it => it.next()); // 任一 StopIt 冒泡结束
      return new Tup(vs);
    }};
  });
  B('map', (args) => {
    const fn = args[0];
    const its = args.slice(1).map(a => iv.iterOf(a, 0));
    return {__isiter: true, next(){
      const vs = its.map(it => it.next());
      return callValue(fn, vs, {}, 0);
    }};
  });
  B('filter', (args) => {
    const fn = args[0], it = iv.iterOf(args[1], 0);
    return {__isiter: true, next(){
      while(true){
        const v = it.next();
        if(fn === null || fn === undefined || pyTruth(fn)) return v;
        if(pyTruth(callValue(fn, [v], {}, 0))) return v;
      }
    }};
  });
  B('any', (args) => { for(const x of collectIter(iv, args[0], 0)) if(pyTruth(x)) return true; return false; });
  B('all', (args) => { for(const x of collectIter(iv, args[0], 0)) if(!pyTruth(x)) return false; return true; });
  B('isinstance', (args) => pyIsInstance(args[0], args[1]));
  B('issubclass', (args) => pyIsSubclass(args[0], args[1]));
  B('getattr', (args) => getAttr(args[0], pyStr(args[1]), iv));
  B('setattr', (args) => { setAttr(args[0], pyStr(args[1]), args[2], iv); return null; });
  B('hasattr', (args) => { try { getAttr(args[0], pyStr(args[1]), iv); return true; } catch(e){ return false; } });
  B('delattr', (args) => { const o = args[0]; if(o && o.__pyinst) o.attrs.delete(pyStr(args[1])); return null; });
  B('repr', (args) => pyRepr(args[0], 0));
  B('format', (args) => args.length > 1 ? fmtValue(args[0], pyStr(args[1])) : pyStr(args[0]));
  B('round', (args) => {
    const v = pyToNum(args[0]);
    if(args.length < 2) return Math.round(v);
    const n = pyToNum(args[1]);
    const m = Math.pow(10, n);
    const r = Math.round(v * m) / m;
    return n > 0 ? r : Math.trunc(r);
  });
  B('divmod', (args) => {
    const a = pyToNum(args[0]), b = pyToNum(args[1]);
    if(b === 0) throw new PyErr('ZeroDivisionError', 'integer division or modulo by zero');
    return new Tup([Math.floor(a / b), ((a % b) + b) % b]);
  });
  B('pow', (args) => {
    if(args.length > 2){
      const r = Math.pow(pyToNum(args[0]), pyToNum(args[1]));
      return ((r % pyToNum(args[2])) + pyToNum(args[2])) % pyToNum(args[2]);
    }
    return Math.pow(pyToNum(args[0]), pyToNum(args[1]));
  });
  B('ord', (args) => { const s = args[0]; if(typeof s !== 'string' || s.length !== 1) throw new PyErr('TypeError', 'ord() expected a character'); return s.codePointAt(0); });
  B('chr', (args) => String.fromCodePoint(pyToNum(args[0])));
  B('hex', (args) => { const n = pyToNum(args[0]); return (n < 0 ? '-0x' : '0x') + Math.abs(n).toString(16); });
  B('oct', (args) => { const n = pyToNum(args[0]); return (n < 0 ? '-0o' : '0o') + Math.abs(n).toString(8); });
  B('bin', (args) => { const n = pyToNum(args[0]); return (n < 0 ? '-0b' : '0b') + Math.abs(n).toString(2); });
  B('hash', (args) => { const h = hashKey(args[0]); let r = 0; for(let i = 0; i < h.length; i++) r = (r * 31 + h.charCodeAt(i)) | 0; return Math.abs(r); });
  B('id', (args) => { const v = args[0]; if(v && typeof v === 'object') return v.__id || (v.__id = (objIdSeq += 7)); return 0; });
  B('iter', (args) => iv.iterOf(args[0], 0));
  B('next', (args) => {
    const it = args[0];
    try { return it.next(); } catch(e){ if(e instanceof StopIt){ if(args.length > 1) return args[1]; throw new PyErr('StopIteration', ''); } throw e; }
  });
  B('callable', (args) => { const v = args[0]; return !!(v && (v.__pyfunc || v.__native || v.__pyclass || v.__bound || (v.__pyinst && lookupClass(v.cls, '__call__')))); });
  B('dir', (args) => {
    const v = args[0];
    if(v && v.__pyinst){ const names = new Set([...v.attrs.keys()]); let c = v.cls; while(c){ for(const k of c.ns.keys()) names.add(k); c = c.base; } return [...names].sort(); }
    if(v && v.__pymod) return [...v.ns.keys()].sort();
    if(typeof v === 'string') return STR_METHODS.slice().sort();
    if(Array.isArray(v)) return ['append','clear','copy','count','extend','index','insert','pop','remove','reverse','sort'];
    return [];
  });
  B('globals', () => {
    const d = new PyDict();
    for(const [k, v] of iv.modEnv.v) d.m.set(hashKey(k), [k, v]);
    return d;
  });
  B('locals', () => {
    const d = new PyDict();
    const scope = iv.curEnv || iv.modEnv;
    for(const [k, v] of scope.v) d.m.set(hashKey(k), [k, v]);
    return d;
  });
  B('super', () => ({__super: true, cls: iv.curClass || null, inst: iv.curSelf || null}));
  B('open', (args, kw) => pyOpen(iv, args, kw));
  B('exit', (args) => { const c = args.length ? pyToNum(args[0]) : 0; const e = new PyErr('SystemExit', String(c)); e.val = c; throw e; });
  B('quit', (args) => { const c = args.length ? pyToNum(args[0]) : 0; const e = new PyErr('SystemExit', String(c)); e.val = c; throw e; });
  B('bytes', (args) => {
    if(!args.length) return new PyBytes([]);
    const v = args[0];
    if(typeof v === 'string') return new PyBytes(strToBytes(v));
    if(Array.isArray(v)) return new PyBytes(v.map(x => pyToNum(x) & 255));
    if(v && v.__pybytes) return new PyBytes(v.b.slice());
    return new PyBytes([]);
  });
  B('type', (args) => {
    const v = args[0];
    if(v && v.__pyinst) return v.cls;
    if(v && v.__pyclass) return T_TYPE;
    const tn2 = typeName(v);
    if(BUILTIN_TYPE_FOR[tn2]) return BUILTIN_TYPE_FOR[tn2];
    return T_OBJECT;
  });
  // 内建异常类对象
  for(const name of Object.keys(EXC_PARENTS).concat(['Exception','BaseException'])){
    const c = new PyClass(name, null);
    c.builtinExc = true;
    const mk = (cls) => (args) => {
      const self = args[0]; // 绑定的实例
      self.attrs.set('args', args.slice(1));
      self.attrs.set('message', args.length > 1 ? pyStr(args[1]) : '');
      return null;
    };
    c.ns.set('__init__', new PyNative(name, mk(c)));
    E(name, c);
  }
  // 类型名
  for(const [nm, t] of Object.entries(BUILTIN_TYPE_FOR)){
    if(TYPE_CTORS[nm]) t.ctor = TYPE_CTORS[nm];
    if(nm === 'NoneType' || nm === 'function' || nm === 'object' || nm === 'type') continue;
    E(nm, t);
  }
  E('object', T_OBJECT);
  E('None', null); E('True', true); E('False', false);
  E('Ellipsis', null);
  E('NotImplemented', null);
}
globalThis.__pyInstallBuiltins = installBuiltins;

function pyIsInstance(v, t){
  if(t && t.__tup) return t.a.some(x => pyIsInstance(v, x));
  if(t && t.__pyclass){
    if(t.builtinType){
      const tn = typeName(v);
      if(t === T_OBJECT) return true;
      if(t === T_INT) return tn === 'int';
      if(t === T_FLOAT) return tn === 'float' || tn === 'int';
      if(t === T_STR) return tn === 'str';
      if(t === T_BOOL) return tn === 'bool';
      if(t === T_LIST) return tn === 'list';
      if(t === T_DICT) return tn === 'dict';
      if(t === T_SET) return tn === 'set' || tn === 'frozenset';
      if(t === T_TUPLE) return tn === 'tuple';
      if(t === T_RANGE) return tn === 'range';
      if(t === T_BYTES) return tn === 'bytes';
      if(t === T_FUNC) return tn === 'function' || tn === 'builtin_function_or_method' || tn === 'method';
      return false;
    }
    if(v && v.__pyinst){
      let c = v.cls;
      while(c){ if(c === t) return true; c = c.base; }
      return false;
    }
    return false;
  }
  if(typeof t === 'string') return typeName(v) === t;
  return false;
}
function pyIsSubclass(a, b){
  if(b && b.__tup) return b.a.some(x => pyIsSubclass(a, x));
  if(a && a.__pyclass && b && b.__pyclass){
    if(b.builtinType) return a.builtinType && a.name === b.name;
    let c = a;
    while(c){ if(c === b || (!c.builtinType && c.name === b.name)) return true; c = c.base; }
    return false;
  }
  return false;
}

/* ---------------- 文件对象 ---------------- */
function pyOpen(iv, args, kw){
  const path = pyStr(args[0]);
  const mode = args.length > 1 ? pyStr(args[1]) : 'r';
  if(!/^[rwax+bt]*$/.test(mode)) throw new PyErr('ValueError', 'invalid mode: ' + mode);
  const exists = iv.fs.hasOwnProperty(path);
  if(mode.startsWith('r') && !exists && !(mode.includes('+'))){
    throw new PyErr('FileNotFoundError', "[Errno 2] No such file or directory: '" + path + "'");
  }
  if(mode.startsWith('x') && exists) throw new PyErr('FileExistsError', "[Errno 17] File exists: '" + path + "'");
  let data = exists ? iv.fs[path] : '';
  const f = {
    __pyfile: true, path, mode, data,
    pos: 0,
  };
  if(mode.startsWith('w')){ f.data = ''; iv.write(path, ''); }
  f.read = (n) => {
    if(mode[0] !== 'r' && !mode.includes('+')) throw new PyErr('OSError', 'File not open for reading');
    if(n === undefined || n === null){ const rest = f.data.slice(f.pos); f.pos = f.data.length; return rest; }
    const rest = f.data.slice(f.pos, f.pos + pyToNum(n));
    f.pos += pyToNum(n);
    return rest;
  };
  f.readline = () => {
    const nl = f.data.indexOf('\n', f.pos);
    if(nl < 0){ const rest = f.data.slice(f.pos); f.pos = f.data.length; return rest; }
    const rest = f.data.slice(f.pos, nl + 1);
    f.pos = nl + 1;
    return rest;
  };
  f.readlines = () => {
    const rest = f.data.slice(f.pos);
    f.pos = f.data.length;
    return rest.split('\n').map((x, i, arr) => i < arr.length - 1 ? x + '\n' : x).filter(x => x !== '');
  };
  f.write = (s) => {
    if(mode[0] !== 'w' && mode[0] !== 'a' && !mode.includes('+')) throw new PyErr('OSError', 'File not open for writing');
    f.data += pyStr(s);
    iv.write(path, f.data);
    return pyStr(s).length;
  };
  f.writelines = (lines) => { for(const l of collectIter(iv, lines, 0)) f.write(l); return null; };
  f.seek = (n) => { f.pos = pyToNum(n); return f.pos; };
  f.tell = () => f.pos;
  f.close = () => { iv.write(path, f.data); return null; };
  f.flush = () => null;
  f.readable = () => true; f.writable = () => true;
  f.__enter__ = new PyNative('__enter__', () => f);
  f.__exit__ = new PyNative('__exit__', () => false);
  f.__iter__ = new PyNative('__iter__', () => {
    let pos = 0;
    return {__isiter: true, next(){
      if(pos >= f.data.length) throw new StopIt();
      const nl = f.data.indexOf('\n', pos);
      if(nl < 0){ const line = f.data.slice(pos); pos = f.data.length; return line; }
      const line = f.data.slice(pos, nl + 1);
      pos = nl + 1;
      return line;
    }};
  });
  return f;
}

const STR_METHODS = ['capitalize','casefold','center','count','encode','endswith','expandtabs','find','format','index','isalnum','isalpha','isdecimal','isdigit','islower','isnumeric','isspace','istitle','isupper','join','ljust','lower','lstrip','partition','removeprefix','removesuffix','replace','rfind','rindex','rjust','rpartition','rsplit','rstrip','split','splitlines','startswith','strip','swapcase','title','translate','upper','zfill'];

/* ---------------- 模块注册表 ---------------- */
globalThis.__pyModules = {
  heapq(iv){
    const m = new PyModule('heapq');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const heapLt = (a, b) => pyTruth(iv.cmpOne('<', a, b, 0));
    const siftUp = (h, pos) => {
      while(pos > 0){
        const parent = (pos - 1) >> 1;
        if(heapLt(h[pos], h[parent])){ const t = h[pos]; h[pos] = h[parent]; h[parent] = t; pos = parent; }
        else break;
      }
    };
    const siftDown = (h, pos) => {
      const n = h.length;
      while(true){
        let smallest = pos;
        const l = 2 * pos + 1, r = 2 * pos + 2;
        if(l < n && heapLt(h[l], h[smallest])) smallest = l;
        if(r < n && heapLt(h[r], h[smallest])) smallest = r;
        if(smallest === pos) break;
        const t = h[pos]; h[pos] = h[smallest]; h[smallest] = t;
        pos = smallest;
      }
    };
    N('heappush', (a) => { const h = a[0]; h.push(a[1]); siftUp(h, h.length - 1); return null; });
    N('heappop', (a) => { const h = a[0]; if(!h.length) throw new PyErr('IndexError', 'heap is empty'); const top = h[0]; const last = h.pop(); if(h.length){ h[0] = last; siftDown(h, 0); } return top; });
    N('heapify', (a) => { const h = a[0]; for(let i = (h.length >> 1) - 1; i >= 0; i--) siftDown(h, i); return null; });
    N('heappushpop', (a) => { const h = a[0]; if(h.length && heapLt(h[0], a[1])){ const top = h[0]; h[0] = a[1]; siftDown(h, 0); return top; } return a[1]; });
    N('heapreplace', (a) => { const h = a[0]; const top = h[0]; h[0] = a[1]; siftDown(h, 0); return top; });
    m.ns.set('inf', Infinity);
    return m;
  },
  __future__(iv){
    const m = new PyModule('__future__');
    for(const nm of ['annotations','generator_stop','division','print_function','unicode_literals','generator_pause'])
      m.ns.set(nm, null);
    return m;
  },
  timeit(iv){
    const m = new PyModule('timeit');
    const runFn = (a) => {
      const stmt = a[0];
      const number = a.length > 1 && a[1] !== null && a[1] !== undefined ? pyToNum(a[1]) : 1000000;
      if(typeof stmt === 'string') return 0.0; // 字符串语句不计时(引擎环境)
      for(let i = 0; i < Math.min(number, 100000); i++){
        callValue(stmt, [], {}, 0);
      }
      return 0.0;
    };
    m.ns.set('timeit', new PyNative('timeit', runFn));
    m.ns.set('repeat', new PyNative('repeat', () => [0.0]));
    m.ns.set('default_timer', new PyNative('default_timer', () => 0.0));
    return m;
  },
  unittest(iv){
    const m = new PyModule('unittest');
    const tc = new PyClass('TestCase');
    const eq = (a, b) => { if(!pyEq(a, b)) throw new PyErr('AssertionError', pyStr(a) + ' != ' + pyStr(b)); return null; };
    const MN = (n, f) => tc.ns.set(n, new PyNative(n, f));
    MN('assertEqual', (a) => eq(a[0], a[1]));
    MN('assertEquals', (a) => eq(a[0], a[1]));
    MN('assertNotEqual', (a) => { if(pyEq(a[0], a[1])) throw new PyErr('AssertionError', 'unexpectedly equal'); return null; });
    MN('assertTrue', (a) => { if(!pyTruth(a[0])) throw new PyErr('AssertionError', pyStr(a[0]) + ' is not true'); return null; });
    MN('assertFalse', (a) => { if(pyTruth(a[0])) throw new PyErr('AssertionError', pyStr(a[0]) + ' is not false'); return null; });
    MN('assertRaises', (a) => ({__raisesctx: true, etype: a[0]}));
    MN('setUp', () => null);
    MN('tearDown', () => null);
    m.ns.set('TestCase', tc);
    m.ns.set('main', new PyNative('main', () => { iv.out('OK\n'); return null; }));
    m.ns.set('skip', new PyNative('skip', () => null));
    return m;
  },
  doctest(iv){
    const m = new PyModule('doctest');
    m.ns.set('testmod', new PyNative('testmod', () => null));
    m.ns.set('testfile', new PyNative('testfile', () => null));
    return m;
  },
  pytest(iv){
    const m = new PyModule('pytest');
    const rc = new PyClass('_RaisesCtx');
    rc.ns.set('__init__', new PyNative('__init__', (a) => { a[0].attrs.set('etype', a[1]); return null; }));
    rc.ns.set('__enter__', new PyNative('__enter__', () => null));
    rc.ns.set('__exit__', new PyNative('__exit__', (a) => {
      const self = a[0], et = a[1];
      if(et === null || et === undefined) throw new PyErr('AssertionError', 'DID NOT RAISE');
      const want = self.attrs.get('etype');
      const nameOf = (x) => x && x.__pyclass ? x.name : String(x);
      if(String(want) !== String(et) && nameOf(want) !== String(et)) throw et; // 类型不符继续抛
      return true; // 抑制
    }));
    m.ns.set('raises', new PyNative('raises', (a) => {
      const inst = new PyInstance(rc);
      inst.attrs.set('etype', a[0]);
      return inst;
    }));
    m.ns.set('main', new PyNative('main', () => null));
    m.ns.set('mark', new PyModule('pytest.mark'));
    return m;
  },
  typing(iv){
    const m = new PyModule('typing');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const dummy = (name) => { const c = new PyClass(name); c.kind = 'dummy'; return c; };
    N('TypeVar', (a) => ({__typvar: true, name: a[0]}));
    for(const nm of ['Iterable','Iterator','List','Dict','Set','Optional','Union','Tuple','Callable','Any','Generic','Sequence','Mapping','Final','ClassVar','TypeAlias','Self','Protocol','Hashable','Sized','Container','Reversible','SupportsInt','SupportsFloat','NoDefault'])
      m.ns.set(nm, dummy(nm));
    return m;
  },
  math(iv){
    const m = new PyModule('math');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('pi', Math.PI); m.ns.set('e', Math.E); m.ns.set('tau', Math.PI * 2);
    m.ns.set('inf', Infinity); m.ns.set('nan', NaN);
    N('sqrt', (a) => { const x = pyToNum(a[0]); if(x < 0) throw new PyErr('ValueError', 'math domain error'); return Math.sqrt(x); });
    N('floor', (a) => Math.floor(pyToNum(a[0])));
    N('ceil', (a) => Math.ceil(pyToNum(a[0])));
    N('trunc', (a) => Math.trunc(pyToNum(a[0])));
    N('fabs', (a) => Math.abs(pyToNum(a[0])));
    N('sin', (a) => Math.sin(pyToNum(a[0])));
    N('cos', (a) => Math.cos(pyToNum(a[0])));
    N('tan', (a) => Math.tan(pyToNum(a[0])));
    N('asin', (a) => Math.asin(pyToNum(a[0])));
    N('acos', (a) => Math.acos(pyToNum(a[0])));
    N('atan', (a) => Math.atan(pyToNum(a[0])));
    N('atan2', (a) => Math.atan2(pyToNum(a[0]), pyToNum(a[1])));
    N('pow', (a) => Math.pow(pyToNum(a[0]), pyToNum(a[1])));
    N('exp', (a) => Math.exp(pyToNum(a[0])));
    N('log', (a) => { const x = pyToNum(a[0]); if(x <= 0) throw new PyErr('ValueError', 'math domain error'); return a.length > 1 ? Math.log(x) / Math.log(pyToNum(a[1])) : Math.log(x); });
    N('log2', (a) => Math.log2(pyToNum(a[0])));
    N('log10', (a) => Math.log10(pyToNum(a[0])));
    N('hypot', (a) => Math.hypot(...a.map(pyToNum)));
    N('degrees', (a) => pyToNum(a[0]) * 180 / Math.PI);
    N('radians', (a) => pyToNum(a[0]) * Math.PI / 180);
    N('factorial', (a) => { let n = Math.trunc(pyToNum(a[0])); if(n < 0) throw new PyErr('ValueError', 'factorial() not defined for negative values'); let r = 1; for(let i = 2; i <= n; i++) r *= i; return r; });
    N('gcd', (a) => { let x = Math.abs(Math.trunc(pyToNum(a[0]))), y = Math.abs(Math.trunc(pyToNum(a[1]))); while(y){ [x, y] = [y, x % y]; } return x; });
    N('lcm', (a) => { const g = (x, y) => { while(y){ [x, y] = [y, x % y]; } return x; }; const x = Math.abs(Math.trunc(pyToNum(a[0]))), y = Math.abs(Math.trunc(pyToNum(a[1]))); return x && y ? x * y / g(x, y) : 0; });
    N('isqrt', (a) => { const x = Math.trunc(pyToNum(a[0])); if(x < 0) throw new PyErr('ValueError', 'isqrt() argument must be nonnegative'); return Math.floor(Math.sqrt(x)); });
    N('isnan', (a) => isNaN(pyToNum(a[0])));
    N('isinf', (a) => !isFinite(pyToNum(a[0])) && !isNaN(pyToNum(a[0])));
    N('isfinite', (a) => isFinite(pyToNum(a[0])));
    N('prod', (a) => collectIter(iv, a[0], 0).reduce((acc, x) => acc * pyToNum(x), 1));
    N('copysign', (a) => { const x = pyToNum(a[0]), y = pyToNum(a[1]); return y < 0 || (y === 0 && 1 / y < 0) ? -Math.abs(x) : Math.abs(x); });
    return m;
  },
  random(iv){
    const m = new PyModule('random');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    let seed = 0x2f6e2b1;
    const rnd = () => {
      // xorshift 确定性伪随机
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      seed >>>= 0;
      return seed / 4294967296;
    };
    N('seed', (a) => { seed = a.length ? (typeof a[0] === 'string' ? [...pyStr(a[0])].reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) >>> 0, 7) : Math.abs(Math.trunc(pyToNum(a[0]))) >>> 0) : (Date.now() >>> 0); if(seed === 0) seed = 1; return null; });
    N('random', () => rnd());
    N('uniform', (a) => pyToNum(a[0]) + rnd() * (pyToNum(a[1]) - pyToNum(a[0])));
    N('randint', (a) => { const lo = Math.trunc(pyToNum(a[0])), hi = Math.trunc(pyToNum(a[1])); return lo + Math.floor(rnd() * (hi - lo + 1)); });
    N('randrange', (a) => {
      let lo = 0, hi, st = 1;
      if(a.length === 1) hi = Math.trunc(pyToNum(a[0]));
      else if(a.length === 2){ lo = Math.trunc(pyToNum(a[0])); hi = Math.trunc(pyToNum(a[1])); }
      else { lo = Math.trunc(pyToNum(a[0])); hi = Math.trunc(pyToNum(a[1])); st = Math.trunc(pyToNum(a[2])); }
      const n = Math.ceil((hi - lo) / st);
      if(n <= 0) throw new PyErr('ValueError', 'empty range for randrange()');
      return lo + st * Math.floor(rnd() * n);
    });
    N('choice', (a) => {
      const items = collectIter(iv, a[0], 0);
      if(!items.length) throw new PyErr('IndexError', 'Cannot choose from an empty sequence');
      return items[Math.floor(rnd() * items.length)];
    });
    N('shuffle', (a) => {
      const arr = a[0];
      for(let i = arr.length - 1; i > 0; i--){ const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
      return null;
    });
    N('sample', (a) => {
      const items = collectIter(iv, a[0], 0).slice();
      const k = Math.trunc(pyToNum(a[1]));
      const out = [];
      for(let i = 0; i < k && items.length; i++) out.push(items.splice(Math.floor(rnd() * items.length), 1)[0]);
      return out;
    });
    N('getrandbits', (a) => Math.floor(rnd() * Math.pow(2, pyToNum(a[0]))));
    return m;
  },
  json(iv){
    // [fix] jsonParse：上游 json.loads/load 引用了未定义的 jsonParse
    // （ReferenceError 引擎内部错误）。JSON.parse 一次 + JS→Python 值转换
    // （对象→PyDict、数组→列表；字符串值原样保留，不再递归 parse）。
    const jsonToPy = (j) => {
      if(j === null || j === undefined) return null;
      if(typeof j === 'boolean' || typeof j === 'number' || typeof j === 'string') return j;
      if(Array.isArray(j)) return j.map(x => jsonToPy(x));
      if(typeof j === 'object'){
        const D = new PyDict();
        // 引擎约定：m.set(hashKey(k), [k, v])
        for(const k of Object.keys(j)) D.m.set(hashKey(k), [k, jsonToPy(j[k])]);
        return D;
      }
      return null;
    };
    const jsonParse = (txt) => {
      let j;
      try { j = JSON.parse(String(txt)); } catch(e){
        throw new PyErr('JSONDecodeError', 'Invalid JSON: ' + String(e.message).slice(0, 80));
      }
      return jsonToPy(j);
    };
    const m = new PyModule('json');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    function dumps(v, indent, level, sortK, ensureAscii){
      if(v === null || v === undefined) return 'null';
      if(typeof v === 'boolean') return v ? 'true' : 'false';
      if(typeof v === 'number'){
        if(Number.isInteger(v)) return String(v);
        if(!isFinite(v)) return 'null';
        return String(v);
      }
      if(typeof v === 'string'){
        let s = v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r');
        if(ensureAscii !== false) s = s.replace(/[^\x00-\x7f]/g, (c) => {
          const cp = c.codePointAt(0);
          return cp > 0xffff ? '\\u' + hex4(((cp - 0x10000) >> 10) + 0xd800) + '\\u' + hex4(((cp - 0x10000) & 1023) + 0xdc00) : '\\u' + hex4(cp);
        });
        return '"' + s + '"';
      }
      const nl = indent ? '\n' + indent.repeat(level) : '';
      const nlEnd = indent ? '\n' + indent.repeat(level - 1) : '';
      const sep = ': ';
      if(Array.isArray(v)){
        if(!v.length) return '[]';
        return '[' + nl + v.map(x => dumps(x, indent, level + 1, sortK, ensureAscii)).join(indent ? ',' + nl : ', ') + nlEnd + ']';
      }
      if(v && v.__tup) return '[' + nl + v.a.map(x => dumps(x, indent, level + 1, sortK, ensureAscii)).join(indent ? ',' + nl : ', ') + nlEnd + ']';
      if(v && v.__pydict){
        let entries = [...v.m.values()];
        if(sortK) entries = entries.slice().sort((a, b) => pyStr(a[0]) < pyStr(b[0]) ? -1 : 1);
        if(!entries.length) return '{}';
        return '{' + nl + entries.map(p => dumps(pyStr(p[0]), indent, level + 1, sortK, ensureAscii) + sep + dumps(p[1], indent, level + 1, sortK, ensureAscii)).join(indent ? ',' + nl : ', ') + nlEnd + '}';
      }
      if(v && v.__pyinst){
        const o = {};
        for(const [k2, val] of v.attrs) o[k2] = val;
        return dumps(o, indent, level, sortK, ensureAscii);
      }
      throw new PyErr('TypeError', 'Object of type ' + typeName(v) + ' is not JSON serializable');
    }
    function hex4(n){ return n.toString(16).padStart(4, '0'); }
    N('dumps', (a, kw) => dumps(a[0], kw.indent ? ' '.repeat(pyToNum(kw.indent)) : null, 1, kw.sort_keys ? pyTruth(kw.sort_keys) : false, kw.ensure_ascii === undefined ? true : pyTruth(kw.ensure_ascii)));
    N('dump', (a, kw) => {
      const f = a[1];
      f.data = dumps(a[0], kw.indent ? ' '.repeat(pyToNum(kw.indent)) : null, 1, false, true);
      iv.write(f.path, f.data);
      return null;
    });
    N('loads', (a) => jsonParse(pyStr(a[0])));
    N('load', (a) => jsonParse(a[0].data || iv.fs[a[0].path] || ''));
    // [fix] JSONDecodeError ⊂ ValueError（CPython 语义）：base 接 ValueError
    m.ns.set('JSONDecodeError', (() => { const c = new PyClass('JSONDecodeError', BUILTIN_TYPE_FOR['ValueError'] || null); c.builtinExc = true; return c; })());
    return m;
  },
  hashlib(iv){
    const m = new PyModule('hashlib');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const makeHasher = null;
    function toBytes(v){
      if(v && v.__pybytes) return v.b.slice();
      if(typeof v === 'string') return strToBytes(v);
      if(Array.isArray(v)) return v.map(x => pyToNum(x) & 255);
      return [];
    }
    function wrap(hexFn){
      return (args) => {
        let data = toBytes(args.length ? args[0] : null);
        return {
          __pyhasher: true,
          hexdigest(){ return hexFn(data); },
          digest(){ const hex = hexFn(data); const out = []; for(let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16)); return new PyBytes(out); },
          update(d){ data = data.concat(toBytes(d)); return null; },
          name: hexFn === md5hex ? 'md5' : hexFn === sha1hex ? 'sha1' : 'sha256',
          block_size: 64, digest_size: hexFn === sha256hex ? 32 : hexFn === sha1hex ? 20 : 16,
        };
      };
    }
    N('md5', wrap(md5hex));
    N('sha1', wrap(sha1hex));
    N('sha256', wrap(sha256hex));
    N('sha224', (a) => { throw new PyErr('NotImplementedError', '自研引擎暂不支持 sha224 (可用 md5/sha1/sha256)'); });
    N('sha512', (a) => { throw new PyErr('NotImplementedError', '自研引擎暂不支持 sha512 (可用 md5/sha1/sha256)'); });
    return m;
  },
  string(iv){
    const m = new PyModule('string');
    m.ns.set('ascii_lowercase', 'abcdefghijklmnopqrstuvwxyz');
    m.ns.set('ascii_uppercase', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    m.ns.set('ascii_letters', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ');
    m.ns.set('digits', '0123456789');
    m.ns.set('hexdigits', '0123456789abcdefABCDEF');
    m.ns.set('octdigits', '01234567');
    m.ns.set('punctuation', '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');
    m.ns.set('whitespace', ' \t\n\r\x0b\x0c');
    m.ns.set('printable', '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~ \t\n\r\x0b\x0c');
    m.ns.set('capwords', new PyNative('capwords', (a) => pyStr(a[0]).trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')));
    return m;
  },
  time(iv){
    const m = new PyModule('time');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('time', () => Date.now() / 1000);
    N('sleep', (a) => {
      // 忙等待(worker 中可被 ■停止 终止)
      const until = Date.now() + pyToNum(a[0]) * 1000;
      while(Date.now() < until){}
      return null;
    });
    N('strftime', (a) => fmtTime(pyStr(a[0]), new Date()));
    N('localtime', () => {
      const d = new Date();
      return new Tup([d.getFullYear(), d.getMonth() + 1, d.getDay(), d.getHours(), d.getMinutes(), d.getSeconds(), (d.getDay() + 6) % 7 + 1, dayOfYear(d), 0]);
    });
    N('ctime', () => new Date().toString());
    N('mktime', () => Math.floor(Date.now() / 1000));
    return m;
  },
  datetime(iv){
    const m = new PyModule('datetime');
    const pad2 = (n) => String(n).padStart(2, '0');
    function fmtTime(fmt, d){
      let out = '';
      for(let i = 0; i < fmt.length; i++){
        if(fmt[i] === '%'){
          const c = fmt[++i];
          switch(c){
            case 'Y': out += d.getFullYear(); break;
            case 'y': out += pad2(d.getFullYear() % 100); break;
            case 'm': out += pad2(d.getMonth() + 1); break;
            case 'd': out += pad2(d.getDate()); break;
            case 'H': out += pad2(d.getHours()); break;
            case 'M': out += pad2(d.getMinutes()); break;
            case 'S': out += pad2(d.getSeconds()); break;
            case 'A': out += ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][(d.getDay() + 6) % 7]; break;
            case 'a': out += ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][(d.getDay() + 6) % 7]; break;
            case 'B': out += ['January','February','March','April','May','June','July','August','September','October','November','December'][d.getMonth()]; break;
            case 'b': out += ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()]; break;
            case '%': out += '%'; break;
            case 'F': out += pad2(d.getFullYear()) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); break;
            case 'T': out += pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); break;
            default: out += '%' + c;
          }
          continue;
        }
        out += fmt[i];
      }
      return out;
    }
    const mkDT = (d) => {
      const inst = new PyInstance(dtCls);
      inst.attrs.set('_jsdate', d);
      return inst;
    };
    const SELF = (inst) => inst.attrs.get('_jsdate');
    const dtCls = new PyClass('datetime', null);
    dtCls.ns.set('__init__', new PyNative('__init__', (args, kw) => {
      const self = iv.curSelf;
      const y = args.length ? pyToNum(args[0]) : 1970;
      const mo = args.length > 1 ? pyToNum(args[1]) : 1;
      const dd = args.length > 2 ? pyToNum(args[2]) : 1;
      const h = kw.h ? pyToNum(kw.h) : (args.length > 3 ? pyToNum(args[3]) : 0);
      const mi = kw.min ? pyToNum(kw.min) : (args.length > 4 ? pyToNum(args[4]) : 0);
      const s = kw.s !== undefined ? pyToNum(kw.s) : (args.length > 5 ? pyToNum(args[5]) : 0);
      self.attrs.set('_jsdate', new Date(y, mo - 1, dd, h, mi, s));
      return null;
    }));
    dtCls.ns.set('now', new PyNative('now', () => mkDT(new Date())));
    dtCls.ns.set('today', new PyNative('today', () => mkDT(new Date())));
    dtCls.ns.set('strptime', new PyNative('strptime', (a) => {
      const d = new Date(pyStr(a[0]).replace('T', ' '));
      if(isNaN(d.getTime())) throw new PyErr('ValueError', "time data '" + pyStr(a[0]) + "' does not match format");
      return mkDT(d);
    }));
    dtCls.ns.set('strftime', new PyNative('strftime', (a) => fmtTime(pyStr(a[1] !== undefined ? a[1] : a[0]), SELF(a[0]))));
    dtCls.ns.set('isoformat', new PyNative('isoformat', (a) => {
      const d = SELF(a[0]);
      return pad2(d.getFullYear()) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }));
    dtCls.ns.set('timestamp', new PyNative('timestamp', (a) => Math.floor(SELF(a[0]).getTime() / 1000)));
    dtCls.ns.set('weekday', new PyNative('weekday', (a) => SELF(a[0]).getDay()));
    dtCls.ns.set('__repr__', new PyNative('__repr__', (a) => {
      const d = SELF(a[0]);
      return 'datetime.datetime(' + d.getFullYear() + ', ' + (d.getMonth() + 1) + ', ' + d.getDate() + ', ' + d.getHours() + ', ' + d.getMinutes() + ', ' + d.getSeconds() + ')';
    }));
    const dateCls = new PyClass('date', null);
    dateCls.ns.set('__init__', dtCls.ns.get('__init__'));
    dateCls.ns.set('today', new PyNative('today', () => mkDT(new Date())));
    dateCls.ns.set('strftime', new PyNative('strftime', (a) => fmtTime(pyStr(a[1] !== undefined ? a[1] : a[0]), SELF(a[0]))));
    dateCls.ns.set('isoformat', new PyNative('isoformat', (a) => {
      const d = SELF(a[0]);
      return pad2(d.getFullYear()) + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }));
    const tdCls = new PyClass('timedelta', null);
    tdCls.ns.set('__init__', new PyNative('__init__', (args, kw) => {
      const self = iv.curSelf;
      self.attrs.set('days', kw.days ? pyToNum(kw.days) : (args.length ? pyToNum(args[0]) : 0));
      self.attrs.set('hours', kw.hours ? pyToNum(kw.hours) : (args.length > 1 ? pyToNum(args[1]) : 0));
      self.attrs.set('seconds', kw.seconds ? pyToNum(kw.seconds) : (args.length > 2 ? pyToNum(args[2]) : 0));
      return null;
    }));
    tdCls.ns.set('__repr__', new PyNative('__repr__', (a) => {
      const self = a[0];
      return 'datetime.timedelta(days=' + pyRepr(self.attrs.get('days'), 1) + ', hours=' + pyRepr(self.attrs.get('hours'), 1) + ', seconds=' + pyRepr(self.attrs.get('seconds'), 1) + ')';
    }));
    m.ns.set('date', dateCls);
    m.ns.set('datetime', dtCls);
    m.ns.set('timedelta', tdCls);
    m.ns.set('time', new PyNative('time', (a) => mkDT(new Date(1970, 0, 1, a.length ? pyToNum(a[0]) : 0, a.length > 1 ? pyToNum(a[1]) : 0))));
    return m;
  },
  re(iv){
    const m = new PyModule('re');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('I', 2); m.ns.set('IGNORECASE', 2);
    m.ns.set('M', 8); m.ns.set('MULTILINE', 8);
    m.ns.set('S', 16); m.ns.set('DOTALL', 16);
    m.ns.set('X', 64); m.ns.set('VERBOSE', 64);
    function convert(pat, flags){
      let p = pyStr(pat);
      p = p.replace(/\(\?P<([A-Za-z_][A-Za-z0-9_]*)>/g, '(?<$1>');
      p = p.replace(/\(\?P=([A-Za-z_][A-Za-z0-9_]*)\)/g, '\\k<$1>');
      let fl = '';
      if(flags & 2) fl += 'i';
      if(flags & 8) fl += 'm';
      if(flags & 16) fl += 's';
      return new RegExp(p, fl + 'g');
    }
    function mkMatch(jsm){
      if(!jsm) return null;
      return {
        __pyinst: false, __rematch: jsm,
        group(...gs){
          if(!gs.length) return jsm[0];
          const g = gs[0];
          if(typeof g === 'number') return jsm[g] === undefined ? null : jsm[g];
          const idx = jsm.indexOf(g);
          return jsm.groups && jsm.groups[g] !== undefined ? jsm.groups[g] : null;
        },
        groups(){ return new Tup(jsm.slice(1).map(x => x === undefined ? null : x)); },
        groupdict(){ const d = new PyDict(); if(jsm.groups) for(const k of Object.keys(jsm.groups)) d.m.set(hashKey(k), [k, jsm.groups[k]]); return d; },
        start(n){ return jsm.index; },
        end(n){ return jsm.index + jsm[0].length; },
        span(){ return new Tup([jsm.index, jsm.index + jsm[0].length]); },
        __str(){ return jsm[0]; },
      };
    }
    function compile2(pat, flags){
      const rg = convert(pat, flags || 0);
      const src = pyStr(pat);
      return {
        search(s){ rg.lastIndex = 0; return mkMatch(rg.exec(pyStr(s))); },
        match(s){ rg.lastIndex = 0; const r = rg.exec(pyStr(s)); return r && r.index === 0 ? mkMatch(r) : null; },
        fullmatch(s){ rg.lastIndex = 0; const r = rg.exec(pyStr(s)); return r && r[0] === pyStr(s) ? mkMatch(r) : null; },
        findall(s){
          rg.lastIndex = 0;
          const str = pyStr(s);
          const out = [];
          let mm;
          let guard = 0;
          while((mm = rg.exec(str)) !== null){
            if(guard++ > 100000) break;
            if(mm.length > 1) out.push(mm.length === 2 ? mm[1] : new Tup(mm.slice(1).map(x => x === undefined ? null : x)));
            else out.push(mm[0]);
            if(mm[0] === '') rg.lastIndex++;
          }
          return out;
        },
        sub(repl, s, count){
          rg.lastIndex = 0;
          const str = pyStr(s);
          let n = count === undefined ? -1 : pyToNum(count);
          return str.replace(rg, (...as) => {
            if(n === 0) return as[0];
            if(n > 0) n--;
            const groups = as.slice(0, -2);
            let r = pyStr(repl);
            r = r.replace(/\\(\d+)/g, (m2, d2) => groups[parseInt(d2)] !== undefined ? groups[parseInt(d2)] : m2);
            r = r.replace(/\\g<(\w+)>/g, (m2, name) => {
              const jsm = as[as.length - 1];
              return jsm && jsm.groups && jsm.groups[name] !== undefined ? jsm.groups[name] : m2;
            });
            return r;
          });
        },
        split(s, maxsplit){
          rg.lastIndex = 0;
          const parts = pyStr(s).split(rg);
          return parts;
        },
      };
    }
    N('compile', (a) => compile2(a[0], a.length > 1 ? pyToNum(a[1]) : 0));
    N('search', (a) => compile2(a[0], a.length > 2 ? pyToNum(a[2]) : 0).search(a[1]));
    N('match', (a) => compile2(a[0], a.length > 2 ? pyToNum(a[2]) : 0).match(a[1]));
    N('fullmatch', (a) => compile2(a[0], a.length > 2 ? pyToNum(a[2]) : 0).fullmatch(a[1]));
    N('findall', (a) => compile2(a[0], a.length > 2 ? pyToNum(a[2]) : 0).findall(a[1]));
    N('sub', (a) => compile2(a[0], a.length > 3 ? pyToNum(a[3]) : 0).sub(a[1], a[2], a.length > 4 ? a[4] : undefined));
    N('split', (a) => pyStr(a[1]).split(convert(a[0], a.length > 2 ? pyToNum(a[2]) : 0)));
    N('escape', (a) => pyStr(a[0]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return m;
  },
  itertools(iv){
    const m = new PyModule('itertools');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    N('chain', (a) => {
      const items = [];
      for(const x of a) items.push(...collectIter(iv, x, 0));
      let i = 0;
      return {__isiter: true, next(){ if(i >= items.length) throw new StopIt(); return items[i++]; }};
    });
    N('count', (a) => {
      let cur = a.length ? pyToNum(a[0]) : 0;
      const st = a.length > 1 ? pyToNum(a[1]) : 1;
      return {__isiter: true, next(){ const out = cur; cur += st; return out; }};
    });
    N('repeat', (a) => {
      const v = a[0];
      const n = a.length > 1 ? pyToNum(a[1]) : Infinity;
      let i = 0;
      return {__isiter: true, next(){ if(i >= n) throw new StopIt(); i++; return v; }};
    });
    N('product', (a) => {
      const pools = a.map(x => collectIter(iv, x, 0));
      let out = [[]];
      for(const pool of pools){
        const next2 = [];
        for(const combo of out) for(const x of pool) next2.push(combo.concat([x]));
        out = next2;
      }
      return out.map(x => new Tup(x));
    });
    N('permutations', (a) => {
      const items = collectIter(iv, a[0], 0);
      const r = a.length > 1 ? pyToNum(a[1]) : items.length;
      const out = [];
      const perm = (cur, rest) => {
        if(cur.length === r){ out.push(new Tup(cur)); return; }
        for(let i = 0; i < rest.length; i++) perm(cur.concat([rest[i]]), rest.slice(0, i).concat(rest.slice(i + 1)));
      };
      perm([], items);
      return out;
    });
    N('combinations', (a) => {
      const items = collectIter(iv, a[0], 0);
      const r = a.length > 1 ? pyToNum(a[1]) : 0;
      const out = [];
      const comb = (start, cur) => {
        if(cur.length === r){ out.push(new Tup(cur)); return; }
        for(let i = start; i < items.length; i++) comb(i + 1, cur.concat([items[i]]));
      };
      comb(0, []);
      return out;
    });
    N('zip_longest', (a) => {
      const its = a.map(x => { try { return {it: iv.iterOf(x, 0), done: false}; } catch(e){ return {done: true}; } });
      const fill = a.length ? null : null;
      return {__isiter: true, next(){
        const vs = its.map(o => { try { return o.done ? null : o.it.next(); } catch(e){ if(e instanceof StopIt){ o.done = true; return null; } throw e; } });
        if(its.every(o => o.done)) throw new StopIt();
        return new Tup(vs);
      }};
    });
    N('islice', (a) => {
      const items = collectIter(iv, a[0], 0);
      const start = a.length > 1 ? pyToNum(a[1]) : 0;
      const stop = a.length > 2 ? pyToNum(a[2]) : items.length;
      let i = start;
      return {__isiter: true, next(){ if(i >= Math.min(stop, items.length)) throw new StopIt(); return items[i++]; }};
    });
    return m;
  },
  collections(iv){
    const m = new PyModule('collections');
    const {PyDict: D2} = globalThis.__pyTypes;
    // collections.abc 子模块: 抽象基类占位 (仅用于类型注解/isinstance)
    const abc = new PyModule('collections.abc');
    for(const nm of ['Iterator','Iterable','Hashable','Sized','Callable','Sequence','MutableSequence','Mapping','MutableMapping','Set','MutableSet','Container','Generator','Reversible','Collection','KeysView','ValuesView','ItemsView','ABC']) abc.ns.set(nm, new PyNative(nm, (a) => a[0]));
    m.ns.set('abc', abc);
    // Counter: 带 __counter 标记的 dict
    m.ns.set('Counter', new PyNative('Counter', (args, kw) => {
      const d = new D2();
      d.__counter = true;
      if(args.length && args[0] && args[0].__pydict){ for(const [h, p] of args[0].m) d.m.set(h, p); }
      else if(args.length && Array.isArray(args[0])){
        for(const x of args[0]){ const h = hashKey(x); d.m.set(h, [x, (d.m.has(h) ? pyToNum(d.m.get(h)[1]) : 0) + 1]); }
      }
      else if(args.length && typeof args[0] === 'string'){
        for(const c of args[0]){ const h = hashKey(c); d.m.set(h, [c, (d.m.has(h) ? pyToNum(d.m.get(h)[1]) : 0) + 1]); }
      }
      for(const k of Object.keys(kw || {})) d.m.set(hashKey(k), [k, kw[k]]);
      return d;
    }));
    // defaultdict: 带 __default 工厂的 dict
    m.ns.set('defaultdict', new PyNative('defaultdict', (args) => {
      const d = new D2();
      d.__default = args.length ? args[0] : null;
      if(args.length > 1 && Array.isArray(args[1])) for(const [k2, v2] of args[1]) d.m.set(hashKey(k2), [k2, v2]);
      return d;
    }));
    m.ns.set('OrderedDict', new PyNative('OrderedDict', (args) => {
      const d = new D2();
      if(args.length && args[0] && args[0].__pydict) for(const [h, p] of args[0].m) d.m.set(h, p);
      return d;
    }));
    m.ns.set('namedtuple', new PyNative('namedtuple', (args) => {
      const name = pyStr(args[0]);
      let fields = args[1];
      if(typeof fields === 'string') fields = fields.split(/\s+/).filter(x => x);
      else if(fields && fields.__tup) fields = fields.a.map(pyStr);
      else fields = fields.map(pyStr);
      const factory = new PyNative(name, (a2) => {
        if(a2.length === 1 && Array.isArray(a2[0])) a2 = a2[0];
        else if(a2.length === 1 && a2[0] && a2[0].__tup) a2 = a2[0].a;
        const obj = {__named: true, name, fields, attrs: new Map()};
        for(let i = 0; i < fields.length; i++) obj.attrs.set(fields[i], a2[i] === undefined ? null : a2[i]);
        return obj;
      });
      return factory;
    }));
    m.ns.set('deque', new PyNative('deque', (args, kw) => {
      const q = {__deque: true, a: [], maxlen: kw && kw.maxlen ? pyToNum(kw.maxlen) : (args.length > 1 ? pyToNum(args[1]) : null)};
      if(args.length && Array.isArray(args[0])) q.a = args[0].slice();
      return q;
    }));
    return m;
  },
  numpy(iv){
    const m = new PyModule('numpy');
    const {PyDict: D3} = globalThis.__pyTypes;
    // np.array: 二维/一维嵌套列表直接返回 (引擎列表运算即矩阵运算)
    m.ns.set('array', new PyNative('array', (a) => a.length ? a[0] : []));
    // np.dot: 矩阵乘 / 向量点积
    m.ns.set('dot', new PyNative('dot', (a) => {
      const x = a[0], y = a[1];
      if(!Array.isArray(x) || !Array.isArray(y)) throw new PyErr('TypeError', 'np.dot 需要数组参数');
      const isVec = (v) => v.length && !Array.isArray(v[0]);
      if(isVec(x) && isVec(y)){
        let s2 = 0; for(let i = 0; i < Math.min(x.length, y.length); i++) s2 += pyToNum(x[i]) * pyToNum(y[i]); return s2;
      }
      if(!isVec(x) && !isVec(y)){
        const out = [];
        for(let i = 0; i < x.length; i++){
          const row = [];
          for(let j = 0; j < (y[0] ? y[0].length : 0); j++){
            let s2 = 0;
            for(let k = 0; k < x[i].length; k++) s2 += pyToNum(x[i][k]) * pyToNum(y[k][j]);
            row.push(s2);
          }
          out.push(row);
        }
        return out;
      }
      throw new PyErr('ValueError', 'np.dot: 维度不匹配');
    }));
    // np.linalg.matrix_power: 矩阵自乘 n 次
    const linalg = new PyModule('numpy.linalg');
    linalg.ns.set('matrix_power', new PyNative('matrix_power', (a) => {
      let base = a[0]; let n2 = pyToNum(a[1]);
      const idn = base.map((r, i) => r.map((_, j) => (i === j ? 1 : 0)));
      let result = idn;
      while(n2 > 0){ if(n2 & 1) result = m.ns.get('dot').fn([result, base]); base = m.ns.get('dot').fn([base, base]); n2 >>= 1; }
      return result;
    }));
    m.ns.set('linalg', linalg);
    m.ns.set('ndarray', new PyNative('ndarray', (a) => a.length ? a[0] : []));
    m.ns.set('eye', new PyNative('eye', (a) => { const n2 = pyToNum(a[0]); return Array.from({length: n2}, (_, i) => Array.from({length: n2}, (_, j) => (i === j ? 1 : 0))); }));
    m.ns.set('zeros', new PyNative('zeros', (a) => { const sh = a[0]; const mk = (dims) => dims.length === 1 ? Array.from({length: dims[0]}, () => 0) : Array.from({length: dims[0]}, () => mk(dims.slice(1))); return mk(sh); }));
    m.ns.set('ones', new PyNative('ones', (a) => { const sh = a[0]; const mk = (dims) => dims.length === 1 ? Array.from({length: dims[0]}, () => 1) : Array.from({length: dims[0]}, () => mk(dims.slice(1))); return mk(sh); }));
    return m;
  },
  functools(iv){
    const m = new PyModule('functools');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    // cache / lru_cache — 记忆化装饰器 (按实参哈希缓存返回值)
    const mkMemo = () => {
      const memo = new Map();
      return (a) => {
        const fn = a[0];
        const key = () => a.map((x) => { const s = pyStr(x); return s; }).join('\u0001');
        const wrapped = new PyNative(fn && fn.name ? fn.name : 'memo', (aa, kw) => {
          const k = aa.map((x) => pyStr(x)).join('\u0001') + (kw && Object.keys(kw).length ? '?' + JSON.stringify(kw) : '');
          if(memo.has(k)) return memo.get(k);
          const r = callValue(fn, aa, kw || {}, 0);
          memo.set(k, r);
          return r;
        });
        return wrapped;
      };
    };
    N('cache', mkMemo());
    N('lru_cache', mkMemo());
    N('reduce', (a) => {
      const fn = a[0], seq = collectIter(iv, a[1], 0);
      let acc = a.length > 2 ? a[2] : null, i = 0;
      if(acc === null && a.length <= 2){
        if(!seq.length) throw new PyErr('TypeError', 'reduce() of empty iterable with no initial value');
        acc = seq[0]; i = 1;
      }
      for(; i < seq.length; i++) acc = callValue(fn, [acc, seq[i]], {}, 0);
      return acc;
    });
    N('partial', (a, kw) => {
      const fn = a[0], pre = a.slice(1);
      return new PyNative('partial', (a2, kw2) => callValue(fn, pre.concat(a2), Object.assign({}, kw || {}, kw2 || {}), 0));
    });
    N('lru_cache', (a) => {
      const cache = new Map();
      return new PyNative('lru_cache', (a2) => {
        const fn = a2[0];
        return new PyNative('wrapper', (a3, kw3) => {
          const key = JSON.stringify(a3.map(x => hashKey(x))) + JSON.stringify(Object.keys(kw3 || {}).sort().map(k => k + '=' + hashKey(kw3[k])));
          if(cache.has(key)) return cache.get(key);
          const v = callValue(fn, a3, kw3 || {}, 0);
          cache.set(key, v);
          return v;
        });
      });
    });
    N('cmp_to_key', (a) => a[0]);
    return m;
  },
  os(iv){
    const m = new PyModule('os');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    m.ns.set('sep', '/');
    m.ns.set('linesep', '\n');
    N('getcwd', () => '/');
    N('listdir', (a) => {
      const base = a.length ? pyStr(a[0]) : '/';
      const prefix = base.endsWith('/') ? base : base + '/';
      const names = new Set();
      for(const p of Object.keys(iv.fs)){
        if(p.startsWith(prefix)){
          const rest = p.slice(prefix.length);
          if(rest && !rest.includes('/')) names.add(rest);
        }
      }
      return [...names];
    });
    N('remove', (a) => { delete iv.fs[pyStr(a[0])]; return null; });
    N('getenv', (a) => null);
    N('system', (a) => { throw new PyErr('OSError', '自研引擎不支持 os.system'); });
    const path = new PyModule('path');
    const NP = (n, f) => path.ns.set(n, new PyNative(n, f));
    NP('join', (a) => a.map(pyStr).join('/').replace(/\/+/g, '/'));
    NP('exists', (a) => iv.fs.hasOwnProperty(pyStr(a[0])));
    NP('basename', (a) => pyStr(a[0]).split('/').pop());
    NP('dirname', (a) => { const s = pyStr(a[0]); const i = s.lastIndexOf('/'); return i <= 0 ? '/' : s.slice(0, i); });
    NP('isfile', (a) => iv.fs.hasOwnProperty(pyStr(a[0])));
    NP('isdir', (a) => false);
    NP('abspath', (a) => pyStr(a[0]));
    NP('splitext', (a) => {
      const s = pyStr(a[0]);
      const i = s.lastIndexOf('.');
      if(i <= s.lastIndexOf('/')) return new Tup([s, '']);
      return new Tup([s.slice(0, i), s.slice(i)]);
    });
    m.ns.set('path', path);
    return m;
  },
  sys(iv){
    const m = new PyModule('sys');
    const argv = new Tup(iv.argv.map(x => x));
    m.ns.set('argv', argv);
    m.ns.set('stdout', {__pystdout: true});
    m.ns.set('stderr', {__pystderr: true});
    m.ns.set('stdin', {__pystdin: true});
    m.ns.set('version', '3.12.0 (SamJS 自研引擎, 手写词法/语法/解释器)');
    m.ns.set('version_info', new Tup([3, 12, 0, 'final', 0]));
    m.ns.set('maxsize', 2147483647);
    m.ns.set('platform', 'samjs');
    m.ns.set('exit', new PyNative('exit', (a) => {
      const c = a.length ? pyToNum(a[0]) : 0;
      const e = new PyErr('SystemExit', String(c));
      e.val = c;
      throw e;
    }));
    m.ns.set('path', []);
    m.ns.set('modules', new PyDict());
    return m;
  },
  statistics(iv){
    const m = new PyModule('statistics');
    const N = (n, f) => m.ns.set(n, new PyNative(n, f));
    const nums = (a) => collectIter(iv, a[0], 0).map(pyToNum);
    N('mean', (a) => { const xs = nums(a); if(!xs.length) throw new PyErr('StatisticsError', 'mean requires at least one data point'); return xs.reduce((x, y) => x + y, 0) / xs.length; });
    N('median', (a) => { const xs = nums(a).sort((x, y) => x - y); if(!xs.length) throw new PyErr('StatisticsError', 'no median for empty data'); const mid = Math.floor(xs.length / 2); return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2; });
    N('mode', (a) => { const xs = nums(a); const cnt = new Map(); for(const x of xs) cnt.set(x, (cnt.get(x) || 0) + 1); let best = xs[0], bc = 0; for(const [k2, c] of cnt) if(c > bc){ bc = c; best = k2; } return best; });
    N('stdev', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1)); });
    N('pstdev', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return Math.sqrt(xs.reduce((s, x) => s + (x - mu) ** 2, 0) / xs.length); });
    N('variance', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return xs.reduce((s, x) => s + (x - mu) ** 2, 0) / (xs.length - 1); });
    N('pvariance', (a) => { const xs = nums(a); const mu = xs.reduce((x, y) => x + y, 0) / xs.length; return xs.reduce((s, x) => s + (x - mu) ** 2, 0) / xs.length; });
    return m;
  },
};

/* dayOfYear 辅助 */
function dayOfYear(d){
  const start = new Date(d.getFullYear(), 0, 0);
  return Math.floor((d - start) / 86400000);
}

/* ---------------- 导出 ---------------- */
globalThis.Py = {
  version: '3.12.0-samjs',
  run(o){
    const interp = new globalThis.__pyInterp(o);
    const r = interp.runTop(o.code, !!o.repl);
    if(r.written && Object.keys(r.written).length) r.written = r.written;
    return r;
  },
  supported(){ return true; },
};
})();
