/**
 * core/event-bus.ts
 * 轻量事件总线 — 全局解耦通信
 * VM 状态变化、网络日志、浏览器事件、文件变更等通过总线广播
 */

import type { AppEvent, EventBus } from './types';

type Handler = (event: AppEvent) => void;

class EventBusImpl implements EventBus {
  private handlers = new Map<AppEvent['type'], Set<Handler>>();

  on<T extends AppEvent['type']>(
    type: T,
    cb: (event: Extract<AppEvent, { type: T }>) => void,
  ): () => void {
    if (!this.handlers.has(type)) {
      this.handlers.set(type, new Set());
    }
    this.handlers.get(type)!.add(cb as Handler);
    return () => {
      this.handlers.get(type)?.delete(cb as Handler);
    };
  }

  emit(event: AppEvent): void {
    const set = this.handlers.get(event.type);
    if (set) {
      for (const cb of set) {
        try {
          cb(event);
        } catch (err) {
          console.error('[EventBus] Handler error:', err);
        }
      }
    }
  }

  offAll(): void {
    this.handlers.clear();
  }
}

export const eventBus = new EventBusImpl();
