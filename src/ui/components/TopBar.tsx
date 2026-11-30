/**
 * ui/components/TopBar.tsx
 * 顶栏 — 项目名 · VM 状态 · 菜单 · 快照 · 导出
 */

import React from 'react';
import { useAppStore } from '../../store/app-store';
import { projectExporter } from '../../core/exporter';

export function TopBar() {
  const {
    projects, activeProjectId, vmState, vmResource,
    pauseVM, resumeVM, saveSnapshot, launchBrowser,
    setPanel, togglePanel,
  } = useAppStore();

  const project = projects.find((p) => p.id === activeProjectId);

  const handleExport = async () => {
    if (!project) return;
    const blob = await projectExporter.export(project);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name}.wdvm.tar`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const stateColor = {
    running: '#3fb950',
    paused: '#d29922',
    starting: '#58a6ff',
    error: '#f85149',
    stopped: '#484f58',
    snapshotting: '#d29922',
    restoring: '#58a6ff',
  }[vmState] ?? '#484f58';

  return (
    <div className="topbar">
      <div className="topbar-left">
        <span className="topbar-logo">Web<span className="accent">Dev</span>VM</span>
        <span className="topbar-sep">/</span>
        <span className="topbar-project">{project?.name ?? 'Unknown'}</span>
      </div>

      <div className="topbar-center">
        <div className="vm-status" style={{ color: stateColor }}>
          <span className="vm-status-dot" style={{ background: stateColor }} />
          {vmState.toUpperCase()}
        </div>
        {vmResource && (
          <span className="vm-resource">
            {vmResource.memUsageMB}MB · {Math.round(vmResource.cpuUsage * 100)}% CPU
          </span>
        )}
      </div>

      <div className="topbar-right">
        {vmState === 'running' && (
          <>
            <button className="btn" onClick={() => setPanel('editor')} title="Editor">
              📝 Editor
            </button>
            <button className="btn" onClick={() => launchBrowser()} title="Browser">
              🌐 Browser
            </button>
            <button className="btn" onClick={() => setPanel('snapshots')} title="Snapshots">
              📸 Snapshots
            </button>
            <button className="btn" onClick={() => setPanel('network')} title="Network">
              🌍 Network
            </button>
            <button className="btn" onClick={() => setPanel('console')} title="Console">
              🖥️ Console
            </button>
            <button className="btn" onClick={() => setPanel('resource')} title="Resources">
              📊 Resources
            </button>
            <span className="topbar-divider" />
            <button className="btn btn-warning" onClick={() => pauseVM()} title="Pause VM">
              ⏸ Pause
            </button>
            <button className="btn btn-primary" onClick={() => saveSnapshot()} title="Save Snapshot">
              💾 Snapshot
            </button>
            <button className="btn btn-primary" onClick={handleExport} title="Export Project">
              📦 Export
            </button>
          </>
        )}
        {vmState === 'paused' && (
          <button className="btn btn-primary" onClick={() => resumeVM()} title="Resume VM">
            ▶ Resume
          </button>
        )}
        <button className="btn" onClick={() => togglePanel('files')} title="Toggle Sidebar">
          ☰
        </button>
        <button className="btn" onClick={() => togglePanel('terminal')} title="Toggle Terminal">
          📟
        </button>
      </div>
    </div>
  );
}
