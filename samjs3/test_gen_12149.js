// ═══════════ samwebos v1.21.49 局部类继承 + 生成器异常传播回归 ═══════════
// 用户实测 R8 / R9 两处硬伤：
//
// R8: 函数内 class 的基类表达式查不到局部作用域
//     def f():
//         class A(Exception): pass
//         class B(A): pass      # NameError: name 'A' is not defined
//     根因：case 'class' 里基类求值写死 this.modEnv，跳过当前帧。
//     修法：基类用当前帧 env 求值；类体作用域父链改 Env(env)（可读外层局部）。
//
// R9: 生成器 yield 之后 raise，异常穿透 try/except 直接炸整个脚本
//     def g():
//         yield 1
//         raise RuntimeError("boom")
//     it = g(); next(it)
//     try: next(it)
//     except RuntimeError as e: print("caught", e)   # 接不住
//     根因：本引擎生成器是「急切物化」——g() 调用时就把函数体跑完，
//     异常在 g() 调用点就地冒泡，而该调用点在 try 之外。
//     修法：捕获生成器体内的异常，先吐完已 yield 的值，耗尽后才在使用方
//     帧抛出（模拟 CPython 的惰性语义）。顶层 traceback 也就能取到 args。
//
// 用法: 复制为 .cjs 后 node test_gen_12149.cjs（package.json 为 type:module）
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
  console.log('── A. 函数内 class 继承局部类（R8 原始复现）──');
  await eq('A1 class B(A) 局部异常类', 'def f():\n    class A(Exception):\n        pass\n    class B(A):\n        pass\n    return B\nprint(f().__name__)', 'B');
  await eq('A2 普通局部类继承', 'def f():\n    class A:\n        x = 1\n    class B(A):\n        pass\n    return B().x\nprint(f())', '1');
  await eq('A3 三层继承', 'def f():\n    class A(Exception):\n        pass\n    class B(A):\n        pass\n    class C(B):\n        pass\n    return C\nprint(f().__name__)', 'C');
  await eq('A4 局部类继承全局类', 'class G(Exception):\n    pass\ndef f():\n    class L(G):\n        pass\n    return L\nprint(f().__name__)', 'L');
  await eq('A5 局部类实例可捕获', 'def f():\n    class MyErr(Exception):\n        pass\n    try:\n        raise MyErr("x")\n    except MyErr as e:\n        return str(e)\nprint(f())', 'x');
  await eq('A6 类体引用外层局部变量', 'def f():\n    n = 5\n    class A:\n        v = n\n    return A().v\nprint(f())', '5');
  await eq('A7 局部类继承被 except 父类捕获', 'def f():\n    class A(Exception):\n        pass\n    class B(A):\n        pass\n    try:\n        raise B("b")\n    except A as e:\n        return "caught-A"\nprint(f())', 'caught-A');

  console.log('── B. 生成器 yield 后 raise（R9 原始复现）──');
  await eq('B1 第二次 next 抛出被 except 接住', 'def g():\n    yield 1\n    raise RuntimeError("boom")\nit = g()\nprint(next(it))\ntry:\n    next(it)\nexcept RuntimeError as e:\n    print("caught", e)', '1\ncaught boom');
  await eq('B2 异常消息不丢', 'def g():\n    yield 1\n    raise RuntimeError("boom")\nit = g()\nnext(it)\ntry:\n    next(it)\nexcept RuntimeError as e:\n    print(repr(str(e)))', "'boom'");
  await eq('B3 首次 next 前 raise（对照组不回归）', 'def g():\n    raise RuntimeError("early")\n    yield 1\ntry:\n    next(g())\nexcept RuntimeError as e:\n    print("caught", e)', 'caught early');
  await eq('B4 for 遍历出错生成器', 'def g():\n    yield 1\n    raise ValueError("v")\ntry:\n    for x in g():\n        print(x)\nexcept ValueError as e:\n    print("caught", e)', '1\ncaught v');
  await eq('B5 list(g()) 出错可捕获', 'def g():\n    yield 1\n    yield 2\n    raise RuntimeError("r")\ntry:\n    print(list(g()))\nexcept RuntimeError as e:\n    print("caught", e)', 'caught r');
  await eq('B6 异常类型正确', 'def g():\n    yield 1\n    raise KeyError("k")\ntry:\n    list(g())\nexcept KeyError as e:\n    print(type(e).__name__, str(e))', "KeyError 'k'");
  await eq('B7 生成器嵌套异常传播', 'def a():\n    yield 1\ndef b():\n    for x in a():\n        yield x*10\n    raise KeyError("k")\ntry:\n    print(list(b()))\nexcept KeyError as e:\n    print("caught", type(e).__name__)', 'caught KeyError');

  console.log('── C. 正常生成器不回归 ──');
  await eq('C1 普通 yield 序列', 'def g():\n    yield 1\n    yield 2\nprint(list(g()))', '[1, 2]');
  await eq('C2 return 提前终止', 'def g():\n    yield 1\n    return\n    yield 2\nprint(list(g()))', '[1]');
  await eq('C3 循环 yield + 推导式', 'def g():\n    for i in range(3):\n        yield i*2\nprint([x for x in g()])', '[0, 2, 4]');
  await eq('C4 生成器解包消费', 'def g():\n    yield 1\n    yield 2\nprint(sum(g()), max(g()))', '3 2');
  await eq('C5 生成器表达式', 'print(sum(x*x for x in [1,2,3]))', '14');

  console.log('── D. 与既有异常体系联动 ──');
  await eq('D1 生成器异常带 __cause__ 链', 'def g():\n    yield 1\n    try:\n        1/0\n    except Exception as e:\n        raise ValueError("wrap") from e\ntry:\n    list(g())\nexcept ValueError as e2:\n    print(isinstance(e2.__cause__, ZeroDivisionError))', 'True');
  await eq('D2 生成器抛自定义异常', 'class MyErr(Exception):\n    pass\ndef g():\n    yield 1\n    raise MyErr("custom")\ntry:\n    list(g())\nexcept MyErr as e:\n    print(str(e), isinstance(e, Exception))', 'custom True');
  await eq('D3 except Exception 兜住生成器异常', 'def g():\n    yield 1\n    raise RuntimeError("r")\ntry:\n    list(g())\nexcept Exception as e:\n    print("OK", str(e))', 'OK r');

  console.log('════════════════════════════');
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
