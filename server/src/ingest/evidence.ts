import {
  EXECUTION_ERROR_CODES,
  OBSERVE_META_KEY,
  REJECTION_CODES,
  type TimingMode,
} from './limits.js';

export type SpanExecution = 'planned' | 'succeeded' | 'failed' | 'rejected' | 'unknown';
export type Coverage = 'complete' | 'missing' | 'conflict';
export type UsageStatus = 'complete' | 'partial' | 'unknown';

export interface SandboxMark {
  executionId: string;
  operation: string;
  status: 'success' | 'error' | 'blocked';
}

export interface ObserveTraceMeta {
  timingMode?: TimingMode;
  coverage?: Coverage;
  usageStatus?: UsageStatus;
  executionErrors?: number;
  blockedSteps?: number;
  retries?: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const TOOL_REJECT = new Set(['TOOL_NOT_FOUND', 'INVALID_ACTION', 'UNKNOWN_ACTION', 'GUARDRAIL_BLOCKED', 'NOT_FOUND']);
const SKILL_REJECT = new Set(['SKILL_NOT_FOUND', 'INVALID_ACTION', 'UNKNOWN_ACTION', 'GUARDRAIL_BLOCKED', 'NOT_FOUND']);

export function projectSandbox(raw: unknown): SandboxMark | undefined {
  if (!isObj(raw)) return undefined;
  const executionId = typeof raw.executionId === 'string' ? raw.executionId.trim() : '';
  const operation = typeof raw.operation === 'string' ? raw.operation.trim() : '';
  const status = raw.status;
  if (!executionId || !operation || executionId.length > 128 || operation.length > 128) {
    return undefined;
  }
  if (status !== 'success' && status !== 'error' && status !== 'blocked') {
    return undefined;
  }
  return { executionId, operation, status };
}

export function classifyExecution(
  type: string,
  errorCode: string | null,
  errorMessage: string | null,
): SpanExecution | undefined {
  if (type === 'plan') return 'planned';
  if (type === 'guardrail') return 'rejected';
  if (type !== 'tool' && type !== 'skill') return undefined;
  if (!errorCode && !errorMessage) return 'succeeded';
  if (type === 'tool' && errorCode === 'TOOL_ERROR') return 'failed';
  if (type === 'skill' && errorCode === 'SKILL_ERROR') return 'failed';
  if (type === 'tool' && errorCode && TOOL_REJECT.has(errorCode)) return 'rejected';
  if (type === 'skill' && errorCode && SKILL_REJECT.has(errorCode)) return 'rejected';
  if (errorCode && EXECUTION_ERROR_CODES.has(errorCode)) return 'unknown';
  if (errorCode && REJECTION_CODES.has(errorCode)) return 'unknown';
  return 'unknown';
}

export function isFailedOrRejected(execution: SpanExecution | undefined): boolean {
  return execution === 'failed' || execution === 'rejected' || execution === 'unknown';
}

export function usageStatusOf(
  spans: {
    type: string;
    totalTokens: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
  }[],
): UsageStatus {
  const calls = spans.filter((s) => s.type !== 'delegation' && (s.type === 'plan' || s.totalTokens !== null));
  if (!calls.length) return 'unknown';
  const withUsage = calls.filter((s) => s.totalTokens !== null);
  if (!withUsage.length) return 'unknown';
  const splitOk = withUsage.every((s) => s.inputTokens !== null && s.outputTokens !== null);
  const plans = calls.filter((s) => s.type === 'plan');
  if ((plans.length && withUsage.length < plans.length) || !splitOk) return 'partial';
  return 'complete';
}

export function splitObserveMeta(metadata: Record<string, unknown>): {
  metadata: Record<string, unknown>;
  observe: ObserveTraceMeta;
} {
  const observe = isObj(metadata[OBSERVE_META_KEY]) ? (metadata[OBSERVE_META_KEY] as ObserveTraceMeta) : {};
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (k !== OBSERVE_META_KEY) rest[k] = v;
  }
  return { metadata: rest, observe };
}

export function mergeObserveMeta(
  metadata: Record<string, unknown>,
  observe: ObserveTraceMeta,
): Record<string, unknown> {
  return { ...metadata, [OBSERVE_META_KEY]: observe };
}

export interface RetrySpan {
  spanId?: string;
  parentSpanId?: string | null;
  type: string;
  name: string;
  linkedTraceId?: string | null;
  execution?: SpanExecution;
  retry?: boolean;
}

/** 重试只在直接同运行内计算；成功后清除该类型+名称的失败标记。 */
export function markRetries(spans: RetrySpan[], rootRunId = ''): void {
  const byId = new Map(spans.filter((s) => s.spanId).map((s) => [s.spanId!, s]));
  const pending = new Map<string, Set<string>>();
  for (const s of spans) {
    s.retry = undefined;
    if (s.type !== 'tool' && s.type !== 'skill') continue;
    const run = owningRun(s, byId, rootRunId);
    const key = `${s.type}\0${s.name}`;
    const set = pending.get(run) ?? new Set<string>();
    if (set.has(key)) s.retry = true;
    if (s.execution === 'succeeded') set.delete(key);
    else if (isFailedOrRejected(s.execution)) set.add(key);
    pending.set(run, set);
  }
}

function owningRun(span: RetrySpan, byId: Map<string, RetrySpan>, rootRunId: string): string {
  let cur: RetrySpan | undefined = span;
  while (cur?.parentSpanId) {
    const parent = byId.get(cur.parentSpanId);
    if (!parent) break;
    if (parent.type === 'delegation' && parent.linkedTraceId) return parent.linkedTraceId;
    cur = parent;
  }
  return rootRunId;
}

export function countEvidence(spans: RetrySpan[]): {
  executionErrors: number;
  blockedSteps: number;
  retries: number;
} {
  return {
    executionErrors: spans.filter((s) => s.execution === 'failed').length,
    blockedSteps: spans.filter((s) => s.execution === 'rejected').length,
    retries: spans.filter((s) => s.retry).length,
  };
}
