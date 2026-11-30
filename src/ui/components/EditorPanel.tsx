/**
 * ui/components/EditorPanel.tsx
 * Monaco 代码编辑器 — 多标签 · 语法高亮 · 自动保存
 */

import React, { useState, useEffect, useRef } from 'react';
import Editor from '@monaco-editor/react';
import { useAppStore } from '../../store/app-store';
import { SharedFS } from '../../fs/shared-fs';

interface EditorTab {
  path: string;
  content: string;
  dirty: boolean;
  language: string;
}

function detectLanguage(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase();
  const map: Record<string, string> = {
    js: 'javascript', ts: 'typescript', tsx: 'typescript', jsx: 'javascript',
    go: 'go', py: 'python', c: 'c', cpp: 'cpp', h: 'c',
    html: 'html', css: 'css', json: 'json', md: 'markdown',
    sh: 'shell', yml: 'yaml', yaml: 'yaml', toml: 'toml',
    rs: 'rust', java: 'java', sql: 'sql', xml: 'xml',
  };
  return map[ext ?? ''] ?? 'plaintext';
}

export function EditorPanel() {
  const { activeProjectId } = useAppStore();
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [fs, setFs] = useState<SharedFS | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (!activeProjectId) return;
    setFs(new SharedFS(activeProjectId));
  }, [activeProjectId]);

  // ── 监听打开文件事件 ──
  useEffect(() => {
    const handler = async (e: Event) => {
      const path = (e as CustomEvent<string>).detail;
      if (!fs) return;

      // 检查是否已打开
      const existing = tabs.find((t) => t.path === path);
      if (existing) {
        setActiveTab(path);
        return;
      }

      try {
        const data = await fs.read(path);
        const content = new TextDecoder().decode(data);
        setTabs((prev) => [...prev, {
          path, content, dirty: false, language: detectLanguage(path),
        }]);
        setActiveTab(path);
      } catch {
        // 文件不存在
      }
    };
    window.addEventListener('open-file', handler);
    return () => window.removeEventListener('open-file', handler);
  }, [fs, tabs]);

  // ── 自动保存 ──
  const handleContentChange = (value: string | undefined) => {
    if (!activeTab || !value) return;
    setTabs((prev) =>
      prev.map((t) => t.path === activeTab ? { ...t, content: value, dirty: true } : t),
    );

    // 防抖保存
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      if (fs) await fs.write(activeTab, value);
      setTabs((prev) =>
        prev.map((t) => t.path === activeTab ? { ...t, dirty: false } : t),
      );
    }, 1000);
  };

  const closeTab = (path: string) => {
    setTabs((prev) => prev.filter((t) => t.path !== path));
    if (activeTab === path) {
      setActiveTab(tabs.find((t) => t.path !== path)?.path ?? null);
    }
  };

  const activeTabData = tabs.find((t) => t.path === activeTab);

  return (
    <div className="editor-panel">
      <div className="editor-tabs">
        {tabs.map((tab) => (
          <div
            key={tab.path}
            className={`editor-tab ${activeTab === tab.path ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.path)}
          >
            <span className="tab-name">{tab.path.split('/').pop()}</span>
            {tab.dirty && <span className="tab-dirty">●</span>}
            <button className="tab-close" onClick={(e) => {
              e.stopPropagation();
              closeTab(tab.path);
            }}>×</button>
          </div>
        ))}
      </div>

      <div className="editor-content">
        {activeTabData ? (
          <Editor
            height="100%"
            language={activeTabData.language}
            value={activeTabData.content}
            onChange={handleContentChange}
            theme="vs-dark"
            options={{
              fontSize: 13,
              fontFamily: "'SF Mono', 'Fira Code', 'Cascadia Code', monospace",
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              automaticLayout: true,
              tabSize: 2,
              wordWrap: 'on',
              lineNumbers: 'on',
              renderWhitespace: 'selection',
              bracketPairColorization: { enabled: true },
            }}
          />
        ) : (
          <div className="editor-empty">
            <div className="empty-icon">📝</div>
            <div>Open a file from the sidebar to start editing</div>
            <div className="empty-hint">Or create a new file with the + button</div>
          </div>
        )}
      </div>
    </div>
  );
}
