import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TraceDetailPage from '../src/pages/TraceDetailPage.vue';
import TracesPage from '../src/pages/TracesPage.vue';
import { cost, detail, mockApi, mountPage, span, summary } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('TracesPage', () => {
  const filters = { names: ['studio-supervisor', 'chat'], sources: ['elpis-agent', 'elpis-rag'], models: ['qwen-plus'], firstTraceAt: 1, lastTraceAt: 2 };
  const items = [
    summary({ traceId: 'run-1', errorCount: 2 }),
    summary({ traceId: 'rag-1', source: 'elpis-rag', name: 'chat', kind: 'chat', status: 'error', models: ['qwen-plus'], totalTokens: 900, cost: cost({ status: 'complete', amount: 0.0021, pricedTokens: 900 }) }),
    summary({ traceId: 'run-2', status: 'incomplete', totalTokens: null, inputTokens: null, outputTokens: null, cost: cost({ status: 'no_usage' }) }),
  ];
  const routes = {
    'GET /api/projects/p1/filters': () => filters,
    'GET /api/projects/p1/traces': () => ({ items, total: 3, page: 1, pageSize: 25, currency: 'USD' }),
  };

  it('renders rows from the API, with unknown cost and missing tokens shown as such', async () => {
    mockApi(routes);
    const { wrapper } = await mountPage(TracesPage, '/p/p1/traces', '/p/:projectId/traces');
    const rows = wrapper.findAll('tbody tr');
    expect(rows).toHaveLength(3);

    expect(rows[0]!.text()).toContain('studio-supervisor');
    expect(rows[0]!.text()).toContain('run-1');
    expect(rows[0]!.text()).toContain('Success');
    expect(rows[0]!.text()).toContain('2 failed steps');
    expect(rows[0]!.text()).toContain('5.00 s');
    expect(rows[0]!.text()).toContain('1,700');
    expect(rows[0]!.find('.cost').text()).toBe('Unknown');

    expect(rows[1]!.text()).toContain('Error');
    expect(rows[1]!.text()).toContain('qwen-plus');
    expect(rows[1]!.find('.cost').text()).toBe('$0.00210');

    expect(rows[2]!.text()).toContain('Incomplete');
    expect(rows[2]!.find('.cost').text()).toBe('—');

    expect(wrapper.find('select[aria-label="Name"]').findAll('option').map((o) => o.text())).toEqual(['All names', 'studio-supervisor', 'chat']);
    expect(wrapper.find('select[aria-label="Model"]').findAll('option').map((o) => o.text())).toEqual(['All models', 'qwen-plus']);
  });

  it('sends filters, sorting and paging from the URL to the API', async () => {
    const calls = mockApi(routes);
    await mountPage(TracesPage, '/p/p1/traces?status=error&model=qwen-plus&hasError=true&sort=durationMs&order=asc&page=2&q=年假', '/p/:projectId/traces');
    const query = calls.find((c) => c.path === '/api/projects/p1/traces')!.query;
    expect(Object.fromEntries(query)).toEqual({
      q: '年假', status: 'error', model: 'qwen-plus', hasError: 'true', sort: 'durationMs', order: 'asc', page: '2', pageSize: '25',
    });
  });

  it('refetches when a filter changes and resets to the first page', async () => {
    const calls = mockApi(routes);
    const { wrapper, router } = await mountPage(TracesPage, '/p/p1/traces?page=3', '/p/:projectId/traces');
    await wrapper.find('select[aria-label="Status"]').setValue('error');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ status: 'error' });
    const last = calls.filter((c) => c.path === '/api/projects/p1/traces').at(-1)!.query;
    expect(last.get('status')).toBe('error');
    expect(last.get('page')).toBe('1');
  });

  it('opens the trace when a row is clicked', async () => {
    mockApi(routes);
    const { wrapper, router } = await mountPage(TracesPage, '/p/p1/traces', '/p/:projectId/traces');
    await wrapper.findAll('tbody tr')[1]!.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/kb/p1/traces/rag-1');
  });

  it('shows the API error instead of an empty table', async () => {
    mockApi({ ...routes, 'GET /api/projects/p1/traces': () => { throw new Error('数据库不可用'); } });
    const { wrapper } = await mountPage(TracesPage, '/p/p1/traces', '/p/:projectId/traces');
    expect(wrapper.find('.alert').text()).toContain('数据库不可用');
    expect(wrapper.findAll('tbody tr')).toHaveLength(0);
  });
});

describe('TraceDetailPage', () => {
  const trace = detail(
    [
      span({ spanId: 's1', seq: 0, name: 'Retrieval', type: 'Retrieval', category: 'retrieval', startedAt: 1000, endedAt: 1500, durationMs: 500, elapsedMs: 500,
        input: { query: '年假有几天' },
        output: { hits: [{ chunkId: 'c1', documentId: 'd1', documentName: '员工手册.pdf', content: '年假 15 天', score: 0.91, page: 3 }] } }),
      span({ spanId: 's2', seq: 1, name: 'Prompt Construction', type: 'Prompt Construction', category: 'prompt', startedAt: 1500, endedAt: 1510, durationMs: 10, elapsedMs: 10, output: { redacted: true } }),
      span({ spanId: 's3', seq: 2, name: 'LLM Generation', type: 'LLM Generation', category: 'llm', status: 'error', startedAt: 1510, endedAt: 6000, durationMs: 4490, elapsedMs: 4490,
        model: 'qwen-plus', inputTokens: 1400, outputTokens: 300, totalTokens: 1700, cost: cost({ status: 'unknown', unpricedTokens: 1700 }),
        errorCode: 'LLM_TIMEOUT', errorMessage: '模型调用超时' }),
    ],
    { traceId: 'rag-1', source: 'elpis-rag', name: 'chat', kind: 'chat', status: 'error', models: ['qwen-plus'] },
  );
  const routes = { 'GET /api/projects/p1/traces/rag-1': () => trace };
  const open = (query = '') => mountPage(TraceDetailPage, `/p/p1/traces/rag-1${query}`, '/p/:projectId/traces/:traceId');

  it('shows the trace summary and its execution tree', async () => {
    mockApi(routes);
    const { wrapper } = await open();
    expect(wrapper.find('h1').text()).toBe('chat');
    const metrics = wrapper.find('.metrics').text();
    expect(metrics).toContain('5.00 s');
    expect(metrics).toContain('1,700');
    expect(metrics).toContain('1,400 in · 300 out');
    expect(metrics).toContain('Unknown');
    expect(metrics).toContain('1 failed');
    expect(wrapper.findAll('.row[data-span-id]').map((r) => r.attributes('data-span-id'))).toEqual(['s1', 's2', 's3']);
    expect(wrapper.find('.pane.right').text()).toContain('匹配度 82 分');
  });

  it('jumps to the first failed step and shows its error, model and usage', async () => {
    mockApi(routes);
    const { wrapper, router } = await open();
    await wrapper.find('.metrics .link.err').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query.span).toBe('s3');
    const pane = wrapper.find('.pane.right');
    expect(pane.find('h2').text()).toBe('LLM Generation');
    expect(pane.find('.error-box').text()).toContain('LLM_TIMEOUT');
    expect(pane.find('.error-box').text()).toContain('模型调用超时');
    expect(pane.text()).toContain('qwen-plus');
    expect(pane.find('.tokens').text()).toContain('1,400');
    expect(pane.find('.tokens .cost').text()).toBe('Unknown');
  });

  it('restores the selected step from the URL and renders retrieval hits', async () => {
    mockApi(routes);
    const { wrapper } = await open('?span=s1');
    const pane = wrapper.find('.pane.right');
    expect(pane.find('h2').text()).toBe('Retrieval');
    expect(pane.text()).toContain('年假有几天');
    expect(pane.find('.hit').text()).toContain('员工手册.pdf');
    expect(pane.find('.hit').text()).toContain('0.9100');
  });

  it('never shows content the collector redacted', async () => {
    mockApi(routes);
    const { wrapper } = await open('?span=s2');
    expect(wrapper.find('.pane.right .value-redacted').exists()).toBe(true);
  });

  it('deletes the trace after confirmation and returns to the list', async () => {
    const calls = mockApi({ ...routes, 'DELETE /api/projects/p1/traces/rag-1': () => ({ deleted: true }) });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { wrapper, router } = await open();
    await wrapper.find('.btn.danger').trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    confirm.mockReturnValue(true);
    await wrapper.find('.btn.danger').trigger('click');
    await flushPromises();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
    expect(router.currentRoute.value.path).toBe('/kb/p1/traces');
  });

  it('reports a missing trace', async () => {
    mockApi({});
    const { wrapper } = await open();
    expect(wrapper.find('.alert').exists()).toBe(true);
    expect(wrapper.find('.split').exists()).toBe(false);
  });
});
