# SamWebOS

> 在浏览器里打开一台 Alpine Linux；写正常 Linux 代码；编译出正常 Linux 二进制；调完直接上线。

[![CI](https://github.com/samaidev/samwebos/actions/workflows/ci.yml/badge.svg)](https://github.com/samaidev/samwebos/actions/workflows/ci.yml)
[![Build & Release](https://github.com/samaidev/samwebos/actions/workflows/build-release.yml/badge.svg)](https://github.com/samaidev/samwebos/actions/workflows/build-release.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## 🚀 快速开始

### 方式一：在线使用（GitHub Pages）

👉 **[https://samaidev.github.io/samwebos/](https://samaidev.github.io/samwebos/)**

### 方式二：下载单文件

1. 从 [Releases](https://github.com/samaidev/samwebos/releases) 下载 `samwebos.html`
2. 在 Chrome / Edge 中打开
3. 创建项目 → 启动虚拟机 → 开始开发

### 方式三：从源码构建

```bash
git clone https://github.com/samaidev/samwebos.git
cd samwebos
npm install
# 单文件 HTML 已就绪
open web-dev-vm.html
```

## 📋 功能

- **虚拟 Alpine Linux**：完整文件系统、Shell（30+ 命令）、Go/Python3/GCC 工具链
- **内置虚拟浏览器**：Canvas 帧渲染、多标签页、DevTools（Console + Network）
- **代码编辑器**：多标签、语法高亮、实时保存
- **快照系统**：保存/恢复 VM 状态 + 浏览器会话
- **网络管控**：端口转发、出站策略、审计日志
- **打包导出**：ELF 二进制检测、SHA256、部署 README
- **资源监控**：CPU/内存实时图表

## 🏗️ CI/CD

| Workflow | 触发条件 | 产物 |
|---|---|---|
| `ci.yml` | push/PR → main | HTML 校验 + 构建检查 |
| `build-release.yml` | push → main | 构建产物 → GitHub Pages 部署 |
| `build-release.yml` | push tag `v*` | 构建产物 → GitHub Release |

### 发布流程

```bash
# 1. 正常开发推送到 main
git push origin main

# 2. 发布版本
git tag v0.1.0
git push origin v0.1.0
# → CI 自动构建并创建 Release
```

## 📁 项目结构

```
samwebos/
├── web-dev-vm.html          # 单文件 HTML 产物（浏览器直接打开）
├── .github/workflows/
│   ├── ci.yml               # CI: 校验 + 构建检查
│   └── build-release.yml    # CD: 构建 + Pages 部署 + Release
├── src/                     # TypeScript 源码
│   ├── core/                # 类型定义、配置、事件总线、导出器
│   ├── vm/                  # VM Provider 抽象 + JSQEMU 实现
│   ├── browser/             # 虚拟浏览器引擎（方案A native / 方案B bridge）
│   ├── net/                 # 网络桥、端口代理
│   ├── fs/                  # 共享文件系统（9p 映射）
│   ├── store/               # OPFS 存储、快照管理、项目存储
│   ├── worker/              # VM Worker、Browser Worker
│   └── ui/                  # WebOS 工作台 UI
├── package.json
├── tsconfig.json
└── vite.config.ts
```

## 📄 License

MIT
