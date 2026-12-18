import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, provide, ref, type Component } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import type { Cost, Project, Span, TraceDetail, TraceSummary } from '../src/api';
import { PROJECT_KEY } from '../src/lib/project';

export const cost = (patch: Partial<Cost> = {}): Cost => ({
  amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens: 0, assumedModel: false, ...patch,
});

export const span = (patch: Partial<Span> & { spanId: string }): Span => ({
  parentSpanId: null, seq: 0, depth: 0, name: patch.spanId, type: 'skill', category: 'skill', status: 'ok',
  startedAt: 1000, endedAt: 1000, durationMs: 0, elapsedMs: 0, timing: 'recorded', metadata: {}, model: null,
  inputTokens: null, outputTokens: null, totalTokens: null, cost: null, errorCode: null, errorMessage: null,
  linkedTraceId: null, linkedTraceAvailable: false, ...patch,
});

export const summary = (patch: Partial<TraceSummary> = {}): TraceSummary => ({
  traceId: 't1', source: 'elpis-agent', name: 'studio-supervisor', kind: 'agent', status: 'success',
  inputPreview: '评估候选人', startedAt: 1000, endedAt: 6000, durationMs: 5000, inputTokens: 1400,
  outputTokens: 300, totalTokens: 1700, models: [], spanCount: 0, errorCount: 0, parentTraceId: null,
  fileName: 't1.json', importedAt: 9000, cost: cost(), ...patch,
});

export const detail = (spans: Span[], patch: Partial<TraceDetail> = {}): TraceDetail => ({
  ...summary({ spanCount: spans.length, errorCount: spans.filter((s) => s.status === 'error').length }),
  input: '评估候选人', output: '匹配度 82 分', metadata: {}, currency: 'USD', defaultModel: null, spans, ...patch,
});

export const project = (patch: Partial<Project> = {}): Project => ({
  id: 'p1', kbId: 'kb-1', name: 'demo', description: '', tags: [], status: 'ready', config: null,
  defaultModel: null, lastSyncedAt: null, createdAt: 1, updatedAt: 1,
  stats: {
    traceCount: 3, rootTraceCount: 3, chatCount: 2, retrievalCount: 1, spanCount: 10,
    errorTraceCount: 0, incompleteTraceCount: 0, totalTokens: 100, avgLatencyMs: 500, p95LatencyMs: 900,
    avgTop1Score: 0.82, zeroHitCount: 0, documentCount: 2, failedDocumentCount: 0, chunkCount: 10,
    dirtyChunkCount: 0, firstTraceAt: 1000, lastTraceAt: 2000, lastUploadAt: 3000, sources: [],
  },
  ...patch,
});

export interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

/**
 * 用路由表替换全局 fetch：按「METHOD 路径」匹配，返回与 Server 相同的 { success, data } 包装。
 * 记录每次调用，测试可以断言页面实际发出的请求。
 */
export function mockApi(routes: Record<string, (call: Call) => unknown>) {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const handler = routes[`${call.method} ${call.path}`];
    if (!handler) {
      return new Response(JSON.stringify({ success: false, code: 40401, message: `no mock for ${call.method} ${call.path}` }), { status: 404 });
    }
    try {
      return new Response(JSON.stringify({ success: true, data: handler(call) }), { status: 200 });
    } catch (e) {
      return new Response(JSON.stringify({ success: false, code: 50001, message: (e as Error).message }), { status: 500 });
    }
  }) as typeof fetch;
  return calls;
}

/** 在带路由和项目上下文的环境里挂载一个页面组件。 */
export async function mountPage(page: Component, path: string, routePath: string, proj: Project = project()) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: routePath, component: page, props: true },
      { path: '/:rest(.*)*', component: { render: () => h('div', 'other') } },
    ],
  });
  const reload = async () => undefined;
  const Root = defineComponent({
    setup() {
      provide(PROJECT_KEY, { project: ref(proj), reload });
      return () => h(RouterView);
    },
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(Root, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return { wrapper, router };
}
