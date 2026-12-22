import type { EvalPreviewInput } from '../api';
import { t } from './i18n';

/**
 * 「准备 Eval 用例」表单 → Eval v1 预览请求。
 * 全部内容由人工填写：这里只做格式校验和组装，不从原始记录读取任何输入、输出或参数。
 */
export interface EvalForm {
  suite: string;
  variant: string;
  caseId: string;
  input: string;
  /** 是否附带人工审核过的回答。未勾选时请求里不带 output 字段（缺失），勾选但留空是显式空串。 */
  includeOutput: boolean;
  output: string;
  stepsCalled: string;
  stepsSucceeded: string;
  outputNotEmpty: boolean;
  outputContainsAny: string;
}

export const emptyEvalForm = (): EvalForm => ({
  suite: '',
  variant: '',
  caseId: '',
  input: '',
  includeOutput: false,
  output: '',
  stepsCalled: '',
  stepsSucceeded: '',
  outputNotEmpty: false,
  outputContainsAny: '',
});

export const EVAL_ID = /^[a-zA-Z0-9_.:-]{1,80}$/;
export const EVAL_LIMITS = { label: 80, input: 2048, output: 8192, ids: 16, contains: 16, containsItem: 128 } as const;

export type EvalField = 'suite' | 'variant' | 'caseId' | 'input' | 'output' | 'stepsCalled' | 'stepsSucceeded' | 'outputContainsAny' | 'assert';

/** 调用名：逗号、空白或换行分隔。 */
export const splitIds = (text: string): string[] => text.split(/[\s,]+/).filter(Boolean);
/** 关键词：每行一项，去掉首尾空白，跳过空行。 */
export const splitLines = (text: string): string[] => text.split('\n').map((s) => s.trim()).filter(Boolean);

const trimmed = (s: string): boolean => s === s.trim();

function checkLabel(value: string): string | null {
  if (!value) return t('eval.error.required');
  if (!trimmed(value)) return t('eval.error.whitespace');
  if (value.length > EVAL_LIMITS.label) return t('eval.error.tooLong', { max: EVAL_LIMITS.label });
  return null;
}

function checkIds(ids: string[]): string | null {
  if (ids.length > EVAL_LIMITS.ids) return t('eval.error.tooMany', { max: EVAL_LIMITS.ids });
  const bad = ids.find((id) => !EVAL_ID.test(id));
  return bad ? t('eval.error.badId', { id: bad.slice(0, 40) }) : null;
}

export interface EvalBuild {
  body: EvalPreviewInput | null;
  errors: Partial<Record<EvalField, string>>;
  /** 与输出有关的断言存在、但没有附带回答：导出后这些规则无法评分。 */
  outputAssertWithoutOutput: boolean;
}

export function buildEvalInput(form: EvalForm, runId: string): EvalBuild {
  const errors: EvalBuild['errors'] = {};
  const set = (field: EvalField, message: string | null) => {
    if (message) errors[field] = message;
  };

  set('suite', checkLabel(form.suite));
  set('variant', checkLabel(form.variant));

  if (!form.caseId) set('caseId', t('eval.error.required'));
  else if (!EVAL_ID.test(form.caseId)) set('caseId', t('eval.error.idFormat'));
  else if (form.caseId === runId) set('caseId', t('eval.error.caseIsRun'));

  if (!form.input) set('input', t('eval.error.required'));
  else if (!trimmed(form.input)) set('input', t('eval.error.whitespace'));
  else if (form.input.length > EVAL_LIMITS.input) set('input', t('eval.error.tooLong', { max: EVAL_LIMITS.input }));

  if (form.includeOutput && form.output.length > EVAL_LIMITS.output) {
    set('output', t('eval.error.tooLong', { max: EVAL_LIMITS.output }));
  }

  const called = splitIds(form.stepsCalled);
  const succeeded = splitIds(form.stepsSucceeded);
  const contains = splitLines(form.outputContainsAny);
  set('stepsCalled', checkIds(called));
  set('stepsSucceeded', checkIds(succeeded));
  if (contains.length > EVAL_LIMITS.contains) set('outputContainsAny', t('eval.error.tooMany', { max: EVAL_LIMITS.contains }));
  else if (contains.some((c) => c.length > EVAL_LIMITS.containsItem)) {
    set('outputContainsAny', t('eval.error.itemTooLong', { max: EVAL_LIMITS.containsItem }));
  }

  if (!called.length && !succeeded.length && !form.outputNotEmpty && !contains.length) {
    set('assert', t('eval.error.assertRequired'));
  }

  const outputAssertWithoutOutput = !form.includeOutput && (form.outputNotEmpty || contains.length > 0);
  if (Object.keys(errors).length) {
    return { body: null, errors, outputAssertWithoutOutput };
  }

  const assert: EvalPreviewInput['assert'] = {};
  if (called.length) assert.stepsCalled = called;
  if (succeeded.length) assert.stepsSucceeded = succeeded;
  if (form.outputNotEmpty) assert.outputNotEmpty = true;
  if (contains.length) assert.outputContainsAny = contains;

  const body: EvalPreviewInput = {
    suite: form.suite,
    variant: { label: form.variant },
    caseId: form.caseId,
    input: form.input,
    assert,
    // 缺失与显式空串不同：未勾选时不带 output 键；勾选后即使为空也原样发送 ""。
    ...(form.includeOutput ? { output: form.output } : {}),
  };
  return { body, errors, outputAssertWithoutOutput };
}

const safe = (s: string): string => s.replace(/[^a-zA-Z0-9_.-]+/g, '_').slice(0, 60) || 'case';

export function evalFileNames(input: Pick<EvalPreviewInput, 'suite' | 'variant' | 'caseId'>, synthetic: boolean) {
  const stem = `${safe(input.suite)}.${safe(input.variant.label)}.${safe(input.caseId)}`;
  const prefix = synthetic ? 'synthetic-' : '';
  return { batch: `${prefix}eval-batch.${stem}.json`, origin: `${prefix}eval-origin.${stem}.json` };
}

/** 触发浏览器下载一份紧凑 JSON。内容只在本机生成，不经过网络。 */
export function downloadJson(fileName: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
