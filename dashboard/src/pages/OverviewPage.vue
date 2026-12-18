<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { api, type Analytics } from '../api';
import EChart from '../components/EChart.vue';
import RangePicker from '../components/RangePicker.vue';
import StatCard from '../components/StatCard.vue';
import {
  hasSeries,
  latencyBreakdownChart,
  latencyChart,
  requestsChart,
  scoreHistogramChart,
  tokensChart,
} from '../lib/analyticsCharts';
import {
  costHint,
  costLabel,
  formatCompact,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatPercent,
} from '../lib/format';
import { t } from '../lib/i18n';
import { useProject } from '../lib/project';
import { rangeFromQuery, resolveRange } from '../lib/range';
import { useAsync } from '../lib/useAsync';

const route = useRoute();
const router = useRouter();
const { project } = useProject();
const projectId = computed(() => project.value!.id);
const cfg = computed(() => project.value?.config ?? null);

const { data, loading, error, run } = useAsync<Analytics>(() =>
  api.analytics(projectId.value, resolveRange(rangeFromQuery(route.query))),
);
onMounted(run);
watch(() => route.query, run);

const s = computed(() => data.value?.summary ?? null);
const rag = computed(() => data.value?.rag ?? null);
const projectEmpty = computed(() => project.value!.stats.traceCount === 0);
const rangeEmpty = computed(() => !!data.value && data.value.summary.totalRequests === 0);
const busy = computed(() => loading.value && !data.value);

const fmtScore = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toFixed(3));

const tokenSub = computed(() => {
  if (!s.value || s.value.totalTokens === null) {
    return t('overview.noTokenUsage');
  }
  return `${formatCompact(s.value.inputTokens)} in · ${formatCompact(s.value.outputTokens)} out`;
});

const maxDocHits = computed(() => Math.max(1, ...(rag.value?.topDocuments.map((d) => d.hits) ?? [1])));

function openTrace(traceId: string): void {
  void router.push(`/kb/${projectId.value}/traces/${encodeURIComponent(traceId)}`);
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>{{ project!.name }}</h1>
        <div class="desc">
          <template v-if="data?.range.dataFrom != null">
            {{ t('overview.dataRange', { from: formatDateTime(data.range.dataFrom), to: formatDateTime(data.range.dataTo) }) }}
          </template>
          <template v-else>{{ t('overview.desc', { name: project!.name }) }}</template>
        </div>
        <div v-if="cfg" class="cfg-ribbon">
          <span v-if="cfg.llmModelKey" class="cfg-pill">LLM: {{ cfg.llmModelKey }}</span>
          <span v-if="cfg.embeddingModelKey" class="cfg-pill">Embed: {{ cfg.embeddingModelKey }}</span>
          <span v-if="cfg.chunking?.strategy" class="cfg-pill">{{ cfg.chunking.strategy }} {{ cfg.chunking.size }}/{{ cfg.chunking.overlap }}</span>
          <span v-if="cfg.retrieval?.topK != null" class="cfg-pill">topK {{ cfg.retrieval.topK }}</span>
          <span v-if="cfg.retrieval?.scoreThreshold != null" class="cfg-pill">threshold {{ cfg.retrieval.scoreThreshold }}</span>
          <span v-if="cfg.vectorStore?.driver" class="cfg-pill">{{ cfg.vectorStore.driver }}</span>
        </div>
      </div>
      <RangePicker />
    </div>

    <div v-if="error" class="alert">{{ error }}</div>

    <div v-if="projectEmpty" class="card empty">
      <div class="title">{{ t('overview.emptyTitle') }}</div>
      <div>{{ t('overview.emptyDesc') }}</div>
      <RouterLink class="btn primary" :to="`/kb/${projectId}/upload`">{{ t('overview.upload') }}</RouterLink>
    </div>

    <template v-else>
      <div class="grid cols-4">
        <StatCard
          :label="t('overview.kpi.totalRequests')"
          :loading="busy"
          :value="formatNumber(s?.totalRequests)"
          :sub="rag ? t('rag.kpi.splitSub', { chat: rag.chatCount, retrieval: rag.retrievalCount }) : undefined"
        />
        <StatCard
          :label="t('overview.kpi.successRate')"
          :loading="busy"
          :value="formatPercent(s?.successRate)"
          tone="ok"
          :sub="s ? t('overview.kpi.successSub', { count: formatNumber(s.successCount) }) : undefined"
        />
        <StatCard
          :label="t('rag.kpi.avgTop1')"
          :loading="busy"
          :value="fmtScore(rag?.avgTop1Score)"
          tone="accent"
          :sub="rag?.avgHitScore != null ? t('rag.kpi.avgHitSub', { score: fmtScore(rag.avgHitScore) }) : undefined"
        />
        <StatCard
          :label="t('rag.kpi.zeroHit')"
          :loading="busy"
          :value="formatPercent(rag?.zeroHitRate)"
          :tone="rag && rag.zeroHitCount > 0 ? 'err' : 'ok'"
          :sub="rag ? `${t('rag.kpi.zeroHitSub', { count: rag.zeroHitCount, total: rag.totalRetrievals })}${rag.underTopKCount ? t('rag.kpi.underTopK', { count: rag.underTopKCount }) : ''}` : undefined"
        />
        <StatCard
          :label="t('overview.kpi.avgLatency')"
          :loading="busy"
          :value="formatDuration(s?.avgLatencyMs)"
          tone="info"
          :sub="rag ? t('rag.kpi.latencySub', { ret: formatDuration(rag.latencyBreakdown.retrievalMs), llm: formatDuration(rag.latencyBreakdown.llmMs) }) : undefined"
        />
        <StatCard
          :label="t('overview.kpi.p95')"
          :loading="busy"
          :value="formatDuration(s?.p95LatencyMs)"
          :sub="s?.p50LatencyMs != null ? `P50 ${formatDuration(s.p50LatencyMs)}` : undefined"
        />
        <StatCard
          :label="t('overview.kpi.totalTokens')"
          :loading="busy"
          :value="s?.totalTokens == null ? t('common.unrecorded') : formatCompact(s.totalTokens)"
          :tone="s?.totalTokens == null ? 'muted' : undefined"
          :sub="tokenSub"
        />
        <StatCard
          :label="t('overview.kpi.estimatedCost')"
          :loading="busy"
          :value="s ? costLabel(s.cost, data!.currency) : '—'"
          :tone="s && (s.cost.status === 'unknown' || s.cost.status === 'no_usage') ? 'muted' : undefined"
          :sub="s ? (s.cost.status === 'unknown' ? t('cost.sub.unknown') : s.cost.status === 'partial' ? t('cost.sub.partial') : s.cost.status === 'no_usage' ? t('cost.sub.noUsage') : t('cost.sub.configured')) : undefined"
          :hint="costHint(s?.cost)"
        />
      </div>

      <div v-if="s?.cost.status === 'unknown' || s?.cost.status === 'partial'" class="alert info tip">
        {{ costHint(s.cost) }}
        <RouterLink :to="`/kb/${projectId}/settings`">{{ t('common.goToSettings') }}</RouterLink>
      </div>

      <div v-if="rangeEmpty" class="card empty tip">
        <div class="title">{{ t('overview.rangeEmptyTitle') }}</div>
        <div>
          {{ t('overview.rangeEmptyDesc', { from: formatDateTime(data!.range.dataFrom ?? project!.stats.firstTraceAt), to: formatDateTime(data!.range.dataTo ?? project!.stats.lastTraceAt) }) }}
        </div>
      </div>

      <div v-else-if="data" class="grid cols-2 charts">
        <div class="card">
          <div class="card-head">
            <h2>{{ t('rag.chart.scoreHist') }}</h2>
            <span class="sub">{{ t('rag.chart.scoreHistSub') }}</span>
          </div>
          <div class="card-body">
            <EChart :option="scoreHistogramChart(data)" :empty="!data.rag.totalRetrievals" :empty-text="t('rag.chart.noRetrieval')" />
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <h2>{{ t('rag.chart.latencySplit') }}</h2>
            <span class="sub">{{ t('rag.chart.latencySplitSub') }}</span>
          </div>
          <div class="card-body">
            <EChart
              :option="latencyBreakdownChart(data)"
              :empty="!(data.rag.latencyBreakdown.retrievalMs || data.rag.latencyBreakdown.llmMs)"
              :empty-text="t('chart.noStepDuration')"
            />
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>{{ t('overview.chart.requests') }}</h2></div>
          <div class="card-body"><EChart :option="requestsChart(data)" /></div>
        </div>

        <div class="card">
          <div class="card-head"><h2>{{ t('overview.chart.latency') }}</h2><span class="sub">{{ t('overview.chart.latencySub') }}</span></div>
          <div class="card-body"><EChart :option="latencyChart(data)" :empty="!hasSeries(data, (p) => p.avgLatencyMs)" /></div>
        </div>

        <div class="card">
          <div class="card-head">
            <h2>{{ t('rag.chart.topDocs') }}</h2>
            <span class="sub">{{ t('rag.chart.topDocsSub') }}</span>
          </div>
          <div v-if="!data.rag.topDocuments.length" class="empty" style="padding: 36px">{{ t('rag.chart.noRetrieval') }}</div>
          <div v-else class="card-body doc-bars">
            <div v-for="d in data.rag.topDocuments" :key="d.documentId ?? d.documentName" class="doc-bar-row">
              <div class="doc-bar-head">
                <span class="ellipsis" :title="d.documentName">{{ d.documentName }}</span>
                <span class="num muted">
                  {{ d.hits }} · {{ fmtScore(d.avgScore) }}
                </span>
              </div>
              <div class="doc-bar-track">
                <span class="doc-bar-fill" :style="{ width: `${Math.round((d.hits / maxDocHits) * 100)}%` }" />
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h2>{{ t('overview.chart.tokens') }}</h2></div>
          <div class="card-body"><EChart :option="tokensChart(data)" :empty="!hasSeries(data, (p) => p.totalTokens)" :empty-text="t('chart.noTokens')" /></div>
        </div>

        <div class="card span-2">
          <div class="card-head">
            <h2>{{ t('rag.chart.lowScore') }}</h2>
            <span class="sub">{{ t('rag.chart.lowScoreSub') }}</span>
          </div>
          <div v-if="!data.rag.lowScoreQueries.length" class="empty" style="padding: 32px">{{ t('rag.chart.noRetrieval') }}</div>
          <div v-else class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th>{{ t('rag.col.query') }}</th>
                  <th>Kind</th>
                  <th class="right">{{ t('rag.col.hits') }}</th>
                  <th class="right">{{ t('rag.col.top1') }}</th>
                  <th class="right">{{ t('traces.col.duration') }}</th>
                  <th>{{ t('traces.col.startedAt') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="q in data.rag.lowScoreQueries" :key="q.traceId" class="clickable" @click="openTrace(q.traceId)">
                  <td class="query-cell"><div class="ellipsis" :title="q.query">{{ q.query }}</div></td>
                  <td><span class="tag">{{ q.kind ?? 'rag' }}</span></td>
                  <td class="right num" :class="{ err: q.hitCount === 0 }">{{ q.hitCount }}</td>
                  <td class="right num" :class="q.hitCount === 0 ? 'err' : (q.top1Score ?? 0) < (rag?.configuredThreshold ?? 0.4) ? 'warn' : 'accent'">
                    {{ fmtScore(q.top1Score) }}
                  </td>
                  <td class="right num">{{ formatDuration(q.durationMs) }}</td>
                  <td class="num muted nowrap">{{ formatDateTime(q.startedAt) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.cfg-ribbon {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}
.cfg-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(45, 212, 191, 0.2);
  background: rgba(45, 212, 191, 0.07);
  color: #99f6e4;
  font-family: var(--font-mono);
  font-size: 11px;
}
.charts {
  margin-top: 14px;
}
.tip {
  margin-top: 14px;
}
.span-2 {
  grid-column: 1 / -1;
}
.doc-bars {
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.doc-bar-row {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.doc-bar-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
}
.doc-bar-track {
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}
.doc-bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #2dd4bf, #38bdf8);
}
.query-cell {
  max-width: 440px;
}
.nowrap {
  white-space: nowrap;
}
.err { color: #fca5a5; font-weight: 600; }
.warn { color: #fcd34d; }
.accent { color: #5eead4; }
</style>
