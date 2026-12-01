#!/usr/bin/env node
/* 组装单文件 index.html: 主线程 UI + <script type=text/plain> 内嵌双引擎 + worker 引导 */
const fs = require('fs');
const path = require('path');
const dir = __dirname;
const py = fs.readFileSync(path.join(dir, 'py.js'), 'utf8');
const go = fs.readFileSync(dir + '/go.js', 'utf8');
const cpp = fs.readFileSync(dir + '/cpp.js', 'utf8');
const boot = fs.readFileSync(dir + '/workerboot.js', 'utf8');
const ui = fs.readFileSync(dir + '/main_ui.js', 'utf8');

const html = [
  '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  '<title>SamJS 自研引擎 v3 — 手写 Py/Go/C++ 解释器 · 零依赖离线</title>',
  '<style>\n*{box-sizing:border-box}\nhtml,body{margin:0;padding:0;height:100%}',
  'body{display:flex;flex-direction:column;height:100dvh;overflow:hidden;background:#0b0f0d;color:#d7dad2;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:clamp(11px,2.7vw,14px);line-height:1.5}',
  'header{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:8px;background:#0f3d2e;color:#fff;padding:6px 10px}',
  '#termwrap{flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px 10px}',
  '#rt-status{flex:0 0 auto;background:#3a2f10;color:#f2cc60;padding:4px 10px;font-size:.9em}',
  '#stdin-panel{flex:0 0 auto;background:#101a16;border-top:1px solid #1d3329;padding:6px 10px}',
  '#stdin-ta{width:100%;background:#0b0f0d;color:#d7dad2;border:1px solid #2e5548;border-radius:4px;padding:6px;font:inherit;resize:vertical;min-height:44px}',
  '#cmdbar{flex:0 0 auto;display:flex;gap:6px;padding:6px 8px;background:#101a16;border-top:1px solid #1d3329}',
  '#cmd{flex:1 1 auto;background:#0b0f0d;color:#d7dad2;border:1px solid #2e5548;border-radius:4px;padding:8px;font:inherit;outline:0;min-width:0}',
  'button{background:#16302a;color:#e6e9e4;border:1px solid #2e5548;border-radius:4px;padding:7px 10px;font:inherit;font-size:.9em;cursor:pointer;white-space:nowrap}',
  'button:hover{background:#1e4238}',
  '#toolbar{flex:0 0 auto;display:flex;gap:6px;overflow-x:auto;background:#0d1512;padding:6px 8px;scrollbar-width:none}',
  '#toolbar::-webkit-scrollbar{display:none}',
  '#out{white-space:pre-wrap;word-break:break-all}\n</style>\n</head>\n<body>',
  '<header><strong>▚ SamJS v3</strong><small>自研三引擎 · 零依赖 · 完全离线</small></header>',
  '<main id="termwrap"><div id="out"></div></main>',
  '<div id="rt-status" hidden></div>',
  '<div id="stdin-panel" hidden><div style="color:#9fb3a8;font-size:.85em;margin-bottom:4px">程序 stdin — input()/fmt.Scan 从这里读</div><textarea id="stdin-ta" rows="3" placeholder="42&#10;hello"></textarea></div>',
  '<div id="toolbar">',
  '<button data-demo="py1">python3 类/异常/哈希</button>',
  '<button data-demo="go1">go 并发/channel</button>',
  '<button data-demo="go2">go 结构体/方法</button>',
  '<button data-demo="cpp1">C++ 类/vector/异常</button>',
  '<button id="btn-stdin">stdin</button>',
  '<button id="btn-stop" style="display:none">■ 停止</button>',
  '</div>',
  '<div id="cmdbar"><input id="cmd" placeholder="输入代码回车运行 (自动识别 python/go); clear 清屏; Ctrl+C 停止"></div>',
  '<script id="worker-src" type="text/plain">',
  py,
  go,
  cpp,
  boot,
  '</' + 'script>',
  '<' + 'script>',
  ui,
  '</' + 'script>',
  '</body>\n</html>\n',
].join('\n');

fs.writeFileSync('/home/z/my-project/download/index.html', html);
fs.writeFileSync('/home/z/my-project/download/samjslinux/index.html', html);
console.log('index.html written:', html.length, 'chars → download/ + repo');
