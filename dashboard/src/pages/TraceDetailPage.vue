<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { IS_MOCK, api, type TraceDetail } from '../api';
import CostText from '../components/CostText.vue';
import SpanDetail from '../components/SpanDetail.vue';
import SpanTree from '../components/SpanTree.vue';
import StatusBadge from '../components/StatusBadge.vue';
import { SOURCE_LABEL, formatDateTime, formatDuration, formatNumber } from '../lib/format';
import { t } from '../lib/i18n';
import { useAsync } from '../lib/useAsync';

const props = defineProps<{ projectId: string; traceId: string }>();
const route = useRoute();
const router = useRouter();

const { data: trace, loading, error, run } = useAsync<TraceDetail>(() =>
  api.traces.get(props.projectId, props.traceId),
);

/** 选中的 Span 保存在 URL 的 ?span= 里，方便把某一步的链接发给别人；没有时选中 Trace 本身。 */
const selected = computed<string | null>(() => {
  const id = typeof route.query.span === 'string' ? route.query.span : null;
  return id && trace.value?.spans.some((s) => s.spanId === id) ? id : null;
});
const selectedSpan = computed(() => trace.value?.spans.find((s) => s.spanId === selected.value) ?? null);

function select(spanId: string | null): void {
  void router.replace({ query: { ...route.query, span: spanId ?? undefined } });
}

const firstError = computed(() => trace.value?.spans.find((s) => s.status === 'error') ?? null);

onMounted(run);
watch(() => [props.projectId, props.traceId], run);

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

function onDownloadRaw(event: MouseEvent): void {
  if (!IS_MOCK || !trace.value) return;
  event.preventDefault();
  const blob = new Blob([JSON.stringify(trace.value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${props.traceId}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function remove(): Promise<void> {
  if (!window.confirm(t('traceDetail.confirmDelete'))) {
    return;
  }
  await api.traces.remove(props.projectId, props.traceId);
  void router.push(`/kb/${props.projectId}/traces`);
}
</script>

<template>
  <div class="trace-page">
    <div class="top">
      <div class="crumbs">
        <RouterLink :to="`/kb/${projectId}/traces`">{{ t('nav.traces') }}</RouterLink>
        <span class="muted">/</span>
        <span class="mono id ellipsis" :title="traceId">{{ traceId }}</span>
        <button type="button" class="btn ghost sm" @click="copyId">{{ copied ? t('common.copied') : t('traceDetail.copyId') }}</button>
      </div>

      <div v-if="error" class="alert">{{ error }}</div>

      <template v-if="trace">
        <div class="summary">
          <div class="title">
            <h1 class="ellipsis">{{ trace.name }}</h1>
            <StatusBadge :status="trace.status" />
            <span class="tag">{{ SOURCE_LABEL[trace.source] ?? trace.source }}</span>
            <span v-for="m in trace.models" :key="m" class="tag">{{ m }}</span>
          </div>
          <div class="actions row">
            <a class="btn sm" :href="api.traces.rawUrl(projectId, traceId)" :download="`${traceId}.json`" @click="onDownloadRaw">{{ t('traceDetail.downloadRaw') }}</a>
            <button type="button" class="btn sm danger" @click="remove">{{ t('common.delete') }}</button>
          </div>
        </div>

        <div class="metrics">
          <div class="metric"><span class="k">{{ t('traceDetail.metric.duration') }}</span><span class="v num">{{ formatDuration(trace.durationMs) }}</span></div>
          <div class="metric">
            <span class="k">{{ t('traceDetail.metric.tokens') }}</span>
            <span class="v num">{{ trace.totalTokens === null ? t('common.unrecorded') : formatNumber(trace.totalTokens) }}</span>
            <span v-if="trace.totalTokens !== null" class="s num">{{ formatNumber(trace.inputTokens) }} in · {{ formatNumber(trace.outputTokens) }} out</span>
          </div>
          <div class="metric"><span class="k">{{ t('traceDetail.metric.cost') }}</span><span class="v"><CostText :cost="trace.cost" :currency="trace.currency" /></span></div>
          <div class="metric"><span class="k">{{ t('traceDetail.metric.startedAt') }}</span><span class="v sm num">{{ formatDateTime(trace.startedAt) }}</span></div>
          <div class="metric"><span class="k">{{ t('traceDetail.metric.endedAt') }}</span><span class="v sm num">{{ formatDateTime(trace.endedAt) }}</span></div>
          <div class="metric">
            <span class="k">{{ t('traceDetail.metric.steps') }}</span>
            <span class="v num">{{ trace.spanCount }}</span>
            <button v-if="firstError" type="button" class="s link err" @click="select(firstError.spanId)">
              {{ t('traceDetail.jumpFirstError', { count: trace.errorCount }) }}
            </button>
          </div>
        </div>
      </template>
    </div>

    <div v-if="loading && !trace" class="loading"><div class="skeleton" style="height: 100%" /></div>

    <div v-if="trace" class="split">
      <div class="pane left card">
        <SpanTree :trace="trace" :selected="selected" @select="select" />
      </div>
      <div class="pane right card">
        <SpanDetail :key="selected ?? '__trace__'" :trace="trace" :span="selectedSpan" :project-id="projectId" />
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
.metric .s {
  font-size: 11.5px;
  color: var(--text-3);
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
</style>
