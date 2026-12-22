<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { api, type Analytics } from '../api';
import EChart from '../components/EChart.vue';
import ScopeFilters from '../components/ScopeFilters.vue';
import StatCard from '../components/StatCard.vue';
import StatusBadge from '../components/StatusBadge.vue';
import {
  categoryDurationChart, costChart, hasCost, hasSeries, hasUsage, latencyChart, modelCostChart, modelTokensChart,
  requestsChart, stepErrorsChart, tokensChart,
} from '../lib/analyticsCharts';
import {
  CATEGORY_LABEL, costHint, costLabel, missingSplit, formatCompact, formatDateTime, formatDuration, formatMoney,
  formatNumber, formatPercent,
} from '../lib/format';
import { usageLabel, outputCard } from '../lib/evidence';
import { t } from '../lib/i18n';
import { encodeListQuery, projectRoute, traceRoute } from '../lib/links';
import { capabilitiesOf, useProject } from '../lib/project';
import { useScope } from '../lib/scope';
import { useAsync } from '../lib/useAsync';

const route = useRoute();
const { project } = useProject();
const projectId = computed(() => project.value!.id);
const caps = computed(() => capabilitiesOf(project.value));
const scope = useScope();
const showAgent = computed(() => caps.value.hasAgent && scope.source.value !== 'elpis-rag');
/** Agent 切片：纯 Agent 应用，或已筛选 Agent 来源。混合应用未切片时不算。 */
const agentSlice = computed(() => showAgent.value && !(caps.value.hasRag && scope.source.value !== 'elpis-agent'));

// 与总览、列表使用同一组筛选（时间、来源、名称），同一范围下根请求数一致。
const { data, loading, error, run } = useAsync<Analytics>(() => api.analytics(projectId.value, scope.api.value));
onMounted(run);
watch(() => route.query, run);

const s = computed(() => data.value?.summary ?? null);
const busy = computed(() => loading.value && !data.value);
const empty = computed(() => !!data.value && data.value.summary.totalRequests === 0);
const noSplit = computed(() => missingSplit(data.value?.summary.cost, data.value?.summary));
const usageRecorded = computed(() => hasUsage(data.value));
const outCard = computed(() => outputCard(data.value?.summary, agentSlice.value));
const traceLink = (id: string) => traceRoute(projectId.value, id, { list: encodeListQuery(scope.link.value) });
const listLink = (extra: Record<string, string> = {}) => projectRoute(projectId.value, 'traces', { ...scope.link.value, ...extra });
const inferredSpans = computed(() => data.value?.spanCategories.reduce((n, c) => n + c.inferredCount, 0) ?? 0);
const pricedModels = computed(() => data.value?.models.filter((m) => m.cost !== null).length ?? 0);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>{{ t('analytics.title') }}</h1>
        <div class="desc">{{ t('analytics.desc') }}</div>
      </div>
      <ScopeFilters :project-id="projectId" />
    </div>

    <div v-if="error" class="alert" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="btn sm" style="margin-left: 10px" @click="run">{{ t('common.retry') }}</button>
    </div>

    <div v-if="empty" class="card empty">
      <div class="title">{{ project!.stats.traceCount ? t('overview.rangeEmptyTitle') : t('overview.emptyTitle') }}</div>
      <div v-if="project!.stats.traceCount">
        {{ t('analytics.rangeEmptyDesc', { from: formatDateTime(project!.stats.firstTraceAt), to: formatDateTime(project!.stats.lastTraceAt) }) }}
      </div>
      <RouterLink v-else class="btn primary" :to="projectRoute(projectId, 'upload')">{{ t('overview.upload') }}</RouterLink>
    </div>

    <template v-else>
      <!-- 请求 -->
      <section class="section" style="margin-top: 0">
        <div class="section-title"><h2>{{ t('analytics.requests.title') }}</h2></div>
        <div class="grid cols-4">
          <StatCard data-kpi="requests" :label="t('overview.kpi.rootRequests')" :loading="busy" :value="formatNumber(s?.totalRequests)" :sub="t('overview.kpi.totalRequestsSub')" :to="listLink()" :link-label="t('overview.viewList')" />
          <StatCard
            data-kpi="completed" :data-card="outCard?.kind ?? 'status'"
            :label="outCard?.kind === 'output' ? t('overview.kpi.completed') : showAgent ? t('overview.kpi.statusSuccess') : t('analytics.requests.successRate')"
            :loading="busy" :value="formatPercent(outCard?.rate ?? null)" tone="ok"
            :sub="outCard && s ? (showAgent ? t('overview.kpi.statusSuccessSub', { count: formatNumber(outCard.count), total: formatNumber(s.totalRequests) }) : t('analytics.requests.count', { count: outCard.count })) : undefined"
            :hint="outCard?.kind === 'output' ? t('evidence.output.hint') : showAgent ? t('overview.kpi.statusSuccessHint') : undefined"
            :to="listLink(outCard?.query ?? { status: 'success' })"
          />
          <StatCard data-kpi="run-errors" :label="showAgent ? t('overview.kpi.runErrors') : t('analytics.requests.errorRate')" :loading="busy" :value="formatPercent(s?.errorRate)" :tone="s?.errorCount ? 'err' : undefined" :sub="s ? t('overview.kpi.runErrorsSub', { count: formatNumber(s.errorCount), total: formatNumber(s.totalRequests) }) : undefined" :hint="t('overview.kpi.runErrorsHint')" :to="listLink({ status: 'error' })" />
          <StatCard
            :label="t('analytics.requests.incomplete')" :loading="busy" :value="formatPercent(s?.incompleteRate)" :tone="s?.incompleteCount ? 'warn' : undefined"
            :sub="s ? t('analytics.requests.incompleteSub', { incomplete: s.incompleteCount, blocked: s.blockedCount }) : undefined"
            :hint="t('status.hint.incomplete')"
          />
        </div>
        <div v-if="data" class="grid cols-2 gap-top">
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.requests.trend') }}</h2></div>
            <div class="card-body"><EChart :option="requestsChart(data)" /></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.requests.byName') }}</h2><span class="sub">{{ t('analytics.requests.byNameSub') }}</span></div>
            <div class="table-wrap scroll">
              <table class="table">
                <thead><tr><th>{{ t('analytics.requests.col.name') }}</th><th class="right">{{ t('analytics.requests.col.requests') }}</th><th class="right" data-col="name-status">{{ showAgent ? t('overview.col.completed') : t('analytics.requests.col.successRate') }}</th><th class="right">{{ t('analytics.requests.col.avg') }}</th><th class="right">P95</th><th class="right">Tokens</th></tr></thead>
                <tbody>
                  <tr v-for="n in data.names" :key="n.name">
                    <td class="name-cell"><RouterLink class="ellipsis" :title="n.name" :to="listLink({ name: n.name })">{{ n.name }}</RouterLink></td>
                    <td class="right num">{{ n.requests }}</td>
                    <td class="right num">{{ formatPercent(n.requests ? n.success / n.requests : null) }}</td>
                    <td class="right num">{{ formatDuration(n.avgLatencyMs) }}</td>
                    <td class="right num">{{ formatDuration(n.p95LatencyMs) }}</td>
                    <td class="right num">{{ formatCompact(n.totalTokens) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <!-- 性能 -->
      <section class="section">
        <div class="section-title"><h2>{{ t('analytics.perf.title') }}</h2></div>
        <div class="grid cols-4">
          <StatCard :label="t('analytics.perf.avg')" :loading="busy" :value="formatDuration(s?.avgLatencyMs)" />
          <StatCard label="P50" :loading="busy" :value="formatDuration(s?.p50LatencyMs)" :sub="s ? t('analytics.perf.samples', { count: formatNumber(s.latencySamples ?? s.totalRequests) }) : undefined" :hint="t('overview.kpi.latencyHint')" />
          <StatCard label="P95" :loading="busy" :value="formatDuration(s?.p95LatencyMs)" />
          <StatCard label="P99" :loading="busy" :value="formatDuration(s?.p99LatencyMs)" :sub="s?.maxLatencyMs != null ? t('overview.kpi.maxSub', { value: formatDuration(s.maxLatencyMs) }) : undefined" />
        </div>
        <div v-if="data" class="grid cols-2 gap-top">
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.perf.trend') }}</h2></div>
            <div class="card-body"><EChart :option="latencyChart(data)" :empty="!hasSeries(data, (p) => p.avgLatencyMs)" /></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.perf.byCategory') }}</h2><span class="sub">{{ t('analytics.perf.byCategorySub') }}</span></div>
            <div class="card-body">
              <EChart :option="categoryDurationChart(data)" :empty="!data.spanCategories.some((c) => c.totalDurationMs > 0)" :empty-text="t('chart.noStepDuration')" />
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.perf.categoryTable') }}</h2></div>
            <div class="table-wrap scroll">
              <table class="table">
                <thead><tr><th>{{ t('analytics.perf.col.category') }}</th><th class="right">{{ t('analytics.perf.col.count') }}</th><th class="right">{{ t('analytics.perf.col.total') }}</th><th class="right">{{ t('analytics.perf.col.avg') }}</th><th class="right">{{ t('analytics.perf.col.max') }}</th><th class="right">{{ t('analytics.perf.col.errors') }}</th></tr></thead>
                <tbody>
                  <tr v-for="c in data.spanCategories" :key="c.category">
                    <td><span class="swatch" :style="{ background: `var(--c-${c.category}, var(--c-other))` }" />{{ CATEGORY_LABEL[c.category] ?? c.category }}</td>
                    <td class="right num">{{ formatNumber(c.count) }}</td>
                    <td class="right num">{{ c.inferredCount ? '~' : '' }}{{ formatDuration(c.totalDurationMs) }}</td>
                    <td class="right num">{{ formatDuration(c.avgDurationMs) }}</td>
                    <td class="right num">{{ formatDuration(c.maxDurationMs) }}</td>
                    <td class="right num" :style="c.errorCount ? { color: 'var(--err)' } : undefined">{{ c.errorCount }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-if="inferredSpans" class="foot muted">
              {{ t('analytics.perf.inferredNote', { count: formatNumber(inferredSpans) }) }}
            </div>
          </div>
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.perf.slowest') }}</h2></div>
            <div class="table-wrap scroll">
              <table class="table">
                <thead><tr><th>{{ t('traces.col.trace') }}</th><th>{{ t('traces.col.status') }}</th><th class="right">{{ t('traces.col.duration') }}</th><th class="right">Tokens</th></tr></thead>
                <tbody>
                  <tr v-for="item in data.slowest" :key="item.traceId">
                    <td>
                      <RouterLink :to="traceLink(item.traceId)">{{ item.name }}</RouterLink>
                      <div class="muted ellipsis preview" :title="item.inputPreview">{{ item.inputPreview || item.traceId }}</div>
                    </td>
                    <td><StatusBadge :status="item.status" /></td>
                    <td class="right num">{{ formatDuration(item.durationMs) }}</td>
                    <td class="right num">{{ formatCompact(item.totalTokens) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <!-- Token -->
      <section class="section">
        <div class="section-title">
          <h2>{{ t('analytics.tokens.title') }}</h2>
          <span v-if="s?.usageStatus" class="badge" data-usage="status" :class="s.usageStatus === 'complete' ? 'ok' : s.usageStatus === 'partial' ? 'warn' : ''">{{ usageLabel(s.usageStatus) }}</span>
          <span v-if="s && s.tracesWithUsage < s.totalRequests" class="note">
            {{ t('analytics.tokens.coverage', { withUsage: s.tracesWithUsage, total: s.totalRequests }) }}
          </span>
        </div>
        <div class="grid cols-3">
          <StatCard :label="t('analytics.tokens.input')" :loading="busy" :value="s?.inputTokens == null ? t('common.unrecorded') : formatNumber(s.inputTokens)" :tone="s?.inputTokens == null ? 'muted' : undefined" />
          <StatCard :label="t('analytics.tokens.output')" :loading="busy" :value="s?.outputTokens == null ? t('common.unrecorded') : formatNumber(s.outputTokens)" :tone="s?.outputTokens == null ? 'muted' : undefined" />
          <StatCard :label="t('analytics.tokens.total')" :loading="busy" :value="s?.totalTokens == null ? t('common.unrecorded') : `${s.usageStatus === 'partial' ? '≥ ' : ''}${formatNumber(s.totalTokens)}`" :tone="s?.totalTokens == null ? 'muted' : undefined" />
        </div>
        <div v-if="data" class="grid cols-2 gap-top">
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.tokens.trend') }}</h2></div>
            <div class="card-body"><EChart :option="tokensChart(data)" :empty="!usageRecorded" :empty-text="t('chart.noTokens')" data-chart="tokens" :data-empty="!usageRecorded" /></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.tokens.byModel') }}</h2></div>
            <div class="card-body"><EChart :option="modelTokensChart(data)" :empty="!data.models.length" :empty-text="t('chart.noTokens')" /></div>
          </div>
        </div>
      </section>

      <!-- 成本 -->
      <section class="section">
        <div class="section-title"><h2>{{ t('analytics.cost.title') }}</h2><span class="note">{{ t('analytics.cost.note') }}</span></div>
        <div v-if="s && (s.cost.status === 'unknown' || s.cost.status === 'partial')" class="alert info" style="margin-bottom: 12px" data-notice="cost" :data-reason="noSplit ? 'no-split' : undefined">
          {{ costHint(s.cost, s) }} <RouterLink v-if="!noSplit" :to="projectRoute(projectId, 'settings')">{{ t('common.goToSettings') }}</RouterLink>
        </div>
        <div class="grid cols-3">
          <StatCard
            :label="t('analytics.cost.total')" :loading="busy" :value="s ? costLabel(s.cost, data!.currency) : '—'"
            :tone="s && s.cost.amount === null ? 'muted' : undefined" :hint="costHint(s?.cost, s)"
            :sub="noSplit ? t('cost.sub.noSplit') : s?.cost.status === 'partial' ? t('analytics.cost.unpricedSub', { tokens: formatCompact(s.cost.unpricedTokens) }) : s?.cost.assumedModel ? t('analytics.cost.assumedSub') : undefined"
          />
          <StatCard
            :label="t('analytics.cost.avgPerReq')" :loading="busy"
            :value="s?.avgCostPerRequest.amount == null ? (s?.cost.status === 'no_usage' ? '—' : t('common.unknown')) : formatMoney(s.avgCostPerRequest.amount, data!.currency)"
            :tone="s?.avgCostPerRequest.amount == null ? 'muted' : undefined"
            :sub="s ? t('analytics.cost.avgSub', { count: s.avgCostPerRequest.pricedRequests }) : undefined"
            :hint="t('analytics.cost.avgHint')"
          />
          <StatCard :label="t('analytics.cost.pricedModels')" :loading="busy" :value="data ? `${pricedModels} / ${data.models.length}` : '—'" :sub="t('analytics.cost.pricedModelsSub')" />
        </div>
        <div v-if="data" class="grid cols-2 gap-top">
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.cost.trend') }}</h2></div>
            <div class="card-body"><EChart :option="costChart(data)" :empty="!hasCost(data)" :empty-text="t('chart.noCost')" data-chart="cost" :data-empty="!hasCost(data)" /></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.cost.byModel') }}</h2></div>
            <div class="card-body"><EChart :option="modelCostChart(data)" :empty="!pricedModels" :empty-text="t('chart.noCost')" /></div>
          </div>
          <div class="card span-2">
            <div class="card-head"><h2>{{ t('analytics.cost.modelTable') }}</h2></div>
            <div class="table-wrap">
              <table class="table">
                <thead><tr><th>{{ t('analytics.cost.col.model') }}</th><th class="right">{{ t('analytics.cost.col.calls') }}</th><th class="right">{{ t('analytics.cost.col.requests') }}</th><th class="right">Input</th><th class="right">Output</th><th class="right">Total</th><th class="right">{{ t('analytics.cost.col.cost') }}</th></tr></thead>
                <tbody>
                  <tr v-for="m in data.models" :key="m.model ?? '__none__'">
                    <td>
                      <template v-if="m.model">{{ m.model }}</template>
                      <span v-else class="muted">{{ t('common.modelUnrecorded') }}<template v-if="m.pricedAs">{{ t('analytics.cost.pricedAs', { model: m.pricedAs }) }}</template></span>
                    </td>
                    <td class="right num">{{ formatNumber(m.calls) }}</td>
                    <td class="right num">{{ formatNumber(m.requests) }}</td>
                    <td class="right num">{{ formatNumber(m.inputTokens) }}</td>
                    <td class="right num">{{ formatNumber(m.outputTokens) }}</td>
                    <td class="right num">{{ formatNumber(m.totalTokens) }}</td>
                    <td class="right num"><span v-if="m.cost !== null">{{ formatMoney(m.cost, data.currency) }}</span><span v-else class="muted" :title="t('analytics.cost.unpricedTitle')">{{ t('common.unknown') }}</span></td>
                  </tr>
                  <tr v-if="!data.models.length"><td colspan="7" class="muted">{{ t('chart.noTokens') }}</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <!-- 异常 -->
      <section class="section">
        <div class="section-title"><h2>{{ t('analytics.errors.title') }}</h2></div>
        <p v-if="showAgent" class="muted section-note">{{ t('analytics.errors.agentNote') }}</p>
        <div v-if="showAgent" class="grid cols-4" data-section="execution">
          <StatCard
            data-kpi="execution-errors" :label="t('overview.kpi.execErrorRequests')" :loading="busy"
            :value="formatNumber(s?.executionErrorRequests ?? s?.tracesWithStepErrors)" :tone="(s?.executionErrorRequests ?? s?.tracesWithStepErrors) ? 'err' : undefined"
            :sub="s ? t('analytics.errors.share', { pct: formatPercent(s.executionErrorRate ?? null) }) : undefined" :hint="t('overview.kpi.execErrorHint')" :to="listLink({ hasExecutionError: 'true' })"
          />
          <StatCard data-kpi="failed-steps" :label="t('analytics.errors.failedSteps')" :loading="busy" :value="formatNumber(s?.executionErrors ?? s?.stepErrorCount)" :tone="(s?.executionErrors ?? s?.stepErrorCount) ? 'err' : undefined" :sub="t('analytics.errors.failedStepsSub')" />
          <StatCard data-kpi="blocked-steps" :label="t('analytics.errors.blockedSteps')" :loading="busy" :value="formatNumber(s?.blockedSteps ?? 0)" :tone="s?.blockedSteps ? 'warn' : undefined" :sub="t('analytics.errors.blockedStepsSub')" />
          <StatCard data-kpi="retries" :label="t('analytics.errors.retries')" :loading="busy" :value="formatNumber(s?.retries ?? 0)" :tone="s?.retries ? 'info' : undefined" :sub="t('analytics.errors.retriesSub')" />
        </div>
        <div v-else class="grid cols-3">
          <StatCard :label="t('analytics.errors.totalSteps')" :loading="busy" :value="formatNumber(data?.errors.total)" :tone="data?.errors.total ? 'err' : undefined" />
          <StatCard :label="t('analytics.errors.tracesWithErrors')" :loading="busy" :value="formatNumber(s?.tracesWithStepErrors)" :sub="s ? t('analytics.errors.share', { pct: formatPercent(s.totalRequests ? s.tracesWithStepErrors / s.totalRequests : null) }) : undefined" />
          <StatCard :label="t('analytics.errors.failedTraces')" :loading="busy" :value="formatNumber(s?.errorCount)" :tone="s?.errorCount ? 'err' : undefined" :sub="t('analytics.errors.failedTracesSub')" />
        </div>
        <div v-if="data" class="grid cols-2 gap-top">
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.errors.trend') }}</h2><span class="sub">{{ t('analytics.errors.trendSub') }}</span></div>
            <div class="card-body"><EChart :option="stepErrorsChart(data)" :empty="!data.errors.total" :empty-text="t('chart.noStepErrors')" /></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>{{ t('analytics.errors.byStep') }}</h2></div>
            <div v-if="!data.errors.failedSteps.length" class="empty" style="padding: 28px">{{ t('analytics.errors.noneSteps') }}</div>
            <div v-else class="table-wrap scroll">
              <table class="table">
                <thead><tr><th>{{ t('analytics.errors.col.step') }}</th><th>{{ t('analytics.errors.col.category') }}</th><th class="right">{{ t('analytics.errors.col.failures') }}</th><th class="right">{{ t('analytics.errors.col.requests') }}</th></tr></thead>
                <tbody>
                  <tr v-for="f in data.errors.failedSteps" :key="`${f.category}:${f.step}`">
                    <td class="mono">{{ f.step }}</td>
                    <td><span class="tag">{{ CATEGORY_LABEL[f.category] ?? f.category }}</span></td>
                    <td class="right num">{{ f.count }}</td>
                    <td class="right num">{{ f.traceCount }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <div class="card span-2">
            <div class="card-head"><h2>{{ t('analytics.errors.top') }}</h2></div>
            <div v-if="!data.errors.top.length" class="empty" style="padding: 28px">{{ t('analytics.errors.none') }}</div>
            <div v-else class="table-wrap">
              <table class="table">
                <thead><tr><th>{{ t('analytics.errors.col.message') }}</th><th>{{ t('analytics.errors.col.step') }}</th><th class="right">{{ t('analytics.errors.col.count') }}</th><th class="right">{{ t('analytics.errors.col.requests') }}</th><th>{{ t('analytics.errors.col.lastSeen') }}</th><th>{{ t('analytics.errors.col.sample') }}</th></tr></thead>
                <tbody>
                  <tr v-for="(e, i) in data.errors.top" :key="i">
                    <td>
                      <span v-if="e.code" class="badge err mono">{{ e.code }}</span>
                      <span class="msg">{{ e.message ?? t('analytics.errors.noMessage') }}</span>
                    </td>
                    <td class="mono">{{ e.step }}</td>
                    <td class="right num">{{ e.count }}</td>
                    <td class="right num">{{ e.traceCount }}</td>
                    <td class="num">{{ formatDateTime(e.lastSeenAt) }}</td>
                    <td><RouterLink :to="traceLink(e.sampleTraceId)">{{ t('analytics.errors.viewTrace') }}</RouterLink></td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.gap-top {
  margin-top: 12px;
}
.span-2 {
  grid-column: 1 / -1;
}
.scroll {
  max-height: 252px;
  overflow-y: auto;
}
.scroll thead th {
  position: sticky;
  top: 0;
  z-index: 1;
}
.swatch {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 7px;
  border-radius: 2px;
}
.name-cell {
  max-width: 260px;
}
.name-cell a {
  display: block;
}
.section-note {
  margin: -4px 0 10px;
  font-size: 12px;
}
.preview {
  max-width: 340px;
  font-size: 12px;
}
.foot {
  padding: 8px 12px;
  border-top: 1px solid var(--border);
  font-size: 11.5px;
}
.msg {
  margin-left: 6px;
  overflow-wrap: anywhere;
}
</style>
