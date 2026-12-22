import type { Cost, Currency } from '../api';
import { t, type MessageKey } from './i18n';

export const DASH = '—';

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) {
    return DASH;
  }
  if (ms < 1) {
    return ms === 0 ? '0 ms' : '<1 ms';
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  if (minutes < 60) {
    return `${minutes}m ${seconds}s`;
  }
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function formatNumber(n: number | null | undefined): string {
  return n === null || n === undefined ? DASH : n.toLocaleString('en-US');
}

/** 1234 → 1.2K，1234567 → 1.23M */
export function formatCompact(n: number | null | undefined): string {
  if (n === null || n === undefined) {
    return DASH;
  }
  const abs = Math.abs(n);
  if (abs < 1000) {
    return String(Math.round(n * 100) / 100);
  }
  if (abs < 1_000_000) {
    return `${(n / 1000).toFixed(abs < 10_000 ? 1 : 0)}K`;
  }
  if (abs < 1_000_000_000) {
    return `${(n / 1_000_000).toFixed(2)}M`;
  }
  return `${(n / 1_000_000_000).toFixed(2)}B`;
}

export function formatPercent(ratio: number | null | undefined, digits = 1): string {
  return ratio === null || ratio === undefined ? DASH : `${(ratio * 100).toFixed(digits)}%`;
}

const SYMBOL: Record<Currency, string> = { USD: '$', CNY: '¥' };

export function formatMoney(amount: number | null | undefined, currency: Currency): string {
  if (amount === null || amount === undefined) {
    return DASH;
  }
  const symbol = SYMBOL[currency];
  if (amount === 0) {
    return `${symbol}0`;
  }
  if (amount < 0.0001) {
    return `<${symbol}0.0001`;
  }
  const digits = amount < 0.01 ? 5 : amount < 1 ? 4 : 2;
  return `${symbol}${amount.toFixed(digits)}`;
}

/** 成本的展示文本：未知成本显示「未知」，绝不显示成 0。 */
export function costLabel(cost: Cost | null | undefined, currency: Currency): string {
  if (!cost || cost.status === 'no_usage') {
    return DASH;
  }
  if (cost.status === 'unknown') {
    return t('cost.unknown');
  }
  const text = formatMoney(cost.amount, currency);
  return cost.status === 'partial' ? `≥ ${text}` : text;
}

/** 计价所需的用量：只有总数、没有输入/输出拆分时无法按单价计算。 */
export interface UsageSplit {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
}

/**
 * 成本算不出来（或只算出一部分）是不是因为用量缺少输入/输出拆分。
 * 这种情况和「没配单价」不同：配了价也算不了，不能引导用户去设置里配价。
 */
export function missingSplit(cost: Cost | null | undefined, usage: UsageSplit | null | undefined): boolean {
  if (!cost || !usage || (cost.status !== 'unknown' && cost.status !== 'partial')) {
    return false;
  }
  return (usage.totalTokens ?? 0) > 0 && (usage.inputTokens == null || usage.outputTokens == null);
}

export function costHint(cost: Cost | null | undefined, usage?: UsageSplit | null): string {
  if (!cost) {
    return '';
  }
  switch (cost.status) {
    case 'no_usage':
      return t('cost.hint.noUsage');
    case 'unknown':
      return missingSplit(cost, usage) ? t('cost.hint.noSplit') : t('cost.hint.unknown');
    case 'partial':
      return missingSplit(cost, usage)
        ? t('cost.hint.partialNoSplit', { tokens: formatNumber(cost.unpricedTokens) })
        : t('cost.hint.partial', { tokens: formatNumber(cost.unpricedTokens) });
    default:
      return cost.assumedModel ? t('cost.hint.assumed') : t('cost.hint.configured');
  }
}

const pad = (n: number) => String(n).padStart(2, '0');

export function formatDateTime(ms: number | null | undefined, withMs = false): string {
  if (ms === null || ms === undefined) {
    return DASH;
  }
  const d = new Date(ms);
  const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return withMs ? `${base}.${String(d.getMilliseconds()).padStart(3, '0')}` : base;
}

export function formatBucket(ms: number, bucketMs: number): string {
  const d = new Date(ms);
  if (bucketMs >= 86_400_000) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatRelative(ms: number | null | undefined, now = Date.now()): string {
  if (ms === null || ms === undefined) {
    return DASH;
  }
  const diff = now - ms;
  if (diff < 60_000) return t('time.justNow');
  if (diff < 3_600_000) return t('time.minutesAgo', { n: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t('time.hoursAgo', { n: Math.floor(diff / 3_600_000) });
  if (diff < 30 * 86_400_000) return t('time.daysAgo', { n: Math.floor(diff / 86_400_000) });
  return formatDateTime(ms).slice(0, 10);
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** datetime-local 输入框的值 ↔ 毫秒 */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value: string): number | null {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

const TRACE_STATUS_KEY: Record<string, MessageKey> = {
  success: 'status.trace.success',
  error: 'status.trace.error',
  incomplete: 'status.trace.incomplete',
  blocked: 'status.trace.blocked',
};

const SPAN_STATUS_KEY: Record<string, MessageKey> = {
  ok: 'status.span.ok',
  error: 'status.span.error',
  running: 'status.span.running',
  blocked: 'status.span.blocked',
};

export function traceStatusLabel(status: string): string {
  const key = TRACE_STATUS_KEY[status];
  return key ? t(key) : status;
}

export function spanStatusLabel(status: string): string {
  const key = SPAN_STATUS_KEY[status];
  return key ? t(key) : status;
}

export const CATEGORY_LABEL: Record<string, string> = {
  llm: 'LLM',
  skill: 'Skill',
  tool: 'Tool',
  observe: 'Observe',
  final: 'Final',
  delegation: 'Agent',
  guardrail: 'Guardrail',
  retrieval: 'Retrieval',
  rerank: 'Rerank',
  embedding: 'Embedding',
  prompt: 'Prompt',
  context: 'Context',
  response: 'Response',
  other: 'Step',
};

export const SOURCE_LABEL: Record<string, string> = {
  'elpis-agent': 'Agent',
  'elpis-rag': 'RAG',
};
