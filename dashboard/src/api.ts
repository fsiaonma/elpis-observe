import { t } from './lib/i18n';

/** Server API 的类型与请求封装。正常构建下全部请求发往后端；VITE_MOCK=true 时走内置静态演示数据。 */
export const IS_MOCK = import.meta.env.VITE_MOCK === 'true';

export type TraceStatus = 'success' | 'error' | 'incomplete' | 'blocked';
export type SpanStatus = 'ok' | 'error' | 'running' | 'blocked';
export type CostStatus = 'complete' | 'partial' | 'unknown' | 'no_usage';
export type Currency = 'USD' | 'CNY';
export type TimingMode = 'auto' | 'interval' | 'legacy-point';
export type UsageStatus = 'complete' | 'partial' | 'unknown';
export interface AnalyticsQuery {
  from?: number;
  to?: number;
  source?: string;
  name?: string;
}

export interface EvalPreviewInput {
  suite: string;
  variant: { label: string };
  caseId: string;
  input: string;
  output?: string;
  assert: {
    stepsCalled?: string[];
    stepsSucceeded?: string[];
    outputNotEmpty?: true;
    outputContainsAny?: string[];
  };
}

export type EvalStep =
  | { type: 'plan' }
  | { type: 'tool' | 'skill'; name: string; error?: { code: string } }
  | { type: 'delegation'; steps: EvalStep[] };

export interface EvalPreview {
  batch: {
    schemaVersion: 1;
    synthetic?: true;
    suite: string;
    variant: { label: string };
    cases: Pick<EvalPreviewInput, 'caseId' | 'input' | 'assert'>[];
    observations: { caseId: string; output?: string; steps?: EvalStep[] }[];
  };
  origin: Pick<EvalPreviewInput, 'suite' | 'caseId' | 'variant'> & { projectId: string; runId: string };
  warnings: string[];
}

export interface Cost {
  amount: number | null;
  status: CostStatus;
  pricedTokens: number;
  unpricedTokens: number;
  assumedModel: boolean;
}

export interface KnowledgeBaseConfig {
  embeddingModelKey?: string;
  llmModelKey?: string;
  vectorStore?: {
    driver?: string;
    collection?: string;
    url?: string;
  };
  chunking?: {
    strategy?: string;
    size?: number;
    overlap?: number;
  };
  retrieval?: {
    topK?: number;
    scoreThreshold?: number;
  };
  prompts?: {
    system?: string;
    contextTemplate?: string;
  };
}

export interface ProjectStats {
  traceCount: number;
  rootTraceCount: number;
  chatCount: number;
  retrievalCount: number;
  spanCount: number;
  errorTraceCount: number;
  incompleteTraceCount: number;
  totalTokens: number | null;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  avgTop1Score: number | null;
  zeroHitCount: number;
  documentCount: number;
  failedDocumentCount: number;
  chunkCount: number;
  dirtyChunkCount: number;
  firstTraceAt: number | null;
  lastTraceAt: number | null;
  lastUploadAt: number | null;
  sources: { source: string; count: number }[];
}

export interface Project {
  id: string;
  hasAgent?: boolean;
  hasRag?: boolean;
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
  stats: ProjectStats;
}

export interface TraceSummary {
  traceId: string;
  hasOutput?: boolean;
  executionErrors?: number;
  blockedSteps?: number;
  retries?: number;
  coverage?: 'complete' | 'missing' | 'conflict';
  usageStatus?: UsageStatus;
  source: 'elpis-agent' | 'elpis-rag';
  name: string;
  kind: string | null;
  status: TraceStatus;
  inputPreview: string;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  models: string[];
  spanCount: number;
  errorCount: number;
  parentTraceId: string | null;
  parentTraceAvailable?: boolean;
  fileName: string | null;
  importedAt: number;
  cost: Cost;
}

export interface Span {
  spanId: string;
  parentSpanId: string | null;
  seq: number;
  depth: number;
  name: string;
  type: string;
  category: string;
  status: SpanStatus;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  elapsedMs: number | null;
  timing: 'recorded' | 'inferred' | 'unavailable';
  ambiguousTiming?: boolean;
  execution?: 'planned' | 'succeeded' | 'failed' | 'rejected' | 'unknown';
  retry?: boolean;
  mcp?: boolean;
  sandbox?: { executionId: string; operation: string; status: 'success' | 'error' | 'blocked' };
  input?: unknown;
  output?: unknown;
  metadata: Record<string, unknown>;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cost: Cost | null;
  errorCode: string | null;
  errorMessage: string | null;
  linkedTraceId: string | null;
  linkedTraceAvailable: boolean;
}

export interface TraceDetail extends TraceSummary {
  timingMode?: TimingMode;
  input?: unknown;
  output?: unknown;
  metadata: Record<string, unknown>;
  currency: Currency;
  defaultModel: string | null;
  spans: Span[];
}

export interface TraceList {
  items: TraceSummary[];
  total: number;
  page: number;
  pageSize: number;
  currency: Currency;
}

export interface TraceFilters {
  names: string[];
  sources: string[];
  models: string[];
  firstTraceAt: number | null;
  lastTraceAt: number | null;
}

export interface SeriesPoint {
  t: number;
  requests: number;
  success: number;
  error: number;
  incomplete: number;
  errorRate: number | null;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cost: number | null;
  costStatus: CostStatus;
  stepErrors: number;
}

export interface RagAnalytics {
  chatCount: number;
  retrievalCount: number;
  totalRetrievals: number;
  zeroHitCount: number;
  zeroHitRate: number | null;
  underTopKCount: number;
  underTopKRate: number | null;
  configuredTopK: number | null;
  configuredThreshold: number | null;
  avgTop1Score: number | null;
  avgHitScore: number | null;
  avgHitsPerQuery: number | null;
  dirtyHitCount: number;
  scoreHistogram: { label: string; top1: number; all: number }[];
  latencyBreakdown: {
    retrievalMs: number | null;
    llmMs: number | null;
    otherMs: number | null;
  };
  topDocuments: {
    documentId: string | null;
    documentName: string;
    hits: number;
    avgScore: number | null;
    uniqueChunks: number;
  }[];
  lowScoreQueries: {
    traceId: string;
    kind: string | null;
    query: string;
    hitCount: number;
    top1Score: number | null;
    startedAt: number | null;
    durationMs: number | null;
  }[];
}

export interface Analytics {
  range: { from: number | null; to: number | null; dataFrom: number | null; dataTo: number | null; bucketMs: number };
  currency: Currency;
  defaultModel: string | null;
  summary: {
    totalRequests: number;
    successCount: number;
    outputCount?: number;
    errorCount: number;
    incompleteCount: number;
    blockedCount: number;
    successRate: number | null;
    errorRate: number | null;
    incompleteRate: number | null;
    avgLatencyMs: number | null;
    p50LatencyMs: number | null;
    p95LatencyMs: number | null;
    p99LatencyMs: number | null;
    maxLatencyMs: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    tracesWithUsage: number;
    cost: Cost;
    avgCostPerRequest: { amount: number | null; pricedRequests: number };
    tracesWithStepErrors: number;
    stepErrorCount: number;
    latencySamples?: number;
    executionErrorRequests?: number;
    executionErrors?: number;
    executionErrorRate?: number | null;
    blockedSteps?: number;
    retries?: number;
    usageStatus?: UsageStatus;
  };
  series: SeriesPoint[];
  models: {
    model: string | null;
    pricedAs: string | null;
    calls: number;
    requests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cost: number | null;
  }[];
  spanCategories: {
    category: string;
    count: number;
    errorCount: number;
    inferredCount: number;
    totalDurationMs: number;
    avgDurationMs: number | null;
    maxDurationMs: number | null;
  }[];
  slowest: {
    traceId: string;
    name: string;
    status: TraceStatus;
    inputPreview: string;
    startedAt: number | null;
    durationMs: number | null;
    totalTokens: number | null;
  }[];
  errors: {
    total: number;
    top: {
      step: string;
      category: string;
      code: string | null;
      message: string | null;
      count: number;
      traceCount: number;
      lastSeenAt: number | null;
      sampleTraceId: string;
    }[];
    failedSteps: { step: string; category: string; count: number; traceCount: number }[];
  };
  names: {
    name: string;
    requests: number;
    success: number;
    error: number;
    incomplete: number;
    avgLatencyMs: number | null;
    p95LatencyMs: number | null;
    totalTokens: number | null;
  }[];
  rag: RagAnalytics;
}

export interface DocumentAnalysis {
  summary: {
    totalDocuments: number;
    completedDocuments: number;
    failedDocuments: number;
    totalSizeBytes: number;
    totalChunks: number;
    avgChunkLength: number | null;
    minChunkLength: number | null;
    maxChunkLength: number | null;
    p50ChunkLength: number | null;
    p95ChunkLength: number | null;
    dirtyChunks: number;
    hitChunks: number;
    coverageRate: number | null;
  };
  lengthHistogram: { label: string; count: number }[];
  statuses: { status: string; count: number }[];
  documents: {
    docId: string;
    name: string;
    extension: string;
    size: number;
    status: string;
    chunkCount: number;
    indexVersion: number;
    error: string | null;
    hitCount: number;
    hitChunkCount: number;
    coverageRate: number | null;
    dirtyChunkCount: number;
    avgChunkLength: number | null;
    uploadedAt: number | null;
    updatedAt: number | null;
  }[];
  dirtySamples: {
    docId: string;
    docName: string;
    chunkId: string;
    chunkIndex: number;
    page: number | null;
    section: string | null;
    charLength: number;
    preview: string;
  }[];
}

export interface CompareItem {
  id: string;
  kbId: string | null;
  name: string;
  description: string;
  status: string;
  config: KnowledgeBaseConfig | null;
  lastSyncedAt: number | null;
  documents: {
    documentCount: number;
    failedDocumentCount: number;
    chunkCount: number;
    dirtyChunks: number;
    coverageRate: number | null;
  };
  metrics: {
    totalRequests: number;
    chatCount: number;
    retrievalCount: number;
    successRate: number | null;
    errorRate: number | null;
    avgLatencyMs: number | null;
    p95LatencyMs: number | null;
    avgRetrievalMs: number | null;
    avgLlmMs: number | null;
    totalTokens: number | null;
    avgTop1Score: number | null;
    avgHitScore: number | null;
    zeroHitRate: number | null;
    zeroHitCount: number;
    dirtyHitCount: number;
  };
}

export interface SyncReport {
  dataDir: string;
  syncedAt: number;
  durationMs: number;
  kbsSynced: number;
  documentsSynced: number;
  chunksSynced: number;
  tracesCreated: number;
  tracesUpdated: number;
  tracesUnchanged: number;
  tracesSkipped: number;
  errors: string[];
}

export interface SyncStatus {
  dataDir: string | null;
  suggestedDataDir: string | null;
  allowedLocalRoots: string[];
  lastSyncAt: number | null;
  lastReport: SyncReport | null;
}

export interface FileReport {
  fileName: string;
  status: 'ok' | 'partial' | 'failed';
  error?: string;
  traces: { traceId: string; source: string; name: string; result: 'created' | 'updated' | 'unchanged'; kbId?: string | null; projectId?: string }[];
  recordErrors?: string[];
}

export interface UploadSummary {
  id: string;
  projectId: string;
  createdAt: number;
  fileCount: number;
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
}

export interface UploadReport extends UploadSummary {
  files: FileReport[];
}

export interface AutoUploadReport extends UploadReport {
  routedKbs: { id: string; kbId: string; name: string; count: number }[];
}

export interface ModelPrice {
  model: string;
  inputPerMillion: number;
  outputPerMillion: number;
  updatedAt: number;
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
  }
}

type Query = Record<string, string | number | boolean | undefined | null>;

function withQuery(path: string, query?: Query): string {
  if (!query) {
    return path;
  }
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

let demoApiPromise: Promise<typeof import('./mock/demoApi')> | null = null;
function loadDemoApi() {
  return (demoApiPromise ??= import('./mock/demoApi'));
}

export async function resetDemoData(): Promise<void> {
  if (!IS_MOCK) return;
  const mod = await loadDemoApi();
  mod.resetDemoState();
}

/** Keep the demo import behind the same build-time gate as all mock requests. */
export async function simulateSampleImport(projectId: string, mode: TimingMode) {
  if (!IS_MOCK) throw new Error('Sample import is only available in the demo');
  return (await loadDemoApi()).simulateSampleImport(projectId, mode);
}

async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  if (IS_MOCK) {
    const mod = await loadDemoApi();
    return mod.mockRequest<T>(method, path, body, query);
  }
  let res: Response;
  try {
    res = await fetch(withQuery(`/api${path}`, query), {
      method,
      headers: body instanceof FormData || body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiRequestError(t('api.networkError'), 0);
  }
  let payload: { success?: boolean; data?: T; message?: string; code?: number } | null = null;
  try {
    payload = await res.json();
  } catch {
    // 非 JSON 响应（例如网关错误页）
  }
  if (!res.ok || !payload?.success) {
    throw new ApiRequestError(payload?.message ?? t('api.requestFailed', { status: res.status }), res.status, payload?.code);
  }
  return payload.data as T;
}

const enc = encodeURIComponent;

export const api = {
  projects: {
    list: () => request<Project[]>('GET', '/projects'),
    get: (id: string) => request<Project>('GET', `/projects/${enc(id)}`),
    create: (input: { name: string; kbId?: string | null; description?: string }) =>
      request<Omit<Project, 'stats'>>('POST', '/projects', input),
    update: (id: string, patch: { name?: string; kbId?: string | null; description?: string; defaultModel?: string | null }) =>
      request<Omit<Project, 'stats'>>('PATCH', `/projects/${enc(id)}`, patch),
    remove: (id: string) => request<{ deleted: boolean }>('DELETE', `/projects/${enc(id)}`),
    purge: (id: string, input: { before: number } | { all: true }) =>
      request<{ deleted: number }>('POST', `/projects/${enc(id)}/purge`, input),
  },
  uploads: {
    send: (projectId: string, files: File[], timingMode?: TimingMode) => {
      const form = new FormData();
      if (timingMode) form.append('timingMode', timingMode);
      for (const f of files) {
        form.append('files', f, f.name);
      }
      return request<UploadReport>('POST', `/projects/${enc(projectId)}/uploads`, form);
    },
    sendAuto: (files: File[]) => {
      const form = new FormData();
      for (const f of files) {
        form.append('files', f, f.name);
      }
      return request<AutoUploadReport>('POST', '/uploads/auto', form);
    },
    list: (projectId: string) => request<UploadSummary[]>('GET', `/projects/${enc(projectId)}/uploads`),
    get: (projectId: string, uploadId: string) =>
      request<UploadReport>('GET', `/projects/${enc(projectId)}/uploads/${enc(uploadId)}`),
  },
  sync: {
    status: () => request<SyncStatus>('GET', '/sync/status'),
    run: (dataDir?: string) => request<SyncReport>('POST', '/sync', dataDir ? { dataDir } : {}),
  },
  documents: (projectId: string) => request<DocumentAnalysis>('GET', `/projects/${enc(projectId)}/documents`),
  compare: (ids: string[], query: { from?: number; to?: number } = {}) =>
    request<CompareItem[]>('GET', '/compare', undefined, {
      ids: ids.join(','),
      ...query,
      tzOffsetMinutes: -new Date().getTimezoneOffset(),
    }),
  traces: {
    list: (projectId: string, query: Query) =>
      request<TraceList>('GET', `/projects/${enc(projectId)}/traces`, undefined, query),
    get: (projectId: string, traceId: string) =>
      request<TraceDetail>('GET', `/projects/${enc(projectId)}/traces/${enc(traceId)}`),
    evalPreview: (projectId: string, traceId: string, body: EvalPreviewInput) =>
      request<EvalPreview>('POST', `/projects/${enc(projectId)}/traces/${enc(traceId)}/eval-preview`, body),
    remove: (projectId: string, traceId: string) =>
      request<{ deleted: boolean }>('DELETE', `/projects/${enc(projectId)}/traces/${enc(traceId)}`),
    rawUrl: (projectId: string, traceId: string) =>
      `/api/projects/${enc(projectId)}/traces/${enc(traceId)}/raw`,
    filters: (projectId: string) => request<TraceFilters>('GET', `/projects/${enc(projectId)}/filters`),
  },
  analytics: (projectId: string, query: AnalyticsQuery) =>
    request<Analytics>('GET', `/projects/${enc(projectId)}/analytics`, undefined, {
      ...query,
      tzOffsetMinutes: -new Date().getTimezoneOffset(),
    }),
  pricing: {
    get: () => request<{ currency: Currency; prices: ModelPrice[] }>('GET', '/settings/pricing'),
    setCurrency: (currency: Currency) => request<{ currency: Currency }>('PUT', '/settings/pricing/currency', { currency }),
    setPrice: (model: string, inputPerMillion: number, outputPerMillion: number) =>
      request<ModelPrice>('PUT', `/settings/pricing/models/${enc(model)}`, { inputPerMillion, outputPerMillion }),
    removePrice: (model: string) => request<{ deleted: boolean }>('DELETE', `/settings/pricing/models/${enc(model)}`),
  },
};
