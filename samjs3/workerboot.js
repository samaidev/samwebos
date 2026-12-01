
/* ---------------- Worker 引导 ---------------- */
self.onmessage = async (ev) => {
  const m = ev.data || {};
  if(m.op !== 'run') return;
  const post = (x) => self.postMessage(x);
  try{
    if(m.lang === 'py'){
      const r = Py.run({code: m.code, stdin: m.stdin || '', argv: m.argv, out: (s) => post({type: 'out', text: s}), err: (s) => post({type: 'out', stream: 'err', text: s})});
      post({type: 'done', ok: !!r.ok, code: r.code || 0, error: r.error || ''});
    } else if(m.lang === 'go'){
      const r = await Go3.run({code: m.code, stdin: m.stdin || '', out: (s) => post({type: 'out', text: s}), err: (s) => post({type: 'out', stream: 'err', text: s})});
      post({type: 'done', ok: !!r.ok, code: r.code || 0, error: r.error || ''});
    } else if(m.lang === 'cpp'){
      const r = await Cpp.run({code: m.code, stdin: m.stdin || '', out: (s) => post({type: 'out', text: s}), err: (s) => post({type: 'out', stream: 'err', text: s})});
      post({type: 'done', ok: !!r.ok, code: r.code || 0, error: r.error || ''});
    } else {
      post({type: 'out', stream: 'err', text: '未知语言: ' + m.lang + '\n'});
      post({type: 'done', ok: false});
    }
  }catch(e){
    post({type: 'out', stream: 'err', text: '引擎错误: ' + (e && e.message || e) + '\n'});
    post({type: 'done', ok: false});
  }
};
