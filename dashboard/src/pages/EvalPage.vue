<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import { IS_MOCK, api, type EvalPreview, type EvalPreviewInput, type TraceDetail } from '../api';
import { canPrepareEval, outputEvidence, outputLabel } from '../lib/evidence';
import {
  EVAL_ID, EVAL_LIMITS, buildEvalInput, downloadJson, emptyEvalForm, evalFileNames, splitIds, type EvalField,
} from '../lib/evalCase';
import { t } from '../lib/i18n';
import { queryValue, traceRoute } from '../lib/links';
import { useAsync } from '../lib/useAsync';

/**
 * 把一条 Agent 根运行手工整理成 Eval v1 用例。
 * 流程：人工填写 → 生成预览 → 勾选确认 → 分别下载批次与来源映射。任何改动都会让预览失效。
 */
const props = defineProps<{ projectId: string; traceId: string }>();
const route = useRoute();
const list = computed(() => queryValue(route.query, 'list') || undefined);

const { data: trace, loading, error, run, reset } = useAsync<TraceDetail>(() =>
  api.traces.get(props.projectId, props.traceId),
);
onMounted(run);

/**
 * 静态 Demo：只展示一条固定的合成用例的预览。
 * 表单锁定（不接收访客输入），不渲染确认与下载，download() 也直接返回。
 */
const locked = IS_MOCK;
const form = reactive(emptyEvalForm());
const errors = ref<Partial<Record<EvalField, string>>>({});
const preview = ref<EvalPreview | null>(null);
const previewFor = ref<EvalPreviewInput | null>(null);
const previewing = ref(false);
const previewError = ref<string | null>(null);
const confirmed = ref(false);
const outdated = ref(false);
const downloaded = reactive({ batch: false, origin: false });
let ticket = 0;

function invalidate(): void {
  ticket += 1;
  if (preview.value) {
    outdated.value = true;
  }
  preview.value = null;
  previewFor.value = null;
  previewing.value = false;
  previewError.value = null;
  confirmed.value = false;
  downloaded.batch = false;
  downloaded.origin = false;
}

// 表单任何一处改动都作废已有预览和确认，必须重新生成再导出。
watch(form, invalidate, { deep: true });
watch(
  () => [props.projectId, props.traceId],
  () => {
    preview.value = null;
    Object.assign(form, emptyEvalForm());
    errors.value = {};
    outdated.value = false;
    reset();
    void run();
  },
);

const eligible = computed(() => !!trace.value && canPrepareEval(trace.value));
const output = computed(() => (trace.value ? outputEvidence(trace.value) : null));
/** 已观测到的 Tool / Skill 名称，只作为可点选的提示；不会自动填入。 */
const observedNames = computed(() => {
  const names = new Set<string>();
  for (const s of trace.value?.spans ?? []) {
    if ((s.type === 'tool' || s.type === 'skill') && EVAL_ID.test(s.name)) {
      names.add(s.name);
    }
  }
  return [...names].slice(0, 24);
});
const draft = computed(() => buildEvalInput(form, props.traceId));

function addName(field: 'stepsCalled' | 'stepsSucceeded', name: string): void {
  const ids = splitIds(form[field]);
  if (!ids.includes(name)) {
    form[field] = [...ids, name].join(', ');
  }
}

async function generate(): Promise<void> {
  const built = buildEvalInput(form, props.traceId);
  errors.value = built.errors;
  if (!built.body) {
    const first = Object.keys(built.errors)[0];
    document.getElementById(`eval-${first === 'assert' ? 'stepsCalled' : first}`)?.focus();
    return;
  }
  const mine = (ticket += 1);
  previewing.value = true;
  previewError.value = null;
  outdated.value = false;
  try {
    const result = await api.traces.evalPreview(props.projectId, props.traceId, built.body);
    if (mine !== ticket) {
      return;
    }
    preview.value = result;
    previewFor.value = built.body;
  } catch (e) {
    if (mine !== ticket) {
      return;
    }
    previewError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (mine === ticket) {
      previewing.value = false;
    }
  }
}

const files = computed(() => (previewFor.value ? evalFileNames(previewFor.value, IS_MOCK) : null));
const canDownload = computed(() => !!preview.value && confirmed.value && !previewing.value);
const outputState = computed(() => {
  const obs = preview.value?.batch.observations[0];
  if (!obs || !('output' in obs) || obs.output === undefined) return 'missing';
  return obs.output === '' ? 'empty' : 'present';
});
const stepsState = computed(() => (preview.value?.batch.observations[0]?.steps === undefined ? 'missing' : 'present'));

function download(kind: 'batch' | 'origin'): void {
  if (locked || !canDownload.value || !preview.value || !files.value) {
    return;
  }
  downloadJson(files.value[kind], preview.value[kind]);
  downloaded[kind] = true;
}

// Demo：运行加载后填入固定的合成用例并直接生成预览。
watch(
  trace,
  async (loaded) => {
    if (!locked || !loaded || !canPrepareEval(loaded)) {
      return;
    }
    Object.assign(form, emptyEvalForm(), {
      suite: 'synthetic-demo',
      variant: 'before',
      caseId: 'synthetic-case-1',
      input: 'Synthetic request (demo only)',
      includeOutput: true,
      output: 'Synthetic answer (demo only)',
      stepsCalled: observedNames.value[0] ?? '',
      outputNotEmpty: true,
    });
    await nextTick();
    await generate();
  },
  { immediate: true },
);

const pretty = (value: unknown) => JSON.stringify(value, null, 2);
</script>

<template>
  <div class="page eval-page">
    <nav class="crumbs" :aria-label="t('traceDetail.crumbsAria')">
      <RouterLink :to="traceRoute(projectId, traceId, { list })" data-link="back-to-trace">← {{ t('eval.backToTrace') }}</RouterLink>
      <span class="muted">/</span>
      <span class="mono ellipsis" :title="traceId">{{ traceId }}</span>
    </nav>

    <div class="page-head">
      <div class="head-copy">
        <h1>{{ t('eval.title') }}</h1>
        <div class="desc">{{ t('eval.desc') }}</div>
      </div>
    </div>

    <div v-if="IS_MOCK" class="alert warn gap" role="note"><strong>{{ t('demo.simulated') }}</strong> · {{ t('demo.evalNote') }}</div>
    <div v-if="error" class="alert gap" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="btn sm" style="margin-left: 10px" @click="run">{{ t('common.retry') }}</button>
    </div>
    <div v-if="loading && !trace" class="skeleton" style="height: 220px" aria-busy="true" />

    <div v-else-if="trace && !eligible" class="card empty" data-state="ineligible">
      <div class="title">{{ t('eval.ineligibleTitle') }}</div>
      <div>{{ t('eval.ineligibleDesc') }}</div>
      <RouterLink class="btn" :to="traceRoute(projectId, traceId, { list })">{{ t('eval.backToTrace') }}</RouterLink>
    </div>

    <template v-else-if="trace">
      <div class="context card">
        <dl class="kv">
          <dt>{{ t('eval.ctx.agent') }}</dt><dd class="ellipsis" :title="trace.name">{{ trace.name }}</dd>
          <dt>runId</dt><dd class="mono">{{ trace.traceId }}</dd>
          <dt>{{ t('evidence.title') }}</dt>
          <dd class="row wrap" style="gap: 4px">
            <span v-if="output" class="badge">{{ outputLabel(output) }}</span>
            <span class="badge" :class="{ err: !!trace.executionErrors }">{{ t('evidence.count.failed', { count: trace.executionErrors ?? 0 }) }}</span>
            <span class="badge" :class="{ warn: !!trace.blockedSteps }">{{ t('evidence.count.blocked', { count: trace.blockedSteps ?? 0 }) }}</span>
            <span v-if="trace.coverage && trace.coverage !== 'complete'" class="badge warn">{{ trace.coverage === 'missing' ? t('evidence.coverage.missing') : t('evidence.coverage.conflict') }}</span>
          </dd>
        </dl>
        <p class="muted boundary">{{ t('eval.boundary') }}</p>
      </div>

      <div class="grid layout">
        <!-- 1. 人工填写 -->
        <form class="card" novalidate :aria-label="t('eval.form.aria')" @submit.prevent="generate">
          <div class="card-head"><h2>{{ t('eval.step1') }}</h2><span class="sub">{{ t('eval.step1Sub') }}</span></div>
          <div class="card-body fields">
            <div v-if="locked" class="alert info" data-state="locked">{{ t('demo.eval.locked') }}</div>
            <fieldset class="lock fields" :disabled="locked">
            <div class="two">
              <div class="field">
                <label for="eval-suite">{{ t('eval.form.suite') }}</label>
                <input id="eval-suite" v-model="form.suite" class="input" autocomplete="off" :maxlength="EVAL_LIMITS.label" :aria-invalid="!!errors.suite" placeholder="shipping" />
                <span v-if="errors.suite" class="field-error" role="alert">{{ errors.suite }}</span>
              </div>
              <div class="field">
                <label for="eval-variant">{{ t('eval.form.variant') }}</label>
                <input id="eval-variant" v-model="form.variant" class="input" autocomplete="off" :maxlength="EVAL_LIMITS.label" :aria-invalid="!!errors.variant" placeholder="before" />
                <span v-if="errors.variant" class="field-error" role="alert">{{ errors.variant }}</span>
              </div>
            </div>
            <div class="field">
              <label for="eval-caseId">{{ t('eval.form.caseId') }}</label>
              <input id="eval-caseId" v-model="form.caseId" class="input mono" autocomplete="off" maxlength="80" :aria-invalid="!!errors.caseId" placeholder="shipping-1" />
              <span class="hint">{{ t('eval.form.caseIdHint') }}</span>
              <span v-if="errors.caseId" class="field-error" role="alert">{{ errors.caseId }}</span>
            </div>
            <div class="field">
              <label for="eval-input">{{ t('eval.form.input') }}</label>
              <textarea id="eval-input" v-model="form.input" class="input" rows="3" :aria-invalid="!!errors.input" :placeholder="t('eval.form.inputPlaceholder')" />
              <span class="hint">{{ t('eval.form.inputHint') }} <span class="num">{{ form.input.length }} / {{ EVAL_LIMITS.input }}</span></span>
              <span v-if="errors.input" class="field-error" role="alert">{{ errors.input }}</span>
            </div>

            <div class="field">
              <label class="check-line">
                <input v-model="form.includeOutput" type="checkbox" data-field="includeOutput" />
                <span>{{ t('eval.form.includeOutput') }}</span>
              </label>
              <template v-if="form.includeOutput">
                <textarea id="eval-output" v-model="form.output" class="input" rows="3" :aria-label="t('eval.form.output')" :aria-invalid="!!errors.output" :placeholder="t('eval.form.outputPlaceholder')" />
                <span class="hint" data-hint="output-state">{{ form.output === '' ? t('eval.form.outputEmptyHint') : t('eval.form.outputHint') }} <span class="num">{{ form.output.length }} / {{ EVAL_LIMITS.output }}</span></span>
                <span v-if="errors.output" class="field-error" role="alert">{{ errors.output }}</span>
              </template>
              <span v-else class="hint" data-hint="output-state">{{ t('eval.form.outputOmittedHint') }}</span>
            </div>

            <fieldset class="asserts">
              <legend>{{ t('eval.form.assert') }}</legend>
              <div class="field">
                <label for="eval-stepsCalled">{{ t('eval.form.stepsCalled') }} <code class="mono">stepsCalled</code></label>
                <input id="eval-stepsCalled" v-model="form.stepsCalled" class="input mono" autocomplete="off" :aria-invalid="!!errors.stepsCalled" placeholder="lookup_order" />
                <span v-if="errors.stepsCalled" class="field-error" role="alert">{{ errors.stepsCalled }}</span>
              </div>
              <div class="field">
                <label for="eval-stepsSucceeded">{{ t('eval.form.stepsSucceeded') }} <code class="mono">stepsSucceeded</code></label>
                <input id="eval-stepsSucceeded" v-model="form.stepsSucceeded" class="input mono" autocomplete="off" :aria-invalid="!!errors.stepsSucceeded" placeholder="lookup_order" />
                <span v-if="errors.stepsSucceeded" class="field-error" role="alert">{{ errors.stepsSucceeded }}</span>
              </div>
              <div v-if="observedNames.length" class="observed">
                <span class="muted">{{ t('eval.form.observed') }}</span>
                <span v-for="n in observedNames" :key="n" class="chip-pair">
                  <span class="mono">{{ n }}</span>
                  <button type="button" class="chip" :aria-label="t('eval.form.addCalled', { name: n })" @click="addName('stepsCalled', n)">+ stepsCalled</button>
                  <button type="button" class="chip" :aria-label="t('eval.form.addSucceeded', { name: n })" @click="addName('stepsSucceeded', n)">+ stepsSucceeded</button>
                </span>
              </div>
              <label class="check-line">
                <input v-model="form.outputNotEmpty" type="checkbox" data-field="outputNotEmpty" />
                <span>{{ t('eval.form.outputNotEmpty') }} <code class="mono">outputNotEmpty</code></span>
              </label>
              <div class="field">
                <label for="eval-outputContainsAny">{{ t('eval.form.outputContainsAny') }} <code class="mono">outputContainsAny</code></label>
                <textarea id="eval-outputContainsAny" v-model="form.outputContainsAny" class="input" rows="2" :aria-invalid="!!errors.outputContainsAny" :placeholder="t('eval.form.containsPlaceholder')" />
                <span v-if="errors.outputContainsAny" class="field-error" role="alert">{{ errors.outputContainsAny }}</span>
              </div>
              <span v-if="errors.assert" class="field-error" role="alert">{{ errors.assert }}</span>
              <div v-if="draft.outputAssertWithoutOutput" class="alert warn" data-warning="output-assert">{{ t('eval.form.outputAssertWarning') }}</div>
            </fieldset>
            </fieldset>

            <div v-if="!locked" class="row">
              <button type="submit" class="btn primary" data-action="preview" :disabled="previewing">{{ previewing ? t('eval.previewing') : t('eval.generate') }}</button>
              <span class="muted">{{ t('eval.generateHint') }}</span>
            </div>
          </div>
        </form>

        <!-- 2. 检查预览 → 3. 确认后下载 -->
        <section class="card preview" aria-live="polite">
          <div class="card-head"><h2>{{ t('eval.step2') }}</h2><span class="sub">{{ t('eval.step2Sub') }}</span></div>
          <div class="card-body fields">
            <div v-if="previewError" class="alert" role="alert" data-state="preview-error">{{ previewError }}</div>
            <div v-if="outdated && !preview" class="alert warn" data-state="outdated">{{ t('eval.outdated') }}</div>
            <div v-if="previewing" class="skeleton" style="height: 160px" aria-busy="true" />
            <div v-else-if="!preview" class="empty idle" data-state="idle">
              <div class="title">{{ t('eval.idleTitle') }}</div>
              <div>{{ t('eval.idleDesc') }}</div>
            </div>

            <template v-else>
              <div class="states row wrap">
                <span class="badge" data-state="output" :class="outputState === 'present' ? 'ok' : 'warn'">
                  {{ outputState === 'present' ? t('eval.state.outputPresent') : outputState === 'empty' ? t('eval.state.outputEmpty') : t('eval.state.outputMissing') }}
                </span>
                <span class="badge" data-state="steps" :class="stepsState === 'present' ? 'ok' : 'warn'">
                  {{ stepsState === 'present' ? t('eval.state.stepsPresent') : t('eval.state.stepsMissing') }}
                </span>
              </div>

              <div v-if="preview.warnings.length" class="alert warn" data-state="warnings">
                <div class="warn-title">{{ t('eval.warnings', { count: preview.warnings.length }) }}</div>
                <ul><li v-for="(w, i) in preview.warnings" :key="i">{{ w }}</li></ul>
              </div>

              <div class="json-block">
                <div class="json-head"><h3>{{ t('eval.batch') }}</h3><span class="muted">{{ t('eval.batchSub') }}</span></div>
                <pre class="json mono" data-json="batch" tabindex="0">{{ pretty(preview.batch) }}</pre>
              </div>
              <div class="json-block">
                <div class="json-head"><h3>{{ t('eval.origin') }}</h3><span class="muted">{{ t('eval.originSub') }}</span></div>
                <pre class="json mono" data-json="origin" tabindex="0">{{ pretty(preview.origin) }}</pre>
              </div>

              <div v-if="locked" class="alert info" data-state="no-download">{{ t('demo.eval.noDownload') }}</div>
              <div v-else class="confirm">
                <h3>{{ t('eval.step3') }}</h3>
                <label class="check-line">
                  <input v-model="confirmed" type="checkbox" data-field="confirm" />
                  <span>{{ t('eval.confirm') }}</span>
                </label>
                <div class="row wrap">
                  <button type="button" class="btn primary" data-action="download-batch" :disabled="!canDownload" @click="download('batch')">
                    {{ t('eval.downloadBatch') }}<span v-if="downloaded.batch" aria-hidden="true"> ✓</span>
                  </button>
                  <button type="button" class="btn" data-action="download-origin" :disabled="!canDownload" @click="download('origin')">
                    {{ t('eval.downloadOrigin') }}<span v-if="downloaded.origin" aria-hidden="true"> ✓</span>
                  </button>
                </div>
                <div v-if="files" class="muted file-names mono">{{ files.batch }} · {{ files.origin }}</div>
                <div class="muted">{{ t('eval.downloadNote') }}</div>
              </div>
            </template>
          </div>
        </section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.crumbs {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin-bottom: 12px;
  font-size: 12px;
}
.crumbs > a { flex: none; }
.head-copy { min-width: 0; }
.gap { margin-bottom: 12px; }
.context { padding: 12px 14px; margin-bottom: 12px; }
.boundary { margin: 10px 0 0; font-size: 12px; line-height: 1.55; }
.layout {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: start;
}
@media (max-width: 1100px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
}
.fields { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.lock { margin: 0; padding: 0; border: 0; }
.lock:disabled { opacity: 0.8; }
.two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 520px) {
  .two { grid-template-columns: minmax(0, 1fr); }
}
.field label code, .check-line code { margin-left: 4px; color: var(--text-3); font-size: 11px; }
textarea.input { height: auto; padding-top: 7px; padding-bottom: 7px; line-height: 1.5; resize: vertical; }
.field-error { color: var(--err); font-size: 12px; }
.input[aria-invalid='true'] { border-color: var(--err); }
.check-line { display: flex; align-items: flex-start; gap: 7px; color: var(--text-2); cursor: pointer; }
.check-line input { margin-top: 2px; flex: none; }
.asserts {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 12px;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}
.asserts legend { padding: 0 6px; color: var(--text-2); font-size: 12px; font-weight: 600; }
.observed { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 12px; }
.chip-pair { display: inline-flex; align-items: center; gap: 4px; }
.chip {
  height: 20px;
  padding: 0 6px;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  background: transparent;
  color: var(--accent);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.chip:hover { background: var(--accent-soft); }
.chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.idle { padding: 36px 16px; }
.states { gap: 6px; }
.warn-title { font-weight: 600; color: var(--warn); }
.alert ul { margin: 4px 0 0; padding-left: 18px; }
.json-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; margin-bottom: 6px; }
.json {
  margin: 0;
  max-height: 280px;
  padding: 10px 12px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 11.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.json:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.confirm {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.file-names { font-size: 11px; overflow-wrap: anywhere; }
</style>
