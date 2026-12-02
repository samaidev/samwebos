// ═══════════════════════════════════════════════════════════════
// SamGo Compiler — Go subset → x86-64 Windows PE (.exe)
// 自研编译器，从零实现，不依赖 Go 工具链
// ═══════════════════════════════════════════════════════════════

function SamGoCompiler() {
  this.lines = [];
  this.pos = 0;
  this.output = [];
  this.dataSection = [];
  this.dataOffset = 0;
  this.stringPool = {};
  this.stringCount = 0;
  this.funcTable = {};
  this.varOffsets = {};
  this.stackSize = 0;
}

// ── Tokenizer ──
SamGoCompiler.prototype.tokenize = function(src) {
  var tokens = [];
  var i = 0;
  var line = 1;
  while (i < src.length) {
    var c = src[i];
    // Skip whitespace
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '\n') { line++; i++; continue; }
    if (c === '\r') { i++; continue; }
    // Comments
    if (c === '/' && src[i+1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i+1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i+1] === '/')) {
        if (src[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    // String literal
    if (c === '"') {
      var str = '';
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') {
          var n = src[i+1];
          if (n === 'n') str += '\n';
          else if (n === 't') str += '\t';
          else if (n === 'r') str += '\r';
          else if (n === '\\') str += '\\';
          else if (n === '"') str += '"';
          else if (n === '0') str += '\0';
          else str += n;
          i += 2;
        } else {
          str += src[i];
          i++;
        }
      }
      i++;
      tokens.push({ type: 'string', value: str, line: line });
      continue;
    }
    // Raw string
    if (c === '`') {
      var raw = '';
      i++;
      while (i < src.length && src[i] !== '`') {
        if (src[i] === '\n') line++;
        raw += src[i];
        i++;
      }
      i++;
      tokens.push({ type: 'string', value: raw, line: line });
      continue;
    }
    // Number
    if (c >= '0' && c <= '9') {
      var num = '';
      while (i < src.length && ((src[i] >= '0' && src[i] <= '9') || src[i] === '.' || src[i] === 'x' || src[i] === 'X')) {
        num += src[i];
        i++;
      }
      tokens.push({ type: 'number', value: num, line: line });
      continue;
    }
    // Identifier / keyword
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_') {
      var id = '';
      while (i < src.length && ((src[i] >= 'a' && src[i] <= 'z') || (src[i] >= 'A' && src[i] <= 'Z') || (src[i] >= '0' && src[i] <= '9') || src[i] === '_')) {
        id += src[i];
        i++;
      }
      var keywords = ['package','import','func','var','const','if','else','for','return','range','break','continue','type','struct','fmt','println','printf','print','len','append','make','true','false','nil','string','int','int64','float64','bool','byte','error','interface','map','chan','go','defer','switch','case','default','fallthrough'];
      if (keywords.indexOf(id) !== -1) {
        tokens.push({ type: 'keyword', value: id, line: line });
      } else {
        tokens.push({ type: 'ident', value: id, line: line });
      }
      continue;
    }
    // Operators
    if (c === '=' && src[i+1] === '=') { tokens.push({type:'op',value:'==',line:line}); i+=2; continue; }
    if (c === '!' && src[i+1] === '=') { tokens.push({type:'op',value:'!=',line:line}); i+=2; continue; }
    if (c === '<' && src[i+1] === '=') { tokens.push({type:'op',value:'<=',line:line}); i+=2; continue; }
    if (c === '>' && src[i+1] === '=') { tokens.push({type:'op',value:'>=',line:line}); i+=2; continue; }
    if (c === '&' && src[i+1] === '&') { tokens.push({type:'op',value:'&&',line:line}); i+=2; continue; }
    if (c === '|' && src[i+1] === '|') { tokens.push({type:'op',value:'||',line:line}); i+=2; continue; }
    if (c === '+' && src[i+1] === '+') { tokens.push({type:'op',value:'++',line:line}); i+=2; continue; }
    if (c === '-' && src[i+1] === '-') { tokens.push({type:'op',value:'--',line:line}); i+=2; continue; }
    if (c === ':' && src[i+1] === '=') { tokens.push({type:'op',value:':=',line:line}); i+=2; continue; }
    if (c === '+' && src[i+1] === '=') { tokens.push({type:'op',value:'+=',line:line}); i+=2; continue; }
    if (c === '-' && src[i+1] === '=') { tokens.push({type:'op',value:'-=',line:line}); i+=2; continue; }
    if (c === '<' && src[i+1] === '-') { tokens.push({type:'op',value:'<-',line:line}); i+=2; continue; }
    if (c === '=' || c === '+' || c === '-' || c === '*' || c === '/' || c === '%' ||
        c === '<' || c === '>' || c === '!' || c === '&' || c === '|' || c === '^' ||
        c === '(' || c === ')' || c === '{' || c === '}' || c === '[' || c === ']' ||
        c === ',' || c === ';' || c === '.' || c === ':' || c === '{' || c === '}') {
      tokens.push({ type: 'op', value: c, line: line });
      i++;
      continue;
    }
    // Unknown char, skip
    i++;
  }
  return tokens;
};

// ── Parser ──
SamGoCompiler.prototype.parse = function(tokens) {
  var p = { tokens: tokens, pos: 0, ast: { funcs: {}, vars: [], imports: [], package: '' } };
  
  p.peek = function() { return this.tokens[this.pos] || null; };
  p.next = function() { return this.tokens[this.pos++] || null; };
  p.expect = function(type, value) {
    var t = this.next();
    if (!t) throw new Error('Expected ' + type + ' but got EOF');
    if (t.type !== type || (value && t.value !== value))
      throw new Error('Expected ' + type + ' "' + value + '" but got ' + t.type + ' "' + t.value + '" at line ' + t.line);
    return t;
  };
  p.accept = function(type, value) {
    var t = this.peek();
    if (t && t.type === type && (!value || t.value === value)) { this.pos++; return t; }
    return null;
  };
  
  // package declaration
  if (p.peek() && p.peek().value === 'package') {
    p.next();
    var pkgName = p.expect('ident').value;
    p.ast.package = pkgName;
  }
  
  // Skip imports
  while (p.peek() && p.peek().value === 'import') {
    p.next();
    if (p.accept('op', '(')) {
      while (!p.accept('op', ')')) {
        var imp = p.next();
        if (imp) p.ast.imports.push(imp.value);
      }
    } else {
      var imp2 = p.next();
      if (imp2) p.ast.imports.push(imp2.value);
    }
  }
  
  // Parse top-level declarations
  while (p.peek()) {
    var t = p.peek();
    if (t.value === 'func') {
      this.parseFunc(p);
    } else if (t.value === 'var' || t.value === 'const') {
      p.next(); // skip var/const
      var vname = p.expect('ident').value;
      // skip type
      if (p.peek() && p.peek().type !== 'op') p.next();
      if (p.accept('op', '=')) {
        var val = this.parseExpr(p);
        p.ast.vars.push({ name: vname, value: val });
      }
      p.accept('op', ';');
    } else {
      p.next(); // skip unknown
    }
  }
  
  return p.ast;
};

SamGoCompiler.prototype.parseFunc = function(p) {
  p.expect('keyword', 'func');
  var name = p.expect('ident').value;
  p.expect('op', '(');
  var params = [];
  while (!p.accept('op', ')')) {
    var pname = p.expect('ident').value;
    // skip type
    while (p.peek() && p.peek().value !== ',' && p.peek().value !== ')') p.next();
    params.push(pname);
    p.accept('op', ',');
  }
  // skip return type
  while (p.peek() && p.peek().value !== '{' && p.peek().value !== ';') p.next();
  p.expect('op', '{');
  var body = [];
  while (!p.accept('op', '}')) {
    body.push(this.parseStmt(p));
  }
  p.ast.funcs[name] = { params: params, body: body };
};

SamGoCompiler.prototype.parseStmt = function(p) {
  var t = p.peek();
  if (!t) return { type: 'empty' };
  
  if (t.value === 'if') return this.parseIf(p);
  if (t.value === 'for') return this.parseFor(p);
  if (t.value === 'return') {
    p.next();
    var val = null;
    if (p.peek() && p.peek().value !== ';' && p.peek().value !== '}') {
      val = this.parseExpr(p);
    }
    p.accept('op', ';');
    return { type: 'return', value: val };
  }
  if (t.value === 'break') { p.next(); p.accept('op', ';'); return { type: 'break' }; }
  if (t.value === 'continue') { p.next(); p.accept('op', ';'); return { type: 'continue' }; }
  if (t.value === 'var' || t.value === ':=') {
    p.next();
    var name = p.expect('ident').value;
    // skip type
    while (p.peek() && p.peek().value !== '=' && p.peek().value !== ';' && p.peek().type !== 'op') p.next();
    p.expect('op', '=');
    var val2 = this.parseExpr(p);
    p.accept('op', ';');
    return { type: 'decl', name: name, value: val2 };
  }
  
  // Expression statement
  var expr = this.parseExpr(p);
  p.accept('op', ';');
  return { type: 'expr', expr: expr };
};

SamGoCompiler.prototype.parseIf = function(p) {
  p.expect('keyword', 'if');
  var cond = this.parseExpr(p);
  // skip init statement if present (if x := ...; cond)
  if (p.accept('op', ';')) {
    cond = this.parseExpr(p);
  }
  p.expect('op', '{');
  var then = [];
  while (!p.accept('op', '}')) then.push(this.parseStmt(p));
  var els = null;
  if (p.peek() && p.peek().value === 'else') {
    p.next();
    if (p.peek().value === 'if') {
      var els = [this.parseIf(p)];
    } else {
      p.expect('op', '{');
      var els = [];
      while (!p.accept('op', '}')) els.push(this.parseStmt(p));
    }
  }
  return { type: 'if', cond: cond, then: then, else: els };
};

SamGoCompiler.prototype.parseFor = function(p) {
  p.expect('keyword', 'for');
  // for ; cond; post {
  // for cond {
  // for i := 0; i < n; i++ {
  var init = null, cond = null, post = null;
  if (!p.accept('op', '{')) {
    if (p.peek() && p.peek().value !== ';') {
      // Could be init or cond
      if (p.peek().value === 'var' || p.peek().value === ':=' || (p.peek().type === 'ident' && p.peek().value !== 'range')) {
        // init statement
        if (p.peek().value === 'var') { p.next(); }
        var vname = p.expect('ident').value;
        // skip type
        while (p.peek() && p.peek().value !== '=' && p.peek().value !== ';') p.next();
        p.expect('op', '=');
        var vval = this.parseExpr(p);
        init = { type: 'decl', name: vname, value: vval };
      } else if (p.peek().value === 'range') {
        // for x := range expr
        p.next();
        var rangeExpr = this.parseExpr(p);
        p.expect('op', '{');
        var body = [];
        while (!p.accept('op', '}')) body.push(this.parseStmt(p));
        return { type: 'forRange', var: vname, range: rangeExpr, body: body };
      } else {
        cond = this.parseExpr(p);
      }
    }
    if (p.accept('op', ';')) {
      if (p.peek() && p.peek().value !== ';') {
        cond = this.parseExpr(p);
      }
      p.accept('op', ';');
      if (p.peek() && p.peek().value !== '{') {
        post = this.parseExpr(p);
      }
    }
  }
  p.expect('op', '{');
  var body2 = [];
  while (!p.accept('op', '}')) body2.push(this.parseStmt(p));
  return { type: 'for', init: init, cond: cond, post: post, body: body2 };
};

SamGoCompiler.prototype.parseExpr = function(p) {
  return this.parseOrExpr(p);
};

SamGoCompiler.prototype.parseOrExpr = function(p) {
  var left = this.parseAndExpr(p);
  while (p.peek() && p.peek().value === '||') {
    p.next();
    var right = this.parseAndExpr(p);
    left = { type: 'binop', op: '||', left: left, right: right };
  }
  return left;
};

SamGoCompiler.prototype.parseAndExpr = function(p) {
  var left = this.parseCmpExpr(p);
  while (p.peek() && p.peek().value === '&&') {
    p.next();
    var right = this.parseCmpExpr(p);
    left = { type: 'binop', op: '&&', left: left, right: right };
  }
  return left;
};

SamGoCompiler.prototype.parseCmpExpr = function(p) {
  var left = this.parseAddExpr(p);
  while (p.peek() && ['==','!=','<','>','<=','>='].indexOf(p.peek().value) !== -1) {
    var op = p.next().value;
    var right = this.parseAddExpr(p);
    left = { type: 'binop', op: op, left: left, right: right };
  }
  return left;
};

SamGoCompiler.prototype.parseAddExpr = function(p) {
  var left = this.parseMulExpr(p);
  while (p.peek() && (p.peek().value === '+' || p.peek().value === '-')) {
    var op = p.next().value;
    var right = this.parseMulExpr(p);
    left = { type: 'binop', op: op, left: left, right: right };
  }
  return left;
};

SamGoCompiler.prototype.parseMulExpr = function(p) {
  var left = this.parseUnary(p);
  while (p.peek() && (p.peek().value === '*' || p.peek().value === '/' || p.peek().value === '%')) {
    var op = p.next().value;
    var right = this.parseUnary(p);
    left = { type: 'binop', op: op, left: left, right: right };
  }
  return left;
};

SamGoCompiler.prototype.parseUnary = function(p) {
  if (p.peek() && (p.peek().value === '-' || p.peek().value === '!')) {
    var op = p.next().value;
    var operand = this.parseUnary(p);
    return { type: 'unop', op: op, operand: operand };
  }
  return this.parsePrimary(p);
};

SamGoCompiler.prototype.parsePrimary = function(p) {
  var t = p.peek();
  if (!t) throw new Error('Unexpected EOF in expression');
  
  // Number
  if (t.type === 'number') {
    p.next();
    return { type: 'number', value: parseFloat(t.value) };
  }
  // String
  if (t.type === 'string') {
    p.next();
    return { type: 'string', value: t.value };
  }
  // true/false/nil
  if (t.value === 'true') { p.next(); return { type: 'bool', value: true }; }
  if (t.value === 'false') { p.next(); return { type: 'bool', value: false }; }
  if (t.value === 'nil') { p.next(); return { type: 'nil' }; }
  
  // Identifier or function call
  if (t.type === 'ident' || t.type === 'keyword') {
    p.next();
    // Function call
    if (p.peek() && p.peek().value === '(') {
      p.next();
      var args = [];
      while (!p.accept('op', ')')) {
        args.push(this.parseExpr(p));
        p.accept('op', ',');
      }
      return { type: 'call', name: t.value, args: args, line: t.line };
    }
    // Member access: fmt.Println etc
    if (p.peek() && p.peek().value === '.') {
      p.next();
      var member = p.next();
      // Could be call: fmt.Println(...)
      if (p.peek() && p.peek().value === '(') {
        p.next();
        var args2 = [];
        while (!p.accept('op', ')')) {
          args2.push(this.parseExpr(p));
          p.accept('op', ',');
        }
        return { type: 'call', name: t.value + '.' + member.value, args: args2, line: t.line };
      }
      return { type: 'member', obj: t.value, member: member.value };
    }
    // Assignment: x = expr, x := expr, x += expr
    if (p.peek() && (p.peek().value === '=' || p.peek().value === ':=' || p.peek().value === '+=' || p.peek().value === '-=' || p.peek().value === '++' || p.peek().value === '--')) {
      var aop = p.next().value;
      if (aop === '++' || aop === '--') {
        return { type: 'assign', name: t.value, op: aop, value: null };
      }
      var aval = this.parseExpr(p);
      return { type: 'assign', name: t.value, op: aop, value: aval };
    }
    return { type: 'var', name: t.value };
  }
  
  // Parenthesized expression
  if (t.value === '(') {
    p.next();
    var expr = this.parseExpr(p);
    p.expect('op', ')');
    return expr;
  }
  
  throw new Error('Unexpected token: ' + t.type + ' "' + t.value + '" at line ' + t.line);
};

// ── PE/EXE Generator (x86-64 Windows) ──
// Generates a minimal valid Windows PE executable
SamGoCompiler.prototype.generatePE = function(ast) {
  // We generate x86-64 machine code that:
  // 1. Calls GetStdHandle(-11) for stdout
  // 2. Calls WriteFile for each fmt.Println
  // 3. Calls ExitProcess

  // Collect all string constants
  var strings = [];
  var stringMap = {};
  
  function addString(s) {
    if (stringMap[s] !== undefined) return stringMap[s];
    var id = strings.length;
    strings.push(s);
    stringMap[s] = id;
    return id;
  }
  
  // Walk the AST to find all fmt.Println/Printf calls and build code
  var code = []; // Array of {type: 'print', strId: N} or {type: 'printNum', ...}
  var mainFunc = ast.funcs['main'];
  if (!mainFunc) throw new Error('No main function found');
  
  this.collectPrintStatements(mainFunc.body, strings, stringMap, addString, code, ast);
  
  // Build the PE binary
  return this.buildPE(strings, code);
};

SamGoCompiler.prototype.collectPrintStatements = function(stmts, strings, stringMap, addString, code, ast) {
  for (var i = 0; i < stmts.length; i++) {
    var s = stmts[i];
    if (s.type === 'expr' && s.expr && s.expr.type === 'call') {
      var callName = s.expr.name;
      var lowerName = callName.toLowerCase();
      if (lowerName === 'fmt.println' || lowerName === 'fmt.printf' || lowerName === 'fmt.print') {
        var parts = [];
        for (var j = 0; j < s.expr.args.length; j++) {
          var arg = s.expr.args[j];
          if (arg.type === 'string') {
            parts.push({ type: 'string', value: lowerName === 'fmt.println' ? arg.value + '\n' : arg.value });
          } else if (arg.type === 'number') {
            parts.push({ type: 'number', value: arg.value });
          } else if (arg.type == 'binop') {
            parts.push({ type: 'expr', value: arg });
          } else if (arg.type === 'var') {
            parts.push({ type: 'varref', value: arg.name });
          } else {
            parts.push({ type: 'unknown' });
          }
        }
        // If fmt.Println with no args, just newline
        if (parts.length === 0 && lowerName === 'fmt.println') {
          parts.push({ type: 'string', value: '\n' });
        }
        // If fmt.Println with multiple args, join with spaces
        if (parts.length > 1 && lowerName === 'fmt.println') {
          // Insert spaces between args
          var newParts = [];
          for (var k = 0; k < parts.length; k++) {
            if (k > 0) newParts.push({ type: 'string', value: ' ' });
            newParts.push(parts[k]);
          }
          var parts = newParts;
        }
        for (var m = 0; m < parts.length; m++) {
          code.push(parts[m]);
        }
      } else if (ast.funcs[callName]) {
        // User-defined function call — inline for now
        this.collectPrintStatements(ast.funcs[callName].body, strings, stringMap, addString, code, ast);
      }
    } else if (s.type === 'if') {
      this.collectPrintStatements(s.then || [], strings, stringMap, addString, code, ast);
      this.collectPrintStatements(s.else || [], strings, stringMap, addString, code, ast);
    } else if (s.type === 'for' || s.type === 'forRange') {
      this.collectPrintStatements(s.body || [], strings, stringMap, addString, code, ast);
    }
  }
};

// Build a minimal Windows PE executable
SamGoCompiler.prototype.buildPE = function(strings, code) {
  // ── Build .data section (string constants) ──
  var dataBytes = [];
  var stringOffsets = [];
  for (var i = 0; i < strings.length; i++) {
    stringOffsets.push(dataBytes.length);
    var encoded = new TextEncoder().encode(strings[i]);
    for (var j = 0; j < encoded.length; j++) dataBytes.push(encoded[j]);
  }
  // Number conversion buffer (20 bytes for decimal representation)
  var numBufOffset = dataBytes.length;
  for (var k = 0; k < 32; k++) dataBytes.push(0);

  // ── Build .text section (x86-64 machine code) ──
  // We use a simple approach:
  // - Call kernel32!GetStdHandle(-11) to get stdout handle
  // - For each print statement, call kernel32!WriteFile
  // - Call kernel32!ExitProcess(0)
  //
  // PE structure:
  // [DOS Header] [PE Header] [Section Headers] [.text] [.data] [.rdata (IAT)]
  
  var textBytes = this.generateX86Code(code, strings, stringOffsets, numBufOffset);
  
  // ── Build Import Address Table (.rdata) ──
  // We need: kernel32.dll!GetStdHandle, kernel32!WriteFile, kernel32!ExitProcess
  // IAT layout:
  //   IAT[0] = GetStdHandle  (RVA)
  //   IAT[1] = WriteFile
  //   IAT[2] = ExitProcess
  //   IAT[3] = 0 (terminator)
  //   Hint/Name entries:
  //   [0, "GetStdHandle\0"] (aligned to 2)
  //   [0, "WriteFile\0"]
  //   [0, "ExitProcess\0"]
  //   "kernel32.dll\0"
  
  var funcNames = ['GetStdHandle', 'WriteFile', 'ExitProcess'];
  var rdataBytes = [];
  // IAT (8 bytes per entry, 4 entries = 32 bytes)
  var iatOffset = 0; // within rdata
  for (var n = 0; n < 4; n++) { // 3 funcs + null terminator
    rdataBytes.push(0, 0, 0, 0, 0, 0, 0, 0); // will be filled with RVA at runtime
  }
  // Hint/Name table entries
  var hintNameOffsets = [];
  for (var n2 = 0; n2 < funcNames.length; n2++) {
    hintNameOffsets.push(rdataBytes.length);
    rdataBytes.push(0, 0); // hint = 0
    for (var c = 0; c < funcNames[n2].length; c++) rdataBytes.push(funcNames[n2].charCodeAt(c));
    rdataBytes.push(0); // null terminator
    if (rdataBytes.length % 2 !== 0) rdataBytes.push(0); // align to 2
  }
  // DLL name
  var dllNameOffset = rdataBytes.length;
  var dllName = 'kernel32.dll';
  for (var d = 0; d < dllName.length; d++) rdataBytes.push(dllName.charCodeAt(d));
  rdataBytes.push(0);
  if (rdataBytes.length % 2 !== 0) rdataBytes.push(0);
  
  // ── PE Layout ──
  var SECTION_ALIGNMENT = 0x1000; // 4096
  var FILE_ALIGNMENT = 0x200; // 512
  var IMAGE_BASE = 0x00400000;
  
  // Section RVAs
  var textRVA = SECTION_ALIGNMENT;
  var rdataRVA = textRVA + Math.ceil(textBytes.length / SECTION_ALIGNMENT) * SECTION_ALIGNMENT;
  var dataRVA = rdataRVA + Math.ceil(rdataBytes.length / SECTION_ALIGNMENT) * SECTION_ALIGNMENT;
  
  // File offsets
  // DOS header (64 bytes) + PE sig (4) + COFF header (20) + Optional header (0xF0=240) + 3 section headers (120)
  // = 64 + 4 + 20 + 240 + 120 = 448 = 0x1C0, aligned to 0x200
  var headersSize = 0x40 + 4 + 20 + 0xF0 + 3 * 40; // = 448
  headersSize = Math.ceil(headersSize / FILE_ALIGNMENT) * FILE_ALIGNMENT; // = 0x200
  var textFileOff = headersSize;
  var rdataFileOff = textFileOff + Math.ceil(textBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  var dataFileOff = rdataFileOff + Math.ceil(rdataBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  var totalSize = dataFileOff + Math.ceil(dataBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  
  // Build the PE file
  var pe = new Uint8Array(totalSize);
  var dv = new DataView(pe.buffer);
  
  // ── DOS Header ──
  // MZ signature
  pe[0] = 0x4D; pe[1] = 0x5A; // 'MZ'
  dv.setUint32(60, 0x40, true); // e_lfanew → PE header at offset 0x40
  
  // ── PE Header ──
  var off = 0x40; // PE header right after minimal DOS header
  // PE signature
  dv.setUint32(off, 0x00004550, true); off += 4; // 'PE\0\0'
  // COFF header (20 bytes)
  dv.setUint16(off, 0x8664, true); off += 2; // Machine = AMD64
  dv.setUint16(off, 3, true); off += 2; // NumberOfSections = 3
  dv.setUint32(off, 0, true); off += 4; // TimeDateStamp
  dv.setUint32(off, 0, true); off += 4; // PointerToSymbolTable
  dv.setUint32(off, 0, true); off += 4; // NumberOfSymbols
  dv.setUint16(off, 0xF0, true); off += 2; // SizeOfOptionalHeader
  dv.setUint16(off, 0x0022, true); off += 2; // Characteristics (EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE)
  
  // Optional Header (PE32+, 240 bytes)
  dv.setUint16(off, 0x020B, true); off += 2; // Magic = PE32+
  pe[off] = 14; off += 1; // MajorLinkerVersion
  pe[off] = 0; off += 1; // MinorLinkerVersion
  dv.setUint32(off, textBytes.length, true); off += 4; // SizeOfCode
  dv.setUint32(off, rdataBytes.length, true); off += 4; // SizeOfInitializedData
  dv.setUint32(off, 0, true); off += 4; // SizeOfUninitializedData
  dv.setUint32(off, textRVA, true); off += 4; // AddressOfEntryPoint
  dv.setUint32(off, textRVA, true); off += 4; // BaseOfCode
  dv.setUint32(off, rdataRVA, true); off += 4; // BaseOfData
  
  // Windows-specific fields
  dv.setUint32(off, IMAGE_BASE & 0xFFFFFFFF, true); off += 4; // ImageBase (low)
  dv.setUint32(off, (IMAGE_BASE >> 32) & 0xFFFFFFFF, true); off += 4; // ImageBase (high)
  dv.setUint32(off, SECTION_ALIGNMENT, true); off += 4; // SectionAlignment
  dv.setUint32(off, FILE_ALIGNMENT, true); off += 4; // FileAlignment
  dv.setUint16(off, 6, true); off += 2; // MajorOperatingSystemVersion
  dv.setUint16(off, 0, true); off += 2; // MinorOperatingSystemVersion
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
  dv.setUint32(off, 0x100000, true); off += 4; // SizeOfStackReserve (1MB)
  dv.setUint32(off, 0x1000, true); off += 4; // SizeOfStackCommit
  dv.setUint32(off, 0x100000, true); off += 4; // SizeOfHeapReserve
  dv.setUint32(off, 0x1000, true); off += 4; // SizeOfHeapCommit
  dv.setUint32(off, 0, true); off += 4; // LoaderFlags
  dv.setUint32(off, 16, true); off += 4; // NumberOfRvaAndSizes
  
  // Data directories (16 entries, 8 bytes each)
  // [0] = Export (0)
  // [1] = Import (RVA of import directory)
  var importDirRVA = rdataRVA; // import descriptors at start of rdata
  // We'll build import descriptors after IAT
  // Actually, let's restructure: put import descriptors first in rdata
  
  // Let's rebuild rdata with proper import directory
  // Import Directory:
  //   OriginalFirstThunk (RVA to ILT) = rdataRVA + iltOffset
  //   TimeDateStamp = 0
  //   ForwarderChain = 0
  //   Name (RVA to DLL name) = rdataRVA + dllNameOffset
  //   FirstThunk (RVA to IAT) = rdataRVA + iatOffset
  //   Null terminator (20 bytes of zeros)
  
  // We need to reorganize. Let's put import dir at start of rdata.
  // Layout:
  //   [Import Descriptor: 20 bytes] [Null: 20 bytes] [ILT: 32 bytes] [IAT: 32 bytes] [Hint/Names] [DLL name]
  
  var impDirOffset = 0; // within rdata
  var iltOffset = 40; // import descriptor (20) + null (20) = 40
  var iatOffset2 = iltOffset + 32; // ILT (4 entries × 8 bytes) = 32
  var hintNameStart = iatOffset2 + 32; // IAT (4 entries × 8 bytes) = 32
  
  // Rebuild rdata
  var rdataBytes = [];
  // Import descriptor (20 bytes) — will fill RVAs later
  for (var x = 0; x < 20; x++) rdataBytes.push(0);
  // Null terminator (20 bytes)
  for (var x2 = 0; x2 < 20; x2++) rdataBytes.push(0);
  // ILT (4 entries × 8 bytes = 32 bytes) — will fill with hint/name RVAs
  for (var x3 = 0; x3 < 32; x3++) rdataBytes.push(0);
  // IAT (4 entries × 8 bytes = 32 bytes)
  for (var x4 = 0; x4 < 32; x4++) rdataBytes.push(0);
  // Hint/Name entries
  var hintNameOffsets2 = [];
  for (var n3 = 0; n3 < funcNames.length; n3++) {
    hintNameOffsets2.push(rdataBytes.length);
    rdataBytes.push(0, 0); // hint
    for (var c2 = 0; c2 < funcNames[n3].length; c2++) rdataBytes.push(funcNames[n3].charCodeAt(c2));
    rdataBytes.push(0);
    if (rdataBytes.length % 2 !== 0) rdataBytes.push(0);
  }
  // DLL name
  var dllNameOffset2 = rdataBytes.length;
  var dllName2 = 'kernel32.dll';
  for (var d2 = 0; d2 < dllName2.length; d2++) rdataBytes.push(dllName2.charCodeAt(d2));
  rdataBytes.push(0);
  if (rdataBytes.length % 2 !== 0) rdataBytes.push(0);
  
  // Now fill in import descriptor
  // OriginalFirstThunk → ILT RVA
  var dv2 = { buf: rdataBytes, setUint32: function(off, val, le) {
    this.buf[off] = val & 0xFF; this.buf[off+1] = (val>>8)&0xFF; this.buf[off+2] = (val>>16)&0xFF; this.buf[off+3] = (val>>24)&0xFF;
  }};
  dv2.setUint32(0, rdataRVA + iltOffset, true); // OriginalFirstThunk
  dv2.setUint32(12, rdataRVA + dllNameOffset2, true); // Name RVA
  dv2.setUint32(16, rdataRVA + iatOffset2, true); // FirstThunk (IAT)
  
  // Fill ILT and IAT with hint/name RVAs
  for (var n4 = 0; n4 < funcNames.length; n4++) {
    var iltEntryOff = iltOffset + n4 * 8;
    var iatEntryOff = iatOffset2 + n4 * 8;
    var hnRVA = rdataRVA + hintNameOffsets2[n4];
    dv2.setUint32(iltEntryOff, hnRVA, true);
    dv2.setUint32(iatEntryOff, hnRVA, true);
  }
  // Null terminators for ILT and IAT (entry [3] already zero)
  
  // Recalculate rdata file offset
  var rdataFileOff = textFileOff + Math.ceil(textBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  var dataFileOff = rdataFileOff + Math.ceil(rdataBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  var totalSize = dataFileOff + Math.ceil(dataBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  
  // Rebuild pe array with correct size
  var pe = new Uint8Array(totalSize);
  var dv = new DataView(pe.buffer);
  
  // ── DOS Header ──
  pe[0] = 0x4D; pe[1] = 0x5A;
  dv.setUint32(60, 0x40, true); // e_lfanew
  
  var off = 0x40;
  dv.setUint32(off, 0x00004550, true); off += 4;
  dv.setUint16(off, 0x8664, true); off += 2;
  dv.setUint16(off, 3, true); off += 2;
  dv.setUint32(off, 0, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  dv.setUint16(off, 0xF0, true); off += 2;
  dv.setUint16(off, 0x0022, true); off += 2;
  
  dv.setUint16(off, 0x020B, true); off += 2;
  pe[off] = 14; off += 1;
  pe[off] = 0; off += 1;
  dv.setUint32(off, textBytes.length, true); off += 4;
  dv.setUint32(off, rdataBytes.length + dataBytes.length, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  dv.setUint32(off, textRVA, true); off += 4;
  dv.setUint32(off, textRVA, true); off += 4;
  dv.setUint32(off, rdataRVA, true); off += 4;
  
  dv.setUint32(off, IMAGE_BASE & 0xFFFFFFFF, true); off += 4;
  dv.setUint32(off, (IMAGE_BASE >> 32) & 0xFFFFFFFF, true); off += 4;
  dv.setUint32(off, SECTION_ALIGNMENT, true); off += 4;
  dv.setUint32(off, FILE_ALIGNMENT, true); off += 4;
  dv.setUint16(off, 6, true); off += 2;
  dv.setUint16(off, 0, true); off += 2;
  dv.setUint16(off, 0, true); off += 2;
  dv.setUint16(off, 0, true); off += 2;
  dv.setUint16(off, 6, true); off += 2;
  dv.setUint16(off, 0, true); off += 2;
  dv.setUint32(off, 0, true); off += 4;
  dv.setUint32(off, totalSize, true); off += 4;
  dv.setUint32(off, headersSize, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  dv.setUint16(off, 3, true); off += 2;
  dv.setUint16(off, 0, true); off += 2;
  dv.setUint32(off, 0x100000, true); off += 4;
  dv.setUint32(off, 0x1000, true); off += 4;
  dv.setUint32(off, 0x100000, true); off += 4;
  dv.setUint32(off, 0x1000, true); off += 4;
  dv.setUint32(off, 0, true); off += 4;
  dv.setUint32(off, 16, true); off += 4;
  
  // Data directories
  for (var dd = 0; dd < 16; dd++) {
    if (dd === 1) { // Import directory
      dv.setUint32(off, rdataRVA, true); off += 4; // RVA
      dv.setUint32(off, 40, true); off += 4; // Size (import descriptor + null)
    } else {
      dv.setUint32(off, 0, true); off += 4;
      dv.setUint32(off, 0, true); off += 4;
    }
  }
  
  // ── Section Headers ──
  // .text
  this.writeSectionHeader(dv, off, '.text', textBytes.length, textRVA, textFileOff, 0x60000020);
  off += 40;
  // .rdata
  this.writeSectionHeader(dv, off, '.rdata', rdataBytes.length, rdataRVA, rdataFileOff, 0x40000040);
  off += 40;
  // .data
  this.writeSectionHeader(dv, off, '.data', dataBytes.length, dataRVA, dataFileOff, 0xC0000040);
  off += 40;
  
  // ── Write section data ──
  // .text
  for (var t2 = 0; t2 < textBytes.length; t2++) pe[textFileOff + t2] = textBytes[t2];
  // .rdata
  for (var r2 = 0; r2 < rdataBytes.length; r2++) pe[rdataFileOff + r2] = rdataBytes[r2];
  // .data
  for (var d3 = 0; d3 < dataBytes.length; d3++) pe[dataFileOff + d3] = dataBytes[d3];
  
  // Update import directory RVA in data directories
  // Already set above
  
  // Patch IAT addresses in code: the code uses call [IAT entry]
  // IAT entries are at IMAGE_BASE + rdataRVA + iatOffset2 + N*8
  var iatRVA0 = rdataRVA + iatOffset2;
  var iatVA0 = IMAGE_BASE + iatRVA0;
  
  // Patch the code's IAT references
  this.patchIATReferences(textBytes, iatVA0, textRVA, IMAGE_BASE);
  // Re-write patched text
  for (var t3 = 0; t3 < textBytes.length; t3++) pe[textFileOff + t3] = textBytes[t3];
  
  return pe;
};

SamGoCompiler.prototype.writeSectionHeader = function(dv, off, name, vsize, vrva, rawoff, chars) {
  for (var i = 0; i < 8; i++) {
    if (i < name.length) dv.setUint8(off + i, name.charCodeAt(i));
    else dv.setUint8(off + i, 0);
  }
  off += 8;
  dv.setUint32(off, vsize, true); off += 4; // VirtualSize
  dv.setUint32(off, vrva, true); off += 4; // VirtualAddress
  dv.setUint32(off, Math.ceil(vsize / 0x200) * 0x200, true); off += 4; // SizeOfRawData
  dv.setUint32(off, rawoff, true); off += 4; // PointerToRawData
  dv.setUint32(off, 0, true); off += 4; // PointerToRelocations
  dv.setUint32(off, 0, true); off += 4; // PointerToLinenumbers
  dv.setUint16(off, 0, true); off += 2; // NumberOfRelocations
  dv.setUint16(off, 0, true); off += 2; // NumberOfLinenumbers
  dv.setUint32(off, chars, true); off += 4; // Characteristics
};

// Generate x86-64 machine code
SamGoCompiler.prototype.generateX86Code = function(code, strings, stringOffsets, numBufOffset) {
  var bytes = [];
  var self = this;
  
  // Helper: push a byte
  function B(b) { bytes.push(b & 0xFF); }
  // Helper: push a dword (little-endian)
  function D(d) { bytes.push(d & 0xFF, (d>>8)&0xFF, (d>>16)&0xFF, (d>>24)&0xFF); }
  // Helper: push a qword (little-endian)
  function Q(q) {
    bytes.push(q & 0xFF, (q>>8)&0xFF, (q>>16)&0xFF, (q>>24)&0xFF,
               (q>>32)&0xFF, (q>>40)&0xFF, (q>>48)&0xFF, (q>>56)&0xFF);
  }
  // Helper: emit REX prefix
  function REX(w, r, x, b) {
    var v = 0x40;
    if (w) v |= 0x08;
    if (r) v |= 0x04;
    if (x) v |= 0x02;
    if (b) v |= 0x01;
    B(v);
  }
  
  // We'll use a simple approach:
  // 1. Save callee-saved registers
  // 2. Allocate stack space
  // 3. Call GetStdHandle(-11) → save result in r12 (stdout handle)
  // 4. For each print statement, call WriteFile
  // 5. Call ExitProcess(0)
  
  // ── Prologue ──
  // sub rsp, 56 (shadow space + locals)
  B(0x48); B(0x83); B(0xEC); B(0x38); // sub rsp, 56
  
  // ── Get stdout handle ──
  // mov rcx, -11 (STD_OUTPUT_HANDLE)
  B(0x48); B(0xC7); B(0xC1); D(0xFFFFFFF5); // mov rcx, -11
  // call [IAT+0] (GetStdHandle) — placeholder, will be patched
  B(0xFF); B(0x15); D(0x00000000); // call [rip+0] — placeholder
  // Save handle in r12
  B(0x49); B(0x89); B(0xC4); // mov r12, rax
  
  // ── Process print statements ──
  for (var i = 0; i < code.length; i++) {
    var item = code[i];
    if (item.type === 'string') {
      // Write string to stdout
      var strBytes = new TextEncoder().encode(item.value);
      var strLen = strBytes.length;
      if (strLen === 0) continue;
      
      // lea rcx, [rip + offset_to_string] — will be patched
      // We use: mov rcx, IMAGE_BASE + dataRVA + stringOffset
      // But we don't know dataRVA here, so we use rip-relative addressing
      // For simplicity, use absolute address with mov rcx, imm64
      // Actually, let's use rip-relative lea
      // lea rcx, [rip + string_offset_in_data]
      // We'll store a placeholder and patch later
      B(0x48); B(0x8D); B(0x0D); D(0x00000000); // lea rcx, [rip+0] — placeholder
      // mov [rsp+0x20], r12 (stdout handle) — already in rcx... no
      // Actually WriteFile params:
      // rcx = hFile (stdout)
      // rdx = lpBuffer
      // r8 = nNumberOfBytesToWrite
      // r9 = lpNumberOfBytesWritten
      // [rsp+0x20] = lpOverlapped = NULL
      
      // Let's redo: 
      // mov rcx, r12 (stdout handle)
      B(0x4C); B(0x89); B(0xE1); // mov rcx, r12
      // lea rdx, [rip + string_offset]
      B(0x48); B(0x8D); B(0x15); D(0x00000000); // lea rdx, [rip+0] — placeholder
      // mov r8, strLen
      B(0x49); B(0xC7); B(0xC0); D(strLen); // mov r8, strLen
      // lea r9, [rsp+0x30] (lpNumberOfBytesWritten)
      B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30); // lea r9, [rsp+0x30]
      // mov qword [rsp+0x20], 0 (lpOverlapped = NULL)
      B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000); // mov qword [rsp+0x20], 0
      // call [IAT+8] (WriteFile)
      B(0xFF); B(0x15); D(0x00000000); // call [rip+0] — placeholder
      
      // Store string data offset for patching
      item._strOffset = stringOffsets[item._strIdx || 0];
      item._codeOffset = bytes.length; // for patching
    } else if (item.type === 'number') {
      // Convert number to string and print
      // We'll use a simple approach: convert integer to ASCII
      // For integers, we use division by 10 loop
      // For floats, we print integer part + "." + decimal part
      
      var num = item.value;
      var isFloat = (num % 1 !== 0);
      
      if (!isFloat) {
        // Integer: convert to string using itoa algorithm
        // Store the number in rax, convert to string in numBuf, then WriteFile
        var numStr = String(Math.floor(num));
        var numBytes = new TextEncoder().encode(numStr);
        
        // mov rcx, r12 (stdout)
        B(0x4C); B(0x89); B(0xE1);
        // lea rdx, [rip + numBuf_offset] — placeholder
        B(0x48); B(0x8D); B(0x15); D(0x00000000);
        // mov r8, numStr.length
        B(0x49); B(0xC7); B(0xC0); D(numBytes.length);
        // lea r9, [rsp+0x30]
        B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30);
        // mov qword [rsp+0x20], 0
        B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000);
        // call WriteFile
        B(0xFF); B(0x15); D(0x00000000);
        
        // Store the number string in data section
        item._numStr = numStr;
        item._numBytes = numBytes;
      } else {
        // Float: convert to string
        var floatStr = String(num);
        var floatBytes = new TextEncoder().encode(floatStr);
        
        B(0x4C); B(0x89); B(0xE1);
        B(0x48); B(0x8D); B(0x15); D(0x00000000);
        B(0x49); B(0xC7); B(0xC0); D(floatBytes.length);
        B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30);
        B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000);
        B(0xFF); B(0x15); D(0x00000000);
        
        item._numStr = floatStr;
        item._numBytes = floatBytes;
      }
    }
  }
  
  // ── Epilogue ──
  // xor rcx, rcx (exit code 0)
  B(0x48); B(0x31); B(0xC9); // xor rcx, rcx
  // call [IAT+16] (ExitProcess)
  B(0xFF); B(0x15); D(0x00000000); // call [rip+0] — placeholder
  
  return bytes;
};

SamGoCompiler.prototype.patchIATReferences = function(textBytes, iatVA, textRVA, imageBase) {
  // We need to patch all "call [rip+0]" instructions to point to the correct IAT entries
  // The pattern is: FF 15 00000000 (call [rip+0])
  // We need to calculate the RIP-relative offset to the IAT entry
  
  // For simplicity, we'll scan for the pattern and patch
  // IAT entry 0 (GetStdHandle) = iatVA + 0
  // IAT entry 1 (WriteFile) = iatVA + 8
  // IAT entry 2 (ExitProcess) = iatVA + 16
  
  var callCount = 0;
  for (var i = 0; i < textBytes.length - 5; i++) {
    if (textBytes[i] === 0xFF && textBytes[i+1] === 0x15 && textBytes[i+2] === 0 && textBytes[i+3] === 0 && textBytes[i+4] === 0) {
      // This is a call [rip+0] — patch it
      // RIP at this point = textRVA + i + 6 (length of the instruction)
      var ripRVA = textRVA + i + 6;
      var iatEntryRVA = (iatVA + callCount * 8) - imageBase;
      var relOffset = iatEntryRVA - ripRVA;
      textBytes[i+2] = relOffset & 0xFF;
      textBytes[i+3] = (relOffset >> 8) & 0xFF;
      textBytes[i+4] = (relOffset >> 16) & 0xFF;
      textBytes[i+5] = (relOffset >> 24) & 0xFF;
      callCount++;
    }
  }
};

// ── Main compile function ──
SamGoCompiler.prototype.compile = function(source, target) {
  target = target || 'windows'; // 'windows' or 'linux'
  
  // Tokenize
  var tokens = this.tokenize(source);
  
  // Parse
  var ast = this.parse(tokens);
  
  // Generate code
  if (target === 'windows') {
    var pe = this.generatePE(ast);
    return { ok: true, output: pe, format: 'pe', size: pe.length };
  } else if (target === 'linux') {
    var elf = this.generateELF(ast);
    return { ok: true, output: elf, format: 'elf', size: elf.length };
  }
  
  return { ok: false, error: 'Unknown target: ' + target };
};

// Generate Linux ELF (x86-64)
SamGoCompiler.prototype.generateELF = function(ast) {
  // Similar to PE but ELF format
  // For now, generate a simple ELF that writes to stdout via syscalls
  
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
  
  // Build text section (x86-64 Linux syscalls)
  var textBytes = [];
  function B(b) { textBytes.push(b & 0xFF); }
  function D(d) { textBytes.push(d & 0xFF, (d>>8)&0xFF, (d>>16)&0xFF, (d>>24)&0xFF); }
  function Q(q) { textBytes.push(q & 0xFF, (q>>8)&0xFF, (q>>16)&0xFF, (q>>24)&0xFF, (q>>32)&0xFF, (q>>40)&0xFF, (q>>48)&0xFF, (q>>56)&0xFF); }
  
  // Track patch locations for lea rsi, [rip+offset] instructions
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
    
    // sys_write(1, msg, len)
    // mov rax, 1 (sys_write)
    B(0x48); B(0xC7); B(0xC0); D(1);
    // mov rdi, 1 (stdout)
    B(0x48); B(0xC7); B(0xC7); D(1);
    // Record the position of the lea instruction for later patching
    var leaPos = textBytes.length;
    patchLocations.push(leaPos);
    dataOffsets.push(dataPos);
    // lea rsi, [rip + 0] — placeholder (will be patched)
    B(0x48); B(0x8D); B(0x35); B(0); B(0); B(0); B(0);
    // mov rdx, len
    B(0x48); B(0xC7); B(0xC2); D(outBytes.length);
    // syscall
    B(0x0F); B(0x05);
    
    // Store string data
    item._outBytes = outBytes;
    dataPos += outBytes.length;
  }
  
  // sys_exit(0)
  B(0x48); B(0xC7); B(0xC0); D(60); // mov rax, 60 (sys_exit)
  B(0x48); B(0x31); B(0xFF); // xor rdi, rdi
  B(0x0F); B(0x05); // syscall
  
  // Now build the ELF file
  // We need to patch the lea rsi, [rip+offset] instructions
  // The data starts after the text section (aligned to 0x1000)
  // ELF64 header = 64 bytes, 2 program headers × 56 bytes = 112
  // Total headers = 64 + 112 = 176 = 0xB0
  var textOffset = 0xB0;
  var textVAddr = 0x400000 + textOffset;
  var dataVAddr = 0x401000;
  var dataOffset = 0x1000;
  
  // Patch rip-relative references using tracked locations
  for (var p = 0; p < patchLocations.length; p++) {
    var j2 = patchLocations[p];
    var rip = textVAddr + j2 + 7; // RIP points to next instruction (after the 7-byte lea)
    var target = dataVAddr + dataOffsets[p];
    var rel = target - rip;
    textBytes[j2+3] = rel & 0xFF;
    textBytes[j2+4] = (rel >> 8) & 0xFF;
    textBytes[j2+5] = (rel >> 16) & 0xFF;
    textBytes[j2+6] = (rel >> 24) & 0xFF;
  }
  
  // Build data bytes from code items (in order)
  var dataBytes = [];
  for (var i4 = 0; i4 < code.length; i4++) {
    if (code[i4]._outBytes) {
      for (var j3 = 0; j3 < code[i4]._outBytes.length; j3++) {
        dataBytes.push(code[i4]._outBytes[j3]);
      }
    }
  }
  
// Build ELF
  var elfSize = dataOffset + dataBytes.length;
  if (elfSize < dataOffset) elfSize = dataOffset + 1;
  var elf = new Uint8Array(elfSize);
  var dv = new DataView(elf.buffer);
  
  // ── ELF64 Header (64 bytes) ──
  // e_ident
  elf[0] = 0x7F; elf[1] = 0x45; elf[2] = 0x4C; elf[3] = 0x46; // \x7fELF
  elf[4] = 2; // ELFCLASS64
  elf[5] = 1; // ELFDATA2LSB
  elf[6] = 1; // EV_CURRENT
  elf[7] = 0; // ELFOSABI_SYSV
  // e_ident padding (8-15 = 0)
  
  dv.setUint16(16, 2, true);    // e_type = ET_EXEC
  dv.setUint16(18, 0x3E, true); // e_machine = EM_X86_64
  dv.setUint32(20, 1, true);    // e_version = EV_CURRENT
  // e_entry (8 bytes at offset 24)
  dv.setUint32(24, textVAddr, true);  // low
  dv.setUint32(28, 0, true);          // high
  // e_phoff (8 bytes at offset 32) = 64
  dv.setUint32(32, 64, true);   // low
  dv.setUint32(36, 0, true);    // high
  // e_shoff (8 bytes at offset 40) = 0
  dv.setUint32(40, 0, true);
  dv.setUint32(44, 0, true);
  // e_flags (4 bytes at offset 48)
  dv.setUint32(48, 0, true);
  // e_ehsize (2 bytes at offset 52)
  dv.setUint16(52, 64, true);
  // e_phentsize (2 bytes at offset 54)
  dv.setUint16(54, 56, true);
  // e_phnum (2 bytes at offset 56)
  dv.setUint16(56, 2, true);
  // e_shentsize (2 bytes at offset 58)
  dv.setUint16(58, 0, true);
  // e_shnum (2 bytes at offset 60)
  dv.setUint16(60, 0, true);
  // e_shstrndx (2 bytes at offset 62)
  dv.setUint16(62, 0, true);
  
  // ── Program Header 0: PT_LOAD (text) at offset 64 ──
  // ELF64 Phdr: p_type(4) p_flags(4) p_offset(8) p_vaddr(8) p_paddr(8) p_filesz(8) p_memsz(8) p_align(8)
  dv.setUint32(64, 1, true);        // p_type = PT_LOAD
  dv.setUint32(68, 5, true);        // p_flags = PF_R | PF_X
  dv.setUint32(72, 0, true);        // p_offset low = 0 (includes ELF header)
  dv.setUint32(76, 0, true);        // p_offset high
  dv.setUint32(80, 0x400000, true); // p_vaddr low
  dv.setUint32(84, 0, true);        // p_vaddr high
  dv.setUint32(88, 0x400000, true); // p_paddr low
  dv.setUint32(92, 0, true);        // p_paddr high
  var textSegSize = textOffset + textBytes.length;
  dv.setUint32(96, textSegSize, true);  // p_filesz low
  dv.setUint32(100, 0, true);           // p_filesz high
  dv.setUint32(104, textSegSize, true); // p_memsz low
  dv.setUint32(108, 0, true);           // p_memsz high
  dv.setUint32(112, 0x1000, true);      // p_align low = 4096
  dv.setUint32(116, 0, true);           // p_align high
  
  // ── Program Header 1: PT_LOAD (data) at offset 120 ──
  dv.setUint32(120, 1, true);        // p_type = PT_LOAD
  dv.setUint32(124, 4, true);        // p_flags = PF_R | PF_W
  dv.setUint32(128, dataOffset, true); // p_offset low
  dv.setUint32(132, 0, true);         // p_offset high
  dv.setUint32(136, dataVAddr, true); // p_vaddr low
  dv.setUint32(140, 0, true);         // p_vaddr high
  dv.setUint32(144, dataVAddr, true); // p_paddr low
  dv.setUint32(148, 0, true);         // p_paddr high
  dv.setUint32(152, dataBytes.length, true); // p_filesz low
  dv.setUint32(156, 0, true);               // p_filesz high
  dv.setUint32(160, dataBytes.length, true); // p_memsz low
  dv.setUint32(164, 0, true);               // p_memsz high
  dv.setUint32(168, 0x1000, true);          // p_align low
  dv.setUint32(172, 0, true);               // p_align high
  
  // ── Write text section ──
  for (var t = 0; t < textBytes.length; t++) elf[textOffset + t] = textBytes[t];
  // ── Write data section ──
  for (var d = 0; d < dataBytes.length; d++) elf[dataOffset + d] = dataBytes[d];
  
  return elf;
};

// Export for Node.js
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SamGoCompiler: SamGoCompiler };
}
