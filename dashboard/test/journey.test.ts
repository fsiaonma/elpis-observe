import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, h } from 'vue';
import { readFileSync } from 'node:fs';
import type { Analytics, Project, TraceDetail, TraceList } from '../src/api';
import ProjectLayout from '../src/components/ProjectLayout.vue';
import { useProject } from '../src/lib/project';
import { mockRequest, resetDemoState } from '../src/mock/demoApi';
import AnalyticsPage from '../src/pages/AnalyticsPage.vue';
import EvalPage from '../src/pages/EvalPage.vue';
import OverviewPage from '../src/pages/OverviewPage.vue';
import ProjectsPage from '../src/pages/ProjectsPage.vue';
import TraceDetailPage from '../src/pages/TraceDetailPage.vue';
import TracesPage from '../src/pages/TracesPage.vue';
import UploadPage from '../src/pages/UploadPage.vue';
import { routes } from '../src/router';
import { deferred, demoBackend, detail, mockApi, mountPage, project, span, summary, testRouter, type Call } from './helpers';

// jsdom 没有 canvas：图表换成占位，只验证页面的数据流和链接。
vi.mock('../src/components/EChart.vue', () => ({
  default: defineComponent({ name: 'EChart', render: () => h('div', { class: 'chart-stub' }) }),
}));

const backend = () => demoBackend((method, path, body, query) => mockRequest(method, path, body, query));
const demoProject = (id: string) => mockRequest<Project>('GET', `/projects/${id}`);
const RAG_ONLY = /\/(documents|compare|sync)(\/|$)/;
const ragCalls = (calls: Call[]) => calls.filter((c) => RAG_ONLY.test(c.path)).map((c) => c.path);

beforeEach(() => {
  resetDemoState();
  localStorage.clear();
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('routes', () => {
  const go = async (path: string) => {
    mockApi({});
    const router = createRouter({ history: createMemoryHistory(), routes });
    await router.push(path);
    return router.currentRoute.value;
  };

  it('opens the application centre by default', async () => {
    expect((await go('/')).fullPath).toBe('/projects');
    expect((await go('/kbs?q=orders')).fullPath).toBe('/projects?q=orders');
    expect((await go('/nowhere')).fullPath).toBe('/projects');
  });

  it('keeps old /kb and /p links working, with their query and hash', async () => {
    const old = await go('/kb/kb-1/traces/t-1?span=s2&list=status%3Derror#step');
    expect(old.path).toBe('/projects/kb-1/traces/t-1');
    expect(old.name).toBe('trace');
    expect(old.query).toEqual({ span: 's2', list: 'status=error' });
    expect(old.hash).toBe('#step');
    expect((await go('/p/kb-1/analytics?range=7d')).fullPath).toBe('/projects/kb-1/analytics?range=7d');
    expect((await go('/kb/kb-1')).fullPath).toBe('/projects/kb-1/overview');
    expect((await go('/projects/kb-1')).name).toBe('overview');
    expect((await go('/kb/kb-1/documents')).name).toBe('documents');
    expect((await go('/projects/a/traces/t/eval')).name).toBe('eval');
  });
});

describe('application centre', () => {
  it('lists Agent and RAG applications without asking for RAG sync state', async () => {
    const calls = backend();
    const { wrapper } = await mountPage(ProjectsPage, 'projects', '/projects');
    const ids = wrapper.findAll('[data-app-id]').map((c) => c.attributes('data-app-id'));
    expect(ids).toEqual(expect.arrayContaining(['app-orders', 'app-classify', 'kb-product-docs']));
    expect(ragCalls(calls)).toEqual([]);

    const agent = wrapper.find('[data-app-id="app-orders"]');
    expect(agent.text()).toContain('Agent');
    expect(agent.find('input[type="checkbox"]').exists()).toBe(false);
    expect(wrapper.find('[data-app-id="kb-product-docs"] input[type="checkbox"]').exists()).toBe(true);

    await wrapper.find('[data-action="rag-sync"]').trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.path === '/api/sync/status')).toBe(true);
  });

  it('filters by kind and search, keeping the filter in the URL', async () => {
    backend();
    const { wrapper, router } = await mountPage(ProjectsPage, 'projects', '/projects');
    await wrapper.find('[data-kind="agent"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query.kind).toBe('agent');
    const ids = wrapper.findAll('[data-app-id]').map((c) => c.attributes('data-app-id'));
    expect(ids).toContain('app-orders');
    expect(ids).not.toContain('kb-product-docs');

    await router.push('/projects?q=zzz-no-such-app');
    await flushPromises();
    expect(wrapper.findAll('[data-app-id]')).toHaveLength(0);
    expect(wrapper.find('.empty-stage').exists()).toBe(true);
  });

  it('creates an application from a name alone and lands on Agent upload', async () => {
    const calls = mockApi({
      'GET /api/projects': () => [],
      'POST /api/projects': () => ({ ...project({ id: 'new-1', kbId: null }), stats: undefined }),
    });
    const { wrapper, router } = await mountPage(ProjectsPage, 'projects', '/projects');
    expect(wrapper.find('.empty-stage').exists()).toBe(true);
    await wrapper.find('[data-action="new-app"]').trigger('click');
    await wrapper.find('form[role="dialog"]').trigger('submit');
    expect(wrapper.find('form[role="dialog"] [role="alert"]').exists()).toBe(true);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await wrapper.find('#project-name').setValue('  A very long application name that keeps going and going  ');
    await wrapper.find('form[role="dialog"]').trigger('submit');
    await flushPromises();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'A very long application name that keeps going and going' });
    expect(router.currentRoute.value.fullPath).toBe('/projects/new-1/upload');
  });

  it('shows the load error with a retry', async () => {
    let fail = true;
    mockApi({ 'GET /api/projects': () => { if (fail) throw new Error('database offline'); return []; } });
    const { wrapper } = await mountPage(ProjectsPage, 'projects', '/projects');
    expect(wrapper.find('[role="alert"]').text()).toContain('database offline');
    fail = false;
    await wrapper.find('[role="alert"] button').trigger('click');
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
});

describe('application shell', () => {
  const Probe = defineComponent({
    setup() {
      const { project: current } = useProject();
      return () => h('div', { class: 'probe' }, current.value?.name);
    },
  });
  const open = async (id: string) => {
    const router = testRouter('overview', Probe);
    await router.push(`/projects/${id}/overview`);
    await router.isReady();
    const wrapper = mount(ProjectLayout, { props: { projectId: id }, global: { plugins: [router] }, attachTo: document.body });
    await flushPromises();
    return { wrapper, router };
  };

  it('keeps Documents and Compare out of an Agent application and never calls RAG endpoints', async () => {
    const calls = backend();
    const { wrapper } = await open('app-orders');
    const nav = wrapper.find('nav').text();
    expect(nav).toContain('Overview');
    expect(nav).toContain('Traces');
    expect(nav).toContain('Analytics');
    expect(nav).toContain('Import');
    expect(nav).not.toContain('Documents');
    expect(nav).not.toContain('Compare');
    expect(ragCalls(calls)).toEqual([]);

    await wrapper.setProps({ projectId: 'kb-product-docs' });
    await flushPromises();
    expect(wrapper.find('nav').text()).toContain('Documents');
    expect(wrapper.find('nav').text()).toContain('Compare');
  });

  it('discards a late response from the application that was left', async () => {
    const slow = deferred<Project>();
    const a = project({ id: 'a', name: 'Slow app', kbId: null });
    const b = project({ id: 'b', name: 'Current app', kbId: null });
    mockApi({
      'GET /api/projects': () => [a, b],
      'GET /api/projects/a': () => slow.promise,
      'GET /api/projects/b': () => b,
    });
    const { wrapper } = await open('a');
    expect(wrapper.find('.probe').exists()).toBe(false);
    await wrapper.setProps({ projectId: 'b' });
    await flushPromises();
    expect(wrapper.find('.probe').text()).toBe('Current app');
    slow.resolve(a);
    await flushPromises();
    expect(wrapper.find('.probe').text()).toBe('Current app');
    expect(localStorage.getItem('observe.lastProject')).toBe('b');
  });

  it('switching applications drops the previous filters and selection', async () => {
    backend();
    const { wrapper, router } = await open('app-orders');
    await router.push('/projects/app-orders/overview?source=elpis-agent&name=orders');
    await wrapper.find('#project-switcher').setValue('app-classify');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/projects/app-classify/overview');
  });

  it('reports a missing application and offers a retry', async () => {
    mockApi({ 'GET /api/projects': () => [] });
    const { wrapper } = await open('gone');
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(wrapper.find('.probe').exists()).toBe(false);
  });
});

describe('upload', () => {
  const agentApp = project({ id: 'p1', kbId: null, hasAgent: true, hasRag: false });
  const report = {
    id: 'u1', projectId: 'p1', createdAt: 1, fileCount: 2, created: 1, updated: 1, unchanged: 1, failed: 1,
    files: [
      { fileName: 'runs.jsonl', status: 'partial', recordErrors: ['#3: Invalid record'], traces: [
        { traceId: 'order-root', source: 'elpis-agent', name: 'orders', result: 'created' },
        { traceId: 'order-child', source: 'elpis-agent', name: 'warehouse', result: 'updated' },
        { traceId: 'order-grand', source: 'elpis-agent', name: 'shipping', result: 'unchanged' },
      ] },
      { fileName: 'broken.json', status: 'failed', error: 'Unexpected end of JSON input', traces: [] },
    ],
  };
  const routesFor = () => ({
    'GET /api/projects/p1/uploads': () => [],
    'POST /api/projects/p1/uploads': () => report,
    'GET /api/sync/status': () => ({ dataDir: null, suggestedDataDir: null, lastSyncAt: null, lastReport: null, allowedLocalRoots: [] }),
  });
  const pick = async (wrapper: Awaited<ReturnType<typeof mountPage>>['wrapper'], names: string[]) => {
    const input = wrapper.find('input[type="file"]');
    Object.defineProperty(input.element, 'files', { configurable: true, value: names.map((n) => new File(['{}'], n, { type: 'application/json' })) });
    await input.trigger('change');
    await flushPromises();
  };

  it('opens on Agent import with the privacy notice and no RAG sync request', async () => {
    const calls = mockApi(routesFor());
    const { wrapper } = await mountPage(UploadPage, 'upload', '/projects/p1/upload', agentApp);
    expect(wrapper.find('#upload-tab-agent').attributes('aria-selected')).toBe('true');
    expect(wrapper.find('#upload-tab-rag').attributes('aria-selected')).toBe('false');
    expect(wrapper.find('.privacy').text()).toMatch(/redact|raw/i);
    expect(wrapper.findAll('input[name="timing-mode"]').map((r) => r.attributes('value'))).toEqual(['auto', 'interval', 'legacy-point']);
    expect((wrapper.find('input[name="timing-mode"][value="auto"]').element as HTMLInputElement).checked).toBe(true);
    expect(ragCalls(calls)).toEqual([]);
  });

  it('sends the chosen timing mode and shows the per-file report', async () => {
    const calls = mockApi(routesFor());
    const { wrapper, reloads } = await mountPage(UploadPage, 'upload', '/projects/p1/upload', agentApp);
    await wrapper.find('input[name="timing-mode"][value="interval"]').setValue(true);
    await pick(wrapper, ['runs.jsonl', 'broken.json', 'notes.txt']);

    const post = calls.find((c) => c.method === 'POST')!;
    const form = post.body as FormData;
    expect(form.get('timingMode')).toBe('interval');
    expect(form.getAll('files')).toHaveLength(2);

    expect(wrapper.find('[data-result="created"]').text()).toContain('1');
    expect(wrapper.find('[data-result="updated"]').text()).toContain('1');
    expect(wrapper.find('[data-result="unchanged"]').text()).toContain('1');
    expect(wrapper.find('[data-result="failed"]').text()).toContain('2');
    const result = wrapper.find('.result').text();
    expect(result).toContain('broken.json');
    expect(result).toContain('Unexpected end of JSON input');
    expect(result).toContain('#3: Invalid record');
    expect(reloads.count).toBeGreaterThan(0);
  });

  it('keeps RAG as a separate entry: sync state loads only there and no timing mode is sent', async () => {
    const calls = mockApi(routesFor());
    const { wrapper, router } = await mountPage(UploadPage, 'upload', '/projects/p1/upload', agentApp);
    await wrapper.find('#upload-tab-rag').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query.mode).toBe('rag');
    expect(calls.some((c) => c.path === '/api/sync/status')).toBe(true);
    expect(wrapper.find('input[name="timing-mode"]').exists()).toBe(false);
    await pick(wrapper, ['rag-trace.json']);
    expect((calls.find((c) => c.method === 'POST')!.body as FormData).get('timingMode')).toBeNull();
  });

  it('defaults a RAG-only knowledge base to the RAG entry', async () => {
    mockApi(routesFor());
    const { wrapper } = await mountPage(UploadPage, 'upload', '/projects/p1/upload', project({ hasAgent: false, hasRag: true }));
    expect(wrapper.find('#upload-tab-rag').attributes('aria-selected')).toBe('true');
  });

  it('marks the whole batch as failed when the server rejects the request', async () => {
    mockApi({ ...routesFor(), 'POST /api/projects/p1/uploads': () => { throw Object.assign(new Error('Invalid timingMode'), { status: 400, code: 40001 }); } });
    const { wrapper } = await mountPage(UploadPage, 'upload', '/projects/p1/upload', agentApp);
    await pick(wrapper, ['runs.jsonl']);
    expect(wrapper.find('.result').text()).toContain('Invalid timingMode');
    expect(wrapper.find('[data-result="created"]').text()).toContain('0');
  });
});

describe('overview, analytics and list share one scope', () => {
  const scope = '?range=custom&from=1&to=9999999999999&source=elpis-agent&name=orders';
  const hrefOf = (wrapper: Awaited<ReturnType<typeof mountPage>>['wrapper'], kpi: string) =>
    new URL(wrapper.find(`[data-kpi="${kpi}"]`).element.closest('a')?.getAttribute('href') ?? wrapper.find(`a[data-kpi="${kpi}"]`).attributes('href')!, 'http://x');

  it('sends the same filters to analytics and to the list, and links carry them', async () => {
    const calls = backend();
    const app = await demoProject('app-orders');
    const pages = [OverviewPage, AnalyticsPage] as const;
    const totals: string[] = [];
    for (const [i, page] of pages.entries()) {
      const { wrapper } = await mountPage(page, i === 0 ? 'overview' : 'analytics', `/projects/app-orders/${i === 0 ? 'overview' : 'analytics'}${scope}`, app);
      const call = calls.filter((c) => c.path === '/api/projects/app-orders/analytics').at(-1)!;
      expect(Object.fromEntries(call.query)).toMatchObject({ from: '1', to: '9999999999999', source: 'elpis-agent', name: 'orders' });
      const link = hrefOf(wrapper, 'requests');
      expect(link.pathname).toBe('/projects/app-orders/traces');
      expect(Object.fromEntries(link.searchParams)).toEqual({ range: 'custom', from: '1', to: '9999999999999', source: 'elpis-agent', name: 'orders' });
      expect(hrefOf(wrapper, 'execution-errors').searchParams.get('hasExecutionError')).toBe('true');
      expect(hrefOf(wrapper, 'execution-errors').searchParams.get('hasError')).toBeNull();
      expect(hrefOf(wrapper, 'execution-errors').searchParams.get('name')).toBe('orders');
      totals.push(wrapper.find('[data-kpi="requests"]').text());
      wrapper.unmount();
    }
    expect(totals[0]).toBe(totals[1]);

    const { wrapper } = await mountPage(TracesPage, 'traces', `/projects/app-orders/traces${scope}`, app);
    const listCall = calls.find((c) => c.path === '/api/projects/app-orders/traces')!;
    expect(listCall.query.get('source')).toBe('elpis-agent');
    expect(listCall.query.get('name')).toBe('orders');
    expect(listCall.query.get('from')).toBe('1');
    expect(listCall.query.get('to')).toBe('9999999999999');
    const list = await mockRequest<TraceList>('GET', '/projects/app-orders/traces', undefined, { source: 'elpis-agent', name: 'orders' });
    expect(wrapper.findAll('tbody tr')).toHaveLength(list.total);
    expect(totals[0]).toContain(String(list.total));
    expect(ragCalls(calls)).toEqual([]);
  });

  it('pins a relative range to one absolute window across card, list, detail and back', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const calls = backend();
    const app = await demoProject('app-orders');
    const overview = await mountPage(OverviewPage, 'overview', '/projects/app-orders/overview?range=30d&name=ops', app);
    const sent = calls.filter((c) => c.path === '/api/projects/app-orders/analytics').at(-1)!.query;
    const window = { from: String(now - 30 * 86_400_000), to: String(now) };
    expect({ from: sent.get('from'), to: sent.get('to') }).toEqual(window);
    const card = hrefOf(overview.wrapper, 'execution-errors');
    expect(Object.fromEntries(card.searchParams)).toEqual({ range: 'custom', ...window, name: 'ops', hasExecutionError: 'true' });
    overview.wrapper.unmount();

    // 时间继续走：列表、详情、返回用的仍是卡片当时的窗口
    vi.spyOn(Date, 'now').mockReturnValue(now + 600_000);
    const list = await mountPage(TracesPage, 'traces', card.pathname + card.search, app);
    const listCall = calls.filter((c) => c.path === '/api/projects/app-orders/traces').at(-1)!.query;
    expect({ from: listCall.get('from'), to: listCall.get('to') }).toEqual(window);
    expect(listCall.get('hasExecutionError')).toBe('true');
    expect((list.wrapper.find('[data-filter="hasExecutionError"]').element as HTMLInputElement).checked).toBe(true);
    await list.wrapper.find('tbody tr').trigger('click');
    await flushPromises();
    const back = new URLSearchParams(String(list.router.currentRoute.value.query.list));
    expect(Object.fromEntries(back)).toEqual({ range: 'custom', ...window, name: 'ops', hasExecutionError: 'true' });
  });

  it('pins a relative list range when opening a run, so coming back shows the same rows', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    backend();
    const app = await demoProject('app-orders');
    const { wrapper, router } = await mountPage(TracesPage, 'traces', '/projects/app-orders/traces?range=30d', app);
    await wrapper.find('tbody tr').trigger('click');
    await flushPromises();
    expect(Object.fromEntries(new URLSearchParams(String(router.currentRoute.value.query.list)))).toEqual({
      range: 'custom', from: String(1_800_000_000_000 - 30 * 86_400_000), to: '1800000000000',
    });
  });

  describe('output card', () => {
    // Guardrail 之后仍有输出：4 个根里 3 个有输出，但旧状态只有 2 个 success、1 个 blocked。
    const analyticsWith = async (patch: Record<string, unknown>) => {
      const base = await mockRequest<Analytics>('GET', '/projects/app-orders/analytics');
      return { ...base, summary: { ...base.summary, totalRequests: 4, successCount: 2, blockedCount: 1, successRate: 0.5, outputCount: 3, ...patch } };
    };
    const open = async (page: typeof OverviewPage, name: 'overview' | 'analytics', app: Project, query = '', patch: Record<string, unknown> = {}) => {
      const data = await analyticsWith(patch);
      mockApi({
        [`GET /api/projects/${app.id}/analytics`]: () => data,
        [`GET /api/projects/${app.id}/filters`]: () => ({ names: ['orders', 'ops'], sources: ['elpis-agent', 'elpis-rag'], models: [], firstTraceAt: 1, lastTraceAt: 2 }),
      });
      return mountPage(page, name, `/projects/${app.id}/${name}${query}`, app);
    };
    const agentApp = project({ id: 'p1', kbId: null, hasAgent: true, hasRag: false });
    const mixedApp = project({ id: 'p1', hasAgent: true, hasRag: true });

    for (const [page, name] of [[OverviewPage, 'overview'], [AnalyticsPage, 'analytics']] as const) {
      it(`${name}: an Agent slice uses outputCount / totalRequests and drills down with hasOutput=true`, async () => {
        const { wrapper } = await open(page, name, agentApp);
        const card = wrapper.find('[data-kpi="completed"]');
        expect(card.attributes('data-card')).toBe('output');
        expect(card.text()).toContain('Has final output');
        expect(card.text()).toContain('75.0%');
        expect(card.text()).toContain('3 of 4');
        expect(card.text()).not.toContain('50');
        const link = hrefOf(wrapper, 'completed');
        expect(link.searchParams.get('hasOutput')).toBe('true');
        expect(link.searchParams.get('status')).toBeNull();
      });

      it(`${name}: a mixed application without a source filter names the card by status, not output`, async () => {
        const { wrapper } = await open(page, name, mixedApp);
        const card = wrapper.find('[data-kpi="completed"]');
        expect(card.attributes('data-card')).toBe('status');
        expect(card.text()).toContain('Status: success');
        expect(card.text()).not.toMatch(/output/i);
        expect(card.text()).toContain('50.0%');
        expect(card.text()).toContain('2 of 4');
        const link = hrefOf(wrapper, 'completed');
        expect(link.searchParams.get('status')).toBe('success');
        expect(link.searchParams.get('hasOutput')).toBeNull();
        wrapper.unmount();

        // 切到 Agent 来源后才是输出卡，并保留来源筛选
        const sliced = await open(page, name, mixedApp, '?source=elpis-agent');
        expect(sliced.wrapper.find('[data-kpi="completed"]').attributes('data-card')).toBe('output');
        expect(Object.fromEntries(hrefOf(sliced.wrapper, 'completed').searchParams)).toEqual({ source: 'elpis-agent', hasOutput: 'true' });
      });

      it(`${name}: falls back to the status card only when an old server sends no outputCount`, async () => {
        const { wrapper } = await open(page, name, agentApp, '', { outputCount: undefined });
        const card = wrapper.find('[data-kpi="completed"]');
        expect(card.attributes('data-card')).toBe('status');
        expect(card.text()).toContain('Status: success');
        expect(hrefOf(wrapper, 'completed').searchParams.get('status')).toBe('success');
      });

      it(`${name}: the by-name column is named after the status it actually shows`, async () => {
        const { wrapper } = await open(page, name, agentApp);
        expect(wrapper.find('[data-col="name-status"]').text()).toBe('Status: success');
      });
    }

    it('shows 0% rather than a dash when no run has an output, and a dash when there are no requests', async () => {
      const none = await open(OverviewPage, 'overview', agentApp, '', { outputCount: 0 });
      expect(none.wrapper.find('[data-kpi="completed"]').text()).toContain('0.0%');
      none.wrapper.unmount();
      const empty = await open(OverviewPage, 'overview', agentApp, '', { outputCount: 0, totalRequests: 0, successCount: 0 });
      expect(empty.wrapper.find('[data-kpi="completed"]').exists() ? empty.wrapper.find('[data-kpi="completed"]').text() : '—').not.toContain('%');
    });
  });

  it('shows output and execution failures as separate numbers for an Agent application', async () => {
    backend();
    const app = await demoProject('app-orders');
    const { wrapper } = await mountPage(OverviewPage, 'overview', '/projects/app-orders/overview', app);
    expect(wrapper.find('[data-kpi="completed"]').exists()).toBe(true);
    expect(wrapper.find('[data-kpi="execution-errors"]').exists()).toBe(true);
    expect(wrapper.find('[data-kpi="run-errors"]').exists()).toBe(true);
    expect(wrapper.find('[data-kpi="top1"]').exists()).toBe(false);
    expect(wrapper.find('[data-kpi="zero-hit"]').exists()).toBe(false);
    expect(wrapper.find('[data-table="names"]').text()).toContain('orders');
  });

  it('keeps retrieval quality for a RAG knowledge base', async () => {
    backend();
    const kb = await demoProject('kb-product-docs');
    const { wrapper } = await mountPage(OverviewPage, 'overview', '/projects/kb-product-docs/overview', kb);
    expect(wrapper.find('[data-kpi="top1"]').exists()).toBe(true);
    expect(wrapper.find('[data-kpi="zero-hit"]').exists()).toBe(true);
    expect(wrapper.find('[data-kpi="execution-errors"]').exists()).toBe(false);
  });

  it('shows "no usage" instead of zero tokens and zero cost', async () => {
    backend();
    const app = await demoProject('app-classify');
    const { wrapper } = await mountPage(OverviewPage, 'overview', '/projects/app-classify/overview', app);
    expect(wrapper.find('[data-kpi="tokens"]').text()).not.toMatch(/(^|\D)0(\D|$)/);
    expect(wrapper.find('[data-kpi="cost"]').text()).not.toContain('$0');
    wrapper.unmount();
    const analytics = await mountPage(AnalyticsPage, 'analytics', '/projects/app-classify/analytics', app);
    expect(analytics.wrapper.find('[data-usage="status"]').text()).toBe('No usage recorded');
    expect(analytics.wrapper.find('[data-section="execution"]').exists()).toBe(true);
  });

  it('offers Agent upload first on an empty application, with RAG as a separate entry', async () => {
    backend();
    const created = await mockRequest<Project>('POST', '/projects', { name: 'Empty' });
    const app = await demoProject(created.id);
    const { wrapper } = await mountPage(OverviewPage, 'overview', `/projects/${app.id}/overview`, app);
    const links = wrapper.find('[data-state="empty"]').findAll('a').map((a) => a.attributes('href'));
    expect(links).toEqual([`/projects/${app.id}/upload?mode=agent`, `/projects/${app.id}/upload?mode=rag`]);
  });
});

describe('cost and usage wording', () => {
  const agentApp = project({ id: 'p1', kbId: null, hasAgent: true, hasRag: false });
  const ragKb = project({ id: 'p1', hasAgent: false, hasRag: true });
  const unknown = { amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens: 88, assumedModel: false };
  const zero = { amount: 0, status: 'complete', pricedTokens: 0, unpricedTokens: 0, assumedModel: false };
  const none = { amount: null, status: 'no_usage', pricedTokens: 0, unpricedTokens: 0, assumedModel: false };
  const cases = {
    // 已配价，但记录里只有 totalTokens: 88
    totalOnly: { inputTokens: null, outputTokens: null, totalTokens: 88, tracesWithUsage: 1, cost: unknown, usageStatus: 'complete' },
    // 有拆分、没配价
    unpriced: { inputTokens: 60, outputTokens: 28, totalTokens: 88, tracesWithUsage: 1, cost: unknown, usageStatus: 'complete' },
    // 完整记录的 0 + 0
    zero: { inputTokens: 0, outputTokens: 0, totalTokens: 0, tracesWithUsage: 1, cost: zero, usageStatus: 'complete' },
    // 完全没有记录用量
    missing: { inputTokens: null, outputTokens: null, totalTokens: null, tracesWithUsage: 0, cost: none, usageStatus: 'unknown' },
  };
  const open = async (page: typeof OverviewPage, name: 'overview' | 'analytics', patch: Record<string, unknown>, app = agentApp) => {
    const base = await mockRequest<Analytics>('GET', '/projects/app-classify/analytics');
    const data = {
      ...base,
      summary: { ...base.summary, ...patch },
      series: base.series.map((p) => ({ ...p, inputTokens: 0, outputTokens: 0, totalTokens: 0, cost: (patch.cost as { amount: number | null }).amount })),
    };
    mockApi({
      'GET /api/projects/p1/analytics': () => data,
      'GET /api/projects/p1/filters': () => ({ names: [], sources: [], models: [], firstTraceAt: 1, lastTraceAt: 2 }),
    });
    return (await mountPage(page, name, `/projects/p1/${name}`, app)).wrapper;
  };

  for (const [page, name] of [[OverviewPage, 'overview'], [AnalyticsPage, 'analytics']] as const) {
    it(`${name}: a total without the input/output split is explained as such, not as a missing price`, async () => {
      const wrapper = await open(page, name, cases.totalOnly);
      const notice = wrapper.find('[data-notice="cost"]');
      expect(notice.attributes('data-reason')).toBe('no-split');
      expect(notice.text()).toMatch(/input\/output split/);
      expect(notice.text()).toMatch(/even with a configured price/);
      expect(notice.find('a').exists()).toBe(false);
      expect(wrapper.text()).toContain('No input/output split recorded');
      expect(wrapper.text()).not.toContain('No model price configured');
    });

    it(`${name}: usage with a split but no price still points to Settings`, async () => {
      const wrapper = await open(page, name, cases.unpriced);
      const notice = wrapper.find('[data-notice="cost"]');
      expect(notice.attributes('data-reason')).toBeUndefined();
      expect(notice.text()).toMatch(/no price configured/);
      expect(notice.find('a').attributes('href')).toBe('/projects/p1/settings');
    });

    it(`${name}: recorded zero usage renders the token chart instead of "no usage"`, async () => {
      const wrapper = await open(page, name, cases.zero);
      expect(wrapper.find('[data-chart="tokens"]').attributes('data-empty')).toBe('false');
      expect(wrapper.find('[data-notice="cost"]').exists()).toBe(false);
      expect(wrapper.text()).toContain('$0');
      wrapper.unmount();

      const missing = await open(page, name, cases.missing);
      expect(missing.find('[data-chart="tokens"]').attributes('data-empty')).toBe('true');
      expect(missing.text()).not.toContain('$0');
    });
  }

  it('overview: zero usage shows 0 tokens and $0 side by side', async () => {
    const wrapper = await open(OverviewPage, 'overview', cases.zero);
    expect(wrapper.find('[data-kpi="tokens"]').text()).toMatch(/(^|\D)0(\D|$)/);
    expect(wrapper.find('[data-kpi="cost"]').text()).toContain('$0');
  });

  it('analytics: a computed $0 cost renders the cost chart; an unknown cost does not', async () => {
    const wrapper = await open(AnalyticsPage, 'analytics', cases.zero);
    expect(wrapper.find('[data-chart="cost"]').attributes('data-empty')).toBe('false');
    wrapper.unmount();
    const unknownCost = await open(AnalyticsPage, 'analytics', cases.totalOnly);
    expect(unknownCost.find('[data-chart="cost"]').attributes('data-empty')).toBe('true');
  });

  it('keeps the RAG overview wording and the Settings link for an unpriced knowledge base', async () => {
    const wrapper = await open(OverviewPage, 'overview', cases.unpriced, ragKb);
    expect(wrapper.find('[data-kpi="cost"]').text()).toContain('Unknown');
    expect(wrapper.find('[data-notice="cost"] a').exists()).toBe(true);
    expect(wrapper.find('[data-chart="tokens"]').attributes('data-empty')).toBe('false');
  });

  it('list and detail explain the same total-only usage on the run and on the step', async () => {
    const step = span({ spanId: 's1', type: 'plan', category: 'llm', model: 'qa-model', inputTokens: null, outputTokens: null, totalTokens: 88, cost: unknown as never });
    const run = detail([step], { traceId: 'r1', inputTokens: null, outputTokens: null, totalTokens: 88, cost: unknown as never });
    mockApi({
      'GET /api/projects/p1/traces/r1': () => run,
      'GET /api/projects/p1/filters': () => ({ names: [], sources: [], models: [], firstTraceAt: 1, lastTraceAt: 2 }),
      'GET /api/projects/p1/traces': () => ({ items: [run], total: 1, page: 1, pageSize: 25, currency: 'USD' }),
    });
    const page = await mountPage(TraceDetailPage, 'trace', '/projects/p1/traces/r1?span=s1');
    const costs = page.wrapper.findAll('.cost[data-reason="no-split"]');
    expect(costs.length).toBe(2);
    for (const c of costs) {
      expect(c.text()).toBe('Unknown');
      expect(c.attributes('title')).toMatch(/input\/output split/);
      expect(c.attributes('title')).not.toMatch(/no price configured/);
    }
    page.wrapper.unmount();
    const list = await mountPage(TracesPage, 'traces', '/projects/p1/traces');
    expect(list.wrapper.find('tbody .cost').attributes('data-reason')).toBe('no-split');
  });
});

describe('trace list filters', () => {
  const filters = { names: ['orders', 'ops'], sources: ['elpis-agent', 'elpis-rag'], models: ['demo-model'], firstTraceAt: 1, lastTraceAt: 2 };
  const blocked = summary({ traceId: 'g1', status: 'blocked' as never, hasOutput: true, executionErrors: 0, blockedSteps: 1, retries: 0, coverage: 'complete' });
  const routesFor = () => ({
    'GET /api/projects/p1/filters': () => filters,
    'GET /api/projects/p1/traces': () => ({ items: [blocked], total: 1, page: 1, pageSize: 25, currency: 'USD' }),
  });

  it('sends hasOutput to the API, shows a blocked run that still has output, and keeps the filter in the back link', async () => {
    const calls = mockApi(routesFor());
    const { wrapper, router } = await mountPage(TracesPage, 'traces', '/projects/p1/traces?hasOutput=true&source=elpis-agent');
    const query = calls.find((c) => c.path === '/api/projects/p1/traces')!.query;
    expect(query.get('hasOutput')).toBe('true');
    expect(query.get('status')).toBeNull();
    expect((wrapper.find('[data-filter="hasOutput"]').element as HTMLInputElement).checked).toBe(true);
    const row = wrapper.find('tbody tr');
    expect(row.text()).toContain('Blocked');
    expect(row.find('[data-evidence="output"]').text()).toBe('Has output');

    await row.trigger('click');
    await flushPromises();
    expect(Object.fromEntries(new URLSearchParams(String(router.currentRoute.value.query.list)))).toEqual({ hasOutput: 'true', source: 'elpis-agent' });
  });

  it('toggles hasOutput from the toolbar and resets paging', async () => {
    const calls = mockApi(routesFor());
    const { wrapper, router } = await mountPage(TracesPage, 'traces', '/projects/p1/traces?page=3');
    await wrapper.find('[data-filter="hasOutput"]').setValue(true);
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ hasOutput: 'true' });
    expect(calls.filter((c) => c.path === '/api/projects/p1/traces').at(-1)!.query.get('page')).toBe('1');
    await wrapper.find('[data-filter="hasOutput"]').setValue(false);
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({});
  });

  it('keeps every filter reachable and labelled on a 375px screen', async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    window.dispatchEvent(new Event('resize'));
    try {
      const calls = mockApi(routesFor());
      const { wrapper, router } = await mountPage(TracesPage, 'traces', '/projects/p1/traces');
      const bar = wrapper.find('.filters');
      // 工具栏是可换行的 flex 行：控件按行折叠，而不是横向溢出
      expect(bar.classes()).toEqual(expect.arrayContaining(['row', 'wrap']));
      const controls = bar.findAll('input, select, button');
      expect(controls.length).toBeGreaterThanOrEqual(8);
      for (const control of controls) {
        expect(control.attributes('disabled')).toBeUndefined();
        const named = control.attributes('aria-label') || control.text() || control.element.closest('label')?.textContent?.trim();
        expect(named, control.html()).toBeTruthy();
      }
      for (const key of ['hasError', 'hasExecutionError', 'hasOutput', 'includeChildren']) {
        expect(bar.find(`[data-filter="${key}"]`).exists(), key).toBe(true);
      }
      await bar.find('select[aria-label="Status"]').setValue('blocked');
      await flushPromises();
      await bar.find('select[aria-label="Source"]').setValue('elpis-agent');
      await flushPromises();
      await bar.find('[data-filter="hasOutput"]').setValue(true);
      await flushPromises();
      expect(router.currentRoute.value.query).toEqual({ status: 'blocked', source: 'elpis-agent', hasOutput: 'true' });
      const last = calls.filter((c) => c.path === '/api/projects/p1/traces').at(-1)!.query;
      expect([last.get('status'), last.get('source'), last.get('hasOutput')]).toEqual(['blocked', 'elpis-agent', 'true']);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    }
  });

  it('ships narrow-screen rules for the list toolbar, the scope filters and the range picker', () => {
    const narrow = (file: string) => {
      const css = readFileSync(file, 'utf8').split('<style')[1] ?? '';
      const at = css.indexOf('@media (max-width: 760px)');
      expect(at, file).toBeGreaterThan(-1);
      return css.slice(at);
    };
    expect(narrow('src/pages/TracesPage.vue')).toMatch(/\.search\s*\{[^}]*width: 100%/);
    expect(narrow('src/pages/TracesPage.vue')).toMatch(/\.filters \.select\s*\{[^}]*min-width: 0/);
    expect(narrow('src/components/ScopeFilters.vue')).toMatch(/\.scope \.select\s*\{[^}]*min-width: 0/);
    expect(narrow('src/components/RangePicker.vue')).toMatch(/\.seg\s*\{[^}]*overflow-x: auto/);
  });
});

describe('trace list evidence', () => {
  it('shows output and execution failures side by side, and passes the filters to the detail link', async () => {
    const items = [
      summary({ traceId: 'r1', hasOutput: true, executionErrors: 2, blockedSteps: 1, retries: 1, coverage: 'missing', errorCount: 2, usageStatus: 'partial' }),
      summary({ traceId: 'r2', status: 'incomplete', hasOutput: false, executionErrors: 0, blockedSteps: 0, retries: 0, coverage: 'complete', totalTokens: null, inputTokens: null, outputTokens: null }),
    ];
    mockApi({
      'GET /api/projects/p1/filters': () => ({ names: ['studio-supervisor'], sources: ['elpis-agent'], models: [], firstTraceAt: 1, lastTraceAt: 2 }),
      'GET /api/projects/p1/traces': () => ({ items, total: 2, page: 1, pageSize: 25, currency: 'USD' }),
    });
    const { wrapper, router } = await mountPage(TracesPage, 'traces', '/projects/p1/traces?status=success&name=studio-supervisor');
    const [first, second] = wrapper.findAll('tbody tr');
    expect(first!.text()).toContain('Success');
    expect(first!.find('[data-evidence="output"]').text()).toBe('Has output');
    expect(first!.find('[data-evidence="failed"]').text()).toContain('2');
    expect(first!.find('[data-evidence="blocked"]').exists()).toBe(true);
    expect(first!.find('[data-evidence="retries"]').exists()).toBe(true);
    expect(first!.find('[data-evidence="coverage"]').exists()).toBe(true);
    expect(second!.find('[data-evidence="output"]').text()).toBe('No output');
    expect(second!.find('[data-evidence="failed"]').exists()).toBe(false);

    await first!.trigger('click');
    await flushPromises();
    const route = router.currentRoute.value;
    expect(route.path).toBe('/projects/p1/traces/r1');
    expect(Object.fromEntries(new URLSearchParams(String(route.query.list)))).toEqual({ status: 'success', name: 'studio-supervisor' });
  });
});

describe('trace detail', () => {
  const list = encodeURIComponent('status=success&name=ops&page=2');
  const openDemo = async (projectId: string, traceId: string, query = '') => {
    const calls = backend();
    const app = await demoProject(projectId);
    const mounted = await mountPage(TraceDetailPage, 'trace', `/projects/${projectId}/traces/${traceId}${query}`, app);
    return { ...mounted, calls };
  };

  it('says "has output" and "failed steps" separately for a run that failed then retried', async () => {
    const { wrapper } = await openDemo('app-orders', 'ops-retry', `?list=${list}`);
    expect(wrapper.find('[data-metric="output"]').text()).toContain('Has output');
    expect(wrapper.find('[data-metric="execution"]').text()).toMatch(/1 failed/);
    expect(wrapper.find('[data-notice="output-with-failures"]').exists()).toBe(true);
    expect(wrapper.find('[data-tag="timing-mode"]').exists()).toBe(true);
    expect(wrapper.findAll('.row[data-span-id] .mark.retry').length).toBeGreaterThan(0);

    const back = new URL(wrapper.find('[data-link="back-to-list"]').attributes('href')!, 'http://x');
    expect(back.pathname).toBe('/projects/app-orders/traces');
    expect(Object.fromEntries(back.searchParams)).toEqual({ status: 'success', name: 'ops', page: '2' });
  });

  it('shows where a step duration comes from, and MCP / Sandbox only with evidence', async () => {
    const parallel = await mockRequest<TraceDetail>('GET', '/projects/app-orders/traces/ops-parallel');
    const sandbox = parallel.spans.find((s) => s.sandbox)!;
    const { wrapper, router } = await openDemo('app-orders', 'ops-parallel', `?span=${sandbox.spanId}`);
    const pane = wrapper.find('.pane.right');
    expect(pane.find('[data-evidence="sandbox"]').text()).toContain(sandbox.sandbox!.executionId);
    expect(pane.find('[data-evidence="execution"]').exists()).toBe(true);
    expect(pane.find('[data-evidence="timing"]').text()).toMatch(/measured/i);

    const plain = parallel.spans.find((s) => !s.sandbox && !s.mcp && s.type === 'tool')!;
    await router.replace({ query: { span: plain.spanId } });
    await flushPromises();
    expect(wrapper.find('.pane.right [data-evidence="sandbox"]').exists()).toBe(false);
    expect(wrapper.find('.pane.right [data-evidence="mcp"]').exists()).toBe(false);

    const point = await mockRequest<TraceDetail>('GET', '/projects/app-orders/traces/ops-legacy-point');
    const inferred = point.spans.find((s) => s.timing === 'inferred')!;
    wrapper.unmount();
    const other = await openDemo('app-orders', 'ops-legacy-point', `?span=${inferred.spanId}`);
    expect(other.wrapper.find(`[data-span-id="${inferred.spanId}"] .col-dur`).text()).toMatch(/^~/);
    expect(other.wrapper.find('.pane.right [data-evidence="timing"]').text()).toMatch(/estimated|inferred/i);
  });

  it('jumps into the delegated run and back to the parent, keeping the list filters', async () => {
    const { wrapper, router } = await openDemo('app-orders', 'order-root', `?list=${list}&span=x`);
    await wrapper.find('[data-action="open-child"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/projects/app-orders/traces/order-child');
    expect(router.currentRoute.value.query).toEqual({ list: 'status=success&name=ops&page=2' });
    expect(wrapper.find('h1').text()).toBe('warehouse');

    const parent = wrapper.find('[data-link="parent-run"]');
    expect(parent.text()).toContain('order-root');
    expect(parent.attributes('href')).toContain('/projects/app-orders/traces/order-root?list=');
    expect(wrapper.find('[data-action="prepare-eval"]').exists()).toBe(false);
  });

  it('flags a delegation whose child run was not imported instead of linking to nothing', async () => {
    const { wrapper } = await openDemo('app-orders', 'ops-missing-child');
    expect(wrapper.find('[data-notice="coverage"]').exists()).toBe(true);
    expect(wrapper.find('[data-action="open-child"]').exists()).toBe(false);
    expect(wrapper.find('.mark.missing').exists()).toBe(true);
  });

  it('shows the parent ID with "not imported" instead of a dead link when the parent file is absent', async () => {
    const orphan = detail([], { traceId: 'c1', name: 'shipping', parentTraceId: 'missing-parent', parentTraceAvailable: false });
    mockApi({ 'GET /api/projects/p1/traces/c1': () => orphan });
    const { wrapper } = await mountPage(TraceDetailPage, 'trace', '/projects/p1/traces/c1');
    expect(wrapper.find('[data-link="parent-run"]').exists()).toBe(false);
    expect(wrapper.find('[data-link="parent"]').exists()).toBe(false);
    const crumb = wrapper.find('.crumbs [data-parent="missing"]');
    expect(crumb.text()).toContain('missing-parent');
    expect(crumb.text()).toContain('not imported');
    expect(wrapper.find('.pane.right [data-parent="missing"]').text()).toContain('missing-parent');
    expect(wrapper.findAll('a').some((a) => (a.attributes('href') ?? '').includes('missing-parent'))).toBe(false);
    expect(wrapper.find('[data-action="prepare-eval"]').exists()).toBe(false);
  });

  it('shows missing usage as not recorded, never as zero', async () => {
    const { wrapper } = await openDemo('app-classify', 'order-root');
    const metrics = wrapper.find('.metrics').text();
    expect(metrics).not.toContain('$0');
    expect(metrics).toContain('—');
    expect(wrapper.find('[data-action="prepare-eval"]').exists()).toBe(true);
  });

  it('drops a late response after moving to another run', async () => {
    const slow = deferred<TraceDetail>();
    mockApi({
      'GET /api/projects/p1/traces/slow': () => slow.promise,
      'GET /api/projects/p1/traces/fast': () => detail([], { traceId: 'fast', name: 'fast-run' }),
    });
    const { wrapper, router } = await mountPage(TraceDetailPage, 'trace', '/projects/p1/traces/slow');
    await router.push('/projects/p1/traces/fast');
    await flushPromises();
    expect(wrapper.find('h1').text()).toBe('fast-run');
    slow.resolve(detail([], { traceId: 'slow', name: 'slow-run' }));
    await flushPromises();
    expect(wrapper.find('h1').text()).toBe('fast-run');
  });
});

describe('manual Eval hand-off', () => {
  const downloads: string[] = [];
  beforeEach(() => {
    downloads.length = 0;
    URL.createObjectURL = vi.fn(() => 'blob:eval');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
  });
  const open = async (traceId = 'order-root') => {
    const calls = backend();
    const app = await demoProject('app-orders');
    const mounted = await mountPage(EvalPage, 'eval', `/projects/app-orders/traces/${traceId}/eval`, app);
    return { ...mounted, calls };
  };
  const fill = async (wrapper: Awaited<ReturnType<typeof open>>['wrapper']) => {
    await wrapper.find('#eval-suite').setValue('shipping');
    await wrapper.find('#eval-variant').setValue('before');
    await wrapper.find('#eval-caseId').setValue('shipping-1');
    await wrapper.find('#eval-input').setValue('Look up a synthetic order');
    await wrapper.find('#eval-stepsCalled').setValue('lookup_order');
  };
  const generate = async (wrapper: Awaited<ReturnType<typeof open>>['wrapper']) => {
    await wrapper.find('form').trigger('submit');
    await flushPromises();
  };
  const batch = (wrapper: Awaited<ReturnType<typeof open>>['wrapper']) => JSON.parse(wrapper.find('[data-json="batch"]').text());

  it('starts empty: nothing from the run is pre-filled', async () => {
    const { wrapper, calls } = await open();
    for (const id of ['suite', 'variant', 'caseId', 'input', 'stepsCalled']) {
      expect((wrapper.find(`#eval-${id}`).element as HTMLInputElement).value).toBe('');
    }
    expect(wrapper.find('[data-state="idle"]').exists()).toBe(true);
    await generate(wrapper);
    expect(calls.some((c) => c.path.endsWith('/eval-preview'))).toBe(false);
    expect(wrapper.find('#eval-suite').attributes('aria-invalid')).toBe('true');
  });

  it('previews, requires confirmation, then downloads the batch and the origin separately', async () => {
    const { wrapper, calls } = await open();
    await fill(wrapper);
    await generate(wrapper);

    const post = calls.find((c) => c.path.endsWith('/eval-preview'))!;
    expect(post.body).toEqual({
      suite: 'shipping', variant: { label: 'before' }, caseId: 'shipping-1', input: 'Look up a synthetic order',
      assert: { stepsCalled: ['lookup_order'] },
    });
    expect(batch(wrapper).observations[0].steps[0]).toEqual({ type: 'plan' });
    expect(JSON.parse(wrapper.find('[data-json="origin"]').text())).toEqual({
      projectId: 'app-orders', runId: 'order-root', suite: 'shipping', variant: { label: 'before' }, caseId: 'shipping-1',
    });

    const batchBtn = wrapper.find('[data-action="download-batch"]');
    const originBtn = wrapper.find('[data-action="download-origin"]');
    expect(batchBtn.attributes('disabled')).toBeDefined();
    await batchBtn.trigger('click');
    expect(downloads).toEqual([]);

    await wrapper.find('[data-field="confirm"]').setValue(true);
    expect(batchBtn.attributes('disabled')).toBeUndefined();
    await batchBtn.trigger('click');
    await originBtn.trigger('click');
    expect(downloads).toEqual(['eval-batch.shipping.before.shipping-1.json', 'eval-origin.shipping.before.shipping-1.json']);
  });

  it('invalidates the preview and the confirmation as soon as the form is edited', async () => {
    const { wrapper } = await open();
    await fill(wrapper);
    await generate(wrapper);
    await wrapper.find('[data-field="confirm"]').setValue(true);
    await wrapper.find('#eval-variant').setValue('after');
    expect(wrapper.find('[data-json="batch"]').exists()).toBe(false);
    expect(wrapper.find('[data-state="outdated"]').exists()).toBe(true);
    expect(wrapper.find('[data-action="download-batch"]').exists()).toBe(false);

    await generate(wrapper);
    expect(batch(wrapper).variant).toEqual({ label: 'after' });
    expect((wrapper.find('[data-field="confirm"]').element as HTMLInputElement).checked).toBe(false);
    expect(wrapper.find('[data-action="download-batch"]').attributes('disabled')).toBeDefined();
  });

  it('keeps a missing output apart from an explicitly empty one', async () => {
    const { wrapper } = await open();
    await fill(wrapper);
    await generate(wrapper);
    expect('output' in batch(wrapper).observations[0]).toBe(false);
    expect(wrapper.find('[data-state="warnings"]').exists()).toBe(true);
    const missingLabel = wrapper.find('[data-state="output"]').text();

    await wrapper.find('[data-field="includeOutput"]').setValue(true);
    await generate(wrapper);
    expect(batch(wrapper).observations[0].output).toBe('');
    expect(wrapper.find('[data-state="output"]').text()).not.toBe(missingLabel);

    await wrapper.find('#eval-output').setValue('Shipped');
    await generate(wrapper);
    expect(batch(wrapper).observations[0].output).toBe('Shipped');
  });

  it('shows the server rejection and keeps downloads unavailable', async () => {
    const { wrapper } = await open();
    await fill(wrapper);
    await wrapper.find('#eval-caseId').setValue('order-root');
    await generate(wrapper);
    expect(wrapper.find('[data-json="batch"]').exists()).toBe(false);
    expect(wrapper.find('[data-action="download-batch"]').exists()).toBe(false);
    expect(wrapper.find('#eval-caseId').attributes('aria-invalid') === 'true' || wrapper.find('[data-state="preview-error"]').exists()).toBe(true);
  });

  it('is only offered for an Agent root run', async () => {
    const { wrapper } = await open('order-child');
    expect(wrapper.find('[data-state="ineligible"]').exists()).toBe(true);
    expect(wrapper.find('form').exists()).toBe(false);
  });
});
