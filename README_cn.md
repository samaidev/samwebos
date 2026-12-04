# SamWebOS — AI 智能体操作系统

> 一个集成了 AI 智能体的完整操作系统，全部在单个 HTML 文件中运行。编译 Go 为原生二进制，运行 Python/C++/Rust，使用 SQLite/Redis/MySQL/PostgreSQL，让 AI 智能体自主操作整个系统——纯浏览器端，无需服务器，无需安装。

**[English](README.md)**

## SamWebOS 是什么？

SamWebOS 是一个浏览器原生的操作系统，内置自主 AI 智能体。它将开发环境（编译器、终端、文件系统、数据库）与 AI 智能体融合在一起——智能体直接调用 OS 内部函数，不走 API，不走网络。

```
浏览器（跨平台运行时）
  + SamWebOS（OS 能力：终端、文件系统、编译器、数据库）
  + Pi Agent v3（可变工具自主智能体）
  = AI 智能体操作系统
```

### 核心区别

传统 AI 智能体通过 API 操作外部系统：

```
智能体 → HTTP API → 远程服务器 → 执行 → 返回 → 智能体
```

SamWebOS 消除了这个边界。智能体在同一个浏览器进程内直接调用 OS 工具：

```
智能体 → fs_write() / db_sqlite() / run_code() → 结果
```

没有网络往返，没有权限协商，没有序列化开销。工具调用就是函数调用。

## 功能特性

### 🤖 Pi Agent v3 — 可变工具自主智能体

AI 智能体动态发现可用工具，自主决定每一步用什么工具、什么参数。LLM 驱动决策循环，OS 提供工具。

**17 个内置工具：**

| 工具 | 说明 |
|---|---|
| `shell` | 执行终端命令（ls, cat, grep, curl, git, ...） |
| `fs_write` | 写文件（自动创建目录） |
| `fs_read` | 读文件内容 |
| `fs_list` | 列出目录内容 |
| `fs_delete` | 删除文件/目录 |
| `db_sqlite` | 执行 SQL（SQLite WASM） |
| `db_redis` | 执行 Redis 命令（40+ 命令） |
| `db_mysql` | 执行 MySQL SQL（自动转换为 SQLite） |
| `db_postgres` | 执行 PostgreSQL SQL（自动转换为 SQLite） |
| `run_code` | 运行 Go / Python / C++ / Rust 代码 |
| `compile_go` | 交叉编译 Go 为原生二进制（PE/ELF/Mach-O） |
| `git` | 执行 Git 命令 |
| `http` | 发送 HTTP 请求 |
| `llm` | 调用 AI 语言模型（子智能体能力） |
| `api_call` | 调用 REST API（自动解析 JSON） |
| `sysinfo` | 获取系统信息 |
| `done` | 标记任务完成 |

**工作流程：**

1. 用户给出目标：`pi "创建一个 Go 程序打印 hello world 并运行"`
2. 智能体构建 system prompt，列出所有可用工具及其参数 schema
3. LLM 决定第一个动作：`{"tool":"fs_write","args":{"path":"hello.go","content":"package main..."}}`
4. OS 执行工具，返回观察结果
5. LLM 根据观察结果决定下一步
6. 循环直到 LLM 标记 `done` 或达到最大步数

**添加新工具**只需 5 行代码：

```javascript
this._tools['my_tool'] = {
  desc: '工具描述（给 LLM 看的）',
  params: { input: 'string (必填) — 输入内容' },
  exec: function(args) {
    return Promise.resolve('结果');
  }
};
```

LLM 下一轮自动发现并使用它。

### 🗄️ SamDB — 4 个数据库引擎

所有数据库纯浏览器端运行，IndexedDB 持久化。无需服务器，无需网络。

| 引擎 | 实现方式 | 持久化 | 能力 |
|---|---|---|---|
| **SQLite** | sql.js WASM（CDN 懒加载） | IndexedDB | 完整 SQL：CREATE, INSERT, SELECT, UPDATE, DELETE, JOIN, PRAGMA 等 |
| **Redis** | 纯 JS 手写 | IndexedDB | 40+ 命令：String, Hash, List, Set, Sorted Set, Keys, TTL, EXPIRE |
| **MySQL** | 方言转换 → SQLite | IndexedDB | AUTO_INCREMENT, VARCHAR(n), DATETIME, ENUM, ENGINE=InnoDB 等 |
| **PostgreSQL** | 方言转换 → SQLite | IndexedDB | SERIAL, TIMESTAMPTZ, JSONB, UUID, $1 参数, ::类型转换, ILIKE, RETURNING |

**终端命令：**

```bash
$ sqlite "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT)"
$ sqlite "INSERT INTO users VALUES (1, 'Alice', 'alice@example.com')"
$ sqlite "SELECT * FROM users"

$ redis-cli "SET mykey 'hello'"
$ redis-cli "GET mykey"
$ redis-cli "HSET user:1 name Alice email alice@example.com"
$ redis-cli "HGETALL user:1"

$ mysql "CREATE TABLE posts (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(255), content LONGTEXT) ENGINE=InnoDB"
$ psql "CREATE TABLE logs (id SERIAL PRIMARY KEY, msg TEXT, created_at TIMESTAMPTZ DEFAULT NOW())"
```

**JavaScript API：**

```javascript
SamDB.sqlite.exec("SELECT * FROM users");
SamDB.redis.exec("SET key value");
SamDB.mysql.exec("INSERT INTO posts (title) VALUES ('Hello')");
SamDB.postgres.exec("SELECT * FROM logs WHERE msg ILIKE '%error%'");
```

### 🧠 SamAPI.llm — 万能 LLM API

内置 OpenAI 兼容的 LLM 接口。预配接口地址和模型，用户填入自己的 API key。

```bash
# 配置（一次性）
$ llm-config your-api-key-here

# 快速 AI 问答
$ llm "法国首都是哪里？"

# 使用其他模型
$ llm-config your-key gpt-4o
```

```javascript
// JavaScript API
SamAPI.llm.configure('https://your-endpoint/v1/chat/completions', 'your-key', 'model-name');
SamAPI.llm.ask("解释量子计算").then(r => console.log(r));
SamAPI.llm.chat([{role:'user', content:'你好'}], { max_tokens: 100 });
```

### 🔥 真实编译 — SamGo 编译器 v3.0

从零实现的 Go → x86-64 编译器，生成**真实原生二进制**，无需 Go 工具链：

| 目标平台 | 格式 | 状态 |
|---|---|---|
| windows/amd64 | PE (.exe) | ✅ |
| windows/arm64 | PE | ✅ |
| linux/amd64 | ELF | ✅ |
| linux/arm64 | ELF | ✅ |
| darwin/amd64 | Mach-O | ✅ |
| darwin/arm64 | Mach-O | ✅ |
| js/wasm | WebAssembly | ✅ |

真实代码生成：词法分析 → 递归下降解析 → AST → x86-64 机器码 → PE/ELF/Mach-O。支持变量、算术运算、比较、if/else（真实 `jcc` 条件跳转）、for 循环（真实 `jmp` 回跳）、break/continue、运行时 itoa。

### 💻 4 种语言引擎

| 语言 | 引擎 | 核心能力 |
|---|---|---|
| **Python** | py.js (329KB) | import 系统, pip, torch (autograd), sklearn, matplotlib, requests |
| **Go** | go.js (179KB) | 19 个标准库包, net/http, go build 多包工作区 |
| **C++** | cpp.js (139KB) | 指针, 模板, STL, 类, 虚函数 |
| **Rust** | rust.js (118KB) | match, 闭包, 迭代器, HashMap, Option/Result |

所有引擎在 Web Worker 中运行（非阻塞，队列执行）。

### 🔀 Git（35 命令，真实 SHA-1）

真实 SHA-1 对象存储，blob/tree/commit 对象，LCS diff，三方合并，stash，reflog。

### 📟 Unix 风格终端

完整支持管道/重定向/命令链：

```bash
ls | grep .go | wc -l
echo "hello world" | grep hello
cat file.txt | sort | uniq -c
echo "data" > output.txt
cmd1 && cmd2 && cmd3
```

### 🌐 真实网络

`curl`（支持 `-X`, `-H`, `-d`, `-s`, `-I`）、`wget`（`-O`）、`ping` — 全部使用真实 `fetch()` + CORS 代理回退。

### 📁 文件系统 + 持久化

AlpineFS — 内存文件系统，localStorage + IndexedDB 持久化。自动保存（防抖 500ms）。关闭浏览器再打开数据还在。

### 🔌 AI 扩展层

OS 支持运行时动态扩展——类似 `apt install`，但在浏览器里：

```javascript
SamAPI.ext.installCommand('jq', function(args, stdin) {
  return JSON.stringify(JSON.parse(stdin)[args[0]]);
}, 'JSON 查询工具');
// 现在：echo '{"a":1}' | jq a  →  1
```

### 📡 Agent API（40+ 方法）

8 个命名空间，支持 postMessage 桥接：

| 命名空间 | 方法 |
|---|---|
| `fs` | read, write, append, delete, list, exists, mkdir, stat, copy, move |
| `shell` | exec, execSync, execAsync, history |
| `code` | run, runPython, runGo, runCpp, runRust, compileGo, stop, isRunning |
| `git` | exec + 11 个快捷方法 |
| `net` | get, post, download, getJSON, postJSON |
| `llm` | configure, chat, ask, models |
| `ext` | installCommand, installLanguage, installCompiler, installTool, list, capabilities, eval, help |
| `persist` | save, clear, usage |

## 快速开始

### 方式一：直接下载

1. 前往 [Releases](https://github.com/samaidev/samwebos/releases/latest)
2. 下载 `samwebos.html`
3. 用浏览器打开

### 方式二：从源码运行

```bash
git clone https://github.com/samaidev/samwebos.git
cd samwebos
python3 -m http.server 8899
# 打开 http://localhost:8899/web-dev-vm.html
```

### 使用 AI 智能体

```bash
# 1. 配置 LLM API key（一次性）
llm-config your-api-key-here

# 2. 快速 AI 问答
llm "解释 TCP 是怎么工作的"

# 3. 启动自主智能体
pi "创建一个 Go 程序打印 hello world 并运行"
pi "创建一个 SQLite 数据库，建 users 表，插入 3 个用户，查询结果"
pi "写一个 Go Web 服务器并编译成 Windows .exe"
pi "把数据存入 Redis 并取出来"
```

## 架构

```
┌──────────────────────────────────────────────────────────────────┐
│                    浏览器（单文件 HTML，~1.1MB）                     │
│                                                                    │
│  ┌──────────┐  ┌──────────┐  ┌──────────────────────────────────┐│
│  │  编辑器   │  │  终端     │  │       文件浏览器                  ││
│  └────┬─────┘  └────┬─────┘  └───────────┬──────────────────────┘│
│       │              │                     │                       │
│  ┌────┴──────────────┴─────────────────────┴─────────────────────┐│
│  │              Shell（管道、重定向、命令链）                        ││
│  │    + AI 命令：pi, llm, llm-config                               ││
│  └────┬──────────────┬──────────────┬──────────────┬──────────────┘│
│       │              │              │              │                │
│  ┌────┴─────┐  ┌─────┴────┐  ┌─────┴────┐  ┌──────┴──────┐        │
│  │AlpineFS  │  │  SamNet  │  │  SamGit  │  │  SamDB      │        │
│  │(持久化)  │  │(fetch+   │  │(SHA-1,   │  │SQLite WASM  │        │
│  │          │  │ CORS)    │  │ 35 命令) │  │Redis 纯JS   │        │
│  │          │  │          │  │          │  │MySQL/PG 兼容 │       │
│  └──────────┘  └──────────┘  └──────────┘  └─────────────┘        │
│                                                                    │
│  ┌────────────────────────────────────────────────────────────────┐│
│  │                    Pi Agent v3                                  ││
│  │  LLM ←→ 工具选择 ←→ 观察反馈循环                                ││
│  │  17 个工具：shell, fs, db, code, git, http, llm, api_call...   ││
│  └────────────────────────┬───────────────────────────────────────┘│
│                           │ 直接函数调用                            │
│  ┌────────────────────────┴───────────────────────────────────────┐│
│  │              Web Worker（非阻塞执行）                            ││
│  │  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐                  ││
│  │  │ py.js  │ │ go.js  │ │cpp.js  │ │rust.js │                  ││
│  │  └────────┘ └────────┘ └────────┘ └────────┘                  ││
│  │  ┌─────────────────────────────────────────┐                   ││
│  │  │  SamGo 编译器 v3.0 (85KB)                │                   ││
│  │  │  Go 源码 → x86-64 → PE/ELF/Mach-O       │                   ││
│  │  └─────────────────────────────────────────┘                   ││
│  └────────────────────────────────────────────────────────────────┘│
│                                                                    │
│  ┌────────────────────────────────────────────────────────────────┐│
│  │  SamAPI.llm — 万能 LLM API                                      ││
│  │  OpenAI 兼容 · configure(url, key, model) · chat()             ││
│  └────────────────────────────────────────────────────────────────┘│
│                                                                    │
│  ┌────────────────────────────────────────────────────────────────┐│
│  │  IndexedDB — 持久化层                                           ││
│  │  SQLite 数据库 · Redis 数据 · 文件系统                           ││
│  └────────────────────────────────────────────────────────────────┘│
└────────────────────────────────────────────────────────────────────┘
```

## 技术栈

- **单文件 HTML** — CSS + JS 内联，可离线使用（sql.js CDN 和 LLM API 除外）
- **零 npm 依赖** — 无构建步骤，无 node_modules
- **Web Worker** — 所有代码执行非阻塞
- **IndexedDB** — 数据库 + 文件系统持久化
- **localStorage** — 设置 + 状态持久化
- **sql.js WASM** — SQLite 编译为 WebAssembly（从 CDN 懒加载）

## 项目结构

```
samwebos/
├── web-dev-vm.html              # 单文件产物（~1.1MB）
├── pi-agent-v3.js               # Pi Agent v3 源码（17KB）
├── samdb.js                     # SamDB 数据库引擎源码（42KB）
├── samgo-compiler.cjs           # SamGo 编译器 v3.0 源码（77KB）
├── samgo-crossplatform.cjs      # 跨平台扩展（41KB）
├── AGENT_API.md                 # Agent API 文档
├── README.md                    # 英文文档
├── README_cn.md                 # 中文文档（本文件）
└── .github/workflows/
    ├── ci.yml                   # HTML 结构验证
    ├── build-release.yml        # 自动构建 + 发布
    └── build-go-wasm.yml        # WASM 工具链构建
```

## License

MIT

## 相关项目

- [samjslinux](https://github.com/samaidev/samjslinux) — 语言引擎源码（py.js, go.js, cpp.js, rust.js）
- [apishare](https://github.com/samaidev/apishare) — AI 智能体平台（在 /webos 托管 SamWebOS）
