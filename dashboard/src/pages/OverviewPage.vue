<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { api, type Analytics } from '../api';
import EChart from '../components/EChart.vue';
import ScopeFilters from '../components/ScopeFilters.vue';
import StatCard from '../components/StatCard.vue';
import {
  categoryDurationChart,
  hasSeries,
  hasUsage,
  latencyBreakdownChart,
  latencyChart,
  requestsChart,
  scoreHistogramChart,
  tokensChart,
} from '../lib/analyticsCharts';
import { usageLabel, outputCard } from '../lib/evidence';
import {
  costHint,
  missingSplit,
  costLabel,
  formatCompact,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatPercent,
} from '../lib/format';
import { t } from '../lib/i18n';
import { encodeListQuery, projectRoute, traceRoute } from '../lib/links';
import { capabilitiesOf, useProject } from '../lib/project';
import { useScope } from '../lib/scope';
import { useAsync } from '../lib/useAsync';

const route = useRoute();
const router = useRouter();
const { project } = useProject();
const projectId = computed(() => project.value!.id);
const cfg = computed(() => project.value?.config ?? null);
const caps = computed(() => capabilitiesOf(project.value));
const scope = useScope();

const { data, loading, error, run } = useAsync<Analytics>(() => api.analytics(projectId.value, scope.api.value));
onMounted(run);
watch(() => route.query, run);

const s = computed(() => data.value?.summary ?? null);
const rag = computed(() => data.value?.rag ?? null);
const projectEmpty = computed(() => project.value!.stats.traceCount === 0);
const rangeEmpty = computed(() => !!data.value && data.value.summary.totalRequests === 0);
const busy = computed(() => loading.value && !data.value);

/** Agent 专属指标只在 Agent 数据上显示；RAG 召回指标只在 RAG 数据上显示。混合应用按来源筛选切换。 */
const showAgent = computed(() => caps.value.hasAgent && scope.source.value !== 'elpis-rag');
const showRag = computed(() => caps.value.hasRag && scope.source.value !== 'elpis-agent');
/** Agent 切片：纯 Agent 应用，或已筛选 Agent 来源。混合应用未切片时不算。 */
const agentSlice = computed(() => showAgent.value && !showRag.value);
/** 有用量但缺输入/输出拆分：成本算不了的原因不是没配价。 */
const noSplit = computed(() => missingSplit(data.value?.summary.cost, data.value?.summary));
/** 记录了用量（哪怕全是 0）就画图；只有完全没记录才显示空态。 */
const usageRecorded = computed(() => hasUsage(data.value));
const outCard = computed(() => outputCard(data.value?.summary, agentSlice.value));

const fmtScore = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toFixed(3));

const tokenSub = computed(() => {
  if (!s.value || s.value.totalTokens === null) {
    return t('overview.noTokenUsage');
  }
  const split = `${formatCompact(s.value.inputTokens)} in · ${formatCompact(s.value.outputTokens)} out`;
  return s.value.tracesWithUsage < s.value.totalRequests
    ? `${split}${t('overview.tokenPartial', { withUsage: s.value.tracesWithUsage, total: s.value.totalRequests })}`
    : split;
});
const tokenValue = computed(() => {
  if (!s.value) return '—';
  if (s.value.totalTokens === null) return t('common.unrecorded');
  return `${s.value.usageStatus === 'partial' ? '≥ ' : ''}${formatCompact(s.value.totalTokens)}`;
});

const maxDocHits = computed(() => Math.max(1, ...(rag.value?.topDocuments.map((d) => d.hits) ?? [1])));

/** 从指标进入同一筛选范围的列表。 */
const listLink = (extra: Record<string, string> = {}) => projectRoute(projectId.value, 'traces', { ...scope.link.value, ...extra });

function openTrace(traceId: string): void {
  void router.push(traceRoute(projectId.value, traceId, { list: encodeListQuery(scope.link.value) }));
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="head-copy">
        <h1 class="ellipsis" :title="project!.name">{{ project!.name }}</h1>
        <div class="desc">
          <template v-if="data?.range.dataFrom != null">
            {{ t('overview.dataRange', { from: formatDateTime(data.range.dataFrom), to: formatDateTime(data.range.dataTo) }) }}
          </template>
          <template v-else>{{ t('overview.desc', { name: project!.name }) }}</template>
        </div>
        <div v-if="cfg && showRag" class="cfg-ribbon">
          <span v-if="cfg.llmModelKey" class="cfg-pill">LLM: {{ cfg.llmModelKey }}</span>
          <span v-if="cfg.embeddingModelKey" class="cfg-pill">Embed: {{ cfg.embeddingModelKey }}</span>
          <span v-if="cfg.chunking?.strategy" class="cfg-pill">{{ cfg.chunking.strategy }} {{ cfg.chunking.size }}/{{ cfg.chunking.overlap }}</span>
          <span v-if="cfg.retrieval?.topK != null" class="cfg-pill">topK {{ cfg.retrieval.topK }}</span>
          <span v-if="cfg.retrieval?.scoreThreshold != null" class="cfg-pill">threshold {{ cfg.retrieval.scoreThreshold }}</span>
          <span v-if="cfg.vectorStore?.driver" class="cfg-pill">{{ cfg.vectorStore.driver }}</span>
        </div>
      </div>
      <ScopeFilters v-if="!projectEmpty" :project-id="projectId" />
    </div>

    <div v-if="error" class="alert" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="btn sm" style="margin-left: 10px" @click="run">{{ t('common.retry') }}</button>
    </div>

    <div v-if="projectEmpty" class="card empty" data-state="empty">
      <div class="title">{{ t('overview.emptyTitle') }}</div>
      <div class="empty-copy">{{ t('overview.emptyAgentDesc') }}</div>
      <div class="row wrap" style="justify-content: center">
        <RouterLink class="btn primary" :to="projectRoute(projectId, 'upload', { mode: 'agent' })">{{ t('overview.uploadAgent') }}</RouterLink>
        <RouterLink class="btn" :to="projectRoute(projectId, 'upload', { mode: 'rag' })">{{ t('overview.connectRag') }}</RouterLink>
      </div>
    </div>

    <template v-else>
      <div class="grid cols-4">
        <StatCard
          data-kpi="requests"
          :label="t('overview.kpi.rootRequests')"
          :loading="busy"
          :value="formatNumber(s?.totalRequests)"
          :sub="showRag && rag && !showAgent ? t('rag.kpi.splitSub', { chat: rag.chatCount, retrieval: rag.retrievalCount }) : t('overview.kpi.totalRequestsSub')"
          :hint="t('overview.kpi.totalRequestsHint')"
          :to="listLink()"
          :link-label="t('overview.viewList')"
        />
        <StatCard
          data-kpi="completed"
          :data-card="outCard?.kind ?? 'status'"
          :label="outCard?.kind === 'output' ? t('overview.kpi.completed') : showAgent ? t('overview.kpi.statusSuccess') : t('overview.kpi.successRate')"
          :loading="busy"
          :value="formatPercent(outCard?.rate ?? null)"
          tone="ok"
          :sub="outCard && s ? (outCard.kind === 'output' ? t('overview.kpi.completedSub', { count: formatNumber(outCard.count), total: formatNumber(s.totalRequests) }) : showAgent ? t('overview.kpi.statusSuccessSub', { count: formatNumber(outCard.count), total: formatNumber(s.totalRequests) }) : t('overview.kpi.successSub', { count: formatNumber(outCard.count) })) : undefined"
          :hint="outCard?.kind === 'output' ? t('evidence.output.hint') : showAgent ? t('overview.kpi.statusSuccessHint') : undefined"
          :to="listLink(outCard?.query ?? { status: 'success' })"
        />
        <template v-if="showAgent">
          <StatCard
            data-kpi="execution-errors"
            :label="t('overview.kpi.execErrorRequests')"
            :loading="busy"
            :value="formatNumber(s?.executionErrorRequests ?? s?.tracesWithStepErrors)"
            :tone="(s?.executionErrorRequests ?? s?.tracesWithStepErrors) ? 'err' : undefined"
            :sub="s ? t('overview.kpi.execErrorSub', { rate: formatPercent(s.executionErrorRate ?? null), steps: s.executionErrors ?? s.stepErrorCount, blocked: s.blockedSteps ?? 0, retries: s.retries ?? 0 }) : undefined"
            :hint="t('overview.kpi.execErrorHint')"
            :to="listLink({ hasExecutionError: 'true' })"
          />
          <StatCard
            data-kpi="run-errors"
            :label="t('overview.kpi.runErrors')"
            :loading="busy"
            :value="formatPercent(s?.errorRate)"
            :tone="s?.errorCount ? 'err' : undefined"
            :sub="s ? t('overview.kpi.runErrorsSub', { count: formatNumber(s.errorCount), total: formatNumber(s.totalRequests) }) : undefined"
            :hint="t('overview.kpi.runErrorsHint')"
            :to="listLink({ status: 'error' })"
          />
        </template>
        <template v-if="showRag">
          <StatCard
            data-kpi="top1"
            :label="t('rag.kpi.avgTop1')"
            :loading="busy"
            :value="fmtScore(rag?.avgTop1Score)"
            tone="accent"
            :sub="rag?.avgHitScore != null ? t('rag.kpi.avgHitSub', { score: fmtScore(rag.avgHitScore) }) : undefined"
          />
          <StatCard
            data-kpi="zero-hit"
            :label="t('rag.kpi.zeroHit')"
            :loading="busy"
            :value="formatPercent(rag?.zeroHitRate)"
            :tone="rag && rag.zeroHitCount > 0 ? 'err' : 'ok'"
            :sub="rag ? `${t('rag.kpi.zeroHitSub', { count: rag.zeroHitCount, total: rag.totalRetrievals })}${rag.underTopKCount ? t('rag.kpi.underTopK', { count: rag.underTopKCount }) : ''}` : undefined"
          />
        </template>
        <StatCard
          data-kpi="p50"
          :label="t('overview.kpi.p50')"
          :loading="busy"
          :value="formatDuration(s?.p50LatencyMs)"
          tone="info"
          :sub="s ? t('overview.kpi.samplesSub', { count: formatNumber(s.latencySamples ?? s.totalRequests), avg: formatDuration(s.avgLatencyMs) }) : undefined"
          :hint="t('overview.kpi.latencyHint')"
        />
        <StatCard
          data-kpi="p95"
          :label="t('overview.kpi.p95')"
          :loading="busy"
          :value="formatDuration(s?.p95LatencyMs)"
          :sub="s?.p99LatencyMs != null ? `P99 ${formatDuration(s.p99LatencyMs)}` : undefined"
          :hint="t('overview.kpi.latencyHint')"
        />
        <StatCard
          data-kpi="tokens"
          :label="t('overview.kpi.totalTokens')"
          :loading="busy"
          :value="tokenValue"
          :tone="s?.totalTokens == null ? 'muted' : undefined"
          :sub="tokenSub"
          :hint="s?.usageStatus ? usageLabel(s.usageStatus) : undefined"
        />
        <StatCard
          data-kpi="cost"
          :label="t('overview.kpi.estimatedCost')"
          :loading="busy"
          :value="s ? costLabel(s.cost, data!.currency) : '—'"
          :tone="s && (s.cost.status === 'unknown' || s.cost.status === 'no_usage') ? 'muted' : undefined"
          :sub="s ? (noSplit ? t('cost.sub.noSplit') : s.cost.status === 'unknown' ? t('cost.sub.unknown') : s.cost.status === 'partial' ? t('cost.sub.partial') : s.cost.status === 'no_usage' ? t('cost.sub.noUsage') : s.cost.assumedModel ? t('cost.sub.assumed') : t('cost.sub.configured')) : undefined"
          :hint="costHint(s?.cost, s)"
        />
      </div>

      <div v-if="s?.cost.status === 'unknown' || s?.cost.status === 'partial'" class="alert info tip" data-notice="cost" :data-reason="noSplit ? 'no-split' : undefined">
        {{ costHint(s.cost, s) }}
        <RouterLink v-if="!noSplit" :to="projectRoute(projectId, 'settings')">{{ t('common.goToSettings') }}</RouterLink>
      </div>

      <div v-if="rangeEmpty" class="card empty tip" data-state="range-empty">
        <div class="title">{{ scope.source.value || scope.name.value ? t('overview.scopeEmptyTitle') : t('overview.rangeEmptyTitle') }}</div>
        <div>
          {{ t('overview.rangeEmptyDesc', { from: formatDateTime(data!.range.dataFrom ?? project!.stats.firstTraceAt), to: formatDateTime(data!.range.dataTo ?? project!.stats.lastTraceAt) }) }}
        </div>
        <RouterLink class="btn" :to="projectRoute(projectId, 'overview')">{{ t('common.clearFilters') }}</RouterLink>
      </div>

      <div v-else-if="data" class="grid cols-2 charts">
        <div class="card">
          <div class="card-head"><h2>{{ t('overview.chart.requests') }}</h2></div>
          <div class="card-body"><EChart :option="requestsChart(data)" /></div>
        </div>

        <div class="card">
          <div class="card-head"><h2>{{ t('overview.chart.latency') }}</h2><span class="sub">{{ t('overview.chart.latencySub') }}</span></div>
          <div class="card-body"><EChart :option="latencyChart(data)" :empty="!hasSeries(data, (p) => p.avgLatencyMs)" /></div>
        </div>

        <div class="card">
          <div class="card-head"><h2>{{ t('overview.chart.tokens') }}</h2></div>
          <div class="card-body"><EChart :option="tokensChart(data)" :empty="!usageRecorded" :empty-text="t('chart.noTokens')" data-chart="tokens" :data-empty="!usageRecorded" /></div>
        </div>

        <template v-if="showAgent">
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.perf.byCategory') }}</h2><span class="sub">{{ t('overview.chart.categorySub') }}</span></div>
            <div class="card-body">
              <EChart :option="categoryDurationChart(data)" :empty="!data.spanCategories.some((c) => c.totalDurationMs > 0)" :empty-text="t('chart.noStepDuration')" />
            </div>
          </div>

          <div class="card span-2" data-table="names">
            <div class="card-head"><h2>{{ t('overview.byAgent') }}</h2><span class="sub">{{ t('overview.byAgentSub') }}</span></div>
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th>{{ t('analytics.requests.col.name') }}</th><th class="right">{{ t('analytics.requests.col.requests') }}</th><th class="right" data-col="name-status">{{ t('overview.col.completed') }}</th><th class="right">{{ t('analytics.requests.col.avg') }}</th><th class="right">P95</th><th class="right">Tokens</th></tr></thead>
                <tbody>
                  <tr v-for="n in data.names" :key="n.name">
                    <td class="name-cell"><RouterLink class="ellipsis" :title="n.name" :to="listLink({ name: n.name })">{{ n.name }}</RouterLink></td>
                    <td class="right num">{{ n.requests }}</td>
                    <td class="right num">{{ formatPercent(n.requests ? n.success / n.requests : null) }}</td>
                    <td class="right num">{{ formatDuration(n.avgLatencyMs) }}</td>
                    <td class="right num">{{ formatDuration(n.p95LatencyMs) }}</td>
                    <td class="right num">{{ n.totalTokens === null ? t('common.unrecorded') : formatCompact(n.totalTokens) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </template>

        <template v-if="showRag">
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
                  <tr v-for="q in data.rag.lowScoreQueries" :key="q.traceId" class="clickable" tabindex="0" @click="openTrace(q.traceId)" @keydown.enter="openTrace(q.traceId)">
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
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.head-copy {
  min-width: 0;
  max-width: 100%;
}
.head-copy h1 {
  max-width: min(100%, 720px);
}
.empty-copy {
  max-width: 520px;
}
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
.name-cell {
  max-width: 320px;
}
.name-cell a {
  display: block;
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
