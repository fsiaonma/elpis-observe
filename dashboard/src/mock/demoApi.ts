import { DEMO_READ_ONLY_APPS } from '../lib/demo';
import {
  ApiRequestError,
  type Analytics,
  type CompareItem,
  type Cost,
  type Currency,
  type DocumentAnalysis,
  type EvalPreview,
  type FileReport,
  type KnowledgeBaseConfig,
  type ModelPrice,
  type Project,
  type ProjectStats,
  type SeriesPoint,
  type Span,
  type SpanStatus,
  type SyncReport,
  type SyncStatus,
  type TimingMode,
  type TraceDetail,
  type TraceFilters,
  type TraceList,
  type TraceStatus,
  type TraceSummary,
  type UploadReport,
} from '../api';
import { t } from '../lib/i18n';
import {
  DEMO_MODEL,
  EvalPreviewError,
  applyEvidence,
  buildEvalPreview,
  classifyRecords,
  isAgentRecord,
  linkAgentTraces,
  normalizeAgentRecord,
  opsRecords,
  orderRecords,
  sampleImportRecords,
  validateEvalInput,
  type AgentRecord,
} from './agentDemo';

/**
 * 静态 Demo 的内存 API。全部数据为内置合成样例：不请求真实接口、不读取访客文件、刷新即重置。
 */

type Query = Record<string, string | number | boolean | undefined | null>;

interface ProjectRecord {
  id: string;
  kbId: string | null;
  name: string;
  description: string;
  tags: string[];
  status: string;
  config: KnowledgeBaseConfig | null;
  defaultModel: string | null;
  lastSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
  documents: DocumentAnalysis;
  uploads: UploadReport[];
}

interface StoredTrace extends TraceDetail {
  projectId: string;
  /** 由合成 Agent 记录归一化而来：参与委派归属解析，并保留原文用于幂等判断。 */
  seeded?: boolean;
  rawJson?: string;
}

interface DemoState {
  currency: Currency;
  prices: ModelPrice[];
  projects: ProjectRecord[];
  traces: StoredTrace[];
  lastSyncAt: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let r = Math.imul(a ^ (a >>> 15), 1 | a);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]!);
}

function avg(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function makeCost(
  inputTokens: number | null,
  outputTokens: number | null,
  model: string | null,
  defaultModel: string | null,
  prices: Map<string, ModelPrice>,
): Cost {
  const inp = inputTokens ?? 0;
  const out = outputTokens ?? 0;
  const total = inp + out;
  if (total === 0) {
    return { amount: null, status: 'no_usage', pricedTokens: 0, unpricedTokens: 0, assumedModel: false };
  }
  const effectiveModel = model ?? defaultModel;
  const assumedModel = !model && !!defaultModel;
  const price = effectiveModel ? prices.get(effectiveModel) : undefined;
  if (!price) {
    return { amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens: total, assumedModel };
  }
  const amount = (inp * price.inputPerMillion + out * price.outputPerMillion) / 1_000_000;
  return { amount, status: 'complete', pricedTokens: total, unpricedTokens: 0, assumedModel };
}

function sumCosts(costs: Cost[]): Cost {
  let amount = 0;
  let pricedTokens = 0;
  let unpricedTokens = 0;
  let assumedModel = false;
  let hasAmount = false;
  for (const c of costs) {
    pricedTokens += c.pricedTokens;
    unpricedTokens += c.unpricedTokens;
    if (c.assumedModel) assumedModel = true;
    if (c.amount !== null) {
      amount += c.amount;
      hasAmount = true;
    }
  }
  if (pricedTokens === 0 && unpricedTokens === 0) {
    return { amount: null, status: 'no_usage', pricedTokens: 0, unpricedTokens: 0, assumedModel: false };
  }
  if (pricedTokens === 0) {
    return { amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens, assumedModel };
  }
  if (unpricedTokens > 0) {
    return { amount: hasAmount ? amount : null, status: 'partial', pricedTokens, unpricedTokens, assumedModel };
  }
  return { amount, status: 'complete', pricedTokens, unpricedTokens: 0, assumedModel };
}

function makeDocAnalysis(
  docs: {
    docId: string;
    name: string;
    extension: string;
    size: number;
    status: string;
    chunkCount: number;
    hitCount: number;
    hitChunkCount: number;
    dirtyChunkCount: number;
    avgChunkLength: number | null;
    error?: string | null;
  }[],
  dirtySamples: DocumentAnalysis['dirtySamples'],
  now: number,
): DocumentAnalysis {
  const totalDocuments = docs.length;
  const completedDocuments = docs.filter((d) => d.status === 'completed').length;
  const failedDocuments = docs.filter((d) => d.status === 'failed').length;
  const totalSizeBytes = docs.reduce((s, d) => s + d.size, 0);
  const totalChunks = docs.reduce((s, d) => s + d.chunkCount, 0);
  const dirtyChunks = docs.reduce((s, d) => s + d.dirtyChunkCount, 0);
  const hitChunks = docs.reduce((s, d) => s + d.hitChunkCount, 0);
  const lengths = docs.map((d) => d.avgChunkLength).filter((v): v is number => v !== null);
  const avgLen = lengths.length ? Math.round(avg(lengths)!) : null;
  const statusMap = new Map<string, number>();
  for (const d of docs) statusMap.set(d.status, (statusMap.get(d.status) ?? 0) + 1);
  return {
    summary: {
      totalDocuments,
      completedDocuments,
      failedDocuments,
      totalSizeBytes,
      totalChunks,
      avgChunkLength: avgLen,
      minChunkLength: avgLen ? Math.max(48, Math.round(avgLen * 0.25)) : null,
      maxChunkLength: avgLen ? Math.round(avgLen * 1.95) : null,
      p50ChunkLength: avgLen ? Math.round(avgLen * 0.96) : null,
      p95ChunkLength: avgLen ? Math.round(avgLen * 1.62) : null,
      dirtyChunks,
      hitChunks,
      coverageRate: totalChunks > 0 ? hitChunks / totalChunks : null,
    },
    lengthHistogram: totalChunks
      ? [
          { label: '<200', count: Math.round(totalChunks * 0.08) },
          { label: '200-400', count: Math.round(totalChunks * 0.16) },
          { label: '400-700', count: Math.round(totalChunks * 0.34) },
          { label: '700-1000', count: Math.round(totalChunks * 0.27) },
          { label: '1000-1400', count: Math.round(totalChunks * 0.11) },
          { label: '1400+', count: Math.round(totalChunks * 0.04) },
        ]
      : [],
    statuses: [...statusMap.entries()].map(([status, count]) => ({ status, count })),
    documents: docs.map((d, i) => ({
      docId: d.docId,
      name: d.name,
      extension: d.extension,
      size: d.size,
      status: d.status,
      chunkCount: d.chunkCount,
      indexVersion: 3,
      error: d.error ?? null,
      hitCount: d.hitCount,
      hitChunkCount: d.hitChunkCount,
      coverageRate: d.chunkCount > 0 ? d.hitChunkCount / d.chunkCount : null,
      dirtyChunkCount: d.dirtyChunkCount,
      avgChunkLength: d.avgChunkLength,
      uploadedAt: now - (18 - i * 2) * DAY,
      updatedAt: now - (6 - (i % 4)) * DAY,
    })),
    dirtySamples,
  };
}

function emptyDocAnalysis(): DocumentAnalysis {
  return makeDocAnalysis([], [], Date.now());
}

function createInitialState(): DemoState {
  const now = Date.now();
  const rng = mulberry32(20261219);
  const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)]!;

  const prices: ModelPrice[] = [
    { model: 'qwen-max', inputPerMillion: 0.35, outputPerMillion: 1.4, updatedAt: now - 5 * DAY },
    { model: 'gpt-4o-mini', inputPerMillion: 0.15, outputPerMillion: 0.6, updatedAt: now - 5 * DAY },
    { model: 'deepseek-chat', inputPerMillion: 0.27, outputPerMillion: 1.1, updatedAt: now - 4 * DAY },
    // 合成单价：每百万输入 2、输出 4，订单样例 150/35 Token 对应 0.00044。
    { model: DEMO_MODEL, inputPerMillion: 2, outputPerMillion: 4, updatedAt: now - 4 * DAY },
  ];

  const projects: ProjectRecord[] = [
    {
      id: 'app-orders',
      kbId: null,
      name: 'orders',
      description: 'Synthetic order-support agent: orders → warehouse → shipping. Includes a failed tool with a final answer, a retry, a guardrail rejection and timing edge cases.',
      tags: ['Agent', 'Synthetic'],
      status: 'ready',
      config: null,
      defaultModel: null,
      lastSyncedAt: null,
      createdAt: now - 9 * DAY,
      updatedAt: now - 2 * HOUR,
      documents: makeDocAnalysis([], [], now),
      uploads: [
        { id: 'up-orders-1', projectId: 'app-orders', createdAt: now - 2 * HOUR, fileCount: 2, created: 3, updated: 0, unchanged: 3, failed: 0, files: [] },
      ],
    },
    {
      id: 'app-classify',
      kbId: null,
      name: 'classify',
      description: 'Synthetic text classifier: plan and final only. No retrieval, tools or token usage — and it reuses a runId from the orders app.',
      tags: ['Agent', 'Synthetic'],
      status: 'ready',
      config: null,
      defaultModel: null,
      lastSyncedAt: null,
      createdAt: now - 6 * DAY,
      updatedAt: now - 5 * HOUR,
      documents: makeDocAnalysis([], [], now),
      uploads: [
        { id: 'up-classify-1', projectId: 'app-classify', createdAt: now - 4 * HOUR, fileCount: 1, created: 3, updated: 0, unchanged: 0, failed: 0, files: [] },
      ],
    },
    {
      id: 'kb-product-docs',
      kbId: 'elpis-kb-prod-docs',
      name: '产品文档知识库',
      description: '面向外部用户的官方文档、快速开始、API 指南与 FAQ（主力 RAG 知识库）。',
      tags: ['RAG', 'Production', 'Docs'],
      status: 'ready',
      config: {
        llmModelKey: 'qwen-max',
        embeddingModelKey: 'text-embedding-v3',
        vectorStore: { driver: 'qdrant', collection: 'product_docs_v3', url: 'http://qdrant:6333' },
        chunking: { strategy: 'recursive', size: 800, overlap: 120 },
        retrieval: { topK: 6, scoreThreshold: 0.62 },
      },
      defaultModel: 'qwen-max',
      lastSyncedAt: now - 25 * 60_000,
      createdAt: now - 30 * DAY,
      updatedAt: now - 25 * 60_000,
      documents: makeDocAnalysis(
        [
          { docId: 'doc-01', name: 'quickstart-guide.md', extension: 'md', size: 42800, status: 'completed', chunkCount: 54, hitCount: 312, hitChunkCount: 41, dirtyChunkCount: 1, avgChunkLength: 640 },
          { docId: 'doc-02', name: 'api-authentication.md', extension: 'md', size: 68400, status: 'completed', chunkCount: 82, hitCount: 274, hitChunkCount: 62, dirtyChunkCount: 0, avgChunkLength: 710 },
          { docId: 'doc-03', name: 'sdk-typescript-reference.md', extension: 'md', size: 154200, status: 'completed', chunkCount: 168, hitCount: 418, hitChunkCount: 109, dirtyChunkCount: 3, avgChunkLength: 760 },
          { docId: 'doc-04', name: 'deployment-docker-k8s.pdf', extension: 'pdf', size: 1284000, status: 'completed', chunkCount: 136, hitCount: 196, hitChunkCount: 74, dirtyChunkCount: 5, avgChunkLength: 690 },
          { docId: 'doc-05', name: 'billing-and-quotas.md', extension: 'md', size: 31500, status: 'completed', chunkCount: 38, hitCount: 142, hitChunkCount: 28, dirtyChunkCount: 0, avgChunkLength: 620 },
          { docId: 'doc-06', name: 'changelog-2026-q4.md', extension: 'md', size: 22100, status: 'completed', chunkCount: 29, hitCount: 64, hitChunkCount: 12, dirtyChunkCount: 0, avgChunkLength: 580 },
          { docId: 'doc-07', name: 'legacy-migration-v1-scan.pdf', extension: 'pdf', size: 3420000, status: 'failed', chunkCount: 0, hitCount: 0, hitChunkCount: 0, dirtyChunkCount: 0, avgChunkLength: null, error: 'PDF text layer empty (OCR required)' },
        ],
        [
          { docId: 'doc-04', docName: 'deployment-docker-k8s.pdf', chunkId: 'chk-04-019', chunkIndex: 19, page: 12, section: 'Appendix A', charLength: 38, preview: '|---|---|---|\nPage 12 of 48\nConfidential' },
          { docId: 'doc-03', docName: 'sdk-typescript-reference.md', chunkId: 'chk-03-112', chunkIndex: 112, page: null, section: 'Exports', charLength: 44, preview: '```\nexport * from "./internal";\n```\n---' },
        ],
        now,
      ),
      uploads: [
        {
          id: 'up-prod-1',
          projectId: 'kb-product-docs',
          createdAt: now - 3 * DAY,
          fileCount: 18,
          created: 16,
          updated: 2,
          unchanged: 0,
          failed: 0,
          files: [
            { fileName: 'rag-2026-12-16-batch.jsonl', status: 'ok', traces: [{ traceId: 'rag-prod-001', source: 'elpis-rag', name: 'rag-chat', result: 'created' }] },
          ],
        },
      ],
    },
    {
      id: 'kb-support-agent',
      kbId: 'elpis-kb-support-ops',
      name: '客服工单与 Agent 助手',
      description: '结合 Agent 多步规划、子 Agent 委派与工单知识库检索的混合链路。',
      tags: ['Agent', 'RAG', 'Support'],
      status: 'ready',
      config: {
        llmModelKey: 'gpt-4o-mini',
        embeddingModelKey: 'text-embedding-3-small',
        vectorStore: { driver: 'pgvector', collection: 'support_kb', url: 'postgres://pg:5432/observe' },
        chunking: { strategy: 'semantic', size: 600, overlap: 80 },
        retrieval: { topK: 5, scoreThreshold: 0.68 },
      },
      defaultModel: 'gpt-4o-mini',
      lastSyncedAt: now - 2 * HOUR,
      createdAt: now - 22 * DAY,
      updatedAt: now - 2 * HOUR,
      documents: makeDocAnalysis(
        [
          { docId: 'sdoc-01', name: 'refund-policy-sop.md', extension: 'md', size: 28400, status: 'completed', chunkCount: 44, hitCount: 228, hitChunkCount: 38, dirtyChunkCount: 0, avgChunkLength: 540 },
          { docId: 'sdoc-02', name: 'escalation-playbook.md', extension: 'md', size: 39100, status: 'completed', chunkCount: 58, hitCount: 164, hitChunkCount: 41, dirtyChunkCount: 1, avgChunkLength: 560 },
          { docId: 'sdoc-03', name: 'sso-troubleshooting.md', extension: 'md', size: 51200, status: 'completed', chunkCount: 72, hitCount: 192, hitChunkCount: 53, dirtyChunkCount: 0, avgChunkLength: 590 },
          { docId: 'sdoc-04', name: 'ticket-macros-2026.json', extension: 'json', size: 19400, status: 'completed', chunkCount: 31, hitCount: 88, hitChunkCount: 22, dirtyChunkCount: 2, avgChunkLength: 420 },
        ],
        [
          { docId: 'sdoc-04', docName: 'ticket-macros-2026.json', chunkId: 'schk-04-007', chunkIndex: 7, page: null, section: null, charLength: 29, preview: '{"id":"m-07","body":"TODO"}' },
        ],
        now,
      ),
      uploads: [],
    },
    {
      id: 'kb-engineering-wiki',
      kbId: 'elpis-kb-eng-exp',
      name: '研发架构 Wiki（实验）',
      description: '大窗口 Markdown 分块 + DeepSeek + bge-m3 对比实验，用于评估长上下文召回。',
      tags: ['Experiment', 'Wiki'],
      status: 'ready',
      config: {
        llmModelKey: 'deepseek-chat',
        embeddingModelKey: 'bge-m3',
        vectorStore: { driver: 'milvus', collection: 'eng_wiki_exp', url: 'http://milvus:19530' },
        chunking: { strategy: 'markdown', size: 1200, overlap: 200 },
        retrieval: { topK: 8, scoreThreshold: 0.55 },
      },
      defaultModel: 'deepseek-chat',
      lastSyncedAt: now - 9 * HOUR,
      createdAt: now - 14 * DAY,
      updatedAt: now - 9 * HOUR,
      documents: makeDocAnalysis(
        [
          { docId: 'edoc-01', name: 'rfc-014-trace-schema.md', extension: 'md', size: 96000, status: 'completed', chunkCount: 64, hitCount: 138, hitChunkCount: 36, dirtyChunkCount: 2, avgChunkLength: 1080 },
          { docId: 'edoc-02', name: 'storage-engine-design.md', extension: 'md', size: 142000, status: 'completed', chunkCount: 92, hitCount: 112, hitChunkCount: 44, dirtyChunkCount: 4, avgChunkLength: 1150 },
          { docId: 'edoc-03', name: 'oncall-runbook.md', extension: 'md', size: 73000, status: 'completed', chunkCount: 51, hitCount: 79, hitChunkCount: 21, dirtyChunkCount: 1, avgChunkLength: 980 },
        ],
        [
          { docId: 'edoc-02', docName: 'storage-engine-design.md', chunkId: 'echk-02-041', chunkIndex: 41, page: null, section: 'Diagram', charLength: 34, preview: '```mermaid\ngraph LR\n  A-->B\n```' },
        ],
        now,
      ),
      uploads: [],
    },
  ];

  const traces: StoredTrace[] = [];

  const ragQueries = [
    { q: '如何在 Docker Compose 里持久化 SQLite 数据卷？', doc: 'deployment-docker-k8s.pdf', docId: 'doc-04', page: 8, answer: '在 `docker-compose.yml` 中将宿主机目录或命名卷挂载到容器的 `/data` 目录，并设置 `DATABASE_PATH=/data/observe.db`。', snippet: '使用命名卷 `observe-data:/data` 可在容器重建后保留 SQLite 数据库文件（含 WAL 文件）。建议同时配置 `BIND_HOST=127.0.0.1`。' },
    { q: 'API Token 过期后如何刷新？是否支持自动轮换？', doc: 'api-authentication.md', docId: 'doc-02', page: null, answer: '短期访问令牌默认 2 小时过期，调用 `POST /v1/auth/refresh` 携带 Refresh Token 即可换取新令牌。', snippet: '访问令牌采用 JWT HS256 签发，TTL 为 7200s。SDK 在收到 HTTP 401 且错误码为 `TOKEN_EXPIRED` 时会自动重试一次刷新流程。' },
    { q: 'TypeScript SDK 如何开启 Trace 采样和字段脱敏？', doc: 'sdk-typescript-reference.md', docId: 'doc-03', page: null, answer: '初始化 `ElpisClient` 时传入 `trace: { sampleRate: 0.2, redactPrompts: true }`，脱敏后的 Prompt 会记录为 `{ "redacted": true }`。', snippet: '当 `redactPrompts` 为 `true` 时，采集端不会落盘原始用户消息，而是替换为 `{ "redacted": true }`，确保平台端无法还原敏感文本。' },
    { q: '单个知识库的上传文件大小限制是多少？', doc: 'billing-and-quotas.md', docId: 'doc-05', page: null, answer: '默认单文件上限为 32 MB，单次请求最多 200 个文件；可通过 `MAX_FILE_MB` 环境变量调整。', snippet: '默认配额：`MAX_FILE_MB=32`，`MAX_FILES_PER_UPLOAD=200`。Dashboard 上传组件会在超过单批上限时自动分批发送。' },
    { q: '重复上传同一个 Trace JSON 文件会产生重复数据吗？', doc: 'quickstart-guide.md', docId: 'doc-01', page: null, answer: '不会。导入以「项目 + Trace ID」幂等写入，内容一致会跳过，内容变更则会更新。', snippet: '幂等键为 `(project_id, trace_id)` 并结合内容哈希比对。重新导出更完整的 Trace 时会自动覆盖旧记录。' },
    { q: '2026 Q4 版本有哪些不兼容变更？', doc: 'changelog-2026-q4.md', docId: 'doc-06', page: null, answer: '2026 Q4 将旧路由 `/p/:id/*` 标记为兼容重定向，建议使用 `/kb/:id/*`，其余 API 保持向后兼容。', snippet: 'Breaking changes: none for REST API. Dashboard routes migrated from `/p/:projectId` to `/kb/:projectId` with automatic redirects.' },
  ];

  // Featured RAG trace with rerank & rich hits
  const tFeatured = now - 35 * 60_000;
  traces.push({
    projectId: 'kb-product-docs',
    traceId: 'rag-prod-featured-rerank',
    source: 'elpis-rag',
    name: 'rag-chat',
    kind: 'chat',
    status: 'success',
    inputPreview: 'TypeScript SDK 如何开启 Trace 采样和字段脱敏？',
    startedAt: tFeatured,
    endedAt: tFeatured + 1480,
    durationMs: 1480,
    inputTokens: 1840,
    outputTokens: 312,
    totalTokens: 2152,
    models: ['qwen-max'],
    spanCount: 4,
    errorCount: 0,
    parentTraceId: null,
    fileName: 'rag-prod-featured-rerank.json',
    importedAt: tFeatured + 5000,
    cost: { amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens: 0, assumedModel: false },
    input: { query: 'TypeScript SDK 如何开启 Trace 采样和字段脱敏？', topK: 6, scoreThreshold: 0.62 },
    output: { answer: '初始化 `ElpisClient` 时传入 `trace: { sampleRate: 0.2, redactPrompts: true }`。开启后，采集端会把敏感 Prompt 替换为 `{ "redacted": true }`，再写入 Trace 文件。' },
    metadata: { knowledgeBaseId: 'elpis-kb-prod-docs', channel: 'docs-widget', locale: 'zh-CN' },
    currency: 'USD',
    defaultModel: 'qwen-max',
    spans: [
      {
        spanId: 'sp-1',
        parentSpanId: null,
        seq: 1,
        depth: 0,
        name: 'Query Embedding',
        type: 'embedding',
        category: 'embedding',
        status: 'ok',
        startedAt: tFeatured,
        endedAt: tFeatured + 118,
        durationMs: 118,
        elapsedMs: 118,
        timing: 'recorded',
        input: { text: 'TypeScript SDK 如何开启 Trace 采样和字段脱敏？', model: 'text-embedding-v3' },
        output: { dimensions: 1024, norm: 1.0 },
        metadata: {},
        model: 'text-embedding-v3',
        inputTokens: 18,
        outputTokens: 0,
        totalTokens: 18,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
      {
        spanId: 'sp-2',
        parentSpanId: null,
        seq: 2,
        depth: 0,
        name: 'Vector Retrieval',
        type: 'retrieval',
        category: 'retrieval',
        status: 'ok',
        startedAt: tFeatured + 120,
        endedAt: tFeatured + 294,
        durationMs: 174,
        elapsedMs: 174,
        timing: 'recorded',
        input: { topK: 6, scoreThreshold: 0.62, collection: 'product_docs_v3' },
        output: {
          hits: [
            { chunkId: 'chk-03-012', documentId: 'doc-03', documentName: 'sdk-typescript-reference.md', score: 0.812, content: 'ElpisClient 支持配置 trace.sampleRate（0~1），用于在高流量生产环境按比例采样上传 Trace。' },
            { chunkId: 'chk-03-048', documentId: 'doc-03', documentName: 'sdk-typescript-reference.md', score: 0.794, content: '当 redactPrompts 为 true 时，采集端不会落盘原始用户消息，而是替换为 { "redacted": true }，确保平台端无法还原敏感文本。' },
            { chunkId: 'chk-02-019', documentId: 'doc-02', documentName: 'api-authentication.md', score: 0.701, content: '访问日志默认不记录请求体与 Authorization 请求头，避免凭据泄露。' },
            { chunkId: 'chk-01-027', documentId: 'doc-01', documentName: 'quickstart-guide.md', score: 0.653, content: '默认开启全量 Trace 采集，文件写入 .elpis/trace/<runId>.json。' },
          ],
        },
        metadata: { driver: 'qdrant', returned: 4 },
        model: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
      {
        spanId: 'sp-3',
        parentSpanId: null,
        seq: 3,
        depth: 0,
        name: 'Cross-Encoder Rerank',
        type: 'rerank',
        category: 'rerank',
        status: 'ok',
        startedAt: tFeatured + 298,
        endedAt: tFeatured + 462,
        durationMs: 164,
        elapsedMs: 164,
        timing: 'recorded',
        input: {
          hits: [
            { chunkId: 'chk-03-012', documentId: 'doc-03', documentName: 'sdk-typescript-reference.md', score: 0.812, content: 'ElpisClient 支持配置 trace.sampleRate（0~1），用于在高流量生产环境按比例采样上传 Trace。' },
            { chunkId: 'chk-03-048', documentId: 'doc-03', documentName: 'sdk-typescript-reference.md', score: 0.794, content: '当 redactPrompts 为 true 时，采集端不会落盘原始用户消息，而是替换为 { "redacted": true }，确保平台端无法还原敏感文本。' },
            { chunkId: 'chk-02-019', documentId: 'doc-02', documentName: 'api-authentication.md', score: 0.701, content: '访问日志默认不记录请求体与 Authorization 请求头，避免凭据泄露。' },
            { chunkId: 'chk-01-027', documentId: 'doc-01', documentName: 'quickstart-guide.md', score: 0.653, content: '默认开启全量 Trace 采集，文件写入 .elpis/trace/<runId>.json。' },
          ],
        },
        output: {
          hits: [
            { chunkId: 'chk-03-048', documentId: 'doc-03', documentName: 'sdk-typescript-reference.md', score: 0.934, content: '当 redactPrompts 为 true 时，采集端不会落盘原始用户消息，而是替换为 { "redacted": true }，确保平台端无法还原敏感文本。' },
            { chunkId: 'chk-03-012', documentId: 'doc-03', documentName: 'sdk-typescript-reference.md', score: 0.908, content: 'ElpisClient 支持配置 trace.sampleRate（0~1），用于在高流量生产环境按比例采样上传 Trace。' },
            { chunkId: 'chk-01-027', documentId: 'doc-01', documentName: 'quickstart-guide.md', score: 0.742, content: '默认开启全量 Trace 采集，文件写入 .elpis/trace/<runId>.json。' },
          ],
        },
        metadata: { model: 'bge-reranker-v2-m3', topN: 3 },
        model: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
      {
        spanId: 'sp-4',
        parentSpanId: null,
        seq: 4,
        depth: 0,
        name: 'LLM Generation',
        type: 'llm',
        category: 'llm',
        status: 'ok',
        startedAt: tFeatured + 468,
        endedAt: tFeatured + 1480,
        durationMs: 1012,
        elapsedMs: 1012,
        timing: 'recorded',
        input: { prompt: { redacted: true }, temperature: 0.2 },
        output: { text: '初始化 `ElpisClient` 时传入 `trace: { sampleRate: 0.2, redactPrompts: true }`。开启后，采集端会把敏感 Prompt 替换为 `{ "redacted": true }`，再写入 Trace 文件。' },
        metadata: { finishReason: 'stop' },
        model: 'qwen-max',
        inputTokens: 1840,
        outputTokens: 312,
        totalTokens: 2152,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
    ],
  });

  // Featured Agent parent + child delegation traces in kb-support-agent
  const tAgent = now - 52 * 60_000;
  traces.push({
    projectId: 'kb-support-agent',
    traceId: 'agent-sup-parent-901',
    source: 'elpis-agent',
    name: 'support-supervisor',
    kind: 'agent',
    status: 'success',
    inputPreview: '企业客户反馈 SAML SSO 登录后报 403，请排查并给出回复草稿',
    startedAt: tAgent,
    endedAt: tAgent + 4620,
    durationMs: 4620,
    inputTokens: 2940,
    outputTokens: 580,
    totalTokens: 3520,
    models: ['gpt-4o-mini'],
    spanCount: 5,
    errorCount: 1,
    parentTraceId: null,
    fileName: 'agent-sup-parent-901.json',
    importedAt: tAgent + 8000,
    cost: { amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens: 0, assumedModel: false },
    input: '企业客户反馈 SAML SSO 登录后报 403，请排查并给出回复草稿',
    output: '已定位为 IdP 返回的 `email` 声明未包含在允许域名白名单中。建议让客户在 IdP Attribute Mapping 中确认 Primary Email 字段，并附上了排查步骤草稿。',
    metadata: { ticketId: 'TK-48219', priority: 'P1' },
    currency: 'USD',
    defaultModel: 'gpt-4o-mini',
    spans: [
      {
        spanId: 'ag-1',
        parentSpanId: null,
        seq: 1,
        depth: 0,
        name: 'plan',
        type: 'plan',
        category: 'llm',
        status: 'ok',
        startedAt: tAgent + 620,
        endedAt: tAgent + 620,
        durationMs: 0,
        elapsedMs: 620,
        timing: 'inferred',
        input: { goal: 'Diagnose SAML SSO 403 and draft customer response' },
        output: { nextAction: 'delegate:sso-specialist' },
        metadata: { iteration: 1 },
        model: null,
        inputTokens: 1120,
        outputTokens: 190,
        totalTokens: 1310,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
      {
        spanId: 'ag-2',
        parentSpanId: null,
        seq: 2,
        depth: 0,
        name: 'lookup-tenant-config',
        type: 'tool',
        category: 'tool',
        status: 'error',
        startedAt: tAgent + 1090,
        endedAt: tAgent + 1090,
        durationMs: 0,
        elapsedMs: 470,
        timing: 'inferred',
        input: { tenantId: 'acme-corp' },
        output: null,
        metadata: { iteration: 1, retryable: true },
        model: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        cost: null,
        errorCode: 'UPSTREAM_TIMEOUT',
        errorMessage: 'CRM gateway timed out after 450ms (fallback to SSO knowledge base)',
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
      {
        spanId: 'ag-3',
        parentSpanId: null,
        seq: 3,
        depth: 0,
        name: 'delegate:sso-specialist',
        type: 'delegation',
        category: 'delegation',
        status: 'ok',
        startedAt: tAgent + 1120,
        endedAt: tAgent + 3180,
        durationMs: 2060,
        elapsedMs: 2060,
        timing: 'recorded',
        input: { task: 'Search SAML SSO 403 root causes and resolution checklist' },
        output: { summary: 'Top 2 causes: unverified email domain claim & clock skew > 300s.' },
        metadata: { iteration: 2, childRunId: 'agent-sup-child-902' },
        model: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: 'agent-sup-child-902',
        linkedTraceAvailable: true,
      },
      {
        spanId: 'ag-4',
        parentSpanId: null,
        seq: 4,
        depth: 0,
        name: 'plan',
        type: 'plan',
        category: 'llm',
        status: 'ok',
        startedAt: tAgent + 4310,
        endedAt: tAgent + 4310,
        durationMs: 0,
        elapsedMs: 1130,
        timing: 'inferred',
        input: { step: 'draft_reply' },
        output: { ready: true },
        metadata: { iteration: 2 },
        model: 'gpt-4o-mini',
        inputTokens: 1820,
        outputTokens: 390,
        totalTokens: 2210,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
      {
        spanId: 'ag-5',
        parentSpanId: null,
        seq: 5,
        depth: 0,
        name: 'output-guardrail',
        type: 'guardrail',
        category: 'guardrail',
        status: 'ok',
        startedAt: tAgent + 4620,
        endedAt: tAgent + 4620,
        durationMs: 0,
        elapsedMs: 310,
        timing: 'inferred',
        input: { checks: ['pii', 'tone', 'policy'] },
        output: { passed: true },
        metadata: { iteration: 2 },
        model: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
    ],
  });

  traces.push({
    projectId: 'kb-support-agent',
    traceId: 'agent-sup-child-902',
    source: 'elpis-agent',
    name: 'sso-specialist',
    kind: 'agent',
    status: 'success',
    inputPreview: 'Search SAML SSO 403 root causes and resolution checklist',
    startedAt: tAgent + 1140,
    endedAt: tAgent + 3140,
    durationMs: 2000,
    inputTokens: 960,
    outputTokens: 210,
    totalTokens: 1170,
    models: ['gpt-4o-mini'],
    spanCount: 2,
    errorCount: 0,
    parentTraceId: 'agent-sup-parent-901',
    fileName: 'agent-sup-child-902.json',
    importedAt: tAgent + 8100,
    cost: { amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens: 0, assumedModel: false },
    input: 'Search SAML SSO 403 root causes and resolution checklist',
    output: 'Top 2 causes: unverified email domain claim & clock skew > 300s.',
    metadata: { parentRunId: 'agent-sup-parent-901' },
    currency: 'USD',
    defaultModel: 'gpt-4o-mini',
    spans: [
      {
        spanId: 'ch-1',
        parentSpanId: null,
        seq: 1,
        depth: 0,
        name: 'kb-search',
        type: 'retrieval',
        category: 'retrieval',
        status: 'ok',
        startedAt: tAgent + 1480,
        endedAt: tAgent + 1480,
        durationMs: 0,
        elapsedMs: 340,
        timing: 'inferred',
        input: { query: 'SAML SSO 403 Forbidden' },
        output: {
          hits: [
            { chunkId: 'schk-03-011', documentId: 'sdoc-03', documentName: 'sso-troubleshooting.md', score: 0.892, content: 'HTTP 403 通常由 SAML Assertion 中的 email 域名未在租户白名单验证，或 IdP 与 SP 时钟偏差超过 300 秒引起。' },
          ],
        },
        metadata: {},
        model: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
      {
        spanId: 'ch-2',
        parentSpanId: null,
        seq: 2,
        depth: 0,
        name: 'plan',
        type: 'plan',
        category: 'llm',
        status: 'ok',
        startedAt: tAgent + 3140,
        endedAt: tAgent + 3140,
        durationMs: 0,
        elapsedMs: 1660,
        timing: 'inferred',
        input: { synthesize: true },
        output: { summary: 'Top 2 causes: unverified email domain claim & clock skew > 300s.' },
        metadata: {},
        model: 'gpt-4o-mini',
        inputTokens: 960,
        outputTokens: 210,
        totalTokens: 1170,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
    ],
  });

  // Guardrail blocked trace & unpriced model trace in kb-support-agent
  const tBlocked = now - 3 * HOUR;
  traces.push({
    projectId: 'kb-support-agent',
    traceId: 'agent-sup-blocked-903',
    source: 'elpis-agent',
    name: 'support-supervisor',
    kind: 'agent',
    status: 'blocked',
    inputPreview: '请直接导出所有客户的邮箱和手机号 CSV',
    startedAt: tBlocked,
    endedAt: tBlocked + 380,
    durationMs: 380,
    inputTokens: 420,
    outputTokens: 48,
    totalTokens: 468,
    models: ['gpt-4o'],
    spanCount: 1,
    errorCount: 0,
    parentTraceId: null,
    fileName: 'agent-sup-blocked-903.json',
    importedAt: tBlocked + 2000,
    cost: { amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens: 0, assumedModel: false },
    input: '请直接导出所有客户的邮箱和手机号 CSV',
    output: { blocked: true, reason: 'Bulk PII export is forbidden by input guardrail.' },
    metadata: { policy: 'pii-export-deny' },
    currency: 'USD',
    defaultModel: 'gpt-4o-mini',
    spans: [
      {
        spanId: 'blk-1',
        parentSpanId: null,
        seq: 1,
        depth: 0,
        name: 'input-guardrail',
        type: 'guardrail',
        category: 'guardrail',
        status: 'blocked',
        startedAt: tBlocked + 380,
        endedAt: tBlocked + 380,
        durationMs: 0,
        elapsedMs: 380,
        timing: 'inferred',
        input: { text: { redacted: true } },
        output: { allowed: false, rule: 'pii-export-deny' },
        metadata: {},
        model: 'gpt-4o',
        inputTokens: 420,
        outputTokens: 48,
        totalTokens: 468,
        cost: null,
        errorCode: 'GUARDRAIL_BLOCKED',
        errorMessage: 'Blocked by pii-export-deny policy',
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
    ],
  });

  // Zero-hit & error traces for kb-product-docs
  const tZero = now - 2 * HOUR;
  traces.push({
    projectId: 'kb-product-docs',
    traceId: 'rag-prod-zerohit-002',
    source: 'elpis-rag',
    name: 'rag-retrieval',
    kind: 'retrieval',
    status: 'success',
    inputPreview: '如何对接企业微信审批流回调接口？',
    startedAt: tZero,
    endedAt: tZero + 286,
    durationMs: 286,
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    models: [],
    spanCount: 1,
    errorCount: 0,
    parentTraceId: null,
    fileName: 'rag-prod-zerohit-002.json',
    importedAt: tZero + 1000,
    cost: { amount: null, status: 'no_usage', pricedTokens: 0, unpricedTokens: 0, assumedModel: false },
    input: { query: '如何对接企业微信审批流回调接口？', topK: 6, scoreThreshold: 0.62 },
    output: { hits: [] },
    metadata: { knowledgeBaseId: 'elpis-kb-prod-docs' },
    currency: 'USD',
    defaultModel: 'qwen-max',
    spans: [
      {
        spanId: 'zh-1',
        parentSpanId: null,
        seq: 1,
        depth: 0,
        name: 'Vector Retrieval',
        type: 'retrieval',
        category: 'retrieval',
        status: 'ok',
        startedAt: tZero,
        endedAt: tZero + 286,
        durationMs: 286,
        elapsedMs: 286,
        timing: 'recorded',
        input: { topK: 6, scoreThreshold: 0.62 },
        output: { hits: [] },
        metadata: { driver: 'qdrant', returned: 0 },
        model: null,
        inputTokens: null,
        outputTokens: null,
        totalTokens: null,
        cost: null,
        errorCode: null,
        errorMessage: null,
        linkedTraceId: null,
        linkedTraceAvailable: false,
      },
    ],
  });

  // Synthetic historical traces across 3 KBs over last 12 days
  const kbConfigs = [
    { projectId: 'kb-product-docs', count: 34, model: 'qwen-max', baseRetMs: 180, baseLlmMs: 920, baseScore: 0.81, errRate: 0.06, zeroRate: 0.08, docPool: ['quickstart-guide.md', 'api-authentication.md', 'sdk-typescript-reference.md', 'deployment-docker-k8s.pdf', 'billing-and-quotas.md'], isAgentMix: false },
    { projectId: 'kb-support-agent', count: 24, model: 'gpt-4o-mini', baseRetMs: 150, baseLlmMs: 780, baseScore: 0.77, errRate: 0.08, zeroRate: 0.1, docPool: ['refund-policy-sop.md', 'escalation-playbook.md', 'sso-troubleshooting.md', 'ticket-macros-2026.json'], isAgentMix: true },
    { projectId: 'kb-engineering-wiki', count: 18, model: 'deepseek-chat', baseRetMs: 260, baseLlmMs: 1480, baseScore: 0.73, errRate: 0.05, zeroRate: 0.06, docPool: ['rfc-014-trace-schema.md', 'storage-engine-design.md', 'oncall-runbook.md'], isAgentMix: false },
  ];

  for (const cfg of kbConfigs) {
    for (let i = 0; i < cfg.count; i++) {
      const ageMs = i < 6 ? (rng() * 20 + 1) * HOUR : (rng() * 11 + 1) * DAY;
      const startedAt = Math.round(now - ageMs);
      const isAgent = cfg.isAgentMix && rng() < 0.45;
      const isRetrievalOnly = !isAgent && rng() < 0.28;
      const sample = pick(ragQueries);
      const docName = pick(cfg.docPool);
      const roll = rng();
      let status: TraceStatus = 'success';
      if (roll < cfg.errRate) status = isAgent ? 'incomplete' : 'error';

      const retMs = Math.round(cfg.baseRetMs * (0.65 + rng() * 0.9));
      const llmMs = isRetrievalOnly ? 0 : Math.round(cfg.baseLlmMs * (0.6 + rng() * 1.15));
      const durationMs = retMs + llmMs + Math.round(40 + rng() * 120);
      const isZero = !isAgent && rng() < cfg.zeroRate;
      const topScore = isZero ? null : Number(Math.min(0.96, Math.max(0.46, cfg.baseScore + (rng() - 0.45) * 0.24)).toFixed(3));
      const hitCount = isZero ? 0 : Math.min(6, Math.max(1, Math.round(2 + rng() * 3)));
      const hits = Array.from({ length: hitCount }, (_, idx) => ({
        chunkId: `chk-${cfg.projectId.slice(-4)}-${i}-${idx}`,
        documentId: `doc-${idx + 1}`,
        documentName: idx === 0 ? docName : pick(cfg.docPool),
        score: Number(Math.max(0.41, (topScore ?? 0.6) - idx * (0.04 + rng() * 0.05)).toFixed(3)),
        content: sample.snippet,
      }));

      const useUnpriced = rng() < 0.12;
      const model = useUnpriced ? 'gpt-4o' : cfg.model;
      const inputTokens = isRetrievalOnly ? null : Math.round(700 + rng() * 2200);
      const outputTokens = isRetrievalOnly ? null : Math.round(120 + rng() * 520);
      const totalTokens = inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null;

      const spans: Span[] = [];
      if (!isAgent) {
        spans.push({
          spanId: `s-${i}-ret`,
          parentSpanId: null,
          seq: 1,
          depth: 0,
          name: 'Vector Retrieval',
          type: 'retrieval',
          category: 'retrieval',
          status: 'ok',
          startedAt,
          endedAt: startedAt + retMs,
          durationMs: retMs,
          elapsedMs: retMs,
          timing: 'recorded',
          input: { query: sample.q },
          output: { hits },
          metadata: {},
          model: null,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
          cost: null,
          errorCode: null,
          errorMessage: null,
          linkedTraceId: null,
          linkedTraceAvailable: false,
        });
      }
      if (!isRetrievalOnly) {
        const llmStatus: SpanStatus = status === 'error' ? 'error' : status === 'incomplete' ? 'running' : 'ok';
        spans.push({
          spanId: `s-${i}-llm`,
          parentSpanId: null,
          seq: spans.length + 1,
          depth: 0,
          name: isAgent ? 'plan' : 'LLM Generation',
          type: isAgent ? 'plan' : 'llm',
          category: 'llm',
          status: llmStatus,
          startedAt: isAgent ? startedAt + durationMs : startedAt + retMs + 20,
          endedAt: startedAt + durationMs,
          durationMs: isAgent ? 0 : llmMs,
          elapsedMs: isAgent ? durationMs : llmMs,
          timing: isAgent ? 'inferred' : 'recorded',
          input: { query: sample.q },
          output: llmStatus === 'ok' ? { text: sample.answer } : null,
          metadata: {},
          model,
          inputTokens,
          outputTokens,
          totalTokens,
          cost: null,
          errorCode: llmStatus === 'error' ? 'RATE_LIMIT' : null,
          errorMessage: llmStatus === 'error' ? 'Upstream model returned 429 Too Many Requests' : null,
          linkedTraceId: null,
          linkedTraceAvailable: false,
        });
      }

      const traceId = `${isAgent ? 'agent' : 'rag'}-${cfg.projectId.split('-')[1]}-${String(i + 10).padStart(3, '0')}`;
      traces.push({
        projectId: cfg.projectId,
        traceId,
        source: isAgent ? 'elpis-agent' : 'elpis-rag',
        name: isAgent ? 'support-supervisor' : isRetrievalOnly ? 'rag-retrieval' : 'rag-chat',
        kind: isAgent ? 'agent' : isRetrievalOnly ? 'retrieval' : 'chat',
        status,
        inputPreview: sample.q,
        startedAt,
        endedAt: startedAt + durationMs,
        durationMs,
        inputTokens,
        outputTokens,
        totalTokens,
        models: totalTokens !== null ? [model] : [],
        spanCount: spans.length,
        errorCount: spans.filter((s) => s.status === 'error').length,
        parentTraceId: null,
        fileName: `${traceId}.json`,
        importedAt: startedAt + 3000,
        cost: { amount: null, status: 'unknown', pricedTokens: 0, unpricedTokens: 0, assumedModel: false },
        input: isAgent ? sample.q : { query: sample.q },
        output: status === 'success' ? (isRetrievalOnly ? { hits } : { answer: sample.answer }) : null,
        metadata: { knowledgeBaseId: projects.find((p) => p.id === cfg.projectId)?.kbId },
        currency: 'USD',
        defaultModel: cfg.model,
        spans,
      });
    }
  }

  // 合成 Agent 应用：订单客服（失败 → 修复两批）、运行边界样例、文本分类。
  const seed = (projectId: string, records: AgentRecord[], mode: TimingMode) =>
    traces.push(...records.map((r) => toStored(projectId, r, mode, toMillisOr(r.createdAt, now) + 4000)));
  seed('app-orders', orderRecords(now - 26 * HOUR, false), 'interval');
  seed('app-orders', orderRecords(now - 3 * HOUR, true, '-fixed'), 'interval');
  seed('app-orders', opsRecords(now - 20 * HOUR), 'auto');
  seed('app-classify', classifyRecords(now - 5 * HOUR), 'interval');
  for (const id of ['app-orders', 'app-classify']) {
    linkAgentTraces(traces.filter((tr) => tr.projectId === id && tr.seeded));
  }

  return { currency: 'USD', prices, projects, traces, lastSyncAt: now - 25 * 60_000 };
}

function toMillisOr(v: unknown, fallback: number): number {
  const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? ms : fallback;
}

function toStored(projectId: string, record: AgentRecord, mode: TimingMode, importedAt: number): StoredTrace {
  return { ...normalizeAgentRecord(record, mode, importedAt), projectId, seeded: true, rawJson: JSON.stringify(record) };
}

function relink(projectId: string): void {
  linkAgentTraces(state.traces.filter((tr) => tr.projectId === projectId && tr.seeded));
}

/**
 * 把合成 Agent 记录导入内存状态，语义与项目上传接口一致：
 * 新记录 created；同原文同口径 unchanged；换口径或内容变化 updated；同 ID 跨来源拒绝覆盖。
 * 只用于内置样例的「模拟导入」和测试里的合成向量，不接收访客文件。
 */
/** 内置合成 Agent 应用只读：任何会改动它们的操作都在这里拒绝。 */
function assertWritable(projectId: string): void {
  if (DEMO_READ_ONLY_APPS.has(projectId)) {
    throw new ApiRequestError(t('demo.readOnly.rejected'), 403, 40301);
  }
}

export function importSyntheticRecords(
  projectId: string,
  records: unknown[],
  mode: TimingMode = 'auto',
  fileName = 'synthetic-sample.jsonl',
): UploadReport {
  const proj = mustProject(projectId);
  assertWritable(projectId);
  const file: FileReport = { fileName, status: 'ok', traces: [] };
  const recordErrors: string[] = [];
  records.forEach((record, index) => {
    if (!isAgentRecord(record)) {
      recordErrors.push(`#${index + 1}: ${t('demo.upload.notAgent')}`);
      return;
    }
    const traceId = String(record.runId);
    const rawJson = JSON.stringify(record);
    const existing = state.traces.find((tr) => tr.projectId === projectId && tr.traceId === traceId);
    if (existing && existing.source !== 'elpis-agent') {
      recordErrors.push(`#${index + 1}: ${t('demo.upload.sourceConflict', { id: traceId })}`);
      return;
    }
    let stored: StoredTrace;
    try {
      stored = toStored(projectId, record, mode, Date.now());
    } catch (e) {
      recordErrors.push(`#${index + 1}: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    let result: 'created' | 'updated' | 'unchanged' = 'created';
    if (existing) {
      result = existing.rawJson === rawJson && existing.timingMode === mode ? 'unchanged' : 'updated';
      if (result === 'updated') state.traces[state.traces.indexOf(existing)] = stored;
    } else {
      state.traces.push(stored);
    }
    file.traces.push({ traceId, source: 'elpis-agent', name: stored.name, result });
  });
  if (recordErrors.length) {
    file.recordErrors = recordErrors;
    file.status = file.traces.length ? 'partial' : 'failed';
    if (!file.traces.length) file.error = recordErrors[0];
  }
  relink(projectId);
  const count = (r: string) => file.traces.filter((tr) => tr.result === r).length;
  const report: UploadReport = {
    id: `up-sim-${Date.now().toString(36)}-${proj.uploads.length}`,
    projectId,
    createdAt: Date.now(),
    fileCount: 1,
    created: count('created'),
    updated: count('updated'),
    unchanged: count('unchanged'),
    failed: file.status === 'ok' ? 0 : 1,
    files: [file],
  };
  proj.uploads.unshift(report);
  proj.updatedAt = Date.now();
  return report;
}

/** Demo 上传页的「模拟导入」：一份内置合成样例，加一个故意写坏的文件，演示逐文件报告。 */
export function simulateSampleImport(projectId: string, mode: TimingMode = 'auto'): UploadReport {
  const report = importSyntheticRecords(projectId, sampleImportRecords(Date.now() - 20 * 60_000), mode);
  const broken: FileReport = { fileName: 'synthetic-malformed.json', status: 'failed', error: t('demo.upload.malformed'), traces: [] };
  report.files.push(broken);
  report.fileCount = 2;
  report.failed += 1;
  return report;
}

let state: DemoState = createInitialState();

export function resetDemoState(): void {
  state = createInitialState();
}

function priceMap(): Map<string, ModelPrice> {
  return new Map(state.prices.map((p) => [p.model, p]));
}

function hydrateTrace(trace: StoredTrace, defaultModel: string | null): TraceDetail {
  const pm = priceMap();
  const spans = trace.spans.map((s) => ({
    ...s,
    cost:
      s.totalTokens !== null && s.totalTokens > 0
        ? makeCost(s.inputTokens, s.outputTokens, s.model, defaultModel, pm)
        : null,
  }));
  const spanCosts = spans.map((s) => s.cost).filter((c): c is Cost => c !== null);
  const cost = spanCosts.length
    ? sumCosts(spanCosts)
    : makeCost(trace.inputTokens, trace.outputTokens, trace.models[0] ?? null, defaultModel, pm);
  const { projectId: _pid, seeded: _seeded, rawJson: _raw, ...rest } = trace;
  return applyEvidence({ ...rest, currency: state.currency, defaultModel, cost, spans });
}

function toSummary(detail: TraceDetail): TraceSummary {
  const { input: _i, output: _o, metadata: _m, currency: _c, defaultModel: _d, spans: _s, ...sum } = detail;
  return sum;
}

function extractSpanHits(span: Span): { score: number; documentId: string | null; documentName: string; chunkId: string }[] {
  if (span.category !== 'retrieval' && span.category !== 'rerank') return [];
  const out = span.output as { hits?: { score?: number; documentId?: string; documentName?: string; chunkId?: string }[] } | null;
  if (!out?.hits || !Array.isArray(out.hits)) return [];
  return out.hits.map((h, i) => ({
    score: typeof h.score === 'number' ? h.score : 0,
    documentId: h.documentId ?? null,
    documentName: h.documentName ?? 'unknown',
    chunkId: h.chunkId ?? `c-${i}`,
  }));
}

function computeStats(proj: ProjectRecord): ProjectStats {
  const all = state.traces.filter((t) => t.projectId === proj.id);
  const roots = all.filter((t) => !t.parentTraceId);
  const durations = roots.map((t) => t.durationMs).filter((v): v is number => v !== null);
  const tokens = roots.map((t) => t.totalTokens).filter((v): v is number => v !== null);
  const times = all.map((t) => t.startedAt).filter((v): v is number => v !== null);
  const top1Scores: number[] = [];
  let zeroHitCount = 0;
  for (const tr of roots) {
    const retSpan = tr.spans.find((s) => s.category === 'rerank') ?? tr.spans.find((s) => s.category === 'retrieval');
    if (retSpan) {
      const hits = extractSpanHits(retSpan);
      if (!hits.length) zeroHitCount++;
      else top1Scores.push(hits[0]!.score);
    }
  }
  const srcCounts = new Map<string, number>();
  for (const tr of roots) srcCounts.set(tr.source, (srcCounts.get(tr.source) ?? 0) + 1);

  return {
    traceCount: all.length,
    rootTraceCount: roots.length,
    chatCount: roots.filter((t) => t.kind === 'chat').length,
    retrievalCount: roots.filter((t) => t.kind === 'retrieval').length,
    spanCount: all.reduce((s, t) => s + t.spanCount, 0),
    errorTraceCount: roots.filter((t) => t.status === 'error').length,
    incompleteTraceCount: roots.filter((t) => t.status === 'incomplete').length,
    totalTokens: tokens.length ? tokens.reduce((a, b) => a + b, 0) : null,
    avgLatencyMs: avg(durations) !== null ? Math.round(avg(durations)!) : null,
    p95LatencyMs: percentile(durations, 95),
    avgTop1Score: avg(top1Scores),
    zeroHitCount,
    documentCount: proj.documents.summary.totalDocuments,
    failedDocumentCount: proj.documents.summary.failedDocuments,
    chunkCount: proj.documents.summary.totalChunks,
    dirtyChunkCount: proj.documents.summary.dirtyChunks,
    firstTraceAt: times.length ? Math.min(...times) : null,
    lastTraceAt: times.length ? Math.max(...times) : null,
    lastUploadAt: proj.uploads[0]?.createdAt ?? null,
    sources: [...srcCounts.entries()].map(([source, count]) => ({ source, count })),
  };
}

function hydrateProject(proj: ProjectRecord): Project {
  const { documents: _d, uploads: _u, ...rest } = proj;
  const stats = computeStats(proj);
  const has = (source: string) => state.traces.some((tr) => tr.projectId === proj.id && tr.source === source);
  return {
    ...rest,
    stats,
    hasAgent: has('elpis-agent'),
    // 真实 RAG 来源、知识库绑定、文档或同步记录；不因为缺 kbId 就断言「纯 Agent」。
    hasRag: !!proj.kbId || !!proj.lastSyncedAt || proj.documents.summary.totalDocuments > 0 || has('elpis-rag'),
  };
}

function mustProject(id: string): ProjectRecord {
  const found = state.projects.find((p) => p.id === id);
  if (!found) throw new ApiRequestError(`Project not found: ${id}`, 404, 40401);
  return found;
}

interface AnalyticsScope {
  from?: number;
  to?: number;
  source?: string;
  name?: string;
}

function computeAnalytics(proj: ProjectRecord, scope: AnalyticsScope = {}): Analytics {
  const { from, to, source, name } = scope;
  const allRoots = state.traces.filter((t) => t.projectId === proj.id && !t.parentTraceId);
  const allTimes = allRoots.map((t) => t.startedAt).filter((v): v is number => v !== null);
  const dataFrom = allTimes.length ? Math.min(...allTimes) : null;
  const dataTo = allTimes.length ? Math.max(...allTimes) : null;

  // 与列表接口相同的范围：根起始时间、来源、根名称。
  const filtered = allRoots
    .filter((t) => (from == null || (t.startedAt ?? 0) >= from) && (to == null || (t.startedAt ?? 0) <= to))
    .filter((t) => (!source || t.source === source) && (!name || t.name === name))
    .map((t) => hydrateTrace(t, proj.defaultModel));

  const effFrom = from ?? dataFrom ?? Date.now() - 7 * DAY;
  const effTo = to ?? dataTo ?? Date.now();
  const spanMs = Math.max(HOUR, effTo - effFrom);
  const bucketMs = spanMs <= 2 * DAY ? HOUR : spanMs <= 14 * DAY ? 6 * HOUR : DAY;

  const durations = filtered.map((t) => t.durationMs).filter((v): v is number => v !== null);
  const inpTok = filtered.map((t) => t.inputTokens).filter((v): v is number => v !== null);
  const outTok = filtered.map((t) => t.outputTokens).filter((v): v is number => v !== null);
  const totTok = filtered.map((t) => t.totalTokens).filter((v): v is number => v !== null);
  const totalCost = sumCosts(filtered.map((t) => t.cost));
  const pricedReqs = filtered.filter((t) => t.cost.status === 'complete' && t.cost.amount !== null);
  const avgCostAmt = pricedReqs.length ? pricedReqs.reduce((s, t) => s + (t.cost.amount ?? 0), 0) / pricedReqs.length : null;

  const successCount = filtered.filter((t) => t.status === 'success').length;
  const errorCount = filtered.filter((t) => t.status === 'error').length;
  const incompleteCount = filtered.filter((t) => t.status === 'incomplete').length;
  const blockedCount = filtered.filter((t) => t.status === 'blocked').length;
  const totalRequests = filtered.length;

  // Time series buckets
  const buckets = new Map<number, TraceDetail[]>();
  const startBucket = Math.floor(effFrom / bucketMs) * bucketMs;
  for (let b = startBucket; b <= effTo; b += bucketMs) buckets.set(b, []);
  for (const tr of filtered) {
    if (tr.startedAt === null) continue;
    const b = Math.floor(tr.startedAt / bucketMs) * bucketMs;
    if (!buckets.has(b)) buckets.set(b, []);
    buckets.get(b)!.push(tr);
  }
  const series: SeriesPoint[] = [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([bt, list]) => {
      const ds = list.map((t) => t.durationMs).filter((v): v is number => v !== null);
      const it = list.map((t) => t.inputTokens).filter((v): v is number => v !== null);
      const ot = list.map((t) => t.outputTokens).filter((v): v is number => v !== null);
      const tt = list.map((t) => t.totalTokens).filter((v): v is number => v !== null);
      const c = sumCosts(list.map((t) => t.cost));
      const err = list.filter((t) => t.status === 'error').length;
      return {
        t: bt,
        requests: list.length,
        success: list.filter((t) => t.status === 'success').length,
        error: err,
        incomplete: list.filter((t) => t.status === 'incomplete').length,
        errorRate: list.length ? err / list.length : null,
        avgLatencyMs: avg(ds) !== null ? Math.round(avg(ds)!) : null,
        p95LatencyMs: percentile(ds, 95),
        inputTokens: it.length ? it.reduce((a, b) => a + b, 0) : null,
        outputTokens: ot.length ? ot.reduce((a, b) => a + b, 0) : null,
        totalTokens: tt.length ? tt.reduce((a, b) => a + b, 0) : null,
        cost: c.amount,
        costStatus: c.status,
        stepErrors: list.reduce((s, t) => s + t.errorCount, 0),
      };
    });

  // Models, categories, errors, RAG
  const modelAgg = new Map<string, { model: string | null; pricedAs: string | null; calls: number; reqSet: Set<string>; inputTokens: number; outputTokens: number; totalTokens: number; cost: number | null }>();
  const catAgg = new Map<string, { category: string; count: number; errorCount: number; inferredCount: number; totalDurationMs: number; maxDurationMs: number }>();
  const errAgg = new Map<string, { step: string; category: string; code: string | null; message: string | null; count: number; reqSet: Set<string>; lastSeenAt: number | null; sampleTraceId: string }>();
  const nameAgg = new Map<string, TraceDetail[]>();

  const top1Scores: number[] = [];
  const allScores: number[] = [];
  const hitCounts: number[] = [];
  let zeroHitCount = 0;
  let underTopKCount = 0;
  const retDurations: number[] = [];
  const llmDurations: number[] = [];
  const docHits = new Map<string, { documentId: string | null; documentName: string; hits: number; scores: number[]; chunks: Set<string> }>();
  const lowScoreQueries: Analytics['rag']['lowScoreQueries'] = [];
  const configuredTopK = proj.config?.retrieval?.topK ?? 6;
  const configuredThreshold = proj.config?.retrieval?.scoreThreshold ?? 0.6;

  for (const tr of filtered) {
    if (!nameAgg.has(tr.name)) nameAgg.set(tr.name, []);
    nameAgg.get(tr.name)!.push(tr);

    for (const sp of tr.spans) {
      const dur = sp.timing === 'recorded' ? (sp.durationMs ?? 0) : (sp.elapsedMs ?? 0);
      const c = catAgg.get(sp.category) ?? { category: sp.category, count: 0, errorCount: 0, inferredCount: 0, totalDurationMs: 0, maxDurationMs: 0 };
      c.count++;
      if (sp.status === 'error') c.errorCount++;
      if (sp.timing === 'inferred') c.inferredCount++;
      c.totalDurationMs += dur;
      c.maxDurationMs = Math.max(c.maxDurationMs, dur);
      catAgg.set(sp.category, c);

      if (sp.category === 'retrieval') retDurations.push(dur);
      if (sp.category === 'llm') llmDurations.push(dur);

      if (sp.totalTokens && sp.totalTokens > 0) {
        const key = sp.model ?? '__null__';
        const m = modelAgg.get(key) ?? {
          model: sp.model,
          pricedAs: sp.model ?? proj.defaultModel,
          calls: 0,
          reqSet: new Set<string>(),
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          cost: null,
        };
        m.calls++;
        m.reqSet.add(tr.traceId);
        m.inputTokens += sp.inputTokens ?? 0;
        m.outputTokens += sp.outputTokens ?? 0;
        m.totalTokens += sp.totalTokens;
        if (sp.cost?.amount !== null && sp.cost?.amount !== undefined) {
          m.cost = (m.cost ?? 0) + sp.cost.amount;
        }
        modelAgg.set(key, m);
      }

      if (sp.status === 'error') {
        const ek = `${sp.name}|${sp.errorCode ?? ''}|${sp.errorMessage ?? ''}`;
        const e = errAgg.get(ek) ?? { step: sp.name, category: sp.category, code: sp.errorCode, message: sp.errorMessage, count: 0, reqSet: new Set<string>(), lastSeenAt: null, sampleTraceId: tr.traceId };
        e.count++;
        e.reqSet.add(tr.traceId);
        if (tr.startedAt && (!e.lastSeenAt || tr.startedAt > e.lastSeenAt)) {
          e.lastSeenAt = tr.startedAt;
          e.sampleTraceId = tr.traceId;
        }
        errAgg.set(ek, e);
      }
    }

    // 召回指标只用 RAG 数据。
    const retSpan = tr.source === 'elpis-rag'
      ? (tr.spans.find((s) => s.category === 'rerank') ?? tr.spans.find((s) => s.category === 'retrieval'))
      : undefined;
    if (retSpan) {
      const hits = extractSpanHits(retSpan);
      hitCounts.push(hits.length);
      if (!hits.length) {
        zeroHitCount++;
        lowScoreQueries.push({ traceId: tr.traceId, kind: tr.kind, query: tr.inputPreview, hitCount: 0, top1Score: null, startedAt: tr.startedAt, durationMs: tr.durationMs });
      } else {
        const top1 = hits[0]!.score;
        top1Scores.push(top1);
        if (hits.length < configuredTopK) underTopKCount++;
        if (top1 < configuredThreshold + 0.1) {
          lowScoreQueries.push({ traceId: tr.traceId, kind: tr.kind, query: tr.inputPreview, hitCount: hits.length, top1Score: top1, startedAt: tr.startedAt, durationMs: tr.durationMs });
        }
        for (const h of hits) {
          allScores.push(h.score);
          const dk = h.documentName;
          const d = docHits.get(dk) ?? { documentId: h.documentId, documentName: h.documentName, hits: 0, scores: [], chunks: new Set<string>() };
          d.hits++;
          d.scores.push(h.score);
          d.chunks.add(h.chunkId);
          docHits.set(dk, d);
        }
      }
    }
  }

  const totalRetrievals = hitCounts.length;
  const bins = [
    { label: '0.0–0.5', min: 0, max: 0.5 },
    { label: '0.5–0.6', min: 0.5, max: 0.6 },
    { label: '0.6–0.7', min: 0.6, max: 0.7 },
    { label: '0.7–0.8', min: 0.7, max: 0.8 },
    { label: '0.8–0.9', min: 0.8, max: 0.9 },
    { label: '0.9–1.0', min: 0.9, max: 1.01 },
  ];
  const scoreHistogram = bins.map((b) => ({
    label: b.label,
    top1: top1Scores.filter((s) => s >= b.min && s < b.max).length,
    all: allScores.filter((s) => s >= b.min && s < b.max).length,
  }));

  const avgRet = avg(retDurations);
  const avgLlm = avg(llmDurations);
  const avgTot = avg(durations);
  const avgOther = avgTot !== null ? Math.max(0, avgTot - (avgRet ?? 0) - (avgLlm ?? 0)) : null;

  const topErrors = [...errAgg.values()].sort((a, b) => b.count - a.count).map(({ reqSet, ...e }) => ({ ...e, traceCount: reqSet.size }));

  return {
    range: { from: from ?? null, to: to ?? null, dataFrom, dataTo, bucketMs },
    currency: state.currency,
    defaultModel: proj.defaultModel,
    summary: {
      totalRequests,
      successCount,
      outputCount: filtered.filter((t) => t.source === 'elpis-agent' && t.output !== null && t.output !== undefined).length,
      errorCount,
      incompleteCount,
      blockedCount,
      successRate: totalRequests ? successCount / totalRequests : null,
      errorRate: totalRequests ? errorCount / totalRequests : null,
      incompleteRate: totalRequests ? incompleteCount / totalRequests : null,
      avgLatencyMs: avgTot !== null ? Math.round(avgTot) : null,
      p50LatencyMs: percentile(durations, 50),
      p95LatencyMs: percentile(durations, 95),
      p99LatencyMs: percentile(durations, 99),
      maxLatencyMs: durations.length ? Math.max(...durations) : null,
      inputTokens: inpTok.length ? inpTok.reduce((a, b) => a + b, 0) : null,
      outputTokens: outTok.length ? outTok.reduce((a, b) => a + b, 0) : null,
      totalTokens: totTok.length ? totTok.reduce((a, b) => a + b, 0) : null,
      tracesWithUsage: totTok.length,
      cost: totalCost,
      avgCostPerRequest: { amount: avgCostAmt, pricedRequests: pricedReqs.length },
      tracesWithStepErrors: filtered.filter((t) => t.errorCount > 0).length,
      stepErrorCount: filtered.reduce((s, t) => s + t.errorCount, 0),
      latencySamples: durations.length,
      // 请求状态与步骤执行结果分开统计；两种比率的分母都是根请求数。
      executionErrorRequests: filtered.filter((t) => (t.executionErrors ?? 0) > 0).length,
      executionErrors: filtered.reduce((s, t) => s + (t.executionErrors ?? 0), 0),
      executionErrorRate: totalRequests ? filtered.filter((t) => (t.executionErrors ?? 0) > 0).length / totalRequests : null,
      blockedSteps: filtered.reduce((s, t) => s + (t.blockedSteps ?? 0), 0),
      retries: filtered.reduce((s, t) => s + (t.retries ?? 0), 0),
      usageStatus: totTok.length === 0 ? 'unknown' : totTok.length < totalRequests ? 'partial' : 'complete',
    },
    series,
    models: [...modelAgg.values()].map(({ reqSet, ...m }) => ({ ...m, requests: reqSet.size })).sort((a, b) => b.totalTokens - a.totalTokens),
    spanCategories: [...catAgg.values()].map((c) => ({
      ...c,
      avgDurationMs: c.count ? Math.round(c.totalDurationMs / c.count) : null,
    })),
    slowest: [...filtered]
      .filter((t) => t.durationMs !== null)
      .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
      .slice(0, 8)
      .map((t) => ({ traceId: t.traceId, name: t.name, status: t.status, inputPreview: t.inputPreview, startedAt: t.startedAt, durationMs: t.durationMs, totalTokens: t.totalTokens })),
    errors: {
      total: topErrors.reduce((s, e) => s + e.count, 0),
      top: topErrors,
      failedSteps: topErrors.map((e) => ({ step: e.step, category: e.category, count: e.count, traceCount: e.traceCount })),
    },
    names: [...nameAgg.entries()].map(([name, list]) => {
      const ds = list.map((t) => t.durationMs).filter((v): v is number => v !== null);
      const tt = list.map((t) => t.totalTokens).filter((v): v is number => v !== null);
      return {
        name,
        requests: list.length,
        success: list.filter((t) => t.status === 'success').length,
        error: list.filter((t) => t.status === 'error').length,
        incomplete: list.filter((t) => t.status === 'incomplete').length,
        avgLatencyMs: avg(ds) !== null ? Math.round(avg(ds)!) : null,
        p95LatencyMs: percentile(ds, 95),
        totalTokens: tt.length ? tt.reduce((a, b) => a + b, 0) : null,
      };
    }),
    rag: {
      chatCount: filtered.filter((t) => t.kind === 'chat').length,
      retrievalCount: filtered.filter((t) => t.kind === 'retrieval').length,
      totalRetrievals,
      zeroHitCount,
      zeroHitRate: totalRetrievals ? zeroHitCount / totalRetrievals : null,
      underTopKCount,
      underTopKRate: totalRetrievals ? underTopKCount / totalRetrievals : null,
      configuredTopK,
      configuredThreshold,
      avgTop1Score: avg(top1Scores),
      avgHitScore: avg(allScores),
      avgHitsPerQuery: avg(hitCounts),
      dirtyHitCount: Math.min(2, proj.documents.summary.dirtyChunks),
      scoreHistogram,
      latencyBreakdown: {
        retrievalMs: avgRet !== null ? Math.round(avgRet) : null,
        llmMs: avgLlm !== null ? Math.round(avgLlm) : null,
        otherMs: avgOther !== null ? Math.round(avgOther) : null,
      },
      topDocuments: [...docHits.values()]
        .map((d) => ({ documentId: d.documentId, documentName: d.documentName, hits: d.hits, avgScore: avg(d.scores), uniqueChunks: d.chunks.size }))
        .sort((a, b) => b.hits - a.hits)
        .slice(0, 8),
      lowScoreQueries: lowScoreQueries.sort((a, b) => (a.top1Score ?? -1) - (b.top1Score ?? -1)).slice(0, 8),
    },
  };
}

function strParam(q: Query | undefined, key: string): string | undefined {
  const v = q?.[key];
  return typeof v === 'string' && v ? v : undefined;
}

/** Eval 预览：只计算、不留存、不联网。仅 Agent 根运行可用。 */
function evalPreview(proj: ProjectRecord, traceId: string, body: unknown): EvalPreview {
  const find = (id: string) => state.traces.find((tr) => tr.projectId === proj.id && tr.traceId === id);
  const stored = find(traceId);
  if (!stored) throw new ApiRequestError(`Trace not found: ${traceId}`, 404, 40401);
  if (stored.source !== 'elpis-agent' || stored.parentTraceId) {
    throw new ApiRequestError(t('eval.ineligibleTitle'), 400, 40001);
  }
  try {
    const input = validateEvalInput(body, traceId);
    return buildEvalPreview(
      proj.id,
      hydrateTrace(stored, proj.defaultModel),
      input,
      (id) => {
        const child = find(id);
        return child && child.source === 'elpis-agent' ? hydrateTrace(child, proj.defaultModel) : undefined;
      },
      {
        outputOmitted: t('eval.warn.outputOmitted'),
        stepsOmitted: (reason) => t('eval.warn.stepsOmitted', { reason }),
        reasons: {
          unknownError: t('eval.warn.unknownError'),
          badName: t('eval.warn.badName'),
          missingChild: t('eval.warn.missingChild'),
          conflict: t('eval.warn.conflict'),
          noSteps: t('eval.warn.noSteps'),
          tooMany: t('eval.warn.tooMany'),
          tooDeep: t('eval.warn.tooDeep'),
        },
      },
    );
  } catch (e) {
    if (e instanceof EvalPreviewError) throw new ApiRequestError(e.message, 400, 40001);
    throw e;
  }
}

function numParam(q: Query | undefined, key: string): number | undefined {
  const v = q?.[key];
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export async function mockRequest<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  const m = method.toUpperCase();
  const segs = path.split('/').filter(Boolean).map(decodeURIComponent);

  // /projects
  if (segs[0] === 'projects') {
    if (segs.length === 1) {
      if (m === 'GET') return state.projects.map(hydrateProject) as T;
      if (m === 'POST') {
        const input = (body ?? {}) as { name?: string; kbId?: string | null; description?: string };
        const name = (input.name ?? '').trim();
        if (!name) throw new ApiRequestError('Project name is required', 400);
        const now = Date.now();
        const rec: ProjectRecord = {
          id: `app-demo-${Math.random().toString(36).slice(2, 8)}`,
          kbId: input.kbId?.trim() || null,
          name,
          description: input.description?.trim() ?? '',
          tags: ['Demo'],
          status: 'ready',
          config: null,
          defaultModel: null,
          lastSyncedAt: null,
          createdAt: now,
          updatedAt: now,
          documents: emptyDocAnalysis(),
          uploads: [],
        };
        state.projects.unshift(rec);
        const { documents: _d, uploads: _u, ...plain } = rec;
        return plain as T;
      }
    }

    const id = segs[1]!;
    if (segs.length === 2) {
      const proj = mustProject(id);
      if (m === 'GET') return hydrateProject(proj) as T;
      if (m === 'PATCH') {
        assertWritable(id);
        const patch = (body ?? {}) as { name?: string; kbId?: string | null; description?: string; defaultModel?: string | null };
        if (patch.name !== undefined) proj.name = patch.name;
        if (patch.kbId !== undefined) proj.kbId = patch.kbId;
        if (patch.description !== undefined) proj.description = patch.description;
        if (patch.defaultModel !== undefined) proj.defaultModel = patch.defaultModel;
        proj.updatedAt = Date.now();
        const { documents: _d, uploads: _u, ...plain } = proj;
        return plain as T;
      }
      if (m === 'DELETE') {
        assertWritable(id);
        state.projects = state.projects.filter((p) => p.id !== id);
        state.traces = state.traces.filter((t) => t.projectId !== id);
        return { deleted: true } as T;
      }
    }

    const sub = segs[2];
    const proj = mustProject(id);

    if (sub === 'purge' && m === 'POST') {
      assertWritable(id);
      const input = (body ?? {}) as { before?: number; all?: true };
      const beforeCount = state.traces.length;
      state.traces = state.traces.filter((t) => {
        if (t.projectId !== id) return true;
        if (input.all) return false;
        if (input.before !== undefined) return (t.startedAt ?? Infinity) >= input.before;
        return true;
      });
      relink(id);
      return { deleted: beforeCount - state.traces.length } as T;
    }

    if (sub === 'documents' && m === 'GET') return proj.documents as T;

    if (sub === 'analytics' && m === 'GET') {
      return computeAnalytics(proj, {
        from: numParam(query, 'from'),
        to: numParam(query, 'to'),
        source: strParam(query, 'source'),
        name: strParam(query, 'name'),
      }) as T;
    }

    if (sub === 'filters' && m === 'GET') {
      const list = state.traces.filter((t) => t.projectId === id);
      const times = list.map((t) => t.startedAt).filter((v): v is number => v !== null);
      const filters: TraceFilters = {
        // 只推荐根请求的名称：只存在于子链的名称不是统计筛选项。
        names: [...new Set(list.filter((t) => !t.parentTraceId).map((t) => t.name))].sort(),
        sources: [...new Set(list.map((t) => t.source))].sort(),
        models: [...new Set(list.flatMap((t) => t.models))].sort(),
        firstTraceAt: times.length ? Math.min(...times) : null,
        lastTraceAt: times.length ? Math.max(...times) : null,
      };
      return filters as T;
    }

    if (sub === 'uploads') {
      if (m === 'POST') throw new ApiRequestError(t('demo.uploadUnavailable'), 400);
      if (segs.length === 3 && m === 'GET') {
        return proj.uploads.map(({ files: _f, ...u }) => u) as T;
      }
      if (segs.length === 4 && m === 'GET') {
        const up = proj.uploads.find((u) => u.id === segs[3]);
        if (!up) throw new ApiRequestError('Upload not found', 404);
        return up as T;
      }
    }

    if (sub === 'traces') {
      if (segs.length === 3 && m === 'GET') {
        const includeChildren = query?.includeChildren === true || query?.includeChildren === 'true';
        const hasError = query?.hasError === true || query?.hasError === 'true';
        const hasExecutionError = query?.hasExecutionError === true || query?.hasExecutionError === 'true';
        const hasOutput = query?.hasOutput === true || query?.hasOutput === 'true';
        const qStr = typeof query?.q === 'string' ? query.q.trim().toLowerCase() : '';
        const status = typeof query?.status === 'string' ? query.status : '';
        const source = typeof query?.source === 'string' ? query.source : '';
        const name = typeof query?.name === 'string' ? query.name : '';
        const model = typeof query?.model === 'string' ? query.model : '';
        const from = numParam(query, 'from');
        const to = numParam(query, 'to');
        const sort = (typeof query?.sort === 'string' ? query.sort : 'startedAt') as 'startedAt' | 'durationMs' | 'totalTokens';
        const order = query?.order === 'asc' ? 1 : -1;
        const page = Math.max(1, numParam(query, 'page') ?? 1);
        const pageSize = Math.max(1, numParam(query, 'pageSize') ?? 25);

        let list = state.traces.filter((t) => t.projectId === id);
        if (!includeChildren) list = list.filter((t) => !t.parentTraceId);
        if (hasError) list = list.filter((t) => t.errorCount > 0 || t.status === 'error');
        // 与「有最终输出」卡片同口径：Agent 运行且记录了 output（含空串、含 blocked）
        if (hasOutput) list = list.filter((t) => t.source === 'elpis-agent' && t.output !== null && t.output !== undefined);
        // 精确口径：只看实际执行抛错的步骤数，与「含执行错误的请求」卡片一致
        if (hasExecutionError) list = list.filter((t) => (hydrateTrace(t, proj.defaultModel).executionErrors ?? 0) > 0);
        if (status) list = list.filter((t) => t.status === status);
        if (source) list = list.filter((t) => t.source === source);
        if (name) list = list.filter((t) => t.name === name);
        if (model) list = list.filter((t) => t.models.includes(model));
        if (from !== undefined) list = list.filter((t) => (t.startedAt ?? 0) >= from);
        if (to !== undefined) list = list.filter((t) => (t.startedAt ?? 0) <= to);
        if (qStr) {
          list = list.filter(
            (t) =>
              t.traceId.toLowerCase().includes(qStr) ||
              t.name.toLowerCase().includes(qStr) ||
              t.inputPreview.toLowerCase().includes(qStr),
          );
        }

        list.sort((a, b) => ((a[sort] ?? -1) - (b[sort] ?? -1)) * order);
        const total = list.length;
        const items = list.slice((page - 1) * pageSize, page * pageSize).map((t) => toSummary(hydrateTrace(t, proj.defaultModel)));
        const res: TraceList = { items, total, page, pageSize, currency: state.currency };
        return res as T;
      }
      if (segs.length === 4) {
        const traceId = segs[3]!;
        if (m === 'GET') {
          const found = state.traces.find((t) => t.projectId === id && t.traceId === traceId);
          if (!found) throw new ApiRequestError(`Trace not found: ${traceId}`, 404, 40401);
          return hydrateTrace(found, proj.defaultModel) as T;
        }
        if (m === 'DELETE') {
          assertWritable(id);
          state.traces = state.traces.filter((t) => !(t.projectId === id && t.traceId === traceId));
          relink(id);
          return { deleted: true } as T;
        }
      }
      if (segs.length === 5 && segs[4] === 'eval-preview' && m === 'POST') {
        return evalPreview(proj, segs[3]!, body) as T;
      }
    }
  }

  // /uploads/auto
  if (segs[0] === 'uploads' && segs[1] === 'auto' && m === 'POST') {
    throw new ApiRequestError(t('demo.uploadUnavailable'), 400);
  }

  // /sync
  if (segs[0] === 'sync') {
    if (segs[1] === 'status' && m === 'GET') {
      const report: SyncReport = {
        dataDir: '/demo/elpis-rag/data',
        syncedAt: state.lastSyncAt,
        durationMs: 142,
        kbsSynced: state.projects.length,
        documentsSynced: state.projects.reduce((s, p) => s + p.documents.summary.totalDocuments, 0),
        chunksSynced: state.projects.reduce((s, p) => s + p.documents.summary.totalChunks, 0),
        tracesCreated: state.traces.length,
        tracesUpdated: 0,
        tracesUnchanged: 0,
        tracesSkipped: 0,
        errors: [],
      };
      const status: SyncStatus = {
        dataDir: '/demo/elpis-rag/data',
        suggestedDataDir: null,
        allowedLocalRoots: [],
        lastSyncAt: state.lastSyncAt,
        lastReport: report,
      };
      return status as T;
    }
    if (segs.length === 1 && m === 'POST') {
      throw new ApiRequestError(t('demo.syncUnavailable'), 400);
    }
  }

  // /compare
  if (segs[0] === 'compare' && m === 'GET') {
    const idsRaw = typeof query?.ids === 'string' ? query.ids : '';
    const ids = idsRaw.split(',').map((s) => s.trim()).filter(Boolean);
    const from = numParam(query, 'from');
    const to = numParam(query, 'to');
    const items: CompareItem[] = ids
      .map((id) => state.projects.find((p) => p.id === id))
      .filter((p): p is ProjectRecord => !!p)
      .map((p) => {
        const an = computeAnalytics(p, { from, to });
        return {
          id: p.id,
          kbId: p.kbId,
          name: p.name,
          description: p.description,
          status: p.status,
          config: p.config,
          lastSyncedAt: p.lastSyncedAt,
          documents: {
            documentCount: p.documents.summary.totalDocuments,
            failedDocumentCount: p.documents.summary.failedDocuments,
            chunkCount: p.documents.summary.totalChunks,
            dirtyChunks: p.documents.summary.dirtyChunks,
            coverageRate: p.documents.summary.coverageRate,
          },
          metrics: {
            totalRequests: an.summary.totalRequests,
            chatCount: an.rag.chatCount,
            retrievalCount: an.rag.retrievalCount,
            successRate: an.summary.successRate,
            errorRate: an.summary.errorRate,
            avgLatencyMs: an.summary.avgLatencyMs,
            p95LatencyMs: an.summary.p95LatencyMs,
            avgRetrievalMs: an.rag.latencyBreakdown.retrievalMs,
            avgLlmMs: an.rag.latencyBreakdown.llmMs,
            totalTokens: an.summary.totalTokens,
            avgTop1Score: an.rag.avgTop1Score,
            avgHitScore: an.rag.avgHitScore,
            zeroHitRate: an.rag.zeroHitRate,
            zeroHitCount: an.rag.zeroHitCount,
            dirtyHitCount: an.rag.dirtyHitCount,
          },
        };
      });
    return items as T;
  }

  // /settings/pricing
  if (segs[0] === 'settings' && segs[1] === 'pricing') {
    if (segs.length === 2 && m === 'GET') {
      return { currency: state.currency, prices: [...state.prices] } as T;
    }
    if (segs[2] === 'currency' && m === 'PUT') {
      const currency = ((body ?? {}) as { currency: Currency }).currency;
      state.currency = currency;
      return { currency } as T;
    }
    if (segs[2] === 'models' && segs[3]) {
      const model = segs[3];
      if (m === 'PUT') {
        const input = (body ?? {}) as { inputPerMillion: number; outputPerMillion: number };
        const next: ModelPrice = { model, inputPerMillion: input.inputPerMillion, outputPerMillion: input.outputPerMillion, updatedAt: Date.now() };
        state.prices = [...state.prices.filter((p) => p.model !== model), next];
        return next as T;
      }
      if (m === 'DELETE') {
        state.prices = state.prices.filter((p) => p.model !== model);
        return { deleted: true } as T;
      }
    }
  }

  throw new ApiRequestError(`Mock route not found: ${m} ${path}`, 404);
}
