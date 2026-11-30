# web-dev-vm

> 在浏览器里打开一台 Alpine；写正常 Linux 代码；编译出正常 Linux 二进制；调完直接上线。

## 项目定位

浏览器内提供一台标准 Alpine Linux 开发机（JSQEMU + Alpine x86_64），调试产出 = 线上直接部署的 x86_64 Linux 二进制。内置虚拟浏览器引擎，对 VM 内程序来说出厂自带浏览器。

## 快速开始

```bash
# 安装依赖
pnpm install

# 开发模式
pnpm dev

# 构建 Alpine 镜像（需要 Docker）
cd images/alpine-base && ./build.sh

# 构建带浏览器的镜像
cd images/alpine-browser && ./build.sh
```

## 目录结构

见 `docs/PROJECT_STRUCTURE.md`

## 文档

- [项目结构](docs/PROJECT_STRUCTURE.md)
- [架构设计](docs/ARCHITECTURE.md)
- [接口契约](docs/INTERFACES.md)
- [镜像构建](docs/IMAGE_BUILD.md)
- [虚拟浏览器引擎](docs/VIRTUAL_BROWSER.md)
- [验收用例](docs/ACCEPTANCE_TESTS.md)
- [智能体使用手册](docs/AGENT_MANUAL.md)
