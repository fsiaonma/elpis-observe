<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import { IS_MOCK } from '../api';
import { t } from '../lib/i18n';

const SITE_HOME = 'https://fsiaonma.github.io/elpis-observe/';

function siteHomeHref(): string {
  const base = import.meta.env.BASE_URL || '/';
  return base.endsWith('/demo/') ? base.slice(0, -'demo/'.length) : SITE_HOME;
}

const demoHomeHref = IS_MOCK ? siteHomeHref() : null;
const linkProps = computed(() =>
  demoHomeHref
    ? { href: demoHomeHref, title: t('brand.home'), 'aria-label': t('brand.home') }
    : { to: { name: 'projects' }, title: t('nav.allApps') },
);
</script>

<template>
  <component :is="demoHomeHref ? 'a' : RouterLink" class="brand" v-bind="linkProps">
    <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--accent)" />
      <path d="M8 21l5-7 4 4 7-9" fill="none" stroke="var(--on-accent)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    <span class="name">Elpis Observe</span>
  </component>
</template>

<style scoped>
.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
  text-decoration: none;
}
.brand:hover {
  text-decoration: none;
}
.name {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.01em;
}
</style>
