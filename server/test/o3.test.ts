import 'reflect-metadata';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';
import { file } from './fixtures.js';
import { isolatedConfig } from './qa-config.js';

type Vectors = {
  orders: Record<string, unknown>[];
  references: Record<string, unknown>[];
  classify: Record<string, unknown>;
  expected: { totalTokens: number; stepErrorCount: number };
  preview: Record<string, unknown>;
};

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let vectors: Vectors;

before(async () => {
  const href = pathToFileURL(
    resolve(import.meta.dirname, '../../../sdd/part2-agent-observability/vectors.mjs'),
  ).href;
  vectors = (await import(href)) as Vectors;
  app = await createApp(isolatedConfig(), { logger: false });
  await app.init();
  http = request(app.getHttpServer());
});

after(async () => {
  await app.close();
});

async function createProject(name: string, defaultModel?: string): Promise<string> {
  const res = await http.post('/api/projects').send({ name, defaultModel }).expect(201);
  return res.body.data.id as string;
}

async function uploadOk(projectId: string, files: { name: string; content: string }[]) {
  let req = http.post(`/api/projects/${projectId}/uploads`);
  for (const f of files) req = req.attach('files', Buffer.from(f.content, 'utf-8'), f.name);
  const res = await req;
  assert.equal(res.status, 200);
  return res.body.data;
}

const t0 = Date.parse('2026-12-01T08:00:00.000Z');
const run = (runId: string, steps: unknown[], extra: Record<string, unknown> = {}) => ({
  runId,
  agentName: 'ops',
  createdAt: '2026-12-01T08:00:00.000Z',
  output: 'ok',
  steps,
  ...extra,
});

async function slices(id: string, traceId: string) {
  const list = (await http.get(`/api/projects/${id}/traces`).expect(200)).body.data;
  const detail = (await http.get(`/api/projects/${id}/traces/${traceId}`).expect(200)).body.data;
  const analytics = (await http.get(`/api/projects/${id}/analytics`).expect(200)).body.data;
  const stats = (await http.get(`/api/projects/${id}`).expect(200)).body.data.stats;
  return { list, detail, analytics, stats };
}

describe('O3 root口径 and contract fields', () => {
  it('keeps references A/B/C at 185 tokens and 1 error across slices', async () => {
    const id = await createProject('ref-slices');
    await uploadOk(id, vectors.references.map((r, i) => file(`r${i}.json`, r)));
    const { list, detail, analytics, stats } = await slices(id, 'order-root');
    const row = list.items.find((i: { traceId: string }) => i.traceId === 'order-root');
    assert.equal(list.total, 1);
    assert.equal(row.totalTokens, 185);
    assert.equal(row.errorCount, 1);
    assert.equal(row.executionErrors, 1);
    assert.equal(detail.totalTokens, 185);
    assert.equal(detail.errorCount, 1);
    assert.equal(analytics.summary.totalRequests, 1);
    assert.equal(analytics.summary.totalTokens, 185);
    assert.equal(analytics.summary.stepErrorCount, 1);
    assert.equal(analytics.summary.executionErrors, 1);
    assert.equal(analytics.errors.total, 1);
    assert.equal(analytics.names[0].totalTokens, 185);
    assert.equal(analytics.slowest[0].totalTokens, 185);
    assert.equal(analytics.series.reduce((n: number, b: { stepErrors: number }) => n + b.stepErrors, 0), 1);
    assert.equal(stats.totalTokens, 185);
    const tool = analytics.spanCategories.find((c: { category: string }) => c.category === 'tool');
    assert.equal(tool.errorCount, 1);
    const exec = (await http.get(`/api/projects/${id}/traces`).query({ hasExecutionError: true })).body.data;
    assert.equal(exec.total, 1);
    assert.equal(exec.items[0].traceId, 'order-root');
  });

  it('counts a repeated child run once and marks missing parent jumps', async () => {
    const id = await createProject('repeat-child');
    const child = run('kid', [
      { type: 'plan', startedAt: t0, endedAt: t0 + 5, model: 'qa-model', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
    ]);
    const parent = run('dad', [
      { type: 'delegation', agent: 'kid', childRunId: 'kid', startedAt: t0 + 10, endedAt: t0 + 20 },
      { type: 'delegation', agent: 'kid', childRunId: 'kid', startedAt: t0 + 21, endedAt: t0 + 30 },
    ]);
    await uploadOk(id, [file('k.json', child), file('p.json', parent)]);
    const detail = (await http.get(`/api/projects/${id}/traces/dad`)).body.data;
    assert.equal(detail.totalTokens, 15);
    const kids = (await http.get(`/api/projects/${id}/traces`).query({ includeChildren: true })).body.data;
    const kid = kids.items.find((i: { traceId: string }) => i.traceId === 'kid');
    assert.equal(kid.parentTraceAvailable, true);

    const missing = await createProject('missing-parent');
    const [A, , C] = vectors.orders;
    await uploadOk(missing, [file('a.json', A), file('c.json', C)]);
    const grand = (await http.get(`/api/projects/${missing}/traces/order-grand`)).body.data;
    assert.equal(grand.parentTraceId, 'order-child');
    assert.equal(grand.parentTraceAvailable, false);
  });

  it('rejects multi-parent, cycle and self-ref edges without double counting', async () => {
    const multi = await createProject('multi');
    const child = run('kid', [{ type: 'plan', startedAt: t0, endedAt: t0 + 1, usage: { inputTokens: 8, outputTokens: 2, totalTokens: 10 } }]);
    const p1 = run('p1', [{ type: 'delegation', agent: 'kid', childRunId: 'kid', startedAt: t0, endedAt: t0 + 4, steps: child.steps }]);
    const p2 = run('p2', [{ type: 'delegation', agent: 'kid', childRunId: 'kid', startedAt: t0, endedAt: t0 + 4 }]);
    await uploadOk(multi, [file('k.json', child), file('p1.json', p1), file('p2.json', p2)]);
    const roots = (await http.get(`/api/projects/${multi}/traces`)).body.data;
    assert.equal(roots.total, 3);
    const d1 = (await http.get(`/api/projects/${multi}/traces/p1`)).body.data;
    assert.equal(d1.coverage, 'conflict');
    assert.equal(d1.totalTokens, null);
    const summary = (await http.get(`/api/projects/${multi}/analytics`)).body.data.summary;
    assert.equal(summary.totalTokens, 10);

    const cycle = await createProject('cycle');
    const a = run('cyc-a', [{ type: 'delegation', agent: 'b', childRunId: 'cyc-b', startedAt: t0, endedAt: t0 + 2 }]);
    const b = run('cyc-b', [{ type: 'delegation', agent: 'a', childRunId: 'cyc-a', startedAt: t0, endedAt: t0 + 2 }]);
    await uploadOk(cycle, [file('a.json', a), file('b.json', b)]);
    assert.equal((await http.get(`/api/projects/${cycle}/traces`)).body.data.total, 2);
    assert.equal((await http.get(`/api/projects/${cycle}/traces/cyc-a`)).body.data.coverage, 'conflict');

    const self = await createProject('self');
    await uploadOk(self, [file('s.json', run('loop', [{ type: 'delegation', agent: 'loop', childRunId: 'loop', startedAt: t0, endedAt: t0 + 1 }]))]);
    const loop = (await http.get(`/api/projects/${self}/traces/loop`)).body.data;
    assert.equal(loop.coverage, 'conflict');
    assert.equal(loop.parentTraceId, null);
  });

  it('restores filled totals after cleanup and keeps nested conflict details', async () => {
    const id = await createProject('clean');
    await uploadOk(id, vectors.references.map((r, i) => file(`r${i}.json`, r)));
    await http.delete(`/api/projects/${id}/traces/order-child`).expect(200);
    const after = (await http.get(`/api/projects/${id}/traces/order-root`)).body.data;
    assert.equal(after.coverage, 'missing');
    assert.ok((after.totalTokens ?? 0) < 185);
    await uploadOk(id, [file('b.json', vectors.references[1]), file('c.json', vectors.references[2])]);
    assert.equal((await http.get(`/api/projects/${id}/analytics`)).body.data.summary.totalTokens, 185);

    const conflict = await createProject('shape');
    const nested = run('host', [{
      type: 'delegation', agent: 'kid', childRunId: 'kid', startedAt: t0, endedAt: t0 + 4,
      steps: [{ type: 'tool', name: 'lookup_order', startedAt: t0 + 1, endedAt: t0 + 2, error: { code: 'TOOL_ERROR', message: 'x' } }],
    }]);
    const kid = run('kid', [{ type: 'tool', name: 'lookup_order', startedAt: t0 + 1, endedAt: t0 + 2, result: 'ok' }]);
    await uploadOk(conflict, [file('h.json', nested), file('k.json', kid)]);
    const host = (await http.get(`/api/projects/${conflict}/traces/host`)).body.data;
    assert.equal(host.coverage, 'conflict');
    assert.equal(host.executionErrors, 1);
    assert.ok(host.spans.some((s: { errorCode: string | null }) => s.errorCode === 'TOOL_ERROR'));
  });

  it('separates missing usage, explicit zero, total-only, partial and default model', async () => {
    await http.put('/api/settings/pricing/models/qa-model').send({ inputPerMillion: 2, outputPerMillion: 4 }).expect(200);
    const id = await createProject('usage', 'qa-model');
    await uploadOk(id, [
      file('miss.json', run('miss', [{ type: 'plan', startedAt: t0, endedAt: t0 + 1 }])),
      file('zero.json', run('zero', [{ type: 'plan', startedAt: t0, endedAt: t0 + 1, model: 'qa-model', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }])),
      file('total.json', run('total-only', [{ type: 'plan', startedAt: t0, endedAt: t0 + 1, model: 'qa-model', usage: { totalTokens: 12 } }])),
      file('part.json', run('partial', [
        { type: 'plan', startedAt: t0, endedAt: t0 + 1, model: 'qa-model', usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 } },
        { type: 'plan', startedAt: t0 + 2, endedAt: t0 + 3 },
      ])),
      file('def.json', run('deflt', [{ type: 'plan', startedAt: t0, endedAt: t0 + 1, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }])),
    ]);
    const miss = (await http.get(`/api/projects/${id}/traces/miss`)).body.data;
    assert.equal(miss.totalTokens, null);
    assert.equal(miss.cost.status, 'no_usage');
    const zero = (await http.get(`/api/projects/${id}/traces/zero`)).body.data;
    assert.equal(zero.totalTokens, 0);
    assert.equal(zero.cost.status, 'complete');
    assert.equal(zero.cost.amount, 0);
    const totalOnly = (await http.get(`/api/projects/${id}/traces/total-only`)).body.data;
    assert.equal(totalOnly.totalTokens, 12);
    assert.equal(totalOnly.inputTokens, null);
    assert.notEqual(totalOnly.cost.status, 'complete');
    assert.equal(totalOnly.cost.amount, null);
    const partial = (await http.get(`/api/projects/${id}/traces/partial`)).body.data;
    assert.equal(partial.usageStatus, 'partial');
    const assumed = (await http.get(`/api/projects/${id}/traces/deflt`)).body.data;
    assert.equal(assumed.cost.assumedModel, true);
    assert.ok(assumed.cost.amount > 0);
    const models = (await http.get(`/api/projects/${id}/analytics`)).body.data.models;
    const unknown = models.find((m: { model: string | null }) => m.model === null);
    if (unknown) {
      assert.notEqual(unknown.inputTokens, 0);
    }
    await http.delete('/api/settings/pricing/models/qa-model').expect(200);
  });

  it('returns null rates on an empty denominator', async () => {
    const id = await createProject('empty-den');
    const summary = (await http.get(`/api/projects/${id}/analytics`)).body.data.summary;
    assert.equal(summary.totalRequests, 0);
    assert.equal(summary.successRate, null);
    assert.equal(summary.errorRate, null);
    assert.equal(summary.executionErrorRate, null);
    assert.equal(summary.totalTokens, null);
    assert.equal(summary.outputCount, 0);
  });

  it('counts Agent output including blocked and empty string without changing status', async () => {
    const id = await createProject('output-card');
    await uploadOk(id, [
      file('blocked.json', {
        runId: 'blocked-final',
        agentName: 'ops',
        createdAt: '2026-12-01T08:00:00.000Z',
        output: '请求被拦截',
        steps: [
          { type: 'guardrail', reason: '危险操作', startedAt: t0, endedAt: t0 },
          { type: 'final', output: '请求被拦截', startedAt: t0 + 1, endedAt: t0 + 1 },
        ],
      }),
      file('empty.json', run('empty-out', [{ type: 'final', startedAt: t0, endedAt: t0 }], { output: '' })),
      file('miss.json', {
        runId: 'no-out',
        agentName: 'ops',
        createdAt: '2026-12-01T08:00:00.000Z',
        steps: [{ type: 'plan', startedAt: t0, endedAt: t0 + 1 }],
      }),
    ]);
    const blocked = (await http.get(`/api/projects/${id}/traces/blocked-final`)).body.data;
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.hasOutput, true);
    const empty = (await http.get(`/api/projects/${id}/traces/empty-out`)).body.data;
    assert.equal(empty.hasOutput, true);
    assert.equal(empty.output, '');
    const missing = (await http.get(`/api/projects/${id}/traces/no-out`)).body.data;
    assert.equal(missing.status, 'incomplete');
    assert.equal(missing.hasOutput, false);
    const summary = (await http.get(`/api/projects/${id}/analytics`).query({ source: 'elpis-agent' })).body.data.summary;
    assert.equal(summary.outputCount, 2);
    assert.equal(summary.blockedCount, 1);
    assert.equal(summary.successCount, 1);
    const listed = (await http.get(`/api/projects/${id}/traces`).query({ hasOutput: true, source: 'elpis-agent' })).body.data;
    assert.equal(listed.total, 2);
    assert.deepEqual(listed.items.map((i: { traceId: string }) => i.traceId).sort(), ['blocked-final', 'empty-out']);
    assert.equal(listed.items.find((i: { traceId: string }) => i.traceId === 'blocked-final').status, 'blocked');
  });
});

describe('O3 eval strictness', () => {
  it('rejects untrimmed outputContainsAny, extra keys and oversized fields', async () => {
    const id = await createProject('eval-strict');
    await uploadOk(id, [file('a.json', vectors.orders[0])]);
    const url = `/api/projects/${id}/traces/order-root/eval-preview`;
    await http.post(url).send({ ...vectors.preview, extra: true }).expect(400);
    await http.post(url).send({
      ...vectors.preview,
      assert: { ...(vectors.preview.assert as object), outputContainsAny: [' 已发货'] },
    }).expect(400);
    await http.post(url).send({
      ...vectors.preview,
      assert: { outputContainsAny: ['已发货'], unknown: true },
    }).expect(400);
    await http.post(url).send({ ...vectors.preview, output: 'x'.repeat(8193) }).expect(400);
    await http.post(url).send({ ...vectors.preview, output: 'x'.repeat(8192) }).expect(200);
  });

  it('omits unknown, mismatched and unnamed errors and missing branches', async () => {
    const id = await createProject('eval-omit');
    await uploadOk(id, [
      file('m.json', run('mismatch', [{ type: 'tool', name: 'lookup_order', startedAt: t0, endedAt: t0 + 1, error: { code: 'SKILL_ERROR', message: 'nope' } }])),
      file('n.json', run('unnamed', [{ type: 'tool', name: 'lookup order', startedAt: t0, endedAt: t0 + 1 }])),
      file('g.json', run('gap', [{ type: 'delegation', agent: 'gone', childRunId: 'gone', startedAt: t0, endedAt: t0 + 1 }])),
      file('u.json', run('weird', [{ type: 'mystery', name: 'secret-type', startedAt: t0, endedAt: t0 + 1 }, { type: 'plan', startedAt: t0 + 2, endedAt: t0 + 3 }])),
    ]);
    for (const traceId of ['mismatch', 'unnamed', 'gap']) {
      const res = await http.post(`/api/projects/${id}/traces/${traceId}/eval-preview`).send({
        ...vectors.preview, caseId: `${traceId}-1`,
      }).expect(200);
      assert.equal(res.body.data.batch.observations[0].steps, undefined);
      assert.ok(res.body.data.warnings.length);
    }
    const weird = await http.post(`/api/projects/${id}/traces/weird/eval-preview`).send({
      ...vectors.preview, caseId: 'weird-1',
    }).expect(200);
    assert.equal(JSON.stringify(weird.body.data).includes('secret-type'), false);
    assert.equal(JSON.stringify(weird.body.data).includes('mystery'), false);
  });

  it('rejects 100-step and depth-4 overflows and omits empty evidence', async () => {
    const id = await createProject('eval-lim');
    const many = Array.from({ length: 101 }, (_, i) => ({
      type: 'tool', name: 'lookup_order', startedAt: t0 + i, endedAt: t0 + i + 1, result: 'ok',
    }));
    await uploadOk(id, [file('many.json', run('too-many', many))]);
    await http.post(`/api/projects/${id}/traces/too-many/eval-preview`).send({
      ...vectors.preview, caseId: 'many-1',
    }).expect(400);

    const leaf = run('d5', [{ type: 'plan', startedAt: t0, endedAt: t0 + 1 }]);
    const d4 = run('d4', [{ type: 'delegation', agent: 'd5', childRunId: 'd5', startedAt: t0, endedAt: t0 + 2, steps: leaf.steps }]);
    const d3 = run('d3', [{ type: 'delegation', agent: 'd4', childRunId: 'd4', startedAt: t0, endedAt: t0 + 3, steps: d4.steps }]);
    const d2 = run('d2', [{ type: 'delegation', agent: 'd3', childRunId: 'd3', startedAt: t0, endedAt: t0 + 4, steps: d3.steps }]);
    const d1 = run('d1', [{ type: 'delegation', agent: 'd2', childRunId: 'd2', startedAt: t0, endedAt: t0 + 5, steps: d2.steps }]);
    await uploadOk(id, [file('d1.json', d1)]);
    await http.post(`/api/projects/${id}/traces/d1/eval-preview`).send({
      ...vectors.preview, caseId: 'deep-1',
    }).expect(400);

    await uploadOk(id, [file('e.json', run('empty-steps', []))]);
    const empty = await http.post(`/api/projects/${id}/traces/empty-steps/eval-preview`).send({
      ...vectors.preview, caseId: 'empty-1',
    }).expect(200);
    assert.equal(empty.body.data.batch.observations[0].steps, undefined);
  });
});
