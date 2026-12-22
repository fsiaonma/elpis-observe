<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { api, type DocumentAnalysis } from '../api';
import EChart from '../components/EChart.vue';
import StatCard from '../components/StatCard.vue';
import { chunkLengthChart, docStatusChart } from '../lib/analyticsCharts';
import { formatBytes, formatCompact, formatNumber, formatPercent } from '../lib/format';
import { t } from '../lib/i18n';
import { useProject } from '../lib/project';
import { useAsync } from '../lib/useAsync';

const { project } = useProject();
const projectId = computed(() => project.value!.id);
const cfg = computed(() => project.value?.config ?? null);
const showPrompts = ref(false);

const { data, loading, error, run } = useAsync<DocumentAnalysis>(() => api.documents(projectId.value));
onMounted(run);

const s = computed(() => data.value?.summary ?? null);
const busy = computed(() => loading.value && !data.value);
const empty = computed(() => !!data.value && data.value.summary.totalDocuments === 0);

function statusTone(status: string): string {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'err';
  if (status === 'pending' || status === 'indexing') return 'info';
  return '';
}
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>{{ t('docs.title') }}</h1>
        <div class="desc">{{ t('docs.desc') }}</div>
      </div>
      <RouterLink class="btn" :to="{ name: 'upload', params: { projectId }, query: { mode: 'rag' } }">{{ t('nav.upload') }}</RouterLink>
    </div>

    <!-- 知识库配置快照 -->
    <section class="card config-card">
      <div class="card-head">
        <h2>{{ t('rag.config.title') }}</h2>
        <button v-if="cfg?.prompts?.system" type="button" class="btn ghost sm" @click="showPrompts = !showPrompts">
          {{ showPrompts ? t('rag.config.hidePrompts') : t('rag.config.showPrompts') }}
        </button>
      </div>
      <div v-if="!cfg" class="card-body muted">{{ t('rag.config.unsynced') }}</div>
      <div v-else class="card-body">
        <div class="config-grid">
          <div class="cfg-item">
            <span class="cfg-k">{{ t('rag.config.model') }}</span>
            <span class="cfg-v mono">{{ cfg.llmModelKey ?? '—' }} / {{ cfg.embeddingModelKey ?? '—' }}</span>
          </div>
          <div class="cfg-item">
            <span class="cfg-k">{{ t('rag.config.vector') }}</span>
            <span class="cfg-v mono">{{ cfg.vectorStore?.driver ?? '—' }}<template v-if="cfg.vectorStore?.collection"> · {{ cfg.vectorStore.collection }}</template></span>
          </div>
          <div class="cfg-item">
            <span class="cfg-k">{{ t('rag.config.chunking') }}</span>
            <span class="cfg-v mono">{{ cfg.chunking?.strategy ?? '—' }} · {{ cfg.chunking?.size ?? '—' }} / {{ cfg.chunking?.overlap ?? '—' }}</span>
          </div>
          <div class="cfg-item">
            <span class="cfg-k">{{ t('rag.config.retrieval') }}</span>
            <span class="cfg-v mono">topK {{ cfg.retrieval?.topK ?? '—' }} · threshold {{ cfg.retrieval?.scoreThreshold ?? '—' }}</span>
          </div>
        </div>
        <pre v-if="showPrompts && cfg.prompts?.system" class="prompt-box">{{ cfg.prompts.system }}</pre>
      </div>
    </section>

    <div v-if="error" class="alert gap-top">{{ error }}</div>

    <div v-if="empty" class="card empty gap-top">
      <div class="title">{{ t('docs.emptyTitle') }}</div>
      <div>{{ t('docs.emptyDesc') }}</div>
      <RouterLink class="btn primary" :to="{ name: 'upload', params: { projectId }, query: { mode: 'rag' } }">{{ t('projects.sync') }}</RouterLink>
    </div>

    <template v-else>
      <div class="grid cols-5 gap-top">
        <StatCard
          :label="t('docs.kpi.totalDocs')"
          :loading="busy"
          :value="formatNumber(s?.totalDocuments)"
          :sub="s ? t('docs.kpi.statusSub', { ok: s.completedDocuments, fail: s.failedDocuments }) : undefined"
        />
        <StatCard
          :label="t('docs.kpi.totalChunks')"
          :loading="busy"
          :value="formatCompact(s?.totalChunks)"
          :sub="s ? formatBytes(s.totalSizeBytes) : undefined"
          tone="info"
        />
        <StatCard
          :label="t('docs.kpi.avgLen')"
          :loading="busy"
          :value="s?.avgChunkLength == null ? '—' : `${s.avgChunkLength}`"
          :sub="s?.p50ChunkLength != null ? t('docs.kpi.lenSub', { p50: s.p50ChunkLength, p95: s.p95ChunkLength ?? '—' }) : undefined"
        />
        <StatCard
          :label="t('docs.kpi.coverage')"
          :loading="busy"
          :value="formatPercent(s?.coverageRate)"
          :sub="s ? t('docs.kpi.coverageSub', { hit: s.hitChunks, total: s.totalChunks }) : undefined"
          tone="accent"
        />
        <StatCard
          :label="t('docs.kpi.dirty')"
          :loading="busy"
          :value="formatNumber(s?.dirtyChunks)"
          :sub="t('docs.kpi.dirtySub')"
          :tone="s && s.dirtyChunks > 0 ? 'warn' : 'ok'"
        />
      </div>

      <div v-if="data" class="grid cols-2 gap-top">
        <div class="card">
          <div class="card-head">
            <h2>{{ t('docs.chart.length') }}</h2>
            <span class="sub">{{ t('docs.chart.lengthSub') }}</span>
          </div>
          <div class="card-body"><EChart :option="chunkLengthChart(data)" :empty="!data.summary.totalChunks" /></div>
        </div>
        <div class="card">
          <div class="card-head"><h2>{{ t('docs.chart.status') }}</h2></div>
          <div class="card-body"><EChart :option="docStatusChart(data)" :empty="!data.statuses.length" /></div>
        </div>
      </div>

      <section v-if="data" class="card gap-top">
        <div class="card-head"><h2>{{ t('docs.table.title') }}</h2></div>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>{{ t('docs.col.name') }}</th>
                <th>{{ t('docs.col.status') }}</th>
                <th class="right">{{ t('docs.col.size') }}</th>
                <th class="right">{{ t('docs.col.chunks') }}</th>
                <th class="right">{{ t('docs.col.hits') }}</th>
                <th>{{ t('docs.col.coverage') }}</th>
                <th class="right">{{ t('docs.col.dirty') }}</th>
                <th class="right">{{ t('docs.col.version') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in data.documents" :key="d.docId">
                <td>
                  <div class="doc-name">{{ d.name }}</div>
                  <div v-if="d.error" class="doc-err">{{ d.error }}</div>
                </td>
                <td><span class="badge" :class="statusTone(d.status)">{{ d.status }}</span></td>
                <td class="right num">{{ formatBytes(d.size) }}</td>
                <td class="right num">{{ formatNumber(d.chunkCount) }}</td>
                <td class="right num">{{ formatNumber(d.hitCount) }}</td>
                <td>
                  <div class="cov-cell">
                    <div class="cov-track">
                      <span class="cov-fill" :style="{ width: `${Math.round((d.coverageRate ?? 0) * 100)}%` }" />
                    </div>
                    <span class="num cov-text">{{ formatPercent(d.coverageRate, 0) }}</span>
                  </div>
                </td>
                <td class="right num" :class="{ warn: d.dirtyChunkCount > 0 }">{{ d.dirtyChunkCount }}</td>
                <td class="right num">v{{ d.indexVersion }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-if="data && data.dirtySamples.length" class="card gap-top">
        <div class="card-head">
          <h2>{{ t('docs.dirty.title') }}</h2>
          <span class="sub">{{ t('docs.dirty.sub') }}</span>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead>
              <tr>
                <th>{{ t('docs.col.name') }}</th>
                <th>Chunk ID</th>
                <th class="right">Page</th>
                <th>Preview</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in data.dirtySamples" :key="c.chunkId">
                <td>{{ c.docName }}</td>
                <td class="mono muted">{{ c.chunkId }}</td>
                <td class="right num">{{ c.page ?? '—' }}</td>
                <td class="dirty-preview">{{ c.preview }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.gap-top {
  margin-top: 14px;
}
.grid.cols-5 {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}
@media (max-width: 1200px) {
  .grid.cols-5 {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 760px) {
  .grid.cols-5 {
    grid-template-columns: minmax(0, 1fr);
  }
}
.config-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 1000px) {
  .config-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.cfg-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 12px;
  border-radius: 9px;
  background: rgba(9, 12, 17, 0.55);
  border: 1px solid rgba(255, 255, 255, 0.055);
}
.cfg-k {
  font-size: 11px;
  color: var(--text-3);
}
.cfg-v {
  font-size: 12px;
  color: #e2e8f0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.prompt-box {
  margin: 12px 0 0;
  padding: 12px 14px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(9, 12, 17, 0.72);
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
}
.doc-name {
  font-weight: 500;
  color: var(--text);
}
.doc-err {
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--err);
}
.cov-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 110px;
}
.cov-track {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
}
.cov-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #2dd4bf, #38bdf8);
}
.cov-text {
  width: 34px;
  font-size: 11.5px;
  color: var(--text-2);
  text-align: right;
}
.warn {
  color: var(--warn);
}
.dirty-preview {
  max-width: 480px;
  font-size: 12px;
  color: var(--text-2);
  overflow-wrap: anywhere;
}
</style>
