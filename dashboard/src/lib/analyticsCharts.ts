import type { EChartsCoreOption } from 'echarts/core';
import type { Analytics, CompareItem, DocumentAnalysis } from '../api';
import type { ChartColors } from '../components/EChart.vue';
import { cartesian, donut } from './charts';
import { CATEGORY_LABEL, formatBucket, formatCompact, formatDuration, formatMoney, formatPercent } from './format';
import { t } from './i18n';
import { cssVar } from './theme';

type Option = (c: ChartColors) => EChartsCoreOption;

const labels = (a: Analytics) => a.series.map((p) => formatBucket(p.t, a.range.bucketMs));
const gap = (v: number | null) => (v === null ? '-' : v);

export const requestsChart = (a: Analytics): Option => (c) => ({
  ...cartesian(c, labels(a), { legend: true }),
  series: [
    { name: t('chart.series.success'), type: 'bar', stack: 'r', barMaxWidth: 20, itemStyle: { color: '#2dd4bf', borderRadius: [3, 3, 0, 0] }, data: a.series.map((p) => p.success) },
    { name: t('chart.series.error'), type: 'bar', stack: 'r', barMaxWidth: 20, itemStyle: { color: '#f87171', borderRadius: [3, 3, 0, 0] }, data: a.series.map((p) => p.error) },
    { name: t('chart.series.incomplete'), type: 'bar', stack: 'r', barMaxWidth: 20, itemStyle: { color: '#fbbf24', borderRadius: [3, 3, 0, 0] }, data: a.series.map((p) => p.incomplete) },
  ],
});

export const latencyChart = (a: Analytics): Option => (c) => ({
  ...cartesian(c, labels(a), { legend: true, yFormatter: (v) => formatDuration(v) }),
  series: [
    {
      name: t('chart.series.avg'),
      type: 'line',
      smooth: 0.3,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { width: 2.2 },
      itemStyle: { color: '#38bdf8' },
      areaStyle: { color: 'rgba(56, 189, 248, 0.12)' },
      data: a.series.map((p) => gap(p.avgLatencyMs)),
    },
    {
      name: 'P95',
      type: 'line',
      smooth: 0.3,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { width: 2, type: 'dashed' },
      itemStyle: { color: '#a78bfa' },
      data: a.series.map((p) => gap(p.p95LatencyMs)),
    },
  ],
});

export const tokensChart = (a: Analytics): Option => (c) => ({
  ...cartesian(c, labels(a), { legend: true, yFormatter: (v) => formatCompact(v) }),
  series: [
    { name: 'Input', type: 'bar', stack: 't', barMaxWidth: 20, itemStyle: { color: '#38bdf8' }, data: a.series.map((p) => gap(p.inputTokens)) },
    { name: 'Output', type: 'bar', stack: 't', barMaxWidth: 20, itemStyle: { color: '#a78bfa', borderRadius: [3, 3, 0, 0] }, data: a.series.map((p) => gap(p.outputTokens)) },
  ],
});

export const costChart = (a: Analytics): Option => (c) => ({
  ...cartesian(c, labels(a), { yFormatter: (v) => formatMoney(v, a.currency) }),
  series: [
    { name: t('chart.series.cost'), type: 'bar', barMaxWidth: 20, itemStyle: { color: c.accent, borderRadius: [3, 3, 0, 0] }, data: a.series.map((p) => gap(p.cost)) },
  ],
});

export const errorRateChart = (a: Analytics): Option => (c) => ({
  ...cartesian(c, labels(a), { yFormatter: (v) => formatPercent(v, 0), yMax: 1 }),
  series: [
    {
      name: t('chart.series.errorRate'),
      type: 'line',
      smooth: 0.3,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { width: 2 },
      itemStyle: { color: '#f87171' },
      areaStyle: { color: 'rgba(248, 113, 113, 0.14)' },
      data: a.series.map((p) => gap(p.errorRate)),
    },
  ],
});

export const stepErrorsChart = (a: Analytics): Option => (c) => ({
  ...cartesian(c, labels(a)),
  series: [{ name: t('chart.series.stepErrors'), type: 'bar', barMaxWidth: 20, itemStyle: { color: '#f87171', borderRadius: [3, 3, 0, 0] }, data: a.series.map((p) => p.stepErrors) }],
});

const modelName = (m: Analytics['models'][number]) => m.model ?? t('common.modelUnrecorded');

export const modelCallsChart = (a: Analytics): Option => (c) =>
  donut(c, a.models.map((m) => ({ name: modelName(m), value: m.calls })), (v) => t('chart.unit.calls', { value: formatCompact(v) }));

export const modelTokensChart = (a: Analytics): Option => (c) =>
  donut(c, a.models.map((m) => ({ name: modelName(m), value: m.totalTokens })), (v) => t('chart.unit.tokens', { value: formatCompact(v) }));

export const modelCostChart = (a: Analytics): Option => (c) =>
  donut(
    c,
    a.models.filter((m) => m.cost !== null).map((m) => ({ name: modelName(m), value: m.cost! })),
    (v) => formatMoney(v, a.currency),
  );

export const categoryDurationChart = (a: Analytics): Option => (c) =>
  donut(
    c,
    a.spanCategories
      .filter((s) => s.totalDurationMs > 0)
      .map((s) => ({
        name: CATEGORY_LABEL[s.category] ?? s.category,
        value: s.totalDurationMs,
        color: cssVar(`--c-${s.category}`) || undefined,
      })),
    (v) => formatDuration(v),
  );

// ---- RAG 专属图表 --------------------------------------------------------

export const scoreHistogramChart = (a: Analytics): Option => (c) => ({
  ...cartesian(c, a.rag.scoreHistogram.map((b) => b.label), { legend: true }),
  series: [
    { name: 'Top-1', type: 'bar', barMaxWidth: 24, itemStyle: { color: '#2dd4bf', borderRadius: [4, 4, 0, 0] }, data: a.rag.scoreHistogram.map((b) => b.top1) },
    { name: t('rag.chart.allHits'), type: 'bar', barMaxWidth: 24, itemStyle: { color: 'rgba(167, 139, 250, 0.72)', borderRadius: [4, 4, 0, 0] }, data: a.rag.scoreHistogram.map((b) => b.all) },
  ],
});

export const latencyBreakdownChart = (a: Analytics): Option => (c) => {
  const b = a.rag.latencyBreakdown;
  const items = [
    { name: t('rag.chart.retrieval'), value: b.retrievalMs ?? 0, color: '#2dd4bf' },
    { name: t('rag.chart.llm'), value: b.llmMs ?? 0, color: '#a78bfa' },
    { name: t('rag.chart.other'), value: b.otherMs ?? 0, color: '#64748b' },
  ].filter((x) => x.value > 0);
  return donut(c, items, (v) => formatDuration(v));
};

export const chunkLengthChart = (d: DocumentAnalysis): Option => (c) => ({
  ...cartesian(c, d.lengthHistogram.map((b) => b.label)),
  series: [
    { name: 'Chunks', type: 'bar', barMaxWidth: 28, itemStyle: { color: '#38bdf8', borderRadius: [4, 4, 0, 0] }, data: d.lengthHistogram.map((b) => b.count) },
  ],
});

export const docStatusChart = (d: DocumentAnalysis): Option => (c) => {
  const colorOf: Record<string, string> = { completed: '#4ade80', failed: '#f87171', indexing: '#38bdf8', pending: '#fbbf24' };
  return donut(
    c,
    d.statuses.map((s) => ({ name: s.status, value: s.count, color: colorOf[s.status] ?? '#94a3b8' })),
    (v) => `${v}`,
  );
};

export const compareLatencyChart = (items: CompareItem[]): Option => (c) => ({
  ...cartesian(c, items.map((i) => i.name), { legend: true, yFormatter: (v) => formatDuration(v) }),
  series: [
    { name: t('chart.series.avg'), type: 'bar', barMaxWidth: 26, itemStyle: { color: '#2dd4bf', borderRadius: [4, 4, 0, 0] }, data: items.map((i) => i.metrics.avgLatencyMs ?? 0) },
    { name: 'P95', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#a78bfa', borderRadius: [4, 4, 0, 0] }, data: items.map((i) => i.metrics.p95LatencyMs ?? 0) },
  ],
});

export const compareQualityChart = (items: CompareItem[]): Option => (c) => ({
  ...cartesian(c, items.map((i) => i.name), { legend: true, yFormatter: (v) => formatPercent(v, 0), yMax: 1 }),
  series: [
    { name: t('rag.kpi.avgTop1'), type: 'bar', barMaxWidth: 24, itemStyle: { color: '#38bdf8', borderRadius: [4, 4, 0, 0] }, data: items.map((i) => i.metrics.avgTop1Score ?? 0) },
    { name: t('docs.kpi.coverage'), type: 'bar', barMaxWidth: 24, itemStyle: { color: '#2dd4bf', borderRadius: [4, 4, 0, 0] }, data: items.map((i) => i.documents.coverageRate ?? 0) },
    { name: t('rag.kpi.zeroHit'), type: 'bar', barMaxWidth: 24, itemStyle: { color: '#f87171', borderRadius: [4, 4, 0, 0] }, data: items.map((i) => i.metrics.zeroHitRate ?? 0) },
  ],
});

/**
 * 采集数据里有没有记录 Token 用量。记录了 0 也算有：
 * 完整记录的 0+0 要正常画出零值，不能和「没有记录用量」混为一谈。
 */
export const hasUsage = (a: Analytics | null | undefined): boolean =>
  !!a && (a.summary.totalTokens !== null || a.series.some((p) => p.totalTokens !== null && p.totalTokens > 0));

/** 成本同理：算出来的 0（完整记录的零用量）照常画；只有算不出来才是空态。 */
export const hasCost = (a: Analytics | null | undefined): boolean =>
  !!a && (a.summary.cost.amount !== null || a.series.some((p) => p.cost !== null && p.cost > 0));

export const hasSeries = (a: Analytics | null, pick: (p: Analytics['series'][number]) => number | null): boolean =>
  !!a && a.series.some((p) => {
    const v = pick(p);
    return v !== null && v > 0;
  });
