<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { IS_MOCK, api, type SyncReport, type SyncStatus, type TimingMode, type UploadSummary } from '../api';
import UploadPanel from '../components/UploadPanel.vue';
import { formatDateTime } from '../lib/format';
import { t, type MessageKey } from '../lib/i18n';
import { queryValue } from '../lib/links';
import { capabilitiesOf, useProject } from '../lib/project';

type Mode = 'agent' | 'rag';

const route = useRoute();
const router = useRouter();
const { project, reload } = useProject();
const projectId = computed(() => project.value!.id);
const caps = computed(() => capabilitiesOf(project.value));

/** Agent 导入是默认入口；只有纯 RAG 应用默认落在 RAG 页签。页签保存在 ?mode= 里。 */
const mode = computed<Mode>(() => {
  const value = queryValue(route.query, 'mode');
  if (value === 'agent' || value === 'rag') {
    return value;
  }
  return caps.value.hasRag && !caps.value.hasAgent ? 'rag' : 'agent';
});
function setMode(next: Mode): void {
  void router.replace({ query: { ...route.query, mode: next } });
}
function onTabKey(event: KeyboardEvent): void {
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    event.preventDefault();
    const next: Mode = mode.value === 'agent' ? 'rag' : 'agent';
    setMode(next);
    document.getElementById(`upload-tab-${next}`)?.focus();
  }
}

const TIMING_OPTIONS: { value: TimingMode; labelKey: MessageKey; descKey: MessageKey }[] = [
  { value: 'auto', labelKey: 'upload.timing.auto', descKey: 'upload.timing.autoDesc' },
  { value: 'interval', labelKey: 'upload.timing.interval', descKey: 'upload.timing.intervalDesc' },
  { value: 'legacy-point', labelKey: 'upload.timing.legacy', descKey: 'upload.timing.legacyDesc' },
];
const timingMode = ref<TimingMode>('auto');

const history = ref<UploadSummary[]>([]);
async function loadHistory(): Promise<void> {
  history.value = await api.uploads.list(projectId.value).catch(() => []);
}

// ---- RAG：只读同步本地目录。只有进入 RAG 页签才读取同步状态 -------------------
const syncStatus = ref<SyncStatus | null>(null);
const syncLoaded = ref(false);
const syncDir = ref('');
const syncing = ref(false);
const syncError = ref<string | null>(null);
const syncReport = ref<SyncReport | null>(null);

async function loadSync(): Promise<void> {
  syncStatus.value = await api.sync.status().catch(() => null);
  syncLoaded.value = true;
  if (!syncDir.value) {
    syncDir.value = syncStatus.value?.dataDir || syncStatus.value?.suggestedDataDir || '';
  }
}

async function runSync(): Promise<void> {
  syncing.value = true;
  syncError.value = null;
  syncReport.value = null;
  try {
    syncReport.value = await api.sync.run(syncDir.value.trim() || undefined);
    await Promise.all([reload(), loadSync()]);
  } catch (e) {
    syncError.value = e instanceof Error ? e.message : String(e);
  } finally {
    syncing.value = false;
  }
}

async function onDone(): Promise<void> {
  await Promise.all([reload(), loadHistory()]);
}

onMounted(loadHistory);
watch(
  mode,
  (value) => {
    if (value === 'rag' && !syncLoaded.value) {
      void loadSync();
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div class="head-copy">
        <h1>{{ t('upload.title') }}</h1>
        <div class="desc">{{ t('upload.desc', { name: project!.name }) }}</div>
      </div>
    </div>

    <div class="tabs" role="tablist" :aria-label="t('upload.modeAria')" @keydown="onTabKey">
      <button
        id="upload-tab-agent"
        type="button"
        role="tab"
        class="tab"
        :class="{ active: mode === 'agent' }"
        :aria-selected="mode === 'agent'"
        :tabindex="mode === 'agent' ? 0 : -1"
        aria-controls="upload-panel"
        @click="setMode('agent')"
      >
        <span class="tab-title">{{ t('upload.mode.agent') }}</span>
        <span class="tab-sub">{{ t('upload.mode.agentSub') }}</span>
      </button>
      <button
        id="upload-tab-rag"
        type="button"
        role="tab"
        class="tab"
        :class="{ active: mode === 'rag' }"
        :aria-selected="mode === 'rag'"
        :tabindex="mode === 'rag' ? 0 : -1"
        aria-controls="upload-panel"
        @click="setMode('rag')"
      >
        <span class="tab-title">{{ t('upload.mode.rag') }}</span>
        <span class="tab-sub">{{ t('upload.mode.ragSub') }}</span>
      </button>
    </div>

    <div id="upload-panel" role="tabpanel" :aria-labelledby="`upload-tab-${mode}`">
      <!-- 隐私与数据边界：两种模式都先告知 -->
      <div class="alert warn privacy" role="note">
        <strong>{{ t('upload.privacy.title') }}</strong>
        <span>{{ t('upload.privacy.body') }}</span>
      </div>

      <!-- Agent Trace -->
      <template v-if="mode === 'agent'">
        <div class="grid layout">
          <div class="stack">
            <section class="card timing" role="radiogroup" aria-labelledby="timing-title">
              <div class="card-head">
                <h2 id="timing-title">{{ t('upload.timing.title') }}</h2>
                <span class="sub">{{ t('upload.timing.sub') }}</span>
              </div>
              <div class="card-body timing-options">
                <label v-for="o in TIMING_OPTIONS" :key="o.value" class="timing-option" :class="{ active: timingMode === o.value }">
                  <input v-model="timingMode" type="radio" name="timing-mode" :value="o.value" />
                  <span class="timing-copy">
                    <span class="timing-name">{{ t(o.labelKey) }} <code class="mono">{{ o.value }}</code></span>
                    <span class="timing-desc">{{ t(o.descKey) }}</span>
                  </span>
                </label>
              </div>
            </section>

            <div class="card">
              <div class="card-body">
                <UploadPanel :project-id="projectId" mode="agent" :timing-mode="timingMode" @done="onDone" />
              </div>
            </div>
          </div>

          <div class="card guide">
            <div class="card-head"><h2>{{ t('upload.agent.guideTitle') }}</h2></div>
            <div class="card-body">
              <div class="item">
                <div class="row"><span class="tag">Agent Trace</span><span class="muted">{{ t('upload.guide.agentSub') }}</span></div>
                <p>{{ t('upload.agent.shape') }} <code>runId</code> + <code>steps</code>{{ t('upload.agent.shapeTail') }}</p>
              </div>
              <div class="item">
                <div class="row"><span class="tag">{{ t('upload.agent.formatsTag') }}</span></div>
                <p>{{ t('upload.agent.formats') }}</p>
              </div>
              <div class="item">
                <div class="row"><span class="tag">{{ t('upload.agent.limitsTag') }}</span></div>
                <p>{{ t('upload.agent.limits') }}</p>
              </div>
              <ul class="notes muted">
                <li>{{ t('upload.agent.noteNoDeps') }}</li>
                <li>{{ t('upload.agent.noteIdempotent') }}</li>
                <li>{{ t('upload.guide.note2') }}</li>
                <li>{{ t('upload.agent.noteConflict') }}</li>
              </ul>
            </div>
          </div>
        </div>
      </template>

      <!-- RAG 知识库 -->
      <template v-else>
        <section class="card">
          <div class="card-head">
            <h2>{{ t('sync.title') }}</h2>
            <span class="sub">{{ t('sync.subtitle') }}</span>
          </div>
          <div class="card-body">
            <div v-if="IS_MOCK" class="alert warn gap-bottom">{{ t('demo.syncUnavailable') }}</div>
            <div class="row wrap" style="gap: 8px">
              <input v-model="syncDir" class="input mono grow sync-dir" :disabled="IS_MOCK" :aria-label="t('sync.dirLabel')" :placeholder="t('sync.dirPlaceholder')" />
              <button type="button" class="btn primary" :disabled="syncing || IS_MOCK" @click="runSync">
                {{ syncing ? t('sync.running') : t('sync.run') }}
              </button>
            </div>
            <div v-if="syncStatus?.allowedLocalRoots.length" class="muted mono hint-line">
              {{ t('sync.allowedHint', { roots: syncStatus.allowedLocalRoots.join(', ') }) }}
            </div>
            <div v-if="syncError" class="alert gap-sm" role="alert">{{ syncError }}</div>
            <div v-if="syncReport" class="alert info gap-sm">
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
          </div>
        </section>

        <div class="grid layout gap-top">
          <div class="card">
            <div class="card-body">
              <UploadPanel :project-id="projectId" mode="rag" @done="onDone" />
            </div>
          </div>

          <div class="card guide">
            <div class="card-head"><h2>{{ t('upload.guide.title') }}</h2></div>
            <div class="card-body">
              <div class="item">
                <div class="row"><span class="tag">RAG Trace</span><span class="muted">{{ t('upload.guide.ragSub') }}</span></div>
                <p>{{ t('upload.guide.rag.p1') }}<code>data/rag-traces/</code>{{ t('upload.guide.rag.p2') }}<code>&lt;traceId&gt;.json</code>{{ t('upload.guide.rag.p3') }}</p>
              </div>
              <div class="item">
                <div class="row"><span class="tag">KB Config</span></div>
                <p><code>data/knowledge-bases/&lt;kbId&gt;.json</code></p>
              </div>
              <div class="item">
                <div class="row"><span class="tag">Documents &amp; Chunks</span></div>
                <p><code>data/documents/&lt;docId&gt;/{meta.json, chunks.json}</code></p>
              </div>
              <ul class="notes muted">
                <li>{{ t('upload.guide.note1') }}</li>
                <li>{{ t('upload.guide.note3') }}</li>
              </ul>
            </div>
          </div>
        </div>
      </template>
    </div>

    <div class="section">
      <div class="section-title"><h2>{{ t('upload.history.title') }}</h2><span class="note">{{ t('upload.history.note') }}</span></div>
      <div class="card">
        <div v-if="!history.length" class="empty" style="padding: 28px">{{ t('upload.history.empty') }}</div>
        <div v-else class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>{{ t('upload.history.time') }}</th><th class="right">{{ t('upload.history.files') }}</th><th class="right">{{ t('upload.created') }}</th><th class="right">{{ t('upload.updated') }}</th><th class="right">{{ t('upload.skipped') }}</th><th class="right">{{ t('upload.failed') }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="u in history" :key="u.id">
                <td class="num nowrap">{{ formatDateTime(u.createdAt) }}</td>
                <td class="right num">{{ u.fileCount }}</td>
                <td class="right num">{{ u.created }}</td>
                <td class="right num">{{ u.updated }}</td>
                <td class="right num">{{ u.unchanged }}</td>
                <td class="right num" :style="u.failed ? { color: 'var(--err)' } : undefined">{{ u.failed }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.head-copy { min-width: 0; }
.head-copy .desc { overflow-wrap: anywhere; }
.tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}
.tab {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 11px 14px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: rgba(17, 21, 28, 0.7);
  color: var(--text-2);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}
.tab:hover { border-color: var(--border-strong); }
.tab:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.tab.active {
  border-color: rgba(45, 212, 191, 0.45);
  background: rgba(45, 212, 191, 0.08);
}
.tab-title { color: var(--text); font-size: 14px; font-weight: 600; }
.tab.active .tab-title { color: #5eead4; }
.tab-sub { font-size: 12px; color: var(--text-3); }

.privacy { display: flex; flex-wrap: wrap; gap: 2px 8px; margin-bottom: 14px; line-height: 1.55; }
.privacy strong { color: var(--warn); font-weight: 600; }

.stack { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.timing { min-width: 0; }
.timing-options { display: grid; gap: 8px; }
.timing-option {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  cursor: pointer;
}
.timing-option.active { border-color: rgba(45, 212, 191, 0.45); background: var(--accent-soft); }
.timing-option input { margin-top: 3px; flex: none; }
.timing-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.timing-name { color: var(--text); font-weight: 600; }
.timing-name code { margin-left: 4px; color: var(--text-3); font-size: 11px; font-weight: 400; }
.timing-desc { color: var(--text-2); font-size: 12px; line-height: 1.5; }

.gap-top { margin-top: 14px; }
.gap-sm { margin-top: 10px; }
.gap-bottom { margin-bottom: 10px; }
.sync-dir { min-width: 180px; }
.hint-line { margin-top: 6px; font-size: 11px; overflow-wrap: anywhere; }
.layout {
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  align-items: start;
}
@media (max-width: 1000px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 520px) {
  .tab { padding: 9px 10px; }
  .tab-sub { display: none; }
}
.guide .item + .item { margin-top: 12px; }
.guide p { margin: 4px 0 0; color: var(--text-2); overflow-wrap: anywhere; }
.notes { margin: 14px 0 0; padding: 12px 0 0 16px; border-top: 1px solid var(--border); font-size: 12px; }
.notes li + li { margin-top: 4px; }
.nowrap { white-space: nowrap; }
</style>
