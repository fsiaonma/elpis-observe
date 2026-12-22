import { IS_MOCK } from '../api';

/**
 * 静态 Demo 里内置的合成 Agent 应用。它们是只读的：
 * 不能删除运行记录或应用、不能清理数据、不能改应用配置，模拟导入也不会写进去。
 * 这样每位访客打开的链接看到的都是同一份样例。
 */
export const DEMO_READ_ONLY_APPS: ReadonlySet<string> = new Set(['app-orders', 'app-classify']);

/** 当前是否处在 Demo 的内置只读应用里。真实部署永远是 false。 */
export const isReadOnlyDemoApp = (projectId: string | null | undefined): boolean =>
  IS_MOCK && !!projectId && DEMO_READ_ONLY_APPS.has(projectId);
