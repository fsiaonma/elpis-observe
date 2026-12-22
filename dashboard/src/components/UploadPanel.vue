<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { IS_MOCK, api, simulateSampleImport, type FileReport, type TimingMode } from '../api';
import { formatBytes } from '../lib/format';
import { isReadOnlyDemoApp } from '../lib/demo';
import { t } from '../lib/i18n';
import { projectRoute, traceRoute } from '../lib/links';
import { MAX_FILE_BYTES, batchFiles, filesFromDrop, isAccepted, totalsOf } from '../lib/upload';

const props = withDefaults(
  defineProps<{ projectId: string; mode?: 'agent' | 'rag'; timingMode?: TimingMode }>(),
  { mode: 'agent', timingMode: undefined },
);
const emit = defineEmits<{ done: [] }>();

const dragging = ref(false);
const uploading = ref(false);
const progress = ref({ done: 0, total: 0 });
const reports = ref<FileReport[] | null>(null);
const ignored = ref(0);
const showAll = ref(false);
const simulated = ref(false);

const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);

const totals = computed(() => (reports.value ? totalsOf(reports.value) : null));
const problems = computed(() => reports.value?.filter((f) => f.status !== 'ok') ?? []);
const imported = computed(() => (totals.value ? totals.value.created + totals.value.updated + totals.value.unchanged : 0));
const RESULT_LABEL = computed(() => ({ created: t('upload.created'), updated: t('upload.updated'), unchanged: t('upload.skipped') }));

async function upload(all: File[]): Promise<void> {
  // 静态 Demo 不接收任何访客文件：既不渲染文件选择框，也不在这里读取。
  if (IS_MOCK || uploading.value || !all.length) {
    return;
  }
  const accepted = all.filter((f) => isAccepted(f.name));
  ignored.value = all.length - accepted.length;
  reports.value = [];
  showAll.value = false;
  simulated.value = false;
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
      // 采集时间口径只对 Agent 导入有意义；RAG 步骤自带起止时间。
      const report = await api.uploads.send(props.projectId, batch, props.mode === 'agent' ? props.timingMode : undefined);
      collected.push(...report.files);
    } catch (e) {
      // 整批请求失败（网络、限流、非法口径等）：这一批的文件都标记为失败，继续传后面的批次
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

/** Demo：导入内置的合成样例，演示逐文件报告。不读取任何本地文件，也不发出网络请求。 */
const readOnly = computed(() => isReadOnlyDemoApp(props.projectId));

async function simulate(): Promise<void> {
  if (!IS_MOCK || readOnly.value || uploading.value) {
    return;
  }
  uploading.value = true;
  ignored.value = 0;
  showAll.value = true;
  try {
    reports.value = (await simulateSampleImport(props.projectId, props.timingMode ?? 'auto')).files;
    simulated.value = true;
  } catch (e) {
    reports.value = [{ fileName: 'synthetic-sample.jsonl', status: 'failed', error: e instanceof Error ? e.message : String(e), traces: [] }];
  }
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
  if (!IS_MOCK && event.dataTransfer) {
    await upload(await filesFromDrop(event.dataTransfer));
  }
}
</script>

<template>
  <div>
    <!-- 静态 Demo：只提供内置合成样例的模拟导入 -->
    <div v-if="IS_MOCK" class="drop simulated">
      <span class="sim-tag">{{ t('demo.simulated') }}</span>
      <div class="lead">{{ t('demo.upload.lead') }}</div>
      <div class="muted">{{ mode === 'agent' ? t('demo.upload.agentHint') : t('demo.uploadUnavailable') }}</div>
      <div v-if="mode === 'agent' && readOnly" class="alert warn" role="note" data-state="read-only">{{ t('demo.readOnly.import') }}</div>
      <div v-else-if="mode === 'agent'" class="row">
        <button type="button" class="btn primary" data-action="simulate" :disabled="uploading" @click="simulate">{{ t('demo.upload.simulate') }}</button>
      </div>
    </div>

    <div
      v-else
      class="drop"
      :class="{ dragging, busy: uploading }"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
      </svg>
      <div class="lead">{{ mode === 'agent' ? t('upload.agent.dropLead') : t('upload.rag.dropLead') }}</div>
      <div class="muted">{{ t('upload.formatsHint') }}</div>
      <div class="row wrap" style="justify-content: center">
        <button type="button" class="btn primary" :disabled="uploading" @click="fileInput?.click()">{{ t('upload.selectFiles') }}</button>
        <button type="button" class="btn" :disabled="uploading" @click="folderInput?.click()">{{ t('upload.selectFolder') }}</button>
      </div>
      <input ref="fileInput" type="file" multiple accept=".json,.jsonl,.ndjson,application/json" hidden @change="onPick" />
      <input ref="folderInput" type="file" webkitdirectory multiple hidden @change="onPick" />
    </div>

    <div v-if="uploading" class="progress" role="status">
      <div class="track"><div class="fill" :style="{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }" /></div>
      <span class="num muted">{{ t('upload.importing', { done: progress.done, total: progress.total }) }}</span>
    </div>

    <div v-if="reports && !uploading" class="result" role="status" aria-live="polite">
      <div v-if="!reports.length" class="alert warn">
        {{ t('upload.noneAccepted', { count: ignored }) }}
      </div>
      <template v-else-if="totals">
        <div v-if="simulated" class="alert warn sim-note">{{ t('demo.upload.simulatedResult') }}</div>
        <div class="summary row wrap">
          <span class="badge ok" data-result="created">{{ t('upload.created') }} {{ totals.created }}</span>
          <span class="badge info" data-result="updated" :title="t('upload.updatedTitle')">{{ t('upload.updated') }} {{ totals.updated }}</span>
          <span class="badge" data-result="unchanged" :title="t('upload.unchangedTitle')">{{ t('upload.skipped') }} {{ totals.unchanged }}</span>
          <span class="badge" data-result="failed" :class="{ err: totals.failed > 0 }">{{ t('upload.problemFiles') }} {{ totals.failed }}</span>
          <span v-if="ignored" class="muted">{{ t('upload.ignored', { count: ignored }) }}</span>
          <span class="grow" />
          <RouterLink v-if="imported" class="btn sm primary" :to="projectRoute(projectId, 'traces')">{{ t('upload.viewTraces') }}</RouterLink>
        </div>

        <div v-if="problems.length" class="problems">
          <h3>{{ t('upload.problemsTitle') }}</h3>
          <div v-for="(f, i) in problems" :key="`${i}:${f.fileName}`" class="problem">
            <div class="row">
              <span class="badge" :class="f.status === 'failed' ? 'err' : 'warn'">{{ f.status === 'failed' ? t('upload.failed') : t('upload.partial') }}</span>
              <span class="mono ellipsis" :title="f.fileName">{{ f.fileName }}</span>
            </div>
            <div v-if="f.error" class="reason">{{ f.error }}</div>
            <ul v-if="f.recordErrors?.length" class="record-errors">
              <li v-for="(re, j) in f.recordErrors.slice(0, 20)" :key="j">{{ re }}</li>
              <li v-if="f.recordErrors.length > 20" class="muted">{{ t('upload.moreRecordErrors', { count: f.recordErrors.length - 20 }) }}</li>
            </ul>
          </div>
        </div>

        <button type="button" class="btn ghost sm" :aria-expanded="showAll" @click="showAll = !showAll">
          {{ showAll ? t('upload.hideDetails') : t('upload.showDetails', { count: reports.length }) }}
        </button>
        <div v-if="showAll" class="table-wrap files">
          <table class="table">
            <thead><tr><th>{{ t('upload.col.file') }}</th><th>{{ t('upload.col.result') }}</th><th>{{ t('upload.col.trace') }}</th></tr></thead>
            <tbody>
              <tr v-for="(f, i) in reports" :key="`${i}:${f.fileName}`">
                <td class="mono file-name" :title="f.fileName">{{ f.fileName }}</td>
                <td>
                  <span class="badge" :class="f.status === 'ok' ? 'ok' : f.status === 'failed' ? 'err' : 'warn'">
                    {{ f.status === 'ok' ? t('upload.fileOk') : f.status === 'failed' ? t('upload.failed') : t('upload.partial') }}
                  </span>
                </td>
                <td>
                  <div v-for="tr in f.traces" :key="tr.traceId" class="row trace-line">
                    <RouterLink class="mono ellipsis" :title="tr.traceId" :to="traceRoute(projectId, tr.traceId)">{{ tr.traceId }}</RouterLink>
                    <span class="muted nowrap">{{ tr.name }} · {{ RESULT_LABEL[tr.result] }}</span>
                  </div>
                  <span v-if="!f.traces.length" class="muted">{{ f.error ?? f.recordErrors?.[0] }}</span>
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
.drop.simulated {
  border-color: color-mix(in srgb, var(--warn) 40%, var(--border));
}
.sim-tag {
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--warn) 45%, var(--border));
  background: var(--warn-soft);
  color: var(--warn);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.sim-note {
  width: 100%;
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
  min-width: 0;
}
.reason,
.record-errors {
  margin-top: 4px;
  color: var(--text-2);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.record-errors {
  margin-bottom: 0;
  padding-left: 18px;
}
.files {
  width: 100%;
  max-height: 360px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}
.file-name {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.trace-line {
  gap: 6px;
  min-width: 0;
}
.trace-line a {
  max-width: 220px;
}
.nowrap {
  white-space: nowrap;
}
</style>
