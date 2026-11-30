/**
 * store/project-store.ts
 * 项目管理 — 创建/列表/删除/更新项目
 * 元数据存 IndexedDB, 文件存 OPFS
 */

import type { Project } from '../core/types';
import { kvStore, opfsWrite, opfsListDir, opfsRemoveDir } from './opfs';
import { STORAGE_KEYS, createDefaultProject, PROJECT_TEMPLATES } from '../core/config';
import { nanoid } from 'nanoid';

class ProjectStore {
  // ── 列出所有项目 ──
  async list(): Promise<Project[]> {
    const ids = await kvStore.get<string[]>(STORAGE_KEYS.projects);
    if (!ids || ids.length === 0) return [];

    const projects: Project[] = [];
    for (const id of ids) {
      const p = await kvStore.get<Project>(`project:${id}`);
      if (p) projects.push(p);
    }
    return projects.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  // ── 创建项目 ──
  async create(name: string, template: keyof typeof PROJECT_TEMPLATES = 'empty'): Promise<Project> {
    const id = nanoid(10);
    const project = createDefaultProject(name, id);

    // 保存元数据
    await kvStore.set(`project:${id}`, project);

    // 更新项目列表
    const ids = (await kvStore.get<string[]>(STORAGE_KEYS.projects)) ?? [];
    ids.push(id);
    await kvStore.set(STORAGE_KEYS.projects, ids);

    // 创建项目文件目录并写入模板文件
    const tpl = PROJECT_TEMPLATES[template];
    if (tpl) {
      for (const [filePath, content] of Object.entries(tpl.files)) {
        await opfsWrite(`projects/${id}/${filePath}`, new TextEncoder().encode(content));
      }
    }

    return project;
  }

  // ── 获取项目 ──
  async get(id: string): Promise<Project | null> {
    return kvStore.get<Project>(`project:${id}`);
  }

  // ── 更新项目 ──
  async update(id: string, patch: Partial<Project>): Promise<Project | null> {
    const project = await this.get(id);
    if (!project) return null;

    const updated = { ...project, ...patch, updatedAt: Date.now() };
    await kvStore.set(`project:${id}`, updated);
    return updated;
  }

  // ── 删除项目 ──
  async delete(id: string): Promise<void> {
    // 删除元数据
    await kvStore.delete(`project:${id}`);

    // 从列表移除
    const ids = (await kvStore.get<string[]>(STORAGE_KEYS.projects)) ?? [];
    await kvStore.set(
      STORAGE_KEYS.projects,
      ids.filter((i) => i !== id),
    );

    // 删除项目文件
    await opfsRemoveDir(`projects/${id}`);

    // 删除快照
    await opfsRemoveDir(`snapshots/${id}`);
  }

  // ── 获取项目文件列表 ──
  async listFiles(id: string): Promise<string[]> {
    try {
      return await opfsListDir(`projects/${id}`);
    } catch {
      return [];
    }
  }
}

export const projectStore = new ProjectStore();
