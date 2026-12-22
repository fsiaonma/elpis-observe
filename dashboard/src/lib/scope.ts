import { computed } from 'vue';
import { useRoute } from 'vue-router';
import type { AnalyticsQuery } from '../api';
import { queryValue, scopeQuery } from './links';
import { rangeFromQuery, resolveRange } from './range';

/**
 * 当前 URL 上的筛选范围。
 * `api` 发给统计接口；`link` 拼到指向列表 / 总览 / 分析的链接上，三个页面因此看的是同一批根请求。
 */
export function useScope() {
  const route = useRoute();
  const source = computed(() => queryValue(route.query, 'source'));
  const name = computed(() => queryValue(route.query, 'name'));
  const api = computed<AnalyticsQuery>(() => ({
    ...resolveRange(rangeFromQuery(route.query)),
    source: source.value || undefined,
    name: name.value || undefined,
  }));
  /**
   * 下钻链接固定为本次统计实际使用的绝对时间范围：
   * 「近 7 天」在跳转到列表、详情再返回的过程中不会随时间滑动，数到的是同一批根请求。
   */
  const link = computed(() => {
    const out = scopeQuery(route.query);
    const { from, to } = api.value;
    if (out.range && out.range !== 'custom' && from !== undefined && to !== undefined) {
      return { ...out, range: 'custom', from: String(from), to: String(to) };
    }
    return out;
  });
  const active = computed(() => Object.keys(link.value).length > 0);
  return { source, name, api, link, active };
}
