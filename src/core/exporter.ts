/**
 * core/exporter.ts
 * 打包导出 — 将项目 (源码 + 编译产物 + 环境信息) 打包为可部署的 tar
 * 导出包 = 标准 x86_64 Linux 二进制 + 源码 + 环境说明 + README
 * 目标: 上传到外部 Alpine x86_64 服务器直接运行
 */

import type { Project, ExportPackage, ExportFileEntry, ExportBinaryEntry } from './types';
import { EXPORT_MAGIC, EXPORT_VERSION, GUEST_WORKSPACE } from './constants';
import { opfsListDir, opfsRead } from '../store/opfs';
import { eventBus } from './event-bus';

// ── 文件哈希 (SHA-256) ──
async function sha256(data: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ── 递归收集项目文件 ──
async function collectFiles(
  opfsPath: string,
  basePath: string,
): Promise<{ path: string; data: Uint8Array }[]> {
  const files: { path: string; data: Uint8Array }[] = [];
  const entries = await opfsListDir(opfsPath);

  for (const entry of entries) {
    const fullPath = `${opfsPath}/${entry.replace(/\/$/, '')}`;
    const relPath = `${basePath}/${entry.replace(/\/$/, '')}`;

    if (entry.endsWith('/')) {
      // 目录
      files.push(...await collectFiles(fullPath, relPath));
    } else {
      try {
        const data = await opfsRead(fullPath);
        files.push({ path: relPath, data });
      } catch {
        // skip
      }
    }
  }

  return files;
}

// ── 检测二进制文件 ──
function isELF(data: Uint8Array): boolean {
  return data.length >= 4 &&
    data[0] === 0x7f &&
    data[1] === 0x45 && // E
    data[2] === 0x4c && // L
    data[3] === 0x46;   // F
}

function isStaticELF(data: Uint8Array): boolean {
  // 简化检测: 检查 e_type (offset 16, 2 bytes)
  // ET_EXEC = 2 (静态), ET_DYN = 3 (动态 PIE)
  // 更准确的检测需要解析 program headers
  if (data.length < 20) return false;
  const eType = data[16] | (data[17] << 8);
  // ET_EXEC (2) 通常是静态; ET_DYN (3) 可能是 PIE
  return eType === 2;
}

class ProjectExporter {
  // ── 导出项目 ──
  async export(project: Project): Promise<Blob> {
    const opfsBase = `projects/${project.id}`;

    // 收集所有文件
    const allFiles = await collectFiles(opfsBase, '');

    // 分类: 源码 vs 二进制
    const fileEntries: ExportFileEntry[] = [];
    const binaryEntries: ExportBinaryEntry[] = [];
    const fileDataMap = new Map<string, Uint8Array>();

    for (const file of allFiles) {
      const relPath = file.path.replace(/^\//, '');
      const hash = await sha256(file.data);
      fileDataMap.set(relPath, file.data);

      fileEntries.push({
        path: relPath,
        size: file.data.length,
        mode: 0o644,
        hash,
      });

      // 检测 ELF 二进制
      if (isELF(file.data)) {
        binaryEntries.push({
          path: relPath,
          size: file.data.length,
          arch: 'x86_64',
          entrypoint: relPath,
          hash,
          static: isStaticELF(file.data),
        });
      }
    }

    // 生成 README
    const readme = this.generateReadme(project, binaryEntries);

    // 构建导出包
    const pkg: ExportPackage = {
      version: EXPORT_VERSION,
      projectId: project.id,
      projectName: project.name,
      createdAt: Date.now(),
      files: fileEntries,
      binaries: binaryEntries,
      environment: {
        os: 'Alpine Linux 3.20',
        arch: 'x86_64',
        libc: 'musl',
        goVersion: '1.22',
        pythonVersion: '3.12',
        gccVersion: '13.2',
      },
      readme,
    };

    // 序列化: [magic 8B] [version 4B] [header JSON] [file data...]
    const headerJson = JSON.stringify(pkg);
    const headerBytes = new TextEncoder().encode(headerJson);

    const magicBytes = new TextEncoder().encode(EXPORT_MAGIC);
    const buf = new ArrayBuffer(8 + 4 + headerBytes.length);
    const u8 = new Uint8Array(buf);
    u8.set(magicBytes, 0);
    new DataView(buf).setUint32(8, EXPORT_VERSION, true);
    u8.set(headerBytes, 12);

    // 构建完整 tar: header + 每个文件
    const chunks: BlobPart[] = [buf];

    for (const [path, data] of fileDataMap) {
      // 每个文件: [pathLen 4B] [path] [dataLen 4B] [data]
      const pathBytes = new TextEncoder().encode(path);
      const fileHeader = new ArrayBuffer(4 + pathBytes.length + 4);
      const dv = new DataView(fileHeader);
      dv.setUint32(0, pathBytes.length, true);
      new Uint8Array(fileHeader, 4, pathBytes.length).set(pathBytes);
      dv.setUint32(4 + pathBytes.length, data.length, true);
      chunks.push(fileHeader, data.buffer);
    }

    const blob = new Blob(chunks, { type: 'application/x-wdvm-pkg' });

    eventBus.emit({
      type: 'project:exported',
      pkg,
    });

    return blob;
  }

  // ── 生成 README ──
  private generateReadme(project: Project, binaries: ExportBinaryEntry[]): string {
    const lines = [
      `# ${project.name}`,
      '',
      `Exported from WebDev VM on ${new Date().toISOString()}`,
      '',
      '## Environment',
      '- OS: Alpine Linux 3.20 (x86_64)',
      '- libc: musl',
      '- Go: 1.22',
      '- Python: 3.12',
      '- GCC: 13.2',
      '',
      '## Binaries',
    ];

    for (const bin of binaries) {
      lines.push(`- \`${bin.path}\` (${bin.size} bytes, ${bin.static ? 'static' : 'dynamic'} ${bin.arch})`);
    }

    lines.push('', '## Deployment', '');
    lines.push('```bash');
    lines.push('# Copy to Alpine x86_64 server');
    lines.push('scp project.tar user@server:~/');
    lines.push('');
    lines.push('# Extract');
    lines.push('tar xf project.tar');
    lines.push('');
    lines.push('# Run binary');
    if (binaries.length > 0) {
      lines.push(`chmod +x ${binaries[0].path}`);
      lines.push(`./${binaries[0].path}`);
    }
    lines.push('```');

    return lines.join('\n');
  }

  // ── 导入项目包 ──
  async import(blob: Blob): Promise<ExportPackage> {
    const buf = await blob.arrayBuffer();
    const u8 = new Uint8Array(buf);

    // 验证 magic
    const magicLen = EXPORT_MAGIC.length;
    const magic = new TextDecoder().decode(u8.subarray(0, magicLen));
    if (magic !== EXPORT_MAGIC) {
      throw new Error('Invalid package: bad magic');
    }

    const version = new DataView(buf).getUint32(magicLen, true);
    if (version !== EXPORT_VERSION) {
      throw new Error(`Package version mismatch: ${version}`);
    }

    // 解析 header (JSON 直到文件数据开始)
    // header 从 offset 12 开始, 是一个 JSON 对象
    let headerEnd = 12;
    let braceCount = 0;
    let inString = false;
    let escape = false;
    for (let i = 12; i < u8.length; i++) {
      const ch = u8[i];
      if (escape) { escape = false; continue; }
      if (ch === 0x5c) { escape = true; continue; } // backslash
      if (ch === 0x22) { inString = !inString; continue; } // quote
      if (inString) continue;
      if (ch === 0x7b) braceCount++; // {
      if (ch === 0x7d) { // }
        braceCount--;
        if (braceCount === 0) {
          headerEnd = i + 1;
          break;
        }
      }
    }

    const headerJson = new TextDecoder().decode(u8.subarray(12, headerEnd));
    const pkg: ExportPackage = JSON.parse(headerJson);

    // 解析文件数据
    let offset = headerEnd;
    while (offset < u8.length) {
      const dv = new DataView(buf, offset);
      const pathLen = dv.getUint32(0, true);
      offset += 4;

      const path = new TextDecoder().decode(u8.subarray(offset, offset + pathLen));
      offset += pathLen;

      const dataLen = dv.getUint32(4 + pathLen, true); // wait, dv is from offset-4...
      // 修正: 重新读取
      const dv2 = new DataView(buf, offset);
      const dataLen2 = dv2.getUint32(0, true);
      offset += 4;

      const data = u8.subarray(offset, offset + dataLen2);
      offset += dataLen2;

      // 写入 OPFS
      const { opfsWrite } = await import('../store/opfs');
      await opfsWrite(`projects/imported/${path}`, data);
    }

    return pkg;
  }
}

export const projectExporter = new ProjectExporter();
