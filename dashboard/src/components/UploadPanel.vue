<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { api, type FileReport } from '../api';
import { formatBytes } from '../lib/format';
import { t } from '../lib/i18n';
import { MAX_FILE_BYTES, batchFiles, filesFromDrop, isAccepted, totalsOf } from '../lib/upload';

const props = defineProps<{ projectId: string }>();
const emit = defineEmits<{ done: [] }>();

const dragging = ref(false);
const uploading = ref(false);
const progress = ref({ done: 0, total: 0 });
const reports = ref<FileReport[] | null>(null);
const ignored = ref(0);
const showAll = ref(false);

const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);

const totals = computed(() => (reports.value ? totalsOf(reports.value) : null));
const problems = computed(() => reports.value?.filter((f) => f.status !== 'ok') ?? []);
const imported = computed(() => (totals.value ? totals.value.created + totals.value.updated + totals.value.unchanged : 0));

async function upload(all: File[]): Promise<void> {
  if (uploading.value || !all.length) {
    return;
  }
  const accepted = all.filter((f) => isAccepted(f.name));
  ignored.value = all.length - accepted.length;
  reports.value = [];
  showAll.value = false;
  if (!accepted.length) {
    return;
  }

  uploading.value = true;
  const collected: FileReport[] = [];
  const sendable: File[] = [];
  for (const f of accepted) {
    if (f.size > MAX_FILE_BYTES) {
      collected.push({ fileName: f.name, status: 'failed', error: t('upload.fileTooLarge', { size: formatBytes(f.size), max: formatBytes(MAX_FILE_BYTES) }), traces: [] });
    } else {
      sendable.push(f);
    }
  }
  progress.value = { done: collected.length, total: accepted.length };

  for (const batch of batchFiles(sendable)) {
    try {
      const report = await api.uploads.send(props.projectId, batch);
      collected.push(...report.files);
    } catch (e) {
      // 整批请求失败（网络、限流等）：这一批的文件都标记为失败，继续传后面的批次
      const message = e instanceof Error ? e.message : String(e);
      collected.push(...batch.map((f) => ({ fileName: f.name, status: 'failed' as const, error: message, traces: [] })));
    }
    progress.value = { done: collected.length, total: accepted.length };
    reports.value = [...collected];
  }

  reports.value = collected;
  uploading.value = false;
  emit('done');
}

function onPick(event: Event): void {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  void upload(files);
}

async function onDrop(event: DragEvent): Promise<void> {
  dragging.value = false;
  if (event.dataTransfer) {
    await upload(await filesFromDrop(event.dataTransfer));
  }
}
</script>

<template>
  <div>
    <div
      class="drop"
      :class="{ dragging, busy: uploading }"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
      </svg>
      <div class="lead">{{ t('upload.dropLead') }}</div>
      <div class="muted">{{ t('upload.dropHint') }}</div>
      <div class="row">
        <button type="button" class="btn primary" :disabled="uploading" @click="fileInput?.click()">{{ t('upload.selectFiles') }}</button>
        <button type="button" class="btn" :disabled="uploading" @click="folderInput?.click()">{{ t('upload.selectFolder') }}</button>
      </div>
      <input ref="fileInput" type="file" multiple accept=".json,.jsonl,.ndjson,application/json" hidden @change="onPick" />
      <input ref="folderInput" type="file" webkitdirectory multiple hidden @change="onPick" />
    </div>

    <div v-if="uploading" class="progress">
      <div class="track"><div class="fill" :style="{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }" /></div>
      <span class="num muted">{{ t('upload.importing', { done: progress.done, total: progress.total }) }}</span>
    </div>

    <div v-if="reports && !uploading" class="result">
      <div v-if="!reports.length" class="alert warn">
        {{ t('upload.noneAccepted', { count: ignored }) }}
      </div>
      <template v-else-if="totals">
        <div class="summary row wrap">
          <span class="badge ok">{{ t('upload.created') }} {{ totals.created }}</span>
          <span class="badge info">{{ t('upload.updated') }} {{ totals.updated }}</span>
          <span class="badge" :title="t('upload.unchangedTitle')">{{ t('upload.unchanged') }} {{ totals.unchanged }}</span>
          <span class="badge" :class="{ err: totals.failed > 0 }">{{ t('upload.failed') }} {{ totals.failed }}</span>
          <span v-if="ignored" class="muted">{{ t('upload.ignored', { count: ignored }) }}</span>
          <span class="grow" />
          <RouterLink v-if="imported" class="btn sm primary" :to="`/kb/${projectId}/traces`">{{ t('upload.viewTraces') }}</RouterLink>
        </div>

        <div v-if="problems.length" class="problems">
          <h3>{{ t('upload.problemsTitle') }}</h3>
          <div v-for="f in problems" :key="f.fileName" class="problem">
            <div class="row">
              <span class="badge" :class="f.status === 'failed' ? 'err' : 'warn'">{{ f.status === 'failed' ? t('upload.failed') : t('upload.partial') }}</span>
              <span class="mono ellipsis" :title="f.fileName">{{ f.fileName }}</span>
            </div>
            <div class="reason">{{ f.error ?? f.recordErrors?.join('; ') }}</div>
          </div>
        </div>

        <button type="button" class="btn ghost sm" @click="showAll = !showAll">
          {{ showAll ? t('upload.hideDetails') : t('upload.showDetails', { count: reports.length }) }}
        </button>
        <div v-if="showAll" class="table-wrap files">
          <table class="table">
            <thead><tr><th>{{ t('upload.col.file') }}</th><th>{{ t('upload.col.result') }}</th><th>{{ t('upload.col.trace') }}</th></tr></thead>
            <tbody>
              <tr v-for="f in reports" :key="f.fileName">
                <td class="mono">{{ f.fileName }}</td>
                <td>
                  <span class="badge" :class="f.status === 'ok' ? 'ok' : f.status === 'failed' ? 'err' : 'warn'">
                    {{ f.status === 'ok' ? t('status.trace.success') : f.status === 'failed' ? t('upload.failed') : t('upload.partial') }}
                  </span>
                </td>
                <td>
                  <div v-for="tr in f.traces" :key="tr.traceId" class="row" style="gap: 6px">
                    <RouterLink class="mono" :to="`/kb/${projectId}/traces/${encodeURIComponent(tr.traceId)}`">{{ tr.traceId }}</RouterLink>
                    <span class="muted">{{ tr.name }} · {{ { created: t('upload.created'), updated: t('upload.updated'), unchanged: t('upload.unchanged') }[tr.result] }}</span>
                  </div>
                  <span v-if="!f.traces.length" class="muted">{{ f.error }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 30px 16px;
  border: 1.5px dashed var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface-2);
  color: var(--text-2);
  text-align: center;
  transition: border-color 0.12s, background 0.12s;
}
.drop.dragging {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.drop.busy {
  opacity: 0.7;
}
.lead {
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
}
.drop .row {
  margin-top: 6px;
}
.progress {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 12px;
}
.track {
  flex: 1;
  height: 6px;
  border-radius: 3px;
  background: var(--surface-3);
  overflow: hidden;
}
.fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.2s;
}
.result {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  margin-top: 14px;
}
.summary {
  width: 100%;
}
.problems {
  width: 100%;
}
.problems h3 {
  margin-bottom: 6px;
}
.problem {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  margin-bottom: 6px;
  background: var(--surface-2);
}
.reason {
  margin-top: 4px;
  color: var(--text-2);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.files {
  width: 100%;
  max-height: 360px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}
</style>
