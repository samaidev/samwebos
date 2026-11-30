/**
 * net/port-proxy.ts
 * 端口代理 — 将宿主端口请求转发到 VM 内部服务
 * 用于预览: VM 监听 127.0.0.1:xxxx → 工作台代理 → 页面预览
 *
 * 实现: Service Worker fetch 拦截 + MessageChannel 转发到 VM Worker
 */

import type { PortForwardResult } from '../core/types';
import { networkBridge } from './network-bridge';

// ── 端口代理映射表 ──
interface ProxyEntry {
  guestPort: number;
  hostPort: number;
  localUrl: string;
  fetchHandler: (req: Request) => Promise<Response>;
}

class PortProxy {
  private entries = new Map<number, ProxyEntry>(); // hostPort → entry

  // ── 注册端口转发 ──
  register(guestPort: number): PortForwardResult {
    // 检查是否已注册
    for (const entry of this.entries.values()) {
      if (entry.guestPort === guestPort) {
        return {
          guestPort,
          localUrl: entry.localUrl,
          status: 'active',
        };
      }
    }

    // 通过 networkBridge 分配端口
    const result = networkBridge.forwardPort(guestPort);

    const entry: ProxyEntry = {
      guestPort,
      hostPort: 0, // 实际由 Service Worker 拦截
      localUrl: result.localUrl,
      fetchHandler: async (req: Request) => {
        return this.forwardRequest(guestPort, req);
      },
    };

    // 从 URL 提取端口
    const portMatch = result.localUrl.match(/:(\d+)$/);
    if (portMatch) {
      entry.hostPort = parseInt(portMatch[1], 10);
      this.entries.set(entry.hostPort, entry);
    }

    return result;
  }

  // ── 取消注册 ──
  unregister(guestPort: number): void {
    for (const [hostPort, entry] of this.entries) {
      if (entry.guestPort === guestPort) {
        this.entries.delete(hostPort);
        networkBridge.unforwardPort(guestPort);
        return;
      }
    }
  }

  // ── 转发 HTTP 请求到 VM ──
  private async forwardRequest(guestPort: number, req: Request): Promise<Response> {
    const url = new URL(req.url);

    // 检查网络策略
    const check = networkBridge.checkOutbound(`http://127.0.0.1:${guestPort}`, guestPort);
    if (!check.allowed) {
      networkBridge.log({
        direction: 'inbound',
        protocol: 'http',
        source: url.host,
        destination: `127.0.0.1:${guestPort}`,
        port: guestPort,
        action: 'denied',
        reason: check.reason,
      });
      return new Response('Forbidden by network policy', { status: 403 });
    }

    // 构造 VM 内部 URL
    const vmUrl = `http://127.0.0.1:${guestPort}${url.pathname}${url.search}`;

    try {
      // 通过 VM Worker 转发请求
      // 实际实现: 通过 MessageChannel 发送到 VM Worker → slirp → guest
      const response = await fetch(vmUrl, {
        method: req.method,
        headers: req.headers,
        body: req.method !== 'GET' && req.method !== 'HEAD' ? await req.blob() : undefined,
      });

      networkBridge.log({
        direction: 'inbound',
        protocol: 'http',
        source: url.host,
        destination: `127.0.0.1:${guestPort}`,
        port: guestPort,
        action: 'allowed',
        bytesTransferred: Number(response.headers.get('content-length') ?? 0),
      });

      return response;
    } catch (err) {
      networkBridge.log({
        direction: 'inbound',
        protocol: 'http',
        source: url.host,
        destination: `127.0.0.1:${guestPort}`,
        port: guestPort,
        action: 'denied',
        reason: `Connection failed: ${err}`,
      });

      return new Response(`Failed to connect to VM port ${guestPort}: ${err}`, {
        status: 502,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
  }

  // ── 获取所有转发 ──
  getForwards(): { guestPort: number; localUrl: string }[] {
    return Array.from(this.entries.values()).map((e) => ({
      guestPort: e.guestPort,
      localUrl: e.localUrl,
    }));
  }

  // ── 获取 fetch 处理器 (供 Service Worker 使用) ──
  getFetchHandler(hostPort: number): ((req: Request) => Promise<Response>) | null {
    return this.entries.get(hostPort)?.fetchHandler ?? null;
  }

  // ── 清除所有 ──
  clear(): void {
    this.entries.clear();
  }
}

export const portProxy = new PortProxy();
