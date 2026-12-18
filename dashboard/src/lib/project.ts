import { inject, type InjectionKey, type Ref } from 'vue';
import type { Project } from '../api';

export interface ProjectContext {
  project: Ref<Project | null>;
  /** 重新读取项目信息和统计（上传、删除数据之后调用）。 */
  reload: () => Promise<void>;
}

export const PROJECT_KEY: InjectionKey<ProjectContext> = Symbol('project');

export function useProject(): ProjectContext {
  const ctx = inject(PROJECT_KEY);
  if (!ctx) {
    throw new Error('useProject() must be used inside a project page');
  }
  return ctx;
}
