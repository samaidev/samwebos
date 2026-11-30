/**
 * worker/browser-worker.ts
 * Browser Worker — 独立线程处理浏览器帧解码和 Bridge 模式渲染
 *
 * 职责:
 *   - 接收 VM Worker 传来的原始帧数据 (JPEG/PNG)
 *   - 解码为 ImageBitmap → VideoFrame
 *   - Bridge 模式下: 执行宿主侧页面渲染和截图
 *   - DevTools 协议代理
 */

/// <reference lib="webworker" />

interface Msg {
  id?: string;
  type: string;
  payload?: any;
  ok?: boolean;
  data?: any;
  error?: string;
}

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

// ── 帧解码器 ──
class FrameDecoder {
  private canvas: OffscreenCanvas;
  private ctx: OffscreenCanvasRenderingContext2D;
  private frameCount = 0;
  private lastFpsTime = 0;
  private fps = 0;

  constructor(width: number, height: number) {
    this.canvas = new OffscreenCanvas(width, height);
    this.ctx = this.canvas.getContext('2d')!;
  }

  async decodeFrame(frameData: Uint8Array): Promise<ImageBitmap | null> {
    try {
      const blob = new Blob([frameData], { type: 'image/jpeg' });
      const bitmap = await createImageBitmap(blob);
      this.ctx.drawImage(bitmap, 0, 0);
      bitmap.close();

      this.frameCount++;
      const now = performance.now();
      if (now - this.lastFpsTime > 1000) {
        this.fps = this.frameCount;
        this.frameCount = 0;
        this.lastFpsTime = now;
      }

      return null; // 已绘制到 canvas
    } catch (err) {
      console.error('[FrameDecoder] Decode failed:', err);
      return null;
    }
  }

  getCanvas(): OffscreenCanvas {
    return this.canvas;
  }

  getFPS(): number {
    return this.fps;
  }
}

let decoder: FrameDecoder | null = null;

// ── 主消息处理 ──
(self as unknown as Worker).onmessage = async (e: MessageEvent) => {
  const msg = e.data as Msg;
  const { id, type, payload } = msg;

  try {
    switch (type) {
      case 'init':
        decoder = new FrameDecoder(payload.width, payload.height);
        resolve(id!);
        break;

      case 'decode-frame':
        if (decoder) {
          await decoder.decodeFrame(payload.data);
          // 返回 canvas 的 ImageBitmap
          const bitmap = decoder.getCanvas().transferToImageBitmap();
          resolve(id!, bitmap);
        } else {
          reject(id!, 'Decoder not initialized');
        }
        break;

      case 'get-fps':
        resolve(id!, decoder?.getFPS() ?? 0);
        break;

      case 'screenshot':
        if (decoder) {
          const blob = await decoder.getCanvas().convertToBlob({ type: 'image/png' });
          const buf = await blob.arrayBuffer();
          resolve(id!, buf);
        } else {
          reject(id!, 'Decoder not initialized');
        }
        break;

      default:
        if (id) reject(id!, `Unknown type: ${type}`);
    }
  } catch (err) {
    if (id) reject(id!, String(err));
  }
};
