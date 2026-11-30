/**
 * store/opfs.ts
 * OPFS (Origin Private File System) 存储层
 * 持久化：基础镜像、项目快照、项目文件、网络日志
 * 使用 Web Worker + 同步访问句柄实现高性能读写
 */

import { StorageError, StorageErrorCode } from '../core/errors';
import { STORAGE_KEYS } from '../core/config';

// ── OPFS 可用性检测 ──
export function isOPFSAvailable(): boolean {
  return 'storage' in navigator && 'getDirectory' in navigator.storage;
}

// ── 获取 OPFS 根目录句柄 ──
async function getRoot(): Promise<FileSystemDirectoryHandle> {
  if (!isOPFSAvailable()) {
    throw new StorageError(
      'OPFS is not available in this browser',
      StorageErrorCode.OPFS_UNAVAILABLE,
    );
  }
  return navigator.storage.getDirectory();
}

// ── 递归创建子目录 ──
async function getDir(
  root: FileSystemDirectoryHandle,
  path: string,
): Promise<FileSystemDirectoryHandle> {
  const parts = path.split('/').filter(Boolean);
  let dir = root;
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part, { create: true });
  }
  return dir;
}

// ── 写文件 ──
export async function opfsWrite(
  path: string,
  data: ArrayBuffer | Blob | Uint8Array,
): Promise<void> {
  const root = await getRoot();
  const parts = path.split('/');
  const fileName = parts.pop()!;
  const dir = await getDir(root, parts.join('/'));

  const fileHandle = await dir.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(data);
  await writable.close();
}

// ── 读文件 ──
export async function opfsRead(path: string): Promise<Uint8Array> {
  const root = await getRoot();
  const parts = path.split('/');
  const fileName = parts.pop()!;
  const dir = await getDir(root, parts.join('/'));

  try {
    const fileHandle = await dir.getFileHandle(fileName);
    const file = await fileHandle.getFile();
    const buf = await file.arrayBuffer();
    return new Uint8Array(buf);
  } catch (e: any) {
    if (e.name === 'NotFoundError') {
      throw new StorageError(`File not found: ${path}`, StorageErrorCode.NOT_FOUND);
    }
    throw e;
  }
}

// ── 读文件为 Blob ──
export async function opfsReadBlob(path: string): Promise<Blob> {
  const root = await getRoot();
  const parts = path.split('/');
  const fileName = parts.pop()!;
  const dir = await getDir(root, parts.join('/'));

  try {
    const fileHandle = await dir.getFileHandle(fileName);
    return await fileHandle.getFile();
  } catch (e: any) {
    if (e.name === 'NotFoundError') {
      throw new StorageError(`File not found: ${path}`, StorageErrorCode.NOT_FOUND);
    }
    throw e;
  }
}

// ── 删除文件 ──
export async function opfsDelete(path: string): Promise<void> {
  const root = await getRoot();
  const parts = path.split('/');
  const fileName = parts.pop()!;
  const dir = await getDir(root, parts.join('/'));
  await dir.removeEntry(fileName).catch(() => {});
}

// ── 列目录 ──
export async function opfsListDir(path: string): Promise<string[]> {
  const root = await getRoot();
  const dir = await getDir(root, path);
  const entries: string[] = [];
  for await (const [name, handle] of dir.entries()) {
    entries.push(handle.kind === 'directory' ? `${name}/` : name);
  }
  return entries;
}

// ── 递归删除目录 ──
export async function opfsRemoveDir(path: string): Promise<void> {
  const root = await getRoot();
  const parts = path.split('/').filter(Boolean);
  if (parts.length === 0) return;
  const name = parts.pop()!;
  const dir = await getDir(root, parts.join('/'));
  await dir.removeEntry(name, { recursive: true }).catch(() => {});
}

// ── 获取存储用量 ──
export async function opfsGetUsage(): Promise<{ usage: number; quota: number }> {
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    return { usage: est.usage ?? 0, quota: est.quota ?? 0 };
  }
  return { usage: 0, quota: 0 };
}

// ── 流式写入大文件 (用于快照) ──
export async function opfsWriteStream(
  path: string,
  stream: ReadableStream<Uint8Array>,
): Promise<void> {
  const root = await getRoot();
  const parts = path.split('/');
  const fileName = parts.pop()!;
  const dir = await getDir(root, parts.join('/'));

  const fileHandle = await dir.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();

  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      await writable.write(value);
    }
  } finally {
    reader.releaseLock();
    await writable.close();
  }
}

// ── KV 存储 (基于 IndexedDB, 用于小数据) ──
import { get, set, del, keys, clear } from 'idb-keyval';

export const kvStore = {
  async get<T>(key: string): Promise<T | undefined> {
    return get<T>(key);
  },
  async set(key: string, value: unknown): Promise<void> {
    return set(key, value);
  },
  async delete(key: string): Promise<void> {
    return del(key);
  },
  async keys(): Promise<string[]> {
    return keys() as Promise<string[]>;
  },
  async clear(): Promise<void> {
    return clear();
  },
};

// ── 项目存储 ──
export const projectStore = {
  async listProjects(): Promise<string[]> {
    const projects = await kvStore.get<string[]>(STORAGE_KEYS.projects);
    return projects ?? [];
  },

  async saveProjectId(id: string): Promise<void> {
    const list = await this.listProjects();
    if (!list.includes(id)) {
      list.push(id);
      await kvStore.set(STORAGE_KEYS.projects, list);
    }
  },

  async removeProjectId(id: string): Promise<void> {
    const list = await this.listProjects();
    await kvStore.set(
      STORAGE_KEYS.projects,
      list.filter((p) => p !== id),
    );
  },
};
