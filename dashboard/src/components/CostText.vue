<script setup lang="ts">
import { computed } from 'vue';
import type { Cost, Currency } from '../api';
import { costHint, costLabel } from '../lib/format';
import { t } from '../lib/i18n';

const props = defineProps<{ cost: Cost | null | undefined; currency: Currency }>();
const label = computed(() => costLabel(props.cost, props.currency));
const unknown = computed(() => props.cost?.status === 'unknown');
</script>

<template>
  <span class="cost num" :class="{ unknown }" :title="costHint(cost)">
    {{ label }}<sup v-if="cost?.assumedModel && cost.amount !== null" class="mark">{{ t('common.est') }}</sup>
  </span>
</template>

<style scoped>
.cost.unknown {
  color: var(--text-3);
  border-bottom: 1px dashed var(--border-strong);
  cursor: help;
}
.mark {
  margin-left: 2px;
  font-size: 9px;
  color: var(--text-3);
}
</style>
