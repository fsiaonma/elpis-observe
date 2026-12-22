<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { IS_MOCK, api, type TraceDetail } from '../api';
import CostText from '../components/CostText.vue';
import SpanDetail from '../components/SpanDetail.vue';
import SpanTree from '../components/SpanTree.vue';
import StatusBadge from '../components/StatusBadge.vue';
import { canPrepareEval, outputEvidence, outputLabel, timingModeLabel, usageLabel } from '../lib/evidence';
import { SOURCE_LABEL, formatDateTime, formatDuration, formatNumber } from '../lib/format';
import { isReadOnlyDemoApp } from '../lib/demo';
import { t } from '../lib/i18n';
import { decodeListQuery, evalRoute, projectRoute, queryValue, traceRoute } from '../lib/links';
import { useAsync } from '../lib/useAsync';

const props = defineProps<{ projectId: string; traceId: string }>();
const route = useRoute();
const router = useRouter();

const { data: trace, loading, error, run, reset } = useAsync<TraceDetail>(() =>
  api.traces.get(props.projectId, props.traceId),
);

/** 来自列表的筛选条件：返回列表、委派跳转、进入 Eval 准备页时都原样带着。 */
const list = computed(() => queryValue(route.query, 'list') || undefined);
const listRoute = computed(() => projectRoute(props.projectId, 'traces', list.value ? decodeListQuery(list.value) : undefined));

/** 选中的 Span 保存在 URL 的 ?span= 里，方便把某一步的链接发给别人；没有时选中 Trace 本身。 */
const selected = computed<string | null>(() => {
  const id = typeof route.query.span === 'string' ? route.query.span : null;
  return id && trace.value?.spans.some((s) => s.spanId === id) ? id : null;
});
const selectedSpan = computed(() => trace.value?.spans.find((s) => s.spanId === selected.value) ?? null);

function select(spanId: string | null): void {
  void router.replace({ query: { ...route.query, span: spanId ?? undefined } });
}

function openRun(traceId: string): void {
  void router.push(traceRoute(props.projectId, traceId, { list: list.value }));
}

const isAgent = computed(() => trace.value?.source === 'elpis-agent');
const output = computed(() => (trace.value ? outputEvidence(trace.value) : null));
const firstError = computed(
  () =>
    trace.value?.spans.find((s) => s.status === 'error' || s.execution === 'failed' || s.execution === 'unknown') ??
    trace.value?.spans.find((s) => s.execution === 'rejected') ??
    null,
);
/** 有最终输出、同时有失败步骤：两件事并列说明，不把「有输出」写成「任务通过」。 */
const outputWithFailures = computed(
  () => !!trace.value && trace.value.hasOutput === true && (trace.value.executionErrors ?? 0) > 0,
);

onMounted(run);
// 换到另一条记录或另一个应用：先清掉当前详情并作废在途请求，再加载新的。
watch(
  () => [props.projectId, props.traceId],
  () => {
    reset();
    void run();
  },
);

const copied = ref(false);
async function copyId(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.traceId);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1200);
  } catch {
    // 剪贴板不可用时忽略
  }
}

const readOnly = computed(() => isReadOnlyDemoApp(props.projectId));

/** Demo 没有后端：下载的是内置合成记录在浏览器里的归一化结果，文件名标明 synthetic。不经过任何 /api 地址。 */
function downloadSynthetic(): void {
  if (!IS_MOCK || !trace.value) return;
  const blob = new Blob([JSON.stringify(trace.value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `synthetic-${props.traceId}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function remove(): Promise<void> {
  if (readOnly.value || !window.confirm(t('traceDetail.confirmDelete'))) {
    return;
  }
  await api.traces.remove(props.projectId, props.traceId);
  void router.push(listRoute.value);
}
</script>

<template>
  <div class="trace-page">
    <div class="top">
      <nav class="crumbs" :aria-label="t('traceDetail.crumbsAria')">
        <RouterLink :to="listRoute" data-link="back-to-list" :title="list ? t('traceDetail.backFilteredTitle') : undefined">
          ← {{ list ? t('traceDetail.backFiltered') : t('nav.traces') }}
        </RouterLink>
        <template v-if="trace?.parentTraceId">
          <span class="muted">/</span>
          <span v-if="trace.parentTraceAvailable === false" class="mono parent ellipsis muted" data-parent="missing" :title="t('traceDetail.parentMissingTitle', { id: trace.parentTraceId })">
            ↑ {{ trace.parentTraceId }} <span class="badge warn">{{ t('tree.childMissing') }}</span>
          </span>
          <RouterLink v-else class="mono parent ellipsis" data-link="parent-run" :to="traceRoute(projectId, trace.parentTraceId, { list })" :title="t('traceDetail.parentTitle', { id: trace.parentTraceId })">
            ↑ {{ trace.parentTraceId }}
          </RouterLink>
        </template>
        <span class="muted">/</span>
        <span class="mono id ellipsis" :title="traceId">{{ traceId }}</span>
        <button type="button" class="btn ghost sm" @click="copyId">{{ copied ? t('common.copied') : t('traceDetail.copyId') }}</button>
      </nav>

      <div v-if="error" class="alert" role="alert">
        <span>{{ error }}</span>
        <button type="button" class="btn sm" style="margin-left: 10px" @click="run">{{ t('common.retry') }}</button>
      </div>

      <template v-if="trace">
        <div class="summary">
          <div class="title">
            <h1 class="ellipsis" :title="trace.name">{{ trace.name }}</h1>
            <StatusBadge :status="trace.status" />
            <span class="tag">{{ SOURCE_LABEL[trace.source] ?? trace.source }}</span>
            <span v-if="isAgent" class="tag" data-tag="timing-mode" :title="t('evidence.timing.mode')">{{ timingModeLabel(trace.timingMode) }}</span>
            <span v-for="m in trace.models" :key="m" class="tag">{{ m }}</span>
          </div>
          <div class="actions row wrap">
            <RouterLink v-if="canPrepareEval(trace)" class="btn sm primary" data-action="prepare-eval" :to="evalRoute(projectId, traceId, { list })">{{ t('eval.prepare') }}</RouterLink>
            <button v-if="IS_MOCK" type="button" class="btn sm" data-action="download-synthetic" @click="downloadSynthetic">{{ t('demo.downloadSynthetic') }}</button>
            <a v-else class="btn sm" data-action="download-raw" :href="api.traces.rawUrl(projectId, traceId)" :download="`${traceId}.json`" :title="t('traceDetail.rawTitle')">{{ t('traceDetail.downloadRaw') }}</a>
            <span v-if="readOnly" class="badge" data-state="read-only" :title="t('demo.readOnly.note')">{{ t('demo.readOnly.badge') }}</span>
            <button v-else type="button" class="btn sm danger" data-action="delete-trace" @click="remove">{{ t('common.delete') }}</button>
          </div>
        </div>

        <div v-if="outputWithFailures" class="alert warn notice" data-notice="output-with-failures">
          {{ t('traceDetail.outputWithFailures', { count: trace.executionErrors ?? 0 }) }}
        </div>
        <div v-if="trace.coverage === 'missing'" class="alert warn notice" data-notice="coverage">{{ t('evidence.coverage.missingHint') }}</div>
        <div v-else-if="trace.coverage === 'conflict'" class="alert warn notice" data-notice="coverage">{{ t('evidence.coverage.conflictHint') }}</div>

        <div class="metrics">
          <div class="metric">
            <span class="k" :title="t('traceDetail.metric.durationHint')">{{ t('traceDetail.metric.duration') }}</span>
            <span class="v num">{{ formatDuration(trace.durationMs) }}</span>
            <span v-if="isAgent" class="s">{{ t('traceDetail.metric.wallClock') }}</span>
          </div>
          <div class="metric">
            <span class="k">{{ t('traceDetail.metric.tokens') }}</span>
            <span class="v num" :class="{ dim: trace.totalTokens === null }">{{ trace.totalTokens === null ? t('common.unrecorded') : `${trace.usageStatus === 'partial' ? '≥ ' : ''}${formatNumber(trace.totalTokens)}` }}</span>
            <span v-if="trace.totalTokens !== null" class="s num">{{ formatNumber(trace.inputTokens) }} in · {{ formatNumber(trace.outputTokens) }} out</span>
            <span v-else-if="trace.usageStatus" class="s">{{ usageLabel(trace.usageStatus) }}</span>
          </div>
          <div class="metric"><span class="k">{{ t('traceDetail.metric.cost') }}</span><span class="v"><CostText :cost="trace.cost" :currency="trace.currency" :usage="trace" /></span></div>
          <template v-if="output">
            <div class="metric" data-metric="output">
              <span class="k">{{ t('evidence.output.label') }}</span>
              <span class="v sm">{{ outputLabel(output) }}</span>
              <span class="s">{{ t('evidence.output.short') }}</span>
            </div>
            <div class="metric" data-metric="execution">
              <span class="k">{{ t('evidence.exec.label') }}</span>
              <span class="v sm num" :class="{ bad: !!trace.executionErrors }">{{ t('evidence.count.failed', { count: trace.executionErrors ?? 0 }) }}</span>
              <span class="s num">{{ t('evidence.count.blocked', { count: trace.blockedSteps ?? 0 }) }} · {{ t('evidence.count.retries', { count: trace.retries ?? 0 }) }}</span>
            </div>
          </template>
          <template v-else>
            <div class="metric"><span class="k">{{ t('traceDetail.metric.startedAt') }}</span><span class="v sm num">{{ formatDateTime(trace.startedAt) }}</span></div>
            <div class="metric"><span class="k">{{ t('traceDetail.metric.endedAt') }}</span><span class="v sm num">{{ formatDateTime(trace.endedAt) }}</span></div>
          </template>
          <div class="metric">
            <span class="k">{{ t('traceDetail.metric.steps') }}</span>
            <span class="v num">{{ trace.spanCount }}</span>
            <button v-if="firstError" type="button" class="s link err" @click="select(firstError.spanId)">
              {{ trace.errorCount ? t('traceDetail.jumpFirstError', { count: trace.errorCount }) : t('traceDetail.jumpFirstBlocked') }}
            </button>
            <span v-else-if="output" class="s num">{{ formatDateTime(trace.startedAt) }}</span>
          </div>
        </div>
      </template>
    </div>

    <div v-if="loading && !trace" class="loading" aria-busy="true"><div class="skeleton" style="height: 100%; min-height: 240px" /></div>

    <div v-if="trace" class="split">
      <div class="pane left card">
        <SpanTree :trace="trace" :selected="selected" @select="select" @open-child="openRun" />
      </div>
      <div class="pane right card">
        <SpanDetail :key="selected ?? '__trace__'" :trace="trace" :span="selectedSpan" :project-id="projectId" :list="list" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.trace-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 14px 20px 16px;
  gap: 12px;
}
.top {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.crumbs {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
}
.crumbs > a {
  flex: none;
  white-space: nowrap;
}
.crumbs .parent {
  flex: 0 1 auto;
  min-width: 40px;
  max-width: 220px;
}
.crumbs .id {
  min-width: 0;
  color: var(--text-2);
}
.summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.title h1 {
  max-width: 100%;
}
.notice {
  line-height: 1.5;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
}
.metric {
  display: flex;
  flex-direction: column;
  padding: 9px 14px;
  border-right: 1px solid var(--border);
  min-width: 0;
}
.metric:last-child {
  border-right: none;
}
.metric .k {
  font-size: 11.5px;
  color: var(--text-3);
}
.metric .v {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}
.metric .v.sm {
  font-size: 13px;
  line-height: 26px;
  font-weight: 500;
}
.metric .v.dim {
  font-size: 13px;
  line-height: 26px;
  font-weight: 500;
  color: var(--text-3);
}
.metric .v.bad {
  color: var(--err);
}
.metric .s {
  font-size: 11.5px;
  color: var(--text-3);
  overflow-wrap: anywhere;
}
.metric .link {
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}
.metric .link.err {
  color: var(--err);
}
.metric .link:hover {
  text-decoration: underline;
}
.loading {
  flex: 1;
}
.split {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 11fr) minmax(0, 9fr);
  gap: 12px;
}
.pane {
  min-height: 0;
  overflow: hidden;
}
.pane.right {
  overflow-y: auto;
}
@media (max-width: 1100px) {
  .trace-page {
    height: auto;
  }
  .metrics {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .metric:nth-child(3n) {
    border-right: none;
  }
  .metric:nth-child(-n + 3) {
    border-bottom: 1px solid var(--border);
  }
  .split {
    grid-template-columns: minmax(0, 1fr);
  }
  .pane.left {
    height: 420px;
  }
  .pane.right {
    overflow: visible;
  }
}
@media (max-width: 560px) {
  .trace-page {
    padding: 12px 12px 16px;
  }
  .crumbs {
    flex-wrap: wrap;
  }
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .metric:nth-child(3n) {
    border-right: 1px solid var(--border);
  }
  .metric:nth-child(2n) {
    border-right: none;
  }
  .metric:nth-child(-n + 4) {
    border-bottom: 1px solid var(--border);
  }
  .actions {
    width: 100%;
  }
}
</style>
