import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';
import { file } from './fixtures.js';
import { ensureQaDir, isolatedConfig } from './qa-config.js';

type Vectors = {
  orders: Record<string, unknown>[];
  references: Record<string, unknown>[];
  repaired: Record<string, unknown>[];
  classify: Record<string, unknown>;
  rag: Record<string, unknown>;
  edges: Record<string, Record<string, unknown>>;
  expected: Record<string, number>;
  preview: Record<string, unknown>;
  handoff: (projectId: string, fixed: boolean) => { batch: unknown; origin: unknown };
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

async function createProject(name: string): Promise<string> {
  const res = await http.post('/api/projects').send({ name }).expect(201);
  return res.body.data.id as string;
}

async function uploadOk(projectId: string, files: { name: string; content: string }[], timingMode?: string) {
  let req = http.post(`/api/projects/${projectId}/uploads`);
  if (timingMode) req = req.field('timingMode', timingMode);
  for (const f of files) req = req.attach('files', Buffer.from(f.content, 'utf-8'), f.name);
  const res = await req;
  assert.equal(res.status, 200);
  return res.body.data;
}

describe('G2 relations, fill, conflict', () => {
  it('does not attach missing-parent C to A and marks jump unavailable', async () => {
    const id = await createProject('missing-b');
    const [A, , C] = vectors.orders;
    await uploadOk(id, [file('a.json', A), file('c.json', C)]);
    const list = (await http.get(`/api/projects/${id}/traces`)).body.data;
    assert.equal(list.total, 1);
    const grand = (await http.get(`/api/projects/${id}/traces/order-grand`)).body.data;
    assert.equal(grand.parentTraceId, 'order-child');
    const root = (await http.get(`/api/projects/${id}/traces/order-root`)).body.data;
    const nested = root.spans.find((s: { linkedTraceId: string | null }) => s.linkedTraceId === 'order-child');
    assert.equal(nested.linkedTraceAvailable, false);
    const summary = (await http.get(`/api/projects/${id}/analytics`)).body.data.summary;
    assert.equal(summary.totalRequests, 1);
    assert.equal(summary.totalTokens, 185);
  });

  it('fills unique child files when nested details are absent', async () => {
    const id = await createProject('fill');
    await uploadOk(id, vectors.references.map((r, i) => file(`r${i}.json`, r)));
    const root = (await http.get(`/api/projects/${id}/traces/order-root`)).body.data;
    assert.ok(root.spans.some((s: { name: string }) => s.name === 'lookup_order'));
    assert.equal(root.coverage, 'complete');
    const summary = (await http.get(`/api/projects/${id}/analytics`)).body.data.summary;
    assert.equal(summary.totalTokens, 185);
  });

  it('marks conflict, keeps nested details, and leaves multi-parent files as roots', async () => {
    const id = await createProject('conflict');
    const child = {
      runId: 'kid', agentName: 'kid', createdAt: '2026-12-01T08:00:00.000Z', output: 'x',
      steps: [{ type: 'plan', startedAt: 1, endedAt: 2 }],
    };
    const p1 = {
      runId: 'p1', agentName: 'p1', createdAt: '2026-12-01T08:00:00.000Z', output: 'x',
      steps: [{ type: 'delegation', agent: 'kid', childRunId: 'kid', startedAt: 1, endedAt: 4, steps: [{ type: 'final', startedAt: 3, endedAt: 3 }] }],
    };
    const p2 = {
      runId: 'p2', agentName: 'p2', createdAt: '2026-12-01T08:00:00.000Z', output: 'x',
      steps: [{ type: 'delegation', agent: 'kid', childRunId: 'kid', startedAt: 1, endedAt: 4 }],
    };
    await uploadOk(id, [file('k.json', child), file('p1.json', p1), file('p2.json', p2)]);
    const kid = (await http.get(`/api/projects/${id}/traces/kid`)).body.data;
    assert.equal(kid.parentTraceId, null);
    const d1 = (await http.get(`/api/projects/${id}/traces/p1`)).body.data;
    assert.equal(d1.coverage, 'conflict');
    assert.equal(d1.spans.some((s: { type: string }) => s.type === 'final'), false);
    const roots = (await http.get(`/api/projects/${id}/traces`)).body.data;
    assert.equal(roots.total, 3);
  });

  it('restores roots after delete and keeps replace consistent', async () => {
    const id = await createProject('mut');
    const [A, B, C] = vectors.orders;
    await uploadOk(id, [file('a.json', A), file('b.json', B), file('c.json', C)]);
    await http.delete(`/api/projects/${id}/traces/order-child`).expect(200);
    const grand = (await http.get(`/api/projects/${id}/traces/order-grand`)).body.data;
    assert.equal(grand.parentTraceId, 'order-child');
    await http.delete(`/api/projects/${id}/traces/order-root`).expect(200);
    const after = (await http.get(`/api/projects/${id}/traces/order-grand`)).body.data;
    assert.equal(after.parentTraceId, null);
    await uploadOk(id, [file('a.json', A), file('b.json', B)]);
    assert.equal((await http.get(`/api/projects/${id}/traces/order-child`)).body.data.parentTraceId, 'order-root');
  });
});

describe('G2 timing, execution, tokens, analytics', () => {
  it('marks auto equal delegation ambiguous and leaves invalid timing unavailable', async () => {
    const id = await createProject('time2');
    const del = {
      runId: 'del-eq', agentName: 'ops', createdAt: '2026-12-01T08:00:00.000Z', output: 'x',
      steps: [{ type: 'delegation', agent: 'x', childRunId: 'nope', startedAt: Date.parse('2026-12-01T08:00:00.010Z'), endedAt: Date.parse('2026-12-01T08:00:00.010Z') }],
    };
    await uploadOk(id, [file('d.json', del), file('inv.json', vectors.edges.invalid)], 'auto');
    const d = (await http.get(`/api/projects/${id}/traces/del-eq`)).body.data.spans[0];
    assert.equal(d.ambiguousTiming, true);
    const inv = (await http.get(`/api/projects/${id}/traces/invalid`)).body.data;
    assert.equal(inv.spans[0].timing, 'unavailable');
    assert.equal(inv.spans[0].elapsedMs, null);
    assert.equal(inv.spans[1].timing, 'unavailable');
    assert.notEqual(inv.durationMs, 0);
  });

  it('does not count unknown errors as execution failures and resets retry after success', async () => {
    const id = await createProject('exec2');
    await uploadOk(id, [file('u.json', vectors.edges.unknown), file('r.json', vectors.edges.retry)]);
    const unknown = (await http.get(`/api/projects/${id}/traces/unknown`)).body.data;
    assert.equal(unknown.executionErrors, 0);
    const retry = (await http.get(`/api/projects/${id}/traces/retry`)).body.data;
    assert.equal(retry.retries, 1);
    const listed = (await http.get(`/api/projects/${id}/traces`).query({ q: 'unknown' })).body.data.items[0];
    assert.equal(listed.executionErrors, 0);
    const summary = (await http.get(`/api/projects/${id}/analytics`).query({ name: 'ops' })).body.data.summary;
    assert.equal(summary.executionErrors, 1);
  });

  it('prices orders at 0.00044 and keeps classify usage unknown', async () => {
    const id = await createProject('price');
    await uploadOk(id, vectors.orders.map((r, i) => file(`o${i}.json`, r)));
    await http.put('/api/settings/pricing/models/qa-model').send({ inputPerMillion: 2, outputPerMillion: 4 }).expect(200);
    const summary = (await http.get(`/api/projects/${id}/analytics`).query({ source: 'elpis-agent', name: 'orders' })).body.data.summary;
    assert.equal(summary.totalRequests, 1);
    assert.equal(summary.inputTokens, 150);
    assert.equal(summary.outputTokens, 35);
    assert.equal(summary.totalTokens, 185);
    assert.ok(Math.abs(summary.cost.amount - 0.00044) < 1e-12);
    const other = await createProject('cls');
    await uploadOk(other, [file('c.json', vectors.classify)]);
    const cls = (await http.get(`/api/projects/${other}/analytics`)).body.data.summary;
    assert.equal(cls.totalTokens, null);
    assert.equal(cls.cost.status, 'no_usage');
    await http.delete('/api/settings/pricing/models/qa-model').expect(200);
  });

  it('reports parallel wall 100 and cumulative step time separately', async () => {
    const id = await createProject('wall');
    await uploadOk(id, [file('p.json', vectors.edges.parallel)], 'interval');
    const detail = (await http.get(`/api/projects/${id}/traces/parallel`)).body.data;
    assert.equal(detail.durationMs, 100);
    const cum = detail.spans.reduce((n: number, s: { elapsedMs: number | null }) => n + (s.elapsedMs ?? 0), 0);
    assert.equal(cum, 160);
  });
});

describe('G2 eval preview', () => {
  it('matches vectors.handoff and omits unaudited output', async () => {
    const id = await createProject('eval');
    await uploadOk(id, [file('a.json', vectors.orders[0])]);
    const res = await http.post(`/api/projects/${id}/traces/order-root/eval-preview`).send(vectors.preview).expect(200);
    const expected = vectors.handoff(id, false);
    assert.deepEqual(res.body.data.batch, expected.batch);
    assert.deepEqual(res.body.data.origin, expected.origin);
    const { output: _, ...noOut } = vectors.preview;
    const omitted = await http.post(`/api/projects/${id}/traces/order-root/eval-preview`).send(noOut).expect(200);
    assert.equal(omitted.body.data.batch.observations[0].output, undefined);
    assert.ok(omitted.body.data.warnings.length);
    await http.post(`/api/projects/${id}/traces/order-root/eval-preview`).send({ ...vectors.preview, caseId: 'order-root' }).expect(400);
  });

  it('omits steps on unknown errors instead of forging success', async () => {
    const id = await createProject('eval-neg');
    await uploadOk(id, [file('u.json', vectors.edges.unknown)]);
    const res = await http.post(`/api/projects/${id}/traces/unknown/eval-preview`).send({
      ...vectors.preview, caseId: 'u-1',
    }).expect(200);
    assert.equal(res.body.data.batch.observations[0].steps, undefined);
    assert.ok(res.body.data.warnings.length);
  });
});

describe('G2 RAG, auto, compare, v2 restart', () => {
  it('syncs, auto-imports, analyzes documents and compares', async () => {
    const qa = ensureQaDir();
    const ragDir = resolve(qa, 'rag');
    mkdirSync(resolve(ragDir, 'knowledge-bases'), { recursive: true });
    mkdirSync(resolve(ragDir, 'documents/doc'), { recursive: true });
    mkdirSync(resolve(ragDir, 'rag-traces'), { recursive: true });
    writeFileSync(resolve(ragDir, 'knowledge-bases/qa-kb.json'), JSON.stringify({ id: 'qa-kb', name: 'Shipping KB' }));
    writeFileSync(resolve(ragDir, 'documents/doc/meta.json'), JSON.stringify({ knowledgeBaseId: 'qa-kb', id: 'doc', name: 'Guide.txt' }));
    writeFileSync(resolve(ragDir, 'documents/doc/chunks.json'), JSON.stringify([{ chunkId: 'q1', content: 'Synthetic delivery guide' }]));
    writeFileSync(resolve(ragDir, 'rag-traces/qa.json'), JSON.stringify(vectors.rag));

    const sync = await http.post('/api/sync').send({ dataDir: ragDir }).expect(200);
    assert.equal(sync.body.data.kbsSynced, 1);
    const docs = (await http.get('/api/projects/qa-kb/documents').expect(200)).body.data;
    assert.ok(docs);
    const auto = await http.post('/api/uploads/auto').attach('files', Buffer.from(JSON.stringify(vectors.rag)), 'rag.json');
    assert.equal(auto.status, 200);
    const cmp = await http.get('/api/compare').query({ ids: 'qa-kb' }).expect(200);
    assert.equal(cmp.body.data[0].id, 'qa-kb');
  });

  it('reopens a synthetic v2 database without recomputing stored timing', async () => {
    const qa = ensureQaDir();
    const dbPath = resolve(qa, 'legacy-v2.db');
    const first = await createApp(isolatedConfig({ databasePath: dbPath }), { logger: false });
    await first.init();
    const client = request(first.getHttpServer());
    const created = await client.post('/api/projects').send({ name: 'legacy' }).expect(201);
    const pid = created.body.data.id as string;
    await client.post(`/api/projects/${pid}/uploads`).attach(
      'files',
      Buffer.from(JSON.stringify({ success: true, data: [vectors.edges.point, vectors.rag] })),
      'legacy.json',
    );
    await first.close();

    const db = new Database(dbPath);
    const raw = JSON.stringify(vectors.edges.point);
    db.prepare(`UPDATE traces SET content_hash = ?, metadata = '{}' WHERE trace_id = 'point'`).run(
      createHash('sha256').update(raw).digest('hex'),
    );
    db.prepare(`UPDATE spans SET elapsed_ms = 50, timing = 'inferred' WHERE name = 'lookup_order'`).run();
    db.close();

    const second = await createApp(isolatedConfig({ databasePath: dbPath }), { logger: false });
    await second.init();
    const again = request(second.getHttpServer());
    const detail = (await again.get(`/api/projects/${pid}/traces/point`).expect(200)).body.data;
    assert.equal(detail.spans[0].elapsedMs, 50);
    assert.equal(detail.spans[0].timing, 'inferred');
    const roots = (await again.get(`/api/projects/${pid}/traces`).expect(200)).body.data;
    assert.equal(roots.total, 2);
    await second.close();
  });
});
