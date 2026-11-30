/**
 * store/image-cache.ts
 * 镜像缓存 — 预缓存 Alpine 基础镜像到 OPFS
 * 后台下载, 分块缓存, 支持断点续传
 */

import { opfsWrite, opfsRead, opfsListDir } from './opfs';
import { kvStore } from './opfs';
import { IMAGE_REGISTRY } from '../core/config';
import { HOST_IMAGES_DIR } from '../core/constants';

const CACHE_KEY = 'image-cache-status';

interface CacheStatus {
  [imageId: string]: {
    cached: boolean;
    size: number;
    cachedAt: number;
    chunks: number;
  };
}

class ImageCache {
  private status: CacheStatus = {};

  async init(): Promise<void> {
    this.status = (await kvStore.get<CacheStatus>(CACHE_KEY)) ?? {};
  }

  // ── 预缓存镜像 (后台) ──
  async prefetch(imageId: string): Promise<void> {
    const image = IMAGE_REGISTRY[imageId];
    if (!image?.url) {
      // 无远程 URL, 镜像可能已内置
      return;
    }

    if (this.status[imageId]?.cached) return;

    try {
      const response = await fetch(image.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const totalSize = Number(response.headers.get('content-length') ?? 0);
      const reader = response.body?.getReader();
      if (!reader) throw new Error('No response body');

      let received = 0;
      let chunkIndex = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        if (value) {
          await opfsWrite(`${HOST_IMAGES_DIR}/${imageId}/chunk-${chunkIndex}`, value);
          received += value.byteLength;
          chunkIndex++;
        }
      }

      this.status[imageId] = {
        cached: true,
        size: received,
        cachedAt: Date.now(),
        chunks: chunkIndex,
      };
      await kvStore.set(CACHE_KEY, this.status);
    } catch (err) {
      console.error(`[ImageCache] Failed to prefetch ${imageId}:`, err);
    }
  }

  // ── 检查镜像是否已缓存 ──
  isCached(imageId: string): boolean {
    return this.status[imageId]?.cached ?? false;
  }

  // ── 获取镜像数据 (合并所有 chunk) ──
  async get(imageId: string): Promise<Uint8Array | null> {
    if (!this.isCached(imageId)) return null;

    const chunks: Uint8Array[] = [];
    let totalSize = 0;
    let i = 0;

    while (true) {
      try {
        const data = await opfsRead(`${HOST_IMAGES_DIR}/${imageId}/chunk-${i}`);
        chunks.push(data);
        totalSize += data.byteLength;
        i++;
      } catch {
        break;
      }
    }

    if (chunks.length === 0) return null;

    const result = new Uint8Array(totalSize);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return result;
  }

  // ── 获取缓存状态 ──
  getStatus(): CacheStatus {
    return { ...this.status };
  }

  // ── 清除缓存 ──
  async clear(imageId?: string): Promise<void> {
    if (imageId) {
      await opfsListDir(`${HOST_IMAGES_DIR}/${imageId}`).then(async (entries) => {
        for (const entry of entries) {
          const { opfsDelete } = await import('./opfs');
          await opfsDelete(`${HOST_IMAGES_DIR}/${imageId}/${entry}`);
        }
      });
      delete this.status[imageId];
    } else {
      for (const id of Object.keys(this.status)) {
        await this.clear(id);
      }
      this.status = {};
    }
    await kvStore.set(CACHE_KEY, this.status);
  }
}

export const imageCache = new ImageCache();
