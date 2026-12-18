import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createApp } from '../src/bootstrap.js';
import { loadConfig } from '../src/config.js';
import {
  T0, abortedRun, childRun, file, guardrailRun, ragChat, ragFailed, ragRetrieval, supervisorRun,
} from './fixtures.js';

let app: NestExpressApplication;
let http: ReturnType<typeof request>;

before(async () => {
  app = await createApp(
    {
      ...loadConfig({}),
      databasePath: ':memory:',
      dashboardDir: '/nonexistent',
      rateLimitPerMinute: 100_000,
      uploadRateLimitPerMinute: 100_000,
    },
    { logger: false },
  );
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

async function upload(projectId: string, files: { name: string; content: string }[]) {
  let req = http.post(`/api/projects/${projectId}/uploads`);
  for (const f of files) {
    req = req.attach('files', Buffer.from(f.content, 'utf-8'), f.name);
  }
  const res = await req.expect(200);
  return res.body.data;
}

const ALL = [
  file('run-supervisor.json', supervisorRun),
  file('run-child.json', childRun),
  file('run-aborted.json', abortedRun),
  file('run-blocked.json', guardrailRun),
  file('rag-chat-1.json', ragChat),
  file('rag-chat-2.json', ragFailed),
  file('rag-retrieval-1.json', ragRetrieval),
];

describe('health', () => {
  it('reports ok', async () => {
    const res = await http.get('/api/health').expect(200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.status, 'ok');
  });
});

describe('projects', () => {
  it('creates, lists, updates and deletes', async () => {
    const id = await createProject('  demo  ');
    const got = await http.get(`/api/projects/${id}`).expect(200);
    assert.equal(got.body.data.name, 'demo');
    assert.equal(got.body.data.stats.traceCount, 0);
    assert.equal(got.body.data.stats.totalTokens, null);

    const list = await http.get('/api/projects').expect(200);
    assert.ok(list.body.data.some((p: { id: string }) => p.id === id));

    const patched = await http
      .patch(`/api/projects/${id}`)
      .send({ description: 'd', defaultModel: 'qwen-plus' })
      .expect(200);
    assert.equal(patched.body.data.description, 'd');
    assert.equal(patched.body.data.defaultModel, 'qwen-plus');
    assert.equal(patched.body.data.name, 'demo');

    await http.delete(`/api/projects/${id}`).expect(200);
    const missing = await http.get(`/api/projects/${id}`).expect(404);
    assert.deepEqual(missing.body, { success: false, code: 40401, message: '知识库不存在' });
  });

  it('validates input', async () => {
    const res = await http.post('/api/projects').send({ name: '   ' }).expect(400);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 40001);
    await http.post('/api/projects').send({ name: 'x'.repeat(81) }).expect(400);
  });
});

describe('upload → persist → query', () => {
  let projectId: string;

  before(async () => {
    projectId = await createProject('main');
  });

  it('imports good files and reports bad ones without failing the batch', async () => {
    const report = await upload(projectId, [
      ...ALL,
      file('broken.json', '{"runId":"x","steps":[]}  "trailing": true }'),
      file('empty.json', ''),
      file('other.json', { hello: 'world' }),
    ]);
    assert.equal(report.fileCount, 10);
    assert.equal(report.created, 7);
    assert.equal(report.updated, 0);
    assert.equal(report.unchanged, 0);
    assert.equal(report.failed, 3);

    const byName = new Map(report.files.map((f: { fileName: string }) => [f.fileName, f]));
    const broken = byName.get('broken.json') as { status: string; error: string };
    assert.equal(broken.status, 'failed');
    assert.match(broken.error, /不是合法的 JSON/);
    assert.match((byName.get('empty.json') as { error: string }).error, /文件内容为空/);
    assert.match((byName.get('other.json') as { error: string }).error, /无法识别的数据格式/);
    assert.deepEqual((byName.get('rag-chat-1.json') as { traces: unknown[] }).traces, [
      { traceId: 'rag-chat-1', source: 'elpis-rag', name: 'rag-chat', result: 'created' },
    ]);

    const stats = (await http.get(`/api/projects/${projectId}`)).body.data.stats;
    assert.equal(stats.traceCount, 7);
    assert.equal(stats.rootTraceCount, 6);
    assert.equal(stats.spanCount, 8 + 2 + 1 + 1 + 4 + 2 + 1);
    assert.deepEqual(stats.sources, [
      { source: 'elpis-agent', count: 4 },
      { source: 'elpis-rag', count: 3 },
    ]);
  });

  it('is idempotent: unchanged files are skipped, changed runs are replaced', async () => {
    const again = await upload(projectId, [file('rag-chat-1.json', ragChat)]);
    assert.deepEqual([again.created, again.updated, again.unchanged], [0, 0, 1]);

    // 运行结束后重新导出：同一个 runId，多了 final 步骤和 output
    const finished = {
      ...abortedRun,
      output: '你好',
      steps: [
        ...abortedRun.steps,
        { type: 'final', iteration: 2, output: '你好', startedAt: T0 + 86_401_500, endedAt: T0 + 86_401_500 },
      ],
    };
    const updated = await upload(projectId, [file('run-aborted.json', finished)]);
    assert.deepEqual([updated.created, updated.updated, updated.unchanged], [0, 1, 0]);

    const detail = (await http.get(`/api/projects/${projectId}/traces/run-aborted`)).body.data;
    assert.equal(detail.status, 'success');
    assert.equal(detail.output, '你好');
    assert.equal(detail.spans.length, 2);
    assert.equal((await http.get(`/api/projects/${projectId}`)).body.data.stats.traceCount, 7);

    // 恢复成未完成状态，后面的统计断言以它为准
    const restored = await upload(projectId, [file('run-aborted.json', abortedRun)]);
    assert.equal(restored.updated, 1);
  });

  it('returns the full parent/child span tree with payloads exactly as collected', async () => {
    const res = await http.get(`/api/projects/${projectId}/traces/run-supervisor`).expect(200);
    const t = res.body.data;
    assert.equal(t.traceId, 'run-supervisor');
    assert.equal(t.status, 'success');
    assert.equal(t.input, supervisorRun.input);
    assert.equal(t.output, supervisorRun.output);
    assert.equal(t.durationMs, 5000);
    assert.equal(t.totalTokens, 1700);
    assert.equal(t.errorCount, 1);
    assert.equal(t.parentTraceId, null);
    assert.equal(t.fileName, 'run-supervisor.json');

    assert.deepEqual(
      t.spans.map((s: { spanId: string; parentSpanId: string | null }) => [s.spanId, s.parentSpanId]),
      [
        ['s1', null], ['s2', null], ['s3', null], ['s4', null],
        ['s4.1', 's4'], ['s4.2', 's4'], ['s5', null], ['s6', null],
      ],
    );
    const tool = t.spans[1];
    assert.deepEqual(tool.input, { file_path: 'a.pdf' });
    assert.equal(tool.status, 'error');
    assert.equal(tool.errorCode, 'TOOL_ERROR');
    assert.equal(tool.errorMessage, 'file_path must be under data/resumes');
    assert.equal(tool.elapsedMs, 50);
    assert.equal(tool.timing, 'inferred');
    assert.equal(tool.durationMs, 0);

    const delegation = t.spans[3];
    assert.equal(delegation.linkedTraceId, 'run-child');
    assert.equal(delegation.linkedTraceAvailable, true);
    assert.equal(delegation.durationMs, 1020);
    assert.equal(t.spans[4].totalTokens, 500);
    assert.deepEqual(t.spans[6].output, { total: 82 });
  });

  it('serves RAG details: hits, model, usage, redaction', async () => {
    const t = (await http.get(`/api/projects/${projectId}/traces/rag-chat-1`).expect(200)).body.data;
    assert.equal(t.source, 'elpis-rag');
    assert.equal(t.input, 'homePage 禁止写哪种前缀？');
    assert.equal(t.output, '禁止写双前缀。');
    assert.deepEqual(t.models, ['qwen-plus']);
    assert.equal(t.metadata.knowledgeBaseId, 'kb-1');
    const [retrieval, , prompt, llm] = t.spans;
    assert.equal(retrieval.category, 'retrieval');
    assert.equal(retrieval.output.hits.length, 2);
    assert.deepEqual(retrieval.output, ragChat.steps[0]!.output);
    assert.deepEqual(prompt.output, { redacted: true });
    assert.equal(llm.model, 'qwen-plus');
    assert.deepEqual([llm.inputTokens, llm.outputTokens, llm.totalTokens], [3000, 1000, 4000]);
    assert.equal(llm.durationMs, 2000);
  });

  it('serves the original record untouched', async () => {
    const res = await http.get(`/api/projects/${projectId}/traces/rag-chat-1/raw`).expect(200);
    assert.match(res.headers['content-disposition'], /rag-chat-1\.json/);
    assert.deepEqual(JSON.parse(res.text), ragChat);
  });

  it('links child runs to their parent regardless of upload order', async () => {
    const child = (await http.get(`/api/projects/${projectId}/traces/run-child`)).body.data;
    assert.equal(child.parentTraceId, 'run-supervisor');

    // 先上传子运行、再上传父运行
    const other = await createProject('order');
    await upload(other, [file('c.json', childRun)]);
    assert.equal(
      (await http.get(`/api/projects/${other}/traces/run-child`)).body.data.parentTraceId,
      null,
    );
    await upload(other, [file('p.json', supervisorRun)]);
    assert.equal(
      (await http.get(`/api/projects/${other}/traces/run-child`)).body.data.parentTraceId,
      'run-supervisor',
    );
    // 删除父运行后，子运行恢复为独立运行
    await http.delete(`/api/projects/${other}/traces/run-supervisor`).expect(200);
    assert.equal(
      (await http.get(`/api/projects/${other}/traces/run-child`)).body.data.parentTraceId,
      null,
    );
    await http.get(`/api/projects/${other}/traces/run-supervisor`).expect(404);
  });

  describe('trace list', () => {
    const list = async (query: Record<string, string | number | boolean> = {}) =>
      (await http.get(`/api/projects/${projectId}/traces`).query(query).expect(200)).body.data;
    const ids = (data: { items: { traceId: string }[] }) => data.items.map((i) => i.traceId);

    it('lists root traces newest first and hides delegated child runs by default', async () => {
      const data = await list();
      assert.equal(data.total, 6);
      assert.deepEqual(ids(data), [
        'run-aborted', 'rag-retrieval-1', 'rag-chat-2', 'rag-chat-1', 'run-blocked', 'run-supervisor',
      ]);
      const withChildren = await list({ includeChildren: true });
      assert.equal(withChildren.total, 7);
      assert.ok(ids(withChildren).includes('run-child'));

      const row = data.items.find((i: { traceId: string }) => i.traceId === 'rag-chat-1');
      assert.equal(row.name, 'rag-chat');
      assert.equal(row.inputPreview, 'homePage 禁止写哪种前缀？');
      assert.equal(row.status, 'success');
      assert.equal(row.durationMs, 2501);
      assert.equal(row.totalTokens, 4000);
      assert.deepEqual(row.models, ['qwen-plus']);
      assert.equal(row.startedAt, T0 + 60_000);
      // 没配单价：成本未知，而不是 0
      assert.equal(row.cost.amount, null);
      assert.equal(row.cost.status, 'unknown');
      const blocked = data.items.find((i: { traceId: string }) => i.traceId === 'run-blocked');
      assert.equal(blocked.cost.status, 'no_usage');
      assert.equal(blocked.totalTokens, null);
    });

    it('filters by status, source, name, model, errors and time', async () => {
      assert.deepEqual(ids(await list({ status: 'error' })), ['rag-chat-2']);
      assert.deepEqual(ids(await list({ status: 'incomplete' })), ['run-aborted']);
      assert.deepEqual(ids(await list({ status: 'blocked' })), ['run-blocked']);
      assert.equal((await list({ status: 'success' })).total, 3);
      assert.equal((await list({ source: 'elpis-rag' })).total, 3);
      assert.deepEqual(ids(await list({ name: 'rag-retrieval' })), ['rag-retrieval-1']);
      assert.deepEqual(ids(await list({ model: 'qwen-plus' })), ['rag-chat-2', 'rag-chat-1']);
      assert.deepEqual(ids(await list({ hasError: true })), ['rag-chat-2', 'run-supervisor']);
      assert.deepEqual(ids(await list({ from: T0 + 60_000, to: T0 + 120_000 })), [
        'rag-chat-2', 'rag-chat-1',
      ]);
      assert.equal((await list({ from: T0 + 86_400_000 })).total, 1);
    });

    it('searches by trace id and input text; treats % and _ literally', async () => {
      assert.deepEqual(ids(await list({ q: 'retrieval-1' })), ['rag-retrieval-1']);
      assert.deepEqual(ids(await list({ q: 'homePage' })), ['rag-chat-1']);
      assert.equal((await list({ q: '%' })).total, 0);
      assert.equal((await list({ q: 'run_' })).total, 0);
    });

    it('sorts by duration and tokens with nulls last, and paginates', async () => {
      assert.deepEqual(ids(await list({ sort: 'durationMs', order: 'desc' })), [
        'run-supervisor', 'rag-chat-1', 'rag-chat-2', 'run-aborted', 'rag-retrieval-1', 'run-blocked',
      ]);
      assert.deepEqual(ids(await list({ sort: 'durationMs', order: 'asc' })).slice(0, 2), [
        'rag-retrieval-1', 'run-aborted',
      ]);
      assert.deepEqual(ids(await list({ sort: 'totalTokens' })).slice(0, 3), [
        'rag-chat-1', 'run-supervisor', 'run-aborted',
      ]);

      const p1 = await list({ pageSize: 4, page: 1 });
      const p2 = await list({ pageSize: 4, page: 2 });
      assert.equal(p1.items.length, 4);
      assert.equal(p2.items.length, 2);
      assert.equal(p2.total, 6);
      assert.equal(new Set([...ids(p1), ...ids(p2)]).size, 6);
    });

    it('rejects invalid queries and caps page size', async () => {
      await http.get(`/api/projects/${projectId}/traces`).query({ status: 'nope' }).expect(400);
      await http.get(`/api/projects/${projectId}/traces`).query({ pageSize: 101 }).expect(400);
      await http.get(`/api/projects/${projectId}/traces`).query({ sort: 'raw' }).expect(400);
    });

    it('exposes filter options from real data', async () => {
      const f = (await http.get(`/api/projects/${projectId}/filters`).expect(200)).body.data;
      assert.deepEqual(f.models, ['qwen-plus']);
      assert.deepEqual(f.sources, ['elpis-agent', 'elpis-rag']);
      assert.ok(f.names.includes('studio-supervisor') && f.names.includes('rag-chat'));
      assert.equal(f.firstTraceAt, T0);
      assert.equal(f.lastTraceAt, T0 + 86_400_000);
    });
  });

  describe('analytics', () => {
    const analytics = async (query: Record<string, string | number> = {}) =>
      (await http.get(`/api/projects/${projectId}/analytics`).query(query).expect(200)).body.data;

    it('computes request, latency and token statistics from stored traces', async () => {
      const a = await analytics();
      const s = a.summary;
      assert.equal(s.totalRequests, 6);
      assert.deepEqual(
        [s.successCount, s.errorCount, s.incompleteCount, s.blockedCount],
        [3, 1, 1, 1],
      );
      assert.equal(s.successRate, 0.5);
      assert.equal(s.errorRate, 1 / 6);
      // 有耗时的 5 条：200, 800, 900, 2501, 5000
      assert.equal(s.avgLatencyMs, 9401 / 5);
      assert.equal(s.p50LatencyMs, 900);
      assert.equal(s.p95LatencyMs, 5000);
      assert.equal(s.p99LatencyMs, 5000);
      assert.equal(s.maxLatencyMs, 5000);
      // 子运行的用量已包含在父运行里，不重复计算
      assert.deepEqual([s.inputTokens, s.outputTokens, s.totalTokens], [4450, 1310, 5760]);
      assert.equal(s.tracesWithUsage, 3);
      assert.equal(s.stepErrorCount, 2);
      assert.equal(s.tracesWithStepErrors, 2);

      assert.deepEqual(a.range, {
        from: T0, to: T0 + 86_400_000, dataFrom: T0, dataTo: T0 + 86_400_000, bucketMs: 3_600_000,
      });
    });

    it('reports unknown cost as unknown until prices are configured', async () => {
      const a = await analytics();
      assert.equal(a.summary.cost.amount, null);
      assert.equal(a.summary.cost.status, 'unknown');
      assert.equal(a.summary.avgCostPerRequest.amount, null);
      assert.ok(a.models.every((m: { cost: number | null }) => m.cost === null));
      assert.ok(a.series.every((b: { cost: number | null }) => b.cost === null));
    });

    it('builds a continuous hourly series aligned to the client timezone', async () => {
      const a = await analytics({ tzOffsetMinutes: 480 });
      assert.equal(a.series.length, 25);
      const first = a.series[0];
      assert.equal(first.t, T0);
      assert.equal(first.requests, 5);
      assert.deepEqual([first.success, first.error, first.incomplete], [3, 1, 0]);
      assert.equal(first.errorRate, 0.2);
      assert.equal(first.totalTokens, 5700);
      assert.equal(first.p95LatencyMs, 5000);
      assert.equal(first.stepErrors, 2);
      const empty = a.series[1];
      assert.deepEqual(
        [empty.requests, empty.avgLatencyMs, empty.totalTokens, empty.cost],
        [0, null, null, null],
      );
      const last = a.series[24];
      assert.equal(last.t, T0 + 86_400_000);
      assert.deepEqual([last.requests, last.incomplete, last.totalTokens], [1, 1, 60]);

      // 半小时时区下，小时桶对齐到本地整点
      const india = await analytics({ tzOffsetMinutes: 330 });
      assert.equal(india.series[0].t, T0 - 30 * 60_000);
    });

    it('breaks down models, span categories, slowest traces and errors', async () => {
      const a = await analytics();
      assert.deepEqual(
        a.models.map((m: Record<string, unknown>) => [m.model, m.calls, m.requests, m.inputTokens, m.outputTokens, m.totalTokens]),
        [
          ['qwen-plus', 1, 1, 3000, 1000, 4000],
          [null, 3, 2, 1450, 310, 1760],
        ],
      );

      const cat = new Map(a.spanCategories.map((c: { category: string }) => [c.category, c])) as Map<
        string,
        { count: number; errorCount: number; totalDurationMs: number; inferredCount: number }
      >;
      // llm：supervisor 的两次 plan（2000 + 1000 推算）、aborted 的 plan（800 推算）、两次 LLM Generation
      assert.equal(cat.get('llm')!.count, 5);
      assert.equal(cat.get('llm')!.totalDurationMs, 2000 + 1000 + 800 + 2000 + 600);
      assert.equal(cat.get('llm')!.inferredCount, 3);
      assert.equal(cat.get('llm')!.errorCount, 1);
      assert.equal(cat.get('retrieval')!.count, 3);
      assert.equal(cat.get('retrieval')!.totalDurationMs, 1000);
      assert.equal(cat.get('tool')!.errorCount, 1);
      assert.equal(cat.has('delegation'), false);

      assert.deepEqual(
        a.slowest.map((t: { traceId: string }) => t.traceId),
        ['run-supervisor', 'rag-chat-1', 'rag-chat-2', 'run-aborted', 'rag-retrieval-1'],
      );

      assert.equal(a.errors.total, 2);
      const messages = a.errors.top.map((e: { message: string }) => e.message).sort();
      assert.deepEqual(messages, ['file_path must be under data/resumes', 'upstream 429']);
      const toolError = a.errors.top.find((e: { step: string }) => e.step === 'parse_resume');
      assert.deepEqual(
        [toolError.code, toolError.count, toolError.traceCount, toolError.sampleTraceId],
        ['TOOL_ERROR', 1, 1, 'run-supervisor'],
      );
      assert.deepEqual(
        a.errors.failedSteps.map((e: { step: string }) => e.step).sort(),
        ['LLM Generation', 'parse_resume'],
      );

      const chat = a.names.find((n: { name: string }) => n.name === 'rag-chat');
      assert.deepEqual([chat.requests, chat.success, chat.error], [2, 1, 1]);
    });

    it('restricts every statistic to the requested time range', async () => {
      const a = await analytics({ from: T0 + 60_000, to: T0 + 200_000 });
      assert.equal(a.summary.totalRequests, 3);
      assert.equal(a.summary.totalTokens, 4000);
      assert.equal(a.errors.total, 1);
      assert.equal(a.range.bucketMs, 300_000);
      assert.deepEqual(a.models.map((m: { model: string }) => m.model), ['qwen-plus']);
      const empty = await analytics({ from: T0 + 10 * 86_400_000 });
      assert.equal(empty.summary.totalRequests, 0);
      assert.equal(empty.summary.successRate, null);
      assert.equal(empty.summary.totalTokens, null);
      assert.equal(empty.summary.cost.status, 'no_usage');
      await http.get(`/api/projects/${projectId}/analytics`).query({ from: 5, to: 1 }).expect(400);
    });

    it('prices usage once model prices are configured', async () => {
      await http
        .put('/api/settings/pricing/models/qwen-plus')
        .send({ inputPerMillion: 2, outputPerMillion: 8 })
        .expect(200);
      await http.put('/api/settings/pricing/models/x').send({ inputPerMillion: -1, outputPerMillion: 1 }).expect(400);

      // 只有 RAG 的用量带模型：部分可计价
      let a = await analytics();
      assert.equal(a.summary.cost.status, 'partial');
      assert.ok(Math.abs(a.summary.cost.amount - 0.014) < 1e-12);
      assert.equal(a.summary.cost.unpricedTokens, 1760);
      assert.equal(a.summary.avgCostPerRequest.pricedRequests, 1);
      assert.equal(a.models.find((m: { model: string | null }) => m.model === null).cost, null);

      const detail = (await http.get(`/api/projects/${projectId}/traces/rag-chat-1`)).body.data;
      assert.ok(Math.abs(detail.cost.amount - 0.014) < 1e-12);
      assert.equal(detail.cost.status, 'complete');
      assert.ok(Math.abs(detail.spans[3].cost.amount - 0.014) < 1e-12);
      assert.equal(detail.spans[0].cost, null);
      const agent = (await http.get(`/api/projects/${projectId}/traces/run-supervisor`)).body.data;
      assert.equal(agent.cost.amount, null);
      assert.equal(agent.cost.status, 'unknown');

      // 给项目指定默认模型后，没有记录模型的 Agent 用量按它估算
      await http.patch(`/api/projects/${projectId}`).send({ defaultModel: 'qwen-plus' }).expect(200);
      a = await analytics();
      assert.equal(a.summary.cost.status, 'complete');
      assert.equal(a.summary.cost.assumedModel, true);
      assert.ok(Math.abs(a.summary.cost.amount - (4450 * 2 + 1310 * 8) / 1e6) < 1e-12);
      assert.equal(a.summary.avgCostPerRequest.pricedRequests, 3);
      assert.ok(Math.abs(a.series[0].cost - (4400 * 2 + 1300 * 8) / 1e6) < 1e-12);
      const unknownModel = a.models.find((m: { model: string | null }) => m.model === null);
      assert.equal(unknownModel.pricedAs, 'qwen-plus');
      assert.ok(unknownModel.cost > 0);

      const listed = (await http.get(`/api/projects/${projectId}/traces`).query({ q: 'run-supervisor' }))
        .body.data;
      assert.equal(listed.items[0].cost.assumedModel, true);
      assert.ok(Math.abs(listed.items[0].cost.amount - (1400 * 2 + 300 * 8) / 1e6) < 1e-12);

      const settings = (await http.get('/api/settings/pricing')).body.data;
      assert.equal(settings.currency, 'USD');
      assert.equal(settings.prices.length, 1);
      await http.put('/api/settings/pricing/currency').send({ currency: 'CNY' }).expect(200);
      assert.equal((await analytics()).currency, 'CNY');
      await http.delete('/api/settings/pricing/models/qwen-plus').expect(200);
      await http.delete('/api/settings/pricing/models/qwen-plus').expect(404);
      assert.equal((await analytics()).summary.cost.amount, null);
    });
  });
});

describe('project isolation', () => {
  it('never exposes one project’s data through another project', async () => {
    const a = await createProject('iso-a');
    const b = await createProject('iso-b');
    await upload(a, [file('a.json', ragChat), file('s.json', supervisorRun)]);
    await upload(b, [file('b.json', ragFailed)]);

    const listA = (await http.get(`/api/projects/${a}/traces`)).body.data;
    const listB = (await http.get(`/api/projects/${b}/traces`)).body.data;
    assert.deepEqual(listA.items.map((i: { traceId: string }) => i.traceId).sort(), [
      'rag-chat-1', 'run-supervisor',
    ]);
    assert.deepEqual(listB.items.map((i: { traceId: string }) => i.traceId), ['rag-chat-2']);

    await http.get(`/api/projects/${b}/traces/rag-chat-1`).expect(404);
    await http.get(`/api/projects/${b}/traces/rag-chat-1/raw`).expect(404);
    await http.delete(`/api/projects/${b}/traces/rag-chat-1`).expect(404);
    await http.get(`/api/projects/${a}/traces/rag-chat-1`).expect(200);

    assert.equal((await http.get(`/api/projects/${a}/analytics`)).body.data.summary.totalRequests, 2);
    const statsB = (await http.get(`/api/projects/${b}/analytics`)).body.data;
    assert.equal(statsB.summary.totalRequests, 1);
    assert.equal(statsB.summary.totalTokens, null);
    assert.equal(statsB.errors.total, 1);
    assert.deepEqual((await http.get(`/api/projects/${b}/filters`)).body.data.names, ['rag-chat']);

    // 同一个 traceId 可以分别存在于两个项目，互不覆盖
    await upload(b, [file('a.json', ragChat)]);
    await http.delete(`/api/projects/${b}/traces/rag-chat-1`).expect(200);
    await http.get(`/api/projects/${a}/traces/rag-chat-1`).expect(200);

    // 上传记录也按项目隔离
    const uploadsA = (await http.get(`/api/projects/${a}/uploads`)).body.data;
    assert.equal(uploadsA.length, 1);
    await http.get(`/api/projects/${b}/uploads/${uploadsA[0].id}`).expect(404);
    const report = (await http.get(`/api/projects/${a}/uploads/${uploadsA[0].id}`)).body.data;
    assert.equal(report.files.length, 2);

    // 删除项目会级联删除它的数据，不影响别的项目
    await http.delete(`/api/projects/${a}`).expect(200);
    await http.get(`/api/projects/${a}/traces`).expect(404);
    assert.equal((await http.get(`/api/projects/${b}/traces`)).body.data.total, 1);
  });
});

describe('retention', () => {
  it('purges traces before a cutoff, or everything', async () => {
    const p = await createProject('retention');
    await upload(p, ALL);
    const cut = await http.post(`/api/projects/${p}/purge`).send({ before: T0 + 86_400_000 }).expect(200);
    assert.equal(cut.body.data.deleted, 6);
    const left = (await http.get(`/api/projects/${p}/traces`).query({ includeChildren: true })).body.data;
    assert.deepEqual(left.items.map((i: { traceId: string }) => i.traceId), ['run-aborted']);
    await http.post(`/api/projects/${p}/purge`).send({}).expect(400);
    const all = await http.post(`/api/projects/${p}/purge`).send({ all: true }).expect(200);
    assert.equal(all.body.data.deleted, 1);
    assert.equal((await http.get(`/api/projects/${p}`)).body.data.stats.traceCount, 0);
    assert.equal((await http.get(`/api/projects/${p}/uploads`)).body.data.length, 0);
  });
});

describe('upload limits', () => {
  it('requires files, handles multi-record files and non-ASCII file names', async () => {
    const p = await createProject('limits');
    const none = await http.post(`/api/projects/${p}/uploads`).expect(400);
    assert.match(none.body.message, /没有收到文件/);
    await http.post('/api/projects/nope/uploads').attach('files', Buffer.from('{}'), 'a.json').expect(404);

    const report = await upload(p, [
      file('导出-全部.json', [ragChat, { nope: true }, ragRetrieval]),
      file('lines.jsonl', `${JSON.stringify(ragFailed)}\n${JSON.stringify(supervisorRun)}`),
    ]);
    assert.equal(report.created, 4);
    assert.equal(report.failed, 1);
    assert.equal(report.files[0].fileName, '导出-全部.json');
    assert.equal(report.files[0].status, 'partial');
    assert.match(report.files[0].recordErrors[0], /第 2 条记录/);
    assert.equal(report.files[1].status, 'ok');
  });

  it('rate limits per client', async () => {
    const limited = await createApp(
      { ...loadConfig({}), databasePath: ':memory:', dashboardDir: '/nonexistent', rateLimitPerMinute: 3 },
      { logger: false },
    );
    await limited.init();
    const client = request(limited.getHttpServer());
    for (let i = 0; i < 3; i += 1) {
      await client.get('/api/projects').expect(200);
    }
    const res = await client.get('/api/projects').expect(429);
    assert.equal(res.body.code, 42901);
    assert.ok(Number(res.headers['retry-after']) > 0);
    await limited.close();
  });
});
