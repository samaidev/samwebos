/**
 * browser/native-browser.ts
 * 方案 A — VM 内部预装浏览器 (WPE-WebKit / Servo)
 *
 * 工作流:
 *   1. 主线程通过 Worker 向 VM 发送 `vbrowser` 启动命令
 *   2. VM 内 /usr/bin/vbrowser 启动 WPE-WebKit, 渲染到虚拟 framebuffer
 *   3. 渲染帧通过共享内存/通道传回主线程 → Canvas 显示
 *   4. 鼠标/键盘事件从主线程 → Worker → VM 内 vbrowser 输入设备
 *   5. DevTools 协议通过 VM 内 socket 通信
 *
 * 对 VM 来说: vbrowser 就是系统预装的浏览器程序
 */

import type {
  VirtualBrowserHandle, BrowserConfig, BrowserTabState,
  BrowserInputEvent, ConsoleEntry, NetworkEntry,
} from '../core/types';
import { BrowserError, BrowserErrorCode } from '../core/errors';
import { nanoid } from 'nanoid';

// ── Worker 链路接口 (与 browser-manager.ts 一致) ──
interface VMWorkerLinkLike {
  send<T = unknown>(type: string, payload?: unknown, timeoutMs?: number): Promise<T>;
  sendNoWait(type: string, payload?: unknown): void;
  onFrame(cb: (frame: Uint8Array) => void): void;
  onBrowserEvent(cb: (event: unknown) => void): void;
}

export class NativeBrowserHandle implements VirtualBrowserHandle {
  private link: VMWorkerLinkLike;
  private config: BrowserConfig;
  private tabs: BrowserTabState[] = [];
  private activeTabId: string | null = null;
  private consoleLog: ConsoleEntry[] = [];
  private networkLog: NetworkEntry[] = [];
  private frameStreamController: ReadableStreamController<VideoFrame> | null = null;
  private frameStream: ReadableStream<VideoFrame> | null = null;
  private closed = false;

  private constructor(link: VMWorkerLinkLike, config: BrowserConfig) {
    this.link = link;
    this.config = config;
  }

  // ── 创建并启动浏览器 ──
  static async create(link: VMWorkerLinkLike, config: BrowserConfig): Promise<NativeBrowserHandle> {
    const handle = new NativeBrowserHandle(link, config);

    // 向 VM 发送启动 vbrowser 命令
    await link.send('browser-launch', {
      binary: '/usr/bin/vbrowser',
      engine: config.engine,
      viewport: { width: config.viewportWidth, height: config.viewportHeight },
      enableJS: config.enableJavaScript,
      enableDevTools: config.enableDevTools,
      frameRate: config.renderFrameRate,
      enableFrameStream: config.enableFrameStream,
    }, 15_000);

    // 注册帧回调
    if (config.enableFrameStream) {
      link.onFrame((frameData) => {
        handle.handleFrame(frameData);
      });
    }

    return handle;
  }

  // ── 处理渲染帧 ──
  private handleFrame(frameData: Uint8Array): void {
    if (this.closed || !this.frameStreamController) return;
    try {
      // 将 JPEG/PNG 帧数据解码为 VideoFrame (如果支持)
      // 或者直接传递原始数据让 Canvas 渲染
      // 这里使用 ImageBitmap 作为中间格式
      createImageBitmap(new Blob([frameData])).then((bitmap) => {
        if (this.closed || !this.frameStreamController) return;
        // VideoFrame from ImageBitmap (if VideoFrame API available)
        if (typeof VideoFrame !== 'undefined') {
          const vf = new VideoFrame(bitmap, { timestamp: performance.now() });
          this.frameStreamController!.enqueue(vf);
          bitmap.close();
        }
      }).catch(() => {});
    } catch {
      // Frame decode error, skip
    }
  }

  // ── 打开 URL ──
  async openUrl(url: string): Promise<void> {
    if (this.closed) throw new BrowserError('Browser closed', BrowserErrorCode.NOT_AVAILABLE);
    await this.link.send('browser-cmd', { action: 'open-url', url });
    if (this.activeTabId) {
      const tab = this.tabs.find((t) => t.id === this.activeTabId);
      if (tab) {
        tab.url = url;
        tab.isLoading = true;
      }
    }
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

    await this.link.send('browser-cmd', { action: 'new-tab', tabId, url });

    return tabId;
  }

  // ── 关闭标签 ──
  closeTab(tabId: string): void {
    this.tabs = this.tabs.filter((t) => t.id !== tabId);
    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabs[0]?.id ?? null;
    }
    this.link.sendNoWait('browser-cmd', { action: 'close-tab', tabId });
  }

  // ── 切换标签 ──
  switchTab(tabId: string): void {
    if (this.tabs.find((t) => t.id === tabId)) {
      this.activeTabId = tabId;
      this.link.sendNoWait('browser-cmd', { action: 'switch-tab', tabId });
    }
  }

  // ── 导航 ──
  goBack(): void {
    this.link.sendNoWait('browser-cmd', { action: 'navigate', direction: 'back' });
  }

  goForward(): void {
    this.link.sendNoWait('browser-cmd', { action: 'navigate', direction: 'forward' });
  }

  reload(): void {
    this.link.sendNoWait('browser-cmd', { action: 'reload' });
  }

  stopLoading(): void {
    this.link.sendNoWait('browser-cmd', { action: 'stop-loading' });
  }

  // ── 输入桥 ──
  sendInput(event: BrowserInputEvent): void {
    if (this.closed) return;
    this.link.sendNoWait('browser-input', event);
  }

  // ── 截图 ──
  async captureScreenshot(): Promise<Blob> {
    if (this.closed) throw new BrowserError('Browser closed', BrowserErrorCode.NOT_AVAILABLE);
    const data = await this.link.send<ArrayBuffer>('browser-cmd', {
      action: 'screenshot',
    });
    return new Blob([data], { type: 'image/png' });
  }

  // ── 帧流 ──
  getFrameStream(): ReadableStream<VideoFrame> | null {
    if (this.frameStream) return this.frameStream;
    this.frameStream = new ReadableStream<VideoFrame>({
      start: (controller) => {
        this.frameStreamController = controller;
      },
      cancel: () => {
        this.frameStreamController = null;
        this.frameStream = null;
      },
    });
    return this.frameStream;
  }

  // ── DevTools ──
  openDevTools(): void {
    this.link.sendNoWait('browser-cmd', { action: 'open-devtools' });
  }

  getConsoleLog(): ConsoleEntry[] {
    return [...this.consoleLog];
  }

  getNetworkLog(): NetworkEntry[] {
    return [...this.networkLog];
  }

  async evaluateJS(expression: string): Promise<string> {
    return this.link.send<string>('browser-cmd', {
      action: 'eval-js',
      expression,
    });
  }

  // ── 生命周期 ──
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.link.sendNoWait('browser-cmd', { action: 'close' });
    this.frameStreamController?.close();
    this.frameStreamController = null;
    this.frameStream = null;
    this.tabs = [];
  }

  getState(): BrowserTabState[] {
    return this.tabs.map((t) => ({ ...t }));
  }

  getTabs(): BrowserTabState[] {
    return this.getState();
  }
}
