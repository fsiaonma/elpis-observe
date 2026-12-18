<script setup lang="ts">
import { RouterView } from 'vue-router';
import { IS_MOCK, resetDemoData } from './api';
import { t } from './lib/i18n';

const base = import.meta.env.BASE_URL || '/';
const homeHref = base.endsWith('/demo/') ? base.slice(0, -'demo/'.length) : '../';

async function reset(): Promise<void> {
  await resetDemoData();
  window.location.reload();
}
</script>

<template>
  <div v-if="IS_MOCK" class="demo-banner" role="status">
    <a class="demo-home" :href="homeHref">{{ t('demo.home') }}</a>
    <span class="demo-badge">{{ t('demo.badge') }}</span>
    <span class="demo-text">{{ t('demo.banner') }}</span>
    <button type="button" class="demo-reset" @click="reset">{{ t('demo.reset') }}</button>
  </div>
  <RouterView />
</template>

<style scoped>
.demo-banner {
  position: sticky;
  top: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 6px 16px;
  background: linear-gradient(90deg, rgba(15, 118, 110, 0.92), rgba(17, 24, 39, 0.96) 50%, rgba(15, 118, 110, 0.92));
  border-bottom: 1px solid rgba(45, 212, 191, 0.35);
  color: #e2e8f0;
  font-size: 12px;
  line-height: 1.4;
}
.demo-home {
  color: #cbd5e1;
  text-decoration: none;
  font-size: 11.5px;
  white-space: nowrap;
}
.demo-home:hover {
  color: #5eead4;
}
.demo-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(45, 212, 191, 0.2);
  border: 1px solid rgba(45, 212, 191, 0.45);
  color: #5eead4;
  font-weight: 600;
  font-size: 11px;
  white-space: nowrap;
}
.demo-text {
  color: #cbd5e1;
}
.demo-reset {
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: rgba(255, 255, 255, 0.08);
  color: #f8fafc;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}
.demo-reset:hover {
  background: rgba(255, 255, 255, 0.16);
}
</style>
