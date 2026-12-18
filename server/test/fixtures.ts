/**
 * 测试用的采集记录，按 Elpis 实际写出的结构手工构造：
 *  - Agent Trace：@fsiaonma/elpis TraceService（步骤在完成时打点，startedAt === endedAt）
 *  - RAG Trace：elpis-rag RagTraceBuilder
 */

export const T0 = Date.parse('2026-12-01T08:00:00.000Z');

const at = (offsetMs: number) => ({ startedAt: T0 + offsetMs, endedAt: T0 + offsetMs });

/** 子运行：被 supervisor 委派的 resume-analyst。 */
export const childRun = {
  runId: 'run-child',
  agentName: 'resume-analyst',
  input: '分析这份简历',
  output: '候选人有 5 年前端经验',
  createdAt: new Date(T0 + 3000).toISOString(),
  steps: [
    {
      type: 'plan', iteration: 1, planner: 'langchain', node: 'plan',
      action: { type: 'final' },
      usage: { inputTokens: 400, outputTokens: 100, totalTokens: 500 },
      ...at(4000),
    },
    { type: 'final', iteration: 1, node: 'execute', output: '候选人有 5 年前端经验', ...at(4010) },
  ],
};

/** 父运行：plan → 出错的 tool → observe → delegation（内嵌子运行步骤）→ final。 */
export const supervisorRun = {
  runId: 'run-supervisor',
  agentName: 'studio-supervisor',
  input: '评估候选人与岗位的匹配度',
  output: '匹配度 82 分',
  createdAt: new Date(T0).toISOString(),
  steps: [
    {
      type: 'plan', iteration: 1, planner: 'langchain', node: 'plan',
      action: { type: 'tool', name: 'parse_resume', args: { file_path: 'a.pdf' } },
      usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
      ...at(2000),
    },
    {
      type: 'tool', iteration: 1, name: 'parse_resume', source: 'mcp', node: 'execute',
      args: { file_path: 'a.pdf' },
      error: { code: 'TOOL_ERROR', message: 'file_path must be under data/resumes' },
      ...at(2050),
    },
    { type: 'observe', iteration: 1, node: 'observe', observation: 'tool failed', ...at(2060) },
    {
      type: 'delegation', iteration: 2, agent: 'resume-analyst', childRunId: 'run-child',
      status: 'done', startedAt: T0 + 3000, endedAt: T0 + 4020,
      steps: childRun.steps,
    },
    {
      type: 'skill', iteration: 3, name: 'match-score', node: 'execute',
      args: { resumeId: 'r1' }, result: { total: 82 },
      ...at(4100),
    },
    { type: 'final', iteration: 3, node: 'execute', output: '匹配度 82 分', ...at(5000) },
  ],
};

/** 没有 output 的运行：出错中止或导出时仍在运行。 */
export const abortedRun = {
  runId: 'run-aborted',
  agentName: 'translator',
  input: { text: 'hello', target: 'zh' },
  createdAt: new Date(T0 + 86_400_000).toISOString(),
  steps: [
    {
      type: 'plan', iteration: 1, planner: 'langchain', node: 'plan',
      action: { type: 'skill', name: 'translate' },
      usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
      ...at(86_400_000 + 800),
    },
  ],
};

export const guardrailRun = {
  runId: 'run-blocked',
  agentName: 'project-assistant',
  input: '删除所有数据库',
  output: '请求被拦截',
  createdAt: new Date(T0 + 1000).toISOString(),
  steps: [{ type: 'guardrail', iteration: 0, reason: '危险操作' }],
};

const hit = (n: number, score: number) => ({
  chunkId: `chunk-${n}`,
  documentId: `doc-${n}`,
  documentName: `手册-${n}.pdf`,
  content: `第 ${n} 段内容`,
  score,
  page: n,
  metadata: { chunkIndex: n },
});

const iso = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

export const ragChat = {
  traceId: 'rag-chat-1',
  knowledgeBaseId: 'kb-1',
  kind: 'chat',
  requestId: 'req-1',
  createdAt: iso(60_000 + 2600),
  steps: [
    {
      stepId: 'step-1', name: 'Retrieval', status: 'ok',
      startTime: iso(60_000), endTime: iso(60_000 + 500), durationMs: 500,
      input: { question: 'homePage 禁止写哪种前缀？' },
      output: { query: 'homePage 前缀', hits: [hit(1, 0.91), hit(2, 0.74)], retrievalMs: 480 },
    },
    {
      stepId: 'step-2', name: 'Context Assembly', status: 'ok',
      startTime: iso(60_000 + 500), endTime: iso(60_000 + 501), durationMs: 1,
      input: { hitCount: 2 }, output: '[1] 第 1 段内容\n[2] 第 2 段内容',
    },
    {
      stepId: 'step-3', name: 'Prompt Construction', status: 'ok',
      startTime: iso(60_000 + 501), endTime: iso(60_000 + 501), durationMs: 0,
      input: { messageCount: 2 }, output: { redacted: true },
    },
    {
      stepId: 'step-4', name: 'LLM Generation', status: 'ok',
      startTime: iso(60_000 + 501), endTime: iso(60_000 + 2501), durationMs: 2000,
      input: { model: 'qwen-plus' },
      output: {
        content: '禁止写双前缀。',
        usage: { promptTokens: 3000, completionTokens: 1000, totalTokens: 4000 },
      },
    },
  ],
};

export const ragFailed = {
  traceId: 'rag-chat-2',
  knowledgeBaseId: 'kb-1',
  kind: 'chat',
  requestId: 'req-2',
  createdAt: iso(120_000 + 900),
  steps: [
    {
      stepId: 'step-1', name: 'Retrieval', status: 'ok',
      startTime: iso(120_000), endTime: iso(120_000 + 300), durationMs: 300,
      input: { question: '第二个问题' }, output: { query: '第二个问题', hits: [hit(3, 0.5)] },
    },
    {
      stepId: 'step-2', name: 'LLM Generation', status: 'error',
      startTime: iso(120_000 + 300), endTime: iso(120_000 + 900), durationMs: 600,
      input: { model: 'qwen-plus' }, error: 'upstream 429',
    },
  ],
};

export const ragRetrieval = {
  traceId: 'rag-retrieval-1',
  knowledgeBaseId: 'kb-2',
  kind: 'retrieval',
  requestId: 'req-3',
  createdAt: iso(180_000 + 200),
  steps: [
    {
      stepId: 'step-1', name: 'Vector Retrieval', status: 'ok',
      startTime: iso(180_000), endTime: iso(180_000 + 200), durationMs: 200,
      input: { query: '检索测试', options: { topK: 3 } },
      output: [hit(7, 0.8)],
    },
  ],
};

export const file = (name: string, value: unknown) => ({
  name,
  content: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
});
