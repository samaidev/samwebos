// ═══════════ samwebos v1.21.47 迭代器协议回归 ═══════════
// 用户实测：list(iter([1,2,3])) / for x in 自定义对象 / iter(dict) / iter(str)
// 全部炸在 TypeError: 'object' object is not iterable。
//
// 根因：iterOf() 返回裸 JS 对象 {next(){}}，**没有 __isiter 标记**：
//   typeName() 落到 'object' → 二次迭代/消费全部 TypeError；
//   pyRepr() 不认识 → 输出 [object Object]。
// 附带修正：
//   - __getitem__ 回退链里 e.type 按字符串比较，raise IndexError() 抛的是
//     类对象 → 判断永不成立，异常直接穿透；
//   - in 成员判定只认「__iter__ 返回 __next__ 实例」一条路径，
//     __iter__ 返回生成器 / 只有 __getitem__ 的对象被判为不可迭代。
//
// 用法: node test_iter_12147.js
'use strict';
const fs = require('fs');
eval(fs.readFileSync(__dirname + '/py.js', 'utf8'));

let pass = 0, fail = 0;
async function run(code) {
  const cap = [];
  try {
    const r = Py.run({ code, out: (s) => cap.push(s), stdin: '' });
    return { ok: r.ok, output: cap.join(''), error: r.error };
  } catch (e) {
    return { ok: false, output: cap.join(''), error: String(e && e.message) };
  }
}
async function eq(name, code, expected) {
  const r = await run(code);
  const out = (r.output || '').trim();
  const ok = r.ok && out === expected;
  if (ok) { pass++; console.log('  ✓ ' + name + ' [' + out.replace(/\n/g, ' | ').slice(0, 70) + ']'); }
  else { fail++; console.log('  ✗ ' + name + ' [got ' + JSON.stringify(out.slice(0, 110)) + ' expect ' + JSON.stringify(expected) + ' err ' + String(r.error || '').split('\n').slice(-1)[0].slice(0, 90) + ']'); }
}

(async () => {
  console.log('── A. iter() 内置函数（原始崩溃点）──');
  await eq('A1 list(iter(list))', 'print(list(iter([1,2,3])))', '[1, 2, 3]');
  await eq('A2 list(iter(tuple))', 'print(list(iter((1,2))))', '[1, 2]');
  await eq('A3 list(iter(dict))', 'print(list(iter({"a":1})))', "['a']");
  await eq('A4 list(iter(str))', 'print(list(iter("ab")))', "['a', 'b']");
  await eq('A5 list(iter(set))', 'print(sorted(list(iter({3,1,2}))))', '[1, 2, 3]');
  await eq('A6 list(iter(range))', 'print(list(iter(range(3))))', '[0, 1, 2]');
  await eq('A7 repr 不是 [object Object]', 'it = iter([1])\nprint("[object Object]" in repr(it))', 'False');
  await eq('A8 repr 带 _iterator', 'it = iter([1])\nprint("_iterator" in repr(it))', 'True');

  console.log('── B. next() / StopIteration ──');
  await eq('B1 逐个 next', 'it = iter([7,8])\nprint(next(it), next(it))', '7 8');
  await eq('B2 耗尽抛 StopIteration', 'it = iter([1])\nnext(it)\ntry:\n    next(it)\nexcept StopIteration:\n    print("SI-OK")', 'SI-OK');
  await eq('B3 next 默认值', 'it = iter([1])\nnext(it)\nprint(next(it, "END"))', 'END');
  await eq('B4 while+next 循环', 'it = iter([1,2,3])\nwhile True:\n    try:\n        print(next(it))\n    except StopIteration:\n        break', '1\n2\n3');
  await eq('B5 iter(iter(x)) 幂等', 'it = iter([1,2])\nprint(list(iter(it)))', '[1, 2]');

  console.log('── C. for 循环遍历自定义对象 ──');
  await eq('C1 __iter__ 返回 iter()', 'class C:\n    def __iter__(self):\n        return iter([1,2])\nfor x in C():\n    print(x)', '1\n2');
  await eq('C2 自定义迭代器类 (__iter__+__next__)', 'class It:\n    def __init__(self):\n        self.n = 0\n    def __iter__(self):\n        return self\n    def __next__(self):\n        self.n += 1\n        if self.n > 2:\n            raise StopIteration()\n        return self.n\nprint(list(It()))', '[1, 2]');
  await eq('C3 双层嵌套 for', 'class C:\n    def __iter__(self):\n        return iter([1,2])\nfor a in C():\n    for b in C():\n        print(a, b)', '1 1\n1 2\n2 1\n2 2');

  console.log('── D. __getitem__ 回退链（CPython 标准）──');
  await eq('D1 无 __iter__ 按索引迭代', 'class G:\n    def __getitem__(self, i):\n        if i >= 2:\n            raise IndexError()\n        return i\nprint(list(G()))', '[0, 1]');
  await eq('D2 回退链不穿透异常', 'class G:\n    def __getitem__(self, i):\n        if i >= 3:\n            raise IndexError("stop")\n        return i * 10\nprint(list(G()))', '[0, 10, 20]');

  console.log('── E. 消费迭代器的内建函数 ──');
  await eq('E1 sum / max', 'class C:\n    def __iter__(self):\n        return iter([1,2,3])\nprint(sum(C()), max(C()))', '6 3');
  await eq('E2 enumerate + zip', 'print(list(enumerate(iter("ab"))), list(zip(iter([1,2]), iter([3,4]))))', "[(0, 'a'), (1, 'b')] [(1, 3), (2, 4)]");
  await eq('E3 map / filter', 'print(list(map(lambda x: x*2, iter([1,2]))), list(filter(lambda x: x>1, iter([1,2,3]))))', '[2, 4] [2, 3]');
  await eq('E4 生成器表达式', 'print(sum(x*x for x in [1,2,3]))', '14');
  await eq('E5 dict.items 解包循环', 'for k, v in {"a":1}.items():\n    print(k, v)', 'a 1');

  console.log('── F. in 成员判定 ──');
  await eq('F1 自定义 __iter__ 对象 in', 'class C:\n    def __iter__(self):\n        return iter([1,2])\nprint(2 in C(), 9 in C())', 'True False');
  await eq('F2 只有 __getitem__ 的 in', 'class G:\n    def __getitem__(self, i):\n        if i >= 2:\n            raise IndexError()\n        return i\nprint(1 in G(), 5 in G())', 'True False');
  await eq('F3 __contains__ 优先', 'class C:\n    def __contains__(self, x):\n        return x == 42\n    def __iter__(self):\n        return iter([])\nprint(42 in C(), 1 in C())', 'True False');
  await eq('F4 内置容器 in 不回归', 'print(2 in [1,2], "a" in {"a":1}, 2 in {1,2}, 2 in range(4))', 'True True True True');

  console.log('── G. 输出不被异常吞掉 ──');
  {
    const r = await run('print("BEFORE")\n1/0');
    const out = (r.output || '').trim();
    const ok = !r.ok && out === 'BEFORE' && /ZeroDivisionError/.test(String(r.error || ''));
    if (ok) { pass++; console.log('  ✓ G1 异常前已产生的 stdout 保留'); }
    else { fail++; console.log('  ✗ G1 异常前 stdout 丢失 [out=' + JSON.stringify(out) + ']'); }
  }

  console.log('════════════════════════════');
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
