/**
 * ui/components/TerminalPanel.tsx
 * xterm.js 终端 — PTY 交互 · 自适应大小
 */

import React, { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { useAppStore } from '../../store/app-store';
import { vmManager } from '../../vm/vm-manager';
import type { PTYSession } from '../../core/types';
import '@xterm/xterm/css/xterm.css';

export function TerminalPanel() {
  const { activeProjectId, vmState } = useAppStore();
  const termRef = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fitAddon = useRef<FitAddon | null>(null);
  const ptySession = useRef<PTYSession | null>(null);

  useEffect(() => {
    if (!termRef.current) return;

    // 创建终端
    const terminal = new Terminal({
      fontSize: 13,
      fontFamily: "'SF Mono', 'Fira Code', 'Cascadia Code', monospace",
      theme: {
        background: '#0d1117',
        foreground: '#c9d1d9',
        cursor: '#58a6ff',
        selectionBackground: '#264f78',
        black: '#0d1117',
        red: '#f85149',
        green: '#3fb950',
        yellow: '#d29922',
        blue: '#58a6ff',
        magenta: '#bc8cff',
        cyan: '#39c5cf',
        white: '#c9d1d9',
        brightBlack: '#484f58',
        brightRed: '#ff7b72',
        brightGreen: '#56d364',
        brightYellow: '#e3b341',
        brightBlue: '#79c0ff',
        brightMagenta: '#d2a8ff',
        brightCyan: '#56d4dd',
        brightWhite: '#f0f6fc',
      },
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: true,
    });

    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(new WebLinksAddon());
    terminal.open(termRef.current);
    fit.fit();

    term.current = terminal;
    fitAddon.current = fit;

    // 自适应大小
    const resizeObserver = new ResizeObserver(() => {
      fit.fit();
      if (ptySession.current) {
        ptySession.current.resize(terminal.cols, terminal.rows);
      }
    });
    resizeObserver.observe(termRef.current);

    return () => {
      resizeObserver.disconnect();
      ptySession.current?.kill();
      terminal.dispose();
    };
  }, []);

  // ── VM 运行后连接 PTY ──
  useEffect(() => {
    if (vmState !== 'running' || !activeProjectId) return;
    if (!term.current) return;

    connectPTY();

    async function connectPTY() {
      try {
        const provider = vmManager.getProvider(activeProjectId);
        if (!provider) return;

        const session = await provider.execInteractive('/bin/bash');
        ptySession.current = session;

        session.onData((data) => {
          term.current?.write(data);
        });

        session.onExit((code) => {
          term.current?.write(`\r\n[Process exited with code ${code}]\r\n`);
        });

        // 终端输入 → PTY
        term.current.onData((data) => {
          session.write(data);
        });

        term.current?.write('Connected to Alpine Linux\r\n');
        term.current?.writeln('Welcome to WebDev VM — type commands as usual.\r\n');
      } catch (err) {
        term.current?.writeln(`Failed to connect: ${err}`);
      }
    }
  }, [vmState, activeProjectId]);

  return (
    <div className="terminal-panel">
      <div className="terminal-header">
        <span>📟 Terminal</span>
        <div className="terminal-actions">
          <button
            className="btn-sm"
            onClick={() => {
              term.current?.clear();
            }}
            title="Clear"
          >
            Clear
          </button>
        </div>
      </div>
      <div ref={termRef} className="terminal-container" />
    </div>
  );
}
