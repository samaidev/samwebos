/* 异常体系回归 v1.21.46 — node test_exc_12146.js
 *
 * 覆盖用户实测反馈的三项硬伤 + 两项附带：
 *   A. 内置异常继承链（issubclass / isinstance 按真实 MRO）
 *   B. except 按真实 MRO 匹配（此前 except Exception 接不住，实盘脚本必炸）
 *   C. str(e)/repr(e) 统一走 args（KeyError 特殊 => repr(args[0])）
 *   D. raise X from e → __cause__ / __context__ / __suppress_context__
 *   E. getattr 三参数默认值兜底
 *   F. 自定义异常 / 元组捕获 / 嵌套 try / finally 防回退
 *
 * 用法: node test_exc_12146.js
 */
'use strict';
const fs = require('fs');
eval(fs.readFileSync(__dirname + '/py.js', 'utf8'));

let pass = 0, fail = 0;
function T(name, code, expect) {
  const cap = [];
  let r;
  try {
    r = Py.run({ code, out: (s) => cap.push(s), stdin: '' });
  } catch (e) {
    fail++;
    console.log('✗ ' + name + ' [THROW ' + String(e && e.message).slice(0, 120) + ']');
    return;
  }
  const out = cap.join('').trim();
  const ok = r.ok && out === expect;
  if (ok) { pass++; console.log('  ✓ ' + name + ' [' + out.slice(0, 70).replace(/\n/g, ' ') + ']'); }
  else {
    fail++;
    console.log('  ✗ ' + name + ' [got ' + JSON.stringify(out.slice(0, 120)) +
      ' expect ' + JSON.stringify(expect) + ' err ' +
      String(r.error || '').split('\n').slice(-1)[0].slice(0, 100) + ']');
  }
}
// 断言失败（未捕获异常）行为
function TThrows(name, code, pattern) {
  const cap = [];
  let r;
  try {
    r = Py.run({ code, out: (s) => cap.push(s), stdin: '' });
  } catch (e) { r = { ok: false, error: String(e && e.message) }; }
  const err = String(r.error || '');
  const ok = !r.ok && new RegExp(pattern).test(err);
  if (ok) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + ' [ok=' + r.ok + ' err=' + err.slice(0, 120) + ']'); }
}

console.log('── A. 继承链（issubclass）──');
T('A1 ZeroDivisionError ⊂ Exception', 'print(issubclass(ZeroDivisionError, Exception))', 'True');
T('A2 ZeroDivisionError ⊂ ArithmeticError', 'print(issubclass(ZeroDivisionError, ArithmeticError))', 'True');
T('A3 ArithmeticError ⊂ Exception', 'print(issubclass(ArithmeticError, Exception))', 'True');
T('A4 KeyError ⊂ LookupError', 'print(issubclass(KeyError, LookupError))', 'True');
T('A5 IndexError ⊂ LookupError', 'print(issubclass(IndexError, LookupError))', 'True');
T('A6 FileNotFoundError ⊂ OSError', 'print(issubclass(FileNotFoundError, OSError))', 'True');
T('A7 OSError ⊂ Exception', 'print(issubclass(OSError, Exception))', 'True');
T('A8 ModuleNotFoundError ⊂ ImportError', 'print(issubclass(ModuleNotFoundError, ImportError))', 'True');
T('A9 全部 ⊂ BaseException', 'print(issubclass(ZeroDivisionError, BaseException), issubclass(KeyError, BaseException))', 'True True');
T('A10 无关不匹配', 'print(issubclass(KeyError, ArithmeticError), issubclass(ValueError, LookupError))', 'False False');

console.log('── B. except 按真实 MRO 匹配 ──');
T('B1 1/0 → except Exception', 'try:\n    1/0\nexcept Exception as e:\n    print("CAUGHT", type(e).__name__)', 'CAUGHT ZeroDivisionError');
T('B2 1/0 → except ArithmeticError', 'try:\n    1/0\nexcept ArithmeticError:\n    print("ARITH-OK")', 'ARITH-OK');
T('B3 {}[k] → except LookupError', 'try:\n    {}["k"]\nexcept LookupError:\n    print("LOOKUP-OK")', 'LOOKUP-OK');
T('B4 [][3] → except Exception', 'try:\n    [][3]\nexcept Exception as e:\n    print("IDX", type(e).__name__)', 'IDX IndexError');
T('B5 except BaseException 兜底', 'try:\n    1/0\nexcept BaseException:\n    print("BE-OK")', 'BE-OK');
T('B6 不匹配不误捕', 'try:\n    1/0\nexcept ValueError:\n    print("WRONG")\nexcept ZeroDivisionError:\n    print("RIGHT")', 'RIGHT');
T('B7 isinstance 三连', 'try:\n    1/0\nexcept ZeroDivisionError as e:\n    print(isinstance(e, Exception), isinstance(e, ArithmeticError), isinstance(e, ZeroDivisionError))', 'True True True');
T('B8 isinstance 负例', 'try:\n    1/0\nexcept ZeroDivisionError as e:\n    print(isinstance(e, LookupError))', 'False');

console.log('── C. str/repr/args ──');
T('C1 ZeroDivisionError', 'try:\n    1/0\nexcept ZeroDivisionError as e:\n    print(str(e))', 'division by zero');
T('C2 IndexError', 'try:\n    [][1]\nexcept IndexError as e:\n    print(str(e))', 'list index out of range');
T('C3 KeyError 带引号', 'try:\n    {}["k"]\nexcept KeyError as e:\n    print(str(e), len(str(e)))', "'k' 3");
T('C4 repr 形态', 'try:\n    1/0\nexcept ZeroDivisionError as e:\n    print(repr(e))', "ZeroDivisionError('division by zero')");
T('C5 args 真元组', 'try:\n    1/0\nexcept ZeroDivisionError as e:\n    print(e.args, len(e.args))', "('division by zero',) 1");
T('C6 AttributeError 有文案', 'try:\n    (1).nope\nexcept Exception as e:\n    print(type(e).__name__, len(str(e)) > 0)', 'AttributeError True');

console.log('── D. __cause__ / __context__ ──');
T('D1 raise from 挂 cause', 'try:\n    try:\n        1/0\n    except Exception as e:\n        raise ValueError("wrap") from e\nexcept ValueError as e2:\n    print(type(e2.__cause__).__name__, str(e2.__cause__))', 'ZeroDivisionError division by zero');
T('D2 __suppress_context__', 'try:\n    try:\n        1/0\n    except Exception as e:\n        raise ValueError("w") from e\nexcept ValueError as e2:\n    print(e2.__suppress_context__)', 'True');
T('D3 无 cause 读 None', 'try:\n    1/0\nexcept Exception as e:\n    print(e.__cause__)', 'None');

console.log('── E. getattr 三参数 ──');
T('E1 异常上取 __cause__', 'try:\n    1/0\nexcept Exception as e:\n    print(getattr(e, "__cause__", "DEF"))', 'None');
T('E2 异常上取不存在属性', 'try:\n    1/0\nexcept Exception as e:\n    print(getattr(e, "nosuchattr", "DEF"))', 'DEF');
T('E3 普通对象默认值', 'print(getattr(42, "nope", "DEF"))', 'DEF');
T('E4 无默认值仍抛', 'try:\n    getattr(42, "nope")\nexcept AttributeError:\n    print("AE-OK")', 'AE-OK');

console.log('── F. 防回退 ──');
T('F1 自定义异常', 'class MyErr(Exception):\n    pass\ntry:\n    raise MyErr("boom")\nexcept MyErr as e:\n    print(str(e), isinstance(e, Exception))', 'boom True');
T('F2 自定义被 except Exception 捕', 'class MyErr(Exception):\n    pass\ntry:\n    raise MyErr("x")\nexcept Exception as e:\n    print("CAUGHT", type(e).__name__)', 'CAUGHT MyErr');
T('F3 元组捕获', 'try:\n    int("x")\nexcept (ValueError, KeyError) as e:\n    print("TUPLE-OK", type(e).__name__)', 'TUPLE-OK ValueError');
T('F4 嵌套 try 顺序', 'try:\n    try:\n        raise ValueError("in")\n    except ValueError:\n        print("INNER")\n        raise KeyError("out")\nexcept KeyError:\n    print("OUTER")', 'INNER\nOUTER');
T('F5 finally 顺序', 'try:\n    try:\n        1/0\n    finally:\n        print("FIN")\nexcept ZeroDivisionError:\n    print("CATCH")', 'FIN\nCATCH');
T('F6 裸重抛', 'try:\n    try:\n        1/0\n    except ZeroDivisionError:\n        raise\nexcept ZeroDivisionError as e:\n    print("RERAISE", str(e))', 'RERAISE division by zero');
TThrows('F7 未捕获异常给 traceback', '1/0', 'ZeroDivisionError');

console.log('── G. 类对象 dunder ──');
T('G1 type(e).__name__', 'try:\n    1/0\nexcept Exception as e:\n    print(type(e).__name__)', 'ZeroDivisionError');
T('G2 内置类 __name__', 'print(ZeroDivisionError.__name__, int.__name__)', 'ZeroDivisionError int');
T('G3 __mro__ 真实链', 'print(len(ZeroDivisionError.__mro__) >= 3)', 'True');
T('G4 __bases__', 'print(len(ZeroDivisionError.__bases__))', '1');
T('G5 __dict__ 可 in', 'print("__init__" in ZeroDivisionError.__dict__)', 'True');

console.log('════════════════════════════');
console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);
