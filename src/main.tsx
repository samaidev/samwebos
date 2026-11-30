/**
 * main.tsx — 应用入口
 * 1. 启动画面进度
 * 2. 检测浏览器能力 (OPFS / WebWorker / WebTransport)
 * 3. 预缓存基础镜像
 * 4. 挂载 React App
 */

import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { isOPFSAvailable } from './store/opfs';
import { IMAGE_REGISTRY } from './core/config';

// ── 启动画面控制 ──
const splash = {
  progressEl: document.getElementById('boot-progress')!,
  messageEl: document.getElementById('boot-message')!,
  set(progress: number, message: string) {
    this.progressEl.style.width = `${progress}%`;
    this.messageEl.textContent = message;
  },
  hide() {
    const el = document.getElementById('boot-splash');
    if (el) {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.4s ease';
      setTimeout(() => el.remove(), 400);
    }
  },
};

async function boot() {
  try {
    // ── 1. 浏览器能力检测 ──
    splash.set(5, 'Checking browser capabilities…');

    const caps = {
      opfs: isOPFSAvailable(),
      webWorker: typeof Worker !== 'undefined',
      webTransport: typeof WebTransport !== 'undefined',
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
      crossOriginIsolated: self.crossOriginIsolated ?? false,
    };

    if (!caps.opfs) {
      splash.set(10, 'Error: OPFS not available. Please use Chrome 102+ or Edge 102+');
      return;
    }
    if (!caps.webWorker) {
      splash.set(10, 'Error: Web Worker not available');
      return;
    }

    if (!caps.crossOriginIsolated) {
      console.warn('[Boot] Not cross-origin isolated; SharedArrayBuffer may be unavailable');
    }

    splash.set(15, 'Browser capabilities verified ✓');

    // ── 2. 初始化存储 ──
    splash.set(20, 'Initializing storage…');
    const { kvStore } = await import('./store/opfs');
    const { projectStore } = await import('./store/project-store');
    await projectStore.init();

    splash.set(30, 'Storage ready ✓');

    // ── 3. 预缓存基础镜像 (后台) ──
    splash.set(35, 'Checking base image cache…');
    const cachedImages = await kvStore.get<string[]>('cached-images') ?? [];
    const baseImage = IMAGE_REGISTRY['alpine-base-v1'];

    if (baseImage && !cachedImages.includes('alpine-base-v1')) {
      splash.set(40, 'Pre-caching Alpine base image…');
      // 后台下载, 不阻塞启动
      import('./store/image-cache').then((m) => m.imageCache.prefetch('alpine-base-v1')).catch(() => {});
    }

    splash.set(50, 'Image cache checked ✓');

    // ── 4. 加载项目列表 ──
    splash.set(60, 'Loading projects…');
    const { useAppStore } = await import('./store/app-store');
    await useAppStore.getState().loadProjects();

    splash.set(75, 'Projects loaded ✓');

    // ── 5. 初始化事件监听 ──
    splash.set(85, 'Initializing event system…');
    // 全局错误捕获
    self.addEventListener('error', (e) => {
      console.error('[Global Error]', e.message, e.filename, e.lineno);
    });
    self.addEventListener('unhandledrejection', (e) => {
      console.error('[Unhandled Rejection]', e.reason);
    });

    splash.set(95, 'Ready ✓');

    // ── 6. 挂载 React ──
    splash.set(100, 'Launching WebOS…');
    const root = createRoot(document.getElementById('root')!);
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );

    setTimeout(() => splash.hide(), 500);
  } catch (err) {
    splash.set(10, `Boot failed: ${err}`);
    console.error('[Boot]', err);
  }
}

boot();
