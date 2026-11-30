/**
 * store/snapshot-manager.ts
 * 快照管理器 — 保存/恢复/列表/删除 VM 快照
 * 快照 = VM 内存状态 + 浏览器会话 + 元数据
 * 存储位置: OPFS /snapshots/<projectId>/<snapshotId>
 */

import type { VMSnapshot, SnapshotMetadata } from '../core/types';
import { SnapshotError, SnapshotErrorCode } from '../core/errors';
import { opfsWrite, opfsRead, opfsListDir, opfsRemoveDir } from './opfs';
import { kvStore } from './opfs';
import { SNAPSHOT_MAGIC, SNAPSHOT_VERSION, MAX_SNAPSHOTS_PER_PROJECT } from '../core/constants';
import { RESOURCE_LIMITS } from '../core/config';
import { nanoid } from 'nanoid';

// ── 快照索引 (存 IndexedDB) ──
const SNAPSHOT_INDEX_KEY = 'snapshot-index';

interface SnapshotIndex {
  [snapshotId: string]: VMSnapshot;
}

class SnapshotManager {
  private index: SnapshotIndex = {};

  // ── 初始化: 加载索引 ──
  async init(): Promise<void> {
    this.index = (await kvStore.get<SnapshotIndex>(SNAPSHOT_INDEX_KEY)) ?? {};
  }

  // ── 保存索引 ──
  private async saveIndex(): Promise<void> {
    await kvStore.set(SNAPSHOT_INDEX_KEY, this.index);
  }

  // ── 保存快照 ──
  async save(
    projectId: string,
    vmBlob: Blob,
    metadata: SnapshotMetadata,
    label?: string,
  ): Promise<VMSnapshot> {
    // 检查快照数量限制
    const projectSnaps = this.list(projectId);
    if (projectSnaps.length >= MAX_SNAPSHOTS_PER_PROJECT) {
      // 删除最旧的
      const oldest = projectSnaps.sort((a, b) => a.createdAt - b.createdAt)[0];
      await this.delete(oldest.id);
    }

    const snapshotId = nanoid(12);
    const opfsPath = `snapshots/${projectId}/${snapshotId}`;

    // 写入 VM 状态数据
    const vmData = await vmBlob.arrayBuffer();

    // 构建快照文件: [magic] [version] [metadata JSON] [vm data]
    const metaJson = JSON.stringify(metadata);
    const metaBytes = new TextEncoder().encode(metaJson);
    const magicBytes = new TextEncoder().encode(SNAPSHOT_MAGIC);

    const header = new ArrayBuffer(
      magicBytes.length + 4 + 4 + metaBytes.length,
    );
    const u8 = new Uint8Array(header);
    u8.set(magicBytes, 0);
    new DataView(header).setUint32(magicBytes.length, SNAPSHOT_VERSION, true);
    new DataView(header).setUint32(magicBytes.length + 4, metaBytes.length, true);
    u8.set(metaBytes, magicBytes.length + 8);

    // 合并 header + vm data
    const combined = new Uint8Array(header.byteLength + vmData.byteLength);
    combined.set(new Uint8Array(header), 0);
    combined.set(new Uint8Array(vmData), header.byteLength);

    await opfsWrite(opfsPath, combined);

    // 创建索引条目
    const snapshot: VMSnapshot = {
      id: snapshotId,
      projectId,
      createdAt: Date.now(),
      label,
      sizeBytes: combined.byteLength,
      vmState: 'paused',
      metadata,
    };

    this.index[snapshotId] = snapshot;
    await this.saveIndex();

    return snapshot;
  }

  // ── 恢复快照 ──
  async restore(snapshotId: string, projectId: string): Promise<{ vmBlob: Blob; metadata: SnapshotMetadata }> {
    const snapshot = this.index[snapshotId];
    if (!snapshot) {
      throw new SnapshotError(`Snapshot not found: ${snapshotId}`, SnapshotErrorCode.CORRUPTED);
    }

    const opfsPath = `snapshots/${projectId}/${snapshotId}`;
    const data = await opfsRead(opfsPath);

    // 验证 magic
    const magicLen = SNAPSHOT_MAGIC.length;
    const magic = new TextDecoder().decode(data.subarray(0, magicLen));
    if (magic !== SNAPSHOT_MAGIC) {
      throw new SnapshotError('Invalid snapshot: bad magic', SnapshotErrorCode.CORRUPTED);
    }

    // 读取版本
    const version = new DataView(data.buffer, magicLen, 4).getUint32(0, true);
    if (version !== SNAPSHOT_VERSION) {
      throw new SnapshotError(
        `Snapshot version mismatch: ${version} vs ${SNAPSHOT_VERSION}`,
        SnapshotErrorCode.VERSION_MISMATCH,
      );
    }

    // 读取 metadata
    const metaLen = new DataView(data.buffer, magicLen + 4, 4).getUint32(0, true);
    const metaJson = new TextDecoder().decode(data.subarray(magicLen + 8, magicLen + 8 + metaLen));
    const metadata: SnapshotMetadata = JSON.parse(metaJson);

    // 提取 VM 数据
    const vmDataStart = magicLen + 8 + metaLen;
    const vmData = data.subarray(vmDataStart);

    return {
      vmBlob: new Blob([vmData], { type: 'application/x-wdvm-snapshot' }),
      metadata,
    };
  }

  // ── 列出项目的所有快照 ──
  list(projectId: string): VMSnapshot[] {
    return Object.values(this.index)
      .filter((s) => s.projectId === projectId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  // ── 删除快照 ──
  async delete(snapshotId: string): Promise<void> {
    const snapshot = this.index[snapshotId];
    if (!snapshot) return;

    const opfsPath = `snapshots/${snapshot.projectId}/${snapshotId}`;
    await opfsRemoveDir(opfsPath);

    delete this.index[snapshotId];
    await this.saveIndex();
  }

  // ── 删除项目的所有快照 ──
  async deleteAll(projectId: string): Promise<void> {
    const snaps = this.list(projectId);
    for (const snap of snaps) {
      await this.delete(snap.id);
    }
  }

  // ── 获取快照信息 ──
  get(snapshotId: string): VMSnapshot | null {
    return this.index[snapshotId] ?? null;
  }

  // ── 获取总用量 ──
  getTotalSize(): number {
    return Object.values(this.index).reduce((sum, s) => sum + s.sizeBytes, 0);
  }
}

export const snapshotManager = new SnapshotManager();
