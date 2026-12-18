<script setup lang="ts">
import { computed } from 'vue';
import { spanStatusLabel, traceStatusLabel } from '../lib/format';
import { t } from '../lib/i18n';

const props = defineProps<{ status: string; kind?: 'trace' | 'span' }>();

const TONE: Record<string, string> = {
  success: 'ok',
  ok: 'ok',
  error: 'err',
  incomplete: 'warn',
  running: 'info running',
  blocked: 'warn',
};

const label = computed(() => (props.kind === 'span' ? spanStatusLabel : traceStatusLabel)(props.status));
const hint = computed(() =>
  props.status === 'incomplete'
    ? t('status.hint.incomplete')
    : props.status === 'blocked'
      ? t('status.hint.blocked')
      : undefined,
);
</script>

<template>
  <span class="badge" :class="TONE[status]" :title="hint"><span class="dot" />{{ label }}</span>
</template>
