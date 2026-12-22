<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { api, type CompareItem, type Project } from '../api';
import BrandMark from '../components/BrandMark.vue';
import EChart from '../components/EChart.vue';
import LangSwitch from '../components/LangSwitch.vue';
import RangePicker from '../components/RangePicker.vue';
import { compareLatencyChart, compareQualityChart } from '../lib/analyticsCharts';
import { formatCompact, formatDuration, formatNumber, formatPercent } from '../lib/format';
import { t } from '../lib/i18n';
import { capabilitiesOf } from '../lib/project';
import { rangeFromQuery, resolveRange } from '../lib/range';

const route = useRoute();
const router = useRouter();

const allKbs = ref<Project[]>([]);
const selectedIds = ref<string[]>([]);
const items = ref<CompareItem[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);

function parseInitialIds(list: Project[]): string[] {
  const raw = typeof route.query.ids === 'string' ? route.query.ids : '';
  const fromQuery = raw
    .split(',')
    .map((s) => s.trim())
    .filter((id) => list.some((k) => k.id === id));
  if (fromQuery.length) return fromQuery;
  return list.slice(0, Math.min(3, list.length)).map((k) => k.id);
}

async function loadCompare(): Promise<void> {
  if (!selectedIds.value.length) {
    items.value = [];
    return;
  }
  loading.value = true;
  error.value = null;
  try {
    items.value = await api.compare(selectedIds.value, resolveRange(rangeFromQuery(route.query)));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

function toggleKb(id: string): void {
  const set = new Set(selectedIds.value);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  selectedIds.value = [...set];
  void router.replace({ query: { ...route.query, ids: selectedIds.value.join(',') || undefined } });
  void loadCompare();
}

onMounted(async () => {
  try {
    // 对比是 RAG 功能：只列出有 RAG 数据的应用。
    allKbs.value = (await api.projects.list()).filter((p) => capabilitiesOf(p).hasRag);
    selectedIds.value = parseInitialIds(allKbs.value);
    await loadCompare();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
});

watch(
  () => [route.query.range, route.query.from, route.query.to],
  () => void loadCompare(),
);

interface ConfigRow {
  label: string;
  values: string[];
  differs: boolean;
}

const configRows = computed<ConfigRow[]>(() => {
  const specs: { label: string; pick: (i: CompareItem) => string }[] = [
    { label: 'LLM Model', pick: (i) => i.config?.llmModelKey ?? '—' },
    { label: 'Embedding Model', pick: (i) => i.config?.embeddingModelKey ?? '—' },
    { label: 'Vector Driver', pick: (i) => i.config?.vectorStore?.driver ?? '—' },
    { label: 'Chunk Strategy', pick: (i) => i.config?.chunking?.strategy ?? '—' },
    { label: 'Chunk Size / Overlap', pick: (i) => (i.config?.chunking?.size != null ? `${i.config.chunking.size} / ${i.config.chunking.overlap ?? 0}` : '—') },
    { label: 'topK', pick: (i) => (i.config?.retrieval?.topK != null ? String(i.config.retrieval.topK) : '—') },
    { label: 'Score Threshold', pick: (i) => (i.config?.retrieval?.scoreThreshold != null ? String(i.config.retrieval.scoreThreshold) : '—') },
  ];
  return specs.map((s) => {
    const values = items.value.map(s.pick);
    return { label: s.label, values, differs: new Set(values).size > 1 };
  });
});

const fmtScore = (v: number | null) => (v === null ? '—' : v.toFixed(3));
</script>

<template>
  <div class="compare-page">
    <div class="ambient" aria-hidden="true">
      <div class="ambient-grid" />
      <div class="ambient-orb orb-teal" />
      <div class="ambient-orb orb-violet" />
    </div>

    <header class="topbar">
      <div class="topbar-inner">
        <div class="row" style="gap: 14px">
          <BrandMark class="brand-glow" />
          <span class="sep" aria-hidden="true" />
          <nav class="crumbs" aria-label="Breadcrumb">
            <RouterLink :to="{ name: 'projects' }" class="crumb-link">{{ t('nav.allApps') }}</RouterLink>
            <span class="crumb-sep" aria-hidden="true">/</span>
            <span class="crumb-current" aria-current="page">{{ t('compare.title') }}</span>
          </nav>
        </div>
        <LangSwitch />
      </div>
    </header>

    <main class="shell-page">
      <section class="hero">
        <div>
          <div class="eyebrow">
            <span class="eyebrow-dot" aria-hidden="true" />
            <span>{{ t('compare.eyebrow') }}</span>
          </div>
          <h1 class="hero-title">{{ t('compare.title') }}</h1>
          <p class="hero-desc">{{ t('compare.desc') }}</p>
        </div>
        <RangePicker />
      </section>

      <section class="selector card">
        <span class="sel-label">{{ t('compare.selectLabel') }}</span>
        <div class="pills">
          <button
            v-for="kb in allKbs"
            :key="kb.id"
            type="button"
            class="kb-pill"
            :class="{ active: selectedIds.includes(kb.id) }"
            @click="toggleKb(kb.id)"
          >
            <span class="dot" aria-hidden="true" />
            <span>{{ kb.name }}</span>
          </button>
        </div>
      </section>

      <div v-if="error" class="alert gap-top">{{ error }}</div>

      <div v-if="!loading && !items.length" class="card empty gap-top">
        <div class="title">{{ t('compare.needMore') }}</div>
      </div>

      <template v-else-if="items.length">
        <div class="grid cols-2 gap-top">
          <div class="card">
            <div class="card-head"><h2>{{ t('compare.chart.latency') }}</h2></div>
            <div class="card-body"><EChart :option="compareLatencyChart(items)" /></div>
          </div>
          <div class="card">
            <div class="card-head"><h2>{{ t('compare.chart.quality') }}</h2></div>
            <div class="card-body"><EChart :option="compareQualityChart(items)" /></div>
          </div>
        </div>

        <section class="card gap-top">
          <div class="card-head">
            <h2>{{ t('compare.configDiff') }}</h2>
            <span class="sub">{{ t('compare.configDiffSub') }}</span>
          </div>
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th>Parameter</th>
                  <th v-for="item in items" :key="item.id">
                    <RouterLink :to="{ name: 'overview', params: { projectId: item.id } }">{{ item.name }}</RouterLink>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in configRows" :key="row.label" :class="{ diff: row.differs }">
                  <td class="muted">{{ row.label }}</td>
                  <td v-for="(v, idx) in row.values" :key="idx" class="mono">{{ v }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section class="card gap-top">
          <div class="card-head"><h2>{{ t('compare.metricsTable') }}</h2></div>
          <div class="table-wrap">
            <table class="table">
              <thead>
                <tr>
                  <th>{{ t('nav.kb') }}</th>
                  <th class="right">Traces</th>
                  <th class="right">Chat / Ret</th>
                  <th class="right">{{ t('analytics.perf.avg') }}</th>
                  <th class="right">P95</th>
                  <th class="right">{{ t('rag.kpi.avgTop1') }}</th>
                  <th class="right">{{ t('rag.kpi.zeroHit') }}</th>
                  <th class="right">{{ t('projects.docsChunks') }}</th>
                  <th class="right">{{ t('docs.kpi.coverage') }}</th>
                  <th class="right">Tokens</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in items" :key="item.id">
                  <td><RouterLink :to="{ name: 'overview', params: { projectId: item.id } }">{{ item.name }}</RouterLink></td>
                  <td class="right num">{{ formatNumber(item.metrics.totalRequests) }}</td>
                  <td class="right num muted">{{ item.metrics.chatCount }} / {{ item.metrics.retrievalCount }}</td>
                  <td class="right num">{{ formatDuration(item.metrics.avgLatencyMs) }}</td>
                  <td class="right num">{{ formatDuration(item.metrics.p95LatencyMs) }}</td>
                  <td class="right num accent">{{ fmtScore(item.metrics.avgTop1Score) }}</td>
                  <td class="right num" :class="{ err: (item.metrics.zeroHitRate ?? 0) > 0 }">{{ formatPercent(item.metrics.zeroHitRate) }}</td>
                  <td class="right num">{{ item.documents.documentCount }} / {{ item.documents.chunkCount }}</td>
                  <td class="right num">{{ formatPercent(item.documents.coverageRate) }}</td>
                  <td class="right num">{{ formatCompact(item.metrics.totalTokens) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.compare-page {
  position: relative;
  height: 100%;
  overflow-y: auto;
  background: #090b0f;
}
.ambient {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 0;
}
.ambient-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(148, 163, 184, 0.05) 1px, transparent 1px),
    linear-gradient(90deg, rgba(148, 163, 184, 0.05) 1px, transparent 1px);
  background-size: 40px 40px;
  -webkit-mask-image: radial-gradient(ellipse 80% 55% at 50% 0%, #000 10%, transparent 78%);
  mask-image: radial-gradient(ellipse 80% 55% at 50% 0%, #000 10%, transparent 78%);
}
.ambient-orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(110px);
  opacity: 0.36;
}
.orb-teal { top: -180px; left: -80px; width: 520px; height: 420px; background: radial-gradient(circle, rgba(45, 212, 191, 0.3), transparent 70%); }
.orb-violet { top: -160px; right: -80px; width: 520px; height: 420px; background: radial-gradient(circle, rgba(99, 102, 241, 0.24), transparent 70%); }

.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  background: rgba(9, 11, 15, 0.75);
  backdrop-filter: blur(14px);
}
.topbar-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  max-width: 1320px;
  height: 58px;
  margin: 0 auto;
  padding: 0 28px;
}
.brand-glow :deep(svg) { filter: drop-shadow(0 0 8px rgba(45, 212, 191, 0.35)); }
.sep { width: 1px; height: 18px; background: rgba(255, 255, 255, 0.12); }
.crumbs { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12.5px; }
.crumb-link { color: var(--text-3); }
.crumb-link:hover { color: var(--text); text-decoration: none; }
.crumb-sep { color: var(--text-3); opacity: 0.6; user-select: none; }
.crumb-current { color: var(--text-2); font-weight: 500; }

.shell-page {
  position: relative;
  z-index: 1;
  max-width: 1320px;
  margin: 0 auto;
  padding: 28px 28px 56px;
}
.hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(45, 212, 191, 0.22);
  background: rgba(45, 212, 191, 0.07);
  color: #5eead4;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
}
.eyebrow-dot { width: 6px; height: 6px; border-radius: 50%; background: #2dd4bf; box-shadow: 0 0 8px #2dd4bf; }
.hero-title {
  margin-top: 12px;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: -0.025em;
  background: linear-gradient(180deg, #f8fafc 20%, #94a3b8 120%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.hero-desc { margin: 6px 0 0; color: var(--text-3); font-size: 13.5px; }

.selector {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin-top: 22px;
  padding: 12px 16px;
}
.sel-label { font-size: 12px; color: var(--text-3); font-weight: 500; }
.pills { display: flex; flex-wrap: wrap; gap: 8px; }
.kb-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-2);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.kb-pill .dot { width: 6px; height: 6px; border-radius: 50%; background: #475569; }
.kb-pill:hover { border-color: rgba(45, 212, 191, 0.35); color: var(--text); }
.kb-pill.active {
  border-color: rgba(45, 212, 191, 0.5);
  background: rgba(45, 212, 191, 0.14);
  color: #5eead4;
  font-weight: 600;
}
.kb-pill.active .dot { background: #2dd4bf; box-shadow: 0 0 8px #2dd4bf; }

.gap-top { margin-top: 14px; }
tr.diff td { background: rgba(251, 191, 36, 0.06); }
tr.diff td:first-child { color: #fcd34d; font-weight: 500; }
.accent { color: #5eead4; font-weight: 600; }
.err { color: #fca5a5; }
</style>
