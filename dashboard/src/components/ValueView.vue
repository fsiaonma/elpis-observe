<script setup lang="ts">
import { computed, ref } from 'vue';
import { t } from '../lib/i18n';
import { isRedacted } from '../lib/trace';
import JsonNode from './JsonNode.vue';

/**
 * 展示一段采集到的 Input / Output / Metadata：
 *  - 字符串按文本显示，过长时折叠；内容本身是 JSON 的字符串可切换为树形查看；
 *  - 对象 / 数组用可折叠的 JSON 树，也可切换为格式化后的原文；
 *  - 采集端已脱敏的内容原样标注，不尝试还原。
 */
const props = withDefaults(defineProps<{ value: unknown; expandDepth?: number; emptyText?: string }>(), {
  expandDepth: 2,
});

const TEXT_LIMIT = 1200;

const mode = ref<'tree' | 'raw'>('tree');
const expanded = ref(false);
const copied = ref(false);

const isEmpty = computed(() => props.value === undefined || props.value === null || props.value === '');
const redacted = computed(() => isRedacted(props.value));
const isText = computed(() => typeof props.value === 'string');

/** 字符串内容本身是 JSON 时，解析出来以便用树形查看。 */
const embedded = computed<unknown>(() => {
  if (typeof props.value !== 'string') {
    return undefined;
  }
  const s = props.value.trim();
  if (!(s.startsWith('{') || s.startsWith('['))) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(s);
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
});

const structured = computed<unknown>(() => (isText.value ? embedded.value : props.value));
const rawText = computed(() =>
  typeof props.value === 'string' ? props.value : JSON.stringify(props.value, null, 2),
);
const showTree = computed(() => structured.value !== undefined && mode.value === 'tree');
const tooLong = computed(() => rawText.value.length > TEXT_LIMIT);
const visibleText = computed(() =>
  tooLong.value && !expanded.value ? `${rawText.value.slice(0, TEXT_LIMIT)}…` : rawText.value,
);

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(rawText.value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1200);
  } catch {
    // 剪贴板不可用（非安全上下文）时静默失败
  }
}
</script>

<template>
  <div v-if="isEmpty" class="value-empty muted">{{ emptyText ?? t('value.empty') }}</div>
  <div v-else-if="redacted" class="value-redacted">
    <span class="badge warn">{{ t('value.redacted') }}</span>
    <span class="muted">{{ t('value.redactedDesc.before') }}<code>{ "redacted": true }</code>{{ t('value.redactedDesc.after') }}</span>
  </div>
  <div v-else class="value">
    <div class="tools">
      <div v-if="structured !== undefined" class="modes">
        <button type="button" :class="{ active: mode === 'tree' }" @click="mode = 'tree'">{{ t('value.mode.tree') }}</button>
        <button type="button" :class="{ active: mode === 'raw' }" @click="mode = 'raw'">{{ t('value.mode.raw') }}</button>
      </div>
      <span class="size muted num">{{ t('value.chars', { count: rawText.length.toLocaleString('en-US') }) }}</span>
      <button type="button" class="btn ghost sm" @click="copy">{{ copied ? t('common.copied') : t('common.copy') }}</button>
    </div>
    <div v-if="showTree" class="body tree"><JsonNode :value="structured" :expand-depth="expandDepth" /></div>
    <div v-else class="body">
      <pre class="text" :class="{ prose: isText && embedded === undefined }">{{ visibleText }}</pre>
      <button v-if="tooLong" type="button" class="btn sm expand" @click="expanded = !expanded">
        {{ expanded ? t('common.collapse') : t('value.expandAll', { count: rawText.length.toLocaleString('en-US') }) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.value {
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}
.tools {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 4px 3px 8px;
  border-bottom: 1px solid var(--border);
}
.modes {
  display: inline-flex;
  gap: 2px;
}
.modes button {
  height: 20px;
  padding: 0 7px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.modes button.active {
  background: var(--surface-3);
  color: var(--text);
}
.size {
  margin-left: auto;
  font-size: 11px;
}
.body {
  padding: 8px 10px;
  max-height: 520px;
  overflow: auto;
}
.text {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.text.prose {
  font-family: var(--font-sans);
  font-size: 13px;
}
.expand {
  margin-top: 8px;
}
.value-empty {
  padding: 8px 10px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  font-size: 12px;
}
.value-redacted {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-sm);
  font-size: 12px;
}
</style>
