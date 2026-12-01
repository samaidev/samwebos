/* 真实公开仓代码探针 — node scripts/samjs3/real_probe.js
 * 跑 TheAlgorithms 三仓的真实文件, 产出通过/失败统计
 */
'use strict';
const fs = require('fs');
const path = require('path');
const eval1 = (f) => eval(fs.readFileSync(f, 'utf8'));

const DIR = '/tmp/realcode';
const OUTDIR = '/home/z/my-project/download/samjs3/realtest';
fs.mkdirSync(OUTDIR, {recursive: true});

const PY_STDIN = {
  'sieve_of_eratosthenes.py': '30\n',
  'fibonacci.py': '10\n20\nexit\n',
  'merge_sort.py': '5,2,9,1,7\n',
  'bubble_sort.py': '',
  'quick_sort.py': '5,2,9,1,7\n',
  'minimum_spanning_tree_kruskal.py': '9 14\n0 1 4\n0 7 8\n1 7 11\n1 2 8\n2 8 2\n7 8 7\n7 6 1\n8 6 6\n2 5 4\n6 5 2\n2 3 7\n3 5 14\n3 4 9\n4 5 10\n',
};

/* ---------------- Python ---------------- */
function runPy(file){
  const cap = [];
  const src = fs.readFileSync(file, 'utf8');
  const sin = PY_STDIN[path.basename(file)] || '';
  try {
    const r = globalThis.Py.run({code: src, out: (s) => cap.push(s), err: (s) => cap.push(s), stdin: sin});
    return {ok: r.ok, out: cap.join(''), error: r.error || ''};
  } catch(e){ return {ok: false, out: cap.join(''), error: String(e && e.message || e)}; }
}

/* ---------------- C++ ---------------- */
const CPP_STDIN = {
  'merge_sort.cpp': '6\n38 27 43 3 9 82\n',
  'quick_sort.cpp': '1\n2\n5\n9 3 1 7 5\n0\n',
  'insertion_sort.cpp': '',
  'dijkstra.cpp': '4\n4\n1 2 1\n4 1 2\n2 3 2\n1 3 5\n1 3\n',
  'binary_search_tree.cpp': '1\n50\n1\n30\n1\n70\n3\n0\n',
};

async function runCpp(file){
  const cap = [];
  const src = fs.readFileSync(file, 'utf8');
  const sin = CPP_STDIN[path.basename(file)] || '';
  try {
    const r = await globalThis.Cpp.run({code: src, out: (s) => cap.push(s), err: (s) => cap.push(s), stdin: sin});
    return {ok: r.ok, out: cap.join(''), error: r.error || ''};
  } catch(e){ return {ok: false, out: cap.join(''), error: String(e && e.message || e)}; }
}

/* ---------------- Go ---------------- */
async function runGo(file){
  const cap = [];
  let src = fs.readFileSync(file, 'utf8');
  const base = path.basename(file, '.go');
  // dijkstra.go 需要捆绑 graph.go + heapsort.go; singlylinkedlist.go 需捆绑上游 shared.go(包内共享 Node/NewNode)
  if(base === 'singlylinkedlist'){
    const d = DIR + '/go/';
    src = ['llshared.go', 'singlylinkedlist.go'].map(f => fs.readFileSync(d + f, 'utf8').replace(/^package \w+/m, '').replace(/^import [\s\S]*?\n\n/m, '').trim()).join('\n\n');
  } else if(base === 'dijkstra'){
    const d = DIR + '/go/';
    src = [dijkstra_bundle(d), fs.readFileSync(path.join(__dirname, 'go_drivers', 'dijkstra.driver.txt'), 'utf8')].join('\n\n');
  } else if(base === 'maxheap'){
    src = src + '\n\n' + fs.readFileSync(path.join(__dirname, 'go_drivers', 'maxheap.driver.txt'), 'utf8');
  }
  const srcNoComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const isMain = /package main/.test(srcNoComments) || /func main\(/.test(srcNoComments);
  if(!isMain){
    src = 'package main\n' + src.replace(/^package \w+/m, '').trim() + '\n\n' + fs.readFileSync(path.join(__dirname, 'go_drivers', base + '.driver.txt'), 'utf8');
  } else {
    src = 'package main\n' + src.replace(/^package \w+/m, '');
  }
  try {
    const r = await globalThis.Go3.run({code: src, out: (s) => cap.push(s), err: (s) => cap.push(s)});
    return {ok: r.ok, out: cap.join(''), error: r.error || ''};
  } catch(e){ return {ok: false, out: cap.join(''), error: String(e && e.message || e)}; }
}

function dijkstra_bundle(d){
  const strip = (f) => fs.readFileSync(d + f, 'utf8').replace(/^package \w+/m, '').replace(/^import [\s\S]*?\n\n/m, '');
  return 'package main\n' + [strip('graph.go'), strip('heapsort.go'), strip('dijkstra.go')].join('\n');
}
function errKind(error){
  if(!error) return '';
  const m2 = /(?:Traceback[\s\S]*)?\n?(\w+Error|SyntaxError|panic:|编译错误|语法错误|引擎内部错误|terminate)[^\n]*/.exec(error);
  return (m2 ? m2[0] : error.split('\n')[0]).slice(0, 90);
}

(async () => {
  eval1(path.join(__dirname, 'py.js'));
  eval1(path.join(__dirname, 'go.js'));
  eval1(path.join(__dirname, 'cpp.js'));
  const results = {py: [], cpp: [], go: []};
  for(const f of fs.readdirSync(DIR + '/py')){
    const r = runPy(DIR + '/py/' + f);
    results.py.push({file: f, ...r, kind: errKind(r.error)});
  }
  for(const f of fs.readdirSync(DIR + '/cpp')){
    const r = await runCpp(DIR + '/cpp/' + f);
    results.cpp.push({file: f, ...r, kind: errKind(r.error)});
  }
  const goLibs = fs.readdirSync(DIR + '/go').filter(f => f !== 'graph.go' && f !== 'heapsort.go' && f !== 'llshared.go');
  for(const f of goLibs){
    const r = await runGo(DIR + '/go/' + f);
    results.go.push({file: f, ...r, kind: errKind(r.error)});
  }
  fs.writeFileSync(OUTDIR + '/results.json', JSON.stringify(results, null, 2));
  for(const lang of ['py', 'cpp', 'go']){
    const ok = results[lang].filter(r => r.ok).length;
    console.log('====', lang.toUpperCase(), ok + '/' + results[lang].length, '====');
    for(const r of results[lang]){
      console.log(r.ok ? 'ok  ' : 'FAIL', r.file, r.ok ? '' : ':: ' + (r.kind || r.error.slice(0, 80)));
    }
  }
})();
