// ═══════════ samwebos v1.21.48 raise 类对象 + BaseException 校验回归 ═══════════
// 用户实测：
//   try:
//       raise StopIteration
//   except StopIteration:
//       print("caught")
//   → TypeError: 异常必须是 Exception 的实例
//
// 根因：makeExc() 只有「PyErr 信号」和「__pyinst（异常实例）」两个分支，
// **完全没有处理 __pyclass（异常类对象）**。CPython 里 `raise SomeError`
// 是合法写法（等价于 raise 该类无参实例），此前直接掉进兜底分支。
// 连带把自定义迭代器协议整条链打死（__next__ 里 raise StopIteration 必崩）。
//
// 附带修正：
//   - 类继承校验从 Exception 放宽到 BaseException（KeyboardInterrupt /
//     SystemExit / GeneratorExit 这三个直系子类此前被判非法）；
//   - 兜底文案对齐 CPython：exceptions must derive from BaseException；
//   - 启动自检：异常首父表断链直接抛错，杜绝漏注册静默失效。
//
// 用法: 复制为 .cjs 后 node test_raise_12148.cjs（package.json 为 type:module）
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
  console.log('── A. raise <类对象>（原始崩溃点）──');
  await eq('A1 raise StopIteration', 'try:\n    raise StopIteration\nexcept StopIteration:\n    print("caught")', 'caught');
  await eq('A2 raise ValueError', 'try:\n    raise ValueError\nexcept ValueError:\n    print("v-ok")', 'v-ok');
  await eq('A3 raise TypeError', 'try:\n    raise TypeError\nexcept TypeError:\n    print("t-ok")', 't-ok');
  await eq('A4 raise KeyError', 'try:\n    raise KeyError\nexcept LookupError:\n    print("k-ok")', 'k-ok');
  await eq('A5 raise 自定义异常类', 'class MyErr(Exception):\n    pass\ntry:\n    raise MyErr\nexcept MyErr:\n    print("m-ok")', 'm-ok');
  await eq('A6 类对象实例等价性', 'try:\n    raise ValueError\nexcept ValueError as e:\n    print(isinstance(e, ValueError), repr(str(e)))', "True ''");
  await eq('A7 带括号仍正常', 'try:\n    raise ValueError("boom")\nexcept ValueError as e:\n    print(str(e))', 'boom');

  console.log('── B. BaseException 直系子类（此前被判非法）──');
  await eq('B1 raise SystemExit', 'try:\n    raise SystemExit\nexcept BaseException:\n    print("se-ok")', 'se-ok');
  await eq('B2 raise KeyboardInterrupt', 'try:\n    raise KeyboardInterrupt\nexcept BaseException:\n    print("ki-ok")', 'ki-ok');
  await eq('B3 raise GeneratorExit', 'try:\n    raise GeneratorExit\nexcept BaseException:\n    print("ge-ok")', 'ge-ok');
  await eq('B4 SystemExit 不被 except Exception 捕', 'try:\n    raise SystemExit\nexcept Exception:\n    print("WRONG")\nexcept BaseException:\n    print("RIGHT")', 'RIGHT');
  await eq('B5 KeyboardInterrupt 同', 'try:\n    raise KeyboardInterrupt\nexcept Exception:\n    print("WRONG")\nexcept BaseException:\n    print("RIGHT")', 'RIGHT');
  await eq('B6 GeneratorExit 同', 'try:\n    raise GeneratorExit\nexcept Exception:\n    print("WRONG")\nexcept BaseException:\n    print("RIGHT")', 'RIGHT');
  await eq('B7 StopIteration 属 Exception', 'try:\n    raise StopIteration\nexcept Exception:\n    print("RIGHT")', 'RIGHT');

  console.log('── C. 非法 raise 仍要报错 ──');
  await eq('C1 raise int', 'try:\n    raise int\nexcept TypeError:\n    print("TE-OK")', 'TE-OK');
  await eq('C2 raise 非异常类实例', 'class Plain:\n    pass\ntry:\n    raise Plain()\nexcept TypeError:\n    print("TE2-OK")', 'TE2-OK');
  await eq('C3 错误文案对齐 CPython', 'try:\n    raise int\nexcept TypeError as e:\n    print("BaseException" in str(e))', 'True');

  console.log('── D. 自定义迭代器协议（原始连带崩点）──');
  await eq('D1 __next__ 里 raise StopIteration', 'class Counter:\n    def __init__(self, n):\n        self.i = 0\n        self.n = n\n    def __iter__(self):\n        return self\n    def __next__(self):\n        if self.i >= self.n:\n            raise StopIteration\n        self.i += 1\n        return self.i\nprint(list(Counter(3)))', '[1, 2, 3]');
  await eq('D2 for 遍历手写迭代器', 'class C:\n    def __init__(self):\n        self.i = 0\n    def __iter__(self):\n        return self\n    def __next__(self):\n        self.i += 1\n        if self.i > 2:\n            raise StopIteration\n        return self.i\nfor x in C():\n    print(x)', '1\n2');
  await eq('D3 带消息 StopIteration', 'try:\n    raise StopIteration("done")\nexcept StopIteration as e:\n    print(str(e), e.args)', "done ('done',)");

  console.log('── E. 异常首父表自检（漏注册防线）──');
  {
    // 直接检查引擎导出的首父表：每个异常都应能走到 BaseException
    const tbl = globalThis.__pyExcFirstParent;
    const broken = [];
    if (tbl && typeof tbl === 'object') {
      for (const nm of Object.keys(tbl)) {
        if (nm === 'BaseException') continue;
        let c = nm, g = 0, ok = false;
        while (c && g++ < 32) { if (c === 'BaseException') { ok = true; break; } c = tbl[c] || null; }
        if (!ok) broken.push(nm);
      }
      if (broken.length === 0) { pass++; console.log('  ✓ E1 异常表无断链（' + Object.keys(tbl).length + ' 项）'); }
      else { fail++; console.log('  ✗ E1 断链: ' + broken.join(', ')); }
    } else { fail++; console.log('  ✗ E1 首父表未导出'); }
  }
  await eq('E2 StopIteration 层级', 'print(issubclass(StopIteration, Exception), issubclass(StopIteration, BaseException))', 'True True');

  console.log('── F. 回归：异常体系不退化 ──');
  await eq('F1 except Exception 兜底', 'try:\n    1/0\nexcept Exception as e:\n    print(type(e).__name__, str(e))', 'ZeroDivisionError division by zero');
  await eq('F2 raise from 挂 cause', 'try:\n    try:\n        1/0\n    except Exception as e:\n        raise ValueError("wrap") from e\nexcept ValueError as e2:\n    print(isinstance(e2.__cause__, ZeroDivisionError))', 'True');
  await eq('F3 KeyError str 带引号', 'try:\n    {}["k"]\nexcept KeyError as e:\n    print(str(e))', "'k'");
  await eq('F4 自然耗尽 next', 'it = iter([1])\nnext(it)\ntry:\n    next(it)\nexcept StopIteration:\n    print("SI-OK")', 'SI-OK');
  await eq('F5 生成器 / 推导式', 'def g():\n    yield 1\n    yield 2\nprint(list(g()), [x*2 for x in [1,2]])', '[1, 2] [2, 4]');

  console.log('════════════════════════════');
  console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
