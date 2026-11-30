/**
 * browser/browser-manager.ts
 * 虚拟浏览器管理器 — 统一入口，管理浏览器实例生命周期
 * 根据配置选择方案 A (native: VM 内预装浏览器) 或方案 B (bridge: 宿主引擎映射)
 * 对上层透明：launchSystemBrowser() 返回统一的 VirtualBrowserHandle
 */

import type {
  VirtualBrowserHandle, BrowserConfig, BrowserMode, BrowserTabState,
  BrowserInputEvent, ConsoleEntry, NetworkEntry,
} from '../core/types';
import { BrowserError, BrowserErrorCode } from '../core/errors';
import { eventBus } from '../core/event-bus';
import { NativeBrowserHandle } from './native-browser';
import { BridgeBrowserHandle } from './bridge-browser';
import { nanoid } from 'nanoid';

// ── Worker 通信接口 (复用 VM Worker 链路) ──
interface VMWorkerLinkLike {
  send<T = unknown>(type: string, payload?: unknown): Promise<T>;
  sendNoWait(type: string, payload?: unknown): void;
  onFrame(cb: (frame: Uint8Array) => void): void;
  onBrowserEvent(cb: (event: unknown) => void): void;
}

export class VirtualBrowserManager {
  private handle: VirtualBrowserHandle | null = null;
  private config: BrowserConfig;
  private link: VMWorkerLinkLike;

  constructor(link: VMWorkerLinkLike, config: BrowserConfig | null) {
    this.link = link;
    this.config = config ?? {
      mode: 'native',
      engine: 'webkit',
      enableDevTools: true,
      enableJavaScript: true,
      enableNetworkCapture: true,
      viewportWidth: 1280,
      viewportHeight: 720,
      scaleFactor: 1,
      maxTabs: 8,
      renderFrameRate: 15,
      enableFrameStream: true,
    };
  }

  // ── 启动浏览器 ──
  async launch(): Promise<VirtualBrowserHandle> {
    if (this.handle) {
      return this.handle;
    }

    try {
      if (this.config.mode === 'native') {
        // 方案 A: 在 VM 内部启动预装的浏览器引擎
        this.handle = await NativeBrowserHandle.create(this.link, this.config);
      } else {
        // 方案 B: 宿主引擎映射代理
        this.handle = await BridgeBrowserHandle.create(this.link, this.config);
      }

      // 监听浏览器事件
      this.link.onBrowserEvent((event) => {
        const e = event as { type: string; payload?: unknown };
        switch (e.type) {
          case 'tab-opened':
            eventBus.emit({ type: 'browser:tab-opened', tab: e.payload as BrowserTabState });
            break;
          case 'tab-closed':
            eventBus.emit({ type: 'browser:tab-closed', tabId: e.payload as string });
            break;
          case 'tab-updated':
            eventBus.emit({ type: 'browser:tab-updated', tab: e.payload as BrowserTabState });
            break;
          case 'console':
            eventBus.emit({ type: 'browser:console', entry: e.payload as ConsoleEntry });
            break;
          case 'network':
            eventBus.emit({ type: 'browser:network', entry: e.payload as NetworkEntry });
            break;
        }
      });

      return this.handle;
    } catch (err) {
      // 方案 A 失败 → 自动降级到方案 B
      if (this.config.mode === 'native') {
        console.warn('[BrowserManager] Native browser failed, falling back to bridge mode:', err);
        this.config.mode = 'bridge';
        this.handle = await BridgeBrowserHandle.create(this.link, this.config);
        return this.handle;
      }
      throw new BrowserError(
        `Failed to launch browser: ${err}`,
        BrowserErrorCode.LAUNCH_FAILED,
        err,
      );
    }
  }

  // ── 更新配置 ──
  updateConfig(config: BrowserConfig): void {
    this.config = config;
    // 如果浏览器已运行，发送配置更新
    if (this.handle) {
      this.link.sendNoWait('browser-cmd', {
        action: 'update-config',
        config,
      });
    }
  }

  // ── 关闭 ──
  close(): void {
    if (this.handle) {
      this.handle.close();
      this.handle = null;
    }
  }

  // ── 获取当前模式 ──
  getMode(): BrowserMode {
    return this.config.mode;
  }
}
