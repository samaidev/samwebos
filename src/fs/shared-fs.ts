/**
 * fs/shared-fs.ts
 * 共享文件系统 — 宿主项目目录 ↔ VM 内挂载点双向同步
 *
 * 实现: 9p 文件系统协议 over MessageChannel
 *   - 宿主侧: 文件操作 → OPFS 读写
 *   - VM 侧: 9p 挂载 → 内核 VFS → 程序透明访问 /workspace
 *   - 双向: 宿主编辑器写文件 → 9p → VM 立刻可见
 *           VM 内编译输出 → 9p → 宿主 OPFS 持久化
 *
 * 权限:
 *   - /workspace: 可读写 (项目文件)
 *   - /workspace/.output: 编译产物, 可读写
 *   - /system (只读): 系统镜像, 不可修改
 */

import type { DirEntry } from '../core/types';
import { opfsRead, opfsWrite, opfsListDir, opfsDelete, opfsRemoveDir } from '../store/opfs';
import { GUEST_WORKSPACE } from '../core/constants';
import { eventBus } from '../core/event-bus';

// ── 文件操作类型 ──
type FSOp =
  | 'read' | 'write' | 'list' | 'delete' | 'mkdir' | 'stat' | 'rename' | 'chmod';

interface FSRequest {
  op: FSOp;
  path: string;
  data?: Uint8Array;
  newPath?: string;
  mode?: number;
}

interface FSResponse {
  ok: boolean;
  data?: Uint8Array;
  entries?: DirEntry[];
  error?: string;
}

// ── 路径映射: VM 路径 ↔ OPFS 路径 ──
function guestToHost(guestPath: string, projectId: string): string {
  // /workspace/index.html → projects/<projectId>/index.html
  if (guestPath.startsWith(GUEST_WORKSPACE)) {
    const rel = guestPath.slice(GUEST_WORKSPACE.length).replace(/^\//, '');
    return `projects/${projectId}/${rel}`;
  }
  // 其他路径不映射 (系统文件)
  return guestPath;
}

function hostToGuest(hostPath: string, projectId: string): string {
  const prefix = `projects/${projectId}/`;
  if (hostPath.startsWith(prefix)) {
    const rel = hostPath.slice(prefix.length);
    return `${GUEST_WORKSPACE}/${rel}`;
  }
  return hostPath;
}

// ── 共享文件系统管理器 ──
export class SharedFS {
  private projectId: string;
  private watchers = new Map<string, Set<(path: string) => void>>();

  constructor(projectId: string) {
    this.projectId = projectId;
  }

  // ── 处理来自 VM 的文件操作请求 ──
  async handleRequest(req: FSRequest): Promise<FSResponse> {
    const hostPath = guestToHost(req.path, this.projectId);

    try {
      switch (req.op) {
        case 'read': {
          const data = await opfsRead(hostPath);
          return { ok: true, data };
        }

        case 'write': {
          if (req.data) {
            await opfsWrite(hostPath, req.data);
            eventBus.emit({ type: 'fs:file-changed', path: req.path });
            this.notifyWatchers(req.path);
          }
          return { ok: true };
        }

        case 'list': {
          const entries = await opfsListDir(hostPath);
          const dirEntries: DirEntry[] = entries.map((name) => ({
            name: name.replace(/\/$/, ''),
            isDir: name.endsWith('/'),
            size: 0,
            mode: 0o755,
            mtime: Date.now(),
          }));
          return { ok: true, entries: dirEntries };
        }

        case 'delete': {
          await opfsDelete(hostPath);
          eventBus.emit({ type: 'fs:file-changed', path: req.path });
          this.notifyWatchers(req.path);
          return { ok: true };
        }

        case 'mkdir': {
          // OPFS 目录在写入文件时自动创建
          await opfsWrite(`${hostPath}/.keep`, new Uint8Array([0]));
          return { ok: true };
        }

        case 'stat': {
          try {
            await opfsRead(hostPath);
            return { ok: true, entries: [{ name: req.path, isDir: false, size: 0, mode: 0o644, mtime: Date.now() }] };
          } catch {
            const entries = await opfsListDir(hostPath);
            if (entries.length > 0) {
              return { ok: true, entries: [{ name: req.path, isDir: true, size: 0, mode: 0o755, mtime: Date.now() }] };
            }
            return { ok: false, error: 'Not found' };
          }
        }

        case 'rename': {
          if (!req.newPath) return { ok: false, error: 'Missing newPath' };
          const data = await opfsRead(hostPath);
          const newHostPath = guestToHost(req.newPath, this.projectId);
          await opfsWrite(newHostPath, data);
          await opfsDelete(hostPath);
          eventBus.emit({ type: 'fs:file-changed', path: req.path });
          eventBus.emit({ type: 'fs:file-changed', path: req.newPath });
          return { ok: true };
        }

        default:
          return { ok: false, error: `Unknown op: ${req.op}` };
      }
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  // ── 文件监听 ──
  watch(path: string, cb: (path: string) => void): () => void {
    if (!this.watchers.has(path)) {
      this.watchers.set(path, new Set());
    }
    this.watchers.get(path)!.add(cb);
    return () => this.watchers.get(path)?.delete(cb);
  }

  private notifyWatchers(path: string): void {
    const set = this.watchers.get(path);
    if (set) {
      for (const cb of set) cb(path);
    }
    // 也通知父目录监听器
    const parts = path.split('/');
    for (let i = parts.length - 1; i > 0; i--) {
      const parent = parts.slice(0, i).join('/');
      const parentSet = this.watchers.get(parent);
      if (parentSet) {
        for (const cb of parentSet) cb(path);
      }
    }
  }

  // ── 宿主侧直接读写 (编辑器使用) ──
  async read(guestPath: string): Promise<Uint8Array> {
    const hostPath = guestToHost(guestPath, this.projectId);
    return opfsRead(hostPath);
  }

  async write(guestPath: string, data: Uint8Array | string): Promise<void> {
    const hostPath = guestToHost(guestPath, this.projectId);
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    await opfsWrite(hostPath, bytes);
    eventBus.emit({ type: 'fs:file-changed', path: guestPath });
    this.notifyWatchers(guestPath);
  }

  async list(guestPath: string): Promise<DirEntry[]> {
    const hostPath = guestToHost(guestPath, this.projectId);
    const entries = await opfsListDir(hostPath);
    return entries.map((name) => ({
      name: name.replace(/\/$/, ''),
      isDir: name.endsWith('/'),
      size: 0,
      mode: 0o755,
      mtime: Date.now(),
    }));
  }

  async delete(guestPath: string): Promise<void> {
    const hostPath = guestToHost(guestPath, this.projectId);
    await opfsDelete(hostPath);
    eventBus.emit({ type: 'fs:file-changed', path: guestPath });
    this.notifyWatchers(guestPath);
  }
}
