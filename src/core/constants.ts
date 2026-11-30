/**
 * core/constants.ts
 * 系统全局常量
 */

// ── 路径 ──
export const GUEST_WORKSPACE = '/workspace';
export const GUEST_OUTPUT_DIR = '/workspace/.output';
export const GUEST_SYSTEM_DIR = '/system';
export const HOST_PROJECTS_DIR = 'projects';
export const HOST_IMAGES_DIR = 'images';
export const HOST_SNAPSHOTS_DIR = 'snapshots';

// ── 端口 ──
export const PORT_FORWARD_BASE = 9100;
export const PORT_FORWARD_RANGE = 200;

// ── Worker URL ──
export const VM_WORKER_URL = new URL('../worker/vm-worker.ts', import.meta.url);
export const BROWSER_WORKER_URL = new URL('../worker/browser-worker.ts', import.meta.url);

// ── 快照 ──
export const SNAPSHOT_MAGIC = 'WDVM-SNAP';
export const SNAPSHOT_VERSION = 1;
export const MAX_SNAPSHOTS_PER_PROJECT = 20;

// ── 导出包 ──
export const EXPORT_MAGIC = 'WDVM-PKG!';
export const EXPORT_VERSION = 1;

// ── 超时 ──
export const VM_START_TIMEOUT_MS = 60_000;
export const VM_EXEC_TIMEOUT_MS = 30_000;
export const SNAPSHOT_TIMEOUT_MS = 120_000;
export const BROWSER_LAUNCH_TIMEOUT_MS = 15_000;

// ── 帧流 ──
export const FRAME_STREAM_FPS = 15;
export const FRAME_JPEG_QUALITY = 0.7;
export const FRAME_MAX_WIDTH = 1280;
export const FRAME_MAX_HEIGHT = 720;

// ── 9p 文件系统 ──
export const NINEP_TAG = 'wdvm-9p';
export const NINEP_MAX_CACHE = 256 * 1024; // 256KB per file cache

// ── QEMU ──
export const QEMU_BINARY_URL = 'wasm/qemu-system-x86_64.wasm';
export const QEMU_BIOS_URL = 'wasm/bios-256k.bin';
export const QEMU_MEMORY_DEFAULT_MB = 512;
export const QEMU_CPU_CORES_DEFAULT = 1;

// ── 浏览器 ──
export const VBROWSER_BIN = '/usr/bin/vbrowser';
export const VBROWSER_SOCKET = '/tmp/vbrowser.sock';
export const VBROWSER_FRAME_PORT = 9876;
