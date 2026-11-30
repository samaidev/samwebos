/**
 * ui/components/StatusBar.tsx
 * 状态栏 — CPU · MEM · 网络 · 端口 · 浏览器模式
 */

import React from 'react';
import { useAppStore } from '../../store/app-store';
import { networkBridge } from '../../net/network-bridge';

export function StatusBar() {
  const { vmState, vmResource, networkPolicy, activeProjectId } = useAppStore();
  const forwards = networkBridge.getForwards();

  const stateColor = {
    running: '#3fb950', paused: '#d29922', starting: '#58a6ff',
    error: '#f85149', stopped: '#484f58',
  }[vmState] ?? '#484f58';

  return (
    <div className="statusbar">
      <div className="status-section">
        <span className="status-dot" style={{ background: stateColor }} />
        <span>{vmState}</span>
      </div>

      {vmResource && (
        <div className="status-section">
          <span>CPU: {Math.round(vmResource.cpuUsage * 100)}%</span>
          <span>MEM: {vmResource.memUsageMB}MB</span>
          <span>Uptime: {Math.round(vmResource.uptimeMs / 1000)}s</span>
        </div>
      )}

      <div className="status-section">
        <span>🌐 Outbound: {networkPolicy.allowOutbound ? 'ON' : 'OFF'}</span>
        {networkPolicy.allowList.length > 0 && (
          <span>Allow: {networkPolicy.allowList.length} domains</span>
        )}
      </div>

      {forwards.length > 0 && (
        <div className="status-section">
          <span>Ports:</span>
          {forwards.map((f) => (
            <span key={f.guestPort} className="port-badge">
              :{f.guestPort}
            </span>
          ))}
        </div>
      )}

      <div className="status-spacer" />

      <div className="status-section">
        <span>Project: {activeProjectId?.slice(0, 8)}</span>
      </div>
    </div>
  );
}
