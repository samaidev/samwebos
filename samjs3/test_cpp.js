/* SamJS C++ 引擎自动化测试 — node test_cpp.js */
'use strict';
const fs = require('fs');
eval(fs.readFileSync(__dirname + '/cpp.js', 'utf8'));
let pass = 0, fail = 0;
const fails = [];
function T(name, code, expect, stdin){
  const cap = [];
  return Cpp.run({code, out: (s) => cap.push(s), stdin: stdin || ''}).then((r) => {
    const out = cap.join('');
    let ok;
    if(expect === '__FAIL__') ok = !r.ok;
    else ok = r.ok && (!expect || out.includes(expect));
    if(ok){ pass++; console.log('ok  ', name); }
    else {
      fail++;
      fails.push(name);
      console.log('FAIL', name, '::', (r.error || '').split('\n').slice(-2).join(' ').slice(0, 110), 'OUT:' + JSON.stringify(out.slice(0, 100)));
    }
  });
}
const tests = [
  ['基础/整数除法', '#include <iostream>\nusing namespace std;\nint main() {\n\tcout << 7 / 2 << " " << 7 % 3 << " " << 2 + 3 * 4 << endl;\n\treturn 0;\n}', '3 1 14'],
  ['类+构造+方法', '#include <iostream>\nusing namespace std;\nclass Rect {\npublic:\n\tint w, h;\n\tRect(int ww, int hh) { w = ww; h = hh; }\n\tint area() { return w * h; }\n};\nint main() {\n\tRect r(3, 4);\n\tcout << r.area() << endl;\n\treturn 0;\n}', '12'],
  ['成员初始化列表', '#include <iostream>\nusing namespace std;\nclass P {\npublic:\n\tint x, y;\n\tP(int a, int b) : x(a), y(b) {}\n};\nint main() {\n\tP p(10, 20);\n\tcout << p.x + p.y << endl;\n}', '30'],
  ['继承+虚函数+多态', '#include <iostream>\nusing namespace std;\nclass Shape {\npublic:\n\tvirtual int area() { return 0; }\n};\nclass Circle : public Shape {\npublic:\n\tint r;\n\tCircle(int rr) : r(rr) {}\n\tint area() { return 3 * r * r; }\n};\nclass Square : public Shape {\npublic:\n\tint s;\n\tSquare(int ss) : s(ss) {}\n\tint area() { return s * s; }\n};\nint main() {\n\tShape* arr[2];\n\tCircle c(1);\n\tSquare q(5);\n\tarr[0] = &c;\n\tarr[1] = &q;\n\tfor (int i = 0; i < 2; i++) cout << arr[i]->area() << " ";\n\tcout << endl;\n\treturn 0;\n}', '3 25'],
  ['异常 throw/catch', '#include <iostream>\n#include <stdexcept>\nusing namespace std;\nint safeDiv(int a, int b) {\n\tif (b == 0) throw "div by zero";\n\treturn a / b;\n}\nint main() {\n\tcout << safeDiv(10, 2) << endl;\n\ttry {\n\t\tsafeDiv(1, 0);\n\t} catch (const char* msg) {\n\t\tcout << "caught: " << msg << endl;\n\t}\n\treturn 0;\n}', '5\ncaught: div by zero'],
  ['异常自定义类', '#include <iostream>\nusing namespace std;\nclass MyErr {\npublic:\n\tstring msg;\n\tMyErr(string m) : msg(m) {}\n\tstring what() { return msg; }\n};\nint main() {\n\ttry {\n\t\tthrow MyErr("boom");\n\t} catch (MyErr& e) {\n\t\tcout << "got " << e.what() << endl;\n\t}\n\treturn 0;\n}', 'got boom'],
  ['引用参数 swap', '#include <iostream>\nusing namespace std;\nvoid swap(int& a, int& b) {\n\tint t = a;\n\ta = b;\n\tb = t;\n}\nint main() {\n\tint x = 1, y = 2;\n\tswap(x, y);\n\tcout << x << y << endl;\n\treturn 0;\n}', '21'],
  ['vector+遍历', '#include <iostream>\n#include <vector>\nusing namespace std;\nint main() {\n\tvector<int> v;\n\tv.push_back(5);\n\tv.push_back(3);\n\tv.push_back(8);\n\tcout << v.size() << " " << v[0] << " " << v.back() << endl;\n\tfor (int x : v) cout << x;\n\tcout << endl;\n\treturn 0;\n}', '3 5 8'],
  ['vector排序/引用修改', '#include <iostream>\n#include <vector>\n#include <algorithm>\nusing namespace std;\nint main() {\n\tvector<int> v;\n\tv.push_back(3);\n\tv.push_back(1);\n\tv.push_back(2);\n\tsort(v.begin(), v.end());\n\tfor (int& x : v) cout << x;\n\tcout << endl;\n\tfor (auto& x : v) x = x * 10;\n\tcout << v[1] << endl;\n\treturn 0;\n}', '123\n20'],
  ['map/迭代', '#include <iostream>\n#include <map>\n#include <string>\nusing namespace std;\nint main() {\n\tmap<string, int> ages;\n\tages["sam"] = 3;\n\tages["bot"] = 7;\n\tcout << ages.size() << " " << ages["sam"] << " " << ages.count("nope") << endl;\n\tfor (auto p : ages) cout << p.first << ":" << p.second << " ";\n\tcout << endl;\n\treturn 0;\n}', '2 3 0'],
  ['set+string方法', '#include <iostream>\n#include <set>\n#include <string>\nusing namespace std;\nint main() {\n\tset<int> s;\n\ts.insert(3);\n\ts.insert(1);\n\ts.insert(3);\n\tcout << s.size() << " " << s.count(3) << " " << s.count(9) << endl;\n\tstring str = "Hello World";\n\tcout << str.size() << " " << str.substr(0, 5) << " " << (str.find("World") == 6) << endl;\n\treturn 0;\n}', '2 1 0'],
  ['栈/队列', '#include <iostream>\n#include <stack>\n#include <queue>\nusing namespace std;\nint main() {\n\tstack<int> st;\n\tst.push(1);\n\tst.push(2);\n\tst.push(3);\n\tcout << st.top() << " ";\n\tst.pop();\n\tcout << st.top() << " " << st.size() << endl;\n\tqueue<string> q;\n\tq.push("a");\n\tq.push("b");\n\tcout << q.front() << q.back() << endl;\n\treturn 0;\n}', '3 2 2'],
  ['递归/函数', '#include <iostream>\nusing namespace std;\nint fib(int n) {\n\tif (n < 2) return n;\n\treturn fib(n - 1) + fib(n - 2);\n}\nint main() {\n\tcout << fib(10) << endl;\n\treturn 0;\n}', '55'],
  ['lambda+algorithm', '#include <iostream>\n#include <vector>\n#include <algorithm>\nusing namespace std;\nint main() {\n\tvector<int> v;\n\tv.push_back(4);\n\tv.push_back(1);\n\tv.push_back(3);\n\tsort(v.begin(), v.end(), [](int a, int b) { return a > b; });\n\tcout << v[0] << v[1] << v[2] << endl;\n\tint sum = 0;\n\tfor (int x : v) sum += x;\n\tcout << sum << endl;\n\treturn 0;\n}', '431\n8'],
  ['pair/模板函数', '#include <iostream>\n#include <utility>\n#include <string>\nusing namespace std;\ntemplate <typename T>\nT myMax(T a, T b) {\n\treturn a > b ? a : b;\n}\nint main() {\n\tpair<string, int> p = make_pair("age", 3);\n\tcout << p.first << "=" << p.second << endl;\n\tcout << myMax(3, 7) << " " << myMax(1.5, 2.5) << endl;\n\treturn 0;\n}', 'age=3\n7 2.5'],
  ['模板类', '#include <iostream>\nusing namespace std;\ntemplate <typename T>\nclass Box {\npublic:\n\tT val;\n\tBox(T v) : val(v) {}\n\tT get() { return val; }\n};\nint main() {\n\tBox<int> b(42);\n\tBox<string> s("hi");\n\tcout << b.get() << " " << s.get() << endl;\n\treturn 0;\n}', '42 hi'],
  ['while/do-while/switch', '#include <iostream>\nusing namespace std;\nint main() {\n\tint i = 0;\n\twhile (i < 3) i++;\n\tcout << i << endl;\n\tint j = 5;\n\tdo { j--; } while (j > 3);\n\tcout << j << endl;\n\tfor (int k = 1; k <= 3; k++) {\n\t\tswitch (k) {\n\t\t\tcase 1: cout << "one "; break;\n\t\t\tcase 2: cout << "two "; break;\n\t\t\tdefault: cout << "many "; break;\n\t\t}\n\t}\n\tcout << endl;\n\treturn 0;\n}', '3\n3'],
  ['类静态成员', '#include <iostream>\nusing namespace std;\nclass Counter {\npublic:\n\tstatic int count;\n\tCounter() { count++; }\n};\nint Counter::count = 0;\nint main() {\n\tCounter a;\n\tCounter b;\n\tCounter c;\n\tcout << Counter::count << endl;\n\treturn 0;\n}', '3'],
  ['运算符重载', '#include <iostream>\nusing namespace std;\nclass V {\npublic:\n\tint x;\n\tV(int xx) : x(xx) {}\n\tV operator+(V other) { return V(x + other.x); }\n\tbool operator<(V other) { return x < other.x; }\n};\nint main() {\n\tV a(1), b(2);\n\tV c = a + b;\n\tcout << c.x << " " << (a < b) << endl;\n\treturn 0;\n}', '3 1'],
  ['cin输入/字符串流', '#include <iostream>\n#include <string>\nusing namespace std;\nint main() {\n\tint n;\n\tstring name;\n\tcin >> n >> name;\n\tcout << name << " got " << n << endl;\n\treturn 0;\n}', 'sam got 42', '42 sam\n'],
  ['析构顺序', '#include <iostream>\n#include <string>\nusing namespace std;\nclass Logger {\npublic:\n\tstring name;\n\tLogger(string n) : name(n) { cout << "ctor " << n << endl; }\n\t~Logger() { cout << "dtor " << name << endl; }\n};\nint main() {\n\tLogger a("first");\n\tLogger b("second");\n\tcout << "mid" << endl;\n\treturn 0;\n}', 'mid'],
  ['异常栈展开', '#include <iostream>\n#include <string>\nusing namespace std;\nclass Guard {\npublic:\n\tstring tag;\n\tGuard(string t) : tag(t) {}\n\t~Guard() { cout << "cleanup " << tag << endl; }\n};\nvoid risky() {\n\tGuard g("in-risky");\n\tthrow 42;\n}\nint main() {\n\ttry {\n\t\trisky();\n\t} catch (int code) {\n\t\tcout << "caught " << code << endl;\n\t}\n\treturn 0;\n}', 'cleanup in-risky\ncaught 42'],
  ['const/引用返回/嵌套容器', '#include <iostream>\n#include <vector>\nusing namespace std;\nint main() {\n\tvector<vector<int>> grid;\n\tvector<int> r0;\n\tr0.push_back(1);\n\tr0.push_back(2);\n\tvector<int> r1;\n\tr1.push_back(3);\n\tr1.push_back(4);\n\tgrid.push_back(r0);\n\tgrid.push_back(r1);\n\tcout << grid[1][0] + grid[0][1] << endl;\n\tcout << grid.size() << " " << grid[0].size() << endl;\n\treturn 0;\n}', '5\n2 2'],
  ['cout格式/fixed', '#include <iostream>\n#include <iomanip>\nusing namespace std;\nint main() {\n\tdouble pi = 3.14159265;\n\tcout << pi << endl;\n\tcout << fixed << setprecision(2) << pi << endl;\n\tcout << true << " " << false << endl;\n\treturn 0;\n}', '3.14159\n3.14\n1 0'],
  ['指针new/delete', '#include <iostream>\nusing namespace std;\nint main() {\n\tint* p = new int(42);\n\tcout << *p << endl;\n\t*p = 99;\n\tcout << *p << endl;\n\tdelete p;\n\treturn 0;\n}', '42\n99'],
  ['未捕获异常退出', '#include <iostream>\nusing namespace std;\nint main() {\n\tcout << "before" << endl;\n\tthrow "fatal";\n\treturn 0;\n}', '__FAIL__'],
  ['整型溢出/类型转换', '#include <iostream>\nusing namespace std;\nint main() {\n\tdouble d = 5.9;\n\tint i = (int)d;\n\tcout << i << " " << (int)(3.99) << " " << static_cast<int>(2.7) << endl;\n\treturn 0;\n}', '5 3 2'],
];
(async () => {
  for(const [n, c, e, sin] of tests) {
      await T(n, c, e, sin);
  }
  console.log('==== C++ 测试汇总:', pass, '通过,', fail, '失败 ====');
  if(fails.length) console.log('失败项:', fails.join(' | '));
})();
