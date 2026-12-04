// ═══════════════════════════════════════════════════════════════
// Pi Agent v3 — Variable-Tool Autonomous Agent for SamWebOS
// 
// 核心设计：
// 1. 动态工具发现 — 启动时扫描 window.SamAPI，自动注册所有可用工具
// 2. LLM 驱动决策 — 每步由 LLM 决定用哪个工具、什么参数
// 3. 工具描述自适应 — 把可用工具的 schema 动态注入 system prompt
// 4. 观察反馈循环 — 执行结果反馈给 LLM，影响下一步决策
// 5. 自动终止 — LLM 判断任务完成或达到最大步数
// ═══════════════════════════════════════════════════════════════

var PiAgent = {
  version: '3.0',
  _steps: 0,
  _maxSteps: 20,
  _running: false,
  _history: [],
  _conversation: [],
  _tools: {},
  _llmUrl: 'https://apishare.cc/v1/chat/completions',
  _llmKey: 'aps-ad531e6e87d498e3',
  _llmModel: 'ApiShare/zhipu/glm-5.2:free',

  // ── 启动 ──
  init: function(config) {
    if (config) {
      if (config.llmKey) this._llmKey = config.llmKey;
      if (config.llmModel) this._llmModel = config.llmModel;
      if (config.llmUrl) this._llmUrl = config.llmUrl;
      if (config.maxSteps) this._maxSteps = config.maxSteps;
    }
    this._discoverTools();
    return this._tools;
  },

  // ── 动态工具发现：扫描 SamAPI，自动注册所有可用工具 ──
  _discoverTools: function() {
    this._tools = {};
    var self = this;

    // Shell 命令
    this._tools['shell'] = {
      desc: 'Run a terminal command. Supports: ls, cat, echo, cd, pwd, mkdir, rm, touch, cp, mv, grep, head, tail, wc, curl, wget, ping, sqlite, redis-cli, mysql, psql, go, python3, git, etc.',
      params: { command: 'string (required) — the terminal command to execute' },
      exec: function(args) {
        return self._syncExec(function() {
          return Shell.exec(args.command);
        });
      }
    };

    // 文件系统
    this._tools['fs_write'] = {
      desc: 'Write content to a file. Creates parent directories automatically.',
      params: { path: 'string (required) — file path', content: 'string (required) — file content' },
      exec: function(args) {
        return self._syncExec(function() {
          SamAPI.fs.write(args.path, args.content);
          return 'File written: ' + args.path + ' (' + args.content.length + ' bytes)';
        });
      }
    };

    this._tools['fs_read'] = {
      desc: 'Read file content as text.',
      params: { path: 'string (required) — file path' },
      exec: function(args) {
        return self._syncExec(function() {
          var r = SamAPI.fs.read(args.path);
          if (r === null) return 'File not found: ' + args.path;
          return typeof r === 'string' ? r : (r.content || JSON.stringify(r));
        });
      }
    };

    this._tools['fs_list'] = {
      desc: 'List files and directories at a given path.',
      params: { path: 'string (optional, default /) — directory path' },
      exec: function(args) {
        return self._syncExec(function() {
          var items = SamAPI.fs.list(args.path || '/');
          if (Array.isArray(items)) {
            return items.map(function(p) {
              var name = typeof p === 'string' ? p.split('/').pop() : (p.name || p);
              return name;
            }).join('\n');
          }
          return String(items || '(empty)');
        });
      }
    };

    this._tools['fs_delete'] = {
      desc: 'Delete a file or directory.',
      params: { path: 'string (required) — path to delete' },
      exec: function(args) {
        return self._syncExec(function() {
          SamAPI.fs.delete(args.path);
          return 'Deleted: ' + args.path;
        });
      }
    };

    // SQLite
    this._tools['db_sqlite'] = {
      desc: 'Execute SQL on SQLite database (sql.js WASM). Supports CREATE TABLE, INSERT, SELECT, UPDATE, DELETE, DROP, PRAGMA, etc. Data persists in IndexedDB.',
      params: { sql: 'string (required) — SQL statement(s)' },
      exec: function(args) {
        return self._asyncExec(function() {
          return Promise.resolve(SamDB.sqlite.exec(args.sql)).then(function(r) {
            return self._formatDBResult(r);
          });
        });
      }
    };

    // Redis
    this._tools['db_redis'] = {
      desc: 'Execute a Redis command. Supports: SET, GET, DEL, EXISTS, EXPIRE, TTL, INCR, DECR, KEYS, HSET, HGET, HGETALL, LPUSH, RPUSH, LRANGE, SADD, SMEMBERS, ZADD, ZRANGE, FLUSHDB, DBSIZE, PING, INFO, etc. Data persists in IndexedDB.',
      params: { command: 'string (required) — Redis command, e.g. "SET key value" or "HGETALL hash"' },
      exec: function(args) {
        return self._asyncExec(function() {
          return Promise.resolve(SamDB.redis.exec(args.command)).then(function(r) {
            if (!r.ok) return 'Error: ' + r.error;
            if (r.result === null) return '(nil)';
            if (typeof r.result === 'object') return JSON.stringify(r.result, null, 2);
            return String(r.result);
          });
        });
      }
    };

    // MySQL (compat layer)
    this._tools['db_mysql'] = {
      desc: 'Execute SQL using MySQL syntax (auto-translated to SQLite). Supports MySQL-specific types like AUTO_INCREMENT, VARCHAR(n), DATETIME, ENUM, ENGINE=InnoDB, etc.',
      params: { sql: 'string (required) — MySQL SQL statement' },
      exec: function(args) {
        return self._asyncExec(function() {
          return Promise.resolve(SamDB.mysql.exec(args.sql)).then(function(r) {
            return self._formatDBResult(r);
          });
        });
      }
    };

    // PostgreSQL (compat layer)
    this._tools['db_postgres'] = {
      desc: 'Execute SQL using PostgreSQL syntax (auto-translated to SQLite). Supports PG-specific types like SERIAL, TIMESTAMPTZ, JSONB, BYTEA, UUID, $1 params, ::casts, ILIKE, RETURNING, etc.',
      params: { sql: 'string (required) — PostgreSQL SQL statement' },
      exec: function(args) {
        return self._asyncExec(function() {
          return Promise.resolve(SamDB.postgres.exec(args.sql)).then(function(r) {
            return self._formatDBResult(r);
          });
        });
      }
    };

    // 代码执行
    this._tools['run_code'] = {
      desc: 'Execute code in Go, Python, C++, or Rust. Returns stdout output.',
      params: {
        language: 'string (required) — go | python | cpp | rust',
        code: 'string (required) — source code'
      },
      exec: function(args) {
        return self._asyncExec(function() {
          return SamAPI.code.run(args.language, args.code).then(function(r) {
            if (r.error) return 'Error: ' + r.error;
            return r.output || r.stdout || '(no output, exit code ' + (r.exitCode || 0) + ')';
          });
        });
      }
    };

    // Go 交叉编译
    this._tools['compile_go'] = {
      desc: 'Cross-compile Go code to a native binary. Targets: windows (PE), linux (ELF), darwin (Mach-O).',
      params: {
        code: 'string (required) — Go source code',
        target: 'string (optional, default windows) — windows | linux | darwin'
      },
      exec: function(args) {
        return self._asyncExec(function() {
          var goos = args.target || 'windows';
          return SamAPI.code.compileGo(args.code, goos, 'amd64').then(function(r) {
            if (r.ok) return 'Compiled: ' + (r.size || 0) + ' bytes (' + goos + '/amd64)';
            return 'Compile error: ' + (r.error || 'unknown');
          });
        });
      }
    };

    // Git
    this._tools['git'] = {
      desc: 'Run a Git command. Supports: init, add, commit, status, log, branch, checkout, merge, clone, push, pull, etc.',
      params: { command: 'string (required) — git command without the "git" prefix, e.g. "init", "add .", "commit -m msg"' },
      exec: function(args) {
        return self._syncExec(function() {
          return Shell.exec('git ' + args.command);
        });
      }
    };

    // 系统信息
    this._tools['sysinfo'] = {
      desc: 'Get SamWebOS system information: OS version, available tools, database engines, file system status.',
      params: {},
      exec: function(args) {
        return self._syncExec(function() {
          var tools = Object.keys(self._tools);
          var dbStatus = SamDB.status();
          return 'SamWebOS v3.0\n' +
            'Available tools (' + tools.length + '): ' + tools.join(', ') + '\n' +
            'Databases: ' + JSON.stringify(dbStatus) + '\n' +
            'Shell commands: ls, cat, echo, mkdir, rm, cp, mv, grep, curl, go, python3, git, sqlite, redis-cli, mysql, psql\n' +
            'File system: AlpineFS (IndexedDB persistence)';
        });
      }
    };

    // 完成
    this._tools['done'] = {
      desc: 'Signal that the task is complete. Provide a summary of what was accomplished.',
      params: { summary: 'string (required) — summary of what was accomplished' },
      exec: function(args) {
        return Promise.resolve(args.summary || 'Task complete');
      }
    };
  },

  // ── 同步执行包装器 ──
  _syncExec: function(fn) {
    try {
      var result = fn();
      // Handle async markers from Shell.exec
      if (result && result.__async) {
        if (result.__promise) return result.__promise;
        if (result.lang && result.code) {
          return SamAPI.code.run(result.lang, result.code, '').then(function(r) {
            return r.output || r.stdout || '(no output)';
          });
        }
        if (result.compileGo) {
          return SamAPI.code.compileGo(result.code, result.goos || 'windows', 'amd64').then(function(r) {
            return r.ok ? 'Compiled: ' + r.size + ' bytes' : 'Error: ' + r.error;
          });
        }
        return Promise.resolve(String(result));
      }
      return Promise.resolve(String(result || ''));
    } catch(e) {
      return Promise.resolve('Error: ' + e.message);
    }
  },

  // ── 异步执行包装器 ──
  _asyncExec: function(fn) {
    try {
      return fn().catch(function(e) { return 'Error: ' + e.message; });
    } catch(e) {
      return Promise.resolve('Error: ' + e.message);
    }
  },

  // ── 格式化数据库结果 ──
  _formatDBResult: function(r) {
    if (!r) return '(no result)';
    if (!r.ok) return 'Error: ' + (r.error || 'unknown');
    if (r.results && r.results.length > 0) {
      var out = '';
      for (var i = 0; i < r.results.length; i++) {
        var res = r.results[i];
        out += res.columns.join(' | ') + '\n';
        out += res.columns.map(function() { return '---'; }).join('-+-') + '\n';
        for (var j = 0; j < res.rows.length; j++) {
          out += res.columns.map(function(c) {
            return res.rows[j][c] !== null ? String(res.rows[j][c]) : 'NULL';
          }).join(' | ') + '\n';
        }
      }
      return out + '(' + (r.changes || 0) + ' rows affected)';
    }
    return 'OK (' + (r.changes || 0) + ' rows affected)';
  },

  // ── 构建 system prompt ──
  _buildSystemPrompt: function() {
    var toolList = [];
    for (var name in this._tools) {
      var tool = this._tools[name];
      var params = [];
      for (var p in tool.params) {
        params.push(p + ': ' + tool.params[p]);
      }
      toolList.push('  ' + name + ' — ' + tool.desc + '\n    params: { ' + params.join(', ') + ' }');
    }

    return 'You are Pi Agent v3, an autonomous AI agent running inside SamWebOS — a browser-based operating system.\n' +
      'You have access to the following tools:\n\n' +
      toolList.join('\n\n') + '\n\n' +
      'Each turn, respond with EXACTLY ONE JSON action:\n' +
      '{"thought":"brief reasoning","tool":"tool_name","args":{...},"done":false}\n\n' +
      'Rules:\n' +
      '- Respond with valid JSON only, no markdown, no explanation outside JSON\n' +
      '- One action per turn\n' +
      '- Use "done":true with a summary when the task is complete\n' +
      '- If a tool fails, try a different approach\n' +
      '- Be efficient: combine steps when possible\n' +
      '- For file paths, use /workspace/ as the base directory';
  },

  // ── 调用 LLM ──
  _callLLM: function(messages) {
    return fetch(this._llmUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + this._llmKey },
      body: JSON.stringify({ model: this._llmModel, messages: messages, max_tokens: 800, temperature: 0.7 })
    }).then(function(r) { return r.json(); }).then(function(d) {
      if (d.error) throw new Error(d.error.message || d.error);
      return d.choices[0].message.content;
    });
  },

  // ── 解析 LLM 响应 ──
  _parseAction: function(text) {
    var match = text.match(/\{[\s\S]*\}/);
    if (!match) {
      return { thought: text.slice(0, 200), tool: 'done', args: { summary: text }, done: true };
    }
    try {
      var a = JSON.parse(match[0]);
      if (!a.tool) a.tool = 'done';
      if (!a.args) a.args = {};
      if (a.done === undefined) a.done = (a.tool === 'done');
      return a;
    } catch(e) {
      // Try to fix common JSON issues
      try {
        var fixed = match[0].replace(/,\s*}/g, '}').replace(/,\s*]/g, ']').replace(/'/g, '"');
        var a2 = JSON.parse(fixed);
        if (!a2.tool) a2.tool = 'done';
        if (!a2.args) a2.args = {};
        if (a2.done === undefined) a2.done = (a2.tool === 'done');
        return a2;
      } catch(e2) {
        return { thought: 'Failed to parse: ' + text.slice(0, 100), tool: 'done', args: { summary: text.slice(0, 200) }, done: true };
      }
    }
  },

  // ── 执行工具 ──
  _execTool: function(action) {
    var tool = this._tools[action.tool];
    if (!tool) return Promise.resolve('Error: unknown tool "' + action.tool + '". Available: ' + Object.keys(this._tools).join(', '));
    return tool.exec(action.args || {}).then(function(result) {
      return String(result).slice(0, 3000);
    }, function(error) {
      return 'Error: ' + error.message;
    });
  },

  // ── 日志 ──
  _log: function(type, msg) {
    var icons = { START: '🚀', THINK: '🧠', LLM: '💬', ACT: '⚡', OBSERVE: '👁', ERROR: '❌', DONE: '✅' };
    var entry = { step: this._steps, type: type, message: (msg || '').slice(0, 500), time: new Date().toISOString() };
    this._history.push(entry);
    var icon = icons[type] || '•';
    console.log('[Pi] ' + icon + ' [' + this._steps + '] ' + type + ': ' + (msg || '').slice(0, 150));
  },

  // ── 主运行循环 ──
  run: function(goal) {
    var self = this;
    if (this._running) return Promise.resolve({ error: 'Already running' });
    this._running = true;
    this._steps = 0;
    this._history = [];
    this._conversation = [
      { role: 'system', content: this._buildSystemPrompt() },
      { role: 'user', content: 'Goal: ' + goal + '\n\nWhat is your first action?' }
    ];

    this._log('START', goal);
    return this._loop();
  },

  _loop: function() {
    var self = this;
    if (this._steps >= this._maxSteps) {
      this._log('DONE', 'Max steps (' + this._maxSteps + ') reached');
      this._running = false;
      return Promise.resolve(this._result());
    }
    this._steps++;
    this._log('THINK', 'Step ' + this._steps + ' — asking LLM...');

    return this._callLLM(this._conversation).then(function(response) {
      self._log('LLM', response.slice(0, 200));

      var action = self._parseAction(response);
      self._log('ACT', action.tool + ' ' + JSON.stringify(action.args || {}).slice(0, 100));

      self._conversation.push({ role: 'assistant', content: response });

      if (action.done) {
        self._log('DONE', (action.args.summary || action.thought || '').slice(0, 200));
        self._running = false;
        return self._result();
      }

      return self._execTool(action).then(function(output) {
        self._log('OBSERVE', output.slice(0, 300));
        self._conversation.push({
          role: 'user',
          content: 'Observation:\n' + output + '\n\nWhat is your next action?'
        });
        return self._loop();
      });
    }).catch(function(e) {
      self._log('ERROR', e.message);
      // Retry once on LLM error
      if (self._steps < self._maxSteps) {
        self._conversation.push({ role: 'user', content: 'Error: ' + e.message + '\n\nPlease retry with a different approach.' });
        return self._loop();
      }
      self._running = false;
      return self._result();
    });
  },

  // ── 结果 ──
  _result: function() {
    return {
      version: this.version,
      steps: this._steps,
      history: this._history,
      conversation: this._conversation,
      tools: Object.keys(this._tools)
    };
  },

  // ── 获取当前状态（供外部检查）──
  status: function() {
    return {
      running: this._running,
      steps: this._steps,
      done: !this._running,
      history: this._history,
      tools: Object.keys(this._tools)
    };
  }
};

window.PiAgent = PiAgent;
