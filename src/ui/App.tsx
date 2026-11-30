/**
 * ui/App.tsx
 * WebOS 工作台主布局
 * ┌─────────────────────────────────────────────────┐
 * │ TopBar (项目名 · VM状态 · 菜单 · 快照 · 导出)     │
 * ├──────┬──────────────────────────────────────────┤
 * │      │  EditorPanel / BrowserPanel / Preview     │
 * │ Side │                                          │
 * │ bar  ├──────────────────────────────────────────┤
 * │      │  TerminalPanel                           │
 * ├──────┴──────────────────────────────────────────┤
 * │ StatusBar (CPU · MEM · 网络 · 端口 · 模式)        │
 * └─────────────────────────────────────────────────┘
 */

import React, { useEffect } from 'react';
import { useAppStore } from '../store/app-store';
import { TopBar } from './components/TopBar';
import { Sidebar } from './components/Sidebar';
import { EditorPanel } from './components/EditorPanel';
import { TerminalPanel } from './components/TerminalPanel';
import { BrowserPanel } from './components/BrowserPanel';
import { StatusBar } from './components/StatusBar';
import { SnapshotPanel } from './components/SnapshotPanel';
import { NetworkPanel } from './components/NetworkPanel';
import { ConsolePanel } from './components/ConsolePanel';
import { ResourceMonitor } from './components/ResourceMonitor';
import { ProjectList } from './components/ProjectList';
import { BootScreen } from './components/BootScreen';

export function App() {
  const {
    activeProjectId, vmState, activePanel, terminalVisible, sidebarVisible,
    browserVisible, loadProjects, startVM,
  } = useAppStore();

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  // ── 没有活跃项目 → 显示项目列表 ──
  if (!activeProjectId) {
    return <ProjectList />;
  }

  // ── VM 未启动 → 显示启动画面 ──
  if (vmState === 'stopped') {
    return <BootScreen />;
  }

  return (
    <div className="webos-root">
      <TopBar />
      <div className="webos-body">
        {sidebarVisible && <Sidebar />}
        <div className="webos-main">
          <div className="webos-content">
            {activePanel === 'editor' && <EditorPanel />}
            {activePanel === 'browser' && browserVisible && <BrowserPanel />}
            {activePanel === 'snapshots' && <SnapshotPanel />}
            {activePanel === 'network' && <NetworkPanel />}
            {activePanel === 'console' && <ConsolePanel />}
            {activePanel === 'resource' && <ResourceMonitor />}
          </div>
          {terminalVisible && (
            <div className="webos-terminal">
              <TerminalPanel />
            </div>
          )}
        </div>
      </div>
      <StatusBar />
    </div>
  );
}
