/**
 * core/types.ts
 * 全局类型定义 — VM Provider 接口、虚拟浏览器接口、网络策略、快照、文件系统
 * 这是整个系统的契约层，上层 UI 和下层实现都依赖这些类型。
 */

// ============================================================================
// VM Provider 核心接口
// ============================================================================

export type VMState =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'paused'
  | 'snapshotting'
  | 'restoring'
  | 'error';

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  signal?: string;
  durationMs: number;
}

export interface VMResourceInfo {
  cpuUsage: number;       // 0..1
  memUsageMB: number;
  diskUsageMB: number;
  uptimeMs: number;
}

export interface VMSnapshot {
  id: string;
  projectId: string;
  createdAt: number;
  label?: string;
  sizeBytes: number;
  vmState: VMState;
  metadata: SnapshotMetadata;
}

export interface SnapshotMetadata {
  openTabs?: BrowserTabState[];
  runningProcesses?: ProcessInfo[];
  mountedPaths?: string[];
  networkPolicy?: NetworkPolicy;
  browserMode?: BrowserMode;
}

export interface ProcessInfo {
  pid: number;
  name: string;
  cmd: string;
  cpuPercent: number;
  memMB: number;
}

// ============================================================================
// VMProvider — 模拟器抽象层（可插拔）
// ============================================================================

export interface VMProvider {
  // ── 生命周期 ──
  start(): Promise<void>;
  pause(): void;
  resume(): void;
  destroy(): Promise<void>;

  // ── 快照 ──
  saveSnapshot(): Promise<Blob>;
  restoreSnapshot(data: Blob): Promise<void>;

  // ── 文件系统 ──
  mountWorkspace(hostPath: string, guestPath: string): void;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
  listDir(path: string): Promise<DirEntry[]>;

  // ── 网络 ──
  setNetworkPolicy(policy: NetworkPolicy): void;
  forwardPort(guestPort: number): PortForwardResult;
  unforwardPort(guestPort: number): void;

  // ── 执行 ──
  exec(cmd: string): Promise<ExecResult>;
  execInteractive(cmd: string): Promise<PTYSession>;

  // ── 系统浏览器（新增）──
  hasSystemBrowser(): boolean;
  launchSystemBrowser(): Promise<VirtualBrowserHandle>;

  // ── 状态 ──
  getState(): VMState;
  getResourceInfo(): VMResourceInfo;
}

export interface DirEntry {
  name: string;
  isDir: boolean;
  size: number;
  mode: number;
  mtime: number;
}

export interface PortForwardResult {
  guestPort: number;
  localUrl: string;       // e.g. http://127.0.0.1:0 (assigned by host)
  publicUrl?: string;     // if tunnel enabled
  status: 'active' | 'error';
}

export interface PTYSession {
  id: string;
  write(data: string | Uint8Array): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(cb: (data: string) => void): void;
  onExit(cb: (code: number) => void): void;
}

// ============================================================================
// 网络策略
// ============================================================================

export interface NetworkPolicy {
  allowOutbound: boolean;
  allowList: string[];      // domain glob patterns, e.g. ["*.example.com", "registry.alpinelinux.org"]
  denyList: string[];
  auditLog: boolean;
  maxConnections: number;
}

export interface NetworkLogEntry {
  id: string;
  timestamp: number;
  direction: 'inbound' | 'outbound';
  protocol: 'tcp' | 'udp' | 'http' | 'https';
  source: string;
  destination: string;
  port: number;
  action: 'allowed' | 'denied';
  reason?: string;
  bytesTransferred?: number;
}

// ============================================================================
// 虚拟浏览器引擎
// ============================================================================

export type BrowserMode = 'native' | 'bridge';

export type BrowserEngine =
  | 'webkit'      // WPE-WebKit (方案 A 首选)
  | 'servo'       // Servo 裁剪版
  | 'bridge';     // 宿主引擎映射代理 (方案 B)

export interface BrowserConfig {
  mode: BrowserMode;
  engine: BrowserEngine;
  enableDevTools: boolean;
  enableJavaScript: boolean;
  enableNetworkCapture: boolean;
  viewportWidth: number;
  viewportHeight: number;
  scaleFactor: number;
  maxTabs: number;
  renderFrameRate: number;   // fps for frame streaming
  enableFrameStream: boolean; // false = headless, no display
}

export interface BrowserTabState {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  history: string[];
  historyIndex: number;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface VirtualBrowserHandle {
  // ── 标签页管理 ──
  openUrl(url: string): Promise<void>;
  newTab(url?: string): Promise<string>;  // returns tabId
  closeTab(tabId: string): void;
  getTabs(): BrowserTabState[];
  switchTab(tabId: string): void;

  // ── 导航 ──
  goBack(): void;
  goForward(): void;
  reload(): void;
  stopLoading(): void;

  // ── 输入桥 ──
  sendInput(event: BrowserInputEvent): void;

  // ── 画面 ──
  captureScreenshot(): Promise<Blob>;
  getFrameStream(): ReadableStream<VideoFrame> | null;

  // ── 开发者工具 ──
  openDevTools(): void;
  getConsoleLog(): ConsoleEntry[];
  getNetworkLog(): NetworkEntry[];
  evaluateJS(expression: string): Promise<string>;

  // ── 生命周期 ──
  close(): void;
  getState(): BrowserTabState[];
}

export interface BrowserInputEvent {
  type: 'mouse' | 'keyboard' | 'scroll' | 'touch';
  // mouse
  x?: number;
  y?: number;
  button?: 'left' | 'right' | 'middle';
  clickCount?: number;
  // keyboard
  key?: string;
  code?: string;
  modifiers?: {
    ctrl?: boolean;
    shift?: boolean;
    alt?: boolean;
    meta?: boolean;
  };
  // scroll
  deltaX?: number;
  deltaY?: number;
}

export interface ConsoleEntry {
  level: 'log' | 'info' | 'warn' | 'error' | 'debug';
  message: string;
  source: string;
  line: number;
  timestamp: number;
}

export interface NetworkEntry {
  id: string;
  url: string;
  method: string;
  status: number;
  statusText: string;
  mimeType: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  timing: {
    queued: number;
    sent: number;
    received: number;
    total: number;
  };
  size: {
    request: number;
    response: number;
  };
}

// ============================================================================
// 项目 & 打包
// ============================================================================

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  vmConfig: VMConfig;
  browserConfig: BrowserConfig;
  networkPolicy: NetworkPolicy;
  snapshotId?: string;
}

export interface VMConfig {
  cpuCores: number;
  memoryMB: number;
  diskMB: number;
  imageId: string;          // e.g. "alpine-base-v1" or "alpine-browser-v1"
  fullOsBrowser: boolean;   // true = 打包内置浏览器
  enableWASI: boolean;
  idleTimeoutMs: number;    // auto-pause threshold
}

export interface ExportPackage {
  version: string;
  projectId: string;
  projectName: string;
  createdAt: number;
  files: ExportFileEntry[];
  binaries: ExportBinaryEntry[];
  vmSnapshotId?: string;
  browserSession?: BrowserTabState[];
  environment: {
    os: string;
    arch: string;
    libc: string;
    goVersion?: string;
    pythonVersion?: string;
    gccVersion?: string;
  };
  readme: string;
}

export interface ExportFileEntry {
  path: string;
  size: number;
  mode: number;
  hash: string;
}

export interface ExportBinaryEntry {
  path: string;
  size: number;
  arch: string;
  entrypoint: string;
  hash: string;
  static: boolean;
}

// ============================================================================
// 事件总线
// ============================================================================

export type AppEvent =
  | { type: 'vm:state-change'; state: VMState }
  | { type: 'vm:resource'; info: VMResourceInfo }
  | { type: 'vm:exec-complete'; result: ExecResult }
  | { type: 'net:log'; entry: NetworkLogEntry }
  | { type: 'net:policy-change'; policy: NetworkPolicy }
  | { type: 'browser:tab-opened'; tab: BrowserTabState }
  | { type: 'browser:tab-closed'; tabId: string }
  | { type: 'browser:tab-updated'; tab: BrowserTabState }
  | { type: 'browser:console'; entry: ConsoleEntry }
  | { type: 'browser:network'; entry: NetworkEntry }
  | { type: 'browser:frame'; frameId: number }
  | { type: 'snapshot:saved'; snapshot: VMSnapshot }
  | { type: 'snapshot:restored'; snapshotId: string }
  | { type: 'fs:file-changed'; path: string }
  | { type: 'project:created'; project: Project }
  | { type: 'project:exported'; pkg: ExportPackage };

export interface EventBus {
  on<T extends AppEvent['type']>(
    type: T,
    cb: (event: Extract<AppEvent, { type: T }>) => void
  ): () => void;
  emit(event: AppEvent): void;
  offAll(): void;
}
