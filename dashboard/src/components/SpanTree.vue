<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Span, TraceDetail } from '../api';
import { CATEGORY_LABEL, formatDuration } from '../lib/format';
import { t } from '../lib/i18n';
import { buildSpanTree, flattenTree, timelineBar } from '../lib/trace';

/**
 * 执行链路树 + 时间线（瀑布图）。
 * 第一行是 Trace 本身；其余每行是一个 Span，按父子关系缩进，右侧是它在整条 Trace 时间轴上的位置。
 */
const props = defineProps<{ trace: TraceDetail; selected: string | null }>();
const emit = defineEmits<{ select: [spanId: string | null] }>();

const collapsed = ref(new Set<string>());
const tree = computed(() => buildSpanTree(props.trace.spans));
const rows = computed(() => flattenTree(tree.value, collapsed.value));
const hasInferred = computed(() => props.trace.spans.some((s) => s.timing === 'inferred'));

const ticks = computed(() => {
  const total = props.trace.durationMs ?? 0;
  return [0, 0.25, 0.5, 0.75, 1].map((r) => ({ left: r * 100, label: formatDuration(total * r) }));
});

function toggle(spanId: string): void {
  const next = new Set(collapsed.value);
  if (next.has(spanId)) {
    next.delete(spanId);
  } else {
    next.add(spanId);
  }
  collapsed.value = next;
}

function barStyle(span: Span) {
  const bar = timelineBar(span, props.trace);
  if (!bar) {
    return null;
  }
  return {
    left: `${bar.left}%`,
    width: `max(3px, ${bar.width}%)`,
    background: `var(--c-${span.category}, var(--c-other))`,
  };
}

/** plan 步骤的输出是模型规划出的下一步动作，直接显示在节点上，免得逐个点开。 */
function planTarget(span: Span): string | null {
  if (span.type !== 'plan' || typeof span.output !== 'object' || span.output === null) {
    return null;
  }
  const action = span.output as { type?: unknown; name?: unknown };
  return typeof action.name === 'string' && action.name ? action.name : typeof action.type === 'string' ? action.type : null;
}

function durationText(span: Span): string {
  if (span.elapsedMs === null) {
    return span.status === 'running' ? t('status.span.running') : '—';
  }
  return `${span.timing === 'inferred' ? '~' : ''}${formatDuration(span.elapsedMs)}`;
}

function onKey(event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
    return;
  }
  event.preventDefault();
  const ids: (string | null)[] = [null, ...rows.value.map((r) => r.span.spanId)];
  const index = ids.indexOf(props.selected);
  const next = ids[Math.min(ids.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))];
  emit('select', next ?? null);
}
</script>

<template>
  <div class="tree" role="tree" tabindex="0" :aria-label="t('tree.aria')" @keydown="onKey">
    <div class="head">
      <div class="col-name">{{ t('tree.steps') }} <span class="muted">· {{ trace.spans.length }}</span></div>
      <div class="col-time axis">
        <span v-for="tick in ticks" :key="tick.left" class="tick" :style="{ left: `${tick.left}%` }">{{ tick.label }}</span>
      </div>
      <div class="col-dur">{{ t('tree.duration') }}</div>
    </div>

    <div class="rows">
      <div
        class="row root"
        :class="{ selected: selected === null }"
        role="treeitem"
        :aria-label="`${trace.name} · Trace`"
        aria-level="1"
        :aria-selected="selected === null"
        @click="emit('select', null)"
      >
        <div class="col-name">
          <span class="chev-gap" />
          <span class="dot" :class="`st-${trace.status}`" />
          <span class="name ellipsis" :title="trace.name">{{ trace.name }}</span>
          <span class="cat">Trace</span>
        </div>
        <div class="col-time"><span class="bar trace-bar" style="left: 0; width: 100%" /></div>
        <div class="col-dur num">{{ formatDuration(trace.durationMs) }}</div>
      </div>

      <div
        v-for="row in rows"
        :key="row.span.spanId"
        class="row"
        :class="{ selected: selected === row.span.spanId, error: row.span.status === 'error', iter: row.newIteration }"
        role="treeitem"
        :aria-label="`${row.span.name} · ${CATEGORY_LABEL[row.span.category] ?? row.span.category}`"
        :aria-level="row.depth + 2"
        :aria-selected="selected === row.span.spanId"
        :data-span-id="row.span.spanId"
        @click="emit('select', row.span.spanId)"
      >
        <div class="col-name" :style="{ paddingLeft: `${10 + (row.depth + 1) * 16}px` }">
          <button
            v-if="row.hasChildren"
            type="button"
            class="chev"
            :aria-label="collapsed.has(row.span.spanId) ? t('tree.expandChildren') : t('tree.collapseChildren')"
            @click.stop="toggle(row.span.spanId)"
          >
            <svg width="9" height="9" viewBox="0 0 10 10" :class="{ open: !collapsed.has(row.span.spanId) }"><path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
          <span v-else class="chev-gap" />
          <span class="swatch" :style="{ background: `var(--c-${row.span.category}, var(--c-other))` }" />
          <span class="name ellipsis" :title="row.span.name">{{ row.span.name }}</span>
          <span v-if="planTarget(row.span)" class="target ellipsis" :title="t('tree.planTarget', { target: planTarget(row.span)! })">→ {{ planTarget(row.span) }}</span>
          <span class="cat">{{ CATEGORY_LABEL[row.span.category] ?? row.span.category }}</span>
          <span v-if="row.iteration !== null" class="iter-no num" :title="t('tree.iteration', { n: row.iteration })">#{{ row.iteration }}</span>
          <svg v-if="row.span.status === 'error'" class="flag err" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" :aria-label="t('status.span.error')"><circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16.5v.5" /></svg>
          <span v-else-if="row.span.status === 'running'" class="flag running" :title="t('status.span.running')" />
          <span v-else-if="row.span.status === 'blocked'" class="badge warn">{{ t('tree.blocked') }}</span>
        </div>
        <div class="col-time">
          <span v-if="barStyle(row.span)" class="bar" :class="{ inferred: row.span.timing === 'inferred' }" :style="barStyle(row.span)!" />
        </div>
        <div class="col-dur num" :class="{ muted: row.span.elapsedMs === null }">{{ durationText(row.span) }}</div>
      </div>

      <div v-if="!trace.spans.length" class="none muted">{{ t('tree.noSteps') }}</div>
    </div>

    <div v-if="hasInferred" class="legend muted">
      {{ t('tree.inferredLegend.before') }}<b>~</b>{{ t('tree.inferredLegend.after') }}
    </div>
  </div>
</template>

<style scoped>
.tree {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  outline: none;
}
.head,
.row {
  display: grid;
  grid-template-columns: minmax(220px, 46%) minmax(80px, 1fr) 76px;
  align-items: center;
}
.head {
  flex: none;
  height: 30px;
  border-bottom: 1px solid var(--border);
  font-size: 11.5px;
  color: var(--text-3);
}
.head .col-name {
  padding-left: 12px;
}
.rows {
  flex: 1;
  overflow-y: auto;
  min-height: 0;
}
.row {
  height: 30px;
  cursor: pointer;
  border-left: 2px solid transparent;
}
.row:hover {
  background: var(--surface-2);
}
.row.selected {
  background: var(--accent-soft);
  border-left-color: var(--accent);
}
.row.iter {
  box-shadow: inset 0 1px 0 var(--border);
}
.row.root .name {
  font-weight: 600;
}
.col-name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 0 8px 0 10px;
}
.col-time {
  position: relative;
  height: 100%;
  margin: 0 8px;
  background-image: linear-gradient(to right, var(--border) 1px, transparent 1px);
  background-size: 25% 100%;
}
.axis {
  background-image: none;
}
.tick {
  position: absolute;
  top: 50%;
  transform: translate(-50%, -50%);
  font-size: 10.5px;
  white-space: nowrap;
}
.tick:first-child {
  transform: translate(0, -50%);
}
.tick:last-child {
  transform: translate(-100%, -50%);
}
.col-dur {
  padding-right: 12px;
  text-align: right;
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
}
.bar {
  position: absolute;
  top: 10px;
  height: 10px;
  border-radius: 3px;
  opacity: 0.9;
}
.bar.inferred {
  opacity: 0.55;
  background-image: repeating-linear-gradient(135deg, transparent 0 4px, rgba(255, 255, 255, 0.35) 4px 6px) !important;
}
.trace-bar {
  background: var(--border-strong);
}
.chev,
.chev-gap {
  flex: none;
  width: 14px;
  height: 14px;
}
.chev {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: none;
  color: var(--text-3);
  cursor: pointer;
}
.chev svg {
  transition: transform 0.1s;
}
.chev svg.open {
  transform: rotate(90deg);
}
.swatch {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 2px;
}
.dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-3);
}
.dot.st-success {
  background: var(--ok);
}
.dot.st-error {
  background: var(--err);
}
.dot.st-incomplete,
.dot.st-blocked {
  background: var(--warn);
}
.name {
  min-width: 0;
}
.target {
  min-width: 0;
  flex: 0 1 auto;
  color: var(--text-3);
  font-size: 12px;
}
.cat {
  flex: none;
  font-size: 10.5px;
  color: var(--text-3);
}
.iter-no {
  flex: none;
  font-size: 10.5px;
  color: var(--text-3);
}
.flag {
  flex: none;
}
.flag.err {
  color: var(--err);
}
.flag.running {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--info);
  animation: pulse 1.2s ease-in-out infinite;
}
.row.error .name {
  color: var(--err);
}
.none {
  padding: 24px;
  text-align: center;
}
.legend {
  flex: none;
  padding: 7px 12px;
  border-top: 1px solid var(--border);
  font-size: 11.5px;
}
</style>
