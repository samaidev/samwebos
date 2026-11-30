/**
 * vm/vm-manager.ts
 * VM 管理器 — 全局 VM 实例生命周期管理
 * - 多实例隔离: 每个项目独立 VM, Worker 隔离
 * - 闲置自动冻结: 超过 idleTimeout 自动 pause, 释放 CPU
 * - 资源限制: 最大并发 VM 数量
 * - 快照协调: 保存/恢复时协调 VM + 浏览器 + 文件状态
 */

import type {
  VMProvider, Project, VMState, VMResourceInfo,
  VMSnapshot, SnapshotMetadata, NetworkPolicy, VirtualBrowserHandle,
} from '../core/types';
import { VMError, VMErrorCode } from '../core/errors';
import { JSQEMUProvider } from './jsqemu-provider';
import { eventBus } from '../core/event-bus';
import { snapshotManager } from '../store/snapshot-manager';
import { RESOURCE_LIMITS } from '../core/config';
import { GUEST_WORKSPACE } from '../core/constants';

// ── VM 实例包装 ──
interface VMInstance {
  project: Project;
  provider: VMProvider;
  lastActivity: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  browserHandle: VirtualBrowserHandle | null;
}

class VMManager {
  private instances = new Map<string, VMInstance>(); // projectId → instance

  // ── 创建并启动 VM ──
  async startVM(project: Project): Promise<VMProvider> {
    // 检查并发限制
    const activeCount = Array.from(this.instances.values())
      .filter((i) => i.provider.getState() === 'running').length;
    if (activeCount >= RESOURCE_LIMITS.maxConcurrentVMs) {
      // 尝试冻结最旧的
      await this.freezeOldest();
    }

    // 如果已有实例, 返回
    const existing = this.instances.get(project.id);
    if (existing) {
      if (existing.provider.getState() === 'paused') {
        existing.provider.resume();
      }
      return existing.provider;
    }

    // 创建新 Provider
    const provider = new JSQEMUProvider(project.vmConfig);

    // 启动
    await provider.start();

    // 挂载工作区
    provider.mountWorkspace(`projects/${project.id}`, GUEST_WORKSPACE);

    // 设置网络策略
    provider.setNetworkPolicy(project.networkPolicy);

    // 注册实例
    const instance: VMInstance = {
      project,
      provider,
      lastActivity: Date.now(),
      idleTimer: null,
      browserHandle: null,
    };

    this.instances.set(project.id, instance);
    this.scheduleIdleCheck(project.id);

    // 监听状态变化
    eventBus.on('vm:state-change', (e) => {
      if (e.state === 'running') {
        instance.lastActivity = Date.now();
      }
    });

    return provider;
  }

  // ── 暂停 VM ──
  pauseVM(projectId: string): void {
    const instance = this.instances.get(projectId);
    if (!instance) return;
    instance.provider.pause();
    this.clearIdleTimer(projectId);
  }

  // ── 恢复 VM ──
  resumeVM(projectId: string): void {
    const instance = this.instances.get(projectId);
    if (!instance) return;
    instance.provider.resume();
    instance.lastActivity = Date.now();
    this.scheduleIdleCheck(projectId);
  }

  // ── 销毁 VM ──
  async destroyVM(projectId: string): Promise<void> {
    const instance = this.instances.get(projectId);
    if (!instance) return;
    this.clearIdleTimer(projectId);
    await instance.provider.destroy();
    this.instances.delete(projectId);
  }

  // ── 获取 Provider ──
  getProvider(projectId: string): VMProvider | null {
    return this.instances.get(projectId)?.provider ?? null;
  }

  // ── 获取 VM 状态 ──
  getState(projectId: string): VMState {
    return this.instances.get(projectId)?.provider.getState() ?? 'stopped';
  }

  // ── 获取资源信息 ──
  getResourceInfo(projectId: string): VMResourceInfo | null {
    return this.instances.get(projectId)?.provider.getResourceInfo() ?? null;
  }

  // ── 保存快照 ──
  async saveSnapshot(projectId: string, label?: string): Promise<VMSnapshot> {
    const instance = this.instances.get(projectId);
    if (!instance) throw new VMError('VM not found', VMErrorCode.NOT_STARTED);

    // 收集浏览器会话状态
    const metadata: SnapshotMetadata = {};

    if (instance.browserHandle) {
      metadata.openTabs = instance.browserHandle.getState();
      metadata.browserMode = instance.project.vmConfig.fullOsBrowser ? 'native' : 'bridge';
    }

    // 保存 VM 快照
    const vmBlob = await instance.provider.saveSnapshot();
    const snapshot = await snapshotManager.save(
      projectId,
      vmBlob,
      metadata,
      label,
    );

    eventBus.emit({ type: 'snapshot:saved', snapshot });
    return snapshot;
  }

  // ── 恢复快照 ──
  async restoreSnapshot(projectId: string, snapshotId: string): Promise<void> {
    const instance = this.instances.get(projectId);
    if (!instance) throw new VMError('VM not found', VMErrorCode.NOT_STARTED);

    const { vmBlob, metadata } = await snapshotManager.restore(snapshotId, projectId);

    await instance.provider.restoreSnapshot(vmBlob);

    // 恢复浏览器标签
    if (metadata.openTabs && instance.browserHandle) {
      for (const tab of metadata.openTabs) {
        await instance.browserHandle.openUrl(tab.url);
      }
    }

    eventBus.emit({ type: 'snapshot:restored', snapshotId });
  }

  // ── 启动浏览器 ──
  async launchBrowser(projectId: string): Promise<VirtualBrowserHandle> {
    const instance = this.instances.get(projectId);
    if (!instance) throw new VMError('VM not found', VMErrorCode.NOT_STARTED);

    if (!instance.provider.hasSystemBrowser()) {
      throw new VMError('Browser not available for this VM', VMErrorCode.NOT_STARTED);
    }

    const handle = await instance.provider.launchSystemBrowser();
    instance.browserHandle = handle;
    return handle;
  }

  // ── 闲置检查 ──
  private scheduleIdleCheck(projectId: string): void {
    this.clearIdleTimer(projectId);
    const instance = this.instances.get(projectId);
    if (!instance) return;

    const timeout = instance.project.vmConfig.idleTimeoutMs;
    instance.idleTimer = setTimeout(() => {
      const elapsed = Date.now() - instance.lastActivity;
      if (elapsed >= timeout && instance.provider.getState() === 'running') {
        console.log(`[VMManager] Auto-pausing idle VM: ${projectId}`);
        instance.provider.pause();
      } else {
        this.scheduleIdleCheck(projectId);
      }
    }, timeout);
  }

  private clearIdleTimer(projectId: string): void {
    const instance = this.instances.get(projectId);
    if (instance?.idleTimer) {
      clearTimeout(instance.idleTimer);
      instance.idleTimer = null;
    }
  }

  // ── 冻结最旧的 VM ──
  private async freezeOldest(): Promise<void> {
    let oldest: VMInstance | null = null;
    for (const instance of this.instances.values()) {
      if (instance.provider.getState() === 'running') {
        if (!oldest || instance.lastActivity < oldest.lastActivity) {
          oldest = instance;
        }
      }
    }
    if (oldest) {
      oldest.provider.pause();
    }
  }

  // ── 获取所有实例 ──
  getInstances(): { projectId: string; state: VMState; project: Project }[] {
    return Array.from(this.instances.entries()).map(([pid, inst]) => ({
      projectId: pid,
      state: inst.provider.getState(),
      project: inst.project,
    }));
  }

  // ── 销毁所有 ──
  async destroyAll(): Promise<void> {
    for (const projectId of this.instances.keys()) {
      await this.destroyVM(projectId);
    }
  }
}

export const vmManager = new VMManager();
