import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';
import { file } from './fixtures.js';
import { isolatedConfig } from './qa-config.js';

type Vectors = {
  orders: { runId: string; agentName: string }[];
  classify: { runId: string };
  rag: Record<string, unknown>;
  edges: Record<string, Record<string, unknown>>;
  expected: {
    totalRequests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    stepErrorCount: number;
    wall: number;
    legacy: number;
    interval: number;
  };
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
  assert.equal(res.body.data.kbId, null);
  return res.body.data.id as string;
}

async function upload(
  projectId: string,
  files: { name: string; content: string }[],
  timingMode?: string,
) {
  let req = http.post(`/api/projects/${projectId}/uploads`);
  if (timingMode !== undefined) req = req.field('timingMode', timingMode);
  for (const f of files) {
    req = req.attach('files', Buffer.from(f.content, 'utf-8'), f.name);
  }
  return req;
}

async function uploadOk(
  projectId: string,
  files: { name: string; content: string }[],
  timingMode?: string,
) {
  const res = await upload(projectId, files, timingMode);
  assert.equal(res.status, 200);
  return res;
}

describe('O2 apps without KB', () => {
  it('creates an empty app with hasAgent/hasRag false and no kbId', async () => {
    const id = await createProject('orders');
    const got = (await http.get(`/api/projects/${id}`).expect(200)).body.data;
    assert.equal(got.kbId, null);
    assert.equal(got.hasAgent, false);
    assert.equal(got.hasRag, false);
    const listed = (await http.get('/api/projects').expect(200)).body.data as {
      id: string; hasAgent: boolean; hasRag: boolean;
    }[];
    const row = listed.find((p) => p.id === id);
    assert.equal(row?.hasAgent, false);
    assert.equal(row?.hasRag, false);
  });
});

describe('O2 import limits, timingMode, reimport, cross-source', () => {
  it('rejects invalid timingMode and preview with 40001', async () => {
    const id = await createProject('mode');
    const bad = await upload(id, [file('p.json', vectors.edges.point)], 'preview');
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 40001);
    assert.match(bad.body.message, /Invalid timingMode/);
  });

  it('treats same payload+mode as unchanged and mode switch as updated', async () => {
    const id = await createProject('reimport');
    const first = await upload(id, [file('point.json', vectors.edges.point)], 'auto');
    assert.equal(first.status, 200);
    assert.equal(first.body.data.created, 1);
    const again = await upload(id, [file('point.json', vectors.edges.point)], 'auto');
    assert.deepEqual(
      [again.body.data.created, again.body.data.updated, again.body.data.unchanged],
      [0, 0, 1],
    );
    const switched = await upload(id, [file('point.json', vectors.edges.point)], 'interval');
    assert.equal(switched.body.data.updated, 1);
    const detail = (await http.get(`/api/projects/${id}/traces/point`).expect(200)).body.data;
    assert.equal(detail.timingMode, 'interval');
    const span = detail.spans[0];
    assert.equal(span.elapsedMs, 0);
    assert.equal(span.timing, 'recorded');
  });

  it('infers ~50ms for auto point and records 0 for interval', async () => {
    const id = await createProject('timing');
    await uploadOk(id, [file('point.json', vectors.edges.point)], 'auto');
    const auto = (await http.get(`/api/projects/${id}/traces/point`)).body.data.spans[0];
    assert.equal(auto.timing, 'inferred');
    assert.equal(auto.elapsedMs, vectors.expected.legacy);
    assert.equal(auto.ambiguousTiming, true);

    const other = await createProject('timing-interval');
    await uploadOk(other, [file('point.json', vectors.edges.point)], 'interval');
    const interval = (await http.get(`/api/projects/${other}/traces/point`)).body.data.spans[0];
    assert.equal(interval.elapsedMs, vectors.expected.interval);
    assert.equal(interval.timing, 'recorded');
  });

  it('rejects more than 1000 records in one file', async () => {
    const id = await createProject('limit-records');
    const many = Array.from({ length: 1001 }, (_, i) => ({
      ...vectors.classify,
      runId: `r-${i}`,
    }));
    const res = await upload(id, [file('many.json', many)]);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.failed, 1);
    assert.match(res.body.data.files[0].error, /1000/);
  });

  it('refuses to overwrite the same id from another source', async () => {
    const id = await createProject('cross');
    await uploadOk(id, [file('a.json', vectors.classify)]);
    const ragSame = { ...vectors.rag, traceId: vectors.classify.runId };
    const res = await upload(id, [file('rag.json', ragSame)]);
    assert.equal(res.body.data.failed, 1);
    assert.match(
      (res.body.data.files[0].error as string) + JSON.stringify(res.body.data.files[0].recordErrors ?? []),
      /其他来源|拒绝覆盖/,
    );
    const kept = (await http.get(`/api/projects/${id}/traces/${vectors.classify.runId}`)).body.data;
    assert.equal(kept.source, 'elpis-agent');
    assert.equal(kept.name, 'classify');
  });
});

describe('O2 orders chain, stats, execution, MCP', () => {
  it('dedups A→B→C regardless of upload order and counts root tokens 150/35/185', async () => {
    const id = await createProject('orders-chain');
    const A = vectors.orders[0]!;
    const B = vectors.orders[1]!;
    const C = vectors.orders[2]!;
    const report = await upload(id, [
      file('c.json', C),
      file('a.json', A),
      file('b.json', B),
    ]);
    assert.equal(report.status, 200);
    assert.equal(report.body.data.created, 3);

    const list = (await http.get(`/api/projects/${id}/traces`).expect(200)).body.data;
    assert.equal(list.total, 1);
    assert.equal(list.items[0].traceId, A.runId);
    assert.equal(list.items[0].hasOutput, true);
    assert.equal(list.items[0].executionErrors, 1);
    assert.equal(list.items[0].inputTokens, vectors.expected.inputTokens);
    assert.equal(list.items[0].outputTokens, vectors.expected.outputTokens);
    assert.equal(list.items[0].totalTokens, vectors.expected.totalTokens);

    const child = (await http.get(`/api/projects/${id}/traces/${B.runId}`)).body.data;
    assert.equal(child.parentTraceId, A.runId);
    const grand = (await http.get(`/api/projects/${id}/traces/${C.runId}`)).body.data;
    assert.equal(grand.parentTraceId, B.runId);

    const root = (await http.get(`/api/projects/${id}/traces/${A.runId}`)).body.data;
    assert.equal(root.status, 'success');
    assert.equal(root.output, '已发货');
    assert.equal(root.hasOutput, true);
    const lookup = root.spans.find((s: { name: string }) => s.name === 'lookup_order');
    assert.equal(lookup.execution, 'failed');
    assert.equal(lookup.mcp, true);
    assert.equal(lookup.errorCode, 'TOOL_ERROR');
    const plan = root.spans.find((s: { type: string }) => s.type === 'plan');
    assert.equal(plan.execution, 'planned');

    const raw = await http.get(`/api/projects/${id}/traces/${A.runId}/raw`).expect(200);
    assert.deepEqual(JSON.parse(raw.text), A);

    const summary = (await http.get(`/api/projects/${id}/analytics`).query({
      source: 'elpis-agent',
      name: 'orders',
    })).body.data.summary;
    assert.equal(summary.totalRequests, vectors.expected.totalRequests);
    assert.equal(summary.inputTokens, 150);
    assert.equal(summary.outputTokens, 35);
    assert.equal(summary.totalTokens, 185);
    assert.equal(summary.stepErrorCount, vectors.expected.stepErrorCount);

    const caps = (await http.get(`/api/projects/${id}`)).body.data;
    assert.equal(caps.hasAgent, true);
    assert.equal(caps.hasRag, false);
  });

  it('classifies rejection, retry, empty output, sandbox and ignores name guesses', async () => {
    const id = await createProject('evidence');
    await uploadOk(id, [
      file('corrected.json', vectors.edges.corrected),
      file('retry.json', vectors.edges.retry),
      file('empty.json', vectors.edges.empty),
      file('parallel.json', vectors.edges.parallel),
      file('unknown.json', vectors.edges.unknown),
    ]);

    const corrected = (await http.get(`/api/projects/${id}/traces/corrected`)).body.data;
    const blocked = corrected.spans.find((s: { errorCode: string | null }) => s.errorCode === 'GUARDRAIL_BLOCKED');
    assert.equal(blocked.execution, 'rejected');
    assert.equal(corrected.blockedSteps, 1);
    const ok = corrected.spans.find((s: { name: string; execution?: string }) => s.name === 'lookup_order' && s.execution === 'succeeded');
    assert.equal(ok.retry, true);

    const retry = (await http.get(`/api/projects/${id}/traces/retry`)).body.data;
    assert.equal(retry.retries, 1);
    assert.equal(retry.executionErrors, 1);

    const empty = (await http.get(`/api/projects/${id}/traces/empty`)).body.data;
    assert.equal(empty.hasOutput, true);
    assert.equal(empty.output, '');

    const parallel = (await http.get(`/api/projects/${id}/traces/parallel`)).body.data;
    assert.equal(parallel.durationMs, vectors.expected.wall);
    const marked = parallel.spans.find((s: { sandbox?: unknown }) => s.sandbox);
    assert.deepEqual(marked.sandbox, { executionId: 'qa-1', operation: 'read', status: 'success' });
    const guess = parallel.spans.find((s: { name: string }) => s.name === 'sandbox_guess');
    assert.equal(guess.sandbox, undefined);
    assert.equal(guess.mcp, undefined);

    const unknown = (await http.get(`/api/projects/${id}/traces/unknown`)).body.data;
    const u = unknown.spans.find((s: { name: string }) => s.name === 'lookup_order');
    assert.equal(u.execution, 'unknown');
    assert.notEqual(u.execution, 'succeeded');
  });
});

describe('O2 isolation and RAG compatibility', () => {
  it('keeps the same runId independent across two apps', async () => {
    const orders = await createProject('app-orders');
    const classify = await createProject('app-classify');
    await uploadOk(orders, [file('a.json', vectors.orders[0]!)]);
    await uploadOk(classify, [file('c.json', vectors.classify)]);

    const a = (await http.get(`/api/projects/${orders}/traces/${vectors.orders[0]!.runId}`)).body.data;
    const b = (await http.get(`/api/projects/${classify}/traces/${vectors.classify.runId}`)).body.data;
    assert.equal(a.name, 'orders');
    assert.equal(b.name, 'classify');
    assert.equal(a.totalTokens, 185);
    assert.equal(b.totalTokens, null);
    assert.equal(b.usageStatus, 'unknown');
    await http.get(`/api/projects/${classify}/traces/order-child`).expect(404);

    const mixed = (await http.get(`/api/projects/${orders}/analytics`)).body.data.summary;
    assert.equal(mixed.totalRequests, 1);
    const sliced = (await http.get(`/api/projects/${classify}/analytics`).query({
      source: 'elpis-agent',
      name: 'classify',
    })).body.data.summary;
    assert.equal(sliced.totalRequests, 1);
    assert.equal(sliced.totalTokens, null);
  });

  it('uploads mixed agent+rag, syncs synthetic RAG dir, and keeps documents readable', async () => {
    const qa = process.env.QA;
    assert.ok(qa, 'QA dir required');
    const ragDir = resolve(qa, 'rag');
    mkdirSync(resolve(ragDir, 'knowledge-bases'), { recursive: true });
    mkdirSync(resolve(ragDir, 'documents/doc'), { recursive: true });
    mkdirSync(resolve(ragDir, 'rag-traces'), { recursive: true });
    writeFileSync(resolve(ragDir, 'knowledge-bases/qa-kb.json'), JSON.stringify({ id: 'qa-kb', name: 'Shipping KB' }));
    writeFileSync(
      resolve(ragDir, 'documents/doc/meta.json'),
      JSON.stringify({ knowledgeBaseId: 'qa-kb', id: 'doc', name: 'Guide.txt' }),
    );
    writeFileSync(
      resolve(ragDir, 'documents/doc/chunks.json'),
      JSON.stringify([{ chunkId: 'q1', content: 'Synthetic delivery guide' }]),
    );
    writeFileSync(resolve(ragDir, 'rag-traces/qa.json'), JSON.stringify(vectors.rag));

    const mixed = await createProject('mixed');
    const up = await upload(mixed, [
      file('classify.json', vectors.classify),
      file('rag.json', vectors.rag),
    ]);
    assert.equal(up.body.data.created, 2);
    const all = (await http.get(`/api/projects/${mixed}/traces`)).body.data;
    assert.equal(all.total, 2);
    const agentOnly = (await http.get(`/api/projects/${mixed}/traces`).query({ source: 'elpis-agent' })).body.data;
    const ragOnly = (await http.get(`/api/projects/${mixed}/traces`).query({ source: 'elpis-rag' })).body.data;
    assert.equal(agentOnly.total, 1);
    assert.equal(ragOnly.total, 1);

    const caps = (await http.get(`/api/projects/${mixed}`)).body.data;
    assert.equal(caps.hasAgent, true);
    assert.equal(caps.hasRag, true);

    const ragDetail = (await http.get(`/api/projects/${mixed}/traces/rag-1`)).body.data;
    assert.equal(ragDetail.source, 'elpis-rag');
    assert.equal(ragDetail.spans[0].output.hits[0].chunkId, 'q1');

    const sync = await http.post('/api/sync').send({ dataDir: ragDir }).expect(200);
    assert.equal(sync.body.data.kbsSynced, 1);
    assert.ok(sync.body.data.documentsSynced >= 1);
    const kb = (await http.get('/api/projects/qa-kb').expect(200)).body.data;
    assert.equal(kb.hasRag, true);
    const docs = (await http.get('/api/projects/qa-kb/documents').expect(200)).body.data;
    assert.ok(docs);
  });
});
