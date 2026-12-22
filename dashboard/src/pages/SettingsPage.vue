<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { IS_MOCK, api, type Currency, type ModelPrice, type TraceFilters } from '../api';
import LangSwitch from '../components/LangSwitch.vue';
import { formatDateTime, formatNumber } from '../lib/format';
import { isReadOnlyDemoApp } from '../lib/demo';
import { t } from '../lib/i18n';
import { useProject } from '../lib/project';
import { LAST_PROJECT_KEY } from '../router';

const router = useRouter();
const { project, reload } = useProject();
const projectId = computed(() => project.value!.id);

const message = ref<{ tone: 'ok' | 'err'; text: string } | null>(null);
function notify(tone: 'ok' | 'err', text: string): void {
  message.value = { tone, text };
  if (tone === 'ok') {
    setTimeout(() => {
      if (message.value?.text === text) {
        message.value = null;
      }
    }, 2500);
  }
}
const fail = (e: unknown) => notify('err', e instanceof Error ? e.message : String(e));

// ---- 知识库基本配置 ---------------------------------------------------------
const form = ref({
  name: project.value!.name,
  kbId: project.value!.kbId ?? '',
  description: project.value!.description,
  defaultModel: project.value!.defaultModel ?? '',
});
/** Demo 内置的合成应用：配置、清理、删除都锁定。真实部署恒为 false。 */
const readOnly = computed(() => isReadOnlyDemoApp(projectId.value));
const savingProject = ref(false);
async function saveProject(): Promise<void> {
  if (readOnly.value) {
    return;
  }
  savingProject.value = true;
  try {
    await api.projects.update(projectId.value, {
      name: form.value.name.trim(),
      kbId: form.value.kbId.trim() || null,
      description: form.value.description.trim(),
      defaultModel: form.value.defaultModel.trim() || null,
    });
    await reload();
    notify('ok', t('settings.saved'));
  } catch (e) {
    fail(e);
  } finally {
    savingProject.value = false;
  }
}

// ---- 模型单价 ---------------------------------------------------------------
const currency = ref<Currency>('USD');
const prices = ref<ModelPrice[]>([]);
const filters = ref<TraceFilters | null>(null);
const draft = ref({ model: '', input: '', output: '' });

/** 数据里出现过、但还没配单价的模型，提示用户补上。 */
const unpriced = computed(() => {
  const known = new Set(prices.value.map((p) => p.model));
  return (filters.value?.models ?? []).filter((m) => !known.has(m));
});

async function loadPricing(): Promise<void> {
  const data = await api.pricing.get();
  currency.value = data.currency;
  prices.value = data.prices;
}

async function changeCurrency(next: Currency): Promise<void> {
  try {
    await api.pricing.setCurrency(next);
    currency.value = next;
    notify('ok', t('settings.currencyUpdated'));
  } catch (e) {
    fail(e);
  }
}

async function addPrice(): Promise<void> {
  const model = draft.value.model.trim();
  const input = Number(draft.value.input);
  const output = Number(draft.value.output);
  if (!model || draft.value.input === '' || draft.value.output === '' || !(input >= 0) || !(output >= 0)) {
    notify('err', t('settings.priceInvalid'));
    return;
  }
  try {
    await api.pricing.setPrice(model, input, output);
    draft.value = { model: '', input: '', output: '' };
    await loadPricing();
    notify('ok', t('settings.priceSaved', { model }));
  } catch (e) {
    fail(e);
  }
}

async function removePrice(model: string): Promise<void> {
  try {
    await api.pricing.removePrice(model);
    await loadPricing();
  } catch (e) {
    fail(e);
  }
}

function editPrice(p: ModelPrice): void {
  draft.value = { model: p.model, input: String(p.inputPerMillion), output: String(p.outputPerMillion) };
}

// ---- 数据保留 ---------------------------------------------------------------
const retainDays = ref(90);
const purging = ref(false);

async function purgeOld(): Promise<void> {
  if (readOnly.value) {
    return;
  }
  const days = Math.floor(Number(retainDays.value));
  if (!(days >= 1)) {
    notify('err', t('settings.retainInvalid'));
    return;
  }
  const before = Date.now() - days * 86_400_000;
  if (!window.confirm(t('settings.confirmPurgeOld', { name: project.value!.name, before: formatDateTime(before) }))) {
    return;
  }
  purging.value = true;
  try {
    const { deleted } = await api.projects.purge(projectId.value, { before });
    await reload();
    notify('ok', t('settings.purged', { count: deleted }));
  } catch (e) {
    fail(e);
  } finally {
    purging.value = false;
  }
}

async function purgeAll(): Promise<void> {
  if (readOnly.value) {
    return;
  }
  if (!window.confirm(t('settings.confirmPurgeAll', { name: project.value!.name }))) {
    return;
  }
  purging.value = true;
  try {
    const { deleted } = await api.projects.purge(projectId.value, { all: true });
    await reload();
    notify('ok', t('settings.cleared', { count: deleted }));
  } catch (e) {
    fail(e);
  } finally {
    purging.value = false;
  }
}

async function removeProject(): Promise<void> {
  if (readOnly.value) {
    return;
  }
  if (!window.confirm(t('settings.confirmDeleteProject', { name: project.value!.name }))) {
    return;
  }
  try {
    await api.projects.remove(projectId.value);
    localStorage.removeItem(LAST_PROJECT_KEY);
    void router.push({ name: 'projects' });
  } catch (e) {
    fail(e);
  }
}

onMounted(async () => {
  try {
    await loadPricing();
    filters.value = await api.traces.filters(projectId.value);
  } catch (e) {
    fail(e);
  }
});
</script>

<template>
  <div class="page narrow">
    <div class="page-head">
      <div>
        <h1>{{ t('settings.title') }}</h1>
        <div class="desc">{{ project!.name }}</div>
      </div>
    </div>

    <div v-if="readOnly" class="alert warn" role="note" data-state="read-only"><strong>{{ t('demo.readOnly.badge') }}</strong> · {{ t('demo.readOnly.note') }}</div>
    <div v-else-if="IS_MOCK" class="alert info" role="note" data-state="memory-only">{{ t('demo.memory.note') }}</div>
    <div v-if="message" class="alert" :class="{ info: message.tone === 'ok' }" role="status">{{ message.text }}</div>

    <section class="card">
      <div class="card-head"><h2>{{ t('settings.general.title') }}</h2></div>
      <form class="card-body form" @submit.prevent="saveProject">
        <fieldset class="lock form" :disabled="readOnly" data-lock="general">
        <div class="field">
          <label for="s-name">{{ t('settings.general.name') }}</label>
          <input id="s-name" v-model="form.name" class="input" maxlength="80" required />
        </div>
        <div class="field">
          <label for="s-kbid">{{ t('projects.modal.kbId') }}</label>
          <input id="s-kbid" v-model="form.kbId" class="input mono" maxlength="120" :placeholder="t('projects.modal.kbIdPlaceholder')" />
          <span class="hint">{{ t('projects.modal.kbIdHint') }}</span>
        </div>
        <div class="field">
          <label for="s-desc">{{ t('settings.general.desc') }}</label>
          <textarea id="s-desc" v-model="form.description" class="input" rows="2" maxlength="500" />
        </div>
        <div class="field">
          <label for="s-model">{{ t('settings.general.defaultModel') }}</label>
          <input id="s-model" v-model="form.defaultModel" class="input" maxlength="120" :placeholder="t('settings.general.defaultModelPlaceholder')" list="known-models" />
          <datalist id="known-models"><option v-for="p in prices" :key="p.model" :value="p.model" /></datalist>
          <span class="hint">{{ t('settings.general.defaultModelHint') }}</span>
        </div>
        <div class="row">
          <button type="submit" class="btn primary" :disabled="savingProject">{{ savingProject ? t('common.saving') : t('common.save') }}</button>
          <span class="muted mono">Project ID {{ projectId }}</span>
        </div>
        </fieldset>
      </form>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>{{ t('settings.pricing.title') }} <span class="sub">{{ t('settings.pricing.scope') }}</span></h2>
        <div class="row">
          <label for="s-currency" class="muted">{{ t('settings.pricing.currency') }}</label>
          <select id="s-currency" class="select" :value="currency" @change="changeCurrency(($event.target as HTMLSelectElement).value as Currency)">
            <option value="USD">USD ($)</option>
            <option value="CNY">CNY (¥)</option>
          </select>
        </div>
      </div>
      <div class="card-body">
        <p class="muted lead">{{ t('settings.pricing.lead') }}</p>
        <div v-if="IS_MOCK" class="alert info" role="note" data-state="simulated-pricing" style="margin-bottom: 10px"><strong>{{ t('demo.simulated') }}</strong> · {{ t('demo.pricing.note') }}</div>
        <div v-if="unpriced.length" class="alert warn" style="margin-bottom: 10px">
          {{ t('settings.pricing.unpriced') }}
          <button v-for="m in unpriced" :key="m" type="button" class="btn sm" style="margin-left: 6px" @click="draft.model = m">{{ m }}</button>
        </div>
        <div class="table-wrap">
          <table class="table">
            <thead><tr><th>{{ t('settings.pricing.col.model') }}</th><th class="right">{{ t('settings.pricing.col.input') }}</th><th class="right">{{ t('settings.pricing.col.output') }}</th><th /></tr></thead>
            <tbody>
              <tr v-for="p in prices" :key="p.model">
                <td class="mono">{{ p.model }}</td>
                <td class="right num">{{ p.inputPerMillion }}</td>
                <td class="right num">{{ p.outputPerMillion }}</td>
                <td class="right">
                  <button type="button" class="btn ghost sm" @click="editPrice(p)">{{ t('common.edit') }}</button>
                  <button type="button" class="btn ghost sm" @click="removePrice(p.model)">{{ t('common.delete') }}</button>
                </td>
              </tr>
              <tr v-if="!prices.length"><td colspan="4" class="muted">{{ t('settings.pricing.empty') }}</td></tr>
            </tbody>
          </table>
        </div>
        <form class="price-form row wrap" @submit.prevent="addPrice">
          <input v-model="draft.model" class="input grow" :placeholder="t('settings.pricing.modelPlaceholder')" :aria-label="t('settings.pricing.modelAria')" maxlength="120" />
          <input v-model="draft.input" class="input price" type="number" min="0" step="any" :placeholder="t('settings.pricing.inputPlaceholder')" :aria-label="t('settings.pricing.inputAria')" />
          <input v-model="draft.output" class="input price" type="number" min="0" step="any" :placeholder="t('settings.pricing.outputPlaceholder')" :aria-label="t('settings.pricing.outputAria')" />
          <button type="submit" class="btn">{{ t('settings.pricing.save') }}</button>
        </form>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>{{ t('settings.policy.title') }}</h2></div>
      <div class="card-body policy">
        <ul>
          <li>{{ t('settings.policy.i1.before') }}<code>ai.store.trace</code>{{ t('settings.policy.i1.mid') }}<code>data/rag-traces</code>{{ t('settings.policy.i1.after') }}</li>
          <li>{{ t('settings.policy.i2') }}</li>
          <li>{{ t('settings.policy.i3.before') }}<code>{ "redacted": true }</code>{{ t('settings.policy.i3.after') }}</li>
          <li>{{ t('settings.policy.i4.before') }}<code>~</code>{{ t('settings.policy.i4.after') }}</li>
          <li>{{ t('settings.policy.i5.before') }}<code>output</code>{{ t('settings.policy.i5.after') }}</li>
        </ul>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>{{ t('settings.retention.title') }}</h2><span class="sub">{{ t('settings.retention.sub', { traces: formatNumber(project!.stats.traceCount), spans: formatNumber(project!.stats.spanCount) }) }}</span></div>
      <div class="card-body">
        <p class="muted lead">{{ t('settings.retention.lead') }}</p>
        <div class="row wrap">
          <span>{{ t('settings.retention.prefix') }}</span>
          <input v-model.number="retainDays" class="input days" type="number" min="1" :aria-label="t('settings.retention.daysAria')" />
          <span>{{ t('settings.retention.suffix') }}</span>
          <button type="button" class="btn" data-action="purge-old" :disabled="purging || readOnly" @click="purgeOld">{{ t('settings.retention.purge') }}</button>
          <span class="grow" />
          <button type="button" class="btn danger" data-action="purge-all" :disabled="purging || readOnly || !project!.stats.traceCount" @click="purgeAll">{{ t('settings.retention.purgeAll') }}</button>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-head"><h2>{{ t('settings.ui.title') }}</h2></div>
      <div class="card-body row wrap">
        <span>{{ t('settings.ui.language') }}</span>
        <LangSwitch />
        <span class="muted">{{ t('settings.ui.timezone', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) }}</span>
      </div>
    </section>

    <section class="card danger-zone">
      <div class="card-head"><h2>{{ t('settings.danger.title') }}</h2></div>
      <div class="card-body row">
        <span class="grow muted">{{ t('settings.danger.desc') }}</span>
        <button type="button" class="btn danger" data-action="delete-app" :disabled="readOnly" @click="removeProject">{{ t('settings.danger.title') }}</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.lock {
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}
.lock:disabled {
  opacity: 0.75;
}
.narrow {
  max-width: 860px;
}
section.card {
  margin-top: 14px;
}
.form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.lead {
  margin: 0 0 10px;
}
.price-form {
  margin-top: 10px;
}
.price {
  width: 120px;
}
.days {
  width: 80px;
}
.policy ul {
  margin: 0;
  padding-left: 18px;
  color: var(--text-2);
}
.policy li + li {
  margin-top: 6px;
}
.danger-zone {
  border-color: color-mix(in srgb, var(--err) 30%, var(--border));
}
.card-head h2 .sub {
  margin-left: 6px;
}
</style>
