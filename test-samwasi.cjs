// Test SamWASI Runtime — Node.js
var { VirtualFS, WASIHost, WASIRunner, GoCompiler, WasmInspector } = require('./samwasi.cjs');

var pass = 0, fail = 0;
function assert(cond, msg) {
  if (cond) { pass++; console.log('  ✅ ' + msg); }
  else { fail++; console.log('  ❌ ' + msg); }
}

console.log('═══════════════════════════════════════════');
console.log('TEST SUITE — SamWASI Runtime');
console.log('═══════════════════════════════════════════\n');

// ── Test 1: VirtualFS ──
console.log('[Test 1] VirtualFS');
var vfs = new VirtualFS();
vfs.write('/test.txt', 'hello world');
assert(vfs.exists('/test.txt'), 'file exists after write');
assert(vfs.read('/test.txt') !== null, 'read returns content');
assert(new TextDecoder().decode(vfs.read('/test.txt')) === 'hello world', 'content matches');
var fd = vfs.open('/test.txt', 'r');
assert(fd >= 3, 'open returns fd >= 3');
var data = vfs.readFd(fd, 5);
assert(new TextDecoder().decode(data) === 'hello', 'readFd reads partial');
data = vfs.readFd(fd, 10);
assert(new TextDecoder().decode(data) === ' world', 'readFd continues from offset');
vfs.close(fd);
vfs.write('/other.txt', 'data');
assert(vfs.listDir('/').length === 2, 'listDir returns 2 files');

// ── Test 2: WASIHost ──
console.log('\n[Test 2] WASIHost');
var wasi = new WASIHost({ args: ['prog', 'arg1'], env: { FOO: 'bar' } });
assert(wasi.args.length === 2, 'args stored');
assert(wasi.env.FOO === 'bar', 'env stored');
assert(wasi.exitCode === 0, 'exitCode defaults to 0');
var imports = wasi.getImports();
assert('wasi_snapshot_preview1' in imports, 'WASI imports namespace exists');
assert(typeof imports.wasi_snapshot_preview1.fd_write === 'function', 'fd_write import exists');
assert(typeof imports.wasi_snapshot_preview1.fd_read === 'function', 'fd_read import exists');
assert(typeof imports.wasi_snapshot_preview1.proc_exit === 'function', 'proc_exit import exists');
assert(typeof imports.wasi_snapshot_preview1.args_get === 'function', 'args_get import exists');
assert(typeof imports.wasi_snapshot_preview1.environ_get === 'function', 'environ_get import exists');
assert(typeof imports.wasi_snapshot_preview1.random_get === 'function', 'random_get import exists');
assert(typeof imports.wasi_snapshot_preview1.clock_time_get === 'function', 'clock_time_get import exists');
assert(typeof imports.wasi_snapshot_preview1.path_open === 'function', 'path_open import exists');
assert(typeof imports.wasi_snapshot_preview1.fd_close === 'function', 'fd_close import exists');
assert(typeof imports.wasi_snapshot_preview1.fd_seek === 'function', 'fd_seek import exists');
assert(typeof imports.wasi_snapshot_preview1.fd_fdstat_get === 'function', 'fd_fdstat_get import exists');
assert(typeof imports.wasi_snapshot_preview1.sched_yield === 'function', 'sched_yield import exists');

// ── Test 3: WasmInspector — minimal WASM ──
console.log('\n[Test 3] WasmInspector');
var inspector = new WasmInspector();

// Build a minimal valid WASM binary in JS
function buildMinimalWasm() {
  var bytes = [];
  // Magic + version
  bytes.push(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00);
  
  // Type section (id=1): one function type () -> ()
  var typeBody = [0x01, 0x60, 0x00, 0x00]; // 1 type, func, 0 params, 0 results
  bytes.push(0x01); // section id
  bytes.push(typeBody.length); // section size
  bytes.push.apply(bytes, typeBody);

  // Function section (id=3): 1 function, type index 0
  var funcBody = [0x01, 0x00];
  bytes.push(0x03);
  bytes.push(funcBody.length);
  bytes.push.apply(bytes, funcBody);

  // Memory section (id=5): 1 memory, min 1 page
  var memBody = [0x01, 0x00, 0x01];
  bytes.push(0x05);
  bytes.push(memBody.length);
  bytes.push.apply(bytes, memBody);

  // Export section (id=7): export memory + _start function
  var exportBody = [
    0x02, // 2 exports
    0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, // "memory" (6 chars)
    0x02, 0x00, // kind=mem, index=0
    0x06, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, // "_start"
    0x00, 0x00, // kind=func, index=0
  ];
  bytes.push(0x07);
  bytes.push(exportBody.length);
  bytes.push.apply(bytes, exportBody);

  // Code section (id=10): 1 function body
  var funcCode = [0x00, 0x0b]; // 0 locals, end
  var codeBody = [0x01]; // 1 function
  codeBody.push(funcCode.length); // body size
  codeBody.push.apply(codeBody, funcCode);
  bytes.push(0x0a);
  bytes.push(codeBody.length);
  bytes.push.apply(bytes, codeBody);

  return new Uint8Array(bytes).buffer;
}

var wasmBin = buildMinimalWasm();
var info = inspector.parse(wasmBin);
assert(info.isValid === true, 'parsed valid WASM');
assert(info.magic === 'asm', 'magic is asm');
assert(info.version === 1, 'version is 1');
assert(info.functions === 1, '1 function');
assert(info.memories === 1, '1 memory');
assert(info.exports.length === 2, '2 exports');
assert(info.exports[0].name === 'memory', 'first export is memory');
assert(info.exports[1].name === '_start', 'second export is _start');

// ── Test 4: WASIRunner — execute minimal WASM ──
console.log('\n[Test 4] WASIRunner');
var runner = new WASIRunner();

(async function() {
  try {
    var result = await runner.run(wasmBin, { args: ['test'] });
    assert(result.exitCode === 0, 'exit code 0 for empty _start');
    assert(typeof result.stdout === 'string', 'stdout is string');
    assert(typeof result.stderr === 'string', 'stderr is string');
  } catch (e) {
    assert(false, 'WASIRunner.run failed: ' + e.message);
  }

  // ── Test 5: WASIRunner with stdout ──
  console.log('\n[Test 5] WASIRunner with stdout');
  
  // Build a WASM that calls fd_write to print "Hello"
  function buildHelloWasm() {
    function uleb128(val) {
      var bytes = [];
      do {
        var b = val & 0x7f;
        val >>>= 7;
        if (val !== 0) b |= 0x80;
        bytes.push(b);
      } while (val !== 0);
      return bytes;
    }
    function strBytes(s) {
      var result = uleb128(s.length);
      for (var i = 0; i < s.length; i++) result.push(s.charCodeAt(i));
      return result;
    }
    function section(id, data) {
      return [id].concat(uleb128(data.length)).concat(data);
    }

    var bytes = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

    // Type section
    var typeData = [0x02, 0x60, 0x04, 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f, 0x60, 0x00, 0x00];
    bytes = bytes.concat(section(1, typeData));

    // Import section
    var importData = [0x01].concat(strBytes('wasi_snapshot_preview1')).concat(strBytes('fd_write')).concat([0x00, 0x00]);
    bytes = bytes.concat(section(2, importData));

    // Function section: 1 function, type index 1
    bytes = bytes.concat(section(3, [0x01, 0x01]));

    // Memory section
    bytes = bytes.concat(section(5, [0x01, 0x00, 0x01]));

    // Export section
    var exportData = [0x02]
      .concat(strBytes('memory')).concat([0x02, 0x00])
      .concat(strBytes('_start')).concat([0x00, 0x01]);
    bytes = bytes.concat(section(7, exportData));

    // Code section
    var code = [
      0x00,
      0x41, 0x08, 0x41, 0x48, 0x3a, 0x00, 0x00,
      0x41, 0x09, 0x41, 0x65, 0x3a, 0x00, 0x00,
      0x41, 0x0a, 0x41, 0x6c, 0x3a, 0x00, 0x00,
      0x41, 0x0b, 0x41, 0x6c, 0x3a, 0x00, 0x00,
      0x41, 0x0c, 0x41, 0x6f, 0x3a, 0x00, 0x00,
      0x41, 0x0d, 0x41, 0x0a, 0x3a, 0x00, 0x00,
      0x41, 0x00, 0x41, 0x08, 0x36, 0x02, 0x00,
      0x41, 0x04, 0x41, 0x06, 0x36, 0x02, 0x00,
      0x41, 0x01, 0x41, 0x00, 0x41, 0x01, 0x41, 0x10,
      0x10, 0x00,
      0x1a,
      0x0b,
    ];
    var codeData = [0x01].concat(uleb128(code.length)).concat(code);
    bytes = bytes.concat(section(10, codeData));

    return new Uint8Array(bytes).buffer;
  }

  var helloWasm = buildHelloWasm();
  var helloInfo = inspector.parse(helloWasm);
  assert(helloInfo.isValid === true, 'hello.wasm is valid');
  assert(helloInfo.imports.length === 1, 'hello.wasm has 1 import');
  // Import name check
  if (helloInfo.imports.length > 0) {
    assert(helloInfo.imports[0].name === 'fd_write', 'import is fd_write (got: ' + (helloInfo.imports[0] ? helloInfo.imports[0].name : 'none') + ')');
  } else {
    assert(false, 'hello.wasm should have 1 import');
  }

  var helloRunner = new WASIRunner();
  var stdoutCapture = '';
  var helloResult = await helloRunner.run(helloWasm, {
    onStdout: function(s) { stdoutCapture += s; }
  });
  assert(helloResult.exitCode === 0, 'hello.wasm exits 0');
  assert(helloResult.stdout === 'Hello\n', 'hello.wasm prints "Hello\\n" (got: "' + helloResult.stdout.replace(/\n/g, '\\n') + '")');
  assert(stdoutCapture === 'Hello\n', 'onStdout callback fired');

  // ── Test 6: GoCompiler API ──
  console.log('\n[Test 6] GoCompiler API');
  var compiler = new GoCompiler();
  assert(typeof compiler.load === 'function', 'load() exists');
  assert(typeof compiler.compile === 'function', 'compile() exists');
  assert(typeof compiler.runWasm === 'function', 'runWasm() exists');
  assert(compiler.gowasmBinary === null, 'gowasmBinary initially null');

  // compile without loading should fail
  var compileResult = await compiler.compile('package main\nfunc main(){}', 'test.go');
  assert(compileResult.ok === false, 'compile fails without load()');
  assert(compileResult.error.indexOf('not loaded') !== -1, 'error message mentions not loaded');

  // ── Test 7: WASIHost errno ──
  console.log('\n[Test 7] WASIHost constants');
  assert(WASIHost.ERRNO.SUCCESS === 0, 'SUCCESS = 0');
  assert(WASIHost.ERRNO.BADF === 8, 'BADF = 8');
  assert(WASIHost.ERRNO.NOSYS === 52, 'NOSYS = 52');
  assert(WASIHost.ERRNO.NOENT === 44, 'NOENT = 44');

  // ── Summary ──
  console.log('\n═══════════════════════════════════════════');
  console.log('SUMMARY: ' + pass + ' passed, ' + fail + ' failed');
  console.log('═══════════════════════════════════════════');
  process.exit(fail > 0 ? 1 : 0);
})();
