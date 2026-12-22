import { beforeEach, describe, expect, it } from 'vitest';
import type {
  Analytics, CompareItem, DocumentAnalysis, EvalPreview, ModelPrice, Project, TraceDetail, TraceList, UploadReport,
} from '../src/api';
import { importSyntheticRecords, mockRequest, resetDemoState, simulateSampleImport } from '../src/mock/demoApi';
// 前后端共享的合成向量：只在测试里导入，不进打包产物。
// @ts-expect-error 合成向量是无类型的 .mjs
import * as vectors from '../../sdd/part2-agent-observability/vectors.mjs';

const get = <T>(path: string, query?: Record<string, string | number | boolean>) => mockRequest<T>('GET', path, undefined, query);
const newApp = async (name = 'QA app') => (await mockRequest<Omit<Project, 'stats'>>('POST', '/projects', { name })).id;

describe('demoApi', () => {
  beforeEach(() => {
    resetDemoState();
  });

  it('seeds synthetic Agent apps next to the legacy RAG knowledge bases', async () => {
    const projects = await get<Project[]>('/projects');
    expect(projects.map((p) => p.id).sort()).toEqual(
      ['app-classify', 'app-orders', 'kb-engineering-wiki', 'kb-product-docs', 'kb-support-agent'],
    );
    const byId = new Map(projects.map((p) => [p.id, p]));
    expect(byId.get('app-orders')).toMatchObject({ kbId: null, hasAgent: true, hasRag: false });
    expect(byId.get('app-classify')).toMatchObject({ kbId: null, hasAgent: true, hasRag: false });
    expect(byId.get('kb-product-docs')).toMatchObject({ hasRag: true });
    expect(byId.get('kb-support-agent')).toMatchObject({ hasAgent: true, hasRag: true });

    const analytics = await get<Analytics>('/projects/kb-product-docs/analytics');
    expect(analytics.summary.totalRequests).toBeGreaterThan(20);
    expect(analytics.series.length).toBeGreaterThan(0);
    expect(analytics.rag.scoreHistogram.length).toBe(6);

    const docs = await get<DocumentAnalysis>('/projects/kb-product-docs/documents');
    expect(docs.summary.totalDocuments).toBeGreaterThan(0);
    expect(docs.dirtySamples.length).toBeGreaterThan(0);

    const compare = await get<CompareItem[]>('/compare', { ids: 'kb-product-docs,kb-support-agent' });
    expect(compare.map((c) => c.id)).toEqual(['kb-product-docs', 'kb-support-agent']);
  });

  it('never ships collected data: every seeded agent run is marked synthetic', async () => {
    for (const id of ['app-orders', 'app-classify']) {
      const list = await get<TraceList>(`/projects/${id}/traces`, { includeChildren: true, pageSize: 100 });
      expect(list.items.length).toBeGreaterThan(0);
      for (const item of list.items) {
        const detail = await get<TraceDetail>(`/projects/${id}/traces/${item.traceId}`);
        expect(JSON.stringify(detail.input ?? '')).toMatch(/synthetic/i);
      }
    }
  });

  it('demonstrates a failure followed by a retry, and a three-level delegation chain', async () => {
    const retry = await get<TraceDetail>('/projects/app-orders/traces/ops-retry');
    expect(retry.status).toBe('success');
    expect(retry.hasOutput).toBe(true);
    expect(retry.executionErrors).toBeGreaterThan(0);
    expect(retry.retries).toBeGreaterThan(0);
    expect(retry.spans.some((s) => s.execution === 'failed')).toBe(true);
    expect(retry.spans.some((s) => s.retry)).toBe(true);
    expect(retry.spans.some((s) => s.mcp)).toBe(true);
    // 「含失败步骤的请求」卡片链接到 hasError 列表：两边数到的是同一批根请求
    const failing = await get<TraceList>('/projects/app-orders/traces', { hasExecutionError: true, pageSize: 100 });
    const { summary } = await get<Analytics>('/projects/app-orders/analytics');
    expect(failing.total).toBe(summary.executionErrorRequests);
    expect(failing.items.every((t) => (t.executionErrors ?? 0) > 0)).toBe(true);
    // 原 hasError 保留：还包括整体报错的运行，范围不小于精确口径
    const loose = await get<TraceList>('/projects/app-orders/traces', { hasError: true, pageSize: 100 });
    expect(loose.total).toBeGreaterThanOrEqual(failing.total);

    const root = await get<TraceDetail>('/projects/app-orders/traces/order-root');
    const link = root.spans.find((s) => s.linkedTraceId === 'order-child');
    expect(link?.linkedTraceAvailable).toBe(true);
    expect((await get<TraceDetail>('/projects/app-orders/traces/order-child')).parentTraceId).toBe('order-root');
    expect(await get<TraceDetail>('/projects/app-orders/traces/order-grand')).toMatchObject({ parentTraceId: 'order-child', parentTraceAvailable: true });

    const missing = await get<TraceDetail>('/projects/app-orders/traces/ops-missing-child');
    expect(missing.coverage).toBe('missing');
    expect(missing.spans.find((s) => s.linkedTraceId)?.linkedTraceAvailable).toBe(false);
  });

  it('filters traces and returns linked parent/child details', async () => {
    const list = await get<TraceList>('/projects/kb-support-agent/traces', { source: 'elpis-agent', pageSize: 50 });
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items.every((t) => t.source === 'elpis-agent')).toBe(true);

    const parent = await get<TraceDetail>('/projects/kb-support-agent/traces/agent-sup-parent-901');
    expect(parent.spans.some((s) => s.linkedTraceId === 'agent-sup-child-902')).toBe(true);
    const child = await get<TraceDetail>('/projects/kb-support-agent/traces/agent-sup-child-902');
    expect(child.parentTraceId).toBe('agent-sup-parent-901');
  });

  it('applies the same source and name scope to analytics and the list', async () => {
    const scope = { source: 'elpis-agent', name: 'orders' };
    const analytics = await get<Analytics>('/projects/app-orders/analytics', scope);
    const list = await get<TraceList>('/projects/app-orders/traces', { ...scope, pageSize: 100 });
    expect(analytics.summary.totalRequests).toBe(list.total);
    expect(list.items.every((t) => t.name === 'orders' && t.parentTraceId === null)).toBe(true);
    const all = await get<Analytics>('/projects/app-orders/analytics');
    expect(all.summary.totalRequests).toBeGreaterThan(analytics.summary.totalRequests);
    // Agent 应用没有 RAG 指标
    expect(all.rag).toMatchObject({ chatCount: 0, retrievalCount: 0, totalRetrievals: 0 });
  });

  it('counts runs with an output separately from the success status, and filters the list the same way', async () => {
    const agent = { source: 'elpis-agent' };
    const { summary } = await get<Analytics>('/projects/app-orders/analytics', agent);
    const withOutput = await get<TraceList>('/projects/app-orders/traces', { ...agent, hasOutput: true, pageSize: 100 });
    expect(summary.outputCount).toBe(withOutput.total);
    expect(withOutput.items.every((t) => t.hasOutput === true)).toBe(true);
    // 空串也算有输出；只有计划、没有结果的运行不算
    const ids = withOutput.items.map((t) => t.traceId);
    expect(ids).toContain('ops-empty-output');
    expect(ids).not.toContain('ops-planned-only');
    expect(summary.outputCount!).toBeLessThan(summary.totalRequests);

    // 混合应用：RAG 请求不进入 outputCount，即使状态是成功
    const mixed = (await get<Analytics>('/projects/kb-support-agent/analytics')).summary;
    const mixedAgent = await get<TraceList>('/projects/kb-support-agent/traces', { hasOutput: true, pageSize: 100 });
    expect(mixed.outputCount).toBe(mixedAgent.total);
    expect(mixedAgent.items.every((t) => t.source === 'elpis-agent')).toBe(true);
    expect(mixed.outputCount!).toBeLessThan(mixed.successCount);
  });

  it('supports in-memory mutations and reset', async () => {
    const id = await newApp('Temp app');
    expect(id.startsWith('app-demo-')).toBe(true);
    expect((await get<Project[]>('/projects')).find((p) => p.id === id)).toMatchObject({ kbId: null, hasAgent: false, hasRag: false });

    await mockRequest<{ currency: string }>('PUT', '/settings/pricing/currency', { currency: 'CNY' });
    await mockRequest<ModelPrice>('PUT', '/settings/pricing/models/gpt-4o', { inputPerMillion: 2.5, outputPerMillion: 10 });
    const pricing = await get<{ currency: string; prices: ModelPrice[] }>('/settings/pricing');
    expect(pricing.currency).toBe('CNY');
    expect(pricing.prices.some((p) => p.model === 'gpt-4o')).toBe(true);

    resetDemoState();
    expect((await get<Project[]>('/projects')).length).toBe(5);
    expect((await get<{ currency: string }>('/settings/pricing')).currency).toBe('USD');
  });

  it('rejects local sync and real file upload, and reports missing resources with the contract error shape', async () => {
    await expect(mockRequest('POST', '/sync')).rejects.toMatchObject({ status: 400 });
    await expect(mockRequest('POST', '/projects/kb-product-docs/uploads')).rejects.toMatchObject({ status: 400 });
    await expect(mockRequest('POST', '/projects/app-orders/uploads')).rejects.toMatchObject({ status: 400 });
    await expect(mockRequest('POST', '/uploads/auto')).rejects.toMatchObject({ status: 400 });
    await expect(get('/projects/nope')).rejects.toMatchObject({ status: 404, code: 40401 });
    await expect(get('/projects/app-orders/traces/nope')).rejects.toMatchObject({ status: 404, code: 40401 });
  });

  it('simulates an import with created, unchanged and failed entries without reading any file', async () => {
    const id = await newApp();
    const first = simulateSampleImport(id, 'auto');
    expect(first.created).toBeGreaterThan(0);
    expect(first.failed).toBe(1);
    expect(first.files.some((f) => f.status === 'failed' && f.error)).toBe(true);
    const again = simulateSampleImport(id, 'auto');
    expect(again.created).toBe(0);
    const history = await get<UploadReport[]>(`/projects/${id}/uploads`);
    expect(history.length).toBe(2);
    expect((await get<Project[]>('/projects')).find((p) => p.id === id)).toMatchObject({ hasAgent: true, hasRag: false });
  });
});

describe('demoApi against the shared contract vectors', () => {
  beforeEach(() => {
    resetDemoState();
  });

  it('counts one request for the orders chain, with tokens deduplicated and cost unknown until priced', async () => {
    const id = await newApp();
    const report = importSyntheticRecords(id, vectors.orders);
    expect(report).toMatchObject({ created: 3, updated: 0, unchanged: 0, failed: 0 });

    const { summary } = await get<Analytics>(`/projects/${id}/analytics`);
    const { expected } = vectors;
    expect(summary.totalRequests).toBe(expected.totalRequests);
    expect(summary.inputTokens).toBe(expected.inputTokens);
    expect(summary.outputTokens).toBe(expected.outputTokens);
    expect(summary.totalTokens).toBe(expected.totalTokens);
    expect(summary.stepErrorCount).toBe(expected.stepErrorCount);
    expect(summary.executionErrors).toBe(expected.stepErrorCount);
    expect(summary.executionErrorRequests).toBe(1);
    expect(summary.successCount).toBe(1);
    expect(summary.usageStatus).toBe('complete');
    expect(summary.cost).toMatchObject({ amount: null, status: 'unknown', unpricedTokens: expected.totalTokens });

    await mockRequest<ModelPrice>('PUT', '/settings/pricing/models/qa-model', { inputPerMillion: 2, outputPerMillion: 4 });
    const priced = (await get<Analytics>(`/projects/${id}/analytics`)).summary.cost;
    expect(priced.status).toBe('complete');
    expect(priced.amount).toBeCloseTo(expected.amount, 10);

    const roots = await get<TraceList>(`/projects/${id}/traces`);
    expect(roots.items.map((t) => t.traceId)).toEqual(['order-root']);
    expect(roots.items[0]).toMatchObject({ status: 'success', hasOutput: true, executionErrors: 1, coverage: 'complete' });
    const all = await get<TraceList>(`/projects/${id}/traces`, { includeChildren: true });
    expect(all.items.map((t) => t.traceId).sort()).toEqual(['order-child', 'order-grand', 'order-root']);
  });

  it('links reference-only delegations and reports unchanged / updated on re-import', async () => {
    const id = await newApp();
    importSyntheticRecords(id, vectors.references);
    const root = await get<TraceDetail>(`/projects/${id}/traces/order-root`);
    expect(root.spans.find((s) => s.linkedTraceId === 'order-child')?.linkedTraceAvailable).toBe(true);
    expect((await get<Analytics>(`/projects/${id}/analytics`)).summary.totalRequests).toBe(1);

    expect(importSyntheticRecords(id, vectors.references)).toMatchObject({ created: 0, updated: 0, unchanged: 3 });
    expect(importSyntheticRecords(id, vectors.references, 'interval')).toMatchObject({ created: 0, updated: 3, unchanged: 0 });
    // 修复只改了 warehouse 的一步：根（内嵌子步骤）和子运行变了，孙运行原文相同
    expect(importSyntheticRecords(id, vectors.repaired, 'interval')).toMatchObject({ updated: 2, unchanged: 1 });
    const fixed = await get<TraceDetail>(`/projects/${id}/traces/order-root`);
    expect(fixed.executionErrors).toBe(0);
    expect(fixed.timingMode).toBe('interval');
  });

  it('keeps ownership but marks the parent unavailable when only the grandchild file is imported', async () => {
    const id = await newApp();
    const [root, , grand] = vectors.orders;
    importSyntheticRecords(id, [root, grand]);
    const orphan = await get<TraceDetail>(`/projects/${id}/traces/order-grand`);
    expect(orphan).toMatchObject({ parentTraceId: 'order-child', parentTraceAvailable: false });
    expect((await get<TraceList>(`/projects/${id}/traces`)).items.map((t) => t.traceId)).toEqual(['order-root']);
    expect((await get<Analytics>(`/projects/${id}/analytics`)).summary.totalTokens).toBe(vectors.expected.totalTokens);
  });

  it('keeps a classify run without usage as "no usage" instead of zero, and rejects non-Agent records', async () => {
    const id = await newApp();
    const report = importSyntheticRecords(id, [vectors.classify, vectors.rag]);
    expect(report.created).toBe(1);
    expect(report.files[0]!.status).toBe('partial');
    expect(report.files[0]!.recordErrors).toHaveLength(1);

    const detail = await get<TraceDetail>(`/projects/${id}/traces/order-root`);
    expect(detail).toMatchObject({ name: 'classify', hasOutput: true, totalTokens: null, usageStatus: 'unknown' });
    expect(detail.cost).toMatchObject({ amount: null, status: 'no_usage' });
    const { summary } = await get<Analytics>(`/projects/${id}/analytics`);
    expect(summary.totalTokens).toBeNull();
    expect(summary.cost.status).toBe('no_usage');
  });

  it('separates wall time from cumulative time and labels every timing source', async () => {
    const id = await newApp();
    const { edges, expected } = vectors;
    importSyntheticRecords(id, [edges.parallel, edges.invalid]);
    const parallel = await get<TraceDetail>(`/projects/${id}/traces/parallel`);
    expect(parallel.durationMs).toBe(expected.wall);
    expect(parallel.spans.reduce((sum, s) => sum + (s.elapsedMs ?? 0), 0)).toBe(expected.cumulative);
    expect(parallel.spans.every((s) => s.timing === 'recorded')).toBe(true);
    expect(parallel.spans[0]!.sandbox).toEqual({ executionId: 'qa-1', operation: 'read', status: 'success' });
    // 只靠名字猜不算 Sandbox 证据
    expect(parallel.spans[1]!.sandbox).toBeUndefined();

    const invalid = await get<TraceDetail>(`/projects/${id}/traces/invalid`);
    expect(invalid.spans.map((s) => [s.timing, s.elapsedMs])).toEqual([['unavailable', null], ['unavailable', null]]);

    const pointOf = async (mode: 'auto' | 'interval' | 'legacy-point') => {
      importSyntheticRecords(id, [edges.point], mode);
      return (await get<TraceDetail>(`/projects/${id}/traces/point`)).spans[0]!;
    };
    expect(await pointOf('auto')).toMatchObject({ timing: 'inferred', elapsedMs: expected.legacy, ambiguousTiming: true });
    const interval = await pointOf('interval');
    expect(interval).toMatchObject({ timing: 'recorded', elapsedMs: expected.interval });
    expect(interval.ambiguousTiming).toBeFalsy();
    const legacy = await pointOf('legacy-point');
    expect(legacy).toMatchObject({ timing: 'inferred', elapsedMs: expected.legacy });
    expect(legacy.ambiguousTiming).toBeFalsy();
  });

  it('classifies failed, rejected, retried, unknown and planned-only steps from evidence', async () => {
    const id = await newApp();
    const { edges } = vectors;
    importSyntheticRecords(id, [edges.corrected, edges.retry, edges.unknown, edges.empty, edges.planned]);
    const of = (traceId: string) => get<TraceDetail>(`/projects/${id}/traces/${traceId}`);

    const corrected = await of('corrected');
    expect(corrected).toMatchObject({ status: 'success', executionErrors: 0, blockedSteps: 1, retries: 1 });
    // 被拒绝的动作不算执行错误：精确筛选只剩真正抛错的运行
    const exact = await get<TraceList>(`/projects/${id}/traces`, { hasExecutionError: true });
    expect(exact.items.map((t) => t.traceId).sort()).toEqual(['retry', 'unknown']);
    expect(corrected.spans[0]).toMatchObject({ status: 'blocked', execution: 'rejected', mcp: true });

    const retry = await of('retry');
    expect(retry).toMatchObject({ status: 'success', hasOutput: true, executionErrors: 1, retries: 1 });
    expect(retry.spans[0]).toMatchObject({ execution: 'failed', errorCode: 'TOOL_ERROR', mcp: true });
    expect(retry.spans[1]).toMatchObject({ execution: 'succeeded', retry: true });
    expect(retry.spans[1]!.mcp).toBeFalsy();

    expect((await of('unknown')).spans[0]).toMatchObject({ execution: 'unknown', errorCode: null });
    expect(await of('empty')).toMatchObject({ hasOutput: true, output: '' });
    const planned = await of('planned');
    expect(planned).toMatchObject({ status: 'incomplete', hasOutput: false });
    expect(planned.spans[0]).toMatchObject({ execution: 'planned', timing: 'unavailable' });

    const { summary } = await get<Analytics>(`/projects/${id}/analytics`);
    expect(summary).toMatchObject({ totalRequests: 5, executionErrorRequests: 2, blockedSteps: 1, retries: 2 });
    // 没有结束时间的运行不进入延迟样本
    expect(summary.latencySamples).toBe(3);
  });

  it('builds the Eval hand-off exactly as the contract vector, before and after the fix', async () => {
    const id = await newApp();
    importSyntheticRecords(id, vectors.orders);
    const path = `/projects/${id}/traces/order-root/eval-preview`;
    const before = await mockRequest<EvalPreview>('POST', path, vectors.preview);
    expect({ batch: before.batch, origin: before.origin }).toEqual(vectors.handoff(id, false));
    expect(before.warnings).toEqual([]);
    // 不带原文和内部证据：没有参数、结果、Token、时间
    expect(JSON.stringify(before.batch)).not.toMatch(/QA_PRIVATE|usage|startedAt|args|result/);

    importSyntheticRecords(id, vectors.repaired);
    const after = await mockRequest<EvalPreview>('POST', path, { ...vectors.preview, variant: { label: 'after' } });
    expect({ batch: after.batch, origin: after.origin }).toEqual(vectors.handoff(id, true));
  });

  it('keeps a missing output apart from an explicit empty output, and validates the Eval form', async () => {
    const id = await newApp();
    importSyntheticRecords(id, [...vectors.orders, vectors.edges.tooMany]);
    const path = `/projects/${id}/traces/order-root/eval-preview`;
    const { output: _output, ...noOutput } = vectors.preview;
    const base = { ...noOutput, assert: { stepsCalled: ['lookup_order'] } };

    const missing = await mockRequest<EvalPreview>('POST', path, base);
    expect('output' in missing.batch.observations[0]!).toBe(false);
    const empty = await mockRequest<EvalPreview>('POST', path, { ...base, output: '' });
    expect(empty.batch.observations[0]!.output).toBe('');

    const bad = (body: unknown, target = path) =>
      expect(mockRequest('POST', target, body)).rejects.toMatchObject({ status: 400, code: 40001 });
    await bad({ ...base, caseId: 'order-root' });
    await bad({ ...base, caseId: 'has space' });
    await bad({ ...base, suite: 'x'.repeat(81) });
    await bad({ ...base, input: '' });
    await bad({ ...base, assert: {} });
    await bad({ ...base, assert: { stepsCalled: Array.from({ length: 17 }, (_, i) => `t${i}`) } });
    await bad(base, `/projects/${id}/traces/order-child/eval-preview`);
    // 超过 100 步：整类省略步骤并给出提示，不伪造空数组
    const tooMany = await mockRequest<EvalPreview>('POST', `/projects/${id}/traces/too-many/eval-preview`, base);
    expect('steps' in tooMany.batch.observations[0]!).toBe(false);
    expect(tooMany.warnings.length).toBe(2);
    await expect(mockRequest('POST', `/projects/${id}/traces/nope/eval-preview`, base)).rejects.toMatchObject({ status: 404, code: 40401 });
  });
});
