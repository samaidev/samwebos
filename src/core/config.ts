/**
 * core/config.ts
 * 系统默认配置 — 镜像注册表、VM/浏览器/网络策略/资源限制
 */

import type { VMConfig, BrowserConfig, NetworkPolicy, Project } from './types';
import { GUEST_WORKSPACE } from './constants';

// ── 镜像注册表 ──
export interface ImageEntry {
  id: string;
  name: string;
  description: string;
  rootfsUrl: string;       // OPFS path or URL for base rootfs
  rootfsSizeMB: number;
  hasBrowser: boolean;
  packages: string[];
  version: string;
}

export const IMAGE_REGISTRY: Record<string, ImageEntry> = {
  'alpine-base-v1': {
    id: 'alpine-base-v1',
    name: 'Alpine Base',
    description: 'Alpine 3.20 x86_64 with Go, Python, GCC, build-base',
    rootfsUrl: 'images/alpine-base-v1.img',
    rootfsSizeMB: 120,
    hasBrowser: false,
    packages: ['bash', 'go', 'python3', 'build-base', 'curl', 'wget', 'strace', 'gdb', 'apk-tools'],
    version: '1.0.0',
  },
  'alpine-browser-v1': {
    id: 'alpine-browser-v1',
    name: 'Alpine + Browser',
    description: 'Alpine 3.20 x86_64 with built-in WPE-WebKit browser engine',
    rootfsUrl: 'images/alpine-browser-v1.img',
    rootfsSizeMB: 280,
    hasBrowser: true,
    packages: [
      'bash', 'go', 'python3', 'build-base', 'curl', 'wget', 'strace', 'gdb', 'apk-tools',
      'wpe-webkit', 'wpebackend-fdo', 'libwpe', 'cog', 'mesa', 'mesa-dri-gallium',
    ],
    version: '1.0.0',
  },
  'alpine-ds-v1': {
    id: 'alpine-ds-v1',
    name: 'Alpine Data Science',
    description: 'Alpine 3.20 with Python data science stack',
    rootfsUrl: 'images/alpine-ds-v1.img',
    rootfsSizeMB: 350,
    hasBrowser: true,
    packages: [
      'bash', 'go', 'python3', 'build-base', 'curl', 'wget', 'strace', 'gdb', 'apk-tools',
      'py3-numpy', 'py3-pandas', 'py3-matplotlib', 'py3-scipy',
      'wpe-webkit', 'wpebackend-fdo', 'libwpe', 'cog',
    ],
    version: '1.0.0',
  },
};

// ── 默认 VM 配置 ──
export const DEFAULT_VM_CONFIG: VMConfig = {
  cpuCores: 1,
  memoryMB: 512,
  diskMB: 1024,
  imageId: 'alpine-base-v1',
  fullOsBrowser: false,
  enableWASI: true,
  idleTimeoutMs: 10 * 60 * 1000, // 10 min
};

// ── 默认浏览器配置 ──
export const DEFAULT_BROWSER_CONFIG: BrowserConfig = {
  mode: 'native',
  engine: 'webkit',
  enableDevTools: true,
  enableJavaScript: true,
  enableNetworkCapture: true,
  viewportWidth: 1280,
  viewportHeight: 720,
  scaleFactor: 1,
  maxTabs: 8,
  renderFrameRate: 15,
  enableFrameStream: true,
};

// ── 默认网络策略 ──
export const DEFAULT_NETWORK_POLICY: NetworkPolicy = {
  allowOutbound: true,
  allowList: [],
  denyList: [],
  auditLog: true,
  maxConnections: 64,
};

// ── 资源限制 ──
export const RESOURCE_LIMITS = {
  maxConcurrentVMs: 3,
  maxMemoryPerVM: 1024,     // MB
  maxTotalMemory: 2048,     // MB
  maxDiskPerProject: 512,   // MB
  maxSnapshotsPerProject: 20,
};

// ── 存储键 ──
export const STORAGE_KEYS = {
  projects: 'wdvm:projects',
  activeProject: 'wdvm:active-project',
  settings: 'wdvm:settings',
  snapshotIndex: 'wdvm:snapshot-index',
  imageCache: 'wdvm:image-cache',
  networkLogs: 'wdvm:network-logs',
};

// ── 默认项目模板 ──
export function createDefaultProject(name: string, id: string): Project {
  return {
    id,
    name,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    vmConfig: { ...DEFAULT_VM_CONFIG },
    browserConfig: { ...DEFAULT_BROWSER_CONFIG },
    networkPolicy: { ...DEFAULT_NETWORK_POLICY },
  };
}

// ── 项目文件模板 ──
export const PROJECT_TEMPLATES = {
  empty: {
    files: {} as Record<string, string>,
  },
  'go-web': {
    files: {
      'main.go': `package main

import (
	"fmt"
	"net/http"
)

func main() {
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "Hello from WebDev VM!")
	})
	fmt.Println("Server starting on :8080")
	http.ListenAndServe(":8080", nil)
}
`,
      'go.mod': `module myapp

go 1.22
`,
      'index.html': `<!DOCTYPE html>
<html>
<head><title>My App</title></head>
<body>
<h1>Hello from WebDev VM!</h1>
<p>Backend: Go :8080</p>
</body>
</html>
`,
    },
  },
  'python-web': {
    files: {
      'app.py': `from http.server import HTTPServer, BaseHTTPRequestHandler

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(b'<h1>Hello from WebDev VM!</h1>')

if __name__ == '__main__':
    print('Server starting on :8080')
    HTTPServer(('0.0.0.0', 8080), Handler).serve_forever()
`,
      'index.html': `<!DOCTYPE html>
<html>
<head><title>My App</title></head>
<body>
<h1>Hello from WebDev VM!</h1>
<p>Backend: Python :8080</p>
</body>
</html>
`,
    },
  },
  'c-program': {
    files: {
      'main.c': `#include <stdio.h>
#include <stdlib.h>

int main(int argc, char *argv[]) {
    printf("Hello from WebDev VM!\\n");
    printf("Compiled with musl-gcc, runs on Alpine x86_64.\\n");
    return 0;
}
`,
      'Makefile': `CC = gcc
CFLAGS = -static -O2

main: main.c
	$(CC) $(CFLAGS) -o main main.c

clean:
	rm -f main
`,
    },
  },
};
