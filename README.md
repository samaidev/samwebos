# SamWebOS — AI Agent Operating System

> A complete operating system with a built-in AI agent, running entirely in a single HTML file. Compile Go to native binaries, run Python/C++/Rust, use SQLite/Redis/MySQL/PostgreSQL, and let the AI agent autonomously operate the entire system — all in the browser, no server, no install.

**[中文文档](README_cn.md)**

## What is SamWebOS?

SamWebOS is a browser-native operating system with an integrated AI agent. It combines a development environment (compiler, shell, file system, databases) with an autonomous AI agent that can use all OS tools directly — not through APIs, but as in-process function calls.

```
Browser (cross-platform runtime)
  + SamWebOS (OS capabilities: shell, FS, compilers, databases)
  + Pi Agent v3 (autonomous AI agent with variable tools)
  = AI Agent Operating System
```

### The Key Difference

Traditional AI agents operate external systems through API calls:

```
Agent → HTTP API → Remote Server → Execute → Return → Agent
```

SamWebOS eliminates that boundary. The agent calls OS tools as direct function calls within the same browser process:

```
Agent → fs_write() / db_sqlite() / run_code() → Result
```

No network round-trips. No permission negotiation. No serialization overhead. Tool calls are function calls.

## Features

### 🤖 Pi Agent v3 — Autonomous Variable-Tool Agent

An AI agent that dynamically discovers available tools and autonomously decides which to use, with what parameters, at each step. The LLM drives the decision loop; the OS provides the tools.

**17 built-in tools:**

| Tool | Description |
|---|---|
| `shell` | Run terminal commands (ls, cat, grep, curl, git, ...) |
| `fs_write` | Write files (auto-creates directories) |
| `fs_read` | Read file content |
| `fs_list` | List directory contents |
| `fs_delete` | Delete files/directories |
| `db_sqlite` | Execute SQL on SQLite (WASM) |
| `db_redis` | Execute Redis commands (40+ commands) |
| `db_mysql` | Execute MySQL SQL (auto-translated to SQLite) |
| `db_postgres` | Execute PostgreSQL SQL (auto-translated to SQLite) |
| `run_code` | Run Go / Python / C++ / Rust code |
| `compile_go` | Cross-compile Go to native binaries (PE/ELF/Mach-O) |
| `git` | Run Git commands |
| `http` | Send HTTP requests to any URL |
| `llm` | Call an AI language model (sub-agent capability) |
| `api_call` | Call REST APIs with JSON parsing |
| `sysinfo` | Get system information |
| `done` | Signal task completion |

**How it works:**

1. User gives a goal: `pi "create a Go program that prints hello world and run it"`
2. Agent builds a system prompt listing all available tools with their schemas
3. LLM decides the first action: `{"tool":"fs_write","args":{"path":"hello.go","content":"package main..."}}`
4. OS executes the tool, returns the observation
5. LLM decides the next action based on the observation
6. Loop continues until the LLM signals `done` or max steps reached

**Adding a new tool** takes 5 lines of code:

```javascript
this._tools['my_tool'] = {
  desc: 'Description for the LLM',
  params: { input: 'string (required) — what it needs' },
  exec: function(args) {
    return Promise.resolve('result');
  }
};
```

The LLM automatically discovers and uses it on the next turn.

### 🗄️ SamDB — 4 Database Engines

All databases run entirely in the browser with IndexedDB persistence. No server, no network.

| Engine | Implementation | Persistence | Capabilities |
|---|---|---|---|
| **SQLite** | sql.js WASM (CDN lazy-loaded) | IndexedDB | Full SQL: CREATE, INSERT, SELECT, UPDATE, DELETE, JOIN, PRAGMA, etc. |
| **Redis** | Pure JS (hand-written) | IndexedDB | 40+ commands: String, Hash, List, Set, Sorted Set, Keys, TTL, EXPIRE |
| **MySQL** | Dialect translator → SQLite | IndexedDB | AUTO_INCREMENT, VARCHAR(n), DATETIME, ENUM, ENGINE=InnoDB, etc. |
| **PostgreSQL** | Dialect translator → SQLite | IndexedDB | SERIAL, TIMESTAMPTZ, JSONB, UUID, $1 params, ::casts, ILIKE, RETURNING |

**Shell commands:**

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

**JavaScript API:**

```javascript
SamDB.sqlite.exec("SELECT * FROM users");
SamDB.redis.exec("SET key value");
SamDB.mysql.exec("INSERT INTO posts (title) VALUES ('Hello')");
SamDB.postgres.exec("SELECT * FROM logs WHERE msg ILIKE '%error%'");
```

### 🧠 SamAPI.llm — Universal LLM API

OpenAI-compatible LLM interface built into the OS. Pre-configured with endpoint URL and model; user provides their own API key.

```bash
# Configure (one-time)
$ llm-config your-api-key-here

# Quick AI question
$ llm "what is the capital of France?"

# Use a different model
$ llm-config your-key gpt-4o
```

```javascript
// JavaScript API
SamAPI.llm.configure('https://your-endpoint/v1/chat/completions', 'your-key', 'model-name');
SamAPI.llm.ask("Explain quantum computing").then(r => console.log(r));
SamAPI.llm.chat([{role:'user', content:'Hello'}], { max_tokens: 100 });
```

### 🔥 Real Compilation — SamGo Compiler v3.0

A from-scratch Go → x86-64 compiler that generates **real native binaries**, no Go toolchain needed:

| Target | Format | Status |
|---|---|---|
| windows/amd64 | PE (.exe) | ✅ |
| windows/arm64 | PE | ✅ |
| linux/amd64 | ELF | ✅ |
| linux/arm64 | ELF | ✅ |
| darwin/amd64 | Mach-O | ✅ |
| darwin/arm64 | Mach-O | ✅ |
| js/wasm | WebAssembly | ✅ |

Real code generation: Tokenizer → recursive descent parser → AST → x86-64 machine code → PE/ELF/Mach-O. Supports variables, arithmetic, comparisons, if/else (real `jcc` jumps), for loops (real `jmp`-back), break/continue, and runtime itoa.

### 💻 4 Language Engines

| Language | Engine | Key Capabilities |
|---|---|---|
| **Python** | py.js (329KB) | import system, pip, torch (autograd), sklearn, matplotlib, requests |
| **Go** | go.js (179KB) | 19 stdlib packages, net/http, go build multi-package workspace |
| **C++** | cpp.js (139KB) | Pointers, templates, STL, classes, virtual functions |
| **Rust** | rust.js (118KB) | match, closures, iterators, HashMap, Option/Result |

All engines run in a Web Worker (non-blocking, queue-based execution).

### 🔀 Git (35 commands, real SHA-1)

Real SHA-1 object storage, blob/tree/commit objects, LCS diff, 3-way merge, stash, reflog.

### 📟 Unix-like Terminal

Full pipe/redirect/chained command support:

```bash
ls | grep .go | wc -l
echo "hello world" | grep hello
cat file.txt | sort | uniq -c
echo "data" > output.txt
cmd1 && cmd2 && cmd3
```

### 🌐 Real Networking

`curl` (supports `-X`, `-H`, `-d`, `-s`, `-I`), `wget` (`-O`), `ping` — all use real `fetch()` with CORS proxy fallback.

### 📁 File System + Persistence

AlpineFS — in-memory file system with localStorage + IndexedDB persistence. Auto-save (debounced 500ms). Files survive browser restart.

### 🔌 AI Extensibility Layer

The OS is dynamically extensible — like `apt install`, but at runtime:

```javascript
SamAPI.ext.installCommand('jq', function(args, stdin) {
  return JSON.stringify(JSON.parse(stdin)[args[0]]);
}, 'JSON query tool');
// Now: echo '{"a":1}' | jq a  →  1
```

### 📡 Agent API (40+ methods)

8 namespaces with postMessage bridging for programmatic control:

| Namespace | Methods |
|---|---|
| `fs` | read, write, append, delete, list, exists, mkdir, stat, copy, move |
| `shell` | exec, execSync, execAsync, history |
| `code` | run, runPython, runGo, runCpp, runRust, compileGo, stop, isRunning |
| `git` | exec + 11 shortcuts |
| `net` | get, post, download, getJSON, postJSON |
| `llm` | configure, chat, ask, models |
| `ext` | installCommand, installLanguage, installCompiler, installTool, list, capabilities, eval, help |
| `persist` | save, clear, usage |

## Quick Start

### Option 1: Download

1. Go to [Releases](https://github.com/samaidev/samwebos/releases/latest)
2. Download `samwebos.html`
3. Open in any browser

### Option 2: From Source

```bash
git clone https://github.com/samaidev/samwebos.git
cd samwebos
python3 -m http.server 8899
# Open http://localhost:8899/web-dev-vm.html
```

### Using the AI Agent

```bash
# 1. Configure your LLM API key (one-time)
llm-config your-api-key-here

# 2. Quick AI question
llm "explain how TCP works"

# 3. Launch the autonomous agent
pi "create a Go program that prints hello world and run it"
pi "create a SQLite database with a users table, insert 3 users, query them"
pi "write a web server in Go and compile it to Windows .exe"
pi "store data in Redis and retrieve it"
```

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                    Browser (single HTML file, ~1.1MB)              │
│                                                                    │
│  ┌──────────┐  ┌──────────┐  ┌──────────────────────────────────┐│
│  │  Editor   │  │ Terminal  │  │       File Browser               ││
│  └────┬─────┘  └────┬─────┘  └───────────┬──────────────────────┘│
│       │              │                     │                       │
│  ┌────┴──────────────┴─────────────────────┴─────────────────────┐│
│  │              Shell (pipes, redirects, chains)                   ││
│  │    + AI commands: pi, llm, llm-config                           ││
│  └────┬──────────────┬──────────────┬──────────────┬──────────────┘│
│       │              │              │              │                │
│  ┌────┴─────┐  ┌─────┴────┐  ┌─────┴────┐  ┌──────┴──────┐        │
│  │AlpineFS  │  │  SamNet  │  │  SamGit  │  │  SamDB      │        │
│  │(persist) │  │(fetch+   │  │(SHA-1,   │  │SQLite WASM  │        │
│  │          │  │ CORS)    │  │ 35 cmds) │  │Redis JS     │        │
│  │          │  │          │  │          │  │MySQL/PG compat│     │
│  └──────────┘  └──────────┘  └──────────┘  └─────────────┘        │
│                                                                    │
│  ┌────────────────────────────────────────────────────────────────┐│
│  │                    Pi Agent v3                                  ││
│  │  LLM ←→ Tool Selection ←→ Observation Loop                     ││
│  │  17 tools: shell, fs, db, code, git, http, llm, api_call...   ││
│  └────────────────────────┬───────────────────────────────────────┘│
│                           │ direct function calls                   │
│  ┌────────────────────────┴───────────────────────────────────────┐│
│  │              Web Worker (non-blocking)                          ││
│  │  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐                  ││
│  │  │ py.js  │ │ go.js  │ │cpp.js  │ │rust.js │                  ││
│  │  └────────┘ └────────┘ └────────┘ └────────┘                  ││
│  │  ┌─────────────────────────────────────────┐                   ││
│  │  │  SamGo Compiler v3.0 (85KB)              │                   ││
│  │  │  Go source → x86-64 → PE/ELF/Mach-O     │                   ││
│  │  └─────────────────────────────────────────┘                   ││
│  └────────────────────────────────────────────────────────────────┘│
│                                                                    │
│  ┌────────────────────────────────────────────────────────────────┐│
│  │  SamAPI.llm — Universal LLM API                                 ││
│  │  OpenAI-compatible · configure(url, key, model) · chat()       ││
│  └────────────────────────────────────────────────────────────────┘│
│                                                                    │
│  ┌────────────────────────────────────────────────────────────────┐│
│  │  IndexedDB — Persistence Layer                                  ││
│  │  SQLite database · Redis data · File system                     ││
│  └────────────────────────────────────────────────────────────────┘│
└────────────────────────────────────────────────────────────────────┘
```

## Tech Stack

- **Single file HTML** — CSS + JS inlined, works offline (except sql.js CDN and LLM API)
- **Zero npm dependencies** — no build step, no node_modules
- **Web Worker** — all code execution is non-blocking
- **IndexedDB** — database + file system persistence
- **localStorage** — settings + state persistence
- **sql.js WASM** — SQLite compiled to WebAssembly (lazy-loaded from CDN)

## Project Structure

```
samwebos/
├── web-dev-vm.html              # Single-file product (~1.1MB)
├── pi-agent-v3.js               # Pi Agent v3 source (17KB)
├── samdb.js                     # SamDB database engines source (42KB)
├── samgo-compiler.cjs           # SamGo Compiler v3.0 source (77KB)
├── samgo-crossplatform.cjs      # Cross-platform extensions (41KB)
├── AGENT_API.md                 # Agent API documentation
├── README.md                    # This file (English)
├── README_cn.md                 # Chinese documentation
└── .github/workflows/
    ├── ci.yml                   # HTML structure validation
    ├── build-release.yml        # Auto build + release
    └── build-go-wasm.yml        # WASM toolchain build
```

## Releases

Latest: [samwebos.html](https://github.com/samaidev/samwebos/releases/latest) (~1.1MB, single file)

## License

MIT

## Related

- [samjslinux](https://github.com/samaidev/samjslinux) — Language engine source (py.js, go.js, cpp.js, rust.js)
- [apishare](https://github.com/samaidev/apishare) — AI agent platform (hosts SamWebOS at /webos)
