/**
 * 把 Elpis 采集的数据文件归一化成统一的 Trace / Span 模型。
 *
 * 支持两种采集格式（字段以 Elpis 源码为准，这里只读取、不改写原始数据）：
 *  - elpis-agent：@fsiaonma/elpis 的 TraceService 写出的 `<runId>.json`
 *      { runId, agentName?, input?, output?, steps: Step[], createdAt? }
 *  - elpis-rag：elpis-rag 的 RagTraceBuilder 写出的 `<traceId>.json`
 *      { traceId, knowledgeBaseId, kind, requestId, steps: RagTraceStep[], createdAt }
 */

import {
  MAX_DELEGATION_DEPTH,
  MAX_STEPS_PER_RECORD,
  type TimingMode,
} from './limits.js';

export type { TimingMode };
export type TraceSource = 'elpis-agent' | 'elpis-rag';
export type TraceStatus = 'success' | 'error' | 'incomplete' | 'blocked';
export type SpanStatus = 'ok' | 'error' | 'running' | 'blocked';
export type SpanTiming = 'recorded' | 'inferred' | 'unavailable';

export type SpanCategory =
  | 'llm'
  | 'skill'
  | 'tool'
  | 'observe'
  | 'final'
  | 'delegation'
  | 'guardrail'
  | 'retrieval'
  | 'rerank'
  | 'embedding'
  | 'prompt'
  | 'context'
  | 'response'
  | 'other';

export interface NormalizedSpan {
  spanId: string;
  parentSpanId: string | null;
  seq: number;
  depth: number;
  name: string;
  /** 采集数据里的原始类型（agent 的 step.type；rag 没有类型，用步骤名）。 */
  type: string;
  category: SpanCategory;
  status: SpanStatus;
  startedAt: number | null;
  endedAt: number | null;
  /** 采集数据里记录的耗时（endedAt - startedAt 或 durationMs）。 */
  durationMs: number | null;
  /**
   * 用于时间线和耗时统计的耗时。
   *  - timing = 'recorded'：与 durationMs 相同；
   *  - timing = 'inferred'：Elpis Agent 的步骤在完成时才打点（startedAt 与 endedAt 相同），
   *    这里按「距上一步结束的间隔」推算。并行执行的步骤只有第一个能拿到间隔，属于近似值。
   */
  elapsedMs: number | null;
  timing: SpanTiming;
  ambiguousTiming?: boolean;
  input?: unknown;
  output?: unknown;
  metadata: Record<string, unknown>;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** delegation 步骤指向的子运行 runId。 */
  linkedTraceId: string | null;
}

export interface NormalizedTrace {
  traceId: string;
  source: TraceSource;
  name: string;
  kind: string | null;
  status: TraceStatus;
  inputPreview: string;
  input?: unknown;
  output?: unknown;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  models: string[];
  spanCount: number;
  errorCount: number;
  metadata: Record<string, unknown>;
  spans: NormalizedSpan[];
}

export class TraceFormatError extends Error {}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 毫秒时间戳或 ISO 字符串 → 毫秒；无法解析时为 null。 */
export function toMillis(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v;
  }
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

const toCount = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

interface Usage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

/** 兼容 Elpis 的 LlmUsage（inputTokens…）和 OpenAI 风格（promptTokens / prompt_tokens…）。 */
export function extractUsage(...candidates: unknown[]): Usage | null {
  for (const c of candidates) {
    if (!isObj(c)) {
      continue;
    }
    const input = toCount(c.inputTokens ?? c.promptTokens ?? c.prompt_tokens ?? c.input_tokens);
    const output = toCount(
      c.outputTokens ?? c.completionTokens ?? c.completion_tokens ?? c.output_tokens,
    );
    let total = toCount(c.totalTokens ?? c.total_tokens);
    if (input === null && output === null && total === null) {
      continue;
    }
    if (total === null) {
      total = (input ?? 0) + (output ?? 0);
    }
    return { inputTokens: input, outputTokens: output, totalTokens: total };
  }
  return null;
}

function extractModel(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    if (isObj(c)) {
      const m = c.model ?? c.modelKey ?? c.modelName;
      if (typeof m === 'string' && m) {
        return m;
      }
    }
  }
  return null;
}

/** 根据步骤名推断类别，用于没有显式类型的采集格式（如 RAG 步骤）。 */
export function categoryFromName(name: string): SpanCategory {
  const n = name.toLowerCase();
  if (/rerank|重排/.test(n)) return 'rerank';
  if (/embed|向量化/.test(n)) return 'embedding';
  if (/retriev|search|recall|检索|召回/.test(n)) return 'retrieval';
  if (/prompt|提示词/.test(n)) return 'prompt';
  if (/context|上下文/.test(n)) return 'context';
  if (/llm|generat|completion|chat|生成/.test(n)) return 'llm';
  if (/response|answer|回答/.test(n)) return 'response';
  if (/tool|工具/.test(n)) return 'tool';
  return 'other';
}

const AGENT_CATEGORY: Record<string, SpanCategory> = {
  plan: 'llm',
  skill: 'skill',
  tool: 'tool',
  observe: 'observe',
  final: 'final',
  delegation: 'delegation',
  guardrail: 'guardrail',
};

function preview(v: unknown, max = 300): string {
  if (v === undefined || v === null) {
    return '';
  }
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function omit(o: Obj, keys: string[]): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(o)) {
    if (!keys.includes(k) && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

function errorOf(e: unknown): { code: string | null; message: string } | null {
  if (e === undefined || e === null || e === false) {
    return null;
  }
  if (typeof e === 'string') {
    return { code: null, message: e };
  }
  if (isObj(e)) {
    return {
      code: typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code) : null,
      message: typeof e.message === 'string' ? e.message : JSON.stringify(e),
    };
  }
  return { code: null, message: String(e) };
}

// ---------------------------------------------------------------------------
// elpis-agent
// ---------------------------------------------------------------------------

const AGENT_STEP_KEYS = [
  'type', 'name', 'agent', 'args', 'result', 'action', 'observation', 'output', 'input', 'reason',
  'error', 'usage', 'startedAt', 'endedAt', 'steps', 'childRunId', 'status', 'model',
];

export interface NormalizeOptions {
  timingMode?: TimingMode;
}

interface StepBudget {
  steps: number;
}

function resolveAgentTiming(
  type: string,
  startedAt: number | null,
  endedAt: number | null,
  previousEnd: number | null,
  timingMode: TimingMode,
): { durationMs: number | null; elapsedMs: number | null; timing: SpanTiming; ambiguousTiming?: boolean } {
  if (startedAt !== null && endedAt !== null && endedAt < startedAt) {
    return { durationMs: null, elapsedMs: null, timing: 'unavailable' };
  }
  const durationMs =
    startedAt !== null && endedAt !== null ? endedAt - startedAt : null;
  if (durationMs !== null && durationMs > 0) {
    return { durationMs, elapsedMs: durationMs, timing: 'recorded' };
  }
  const equalPoint = startedAt !== null && endedAt !== null && startedAt === endedAt;
  if (equalPoint && timingMode === 'interval') {
    return { durationMs: 0, elapsedMs: 0, timing: 'recorded' };
  }
  if (equalPoint) {
    const ambiguous = timingMode === 'auto' ? { ambiguousTiming: true as const } : {};
    if (previousEnd !== null) {
      return {
        durationMs: 0,
        elapsedMs: Math.max(0, startedAt - previousEnd),
        timing: 'inferred',
        ...ambiguous,
      };
    }
    return { durationMs: 0, elapsedMs: null, timing: 'unavailable', ...ambiguous };
  }
  // 单侧缺失或两端皆缺：不可用，不伪装精确 0。
  return { durationMs: null, elapsedMs: null, timing: 'unavailable' };
}

function normalizeAgentSteps(
  steps: unknown[],
  parentSpanId: string | null,
  depth: number,
  out: NormalizedSpan[],
  /** 这一层第一个步骤之前的时间点（运行创建时间或父 delegation 的开始时间）。 */
  origin: number | null,
  timingMode: TimingMode,
  budget: StepBudget,
): void {
  if (depth + 1 > MAX_DELEGATION_DEPTH) {
    throw new TraceFormatError(`委派嵌套超过 ${MAX_DELEGATION_DEPTH} 层`);
  }
  let previousEnd = origin;
  steps.forEach((raw, index) => {
    if (!isObj(raw)) {
      return;
    }
    budget.steps += 1;
    if (budget.steps > MAX_STEPS_PER_RECORD) {
      throw new TraceFormatError(`单条记录步骤数超过 ${MAX_STEPS_PER_RECORD}`);
    }
    const type = typeof raw.type === 'string' ? raw.type : 'unknown';
    const spanId = parentSpanId ? `${parentSpanId}.${index + 1}` : `s${index + 1}`;
    const category = AGENT_CATEGORY[type] ?? 'other';
    const startedAt = toMillis(raw.startedAt);
    const endedAt = toMillis(raw.endedAt);
    const err = errorOf(raw.error);
    const usage = extractUsage(raw.usage, isObj(raw.result) ? raw.result.usage : undefined);

    let name = type;
    let input: unknown;
    let output: unknown;
    let status: SpanStatus = 'ok';
    if (err) {
      const code = err.code;
      if (code && (code === 'GUARDRAIL_BLOCKED' || code.endsWith('_NOT_FOUND') || code === 'NOT_FOUND'
        || code === 'INVALID_ACTION' || code === 'UNKNOWN_ACTION')) {
        status = 'blocked';
      } else {
        status = 'error';
      }
    }

    switch (type) {
      case 'plan':
        output = raw.action;
        break;
      case 'skill':
      case 'tool':
        name = typeof raw.name === 'string' && raw.name ? raw.name : type;
        input = raw.args;
        output = raw.result;
        break;
      case 'observe':
        output = raw.observation;
        break;
      case 'final':
        output = raw.output;
        break;
      case 'guardrail':
        output = raw.reason;
        status = 'blocked';
        break;
      case 'delegation': {
        name = typeof raw.agent === 'string' && raw.agent ? raw.agent : 'delegation';
        const s = typeof raw.status === 'string' ? raw.status : undefined;
        if (err || (s && /error|fail/i.test(s))) {
          status = 'error';
        } else if (s === 'running' || (s === undefined && endedAt === null)) {
          status = 'running';
        }
        output = raw.output ?? raw.result;
        break;
      }
      default:
        name = typeof raw.name === 'string' && raw.name ? raw.name : type;
        input = raw.input ?? raw.args;
        output = raw.output ?? raw.result;
    }

    const metadata = omit(raw, AGENT_STEP_KEYS);
    if (type === 'delegation' && typeof raw.status === 'string') {
      metadata.status = raw.status;
    }

    const timed = resolveAgentTiming(type, startedAt, endedAt, previousEnd, timingMode);
    const end = endedAt ?? startedAt;
    if (end !== null && timed.timing !== 'unavailable') {
      previousEnd = previousEnd === null ? end : Math.max(previousEnd, end);
    }

    out.push({
      spanId,
      parentSpanId,
      seq: out.length,
      depth,
      name,
      type,
      category,
      status,
      startedAt,
      endedAt,
      durationMs: timed.durationMs,
      elapsedMs: timed.elapsedMs,
      timing: timed.timing,
      ...(timed.ambiguousTiming ? { ambiguousTiming: true } : {}),
      input,
      output,
      metadata,
      model: extractModel(raw),
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      totalTokens: usage?.totalTokens ?? null,
      errorCode: err?.code ?? null,
      errorMessage: err?.message ?? (status === 'error' && type === 'delegation' ? 'delegation failed' : null),
      linkedTraceId: type === 'delegation' && typeof raw.childRunId === 'string' ? raw.childRunId : null,
    });

    if (type === 'delegation' && Array.isArray(raw.steps)) {
      normalizeAgentSteps(raw.steps, spanId, depth + 1, out, startedAt, timingMode, budget);
    }
  });
}

function normalizeAgentTrace(raw: Obj, timingMode: TimingMode): NormalizedTrace {
  const spans: NormalizedSpan[] = [];
  const createdAt = toMillis(raw.createdAt);
  normalizeAgentSteps(raw.steps as unknown[], null, 0, spans, createdAt, timingMode, { steps: 0 });

  const starts: number[] = [];
  const ends: number[] = [];
  if (createdAt !== null) starts.push(createdAt);
  for (const s of spans) {
    if (s.startedAt !== null && s.endedAt !== null && s.endedAt < s.startedAt) continue;
    if (s.startedAt !== null) starts.push(s.startedAt);
    if (s.endedAt !== null) ends.push(s.endedAt);
    else if (s.startedAt !== null) ends.push(s.startedAt);
  }
  const startedAt = starts.length ? Math.min(...starts) : null;
  const endedAt = ends.length ? Math.max(...ends) : null;

  // Elpis 只在运行正常结束（finalize）时写入 output；出错中止或仍在运行的记录没有 output。
  const hasOutput = raw.output !== undefined && raw.output !== null;
  let status: TraceStatus = hasOutput ? 'success' : 'incomplete';
  if (spans.some((s) => s.depth === 0 && s.type === 'guardrail')) {
    status = 'blocked';
  }

  return finishTrace({
    traceId: String(raw.runId),
    source: 'elpis-agent',
    name: typeof raw.agentName === 'string' && raw.agentName ? raw.agentName : 'agent-run',
    kind: 'agent',
    status,
    input: raw.input,
    output: raw.output,
    startedAt,
    endedAt,
    metadata: omit(raw, ['runId', 'agentName', 'input', 'output', 'steps']),
    spans,
  });
}

// ---------------------------------------------------------------------------
// elpis-rag
// ---------------------------------------------------------------------------

const RAG_STEP_KEYS = [
  'stepId', 'name', 'startTime', 'endTime', 'durationMs', 'input', 'output', 'status', 'error',
];

function normalizeRagTrace(raw: Obj): NormalizedTrace {
  const spans: NormalizedSpan[] = [];
  (raw.steps as unknown[]).forEach((step, index) => {
    if (!isObj(step)) {
      return;
    }
    const name = typeof step.name === 'string' && step.name ? step.name : `step-${index + 1}`;
    const startedAt = toMillis(step.startTime);
    const endedAt = toMillis(step.endTime);
    const reported = toCount(step.durationMs);
    const err = errorOf(step.error);
    const failed = step.status === 'error' || err !== null;
    const usage = extractUsage(
      step.usage,
      isObj(step.output) ? step.output.usage : undefined,
    );
    const durationMs =
      reported ?? (startedAt !== null && endedAt !== null ? Math.max(0, endedAt - startedAt) : null);
    spans.push({
      spanId: typeof step.stepId === 'string' && step.stepId ? step.stepId : `step-${index + 1}`,
      parentSpanId: null,
      seq: index,
      depth: 0,
      name,
      type: name,
      category: categoryFromName(name),
      status: failed ? 'error' : 'ok',
      startedAt,
      endedAt,
      durationMs,
      elapsedMs: durationMs,
      timing: 'recorded',
      input: step.input,
      output: step.output,
      metadata: omit(step, RAG_STEP_KEYS),
      model: extractModel(step, step.input, step.output),
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      totalTokens: usage?.totalTokens ?? null,
      errorCode: err?.code ?? null,
      errorMessage: failed ? (err?.message ?? 'step failed') : null,
      linkedTraceId: null,
    });
  });

  const starts = spans.map((s) => s.startedAt).filter((v): v is number => v !== null);
  const ends = spans.map((s) => s.endedAt).filter((v): v is number => v !== null);
  const createdAt = toMillis(raw.createdAt);
  const startedAt = starts.length ? Math.min(...starts) : createdAt;
  const endedAt = ends.length ? Math.max(...ends) : createdAt;

  const first = spans[0];
  const firstInput = isObj(first?.input) ? first.input : undefined;
  const question = firstInput?.question ?? firstInput?.query ?? first?.input;

  const llm = [...spans].reverse().find((s) => s.category === 'llm' && s.status === 'ok');
  const answer = isObj(llm?.output) ? (llm.output.content ?? llm.output) : llm?.output;

  const kind = typeof raw.kind === 'string' ? raw.kind : null;
  return finishTrace({
    traceId: String(raw.traceId),
    source: 'elpis-rag',
    name: kind ? `rag-${kind}` : 'rag',
    kind,
    status: spans.some((s) => s.status === 'error') ? 'error' : 'success',
    input: question,
    output: answer,
    startedAt,
    endedAt,
    metadata: omit(raw, ['traceId', 'steps']),
    spans,
  });
}

// ---------------------------------------------------------------------------

function finishTrace(
  t: Omit<
    NormalizedTrace,
    | 'inputPreview' | 'durationMs' | 'inputTokens' | 'outputTokens' | 'totalTokens'
    | 'models' | 'spanCount' | 'errorCount'
  >,
): NormalizedTrace {
  const withUsage = t.spans.filter((s) => s.type !== 'delegation' && s.totalTokens !== null);
  const sum = (pick: (s: NormalizedSpan) => number | null) =>
    withUsage.length ? withUsage.reduce((acc, s) => acc + (pick(s) ?? 0), 0) : null;
  const models = [...new Set(t.spans.map((s) => s.model).filter((m): m is string => !!m))];
  return {
    ...t,
    inputPreview: preview(t.input),
    durationMs:
      t.startedAt !== null && t.endedAt !== null && t.endedAt >= t.startedAt
        ? t.endedAt - t.startedAt
        : null,
    inputTokens: sum((s) => s.inputTokens),
    outputTokens: sum((s) => s.outputTokens),
    totalTokens: sum((s) => s.totalTokens),
    models,
    spanCount: t.spans.length,
    errorCount: t.spans.filter((s) => s.status === 'error').length,
  };
}

export function detectSource(raw: unknown): TraceSource | null {
  if (!isObj(raw) || !Array.isArray(raw.steps)) {
    return null;
  }
  if (typeof raw.runId === 'string' && raw.runId) {
    return 'elpis-agent';
  }
  if (typeof raw.traceId === 'string' && raw.traceId) {
    return 'elpis-rag';
  }
  return null;
}

export function normalizeTrace(raw: unknown, options: NormalizeOptions = {}): NormalizedTrace {
  const source = detectSource(raw);
  if (source === 'elpis-agent') {
    return normalizeAgentTrace(raw as Obj, options.timingMode ?? 'auto');
  }
  if (source === 'elpis-rag') {
    return normalizeRagTrace(raw as Obj);
  }
  throw new TraceFormatError(
    '无法识别的数据格式：需要包含 steps 数组，以及 runId（Agent Trace）或 traceId（RAG Trace）',
  );
}

/**
 * 一个上传文件里可能包含的记录：
 *  - 单条 Trace 对象；
 *  - Trace 数组；
 *  - Elpis 接口响应 `{ success, data }`（如 GET /api/ai/trace/:runId 的返回）；
 *  - JSON Lines（每行一条 Trace）。
 */
export function parseTraceFile(text: string): unknown[] {
  const body = text.replace(/^\uFEFF/, '').trim();
  if (!body) {
    throw new TraceFormatError('文件内容为空');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    const lines = body.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length > 1) {
      try {
        return lines.map((l) => JSON.parse(l) as unknown).flatMap(unwrap);
      } catch {
        // 不是 JSON Lines，按普通 JSON 的解析错误报告。
      }
    }
    throw new TraceFormatError(`不是合法的 JSON：${(error as Error).message}`);
  }
  const records = unwrap(parsed);
  if (!records.length) {
    throw new TraceFormatError('文件中没有 Trace 记录');
  }
  return records;
}

function unwrap(v: unknown): unknown[] {
  if (Array.isArray(v)) {
    return v.flatMap(unwrap);
  }
  if (isObj(v) && detectSource(v) === null && 'data' in v && (isObj(v.data) || Array.isArray(v.data))) {
    return unwrap(v.data);
  }
  return [v];
}
