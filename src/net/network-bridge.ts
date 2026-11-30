/**
 * net/network-bridge.ts
 * 网络桥 — 端口转发、出站策略、审计日志
 * VM 内部网络 → 桥驱动 → WebTransport 中继 (出站)
 * VM 环回端口 → 宿主代理 (预览)
 */

import type { NetworkPolicy, NetworkLogEntry, PortForwardResult } from '../core/types';
import { NetworkError, NetworkErrorCode } from '../core/errors';
import { eventBus } from '../core/event-bus';
import { PORT_FORWARD_BASE, PORT_FORWARD_RANGE } from '../core/constants';
import { DEFAULT_NETWORK_POLICY } from '../core/config';
import { nanoid } from 'nanoid';

// ── 端口转发条目 ──
interface PortForwardEntry {
  guestPort: number;
  hostPort: number;
  localUrl: string;
  publicUrl?: string;
  status: 'active' | 'error';
  createdAt: number;
  connections: number;
}

// ── 域名匹配工具 ──
function matchDomain(domain: string, pattern: string): boolean {
  // 支持 glob: *.example.com
  if (pattern === '*') return true;
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1); // .example.com
    return domain.endsWith(suffix) || domain === pattern.slice(2);
  }
  return domain === pattern;
}

class NetworkBridge {
  private policy: NetworkPolicy = { ...DEFAULT_NETWORK_POLICY };
  private forwards = new Map<number, PortForwardEntry>();
  private logs: NetworkLogEntry[] = [];
  private maxLogs = 500;
  private portCounter = PORT_FORWARD_BASE;

  // ── 设置网络策略 ──
  setPolicy(policy: NetworkPolicy): void {
    this.policy = policy;
    eventBus.emit({ type: 'net:policy-change', policy });
  }

  getPolicy(): NetworkPolicy {
    return { ...this.policy };
  }

  // ── 检查出站是否允许 ──
  checkOutbound(destination: string, port: number): { allowed: boolean; reason?: string } {
    if (!this.policy.allowOutbound) {
      return { allowed: false, reason: 'Outbound traffic is disabled by policy' };
    }

    // 提取域名
    let domain = destination;
    if (domain.startsWith('http://') || domain.startsWith('https://')) {
      try {
        domain = new URL(destination).hostname;
      } catch {
        // keep raw
      }
    }

    // 检查 deny list
    for (const pattern of this.policy.denyList) {
      if (matchDomain(domain, pattern)) {
        return { allowed: false, reason: `Domain matched deny rule: ${pattern}` };
      }
    }

    // 检查 allow list (空列表 = allow all if outbound enabled)
    if (this.policy.allowList.length > 0) {
      const matched = this.policy.allowList.some((p) => matchDomain(domain, p));
      if (!matched) {
        return { allowed: false, reason: `Domain not in allow list: ${domain}` };
      }
    }

    // 检查连接数
    let activeConns = 0;
    for (const f of this.forwards.values()) {
      activeConns += f.connections;
    }
    if (activeConns >= this.policy.maxConnections) {
      return { allowed: false, reason: 'Max connections reached' };
    }

    return { allowed: true };
  }

  // ── 端口转发 ──
  forwardPort(guestPort: number): PortForwardResult {
    // 检查是否已转发
    const existing = this.forwards.get(guestPort);
    if (existing) {
      return {
        guestPort,
        localUrl: existing.localUrl,
        publicUrl: existing.publicUrl,
        status: existing.status,
      };
    }

    // 分配宿主端口
    const hostPort = this.portCounter++;
    if (this.portCounter >= PORT_FORWARD_BASE + PORT_FORWARD_RANGE) {
      this.portCounter = PORT_FORWARD_BASE;
    }

    const localUrl = `http://127.0.0.1:${hostPort}`;
    const entry: PortForwardEntry = {
      guestPort,
      hostPort,
      localUrl,
      status: 'active',
      createdAt: Date.now(),
      connections: 0,
    };

    this.forwards.set(guestPort, entry);

    return {
      guestPort,
      localUrl,
      status: 'active',
    };
  }

  // ── 取消端口转发 ──
  unforwardPort(guestPort: number): void {
    this.forwards.delete(guestPort);
  }

  // ── 获取所有转发 ──
  getForwards(): PortForwardEntry[] {
    return Array.from(this.forwards.values());
  }

  // ── 记录网络日志 ──
  log(entry: Omit<NetworkLogEntry, 'id' | 'timestamp'>): void {
    if (!this.policy.auditLog) return;

    const full: NetworkLogEntry = {
      ...entry,
      id: nanoid(12),
      timestamp: Date.now(),
    };

    this.logs.unshift(full);
    if (this.logs.length > this.maxLogs) {
      this.logs = this.logs.slice(0, this.maxLogs);
    }

    eventBus.emit({ type: 'net:log', entry: full });
  }

  // ── 获取日志 ──
  getLogs(): NetworkLogEntry[] {
    return [...this.logs];
  }

  // ── 清空日志 ──
  clearLogs(): void {
    this.logs = [];
  }

  // ── 重置 ──
  reset(): void {
    this.forwards.clear();
    this.logs = [];
    this.policy = { ...DEFAULT_NETWORK_POLICY };
  }
}

export const networkBridge = new NetworkBridge();
