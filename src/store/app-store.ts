/**
 * store/app-store.ts
 * Zustand 全局状态管理 — UI 状态 + VM 状态 + 项目状态
 */

import { create } from 'zustand';
import type {
  Project, VMState, VMResourceInfo, NetworkLogEntry, NetworkPolicy,
  BrowserTabState, ConsoleEntry, NetworkEntry, VMSnapshot,
} from '../core/types';
import { vmManager } from '../vm/vm-manager';
import { projectStore } from './project-store';
import { networkBridge } from '../net/network-bridge';
import { eventBus } from '../core/event-bus';
import { DEFAULT_VM_CONFIG, DEFAULT_BROWSER_CONFIG, DEFAULT_NETWORK_POLICY } from '../core/config';

// ── UI 布局状态 ──
type PanelId = 'terminal' | 'editor' | 'files' | 'browser' | 'network' | 'console' | 'preview' | 'snapshots' | 'resource';

interface AppState {
  // ── 项目 ──
  projects: Project[];
  activeProjectId: string | null;

  // ── VM ──
  vmState: VMState;
  vmResource: VMResourceInfo | null;

  // ── 网络 ──
  networkPolicy: NetworkPolicy;
  networkLogs: NetworkLogEntry[];

  // ── 浏览器 ──
  browserTabs: BrowserTabState[];
  browserConsole: ConsoleEntry[];
  browserNetwork: NetworkEntry[];
  browserVisible: boolean;

  // ── 快照 ──
  snapshots: VMSnapshot[];

  // ── UI ──
  activePanel: PanelId;
  terminalVisible: boolean;
  sidebarVisible: boolean;
  statusBarVisible: boolean;
  bootProgress: number;
  bootMessage: string;

  // ── Actions ──
  loadProjects: () => Promise<void>;
  createProject: (name: string) => Promise<Project>;
  openProject: (id: string) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;
  startVM: () => Promise<void>;
  pauseVM: () => void;
  resumeVM: () => void;
  saveSnapshot: (label?: string) => Promise<void>;
  restoreSnapshot: (snapshotId: string) => Promise<void>;
  loadSnapshots: () => Promise<void>;
  launchBrowser: () => Promise<void>;
  setNetworkPolicy: (policy: Partial<NetworkPolicy>) => void;
  setPanel: (panel: PanelId) => void;
  togglePanel: (panel: PanelId) => void;
  setBootProgress: (progress: number, message: string) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  // ── 初始状态 ──
  projects: [],
  activeProjectId: null,
  vmState: 'stopped',
  vmResource: null,
  networkPolicy: { ...DEFAULT_NETWORK_POLICY },
  networkLogs: [],
  browserTabs: [],
  browserConsole: [],
  browserNetwork: [],
  browserVisible: false,
  snapshots: [],
  activePanel: 'editor',
  terminalVisible: true,
  sidebarVisible: true,
  statusBarVisible: true,
  bootProgress: 0,
  bootMessage: 'Initializing…',

  // ── 加载项目列表 ──
  loadProjects: async () => {
    const projects = await projectStore.list();
    set({ projects });
  },

  // ── 创建项目 ──
  createProject: async (name: string) => {
    const project = await projectStore.create(name);
    set((s) => ({ projects: [...s.projects, project] }));
    return project;
  },

  // ── 打开项目 ──
  openProject: async (id: string) => {
    const project = get().projects.find((p) => p.id === id);
    if (!project) return;

    set({
      activeProjectId: id,
      vmState: 'stopped',
      vmResource: null,
      browserTabs: [],
      browserConsole: [],
      browserNetwork: [],
      browserVisible: false,
    });

    // 加载快照列表
    await get().loadSnapshots();
  },

  // ── 删除项目 ──
  deleteProject: async (id: string) => {
    await projectStore.delete(id);
    set((s) => ({
      projects: s.projects.filter((p) => p.id !== id),
      activeProjectId: s.activeProjectId === id ? null : s.activeProjectId,
    }));
  },

  // ── 启动 VM ──
  startVM: async () => {
    const projectId = get().activeProjectId;
    if (!projectId) return;
    const project = get().projects.find((p) => p.id === projectId);
    if (!project) return;

    set({ vmState: 'starting' });

    const provider = await vmManager.startVM(project);

    // 监听事件
    eventBus.on('vm:state-change', (e) => set({ vmState: e.state }));
    eventBus.on('vm:resource', (e) => set({ vmResource: e.info }));
    eventBus.on('net:log', (e) =>
      set((s) => ({ networkLogs: [e.entry, ...s.networkLogs].slice(0, 200) })),
    );
    eventBus.on('browser:tab-opened', (e) =>
      set((s) => ({ browserTabs: [...s.browserTabs, e.tab] })),
    );
    eventBus.on('browser:tab-closed', (e) =>
      set((s) => ({ browserTabs: s.browserTabs.filter((t) => t.id !== e.tabId) })),
    );
    eventBus.on('browser:tab-updated', (e) =>
      set((s) => ({
        browserTabs: s.browserTabs.map((t) => (t.id === e.tab.id ? e.tab : t)),
      })),
    );
    eventBus.on('browser:console', (e) =>
      set((s) => ({ browserConsole: [...s.browserConsole, e.entry].slice(-500) })),
    );
    eventBus.on('browser:network', (e) =>
      set((s) => ({ browserNetwork: [...s.browserNetwork, e.entry].slice(-500) })),
    );

    set({ vmState: provider.getState() });
  },

  // ── 暂停/恢复 ──
  pauseVM: () => {
    const pid = get().activeProjectId;
    if (pid) vmManager.pauseVM(pid);
  },

  resumeVM: () => {
    const pid = get().activeProjectId;
    if (pid) vmManager.resumeVM(pid);
  },

  // ── 快照 ──
  saveSnapshot: async (label?: string) => {
    const pid = get().activeProjectId;
    if (!pid) return;
    const snap = await vmManager.saveSnapshot(pid, label);
    set((s) => ({ snapshots: [...s.snapshots, snap] }));
  },

  restoreSnapshot: async (snapshotId: string) => {
    const pid = get().activeProjectId;
    if (!pid) return;
    await vmManager.restoreSnapshot(pid, snapshotId);
    await get().loadSnapshots();
  },

  loadSnapshots: async () => {
    const pid = get().activeProjectId;
    if (!pid) return;
    const snaps = await import('../store/snapshot-manager').then((m) =>
      m.snapshotManager.list(pid),
    );
    set({ snapshots: snaps });
  },

  // ── 浏览器 ──
  launchBrowser: async () => {
    const pid = get().activeProjectId;
    if (!pid) return;
    await vmManager.launchBrowser(pid);
    set({ browserVisible: true, activePanel: 'browser' });
  },

  // ── 网络策略 ──
  setNetworkPolicy: (patch: Partial<NetworkPolicy>) => {
    const current = get().networkPolicy;
    const updated = { ...current, ...patch };
    networkBridge.setPolicy(updated);
    set({ networkPolicy: updated });
  },

  // ── UI ──
  setPanel: (panel: PanelId) => set({ activePanel: panel }),
  togglePanel: (panel: PanelId) =>
    set((s) => {
      if (panel === 'terminal') return { terminalVisible: !s.terminalVisible };
      if (panel === 'files') return { sidebarVisible: !s.sidebarVisible };
      return {};
    }),
  setBootProgress: (progress: number, message: string) =>
    set({ bootProgress: progress, bootMessage: message }),
}));
