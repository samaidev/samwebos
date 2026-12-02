# SamWebOS — 浏览器内 Alpine Linux 开发沙箱

> 🐧 自研 WASI Runtime + Python 解释器，在浏览器里真实编译和运行 Go / C / C++ / Python 程序，产出 Windows .exe / Linux ELF 原生二进制。

## ✨ 核心特性

### 🔥 真实编译，真实执行

| 语言 | 浏览器内执行 | 交叉编译产物 | 技术方案 |
|---|---|---|---|
| **Go** | ✅ 自研 WASI Runtime 执行 WASM | ✅ Windows .exe / Linux ELF | `GOOS=wasip1` 编译为 WASM |
| **C** | ✅ 自研 WASI Runtime 执行 WASM | ✅ Windows .exe / Linux ELF | wasi-sdk (clang) 编译为 WASM |
| **C++** | ✅ 自研 WASI Runtime 执行 WASM | ✅ Windows .exe / Linux ELF | wasi-sdk + libc++ 编译为 WASM |
| **Python** | ✅ 自研 SamPy 解释器直接执行 | N/A（解释型语言） | 36KB JS 实现的 Python 子集 |

### 🛠️ 全部自研，零外部依赖

- **SamWASI Runtime**（27KB）— 自研 WASI 实现，28 个系统调用，在 JS 中执行真实 WASM 二进制
- **SamPy Interpreter**（36KB）— 自研 Python 解释器，支持 print/变量/条件/循环/函数/递归/列表/字典/字符串方法
- **VirtualFS** — 内存虚拟文件系统
- **Shell** — 30+ 命令模拟器
- **VirtualBrowser** — Canvas 帧渲染虚拟浏览器
- **NetworkBridge** — 端口转发 + 出站策略 + 审计日志

### 📱 移动端友好

- 暖色日间主题（背景 `#FAF9F6`，主色 `#D97757`）
- 768px 响应式断点，侧栏抽屉 + 底部导航栏
- 输入框焦点保护（键盘弹出不会断开输入）

### 🤖 Agent API

支持 `window.SamWebOS` JavaScript API 和 `postMessage` 协议，供智能体控制操作：

```javascript
// 创建项目
SamWebOS.createProject('myapp');

// 写文件
SamWebOS.writeFile('/workspace/main.go', 'package main\nfunc main(){println("hi")}');

// 执行命令
SamWebOS.exec('go build');

// 读取文件
SamWebOS.readFile('/workspace/main.go');

// 打开虚拟浏览器
SamWebOS.openBrowser('https://example.com');

// 截图
SamWebOS.screenshot();

// 获取状态
SamWebOS.getState();
```

## 🚀 快速开始

### 方式一：直接下载使用

1. 前往 [Releases 页面](https://github.com/samaidev/samwebos/releases/latest)
2. 下载 `samwebos.html`
3. 用浏览器打开即可使用

### 方式二：从源码构建

```bash
git clone https://github.com/samaidev/samwebos.git
cd samwebos
open web-dev-vm.html   # macOS
# 或
xdg-open web-dev-vm.html  # Linux
# 或直接双击文件用浏览器打开
```

### 基本操作

1. **创建项目** — 在首页点击「New Project」，输入项目名
2. **进入 IDE** — 点击项目卡片进入开发环境
3. **编辑代码** — 左侧文件树选择文件，右侧编辑器修改代码
4. **终端操作** — 底部终端输入命令：
   - `help` — 查看所有命令
   - `ls` / `cd` / `cat` / `pwd` — 文件操作
   - `go build` / `go run` — Go 编译运行
   - `python3 app.py` — Python 执行
   - `gcc hello.c` — C 编译
   - `vbrowser` — 打开虚拟浏览器
5. **虚拟浏览器** — 点击工具栏浏览器图标，输入 URL 浏览页面
6. **快照管理** — 保存/恢复 VM 状态
7. **网络策略** — 配置出站规则、端口转发

## 🏗️ 架构

```
┌─────────────────────────────────────────────────┐
│                  浏览器 (单文件 HTML)             │
│  ┌───────────┐  ┌──────────┐  ┌──────────────┐ │
│  │  编辑器    │  │  终端    │  │ 虚拟浏览器    │ │
│  └─────┬─────┘  └────┬─────┘  └──────┬───────┘ │
│        │              │               │         │
│  ┌─────┴──────────────┴───────────────┴───────┐ │
│  │            Shell (30+ 命令)                 │ │
│  └─────┬──────────────┬───────────────┬───────┘ │
│        │              │               │         │
│  ┌─────┴─────┐  ┌─────┴─────┐  ┌─────┴───────┐ │
│  │ SamWASI   │  │  SamPy    │  │ VirtualFS   │ │
│  │ Runtime   │  │ Interpreter│  │             │ │
│  │ (WASM执行) │  │ (Python)  │  │             │ │
│  └─────┬─────┘  └───────────┘  └─────────────┘ │
│        │                                        │
│  ┌─────┴──────────────────────────────────────┐│
│  │          WebAssembly.instantiate()          ││
│  │     (浏览器原生 WASM 执行引擎)               ││
│  └─────────────────────────────────────────────┘│
└─────────────────────────────────────────────────┘

         CI Pipeline (GitHub Actions)
    ┌──────────────────────────────────┐
    │  Go source → GOOS=wasip1 → WASM  │
    │  C source  → wasi-sdk  → WASM    │
    │  C++ source → wasi-sdk → WASM    │
    │  Go/C/C++ → mingw/gcc → .exe/ELF│
    └──────────────────────────────────┘
```

## 🧪 测试

### SamWASI Runtime 测试

```bash
node test-samwasi.cjs
# 48 tests: VirtualFS, WASIHost, WasmInspector, WASIRunner, GoCompiler
```

### SamPy 解释器测试

```bash
node test-sampy.cjs
# 76 tests: print, variables, strings, lists, dicts, if/for/while, functions, builtins
```

### SamWebOS UI 测试

```bash
node test-samwasi.cjs  # Runtime + API tests
# 154 tests: EventBus, State, AlpineFS, Shell, VMManager, VirtualBrowser, NetworkBridge, Agent API
```

## 📦 CI/CD

### Build & Release（自动触发）

- 每次 push 到 main 自动构建 `samwebos.html` 并发布 Release
- Release 产物：`samwebos.html`（主）、`web-dev-vm.html`（备份）

### Go/C/C++ WASM Toolchain（手动/自动触发）

- 用 `GOOS=wasip1` 编译 Go 程序为 WASM
- 用 wasi-sdk (clang) 编译 C/C++ 程序为 WASM
- 用 mingw 交叉编译为 Windows .exe
- 用 gcc/g++ 编译为 Linux ELF
- Release 产物：`hello.wasm`、`hello_c.wasm`、`echo.wasm`、`fileio.wasm`、`winhello_*.exe`、`linuxhello_*`

## 📁 项目结构

```
samwebos/
├── web-dev-vm.html          # 单文件产物（CSS+JS 内联，140KB）
├── samwasi.cjs              # 自研 WASI Runtime 源码（27KB）
├── sampy.cjs                # 自研 Python 解释器源码（36KB）
├── test-samwasi.cjs         # WASI Runtime 测试
├── test-sampy.cjs           # Python 解释器测试
├── ci/
│   └── build-go-wasm.sh     # CI 构建脚本（Go/C/C++ → WASM + .exe + ELF）
├── .github/workflows/
│   ├── ci.yml               # Lint + TypeCheck
│   ├── build-release.yml    # 构建 HTML + 发布 Release
│   └── build-go-wasm.yml    # 构建 WASM/EXE/ELF 产物
└── README.md
```

## 🔧 技术细节

### SamWASI Runtime

自研的 WASI (WebAssembly System Interface) 实现，用纯 JavaScript 编写：

- **VirtualFS** — 内存虚拟文件系统，支持 open/read/write/close/seek/mkdir/listDir
- **WASIHost** — 28 个 WASI 系统调用（fd_write, fd_read, proc_exit, args_get, environ_get, path_open, fd_close, fd_seek, fd_fdstat_get, fd_prestat_get, fd_prestat_dir_name, fd_fdstat_set_flags, poll_oneoff, clock_time_get, random_get, sched_yield 等）
- **WASIRunner** — 加载 WASM 二进制，注入 WASI imports，执行 `_start()`，捕获 stdout/stderr
- **WasmInspector** — 解析 WASM 二进制结构（sections, exports, imports, functions, memories）
- **GoCompiler** — Go 源码 → WASM 编译器封装

已验证可执行的真实 WASM 程序：
- Go: `hello.wasm` (2.3MB, 1614 函数) — fmt.Println 输出
- Go: `echo.wasm` (2.3MB, 1623 函数) — bufio.Scanner 读 stdin 回显
- Go: `fileio.wasm` (2.4MB, 1687 函数) — os.WriteFile/ReadFile 文件 I/O
- C: `hello_c.wasm` (96KB, 43 函数) — printf 输出

### SamPy Interpreter

自研的 Python 子集解释器，用纯 JavaScript 编写：

- **Tokenizer** — 缩进感知，支持字符串/数字/操作符/关键字/三引号
- **Parser** — 递归下降，支持 if/elif/else/for/while/def/return/class/import
- **Interpreter** — 变量赋值、算术运算、比较运算、布尔运算、列表/字典/字符串方法、递归函数、类
- **内置函数** — print, len, range, str, int, float, abs, min, max, sum, type, sorted, list, dict, enumerate, zip, round, input, isinstance
- **字符串方法** — upper, lower, strip, split, join, replace, find, count, startswith, endswith, format, title, capitalize, isdigit, isalpha, zfill
- **列表方法** — append, extend, insert, remove, pop, index, count, sort, reverse, clear, copy
- **字典方法** — keys, values, items, get, pop, update, clear, copy

## 📝 License

MIT

## 🤝 Contributing

欢迎提交 Issue 和 PR！

## 🙏 Acknowledgments

- [WASI SDK](https://github.com/WebAssembly/wasi-sdk) — C/C++ → WASM 编译工具链
- [Go WASM](https://pkg.go.dev/syscall/js) — Go → WASM 编译支持
- [mingw-w64](https://www.mingw-w64.org/) — Windows 交叉编译工具链
