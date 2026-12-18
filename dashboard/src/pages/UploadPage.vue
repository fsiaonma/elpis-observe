<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { api, type SyncReport, type SyncStatus, type UploadSummary } from '../api';
import UploadPanel from '../components/UploadPanel.vue';
import { formatDateTime } from '../lib/format';
import { t } from '../lib/i18n';
import { useProject } from '../lib/project';

const { project, reload } = useProject();
const projectId = computed(() => project.value!.id);
const history = ref<UploadSummary[]>([]);

const syncStatus = ref<SyncStatus | null>(null);
const syncDir = ref('');
const syncing = ref(false);
const syncError = ref<string | null>(null);
const syncReport = ref<SyncReport | null>(null);

async function loadHistory(): Promise<void> {
  history.value = await api.uploads.list(projectId.value).catch(() => []);
}

async function loadSync(): Promise<void> {
  syncStatus.value = await api.sync.status().catch(() => null);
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

onMounted(() => {
  void loadHistory();
  void loadSync();
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>{{ t('upload.title') }}</h1>
        <div class="desc">{{ t('upload.desc', { name: project!.name }) }}</div>
      </div>
    </div>

    <!-- 本地目录只读同步 -->
    <section class="card sync-card">
      <div class="card-head">
        <h2>{{ t('sync.title') }}</h2>
        <span class="sub">{{ t('sync.subtitle') }}</span>
      </div>
      <div class="card-body">
        <div class="row wrap" style="gap: 8px">
          <input v-model="syncDir" class="input mono grow" :placeholder="t('sync.dirPlaceholder')" />
          <button type="button" class="btn primary" :disabled="syncing" @click="runSync">
            {{ syncing ? t('sync.running') : t('sync.run') }}
          </button>
        </div>
        <div v-if="syncStatus?.allowedLocalRoots.length" class="muted mono hint-line">
          {{ t('sync.allowedHint', { roots: syncStatus.allowedLocalRoots.join(', ') }) }}
        </div>
        <div v-if="syncError" class="alert gap-sm">{{ syncError }}</div>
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
          <UploadPanel :project-id="projectId" @done="onDone" />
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

    <div class="section">
      <div class="section-title"><h2>{{ t('upload.history.title') }}</h2><span class="note">{{ t('upload.history.note') }}</span></div>
      <div class="card">
        <div v-if="!history.length" class="empty" style="padding: 28px">{{ t('upload.history.empty') }}</div>
        <div v-else class="table-wrap">
          <table class="table">
            <thead>
              <tr><th>{{ t('upload.history.time') }}</th><th class="right">{{ t('upload.history.files') }}</th><th class="right">{{ t('upload.created') }}</th><th class="right">{{ t('upload.updated') }}</th><th class="right">{{ t('upload.unchanged') }}</th><th class="right">{{ t('upload.failed') }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="u in history" :key="u.id">
                <td class="num">{{ formatDateTime(u.createdAt) }}</td>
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
.gap-top { margin-top: 14px; }
.gap-sm { margin-top: 10px; }
.hint-line { margin-top: 6px; font-size: 11px; }
.layout {
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  align-items: start;
}
@media (max-width: 1000px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
}
.guide .item + .item { margin-top: 12px; }
.guide p { margin: 4px 0 0; color: var(--text-2); }
.notes { margin: 14px 0 0; padding: 12px 0 0 16px; border-top: 1px solid var(--border); font-size: 12px; }
.notes li + li { margin-top: 4px; }
</style>
