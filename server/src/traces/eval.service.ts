import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { DatabaseService } from '../db/database.service.js';
import { classifyExecution } from '../ingest/evidence.js';
import { Project } from '../projects/projects.service.js';
import { ProjectIndex, type StoredSpan } from './tree.js';

const ID_RE = /^[a-zA-Z0-9_.:-]{1,80}$/;
const EVAL_CODES = new Set([
  'TOOL_ERROR',
  'SKILL_ERROR',
  'TOOL_NOT_FOUND',
  'SKILL_NOT_FOUND',
  'INVALID_ACTION',
  'UNKNOWN_ACTION',
  'GUARDRAIL_BLOCKED',
]);
const PREVIEW_KEYS = new Set(['suite', 'variant', 'caseId', 'input', 'output', 'assert']);
const ASSERT_KEYS = new Set(['stepsCalled', 'stepsSucceeded', 'outputNotEmpty', 'outputContainsAny']);
const VARIANT_KEYS = new Set(['label']);

export interface EvalPreviewInput {
  suite?: unknown;
  variant?: unknown;
  caseId?: unknown;
  input?: unknown;
  output?: unknown;
  assert?: unknown;
}

interface EvalStep {
  type: string;
  name?: string;
  error?: { code: string };
  steps?: EvalStep[];
}

@Injectable()
export class EvalService {
  constructor(private readonly database: DatabaseService) {}

  preview(project: Project, traceId: string, body: EvalPreviewInput) {
    const row = this.database.db
      .prepare('SELECT * FROM traces WHERE project_id = ? AND trace_id = ?')
      .get(project.id, traceId) as Record<string, string | number | null> | undefined;
    if (!row) throw ApiError.notFound('Trace 不存在');
    if (row.source !== 'elpis-agent') {
      throw ApiError.badRequest('仅 Agent 根运行可生成 Eval 预览');
    }
    if (row.parent_trace_id) {
      throw ApiError.badRequest('仅 Agent 根运行可生成 Eval 预览');
    }

    const req = parsePreview(body, traceId);
    const warnings: string[] = [];
    if (!('output' in body) || body.output === undefined) {
      warnings.push('未提供已审核输出，观测中省略 output');
    }

    const tree = new ProjectIndex(this.database.db, project.id, { roots: [traceId] }).expand(traceId);
    let steps: EvalStep[] | undefined;
    if (tree.coverage === 'missing' || tree.coverage === 'conflict') {
      warnings.push('委派证据残缺或冲突，已省略步骤观测');
    } else {
      const projected = projectSteps(tree.spans, null, warnings);
      if (projected.omit) {
        warnings.push('步骤证据不足或含未知/错配错误，已省略步骤观测');
      } else if (!projected.steps.length) {
        warnings.push('无可靠步骤证据，已省略步骤观测');
      } else if (countSteps(projected.steps) > 100 || depthOf(projected.steps) > 4) {
        throw ApiError.badRequest('投影步骤超出 Eval 限制');
      } else {
        steps = projected.steps;
      }
    }

    const observation: { caseId: string; output?: string; steps?: EvalStep[] } = { caseId: req.caseId };
    if ('output' in body && body.output !== undefined) observation.output = req.output;
    if (steps) observation.steps = steps;

    const batch = {
      schemaVersion: 1 as const,
      suite: req.suite,
      variant: req.variant,
      cases: [{ caseId: req.caseId, input: req.input, assert: req.assert }],
      observations: [observation],
    };
    const encoded = JSON.stringify(batch);
    if (Buffer.byteLength(encoded, 'utf8') > 65536) {
      throw ApiError.badRequest('Eval 批次超过 65536 字节');
    }
    return {
      batch,
      origin: {
        projectId: project.id,
        runId: traceId,
        suite: req.suite,
        variant: req.variant,
        caseId: req.caseId,
      },
      warnings,
    };
  }
}

function parsePreview(body: EvalPreviewInput, runId: string) {
  if (!isObj(body)) throw ApiError.badRequest('预览请求无效');
  rejectExtra(body, PREVIEW_KEYS, '预览请求');
  const suite = textField(body.suite, 'suite', 80);
  if (!isObj(body.variant)) throw ApiError.badRequest('variant.label 无效');
  rejectExtra(body.variant, VARIANT_KEYS, 'variant');
  const variantLabel = textField(body.variant.label, 'variant.label', 80);
  const caseId = typeof body.caseId === 'string' ? body.caseId : '';
  if (!ID_RE.test(caseId)) throw ApiError.badRequest('caseId 无效');
  if (caseId === runId) throw ApiError.badRequest('caseId 不能等于 runId');
  const input = textField(body.input, 'input', 2048);
  if (body.output !== undefined) {
    if (typeof body.output !== 'string' || body.output.length > 8192) {
      throw ApiError.badRequest('output 无效');
    }
  }
  const assert = parseAssert(body.assert);
  return {
    suite,
    variant: { label: variantLabel },
    caseId,
    input,
    output: typeof body.output === 'string' ? body.output : undefined,
    assert,
  };
}

function parseAssert(raw: unknown) {
  if (!isObj(raw)) throw ApiError.badRequest('assert 无效');
  rejectExtra(raw, ASSERT_KEYS, 'assert');
  const out: Record<string, unknown> = {};
  if (raw.stepsCalled !== undefined) out.stepsCalled = idList(raw.stepsCalled, 'stepsCalled');
  if (raw.stepsSucceeded !== undefined) out.stepsSucceeded = idList(raw.stepsSucceeded, 'stepsSucceeded');
  if (raw.outputNotEmpty !== undefined) {
    if (raw.outputNotEmpty !== true) throw ApiError.badRequest('outputNotEmpty 无效');
    out.outputNotEmpty = true;
  }
  if (raw.outputContainsAny !== undefined) {
    if (!Array.isArray(raw.outputContainsAny) || raw.outputContainsAny.length < 1 || raw.outputContainsAny.length > 16) {
      throw ApiError.badRequest('outputContainsAny 无效');
    }
    out.outputContainsAny = raw.outputContainsAny.map((v) => {
      if (typeof v !== 'string' || !v || v !== v.trim() || v.length > 128) {
        throw ApiError.badRequest('outputContainsAny 无效');
      }
      return v;
    });
  }
  if (!Object.keys(out).length) throw ApiError.badRequest('assert 至少包含一种规则');
  return out;
}

function rejectExtra(obj: Record<string, unknown>, allowed: Set<string>, name: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw ApiError.badRequest(`${name} 含未知字段`);
  }
}

function idList(raw: unknown, name: string): string[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 16) throw ApiError.badRequest(`${name} 无效`);
  return raw.map((v) => {
    if (typeof v !== 'string' || !ID_RE.test(v)) throw ApiError.badRequest(`${name} 无效`);
    return v;
  });
}

function textField(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || !v || v.length > max || v !== v.trim()) {
    throw ApiError.badRequest(`${name} 无效`);
  }
  return v;
}

function projectSteps(
  spans: StoredSpan[],
  parent: string | null,
  warnings: string[],
): { steps: EvalStep[]; omit: boolean } {
  const steps: EvalStep[] = [];
  let omit = false;
  for (const s of spans.filter((x) => x.parent_span_id === parent)) {
    if (s.type === 'plan') {
      steps.push({ type: 'plan' });
      continue;
    }
    if (s.type === 'tool' || s.type === 'skill') {
      if (!s.name || !ID_RE.test(s.name)) {
        omit = true;
        continue;
      }
      const execution = classifyExecution(s.type, s.error_code, s.error_message);
      if (execution === 'unknown') {
        omit = true;
        continue;
      }
      const step: EvalStep = { type: s.type, name: s.name };
      if (s.error_code) {
        if (!EVAL_CODES.has(s.error_code)) {
          omit = true;
          continue;
        }
        if (s.type === 'tool' && s.error_code.startsWith('SKILL_')) {
          omit = true;
          continue;
        }
        if (s.type === 'skill' && s.error_code.startsWith('TOOL_')) {
          omit = true;
          continue;
        }
        step.error = { code: s.error_code };
      } else if (s.error_message) {
        omit = true;
        continue;
      }
      steps.push(step);
      continue;
    }
    if (s.type === 'delegation') {
      const child = projectSteps(spans, s.span_id, warnings);
      if (child.omit || !child.steps.length) {
        omit = true;
        continue;
      }
      steps.push({ type: 'delegation', steps: child.steps });
      continue;
    }
    if (s.type !== 'final' && s.type !== 'observe') {
      warnings.push('已省略未知步骤类型');
    }
  }
  return { steps, omit };
}

function countSteps(steps: EvalStep[]): number {
  return steps.reduce((n, s) => n + 1 + (s.steps ? countSteps(s.steps) : 0), 0);
}

function depthOf(steps: EvalStep[], depth = 1): number {
  return steps.reduce((m, s) => Math.max(m, s.steps ? depthOf(s.steps, depth + 1) : depth), depth);
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
