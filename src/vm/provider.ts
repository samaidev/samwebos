/**
 * vm/provider.ts
 * VMProvider 抽象基类 — 定义模拟器层可插拔接口
 * 实现 A: JSQEMU (WASM QEMU in browser)
 * 未来实现 B: Native shell (本地容器)
 */

import type {
  VMProvider, VMState, VMResourceInfo, ExecResult, PTYSession,
  DirEntry, NetworkPolicy, PortForwardResult, VirtualBrowserHandle,
} from '../core/types';
import { VMError, VMErrorCode } from '../core/errors';
import { eventBus } from '../core/event-bus';

export abstract class BaseVMProvider implements VMProvider {
  protected state: VMState = 'stopped';
  protected resourceInfo: VMResourceInfo = {
    cpuUsage: 0,
    memUsageMB: 0,
    diskUsageMB: 0,
    uptimeMs: 0,
  };
  protected startTime = 0;

  // ── 状态管理 ──
  protected setState(newState: VMState): void {
    const old = this.state;
    this.state = newState;
    if (old !== newState) {
      eventBus.emit({ type: 'vm:state-change', state: newState });
    }
  }

  getState(): VMState {
    return this.state;
  }

  getResourceInfo(): VMResourceInfo {
    return { ...this.resourceInfo };
  }

  protected updateResourceInfo(): void {
    if (this.state === 'running') {
      this.resourceInfo.uptimeMs = Date.now() - this.startTime;
    }
    eventBus.emit({ type: 'vm:resource', info: this.resourceInfo });
  }

  // ── 抽象方法 — 子类必须实现 ──
  abstract start(): Promise<void>;
  abstract pause(): void;
  abstract resume(): void;
  abstract destroy(): Promise<void>;
  abstract saveSnapshot(): Promise<Blob>;
  abstract restoreSnapshot(data: Blob): Promise<void>;
  abstract mountWorkspace(hostPath: string, guestPath: string): void;
  abstract readFile(path: string): Promise<Uint8Array>;
  abstract writeFile(path: string, data: Uint8Array): Promise<void>;
  abstract listDir(path: string): Promise<DirEntry[]>;
  abstract setNetworkPolicy(policy: NetworkPolicy): void;
  abstract forwardPort(guestPort: number): PortForwardResult;
  abstract unforwardPort(guestPort: number): void;
  abstract exec(cmd: string): Promise<ExecResult>;
  abstract execInteractive(cmd: string): Promise<PTYSession>;
  abstract hasSystemBrowser(): boolean;
  abstract launchSystemBrowser(): Promise<VirtualBrowserHandle>;

  // ── 通用守卫 ──
  protected requireRunning(): void {
    if (this.state !== 'running') {
      throw new VMError(
        `VM is not running (current state: ${this.state})`,
        VMErrorCode.NOT_STARTED,
      );
    }
  }

  protected requireNotStopped(): void {
    if (this.state === 'stopped') {
      throw new VMError(
        'VM is stopped, cannot perform this operation',
        VMErrorCode.NOT_STARTED,
      );
    }
  }
}
