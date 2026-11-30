/**
 * core/errors.ts
 * 统一错误类型 — 5 大类: VM / Network / Browser / Storage / Snapshot
 * 每类带枚举码, 便于上层精准处理
 */

// ── VM 错误 ──
export enum VMErrorCode {
  NOT_STARTED = 'VM_NOT_STARTED',
  ALREADY_RUNNING = 'VM_ALREADY_RUNNING',
  START_FAILED = 'VM_START_FAILED',
  EXEC_TIMEOUT = 'VM_EXEC_TIMEOUT',
  WORKER_DEAD = 'VM_WORKER_DEAD',
  IMAGE_NOT_FOUND = 'VM_IMAGE_NOT_FOUND',
  SNAPSHOT_FAILED = 'VM_SNAPSHOT_FAILED',
  RESTORE_FAILED = 'VM_RESTORE_FAILED',
}

export class VMError extends Error {
  code: VMErrorCode;
  cause?: unknown;
  constructor(message: string, code: VMErrorCode, cause?: unknown) {
    super(message);
    this.name = 'VMError';
    this.code = code;
    this.cause = cause;
  }
}

// ── 网络错误 ──
export enum NetworkErrorCode {
  POLICY_DENIED = 'NET_POLICY_DENIED',
  PORT_IN_USE = 'NET_PORT_IN_USE',
  BRIDGE_ERROR = 'NET_BRIDGE_ERROR',
  TUNNEL_FAILED = 'NET_TUNNEL_FAILED',
}

export class NetworkError extends Error {
  code: NetworkErrorCode;
  constructor(message: string, code: NetworkErrorCode) {
    super(message);
    this.name = 'NetworkError';
    this.code = code;
  }
}

// ── 浏览器错误 ──
export enum BrowserErrorCode {
  LAUNCH_FAILED = 'BROWSER_LAUNCH_FAILED',
  NOT_AVAILABLE = 'BROWSER_NOT_AVAILABLE',
  TAB_LIMIT = 'BROWSER_TAB_LIMIT',
  NAVIGATION_FAILED = 'BROWSER_NAVIGATION_FAILED',
  EVAL_FAILED = 'BROWSER_EVAL_FAILED',
}

export class BrowserError extends Error {
  code: BrowserErrorCode;
  cause?: unknown;
  constructor(message: string, code: BrowserErrorCode, cause?: unknown) {
    super(message);
    this.name = 'BrowserError';
    this.code = code;
    this.cause = cause;
  }
}

// ── 存储错误 ──
export enum StorageErrorCode {
  OPFS_UNAVAILABLE = 'STORAGE_OPFS_UNAVAILABLE',
  NOT_FOUND = 'STORAGE_NOT_FOUND',
  QUOTA_EXCEEDED = 'STORAGE_QUOTA_EXCEEDED',
  WRITE_FAILED = 'STORAGE_WRITE_FAILED',
}

export class StorageError extends Error {
  code: StorageErrorCode;
  constructor(message: string, code: StorageErrorCode) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
  }
}

// ── 快照错误 ──
export enum SnapshotErrorCode {
  CORRUPTED = 'SNAPSHOT_CORRUPTED',
  VERSION_MISMATCH = 'SNAPSHOT_VERSION_MISMATCH',
  SAVE_FAILED = 'SNAPSHOT_SAVE_FAILED',
  RESTORE_FAILED = 'SNAPSHOT_RESTORE_FAILED',
}

export class SnapshotError extends Error {
  code: SnapshotErrorCode;
  constructor(message: string, code: SnapshotErrorCode) {
    super(message);
    this.name = 'SnapshotError';
    this.code = code;
  }
}
