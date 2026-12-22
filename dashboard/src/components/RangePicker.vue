<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { fromLocalInput, toLocalInput } from '../lib/format';
import { t } from '../lib/i18n';
import { PRESETS, rangeFromQuery, rangeToQuery, type RangePreset, type RangeState } from '../lib/range';

/** 时间范围选择器。状态保存在 URL 查询参数（range / from / to）里。 */
const route = useRoute();
const router = useRouter();
const range = computed(() => rangeFromQuery(route.query));

function apply(next: RangeState): void {
  void router.replace({ query: { ...route.query, ...rangeToQuery(next), page: undefined } });
}

function pick(preset: RangePreset): void {
  if (preset === 'custom') {
    const now = Date.now();
    apply({ preset, from: range.value.from ?? now - 7 * 86_400_000, to: range.value.to ?? now });
  } else {
    apply({ preset });
  }
}

function setBound(key: 'from' | 'to', value: string): void {
  apply({ ...range.value, preset: 'custom', [key]: fromLocalInput(value) ?? undefined });
}
</script>

<template>
  <div class="range row wrap">
    <div class="seg" role="group" :aria-label="t('range.aria')">
      <button
        v-for="p in PRESETS"
        :key="p.value"
        type="button"
        :class="{ active: range.preset === p.value }"
        @click="pick(p.value)"
      >
        {{ t(p.labelKey) }}
      </button>
    </div>
    <template v-if="range.preset === 'custom'">
      <input
        class="input"
        type="datetime-local"
        :aria-label="t('range.fromAria')"
        :value="range.from !== undefined ? toLocalInput(range.from) : ''"
        @change="setBound('from', ($event.target as HTMLInputElement).value)"
      />
      <span class="muted">{{ t('range.to') }}</span>
      <input
        class="input"
        type="datetime-local"
        :aria-label="t('range.toAria')"
        :value="range.to !== undefined ? toLocalInput(range.to) : ''"
        @change="setBound('to', ($event.target as HTMLInputElement).value)"
      />
    </template>
  </div>
</template>

<style scoped>
.range {
  max-width: 100%;
}
@media (max-width: 760px) {
  .seg {
    max-width: 100%;
    overflow-x: auto;
  }
  .range .input {
    flex: 1 1 130px;
    min-width: 0;
  }
}
.seg {
  display: inline-flex;
  padding: 3px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 9px;
  background: rgba(15, 19, 26, 0.78);
  backdrop-filter: blur(8px);
}
.seg button {
  height: 26px;
  padding: 0 11px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color 0.14s ease, background-color 0.14s ease;
}
.seg button:hover {
  color: var(--text);
}
.seg button.active {
  background: rgba(45, 212, 191, 0.16);
  color: #5eead4;
  font-weight: 600;
  box-shadow: inset 0 0 0 1px rgba(45, 212, 191, 0.28);
}
</style>
