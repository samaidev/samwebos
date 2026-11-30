/**
 * browser/bridge-browser.ts
 * 方案 B — 宿主引擎映射代理 (降级备选)
 *
 * 工作流:
 *   1. VM 内 /usr/bin/vbrowser 是一个轻量代理客户端 (C 程序)
 *   2. vbrowser 将 URL 请求转发到 Worker → 主线程
 *   3. 主线程使用宿主浏览器能力 (iframe / fetch) 渲染页面
 *   4. 渲染结果截图/HTML 回传给 VM 内 vbrowser 显示
 *   5. JS 执行: 宿主 JS 引擎执行, 结果回传
 *
 * 对 VM 来说: vbrowser 仍然是 /usr/bin/vbrowser, 接口一致
 * 区别: 底层渲染复用宿主能力, 不需要 VM 内装完整浏览器引擎
 */

import type {
  VirtualBrowserHandle, BrowserConfig, BrowserTabState,
  BrowserInputEvent, ConsoleEntry, NetworkEntry,
} from '../core/types';
import { BrowserError, BrowserErrorCode } from '../core/errors';
import { nanoid } from 'nanoid';

interface VMWorkerLinkLike {
  send<T = unknown>(type: string, payload?: unknown, timeoutMs?: number): Promise<T>;
  sendNoWait(type: string, payload?: unknown): void;
  onFrame(cb: (frame: Uint8Array) => void): void;
  onBrowserEvent(cb: (event: unknown) => void): void;
}

export class BridgeBrowserHandle implements VirtualBrowserHandle {
  private link: VMWorkerLinkLike;
  private config: BrowserConfig;
  private tabs: BrowserTabState[] = [];
  private activeTabId: string | null = null;
  private consoleLog: ConsoleEntry[] = [];
  private networkLog: NetworkEntry[] = [];
  private closed = false;
  private iframeContainer: HTMLDivElement | null = null;
  private iframeMap = new Map<string, HTMLIFrameElement>();
  private frameStreamController: ReadableStreamController<VideoFrame> | null = null;
  private frameStream: ReadableStream<VideoFrame> | null = null;

  private constructor(link: VMWorkerLinkLike, config: BrowserConfig) {
    this.link = link;
    this.config = config;
  }

  // ── 创建并启动 ──
  static async create(link: VMWorkerLinkLike, config: BrowserConfig): Promise<BridgeBrowserHandle> {
    const handle = new BridgeBrowserHandle(link, config);

    // 通知 VM 内 vbrowser 代理客户端启动 (bridge 模式)
    await link.send('browser-launch', {
      binary: '/usr/bin/vbrowser',
      engine: 'bridge',
      mode: 'bridge',
      viewport: { width: config.viewportWidth, height: config.viewportHeight },
      enableJS: config.enableJavaScript,
      enableDevTools: config.enableDevTools,
    }, 10_000);

    // 创建隐藏 iframe 容器 (宿主侧渲染)
    handle.iframeContainer = document.createElement('div');
    handle.iframeContainer.id = 'vbrowser-bridge-container';
    handle.iframeContainer.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;';
    document.body.appendChild(handle.iframeContainer);

    // 注册帧回调 (从 Worker 获取 VM 内 vbrowser 的渲染请求)
    if (config.enableFrameStream) {
      link.onFrame((frameData) => {
        handle.handleBridgeFrame(frameData);
      });
    }

    return handle;
  }

  // ── 处理 Bridge 帧 (宿主渲染 → 截图 → 回传) ──
  private handleBridgeFrame(_frameData: Uint8Array): void {
    // Bridge 模式下, 帧数据是 VM 内 vbrowser 请求渲染的信号
    // 宿主侧对当前活跃 iframe 截图并回传
    if (this.closed || !this.activeTabId) return;

    const iframe = this.iframeMap.get(this.activeTabId);
    if (!iframe) return;

    // 使用 html2canvas 或 Canvas captureStream 截图
    // 这里简化: 通过 Worker 回传 iframe 内容
    // 实际实现需要 canvas capture 或 screenshot API
  }

  // ── 打开 URL ──
  async openUrl(url: string): Promise<void> {
    if (this.closed) throw new BrowserError('Browser closed', BrowserErrorCode.NOT_AVAILABLE);

    // 判断 URL 类型
    if (url.startsWith('file://')) {
      // 本地文件: 读取内容, 注入 iframe
      await this.openLocalFile(url);
    } else if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
      // 本机后端: 通过端口转发访问
      await this.openRemoteUrl(url);
    } else {
      // 远程站点
      await this.openRemoteUrl(url);
    }

    if (this.activeTabId) {
      const tab = this.tabs.find((t) => t.id === this.activeTabId);
      if (tab) {
        tab.url = url;
        tab.isLoading = false;
      }
    }
  }

  // ── 打开本地文件 ──
  private async openLocalFile(url: string): Promise<void> {
    const filePath = url.replace('file://', '');
    const content = await this.link.send<string>('browser-cmd', {
      action: 'read-file',
      path: filePath,
    });

    if (this.activeTabId) {
      let iframe = this.iframeMap.get(this.activeTabId);
      if (!iframe) {
        iframe = this.createIframe(this.activeTabId);
      }
      // srcdoc 注入 HTML 内容
      iframe.srcdoc = content;
    }
  }

  // ── 打开远程 URL ──
  private async openRemoteUrl(url: string): Promise<void> {
    if (this.activeTabId) {
      let iframe = this.iframeMap.get(this.activeTabId);
      if (!iframe) {
        iframe = this.createIframe(this.activeTabId);
      }
      // 直接加载 URL (受网络策略管控)
      iframe.src = url;
    }

    // 通知 VM 内 vbrowser 代理
    this.link.sendNoWait('browser-cmd', { action: 'bridge-open', url });
  }

  // ── 创建 iframe ──
  private createIframe(tabId: string): HTMLIFrameElement {
    const iframe = document.createElement('iframe');
    iframe.id = `vbrowser-iframe-${tabId}`;
    iframe.style.cssText = `width:${this.config.viewportWidth}px;height:${this.config.viewportHeight}px;border:0;background:#fff;`;
    iframe.sandbox = 'allow-scripts allow-forms allow-same-origin allow-popups';
    this.iframeContainer?.appendChild(iframe);
    this.iframeMap.set(tabId, iframe);

    // 监听 iframe 加载完成
    iframe.addEventListener('load', () => {
      const tab = this.tabs.find((t) => t.id === tabId);
      if (tab) {
        tab.isLoading = false;
        try {
          tab.title = iframe.contentDocument?.title || tab.url;
        } catch {
          tab.title = tab.url;
        }
      }
    });

    return iframe;
  }

  // ── 新建标签 ──
  async newTab(url?: string): Promise<string> {
    if (this.closed) throw new BrowserError('Browser closed', BrowserErrorCode.NOT_AVAILABLE);
    if (this.tabs.length >= this.config.maxTabs) {
      throw new BrowserError('Tab limit reached', BrowserErrorCode.TAB_LIMIT);
    }

    const tabId = nanoid(8);
    const tab: BrowserTabState = {
      id: tabId,
      url: url ?? 'about:blank',
      title: 'New Tab',
      history: [url ?? 'about:blank'],
      historyIndex: 0,
      isLoading: !!url,
      canGoBack: false,
      canGoForward: false,
    };

    this.tabs.push(tab);
    this.activeTabId = tabId;

    this.createIframe(tabId);

    if (url) {
      await this.openUrl(url);
    }

    return tabId;
  }

  // ── 关闭标签 ──
  closeTab(tabId: string): void {
    const iframe = this.iframeMap.get(tabId);
    if (iframe) {
      iframe.remove();
      this.iframeMap.delete(tabId);
    }
    this.tabs = this.tabs.filter((t) => t.id !== tabId);
    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabs[0]?.id ?? null;
    }
  }

  switchTab(tabId: string): void {
    if (this.tabs.find((t) => t.id === tabId)) {
      this.activeTabId = tabId;
      // 显示/隐藏对应 iframe
      for (const [id, iframe] of this.iframeMap) {
        iframe.style.display = id === tabId ? 'block' : 'none';
      }
    }
  }

  goBack(): void {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (tab && tab.historyIndex > 0) {
      tab.historyIndex--;
      tab.url = tab.history[tab.historyIndex];
      this.openUrl(tab.url);
    }
  }

  goForward(): void {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (tab && tab.historyIndex < tab.history.length - 1) {
      tab.historyIndex++;
      tab.url = tab.history[tab.historyIndex];
      this.openUrl(tab.url);
    }
  }

  reload(): void {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (tab) {
      const iframe = this.iframeMap.get(tab.id);
      if (iframe) {
        if (iframe.srcdoc) {
          // 重新加载 srcdoc
          const tmp = iframe.srcdoc;
          iframe.srcdoc = '';
          iframe.srcdoc = tmp;
        } else if (iframe.src) {
          iframe.src = iframe.src;
        }
      }
      tab.isLoading = true;
    }
  }

  stopLoading(): void {
    const tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (tab) {
      const iframe = this.iframeMap.get(tab.id);
      if (iframe) {
        try { iframe.contentWindow?.stop(); } catch {}
      }
      tab.isLoading = false;
    }
  }

  // ── 输入桥 (Bridge 模式: 直接操作 iframe) ──
  sendInput(event: BrowserInputEvent): void {
    if (this.closed || !this.activeTabId) return;
    const iframe = this.iframeMap.get(this.activeTabId);
    if (!iframe?.contentWindow) return;

    try {
      if (event.type === 'mouse' && event.x !== undefined && event.y !== undefined) {
        // 构造并派发鼠标事件
        const target = iframe.contentDocument?.elementFromPoint(event.x, event.y);
        if (target) {
          const mouseEvent = new MouseEvent(
            event.button === 'right' ? 'contextmenu' : event.clickCount === 2 ? 'dblclick' : 'click',
            {
              bubbles: true,
              cancelable: true,
              clientX: event.x,
              clientY: event.y,
              button: event.button === 'right' ? 2 : event.button === 'middle' ? 1 : 0,
            },
          );
          target.dispatchEvent(mouseEvent);
        }
      } else if (event.type === 'keyboard' && event.key) {
        // 构造并派发键盘事件
        const kbEvent = new KeyboardEvent('keydown', {
          key: event.key,
          code: event.code,
          bubbles: true,
          cancelable: true,
          ctrlKey: event.modifiers?.ctrl,
          shiftKey: event.modifiers?.shift,
          altKey: event.modifiers?.alt,
          metaKey: event.modifiers?.meta,
        });
        iframe.contentDocument.dispatchEvent(kbEvent);
      } else if (event.type === 'scroll') {
        iframe.contentWindow?.scrollBy(event.deltaX ?? 0, event.deltaY ?? 0);
      }
    } catch {
      // Cross-origin iframe, cannot dispatch events
    }
  }

  // ── 截图 ──
  async captureScreenshot(): Promise<Blob> {
    if (this.closed) throw new BrowserError('Browser closed', BrowserErrorCode.NOT_AVAILABLE);
    // Bridge 模式: 尝试通过 Canvas 截图 iframe
    const iframe = this.activeTabId ? this.iframeMap.get(this.activeTabId) : null;
    if (!iframe) throw new BrowserError('No active tab', BrowserErrorCode.NOT_AVAILABLE);

    // 尝试使用 foreignObject SVG 截图 (同源 iframe)
    try {
      const doc = iframe.contentDocument;
      if (!doc) throw new Error('Cannot access iframe document');

      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${this.config.viewportWidth}" height="${this.config.viewportHeight}">
        <foreignObject width="100%" height="100%">
          ${new XMLSerializer().serializeToString(doc.documentElement)}
        </foreignObject>
      </svg>`;
      const blob = new Blob([svg], { type: 'image/svg+xml' });
      return blob;
    } catch {
      // 跨域: 返回空白截图
      return new Blob([''], { type: 'image/png' });
    }
  }

  getFrameStream(): ReadableStream<VideoFrame> | null {
    if (this.frameStream) return this.frameStream;
    this.frameStream = new ReadableStream<VideoFrame>({
      start: (controller) => { this.frameStreamController = controller; },
      cancel: () => { this.frameStreamController = null; this.frameStream = null; },
    });
    return this.frameStream;
  }

  openDevTools(): void {
    // Bridge 模式: 打开宿主 DevTools 面板
    this.link.sendNoWait('browser-cmd', { action: 'open-devtools' });
  }

  getConsoleLog(): ConsoleEntry[] {
    return [...this.consoleLog];
  }

  getNetworkLog(): NetworkEntry[] {
    return [...this.networkLog];
  }

  async evaluateJS(expression: string): Promise<string> {
    if (this.closed || !this.activeTabId) throw new BrowserError('No active tab', BrowserErrorCode.NOT_AVAILABLE);
    const iframe = this.iframeMap.get(this.activeTabId);
    if (!iframe?.contentWindow) throw new BrowserError('Cannot access iframe', BrowserErrorCode.NOT_AVAILABLE);

    try {
      const result = iframe.contentWindow.eval(expression);
      return JSON.stringify(result);
    } catch (err) {
      throw new BrowserError(`JS eval failed: ${err}`, BrowserErrorCode.JS_EVAL_FAILED);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    // 移除所有 iframe
    for (const [, iframe] of this.iframeMap) {
      iframe.remove();
    }
    this.iframeMap.clear();
    this.iframeContainer?.remove();
    this.iframeContainer = null;
    this.frameStreamController?.close();
    this.frameStreamController = null;
    this.frameStream = null;
    this.tabs = [];
    this.link.sendNoWait('browser-cmd', { action: 'close' });
  }

  getState(): BrowserTabState[] {
    return this.tabs.map((t) => ({ ...t }));
  }

  getTabs(): BrowserTabState[] {
    return this.getState();
  }
}
