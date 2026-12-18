import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TraceFormatError,
  categoryFromName,
  normalizeTrace,
  parseTraceFile,
} from '../src/ingest/normalize.js';
import { percentile, bucketSizeFor } from '../src/analytics/analytics.service.js';
import { Pricer } from '../src/settings/pricing.service.js';
import { T0, abortedRun, guardrailRun, ragChat, ragFailed, supervisorRun } from './fixtures.js';

describe('normalize: elpis-agent', () => {
  const trace = normalizeTrace(supervisorRun);

  it('maps run fields', () => {
    assert.equal(trace.source, 'elpis-agent');
    assert.equal(trace.traceId, 'run-supervisor');
    assert.equal(trace.name, 'studio-supervisor');
    assert.equal(trace.status, 'success');
    assert.equal(trace.input, '评估候选人与岗位的匹配度');
    assert.equal(trace.output, '匹配度 82 分');
    assert.equal(trace.startedAt, T0);
    assert.equal(trace.endedAt, T0 + 5000);
    assert.equal(trace.durationMs, 5000);
  });

  it('flattens steps and keeps delegation children under their parent', () => {
    assert.deepEqual(
      trace.spans.map((s) => [s.spanId, s.parentSpanId, s.depth, s.type, s.name]),
      [
        ['s1', null, 0, 'plan', 'plan'],
        ['s2', null, 0, 'tool', 'parse_resume'],
        ['s3', null, 0, 'observe', 'observe'],
        ['s4', null, 0, 'delegation', 'resume-analyst'],
        ['s4.1', 's4', 1, 'plan', 'plan'],
        ['s4.2', 's4', 1, 'final', 'final'],
        ['s5', null, 0, 'skill', 'match-score'],
        ['s6', null, 0, 'final', 'final'],
      ],
    );
    assert.equal(trace.spans[3]!.linkedTraceId, 'run-child');
    assert.equal(trace.spans[3]!.status, 'ok');
  });

  it('maps step payloads to input / output and keeps extra fields as metadata', () => {
    const [plan, tool, observe] = trace.spans;
    assert.equal(plan!.category, 'llm');
    assert.deepEqual(plan!.output, { type: 'tool', name: 'parse_resume', args: { file_path: 'a.pdf' } });
    assert.deepEqual(plan!.metadata, { iteration: 1, planner: 'langchain', node: 'plan' });
    assert.deepEqual(tool!.input, { file_path: 'a.pdf' });
    assert.equal(tool!.status, 'error');
    assert.equal(tool!.errorCode, 'TOOL_ERROR');
    assert.equal(tool!.errorMessage, 'file_path must be under data/resumes');
    assert.equal(tool!.metadata.source, 'mcp');
    assert.equal(observe!.output, 'tool failed');
    assert.deepEqual(trace.spans[6]!.output, { total: 82 });
  });

  it('sums usage across all steps including delegated ones', () => {
    assert.equal(trace.inputTokens, 1400);
    assert.equal(trace.outputTokens, 300);
    assert.equal(trace.totalTokens, 1700);
    assert.equal(trace.errorCount, 1);
    assert.deepEqual(trace.models, []);
  });

  it('keeps the recorded duration and infers elapsed time from the previous step', () => {
    const byId = new Map(trace.spans.map((s) => [s.spanId, s]));
    // 步骤在完成时打点：记录的耗时是 0
    assert.equal(byId.get('s1')!.durationMs, 0);
    assert.equal(byId.get('s1')!.timing, 'inferred');
    assert.equal(byId.get('s1')!.elapsedMs, 2000); // 距 createdAt
    assert.equal(byId.get('s2')!.elapsedMs, 50);
    assert.equal(byId.get('s3')!.elapsedMs, 10);
    // delegation 有真实的起止时间
    assert.equal(byId.get('s4')!.durationMs, 1020);
    assert.equal(byId.get('s4')!.timing, 'recorded');
    assert.equal(byId.get('s4')!.elapsedMs, 1020);
    // 子步骤以 delegation 的开始时间为起点
    assert.equal(byId.get('s4.1')!.elapsedMs, 1000);
    assert.equal(byId.get('s4.2')!.elapsedMs, 10);
    assert.equal(byId.get('s5')!.elapsedMs, 80); // 距 delegation 结束
  });

  it('marks a run without output as incomplete and keeps object input', () => {
    const t = normalizeTrace(abortedRun);
    assert.equal(t.status, 'incomplete');
    assert.equal(t.output, undefined);
    assert.deepEqual(t.input, { text: 'hello', target: 'zh' });
    assert.equal(t.inputPreview, '{"text":"hello","target":"zh"}');
    assert.equal(t.totalTokens, 60);
  });

  it('marks guardrail runs as blocked', () => {
    const t = normalizeTrace(guardrailRun);
    assert.equal(t.status, 'blocked');
    assert.equal(t.spans[0]!.status, 'blocked');
    assert.equal(t.spans[0]!.output, '危险操作');
    assert.equal(t.totalTokens, null);
  });

  it('handles a run with no steps', () => {
    const t = normalizeTrace({ runId: 'r', steps: [], createdAt: new Date(T0).toISOString() });
    assert.equal(t.spanCount, 0);
    assert.equal(t.startedAt, T0);
    assert.equal(t.durationMs, null);
    assert.equal(t.totalTokens, null);
  });
});

describe('normalize: elpis-rag', () => {
  const trace = normalizeTrace(ragChat);

  it('maps trace fields, question and answer', () => {
    assert.equal(trace.source, 'elpis-rag');
    assert.equal(trace.name, 'rag-chat');
    assert.equal(trace.kind, 'chat');
    assert.equal(trace.status, 'success');
    assert.equal(trace.input, 'homePage 禁止写哪种前缀？');
    assert.equal(trace.output, '禁止写双前缀。');
    assert.equal(trace.startedAt, T0 + 60_000);
    assert.equal(trace.durationMs, 2501);
    assert.deepEqual(trace.metadata, {
      knowledgeBaseId: 'kb-1', kind: 'chat', requestId: 'req-1', createdAt: ragChat.createdAt,
    });
  });

  it('categorises steps and reads model and OpenAI-style usage', () => {
    assert.deepEqual(
      trace.spans.map((s) => [s.spanId, s.category, s.durationMs, s.timing]),
      [
        ['step-1', 'retrieval', 500, 'recorded'],
        ['step-2', 'context', 1, 'recorded'],
        ['step-3', 'prompt', 0, 'recorded'],
        ['step-4', 'llm', 2000, 'recorded'],
      ],
    );
    const llm = trace.spans[3]!;
    assert.equal(llm.model, 'qwen-plus');
    assert.deepEqual(
      [llm.inputTokens, llm.outputTokens, llm.totalTokens],
      [3000, 1000, 4000],
    );
    assert.deepEqual(trace.models, ['qwen-plus']);
    assert.equal(trace.totalTokens, 4000);
    // 采集端已脱敏的内容原样保留
    assert.deepEqual(trace.spans[2]!.output, { redacted: true });
  });

  it('marks the trace as error when a step failed', () => {
    const t = normalizeTrace(ragFailed);
    assert.equal(t.status, 'error');
    assert.equal(t.errorCount, 1);
    assert.equal(t.spans[1]!.errorMessage, 'upstream 429');
    assert.equal(t.output, undefined);
    assert.equal(t.totalTokens, null);
  });
});

describe('parseTraceFile', () => {
  it('accepts a single record, an array, an API envelope and JSON Lines', () => {
    assert.equal(parseTraceFile(JSON.stringify(ragChat)).length, 1);
    assert.equal(parseTraceFile(JSON.stringify([ragChat, supervisorRun])).length, 2);
    assert.deepEqual(parseTraceFile(JSON.stringify({ success: true, data: supervisorRun })), [
      supervisorRun,
    ]);
    assert.equal(
      parseTraceFile(`${JSON.stringify(ragChat)}\n${JSON.stringify(ragFailed)}\n`).length,
      2,
    );
  });

  it('rejects empty, malformed and unrecognised content', () => {
    assert.throws(() => parseTraceFile('  '), TraceFormatError);
    assert.throws(() => parseTraceFile('{"runId": "x", "steps": [}'), /不是合法的 JSON/);
    assert.throws(() => normalizeTrace({ hello: 'world' }), /无法识别的数据格式/);
    assert.throws(() => normalizeTrace({ runId: 'x' }), TraceFormatError);
  });
});

describe('helpers', () => {
  it('categoryFromName', () => {
    assert.equal(categoryFromName('Vector Retrieval'), 'retrieval');
    assert.equal(categoryFromName('Rerank'), 'rerank');
    assert.equal(categoryFromName('Query Embedding'), 'embedding');
    assert.equal(categoryFromName('LLM Generation'), 'llm');
    assert.equal(categoryFromName('whatever'), 'other');
  });

  it('percentile uses nearest rank', () => {
    const v = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    assert.equal(percentile(v, 50), 50);
    assert.equal(percentile(v, 95), 100);
    assert.equal(percentile(v, 99), 100);
    assert.equal(percentile([7], 95), 7);
    assert.equal(percentile([], 50), null);
  });

  it('bucketSizeFor', () => {
    assert.equal(bucketSizeFor(3_600_000), 300_000);
    assert.equal(bucketSizeFor(86_400_000), 3_600_000);
    assert.equal(bucketSizeFor(7 * 86_400_000), 86_400_000);
    assert.equal(bucketSizeFor(365 * 86_400_000), 7 * 86_400_000);
  });

  it('Pricer never reports unknown cost as zero', () => {
    const price = { model: 'm', inputPerMillion: 2, outputPerMillion: 8, updatedAt: 0 };
    const pricer = new Pricer(new Map([['m', price]]), null);
    const known = { model: 'm', inputTokens: 1_000_000, outputTokens: 500_000, totalTokens: 1_500_000 };
    const unknown = { model: 'x', inputTokens: 10, outputTokens: 10, totalTokens: 20 };
    const noModel = { model: null, inputTokens: 10, outputTokens: 10, totalTokens: 20 };

    assert.deepEqual(pricer.cost([]), {
      amount: null, status: 'no_usage', pricedTokens: 0, unpricedTokens: 0, assumedModel: false,
    });
    assert.equal(pricer.cost([known]).amount, 6);
    assert.equal(pricer.cost([known]).status, 'complete');
    assert.equal(pricer.cost([unknown]).amount, null);
    assert.equal(pricer.cost([unknown, noModel]).status, 'unknown');
    const partial = pricer.cost([known, unknown]);
    assert.equal(partial.status, 'partial');
    assert.equal(partial.amount, 6);
    assert.equal(partial.unpricedTokens, 20);

    // 项目默认模型只用于没有记录模型的用量
    const withDefault = new Pricer(new Map([['m', price]]), 'm');
    const assumed = withDefault.cost([noModel]);
    assert.equal(assumed.status, 'complete');
    assert.equal(assumed.assumedModel, true);
    assert.equal(withDefault.cost([unknown]).status, 'unknown');
  });
});
