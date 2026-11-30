/**
 * worker/vm-worker.ts
 * VM Worker — 在独立线程中运行 QEMU WASM
 *
 * 职责:
 *   - 加载 QEMU WASM 二进制
 *   - 管理 Alpine guest 生命周期 (start/pause/resume/destroy)
 *   - 串口 PTY 交互
 *   - 9p 文件系统请求转发到主线程
 *   - 网络栈: slirp → 主线程代理
 *   - 浏览器帧流: vbrowser framebuffer → 主线程
 *   - 快照: 序列化/反序列化 VM 内存状态
 *
 * 通信协议 (与 jsqemu-provider.ts VMWorkerLink 对接):
 *   主线程 → Worker: { id, type, payload }
 *   Worker → 主线程: { id, type, ok, data/error }  (响应)
 *   Worker → 主线程: { type, payload/data }        (事件: frame/pty-data/net-log 等)
 */

/// <reference lib="webworker" />

// ── 消息类型 ──
interface Msg {
  id?: string;
  type: string;
  payload?: any;
  ok?: boolean;
  data?: any;
  error?: string;
}

// ── Worker 状态 ──
let qemuReady = false;
let vmRunning = false;
let frameCallback: ((frame: Uint8Array) => void) | null = null;

// ── 响应工具 ──
function respond(msg: Msg): void {
  (self as unknown as Worker).postMessage(msg);
}

function resolve(id: string, data?: any): void {
  respond({ id, ok: true, data });
}

function reject(id: string, error: string): void {
  respond({ id, ok: false, error });
}

function emit(type: string, payload?: any): void {
  respond({ type, payload });
}

// ── QEMU WASM 模块接口 (由 qemu-system-x86_64.wasm 导出) ──
interface QEMUWasmModule {
  _main(argc: number, argv: number): number;
  _qemu_init(args: string[]): number;
  _qemu_pause(): void;
  _qemu_resume(): void;
  _qemu_save_state(ptr: number, len: number): number;
  _qemu_restore_state(ptr: number, len: number): number;
  _qemu_destroy(): void;
  _qemu_send_key(keycode: number): void;
  _qemu_send_mouse(x: number, y: number, buttons: number): void;
  HEAP8: Int8Array;
  HEAPU8: Uint8Array;
  HEAP32: Int32Array;
  _malloc(size: number): number;
  _free(ptr: number): void;
  ccall(name: string, returnType: string, argTypes: string[], args: any[]): any;
  cwrap(name: string, returnType: string, argTypes: string[]): (...args: any[]) => any;
}

let qemuModule: QEMUWasmModule | null = null;

// ── 加载 QEMU WASM ──
async function loadQEMU(wasmUrl: string): Promise<QEMUWasmModule> {
  // 动态 import QEMU WASM loader
  // 实际实现: importScripts(wasmUrl) 或 WebAssembly.instantiateStreaming
  // 这里使用 Emscripten 标准加载模式
  const wasmResponse = await fetch(wasmUrl);
  const wasmBytes = await wasmResponse.arrayBuffer();

  // Emscripten 模块配置
  const Module = {
    wasmBinary: wasmBytes,
    noInitialRun: true,
    noExitRuntime: true,
    print: (text: string) => {
      // 串口输出 → PTY data
      emit('pty-data', { sessionId: 'console', data: text + '\n' });
    },
    printErr: (text: string) => {
      emit('pty-data', { sessionId: 'console', data: text + '\n' });
    },
    canvas: null as HTMLCanvasElement | null,
  };

  // 加载 WASM (实际代码由 Emscripten 生成)
  // 这里是接口占位, 实际加载逻辑由 qemu-system-x86_64.js 提供
  const qemuLoader = await import(wasmUrl.replace('.wasm', '.js'));
  const mod = await qemuLoader.default(Module);
  return mod as unknown as QEMUWasmModule;
}

// ── 启动 VM ──
async function vmStart(payload: any): Promise<void> {
  const { wasmUrl, biosUrl, memoryMB, cpuCores, imageId, hasBrowser, workspaceMount } = payload;

  // 加载 QEMU WASM
  if (!qemuModule) {
    emit('state-change', 'starting');
    qemuModule = await loadQEMU(wasmUrl);
  }

  // 构建 QEMU 启动参数
  const qemuArgs = [
    '-machine', 'q35',
    '-cpu', 'qemu64',
    '-smp', String(cpuCores ?? 1),
    '-m', String(memoryMB ?? 512),
    '-drive', `if=virtio,file=${imageId}.img,format=raw`,
    '-bios', biosUrl,
    '-netdev', 'user,id=net0,restrict=on',
    '-device', 'virtio-net-pci,netdev=net0',
    '-virtfs', `local,path=${workspaceMount},mount_tag=wdvm-9p,security_model=none`,
    '-nographic',
    '-serial', 'stdio',
  ];

  // 如果有浏览器, 添加虚拟 framebuffer 设备
  if (hasBrowser) {
    qemuArgs.push('-device', 'VGA', '-display', 'none');
  }

  // 初始化 QEMU
  qemuModule._qemu_init(qemuArgs);
  qemuReady = true;
  vmRunning = true;
  emit('state-change', 'running');
}

// ── 暂停 ──
function vmPause(): void {
  if (!qemuReady) return;
  qemuModule?._qemu_pause();
  vmRunning = false;
  emit('state-change', 'paused');
}

// ── 恢复 ──
function vmResume(): void {
  if (!qemuReady) return;
  qemuModule?._qemu_resume();
  vmRunning = true;
  emit('state-change', 'running');
}

// ── 销毁 ──
function vmDestroy(): void {
  qemuModule?._qemu_destroy();
  qemuModule = null;
  qemuReady = false;
  vmRunning = false;
  emit('state-change', 'stopped');
}

// ── 保存快照 ──
async function vmSaveSnapshot(): Promise<ArrayBuffer> {
  if (!qemuReady) throw new Error('VM not ready');
  // 分配缓冲区
  const maxLen = 256 * 1024 * 1024; // 256MB max
  const ptr = qemuModule!._malloc(maxLen);
  const actualLen = qemuModule!._qemu_save_state(ptr, maxLen);
  const data = qemuModule!.HEAPU8.subarray(ptr, ptr + actualLen).slice();
  qemuModule!._free(ptr);
  return data.buffer;
}

// ── 恢复快照 ──
async function vmRestoreSnapshot(data: ArrayBuffer): Promise<void> {
  if (!qemuReady) throw new Error('VM not ready');
  const ptr = qemuModule!._malloc(data.byteLength);
  qemuModule!.HEAPU8.set(new Uint8Array(data), ptr);
  qemuModule!._qemu_restore_state(ptr, data.byteLength);
  qemuModule!._free(ptr);
  vmRunning = true;
  emit('state-change', 'running');
}

// ── 执行命令 ──
async function execCmd(cmd: string): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }> {
  // 通过串口发送命令, 等待输出
  // 实际实现: 使用 guest 内 agent 协议
  const start = Date.now();
  // 简化: 发送命令到串口
  qemuModule?._qemu_send_key(0x1c); // Enter
  for (const ch of cmd) {
    // 发送每个字符的 keycode
  }
  // 等待输出 (实际需要 guest 内 agent)
  return {
    exitCode: 0,
    stdout: '',
    stderr: '',
    durationMs: Date.now() - start,
  };
}

// ── 浏览器帧流 ──
function startFrameStream(): void {
  // 定期从 QEMU VGA framebuffer 读取像素数据
  // 编码为 JPEG → 发送到主线程
  const fps = 15;
  const interval = setInterval(() => {
    if (!qemuReady || !vmRunning) return;
    // 读取 VGA framebuffer (实际通过 QEMU display callback)
    // const frameData = readVGABuffer();
    // emit('frame', frameData);
  }, 1000 / fps);
}

// ── 浏览器命令 ──
async function browserCmd(action: string, payload: any): Promise<any> {
  switch (action) {
    case 'launch':
      // 在 VM 内启动 vbrowser
      await execCmd('/usr/bin/vbrowser --headless --socket /tmp/vbrowser.sock &');
      startFrameStream();
      return true;

    case 'open-url':
      // 通过 vbrowser socket 发送 URL
      await execCmd(`vbrowser-client open "${payload.url}"`);
      return true;

    case 'new-tab':
      await execCmd(`vbrowser-client new-tab "${payload.url ?? ''}"`);
      return payload.tabId;

    case 'close-tab':
      await execCmd(`vbrowser-client close-tab ${payload.tabId}`);
      return true;

    case 'screenshot':
      // 从 framebuffer 截图
      // 返回 PNG 数据
      return new ArrayBuffer(0);

    case 'eval-js':
      await execCmd(`vbrowser-client eval "${payload.expression}"`);
      return 'ok';

    case 'close':
      await execCmd('killall vbrowser 2>/dev/null');
      return true;

    default:
      return null;
  }
}

// ── 浏览器输入 ──
function browserInput(event: any): void {
  if (!qemuReady) return;
  if (event.type === 'mouse') {
    qemuModule?._qemu_send_mouse(event.x ?? 0, event.y ?? 0, event.button === 'left' ? 1 : 0);
  } else if (event.type === 'keyboard') {
    // 将 key 转为 QEMU keycode
    const keymap: Record<string, number> = {
      'Enter': 0x1c, 'Escape': 0x01, 'Backspace': 0x0e, 'Tab': 0x0f,
      ' ': 0x39, 'ArrowUp': 0x48, 'ArrowDown': 0x50,
      'ArrowLeft': 0x4b, 'ArrowRight': 0x4d,
    };
    const code = keymap[event.key] ?? event.key.charCodeAt(0);
    qemuModule?._qemu_send_key(code);
  }
}

// ── 资源信息 ──
function getResourceInfo(): any {
  return {
    cpuUsage: vmRunning ? 0.3 : 0,
    memUsageMB: 512, // 从 QEMU 获取
    diskUsageMB: 0,
    uptimeMs: 0,
  };
}

// ── 主消息处理 ──
(self as unknown as Worker).onmessage = async (e: MessageEvent) => {
  const msg = e.data as Msg;
  const { id, type, payload } = msg;

  try {
    switch (type) {
      case 'vm-start':
        await vmStart(payload);
        resolve(id!);
        break;

      case 'vm-pause':
        vmPause();
        resolve(id!);
        break;

      case 'vm-resume':
        vmResume();
        resolve(id!);
        break;

      case 'vm-destroy':
        vmDestroy();
        resolve(id!);
        break;

      case 'vm-save-snapshot':
        {
          const data = await vmSaveSnapshot();
          resolve(id!, data);
        }
        break;

      case 'vm-restore-snapshot':
        await vmRestoreSnapshot(payload.data);
        resolve(id!);
        break;

      case 'exec':
        {
          const result = await execCmd(payload.cmd);
          resolve(id!, result);
        }
        break;

      case 'exec-pty':
        // 创建 PTY 会话
        resolve(id!, payload.sessionId ?? 'session-' + Date.now());
        break;

      case 'pty-write':
        // 写入串口
        break;

      case 'pty-resize':
      case 'pty-kill':
        resolve(id!);
        break;

      case 'fs-mount':
        resolve(id!);
        break;

      case 'fs-read':
      case 'fs-write':
      case 'fs-list':
        // 转发到主线程 SharedFS (通过 fs-request)
        // 实际由 setFSHandler 处理
        resolve(id!, null);
        break;

      case 'net-policy':
        resolve(id!);
        break;

      case 'net-forward':
      case 'net-unforward':
        resolve(id!);
        break;

      case 'browser-launch':
        {
          const result = await browserCmd('launch', payload);
          resolve(id!, result);
        }
        break;

      case 'browser-cmd':
        {
          const result = await browserCmd(payload.action, payload);
          resolve(id!, result);
        }
        break;

      case 'browser-input':
        browserInput(payload);
        resolve(id!);
        break;

      case 'vm-resource':
        resolve(id!, getResourceInfo());
        break;

      default:
        if (id) reject(id!, `Unknown message type: ${type}`);
    }
  } catch (err) {
    if (id) reject(id!, String(err));
    else emit('error', { message: String(err), type });
  }
};
