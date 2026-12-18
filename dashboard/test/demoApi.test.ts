import { beforeEach, describe, expect, it } from 'vitest';
import type { Analytics, CompareItem, DocumentAnalysis, ModelPrice, Project, TraceDetail, TraceList } from '../src/api';
import { mockRequest, resetDemoState } from '../src/mock/demoApi';

describe('demoApi', () => {
  beforeEach(() => {
    resetDemoState();
  });

  it('serves seeded projects, analytics, documents, and compare data', async () => {
    const projects = await mockRequest<Project[]>('GET', '/projects');
    expect(projects.length).toBe(4);
    expect(projects[0]?.id).toBe('kb-ai-radar');
    expect(projects[0]?.name).toBe('ai-radar');

    const aiRadarAnalytics = await mockRequest<Analytics>('GET', '/projects/kb-ai-radar/analytics');
    expect(aiRadarAnalytics.summary.totalRequests).toBe(37);
    const aiRadarDocs = await mockRequest<DocumentAnalysis>('GET', '/projects/kb-ai-radar/documents');
    expect(aiRadarDocs.summary.totalDocuments).toBe(2);
    expect(aiRadarDocs.summary.totalChunks).toBe(629);

    const analytics = await mockRequest<Analytics>('GET', '/projects/kb-product-docs/analytics');
    expect(analytics.summary.totalRequests).toBeGreaterThan(20);
    expect(analytics.series.length).toBeGreaterThan(0);
    expect(analytics.rag.scoreHistogram.length).toBe(6);

    const docs = await mockRequest<DocumentAnalysis>('GET', '/projects/kb-product-docs/documents');
    expect(docs.summary.totalDocuments).toBeGreaterThan(0);
    expect(docs.dirtySamples.length).toBeGreaterThan(0);

    const compare = await mockRequest<CompareItem[]>('GET', '/compare', undefined, {
      ids: 'kb-product-docs,kb-support-agent',
    });
    expect(compare.map((c) => c.id)).toEqual(['kb-product-docs', 'kb-support-agent']);
  });

  it('filters traces and returns linked parent/child details', async () => {
    const list = await mockRequest<TraceList>('GET', '/projects/kb-support-agent/traces', undefined, {
      source: 'elpis-agent',
      pageSize: 50,
    });
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items.every((t) => t.source === 'elpis-agent')).toBe(true);

    const parent = await mockRequest<TraceDetail>('GET', '/projects/kb-support-agent/traces/agent-sup-parent-901');
    expect(parent.spans.some((s) => s.linkedTraceId === 'agent-sup-child-902')).toBe(true);

    const child = await mockRequest<TraceDetail>('GET', '/projects/kb-support-agent/traces/agent-sup-child-902');
    expect(child.parentTraceId).toBe('agent-sup-parent-901');
  });

  it('supports in-memory mutations and reset', async () => {
    const created = await mockRequest<Omit<Project, 'stats'>>('POST', '/projects', { name: 'Temp KB' });
    expect((await mockRequest<Project[]>('GET', '/projects')).some((p) => p.id === created.id)).toBe(true);

    await mockRequest<{ currency: string }>('PUT', '/settings/pricing/currency', { currency: 'CNY' });
    await mockRequest<ModelPrice>('PUT', '/settings/pricing/models/gpt-4o', { inputPerMillion: 2.5, outputPerMillion: 10 });
    const pricing = await mockRequest<{ currency: string; prices: ModelPrice[] }>('GET', '/settings/pricing');
    expect(pricing.currency).toBe('CNY');
    expect(pricing.prices.some((p) => p.model === 'gpt-4o')).toBe(true);

    resetDemoState();
    expect((await mockRequest<Project[]>('GET', '/projects')).length).toBe(4);
    expect((await mockRequest<{ currency: string }>('GET', '/settings/pricing')).currency).toBe('USD');
  });

  it('rejects local sync and file upload with friendly errors', async () => {
    await expect(mockRequest('POST', '/sync')).rejects.toMatchObject({ status: 400 });
    await expect(mockRequest('POST', '/projects/kb-product-docs/uploads')).rejects.toMatchObject({ status: 400 });
    await expect(mockRequest('POST', '/uploads/auto')).rejects.toMatchObject({ status: 400 });
  });
});
