var { SamGoCompiler } = require('./samgo-compiler.cjs');
var c = new SamGoCompiler();

var tests = [
  ['Simple print', 'package main\nimport "fmt"\nfunc main() {\n  fmt.Println("Hello!")\n}'],
  ['Variables', 'package main\nimport "fmt"\nfunc main() {\n  x := 42\n  fmt.Println(x)\n}'],
  ['If/else', 'package main\nimport "fmt"\nfunc main() {\n  x := 10\n  if x > 5 {\n    fmt.Println("big")\n  } else {\n    fmt.Println("small")\n  }\n}'],
  ['For loop', 'package main\nimport "fmt"\nfunc main() {\n  for i := 0; i < 3; i++ {\n    fmt.Println("loop")\n  }\n}'],
  ['Arithmetic', 'package main\nimport "fmt"\nfunc main() {\n  x := 3\n  y := 4\n  fmt.Println(x + y)\n}'],
  ['Struct decl', 'package main\nimport "fmt"\ntype Point struct {\n  X int\n  Y int\n}\nfunc main() {\n  fmt.Println("struct ok")\n}'],
  ['Len string', 'package main\nimport "fmt"\nfunc main() {\n  s := "hello"\n  fmt.Println(len(s))\n}'],
  ['Nested if', 'package main\nimport "fmt"\nfunc main() {\n  x := 5\n  if x > 0 {\n    if x > 3 {\n      fmt.Println("big positive")\n    } else {\n      fmt.Println("small positive")\n    }\n  } else {\n    fmt.Println("zero or neg")\n  }\n}'],
  ['Sum 1..10', 'package main\nimport "fmt"\nfunc main() {\n  sum := 0\n  for i := 1; i <= 10; i++ {\n    sum += i\n  }\n  fmt.Println(sum)\n}'],
  ['Linux ELF', 'package main\nimport "fmt"\nfunc main() {\n  fmt.Println("Linux!")\n}'],
];

var pass = 0, fail = 0;
for (var i = 0; i < tests.length; i++) {
  var name = tests[i][0];
  var src = tests[i][1];
  var target = name === 'Linux ELF' ? 'linux' : 'windows';
  try {
    var r = c.compile(src, target);
    if (r.ok) {
      console.log('PASS ' + name + ' (' + r.size + ' bytes)');
      pass++;
    } else {
      console.log('FAIL ' + name + ': ' + r.error);
      fail++;
    }
  } catch(e) {
    console.log('FAIL ' + name + ': ' + e.message);
    fail++;
  }
}
console.log('\n' + pass + '/' + (pass+fail) + ' passed');
