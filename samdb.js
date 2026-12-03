// ═══════════════════════════════════════════════════════════════
// SamDB — SamWebOS Database Engine
// SQLite (sql.js WASM) + Redis (pure JS) + MySQL/PG (compat layer)
// All in-browser, no server proxy. Persistence via IndexedDB.
// ═══════════════════════════════════════════════════════════════

var SamDB = {
  _sqlite: null,       // sql.js Database instance
  _sqliteReady: false, // init flag
  _redis: null,        // RedisEngine instance
  _redisReady: false,
  _idb: null,          // IndexedDB for persistence
  _idbReady: false,

  // ── IndexedDB helpers ──
  _initIDB: function() {
    if (this._idbReady) return Promise.resolve(this._idb);
    return new Promise(function(resolve, reject) {
      var req = indexedDB.open('SamWebOS_DB', 1);
      req.onupgradeneeded = function(e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains('sqlite')) db.createObjectStore('sqlite');
        if (!db.objectStoreNames.contains('redis')) db.createObjectStore('redis');
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      };
      req.onsuccess = function(e) {
        SamDB._idb = e.target.result;
        SamDB._idbReady = true;
        resolve(SamDB._idb);
      };
      req.onerror = function(e) { reject(e.target.error); };
    });
  },

  _idbGet: function(store, key) {
    return this._initIDB().then(function(db) {
      return new Promise(function(resolve) {
        var tx = db.transaction(store, 'readonly');
        var req = tx.objectStore(store).get(key);
        req.onsuccess = function() { resolve(req.result); };
        req.onerror = function() { resolve(null); };
      });
    });
  },

  _idbPut: function(store, key, val) {
    return this._initIDB().then(function(db) {
      return new Promise(function(resolve) {
        var tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(val, key);
        tx.oncomplete = function() { resolve(true); };
        tx.onerror = function() { resolve(false); };
      });
    });
  },

  // ═══════════════════════════════════════════════════════════
  // SQLite — powered by sql.js (WASM SQLite compiled to JS)
  // ═══════════════════════════════════════════════════════════
  sqlite: {
    _initPromise: null,

    _init: function() {
      if (this._initPromise) return this._initPromise;
      this._initPromise = SamDB._initIDB().then(function() {
        // Load sql.js from CDN if not already loaded
        return new Promise(function(resolve, reject) {
          if (typeof initSqlJs !== 'undefined') {
            resolve(initSqlJs({ locateFile: function(f) { return 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/' + f; } }));
            return;
          }
          // Dynamically load sql.js
          var script = document.createElement('script');
          script.src = 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/sql-wasm.js';
          script.onload = function() {
            if (typeof initSqlJs === 'undefined') { reject(new Error('sql.js failed to load')); return; }
            resolve(initSqlJs({ locateFile: function(f) { return 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/' + f; } }));
          };
          script.onerror = function() { reject(new Error('Failed to load sql.js from CDN')); };
          document.head.appendChild(script);
        });
      }).then(function(SQL) {
        // Try to restore from IndexedDB
        return SamDB._idbGet('sqlite', 'database').then(function(savedData) {
          if (savedData) {
            SamDB._sqlite = new SQL.Database(new Uint8Array(savedData));
          } else {
            SamDB._sqlite = new SQL.Database();
          }
          SamDB._sqliteReady = true;
          SamDB._sqlite._SQL = SQL; // keep ref for export
          return SamDB._sqlite;
        });
      });
      return this._initPromise;
    },

    _persist: function() {
      if (!SamDB._sqlite) return Promise.resolve(false);
      var data = SamDB._sqlite.export();
      return SamDB._idbPut('sqlite', 'database', data.buffer);
    },

    // Execute SQL (supports multiple statements separated by ;)
    exec: function(sql) {
      if (!SamDB._sqliteReady) return { __async: true, __promise: this._init().then(function() { return SamDB.sqlite.exec(sql); }) };
      try {
        var results = [];
        SamDB._sqlite.run(sql); // execute (can be multiple statements)
        // For SELECT, we need to use .exec() which returns result set
        var stmt = SamDB._sqlite.exec(sql);
        if (stmt && stmt.length > 0) {
          for (var i = 0; i < stmt.length; i++) {
            results.push({
              columns: stmt[i].columns,
              rows: stmt[i].values.map(function(row) {
                var obj = {};
                for (var c = 0; c < stmt[i].columns.length; c++) {
                  obj[stmt[i].columns[c]] = row[c];
                }
                return obj;
              })
            });
          }
        }
        this._persist();
        return { ok: true, results: results, changes: SamDB._sqlite.getRowsModified() };
      } catch(e) {
        return { ok: false, error: e.message };
      }
    },

    // Query with params (prepared statement)
    query: function(sql, params) {
      if (!SamDB._sqliteReady) return { __async: true, __promise: this._init().then(function() { return SamDB.sqlite.query(sql, params); }) };
      try {
        var stmt = SamDB._sqlite.prepare(sql);
        stmt.bind(params || []);
        var rows = [];
        while (stmt.step()) {
          rows.push(stmt.getAsObject());
        }
        stmt.free();
        return { ok: true, rows: rows };
      } catch(e) {
        return { ok: false, error: e.message };
      }
    },

    // List all tables
    tables: function() {
      if (!SamDB._sqliteReady) return { __async: true, __promise: this._init().then(function() { return SamDB.sqlite.tables(); }) };
      var r = SamDB._sqlite.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
      var names = [];
      if (r && r.length > 0) {
        for (var i = 0; i < r[0].values.length; i++) {
          names.push(r[0].values[i][0]);
        }
      }
      return { ok: true, tables: names };
    },

    // Get table schema
    schema: function(tableName) {
      if (!SamDB._sqliteReady) return { __async: true, __promise: this._init().then(function() { return SamDB.sqlite.schema(tableName); }) };
      var r = SamDB._sqlite.exec("PRAGMA table_info(" + tableName + ")");
      var cols = [];
      if (r && r.length > 0) {
        for (var i = 0; i < r[0].values.length; i++) {
          cols.push({
            cid: r[0].values[i][0],
            name: r[0].values[i][1],
            type: r[0].values[i][2],
            notNull: r[0].values[i][3],
            defaultValue: r[0].values[i][4],
            pk: r[0].values[i][5]
          });
        }
      }
      return { ok: true, schema: cols };
    },

    // Export database as binary
    export: function() {
      if (!SamDB._sqlite) return { ok: false, error: 'SQLite not initialized' };
      var data = SamDB._sqlite.export();
      return { ok: true, size: data.length, base64: btoa(String.fromCharCode.apply(null, data)) };
    },

    // Import database from binary
    import: function(base64) {
      return this._init().then(function() {
        try {
          var binary = atob(base64);
          var bytes = new Uint8Array(binary.length);
          for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          if (SamDB._sqlite) SamDB._sqlite.close();
          SamDB._sqlite = new SamDB._sqlite._SQL.Database(bytes);
          SamDB._sqlite._SQL = SamDB._sqlite._SQL;
          return SamDB.sqlite._persist().then(function() {
            return { ok: true, size: bytes.length };
          });
        } catch(e) {
          return { ok: false, error: e.message };
        }
      });
    },

    // Reset (drop all tables)
    reset: function() {
      if (!SamDB._sqliteReady) return { ok: false, error: 'SQLite not initialized' };
      SamDB._sqlite.run("SELECT name FROM sqlite_master WHERE type='table'").forEach(function() {});
      var r = SamDB._sqlite.exec("SELECT name FROM sqlite_master WHERE type='table'");
      if (r && r.length > 0) {
        for (var i = 0; i < r[0].values.length; i++) {
          SamDB._sqlite.run("DROP TABLE IF EXISTS " + r[0].values[i][0]);
        }
      }
      this._persist();
      return { ok: true, message: 'All tables dropped' };
    }
  },

  // ═══════════════════════════════════════════════════════════
  // Redis — Pure JS in-memory with IndexedDB persistence
  // Supports: String, Hash, List, Set, Sorted Set, Keys, TTL
  // ═══════════════════════════════════════════════════════════
  redis: {
    _data: null,    // Map<string, {type, value, expire}>
    _initPromise: null,

    _init: function() {
      if (this._initPromise) return this._initPromise;
      var self = this;
      this._initPromise = SamDB._initIDB().then(function() {
        return SamDB._idbGet('redis', 'data');
      }).then(function(saved) {
        if (saved) {
          // Restore from IndexedDB — saved is a plain object
          self._data = new Map();
          for (var k in saved) {
            self._data.set(k, saved[k]);
          }
        } else {
          self._data = new Map();
        }
        SamDB._redisReady = true;
        return self._data;
      });
      return this._initPromise;
    },

    _persist: function() {
      if (!this._data) return Promise.resolve(false);
      var obj = {};
      this._data.forEach(function(v, k) { obj[k] = v; });
      return SamDB._idbPut('redis', 'data', obj);
    },

    _checkExpire: function(key) {
      if (!this._data) return false;
      var entry = this._data.get(key);
      if (!entry) return false;
      if (entry.expire && Date.now() > entry.expire) {
        this._data.delete(key);
        return false;
      }
      return true;
    },

    _getType: function(val) {
      if (typeof val === 'string') return 'string';
      if (Array.isArray(val)) return 'list';
      if (val instanceof Set) return 'set';
      if (val && val.__sortedSet) return 'zset';
      if (val && typeof val === 'object') return 'hash';
      return 'string';
    },

    // Execute a Redis command
    exec: function(cmd) {
      if (!SamDB._redisReady) {
        return { __async: true, __promise: this._init().then(function() { return SamDB.redis.exec(cmd); }) };
      }
      try {
        var parts = this._parseCommand(cmd);
        if (!parts || parts.length === 0) return { ok: false, error: 'Empty command' };
        var op = parts[0].toUpperCase();
        var key, entry, result;

        switch (op) {
          // ── String commands ──
          case 'SET':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for SET' };
            key = parts[1];
            var setVal = parts[2];
            var setOpts = {};
            for (var si = 3; si < parts.length; si++) {
              if (parts[si].toUpperCase() === 'EX' && parts[si+1]) { setOpts.expire = Date.now() + parseInt(parts[++si]) * 1000; }
              else if (parts[si].toUpperCase() === 'PX' && parts[si+1]) { setOpts.expire = Date.now() + parseInt(parts[++si]); }
              else if (parts[si].toUpperCase() === 'NX') { if (this._data.has(key) && this._checkExpire(key)) return { ok: true, result: null }; }
              else if (parts[si].toUpperCase() === 'XX') { if (!this._checkExpire(key)) return { ok: true, result: null }; }
            }
            this._data.set(key, { type: 'string', value: setVal, expire: setOpts.expire || 0 });
            this._persist();
            return { ok: true, result: 'OK' };

          case 'GET':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for GET' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: null };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'string') return { ok: true, result: null };
            return { ok: true, result: entry.value };

          case 'DEL':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for DEL' };
            var deleted = 0;
            for (var di = 1; di < parts.length; di++) {
              if (this._data.has(parts[di])) { this._data.delete(parts[di]); deleted++; }
            }
            if (deleted > 0) this._persist();
            return { ok: true, result: deleted };

          case 'EXISTS':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for EXISTS' };
            var count = 0;
            for (var ei = 1; ei < parts.length; ei++) {
              if (this._checkExpire(parts[ei])) count++;
            }
            return { ok: true, result: count };

          case 'EXPIRE':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for EXPIRE' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            entry.expire = Date.now() + parseInt(parts[2]) * 1000;
            this._persist();
            return { ok: true, result: 1 };

          case 'TTL':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for TTL' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: -2 };
            entry = this._data.get(parts[1]);
            if (!entry.expire) return { ok: true, result: -1 };
            return { ok: true, result: Math.floor((entry.expire - Date.now()) / 1000) };

          case 'INCR':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for INCR' };
            if (!this._checkExpire(parts[1])) { this._data.set(parts[1], { type: 'string', value: '1', expire: 0 }); this._persist(); return { ok: true, result: 1 }; }
            entry = this._data.get(parts[1]);
            if (entry.type !== 'string') return { ok: false, error: 'ERR value is not an integer or out of range' };
            var nv = parseInt(entry.value || '0') + 1;
            entry.value = String(nv);
            this._persist();
            return { ok: true, result: nv };

          case 'DECR':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for DECR' };
            if (!this._checkExpire(parts[1])) { this._data.set(parts[1], { type: 'string', value: '-1', expire: 0 }); this._persist(); return { ok: true, result: -1 }; }
            entry = this._data.get(parts[1]);
            if (entry.type !== 'string') return { ok: false, error: 'ERR value is not an integer or out of range' };
            var dv = parseInt(entry.value || '0') - 1;
            entry.value = String(dv);
            this._persist();
            return { ok: true, result: dv };

          case 'APPEND':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for APPEND' };
            if (!this._checkExpire(parts[1])) { this._data.set(parts[1], { type: 'string', value: parts[2], expire: 0 }); this._persist(); return { ok: true, result: parts[2].length }; }
            entry = this._data.get(parts[1]);
            if (entry.type !== 'string') return { ok: false, error: 'WRONGTYPE Operation against a key holding the wrong kind of value' };
            entry.value += parts[2];
            this._persist();
            return { ok: true, result: entry.value.length };

          case 'MSET':
            if (parts.length < 3 || parts.length % 2 === 0) return { ok: false, error: 'ERR wrong number of arguments for MSET' };
            for (var mi = 1; mi < parts.length; mi += 2) {
              this._data.set(parts[mi], { type: 'string', value: parts[mi+1], expire: 0 });
            }
            this._persist();
            return { ok: true, result: 'OK' };

          case 'MGET':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for MGET' };
            var mgetResults = [];
            for (var gi = 1; gi < parts.length; gi++) {
              if (this._checkExpire(parts[gi])) {
                entry = this._data.get(parts[gi]);
                mgetResults.push(entry && entry.type === 'string' ? entry.value : null);
              } else {
                mgetResults.push(null);
              }
            }
            return { ok: true, result: mgetResults };

          // ── Hash commands ──
          case 'HSET':
            if (parts.length < 4 || parts.length % 2 !== 0) return { ok: false, error: 'ERR wrong number of arguments for HSET' };
            key = parts[1];
            if (!this._checkExpire(key)) { this._data.set(key, { type: 'hash', value: {}, expire: 0 }); }
            entry = this._data.get(key);
            if (entry.type !== 'hash') return { ok: false, error: 'WRONGTYPE Operation against a key holding the wrong kind of value' };
            var hsetCount = 0;
            for (var hi = 2; hi < parts.length; hi += 2) {
              if (entry.value[parts[hi]] === undefined) hsetCount++;
              entry.value[parts[hi]] = parts[hi+1];
            }
            this._persist();
            return { ok: true, result: hsetCount };

          case 'HGET':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for HGET' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: null };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'hash') return { ok: true, result: null };
            return { ok: true, result: entry.value[parts[2]] || null };

          case 'HGETALL':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for HGETALL' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: {} };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'hash') return { ok: true, result: {} };
            return { ok: true, result: entry.value };

          case 'HDEL':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for HDEL' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'hash') return { ok: true, result: 0 };
            var hdeleted = 0;
            for (var hdi = 2; hdi < parts.length; hdi++) {
              if (entry.value[parts[hdi]] !== undefined) { delete entry.value[parts[hdi]]; hdeleted++; }
            }
            this._persist();
            return { ok: true, result: hdeleted };

          case 'HKEYS':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for HKEYS' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: [] };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'hash') return { ok: true, result: [] };
            return { ok: true, result: Object.keys(entry.value) };

          case 'HVALS':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for HVALS' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: [] };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'hash') return { ok: true, result: [] };
            return { ok: true, result: Object.values(entry.value) };

          case 'HLEN':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for HLEN' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'hash') return { ok: true, result: 0 };
            return { ok: true, result: Object.keys(entry.value).length };

          // ── List commands ──
          case 'LPUSH':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for LPUSH' };
            key = parts[1];
            if (!this._checkExpire(key)) { this._data.set(key, { type: 'list', value: [], expire: 0 }); }
            entry = this._data.get(key);
            if (entry.type !== 'list') return { ok: false, error: 'WRONGTYPE Operation against a key holding the wrong kind of value' };
            for (var li = 2; li < parts.length; li++) entry.value.unshift(parts[li]);
            this._persist();
            return { ok: true, result: entry.value.length };

          case 'RPUSH':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for RPUSH' };
            key = parts[1];
            if (!this._checkExpire(key)) { this._data.set(key, { type: 'list', value: [], expire: 0 }); }
            entry = this._data.get(key);
            if (entry.type !== 'list') return { ok: false, error: 'WRONGTYPE Operation against a key holding the wrong kind of value' };
            for (var ri = 2; ri < parts.length; ri++) entry.value.push(parts[ri]);
            this._persist();
            return { ok: true, result: entry.value.length };

          case 'LPOP':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for LPOP' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: null };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'list') return { ok: true, result: null };
            var lpopVal = entry.value.shift();
            if (entry.value.length === 0) this._data.delete(parts[1]);
            this._persist();
            return { ok: true, result: lpopVal };

          case 'RPOP':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for RPOP' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: null };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'list') return { ok: true, result: null };
            var rpopVal = entry.value.pop();
            if (entry.value.length === 0) this._data.delete(parts[1]);
            this._persist();
            return { ok: true, result: rpopVal };

          case 'LRANGE':
            if (parts.length < 4) return { ok: false, error: 'ERR wrong number of arguments for LRANGE' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: [] };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'list') return { ok: true, result: [] };
            var start = parseInt(parts[2]);
            var stop = parseInt(parts[3]);
            if (start < 0) start = Math.max(0, entry.value.length + start);
            if (stop < 0) stop = entry.value.length + stop;
            return { ok: true, result: entry.value.slice(start, stop + 1) };

          case 'LLEN':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for LLEN' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'list') return { ok: true, result: 0 };
            return { ok: true, result: entry.value.length };

          // ── Set commands ──
          case 'SADD':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for SADD' };
            key = parts[1];
            if (!this._checkExpire(key)) { this._data.set(key, { type: 'set', value: new Set(), expire: 0 }); }
            entry = this._data.get(key);
            if (entry.type !== 'set') return { ok: false, error: 'WRONGTYPE Operation against a key holding the wrong kind of value' };
            var saddCount = 0;
            for (var sai = 2; sai < parts.length; sai++) {
              if (!entry.value.has(parts[sai])) { entry.value.add(parts[sai]); saddCount++; }
            }
            this._persist();
            return { ok: true, result: saddCount };

          case 'SMEMBERS':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for SMEMBERS' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: [] };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'set') return { ok: true, result: [] };
            return { ok: true, result: Array.from(entry.value) };

          case 'SREM':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for SREM' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'set') return { ok: true, result: 0 };
            var sremCount = 0;
            for (var sri = 2; sri < parts.length; sri++) {
              if (entry.value.has(parts[sri])) { entry.value.delete(parts[sri]); sremCount++; }
            }
            if (entry.value.size === 0) this._data.delete(parts[1]);
            this._persist();
            return { ok: true, result: sremCount };

          case 'SCARD':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for SCARD' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'set') return { ok: true, result: 0 };
            return { ok: true, result: entry.value.size };

          case 'SISMEMBER':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for SISMEMBER' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'set') return { ok: true, result: 0 };
            return { ok: true, result: entry.value.has(parts[2]) ? 1 : 0 };

          // ── Sorted Set commands ──
          case 'ZADD':
            if (parts.length < 4 || parts.length % 2 !== 0) return { ok: false, error: 'ERR wrong number of arguments for ZADD' };
            key = parts[1];
            if (!this._checkExpire(key)) { this._data.set(key, { type: 'zset', value: new Map(), expire: 0 }); }
            entry = this._data.get(key);
            if (entry.type !== 'zset') return { ok: false, error: 'WRONGTYPE Operation against a key holding the wrong kind of value' };
            var zaddCount = 0;
            for (var zi = 2; zi < parts.length; zi += 2) {
              var score = parseFloat(parts[zi]);
              var member = parts[zi+1];
              if (!entry.value.has(member)) zaddCount++;
              entry.value.set(member, score);
            }
            this._persist();
            return { ok: true, result: zaddCount };

          case 'ZRANGE':
            if (parts.length < 4) return { ok: false, error: 'ERR wrong number of arguments for ZRANGE' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: [] };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'zset') return { ok: true, result: [] };
            var zstart = parseInt(parts[2]);
            var zstop = parseInt(parts[3]);
            var sorted = Array.from(entry.value.entries()).sort(function(a, b) { return a[1] - b[1]; });
            if (zstart < 0) zstart = Math.max(0, sorted.length + zstart);
            if (zstop < 0) zstop = sorted.length + zstop;
            var withScores = parts.indexOf('WITHSCORES') >= 0;
            var zresult = [];
            for (var zri = zstart; zri <= zstop && zri < sorted.length; zri++) {
              if (withScores) { zresult.push(sorted[zri][0], String(sorted[zri][1])); }
              else { zresult.push(sorted[zri][0]); }
            }
            return { ok: true, result: zresult };

          case 'ZSCORE':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for ZSCORE' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: null };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'zset') return { ok: true, result: null };
            var sc = entry.value.get(parts[2]);
            return { ok: true, result: sc !== undefined ? String(sc) : null };

          case 'ZCARD':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for ZCARD' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'zset') return { ok: true, result: 0 };
            return { ok: true, result: entry.value.size };

          case 'ZREM':
            if (parts.length < 3) return { ok: false, error: 'ERR wrong number of arguments for ZREM' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 0 };
            entry = this._data.get(parts[1]);
            if (!entry || entry.type !== 'zset') return { ok: true, result: 0 };
            var zremCount = 0;
            for (var zdi = 2; zdi < parts.length; zdi++) {
              if (entry.value.has(parts[zdi])) { entry.value.delete(parts[zdi]); zremCount++; }
            }
            if (entry.value.size === 0) this._data.delete(parts[1]);
            this._persist();
            return { ok: true, result: zremCount };

          // ── Key commands ──
          case 'KEYS':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for KEYS' };
            var pattern = parts[1];
            // Convert Redis glob pattern to regex
            var regexStr = pattern.replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\[/g, '[');
            var regex;
            try { regex = new RegExp('^' + regexStr + '$'); } catch(e) { regex = new RegExp('^' + pattern + '$'); }
            var keys = [];
            this._data.forEach(function(v, k) {
              if (SamDB.redis._checkExpire(k) && regex.test(k)) keys.push(k);
            });
            return { ok: true, result: keys };

          case 'TYPE':
            if (parts.length < 2) return { ok: false, error: 'ERR wrong number of arguments for TYPE' };
            if (!this._checkExpire(parts[1])) return { ok: true, result: 'none' };
            entry = this._data.get(parts[1]);
            if (!entry) return { ok: true, result: 'none' };
            return { ok: true, result: entry.type };

          case 'FLUSHDB':
          case 'FLUSHALL':
            this._data.clear();
            this._persist();
            return { ok: true, result: 'OK' };

          case 'DBSIZE':
            var dbSize = 0;
            this._data.forEach(function(v, k) { if (SamDB.redis._checkExpire(k)) dbSize++; });
            return { ok: true, result: dbSize };

          case 'PING':
            return { ok: true, result: 'PONG' };

          case 'INFO':
            var infoStr = '# Server\r\nredis_version:7.0.0 (SamWebOS)\r\n# Keyspace\r\n';
            var dbInfo = 0;
            this._data.forEach(function(v, k) { if (SamDB.redis._checkExpire(k)) dbInfo++; });
            infoStr += 'db0:keys=' + dbInfo + ',expires=0,avg_ttl=0\r\n';
            return { ok: true, result: infoStr };

          default:
            return { ok: false, error: "ERR unknown command '" + op + "'" };
        }
      } catch(e) {
        return { ok: false, error: e.message };
      }
    },

    // Parse Redis command string — handles quoted strings
    _parseCommand: function(cmd) {
      var parts = [];
      var i = 0;
      while (i < cmd.length) {
        // Skip whitespace
        while (i < cmd.length && (cmd[i] === ' ' || cmd[i] === '\t')) i++;
        if (i >= cmd.length) break;
        if (cmd[i] === '"' || cmd[i] === "'") {
          var quote = cmd[i++];
          var str = '';
          while (i < cmd.length && cmd[i] !== quote) {
            if (cmd[i] === '\\' && i + 1 < cmd.length) { str += cmd[i+1]; i += 2; }
            else { str += cmd[i++]; }
          }
          i++; // skip closing quote
          parts.push(str);
        } else {
          var word = '';
          while (i < cmd.length && cmd[i] !== ' ' && cmd[i] !== '\t') word += cmd[i++];
          parts.push(word);
        }
      }
      return parts;
    },

    // Get all data (for debugging)
    dump: function() {
      if (!SamDB._redisReady) return { __async: true, __promise: this._init().then(function() { return SamDB.redis.dump(); }) };
      var obj = {};
      this._data.forEach(function(v, k) {
        var val = v.value;
        if (val instanceof Set) val = Array.from(val);
        else if (val instanceof Map) val = Array.from(val.entries());
        obj[k] = { type: v.type, value: val, expire: v.expire };
      });
      return { ok: true, data: obj, size: this._data.size };
    },

    // Reset
    reset: function() {
      if (!this._data) return { ok: false, error: 'Redis not initialized' };
      this._data.clear();
      this._persist();
      return { ok: true, message: 'All keys flushed' };
    }
  },

  // ═══════════════════════════════════════════════════════════
  // MySQL compat layer — translates MySQL syntax to SQLite
  // ═══════════════════════════════════════════════════════════
  mysql: {
    _translate: function(sql) {
      var s = sql;
      // MySQL → SQLite syntax translation
      // AUTO_INCREMENT → AUTOINCREMENT
      s = s.replace(/AUTO_INCREMENT/gi, 'AUTOINCREMENT');
      // INT(11) → INTEGER, TINYINT → INTEGER, etc.
      s = s.replace(/TINYINT\(\d+\)/gi, 'INTEGER');
      s = s.replace(/SMALLINT\(\d+\)/gi, 'INTEGER');
      s = s.replace(/MEDIUMINT\(\d+\)/gi, 'INTEGER');
      s = s.replace(/INT\(\d+\)/gi, 'INTEGER');
      s = s.replace(/BIGINT\(\d+\)/gi, 'INTEGER');
      s = s.replace(/INT/gi, 'INTEGER');
      // VARCHAR(n) → TEXT
      s = s.replace(/VARCHAR\(\d+\)/gi, 'TEXT');
      s = s.replace(/CHAR\(\d+\)/gi, 'TEXT');
      // DATETIME → TEXT, DATE → TEXT, TIMESTAMP → TEXT
      s = s.replace(/DATETIME/gi, 'TEXT');
      s = s.replace(/TIMESTAMP/gi, 'TEXT');
      s = s.replace(/DATE/gi, 'TEXT');
      // TEXT types
      s = s.replace(/LONGTEXT/gi, 'TEXT');
      s = s.replace(/MEDIUMTEXT/gi, 'TEXT');
      s = s.replace(/TINYTEXT/gi, 'TEXT');
      // BLOB types
      s = s.replace(/LONGBLOB/gi, 'BLOB');
      s = s.replace(/MEDIUMBLOB/gi, 'BLOB');
      s = s.replace(/TINYBLOB/gi, 'BLOB');
      // DOUBLE → REAL, FLOAT → REAL, DECIMAL → REAL
      s = s.replace(/DOUBLE/gi, 'REAL');
      s = s.replace(/FLOAT/gi, 'REAL');
      s = s.replace(/DECIMAL\(\d+,\d+\)/gi, 'REAL');
      // ENUM('a','b') → TEXT
      s = s.replace(/ENUM\([^)]+\)/gi, 'TEXT');
      // SET('a','b') → TEXT
      s = s.replace(/SET\([^)]+\)/gi, 'TEXT');
      // ENGINE=InnoDB DEFAULT CHARSET=utf8 → remove
      s = s.replace(/ENGINE\s*=\s*\w+/gi, '');
      s = s.replace(/DEFAULT\s+CHARSET\s*=\s*\w+/gi, '');
      s = s.replace(/COLLATE\s*=\s*\w+/gi, '');
      s = s.replace(/COLLATE\s+\w+/gi, '');
      // COMMENT 'xxx' → remove
      s = s.replace(/COMMENT\s+'[^']*'/gi, '');
      // ON UPDATE CURRENT_TIMESTAMP → remove
      s = s.replace(/ON\s+UPDATE\s+CURRENT_TIMESTAMP/gi, '');
      // UNSIGNED → remove
      s = s.replace(/UNSIGNED/gi, '');
      // ZEROFILL → remove
      s = s.replace(/ZEROFILL/gi, '');
      // `backticks` → "double quotes" (SQLite uses double quotes for identifiers)
      s = s.replace(/`([^`]+)`/g, '"$1"');
      // NOW() → datetime('now')
      s = s.replace(/NOW\(\)/gi, "datetime('now')");
      // CURDATE() → date('now')
      s = s.replace(/CURDATE\(\)/gi, "date('now')");
      // UNIX_TIMESTAMP() → strftime('%s','now')
      s = s.replace(/UNIX_TIMESTAMP\(\)/gi, "strftime('%s','now')");
      // IFNULL already works in SQLite
      // GROUP_CONCAT already works in SQLite
      // Remove trailing comma before )
      s = s.replace(/,\s*\)/g, ')');
      // Clean up extra spaces
      s = s.replace(/\s+/g, ' ').trim();
      return s;
    },

    exec: function(sql) {
      var translated = this._translate(sql);
      var r = SamDB.sqlite.exec(translated);
      if (!r.ok) r.engine = 'mysql→sqlite';
      return r;
    },

    query: function(sql, params) {
      var translated = this._translate(sql);
      return SamDB.sqlite.query(translated, params);
    },

    tables: function() { return SamDB.sqlite.tables(); },
    schema: function(t) { return SamDB.sqlite.schema(t); }
  },

  // ═══════════════════════════════════════════════════════════
  // PostgreSQL compat layer — translates PG syntax to SQLite
  // ═══════════════════════════════════════════════════════════
  postgres: {
    _translate: function(sql) {
      var s = sql;
      // PostgreSQL → SQLite syntax translation
      // SERIAL → INTEGER PRIMARY KEY AUTOINCREMENT
      s = s.replace(/SERIAL\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT');
      s = s.replace(/BIGSERIAL\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT');
      // PG types → SQLite types
      s = s.replace(/SMALLINT/gi, 'INTEGER');
      s = s.replace(/BIGINT/gi, 'INTEGER');
      s = s.replace(/INT\b/gi, 'INTEGER');
      s = s.replace(/INTEGER\b/gi, 'INTEGER');
      s = s.replace(/VARCHAR(\(\d+\))?/gi, 'TEXT');
      s = s.replace(/CHAR(\(\d+\))?/gi, 'TEXT');
      s = s.replace(/TEXT/gi, 'TEXT');
      s = s.replace(/BOOLEAN/gi, 'INTEGER');
      s = s.replace(/BOOL/gi, 'INTEGER');
      s = s.replace(/REAL/gi, 'REAL');
      s = s.replace(/DOUBLE\s+PRECISION/gi, 'REAL');
      s = s.replace(/NUMERIC(\(\d+,\d+\))?/gi, 'REAL');
      s = s.replace(/DECIMAL(\(\d+,\d+\))?/gi, 'REAL');
      s = s.replace(/TIMESTAMP(\s+WITH\s+TIME\s+ZONE|\s+WITHOUT\s+TIME\s+ZONE)?/gi, 'TEXT');
      s = s.replace(/TIMESTAMPTZ/gi, 'TEXT');
      s = s.replace(/DATE/gi, 'TEXT');
      s = s.replace(/TIME(\s+WITH\s+TIME\s+ZONE|\s+WITHOUT\s+TIME\s+ZONE)?/gi, 'TEXT');
      s = s.replace(/BYTEA/gi, 'BLOB');
      s = s.replace(/UUID/gi, 'TEXT');
      s = s.replace(/JSONB?/gi, 'TEXT');
      // PG functions
      s = s.replace(/NOW\(\)/gi, "datetime('now')");
      s = s.replace(/CURRENT_TIMESTAMP/gi, "datetime('now')");
      s = s.replace(/CURRENT_DATE/gi, "date('now')");
      s = s.replace(/EXTRACT\s*\(\s*EPOCH\s+FROM\s+([^)]+)\)/gi, "strftime('%s',$1)");
      // ::type casts → remove (SQLite is dynamically typed)
      s = s.replace(/::\w+(\(\d+\))?/gi, '');
      // ILIKE → LIKE (SQLite doesn't have ILIKE, LIKE is case-insensitive for ASCII)
      s = s.replace(/ILIKE/gi, 'LIKE');
      // RETURNING clause → remove (SQLite doesn't support in older versions)
      s = s.replace(/RETURNING\s+.+$/gi, '');
      // $1, $2 → ?, ?, ? (PG uses $N for params, SQLite uses ?)
      var paramIdx = 0;
      s = s.replace(/\$(\d+)/g, function() { paramIdx++; return '?'; });
      // "double quotes" for identifiers (PG style, also works in SQLite)
      // 'single quotes' for strings (same in both)
      // Remove trailing comma before )
      s = s.replace(/,\s*\)/g, ')');
      // Clean up
      s = s.replace(/\s+/g, ' ').trim();
      return s;
    },

    exec: function(sql) {
      var translated = this._translate(sql);
      var r = SamDB.sqlite.exec(translated);
      if (!r.ok) r.engine = 'postgres→sqlite';
      return r;
    },

    query: function(sql, params) {
      var translated = this._translate(sql);
      return SamDB.sqlite.query(translated, params);
    },

    tables: function() { return SamDB.sqlite.tables(); },
    schema: function(t) { return SamDB.sqlite.schema(t); }
  },

  // ── Unified query interface ──
  query: function(dbType, sql, params) {
    dbType = (dbType || 'sqlite').toLowerCase();
    if (dbType === 'sqlite') return this.sqlite.exec(sql);
    if (dbType === 'mysql') return this.mysql.exec(sql);
    if (dbType === 'postgres' || dbType === 'pg' || dbType === 'postgresql') return this.postgres.exec(sql);
    if (dbType === 'redis') return this.redis.exec(sql);
    return { ok: false, error: 'Unknown database type: ' + dbType };
  },

  // ── Status ──
  status: function() {
    return {
      sqlite: { available: true, engine: 'sql.js (WASM)', persistence: 'IndexedDB' },
      redis: { available: true, engine: 'pure JS', persistence: 'IndexedDB', commands: 40 },
      mysql: { available: true, engine: 'compat layer → SQLite', dialect: 'MySQL 8.x compatible' },
      postgres: { available: true, engine: 'compat layer → SQLite', dialect: 'PostgreSQL 15.x compatible' }
    };
  }
};
