<script setup lang="ts">
import { computed, ref } from 'vue';
import { t } from '../lib/i18n';

/** JSON 树的一个节点：对象 / 数组可折叠，长字符串可展开。 */
const props = withDefaults(
  defineProps<{ value: unknown; name?: string | number; depth?: number; expandDepth?: number; last?: boolean }>(),
  { depth: 0, expandDepth: 2, last: true },
);

const STRING_LIMIT = 240;
const CHILD_LIMIT = 50;

const isArray = computed(() => Array.isArray(props.value));
const isContainer = computed(() => typeof props.value === 'object' && props.value !== null);
const entries = computed<[string | number, unknown][]>(() =>
  isArray.value
    ? (props.value as unknown[]).map((v, i) => [i, v])
    : isContainer.value
      ? Object.entries(props.value as Record<string, unknown>)
      : [],
);

const open = ref(props.depth < props.expandDepth);
const shown = ref(CHILD_LIMIT);
const fullString = ref(false);

const visible = computed(() => entries.value.slice(0, shown.value));
const isLong = computed(() => typeof props.value === 'string' && props.value.length > STRING_LIMIT);
const text = computed(() => {
  const v = props.value;
  if (typeof v !== 'string') {
    return '';
  }
  return isLong.value && !fullString.value ? `${v.slice(0, STRING_LIMIT)}…` : v;
});
const kind = computed(() =>
  props.value === null ? 'literal' : typeof props.value === 'number' ? 'number' : typeof props.value === 'boolean' ? 'literal' : 'string',
);
const summary = computed(() => (isArray.value ? `${entries.value.length} items` : `${entries.value.length} keys`));
</script>

<template>
  <div class="node">
    <template v-if="isContainer">
      <div class="line">
        <button v-if="entries.length" type="button" class="toggle" :aria-expanded="open" :aria-label="open ? t('common.collapse') : t('common.expand')" @click="open = !open">
          <svg width="9" height="9" viewBox="0 0 10 10" :class="{ open }"><path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        <span v-else class="toggle-gap" />
        <span v-if="name !== undefined" class="key" :class="{ index: typeof name === 'number' }">{{ name }}</span><span v-if="name !== undefined" class="punct">: </span>
        <span class="punct">{{ isArray ? '[' : '{' }}</span>
        <template v-if="!entries.length"><span class="punct">{{ isArray ? ']' : '}' }}</span></template>
        <template v-else-if="!open">
          <button type="button" class="summary" @click="open = true">{{ summary }}</button><span class="punct">{{ isArray ? ']' : '}' }}</span>
        </template>
      </div>
      <template v-if="open && entries.length">
        <div class="children">
          <JsonNode
            v-for="([k, v], i) in visible"
            :key="k"
            :name="k"
            :value="v"
            :depth="depth + 1"
            :expand-depth="expandDepth"
            :last="i === entries.length - 1"
          />
          <button v-if="entries.length > shown" type="button" class="more" @click="shown += 200">
            {{ t('json.showMore', { count: Math.min(200, entries.length - shown), total: entries.length }) }}
          </button>
        </div>
        <div class="line"><span class="toggle-gap" /><span class="punct">{{ isArray ? ']' : '}' }}</span></div>
      </template>
    </template>
    <div v-else class="line">
      <span class="toggle-gap" />
      <span v-if="name !== undefined" class="key" :class="{ index: typeof name === 'number' }">{{ name }}</span><span v-if="name !== undefined" class="punct">: </span>
      <span v-if="typeof value === 'string'" class="string">"{{ text }}"<button v-if="isLong" type="button" class="more inline" @click="fullString = !fullString">{{ fullString ? t('common.collapse') : t('json.expandAll', { count: (value as string).length }) }}</button></span>
      <span v-else :class="kind">{{ value === undefined ? 'undefined' : String(value) }}</span>
    </div>
  </div>
</template>

<style scoped>
.node {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.65;
}
.line {
  display: flex;
  align-items: baseline;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.key,
.punct {
  flex: none;
}
.children {
  margin-left: 6px;
  padding-left: 12px;
  border-left: 1px solid var(--border);
}
.toggle,
.toggle-gap {
  flex: none;
  width: 14px;
  height: 14px;
}
.toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  padding: 0;
  border: none;
  background: none;
  color: var(--text-3);
  cursor: pointer;
}
.toggle:hover {
  color: var(--text);
}
.toggle svg {
  transition: transform 0.1s;
}
.toggle svg.open {
  transform: rotate(90deg);
}
.key {
  color: var(--json-key);
}
.key.index {
  color: var(--text-3);
}
.punct {
  color: var(--text-3);
}
.string {
  color: var(--json-string);
  min-width: 0;
}
.number {
  color: var(--json-number);
}
.literal {
  color: var(--json-literal);
}
.summary,
.more {
  padding: 0 6px;
  border: none;
  border-radius: 4px;
  background: var(--surface-3);
  color: var(--text-2);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.summary {
  margin: 0 4px;
}
.more {
  margin: 2px 0 2px 14px;
}
.more.inline {
  margin: 0 0 0 6px;
  font-family: var(--font-sans);
}
.summary:hover,
.more:hover {
  color: var(--text);
}
</style>
