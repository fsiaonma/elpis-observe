import { flushPromises, mount } from '@vue/test-utils';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 静态 Demo 模式：必须在任何业务模块加载之前打开。
vi.hoisted(() => {
  vi.stubEnv('VITE_MOCK', 'true');
});

import { IS_MOCK, api, type Project } from '../src/api';
import BrandMark from '../src/components/BrandMark.vue';
import UploadPanel from '../src/components/UploadPanel.vue';
import { importSyntheticRecords, resetDemoState, simulateSampleImport } from '../src/mock/demoApi';
import EvalPage from '../src/pages/EvalPage.vue';
import ProjectsPage from '../src/pages/ProjectsPage.vue';
import SettingsPage from '../src/pages/SettingsPage.vue';
import TraceDetailPage from '../src/pages/TraceDetailPage.vue';
import UploadPage from '../src/pages/UploadPage.vue';
import { mountPage, testRouter } from './helpers';

const fetchSpy = vi.fn(() => Promise.reject(new Error('the demo must not touch the network')));

beforeEach(() => {
  resetDemoState();
  globalThis.fetch = fetchSpy as unknown as typeof fetch;
  fetchSpy.mockClear();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('static demo', () => {
  it('runs in mock mode', () => {
    expect(IS_MOCK).toBe(true);
  });

  it('labels the application centre as simulated and sends the brand back to the site', async () => {
    const { wrapper } = await mountPage(ProjectsPage, 'projects', '/projects');
    expect(wrapper.find('.demo-banner').text()).toMatch(/synthetic|simulated/i);
    expect(wrapper.find('.demo-chip').exists()).toBe(true);
    expect(wrapper.findAll('[data-app-id]').map((c) => c.attributes('data-app-id'))).toEqual(
      expect.arrayContaining(['app-orders', 'app-classify', 'kb-product-docs']),
    );

    const brand = mount(BrandMark, { global: { plugins: [testRouter()] } });
    expect(brand.element.tagName).toBe('A');
    expect(brand.attributes('href')).toMatch(/^https:\/\/|\/$/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('never offers a file picker: import is a simulation into a visitor-created demo app', async () => {
    const created = await api.projects.create({ name: 'My demo app' });
    const app = await api.projects.get(created.id);
    const { wrapper } = await mountPage(UploadPage, 'upload', `/projects/${app.id}/upload`, app);
    expect(wrapper.find('input[type="file"]').exists()).toBe(false);

    await wrapper.find('[data-action="simulate"]').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('.sim-note').exists()).toBe(true);
    expect(wrapper.find('[data-result="created"]').text()).toMatch(/[1-9]/);
    expect(wrapper.find('[data-result="failed"]').text()).toContain('1');
    expect((await api.traces.list(app.id, { includeChildren: true, pageSize: 100 })).total).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  describe('built-in Agent applications are read-only', () => {
    const snapshot = async (id: string) => ({
      project: await api.projects.get(id),
      traces: (await api.traces.list(id, { includeChildren: true, pageSize: 100 })).items.map((t) => t.traceId).sort(),
    });

    for (const id of ['app-orders', 'app-classify']) {
      it(`${id}: the mock refuses delete, purge, edit and simulated import`, async () => {
        const before = await snapshot(id);
        const traceId = before.traces[0]!;
        const refused = { status: 403 };
        await expect(api.traces.remove(id, traceId)).rejects.toMatchObject(refused);
        await expect(api.projects.remove(id)).rejects.toMatchObject(refused);
        await expect(api.projects.purge(id, { all: true })).rejects.toMatchObject(refused);
        await expect(api.projects.purge(id, { before: Date.now() })).rejects.toMatchObject(refused);
        await expect(api.projects.update(id, { name: 'renamed', defaultModel: 'x' })).rejects.toMatchObject(refused);
        expect(() => simulateSampleImport(id, 'auto')).toThrow();
        expect(() => importSyntheticRecords(id, [{ runId: 'visitor', steps: [] }])).toThrow();
        expect(await snapshot(id)).toEqual(before);
      });
    }

    it('trace detail: no delete, and the synthetic download is a plain button with no /api URL', async () => {
      const created = vi.fn(() => 'blob:synthetic');
      URL.createObjectURL = created;
      URL.revokeObjectURL = vi.fn();
      const names: string[] = [];
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        names.push(`${this.download}|${this.getAttribute('href')}`);
      });
      const app = await api.projects.get('app-orders');
      const { wrapper } = await mountPage(TraceDetailPage, 'trace', '/projects/app-orders/traces/order-root', app);

      expect(wrapper.find('[data-action="delete-trace"]').exists()).toBe(false);
      expect(wrapper.find('.btn.danger').exists()).toBe(false);
      expect(wrapper.find('[data-state="read-only"]').text()).toBe('Read-only sample');
      expect(wrapper.find('[data-action="download-raw"]').exists()).toBe(false);
      expect(wrapper.html()).not.toContain('/api');
      for (const a of wrapper.findAll('a')) {
        expect(a.attributes('href') ?? '').not.toMatch(/api|\/raw/);
      }

      const button = wrapper.find('[data-action="download-synthetic"]');
      expect(button.element.tagName).toBe('BUTTON');
      expect(button.attributes('href')).toBeUndefined();
      await button.trigger('click');
      expect(names).toEqual(['synthetic-order-root.json|blob:synthetic']);
      expect(fetchSpy).not.toHaveBeenCalled();
      click.mockRestore();
    });

    it('settings: general form, purge and delete are locked and explained; prices stay editable and labelled simulated', async () => {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
      const app = await api.projects.get('app-orders');
      const before = await snapshot('app-orders');
      const { wrapper } = await mountPage(SettingsPage, 'settings', '/projects/app-orders/settings', app);
      await flushPromises();

      expect(wrapper.find('[data-state="read-only"]').text()).toMatch(/read-only/i);
      expect((wrapper.find('[data-lock="general"]').element as HTMLFieldSetElement).disabled).toBe(true);
      for (const action of ['purge-old', 'purge-all', 'delete-app']) {
        const button = wrapper.find(`[data-action="${action}"]`);
        expect(button.attributes('disabled'), action).toBeDefined();
        await button.trigger('click');
      }
      await wrapper.find('form').trigger('submit');
      await flushPromises();
      expect(await snapshot('app-orders')).toEqual(before);

      expect(wrapper.find('[data-state="simulated-pricing"]').text()).toMatch(/simulated/i);
      expect((wrapper.find('#s-currency').element as HTMLSelectElement).disabled).toBe(false);
      await wrapper.find('#s-currency').setValue('CNY');
      await flushPromises();
      expect((await api.pricing.get()).currency).toBe('CNY');
      confirm.mockRestore();
    });

    it('upload: simulated import is not offered, with the reason', async () => {
      const app = await api.projects.get('app-classify');
      const before = await snapshot('app-classify');
      const { wrapper } = await mountPage(UploadPage, 'upload', '/projects/app-classify/upload', app);
      expect(wrapper.find('[data-action="simulate"]').exists()).toBe(false);
      expect(wrapper.find('input[type="file"]').exists()).toBe(false);
      expect(wrapper.find('.drop [data-state="read-only"]').text()).toMatch(/Create a demo application/);
      expect(await snapshot('app-classify')).toEqual(before);
    });

    it('application centre: built-in Agent apps have no delete; RAG samples and visitor apps still do', async () => {
      await api.projects.create({ name: 'My demo app' });
      const { wrapper } = await mountPage(ProjectsPage, 'projects', '/projects');
      for (const id of ['app-orders', 'app-classify']) {
        const card = wrapper.find(`[data-app-id="${id}"]`);
        expect(card.find('[data-action="delete-app"]').exists(), id).toBe(false);
        expect(card.find('[data-state="read-only"]').exists(), id).toBe(true);
      }
      expect(wrapper.find('[data-app-id="kb-product-docs"] [data-action="delete-app"]').exists()).toBe(true);
      expect(wrapper.findAll('[data-action="delete-app"]').length).toBe(4);
    });

    it('keeps the in-memory simulation for the legacy RAG samples', async () => {
      const kb = await api.projects.get('kb-product-docs');
      const { wrapper } = await mountPage(SettingsPage, 'settings', '/projects/kb-product-docs/settings', kb);
      expect(wrapper.find('[data-state="read-only"]').exists()).toBe(false);
      expect(wrapper.find('[data-state="memory-only"]').exists()).toBe(true);
      expect((wrapper.find('[data-lock="general"]').element as HTMLFieldSetElement).disabled).toBe(false);
      expect(wrapper.find('[data-action="delete-app"]').attributes('disabled')).toBeUndefined();
      await api.projects.update('kb-product-docs', { name: 'Renamed KB' });
      expect((await api.projects.get('kb-product-docs')).name).toBe('Renamed KB');
      const list = await api.traces.list('kb-product-docs', { pageSize: 1 });
      await api.traces.remove('kb-product-docs', list.items[0]!.traceId);
      expect((await api.traces.list('kb-product-docs', { pageSize: 1 })).total).toBe(list.total - 1);
    });
  });

  it('ignores dropped files and rejects real uploads', async () => {
    const wrapper = mount(UploadPanel, {
      props: { projectId: 'app-orders', mode: 'agent', timingMode: 'auto' },
      global: { plugins: [testRouter()] },
    });
    const dataTransfer = { files: [new File(['{"runId":"visitor"}'], 'visitor.json')], items: [] };
    await wrapper.find('.drop').trigger('drop', { dataTransfer });
    await flushPromises();
    expect(wrapper.find('.result').exists()).toBe(false);
    await expect(api.uploads.send('app-orders', [new File(['{}'], 'visitor.json')], 'auto')).rejects.toMatchObject({ status: 400 });
    await expect(api.traces.get('app-orders', 'visitor')).rejects.toMatchObject({ status: 404 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('shows only a fixed synthetic Eval preview: no visitor input, no confirmation, no download', async () => {
    const created = vi.fn(() => 'blob:eval');
    URL.createObjectURL = created;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const app: Project = await api.projects.get('app-orders');
    const { wrapper } = await mountPage(EvalPage, 'eval', '/projects/app-orders/traces/order-root/eval', app);
    await flushPromises();

    expect(wrapper.find('[role="note"]').text()).toMatch(/simulated|synthetic/i);
    expect(wrapper.find('[data-state="locked"]').exists()).toBe(true);
    expect((wrapper.find('fieldset.lock').element as HTMLFieldSetElement).disabled).toBe(true);
    expect(wrapper.find('[data-action="preview"]').exists()).toBe(false);

    const batch = JSON.parse(wrapper.find('[data-json="batch"]').text());
    expect(batch.cases[0]).toMatchObject({ caseId: 'synthetic-case-1', input: 'Synthetic request (demo only)' });
    expect(batch.observations[0].output).toMatch(/^Synthetic/);
    expect(JSON.parse(wrapper.find('[data-json="origin"]').text()).projectId).toBe('app-orders');

    expect(wrapper.find('[data-field="confirm"]').exists()).toBe(false);
    expect(wrapper.find('[data-action="download-batch"]').exists()).toBe(false);
    expect(wrapper.find('[data-action="download-origin"]').exists()).toBe(false);
    expect(wrapper.find('[data-state="no-download"]').exists()).toBe(true);
    expect(created).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    click.mockRestore();
  });
});

describe('bundle hygiene', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|vue)$/.test(entry)) files.push(path);
    }
  };
  walk('src');

  it('imports no collected samples, shared QA vectors or private markers into the app', () => {
    expect(files.length).toBeGreaterThan(30);
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/aiRadarData|vectors\.mjs|QA_PRIVATE|part2-agent-observability/);
      expect(text, file).not.toMatch(/import[^;]*\.json['"]/);
    }
  });
});
