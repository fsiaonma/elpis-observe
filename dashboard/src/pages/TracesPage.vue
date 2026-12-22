<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { api, type TraceFilters, type TraceList } from '../api';
import CostText from '../components/CostText.vue';
import RangePicker from '../components/RangePicker.vue';
import StatusBadge from '../components/StatusBadge.vue';
import { outputEvidence, outputLabel, outputTone, usageLabel } from '../lib/evidence';
import { SOURCE_LABEL, formatDateTime, formatDuration, formatNumber } from '../lib/format';
import { t } from '../lib/i18n';
import { encodeListQuery, projectRoute, traceRoute } from '../lib/links';
import { useProject } from '../lib/project';
import { rangeFromQuery, resolveRange } from '../lib/range';
import { useAsync } from '../lib/useAsync';

type SortKey = 'startedAt' | 'durationMs' | 'totalTokens';

const route = useRoute();
const router = useRouter();
const { project } = useProject();
const projectId = computed(() => project.value!.id);

// 全部筛选状态都在 URL 查询参数里：刷新、前进后退、分享链接都能还原。
const q = (key: string): string => (typeof route.query[key] === 'string' ? (route.query[key] as string) : '');
const state = computed(() => ({
  q: q('q'),
  status: q('status'),
  source: q('source'),
  name: q('name'),
  model: q('model'),
  hasError: q('hasError') === 'true',
  hasExecutionError: q('hasExecutionError') === 'true',
  hasOutput: q('hasOutput') === 'true',
  includeChildren: q('includeChildren') === 'true',
  sort: (['startedAt', 'durationMs', 'totalTokens'].includes(q('sort')) ? q('sort') : 'startedAt') as SortKey,
  order: q('order') === 'asc' ? 'asc' : 'desc',
  page: Math.max(1, Number(q('page')) || 1),
  pageSize: [25, 50, 100].includes(Number(q('pageSize'))) ? Number(q('pageSize')) : 25,
  range: rangeFromQuery(route.query),
}));

function patch(next: Record<string, string | number | boolean | undefined>, resetPage = true): void {
  const query: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries({ ...route.query, ...(resetPage ? { page: undefined } : {}), ...next })) {
    query[k] = v === undefined || v === '' || v === false ? undefined : String(v);
  }
  void router.replace({ query });
}

const filters = ref<TraceFilters | null>(null);
/** 相对时间只在筛选变化时换算一次；请求和带去详情的回链用的是同一个绝对范围。 */
const resolved = computed(() => resolveRange(state.value.range));
const { data, loading, error, run } = useAsync<TraceList>(() => {
  const s = state.value;
  return api.traces.list(projectId.value, {
    q: s.q,
    status: s.status,
    source: s.source,
    name: s.name,
    model: s.model,
    hasError: s.hasError || undefined,
    hasExecutionError: s.hasExecutionError || undefined,
    hasOutput: s.hasOutput || undefined,
    includeChildren: s.includeChildren || undefined,
    sort: s.sort,
    order: s.order,
    page: s.page,
    pageSize: s.pageSize,
    ...resolved.value,
  });
});

onMounted(async () => {
  void run();
  filters.value = await api.traces.filters(projectId.value).catch(() => null);
});
watch(() => route.query, run);

// 搜索框：输入停顿后再查询
const search = ref(state.value.q);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(search, (value) => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (value.trim() !== state.value.q) {
      patch({ q: value.trim() });
    }
  }, 300);
});
watch(
  () => state.value.q,
  (value) => {
    if (value !== search.value.trim()) {
      search.value = value;
    }
  },
);

function sortBy(key: SortKey): void {
  const s = state.value;
  patch({ sort: key === 'startedAt' ? undefined : key, order: s.sort === key && s.order === 'desc' ? 'asc' : undefined });
}
const arrow = (key: SortKey) => (state.value.sort === key ? (state.value.order === 'desc' ? '↓' : '↑') : '');

const totalPages = computed(() => (data.value ? Math.max(1, Math.ceil(data.value.total / data.value.pageSize)) : 1));
const hasFilters = computed(() => {
  const s = state.value;
  return !!(s.q || s.status || s.source || s.name || s.model || s.hasError || s.hasExecutionError || s.hasOutput || s.includeChildren || s.range.preset !== 'all');
});
function clearFilters(): void {
  search.value = '';
  void router.replace({ query: {} });
}

/** 详情链接带上当前列表的筛选条件，从详情返回时能回到同一个列表。 */
const listQuery = computed(() => {
  const { from, to } = resolved.value;
  const preset = state.value.range.preset;
  const pinned: Record<string, string> = preset !== 'all' && preset !== 'custom' && from !== undefined && to !== undefined
    ? { range: 'custom', from: String(from), to: String(to) }
    : {};
  return encodeListQuery({ ...route.query, ...pinned });
});
const detailRoute = (traceId: string) => traceRoute(projectId.value, traceId, { list: listQuery.value });

function open(traceId: string): void {
  void router.push(detailRoute(traceId));
}

const ariaSort = (key: SortKey) =>
  state.value.sort === key ? (state.value.order === 'desc' ? 'descending' : 'ascending') : 'none';
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>{{ t('traces.title') }}</h1>
        <div class="desc">{{ t('traces.desc') }}</div>
      </div>
      <RangePicker />
    </div>

    <div class="card">
      <div class="filters row wrap">
        <input v-model="search" class="input search" type="search" :placeholder="t('traces.searchPlaceholder')" :aria-label="t('traces.searchAria')" />
        <select class="select" :aria-label="t('traces.filter.statusAria')" :value="state.status" @change="patch({ status: ($event.target as HTMLSelectElement).value })">
          <option value="">{{ t('traces.filter.allStatuses') }}</option>
          <option value="success">{{ t('status.trace.success') }}</option>
          <option value="error">{{ t('status.trace.error') }}</option>
          <option value="incomplete">{{ t('status.trace.incomplete') }}</option>
          <option value="blocked">{{ t('status.trace.blocked') }}</option>
        </select>
        <select class="select" :aria-label="t('traces.filter.nameAria')" :value="state.name" @change="patch({ name: ($event.target as HTMLSelectElement).value })">
          <option value="">{{ t('traces.filter.allNames') }}</option>
          <option v-for="n in filters?.names ?? []" :key="n" :value="n">{{ n }}</option>
        </select>
        <select class="select" :aria-label="t('traces.filter.modelAria')" :value="state.model" @change="patch({ model: ($event.target as HTMLSelectElement).value })">
          <option value="">{{ t('traces.filter.allModels') }}</option>
          <option v-for="m in filters?.models ?? []" :key="m" :value="m">{{ m }}</option>
        </select>
        <select v-if="(filters?.sources.length ?? 0) > 1" class="select" :aria-label="t('traces.filter.sourceAria')" :value="state.source" @change="patch({ source: ($event.target as HTMLSelectElement).value })">
          <option value="">{{ t('traces.filter.allSources') }}</option>
          <option v-for="s in filters?.sources ?? []" :key="s" :value="s">{{ SOURCE_LABEL[s] ?? s }}</option>
        </select>
        <label class="check"><input type="checkbox" data-filter="hasError" :checked="state.hasError" @change="patch({ hasError: ($event.target as HTMLInputElement).checked })" />{{ t('traces.filter.hasError') }}</label>
        <label class="check" :title="t('traces.filter.hasOutputTitle')"><input type="checkbox" data-filter="hasOutput" :checked="state.hasOutput" @change="patch({ hasOutput: ($event.target as HTMLInputElement).checked })" />{{ t('traces.filter.hasOutput') }}</label>
        <label class="check" :title="t('traces.filter.hasExecutionErrorTitle')"><input type="checkbox" data-filter="hasExecutionError" :checked="state.hasExecutionError" @change="patch({ hasExecutionError: ($event.target as HTMLInputElement).checked })" />{{ t('traces.filter.hasExecutionError') }}</label>
        <label class="check" :title="t('traces.filter.includeChildrenTitle')"><input type="checkbox" data-filter="includeChildren" :checked="state.includeChildren" @change="patch({ includeChildren: ($event.target as HTMLInputElement).checked })" />{{ t('traces.filter.includeChildren') }}</label>
        <button v-if="hasFilters" type="button" class="btn ghost sm" @click="clearFilters">{{ t('common.clearFilters') }}</button>
      </div>

      <div v-if="error" class="alert" role="alert" style="margin: 12px">
        <span>{{ error }}</span>
        <button type="button" class="btn sm" style="margin-left: 10px" @click="run">{{ t('common.retry') }}</button>
      </div>

      <div class="table-wrap" :class="{ stale: loading && data }">
        <table class="table">
          <thead>
            <tr>
              <th>{{ t('traces.col.status') }}</th>
              <th>{{ t('traces.col.trace') }}</th>
              <th>{{ t('traces.col.evidence') }}</th>
              <th>{{ t('traces.col.input') }}</th>
              <th>{{ t('traces.col.model') }}</th>
              <th class="right sortable" tabindex="0" :aria-sort="ariaSort('durationMs')" @click="sortBy('durationMs')" @keydown.enter="sortBy('durationMs')">{{ t('traces.col.duration') }} {{ arrow('durationMs') }}</th>
              <th class="right sortable" tabindex="0" :aria-sort="ariaSort('totalTokens')" @click="sortBy('totalTokens')" @keydown.enter="sortBy('totalTokens')">{{ t('traces.col.tokens') }} {{ arrow('totalTokens') }}</th>
              <th class="right">{{ t('traces.col.cost') }}</th>
              <th class="sortable" tabindex="0" :aria-sort="ariaSort('startedAt')" @click="sortBy('startedAt')" @keydown.enter="sortBy('startedAt')">{{ t('traces.col.startedAt') }} {{ arrow('startedAt') }}</th>
            </tr>
          </thead>
          <tbody v-if="data?.items.length">
            <tr v-for="row in data.items" :key="row.traceId" class="clickable" @click="open(row.traceId)">
              <td>
                <div class="row" style="gap: 6px">
                  <StatusBadge :status="row.status" />
                  <span v-if="row.executionErrors === undefined && row.errorCount && row.status !== 'error'" class="badge err" :title="t('traces.failedStepsTitle', { count: row.errorCount })">{{ t('traces.failedStepsBadge', { count: row.errorCount }) }}</span>
                </div>
              </td>
              <td>
                <div class="name">
                  <RouterLink class="ellipsis name-link" :title="row.name" :to="detailRoute(row.traceId)" @click.stop>{{ row.name }}</RouterLink>
                  <span v-if="row.parentTraceId" class="tag" :title="t('traces.childTagTitle')">{{ t('traces.childTag') }}</span>
                </div>
                <div class="mono id muted" :title="row.traceId">{{ row.traceId }}</div>
              </td>
              <td>
                <!-- 输出证据与步骤执行结果分开展示：有输出不代表任务通过 -->
                <div v-if="outputEvidence(row)" class="evidence">
                  <span class="badge" data-evidence="output" :class="outputTone(outputEvidence(row)!)" :title="t('evidence.output.hint')">{{ outputLabel(outputEvidence(row)!) }}</span>
                  <span v-if="row.executionErrors" class="badge err" data-evidence="failed" :title="t('evidence.exec.failedHint')">{{ t('evidence.count.failed', { count: row.executionErrors }) }}</span>
                  <span v-if="row.blockedSteps" class="badge warn" data-evidence="blocked" :title="t('evidence.exec.rejectedHint')">{{ t('evidence.count.blocked', { count: row.blockedSteps }) }}</span>
                  <span v-if="row.retries" class="badge info" data-evidence="retries" :title="t('evidence.retryHint')">{{ t('evidence.count.retries', { count: row.retries }) }}</span>
                  <span v-if="row.coverage && row.coverage !== 'complete'" class="badge warn" data-evidence="coverage" :title="row.coverage === 'missing' ? t('evidence.coverage.missingHint') : t('evidence.coverage.conflictHint')">{{ row.coverage === 'missing' ? t('evidence.coverage.missing') : t('evidence.coverage.conflict') }}</span>
                </div>
                <span v-else class="muted">—</span>
              </td>
              <td class="input-cell"><div class="clamp" :title="row.inputPreview">{{ row.inputPreview || '—' }}</div></td>
              <td>
                <span v-if="row.models.length" class="tag">{{ row.models.join(', ') }}</span>
                <span v-else class="muted" :title="t('span.noModelRecorded')">—</span>
              </td>
              <td class="right num">{{ formatDuration(row.durationMs) }}</td>
              <td class="right num">
                <span v-if="row.totalTokens === null" class="muted" :title="t('cost.hint.noUsage')">{{ row.source === 'elpis-agent' ? t('common.unrecorded') : '—' }}</span>
                <span v-else :title="row.usageStatus ? usageLabel(row.usageStatus) : undefined">{{ row.usageStatus === 'partial' ? '≥ ' : '' }}{{ formatNumber(row.totalTokens) }}</span>
              </td>
              <td class="right"><CostText :cost="row.cost" :currency="data.currency" :usage="row" /></td>
              <td class="num nowrap">{{ formatDateTime(row.startedAt) }}</td>
            </tr>
          </tbody>
        </table>

        <div v-if="loading && !data" class="loading"><div v-for="i in 8" :key="i" class="skeleton" /></div>
        <div v-else-if="data && !data.items.length" class="empty">
          <template v-if="hasFilters">
            <div class="title">{{ t('traces.noMatchTitle') }}</div>
            <div>{{ t('traces.noMatchDesc') }}</div>
            <button type="button" class="btn" @click="clearFilters">{{ t('common.clearFilters') }}</button>
          </template>
          <template v-else>
            <div class="title">{{ t('traces.emptyTitle') }}</div>
            <div>{{ t('traces.emptyDesc') }}</div>
            <RouterLink class="btn primary" :to="projectRoute(projectId, 'upload')">{{ t('overview.upload') }}</RouterLink>
          </template>
        </div>
      </div>

      <div v-if="data && data.total > 0" class="pager row">
        <span class="muted num">{{ t('traces.total', { count: formatNumber(data.total) }) }}</span>
        <span class="grow" />
        <select class="select" :aria-label="t('traces.pageSizeAria')" :value="state.pageSize" @change="patch({ pageSize: Number(($event.target as HTMLSelectElement).value) })">
          <option :value="25">{{ t('traces.perPage', { n: 25 }) }}</option>
          <option :value="50">{{ t('traces.perPage', { n: 50 }) }}</option>
          <option :value="100">{{ t('traces.perPage', { n: 100 }) }}</option>
        </select>
        <button type="button" class="btn sm" :disabled="state.page <= 1" @click="patch({ page: state.page - 1 }, false)">{{ t('traces.prev') }}</button>
        <span class="num">{{ state.page }} / {{ totalPages }}</span>
        <button type="button" class="btn sm" :disabled="state.page >= totalPages" @click="patch({ page: state.page + 1 }, false)">{{ t('traces.next') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.filters {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
}
.search {
  width: 280px;
  max-width: 100%;
}
.check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.stale {
  opacity: 0.6;
  transition: opacity 0.15s;
}
.name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}
.name-link {
  max-width: 260px;
}
.evidence {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 120px;
}
.table th.sortable:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
/* 窄屏（375px）：搜索独占一行，下拉两列均分，勾选项整块换行且保持可点按的高度 */
@media (max-width: 760px) {
  .search {
    width: 100%;
  }
  .filters .select {
    flex: 1 1 calc(50% - 4px);
    min-width: 0;
    max-width: 100%;
  }
  .check {
    min-height: 32px;
    padding-right: 6px;
  }
}
.id {
  font-size: 11px;
  max-width: 250px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.input-cell {
  width: 26%;
  min-width: 180px;
}
.clamp {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  color: var(--text-2);
  overflow-wrap: anywhere;
}
.nowrap {
  white-space: nowrap;
}
.loading {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
}
.loading .skeleton {
  height: 34px;
}
.pager {
  padding: 8px 12px;
  border-top: 1px solid var(--border);
}
</style>
