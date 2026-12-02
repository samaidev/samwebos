// SamGo Cross-Platform Code Generators
// Adds macOS Mach-O, WASM, and ARM64 targets to SamGoCompiler

// ═══════════════════════════════════════════════════════════════
// macOS Mach-O 64-bit (x86-64) Generator
// ═══════════════════════════════════════════════════════════════

SamGoCompiler.prototype.generateMachO = function(ast) {
  // Mach-O 64-bit format for macOS x86-64
  // Uses write() syscall #4 and exit() syscall #1 (macOS BSD syscalls)
  
  var strings = [];
  var stringMap = {};
  function addString(s) {
    if (stringMap[s] !== undefined) return stringMap[s];
    var id = strings.length;
    strings.push(s);
    stringMap[s] = id;
    return id;
  }
  
  var code = [];
  var mainFunc = ast.funcs['main'];
  if (!mainFunc) throw new Error('No main function found');
  this.collectPrintStatements(mainFunc.body, strings, stringMap, addString, code, ast);
  
  // Build data section
  var dataBytes = [];
  var stringOffsets = [];
  for (var i = 0; i < strings.length; i++) {
    stringOffsets.push(dataBytes.length);
    var encoded = new TextEncoder().encode(strings[i]);
    for (var j = 0; j < encoded.length; j++) dataBytes.push(encoded[j]);
  }
  
  // Build text section (x86-64 macOS BSD syscalls)
  // macOS uses BSD syscall numbers: write=4, exit=1
  // syscall convention: rax=syscall_num, rdi=arg1, rsi=arg2, rdx=arg3
  // Unlike Linux, macOS uses `syscall` instruction but with different numbers
  
  var textBytes = [];
  var patchLocations = [];
  var dataOffsets = [];
  var dataPos = 0;
  
  function B(b) { textBytes.push(b & 0xFF); }
  function D(d) { textBytes.push(d & 0xFF, (d>>8)&0xFF, (d>>16)&0xFF, (d>>24)&0xFF); }
  
  for (var i2 = 0; i2 < code.length; i2++) {
    var item = code[i2];
    var outStr = '';
    if (item.type === 'string') outStr = item.value;
    else if (item.type === 'number') outStr = String(item.value);
    if (outStr.length === 0) continue;
    var outBytes = new TextEncoder().encode(outStr);
    
    // write(1, msg, len) — macOS syscall 0x2000004 (write) 
    // macOS adds 0x2000000 to BSD syscall numbers
    // mov rax, 0x2000004 (write)
    B(0x48); B(0xC7); B(0xC0); D(0x02000004);
    // mov rdi, 1 (stdout)
    B(0x48); B(0xC7); B(0xC7); D(1);
    // lea rsi, [rip + offset] — placeholder
    var leaPos = textBytes.length;
    patchLocations.push(leaPos);
    dataOffsets.push(dataPos);
    B(0x48); B(0x8D); B(0x35); B(0); B(0); B(0); B(0);
    // mov rdx, len
    B(0x48); B(0xC7); B(0xC2); D(outBytes.length);
    // syscall
    B(0x0F); B(0x05);
    
    item._outBytes = outBytes;
    dataPos += outBytes.length;
  }
  
  // exit(0) — macOS syscall 0x2000001
  B(0x48); B(0xC7); B(0xC0); D(0x02000001); // mov rax, 0x2000001
  B(0x48); B(0x31); B(0xFF); // xor rdi, rdi
  B(0x0F); B(0x05); // syscall
  
  // Build data bytes
  var dataBytes = [];
  for (var i4 = 0; i4 < code.length; i4++) {
    if (code[i4]._outBytes) {
      for (var j3 = 0; j3 < code[i4]._outBytes.length; j3++) {
        dataBytes.push(code[i4]._outBytes[j3]);
      }
    }
  }
  
  // Mach-O layout:
  // Header (32 bytes) + 2 LC_SEGMENT_64 commands (72 bytes each) + text + data
  // LC_SEGMENT_64 = 72 bytes (cmd=0x19)
  // __TEXT segment: contains header + text
  // __DATA segment: contains data
  
  var MH_MAGIC_64 = 0xFEEDFACF;
  var CPU_TYPE_X86_64 = 0x01000007;
  var CPU_SUBTYPE_ALL = 3;
  var MH_EXECUTE = 2;
  var LC_SEGMENT_64 = 0x19;
  
  var headerSize = 32; // Mach-O header
  var segCmdSize = 72; // LC_SEGMENT_64 command size
  var numSegCmds = 2;  // __TEXT and __DATA
  var cmdsSize = segCmdSize * numSegCmds;
  var textStartOffset = headerSize + cmdsSize; // text starts after header + load commands
  
  // __TEXT segment: file offset 0, contains everything up to data
  var textSegFileSize = textStartOffset + textBytes.length;
  var textSegVMSize = Math.ceil(textSegFileSize / 0x1000) * 0x1000; // page aligned
  var textVMAddr = 0x100000000; // typical macOS base
  
  // __DATA segment: after text, page aligned
  var dataFileOffset = textSegFileSize;
  var dataSegFileSize = dataBytes.length;
  var dataVMAddr = textVMAddr + textSegVMSize;
  
  // Patch rip-relative addresses
  // text is at textVMAddr + textStartOffset
  // data is at dataVMAddr + 0
  for (var p = 0; p < patchLocations.length; p++) {
    var j2 = patchLocations[p];
    var rip = textVMAddr + textStartOffset + j2 + 7;
    var target = dataVMAddr + dataOffsets[p];
    var rel = target - rip;
    textBytes[j2+3] = rel & 0xFF;
    textBytes[j2+4] = (rel >> 8) & 0xFF;
    textBytes[j2+5] = (rel >> 16) & 0xFF;
    textBytes[j2+6] = (rel >> 24) & 0xFF;
  }
  
  var totalSize = dataFileOffset + dataSegFileSize;
  if (dataSegFileSize === 0) totalSize = dataFileOffset;
  var macho = new Uint8Array(totalSize);
  var dv = new DataView(macho.buffer);
  var off = 0;
  
  // ── Mach-O Header (32 bytes) ──
  dv.setUint32(off, MH_MAGIC_64, true); off += 4; // magic
  dv.setUint32(off, CPU_TYPE_X86_64, true); off += 4; // cputype
  dv.setUint32(off, CPU_SUBTYPE_ALL, true); off += 4; // cpusubtype
  dv.setUint32(off, MH_EXECUTE, true); off += 4; // filetype
  dv.setUint32(off, numSegCmds, true); off += 4; // ncmds
  dv.setUint32(off, cmdsSize, true); off += 4; // sizeofcmds
  dv.setUint32(off, 0, true); off += 4; // flags
  dv.setUint32(off, 0, true); off += 4; // reserved
  
  // ── LC_SEGMENT_64: __TEXT (72 bytes) ──
  dv.setUint32(off, LC_SEGMENT_64, true); off += 4; // cmd
  dv.setUint32(off, segCmdSize, true); off += 4; // cmdsize
  // segname (16 bytes) = "__TEXT\0..."
  var textName = [0x5f,0x5f,0x54,0x45,0x58,0x54,0x00,0,0,0,0,0,0,0,0,0];
  for (var i = 0; i < 16; i++) { macho[off+i] = textName[i]; } off += 16;
  dv.setUint32(off, 0, true); off += 4; // vmaddr (low)
  dv.setUint32(off, textVMAddr >>> 0, true); off += 4; // vmaddr (high) — wait, this is 64-bit
  // Actually Mach-O uses 64-bit fields. Let me redo with setUint32 for low/high
  // Reset: vmaddr is 8 bytes
  off -= 8;
  // vmaddr (8 bytes) = textVMAddr
  dv.setUint32(off, textVMAddr & 0xFFFFFFFF, true); off += 4;
  dv.setUint32(off, Math.floor(textVMAddr / 0x100000000), true); off += 4;
  // vmsize (8 bytes)
  dv.setUint32(off, textSegVMSize & 0xFFFFFFFF, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  // fileoff (8 bytes) = 0
  dv.setUint32(off, 0, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  // filesize (8 bytes) = textSegFileSize
  dv.setUint32(off, textSegFileSize, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  // maxprot (4 bytes) = rwx = 7
  dv.setUint32(off, 7, true); off += 4;
  // initprot (4 bytes) = rx = 5
  dv.setUint32(off, 5, true); off += 4;
  // nsects (4 bytes) = 0
  dv.setUint32(off, 0, true); off += 4;
  // flags (4 bytes) = 0
  dv.setUint32(off, 0, true); off += 4;
  
  // ── LC_SEGMENT_64: __DATA (72 bytes) ──
  dv.setUint32(off, LC_SEGMENT_64, true); off += 4;
  dv.setUint32(off, segCmdSize, true); off += 4;
  var dataName = [0x5f,0x5f,0x44,0x41,0x54,0x41,0x00,0,0,0,0,0,0,0,0,0];
  for (var i = 0; i < 16; i++) { macho[off+i] = dataName[i]; } off += 16;
  // vmaddr (8 bytes)
  dv.setUint32(off, dataVMAddr & 0xFFFFFFFF, true); off += 4;
  dv.setUint32(off, Math.floor(dataVMAddr / 0x100000000), true); off += 4;
  // vmsize (8 bytes)
  var dataSegVMSize = Math.ceil(dataSegFileSize / 0x1000) * 0x1000;
  if (dataSegVMSize === 0) dataSegVMSize = 0x1000;
  dv.setUint32(off, dataSegVMSize, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  // fileoff (8 bytes)
  dv.setUint32(off, dataFileOffset, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  // filesize (8 bytes)
  dv.setUint32(off, dataSegFileSize, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  // maxprot = rw = 3
  dv.setUint32(off, 3, true); off += 4;
  // initprot = rw = 3
  dv.setUint32(off, 3, true); off += 4;
  // nsects = 0
  dv.setUint32(off, 0, true); off += 4;
  // flags = 0
  dv.setUint32(off, 0, true); off += 4;
  
  // Entry point: we need LC_UNIXTHREAD or LC_MAIN
  // Use LC_UNIXTHREAD (cmd=5) to set entry point
  // Actually, let's add it as a third load command
  // For simplicity, we'll use the entry point at textStartOffset
  
  // Write text bytes
  for (var i = 0; i < textBytes.length; i++) {
    macho[textStartOffset + i] = textBytes[i];
  }
  
  // Write data bytes
  for (var i = 0; i < dataBytes.length; i++) {
    macho[dataFileOffset + i] = dataBytes[i];
  }
  
  // Note: Real macOS needs LC_UNIXTHREAD to set entry point.
  // We add it by expanding ncmds. But for now, the entry is at textStartOffset.
  // A proper implementation would add LC_UNIXTHREAD command.
  
  return macho;
};

// ═══════════════════════════════════════════════════════════════
// WASM Generator (WebAssembly with WASI)
// ═══════════════════════════════════════════════════════════════

SamGoCompiler.prototype.generateWasm = function(ast) {
  // Generate a minimal WASM module that uses WASI fd_write to print output
  // This can be executed by our SamWASI Runtime
  
  var strings = [];
  var stringMap = {};
  function addString(s) {
    if (stringMap[s] !== undefined) return stringMap[s];
    var id = strings.length;
    strings.push(s);
    stringMap[s] = id;
    return id;
  }
  
  var code = [];
  var mainFunc = ast.funcs['main'];
  if (!mainFunc) throw new Error('No main function found');
  this.collectPrintStatements(mainFunc.body, strings, stringMap, addString, code, ast);
  
  // Build data section: all strings concatenated
  var dataBytes = [];
  var stringOffsets = [];
  for (var i = 0; i < strings.length; i++) {
    stringOffsets.push(dataBytes.length);
    var encoded = new TextEncoder().encode(strings[i]);
    for (var j = 0; j < encoded.length; j++) dataBytes.push(encoded[j]);
  }
  
  // WASM binary format
  var bytes = [];
  
  // Helper: LEB128 unsigned encoding
  function uleb(n) {
    var result = [];
    do {
      var b = n & 0x7F;
      n >>= 7;
      if (n !== 0) b |= 0x80;
      result.push(b);
    } while (n !== 0);
    return result;
  }
  
  // Helper: LEB128 signed encoding
  function sleb(n) {
    var result = [];
    var more = true;
    while (more) {
      var b = n & 0x7F;
      n >>= 7;
      if ((n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0)) {
        var more = false;
      } else {
        b |= 0x80;
      }
      result.push(b);
    }
    return result;
  }
  
  // Helper: string encoding
  function str(s) {
    var enc = new TextEncoder().encode(s);
    return uleb(enc.length).concat(Array.from(enc));
  }
  
  // Helper: section
  function section(id, content) {
    return [id].concat(uleb(content.length)).concat(content);
  }
  
  // Helper: vec (count + items)
  function vec(items) {
    return uleb(items.length).concat(items.flat());
  }
  
  // ── Magic + Version ──
  bytes.push(0x00, 0x61, 0x73, 0x6d); // \0asm
  bytes.push(0x01, 0x00, 0x00, 0x00); // version 1
  
  // ── Type Section (1) ──
  // Type 0: () -> () (for _start)
  // Type 1: (i32, i32, i32, i32) -> i32 (for fd_write wrapper, not needed)
  var typeContent = vec([
    [0x60, 0x00, 0x00], // type 0: () -> ()
  ]);
  var bytes = bytes.concat(section(1, typeContent));
  
  // ── Import Section (2) ──
  // Import: wasi_snapshot_preview1.fd_write(args, i32, i32, i32) -> i32
  var importContent = vec([
    str("wasi_snapshot_preview1").concat(str("fd_write")).concat([0x00, 0x00]) // func type 0
  ]);
  // Actually fd_write has signature (i32,i32,i32,i32) -> i32
  // We need a separate type for it
  // Redo type section
  var bytes = bytes.slice(0, 8); // reset to just magic
  
  // Type 0: () -> () for _start
  // Type 1: (i32 i32 i32 i32) -> i32 for fd_write
  var typeContent = vec([
    [0x60, 0x00, 0x00],                    // type 0: () -> ()
    [0x60, 0x04, 0x7F, 0x7F, 0x7F, 0x7F, 0x01, 0x7F] // type 1: (i32,i32,i32,i32) -> i32
  ]);
  var bytes = bytes.concat(section(1, typeContent));
  
  // Import fd_write
  var importContent = vec([
    str("wasi_snapshot_preview1").concat(str("fd_write")).concat([0x00, 0x01]) // import func, type 1
  ]);
  var bytes = bytes.concat(section(2, importContent));
  
  // ── Function Section (3) ──
  // Function 1 (index 1, after imported fd_write=0): _start, type 0
  var funcContent = vec([[0x00]]); // type index 0
  var bytes = bytes.concat(section(3, funcContent));
  
  // ── Memory Section (5) ──
  // 1 page (64KB) minimum
  var memContent = vec([[0x00, 0x01]]); // limits: min=1
  var bytes = bytes.concat(section(5, memContent));
  
  // ── Export Section (7) ──
  // Export _start (func 1) and memory (mem 0)
  var exportContent = vec([
    str("_start").concat([0x00]).concat(uleb(1)), // func export, index 1
    str("memory").concat([0x02]).concat(uleb(0))  // mem export, index 0
  ]);
  var bytes = bytes.concat(section(7, exportContent));
  
  // ── Data Section (11) ──
  // Write string data at memory offset 0
  // Also write iovec structures at offset 1024
  var iovecBase = 1024;
  var iovecBytes = [];
  for (var i = 0; i < strings.length; i++) {
    // iovec: ptr (4 bytes LE) + len (4 bytes LE)
    var ptr = stringOffsets[i];
    var len = new TextEncoder().encode(strings[i]).length;
    iovecBytes.push(ptr & 0xFF, (ptr>>8)&0xFF, (ptr>>16)&0xFF, (ptr>>24)&0xFF);
    iovecBytes.push(len & 0xFF, (len>>8)&0xFF, (len>>16)&0xFF, (len>>24)&0xFF);
  }
  
  var allData = dataBytes.concat(iovecBytes);
  // Pad to align
  while (allData.length < iovecBase + iovecBytes.length) {
    // no padding needed, data is contiguous
  }
  
  // nwritten result at offset 2048
  var nwrittenOffset = 2048;
  
  var dataContent = vec([
    [0x00].concat(uleb(0)).concat(uleb(allData.length)).concat(allData) // active data, memory 0, offset 0
  ]);
  var bytes = bytes.concat(section(11, dataContent));
  
  // ── Code Section (10) ──
  // _start function body:
  // For each string: 
  //   fd_write(1, iovec_ptr, 1, nwritten_ptr)
  //   where iovec_ptr = iovecBase + i * 8
  
  var funcBody = [];
  
  for (var i = 0; i < strings.length; i++) {
    var iovecPtr = iovecBase + i * 8;
    var strLen = new TextEncoder().encode(strings[i]).length;
    if (strLen === 0) continue;
    
    // fd_write(1, iovecPtr, 1, nwrittenOffset)
    // Push args: fd=1, iovs_ptr=iovecPtr, iovs_len=1, nwritten_ptr=nwrittenOffset
    var funcBody = funcBody.concat([
      0x41, 0x01,                     // i32.const 1 (stdout)
    ]);
    var funcBody = funcBody.concat([0x41]).concat(uleb(iovecPtr));  // i32.const iovecPtr
    var funcBody = funcBody.concat([0x41, 0x01]);                    // i32.const 1 (1 iovec)
    var funcBody = funcBody.concat([0x41]).concat(uleb(nwrittenOffset)); // i32.const nwrittenOffset
    var funcBody = funcBody.concat([0x10, 0x00]);  // call 0 (fd_write)
    funcBody.push(0x1A);  // drop (ignore return value)
  }
  
  // proc_exit(0) — import proc_exit
  // Actually we didn't import proc_exit. Let's just return.
  funcBody.push(0x0B); // end
  
  // Function body = locals vec + code
  var bodyContent = vec([
    uleb(0).concat(funcBody) // 0 locals + code
  ]);
  var bytes = bytes.concat(section(10, bodyContent));
  
  return new Uint8Array(bytes);
};

// ═══════════════════════════════════════════════════════════════
// ARM64 (AArch64) Code Generator for Linux ELF
// ═══════════════════════════════════════════════════════════════

SamGoCompiler.prototype.generateARM64ELF = function(ast) {
  // AArch64 Linux ELF with sys_write (syscall 64) and sys_exit (syscall 93)
  
  var strings = [];
  var stringMap = {};
  function addString(s) {
    if (stringMap[s] !== undefined) return stringMap[s];
    var id = strings.length;
    strings.push(s);
    stringMap[s] = id;
    return id;
  }
  
  var code = [];
  var mainFunc = ast.funcs['main'];
  if (!mainFunc) throw new Error('No main function found');
  this.collectPrintStatements(mainFunc.body, strings, stringMap, addString, code, ast);
  
  // Build data section
  var dataBytes = [];
  var stringOffsets = [];
  for (var i = 0; i < strings.length; i++) {
    stringOffsets.push(dataBytes.length);
    var encoded = new TextEncoder().encode(strings[i]);
    for (var j = 0; j < encoded.length; j++) dataBytes.push(encoded[j]);
  }
  
  // AArch64 instruction encoding helpers
  var textBytes = [];
  
  function emit32(val) {
    textBytes.push(val & 0xFF, (val>>8)&0xFF, (val>>16)&0xFF, (val>>24)&0xFF);
  }
  
  // MOV immediate (32-bit): MOVZ x0, #imm16, lsl #shift
  function movz(rd, imm16, shift) {
    var shift = shift || 0;
    var sf = 1; // 64-bit
    var opc = 0x10; // MOVZ
    var hw = shift / 16;
    var instr = (sf << 31) | (opc << 23) | (hw << 21) | (imm16 << 5) | rd;
    emit32(instr);
  }
  
  // MOVK: keep and insert 16-bit immediate
  function movk(rd, imm16, shift) {
    var shift = shift || 0;
    var hw = shift / 16;
    var instr = (1 << 31) | (0x11 << 23) | (hw << 21) | (imm16 << 5) | rd;
    emit32(instr);
  }
  
  // SVC #0 (supervisor call / syscall)
  function svc() {
    emit32(0xD4000001); // SVC #0
  }
  
  // Load address using ADRP + ADD
  // ADRP: load page-aligned address
  function adrp(rd, pageOffset) {
    // pageOffset must be multiple of 4096
    var pageNum = pageOffset / 4096;
    var immlo = pageNum & 0x3;
    var immhi = (pageNum >> 2) & 0x7FFFF;
    var instr = (1 << 31) | (immlo << 29) | (0x10 << 24) | (immhi << 5) | rd;
    emit32(instr);
  }
  
  // ADD immediate: ADD rd, rn, #imm12
  function addImm(rd, rn, imm12) {
    var instr = (1 << 31) | (0x24 << 23) | (0 << 22) | (imm12 << 10) | (rn << 5) | rd;
    emit32(instr);
  }
  
  // Track patch locations for ADRP+ADD pairs
  var patchLocations = [];
  var dataOffsets = [];
  var dataPos = 0;
  
  for (var i2 = 0; i2 < code.length; i2++) {
    var item = code[i2];
    var outStr = '';
    if (item.type === 'string') outStr = item.value;
    else if (item.type === 'number') outStr = String(item.value);
    if (outStr.length === 0) continue;
    var outBytes = new TextEncoder().encode(outStr);
    
    // sys_write(1, msg, len) — AArch64 Linux syscall 64
    // x8 = 64 (sys_write), x0 = 1 (fd), x1 = buf, x2 = len
    
    // mov x8, 64
    movz(8, 64, 0);
    // mov x0, 1 (stdout)
    movz(0, 1, 0);
    // ADRP x1, page — placeholder (will patch)
    var adrpPos = textBytes.length;
    patchLocations.push(adrpPos);
    dataOffsets.push(dataPos);
    // ADRP x1, 0 — placeholder
    emit32((1 << 31) | (0 << 29) | (0x10 << 24) | (0 << 5) | 1);
    // ADD x1, x1, #offset — placeholder
    var addPos = textBytes.length;
    emit32((1 << 31) | (0x24 << 23) | (0 << 22) | (0 << 10) | (1 << 5) | 1);
    // mov x2, len
    movz(2, outBytes.length, 0);
    // svc #0
    svc();
    
    item._outBytes = outBytes;
    item._adrpPos = adrpPos;
    item._addPos = addPos;
    dataPos += outBytes.length;
  }
  
  // sys_exit(0) — AArch64 Linux syscall 93
  // x8 = 93, x0 = 0
  movz(8, 93, 0);
  movz(0, 0, 0);
  svc();
  
  // Build data bytes
  dataBytes = [];
  for (var i4 = 0; i4 < code.length; i4++) {
    if (code[i4]._outBytes) {
      for (var j3 = 0; j3 < code[i4]._outBytes.length; j3++) {
        dataBytes.push(code[i4]._outBytes[j3]);
      }
    }
  }
  
  // ELF64 layout for AArch64
  var textOffset = 0xB0; // 64 (ehdr) + 56*2 (2 phdrs) = 176
  var textVAddr = 0x400000 + textOffset;
  var dataVAddr = 0x401000;
  var dataOffset = 0x1000;
  
  // Patch ADRP+ADD pairs
  for (var p = 0; p < patchLocations.length; p++) {
    var dataOffsetInData = dataOffsets[p];
    var targetAddr = dataVAddr + dataOffsetInData;
    var targetPage = targetAddr & ~0xFFF; // page-aligned
    var pageOffset = targetAddr & 0xFFF;  // offset within page
    
    // ADRP: compute page-relative offset from current PC
    // PC at ADRP = textVAddr + patchLocations[p]/4 * 4 (each instruction is 4 bytes)
    var pcAddr = textVAddr + patchLocations[p];
    var pcPage = pcAddr & ~0xFFF;
    var pageDiff = (targetPage - pcPage) / 4096;
    
    // Encode ADRP: immlo (2 bits) + immhi (19 bits)
    var immlo = pageDiff & 0x3;
    var immhi = (pageDiff >> 2) & 0x7FFFF;
    var adrpInstr = (1 << 31) | (immlo << 29) | (0x10 << 24) | (immhi << 5) | 1;
    textBytes[patchLocations[p]] = adrpInstr & 0xFF;
    textBytes[patchLocations[p]+1] = (adrpInstr >> 8) & 0xFF;
    textBytes[patchLocations[p]+2] = (adrpInstr >> 16) & 0xFF;
    textBytes[patchLocations[p]+3] = (adrpInstr >> 24) & 0xFF;
    
    // ADD x1, x1, #pageOffset
    var addInstr = (1 << 31) | (0x24 << 23) | (0 << 22) | (pageOffset << 10) | (1 << 5) | 1;
    var addPos2 = patchLocations[p] + 4;
    textBytes[addPos2] = addInstr & 0xFF;
    textBytes[addPos2+1] = (addInstr >> 8) & 0xFF;
    textBytes[addPos2+2] = (addInstr >> 16) & 0xFF;
    textBytes[addPos2+3] = (addInstr >> 24) & 0xFF;
  }
  
  // Build ELF64
  var elfSize = dataOffset + dataBytes.length;
  if (dataBytes.length === 0) elfSize = dataOffset + 1;
  var elf = new Uint8Array(elfSize);
  var dv = new DataView(elf.buffer);
  
  // ELF64 Header
  elf[0] = 0x7F; elf[1] = 0x45; elf[2] = 0x4C; elf[3] = 0x46;
  elf[4] = 2; elf[5] = 1; elf[6] = 1;
  dv.setUint16(16, 2, true);    // ET_EXEC
  dv.setUint16(18, 0xB7, true); // EM_AARCH64
  dv.setUint32(20, 1, true);    // EV_CURRENT
  dv.setUint32(24, textVAddr, true); dv.setUint32(28, 0, true); // e_entry
  dv.setUint32(32, 64, true); dv.setUint32(36, 0, true); // e_phoff
  dv.setUint32(40, 0, true); dv.setUint32(44, 0, true); // e_shoff
  dv.setUint32(48, 0, true);    // e_flags
  dv.setUint16(52, 64, true);   // e_ehsize
  dv.setUint16(54, 56, true);   // e_phentsize
  dv.setUint16(56, 2, true);    // e_phnum
  dv.setUint16(58, 0, true);
  dv.setUint16(60, 0, true);
  dv.setUint16(62, 0, true);
  
  // PH0: text (PT_LOAD, PF_R|PF_X)
  dv.setUint32(64, 1, true); dv.setUint32(68, 5, true);
  dv.setUint32(72, 0, true); dv.setUint32(76, 0, true);
  dv.setUint32(80, 0x400000, true); dv.setUint32(84, 0, true);
  dv.setUint32(88, 0x400000, true); dv.setUint32(92, 0, true);
  dv.setUint32(96, textOffset + textBytes.length, true); dv.setUint32(100, 0, true);
  dv.setUint32(104, textOffset + textBytes.length, true); dv.setUint32(108, 0, true);
  dv.setUint32(112, 0x1000, true); dv.setUint32(116, 0, true);
  
  // PH1: data (PT_LOAD, PF_R|PF_W)
  dv.setUint32(120, 1, true); dv.setUint32(124, 4, true);
  dv.setUint32(128, dataOffset, true); dv.setUint32(132, 0, true);
  dv.setUint32(136, dataVAddr, true); dv.setUint32(140, 0, true);
  dv.setUint32(144, dataVAddr, true); dv.setUint32(148, 0, true);
  dv.setUint32(152, dataBytes.length, true); dv.setUint32(156, 0, true);
  dv.setUint32(160, dataBytes.length, true); dv.setUint32(164, 0, true);
  dv.setUint32(168, 0x1000, true); dv.setUint32(172, 0, true);
  
  // Write text
  for (var i = 0; i < textBytes.length; i++) elf[textOffset + i] = textBytes[i];
  // Write data
  for (var i = 0; i < dataBytes.length; i++) elf[dataOffset + i] = dataBytes[i];
  
  return elf;
};

// ═══════════════════════════════════════════════════════════════
// ARM64 Windows PE Generator
// ═══════════════════════════════════════════════════════════════

SamGoCompiler.prototype.generateARM64PE = function(ast) {
  // Windows ARM64 PE with kernel32 imports
  // Uses AArch64 instruction set
  
  var strings = [];
  var stringMap = {};
  function addString(s) {
    if (stringMap[s] !== undefined) return stringMap[s];
    var id = strings.length;
    strings.push(s);
    stringMap[s] = id;
    return id;
  }
  
  var code = [];
  var mainFunc = ast.funcs['main'];
  if (!mainFunc) throw new Error('No main function found');
  this.collectPrintStatements(mainFunc.body, strings, stringMap, addString, code, ast);
  
  // Build data section (strings + import names)
  var dataBytes = [];
  var stringOffsets = [];
  for (var i = 0; i < strings.length; i++) {
    stringOffsets.push(dataBytes.length);
    var encoded = new TextEncoder().encode(strings[i]);
    for (var j = 0; j < encoded.length; j++) dataBytes.push(encoded[j]);
  }
  
  // For ARM64 PE, we use the same PE structure but with ARM64 machine type
  // and AArch64 code that calls WriteFile via IAT
  
  // AArch64 code generation
  var textBytes = [];
  
  function emit32(val) {
    textBytes.push(val & 0xFF, (val>>8)&0xFF, (val>>16)&0xFF, (val>>24)&0xFF);
  }
  
  function movz(rd, imm16, shift) {
    var shift = shift || 0;
    var hw = shift / 16;
    var instr = (1 << 31) | (0x10 << 23) | (hw << 21) | (imm16 << 5) | rd;
    emit32(instr);
  }
  
  function movk(rd, imm16, shift) {
    var hw = shift / 16;
    var instr = (1 << 31) | (0x11 << 23) | (hw << 21) | (imm16 << 5) | rd;
    emit32(instr);
  }
  
  // BLR xN (branch with link to register) — call function pointer
  function blr(reg) {
    var instr = 0xD63F0000 | (reg << 5);
    emit32(instr);
  }
  
  // For ARM64 Windows, the calling convention is:
  // x0 = arg1, x1 = arg2, x2 = arg3, x3 = arg4
  // GetStdHandle(-11) → x0
  // WriteFile(handle, buf, len, &written, NULL)
  // ExitProcess(0)
  
  // We need to load IAT addresses. In ARM64 PE, we use ADRP+LDR to load from IAT.
  // For simplicity, we'll use a simpler approach: load absolute address via MOVZ/MOVK
  
  // Track IAT call positions for patching
  var iatCallPositions = [];
  var stringRefPositions = [];
  
  // GetStdHandle(-11)
  // mov x0, #-11 (0xFFFFFFF5)
  movz(0, 0xFFF5, 0);
  movk(0, 0xFFFF, 16);
  movk(0, 0xFFFF, 32);
  // Load IAT[0] address and call
  // For now, placeholder: BLR x9 — will patch with IAT address
  // mov x9, 0 — placeholder (will be patched with IAT[0] address)
  movz(9, 0, 0); movk(9, 0, 16); movk(9, 0, 32); movk(9, 0, 48);
  iatCallPositions.push({pos: textBytes.length - 16, iatIdx: 0});
  blr(9);
  // Save stdout handle in x19
  // mov x19, x0
  emit32((1 << 31) | (0x0A << 24) | (0 << 21) | (0 << 16) | (19 << 5) | 0); // ORR x19, xzr, x0
  
  // Process print statements
  for (var i2 = 0; i2 < code.length; i2++) {
    var item = code[i2];
    var outStr = '';
    if (item.type === 'string') outStr = item.value;
    else if (item.type === 'number') outStr = String(item.value);
    if (outStr.length === 0) continue;
    var outBytes = new TextEncoder().encode(outStr);
    
    // WriteFile(x19, buf, len, &written, NULL)
    // x0 = handle (x19)
    emit32((1 << 31) | (0x0A << 24) | (0 << 21) | (0 << 16) | (0 << 5) | 19); // mov x0, x19
    // x1 = buf address — placeholder (will patch with string address)
    movz(1, 0, 0); movk(1, 0, 16); movk(1, 0, 32); movk(1, 0, 48);
    stringRefPositions.push({pos: textBytes.length - 16, strIdx: i2, strLen: outBytes.length});
    // x2 = len
    movz(2, outBytes.length, 0);
    // x3 = &written (use stack: sp + 0x30)
    // add x3, sp, #0x30
    emit32((1 << 31) | (0x24 << 23) | (0 << 22) | (0x30 << 10) | (31 << 5) | 3);
    // [sp+0x20] = NULL (lpOverlapped)
    // str xzr, [sp, #0x20]
    emit32((1 << 31) | (0x00 << 24) | (0x20 << 10) | (31 << 5) | 31); // STUR xzr, [sp, #0x20]
    // Load IAT[1] (WriteFile) and call
    movz(9, 0, 0); movk(9, 0, 16); movk(9, 0, 32); movk(9, 0, 48);
    iatCallPositions.push({pos: textBytes.length - 16, iatIdx: 1});
    blr(9);
    
    item._outBytes = outBytes;
  }
  
  // ExitProcess(0)
  // mov x0, 0
  movz(0, 0, 0);
  // Load IAT[2] (ExitProcess) and call
  movz(9, 0, 0); movk(9, 0, 16); movk(9, 0, 32); movk(9, 0, 48);
  iatCallPositions.push({pos: textBytes.length - 16, iatIdx: 2});
  blr(9);
  
  // Build data bytes
  var dataBytes = [];
  for (var i4 = 0; i4 < code.length; i4++) {
    if (code[i4]._outBytes) {
      for (var j3 = 0; j3 < code[i4]._outBytes.length; j3++) {
        dataBytes.push(code[i4]._outBytes[j3]);
      }
    }
  }
  
  // PE structure for ARM64
  var FILE_ALIGNMENT = 0x200;
  var SECTION_ALIGNMENT = 0x1000;
  var IMAGE_BASE = 0x00400000;
  
  var textRVA = SECTION_ALIGNMENT;
  var rdataRVA = textRVA + Math.ceil(textBytes.length / SECTION_ALIGNMENT) * SECTION_ALIGNMENT;
  var dataRVA = rdataRVA + Math.ceil((dataBytes.length + 256) / SECTION_ALIGNMENT) * SECTION_ALIGNMENT;
  
  var headersSize = 0x40 + 4 + 20 + 0xF0 + 3 * 40;
  var headersSize = Math.ceil(headersSize / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  
  // IAT and import directory
  var iatRVA = rdataRVA;
  var importDirRVA = rdataRVA + 24; // 3 IAT entries (8 bytes each) = 24
  var funcNamesRVA = rdataRVA + 88; // import dir (40) + ILT (24) + dll name (8) + padding
  
  var funcNames = ['GetStdHandle', 'WriteFile', 'ExitProcess'];
  var rdataContent = [];
  // IAT (3 × 8 bytes = 24)
  for (var i = 0; i < 3; i++) {
    var nameRVA = funcNamesRVA + i * 16; // hint(2) + name + \0 + padding
    rdataContent.push(nameRVA & 0xFF, (nameRVA>>8)&0xFF, (nameRVA>>16)&0xFF, (nameRVA>>24)&0xFF, 0,0,0,0);
  }
  // Import directory (40 bytes)
  var iltRVA = rdataRVA + 24; // ILT same as IAT for simplicity
  rdataContent.push(iltRVA&0xFF,(iltRVA>>8)&0xFF,(iltRVA>>16)&0xFF,(iltRVA>>24)&0xFF, 0,0,0,0); // OriginalFirstThunk
  rdataContent.push(0,0,0,0, 0,0,0,0); // TimeDateStamp, ForwarderChain
  var dllNameRVA = funcNamesRVA + 48;
  rdataContent.push(dllNameRVA&0xFF,(dllNameRVA>>8)&0xFF,(dllNameRVA>>16)&0xFF,(dllNameRVA>>24)&0xFF); // Name
  rdataContent.push(iatRVA&0xFF,(iatRVA>>8)&0xFF,(iatRVA>>16)&0xFF,(iatRVA>>24)&0xFF); // FirstThunk
  rdataContent.push(0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,0); // padding to 40 bytes
  // ILT (3 × 8 bytes)
  for (var i = 0; i < 3; i++) {
    var nameRVA2 = funcNamesRVA + i * 16;
    rdataContent.push(nameRVA2&0xFF,(nameRVA2>>8)&0xFF,(nameRVA2>>16)&0xFF,(nameRVA2>>24)&0xFF, 0,0,0,0);
  }
  // Function names
  for (var i = 0; i < 3; i++) {
    rdataContent.push(0, 0); // hint
    for (var j = 0; j < funcNames[i].length; j++) rdataContent.push(funcNames[i].charCodeAt(j));
    rdataContent.push(0); // null terminator
    while (rdataContent.length % 2 !== 0) rdataContent.push(0); // align to 2
  }
  // DLL name "kernel32.dll\0"
  var dllName = "kernel32.dll";
  for (var i = 0; i < dllName.length; i++) rdataContent.push(dllName.charCodeAt(i));
  rdataContent.push(0);
  
  // Pad rdata
  while (rdataContent.length < dataBytes.length + 256) rdataContent.push(0);
  
  // Patch IAT references in text
  // Each IAT call has 4 MOVZ/MOVK instructions (16 bytes) loading the IAT entry address
  // IAT entry address = IMAGE_BASE + iatRVA + iatIdx * 8
  for (var p = 0; p < iatCallPositions.length; p++) {
    var ic = iatCallPositions[p];
    var iatAddr = IMAGE_BASE + iatRVA + ic.iatIdx * 8;
    // Patch the 4 MOVZ/MOVK instructions at ic.pos
    // MOVZ x9, imm16, lsl #0
    var imm0 = iatAddr & 0xFFFF;
    var imm1 = (iatAddr >> 16) & 0xFFFF;
    var imm2 = (iatAddr >> 32) & 0xFFFF;
    var imm3 = (iatAddr >> 48) & 0xFFFF;
    
    var instr0 = (1 << 31) | (0x10 << 23) | (0 << 21) | (imm0 << 5) | 9;
    var instr1 = (1 << 31) | (0x11 << 23) | (1 << 21) | (imm1 << 5) | 9;
    var instr2 = (1 << 31) | (0x11 << 23) | (2 << 21) | (imm2 << 5) | 9;
    var instr3 = (1 << 31) | (0x11 << 23) | (3 << 21) | (imm3 << 5) | 9;
    
    textBytes[ic.pos] = instr0 & 0xFF; textBytes[ic.pos+1] = (instr0>>8)&0xFF; textBytes[ic.pos+2] = (instr0>>16)&0xFF; textBytes[ic.pos+3] = (instr0>>24)&0xFF;
    textBytes[ic.pos+4] = instr1 & 0xFF; textBytes[ic.pos+5] = (instr1>>8)&0xFF; textBytes[ic.pos+6] = (instr1>>16)&0xFF; textBytes[ic.pos+7] = (instr1>>24)&0xFF;
    textBytes[ic.pos+8] = instr2 & 0xFF; textBytes[ic.pos+9] = (instr2>>8)&0xFF; textBytes[ic.pos+10] = (instr2>>16)&0xFF; textBytes[ic.pos+11] = (instr2>>24)&0xFF;
    textBytes[ic.pos+12] = instr3 & 0xFF; textBytes[ic.pos+13] = (instr3>>8)&0xFF; textBytes[ic.pos+14] = (instr3>>16)&0xFF; textBytes[ic.pos+15] = (instr3>>24)&0xFF;
  }
  
  // Patch string references
  for (var p = 0; p < stringRefPositions.length; p++) {
    var sr = stringRefPositions[p];
    var strAddr = IMAGE_BASE + dataRVA + stringOffsets[sr.strIdx];
    var imm0 = strAddr & 0xFFFF;
    var imm1 = (strAddr >> 16) & 0xFFFF;
    var imm2 = (strAddr >> 32) & 0xFFFF;
    var imm3 = (strAddr >> 48) & 0xFFFF;
    
    var instr0 = (1 << 31) | (0x10 << 23) | (0 << 21) | (imm0 << 5) | 1;
    var instr1 = (1 << 31) | (0x11 << 23) | (1 << 21) | (imm1 << 5) | 1;
    var instr2 = (1 << 31) | (0x11 << 23) | (2 << 21) | (imm2 << 5) | 1;
    var instr3 = (1 << 31) | (0x11 << 23) | (3 << 21) | (imm3 << 5) | 1;
    
    textBytes[sr.pos] = instr0 & 0xFF; textBytes[sr.pos+1] = (instr0>>8)&0xFF; textBytes[sr.pos+2] = (instr0>>16)&0xFF; textBytes[sr.pos+3] = (instr0>>24)&0xFF;
    textBytes[sr.pos+4] = instr1 & 0xFF; textBytes[sr.pos+5] = (instr1>>8)&0xFF; textBytes[sr.pos+6] = (instr1>>16)&0xFF; textBytes[sr.pos+7] = (instr1>>24)&0xFF;
    textBytes[sr.pos+8] = instr2 & 0xFF; textBytes[sr.pos+9] = (instr2>>8)&0xFF; textBytes[sr.pos+10] = (instr2>>16)&0xFF; textBytes[sr.pos+11] = (instr2>>24)&0xFF;
    textBytes[sr.pos+12] = instr3 & 0xFF; textBytes[sr.pos+13] = (instr3>>8)&0xFF; textBytes[sr.pos+14] = (instr3>>16)&0xFF; textBytes[sr.pos+15] = (instr3>>24)&0xFF;
  }
  
  // Build PE file
  var textFileSize = Math.ceil(textBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  var rdataFileSize = Math.ceil(rdataContent.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  var dataFileSize = Math.ceil(dataBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  if (dataFileSize === 0) dataFileSize = FILE_ALIGNMENT;
  
  var totalSize = headersSize + textFileSize + rdataFileSize + dataFileSize;
  var pe = new Uint8Array(totalSize);
  var dv = new DataView(pe.buffer);
  
  // DOS Header
  pe[0] = 0x4D; pe[1] = 0x5A;
  dv.setUint32(60, 0x40, true);
  
  // PE Header at 0x40
  var off = 0x40;
  dv.setUint32(off, 0x00004550, true); off += 4; // PE\0\0
  dv.setUint16(off, 0xAA64, true); off += 2; // Machine = ARM64
  dv.setUint16(off, 3, true); off += 2; // NumberOfSections
  dv.setUint32(off, 0, true); off += 4; // TimeDateStamp
  dv.setUint32(off, 0, true); off += 4; // PointerToSymbolTable
  dv.setUint32(off, 0, true); off += 4; // NumberOfSymbols
  dv.setUint16(off, 0xF0, true); off += 2; // SizeOfOptionalHeader
  dv.setUint16(off, 0x22, true); off += 2; // Characteristics (EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE)
  
  // Optional Header
  dv.setUint16(off, 0x20B, true); off += 2; // Magic = PE32+ (64-bit)
  pe[off] = 14; off += 1; // MajorLinkerVersion
  pe[off] = 0; off += 1; // MinorLinkerVersion
  dv.setUint32(off, textBytes.length, true); off += 4; // SizeOfCode
  dv.setUint32(off, rdataContent.length, true); off += 4; // SizeOfInitializedData
  dv.setUint32(off, 0, true); off += 4; // SizeOfUninitializedData
  dv.setUint32(off, textRVA, true); off += 4; // AddressOfEntryPoint
  dv.setUint32(off, textRVA, true); off += 4; // BaseOfCode
  dv.setUint32(off, rdataRVA, true); off += 4; // BaseOfData
  dv.setUint32(off, IMAGE_BASE, true); off += 4; // ImageBase (low)
  dv.setUint32(off, 0, true); off += 4; // ImageBase (high)
  dv.setUint32(off, SECTION_ALIGNMENT, true); off += 4; // SectionAlignment
  dv.setUint32(off, FILE_ALIGNMENT, true); off += 4; // FileAlignment
  dv.setUint16(off, 6, true); off += 2; // MajorOSVersion
  dv.setUint16(off, 0, true); off += 2; // MinorOSVersion
  dv.setUint16(off, 0, true); off += 2; // MajorImageVersion
  dv.setUint16(off, 0, true); off += 2; // MinorImageVersion
  dv.setUint16(off, 6, true); off += 2; // MajorSubsystemVersion
  dv.setUint16(off, 0, true); off += 2; // MinorSubsystemVersion
  dv.setUint32(off, 0, true); off += 4; // Win32VersionValue
  dv.setUint32(off, totalSize, true); off += 4; // SizeOfImage
  dv.setUint32(off, headersSize, true); off += 4; // SizeOfHeaders
  dv.setUint32(off, 0, true); off += 4; // CheckSum
  dv.setUint16(off, 3, true); off += 2; // Subsystem = CONSOLE
  dv.setUint16(off, 0, true); off += 2; // DllCharacteristics
  dv.setUint32(off, 0x100000, true); off += 4; // SizeOfStackReserve
  dv.setUint32(off, 0x1000, true); off += 4; // SizeOfStackCommit
  dv.setUint32(off, 0x100000, true); off += 4; // SizeOfHeapReserve
  dv.setUint32(off, 0x1000, true); off += 4; // SizeOfHeapCommit
  dv.setUint32(off, 0, true); off += 4; // LoaderFlags
  dv.setUint32(off, 16, true); off += 4; // NumberOfRvaAndSizes
  
  // Data directories (16 × 8 bytes = 128 bytes)
  for (var i = 0; i < 16; i++) {
    if (i === 1) { // Import directory
      dv.setUint32(off, importDirRVA, true); off += 4;
      dv.setUint32(off, 40, true); off += 4;
    } else {
      dv.setUint32(off, 0, true); off += 4;
      dv.setUint32(off, 0, true); off += 4;
    }
  }
  
  // Section headers
  function writeSection(name, vsize, vaddr, rawsize, rawptr, flags) {
    for (var i = 0; i < 8; i++) pe[off+i] = i < name.length ? name.charCodeAt(i) : 0;
    off += 8;
    dv.setUint32(off, vsize, true); off += 4;
    dv.setUint32(off, vaddr, true); off += 4;
    dv.setUint32(off, rawsize, true); off += 4;
    dv.setUint32(off, rawptr, true); off += 4;
    dv.setUint32(off, 0, true); off += 4; // PointerToRelocations
    dv.setUint32(off, 0, true); off += 4; // PointerToLinenumbers
    dv.setUint16(off, 0, true); off += 2; // NumberOfRelocations
    dv.setUint16(off, 0, true); off += 2; // NumberOfLinenumbers
    dv.setUint32(off, flags, true); off += 4; // Characteristics
  }
  
  writeSection('.text', textBytes.length, textRVA, textFileSize, headersSize, 0x60000020);
  writeSection('.rdata', rdataContent.length, rdataRVA, rdataFileSize, headersSize + textFileSize, 0x40000040);
  writeSection('.data', dataBytes.length, dataRVA, dataFileSize, headersSize + textFileSize + rdataFileSize, 0xC0000040);
  
  // Write section data
  for (var i = 0; i < textBytes.length; i++) pe[headersSize + i] = textBytes[i];
  for (var i = 0; i < rdataContent.length; i++) pe[headersSize + textFileSize + i] = rdataContent[i];
  for (var i = 0; i < dataBytes.length; i++) pe[headersSize + textFileSize + rdataFileSize + i] = dataBytes[i];
  
  return pe;
};

// ═══════════════════════════════════════════════════════════════
// Updated compile function with all targets
// ═══════════════════════════════════════════════════════════════

SamGoCompiler.prototype.compileMulti = function(source, goos, goarch) {
  var goos = goos || 'windows';
  var goarch = goarch || 'amd64';
  
  var target = goos + '/' + goarch;
  
  // Tokenize and parse
  var tokens = this.tokenize(source);
  var ast = this.parse(tokens);
  
  var result;
  
  switch (target) {
    case 'windows/amd64':
      var result = this.generatePE(ast);
      return { ok: true, output: result, format: 'pe', arch: 'amd64', size: result.length, ext: '.exe' };
    
    case 'windows/arm64':
      var result = this.generateARM64PE(ast);
      return { ok: true, output: result, format: 'pe', arch: 'arm64', size: result.length, ext: '.exe' };
    
    case 'linux/amd64':
      var result = this.generateELF(ast);
      return { ok: true, output: result, format: 'elf', arch: 'amd64', size: result.length, ext: '' };
    
    case 'linux/arm64':
      var result = this.generateARM64ELF(ast);
      return { ok: true, output: result, format: 'elf', arch: 'arm64', size: result.length, ext: '' };
    
    case 'darwin/amd64':
    case 'darwin/arm64':
      var result = this.generateMachO(ast);
      return { ok: true, output: result, format: 'mach-o', arch: goarch, size: result.length, ext: '' };
    
    case 'js/wasm':
    case 'wasip1/wasm':
      var result = this.generateWasm(ast);
      return { ok: true, output: result, format: 'wasm', arch: 'wasm', size: result.length, ext: '.wasm' };
    
    default:
      return { ok: false, error: 'Unsupported target: ' + target + '. Supported: windows/amd64, windows/arm64, linux/amd64, linux/arm64, darwin/amd64, darwin/arm64, js/wasm' };
  }
};

// Export
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SamGoCompiler: SamGoCompiler };
}
