// Test SamPy Python Interpreter
var { SamPy } = require('./sampy.js');

var pass = 0, fail = 0;
function assert(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg); }
  else { fail++; console.log('  ❌ ' + msg); }
}

function pyTest(code, expectedStdout, name) {
  var py = new SamPy();
  try {
    var result = py.run(code);
    var actual = result.stdout.trim();
    var expected = expectedStdout.trim();
    if (actual === expected) {
      pass++;
      console.log('  ✅ ' + name);
    } else {
      fail++;
      console.log('  ❌ ' + name);
      console.log('    Expected: ' + JSON.stringify(expected));
      console.log('    Got:      ' + JSON.stringify(actual));
    }
  } catch (e) {
    fail++;
    console.log('  ❌ ' + name + ' (ERROR: ' + e.message + ')');
  }
}

console.log('═══════════════════════════════════════════');
console.log('TEST SUITE — SamPy Python Interpreter');
console.log('═══════════════════════════════════════════\n');

// ── Test 1: Basic print ──
console.log('[Test 1] Basic print');
pyTest("print('Hello, World!')", 'Hello, World!', 'Simple string print');
pyTest("print(42)", '42', 'Integer print');
pyTest("print(3.14)", '3.14', 'Float print');
pyTest("print(True)", 'True', 'Boolean True');
pyTest("print(None)", 'None', 'None print');
pyTest("print('a', 'b', 'c')", 'a b c', 'Multiple args');

// ── Test 2: Variables ──
console.log('\n[Test 2] Variables');
pyTest("x = 10\nprint(x)", '10', 'Integer variable');
pyTest("x = 'hello'\nprint(x)", 'hello', 'String variable');
pyTest("x = 5\ny = 3\nprint(x + y)", '8', 'Addition');
pyTest("x = 5\ny = 3\nprint(x - y)", '2', 'Subtraction');
pyTest("x = 5\ny = 3\nprint(x * y)", '15', 'Multiplication');
pyTest("x = 10\ny = 3\nprint(x / y)", '3.3333333333333335', 'Division');
pyTest("x = 10\ny = 3\nprint(x % y)", '1', 'Modulo');
pyTest("x = 2\nprint(x ** 10)", '1024', 'Power');
pyTest("x = 17\nprint(x // 5)", '3', 'Floor division');

// ── Test 3: Strings ──
console.log('\n[Test 3] Strings');
pyTest("s = 'Hello'\nprint(s.upper())", 'HELLO', 'String upper');
pyTest("s = 'Hello'\nprint(s.lower())", 'hello', 'String lower');
pyTest("s = '  hi  '\nprint(s.strip())", 'hi', 'String strip');
pyTest("s = 'a,b,c'\nprint(s.split(','))", "['a', 'b', 'c']", 'String split');
pyTest("s = 'Hello'\nprint(len(s))", '5', 'String len');
pyTest("s = 'Hello'\nprint(s[0])", 'H', 'String index');
pyTest("s = 'Hello'\nprint(s.replace('l', 'L'))", 'HeLLo', 'String replace');
pyTest("print('Hello' + ' ' + 'World')", 'Hello World', 'String concatenation');
pyTest("print('ab' * 3)", 'ababab', 'String repeat');

// ── Test 4: Lists ──
console.log('\n[Test 4] Lists');
pyTest("x = [1, 2, 3]\nprint(x)", '[1, 2, 3]', 'List literal');
pyTest("x = [1, 2, 3]\nprint(len(x))", '3', 'List len');
pyTest("x = [1, 2, 3]\nprint(x[0])", '1', 'List index');
pyTest("x = [1, 2, 3]\nx.append(4)\nprint(x)", '[1, 2, 3, 4]', 'List append');
pyTest("x = [3, 1, 2]\nx.sort()\nprint(x)", '[1, 2, 3]', 'List sort');
pyTest("x = [1, 2, 3]\nprint(sum(x))", '6', 'List sum');
pyTest("x = [1, 2, 3]\nprint(max(x))", '3', 'List max');
pyTest("x = [1, 2, 3]\nprint(min(x))", '1', 'List min');
pyTest("x = [1, 2] + [3, 4]\nprint(x)", '[1, 2, 3, 4]', 'List concat');

// ── Test 5: Dicts ──
console.log('\n[Test 5] Dicts');
pyTest("d = {'a': 1, 'b': 2}\nprint(d['a'])", '1', 'Dict access');
pyTest("d = {'a': 1, 'b': 2}\nprint(len(d))", '2', 'Dict len');
pyTest("d = {'a': 1, 'b': 2}\nprint(d.get('c', 99))", '99', 'Dict get default');
pyTest("d = {'a': 1}\nd['b'] = 2\nprint(d)", "{'a': 1, 'b': 2}", 'Dict add key');
pyTest("d = {'a': 1, 'b': 2}\nprint(sorted(d.keys()))", "['a', 'b']", 'Dict keys sorted');

// ── Test 6: If/elif/else ──
console.log('\n[Test 6] Conditionals');
pyTest("x = 5\nif x > 3:\n    print('big')\nelse:\n    print('small')", 'big', 'If true');
pyTest("x = 1\nif x > 3:\n    print('big')\nelse:\n    print('small')", 'small', 'If false');
pyTest("x = 5\nif x > 10:\n    print('a')\nelif x > 3:\n    print('b')\nelse:\n    print('c')", 'b', 'Elif branch');
pyTest("x = 1\nif x > 10:\n    print('a')\nelif x > 3:\n    print('b')\nelse:\n    print('c')", 'c', 'Else branch');

// ── Test 7: For loops ──
console.log('\n[Test 7] For loops');
pyTest("for i in range(5):\n    print(i)", '0\n1\n2\n3\n4', 'For range');
pyTest("for i in range(1, 4):\n    print(i)", '1\n2\n3', 'For range start/stop');
pyTest("for i in range(0, 10, 2):\n    print(i)", '0\n2\n4\n6\n8', 'For range step');
pyTest("for x in [10, 20, 30]:\n    print(x)", '10\n20\n30', 'For list');
pyTest("for c in 'abc':\n    print(c)", 'a\nb\nc', 'For string');

// ── Test 8: While loops ──
console.log('\n[Test 8] While loops');
pyTest("i = 0\nwhile i < 3:\n    print(i)\n    i += 1", '0\n1\n2', 'While loop');
pyTest("i = 0\nwhile True:\n    if i >= 3:\n        break\n    print(i)\n    i += 1", '0\n1\n2', 'While break');
pyTest("for i in range(5):\n    if i == 2:\n        continue\n    print(i)", '0\n1\n3\n4', 'Continue');

// ── Test 9: Functions ──
console.log('\n[Test 9] Functions');
pyTest("def add(a, b):\n    return a + b\nprint(add(3, 4))", '7', 'Function add');
pyTest("def greet(name):\n    return 'Hello, ' + name\nprint(greet('World'))", 'Hello, World', 'Function string');
pyTest("def fib(n):\n    if n <= 1:\n        return n\n    return fib(n-1) + fib(n-2)\nprint(fib(10))", '55', 'Recursive fibonacci');
pyTest("def factorial(n):\n    if n <= 1:\n        return 1\n    return n * factorial(n-1)\nprint(factorial(5))", '120', 'Recursive factorial');
pyTest("def square(x):\n    return x * x\nresults = [square(i) for i in range(4)]\nprint(results)", '[0, 1, 4, 9]', 'Wait, list comprehension not supported yet');

// Fix: list comprehension is not supported, use explicit loop
pyTest("def square(x):\n    return x * x\nresults = []\nfor i in range(4):\n    results.append(square(i))\nprint(results)", '[0, 1, 4, 9]', 'Function in loop');

// ── Test 10: Built-in functions ──
console.log('\n[Test 10] Built-in functions');
pyTest("print(abs(-5))", '5', 'abs');
pyTest("print(round(3.7))", '4', 'round');
pyTest("print(sorted([3, 1, 2]))", '[1, 2, 3]', 'sorted');
pyTest("print(list(range(3)))", '[0, 1, 2]', 'list range');
pyTest("print(str(42))", '42', 'str()');
pyTest("print(int('42'))", '42', 'int()');
pyTest("print(type(42))", 'int', 'type int');
pyTest("print(type('hello'))", 'str', 'type str');
pyTest("print(type([1,2]))", 'list', 'type list');
pyTest("print(sum([1, 2, 3, 4, 5]))", '15', 'sum');
pyTest("print(max(1, 5, 3))", '5', 'max variadic');
pyTest("print(min([5, 1, 3]))", '1', 'min list');

// ── Test 11: Nested data structures ──
console.log('\n[Test 11] Nested data');
pyTest("matrix = [[1, 2], [3, 4]]\nprint(matrix[0][1])", '2', '2D list access');
pyTest("d = {'list': [1, 2, 3]}\nprint(d['list'][1])", '2', 'Dict of lists');

// ── Test 12: String formatting ──
console.log('\n[Test 12] String formatting');
pyTest("name = 'World'\nprint('Hello, {}!'.format(name))", 'Hello, World!', 'String format');
pyTest("x = 42\nprint('Value: {}'.format(x))", 'Value: 42', 'String format number');

// ── Test 13: Boolean operations ──
console.log('\n[Test 13] Boolean operations');
pyTest("print(True and False)", 'False', 'and');
pyTest("print(True or False)", 'True', 'or');
pyTest("print(not True)", 'False', 'not');
pyTest("x = 5\nprint(x > 3 and x < 10)", 'True', 'Chained comparison');

// ── Test 14: Enumerate ──
console.log('\n[Test 14] Enumerate');
pyTest("for i, x in enumerate(['a', 'b']):\n    print(i, x)", '0 a\n1 b', 'enumerate');

// ── Summary ──
console.log('\n═══════════════════════════════════════════');
console.log('SUMMARY: ' + pass + ' passed, ' + fail + ' failed');
console.log('═══════════════════════════════════════════');
process.exit(fail > 0 ? 1 : 0);
