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
      return new Response(JSON.stringify({ success: true, data: await handler(call) }), { status: 200 });
    } catch (e) {
      const err = e as Error & { status?: number; code?: number };
      return new Response(JSON.stringify({ success: false, code: err.code ?? 50001, message: err.message }), { status: err.status ?? 500 });
    }
  }) as typeof fetch;
  return calls;
}

const PAGE_PATHS = {
  projects: '/projects',
  compare: '/compare',
  overview: '/projects/:projectId/overview',
  documents: '/projects/:projectId/documents',
  traces: '/projects/:projectId/traces',
  trace: '/projects/:projectId/traces/:traceId',
  eval: '/projects/:projectId/traces/:traceId/eval',
  analytics: '/projects/:projectId/analytics',
  upload: '/projects/:projectId/upload',
  settings: '/projects/:projectId/settings',
} as const;

export type PageName = keyof typeof PAGE_PATHS;

/** 与真实路由表同名的内存路由；除 `name` 指定的页面外都渲染占位。 */
export function testRouter(name?: PageName, page?: Component) {
  const other = { render: () => h('div', { class: 'other-page' }, 'other') };
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      ...(Object.keys(PAGE_PATHS) as PageName[]).map((key) => ({
        path: PAGE_PATHS[key], name: key, component: key === name && page ? page : other, props: true,
      })),
      { path: '/:rest(.*)*', component: other },
    ],
  });
}

/**
 * 把全局 fetch 接到内置的合成 Demo 后端（与 contract 对齐的内存实现）上，并记录每次调用。
 * 页面测试借此跑完整旅程，而不用为每个接口手写响应。
 */
export function demoBackend(request: (method: string, path: string, body?: unknown, query?: Record<string, string>) => Promise<unknown>) {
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
    try {
      const data = await request(call.method, decodeURI(call.path.replace(/^\/api/, '')), call.body, Object.fromEntries(call.query));
      return new Response(JSON.stringify({ success: true, data }), { status: 200 });
    } catch (e) {
      const err = e as Error & { status?: number; code?: number };
      return new Response(JSON.stringify({ success: false, code: err.code ?? 50001, message: err.message }), { status: err.status ?? 500 });
    }
  }) as typeof fetch;
  return calls;
}

/**
 * 在带具名路由和项目上下文的环境里挂载一个页面组件。
 * 路由名与真实路由表一致；除被测页面外的路由都渲染占位，方便断言跳转目标。
 */
export async function mountPage(page: Component, name: PageName, path: string, proj: Project = project()) {
  const router = testRouter(name, page);
  const current = ref(proj);
  const reloads = { count: 0 };
  const reload = async () => { reloads.count += 1; };
  const Root = defineComponent({
    setup() {
      provide(PROJECT_KEY, { project: current, reload });
      return () => h(RouterView);
    },
  });
  await router.push(path);
  await router.isReady();
  const wrapper = mount(Root, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return { wrapper, router, project: current, reloads };
}

/** 手动控制返回时机的 Promise，用来构造「旧响应晚到」。 */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
