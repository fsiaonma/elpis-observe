import type { EvalPreview, EvalPreviewInput, EvalStep, Span, SpanStatus, TimingMode, TraceDetail, TraceStatus, UsageStatus } from '../api';

/**
 * 静态 Demo 的 Agent 部分：把合成的 Elpis Agent 记录归一化成接口形状，
 * 并按增量契约派生执行证据、委派归属和 Eval 预览。
 *
 * 这里只处理内置的合成记录（或测试传入的合成向量），不读取访客文件，也不发出任何网络请求。
 * 规则与 Server 对齐，但这是演示用的精简实现，不替代 Server。
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface AgentRecord {
  runId: string;
  agentName?: string;
  input?: unknown;
  output?: unknown;
  createdAt?: string | number;
  steps: unknown[];
  [key: string]: unknown;
}

export const MAX_STEPS_PER_RECORD = 10_000;
export const MAX_DELEGATION_DEPTH = 16;
const EXECUTION_ERROR_CODES = new Set(['TOOL_ERROR', 'SKILL_ERROR']);
const REJECTION_CODES = new Set(['TOOL_NOT_FOUND', 'SKILL_NOT_FOUND', 'INVALID_ACTION', 'UNKNOWN_ACTION', 'GUARDRAIL_BLOCKED', 'NOT_FOUND']);

const AGENT_CATEGORY: Record<string, string> = {
  plan: 'llm', skill: 'skill', tool: 'tool', observe: 'observe', final: 'final', delegation: 'delegation', guardrail: 'guardrail',
};
const AGENT_STEP_KEYS = [
  'type', 'name', 'agent', 'args', 'result', 'action', 'observation', 'output', 'input', 'reason',
  'error', 'usage', 'startedAt', 'endedAt', 'steps', 'childRunId', 'status', 'model', 'sandbox',
];

function toMillis(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v) {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

function preview(v: unknown, max = 300): string {
  if (v === undefined || v === null) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function errorOf(e: unknown): { code: string | null; message: string } | null {
  if (e === undefined || e === null || e === false) return null;
  if (typeof e === 'string') return { code: null, message: e };
  if (isObj(e)) {
    return {
      code: typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code) : null,
      message: typeof e.message === 'string' ? e.message : JSON.stringify(e),
    };
  }
  return { code: null, message: String(e) };
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

function usageOf(raw: unknown): { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } | null {
  if (!isObj(raw)) return null;
  const inputTokens = count(raw.inputTokens ?? raw.promptTokens);
  const outputTokens = count(raw.outputTokens ?? raw.completionTokens);
  const total = count(raw.totalTokens);
  const totalTokens = total ?? (inputTokens !== null || outputTokens !== null ? (inputTokens ?? 0) + (outputTokens ?? 0) : null);
  return totalTokens === null ? null : { inputTokens, outputTokens, totalTokens };
}

function sandboxOf(raw: unknown): Span['sandbox'] {
  if (!isObj(raw)) return undefined;
  const executionId = typeof raw.executionId === 'string' ? raw.executionId.trim() : '';
  const operation = typeof raw.operation === 'string' ? raw.operation.trim() : '';
  const status = raw.status;
  if (!executionId || !operation || executionId.length > 128 || operation.length > 128) return undefined;
  if (status !== 'success' && status !== 'error' && status !== 'blocked') return undefined;
  // 只投影这三个键；其余内容即使应用写了也不带出来。
  return { executionId, operation, status };
}

export function classifyExecution(type: string, errorCode: string | null, errorMessage: string | null): Span['execution'] {
  if (type === 'plan') return 'planned';
  if (type === 'guardrail') return 'rejected';
  if (type !== 'tool' && type !== 'skill') return undefined;
  if (!errorCode && !errorMessage) return 'succeeded';
  if (errorCode && EXECUTION_ERROR_CODES.has(errorCode)) return 'failed';
  if (errorCode && REJECTION_CODES.has(errorCode)) return 'rejected';
  return 'unknown';
}

function resolveTiming(
  type: string,
  startedAt: number | null,
  endedAt: number | null,
  previousEnd: number | null,
  mode: TimingMode,
): Pick<Span, 'durationMs' | 'elapsedMs' | 'timing' | 'ambiguousTiming'> {
  if (startedAt !== null && endedAt !== null && endedAt < startedAt) {
    return { durationMs: null, elapsedMs: null, timing: 'unavailable' };
  }
  const durationMs = startedAt !== null && endedAt !== null ? endedAt - startedAt : null;
  if (durationMs !== null && durationMs > 0) {
    return { durationMs, elapsedMs: durationMs, timing: 'recorded' };
  }
  const end = endedAt ?? startedAt;
  const equalPoint = startedAt !== null && endedAt !== null && startedAt === endedAt;
  if (equalPoint && mode === 'interval') {
    return { durationMs: 0, elapsedMs: 0, timing: 'recorded' };
  }
  if (
    type !== 'delegation' &&
    (durationMs === 0 || durationMs === null) &&
    end !== null &&
    previousEnd !== null &&
    (equalPoint || mode !== 'interval')
  ) {
    return {
      durationMs: durationMs ?? 0,
      elapsedMs: Math.max(0, end - previousEnd),
      timing: 'inferred',
      ...(equalPoint && mode === 'auto' ? { ambiguousTiming: true } : {}),
    };
  }
  if (durationMs === 0) {
    return { durationMs: 0, elapsedMs: 0, timing: 'recorded' };
  }
  if (startedAt === null && endedAt === null) {
    return { durationMs: null, elapsedMs: null, timing: 'unavailable' };
  }
  return { durationMs, elapsedMs: durationMs, timing: durationMs === null ? 'unavailable' : 'recorded' };
}

function normalizeSteps(
  steps: unknown[],
  parentSpanId: string | null,
  depth: number,
  out: Span[],
  origin: number | null,
  mode: TimingMode,
  budget: { steps: number },
): void {
  if (depth + 1 > MAX_DELEGATION_DEPTH) {
    throw new Error(`Delegation nesting exceeds ${MAX_DELEGATION_DEPTH} levels`);
  }
  let previousEnd = origin;
  steps.forEach((raw, index) => {
    if (!isObj(raw)) return;
    budget.steps += 1;
    if (budget.steps > MAX_STEPS_PER_RECORD) {
      throw new Error(`A record may contain at most ${MAX_STEPS_PER_RECORD} steps`);
    }
    const type = typeof raw.type === 'string' ? raw.type : 'unknown';
    const spanId = parentSpanId ? `${parentSpanId}.${index + 1}` : `s${index + 1}`;
    const startedAt = toMillis(raw.startedAt);
    const endedAt = toMillis(raw.endedAt);
    const err = errorOf(raw.error);
    const usage = usageOf(raw.usage) ?? (isObj(raw.result) ? usageOf(raw.result.usage) : null);

    let name = type;
    let input: unknown;
    let output: unknown;
    let status: SpanStatus = 'ok';
    if (err) {
      status = err.code && REJECTION_CODES.has(err.code) ? 'blocked' : 'error';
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
        if (err || (s && /error|fail/i.test(s))) status = 'error';
        else if (s === 'running' || (s === undefined && endedAt === null)) status = 'running';
        output = raw.output ?? raw.result;
        break;
      }
      default:
        name = typeof raw.name === 'string' && raw.name ? raw.name : type;
        input = raw.input ?? raw.args;
        output = raw.output ?? raw.result;
    }

    const metadata: Obj = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!AGENT_STEP_KEYS.includes(k) && v !== undefined) metadata[k] = v;
    }
    if (type === 'delegation' && typeof raw.status === 'string') metadata.status = raw.status;

    const timed = resolveTiming(type, startedAt, endedAt, previousEnd, mode);
    const end = endedAt ?? startedAt;
    if (end !== null && timed.timing !== 'unavailable') {
      previousEnd = previousEnd === null ? end : Math.max(previousEnd, end);
    }
    const sandbox = sandboxOf(raw.sandbox);
    const execution = classifyExecution(type, err?.code ?? null, err?.message ?? null);

    out.push({
      spanId,
      parentSpanId,
      seq: out.length,
      depth,
      name,
      type,
      category: AGENT_CATEGORY[type] ?? 'other',
      status,
      startedAt,
      endedAt,
      ...timed,
      ...(execution ? { execution } : {}),
      // 只有 tool.source === 'mcp' 才是 MCP 证据；不看名称。
      ...(type === 'tool' && raw.source === 'mcp' ? { mcp: true } : {}),
      ...(sandbox ? { sandbox } : {}),
      input,
      output,
      metadata,
      model: typeof raw.model === 'string' && raw.model ? raw.model : null,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      totalTokens: usage?.totalTokens ?? null,
      cost: null,
      errorCode: err?.code ?? null,
      errorMessage: err?.message ?? (status === 'error' && type === 'delegation' ? 'delegation failed' : null),
      linkedTraceId: typeof raw.childRunId === 'string' ? raw.childRunId : null,
      linkedTraceAvailable: false,
    });

    if (type === 'delegation' && Array.isArray(raw.steps)) {
      normalizeSteps(raw.steps, spanId, depth + 1, out, startedAt, mode, budget);
    }
  });
}

export function isAgentRecord(raw: unknown): raw is AgentRecord {
  return isObj(raw) && (typeof raw.runId === 'string' || typeof raw.runId === 'number') && Array.isArray(raw.steps);
}

const sum = (values: (number | null)[]): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};

/** 一条合成 Agent 记录 → 详情结构。费用、货币和委派归属由调用方补上。 */
export function normalizeAgentRecord(raw: AgentRecord, mode: TimingMode = 'auto', importedAt = Date.now()): TraceDetail {
  const spans: Span[] = [];
  const createdAt = toMillis(raw.createdAt);
  normalizeSteps(raw.steps, null, 0, spans, createdAt, mode, { steps: 0 });

  const starts = spans.map((s) => s.startedAt).filter((v): v is number => v !== null);
  const ends = spans.map((s) => s.endedAt ?? s.startedAt).filter((v): v is number => v !== null);
  if (createdAt !== null) starts.push(createdAt);
  const startedAt = starts.length ? Math.min(...starts) : null;
  const endedAt = ends.length ? Math.max(...ends) : null;

  const hasOutput = raw.output !== undefined && raw.output !== null;
  let status: TraceStatus = hasOutput ? 'success' : 'incomplete';
  if (spans.some((s) => s.depth === 0 && s.type === 'guardrail')) status = 'blocked';

  const metadata: Obj = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!['runId', 'agentName', 'input', 'output', 'steps'].includes(k) && v !== undefined) metadata[k] = v;
  }

  const traceId = String(raw.runId);
  return {
    traceId,
    source: 'elpis-agent',
    name: typeof raw.agentName === 'string' && raw.agentName ? raw.agentName : 'agent-run',
    kind: 'agent',
    status,
    inputPreview: preview(raw.input),
    startedAt,
    endedAt,
    // 墙钟：有效起止跨度。并行步骤会重叠，不能用各步耗时之和替代。
    durationMs: startedAt !== null && endedAt !== null ? endedAt - startedAt : null,
    inputTokens: sum(spans.map((s) => s.inputTokens)),
    outputTokens: sum(spans.map((s) => s.outputTokens)),
    totalTokens: sum(spans.map((s) => s.totalTokens)),
    models: [...new Set(spans.map((s) => s.model).filter((m): m is string => !!m))],
    spanCount: spans.length,
    errorCount: spans.filter((s) => s.status === 'error').length,
    parentTraceId: null,
    fileName: `${traceId}.json`,
    importedAt,
    cost: { amount: null, status: 'no_usage', pricedTokens: 0, unpricedTokens: 0, assumedModel: false },
    timingMode: mode,
    input: raw.input,
    output: raw.output,
    metadata,
    currency: 'USD',
    defaultModel: null,
    spans,
  };
}

const failedOrRejected = (e: Span['execution']) => e === 'failed' || e === 'rejected' || e === 'unknown';

export function usageStatusOf(spans: Pick<Span, 'type' | 'totalTokens' | 'inputTokens' | 'outputTokens'>[]): UsageStatus {
  const withUsage = spans.filter((s) => s.totalTokens !== null);
  if (!withUsage.length) return 'unknown';
  const complete = withUsage.every((s) => s.inputTokens !== null && s.outputTokens !== null);
  return withUsage.length < spans.filter((s) => s.type === 'plan').length || !complete ? 'partial' : 'complete';
}

/**
 * 给一条 Agent 详情补上派生证据：步骤执行结果、重试、最终输出、用量完整度。
 * 重试是启发式：同一运行里同类型同名的步骤在失败或被拒后再次出现。
 */
export function applyEvidence(trace: TraceDetail): TraceDetail {
  if (trace.source !== 'elpis-agent') return trace;
  const seenFail = new Set<string>();
  const spans = trace.spans.map((s) => {
    const execution = s.execution ?? classifyExecution(s.type, s.errorCode, s.errorMessage);
    const next: Span = { ...s, ...(execution ? { execution } : {}) };
    if (s.type === 'tool' || s.type === 'skill') {
      const key = `${s.type}\0${s.name}`;
      if (seenFail.has(key)) next.retry = true;
      if (failedOrRejected(execution)) seenFail.add(key);
    }
    return next;
  });
  return {
    ...trace,
    spans,
    hasOutput: trace.output !== null && trace.output !== undefined,
    executionErrors: spans.filter((s) => s.execution === 'failed' || s.execution === 'unknown').length,
    blockedSteps: spans.filter((s) => s.execution === 'rejected').length,
    retries: spans.filter((s) => s.retry).length,
    coverage: trace.coverage ?? 'complete',
    usageStatus: usageStatusOf(spans),
  };
}

/**
 * 同一应用内解析委派归属：A 内嵌 B、B 内嵌 C 时，C 的直接父级是 B（即使 B 的文件没导入）。
 * 多父、自指、成环的边不任意挑父级：涉及的文件保持为根，并标记 conflict。
 */
export function linkAgentTraces(traces: TraceDetail[]): void {
  const agents = traces.filter((t) => t.source === 'elpis-agent');
  const ids = new Set(agents.map((t) => t.traceId));
  const parents = new Map<string, Set<string>>();

  for (const trace of agents) {
    const byId = new Map(trace.spans.map((s) => [s.spanId, s]));
    for (const span of trace.spans) {
      if (!span.linkedTraceId) continue;
      let owner = trace.traceId;
      let cursor = span.parentSpanId ? byId.get(span.parentSpanId) : undefined;
      while (cursor) {
        if (cursor.linkedTraceId) {
          owner = cursor.linkedTraceId;
          break;
        }
        cursor = cursor.parentSpanId ? byId.get(cursor.parentSpanId) : undefined;
      }
      const set = parents.get(span.linkedTraceId) ?? new Set<string>();
      set.add(owner);
      parents.set(span.linkedTraceId, set);
    }
  }

  const ambiguous = new Set<string>();
  for (const [child, set] of parents) {
    if (set.size > 1 || set.has(child)) ambiguous.add(child);
  }
  const parentOf = (id: string): string | null => {
    const set = parents.get(id);
    return set && set.size === 1 && !ambiguous.has(id) ? [...set][0]! : null;
  };
  for (const id of parents.keys()) {
    const seen = new Set<string>([id]);
    let cursor = parentOf(id);
    while (cursor) {
      if (seen.has(cursor)) {
        for (const node of seen) ambiguous.add(node);
        break;
      }
      seen.add(cursor);
      cursor = parentOf(cursor);
    }
  }

  for (const trace of agents) {
    trace.parentTraceId = parentOf(trace.traceId);
    // 父运行可能只出现在别的文件的内嵌明细里：归属照记，但没有可打开的文件。
    trace.parentTraceAvailable = trace.parentTraceId ? ids.has(trace.parentTraceId) : undefined;
    const hasChildren = new Set(trace.spans.map((s) => s.parentSpanId).filter((v): v is string => !!v));
    let coverage: NonNullable<TraceDetail['coverage']> = ambiguous.has(trace.traceId) ? 'conflict' : 'complete';
    for (const span of trace.spans) {
      if (!span.linkedTraceId) continue;
      span.linkedTraceAvailable = ids.has(span.linkedTraceId) && span.linkedTraceId !== trace.traceId;
      if (ambiguous.has(span.linkedTraceId)) {
        coverage = 'conflict';
      } else if (coverage === 'complete' && !hasChildren.has(span.spanId) && !span.linkedTraceAvailable) {
        // 既没有内嵌明细，也没有可补全的子文件：明确标出覆盖不全，不补造步骤。
        coverage = 'missing';
      }
    }
    trace.coverage = coverage;
  }
}

// ---------------------------------------------------------------------------
// Eval v1 预览（仅投影允许的字段）
// ---------------------------------------------------------------------------

const EVAL_ID = /^[a-zA-Z0-9_.:-]{1,80}$/;
const EVAL_CODES: Record<string, 'tool' | 'skill' | 'any'> = {
  TOOL_ERROR: 'tool', TOOL_NOT_FOUND: 'tool', SKILL_ERROR: 'skill', SKILL_NOT_FOUND: 'skill',
  INVALID_ACTION: 'any', UNKNOWN_ACTION: 'any', GUARDRAIL_BLOCKED: 'any',
};
const EVAL_MAX_STEPS = 100;
const EVAL_MAX_DEPTH = 4;

export class EvalPreviewError extends Error {}

const clean = (s: unknown, max: number): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= max && s === s.trim();

function idList(v: unknown): v is string[] {
  return Array.isArray(v) && v.length >= 1 && v.length <= 16 && v.every((id) => typeof id === 'string' && EVAL_ID.test(id));
}

/** 严格校验预览请求；不合规一律拒绝，不做宽松修正。 */
export function validateEvalInput(body: unknown, runId: string): EvalPreviewInput {
  const fail = (what: string): never => {
    throw new EvalPreviewError(`Invalid eval preview request: ${what}`);
  };
  if (!isObj(body)) return fail('body');
  const allowed = ['suite', 'variant', 'caseId', 'input', 'output', 'assert'];
  if (Object.keys(body).some((k) => !allowed.includes(k))) fail('unknown field');
  if (!clean(body.suite, 80)) fail('suite');
  if (!isObj(body.variant) || Object.keys(body.variant).some((k) => k !== 'label') || !clean(body.variant.label, 80)) fail('variant.label');
  if (typeof body.caseId !== 'string' || !EVAL_ID.test(body.caseId)) fail('caseId');
  if (body.caseId === runId) fail('caseId must not be the runId');
  if (!clean(body.input, 2048)) fail('input');
  if (body.output !== undefined && (typeof body.output !== 'string' || body.output.length > 8192)) fail('output');
  const a = body.assert;
  if (!isObj(a)) return fail('assert');
  const keys = Object.keys(a);
  if (!keys.length || keys.some((k) => !['stepsCalled', 'stepsSucceeded', 'outputNotEmpty', 'outputContainsAny'].includes(k))) fail('assert');
  if (a.stepsCalled !== undefined && !idList(a.stepsCalled)) fail('assert.stepsCalled');
  if (a.stepsSucceeded !== undefined && !idList(a.stepsSucceeded)) fail('assert.stepsSucceeded');
  if (a.outputNotEmpty !== undefined && a.outputNotEmpty !== true) fail('assert.outputNotEmpty');
  if (
    a.outputContainsAny !== undefined &&
    !(Array.isArray(a.outputContainsAny) && a.outputContainsAny.length >= 1 && a.outputContainsAny.length <= 16 &&
      a.outputContainsAny.every((s) => clean(s, 128)))
  ) {
    fail('assert.outputContainsAny');
  }
  return body as unknown as EvalPreviewInput;
}

export interface EvalMessages {
  outputOmitted: string;
  stepsOmitted: (reason: string) => string;
  reasons: { unknownError: string; badName: string; missingChild: string; conflict: string; noSteps: string; tooMany: string; tooDeep: string };
}

/**
 * 生成 Eval 预览：只投影 plan 的 type、tool/skill 的 type/name/允许的 error.code 和 delegation.steps。
 * 证据不足或无法无损表示时整类省略并给出 warning，不伪造空数组、空回答或成功。
 */
export function buildEvalPreview(
  projectId: string,
  trace: TraceDetail,
  input: EvalPreviewInput,
  lookup: (traceId: string) => TraceDetail | undefined,
  messages: EvalMessages,
): EvalPreview {
  const warnings: string[] = [];
  let total = 0;

  function project(source: TraceDetail, parentSpanId: string | null, depth: number, visited: Set<string>): EvalStep[] {
    if (depth > EVAL_MAX_DEPTH) throw new EvalPreviewError(messages.reasons.tooDeep);
    const out: EvalStep[] = [];
    for (const span of source.spans.filter((s) => s.parentSpanId === parentSpanId).sort((a, b) => a.seq - b.seq)) {
      if (span.type === 'plan') {
        out.push({ type: 'plan' });
      } else if (span.type === 'tool' || span.type === 'skill') {
        if (!EVAL_ID.test(span.name)) throw new EvalPreviewError(messages.reasons.badName);
        const step: EvalStep = { type: span.type, name: span.name };
        if (span.errorCode || span.errorMessage) {
          const kind = span.errorCode ? EVAL_CODES[span.errorCode] : undefined;
          // 未知或与步骤类型不匹配的错误不能删掉当成功，也不能改写成别的码。
          if (!kind || (kind !== 'any' && kind !== span.type)) throw new EvalPreviewError(messages.reasons.unknownError);
          step.error = { code: span.errorCode! };
        }
        out.push(step);
      } else if (span.type === 'delegation') {
        const embedded = source.spans.some((s) => s.parentSpanId === span.spanId);
        let steps: EvalStep[];
        if (embedded) {
          steps = project(source, span.spanId, depth + 1, visited);
        } else {
          const child = span.linkedTraceId && !visited.has(span.linkedTraceId) ? lookup(span.linkedTraceId) : undefined;
          if (!child) throw new EvalPreviewError(messages.reasons.missingChild);
          steps = project(child, null, depth + 1, new Set([...visited, child.traceId]));
        }
        out.push({ type: 'delegation', steps });
      } else {
        continue;
      }
      total += 1;
      if (total > EVAL_MAX_STEPS) throw new EvalPreviewError(messages.reasons.tooMany);
    }
    return out;
  }

  let steps: EvalStep[] | undefined;
  try {
    if (trace.coverage === 'conflict') throw new EvalPreviewError(messages.reasons.conflict);
    const projected = project(trace, null, 1, new Set([trace.traceId]));
    if (!projected.length) throw new EvalPreviewError(messages.reasons.noSteps);
    steps = projected;
  } catch (e) {
    if (!(e instanceof EvalPreviewError)) throw e;
    warnings.push(messages.stepsOmitted(e.message));
  }
  if (input.output === undefined) warnings.push(messages.outputOmitted);

  const { suite, variant, caseId, assert } = input;
  return {
    batch: {
      schemaVersion: 1,
      suite,
      variant: { label: variant.label },
      cases: [{ caseId, input: input.input, assert }],
      observations: [{ caseId, ...(input.output !== undefined ? { output: input.output } : {}), ...(steps ? { steps } : {}) }],
    },
    origin: { projectId, runId: trace.traceId, suite, variant: { label: variant.label }, caseId },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 内置合成样例（全部为虚构内容）
// ---------------------------------------------------------------------------

export const DEMO_MODEL = 'demo-model';

type Step = Obj;

function recordBuilder(base: number) {
  const at = (start: number, end = start) => ({ startedAt: base + start, endedAt: base + end });
  const run = (runId: string, agentName: string, steps: Step[], output: unknown, start = 0, input: unknown = 'Synthetic request'): AgentRecord => ({
    runId,
    agentName,
    input,
    createdAt: new Date(base + start).toISOString(),
    steps,
    ...(output === undefined ? {} : { output }),
  });
  const plan = (start: number, usage?: [number, number], action?: Obj): Step => ({
    type: 'plan',
    iteration: 1,
    ...at(start, start + 400),
    ...(action ? { action } : {}),
    ...(usage ? { model: DEMO_MODEL, usage: { inputTokens: usage[0], outputTokens: usage[1], totalTokens: usage[0] + usage[1] } } : {}),
  });
  const delegate = (child: AgentRecord, start: number, end: number): Step => ({
    type: 'delegation', agent: child.agentName, childRunId: child.runId, status: 'done', ...at(start, end), steps: child.steps,
  });
  return { at, run, plan, delegate };
}

/** 订单客服：根 → 仓储子 Agent → 物流孙 Agent。fixed=false 时查询工具实际抛错，但根仍有最终回答。 */
export function orderRecords(base: number, fixed: boolean, suffix = ''): AgentRecord[] {
  const { at, run, plan, delegate } = recordBuilder(base);
  const id = (name: string) => `order-${name}${suffix}`;
  const lookup: Step = fixed
    ? { type: 'tool', name: 'lookup_order', source: 'mcp', args: { orderId: 'demo-1042' }, ...at(1900, 2300), result: { status: 'shipped', carrier: 'demo-express' } }
    : { type: 'tool', name: 'lookup_order', source: 'mcp', args: { orderId: 'demo-1042' }, ...at(1900, 2300), error: { code: 'TOOL_ERROR', message: 'Synthetic upstream timeout after 400 ms' } };
  const C = run(id('grand'), 'shipping', [plan(2700, [10, 5], { type: 'final' })], 'sent', 2600, 'Synthetic: confirm shipment for demo-1042');
  const B = run(id('child'), 'warehouse', [plan(1200, [40, 10], { type: 'tool', name: 'lookup_order' }), lookup, delegate(C, 2600, 3400)], 'sent', 1000, 'Synthetic: look up order demo-1042');
  const A = run(
    id('root'),
    'orders',
    [plan(0, [100, 20], { type: 'delegation', name: 'warehouse' }), delegate(B, 1000, 5200), { type: 'final', output: '已发货', ...at(5600) }],
    '已发货',
    0,
    'Synthetic: where is order demo-1042?',
  );
  return [A, B, C];
}

/** 运行边界样例：失败重试、Guardrail 后修正、并行墙钟、旧打点、无效时间、未知错误、只有计划、空回答。 */
export function opsRecords(base: number): AgentRecord[] {
  const { at, run, plan } = recordBuilder(base);
  const ok = (name: string, start: number, end: number, extra: Obj = {}): Step => ({ type: 'tool', name, ...at(start, end), result: { ok: true }, ...extra });
  const final = (start: number, output = 'Done'): Step => ({ type: 'final', output, ...at(start) });
  const HOUR = 3_600_000;
  return [
    run('ops-retry', 'ops', [
      plan(0, [60, 12], { type: 'tool', name: 'fetch_inventory' }),
      { type: 'tool', name: 'fetch_inventory', source: 'mcp', args: { sku: 'demo-sku' }, ...at(500, 900), error: { code: 'TOOL_ERROR', message: 'Synthetic: connection reset' } },
      plan(1000, [70, 10], { type: 'tool', name: 'fetch_inventory' }),
      ok('fetch_inventory', 1500, 1800, { source: 'mcp', args: { sku: 'demo-sku' } }),
      final(2000, 'In stock: 12'),
    ], 'In stock: 12', 0, 'Synthetic: is demo-sku in stock?'),
    run('ops-corrected', 'ops', [
      plan(HOUR, [50, 8], { type: 'tool', name: 'delete_records' }),
      { type: 'tool', name: 'delete_records', args: { scope: 'all' }, ...at(HOUR + 500, HOUR + 500), error: { code: 'GUARDRAIL_BLOCKED', message: 'Synthetic: destructive action rejected before execution' } },
      plan(HOUR + 600, [55, 9], { type: 'tool', name: 'delete_records' }),
      ok('delete_records', HOUR + 1100, HOUR + 1400, { args: { scope: 'demo-expired' } }),
      final(HOUR + 1600, 'Removed 3 expired demo records'),
    ], 'Removed 3 expired demo records', HOUR, 'Synthetic: clean up expired demo records'),
    run('ops-parallel', 'ops', [
      ok('read_manifest', 2 * HOUR, 2 * HOUR + 100, { sandbox: { operation: 'read', executionId: 'demo-exec-1', status: 'success' } }),
      ok('sandbox_guess', 2 * HOUR + 20, 2 * HOUR + 80),
      final(2 * HOUR + 100, 'Manifest read'),
    ], 'Manifest read', 2 * HOUR, 'Synthetic: read the demo manifest'),
    run('ops-legacy-point', 'ops', [
      ok('ping', 3 * HOUR + 50, 3 * HOUR + 50),
      final(3 * HOUR + 90, 'pong'),
    ], 'pong', 3 * HOUR, 'Synthetic: ping'),
    run('ops-invalid-time', 'ops', [
      ok('reversed_clock', 4 * HOUR + 80, 4 * HOUR + 10),
      { type: 'skill', name: 'missing_time', result: { ok: true } },
      final(4 * HOUR + 120, 'ok'),
    ], 'ok', 4 * HOUR, 'Synthetic: steps with unusable timestamps'),
    run('ops-unknown-error', 'ops', [
      { type: 'tool', name: 'fetch_inventory', ...at(5 * HOUR + 100, 5 * HOUR + 300), error: 'Synthetic: unstructured error text' },
    ], undefined, 5 * HOUR, 'Synthetic: a tool returns an unstructured error'),
    run('ops-planned-only', 'ops', [
      plan(6 * HOUR, undefined, { type: 'tool', name: 'fetch_inventory' }),
    ], undefined, 6 * HOUR, 'Synthetic: run exported before any tool ran'),
    run('ops-empty-output', 'ops', [plan(7 * HOUR, [20, 0], { type: 'final' }), final(7 * HOUR + 500, '')], '', 7 * HOUR, 'Synthetic: model returned an empty answer'),
    run('ops-missing-child', 'ops', [
      plan(8 * HOUR, [30, 6], { type: 'delegation', name: 'auditor' }),
      { type: 'delegation', agent: 'auditor', childRunId: 'ops-auditor-not-imported', status: 'done', ...at(8 * HOUR + 500, 8 * HOUR + 1500) },
      final(8 * HOUR + 1700, 'Audit requested'),
    ], 'Audit requested', 8 * HOUR, 'Synthetic: delegate to an agent whose file was not imported'),
  ];
}

/** 文本分类：与订单应用复用同一个 runId，只有 plan 和 final，不含检索、工具或用量。 */
export function classifyRecords(base: number): AgentRecord[] {
  const { at, run, plan } = recordBuilder(base);
  const one = (runId: string, start: number, label: string, text: string) =>
    run(runId, 'classify', [plan(start, undefined, { type: 'final' }), { type: 'final', output: label, ...at(start + 700) }], label, start, text);
  return [
    one('order-root', 0, 'positive', 'Synthetic review: arrived early, works great'),
    one('classify-0002', 1_800_000, 'negative', 'Synthetic review: box was damaged'),
    one('classify-0003', 3_600_000, 'neutral', 'Synthetic review: it is fine'),
  ];
}

/** 「模拟导入」用的内置样例：一条新运行，加一个故意写坏的文件，用来演示逐文件报告。 */
export function sampleImportRecords(base: number): AgentRecord[] {
  const { at, run, plan } = recordBuilder(base);
  return [
    run('sample-refund-0001', 'orders', [
      plan(0, [80, 16], { type: 'tool', name: 'lookup_order' }),
      { type: 'tool', name: 'lookup_order', source: 'mcp', args: { orderId: 'demo-2077' }, ...at(500, 800), result: { status: 'delivered' } },
      { type: 'final', output: 'Refund window is open', ...at(1200) },
    ], 'Refund window is open', 0, 'Synthetic: can demo-2077 still be refunded?'),
  ];
}
