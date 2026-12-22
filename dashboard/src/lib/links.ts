import type { LocationQuery, LocationQueryRaw, RouteLocationRaw } from 'vue-router';

/**
 * 总览、分析、列表共用的筛选范围：时间、来源、根名称。
 * 三个页面都从 URL 读取这几个参数并原样发给接口，所以同一组参数下的根请求数一致。
 */
export const SCOPE_KEYS = ['range', 'from', 'to', 'source', 'name'] as const;

const one = (v: unknown): string | undefined =>
  Array.isArray(v) ? (typeof v[0] === 'string' ? v[0] : undefined) : typeof v === 'string' ? v : undefined;

export function queryValue(query: LocationQuery, key: string): string {
  return one(query[key]) ?? '';
}

/** 取出当前 URL 里的筛选范围，用来生成带同样范围的链接。 */
export function scopeQuery(query: LocationQuery): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of SCOPE_KEYS) {
    const value = one(query[key]);
    if (value) {
      out[key] = value;
    }
  }
  return out;
}

export type ProjectRouteName = 'overview' | 'traces' | 'analytics' | 'upload' | 'settings' | 'documents';

export function projectRoute(projectId: string, name: ProjectRouteName, query?: LocationQueryRaw): RouteLocationRaw {
  return { name, params: { projectId }, query };
}

export function traceRoute(projectId: string, traceId: string, query?: LocationQueryRaw): RouteLocationRaw {
  return { name: 'trace', params: { projectId, traceId }, query };
}

export function evalRoute(projectId: string, traceId: string, query?: LocationQueryRaw): RouteLocationRaw {
  return { name: 'eval', params: { projectId, traceId }, query };
}

/**
 * 进入详情时把列表的筛选条件压进一个 `list` 参数带过去：
 * 刷新、委派跳转、分享链接之后仍然能回到同样筛选的列表。
 */
export function encodeListQuery(query: LocationQuery): string | undefined {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    const v = one(value);
    if (v && key !== 'list' && key !== 'span') {
      params.set(key, v);
    }
  }
  return params.toString() || undefined;
}

export function decodeListQuery(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(raw)) {
    if (key !== 'list' && key !== 'span' && value) {
      out[key] = value;
    }
  }
  return out;
}
