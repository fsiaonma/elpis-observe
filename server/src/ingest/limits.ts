/** Agent 导入上限：根为第 1 层，仅递归 delegation.steps。G2 可复用同一组常量。 */
export const MAX_RECORDS_PER_FILE = 1000;
export const MAX_STEPS_PER_RECORD = 10_000;
export const MAX_DELEGATION_DEPTH = 16;

export const TIMING_MODES = ['auto', 'interval', 'legacy-point'] as const;
export type TimingMode = (typeof TIMING_MODES)[number];

export function isTimingMode(v: unknown): v is TimingMode {
  return typeof v === 'string' && (TIMING_MODES as readonly string[]).includes(v);
}

export const OBSERVE_META_KEY = '_observe';

export const EXECUTION_ERROR_CODES = new Set(['TOOL_ERROR', 'SKILL_ERROR']);
export const REJECTION_CODES = new Set([
  'TOOL_NOT_FOUND',
  'SKILL_NOT_FOUND',
  'INVALID_ACTION',
  'UNKNOWN_ACTION',
  'GUARDRAIL_BLOCKED',
  'NOT_FOUND',
]);
