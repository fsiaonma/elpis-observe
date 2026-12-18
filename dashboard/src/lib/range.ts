import type { LocationQuery } from 'vue-router';
import type { MessageKey } from './i18n';

export type RangePreset = 'all' | '24h' | '7d' | '30d' | 'custom';

export interface RangeState {
  preset: RangePreset;
  from?: number;
  to?: number;
}

export const PRESETS: { value: RangePreset; labelKey: MessageKey; ms?: number }[] = [
  { value: 'all', labelKey: 'range.all' },
  { value: '24h', labelKey: 'range.24h', ms: 86_400_000 },
  { value: '7d', labelKey: 'range.7d', ms: 7 * 86_400_000 },
  { value: '30d', labelKey: 'range.30d', ms: 30 * 86_400_000 },
  { value: 'custom', labelKey: 'range.custom' },
];

const first = (v: unknown): string | undefined =>
  Array.isArray(v) ? (v[0] ?? undefined) : typeof v === 'string' ? v : undefined;

/**
 * 时间范围保存在 URL 查询参数里，刷新和分享链接都能还原。
 * 默认是「全部」：上传的往往是历史数据，默认看最近 24 小时会得到空页面。
 */
export function rangeFromQuery(query: LocationQuery): RangeState {
  const preset = first(query.range) as RangePreset | undefined;
  if (preset === 'custom') {
    const from = Number(first(query.from));
    const to = Number(first(query.to));
    return {
      preset,
      from: Number.isFinite(from) && first(query.from) ? from : undefined,
      to: Number.isFinite(to) && first(query.to) ? to : undefined,
    };
  }
  return { preset: PRESETS.some((p) => p.value === preset) ? preset! : 'all' };
}

export function rangeToQuery(range: RangeState): Record<string, string | undefined> {
  return {
    range: range.preset === 'all' ? undefined : range.preset,
    from: range.preset === 'custom' && range.from !== undefined ? String(range.from) : undefined,
    to: range.preset === 'custom' && range.to !== undefined ? String(range.to) : undefined,
  };
}

/** 换算成接口用的起止时间；相对范围以当前时间为终点。 */
export function resolveRange(range: RangeState, now = Date.now()): { from?: number; to?: number } {
  if (range.preset === 'custom') {
    return { from: range.from, to: range.to };
  }
  const ms = PRESETS.find((p) => p.value === range.preset)?.ms;
  return ms ? { from: now - ms, to: now } : {};
}
