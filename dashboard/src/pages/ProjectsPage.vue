<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { api, type AutoUploadReport, type Project, type SyncReport, type SyncStatus } from '../api';
import BrandMark from '../components/BrandMark.vue';
import LangSwitch from '../components/LangSwitch.vue';
import { formatCompact, formatNumber, formatPercent, formatRelative } from '../lib/format';
import { t } from '../lib/i18n';
import { useAsync } from '../lib/useAsync';
import { LAST_PROJECT_KEY } from '../router';

type CardTheme = 'synced' | 'active' | 'idle';

const router = useRouter();
const { data: projects, loading, error, run } = useAsync<Project[]>(() => api.projects.list());
const syncStatus = ref<SyncStatus | null>(null);

async function loadSyncStatus(): Promise<void> {
  syncStatus.value = await api.sync.status().catch(() => null);
}

onMounted(() => {
  void run();
  void loadSyncStatus();
});

// ---- 勾选对比 ---------------------------------------------------------------
const selectedIds = ref<string[]>([]);
function toggleSelect(id: string): void {
  const set = new Set(selectedIds.value);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  selectedIds.value = [...set];
}
function openCompare(): void {
  const ids = selectedIds.value.length ? selectedIds.value : undefined;
  void router.push({ path: '/compare', query: ids ? { ids: ids.join(',') } : undefined });
}

// ---- 新建知识库弹窗 ---------------------------------------------------------
const creating = ref(false);
const form = ref({ name: '', kbId: '', description: '' });
const formError = ref<string | null>(null);
const saving = ref(false);
const nameInput = ref<HTMLInputElement | null>(null);

async function openCreate(): Promise<void> {
  form.value = { name: '', kbId: '', description: '' };
  formError.value = null;
  creating.value = true;
  await nextTick();
  nameInput.value?.focus();
}

async function create(): Promise<void> {
  if (!form.value.name.trim()) {
    formError.value = t('projects.modal.nameRequired');
    return;
  }
  saving.value = true;
  formError.value = null;
  try {
    const project = await api.projects.create({
      name: form.value.name.trim(),
      kbId: form.value.kbId.trim() || null,
      description: form.value.description.trim() || undefined,
    });
    void router.push(`/kb/${project.id}/upload`);
  } catch (e) {
    formError.value = e instanceof Error ? e.message : String(e);
  } finally {
    saving.value = false;
  }
}

// ---- 同步本地目录弹窗 -------------------------------------------------------
const syncOpen = ref(false);
const syncDir = ref('');
const syncing = ref(false);
const syncError = ref<string | null>(null);
const syncReport = ref<SyncReport | null>(null);
const autoUploading = ref(false);
const autoReport = ref<AutoUploadReport | null>(null);
const autoFileInput = ref<HTMLInputElement | null>(null);

async function openSync(): Promise<void> {
  syncError.value = null;
  syncReport.value = null;
  autoReport.value = null;
  await loadSyncStatus();
  syncDir.value = syncStatus.value?.dataDir || syncStatus.value?.suggestedDataDir || '';
  syncOpen.value = true;
}

async function runSync(): Promise<void> {
  syncing.value = true;
  syncError.value = null;
  syncReport.value = null;
  try {
    const rep = await api.sync.run(syncDir.value.trim() || undefined);
    syncReport.value = rep;
    await Promise.all([run(), loadSyncStatus()]);
  } catch (e) {
    syncError.value = e instanceof Error ? e.message : String(e);
  } finally {
    syncing.value = false;
  }
}

async function onAutoPick(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []).filter((f) => /\.(json|jsonl|ndjson)$/i.test(f.name));
  input.value = '';
  if (!files.length) return;
  autoUploading.value = true;
  syncError.value = null;
  autoReport.value = null;
  try {
    autoReport.value = await api.uploads.sendAuto(files);
    await run();
  } catch (e) {
    syncError.value = e instanceof Error ? e.message : String(e);
  } finally {
    autoUploading.value = false;
  }
}

// ---- 汇总与卡片计算 ---------------------------------------------------------
const summary = computed(() => {
  const list = projects.value ?? [];
  let traces = 0;
  let docs = 0;
  let chunks = 0;
  let tokens = 0;
  let hasTokens = false;
  for (const p of list) {
    traces += p.stats.rootTraceCount;
    docs += p.stats.documentCount;
    chunks += p.stats.chunkCount;
    if (p.stats.totalTokens !== null) {
      tokens += p.stats.totalTokens;
      hasTokens = true;
    }
  }
  return { count: list.length, docs, chunks, traces, tokens: hasTokens ? tokens : null };
});

function cardTheme(p: Project): CardTheme {
  if (p.config || p.stats.documentCount > 0) return 'synced';
  if (p.stats.traceCount > 0) return 'active';
  return 'idle';
}

function configBadges(p: Project): string[] {
  const c = p.config;
  if (!c) return [];
  const out: string[] = [];
  if (c.llmModelKey) out.push(c.llmModelKey);
  if (c.chunking?.strategy && c.chunking.size) out.push(`${c.chunking.strategy} ${c.chunking.size}`);
  if (c.retrieval?.topK != null) out.push(`topK ${c.retrieval.topK}`);
  if (c.vectorStore?.driver) out.push(c.vectorStore.driver);
  return out.slice(0, 4);
}

function healthInfo(p: Project) {
  const total = p.stats.rootTraceCount || p.stats.traceCount;
  if (!total) return null;
  const err = Math.min(total, p.stats.errorTraceCount);
  const inc = Math.min(total - err, p.stats.incompleteTraceCount);
  const ok = Math.max(0, total - err - inc);
  return {
    rate: formatPercent(ok / total, ok === total ? 0 : 1),
    okPct: `${(ok / total) * 100}%`,
    incPct: `${(inc / total) * 100}%`,
    errPct: `${(err / total) * 100}%`,
    incomplete: inc,
    hasError: err > 0,
  };
}

function onCardPointerMove(event: PointerEvent): void {
  const el = event.currentTarget as HTMLElement | null;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${event.clientX - rect.left}px`);
  el.style.setProperty('--my', `${event.clientY - rect.top}px`);
}

async function remove(project: Project): Promise<void> {
  const n = project.stats.traceCount;
  if (!window.confirm(t('projects.confirmDelete', { name: project.name, count: n }))) {
    return;
  }
  try {
    await api.projects.remove(project.id);
    if (localStorage.getItem(LAST_PROJECT_KEY) === project.id) {
      localStorage.removeItem(LAST_PROJECT_KEY);
    }
    selectedIds.value = selectedIds.value.filter((id) => id !== project.id);
    await run();
  } catch (e) {
    window.alert(e instanceof Error ? e.message : String(e));
  }
}

const fmtScore = (v: number | null) => (v === null ? '—' : v.toFixed(3));
</script>

<template>
  <div class="projects-page">
    <div class="ambient" aria-hidden="true">
      <div class="ambient-grid" />
      <div class="ambient-orb orb-teal" />
      <div class="ambient-orb orb-violet" />
    </div>

    <header class="topbar">
      <div class="topbar-inner">
        <BrandMark class="brand-glow" />
        <div class="row" style="gap: 10px">
          <button type="button" class="btn-ghost-glass" @click="openSync">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16M16 16h5v5" />
            </svg>
            <span>{{ t('projects.sync') }}</span>
          </button>
          <button v-if="(projects?.length ?? 0) >= 1" type="button" class="btn-ghost-glass" @click="openCompare">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M12 2v20" />
            </svg>
            <span>{{ selectedIds.length >= 2 ? t('projects.compareSelected', { count: selectedIds.length }) : t('projects.compare') }}</span>
          </button>
          <LangSwitch />
        </div>
      </div>
    </header>

    <main class="shell-page">
      <section class="hero">
        <div class="hero-copy">
          <div class="eyebrow">
            <span class="eyebrow-dot" aria-hidden="true" />
            <span>{{ t('projects.eyebrow') }}</span>
          </div>
          <h1 class="hero-title">{{ t('projects.title') }}</h1>
          <p class="hero-desc">{{ t('projects.desc') }}</p>
        </div>

        <div class="hero-actions">
          <button type="button" class="btn-cta" @click="openCreate">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span>{{ t('projects.new') }}</span>
          </button>
        </div>
      </section>

      <section v-if="projects && projects.length" class="telemetry-strip" :aria-label="t('projects.eyebrow')">
        <div class="tele-item">
          <span class="tele-k">{{ t('projects.summary.projects') }}</span>
          <span class="tele-v num">{{ formatNumber(summary.count) }}</span>
        </div>
        <div class="tele-sep" aria-hidden="true" />
        <div class="tele-item">
          <span class="tele-k">{{ t('projects.summary.docs') }}</span>
          <span class="tele-v num">{{ formatNumber(summary.docs) }}</span>
        </div>
        <div class="tele-sep" aria-hidden="true" />
        <div class="tele-item">
          <span class="tele-k">{{ t('projects.summary.chunks') }}</span>
          <span class="tele-v num">{{ formatCompact(summary.chunks) }}</span>
        </div>
        <div class="tele-sep" aria-hidden="true" />
        <div class="tele-item">
          <span class="tele-k">Traces</span>
          <span class="tele-v num">{{ formatNumber(summary.traces) }}</span>
        </div>
        <div class="tele-sep" aria-hidden="true" />
        <div class="tele-item">
          <span class="tele-k">Tokens</span>
          <span class="tele-v num">{{ summary.tokens === null ? '—' : formatCompact(summary.tokens) }}</span>
        </div>
      </section>

      <div v-if="error" class="alert hero-alert">{{ error }}</div>

      <section v-if="loading && !projects" class="projects-grid">
        <div v-for="i in 3" :key="i" class="skeleton-card" />
      </section>

      <section v-else-if="projects && !projects.length" class="empty-stage">
        <div class="empty-ring" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <ellipse cx="12" cy="6" rx="7" ry="3" />
            <path d="M5 6v6c0 1.66 3.13 3 7 3s7-1.34 7-3V6" />
            <path d="M5 12v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6" />
          </svg>
        </div>
        <h2 class="empty-title">{{ t('projects.emptyTitle') }}</h2>
        <p class="empty-desc">{{ t('projects.emptyDesc') }}</p>
        <div class="row" style="gap: 10px">
          <button type="button" class="btn-cta" @click="openSync">{{ t('projects.sync') }}</button>
          <button type="button" class="btn-ghost-glass lg" @click="openCreate">{{ t('projects.new') }}</button>
        </div>
      </section>

      <section v-else-if="projects" class="projects-grid">
        <article
          v-for="(p, idx) in projects"
          :key="p.id"
          class="project-card"
          :class="[`theme-${cardTheme(p)}`, { 'has-error': p.stats.errorTraceCount > 0, selected: selectedIds.includes(p.id) }]"
          :style="{ '--stagger': `${Math.min(idx, 8) * 50}ms` }"
          @pointermove="onCardPointerMove"
        >
          <div class="card-spotlight" aria-hidden="true" />
          <div class="card-border-glow" aria-hidden="true" />
          <div class="card-top-beam" aria-hidden="true" />

          <RouterLink :to="`/kb/${p.id}/${p.stats.traceCount || p.stats.documentCount ? 'overview' : 'upload'}`" class="card-main">
            <div class="card-header">
              <div class="project-avatar" aria-hidden="true">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                  <ellipse cx="12" cy="6" rx="7" ry="3" />
                  <path d="M5 6v6c0 1.66 3.13 3 7 3s7-1.34 7-3V6" />
                  <path d="M5 12v6c0 1.66 3.13 3 7 3s7-1.34 7-3v-6" />
                </svg>
                <span
                  class="status-dot"
                  :class="p.stats.traceCount === 0 && p.stats.documentCount === 0 ? 'idle' : p.stats.errorTraceCount > 0 ? 'err' : 'ok'"
                />
              </div>

              <div class="title-block">
                <div class="title-row">
                  <h2 class="project-name ellipsis">{{ p.name }}</h2>
                  <svg class="open-arrow" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M7 17L17 7M9 7h8v8" />
                  </svg>
                </div>
                <p v-if="p.kbId" class="kb-id-line mono ellipsis" :title="p.kbId">{{ p.kbId }}</p>
                <p class="project-desc" :class="{ muted: !p.description }">
                  {{ p.description || t('projects.noDesc') }}
                </p>
              </div>

              <label
                v-if="projects.length >= 2"
                class="compare-check"
                :title="t('projects.selectForCompare')"
                @click.stop
              >
                <input
                  type="checkbox"
                  :checked="selectedIds.includes(p.id)"
                  :aria-label="t('projects.selectForCompare')"
                  @change="toggleSelect(p.id)"
                />
              </label>
            </div>

            <div v-if="configBadges(p).length" class="config-pills">
              <span v-for="b in configBadges(p)" :key="b" class="cfg-pill mono">{{ b }}</span>
            </div>

            <div class="metrics-grid">
              <div class="metric-tile">
                <span class="metric-k">Traces</span>
                <span class="metric-v num">{{ formatNumber(p.stats.rootTraceCount) }}</span>
              </div>
              <div class="metric-tile">
                <span class="metric-k">{{ t('projects.top1Score') }}</span>
                <span class="metric-v num accent">{{ fmtScore(p.stats.avgTop1Score) }}</span>
              </div>
              <div class="metric-tile">
                <span class="metric-k">{{ t('projects.docsChunks') }}</span>
                <span class="metric-v num">{{ p.stats.documentCount }} <span class="slash">/</span> {{ formatCompact(p.stats.chunkCount) }}</span>
              </div>
              <div class="metric-tile" :class="{ 'is-err': p.stats.errorTraceCount > 0 }">
                <span class="metric-k">{{ t('projects.failed') }}</span>
                <span class="metric-v num">{{ formatNumber(p.stats.errorTraceCount) }}</span>
              </div>
            </div>

            <div class="health-wrap">
              <template v-if="healthInfo(p)">
                <div class="health-meta">
                  <span class="health-k">{{ t('projects.health.label') }}</span>
                  <span class="health-v num" :class="{ err: healthInfo(p)!.hasError }">
                    {{ healthInfo(p)!.rate }}
                    <span v-if="p.stats.zeroHitCount" class="zero-tag">
                      · {{ t('projects.zeroHit', { count: p.stats.zeroHitCount }) }}
                    </span>
                  </span>
                </div>
                <div class="health-track" aria-hidden="true">
                  <span class="seg seg-ok" :style="{ width: healthInfo(p)!.okPct }" />
                  <span v-if="healthInfo(p)!.incomplete" class="seg seg-inc" :style="{ width: healthInfo(p)!.incPct }" />
                  <span v-if="healthInfo(p)!.hasError" class="seg seg-err" :style="{ width: healthInfo(p)!.errPct }" />
                </div>
              </template>
              <template v-else>
                <div class="health-meta">
                  <span class="health-k">{{ t('projects.health.label') }}</span>
                  <span class="health-ready">{{ t('projects.health.ready') }}</span>
                </div>
                <div class="health-track idle" aria-hidden="true" />
              </template>
            </div>
          </RouterLink>

          <footer class="card-foot">
            <span class="upload-time ellipsis">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
              <span v-if="p.lastSyncedAt">{{ t('projects.lastSync', { time: formatRelative(p.lastSyncedAt) }) }}</span>
              <span v-else-if="p.stats.lastUploadAt">{{ t('projects.lastUpload', { time: formatRelative(p.stats.lastUploadAt) }) }}</span>
              <span v-else>{{ t('projects.noUpload') }}</span>
            </span>

            <div class="card-actions">
              <RouterLink class="action-btn" :to="`/kb/${p.id}/documents`">{{ t('nav.documents') }}</RouterLink>
              <RouterLink class="action-btn" :to="`/kb/${p.id}/upload`">{{ t('common.upload') }}</RouterLink>
              <RouterLink class="action-btn" :to="`/kb/${p.id}/settings`">{{ t('common.settings') }}</RouterLink>
              <button type="button" class="action-btn danger" :aria-label="t('common.delete')" :title="t('common.delete')" @click="remove(p)">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
                </svg>
              </button>
            </div>
          </footer>
        </article>

        <button type="button" class="create-card" :style="{ '--stagger': `${Math.min(projects.length, 8) * 50}ms` }" @click="openCreate">
          <span class="create-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <span class="create-title">{{ t('projects.createCard.title') }}</span>
          <span class="create-desc">{{ t('projects.createCard.desc') }}</span>
        </button>
      </section>
    </main>

    <!-- 新建知识库弹窗 -->
    <div v-if="creating" class="modal-backdrop glass-backdrop" @click.self="creating = false" @keydown.esc="creating = false">
      <form class="modal glass-modal" role="dialog" aria-modal="true" aria-labelledby="create-title" @submit.prevent="create">
        <div class="modal-beam" aria-hidden="true" />
        <div class="modal-head-row">
          <div>
            <h2 id="create-title">{{ t('projects.modal.title') }}</h2>
            <p class="modal-sub">{{ t('projects.modal.subtitle') }}</p>
          </div>
          <button type="button" class="modal-close" :aria-label="t('projects.modal.close')" @click="creating = false">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div class="modal-body">
          <div class="field">
            <label for="project-name">{{ t('projects.modal.name') }}</label>
            <input id="project-name" ref="nameInput" v-model="form.name" class="input" maxlength="80" :placeholder="t('projects.modal.namePlaceholder')" />
          </div>
          <div class="field">
            <label for="project-kbid">{{ t('projects.modal.kbId') }}</label>
            <input id="project-kbid" v-model="form.kbId" class="input mono" maxlength="120" :placeholder="t('projects.modal.kbIdPlaceholder')" />
            <span class="hint">{{ t('projects.modal.kbIdHint') }}</span>
          </div>
          <div class="field">
            <label for="project-desc">{{ t('projects.modal.desc') }}</label>
            <textarea id="project-desc" v-model="form.description" class="input" rows="2" maxlength="500" :placeholder="t('projects.modal.descPlaceholder')" />
          </div>
          <div v-if="formError" class="alert">{{ formError }}</div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" @click="creating = false">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn-cta sm" :disabled="saving">{{ saving ? t('projects.modal.creating') : t('projects.modal.submit') }}</button>
        </div>
      </form>
    </div>

    <!-- 同步本地目录弹窗 -->
    <div v-if="syncOpen" class="modal-backdrop glass-backdrop" @click.self="syncOpen = false" @keydown.esc="syncOpen = false">
      <div class="modal glass-modal wide-modal" role="dialog" aria-modal="true" aria-labelledby="sync-title">
        <div class="modal-beam" aria-hidden="true" />
        <div class="modal-head-row">
          <div>
            <h2 id="sync-title">{{ t('sync.title') }}</h2>
            <p class="modal-sub">{{ t('sync.subtitle') }}</p>
          </div>
          <button type="button" class="modal-close" :aria-label="t('projects.modal.close')" @click="syncOpen = false">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div class="modal-body">
          <div class="field">
            <label for="sync-dir">{{ t('sync.dirLabel') }}</label>
            <div class="row" style="gap: 8px">
              <input id="sync-dir" v-model="syncDir" class="input mono grow" :placeholder="t('sync.dirPlaceholder')" />
              <button type="button" class="btn-cta sm" :disabled="syncing" @click="runSync">
                {{ syncing ? t('sync.running') : t('sync.run') }}
              </button>
            </div>
            <button
              v-if="syncStatus?.suggestedDataDir && syncDir !== syncStatus.suggestedDataDir"
              type="button"
              class="suggest-link"
              @click="syncDir = syncStatus.suggestedDataDir"
            >
              {{ t('sync.useSuggested', { path: syncStatus.suggestedDataDir }) }}
            </button>
            <span v-if="syncStatus?.allowedLocalRoots.length" class="hint mono">
              {{ t('sync.allowedHint', { roots: syncStatus.allowedLocalRoots.join(', ') }) }}
            </span>
          </div>

          <div v-if="syncError" class="alert">{{ syncError }}</div>
          <div v-if="syncReport" class="alert info">
            {{
              t('sync.done', {
                kbs: syncReport.kbsSynced,
                docs: syncReport.documentsSynced,
                chunks: syncReport.chunksSynced,
                created: syncReport.tracesCreated,
                updated: syncReport.tracesUpdated,
                unchanged: syncReport.tracesUnchanged,
                ms: syncReport.durationMs,
              })
            }}
          </div>
          <div v-if="syncReport?.errors.length" class="alert warn">
            <div>{{ t('sync.errorsTitle', { count: syncReport.errors.length }) }}</div>
            <ul class="err-list"><li v-for="(e, i) in syncReport.errors.slice(0, 5)" :key="i" class="mono">{{ e }}</li></ul>
          </div>

          <div class="auto-divider" />

          <div class="field">
            <label>{{ t('sync.autoUploadTitle') }}</label>
            <div class="row">
              <button type="button" class="btn" :disabled="autoUploading" @click="autoFileInput?.click()">
                {{ autoUploading ? t('sync.running') : t('sync.autoUploadBtn') }}
              </button>
              <input ref="autoFileInput" type="file" multiple accept=".json,.jsonl,.ndjson,application/json" hidden @change="onAutoPick" />
            </div>
          </div>
          <div v-if="autoReport" class="alert info">
            {{
              t('sync.autoUploadDone', {
                created: autoReport.created,
                updated: autoReport.updated,
                unchanged: autoReport.unchanged,
                kbs: autoReport.routedKbs.length,
              })
            }}
          </div>
        </div>
        <div class="modal-foot">
          <button type="button" class="btn" @click="syncOpen = false">{{ t('projects.modal.close') }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.projects-page {
  position: relative;
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  background: #090b0f;
}

.ambient {
  position: fixed;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 0;
}

.ambient-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(148, 163, 184, 0.055) 1px, transparent 1px),
    linear-gradient(90deg, rgba(148, 163, 184, 0.055) 1px, transparent 1px);
  background-size: 40px 40px;
  -webkit-mask-image: radial-gradient(ellipse 80% 60% at 50% 0%, #000 10%, transparent 78%);
  mask-image: radial-gradient(ellipse 80% 60% at 50% 0%, #000 10%, transparent 78%);
}

.ambient-orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(110px);
  opacity: 0.42;
}
.orb-teal { top: -180px; left: -80px; width: 560px; height: 440px; background: radial-gradient(circle, rgba(45, 212, 191, 0.32), transparent 68%); }
.orb-violet { top: -160px; right: -100px; width: 540px; height: 420px; background: radial-gradient(circle, rgba(99, 102, 241, 0.24), transparent 68%); }

.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  background: rgba(9, 11, 15, 0.72);
  backdrop-filter: blur(14px);
}
.topbar-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  max-width: 1280px;
  height: 58px;
  margin: 0 auto;
  padding: 0 28px;
}
.brand-glow :deep(svg) { filter: drop-shadow(0 0 10px rgba(45, 212, 191, 0.35)); }

.btn-ghost-glass {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.03);
  color: #cbd5e1;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}
.btn-ghost-glass.lg { height: 38px; padding: 0 16px; border-radius: 10px; font-size: 13px; }
.btn-ghost-glass:hover {
  border-color: rgba(45, 212, 191, 0.38);
  background: rgba(45, 212, 191, 0.08);
  color: #f8fafc;
}

.shell-page {
  position: relative;
  z-index: 1;
  max-width: 1280px;
  margin: 0 auto;
  padding: 28px 28px 56px;
}

.hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  flex-wrap: wrap;
}
.hero-copy { max-width: 680px; }

.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(45, 212, 191, 0.22);
  background: rgba(45, 212, 191, 0.07);
  color: #5eead4;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #2dd4bf;
  box-shadow: 0 0 8px #2dd4bf;
  animation: beacon 2.4s ease-in-out infinite;
}
@keyframes beacon {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.85); }
}

.hero-title {
  margin-top: 12px;
  font-size: 32px;
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: -0.03em;
  background: linear-gradient(180deg, #f8fafc 20%, #94a3b8 115%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.hero-desc { margin: 8px 0 0; color: #8b95a7; font-size: 14px; line-height: 1.55; }

.btn-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 38px;
  padding: 0 18px;
  border: 1px solid rgba(94, 234, 212, 0.45);
  border-radius: 10px;
  background: linear-gradient(135deg, #2dd4bf 0%, #14b8a6 55%, #0ea5e9 130%);
  color: #041b18;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 6px 22px -6px rgba(45, 212, 191, 0.55);
  transition: transform 0.16s ease, box-shadow 0.2s ease, filter 0.16s ease;
}
.btn-cta.sm { height: 32px; padding: 0 14px; border-radius: 7px; }
.btn-cta:hover:not(:disabled) {
  transform: translateY(-1px);
  filter: brightness(1.06);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 0 10px 28px -6px rgba(45, 212, 191, 0.72);
}
.btn-cta:disabled { opacity: 0.55; cursor: not-allowed; }

.telemetry-strip {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 20px;
  padding: 3px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(19, 23, 30, 0.65);
  backdrop-filter: blur(10px);
}
.tele-item { display: flex; align-items: baseline; gap: 8px; padding: 6px 15px; }
.tele-k { font-size: 11.5px; color: #778296; }
.tele-v { font-size: 15px; font-weight: 600; color: #e2e8f0; }
.tele-sep { width: 1px; height: 16px; background: rgba(255, 255, 255, 0.08); }
.hero-alert { margin-top: 18px; }

.projects-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
  margin-top: 22px;
}
@media (max-width: 1120px) {
  .projects-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 700px) {
  .topbar-inner { padding: 0 16px; }
  .shell-page { padding: 24px 16px 48px; }
  .hero-title { font-size: 26px; }
  .projects-grid { grid-template-columns: minmax(0, 1fr); }
  .telemetry-strip { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); width: 100%; }
  .tele-sep { display: none; }
}

.project-card {
  --mx: 50%;
  --my: 0%;
  --c-start: #2dd4bf;
  --c-end: #38bdf8;
  --c-rgb: 45, 212, 191;

  position: relative;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  background: linear-gradient(165deg, rgba(255, 255, 255, 0.032) 0%, rgba(255, 255, 255, 0) 42%), rgba(17, 21, 28, 0.86);
  border: 1px solid rgba(255, 255, 255, 0.075);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.04) inset, 0 14px 36px -20px rgba(0, 0, 0, 0.85);
  overflow: hidden;
  transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.24s ease, box-shadow 0.24s ease;
  animation: cardIn 0.4s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--stagger, 0ms);
}
.project-card.theme-active { --c-start: #38bdf8; --c-end: #a78bfa; --c-rgb: 56, 189, 248; }
.project-card.theme-idle { --c-start: #64748b; --c-end: #2dd4bf; --c-rgb: 148, 163, 184; }
.project-card.has-error { --c-start: #fb7185; --c-end: #f59e0b; --c-rgb: 248, 113, 113; }
.project-card.selected { border-color: rgba(45, 212, 191, 0.6); box-shadow: 0 0 0 1px rgba(45, 212, 191, 0.25), 0 18px 40px -20px rgba(0, 0, 0, 0.9); }

@keyframes cardIn {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: translateY(0); }
}

.project-card:hover {
  transform: translateY(-4px);
  border-color: rgba(var(--c-rgb), 0.38);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.07) inset, 0 24px 48px -22px rgba(0, 0, 0, 0.95), 0 0 36px -14px rgba(var(--c-rgb), 0.32);
}

.card-top-beam {
  position: absolute;
  top: 0;
  left: 16px;
  right: 16px;
  height: 2px;
  border-radius: 0 0 4px 4px;
  background: linear-gradient(90deg, transparent, var(--c-start), var(--c-end), transparent);
  opacity: 0.65;
  transition: opacity 0.24s ease, left 0.24s ease, right 0.24s ease;
  pointer-events: none;
}
.project-card:hover .card-top-beam { opacity: 1; left: 0; right: 0; }

.card-spotlight {
  position: absolute;
  inset: 0;
  background: radial-gradient(360px circle at var(--mx) var(--my), rgba(var(--c-rgb), 0.13), transparent 55%);
  opacity: 0;
  transition: opacity 0.28s ease;
  pointer-events: none;
}
.project-card:hover .card-spotlight { opacity: 1; }

.card-border-glow {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  padding: 1px;
  background: radial-gradient(240px circle at var(--mx) var(--my), rgba(var(--c-rgb), 0.55), transparent 60%);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  opacity: 0;
  transition: opacity 0.28s ease;
  pointer-events: none;
}
.project-card:hover .card-border-glow { opacity: 1; }

.card-main {
  position: relative;
  z-index: 1;
  display: flex;
  flex: 1;
  flex-direction: column;
  padding: 18px 18px 14px;
  color: inherit;
}
.card-main:hover { text-decoration: none; }

.card-header { display: flex; align-items: flex-start; gap: 12px; }
.project-avatar {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 42px;
  height: 42px;
  border-radius: 12px;
  color: var(--c-start);
  background: linear-gradient(145deg, rgba(var(--c-rgb), 0.18), rgba(var(--c-rgb), 0.04));
  border: 1px solid rgba(var(--c-rgb), 0.28);
  transition: transform 0.22s ease;
}
.project-card:hover .project-avatar { transform: scale(1.04); }

.status-dot { position: absolute; right: -2px; bottom: -2px; width: 10px; height: 10px; border-radius: 50%; border: 2px solid #11151c; }
.status-dot.ok { background: #4ade80; box-shadow: 0 0 8px rgba(74, 222, 128, 0.7); }
.status-dot.err { background: #f87171; box-shadow: 0 0 8px rgba(248, 113, 113, 0.85); }
.status-dot.idle { background: #475569; }

.title-block { flex: 1; min-width: 0; }
.title-row { display: flex; align-items: center; gap: 6px; }
.project-name { font-size: 17px; font-weight: 650; letter-spacing: -0.02em; color: #f1f5f9; }
.open-arrow { flex: none; color: #64748b; transition: transform 0.2s ease, color 0.2s ease; }
.project-card:hover .open-arrow { color: var(--c-start); transform: translate(2px, -2px); }
.kb-id-line { margin: 2px 0 0; font-size: 10.5px; color: #5b6577; }
.project-desc { margin: 4px 0 0; font-size: 12px; line-height: 1.4; color: #94a3b8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-desc.muted { color: #5b6577; }

.compare-check { display: inline-flex; padding: 2px; cursor: pointer; }

.config-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 12px;
}
.cfg-pill {
  padding: 2px 7px;
  border-radius: 6px;
  border: 1px solid rgba(45, 212, 191, 0.2);
  background: rgba(45, 212, 191, 0.06);
  color: #99f6e4;
  font-size: 10.5px;
}

.metrics-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-top: 14px;
}
.metric-tile {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 9px 12px;
  border-radius: 10px;
  background: rgba(9, 12, 17, 0.56);
  border: 1px solid rgba(255, 255, 255, 0.05);
}
.metric-tile.is-err { background: rgba(248, 113, 113, 0.08); border-color: rgba(248, 113, 113, 0.26); }
.metric-k { font-size: 11px; color: #6e798c; }
.metric-v { font-size: 18px; font-weight: 650; letter-spacing: -0.02em; color: #f1f5f9; }
.metric-v.accent { color: #5eead4; }
.metric-v .slash { color: #475569; font-weight: 400; font-size: 14px; }
.metric-tile.is-err .metric-k, .metric-tile.is-err .metric-v { color: #fca5a5; }

.health-wrap { margin-top: auto; padding-top: 14px; }
.health-meta { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-size: 11.5px; }
.health-k { color: #6e798c; }
.health-v { color: #cbd5e1; font-weight: 550; }
.health-v.err { color: #fca5a5; }
.zero-tag { color: #fcd34d; font-weight: 400; }
.health-ready { color: #5b6577; }
.health-track { display: flex; gap: 2px; height: 5px; border-radius: 999px; background: rgba(255, 255, 255, 0.06); overflow: hidden; }
.health-track.idle { background: repeating-linear-gradient(90deg, rgba(148, 163, 184, 0.12) 0 6px, transparent 6px 12px); }
.seg { height: 100%; border-radius: 999px; }
.seg-ok { background: linear-gradient(90deg, var(--c-start), var(--c-end)); box-shadow: 0 0 10px rgba(var(--c-rgb), 0.45); }
.seg-inc { background: #fbbf24; }
.seg-err { background: #f87171; }

.card-foot {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 9px 10px 9px 18px;
  border-top: 1px solid rgba(255, 255, 255, 0.055);
  background: rgba(9, 12, 17, 0.42);
}
.upload-time { display: inline-flex; align-items: center; gap: 5px; min-width: 0; font-size: 11px; color: #6e798c; }
.upload-time svg { flex: none; opacity: 0.75; }
.card-actions { display: flex; align-items: center; gap: 2px; flex: none; }
.action-btn {
  display: inline-flex;
  align-items: center;
  height: 25px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.action-btn:hover { background: rgba(255, 255, 255, 0.06); color: #f1f5f9; text-decoration: none; }
.action-btn.danger { padding: 0 6px; color: #6e798c; }
.action-btn.danger:hover { background: rgba(248, 113, 113, 0.12); color: #fca5a5; }

.create-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 276px;
  padding: 28px 24px;
  border-radius: 16px;
  border: 1px dashed rgba(148, 163, 184, 0.22);
  background: rgba(15, 19, 25, 0.36);
  color: #94a3b8;
  font: inherit;
  text-align: center;
  cursor: pointer;
  transition: transform 0.24s ease, border-color 0.22s ease, background-color 0.22s ease;
  animation: cardIn 0.4s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--stagger, 0ms);
}
.create-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  background: rgba(255, 255, 255, 0.03);
  transition: all 0.22s ease;
}
.create-title { margin-top: 4px; font-size: 15px; font-weight: 600; color: #cbd5e1; }
.create-desc { max-width: 260px; font-size: 12.5px; line-height: 1.45; color: #64748b; text-wrap: balance; }
.create-card:hover { transform: translateY(-3px); border-color: rgba(45, 212, 191, 0.45); background: rgba(45, 212, 191, 0.045); }
.create-card:hover .create-icon { transform: scale(1.06); border-color: rgba(45, 212, 191, 0.5); background: rgba(45, 212, 191, 0.14); color: #5eead4; box-shadow: 0 0 24px -6px rgba(45, 212, 191, 0.65); }
.create-card:hover .create-title { color: #f8fafc; }

.skeleton-card {
  height: 292px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.06);
  background: linear-gradient(110deg, rgba(19, 23, 30, 0.85) 30%, rgba(34, 41, 54, 0.85) 50%, rgba(19, 23, 30, 0.85) 70%);
  background-size: 220% 100%;
  animation: shimmer 1.4s linear infinite;
}

.empty-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-top: 32px;
  padding: 64px 24px;
  border-radius: 20px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: radial-gradient(420px circle at 50% 0%, rgba(45, 212, 191, 0.1), transparent 65%), rgba(15, 19, 25, 0.78);
  text-align: center;
}
.empty-ring {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 60px;
  border-radius: 18px;
  color: #5eead4;
  background: rgba(45, 212, 191, 0.1);
  border: 1px solid rgba(45, 212, 191, 0.28);
  box-shadow: 0 0 36px -8px rgba(45, 212, 191, 0.55);
}
.empty-title { margin-top: 18px; font-size: 18px; font-weight: 650; color: #f1f5f9; }
.empty-desc { max-width: 440px; margin: 8px 0 22px; font-size: 13.5px; line-height: 1.55; color: #8b95a7; }

.glass-backdrop { background: rgba(3, 5, 8, 0.72); backdrop-filter: blur(8px); }
.glass-modal {
  position: relative;
  overflow: hidden;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: linear-gradient(170deg, rgba(24, 29, 38, 0.96), rgba(14, 17, 23, 0.98));
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.08) inset, 0 28px 64px -16px rgba(0, 0, 0, 0.9), 0 0 48px -18px rgba(45, 212, 191, 0.25);
  animation: modalIn 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.wide-modal { max-width: 560px; }
@keyframes modalIn {
  from { opacity: 0; transform: translateY(10px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
.modal-beam { height: 2px; background: linear-gradient(90deg, transparent, #2dd4bf, #38bdf8, transparent); }
.modal-head-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px 20px 4px; }
.modal-head-row h2 { font-size: 16px; font-weight: 650; color: #f8fafc; }
.modal-sub { margin: 3px 0 0; font-size: 12.5px; color: #778296; }
.modal-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #778296;
  cursor: pointer;
}
.modal-close:hover { background: rgba(255, 255, 255, 0.06); color: #f1f5f9; }
.glass-modal .modal-body { padding: 14px 20px 18px; gap: 14px; }
.glass-modal .modal-foot { padding: 12px 20px 16px; border-top: 1px solid rgba(255, 255, 255, 0.06); background: rgba(9, 12, 17, 0.45); }
.glass-modal .modal-foot .btn { height: 32px; border-radius: 7px; }

.suggest-link {
  align-self: flex-start;
  margin-top: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: #5eead4;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.suggest-link:hover { text-decoration: underline; }
.auto-divider { height: 1px; background: rgba(255, 255, 255, 0.08); margin: 2px 0; }
.err-list { margin: 6px 0 0; padding-left: 16px; font-size: 11px; }

@media (prefers-reduced-motion: reduce) {
  .eyebrow-dot, .project-card, .create-card, .glass-modal { animation: none; }
  .project-card, .create-card, .btn-cta, .card-spotlight, .card-border-glow, .open-arrow { transition: none; }
}
</style>
