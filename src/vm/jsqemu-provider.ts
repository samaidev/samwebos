/**
 * vm/jsqemu-provider.ts
 * JSQEMU Provider — QEMU WASM 在 Web Worker 中运行 Alpine x86_64
 *
 * 架构:
 *   主线程 ←→ VM Worker (QEMU WASM) ←→ Alpine guest
 *   主线程 ←→ SharedFS (9p over MessageChannel)
 *   主线程 ←→ NetworkBridge (slirp + port forward)
 *   主线程 ←→ BrowserManager (帧流 + 输入桥)
 *
 * Worker 通信协议:
 *   { id, type, payload } → { id, type, ok, data/error }
 */

import type {
  VMProvider, VMState, VMResourceInfo, ExecResult, PTYSession,
  DirEntry, NetworkPolicy, PortForwardResult, VirtualBrowserHandle,
  VMConfig,
} from '../core/types';
import { BaseVMProvider } from './provider';
import { VMError, VMErrorCode } from '../core/errors';
import { eventBus } from '../core/event-bus';
import { networkBridge } from '../net/network-bridge';
import { SharedFS } from '../fs/shared-fs';
import { VirtualBrowserManager } from '../browser/browser-manager';
import {
  QEMU_BINARY_URL, QEMU_BIOS_URL, QEMU_MEMORY_DEFAULT_MB,
  GUEST_WORKSPACE, VM_START_TIMEOUT_MS, VBROWSER_BIN,
} from '../core/constants';
import { IMAGE_REGISTRY } from '../core/config';
import { DEFAULT_BROWSER_CONFIG } from '../core/config';
import { nanoid } from 'nanoid';

// ── Worker 消息类型 ──
interface WorkerMsg {
  id?: string;
  type: string;
  payload?: unknown;
  ok?: boolean;
  data?: unknown;
  error?: string;
}

// ── Worker 通信链路 ──
class VMWorkerLink {
  private worker: Worker | null = null;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  private frameCallbacks = new Set<(frame: Uint8Array) => void>();
  private browserEventCallbacks = new Set<(event: unknown) => void>();
  private ptyCallbacks = new Map<string, (data: string) => void>();
  private ptyExitCallbacks = new Map<string, (code: number) => void>();

  async init(): Promise<void> {
    this.worker = new Worker(
      new URL('../worker/vm-worker.ts', import.meta.url),
      { type: 'module' },
    );

    this.worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as WorkerMsg;
      this.handleMessage(msg);
    };

    this.worker.onerror = (e) => {
      console.error('[VMWorkerLink] Worker error:', e);
      // Reject all pending
      for (const [, { reject }] of this.pending) {
        reject(new VMError('Worker crashed', VMErrorCode.WORKER_DEAD));
      }
      this.pending.clear();
    };
  }

  private handleMessage(msg: WorkerMsg): void {
    // ── 响应类消息 (带 id) ──
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.ok === false) {
        reject(new Error(msg.error ?? 'Unknown worker error'));
      } else {
        resolve(msg.data);
      }
      return;
    }

    // ── 事件类消息 (无 id 或带 type) ──
    switch (msg.type) {
      case 'frame':
        for (const cb of this.frameCallbacks) {
          cb(msg.data as Uint8Array);
        }
        break;

      case 'browser-event':
        for (const cb of this.browserEventCallbacks) {
          cb(msg.payload);
        }
        break;

      case 'pty-data':
        {
          const cb = this.ptyCallbacks.get(msg.payload?.['sessionId'] as string);
          if (cb) cb(msg.payload?.['data'] as string);
        }
        break;

      case 'pty-exit':
        {
          const sessionId = msg.payload?.['sessionId'] as string;
          const cb = this.ptyExitCallbacks.get(sessionId);
          if (cb) cb(msg.payload?.['exitCode'] as number ?? 0);
          this.ptyCallbacks.delete(sessionId);
          this.ptyExitCallbacks.delete(sessionId);
        }
        break;

      case 'fs-request':
        // Handled by SharedFS via callback set below
        break;

      case 'net-log':
        networkBridge.log(msg.payload as any);
        break;

      case 'state-change':
        eventBus.emit({ type: 'vm:state-change', state: msg.payload as VMState });
        break;
    }
  }

  // ── 发送请求并等待响应 ──
  async send<T = unknown>(type: string, payload?: unknown, timeoutMs = 30_000): Promise<T> {
    if (!this.worker) throw new VMError('Worker not initialized', VMErrorCode.WORKER_DEAD);
    const id = nanoid(8);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new VMError(`Worker request timeout: ${type}`, VMErrorCode.EXEC_TIMEOUT));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v as T); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });

      this.worker!.postMessage({ id, type, payload });
    });
  }

  // ── 发送不等待响应 ──
  sendNoWait(type: string, payload?: unknown): void {
    if (!this.worker) return;
    this.worker.postMessage({ type, payload });
  }

  // ── 注册帧回调 ──
  onFrame(cb: (frame: Uint8Array) => void): void {
    this.frameCallbacks.add(cb);
  }

  // ── 注册浏览器事件回调 ──
  onBrowserEvent(cb: (event: unknown) => void): void {
    this.browserEventCallbacks.add(cb);
  }

  // ── PTY 回调 ──
  onPTYData(sessionId: string, cb: (data: string) => void): void {
    this.ptyCallbacks.set(sessionId, cb);
  }

  onPTYExit(sessionId: string, cb: (code: number) => void): void {
    this.ptyExitCallbacks.set(sessionId, cb);
  }

  // ── 设置 FS 请求处理 ──
  setFSHandler(handler: (req: unknown) => Promise<unknown>): void {
    this.worker?.addEventListener('message', async (e: MessageEvent) => {
      const msg = e.data as WorkerMsg;
      if (msg.type === 'fs-request' && msg.id) {
        try {
          const result = await handler(msg.payload);
          this.worker!.postMessage({ id: msg.id, type: 'fs-response', ok: true, data: result });
        } catch (err) {
          this.worker!.postMessage({ id: msg.id, type: 'fs-response', ok: false, error: String(err) });
        }
      }
    });
  }

  // ── 销毁 ──
  destroy(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.frameCallbacks.clear();
    this.browserEventCallbacks.clear();
    this.ptyCallbacks.clear();
    this.ptyExitCallbacks.clear();
  }
}

// ── PTY 会话实现 ──
class PTYSessionImpl implements PTYSession {
  id: string;
  private link: VMWorkerLink;

  constructor(id: string, link: VMWorkerLink) {
    this.id = id;
    this.link = link;
  }

  write(data: string | Uint8Array): void {
    this.link.sendNoWait('pty-write', { sessionId: this.id, data });
  }

  resize(cols: number, rows: number): void {
    this.link.sendNoWait('pty-resize', { sessionId: this.id, cols, rows });
  }

  kill(): void {
    this.link.sendNoWait('pty-kill', { sessionId: this.id });
  }

  onData(cb: (data: string) => void): void {
    this.link.onPTYData(this.id, cb);
  }

  onExit(cb: (code: number) => void): void {
    this.link.onPTYExit(this.id, cb);
  }
}

// ── JSQEMU Provider ──
export class JSQEMUProvider extends BaseVMProvider {
  private config: VMConfig;
  private link: VMWorkerLink;
  private sharedFS: SharedFS | null = null;
  private browserManager: VirtualBrowserManager | null = null;
  private projectId: string;
  private resourceTimer: ReturnType<typeof setInterval> | null = null;

  constructor(config: VMConfig, projectId = '') {
    super();
    this.config = config;
    this.projectId = projectId;
    this.link = new VMWorkerLink();
  }

  setProjectId(id: string): void {
    this.projectId = id;
  }

  // ── 启动 VM ──
  async start(): Promise<void> {
    if (this.state === 'running') throw new VMError('VM already running', VMErrorCode.ALREADY_RUNNING);
    this.setState('starting');
    this.startTime = Date.now();

    try {
      // 初始化 Worker
      await this.link.init();

      // 设置共享文件系统
      if (this.projectId) {
        this.sharedFS = new SharedFS(this.projectId);
        this.link.setFSHandler(async (req) => {
          return this.sharedFS!.handleRequest(req as any);
        });
      }

      // 加载 QEMU WASM 并启动
      const imageId = this.config.imageId;
      const image = IMAGE_REGISTRY[imageId];
      if (!image) {
        throw new VMError(`Image not found: ${imageId}`, VMErrorCode.IMAGE_NOT_FOUND);
      }

      await this.link.send('vm-start', {
        wasmUrl: QEMU_BINARY_URL,
        biosUrl: QEMU_BIOS_URL,
        memoryMB: this.config.memoryMB ?? QEMU_MEMORY_DEFAULT_MB,
        cpuCores: this.config.cpuCores ?? 1,
        imageId,
        hasBrowser: image.hasBrowser,
        workspaceMount: GUEST_WORKSPACE,
      }, VM_START_TIMEOUT_MS);

      // 启动资源监控
      this.startResourceMonitor();

      // 初始化浏览器管理器
      const browserConfig = this.config.fullOsBrowser
        ? { ...DEFAULT_BROWSER_CONFIG, mode: 'native' as const }
        : { ...DEFAULT_BROWSER_CONFIG, mode: 'bridge' as const };
      this.browserManager = new VirtualBrowserManager(this.link, browserConfig);

      this.setState('running');
    } catch (err) {
      this.setState('error');
      throw new VMError(
        `Failed to start VM: ${err}`,
        VMErrorCode.START_FAILED,
        err,
      );
    }
  }

  // ── 暂停 ──
  pause(): void {
    this.requireNotStopped();
    this.link.sendNoWait('vm-pause');
    this.setState('paused');
    this.stopResourceMonitor();
  }

  // ── 恢复 ──
  resume(): void {
    this.requireNotStopped();
    this.link.sendNoWait('vm-resume');
    this.setState('running');
    this.startTime = Date.now() - this.resourceInfo.uptimeMs;
    this.startResourceMonitor();
  }

  // ── 销毁 ──
  async destroy(): Promise<void> {
    this.stopResourceMonitor();
    this.browserManager?.close();
    this.link.sendNoWait('vm-destroy');
    this.link.destroy();
    this.setState('stopped');
  }

  // ── 快照 ──
  async saveSnapshot(): Promise<Blob> {
    this.requireNotStopped();
    this.setState('snapshotting');
    try {
      const data = await this.link.send<ArrayBuffer>('vm-save-snapshot', {}, 120_000);
      this.setState(this.state === 'snapshotting' ? 'running' : this.state);
      return new Blob([data], { type: 'application/x-wdvm-snapshot' });
    } catch (err) {
      this.setState('error');
      throw new VMError(`Snapshot failed: ${err}`, VMErrorCode.SNAPSHOT_FAILED, err);
    }
  }

  async restoreSnapshot(data: Blob): Promise<void> {
    this.setState('restoring');
    try {
      const buf = await data.arrayBuffer();
      await this.link.send('vm-restore-snapshot', { data: buf }, 120_000);
      this.setState('running');
      this.startTime = Date.now();
      this.startResourceMonitor();
    } catch (err) {
      this.setState('error');
      throw new VMError(`Restore failed: ${err}`, VMErrorCode.RESTORE_FAILED, err);
    }
  }

  // ── 文件系统 ──
  mountWorkspace(hostPath: string, guestPath: string): void {
    this.link.sendNoWait('fs-mount', { hostPath, guestPath });
  }

  async readFile(path: string): Promise<Uint8Array> {
    if (this.sharedFS) return this.sharedFS.read(path);
    return this.link.send<Uint8Array>('fs-read', { path });
  }

  async writeFile(path: string, data: Uint8Array): Promise<void> {
    if (this.sharedFS) {
      await this.sharedFS.write(path, data);
      return;
    }
    await this.link.send('fs-write', { path, data });
  }

  async listDir(path: string): Promise<DirEntry[]> {
    if (this.sharedFS) return this.sharedFS.list(path);
    return this.link.send<DirEntry[]>('fs-list', { path });
  }

  // ── 网络 ──
  setNetworkPolicy(policy: NetworkPolicy): void {
    networkBridge.setPolicy(policy);
    this.link.sendNoWait('net-policy', policy);
  }

  forwardPort(guestPort: number): PortForwardResult {
    const result = networkBridge.forwardPort(guestPort);
    this.link.sendNoWait('net-forward', { guestPort, hostPort: result.localUrl });
    return result;
  }

  unforwardPort(guestPort: number): void {
    networkBridge.unforwardPort(guestPort);
    this.link.sendNoWait('net-unforward', { guestPort });
  }

  // ── 执行命令 ──
  async exec(cmd: string): Promise<ExecResult> {
    this.requireRunning();
    return this.link.send<ExecResult>('exec', { cmd }, 30_000);
  }

  async execInteractive(cmd: string): Promise<PTYSession> {
    this.requireRunning();
    const sessionId = await this.link.send<string>('exec-pty', { cmd });
    return new PTYSessionImpl(sessionId, this.link);
  }

  // ── 系统浏览器 ──
  hasSystemBrowser(): boolean {
    const image = IMAGE_REGISTRY[this.config.imageId];
    return image?.hasBrowser === true || this.config.fullOsBrowser;
  }

  async launchSystemBrowser(): Promise<VirtualBrowserHandle> {
    if (!this.browserManager) {
      throw new VMError('Browser manager not initialized', VMErrorCode.NOT_STARTED);
    }
    return this.browserManager.launch();
  }

  // ── 资源监控 ──
  private startResourceMonitor(): void {
    this.stopResourceMonitor();
    this.resourceTimer = setInterval(async () => {
      try {
        const info = await this.link.send<VMResourceInfo>('vm-resource', {}, 5_000);
        this.resourceInfo = info;
        this.updateResourceInfo();
      } catch {
        // VM might be busy, skip
      }
    }, 3_000);
  }

  private stopResourceMonitor(): void {
    if (this.resourceTimer) {
      clearInterval(this.resourceTimer);
      this.resourceTimer = null;
    }
  }
}
