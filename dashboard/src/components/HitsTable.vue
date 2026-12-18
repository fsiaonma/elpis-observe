<script setup lang="ts">
import { computed, ref } from 'vue';
import { t } from '../lib/i18n';
import type { RerankRow, RetrievalHit } from '../lib/trace';

/** 检索 / 重排结果列表。传入 rerank 时额外显示相对重排前的名次变化。 */
const props = defineProps<{ hits: RetrievalHit[]; rerank?: RerankRow[] }>();

const open = ref(new Set<number>());
const maxScore = computed(() => Math.max(0, ...props.hits.map((h) => h.score ?? 0)));
const before = computed(() => new Map((props.rerank ?? []).map((r) => [r.hit.rank, r])));

function toggle(rank: number): void {
  const next = new Set(open.value);
  if (next.has(rank)) {
    next.delete(rank);
  } else {
    next.add(rank);
  }
  open.value = next;
}

function shift(hit: RetrievalHit): { text: string; tone: string } | null {
  const row = before.value.get(hit.rank);
  if (!row) {
    return null;
  }
  if (row.before === null) {
    return { text: t('hits.new'), tone: 'info' };
  }
  const delta = row.before - hit.rank;
  if (delta === 0) {
    return { text: '—', tone: '' };
  }
  return { text: `${delta > 0 ? '↑' : '↓'}${Math.abs(delta)}`, tone: delta > 0 ? 'ok' : 'err' };
}
</script>

<template>
  <div class="hits">
    <div v-for="hit in hits" :key="hit.rank" class="hit">
      <button type="button" class="hit-head" :aria-expanded="open.has(hit.rank)" @click="toggle(hit.rank)">
        <span class="rank num">#{{ hit.rank }}</span>
        <span v-if="shift(hit)" class="badge" :class="shift(hit)!.tone" :title="t('hits.beforeRank', { rank: before.get(hit.rank)?.before ?? '—' })">
          {{ shift(hit)!.text }}
        </span>
        <span class="doc grow ellipsis" :title="hit.documentName ?? hit.documentId ?? ''">
          {{ hit.documentName ?? hit.documentId ?? hit.id ?? t('hits.unnamedDoc') }}
          <span v-if="hit.page !== null" class="muted"> · p.{{ hit.page }}</span>
        </span>
        <span v-if="hit.score !== null" class="score" :title="t('hits.scoreTitle', { score: hit.score })">
          <span class="bar"><span :style="{ width: `${maxScore > 0 ? (hit.score / maxScore) * 100 : 0}%` }" /></span>
          <span class="num">{{ hit.score.toFixed(4) }}</span>
        </span>
        <span v-else class="muted">{{ t('hits.noScore') }}</span>
      </button>
      <div v-if="hit.content" class="content"><div :class="{ clamp: !open.has(hit.rank) }">{{ hit.content }}</div></div>
      <dl v-if="open.has(hit.rank)" class="kv meta">
        <template v-if="hit.documentId"><dt>{{ t('hits.docId') }}</dt><dd class="mono">{{ hit.documentId }}</dd></template>
        <template v-if="hit.id"><dt>{{ t('hits.chunkId') }}</dt><dd class="mono">{{ hit.id }}</dd></template>
        <template v-if="hit.source"><dt>{{ t('hits.source') }}</dt><dd>{{ hit.source }}</dd></template>
        <template v-if="before.get(hit.rank)?.beforeScore != null">
          <dt>{{ t('hits.beforeScore') }}</dt><dd class="num">{{ before.get(hit.rank)!.beforeScore!.toFixed(4) }}</dd>
        </template>
      </dl>
    </div>
  </div>
</template>

<style scoped>
.hits {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.hit {
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
}
.hit-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border: none;
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.rank {
  color: var(--text-3);
  font-size: 12px;
}
.doc {
  font-weight: 500;
}
.score {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.bar {
  width: 56px;
  height: 4px;
  border-radius: 2px;
  background: var(--surface-3);
  overflow: hidden;
}
.bar > span {
  display: block;
  height: 100%;
  background: var(--c-retrieval);
}
.content {
  padding: 0 10px 8px;
  color: var(--text-2);
  font-size: 12.5px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.content .clamp {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.meta {
  padding: 8px 10px;
  border-top: 1px solid var(--border);
  font-size: 12px;
}
</style>
