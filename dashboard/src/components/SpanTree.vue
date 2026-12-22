<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import type { Span, TraceDetail } from '../api';
import { timingPrefix, timingSource } from '../lib/evidence';
import { CATEGORY_LABEL, formatDuration } from '../lib/format';
import { t } from '../lib/i18n';
import { buildSpanTree, flattenTree, timelineBar } from '../lib/trace';

/**
 * 执行链路树 + 时间线（瀑布图）。
 * 第一行是 Trace 本身；其余每行是一个 Span，按父子关系缩进，右侧是它在整条 Trace 时间轴上的位置。
 */
const props = defineProps<{ trace: TraceDetail; selected: string | null }>();
const emit = defineEmits<{ select: [spanId: string | null]; openChild: [traceId: string] }>();

const collapsed = ref(new Set<string>());
const rowsEl = ref<HTMLElement | null>(null);
const tree = computed(() => buildSpanTree(props.trace.spans));
const rows = computed(() => flattenTree(tree.value, collapsed.value));
const hasInferred = computed(() => props.trace.spans.some((s) => s.timing === 'inferred'));
const hasAmbiguous = computed(() => props.trace.spans.some((s) => s.timing === 'inferred' && s.ambiguousTiming));
const hasUnavailable = computed(() => props.trace.spans.some((s) => s.timing === 'unavailable'));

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
    if (span.status === 'running') {
      return t('status.span.running');
    }
    return span.timing === 'unavailable' ? t('evidence.timing.na') : '—';
  }
  return `${timingPrefix(timingSource(span))}${formatDuration(span.elapsedMs)}`;
}

/** 方向键上下移动选中行，左右折叠 / 展开子步骤，Home / End 跳到首尾，Enter 打开委派的子运行。 */
function onKey(event: KeyboardEvent): void {
  const ids: (string | null)[] = [null, ...rows.value.map((r) => r.span.spanId)];
  const index = ids.indexOf(props.selected);
  const current = rows.value.find((r) => r.span.spanId === props.selected);
  let next: string | null | undefined;
  switch (event.key) {
    case 'ArrowDown':
      next = ids[Math.min(ids.length - 1, index + 1)];
      break;
    case 'ArrowUp':
      next = ids[Math.max(0, index - 1)];
      break;
    case 'Home':
      next = ids[0];
      break;
    case 'End':
      next = ids[ids.length - 1];
      break;
    case 'ArrowLeft':
    case 'ArrowRight': {
      if (!current?.hasChildren) {
        return;
      }
      const isCollapsed = collapsed.value.has(current.span.spanId);
      if ((event.key === 'ArrowLeft') !== isCollapsed) {
        toggle(current.span.spanId);
      }
      event.preventDefault();
      return;
    }
    case 'Enter':
      if (current?.span.linkedTraceId && current.span.linkedTraceAvailable) {
        event.preventDefault();
        emit('openChild', current.span.linkedTraceId);
      }
      return;
    default:
      return;
  }
  event.preventDefault();
  emit('select', next ?? null);
  void nextTick(() => {
    rowsEl.value?.querySelector('.row.selected')?.scrollIntoView?.({ block: 'nearest' });
  });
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

    <div ref="rowsEl" class="rows">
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
          <span v-if="row.span.retry" class="mark retry" :title="t('evidence.retryHint')">{{ t('evidence.retry') }}</span>
          <span v-if="row.span.mcp" class="mark mcp" :title="t('evidence.mcpHint')">MCP</span>
          <span v-if="row.span.sandbox" class="mark sandbox" :title="t('evidence.sandboxHint')">Sandbox</span>
          <template v-if="row.span.linkedTraceId">
            <button
              v-if="row.span.linkedTraceAvailable"
              type="button"
              class="jump"
              data-action="open-child"
              :title="t('tree.openChild', { id: row.span.linkedTraceId })"
              :aria-label="t('tree.openChild', { id: row.span.linkedTraceId })"
              @click.stop="emit('openChild', row.span.linkedTraceId)"
            >↗</button>
            <span v-else class="mark missing" :title="t('span.childRunMissing')">{{ t('tree.childMissing') }}</span>
          </template>
        </div>
        <div class="col-time">
          <span v-if="row.span.timing !== 'unavailable' && barStyle(row.span)" class="bar" :class="{ inferred: row.span.timing === 'inferred' }" :style="barStyle(row.span)!" />
        </div>
        <div class="col-dur num" :class="{ muted: row.span.elapsedMs === null }">{{ durationText(row.span) }}</div>
      </div>

      <div v-if="!trace.spans.length" class="none muted">{{ t('tree.noSteps') }}</div>
    </div>

    <div v-if="hasInferred || hasUnavailable" class="legend muted">
      <template v-if="hasInferred">{{ t('tree.inferredLegend.before') }}<b>~</b>{{ t('tree.inferredLegend.after') }}</template>
      <template v-if="hasAmbiguous"> <b>~?</b>{{ t('tree.ambiguousLegend') }}</template>
      <template v-if="hasUnavailable"> {{ t('tree.unavailableLegend') }}</template>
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
.mark {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid var(--border-strong);
  color: var(--text-2);
  font-size: 10px;
  font-weight: 600;
  line-height: 15px;
}
.mark.retry {
  border-color: color-mix(in srgb, var(--info) 45%, var(--border));
  color: var(--info);
}
.mark.mcp {
  border-color: color-mix(in srgb, var(--c-tool) 45%, var(--border));
  color: var(--c-tool);
}
.mark.sandbox {
  border-color: color-mix(in srgb, var(--c-context) 45%, var(--border));
  color: var(--c-context);
}
.mark.missing {
  border-style: dashed;
  color: var(--warn);
}
.jump {
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  background: transparent;
  color: var(--accent);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}
.jump:hover {
  background: var(--accent-soft);
}
.jump:focus-visible,
.chev:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.tree:focus-visible .row.selected {
  box-shadow: inset 0 0 0 1px var(--accent);
}
@media (max-width: 760px) {
  .head,
  .row {
    grid-template-columns: minmax(0, 1fr) 56px 64px;
  }
  .tick:nth-child(2),
  .tick:nth-child(3),
  .tick:nth-child(4) {
    display: none;
  }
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
