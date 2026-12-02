# SamWebOS — Browser-Native Dev OS

> A complete development operating system in a single HTML file. Runs entirely in the browser — no server, no install, no cloud. Compile Go to native Windows/Linux/macOS binaries, run Python/Go/C++/Rust, use Git, curl, pipes, and AI-extensible commands.

**[中文文档](README_cn.md)**

## What is SamWebOS?

The browser is the only truly cross-platform runtime — it runs everywhere (Windows, macOS, Linux, iOS, Android, ChromeOS). But browsers lack server-side capabilities: no shell, no file system, no compiler, no Git.

**SamWebOS fills that gap.** It turns any browser into a complete dev OS:

```
Browser (cross-platform runtime)
  + SamWebOS (server-side capabilities)
  + AI Extensibility Layer (dynamic tool installation)
  = Universal Operating System
```

## Features

### Real Compilation

SamGo Compiler v3.0 — a from-scratch Go → x86-64 compiler that generates **real native binaries**, no Go toolchain needed:

| Target | Format | Status |
|---|---|---|
| windows/amd64 | PE (.exe) | ✅ |
| windows/arm64 | PE | ✅ |
| linux/amd64 | ELF | ✅ |
| linux/arm64 | ELF | ✅ |
| darwin/amd64 | Mach-O | ✅ |
| darwin/arm64 | Mach-O | ✅ |
| js/wasm | WebAssembly | ✅ |

The compiler does **real code generation**:
- Tokenizer → recursive descent parser → AST → x86-64 machine code → PE/ELF/Mach-O
- Variables (stack frame, rbp-relative offsets)
- Arithmetic (`+`, `-`, `*`, `/`, `%`)
- Comparison (`==`, `!=`, `<`, `>`, `<=`, `>=`)
- Logical (`&&`, `||`, `!`)
- Assignment (`=`, `:=`, `+=`, `-=`, `++`, `--`)
- **If/else** — real `jcc` conditional jumps
- **For loops** — real `jmp`-back loops with condition check
- Break/continue — jump to loop labels
- Runtime itoa — integer → ASCII conversion in machine code

### 4 Language Engines

| Language | Engine | Key Capabilities |
|---|---|---|
| **Python** | py.js (329KB) | import system, pip, torch (autograd), sklearn, matplotlib, requests |
| **Go** | go.js (179KB) | 19 stdlib packages, net/http, go build multi-package workspace |
| **C++** | cpp.js (139KB) | Pointers, templates, STL, classes, virtual functions |
| **Rust** | rust.js (118KB) | match, closures, iterators, HashMap, Option/Result |

All engines run in a Web Worker (non-blocking, queue-based execution).

### Git (35 commands, real SHA-1)

Real SHA-1 object storage (80-round hash), blob/tree/commit objects, LCS diff, 3-way merge, stash, reflog.

Commands: `init`, `add`, `commit`, `log`, `status`, `diff`, `show`, `checkout`, `branch`, `merge`, `stash`, `reset`, `revert`, `tag`, `blame`, `cherry-pick`, `rebase`, `rm`, `mv`, `remote`, `clone`, `clean`, `shortlog`, `describe`, `reflog`, `fetch`, `pull`, `push`, `cat-file`, `ls-files`, `rev-parse`, `config`, `bisect`.

### Unix-like Terminal

Full pipe/redirect/chained command support:

```bash
ls | grep .go | wc -l
echo "hello world" | grep hello
cat file.txt | sort | uniq -c
echo "data" > output.txt
cmd1 && cmd2 && cmd3
```

Pipe commands: `grep` (`-i`, `-v`, `-c`, `-n`, `-E`), `wc` (`-l`, `-w`, `-c`), `head`, `tail`, `cat`, `sort` (`-r`, `-u`, `-n`), `uniq` (`-c`), `cut` (`-d`, `-f`), `tr`, `tee`.

### Real Networking

`curl` (supports `-X`, `-H`, `-d`, `-s`, `-I`), `wget` (`-O`), `ping` — all use real `fetch()` with CORS proxy fallback (corsproxy.io → allorigins.win → cors-anywhere).

### File System + Persistence

AlpineFS — in-memory file system with localStorage persistence. Auto-save (debounced 500ms). Files survive browser restart.

### AI Extensibility Layer (Open Capabilities)

The OS is **dynamically extensible by AI** — like `apt install`, but at runtime:

```javascript
// AI installs a jq command
SamAPI.ext.installCommand('jq', function(args, stdin) {
  var data = JSON.parse(stdin);
  return JSON.stringify(data[args[0]]);
}, 'JSON query tool');

// Now this works in the terminal:
// echo '{"a":1}' | jq a  →  1
```

| Method | Description |
|---|---|
| `installCommand(name, handler, help)` | Install a shell command |
| `uninstallCommand(name)` | Remove a command |
| `installLanguage(lang, code, exts)` | Install a language engine into Worker |
| `installCompiler(target, fn)` | Install a compiler backend |
| `installTool(name, handler, help)` | Install a tool (make/cmake/jq) |
| `list()` | List all installed extensions |
| `capabilities()` | Full capability manifest |
| `eval(code)` | Execute code in OS context |
| `help(name)` | Get extension help |

### Agent API (40+ methods)

8 namespaces with postMessage bridging for programmatic control:

| Namespace | Methods |
|---|---|
| `fs` | read, write, append, delete, list, exists, mkdir, stat, copy, move |
| `shell` | exec, execSync, execAsync, history |
| `code` | runPython, runGo, runCpp, runRust, compileGo, stop, isRunning |
| `git` | exec + 11 shortcuts (init, add, commit, log, status, diff, branch, ...) |
| `net` | get, post, download, getJSON, postJSON |
| `system` | info, state, packages |
| `project` | create, tree, export, import |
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
# Serve via HTTP (file:// has CORS restrictions)
python3 -m http.server 8899
# Open http://localhost:8899/web-dev-vm.html
```

## Architecture

```
┌──────────────────────────────────────────────────────────┐
│                    Browser (single HTML file)              │
│                                                            │
│  ┌──────────┐  ┌──────────┐  ┌──────────────────────────┐│
│  │  Editor   │  │ Terminal  │  │    File Browser          ││
│  └────┬─────┘  └────┬─────┘  └───────────┬──────────────┘│
│       │              │                     │               │
│  ┌────┴──────────────┴─────────────────────┴─────────────┐│
│  │              Shell (pipes, redirects, chains)          ││
│  │         + AI-installed custom commands                  ││
│  └────┬──────────────┬──────────────┬──────────────┬─────┘│
│       │              │              │              │       │
│  ┌────┴─────┐  ┌─────┴────┐  ┌─────┴────┐  ┌─────┴─────┐ │
│  │AlpineFS  │  │  SamNet  │  │  SamGit  │  │ SamAPI    │ │
│  │(persist) │  │(fetch+   │  │(SHA-1,   │  │(40+ methods│ │
│  │          │  │ CORS)    │  │ 35 cmds) │  │ + ext)    │ │
│  └──────────┘  └──────────┘  └──────────┘  └───────────┘ │
│                                                            │
│  ┌──────────────────────────────────────────────────────┐ │
│  │              Web Worker (non-blocking)                │ │
│  │  ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐        │ │
│  │  │ py.js  │ │ go.js  │ │cpp.js  │ │rust.js │        │ │
│  │  │(329KB) │ │(179KB) │ │(139KB) │ │(118KB) │        │ │
│  │  └────────┘ └────────┘ └────────┘ └────────┘        │ │
│  │  ┌─────────────────────────────────────────┐         │ │
│  │  │  SamGo Compiler v3.0 (85KB)              │         │ │
│  │  │  Go source → x86-64 → PE/ELF/Mach-O     │         │ │
│  │  └─────────────────────────────────────────┘         │ │
│  └──────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────┘
```

## Tech Stack

- **Single file HTML** — CSS + JS inlined, works offline
- **Zero dependencies** — no npm, no CDN, no external services
- **Web Worker** — all code execution is non-blocking
- **localStorage** — file system + Git persistence
- **postMessage** — Agent API bridging

## Project Structure

```
samwebos/
├── web-dev-vm.html              # Single-file product (914KB)
├── samgo-compiler.cjs           # SamGo Compiler v3.0 source (77KB)
├── samgo-crossplatform.cjs      # Cross-platform extensions (41KB)
├── AGENT_API.md                 # Agent API documentation (20KB)
├── README.md                    # This file (English)
├── README_cn.md                 # Chinese documentation
├── .github/workflows/
│   ├── ci.yml                   # HTML structure validation
│   ├── build-release.yml        # Auto build + release
│   └── build-go-wasm.yml        # WASM toolchain build
└── README_cn.md                 # 中文文档
```

## Releases

Latest: [samwebos.html](https://github.com/samaidev/samwebos/releases/latest) (~914KB, single file)

## License

MIT

## Related

- [samjslinux](https://github.com/samaidev/samjslinux) — Language engine source (py.js, go.js, cpp.js, rust.js)
