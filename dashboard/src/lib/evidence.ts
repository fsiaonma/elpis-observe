import type { Span, TraceDetail, TraceSummary, UsageStatus } from '../api';
import { t, type MessageKey } from './i18n';

/**
 * 把服务端给出的证据字段翻译成界面用语。这里只做展示，不做推断：
 * 字段缺失（RAG 记录、旧服务）时返回 null，界面不显示对应标记。
 */

export type OutputEvidence = 'present' | 'empty' | 'missing';

/** 最终输出证据：有内容、显式空串、没有。有输出不代表任务通过。 */
export function outputEvidence(trace: Pick<TraceSummary, 'hasOutput'> & { output?: unknown }): OutputEvidence | null {
  if (trace.hasOutput === undefined) {
    return null;
  }
  if (!trace.hasOutput) {
    return 'missing';
  }
  return 'output' in trace && trace.output === '' ? 'empty' : 'present';
}

const OUTPUT_KEY: Record<OutputEvidence, MessageKey> = {
  present: 'evidence.output.present',
  empty: 'evidence.output.empty',
  missing: 'evidence.output.missing',
};
export const outputLabel = (e: OutputEvidence): string => t(OUTPUT_KEY[e]);
export const outputTone = (e: OutputEvidence): string => (e === 'present' ? 'ok' : e === 'empty' ? 'warn' : '');

type Execution = NonNullable<Span['execution']>;

const EXECUTION_KEY: Record<Execution, MessageKey> = {
  planned: 'evidence.exec.planned',
  succeeded: 'evidence.exec.succeeded',
  failed: 'evidence.exec.failed',
  rejected: 'evidence.exec.rejected',
  unknown: 'evidence.exec.unknown',
};
const EXECUTION_HINT: Record<Execution, MessageKey> = {
  planned: 'evidence.exec.plannedHint',
  succeeded: 'evidence.exec.succeededHint',
  failed: 'evidence.exec.failedHint',
  rejected: 'evidence.exec.rejectedHint',
  unknown: 'evidence.exec.unknownHint',
};
const EXECUTION_TONE: Record<Execution, string> = {
  planned: '',
  succeeded: 'ok',
  failed: 'err',
  rejected: 'warn',
  unknown: 'err',
};

export const executionLabel = (e: Execution): string => t(EXECUTION_KEY[e]);
export const executionHint = (e: Execution): string => t(EXECUTION_HINT[e]);
export const executionTone = (e: Execution): string => EXECUTION_TONE[e];

const USAGE_KEY: Record<UsageStatus, MessageKey> = {
  complete: 'evidence.usage.complete',
  partial: 'evidence.usage.partial',
  unknown: 'evidence.usage.unknown',
};
export const usageLabel = (s: UsageStatus): string => t(USAGE_KEY[s]);

export type TimingSource = 'recorded' | 'inferred' | 'ambiguous' | 'unavailable';

/** 耗时来源：实测区间、按前序步骤估算（~）、估算且采集口径有歧义（~?）、不可得。 */
export function timingSource(span: Pick<Span, 'timing' | 'ambiguousTiming' | 'elapsedMs'>): TimingSource {
  if (span.timing === 'unavailable') {
    return 'unavailable';
  }
  if (span.timing === 'inferred') {
    return span.ambiguousTiming ? 'ambiguous' : 'inferred';
  }
  return 'recorded';
}

const TIMING_KEY: Record<TimingSource, MessageKey> = {
  recorded: 'evidence.timing.recorded',
  inferred: 'evidence.timing.inferred',
  ambiguous: 'evidence.timing.ambiguous',
  unavailable: 'evidence.timing.unavailable',
};
export const timingLabel = (s: TimingSource): string => t(TIMING_KEY[s]);
export const timingPrefix = (s: TimingSource): string => (s === 'inferred' ? '~' : s === 'ambiguous' ? '~?' : '');

const MODE_KEY: Record<NonNullable<TraceDetail['timingMode']>, MessageKey> = {
  auto: 'upload.timing.auto',
  interval: 'upload.timing.interval',
  'legacy-point': 'upload.timing.legacy',
};
export const timingModeLabel = (mode: TraceDetail['timingMode']): string =>
  mode ? t(MODE_KEY[mode]) : t('evidence.timing.modeUnrecorded');

/** 只有 Agent 根运行可以准备 Eval 用例。 */
/**
 * 「有最终输出」卡片的数据。
 * 只在 Agent 切片（纯 Agent 应用，或筛选了 Agent 来源）里使用独立的 outputCount：
 * Guardrail 拦截后仍可能有输出，旧 status 却是 blocked，所以不能拿 successCount 代替。
 * 旧服务没有 outputCount 时才退回 successCount，并按「状态为成功」下钻。
 */
export function outputCard(
  summary: { totalRequests: number; successCount: number; outputCount?: number } | null | undefined,
  agentSlice: boolean,
): { kind: 'output' | 'status'; count: number; rate: number | null; query: Record<string, string> } | null {
  if (!summary) {
    return null;
  }
  const total = summary.totalRequests;
  if (agentSlice && typeof summary.outputCount === 'number') {
    return { kind: 'output', count: summary.outputCount, rate: total ? summary.outputCount / total : null, query: { hasOutput: 'true' } };
  }
  return { kind: 'status', count: summary.successCount, rate: total ? summary.successCount / total : null, query: { status: 'success' } };
}

export const canPrepareEval = (trace: Pick<TraceSummary, 'source' | 'parentTraceId'>): boolean =>
  trace.source === 'elpis-agent' && !trace.parentTraceId;
