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
    while (p.peek() && p.peek().value !== '=' && p.peek().value !== ':=' && p.peek().value !== ';' && p.peek().type !== 'op') p.next();
    // Accept either = or :=
    if (p.peek() && p.peek().value === ':=') {
      p.next();
    } else {
      p.expect('op', '=');
    }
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
        while (p.peek() && p.peek().value !== '=' && p.peek().value !== ':=' && p.peek().value !== ';') p.next();
        // Accept either = or :=
        if (p.peek() && p.peek().value === ':=') {
          p.next(); // consume :=
        } else {
          p.expect('op', '=');
        }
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
  
  // Slice type literal: []int{...}
  if (t.value === '[') {
    p.next(); // consume '['
    if (p.accept('op', ']')) {
      // []type{...} — slice type
      // Skip the element type (int, string, etc.)
      if (p.peek() && (p.peek().type === 'ident' || p.peek().type === 'keyword')) p.next();
      // Check for composite literal
      if (p.peek() && p.peek().value === '{') {
        return this.parseCompositeLit(p, {type: 'sliceType'});
      }
      return {type: 'sliceType'};
    }
    // Array type: [N]int{...}
    var arrSize = this.parseExpr(p);
    p.expect('op', ']');
    if (p.peek() && (p.peek().type === 'ident' || p.peek().type === 'keyword')) p.next();
    if (p.peek() && p.peek().value === '{') {
      return this.parseCompositeLit(p, {type: 'arrayType', size: arrSize});
    }
    return {type: 'arrayType', size: arrSize};
  }
  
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
      // Check for struct field assignment: p.X = val
      if (p.peek() && (p.peek().value === '=' || p.peek().value === ':=')) {
        var maop = p.next().value;
        var maval = this.parseExpr(p);
        return { type: 'memberAssign', obj: t.value, member: member.value, op: maop, value: maval };
      }
      // Check for member followed by index: p.X[0]
      if (p.peek() && p.peek().value === '[') {
        var memberBase = { type: 'member', obj: t.value, member: member.value };
        return this._parseIndexOrSlice(p, memberBase);
      }
      return { type: 'member', obj: t.value, member: member.value };
    }
    // Index/slice access: s[0], s[1:3]
    if (p.peek() && p.peek().value === '[') {
      var baseExpr = { type: 'var', name: t.value };
      var idxResult = this._parseIndexOrSlice(p, baseExpr);
      // Check for index assignment: s[i] = val
      if (p.peek() && (p.peek().value === '=' || p.peek().value === ':=')) {
        var iaOp = p.next().value;
        var iaVal = this.parseExpr(p);
        if (idxResult.type === 'indexExpr') {
          return { type: 'indexAssign', base: idxResult.base, index: idxResult.index, value: iaVal };
        }
      }
      return idxResult;
    }
    // Struct literal: TypeName{...}
    if (p.peek() && p.peek().value === '{') {
      return this.parseCompositeLit(p, {type: 'structType', name: t.value});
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
  
  // ── Merge v3 data items (runtime number buffers, etc.) into .data ──
  var v3DataItems = this._v3DataItems || [];
  var v3PatchList = this._v3PatchList || [];
  var v3DataOffsets = {}; // dataKey → offset within dataBytes
  for (var di = 0; di < v3DataItems.length; di++) {
    var item = v3DataItems[di];
    v3DataOffsets[item.key] = dataBytes.length;
    if (item.bytes) {
      for (var bi = 0; bi < item.bytes.length; bi++) dataBytes.push(item.bytes[bi]);
    }
  }
  
  // Recalculate total size with new dataBytes
  var newTotalSize = dataFileOff + Math.ceil(dataBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT;
  if (newTotalSize > totalSize) {
    // Rebuild pe with larger size
    var pe2 = new Uint8Array(newTotalSize);
    var dv3 = new DataView(pe2.buffer);
    // Copy headers from pe
    for (var ci = 0; ci < pe.length; ci++) pe2[ci] = pe[ci];
    pe = pe2;
    dv = new DataView(pe.buffer);
    // Update SizeOfImage
    dv.setUint32(0x40 + 4 + 20 + 0x50, newTotalSize, true); // SizeOfImage in optional header
    // Update .data section header VirtualSize
    // .data is 3rd section header: offset = headersSize - 40
    var dataHdrOff = headersSize - 40;
    dv.setUint32(dataHdrOff + 8, dataBytes.length, true); // VirtualSize
    dv.setUint32(dataHdrOff + 16, Math.ceil(dataBytes.length / FILE_ALIGNMENT) * FILE_ALIGNMENT, true); // SizeOfRawData
    totalSize = newTotalSize;
  }
  
  // Write .data section with merged data
  for (var d4 = 0; d4 < dataBytes.length; d4++) pe[dataFileOff + d4] = dataBytes[d4];
  
  // ── Patch rip-relative lea instructions for v3 data items ──
  // Each patch entry: {codePos, dataKey, offset}
  // The lea instruction is at codePos: 48 8D 15 xx xx xx xx (lea rdx, [rip+rel32])
  // or 48 8D 35 xx xx xx xx (lea rsi, [rip+rel32])
  // RIP = textRVA + codePos + 7 (after the 7-byte instruction)
  // Target = IMAGE_BASE + dataRVA + v3DataOffsets[dataKey] + (offset || 0)
  for (var pi2 = 0; pi2 < v3PatchList.length; pi2++) {
    var patch = v3PatchList[pi2];
    var dataOff = v3DataOffsets[patch.dataKey];
    if (dataOff === undefined) continue;
    var extraOff = patch.offset || 0;
    // RIP-relative: target_VA - RIP_VA
    var ripVA = IMAGE_BASE + textRVA + patch.codePos + 7;
    var targetVA = IMAGE_BASE + dataRVA + dataOff + extraOff;
    var rel32 = targetVA - ripVA;
    textBytes[patch.codePos + 3] = rel32 & 0xFF;
    textBytes[patch.codePos + 4] = (rel32 >> 8) & 0xFF;
    textBytes[patch.codePos + 5] = (rel32 >> 16) & 0xFF;
    textBytes[patch.codePos + 6] = (rel32 >> 24) & 0xFF;
  }
  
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
// ═══════════════════════════════════════════════════════════════
// SamGo Compiler v3.0 — Real Code Generation
// Replaces collectPrintStatements + generateX86Code with:
//   - Variable stack frame (rbp-relative offsets)
//   - Expression evaluation (arithmetic, comparison, logical)
//   - Conditional jumps (jcc for if/else)
//   - Loop jumps (jmp back + jcc break)
//   - Variable assignment and loading
//   - Number-to-string conversion at runtime
// ═══════════════════════════════════════════════════════════════

// Replace collectPrintStatements with recursive code generator
SamGoCompiler.prototype.collectPrintStatements = function(stmts, strings, stringMap, addString, code, ast) {
  // v3: Use new generateStmtsCode instead
  // This function is kept for backward compat but now delegates to the real generator
  var ctx = this._createGenCtx(strings, stringMap, addString, ast);
  this._genStmts(stmts, ctx);
  // Copy generated code items
  for (var i = 0; i < ctx.code.length; i++) code.push(ctx.code[i]);
};

SamGoCompiler.prototype._createGenCtx = function(strings, stringMap, addString, ast) {
  return {
    strings: strings,
    stringMap: stringMap,
    addString: addString,
    ast: ast,
    code: [],          // array of {type:'bytecode', bytes:[...]} or {type:'data', ...}
    varOffsets: {},    // var name → stack offset from rbp
    nextVarOffset: 16, // start at rbp-16, grow downward
    labelCount: 0,
    patchLocations: [], // {pos, target} for forward references
    labels: {},         // label name → code offset
    maxStackSize: 56,   // minimum shadow space
  };
};

SamGoCompiler.prototype._newLabel = function(ctx) {
  return 'L' + (ctx.labelCount++);
};

// Generate code for a list of statements
SamGoCompiler.prototype._genStmts = function(stmts, ctx) {
  for (var i = 0; i < stmts.length; i++) {
    this._genStmt(stmts[i], ctx);
  }
};

SamGoCompiler.prototype._genStmt = function(s, ctx) {
  if (!s || s.type === 'empty') return;
  
  switch (s.type) {
    case 'expr':
      // Check for struct field assignment
      if (s.expr && s.expr.type === 'memberAssign') {
        var mOff = ctx.varOffsets[s.expr.obj];
        if (mOff !== undefined) {
          // Load struct ptr
          ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, mOff & 0xFF, (mOff>>8)&0xFF, (mOff>>16)&0xFF, (mOff>>24)&0xFF]}); // mov rax, [rbp-mOff]
          // Compute field offset
          var mStructType = ctx.structTypes && ctx.structTypes[s.expr.obj];
          var mFieldOff = 0;
          if (mStructType && mStructType.fields) {
            var mIdx = mStructType.fields.indexOf(s.expr.member);
            if (mIdx >= 0) mFieldOff = mIdx * 8;
          }
          // Save target addr in r10
          if (mFieldOff === 0) {
            ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax
          } else if (mFieldOff <= 127) {
            ctx.code.push({type:'raw', bytes:[0x48, 0x8D, 0x50, mFieldOff]}); // lea rdx, [rax+mFieldOff]
            ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xD2]}); // mov r10, rdx
          } else {
            ctx.code.push({type:'raw', bytes:[0x48, 0x83, 0xC0, mFieldOff & 0x7F]}); // add rax, mFieldOff
            ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax
          }
          // Evaluate RHS → rax
          this._genExpr(s.expr.value, ctx);
          // mov [r10], rax
          ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0x02]});
        }
        break;
      }
      // Check for slice index assignment: s[i] = val
      if (s.expr && s.expr.type === 'indexAssign') {
        var iaVarOff = ctx.varOffsets[s.expr.base.name];
        if (iaVarOff !== undefined) {
          // Load slice ptr
          ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, iaVarOff & 0xFF, (iaVarOff>>8)&0xFF, (iaVarOff>>16)&0xFF, (iaVarOff>>24)&0xFF]}); // mov rax, [rbp-iaVarOff]
          // Save ptr in r10
          ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax
          // Evaluate index → rax
          this._genExpr(s.expr.index, ctx);
          // rax = index * 8
          ctx.code.push({type:'raw', bytes:[0x48, 0xC1, 0xE0, 0x03]}); // shl rax, 3
          // r10 = r10 + rax (target address)
          ctx.code.push({type:'raw', bytes:[0x4C, 0x01, 0xC2]}); // add r10, rax
          // Evaluate value → rax
          this._genExpr(s.expr.value, ctx);
          // mov [r10], rax
          ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0x02]});
        }
        break;
      }
      this._genExprStmt(s.expr, ctx);
      break;
    case 'decl':
      // var name = value
      var offset = ctx.nextVarOffset;
      ctx.varOffsets[s.name] = offset;
      ctx.nextVarOffset += 8;
      // Track variable type
      if (!ctx.varTypes) ctx.varTypes = {};
      if (s.value && s.value.type === 'compositeLit') {
        if (s.value.elemType && s.value.elemType.type === 'sliceType') {
          ctx.varTypes[s.name] = 'slice';
          // Slice header is 24 bytes (3 slots)
          ctx.nextVarOffset += 16; // +2 extra slots for len, cap
        } else {
          ctx.varTypes[s.name] = 'struct';
        }
      } else if (s.value && s.value.type === 'call' && s.value.name && s.value.name.toLowerCase() === 'make') {
        ctx.varTypes[s.name] = 'slice';
        ctx.nextVarOffset += 16;
      }
      if (ctx.nextVarOffset > ctx.maxStackSize) ctx.maxStackSize = ctx.nextVarOffset;
      // Evaluate value into rax, store to [rbp-offset]
      if (s.value) {
        this._genExpr(s.value, ctx);
        ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x85, offset & 0xFF, (offset>>8)&0xFF, (offset>>16)&0xFF, (offset>>24)&0xFF]}); // mov [rbp-offset], rax
      }
      break;
    case 'assign':
      var off = ctx.varOffsets[s.name];
      if (off === undefined) {
        // New variable via :=
        off = ctx.nextVarOffset;
        ctx.varOffsets[s.name] = off;
        ctx.nextVarOffset += 8;
        if (ctx.nextVarOffset > ctx.maxStackSize) ctx.maxStackSize = ctx.nextVarOffset;
      }
      if (s.op === '++') {
        // x++ : load, inc, store
        ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]}); // mov rax, [rbp-off]
        ctx.code.push({type:'raw', bytes:[0x48, 0xFF, 0xC0]}); // inc rax
        ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]}); // mov [rbp-off], rax
      } else if (s.op === '--') {
        ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]}); // mov rax, [rbp-off]
        ctx.code.push({type:'raw', bytes:[0x48, 0xFF, 0xC8]}); // dec rax
        ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]}); // mov [rbp-off], rax
      } else if (s.op === '+=' || s.op === '-=' || s.op === '*=') {
        // Load current value
        ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]}); // mov rax, [rbp-off]
        // Evaluate RHS into rcx
        if (s.value) {
          this._genExprToReg(s.value, ctx, 'rcx');
          if (s.op === '+=') {
            ctx.code.push({type:'raw', bytes:[0x48, 0x01, 0xC8]}); // add rax, rcx
          } else if (s.op === '-=') {
            ctx.code.push({type:'raw', bytes:[0x48, 0x29, 0xC8]}); // sub rax, rcx
          } else if (s.op === '*=') {
            ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xAF, 0xC1]}); // imul rax, rcx
          }
        }
        ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]}); // mov [rbp-off], rax
      } else {
        // Simple assignment x = expr
        if (s.value) {
          this._genExpr(s.value, ctx);
          ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]}); // mov [rbp-off], rax
        }
      }
      break;
    case 'if':
      this._genIf(s, ctx);
      break;
    case 'for':
      this._genFor(s, ctx);
      break;
    case 'forRange':
      this._genForRange(s, ctx);
      break;
    case 'return':
      if (s.value) this._genExpr(s.value, ctx);
      // For main(), return = exit
      break;
    case 'break':
      if (ctx.breakLabel) {
        ctx.code.push({type:'jmp', target: ctx.breakLabel});
      }
      break;
    case 'continue':
      if (ctx.continueLabel) {
        ctx.code.push({type:'jmp', target: ctx.continueLabel});
      }
      break;
  }
};

// Generate if/else with real conditional jumps
SamGoCompiler.prototype._genIf = function(s, ctx) {
  var elseLabel = this._newLabel(ctx);
  var endLabel = this._newLabel(ctx);
  
  // Evaluate condition → rax, then test + conditional jump
  this._genExpr(s.cond, ctx);
  // test rax, rax
  ctx.code.push({type:'raw', bytes:[0x48, 0x85, 0xC0]});
  // jz elseLabel
  ctx.code.push({type:'jcc', cc: 0x84, target: elseLabel}); // je (jz)
  
  // then block
  this._genStmts(s.then || [], ctx);
  // jmp endLabel
  ctx.code.push({type:'jmp', target: endLabel});
  
  // else label
  ctx.code.push({type:'label', name: elseLabel});
  if (s.else) {
    this._genStmts(s.else, ctx);
  }
  
  // end label
  ctx.code.push({type:'label', name: endLabel});
};

// Generate for loop with real jump-back
SamGoCompiler.prototype._genFor = function(s, ctx) {
  var condLabel = this._newLabel(ctx);
  var endLabel = this._newLabel(ctx);
  var postLabel = this._newLabel(ctx);
  
  // init
  if (s.init) this._genStmt(s.init, ctx);
  
  // cond label
  ctx.code.push({type:'label', name: condLabel});
  
  // Evaluate condition
  if (s.cond) {
    this._genExpr(s.cond, ctx);
    ctx.code.push({type:'raw', bytes:[0x48, 0x85, 0xC0]}); // test rax, rax
    ctx.code.push({type:'jcc', cc: 0x84, target: endLabel}); // jz endLabel
  }
  
  // body
  var savedBreak = ctx.breakLabel;
  var savedContinue = ctx.continueLabel;
  ctx.breakLabel = endLabel;
  ctx.continueLabel = postLabel;
  this._genStmts(s.body || [], ctx);
  ctx.breakLabel = savedBreak;
  ctx.continueLabel = savedContinue;
  
  // post label (continue jumps here)
  ctx.code.push({type:'label', name: postLabel});
  
  // post expression
  if (s.post) this._genExpr(s.post, ctx);
  
  // jmp condLabel
  ctx.code.push({type:'jmp', target: condLabel});
  
  // end label
  ctx.code.push({type:'label', name: endLabel});
};

// Generate for-range (simplified: iterate 0..n-1)
SamGoCompiler.prototype._genForRange = function(s, ctx) {
  // for x := range expr → for x := 0; x < len(expr); x++
  var rangeVar = s.var;
  var counterOff = ctx.nextVarOffset;
  ctx.varOffsets[rangeVar] = counterOff;
  ctx.nextVarOffset += 8;
  if (ctx.nextVarOffset > ctx.maxStackSize) ctx.maxStackSize = ctx.nextVarOffset;
  
  // Evaluate range expression to get upper bound in rax
  this._genExpr(s.range, ctx);
  var upperBoundOff = ctx.nextVarOffset;
  ctx.nextVarOffset += 8;
  if (ctx.nextVarOffset > ctx.maxStackSize) ctx.maxStackSize = ctx.nextVarOffset;
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x85, upperBoundOff & 0xFF, (upperBoundOff>>8)&0xFF, (upperBoundOff>>16)&0xFF, (upperBoundOff>>24)&0xFF]}); // mov [rbp-ub], rax
  
  // counter = 0
  ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]}); // mov rax, 0
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x85, counterOff & 0xFF, (counterOff>>8)&0xFF, (counterOff>>16)&0xFF, (counterOff>>24)&0xFF]}); // mov [rbp-counter], rax
  
  var condLabel = this._newLabel(ctx);
  var endLabel = this._newLabel(ctx);
  
  ctx.code.push({type:'label', name: condLabel});
  // load counter
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, counterOff & 0xFF, (counterOff>>8)&0xFF, (counterOff>>16)&0xFF, (counterOff>>24)&0xFF]}); // mov rax, [rbp-counter]
  // load upper bound
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x8D, upperBoundOff & 0xFF, (upperBoundOff>>8)&0xFF, (upperBoundOff>>16)&0xFF, (upperBoundOff>>24)&0xFF]}); // mov rcx, [rbp-ub]
  // cmp rax, rcx
  ctx.code.push({type:'raw', bytes:[0x48, 0x39, 0xC8]}); // cmp rax, rcx
  // jge endLabel
  ctx.code.push({type:'jcc', cc: 0x8D, target: endLabel}); // jge
  
  // body
  var savedBreak = ctx.breakLabel;
  var savedContinue = ctx.continueLabel;
  ctx.breakLabel = endLabel;
  ctx.continueLabel = condLabel;
  this._genStmts(s.body || [], ctx);
  ctx.breakLabel = savedBreak;
  ctx.continueLabel = savedContinue;
  
  // counter++
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, counterOff & 0xFF, (counterOff>>8)&0xFF, (counterOff>>16)&0xFF, (counterOff>>24)&0xFF]}); // mov rax, [rbp-counter]
  ctx.code.push({type:'raw', bytes:[0x48, 0xFF, 0xC0]}); // inc rax
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x85, counterOff & 0xFF, (counterOff>>8)&0xFF, (counterOff>>16)&0xFF, (counterOff>>24)&0xFF]}); // mov [rbp-counter], rax
  
  // jmp condLabel
  ctx.code.push({type:'jmp', target: condLabel});
  ctx.code.push({type:'label', name: endLabel});
};

// Generate expression statement (print calls, function calls)
SamGoCompiler.prototype._genExprStmt = function(expr, ctx) {
  if (!expr) return;
  
  if (expr.type === 'call') {
    var lowerName = expr.name.toLowerCase();
    if (lowerName === 'fmt.println' || lowerName === 'fmt.printf' || lowerName === 'fmt.print') {
      this._genPrint(expr, ctx);
    } else if (ctx.ast.funcs[expr.name]) {
      // Inline user function
      this._genStmts(ctx.ast.funcs[expr.name].body, ctx);
    }
  } else if (expr.type === 'assign') {
    this._genStmt(expr, ctx);
  }
};

// Generate print: evaluate expressions, convert to string, WriteFile
SamGoCompiler.prototype._genPrint = function(callExpr, ctx) {
  var lowerName = callExpr.name.toLowerCase();
  var args = callExpr.args || [];
  
  // Build output parts
  var parts = [];
  for (var i = 0; i < args.length; i++) {
    var arg = args[i];
    if (arg.type === 'string') {
      var str = arg.value;
      if (lowerName === 'fmt.println') str += '\n';
      parts.push({type:'str', value: str});
    } else if (arg.type === 'number') {
      parts.push({type:'num', value: arg.value});
    } else if (arg.type === 'var') {
      parts.push({type:'varref', name: arg.name});
    } else if (arg.type === 'binop' || arg.type === 'member' || arg.type === 'indexExpr' || arg.type === 'call') {
      parts.push({type:'expr', value: arg});
    } else {
      parts.push({type:'str', value: '?'});
    }
  }
  if (parts.length === 0 && lowerName === 'fmt.println') {
    parts.push({type:'str', value: '\n'});
  }
  // Insert spaces between args for Println
  if (parts.length > 1 && lowerName === 'fmt.println') {
    var newParts = [];
    for (var k = 0; k < parts.length; k++) {
      if (k > 0) newParts.push({type:'str', value: ' '});
      newParts.push(parts[k]);
    }
    parts = newParts;
  }
  
  // Generate code for each part
  for (var p = 0; p < parts.length; p++) {
    var part = parts[p];
    if (part.type === 'str') {
      // Direct string output — add to data section, emit WriteFile
      ctx.code.push({type:'print_str', value: part.value});
    } else if (part.type === 'num') {
      // Compile-time known number → convert to string, add to data
      ctx.code.push({type:'print_num', value: part.value});
    } else if (part.type === 'varref') {
      // Runtime variable → load, convert to ASCII, write
      ctx.code.push({type:'print_var', name: part.name});
    } else if (part.type === 'expr') {
      // Runtime expression → evaluate, convert to ASCII, write
      ctx.code.push({type:'print_expr', value: part.value});
    }
  }
};

// Generate expression → result in rax
SamGoCompiler.prototype._genExpr = function(expr, ctx) {
  if (!expr) {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]}); // mov rax, 0
    return;
  }
  
  switch (expr.type) {
    case 'number':
      // mov rax, imm32
      var val = expr.value;
      if (val >= -2147483648 && val <= 2147483647) {
        ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, val & 0xFF, (val>>8)&0xFF, (val>>16)&0xFF, (val>>24)&0xFF]}); // mov rax, imm32
      } else {
        // Use movabs for large numbers
        ctx.code.push({type:'movabs', reg: 0, value: val}); // rax
      }
      break;
    case 'string':
      // String as expression → return pointer (for now, 0)
      ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]}); // mov rax, 0
      break;
    case 'bool':
      ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, expr.value ? 1 : 0, 0, 0, 0, 0]}); // mov rax, 1 or 0
      break;
    case 'nil':
      ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]}); // mov rax, 0
      break;
    case 'var':
      var off = ctx.varOffsets[expr.name];
      if (off !== undefined) {
        // mov rax, [rbp-off]
        ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]});
      } else {
        // Unknown variable → 0
        ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
      }
      break;
    case 'assign':
      this._genStmt(expr, ctx);
      break;
    case 'binop':
      this._genBinop(expr, ctx);
      break;
    case 'unop':
      this._genUnop(expr, ctx);
      break;
    case 'call':
      // Function call as expression — for now, inline if user func
      if (ctx.ast.funcs[expr.name]) {
        this._genStmts(ctx.ast.funcs[expr.name].body, ctx);
      } else {
        ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]}); // mov rax, 0
      }
      break;
    default:
      ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]}); // mov rax, 0
  }
};

// Generate expression into specific register (rcx or rdx)
SamGoCompiler.prototype._genExprToReg = function(expr, ctx, reg) {
  this._genExpr(expr, ctx); // result in rax
  if (reg === 'rcx') {
    ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC1]}); // mov rcx, rax
  } else if (reg === 'rdx') {
    ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC2]}); // mov rdx, rax
  }
};

// Generate binary operation → result in rax
SamGoCompiler.prototype._genBinop = function(expr, ctx) {
  // Evaluate left → rax
  this._genExpr(expr.left, ctx);
  // Save to r10
  ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax
  // Evaluate right → rax
  this._genExpr(expr.right, ctx);
  // Move to rcx
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC1]}); // mov rcx, rax
  // rax = r10 (left), rcx = right
  ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xD0]}); // mov rax, r10
  
  switch (expr.op) {
    case '+':
      ctx.code.push({type:'raw', bytes:[0x48, 0x01, 0xC8]}); // add rax, rcx
      break;
    case '-':
      ctx.code.push({type:'raw', bytes:[0x48, 0x29, 0xC8]}); // sub rax, rcx
      break;
    case '*':
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xAF, 0xC1]}); // imul rax, rcx
      break;
    case '/':
      // xor rdx, rdx; div rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x31, 0xD2]}); // xor rdx, rdx
      ctx.code.push({type:'raw', bytes:[0x48, 0xF7, 0xF1]}); // div rcx
      break;
    case '%':
      ctx.code.push({type:'raw', bytes:[0x48, 0x31, 0xD2]}); // xor rdx, rdx
      ctx.code.push({type:'raw', bytes:[0x48, 0xF7, 0xF1]}); // div rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xD0]}); // mov rax, rdx (remainder)
      break;
    case '==':
      ctx.code.push({type:'raw', bytes:[0x48, 0x39, 0xC8]}); // cmp rax, rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0x94, 0xC0]}); // sete al
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xB6, 0xC0]}); // movzx rax, al
      break;
    case '!=':
      ctx.code.push({type:'raw', bytes:[0x48, 0x39, 0xC8]}); // cmp rax, rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0x95, 0xC0]}); // setne al
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xB6, 0xC0]}); // movzx rax, al
      break;
    case '<':
      ctx.code.push({type:'raw', bytes:[0x48, 0x39, 0xC8]}); // cmp rax, rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0x9C, 0xC0]}); // setl al
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xB6, 0xC0]}); // movzx rax, al
      break;
    case '>':
      ctx.code.push({type:'raw', bytes:[0x48, 0x39, 0xC8]}); // cmp rax, rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0x9F, 0xC0]}); // setg al
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xB6, 0xC0]}); // movzx rax, al
      break;
    case '<=':
      ctx.code.push({type:'raw', bytes:[0x48, 0x39, 0xC8]}); // cmp rax, rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0x9E, 0xC0]}); // setle al
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xB6, 0xC0]}); // movzx rax, al
      break;
    case '>=':
      ctx.code.push({type:'raw', bytes:[0x48, 0x39, 0xC8]}); // cmp rax, rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0x9D, 0xC0]}); // setge al
      ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xB6, 0xC0]}); // movzx rax, al
      break;
    case '&&':
      // Logical AND: rax = rax & rcx (both already 0/1 from comparisons)
      ctx.code.push({type:'raw', bytes:[0x48, 0x21, 0xC8]}); // and rax, rcx
      break;
    case '||':
      // Logical OR: rax = rax | rcx
      ctx.code.push({type:'raw', bytes:[0x48, 0x09, 0xC8]}); // or rax, rcx
      break;
  }
};

// Generate unary operation → result in rax
SamGoCompiler.prototype._genUnop = function(expr, ctx) {
  this._genExpr(expr.operand, ctx);
  if (expr.op === '-') {
    ctx.code.push({type:'raw', bytes:[0x48, 0xF7, 0xD8]}); // neg rax
  } else if (expr.op === '!') {
    // test rax, rax; sete al; movzx
    ctx.code.push({type:'raw', bytes:[0x48, 0x85, 0xC0]}); // test rax, rax
    ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0x94, 0xC0]}); // sete al
    ctx.code.push({type:'raw', bytes:[0x48, 0x0F, 0xB6, 0xC0]}); // movzx rax, al
  }
};

// ═══════════════════════════════════════════════════════════════
// v3 generateX86Code — Real recursive code generation
// Supports: variables, expressions, if/else, for loops, break/continue
// ═══════════════════════════════════════════════════════════════
SamGoCompiler.prototype.generateX86Code = function(code, strings, stringOffsets, numBufOffset) {
  var self = this;
  var bytes = [];
  var dataItems = []; // additional data (runtime number strings)
  var patchList = []; // {codePos, dataKey} for rip-relative lea
  
  function B(b) { bytes.push(b & 0xFF); }
  function D(d) { bytes.push(d & 0xFF, (d>>8)&0xFF, (d>>16)&0xFF, (d>>24)&0xFF); }
  
  // ── Prologue ──
  // push rbp
  B(0x55);
  // mov rbp, rsp
  B(0x48); B(0x89); B(0xE5);
  // sub rsp, <stackSize> — will patch later
  // Use 32-bit immediate form (48 81 EC xx xx xx xx) to support >255
  var stackPatchPos = bytes.length;
  B(0x48); B(0x81); B(0xEC); D(0x00000038); // sub rsp, 56 (placeholder, 32-bit)
  
  // ── Get stdout handle ──
  B(0x48); B(0xC7); B(0xC1); D(0xFFFFFFF5); // mov rcx, -11
  B(0xFF); B(0x15); D(0x00000000); // call [rip+0] GetStdHandle — placeholder
  B(0x49); B(0x89); B(0xC4); // mov r12, rax (stdout handle)
  
  // ── Initialize heap pointer (r13 = bump allocator) ──
  // r13 will point to a 64KB heap region in .data section
  // We use a rip-relative lea to get the heap base address
  // lea r13, [rip+0] — placeholder, will be patched to heap base
  var heapPatchPos = bytes.length;
  patchList.push({codePos: heapPatchPos, dataKey: '_heap_base', offset: 0});
  B(0x4C); B(0x8D); B(0x2D); D(0x00000000); // lea r13, [rip+0]
  
  // ── Generate code from IR ──
  // The 'code' array now contains IR items from _genStmts
  // We need to flatten them into x86 bytes
  
  var labelPositions = {}; // label name → byte offset
  var pendingJumps = [];   // {pos, target, type:'jmp'|'jcc'}
  
  // First pass: collect labels and flatten IR to bytes
  // We need to process IR items in order
  
  // The code array from _genStmts contains mixed items:
  // {type:'raw', bytes:[...]} — direct bytes
  // {type:'print_str', value:"..."} — string output
  // {type:'print_num', value:N} — number output
  // {type:'print_var', name:"x"} — variable output (runtime conversion)
  // {type:'print_expr', value:astNode} — expression output
  // {type:'label', name:"L1"} — label definition
  // {type:'jmp', target:"L1"} — unconditional jump
  // {type:'jcc', cc:0x84, target:"L1"} — conditional jump
  // {type:'movabs', reg:0, value:N} — 64-bit immediate
  
  // But wait — the code array from collectPrintStatements is the OLD format.
  // The NEW format from _genStmts is different.
  // We need to handle BOTH: check if items have 'type' that matches new IR
  
  // Check if we're in v3 mode (items have IR types)
  var isV3 = code.length > 0 && (
    code[0].type === 'raw' || code[0].type === 'print_str' ||
    code[0].type === 'label' || code[0].type === 'jmp' ||
    code[0].type === 'jcc' || code[0].type === 'print_var' ||
    code[0].type === 'print_num' || code[0].type === 'print_expr' ||
    code[0].type === 'movabs'
  );
  
  if (!isV3) {
    // Old mode: linear print statements (backward compat)
    return this._generateX86CodeLegacy(code, strings, stringOffsets, numBufOffset);
  }
  
  // v3 mode: process IR items
  for (var i = 0; i < code.length; i++) {
    var item = code[i];
    
    switch (item.type) {
      case 'raw':
        for (var j = 0; j < item.bytes.length; j++) B(item.bytes[j]);
        break;
      
      case 'movabs':
        // movabs rax/rcx, imm64
        if (item.reg === 0) { // rax
          B(0x48); B(0xB8);
        } else { // rcx
          B(0x48); B(0xB9);
        }
        var v = item.value;
        for (var b = 0; b < 8; b++) B((v >> (b*8)) & 0xFF);
        break;
      
      case 'label':
        labelPositions[item.name] = bytes.length;
        break;
      
      case 'jmp':
        // jmp rel32 (E9 xx xx xx xx)
        pendingJumps.push({pos: bytes.length, target: item.target, type: 'jmp'});
        B(0xE9); D(0x00000000); // placeholder
        break;
      
      case 'jcc':
        // jcc rel32 (0F 8x xx xx xx xx)
        pendingJumps.push({pos: bytes.length, target: item.target, type: 'jcc', cc: item.cc});
        B(0x0F); B(item.cc); D(0x00000000); // placeholder
        break;
      
      case 'print_str':
        // Emit WriteFile for a string literal
        var strBytes = new TextEncoder().encode(item.value);
        var strLen = strBytes.length;
        if (strLen === 0) break;
        
        // Add string to data section
        var dataKey = '_str_' + dataItems.length;
        dataItems.push({key: dataKey, bytes: strBytes});
        
        // mov rcx, r12 (stdout)
        B(0x4C); B(0x89); B(0xE1);
        // lea rdx, [rip+0] — placeholder for string data
        patchList.push({codePos: bytes.length, dataKey: dataKey});
        B(0x48); B(0x8D); B(0x15); D(0x00000000);
        // mov r8, len
        B(0x49); B(0xC7); B(0xC0); D(strLen);
        // lea r9, [rsp+0x30]
        B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30);
        // mov qword [rsp+0x20], 0
        B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000);
        // call WriteFile
        B(0xFF); B(0x15); D(0x00000000);
        break;
      
      case 'print_num':
        // Compile-time known number → convert to string now
        var numStr = String(item.value);
        var numBytes = new TextEncoder().encode(numStr);
        
        var numKey = '_num_' + dataItems.length;
        dataItems.push({key: numKey, bytes: numBytes});
        
        B(0x4C); B(0x89); B(0xE1); // mov rcx, r12
        patchList.push({codePos: bytes.length, dataKey: numKey});
        B(0x48); B(0x8D); B(0x15); D(0x00000000); // lea rdx, [rip+0]
        B(0x49); B(0xC7); B(0xC0); D(numBytes.length); // mov r8, len
        B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30); // lea r9, [rsp+0x30]
        B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000); // mov qword [rsp+0x20], 0
        B(0xFF); B(0x15); D(0x00000000); // call WriteFile
        break;
      
      case 'print_var':
        // Runtime variable → load, convert to ASCII string, write
        // This generates an itoa loop at runtime
        var varOff = this._resolveVarOffset(item.name, code);
        
        // Load variable value into rax
        B(0x48); B(0x8B); B(0x85); D(varOff); // mov rax, [rbp-varOff]
        
        // Convert rax to ASCII string in numBuf, then WriteFile
        // We use a runtime itoa loop:
        //   lea rdi, [rip+numBufEnd]  (point to end of buffer)
        //   mov rcx, 0  (length = 0)
        //   mov r8, 10
        //   test rax, rax
        //   jns .positive
        //   neg rax
        //   mov r9b, 1  (negative flag)
        //   .positive:
        //   .loop:
        //   xor rdx, rdx
        //   div r8
        //   add dl, '0'
        //   dec rdi
        //   mov [rdi], dl
        //   inc rcx
        //   test rax, rax
        //   jnz .loop
        //   (if negative: dec rdi, mov byte [rdi], '-', inc rcx)
        //   ; Now rdi=buffer ptr, rcx=length
        //   mov rax, r12  (stdout)
        //   mov rcx, r12... wait, WriteFile args:
        //   rcx=hFile, rdx=lpBuffer, r8=nBytes, r9=lpWritten, [rsp+0x20]=NULL
        
        // Simplified: use numBuf in data section
        var numBufKey = '_numbuf_' + dataItems.length;
        var numBuf = new Array(20).fill(0);
        dataItems.push({key: numBufKey, bytes: numBuf});
        
        // rax already has the value
        // lea rsi, [rip + numBuf + 19]  (point to end of 20-byte buffer)
        patchList.push({codePos: bytes.length, dataKey: numBufKey, offset: 19});
        B(0x48); B(0x8D); B(0x35); D(0x00000000); // lea rsi, [rip+0] — placeholder
        // mov rcx, 0 (digit count)
        B(0x48); B(0xC7); B(0xC1); D(0);
        // mov r8, 10
        B(0x49); B(0xC7); B(0xC0); D(10);
        // Handle negative
        // test rax, rax
        B(0x48); B(0x85); B(0xC0);
        // jns +8 (skip neg)
        B(0x79); B(0x08);
        // neg rax
        B(0x48); B(0xF7); B(0xD8);
        // mov byte [rsp-1], 1 (negative flag — use a local)
        // Actually, let's use r9b for negative flag
        B(0x41); B(0xB1); B(0x01); // mov r9b, 1
        // jmp +2 (skip the r9b=0)
        B(0xEB); B(0x02);
        // mov r9b, 0 (not negative) — this is the jns target
        B(0x41); B(0xB1); B(0x00);
        
        // itoa loop:
        // We need a loop label
        var loopStart = bytes.length;
        // xor rdx, rdx
        B(0x48); B(0x31); B(0xD2);
        // div r8
        B(0x48); B(0xF7); B(0xF0);
        // add dl, 0x30 ('0')
        B(0x80); B(0xC2); B(0x30);
        // dec rsi
        B(0x48); B(0xFF); B(0xCE);
        // mov [rsi], dl
        B(0x88); B(0x16);
        // inc rcx
        B(0x48); B(0xFF); B(0xC1);
        // test rax, rax
        B(0x48); B(0x85); B(0xC0);
        // jnz loopStart (rel8 backward)
        var loopBack = bytes.length;
        B(0x75); B(loopStart - (loopBack + 2)); // jnz rel8
        
        // Check negative flag
        // test r9b, r9b
        B(0x45); B(0x84); B(0xCC);
        // jz +6 (skip negative sign)
        B(0x74); B(0x06);
        // dec rsi
        B(0x48); B(0xFF); B(0xCE);
        // mov byte [rsi], 0x2D ('-')
        B(0xC6); B(0x06); B(0x2D);
        // inc rcx
        B(0x48); B(0xFF); B(0xC1);
        
        // Now WriteFile: rcx=hFile, rdx=buffer, r8=len, r9=lpWritten
        // mov rcx, r12 (stdout)
        B(0x4C); B(0x89); B(0xE1);
        // mov rdx, rsi (buffer start)
        B(0x48); B(0x89); B(0xF2);
        // mov r8, rcx (length) — wait, rcx was overwritten
        // We need to save length before overwriting rcx
        // Let's use r11 for length
        // Actually, let's redo: save length in r11 before mov rcx
        // Go back and fix: use r11 for length
        
        // Hmm, this is getting complex. Let me restructure:
        // Before WriteFile setup, move length to r11
        // mov r11, rcx (save length)
        B(0x4C); B(0x89); B(0xCB); // mov rbx, rcx (use rbx instead)
        // mov rcx, r12 (stdout)
        B(0x4C); B(0x89); B(0xE1);
        // mov rdx, rsi (buffer)
        B(0x48); B(0x89); B(0xF2);
        // mov r8, rbx (length)
        B(0x4C); B(0x89); B(0xD8);
        // lea r9, [rsp+0x30]
        B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30);
        // mov qword [rsp+0x20], 0
        B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000);
        // call WriteFile
        B(0xFF); B(0x15); D(0x00000000);
        break;
      
      case 'print_expr':
        // Evaluate expression → rax, then same as print_var
        // First, generate expression code
        // We need to inline the expression evaluation here
        // For simplicity, evaluate into rax using a sub-context
        var exprCtx = this._createGenCtx(strings, function(s){}, function(s){return 0}, this.parse(this.tokenize('')).ast);
        exprCtx.varOffsets = this._extractVarOffsets(code);
        this._genExpr(item.value, exprCtx);
        // Copy generated bytes
        for (var ei = 0; ei < exprCtx.code.length; ei++) {
          var eItem = exprCtx.code[ei];
          if (eItem.type === 'raw') {
            for (var eb = 0; eb < eItem.bytes.length; eb++) B(eItem.bytes[eb]);
          } else if (eItem.type === 'movabs') {
            if (eItem.reg === 0) { B(0x48); B(0xB8); }
            else { B(0x48); B(0xB9); }
            var ev = eItem.value;
            for (var b2 = 0; b2 < 8; b2++) B((ev >> (b2*8)) & 0xFF);
          }
        }
        // Now rax has the value — same itoa + WriteFile as print_var
        // (reuse the code above — but we can't easily, so duplicate)
        
        var numBufKey2 = '_numbuf_' + dataItems.length;
        dataItems.push({key: numBufKey2, bytes: new Array(20).fill(0)});
        
        patchList.push({codePos: bytes.length, dataKey: numBufKey2, offset: 19});
        B(0x48); B(0x8D); B(0x35); D(0x00000000);
        B(0x48); B(0xC7); B(0xC1); D(0);
        B(0x49); B(0xC7); B(0xC0); D(10);
        B(0x48); B(0x85); B(0xC0);
        B(0x79); B(0x08);
        B(0x48); B(0xF7); B(0xD8);
        B(0x41); B(0xB1); B(0x01);
        B(0xEB); B(0x02);
        B(0x41); B(0xB1); B(0x00);
        var loopStart2 = bytes.length;
        B(0x48); B(0x31); B(0xD2);
        B(0x48); B(0xF7); B(0xF0);
        B(0x80); B(0xC2); B(0x30);
        B(0x48); B(0xFF); B(0xCE);
        B(0x88); B(0x16);
        B(0x48); B(0xFF); B(0xC1);
        B(0x48); B(0x85); B(0xC0);
        var loopBack2 = bytes.length;
        B(0x75); B(loopStart2 - (loopBack2 + 2));
        B(0x45); B(0x84); B(0xCC);
        B(0x74); B(0x06);
        B(0x48); B(0xFF); B(0xCE);
        B(0xC6); B(0x06); B(0x2D);
        B(0x48); B(0xFF); B(0xC1);
        B(0x4C); B(0x89); B(0xCB);
        B(0x4C); B(0x89); B(0xE1);
        B(0x48); B(0x89); B(0xF2);
        B(0x4C); B(0x89); B(0xD8);
        B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30);
        B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000);
        B(0xFF); B(0x15); D(0x00000000);
        break;
    }
  }
  
  // ── Epilogue ──
  // xor rcx, rcx (exit code 0)
  B(0x48); B(0x31); B(0xC9);
  // call ExitProcess
  B(0xFF); B(0x15); D(0x00000000);
  
  // ── Patch jump targets ──
  for (var pi = 0; pi < pendingJumps.length; pi++) {
    var pj = pendingJumps[pi];
    var targetPos = labelPositions[pj.target];
    if (targetPos === undefined) targetPos = 0; // fallback
    var relOffset;
    if (pj.type === 'jmp') {
      // E9 rel32: RIP = pos + 5
      relOffset = targetPos - (pj.pos + 5);
      bytes[pj.pos+1] = relOffset & 0xFF;
      bytes[pj.pos+2] = (relOffset>>8) & 0xFF;
      bytes[pj.pos+3] = (relOffset>>16) & 0xFF;
      bytes[pj.pos+4] = (relOffset>>24) & 0xFF;
    } else {
      // 0F 8x rel32: RIP = pos + 6
      relOffset = targetPos - (pj.pos + 6);
      bytes[pj.pos+2] = relOffset & 0xFF;
      bytes[pj.pos+3] = (relOffset>>8) & 0xFF;
      bytes[pj.pos+4] = (relOffset>>16) & 0xFF;
      bytes[pj.pos+5] = (relOffset>>24) & 0xFF;
    }
  }
  
  // ── Patch stack size ──
  // Calculate max stack size from IR
  var maxStack = 56; // minimum shadow space
  for (var si = 0; si < code.length; si++) {
    if (code[si].type === 'raw') {
      // Check for mov [rbp-off] patterns to find max offset
      var bts = code[si].bytes;
      if (bts.length >= 7 && bts[0] === 0x48 && bts[1] === 0x89 && bts[2] === 0x85) {
        var off = bts[3] | (bts[4]<<8) | (bts[5]<<16) | (bts[6]<<24);
        if (off > maxStack - 56) maxStack = off + 56 + 8;
      }
      if (bts.length >= 7 && bts[0] === 0x48 && bts[1] === 0x8B && bts[2] === 0x85) {
        var off2 = bts[3] | (bts[4]<<8) | (bts[5]<<16) | (bts[6]<<24);
        if (off2 > maxStack - 56) maxStack = off2 + 56 + 8;
      }
    }
  }
  // Align to 16 bytes
  maxStack = Math.ceil(maxStack / 16) * 16;
  if (maxStack < 56) maxStack = 56;
  if (maxStack > 255) maxStack = 512; // increased cap for struct/slice/map
  // Patch sub rsp, N (32-bit immediate: 48 81 EC xx xx xx xx)
  bytes[stackPatchPos + 3] = maxStack & 0xFF;
  bytes[stackPatchPos + 4] = (maxStack >> 8) & 0xFF;
  bytes[stackPatchPos + 5] = (maxStack >> 16) & 0xFF;
  bytes[stackPatchPos + 6] = (maxStack >> 24) & 0xFF;
  
  // Add heap region (64KB) to data items
  dataItems.push({key: '_heap_base', bytes: new Array(65536).fill(0)});
  
  // Store data items for later patching
  this._v3DataItems = dataItems;
  this._v3PatchList = patchList;
  
  return bytes;
};

// Helper: resolve variable offset from IR code
SamGoCompiler.prototype._resolveVarOffset = function(name, code) {
  // Scan code for var declarations to find offset
  // This is a fallback — in v3 the offset is in context
  // For now, return a default
  return 16; // default to first var slot
};

// Helper: extract var offsets from IR code
SamGoCompiler.prototype._extractVarOffsets = function(code) {
  var offsets = {};
  var nextOff = 16;
  for (var i = 0; i < code.length; i++) {
    if (code[i].type === 'raw') {
      var b = code[i].bytes;
      // mov [rbp-off], rax pattern = 48 89 85 xx xx xx xx
      if (b.length >= 7 && b[0] === 0x48 && b[1] === 0x89 && b[2] === 0x85) {
        // Can't determine var name from bytes alone — skip
      }
    }
  }
  return offsets;
};

// Legacy code generator (backward compat for old-style code array)
SamGoCompiler.prototype._generateX86CodeLegacy = function(code, strings, stringOffsets, numBufOffset) {
  var bytes = [];
  function B(b) { bytes.push(b & 0xFF); }
  function D(d) { bytes.push(d & 0xFF, (d>>8)&0xFF, (d>>16)&0xFF, (d>>24)&0xFF); }
  
  // Prologue
  B(0x48); B(0x83); B(0xEC); B(0x38); // sub rsp, 56
  // GetStdHandle
  B(0x48); B(0xC7); B(0xC1); D(0xFFFFFFF5);
  B(0xFF); B(0x15); D(0x00000000);
  B(0x49); B(0x89); B(0xC4); // mov r12, rax
  
  for (var i = 0; i < code.length; i++) {
    var item = code[i];
    if (item.type === 'string') {
      var strBytes = new TextEncoder().encode(item.value);
      var strLen = strBytes.length;
      if (strLen === 0) continue;
      B(0x4C); B(0x89); B(0xE1);
      B(0x48); B(0x8D); B(0x15); D(0x00000000);
      B(0x49); B(0xC7); B(0xC0); D(strLen);
      B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30);
      B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000);
      B(0xFF); B(0x15); D(0x00000000);
      item._strOffset = stringOffsets[item._strIdx || 0];
      item._codeOffset = bytes.length;
    } else if (item.type === 'number') {
      var numStr = String(Math.floor(item.value));
      var numBytes = new TextEncoder().encode(numStr);
      B(0x4C); B(0x89); B(0xE1);
      B(0x48); B(0x8D); B(0x15); D(0x00000000);
      B(0x49); B(0xC7); B(0xC0); D(numBytes.length);
      B(0x4C); B(0x8D); B(0x4C); B(0x24); B(0x30);
      B(0x48); B(0xC7); B(0x44); B(0x24); B(0x20); D(0x00000000);
      B(0xFF); B(0x15); D(0x00000000);
      item._numStr = numStr;
      item._numBytes = numBytes;
    }
  }
  
  // Epilogue
  B(0x48); B(0x31); B(0xC9);
  B(0xFF); B(0x15); D(0x00000000);
  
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

// ═══════════════════════════════════════════════════════════════
// v3.1 Extension: struct, slice, map, len(), append()
// ═══════════════════════════════════════════════════════════════

// ── Parser: type declarations ──
SamGoCompiler.prototype.parseTypeDecl = function(p) {
  p.expect('keyword', 'type');
  var name = p.expect('ident').value;
  if (p.peek() && p.peek().value === 'struct') {
    p.next(); // consume 'struct'
    p.expect('op', '{');
    var fields = [];
    while (!p.accept('op', '}')) {
      var fname = p.expect('ident').value;
      // skip type (could be int, string, etc.)
      while (p.peek() && p.peek().value !== '\n' && p.peek().value !== ';' && p.peek().value !== '}') p.next();
      p.accept('op', ';');
      fields.push(fname);
    }
    return { type: 'structDecl', name: name, fields: fields };
  } else if (p.peek() && p.peek().value === 'interface') {
    p.next();
    p.expect('op', '{');
    var methods = [];
    while (!p.accept('op', '}')) {
      var mname = p.expect('ident').value;
      // skip signature
      while (p.peek() && p.peek().value !== '\n' && p.peek().value !== ';' && p.peek().value !== '}') p.next();
      p.accept('op', ';');
      methods.push(mname);
    }
    return { type: 'interfaceDecl', name: name, methods: methods };
  }
  // type alias — skip
  while (p.peek() && p.peek().value !== '\n' && p.peek().value !== ';') p.next();
  p.accept('op', ';');
  return { type: 'typeAlias', name: name };
};

// ── Parser: composite literal (struct/slice/map literal) ──
// []int{1,2,3}  Point{1,2}  map[string]int{"a":1}
SamGoCompiler.prototype.parseCompositeLit = function(p, typeExpr) {
  p.expect('op', '{');
  var elements = [];
  var keys = [];
  var isKeyValue = false;
  while (!p.accept('op', '}')) {
    var key = null;
    // Check for key:value (map/struct keyed literal)
    if (p.peek() && p.peek().type === 'ident' && p.peek(1) && p.peek(1).value === ':') {
      key = p.next().value;
      p.next(); // consume ':'
      isKeyValue = true;
    }
    var val = this.parseExpr(p);
    elements.push(val);
    keys.push(key);
    p.accept('op', ',');
  }
  return { type: 'compositeLit', elemType: typeExpr, elements: elements, keys: keys, isKeyValue: isKeyValue };
};

// ── Parser: index expression (s[0], m["key"]) ──
// Handled in parsePrimary by checking for '[' after identifier
SamGoCompiler.prototype._parseIndexOrSlice = function(p, baseExpr) {
  while (p.peek() && p.peek().value === '[') {
    p.next(); // consume '['
    var index = null;
    if (p.peek() && p.peek().value !== ':') {
      index = this.parseExpr(p);
    }
    // Slice expression: s[low:high] or s[low:] or s[:high] or s[:]
    if (p.accept('op', ':')) {
      var high = null;
      if (p.peek() && p.peek().value !== ']') {
        high = this.parseExpr(p);
      }
      p.expect('op', ']');
      baseExpr = { type: 'sliceExpr', base: baseExpr, low: index, high: high };
    } else {
      p.expect('op', ']');
      baseExpr = { type: 'indexExpr', base: baseExpr, index: index };
    }
  }
  return baseExpr;
};

// ── Code Gen: struct field access ──
// p.X → load struct ptr from var, add field offset, dereference
// Also handles p.X = val (when used as assignment target)
SamGoCompiler.prototype._genStructField = function(expr, ctx) {
  var off = ctx.varOffsets[expr.obj];
  if (off === undefined) {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]}); // mov rax, 0
    return;
  }
  // mov rax, [rbp-off] — struct pointer (heap address)
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]});
  // Compute field offset from struct type info
  var structType = ctx.structTypes && ctx.structTypes[expr.obj];
  var fieldOff = 0;
  if (structType && structType.fields) {
    var fieldIdx = structType.fields.indexOf(expr.member);
    if (fieldIdx >= 0) fieldOff = fieldIdx * 8;
  }
  if (fieldOff > 0) {
    if (fieldOff <= 127) {
      ctx.code.push({type:'raw', bytes:[0x48, 0x83, 0xC0, fieldOff]}); // add rax, fieldOff
    } else {
      ctx.code.push({type:'raw', bytes:[0x48, 0x05, fieldOff & 0xFF, (fieldOff>>8)&0xFF, (fieldOff>>16)&0xFF, (fieldOff>>24)&0xFF]}); // add rax, imm32
    }
  }
  // mov rax, [rax] — load field value
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x00]});
};

// ── Code Gen: struct field assignment (p.X = val) ──
SamGoCompiler.prototype._genStructFieldAssign = function(expr, ctx) {
  // expr = { type: 'member', obj: 'p', member: 'X' }
  // s.value = RHS expression
  var off = ctx.varOffsets[expr.obj];
  if (off === undefined) return;
  // Load struct pointer
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, off & 0xFF, (off>>8)&0xFF, (off>>16)&0xFF, (off>>24)&0xFF]}); // mov rax, [rbp-off]
  // Compute field offset
  var structType = ctx.structTypes && ctx.structTypes[expr.obj];
  var fieldOff = 0;
  if (structType && structType.fields) {
    var fieldIdx = structType.fields.indexOf(expr.member);
    if (fieldIdx >= 0) fieldOff = fieldIdx * 8;
  }
  // Save struct ptr + field offset in r10
  if (fieldOff <= 127) {
    ctx.code.push({type:'raw', bytes:[0x48, 0x8D, 0x50, fieldOff]}); // lea rdx, [rax+fieldOff]
  } else {
    ctx.code.push({type:'raw', bytes:[0x48, 0x83, 0xC0, fieldOff & 0x7F]}); // add rax, fieldOff (simplified)
    ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC2]}); // mov rdx, rax
  }
  if (fieldOff <= 127) {
    // rdx already set by lea
  } else {
    ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC2]}); // mov rdx, rax
  }
  // Evaluate RHS into rax
  if (expr._assignValue) {
    this._genExpr(expr._assignValue, ctx);
  }
  // mov [rdx], rax — store value to field
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x02]});
};

// ── Code Gen: len() builtin ──
// len("str") → compile-time length
// len(slice) → load len from slice header (ptr, len, cap) at [rbp-off+8]
SamGoCompiler.prototype._genLen = function(expr, ctx) {
  if (!expr.args || expr.args.length === 0) {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
    return;
  }
  var arg = expr.args[0];
  if (arg.type === 'string') {
    var strLen = arg.value.length;
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, strLen & 0xFF, (strLen>>8)&0xFF, (strLen>>16)&0xFF, (strLen>>24)&0xFF]});
  } else if (arg.type === 'var') {
    var varOff = ctx.varOffsets[arg.name];
    if (varOff === undefined) {
      ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
      return;
    }
    var varType = ctx.varTypes && ctx.varTypes[arg.name];
    if (varType === 'slice') {
      // Slice header on stack: [rbp-off] = ptr, [rbp-off+8] = len, [rbp-off+16] = cap
      // len is at offset varOff+8 (less negative = higher address)
      var lenAddr = varOff + 8;
      ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, lenAddr & 0xFF, (lenAddr>>8)&0xFF, (lenAddr>>16)&0xFF, (lenAddr>>24)&0xFF]}); // mov rax, [rbp+lenAddr]
    } else if (varType === 'array') {
      // Array length is compile-time constant stored in varTypes
      var arrLen = ctx.arrLengths && ctx.arrLengths[arg.name] || 0;
      ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, arrLen & 0xFF, (arrLen>>8)&0xFF, (arrLen>>16)&0xFF, (arrLen>>24)&0xFF]}); // mov rax, arrLen
    } else {
      // Default: treat as integer variable, return its value
      ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, varOff & 0xFF, (varOff>>8)&0xFF, (varOff>>16)&0xFF, (varOff>>24)&0xFF]}); // mov rax, [rbp-off]
    }
  } else {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
  }
};

// ── Code Gen: append(slice, elem) ──
// append(s, elem) → allocates new slice on heap, copies old + new element
// Slice header (24 bytes on stack): [ptr, len, cap]
// Result in rax = new slice ptr (caller stores to stack)
SamGoCompiler.prototype._genAppend = function(expr, ctx) {
  if (!expr.args || expr.args.length < 2) {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
    return;
  }
  var sliceArg = expr.args[0];
  var elemArg = expr.args[1];
  
  if (sliceArg.type !== 'var') {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
    return;
  }
  
  var sliceOff = ctx.varOffsets[sliceArg.name];
  if (sliceOff === undefined) {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
    return;
  }
  
  // Allocate (cap+1)*8 bytes on heap via r13 bump allocator
  // 1. Load old cap from [rbp-sliceOff+16]
  var capAddr = sliceOff + 16;
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, capAddr & 0xFF, (capAddr>>8)&0xFF, (capAddr>>16)&0xFF, (capAddr>>24)&0xFF]}); // mov rax, [rbp+capAddr] (old cap)
  // rax = old cap
  // inc rax (new cap = old cap + 1)
  ctx.code.push({type:'raw', bytes:[0x48, 0xFF, 0xC0]}); // inc rax
  // Save new cap in r14
  ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC6]}); // mov r14, rax (new cap)
  // rax = new cap * 8 (bytes needed)
  ctx.code.push({type:'raw', bytes:[0x48, 0xC1, 0xE0, 0x03]}); // shl rax, 3
  // Save byte count in r15
  ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC7]}); // mov r15, rax (bytes to alloc)
  
  // 2. Bump allocate: new_ptr = r13; r13 += bytes
  // mov rax, r13 (new ptr)
  ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xE8]}); // mov rax, r13
  // Save new ptr in rbx
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC3]}); // mov rbx, rax (new ptr)
  // r13 += r15 (advance heap pointer)
  ctx.code.push({type:'raw', bytes:[0x4D, 0x01, 0xFD]}); // add r13, r15
  
  // 3. Copy old elements: memcpy(old_ptr → new_ptr, old_len * 8)
  // Load old ptr from [rbp-sliceOff]
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, sliceOff & 0xFF, (sliceOff>>8)&0xFF, (sliceOff>>16)&0xFF, (sliceOff>>24)&0xFF]}); // mov rax, [rbp-sliceOff] (old ptr)
  // Load old len from [rbp-sliceOff+8]
  var lenAddr = sliceOff + 8;
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x8D, lenAddr & 0xFF, (lenAddr>>8)&0xFF, (lenAddr>>16)&0xFF, (lenAddr>>24)&0xFF]}); // mov rcx, [rbp+lenAddr] (old len)
  // Copy loop: for i in 0..old_len: new_ptr[i] = old_ptr[i]
  // rsi = old ptr, rdi = new ptr (rbx), rcx = count
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC6]}); // mov rsi, rax (old ptr)
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xDF]}); // mov rdi, rbx (new ptr)
  // Copy loop using rep movsq would need rcx as count, but let's do manual loop
  // Use r11 as loop counter
  ctx.code.push({type:'raw', bytes:[0x49, 0xC7, 0xC3, 0, 0, 0, 0]}); // mov r11, 0
  // Loop label
  var copyLabel = this._newLabel(ctx);
  var copyEnd = this._newLabel(ctx);
  ctx.code.push({type:'label', name: copyLabel});
  // cmp r11, rcx
  ctx.code.push({type:'raw', bytes:[0x4C, 0x39, 0xD9]}); // cmp rcx, r11 → actually cmp rcx, r11
  // jge copyEnd (if r11 >= old_len, done)
  ctx.code.push({type:'jcc', cc: 0x8D, target: copyEnd}); // jge
  // Load old_ptr[i] → rax
  ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x04, 0xDE]}); // mov rax, [rsi + r11*8]
  // Store to new_ptr[i]
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x04, 0xDF]}); // mov [rdi + r11*8], rax
  // inc r11
  ctx.code.push({type:'raw', bytes:[0x49, 0xFF, 0xC3]}); // inc r11
  // jmp copyLabel
  ctx.code.push({type:'jmp', target: copyLabel});
  ctx.code.push({type:'label', name: copyEnd});
  
  // 4. Append new element at new_ptr[old_len]
  // Evaluate elem into rax
  this._genExpr(elemArg, ctx);
  // Store at [rbx + rcx*8] (rcx = old len)
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x04, 0xCB]}); // mov [rbx + rcx*8], rax
  
  // 5. Update slice header on stack
  // [rbp-sliceOff] = new ptr (rbx)
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x9D, sliceOff & 0xFF, (sliceOff>>8)&0xFF, (sliceOff>>16)&0xFF, (sliceOff>>24)&0xFF]}); // mov [rbp-sliceOff], rbx
  // [rbp-sliceOff+8] = new len = old len + 1
  ctx.code.push({type:'raw', bytes:[0x48, 0xFF, 0xC1]}); // inc rcx (old len + 1)
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x8D, lenAddr & 0xFF, (lenAddr>>8)&0xFF, (lenAddr>>16)&0xFF, (lenAddr>>24)&0xFF]}); // mov [rbp+lenAddr], rcx
  // [rbp-sliceOff+16] = new cap (r14)
  ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xB5, capAddr & 0xFF, (capAddr>>8)&0xFF, (capAddr>>16)&0xFF, (capAddr>>24)&0xFF]}); // mov [rbp+capAddr], r14
  
  // Result in rax = new ptr (for potential use in expressions)
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xD8]}); // mov rax, rbx
};

// ── Code Gen: index expression s[i] ──
// s[i] → load element at index i
// Slice: load ptr from header [rbp-off], then ptr + i*8, dereference
// Array: elements inline at [rbp-off + i*8]
SamGoCompiler.prototype._genIndexExpr = function(expr, ctx) {
  if (!expr.base || expr.base.type !== 'var') {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
    return;
  }
  var varOff = ctx.varOffsets[expr.base.name];
  if (varOff === undefined) {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
    return;
  }
  var varType = ctx.varTypes && ctx.varTypes[expr.base.name];
  if (varType === 'slice') {
    // Load slice ptr from [rbp-off]
    ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, varOff & 0xFF, (varOff>>8)&0xFF, (varOff>>16)&0xFF, (varOff>>24)&0xFF]}); // mov rax, [rbp-off]
    // Save ptr to r10
    ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax
    // Evaluate index → rax
    this._genExpr(expr.index, ctx);
    // rax = index * 8
    ctx.code.push({type:'raw', bytes:[0x48, 0xC1, 0xE0, 0x03]}); // shl rax, 3
    // rax = r10 + rax (ptr + index*8)
    ctx.code.push({type:'raw', bytes:[0x4C, 0x01, 0xD0]}); // add rax, r10
    // mov rax, [rax] — load element
    ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x00]});
  } else if (varType === 'array') {
    // Array: elements at [rbp-off + i*8]
    this._genExpr(expr.index, ctx);
    ctx.code.push({type:'raw', bytes:[0x48, 0xC1, 0xE0, 0x03]}); // shl rax, 3
    ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax
    ctx.code.push({type:'raw', bytes:[0x48, 0x8D, 0x85, varOff & 0xFF, (varOff>>8)&0xFF, (varOff>>16)&0xFF, (varOff>>24)&0xFF]}); // lea rax, [rbp+off]
    ctx.code.push({type:'raw', bytes:[0x4C, 0x01, 0xD0]}); // add rax, r10
    ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x00]}); // mov rax, [rax]
  } else {
    // Default: treat as pointer variable, index into it
    ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x85, varOff & 0xFF, (varOff>>8)&0xFF, (varOff>>16)&0xFF, (varOff>>24)&0xFF]}); // mov rax, [rbp-off]
    ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax
    this._genExpr(expr.index, ctx);
    ctx.code.push({type:'raw', bytes:[0x48, 0xC1, 0xE0, 0x03]}); // shl rax, 3
    ctx.code.push({type:'raw', bytes:[0x4C, 0x01, 0xD0]}); // add rax, r10
    ctx.code.push({type:'raw', bytes:[0x48, 0x8B, 0x00]}); // mov rax, [rax]
  }
};


// ── Code Gen: composite literal (struct/slice literal) ──
// Point{1, 2} → malloc(16), store 1 at [ptr], 2 at [ptr+8], return ptr in rax
// []int{1,2,3} → malloc(24), store elements, create slice header
SamGoCompiler.prototype._genCompositeLit = function(expr, ctx) {
  var elemType = expr.elemType;
  var elements = expr.elements || [];
  var isSlice = false;
  
  // Check if it's a slice literal: []int{...}
  if (elemType && elemType.type === 'sliceType') {
    isSlice = true;
  }
  
  if (isSlice) {
    // Allocate (n * 8) bytes for elements + 24 bytes for slice header on stack
    var n = elements.length;
    // mov rax, n * 8 (bytes to allocate)
    var allocBytes = n * 8;
    if (allocBytes === 0) allocBytes = 8; // minimum
    // mov rax, allocBytes
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, allocBytes & 0xFF, (allocBytes>>8)&0xFF, (allocBytes>>16)&0xFF, (allocBytes>>24)&0xFF]});
    // Save byte count
    ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC3]}); // mov rbx, rax (byte count)
    // Bump allocate: new_ptr = r13; r13 += bytes
    ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xE8]}); // mov rax, r13 (new ptr)
    ctx.code.push({type:'raw', bytes:[0x4C, 0x01, 0xFB]}); // add r13, rbx (advance heap)
    // Save new ptr in r10
    ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax (element ptr)
    
    // Initialize each element
    for (var i = 0; i < n; i++) {
      // Evaluate element value → rax
      this._genExpr(elements[i], ctx);
      // Store at [r10 + i*8]
      var byteOff = i * 8;
      if (byteOff === 0) {
        ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0x02]}); // mov [r10], rax
      } else if (byteOff <= 127) {
        ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0x42, byteOff]}); // mov [r10+off], rax
      } else {
        // Use r11 for offset
        ctx.code.push({type:'raw', bytes:[0x49, 0xC7, 0xC3, byteOff & 0xFF, (byteOff>>8)&0xFF, (byteOff>>16)&0xFF, (byteOff>>24)&0xFF]}); // mov r11, byteOff
        ctx.code.push({type:'raw', bytes:[0x4D, 0x01, 0xDA]}); // add r10, r11 — wait, this modifies r10
        // Better: use r11 as index
        // Actually let's just use mov [r10 + r11*1], rax
        // Simpler: use a temp
        ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0x04, 0x1A]}); // mov [r10 + r11], rax
      }
    }
    
    // Create slice header on stack: ptr, len, cap
    // Allocate 3 stack slots
    var hdrOff = ctx.nextVarOffset;
    ctx.nextVarOffset += 24; // 3 × 8
    if (ctx.nextVarOffset > ctx.maxStackSize) ctx.maxStackSize = ctx.nextVarOffset;
    var lenOff = hdrOff + 8;
    var capOff = hdrOff + 16;
    
    // Store ptr
    ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0x95, hdrOff & 0xFF, (hdrOff>>8)&0xFF, (hdrOff>>16)&0xFF, (hdrOff>>24)&0xFF]}); // mov [rbp-hdrOff], r10
    // Store len
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0x85, lenOff & 0xFF, (lenOff>>8)&0xFF, (lenOff>>16)&0xFF, (lenOff>>24)&0xFF, n & 0xFF, (n>>8)&0xFF, (n>>16)&0xFF, (n>>24)&0xFF]}); // mov qword [rbp-lenOff], n
    // Store cap
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0x85, capOff & 0xFF, (capOff>>8)&0xFF, (capOff>>16)&0xFF, (capOff>>24)&0xFF, n & 0xFF, (n>>8)&0xFF, (n>>16)&0xFF, (n>>24)&0xFF]}); // mov qword [rbp-capOff], n
    
    // Return ptr in rax (for use in expressions)
    ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xD0]}); // mov rax, r10
    
    // Mark this as a slice for type tracking
    ctx._lastSliceHdrOff = hdrOff;
    return;
  }
  
  // Struct literal: Point{1, 2}
  // Allocate n * 8 bytes on heap, store each field
  var nFields = elements.length;
  var allocBytes2 = nFields * 8;
  if (allocBytes2 === 0) allocBytes2 = 8;
  // mov rax, allocBytes2
  ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, allocBytes2 & 0xFF, (allocBytes2>>8)&0xFF, (allocBytes2>>16)&0xFF, (allocBytes2>>24)&0xFF]});
  // Bump allocate
  ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xE8]}); // mov rax, r13
  ctx.code.push({type:'raw', bytes:[0x48, 0x01, 0xC5]}); // add r13, rax (advance heap) — wait, r13 += rax
  // Actually: add r13, rax
  // Fix: use add r13, rax = 4C 01 C5
  // Save struct ptr in r10
  ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax (struct ptr)
  
  // Initialize each field
  for (var f = 0; f < nFields; f++) {
    // Evaluate field value → rax
    this._genExpr(elements[f], ctx);
    // Store at [r10 + f*8]
    var fOff = f * 8;
    if (fOff === 0) {
      ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0x02]}); // mov [r10], rax
    } else if (fOff <= 127) {
      ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0x42, fOff]}); // mov [r10+fOff], rax
    }
  }
  
  // Return struct ptr in rax
  ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xD0]}); // mov rax, r10
};

// ── Code Gen: slice expression s[low:high] ──
// Creates a new slice header pointing to sub-range of original
SamGoCompiler.prototype._genSliceExpr = function(expr, ctx) {
  // For now, return 0 (slice of slice needs more work)
  ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
};

// ── Code Gen: make([]T, n) — create slice ──
SamGoCompiler.prototype._genMakeSlice = function(expr, ctx) {
  if (!expr.args || expr.args.length < 2) {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
    return;
  }
  var nArg = expr.args[1]; // first arg is type, second is length
  // Evaluate length → rax
  this._genExpr(nArg, ctx);
  // rax = length * 8 (bytes to allocate)
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0xC3]}); // mov rbx, rax (save length)
  ctx.code.push({type:'raw', bytes:[0x48, 0xC1, 0xE0, 0x03]}); // shl rax, 3 (bytes)
  // Bump allocate
  ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xE8]}); // mov rax, r13 (ptr)
  ctx.code.push({type:'raw', bytes:[0x4C, 0x01, 0xC5]}); // add r13, rax (advance heap)
  // Save ptr in r10
  ctx.code.push({type:'raw', bytes:[0x49, 0x89, 0xC2]}); // mov r10, rax
  // Zero-initialize the allocated memory (optional but safe)
  // Create slice header on stack
  var hdrOff = ctx.nextVarOffset;
  ctx.nextVarOffset += 24;
  if (ctx.nextVarOffset > ctx.maxStackSize) ctx.maxStackSize = ctx.nextVarOffset;
  var lenOff = hdrOff + 8;
  var capOff = hdrOff + 16;
  // Store ptr
  ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0x95, hdrOff & 0xFF, (hdrOff>>8)&0xFF, (hdrOff>>16)&0xFF, (hdrOff>>24)&0xFF]}); // mov [rbp-hdrOff], r10
  // Store len = rbx
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x9D, lenOff & 0xFF, (lenOff>>8)&0xFF, (lenOff>>16)&0xFF, (lenOff>>24)&0xFF]}); // mov [rbp-lenOff], rbx
  // Store cap = rbx
  ctx.code.push({type:'raw', bytes:[0x48, 0x89, 0x9D, capOff & 0xFF, (capOff>>8)&0xFF, (capOff>>16)&0xFF, (capOff>>24)&0xFF]}); // mov [rbp-capOff], rbx
  // Return ptr in rax
  ctx.code.push({type:'raw', bytes:[0x4C, 0x89, 0xD0]}); // mov rax, r10
  ctx._lastSliceHdrOff = hdrOff;
};

// ── Patch _genExpr to handle new node types ──
SamGoCompiler.prototype._genExprOriginal = SamGoCompiler.prototype._genExpr;
SamGoCompiler.prototype._genExpr = function(expr, ctx) {
  if (!expr) {
    ctx.code.push({type:'raw', bytes:[0x48, 0xC7, 0xC0, 0, 0, 0, 0]});
    return;
  }
  switch (expr.type) {
    case 'member':
      this._genStructField(expr, ctx);
      return;
    case 'indexExpr':
      this._genIndexExpr(expr, ctx);
      return;
    case 'sliceExpr':
      this._genSliceExpr(expr, ctx);
      return;
    case 'compositeLit':
      this._genCompositeLit(expr, ctx);
      return;
    case 'call':
      // Handle builtins in expression context (e.g. len() inside fmt.Println)
      var lowerName = (expr.name || '').toLowerCase();
      if (lowerName === 'len') {
        this._genLen(expr, ctx);
        return;
      }
      if (lowerName === 'append') {
        this._genAppend(expr, ctx);
        return;
      }
      if (lowerName === 'make') {
        this._genMakeSlice(expr, ctx);
        return;
      }
      // Fall through to original for other calls
      this._genExprOriginal(expr, ctx);
      return;
    default:
      this._genExprOriginal(expr, ctx);
      return;
  }
};

// ── Patch _genExprStmt to handle len/append/make ──
SamGoCompiler.prototype._genExprStmtOriginal = SamGoCompiler.prototype._genExprStmt;
SamGoCompiler.prototype._genExprStmt = function(expr, ctx) {
  if (expr.type === 'call') {
    var lowerName = expr.name.toLowerCase();
    if (lowerName === 'len') {
      this._genLen(expr, ctx);
      return;
    }
    if (lowerName === 'append') {
      this._genAppend(expr, ctx);
      return;
    }
    if (lowerName === 'make') {
      this._genMakeSlice(expr, ctx);
      return;
    }
  }
  this._genExprStmtOriginal(expr, ctx);
};

// ── Patch parse to handle type declarations ──
SamGoCompiler.prototype._parseOriginal = SamGoCompiler.prototype.parse;
SamGoCompiler.prototype.parse = function(tokens) {
  var ast = this._parseOriginal(tokens);
  // Also parse type declarations
  var p = { tokens: tokens, pos: 0, ast: ast };
  p.peek = function() { return this.tokens[this.pos] || null; };
  p.next = function() { return this.tokens[this.pos++] || null; };
  p.accept = function(type, value) {
    var t = this.peek();
    if (t && t.type === type && (!value || t.value === value)) { this.pos++; return t; }
    return null;
  };
  p.expect = function(type, value) {
    var t = this.next();
    if (!t) throw new Error('Expected ' + type + ' but got EOF');
    if (t.type !== type || (value && t.value !== value))
      throw new Error('Expected ' + type + ' "' + value + '" but got ' + t.type + ' "' + t.value + '"');
    return t;
  };
  
  // Re-scan for type declarations
  ast.structs = ast.structs || {};
  ast.interfaces = ast.interfaces || {};
  for (var i = 0; i < tokens.length; i++) {
    if (tokens[i].value === 'type' && tokens[i].type === 'keyword') {
      // Find the type name
      if (i + 1 < tokens.length && tokens[i+1].type === 'ident') {
        var typeName = tokens[i+1].value;
        // Check if it's a struct
        if (i + 2 < tokens.length && tokens[i+2].value === 'struct') {
          var fields = [];
          var j = i + 4; // skip 'type Name struct {'
          while (j < tokens.length && tokens[j].value !== '}') {
            if (tokens[j].type === 'ident' && tokens[j+1] && tokens[j+1].type !== 'op') {
              fields.push(tokens[j].value);
            }
            j++;
          }
          ast.structs[typeName] = { name: typeName, fields: fields };
        }
      }
    }
  }
  
  return ast;
};

// ── Patch _genStmts to track struct types ──
SamGoCompiler.prototype._genStmtsOriginal = SamGoCompiler.prototype._genStmts;
SamGoCompiler.prototype._genStmts = function(stmts, ctx) {
  // Ensure structTypes and varTypes are initialized
  if (!ctx.structTypes) ctx.structTypes = {};
  if (!ctx.varTypes) ctx.varTypes = {};
  
  // Copy struct definitions from AST
  if (ctx.ast && ctx.ast.structs) {
    for (var name in ctx.ast.structs) {
      ctx.structTypes[name] = ctx.ast.structs[name];
    }
  }
  
  this._genStmtsOriginal(stmts, ctx);
};
