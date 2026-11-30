/**
 * ui/components/BrowserPanel.tsx
 * 虚拟浏览器面板 — 地址栏 · 标签页 · 帧渲染 · 输入桥 · DevTools
 *
 * 方案 A (native): Canvas 渲染 VM 内 vbrowser 传来的帧流, 鼠标键盘转发
 * 方案 B (bridge): 直接显示 iframe
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useAppStore } from '../../store/app-store';
import { vmManager } from '../../vm/vm-manager';
import type { VirtualBrowserHandle, BrowserTabState, BrowserInputEvent } from '../../core/types';

export function BrowserPanel() {
  const { activeProjectId, browserTabs, browserConsole, browserNetwork } = useAppStore();
  const [url, setUrl] = useState('');
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [devtoolsOpen, setDevtoolsOpen] = useState(false);
  const [frameCanvas, setFrameCanvas] = useState<HTMLCanvasElement | null>(null);
  const [browserHandle, setBrowserHandle] = useState<VirtualBrowserHandle | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef<number>(0);

  // ── 获取浏览器句柄 ──
  useEffect(() => {
    if (!activeProjectId) return;
    vmManager.launchBrowser(activeProjectId).then((handle) => {
      setBrowserHandle(handle);
      // 注册帧流回调
      const stream = handle.getFrameStream();
      if (stream) {
        const reader = stream.getReader();
        const renderFrame = async () => {
          const { done, value } = await reader.read();
          if (!done && value && canvasRef.current) {
            const ctx = canvasRef.current.getContext('2d');
            if (ctx) {
              ctx.drawImage(value as unknown as ImageBitmap, 0, 0);
            }
            value.close();
          }
          rafRef.current = requestAnimationFrame(renderFrame);
        };
        renderFrame();
      }
    }).catch(console.error);

    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      browserHandle?.close();
    };
  }, [activeProjectId]);

  // ── 地址栏导航 ──
  const navigate = useCallback(async () => {
    if (!browserHandle || !url) return;
    let target = url.trim();
    if (!target.match(/^https?:\/\//) && !target.match(/^file:\/\//)) {
      // 自动判断: 端口号 → http://127.0.0.1, 否则 → 搜索
      if (target.match(/^\d+$/) || target.match(/^127\.0\.0\.1/)) {
        target = `http://${target}`;
      } else if (target.startsWith('/')) {
        target = `file://${target}`;
      } else {
        target = `http://${target}`;
      }
    }
    await browserHandle.openUrl(target);
  }, [browserHandle, url]);

  // ── 输入桥: 鼠标事件 ──
  const handleMouseEvent = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!browserHandle) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);

    const event: BrowserInputEvent = {
      type: 'mouse',
      x,
      y,
      button: e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left',
      clickCount: e.detail,
    };
    browserHandle.sendInput(event);
  }, [browserHandle]);

  // ── 输入桥: 键盘事件 ──
  const handleKeyEvent = useCallback((e: React.KeyboardEvent) => {
    if (!browserHandle) return;
    const event: BrowserInputEvent = {
      type: 'keyboard',
      key: e.key,
      code: e.code,
      modifiers: {
        ctrl: e.ctrlKey,
        shift: e.shiftKey,
        alt: e.altKey,
        meta: e.metaKey,
      },
    };
    browserHandle.sendInput(event);
  }, [browserHandle]);

  // ── 输入桥: 滚轮 ──
  const handleWheel = useCallback((e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!browserHandle) return;
    const event: BrowserInputEvent = {
      type: 'scroll',
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    };
    browserHandle.sendInput(event);
  }, [browserHandle]);

  // ── 截图 ──
  const handleScreenshot = async () => {
    if (!browserHandle) return;
    const blob = await browserHandle.captureScreenshot();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `screenshot-${Date.now()}.png`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="browser-panel">
      {/* ── 标签栏 ── */}
      <div className="browser-tabs">
        {browserTabs.map((tab) => (
          <div
            key={tab.id}
            className={`browser-tab ${activeTabId === tab.id ? 'active' : ''}`}
            onClick={() => {
              setActiveTabId(tab.id);
              browserHandle?.switchTab(tab.id);
              setUrl(tab.url);
            }}
          >
            <span className="tab-favicon">🌐</span>
            <span className="tab-title">{tab.title || tab.url}</span>
            {tab.isLoading && <span className="tab-loading">⟳</span>}
            <button
              className="tab-close"
              onClick={(e) => {
                e.stopPropagation();
                browserHandle?.closeTab(tab.id);
              }}
            >×</button>
          </div>
        ))}
        <button
          className="browser-newtab"
          onClick={async () => {
            const id = await browserHandle?.newTab();
            setActiveTabId(id ?? null);
          }}
        >+</button>
      </div>

      {/* ── 地址栏 ── */}
      <div className="browser-toolbar">
        <button className="nav-btn" onClick={() => browserHandle?.goBack()} title="Back">←</button>
        <button className="nav-btn" onClick={() => browserHandle?.goForward()} title="Forward">→</button>
        <button className="nav-btn" onClick={() => browserHandle?.reload()} title="Reload">⟳</button>
        <button className="nav-btn" onClick={() => browserHandle?.stopLoading()} title="Stop">✕</button>
        <input
          type="text"
          className="url-bar"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && navigate()}
          placeholder="Enter URL or search…"
        />
        <button className="nav-btn" onClick={handleScreenshot} title="Screenshot">📷</button>
        <button
          className="nav-btn"
          onClick={() => {
            setDevtoolsOpen(!devtoolsOpen);
            browserHandle?.openDevTools();
          }}
          title="DevTools"
        >🔧</button>
      </div>

      {/* ── 渲染区 ── */}
      <div className="browser-content" tabIndex={0} onKeyDown={handleKeyEvent}>
        <canvas
          ref={canvasRef}
          width={1280}
          height={720}
          onMouseDown={handleMouseEvent}
          onMouseUp={handleMouseEvent}
          onWheel={handleWheel}
          onContextMenu={(e) => e.preventDefault()}
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      </div>

      {/* ── DevTools 面板 ── */}
      {devtoolsOpen && (
        <div className="browser-devtools">
          <div className="devtools-tabs">
            <button className="devtools-tab active">Console</button>
            <button className="devtools-tab">Network</button>
            <button className="devtools-tab">Elements</button>
          </div>
          <div className="devtools-content">
            <div className="devtools-console">
              {browserConsole.map((entry, i) => (
                <div key={i} className={`console-line console-${entry.level}`}>
                  <span className="console-level">{entry.level.toUpperCase()}</span>
                  <span className="console-msg">{entry.message}</span>
                  <span className="console-source">{entry.source}:{entry.line}</span>
                </div>
              ))}
              {browserConsole.length === 0 && (
                <div className="console-empty">Console is empty</div>
              )}
            </div>
            <div className="devtools-network">
              {browserNetwork.map((entry) => (
                <div key={entry.id} className="network-row">
                  <span className="net-method">{entry.method}</span>
                  <span className="net-url">{entry.url}</span>
                  <span className={`net-status ${entry.status >= 400 ? 'error' : 'ok'}`}>
                    {entry.status}
                  </span>
                  <span className="net-size">{entry.size.response}B</span>
                  <span className="net-time">{entry.timing.total}ms</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
