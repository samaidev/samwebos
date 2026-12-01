// ═══════════════════════════════════════════════════════════════
// SamPy — Self-built lightweight Python interpreter (JavaScript)
// No external dependencies. Supports: print, variables, if/elif/else,
// for, while, def, return, lists, dicts, strings, arithmetic, comparisons.
// ═══════════════════════════════════════════════════════════════

'use strict';

// ── Tokenizer ──
function tokenize(source) {
  var tokens = [];
  var i = 0;
  var line = 1;
  var col = 1;
  
  // Track indentation: list of indent levels
  var indentStack = [0];
  var atLineStart = true;
  var pendingDedents = [];
  
  while (i < source.length) {
    // Handle line start indentation
    if (atLineStart) {
      var indent = 0;
      var j = i;
      while (j < source.length && source[j] === ' ') { indent++; j++; }
      // Skip blank lines and comments
      if (j >= source.length || source[j] === '\n' || source[j] === '#') {
        i = j;
        if (i < source.length && source[i] === '\n') { i++; line++; col = 1; }
        continue;
      }
      atLineStart = false;
      
      var top = indentStack[indentStack.length - 1];
      if (indent > top) {
        indentStack.push(indent);
        tokens.push({ type: 'INDENT', value: indent, line: line, col: 1 });
      } else if (indent < top) {
        while (indentStack.length > 1 && indentStack[indentStack.length - 1] > indent) {
          indentStack.pop();
          tokens.push({ type: 'DEDENT', value: 0, line: line, col: 1 });
        }
      }
      i = j;
      col = indent + 1;
      continue;
    }
    
    var ch = source[i];
    
    // Newline
    if (ch === '\n') {
      tokens.push({ type: 'NEWLINE', value: '\n', line: line, col: col });
      i++; line++; col = 1; atLineStart = true;
      continue;
    }
    
    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; col++; continue; }
    
    // Comment
    if (ch === '#') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    
    // String (single or double quotes, triple-quoted)
    if (ch === '"' || ch === "'") {
      var quote = ch;
      var str = '';
      // Triple-quoted string
      if (source[i+1] === quote && source[i+2] === quote) {
        i += 3; col += 3;
        while (i < source.length) {
          if (source[i] === quote && source[i+1] === quote && source[i+2] === quote) {
            i += 3; col += 3; break;
          }
          if (source[i] === '\\') {
            i++; col++;
            str += handleEscape(source[i]);
          } else {
            str += source[i];
            if (source[i] === '\n') { line++; col = 1; } else { col++; }
          }
          i++;
        }
      } else {
        i++; col++;
        while (i < source.length && source[i] !== quote && source[i] !== '\n') {
          if (source[i] === '\\') {
            i++; col++;
            str += handleEscape(source[i]);
          } else {
            str += source[i];
            col++;
          }
          i++;
        }
        i++; col++; // skip closing quote
      }
      tokens.push({ type: 'STRING', value: str, line: line, col: col });
      continue;
    }
    
    // Number (integer or float)
    if (ch >= '0' && ch <= '9') {
      var num = '';
      while (i < source.length && ((source[i] >= '0' && source[i] <= '9') || source[i] === '.')) {
        num += source[i]; i++; col++;
      }
      tokens.push({ type: 'NUMBER', value: num.indexOf('.') !== -1 ? parseFloat(num) : parseInt(num), line: line, col: col });
      continue;
    }
    
    // Identifier / keyword
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      var id = '';
      while (i < source.length && ((source[i] >= 'a' && source[i] <= 'z') || (source[i] >= 'A' && source[i] <= 'Z') || (source[i] >= '0' && source[i] <= '9') || source[i] === '_')) {
        id += source[i]; i++; col++;
      }
      var keywords = ['def','return','if','elif','else','for','while','in','not','and','or','True','False','None','import','from','as','class','pass','break','continue','global','lambda','with','try','except','finally','raise','assert','del','is'];
      if (keywords.indexOf(id) !== -1) {
        tokens.push({ type: 'KEYWORD', value: id, line: line, col: col });
      } else {
        tokens.push({ type: 'NAME', value: id, line: line, col: col });
      }
      continue;
    }
    
    // Operators and punctuation
    var two = source.substr(i, 2);
    var three = source.substr(i, 3);
    
    // Three-char operators
    if (three === '**=' || three === '...' || three === '//=') {
      tokens.push({ type: 'OP', value: three, line: line, col: col });
      i += 3; col += 3; continue;
    }
    
    // Two-char operators
    if (['==','!=','<=','>=','**','//','+=','-=','*=','/=','%=','->',':='].indexOf(two) !== -1) {
      tokens.push({ type: 'OP', value: two, line: line, col: col });
      i += 2; col += 2; continue;
    }
    
    // Single-char operators
    if ('+-*/%<>=()[]{}:,.@'.indexOf(ch) !== -1) {
      tokens.push({ type: 'OP', value: ch, line: line, col: col });
      i++; col++; continue;
    }
    
    // Unknown character — skip
    i++; col++;
  }
  
  // Final dedents
  while (indentStack.length > 1) {
    indentStack.pop();
    tokens.push({ type: 'DEDENT', value: 0, line: line, col: 1 });
  }
  tokens.push({ type: 'EOF', value: null, line: line, col: col });
  
  return tokens;
}

function handleEscape(ch) {
  switch (ch) {
    case 'n': return '\n';
    case 't': return '\t';
    case 'r': return '\r';
    case '\\': return '\\';
    case "'": return "'";
    case '"': return '"';
    case '0': return '\0';
    default: return ch;
  }
}

// ── AST Node ──
function Node(type, props) {
  this.type = type;
  if (props) for (var k in props) this[k] = props[k];
}

// ── Parser ──
function Parser(tokens) {
  this.tokens = tokens;
  this.pos = 0;
}

Parser.prototype.peek = function(offset) {
  return this.tokens[this.pos + (offset || 0)];
};

Parser.prototype.advance = function() {
  return this.tokens[this.pos++];
};

Parser.prototype.check = function(type, value) {
  var t = this.peek();
  if (t.type !== type) return false;
  if (value !== undefined && t.value !== value) return false;
  return true;
};

Parser.prototype.match = function(type, value) {
  if (this.check(type, value)) return this.advance();
  return null;
};

Parser.prototype.expect = function(type, value) {
  if (this.check(type, value)) return this.advance();
  var t = this.peek();
  throw new Error('Parse error at line ' + t.line + ': expected ' + type + (value ? ' "' + value + '"' : '') + ' but got ' + t.type + ' "' + t.value + '"');
};

Parser.prototype.skipNewlines = function() {
  while (this.check('NEWLINE')) this.advance();
};

Parser.prototype.parseProgram = function() {
  var stmts = [];
  this.skipNewlines();
  while (!this.check('EOF')) {
    stmts.push(this.parseStatement());
    this.skipNewlines();
  }
  return new Node('Program', { body: stmts });
};

Parser.prototype.parseStatement = function() {
  var t = this.peek();
  
  if (t.type === 'KEYWORD') {
    switch (t.value) {
      case 'def': return this.parseDef();
      case 'if': return this.parseIf();
      case 'for': return this.parseFor();
      case 'while': return this.parseWhile();
      case 'return': return this.parseReturn();
      case 'pass': this.advance(); return new Node('Pass');
      case 'break': this.advance(); return new Node('Break');
      case 'continue': this.advance(); return new Node('Continue');
      case 'import':
      case 'from': return this.parseImport();
      case 'global': return this.parseGlobal();
      case 'class': return this.parseClass();
    }
  }
  
  // Assignment: NAME = expr  or  NAME OP= expr  or  target[index] = expr
  // First, parse an expression to see if it's followed by '=' or augmented assign
  var expr = this.parseExpression();
  
  // Check for assignment
  if (this.check('OP', '=')) {
    this.advance();
    var value = this.parseExpression();
    this.match('NEWLINE');
    return new Node('Assign', { target: expr, value: value });
  }
  
  // Augmented assignment: +=, -=, *=, /=, %=
  if (this.check('OP', '+=') || this.check('OP', '-=') || this.check('OP', '*=') || this.check('OP', '/=') || this.check('OP', '%=')) {
    var aop = this.advance().value;
    var aval = this.parseExpression();
    this.match('NEWLINE');
    return new Node('AugAssign', { target: expr, op: aop[0], value: aval });
  }
  
  this.match('NEWLINE');
  return new Node('ExprStmt', { expr: expr });
};

Parser.prototype.parseDef = function() {
  this.expect('KEYWORD', 'def');
  var name = this.expect('NAME').value;
  this.expect('OP', '(');
  var params = [];
  if (!this.check('OP', ')')) {
    do {
      params.push(this.expect('NAME').value);
    } while (this.match('OP', ','));
  }
  this.expect('OP', ')');
  this.match('OP', ':');
  this.expect('NEWLINE');
  this.expect('INDENT');
  var body = [];
  while (!this.check('DEDENT') && !this.check('EOF')) {
    body.push(this.parseStatement());
    this.skipNewlines();
  }
  this.expect('DEDENT');
  return new Node('Def', { name: name, params: params, body: body });
};

Parser.prototype.parseIf = function() {
  this.expect('KEYWORD', 'if');
  var test = this.parseExpression();
  this.match('OP', ':');
  this.expect('NEWLINE');
  this.expect('INDENT');
  var body = [];
  while (!this.check('DEDENT') && !this.check('EOF')) {
    body.push(this.parseStatement());
    this.skipNewlines();
  }
  this.expect('DEDENT');
  
  var elifs = [];
  var elseBody = null;
  
  while (this.check('KEYWORD', 'elif')) {
    this.advance();
    var elifTest = this.parseExpression();
    this.match('OP', ':');
    this.expect('NEWLINE');
    this.expect('INDENT');
    var elifBody = [];
    while (!this.check('DEDENT') && !this.check('EOF')) {
      elifBody.push(this.parseStatement());
      this.skipNewlines();
    }
    this.expect('DEDENT');
    elifs.push({ test: elifTest, body: elifBody });
  }
  
  if (this.check('KEYWORD', 'else')) {
    this.advance();
    this.match('OP', ':');
    this.expect('NEWLINE');
    this.expect('INDENT');
    elseBody = [];
    while (!this.check('DEDENT') && !this.check('EOF')) {
      elseBody.push(this.parseStatement());
      this.skipNewlines();
    }
    this.expect('DEDENT');
  }
  
  return new Node('If', { test: test, body: body, elifs: elifs, elseBody: elseBody });
};

Parser.prototype.parseFor = function() {
  this.expect('KEYWORD', 'for');
  var varName = this.expect('NAME').value;
  // Check for tuple unpacking: for i, x in ...
  var varNames = [varName];
  while (this.match('OP', ',')) {
    varNames.push(this.expect('NAME').value);
  }
  this.expect('KEYWORD', 'in');
  var iter = this.parseExpression();
  this.match('OP', ':');
  this.expect('NEWLINE');
  this.expect('INDENT');
  var body = [];
  while (!this.check('DEDENT') && !this.check('EOF')) {
    body.push(this.parseStatement());
    this.skipNewlines();
  }
  this.expect('DEDENT');
  return new Node('For', { varName: varName, varNames: varNames, iter: iter, body: body });
};

Parser.prototype.parseWhile = function() {
  this.expect('KEYWORD', 'while');
  var test = this.parseExpression();
  this.match('OP', ':');
  this.expect('NEWLINE');
  this.expect('INDENT');
  var body = [];
  while (!this.check('DEDENT') && !this.check('EOF')) {
    body.push(this.parseStatement());
    this.skipNewlines();
  }
  this.expect('DEDENT');
  return new Node('While', { test: test, body: body });
};

Parser.prototype.parseReturn = function() {
  this.expect('KEYWORD', 'return');
  if (this.check('NEWLINE') || this.check('EOF')) {
    this.match('NEWLINE');
    return new Node('Return', { value: null });
  }
  var val = this.parseExpression();
  this.match('NEWLINE');
  return new Node('Return', { value: val });
};

Parser.prototype.parseImport = function() {
  this.advance(); // import or from
  // Just skip imports for now
  while (!this.check('NEWLINE') && !this.check('EOF')) this.advance();
  this.match('NEWLINE');
  return new Node('Pass');
};

Parser.prototype.parseGlobal = function() {
  this.advance();
  var names = [];
  do {
    names.push(this.expect('NAME').value);
  } while (this.match('OP', ','));
  this.match('NEWLINE');
  return new Node('Global', { names: names });
};

Parser.prototype.parseClass = function() {
  this.expect('KEYWORD', 'class');
  var name = this.expect('NAME').value;
  this.match('OP', '(');
  if (!this.check('OP', ')')) {
    // skip base classes
    while (!this.check('OP', ')')) this.advance();
  }
  this.expect('OP', ')');
  this.match('OP', ':');
  this.expect('NEWLINE');
  this.expect('INDENT');
  var body = [];
  while (!this.check('DEDENT') && !this.check('EOF')) {
    body.push(this.parseStatement());
    this.skipNewlines();
  }
  this.expect('DEDENT');
  return new Node('Class', { name: name, body: body });
};

// Expression parsing (precedence climbing)
Parser.prototype.parseExpression = function() {
  return this.parseOr();
};

Parser.prototype.parseOr = function() {
  var left = this.parseAnd();
  while (this.check('KEYWORD', 'or')) {
    this.advance();
    var right = this.parseAnd();
    left = new Node('BoolOp', { op: 'or', left: left, right: right });
  }
  return left;
};

Parser.prototype.parseAnd = function() {
  var left = this.parseNot();
  while (this.check('KEYWORD', 'and')) {
    this.advance();
    var right = this.parseNot();
    left = new Node('BoolOp', { op: 'and', left: left, right: right });
  }
  return left;
};

Parser.prototype.parseNot = function() {
  if (this.check('KEYWORD', 'not')) {
    this.advance();
    var operand = this.parseNot();
    return new Node('UnaryOp', { op: 'not', operand: operand });
  }
  return this.parseComparison();
};

Parser.prototype.parseComparison = function() {
  var left = this.parseAddSub();
  while (this.check('OP', '==') || this.check('OP', '!=') || this.check('OP', '<') || this.check('OP', '>') || this.check('OP', '<=') || this.check('OP', '>=')) {
    var op = this.advance().value;
    var right = this.parseAddSub();
    left = new Node('BinOp', { op: op, left: left, right: right });
  }
  return left;
};

Parser.prototype.parseAddSub = function() {
  var left = this.parseMulDiv();
  while (this.check('OP', '+') || this.check('OP', '-')) {
    var op = this.advance().value;
    var right = this.parseMulDiv();
    left = new Node('BinOp', { op: op, left: left, right: right });
  }
  return left;
};

Parser.prototype.parseMulDiv = function() {
  var left = this.parseUnary();
  while (this.check('OP', '*') || this.check('OP', '/') || this.check('OP', '%') || this.check('OP', '//') || this.check('OP', '**')) {
    var op = this.advance().value;
    var right = this.parseUnary();
    left = new Node('BinOp', { op: op, left: left, right: right });
  }
  return left;
};

Parser.prototype.parseUnary = function() {
  if (this.check('OP', '-')) {
    this.advance();
    var operand = this.parseUnary();
    return new Node('UnaryOp', { op: '-', operand: operand });
  }
  if (this.check('OP', '+')) {
    this.advance();
    return this.parseUnary();
  }
  return this.parsePostfix();
};

Parser.prototype.parsePostfix = function() {
  var node = this.parsePrimary();
  
  while (true) {
    if (this.check('OP', '(')) {
      this.advance();
      var args = [];
      if (!this.check('OP', ')')) {
        do {
          args.push(this.parseExpression());
        } while (this.match('OP', ','));
      }
      this.expect('OP', ')');
      node = new Node('Call', { func: node, args: args });
    } else if (this.check('OP', '[')) {
      this.advance();
      var index = this.parseExpression();
      this.expect('OP', ']');
      node = new Node('Index', { obj: node, index: index });
    } else if (this.check('OP', '.')) {
      this.advance();
      var attr = this.expect('NAME').value;
      node = new Node('Attr', { obj: node, attr: attr });
    } else {
      break;
    }
  }
  
  return node;
};

Parser.prototype.parsePrimary = function() {
  var t = this.peek();
  
  if (t.type === 'NUMBER') { this.advance(); return new Node('Num', { value: t.value }); }
  if (t.type === 'STRING') { this.advance(); return new Node('Str', { value: t.value }); }
  if (t.type === 'KEYWORD' && t.value === 'True') { this.advance(); return new Node('Bool', { value: true }); }
  if (t.type === 'KEYWORD' && t.value === 'False') { this.advance(); return new Node('Bool', { value: false }); }
  if (t.type === 'KEYWORD' && t.value === 'None') { this.advance(); return new Node('None'); }
  if (t.type === 'NAME') { this.advance(); return new Node('Name', { value: t.value }); }
  
  if (this.check('OP', '(')) {
    this.advance();
    var expr = this.parseExpression();
    this.expect('OP', ')');
    return expr;
  }
  
  if (this.check('OP', '[')) {
    this.advance();
    var elements = [];
    if (!this.check('OP', ']')) {
      do {
        elements.push(this.parseExpression());
      } while (this.match('OP', ','));
    }
    this.expect('OP', ']');
    return new Node('List', { elements: elements });
  }
  
  if (this.check('OP', '{')) {
    this.advance();
    var pairs = [];
    if (!this.check('OP', '}')) {
      do {
        var key = this.parseExpression();
        this.expect('OP', ':');
        var val = this.parseExpression();
        pairs.push({ key: key, value: val });
      } while (this.match('OP', ','));
    }
    this.expect('OP', '}');
    return new Node('Dict', { pairs: pairs });
  }
  
  throw new Error('Parse error at line ' + t.line + ': unexpected ' + t.type + ' "' + t.value + '"');
};

// ── Interpreter ──
function Interpreter(opts) {
  opts = opts || {};
  this.globals = {};
  this.output = [];
  this.maxSteps = opts.maxSteps || 1000000;
  this.steps = 0;
  
  // Built-in functions
  var self = this;
  this.builtins = {
    print: function() {
      var args = Array.prototype.slice.call(arguments);
      self.output.push(args.map(pyRepr).join(' '));
      return null;
    },
    len: function(x) {
      if (x === null || x === undefined) throw new Error('len() argument cannot be None');
      if (typeof x === 'string') return x.length;
      if (Array.isArray(x)) return x.length;
      if (x && typeof x === 'object') return Object.keys(x).length;
      throw new Error('object has no len()');
    },
    range: function(start, stop, step) {
      if (stop === undefined) { stop = start; start = 0; }
      step = step || 1;
      var result = [];
      if (step > 0) {
        for (var i = start; i < stop; i += step) result.push(i);
      } else {
        for (var i = start; i > stop; i += step) result.push(i);
      }
      return result;
    },
    str: function(x) { return pyRepr(x); },
    int: function(x) {
      if (typeof x === 'string') return parseInt(x);
      if (typeof x === 'number') return Math.floor(x);
      throw new Error('int() argument must be string or number');
    },
    float: function(x) {
      if (typeof x === 'string') return parseFloat(x);
      if (typeof x === 'number') return x;
      throw new Error('float() argument must be string or number');
    },
    abs: function(x) { return Math.abs(x); },
    min: function() {
      var args = Array.prototype.slice.call(arguments);
      if (args.length === 1 && Array.isArray(args[0])) args = args[0];
      return Math.min.apply(null, args);
    },
    max: function() {
      var args = Array.prototype.slice.call(arguments);
      if (args.length === 1 && Array.isArray(args[0])) args = args[0];
      return Math.max.apply(null, args);
    },
    sum: function(x) {
      if (Array.isArray(x)) return x.reduce(function(a, b) { return a + b; }, 0);
      throw new Error('sum() argument must be iterable');
    },
    type: function(x) {
      if (x === null || x === undefined) return 'NoneType';
      if (typeof x === 'number') return Number.isInteger(x) ? 'int' : 'float';
      if (typeof x === 'string') return 'str';
      if (Array.isArray(x)) return 'list';
      if (typeof x === 'object') return 'dict';
      if (typeof x === 'function') return 'function';
      return typeof x;
    },
    sorted: function(x) {
      if (Array.isArray(x)) return x.slice().sort(function(a, b) {
        if (a < b) return -1; if (a > b) return 1; return 0;
      });
      throw new Error('sorted() argument must be a list');
    },
    list: function(x) {
      if (x === undefined) return [];
      if (Array.isArray(x)) return x.slice();
      if (typeof x === 'string') return x.split('');
      throw new Error('list() argument must be iterable');
    },
    dict: function() {
      var d = {};
      for (var i = 0; i < arguments.length; i++) {
        var pair = arguments[i];
        if (Array.isArray(pair) && pair.length === 2) d[pair[0]] = pair[1];
      }
      return d;
    },
    enumerate: function(x) {
      if (!Array.isArray(x)) throw new Error('enumerate() argument must be iterable');
      return x.map(function(v, i) { return [i, v]; });
    },
    zip: function() {
      var args = Array.prototype.slice.call(arguments);
      var minLen = Math.min.apply(null, args.map(function(a) { return a.length; }));
      var result = [];
      for (var i = 0; i < minLen; i++) {
        result.push(args.map(function(a) { return a[i]; }));
      }
      return result;
    },
    round: function(x, n) {
      if (n === undefined) n = 0;
      var f = Math.pow(10, n);
      return Math.round(x * f) / f;
    },
    input: function(prompt) {
      // In browser context, this would read from stdin
      // For now, return empty string
      if (prompt !== undefined && self.output.length >= 0) {
        // Don't print prompt to output, just return empty
      }
      return '';
    },
    isinstance: function(obj, cls) {
      var t = self.builtins.type(obj);
      if (cls === 'int') return t === 'int';
      if (cls === 'float') return t === 'float';
      if (cls === 'str') return t === 'str';
      if (cls === 'list') return t === 'list';
      if (cls === 'dict') return t === 'dict';
      return false;
    },
  };
  
  // String methods
  this.stringMethods = {
    upper: function(s) { return s.toUpperCase(); },
    lower: function(s) { return s.toLowerCase(); },
    strip: function(s) { return s.trim(); },
    lstrip: function(s) { return s.replace(/^\s+/, ''); },
    rstrip: function(s) { return s.replace(/\s+$/, ''); },
    split: function(s, sep) { return sep !== undefined ? s.split(sep) : s.split(/\s+/); },
    join: function(s, arr) { return arr.join(s); },
    replace: function(s, old, neu) { return s.split(old).join(neu); },
    find: function(s, sub) { return s.indexOf(sub); },
    count: function(s, sub) { 
      if (!sub) return 0;
      var count = 0, idx = 0;
      while ((idx = s.indexOf(sub, idx)) !== -1) { count++; idx += sub.length; }
      return count;
    },
    startswith: function(s, prefix) { return s.startsWith(prefix); },
    endswith: function(s, suffix) { return s.endsWith(suffix); },
    format: function(s) {
      var args = Array.prototype.slice.call(arguments, 1);
      var i = 0;
      return s.replace(/\{\}/g, function() { return i < args.length ? pyRepr(args[i++]) : '{}'; });
    },
    title: function(s) { return s.replace(/\w\S*/g, function(w) { return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); }); },
    capitalize: function(s) { return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(); },
    isdigit: function(s) { return /^\d+$/.test(s); },
    isalpha: function(s) { return /^[a-zA-Z]+$/.test(s); },
    zfill: function(s, width) { 
      var pad = width - s.length;
      return pad > 0 ? '0'.repeat(pad) + s : s; 
    },
  };
  
  // List methods
  this.listMethods = {
    append: function(arr, item) { arr.push(item); return null; },
    extend: function(arr, other) { if (Array.isArray(other)) arr.push.apply(arr, other); return null; },
    insert: function(arr, idx, item) { arr.splice(idx, 0, item); return null; },
    remove: function(arr, item) {
      var idx = arr.indexOf(item);
      if (idx !== -1) arr.splice(idx, 1);
      return null;
    },
    pop: function(arr, idx) {
      if (idx === undefined) idx = arr.length - 1;
      return arr.splice(idx, 1)[0];
    },
    index: function(arr, item) { return arr.indexOf(item); },
    count: function(arr, item) { 
      var c = 0;
      arr.forEach(function(x) { if (x === item) c++; });
      return c;
    },
    sort: function(arr) {
      arr.sort(function(a, b) { if (a < b) return -1; if (a > b) return 1; return 0; });
      return null;
    },
    reverse: function(arr) { arr.reverse(); return null; },
    clear: function(arr) { arr.length = 0; return null; },
    copy: function(arr) { return arr.slice(); },
  };
  
  // Dict methods
  this.dictMethods = {
    keys: function(d) { return Object.keys(d); },
    values: function(d) { return Object.keys(d).map(function(k) { return d[k]; }); },
    items: function(d) { return Object.keys(d).map(function(k) { return [k, d[k]]; }); },
    get: function(d, key, defaultVal) { return key in d ? d[key] : (defaultVal !== undefined ? defaultVal : null); },
    pop: function(d, key, defaultVal) {
      if (key in d) { var v = d[key]; delete d[key]; return v; }
      return defaultVal !== undefined ? defaultVal : null;
    },
    update: function(d, other) {
      if (other) for (var k in other) d[k] = other[k];
      return null;
    },
    clear: function(d) { for (var k in d) delete d[k]; return null; },
    copy: function(d) { return Object.assign({}, d); },
  };
}

function pyRepr(val) {
  if (val === null || val === undefined) return 'None';
  if (val === true) return 'True';
  if (val === false) return 'False';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) return '[' + val.map(function(v) { return typeof v === 'string' ? "'" + v + "'" : pyRepr(v); }).join(', ') + ']';
  if (typeof val === 'object') {
    var pairs = Object.keys(val).map(function(k) { return (typeof k === 'string' ? "'" + k + "'" : pyRepr(k)) + ': ' + pyRepr(val[k]); });
    return '{' + pairs.join(', ') + '}';
  }
  if (typeof val === 'function') return '<function>';
  return String(val);
}

Interpreter.prototype.run = function(source) {
  var tokens = tokenize(source);
  var parser = new Parser(tokens);
  var ast = parser.parseProgram();
  
  this.output = [];
  this.steps = 0;
  
  // Execute all statements
  for (var i = 0; i < ast.body.length; i++) {
    this.execStmt(ast.body[i], this.globals);
  }
  
  return {
    stdout: this.output.join('\n') + (this.output.length > 0 ? '\n' : ''),
    output: this.output,
  };
};

// Break/Continue exceptions
function BreakException() {}
BreakException.prototype = new Error();
function ContinueException() {}
ContinueException.prototype = new Error();
function ReturnException(value) { this.value = value; }
ReturnException.prototype = new Error();

Interpreter.prototype.execStmt = function(node, scope) {
  this.steps++;
  if (this.steps > this.maxSteps) throw new Error('Maximum execution steps exceeded (possible infinite loop)');
  
  switch (node.type) {
    case 'ExprStmt':
      this.evalExpr(node.expr, scope);
      break;
    case 'Def':
      var self = this;
      var closure = function() {
        var args = Array.prototype.slice.call(arguments);
        var localScope = Object.create(scope);
        for (var i = 0; i < node.params.length; i++) {
          localScope[node.params[i]] = args[i];
        }
        try {
          for (var j = 0; j < node.body.length; j++) {
            self.execStmt(node.body[j], localScope);
          }
        } catch (e) {
          if (e instanceof ReturnException) return e.value;
          throw e;
        }
        return null;
      };
      scope[node.name] = closure;
      break;
    case 'If':
      if (this.evalExpr(node.test, scope)) {
        for (var i = 0; i < node.body.length; i++) this.execStmt(node.body[i], scope);
      } else {
        var matched = false;
        for (var k = 0; k < node.elifs.length; k++) {
          if (this.evalExpr(node.elifs[k].test, scope)) {
            for (var j = 0; j < node.elifs[k].body.length; j++) this.execStmt(node.elifs[k].body[j], scope);
            matched = true;
            break;
          }
        }
        if (!matched && node.elseBody) {
          for (var j = 0; j < node.elseBody.length; j++) this.execStmt(node.elseBody[j], scope);
        }
      }
      break;
    case 'For':
      var iterable = this.evalExpr(node.iter, scope);
      if (typeof iterable === 'number') iterable = [iterable];
      if (typeof iterable === 'string') iterable = iterable.split('');
      if (!Array.isArray(iterable)) throw new Error('object is not iterable');
      for (var i = 0; i < iterable.length; i++) {
        var item = iterable[i];
        if (node.varNames && node.varNames.length > 1 && Array.isArray(item)) {
          for (var k = 0; k < node.varNames.length; k++) {
            scope[node.varNames[k]] = item[k];
          }
        } else {
          scope[node.varName] = item;
        }
        try {
          for (var j = 0; j < node.body.length; j++) this.execStmt(node.body[j], scope);
        } catch (e) {
          if (e instanceof BreakException) break;
          if (e instanceof ContinueException) continue;
          throw e;
        }
      }
      break;
    case 'While':
      while (this.evalExpr(node.test, scope)) {
        try {
          for (var i = 0; i < node.body.length; i++) this.execStmt(node.body[i], scope);
        } catch (e) {
          if (e instanceof BreakException) break;
          if (e instanceof ContinueException) continue;
          throw e;
        }
      }
      break;
    case 'Return':
      var retVal = node.value ? this.evalExpr(node.value, scope) : null;
      throw new ReturnException(retVal);
    case 'Pass':
      break;
    case 'Break':
      throw new BreakException();
    case 'Continue':
      throw new ContinueException();
    case 'Global':
      // Mark as global — in our simple impl, globals are already accessible
      break;
    case 'Class':
      // Simple class: create a dict of methods
      var classObj = {};
      for (var i = 0; i < node.body.length; i++) {
        if (node.body[i].type === 'Def') {
          this.execStmt(node.body[i], classObj);
        }
      }
      classObj.__init__ = classObj.__init__ || function() {};
      scope[node.name] = function() {
        var instance = Object.create(classObj);
        if (typeof instance.__init__ === 'function') {
          instance.__init__.apply(instance, arguments);
        }
        return instance;
      };
      scope[node.name].__class__ = classObj;
      break;
    case 'Assign':
      var val = this.evalExpr(node.value, scope);
      if (node.target.type === 'Name') {
        scope[node.target.value] = val;
      } else if (node.target.type === 'Index') {
        var obj = this.evalExpr(node.target.obj, scope);
        var idx = this.evalExpr(node.target.index, scope);
        if (Array.isArray(obj)) {
          if (idx < 0) idx += obj.length;
          obj[idx] = val;
        } else if (typeof obj === 'object') {
          obj[idx] = val;
        }
      } else if (node.target.type === 'Attr') {
        var obj = this.evalExpr(node.target.obj, scope);
        if (typeof obj === 'object') obj[node.target.attr] = val;
      } else {
        throw new Error('invalid assignment target');
      }
      break;
    case 'AugAssign':
      var cur = this.evalExpr(node.target, scope);
      var inc = this.evalExpr(node.value, scope);
      var newVal;
      switch (node.op) {
        case '+': newVal = cur + inc; break;
        case '-': newVal = cur - inc; break;
        case '*': newVal = cur * inc; break;
        case '/': newVal = cur / inc; break;
        case '%': newVal = cur % inc; break;
        default: throw new Error('Unknown augmented op: ' + node.op);
      }
      if (node.target.type === 'Name') {
        scope[node.target.value] = newVal;
      } else {
        throw new Error('invalid augmented assignment target');
      }
      break;
    default:
      throw new Error('Unknown statement type: ' + node.type);
  }
};

Interpreter.prototype.evalExpr = function(node, scope) {
  this.steps++;
  if (this.steps > this.maxSteps) throw new Error('Maximum execution steps exceeded');
  
  switch (node.type) {
    case 'Num': return node.value;
    case 'Str': return node.value;
    case 'Bool': return node.value;
    case 'None': return null;
    case 'Name':
      if (node.value in scope) return scope[node.value];
      if (node.value in this.builtins) return this.builtins[node.value];
      if (node.value in this.globals) return this.globals[node.value];
      throw new Error("name '" + node.value + "' is not defined");
    case 'List':
      return node.elements.map(function(e) { return this.evalExpr(e, scope); }.bind(this));
    case 'Dict':
      var d = {};
      for (var i = 0; i < node.pairs.length; i++) {
        var key = this.evalExpr(node.pairs[i].key, scope);
        var val = this.evalExpr(node.pairs[i].value, scope);
        d[key] = val;
      }
      return d;
    case 'BinOp':
      return this.evalBinOp(node, scope);
    case 'UnaryOp':
      var operand = this.evalExpr(node.operand, scope);
      if (node.op === '-') return -operand;
      if (node.op === 'not') return !pyTruthy(operand);
      throw new Error('Unknown unary op: ' + node.op);
    case 'BoolOp':
      var left = this.evalExpr(node.left, scope);
      if (node.op === 'and') return pyTruthy(left) ? this.evalExpr(node.right, scope) : left;
      if (node.op === 'or') return pyTruthy(left) ? left : this.evalExpr(node.right, scope);
      throw new Error('Unknown bool op: ' + node.op);
    case 'Call':
      return this.evalCall(node, scope);
    case 'Index':
      var obj = this.evalExpr(node.obj, scope);
      var idx = this.evalExpr(node.index, scope);
      if (typeof obj === 'string') return obj[idx];
      if (Array.isArray(obj)) {
        if (idx < 0) idx += obj.length;
        return obj[idx];
      }
      if (typeof obj === 'object') return obj[idx];
      throw new Error('object is not subscriptable');
    case 'Attr':
      var obj = this.evalExpr(node.obj, scope);
      return this.getAttr(obj, node.attr);
    default:
      throw new Error('Unknown expression type: ' + node.type);
  }
};

Interpreter.prototype.evalBinOp = function(node, scope) {
  var left = this.evalExpr(node.left, scope);
  var right = this.evalExpr(node.right, scope);
  
  switch (node.op) {
    case '+':
      if (typeof left === 'string' || typeof right === 'string') {
        if (typeof left !== typeof right) throw new Error('can only concatenate str to str');
        return left + right;
      }
      if (Array.isArray(left) && Array.isArray(right)) return left.concat(right);
      return left + right;
    case '-': return left - right;
    case '*':
      if (typeof left === 'string' && typeof right === 'number') return left.repeat(right);
      if (typeof right === 'string' && typeof left === 'number') return right.repeat(left);
      if (Array.isArray(left) && typeof right === 'number') {
        var result = [];
        for (var i = 0; i < right; i++) result = result.concat(left);
        return result;
      }
      return left * right;
    case '/': return left / right;
    case '%': return left % right;
    case '//': return Math.floor(left / right);
    case '**': return Math.pow(left, right);
    case '==': return left === right;
    case '!=': return left !== right;
    case '<': return left < right;
    case '>': return left > right;
    case '<=': return left <= right;
    case '>=': return left >= right;
    default: throw new Error('Unknown operator: ' + node.op);
  }
};

Interpreter.prototype.evalCall = function(node, scope) {
  var func = this.evalExpr(node.func, scope);
  var args = node.args.map(function(a) { return this.evalExpr(a, scope); }.bind(this));
  
  if (typeof func !== 'function') throw new Error('object is not callable');
  return func.apply(null, args);
};

Interpreter.prototype.getAttr = function(obj, attr) {
  // String methods
  if (typeof obj === 'string') {
    var self = this;
    if (this.stringMethods[attr]) {
      return function() {
        var args = Array.prototype.slice.call(arguments);
        return self.stringMethods[attr].apply(null, [obj].concat(args));
      };
    }
    throw new Error("str object has no attribute '" + attr + "'");
  }
  
  // List methods
  if (Array.isArray(obj)) {
    var self = this;
    if (this.listMethods[attr]) {
      return function() {
        var args = Array.prototype.slice.call(arguments);
        return self.listMethods[attr].apply(null, [obj].concat(args));
      };
    }
    throw new Error("list object has no attribute '" + attr + "'");
  }
  
  // Dict methods
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    var self = this;
    if (this.dictMethods[attr]) {
      return function() {
        var args = Array.prototype.slice.call(arguments);
        return self.dictMethods[attr].apply(null, [obj].concat(args));
      };
    }
    // Could be a class method
    if (typeof obj[attr] === 'function') return obj[attr];
    if (attr in obj) return obj[attr];
    throw new Error("dict object has no attribute '" + attr + "'");
  }
  
  // Class instance
  if (obj && typeof obj === 'object') {
    if (typeof obj[attr] === 'function') return obj[attr];
    if (attr in obj) return obj[attr];
  }
  
  throw new Error("object has no attribute '" + attr + "'");
};

function pyTruthy(val) {
  if (val === null || val === undefined) return false;
  if (val === false) return false;
  if (val === 0) return false;
  if (val === '') return false;
  if (Array.isArray(val) && val.length === 0) return false;
  if (typeof val === 'object' && Object.keys(val).length === 0) return false;
  return true;
}

// ── Public API ──
function SamPy() {}

SamPy.prototype.run = function(source, opts) {
  var interp = new Interpreter(opts);
  return interp.run(source);
};

SamPy.prototype.tokenize = tokenize;
SamPy.prototype.parse = function(tokens) { return new Parser(tokens).parseProgram(); };
SamPy.prototype.Interpreter = Interpreter;

// Export for both CommonJS and browser
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SamPy: SamPy, Interpreter: Interpreter, tokenize: tokenize, pyRepr: pyRepr };
}
if (typeof window !== 'undefined') {
  window.SamPy = SamPy;
}
