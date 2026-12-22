// ═══════════════ lingxi/miniprogram/utils/pysam_engine.js ═══════════════
// [v1.21.18] SamJS 自研 Python 引擎（github.com/samaidev/samwebos samjs3/py.js
// 移植版）——替换 v1.17.35 起的自研 pyjs 四件（pyjs/pyjs_interp/pyjs_methods/
// pyjs_modules，共 196KB）为 samjs 引擎（181KB，能力更全：match 语句/装饰器/
// 异常链/完整 f-string/bytes/numpy/heapq/statistics 等）。
// 本文件三处 [sznm] 补丁：①Interp 步数预算（防死循环卡死主线程）②eval 入口
// tick ③importModule 本地 .py 兜底（wsLoader 桥）。其余 100% 上游原样。
// 上游同步：更新时重跑 scripts/integrate_pysam.py。
/* eslint-disable */
