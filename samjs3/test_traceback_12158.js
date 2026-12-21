/* 回归：traceback 行号（v1.21.58 同步自 sznm 小程序引擎）— node test_traceback_12158.js */
'use strict';
const fs = require('fs');
eval(fs.readFileSync(__dirname + '/py.js', 'utf8'));
let pass = 0, fail = 0;
function E(name, code, must){
  const cap = [];
  const r = Py.run({code, out: (s) => cap.push(s)});
  const txt = (r.error || '') + cap.join('');
  const ok = must.every(m => txt.includes(m));
  if(ok) pass++; else { fail++; console.log('FAIL', name, '::', JSON.stringify(txt.slice(0, 240))); }
}
E('顶层行号', 'a = 1\nb = 2\nc = a.foo\n', ['line 3, in <module>', 'c = a.foo', "AttributeError"]);
E('函数内行号', 'def f(x):\n    y = x + 1\n    return y.no()\n\nf(1)\n', ['line 3, in f', 'line 5, in <module>']);
E('多层调用栈', 'def a():\n    b()\n\ndef b():\n    c()\n\ndef c():\n    x = [][5]\n\na()\n',
  ['line 10, in <module>', 'line 2, in a', 'line 5, in b', 'line 8, in c', 'IndexError']);
E('raise 消息', 'x = 1\nif x:\n    raise ValueError("boom")\n', ['line 3, in <module>', 'ValueError: boom']);
E('语法错误行', 'x = 1\nif x\n    pass\n', ['line 2', 'if x', 'SyntaxError']);
E('numpy+切片', 'import numpy as np\nm = np.array([[1,2],[3,4]])\nprint(m[:,1].tolist())\n', ['[2, 4]']);
console.log('==== traceback 测试: ' + pass + ' 通过, ' + fail + ' 失败 ====');
process.exit(fail ? 1 : 0);
