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

export type AppKind = 'agent' | 'rag' | 'mixed' | 'empty';

export interface Capabilities {
  hasAgent: boolean;
  hasRag: boolean;
  kind: AppKind;
}

/**
 * 应用有哪类数据。优先用服务端给出的 hasAgent / hasRag；
 * 旧服务没有这两个字段时，用来源统计、知识库绑定、文档和同步记录推断，不凭 kbId 缺失断言「纯 Agent」。
 */
export function capabilitiesOf(project: Project | null | undefined): Capabilities {
  if (!project) {
    return { hasAgent: false, hasRag: false, kind: 'empty' };
  }
  const sources = project.stats?.sources ?? [];
  const hasAgent = project.hasAgent ?? sources.some((s) => s.source === 'elpis-agent' && s.count > 0);
  const hasRag =
    project.hasRag ??
    (!!project.kbId ||
      !!project.lastSyncedAt ||
      (project.stats?.documentCount ?? 0) > 0 ||
      sources.some((s) => s.source === 'elpis-rag' && s.count > 0));
  return { hasAgent, hasRag, kind: hasAgent && hasRag ? 'mixed' : hasAgent ? 'agent' : hasRag ? 'rag' : 'empty' };
}
