/* SamJS Go 引擎自动化测试 — node test_go.js */
'use strict';
const fs = require('fs');
eval(fs.readFileSync(__dirname + '/go.js', 'utf8'));
let pass = 0, fail = 0;
const fails = [];
function T(name, code, expect){
  const cap = [];
  return Promise.race([
    Go3.run({code, out: (s) => cap.push(s)}),
    new Promise((res) => setTimeout(() => res({ok: false, error: 'TIMEOUT(8s)', __to: true}), 8000)),
  ]).then((r) => {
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
  ['struct方法', 'package main\nimport "fmt"\ntype Rect struct {\n\tw, h float64\n}\nfunc (r Rect) Area() float64 {\n\treturn r.w * r.h\n}\nfunc main() {\n\tr := Rect{w: 3, h: 4}\n\tfmt.Println(r.Area())\n}', '12'],
  ['指针接收者', 'package main\nimport "fmt"\ntype Counter struct { n int }\nfunc (c *Counter) Inc() { c.n++ }\nfunc main() {\n\tc := Counter{n: 41}\n\tc.Inc()\n\tfmt.Println(c.n)\n}', '42'],
  ['多返回值', 'package main\nimport "fmt"\nfunc divmod(a, b int) (int, int) { return a / b, a % b }\nfunc main() {\n\tq, r := divmod(17, 5)\n\tfmt.Println(q, r)\n}', '3 2'],
  ['slice操作', 'package main\nimport "fmt"\nfunc main() {\n\ts := make([]int, 0)\n\ts = append(s, 1)\n\ts = append(s, 2, 3)\n\tfmt.Println(s, len(s))\n\tfmt.Println(s[1:])\n}', '[1 2 3] 3'],
  ['goroutine+channel', 'package main\nimport "fmt"\nfunc worker(ch chan int, done chan bool) {\n\tx := <-ch\n\tdone <- x * 2\n}\nfunc main() {\n\tch := make(chan int)\n\tdone := make(chan bool)\n\tgo worker(ch, done)\n\tch <- 21\n\tresult := <-done\n\tfmt.Println(result)\n}', '42'],
  ['WaitGroup', 'package main\nimport (\n\t"fmt"\n\t"sync"\n)\nfunc main() {\n\tvar wg sync.WaitGroup\n\tresults := make([]int, 3)\n\tfor i := 0; i < 3; i++ {\n\t\twg.Add(1)\n\t\tgo func(idx int) {\n\t\t\tdefer wg.Done()\n\t\t\tresults[idx] = idx * 10\n\t\t}(i)\n\t}\n\twg.Wait()\n\tfmt.Println(results)\n}', '[0 10 20]'],
  ['panic/recover', 'package main\nimport "fmt"\nfunc safeDiv(a, b int) int {\n\tdefer func() {\n\t\tif r := recover(); r != nil {\n\t\t\tfmt.Println("recovered")\n\t\t}\n\t}()\n\tif b == 0 {\n\t\tpanic("div0")\n\t}\n\treturn a / b\n}\nfunc main() {\n\tfmt.Println(safeDiv(10, 2))\n\tsafeDiv(1, 0)\n\tfmt.Println("after")\n}', 'recovered'],
  ['panic未恢复', 'package main\nfunc main() {\n\tpanic("boom")\n}', '__FAIL__'],
  ['error接口', 'package main\nimport (\n\t"errors"\n\t"fmt"\n)\nfunc check(n int) error {\n\tif n < 0 {\n\t\treturn errors.New("negative")\n\t}\n\treturn nil\n}\nfunc main() {\n\te1 := check(5)\n\te2 := check(-1)\n\tfmt.Println(e1 == nil, e2)\n}', 'true negative'],
  ['strings包', 'package main\nimport (\n\t"fmt"\n\t"strings"\n)\nfunc main() {\n\ts := "Hello,World,Go"\n\tparts := strings.Split(s, ",")\n\tfmt.Println(len(parts), strings.Join(parts, "-"), strings.ToUpper(parts[0]))\n\tfmt.Println(strings.Contains(s, "World"), strings.Fields("a  b c"))\n}', 'Hello-World-Go'],
  ['strconv', 'package main\nimport (\n\t"fmt"\n\t"strconv"\n)\nfunc main() {\n\tn, err := strconv.Atoi("42")\n\tfmt.Println(n, err, strconv.Itoa(7))\n\tbad, err2 := strconv.Atoi("xyz")\n\tfmt.Println(bad, err2 != nil)\n}', '42 <nil> 7'],
  ['sort+math', 'package main\nimport (\n\t"fmt"\n\t"math"\n\t"sort"\n)\nfunc main() {\n\tnums := []int{3, 1, 2}\n\tsort.Ints(nums)\n\tfmt.Println(nums, math.Sqrt(16), math.Max(3, 7))\n}', '[1 2 3] 4 7'],
  ['type switch', 'package main\nimport "fmt"\nfunc describe(x interface{}) {\n\tswitch v := x.(type) {\n\tcase int:\n\t\tfmt.Println("int", v)\n\tcase string:\n\t\tfmt.Println("string", v)\n\tdefault:\n\t\tfmt.Println("other")\n\t}\n}\nfunc main() {\n\tdescribe(42)\n\tdescribe("hi")\n\tdescribe(1.5)\n}', 'int 42'],
  ['goroutine闭包', 'package main\nimport "fmt"\nfunc main() {\n\tch := make(chan int, 3)\n\tfor i := 1; i <= 3; i++ {\n\t\tgo func(n int) {\n\t\t\tch <- n * n\n\t\t}(i)\n\t}\n\ta, b, c := <-ch, <-ch, <-ch\n\tfmt.Println(a + b + c)\n}', '14'],
  ['fmt格式化', 'package main\nimport "fmt"\nfunc main() {\n\tfmt.Printf("%s is %d years\\n", "Sam", 3)\n\tfmt.Printf("%.2f\\n", 3.14159)\n\tfmt.Println(fmt.Sprintf("x=%d", 7))\n\tfmt.Printf("%v %v\\n", []int{1, 2}, map[string]int{"a": 1})\n}', 'Sam is 3 years'],
  ['递归fib', 'package main\nimport "fmt"\nfunc fib(n int) int {\n\tif n < 2 { return n }\n\treturn fib(n-1) + fib(n-2)\n}\nfunc main() {\n\tfmt.Println(fib(10))\n}', '55'],
  ['range string', 'package main\nimport "fmt"\nfunc main() {\n\tfor i, c := range "abc" {\n\t\tfmt.Println(i, c)\n\t}\n}', '0 97'],
  ['select', 'package main\nimport "fmt"\nfunc main() {\n\tch := make(chan int, 1)\n\tch <- 7\n\tselect {\n\tcase v := <-ch:\n\t\tfmt.Println("got", v)\n\tdefault:\n\t\tfmt.Println("none")\n\t}\n\tselect {\n\tcase v := <-ch:\n\t\tfmt.Println("got", v)\n\tdefault:\n\t\tfmt.Println("none")\n\t}\n}', 'got 7\nnone\n'],
  ['Stringer接口', 'package main\nimport "fmt"\ntype Person struct { Name string }\nfunc (p Person) String() string {\n\treturn "Person(" + p.Name + ")"\n}\nfunc main() {\n\tfmt.Println(Person{Name: "Sam"})\n}', 'Person(Sam)'],
  ['map遍历/删除', 'package main\nimport "fmt"\nfunc main() {\n\tm := map[string]int{"x": 1, "y": 2}\n\tdelete(m, "x")\n\tm["z"] = 9\n\tfmt.Println(len(m), m["y"], m["x"])\n}', '2 2 0'],
  ['switch传统', 'package main\nimport "fmt"\nfunc main() {\n\tfor i := 1; i <= 4; i++ {\n\t\tswitch i {\n\t\tcase 1:\n\t\t\tfmt.Println("one")\n\t\tcase 2, 3:\n\t\t\tfmt.Println("two-or-three")\n\t\tdefault:\n\t\t\tfmt.Println("many")\n\t\t}\n\t}\n}', 'two-or-three'],
  ['if-init/for死锁检测', 'package main\nfunc main() {\n\tif n := 5; n > 3 {\n\t\t_ = n\n\t}\n\tch := make(chan int)\n\t<-ch\n}', '__FAIL__'],
  ['切片多维/数组', 'package main\nimport "fmt"\nfunc main() {\n\tgrid := make([][]int, 2)\n\tfor i := range grid {\n\t\tgrid[i] = make([]int, 3)\n\t\tfor j := range grid[i] {\n\t\t\tgrid[i][j] = i * 10 + j\n\t\t}\n\t}\n\tfmt.Println(grid[1][2], len(grid), len(grid[0]))\n}', '12 2 3'],
  ['defer顺序LIFO', 'package main\nimport "fmt"\nfunc main() {\n\tdefer fmt.Println(1)\n\tdefer fmt.Println(2)\n\tdefer fmt.Println(3)\n\tfmt.Println(0)\n}', '0'],
  ['指针swap', 'package main\nimport "fmt"\nfunc swap(a, b *int) {\n\tt := *a\n\t*a = *b\n\t*b = t\n}\nfunc main() {\n\tx, y := 1, 2\n\tswap(&x, &y)\n\tfmt.Println(x, y)\n}', '2 1'],
  ['变参函数', 'package main\nimport "fmt"\nfunc sum(nums ...int) int {\n\ttotal := 0\n\tfor _, n := range nums {\n\t\ttotal += n\n\t}\n\treturn total\n}\nfunc main() {\n\tfmt.Println(sum(1, 2, 3), sum(10, 20))\n}', '6 30'],
  ['接口duck typing', 'package main\nimport "fmt"\ntype Cat struct{}\nfunc (c Cat) Speak() string { return "meow" }\ntype Dog struct{}\nfunc (d Dog) Speak() string { return "woof" }\nfunc makeSound(s interface{ Speak() string }) {\n\tfmt.Println(s.Speak())\n}\nfunc main() {\n\tmakeSound(Cat{})\n\tmakeSound(Dog{})\n}', 'meow']
];
(async () => {
  for(const [n, c, e] of tests){ await T(n, c, e); await new Promise((res) => setTimeout(res, 30)); } // 排水: 让前例残留的 goroutine 定时器走完, 避免串扰
  console.log('==== GO 测试汇总:', pass, '通过,', fail, '失败 ====');
  if(fails.length) console.log('失败项:', fails.join(' | '));
})();
