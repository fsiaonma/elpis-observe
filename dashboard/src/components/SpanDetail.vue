<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import type { Span, TraceDetail } from '../api';
import {
  CATEGORY_LABEL,
  SOURCE_LABEL,
  formatDateTime,
  formatDuration,
  formatNumber,
} from '../lib/format';
import { t } from '../lib/i18n';
import { extractHits, rerankChanges, timelineBar } from '../lib/trace';
import CostText from './CostText.vue';
import HitsTable from './HitsTable.vue';
import StatusBadge from './StatusBadge.vue';
import ValueView from './ValueView.vue';

/** 右侧详情：span 为 null 时展示 Trace 本身（根节点）。 */
const props = defineProps<{ trace: TraceDetail; span: Span | null; projectId: string }>();

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const span = computed(() => props.span);
const category = computed(() => span.value?.category ?? '');
const hasMetadata = (m: Obj | undefined) => !!m && Object.keys(m).length > 0;

const offsetMs = computed(() => (span.value ? (timelineBar(span.value, props.trace)?.offsetMs ?? null) : null));

// ---- RAG / 检索专项 ---------------------------------------------------------
const rerank = computed(() =>
  span.value && category.value === 'rerank' ? rerankChanges(span.value.input, span.value.output) : null,
);
const hits = computed(() => {
  if (!span.value || rerank.value) {
    return rerank.value?.rows.map((r) => r.hit) ?? null;
  }
  // 检索类步骤，或任何输出形如检索结果的步骤（Tool / Skill 返回文档列表时同样适用）
  return ['retrieval', 'rerank', 'tool', 'skill'].includes(category.value) ? extractHits(span.value.output) : null;
});
const query = computed(() => {
  const s = span.value;
  if (!s || !hits.value) {
    return null;
  }
  const input = isObj(s.input) ? s.input : {};
  const output = isObj(s.output) ? s.output : {};
  const q = input.question ?? input.query ?? output.query;
  return typeof q === 'string' ? q : typeof s.input === 'string' ? s.input : null;
});

// ---- LLM 专项 ---------------------------------------------------------------
const provider = computed(() => {
  const m = span.value?.metadata ?? {};
  const p = m.provider ?? m.planner;
  return typeof p === 'string' ? p : null;
});

const inputTitle = computed(() =>
  category.value === 'llm' ? t('span.input.llm') : category.value === 'tool' || category.value === 'skill' ? t('span.input.tool') : t('span.input.default'),
);
const outputTitle = computed(() => {
  if (category.value === 'llm') {
    return span.value?.type === 'plan' ? t('span.output.plan') : t('span.output.llm');
  }
  return t('span.output.default');
});
</script>

<template>
  <!-- Trace 根节点 -->
  <div v-if="!span" class="detail">
    <header class="head">
      <div class="title-row">
        <h2 class="ellipsis">{{ trace.name }}</h2>
        <span class="tag">Trace</span>
        <StatusBadge :status="trace.status" />
      </div>
    </header>

    <section>
      <h3>{{ t('span.overview') }}</h3>
      <dl class="kv">
        <dt>Trace ID</dt><dd class="mono">{{ trace.traceId }}</dd>
        <dt>{{ t('span.source') }}</dt><dd>{{ SOURCE_LABEL[trace.source] ?? trace.source }} <span class="muted mono">{{ trace.source }}</span></dd>
        <dt>{{ t('span.steps') }}</dt><dd class="num">{{ trace.spanCount }}<span v-if="trace.errorCount" class="err-text">{{ t('span.failedCount', { count: trace.errorCount }) }}</span></dd>
        <dt>{{ t('span.models') }}</dt><dd>{{ trace.models.length ? trace.models.join(', ') : t('span.noModelRecorded') }}</dd>
        <template v-if="trace.parentTraceId">
          <dt>{{ t('span.parentRun') }}</dt>
          <dd><RouterLink :to="`/kb/${projectId}/traces/${trace.parentTraceId}`" class="mono">{{ trace.parentTraceId }}</RouterLink></dd>
        </template>
        <dt>{{ t('span.sourceFile') }}</dt><dd>{{ trace.fileName ?? '—' }}</dd>
        <dt>{{ t('span.importedAt') }}</dt><dd>{{ formatDateTime(trace.importedAt) }}</dd>
      </dl>
    </section>

    <section>
      <h3>Input</h3>
      <ValueView :value="trace.input" />
    </section>
    <section>
      <h3>Output</h3>
      <ValueView
        :value="trace.output"
        :empty-text="trace.status === 'incomplete' ? t('span.emptyOutputIncomplete') : t('span.emptyOutput')"
      />
    </section>
    <section v-if="hasMetadata(trace.metadata)">
      <h3>Metadata</h3>
      <ValueView :value="trace.metadata" />
    </section>
  </div>

  <!-- Span -->
  <div v-else class="detail">
    <header class="head">
      <div class="title-row">
        <span class="swatch" :style="{ background: `var(--c-${span.category}, var(--c-other))` }" />
        <h2 class="ellipsis">{{ span.name }}</h2>
        <span class="tag">{{ CATEGORY_LABEL[span.category] ?? span.category }}</span>
        <StatusBadge :status="span.status" kind="span" />
      </div>
    </header>

    <section v-if="span.status === 'error'" class="error-box">
      <h3>{{ t('span.error') }}</h3>
      <div class="error-msg">
        <span v-if="span.errorCode" class="badge err mono">{{ span.errorCode }}</span>
        <span>{{ span.errorMessage ?? t('span.errorFallback') }}</span>
      </div>
    </section>

    <section>
      <h3>{{ t('span.overview') }}</h3>
      <dl class="kv">
        <dt>{{ t('span.type') }}</dt><dd><span class="mono">{{ span.type }}</span></dd>
        <template v-if="typeof span.metadata.iteration === 'number'"><dt>{{ t('span.iteration') }}</dt><dd class="num">{{ t('span.iterationValue', { n: span.metadata.iteration }) }}</dd></template>
        <template v-if="category === 'llm'">
          <dt>Provider</dt><dd>{{ provider ?? t('common.unrecorded') }}</dd>
          <dt>Model</dt>
          <dd>
            <template v-if="span.model">{{ span.model }}</template>
            <span v-else class="muted">
              {{ t('span.noModelRecorded') }}<template v-if="trace.defaultModel">{{ t('span.assumedModel', { model: trace.defaultModel }) }}</template>
            </span>
          </dd>
        </template>
        <template v-else-if="span.model"><dt>Model</dt><dd>{{ span.model }}</dd></template>
        <template v-if="span.linkedTraceId">
          <dt>{{ t('span.childRun') }}</dt>
          <dd>
            <RouterLink v-if="span.linkedTraceAvailable" :to="`/kb/${projectId}/traces/${span.linkedTraceId}`" class="mono">{{ span.linkedTraceId }}</RouterLink>
            <template v-else><span class="mono">{{ span.linkedTraceId }}</span> <span class="muted">{{ t('span.childRunMissing') }}</span></template>
          </dd>
        </template>
        <dt>Span ID</dt><dd class="mono">{{ span.spanId }}</dd>
      </dl>
    </section>

    <section>
      <h3>{{ t('span.timing') }}</h3>
      <dl class="kv">
        <dt>{{ t('span.duration') }}</dt>
        <dd class="num">
          <template v-if="span.elapsedMs === null">{{ span.status === 'running' ? t('span.runningNoEnd') : '—' }}</template>
          <template v-else-if="span.timing === 'inferred'">
            ~{{ formatDuration(span.elapsedMs) }}
            <span class="muted">{{ t('span.inferredNote', { recorded: formatDuration(span.durationMs) }) }}</span>
          </template>
          <template v-else>{{ formatDuration(span.elapsedMs) }}</template>
        </dd>
        <dt>{{ span.timing === 'inferred' ? t('span.completedAt') : t('span.startedAt') }}</dt>
        <dd class="num">{{ formatDateTime(span.timing === 'inferred' ? (span.endedAt ?? span.startedAt) : span.startedAt, true) }}</dd>
        <template v-if="span.timing === 'recorded'"><dt>{{ t('span.endedAt') }}</dt><dd class="num">{{ formatDateTime(span.endedAt, true) }}</dd></template>
        <template v-if="offsetMs !== null"><dt>{{ t('span.offset') }}</dt><dd class="num">+{{ formatDuration(offsetMs) }}</dd></template>
      </dl>
    </section>

    <section v-if="span.totalTokens !== null || category === 'llm'">
      <h3>{{ t('span.tokenUsage') }}</h3>
      <div v-if="span.totalTokens === null" class="muted">{{ t('span.noTokenUsage') }}</div>
      <div v-else class="tokens">
        <div><span class="k">Input</span><span class="v num">{{ formatNumber(span.inputTokens) }}</span></div>
        <div><span class="k">Output</span><span class="v num">{{ formatNumber(span.outputTokens) }}</span></div>
        <div><span class="k">Total</span><span class="v num">{{ formatNumber(span.totalTokens) }}</span></div>
        <div><span class="k">Cost</span><span class="v"><CostText :cost="span.cost" :currency="trace.currency" /></span></div>
      </div>
    </section>

    <section v-if="hits">
      <h3>
        {{ rerank ? t('span.rerankResults') : t('span.retrievedDocs') }}
        <span class="count num">{{ hits.length }}</span>
      </h3>
      <div v-if="query" class="query"><span class="muted">Query</span> {{ query }}</div>
      <HitsTable :hits="hits" :rerank="rerank?.rows" />
      <div v-if="rerank?.dropped.length" class="dropped muted">
        {{ t('span.rerankDropped', { count: rerank.dropped.length, items: rerank.dropped.map((h) => `#${h.rank} ${h.documentName ?? h.documentId ?? h.id ?? ''}`).join(', ') }) }}
      </div>
    </section>

    <section>
      <h3>{{ inputTitle }}</h3>
      <ValueView :value="span.input" :empty-text="span.type === 'plan' ? t('span.emptyInputPlan') : t('span.emptyInput')" />
    </section>
    <section>
      <h3>{{ outputTitle }}</h3>
      <ValueView :value="span.output" :empty-text="span.status === 'error' ? t('span.emptyOutputError') : t('span.emptyOutputSpan')" />
    </section>
    <section v-if="hasMetadata(span.metadata)">
      <h3>Metadata</h3>
      <ValueView :value="span.metadata" />
    </section>
  </div>
</template>

<style scoped>
.detail {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 14px 16px 24px;
}
.head {
  position: sticky;
  top: 0;
  z-index: 2;
  margin: -14px -16px 0;
  padding: 12px 16px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.title-row h2 {
  min-width: 0;
  font-size: 15px;
}
.swatch {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 3px;
}
section h3 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.count {
  padding: 0 6px;
  border-radius: 8px;
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 11px;
  letter-spacing: 0;
}
.error-box {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--err) 35%, var(--border));
  border-radius: var(--radius-sm);
  background: var(--err-soft);
}
.error-box h3 {
  color: var(--err);
}
.error-msg {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}
.err-text {
  color: var(--err);
}
.tokens {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.tokens > div {
  display: flex;
  flex-direction: column;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}
.tokens .k {
  font-size: 11.5px;
  color: var(--text-3);
}
.tokens .v {
  font-size: 15px;
  font-weight: 600;
}
.query {
  margin-bottom: 8px;
  padding: 6px 10px;
  border-left: 2px solid var(--c-retrieval);
  background: var(--surface-2);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
}
.dropped {
  margin-top: 8px;
  font-size: 12px;
}
</style>
