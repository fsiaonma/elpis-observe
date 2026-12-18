<script setup lang="ts">
import { LANGUAGES, lang, setLang } from '../lib/i18n';
</script>

<template>
  <div class="lang-switch" role="group" aria-label="Language / 语言">
    <button
      v-for="option in LANGUAGES"
      :key="option.value"
      type="button"
      class="option"
      :class="{ active: lang === option.value }"
      :aria-pressed="lang === option.value"
      :data-lang="option.value"
      :title="option.label"
      @click="setLang(option.value)"
    >{{ option.value === 'zh' ? '中文' : 'EN' }}</button>
  </div>
</template>

<style scoped>
.lang-switch {
  display: inline-flex;
  flex: none;
  height: 28px;
  border: 1px solid var(--border-strong);
  border-radius: 7px;
  overflow: hidden;
}

.option {
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: var(--text-3);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.15s, background 0.15s;
}

.option + .option {
  border-left: 1px solid var(--border-strong);
}

.option:hover {
  color: var(--text);
  background: var(--surface-2);
}

.option.active {
  color: var(--bg);
  background: var(--text);
}

.option:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
</style>
