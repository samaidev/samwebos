/**
 * ui/components/Sidebar.tsx
 * 文件树 — 浏览/创建/删除/重命名文件
 */

import React, { useState, useEffect } from 'react';
import { useAppStore } from '../../store/app-store';
import { SharedFS } from '../../fs/shared-fs';
import { GUEST_WORKSPACE } from '../../core/constants';
import type { DirEntry } from '../../core/types';

export function Sidebar() {
  const { activeProjectId } = useAppStore();
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [currentPath, setCurrentPath] = useState(GUEST_WORKSPACE);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set([GUEST_WORKSPACE]));
  const [showNewFile, setShowNewFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [fs, setFs] = useState<SharedFS | null>(null);

  useEffect(() => {
    if (!activeProjectId) return;
    const sharedFs = new SharedFS(activeProjectId);
    setFs(sharedFs);
    loadDir(sharedFs, GUEST_WORKSPACE);
  }, [activeProjectId]);

  const loadDir = async (sharedFs: SharedFS, path: string) => {
    try {
      const dirs = await sharedFs.list(path);
      setEntries(dirs);
    } catch {
      setEntries([]);
    }
  };

  const handleFileClick = (entry: DirEntry) => {
    const fullPath = `${currentPath}/${entry.name}`;
    if (entry.isDir) {
      setCurrentPath(fullPath);
      loadDir(fs!, fullPath);
      setExpandedDirs((prev) => new Set([...prev, fullPath]));
    } else {
      // 打开文件到编辑器
      useAppStore.setState({ activePanel: 'editor' });
      // 触发编辑器加载文件
      window.dispatchEvent(new CustomEvent('open-file', { detail: fullPath }));
    }
  };

  const handleCreateFile = async () => {
    if (!fs || !newFileName) return;
    const filePath = `${currentPath}/${newFileName}`;
    await fs.write(filePath, '');
    setShowNewFile(false);
    setNewFileName('');
    loadDir(fs, currentPath);
  };

  const handleCreateDir = async () => {
    if (!fs || !newFileName) return;
    const dirPath = `${currentPath}/${newFileName}`;
    await fs.write(`${dirPath}/.keep`, new Uint8Array([0]));
    setShowNewFile(false);
    setNewFileName('');
    loadDir(fs, currentPath);
  };

  return (
    <div className="sidebar">
      <div className="sidebar-header">
        <span>📁 Files</span>
        <button className="btn-sm" onClick={() => setShowNewFile(!showNewFile)} title="New File">+</button>
      </div>

      {showNewFile && (
        <div className="new-file-row">
          <input
            type="text"
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            placeholder="filename.ext"
            onKeyDown={(e) => e.key === 'Enter' && handleCreateFile()}
            autoFocus
          />
          <button className="btn-sm" onClick={handleCreateFile}>📄</button>
          <button className="btn-sm" onClick={handleCreateDir}>📁</button>
        </div>
      )}

      <div className="sidebar-path">{currentPath}</div>

      <div className="file-tree">
        {currentPath !== GUEST_WORKSPACE && (
          <div className="file-entry dir" onClick={() => {
            const parent = currentPath.split('/').slice(0, -1).join('/') || GUEST_WORKSPACE;
            setCurrentPath(parent);
            loadDir(fs!, parent);
          }}>
            ⬆ ..
          </div>
        )}
        {entries.map((entry) => (
          <div
            key={entry.name}
            className={`file-entry ${entry.isDir ? 'dir' : 'file'}`}
            onClick={() => handleFileClick(entry)}
          >
            {entry.isDir ? '📁' : '📄'} {entry.name}
          </div>
        ))}
        {entries.length === 0 && (
          <div className="empty-state">No files yet</div>
        )}
      </div>
    </div>
  );
}
