import type Database from 'better-sqlite3';
import { MAX_DELEGATION_DEPTH, MAX_STEPS_PER_RECORD } from '../ingest/limits.js';
import {
  classifyExecution,
  countEvidence,
  markRetries,
  mergeObserveMeta,
  splitObserveMeta,
  usageStatusOf,
  type Coverage,
} from '../ingest/evidence.js';

export interface StoredSpan {
  span_id: string;
  parent_span_id: string | null;
  seq: number;
  depth: number;
  name: string;
  type: string;
  category: string;
  status: string;
  started_at: number | null;
  ended_at: number | null;
  duration_ms: number | null;
  elapsed_ms: number | null;
  timing: string;
  input: string | null;
  output: string | null;
  metadata: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  error_code: string | null;
  error_message: string | null;
  linked_trace_id: string | null;
}

export interface TraceHead {
  id: number;
  trace_id: string;
  source: string;
  metadata: string;
  parent_trace_id?: string | null;
}

export interface TreeResult {
  spans: StoredSpan[];
  coverage: Coverage;
}

export interface RootRollup {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  models: string[];
  errorCount: number;
  executionErrors: number;
  blockedSteps: number;
  retries: number;
  coverage: Coverage;
  usageStatus: 'complete' | 'partial' | 'unknown';
  usage: { model: string | null; inputTokens: number | null; outputTokens: number | null; totalTokens: number }[];
}

const RANK: Record<Coverage, number> = { complete: 0, missing: 1, conflict: 2 };

function worse(a: Coverage, b: Coverage): Coverage {
  return RANK[a] >= RANK[b] ? a : b;
}

export function fingerprint(spans: StoredSpan[]): string {
  return JSON.stringify(
    spans.map((s) => [
      s.type,
      s.name,
      s.error_code,
      s.model,
      s.input_tokens,
      s.output_tokens,
      s.total_tokens,
      s.linked_trace_id,
    ]),
  );
}

const SPAN_CORE = `s.span_id, s.parent_span_id, s.seq, s.depth, s.name, s.type, s.category, s.status,
  s.started_at, s.ended_at, s.duration_ms, s.elapsed_ms, s.timing, s.model,
  s.input_tokens, s.output_tokens, s.total_tokens, s.error_code, s.error_message, s.linked_trace_id`;

export interface ProjectIndexOptions {
  payloads?: boolean;
  roots?: string[];
}

/** 一次加载项目 Agent 图与所需 spans；默认不取 input/output 等大字段。 */
export class ProjectIndex {
  readonly heads = new Map<string, TraceHead>();
  readonly spansByTrace = new Map<string, StoredSpan[]>();
  readonly parentCandidates = new Map<string, Set<string>>();
  readonly conflictIds = new Set<string>();
  readonly present = new Set<string>();

  constructor(
    readonly db: Database.Database,
    readonly projectId: string,
    options: ProjectIndexOptions = {},
  ) {
    const traces = db
      .prepare(
        `SELECT id, trace_id, source, metadata, parent_trace_id FROM traces
          WHERE project_id = ? AND source = 'elpis-agent'`,
      )
      .all(projectId) as TraceHead[];
    for (const t of traces) {
      this.heads.set(t.trace_id, t);
      this.present.add(t.trace_id);
    }
    const spans = db
      .prepare(
        `SELECT t.trace_id AS owner, ${SPAN_CORE} FROM spans s JOIN traces t ON t.id = s.trace_pk
          WHERE t.project_id = ? AND t.source = 'elpis-agent' ORDER BY t.trace_id, s.seq`,
      )
      .all(projectId) as (StoredSpan & { owner: string })[];
    for (const s of spans) {
      s.input = null;
      s.output = null;
      s.metadata = '{}';
    }
    const spanMap = new Map<string, StoredSpan & { owner: string }>();
    for (const s of spans) {
      const list = this.spansByTrace.get(s.owner) ?? [];
      list.push(s);
      this.spansByTrace.set(s.owner, list);
      spanMap.set(`${s.owner}\0${s.span_id}`, s);
    }
    for (const s of spans) {
      if (s.type !== 'delegation' || !s.linked_trace_id) continue;
      const parentRun = actualParent(s, spanMap);
      if (!parentRun) continue;
      if (parentRun === s.linked_trace_id) {
        this.conflictIds.add(s.owner);
        this.conflictIds.add(s.linked_trace_id);
        continue;
      }
      const set = this.parentCandidates.get(s.linked_trace_id) ?? new Set<string>();
      set.add(parentRun);
      this.parentCandidates.set(s.linked_trace_id, set);
    }
    for (const [child, owners] of this.parentCandidates) {
      if (owners.size > 1) {
        this.conflictIds.add(child);
        for (const p of owners) this.conflictIds.add(p);
      }
    }
    for (const t of traces) {
      const seen = new Set<string>();
      let cur: string | null = t.trace_id;
      const parentOf = (id: string) => {
        const owners = this.parentCandidates.get(id);
        return owners && owners.size === 1 ? [...owners][0]! : null;
      };
      while (cur) {
        if (seen.has(cur)) {
          for (const id of seen) this.conflictIds.add(id);
          break;
        }
        seen.add(cur);
        cur = parentOf(cur);
      }
    }
    if (options.payloads) {
      this.hydratePayloads(options.roots);
    }
  }

  private hydratePayloads(roots?: string[]): void {
    const ids = roots?.length ? [...this.reachable(roots)] : [...this.heads.keys()];
    if (!ids.length) return;
    const placeholders = ids.map(() => '?').join(',');
    const rows = this.db
      .prepare(
        `SELECT t.trace_id AS owner, s.span_id, s.input, s.output, s.metadata
           FROM spans s JOIN traces t ON t.id = s.trace_pk
          WHERE t.project_id = ? AND t.source = 'elpis-agent' AND t.trace_id IN (${placeholders})`,
      )
      .all(this.projectId, ...ids) as {
      owner: string;
      span_id: string;
      input: string | null;
      output: string | null;
      metadata: string;
    }[];
    const byKey = new Map(rows.map((r) => [`${r.owner}\0${r.span_id}`, r]));
    for (const id of ids) {
      for (const span of this.spansByTrace.get(id) ?? []) {
        const hit = byKey.get(`${id}\0${span.span_id}`);
        if (!hit) continue;
        span.input = hit.input;
        span.output = hit.output;
        span.metadata = hit.metadata;
      }
    }
  }

  private reachable(roots: string[]): Set<string> {
    const out = new Set<string>();
    const stack = [...roots];
    while (stack.length) {
      const id = stack.pop()!;
      if (out.has(id) || !this.heads.has(id)) continue;
      out.add(id);
      for (const span of this.spansByTrace.get(id) ?? []) {
        if (span.linked_trace_id) stack.push(span.linked_trace_id);
      }
    }
    return out;
  }

  isAmbiguous(childId: string | null): boolean {
    if (!childId) return false;
    if (this.conflictIds.has(childId)) return true;
    return (this.parentCandidates.get(childId)?.size ?? 0) > 1;
  }

  expand(traceId: string): TreeResult {
    const head = this.heads.get(traceId);
    if (!head) return { spans: [], coverage: 'complete' };
    const billed = new Set<string>();
    const result = this.walkFile(traceId, 1, { steps: 0 }, billed, new Set());
    return result;
  }

  rollup(traceId: string): RootRollup {
    const { spans, coverage } = this.expand(traceId);
    const usage = spans
      .filter((s) => s.type !== 'delegation' && s.total_tokens !== null)
      .map((s) => ({
        model: s.model,
        inputTokens: s.input_tokens,
        outputTokens: s.output_tokens,
        totalTokens: s.total_tokens!,
      }));
    const withUsage = usage.length > 0;
    const splitSum = (pick: (u: (typeof usage)[number]) => number | null): number | null => {
      if (!withUsage) return null;
      if (usage.some((u) => pick(u) === null)) return null;
      return usage.reduce((n, u) => n + pick(u)!, 0);
    };
    const marked = spans.map((s) => ({
      spanId: s.span_id,
      parentSpanId: s.parent_span_id,
      type: s.type,
      name: s.name,
      linkedTraceId: s.linked_trace_id,
      execution: classifyExecution(s.type, s.error_code, s.error_message),
    }));
    markRetries(marked, traceId);
    const counted = countEvidence(marked);
    return {
      inputTokens: splitSum((u) => u.inputTokens),
      outputTokens: splitSum((u) => u.outputTokens),
      totalTokens: withUsage ? usage.reduce((n, u) => n + u.totalTokens, 0) : null,
      models: [...new Set(spans.map((s) => s.model).filter((m): m is string => !!m))],
      errorCount: spans.filter((s) => s.status === 'error').length,
      executionErrors: counted.executionErrors,
      blockedSteps: counted.blockedSteps,
      retries: counted.retries,
      coverage,
      usageStatus: usageStatusOf(
        spans.map((s) => ({
          type: s.type,
          totalTokens: s.total_tokens,
          inputTokens: s.input_tokens,
          outputTokens: s.output_tokens,
        })),
      ),
      usage,
    };
  }

  private walkFile(
    traceId: string,
    depth: number,
    budget: { steps: number },
    billed: Set<string>,
    stack: Set<string>,
  ): TreeResult {
    if (stack.has(traceId) || depth > MAX_DELEGATION_DEPTH) {
      return { spans: [], coverage: 'conflict' };
    }
    if (billed.has(traceId)) {
      return { spans: [], coverage: 'complete' };
    }
    billed.add(traceId);
    stack.add(traceId);
    const stored = this.spansByTrace.get(traceId) ?? [];
    const byParent = new Map<string | null, StoredSpan[]>();
    for (const s of stored) {
      const list = byParent.get(s.parent_span_id) ?? [];
      list.push(s);
      byParent.set(s.parent_span_id, list);
    }
    const out: StoredSpan[] = [];
    let coverage: Coverage = this.conflictIds.has(traceId) ? 'conflict' : 'complete';

    const walk = (parent: string | null, level: number, prefix: string) => {
      for (const raw of byParent.get(parent) ?? []) {
        if (budget.steps >= MAX_STEPS_PER_RECORD) {
          coverage = worse(coverage, 'missing');
          return;
        }
        budget.steps += 1;
        const span: StoredSpan = prefix
          ? {
              ...raw,
              span_id: `${prefix}/${raw.span_id}`,
              parent_span_id: raw.parent_span_id ? `${prefix}/${raw.parent_span_id}` : prefix,
              depth: raw.depth + prefix.split('/').length,
            }
          : raw;
        out.push(span);
        if (raw.type !== 'delegation') {
          walk(raw.span_id, level, prefix);
          continue;
        }
        const nested = byParent.get(raw.span_id) ?? [];
        const childId = raw.linked_trace_id;
        if (this.isAmbiguous(childId)) {
          coverage = worse(coverage, 'conflict');
          continue;
        }
        if (childId && billed.has(childId)) {
          continue;
        }
        if (nested.length) {
          const child = childId ? this.heads.get(childId) : undefined;
          if (child) {
            const childAll = this.spansByTrace.get(child.trace_id) ?? [];
            const nestedAll = collectSubtree(stored, raw.span_id);
            if (childAll.length && fingerprint(nestedAll) !== fingerprint(childAll)) {
              coverage = worse(coverage, 'conflict');
            }
          }
          if (childId) billed.add(childId);
          walk(raw.span_id, level + 1, prefix);
          continue;
        }
        if (!childId) {
          coverage = worse(coverage, 'missing');
          continue;
        }
        const child = this.heads.get(childId);
        if (!child) {
          coverage = worse(coverage, 'missing');
          continue;
        }
        if (level >= MAX_DELEGATION_DEPTH) {
          coverage = worse(coverage, 'missing');
          continue;
        }
        const filled = this.walkFile(childId, level + 1, budget, billed, stack);
        coverage = worse(coverage, filled.coverage);
        for (const c of filled.spans) {
          out.push({
            ...c,
            span_id: `${span.span_id}/${c.span_id}`,
            parent_span_id: c.parent_span_id ? `${span.span_id}/${c.parent_span_id}` : span.span_id,
            depth: span.depth + 1 + c.depth,
          });
        }
      }
    };
    walk(null, depth, '');
    stack.delete(traceId);
    return { spans: out.map((s, i) => ({ ...s, seq: i })), coverage };
  }
}

function collectSubtree(spans: StoredSpan[], rootId: string): StoredSpan[] {
  const byParent = new Map<string | null, StoredSpan[]>();
  for (const s of spans) {
    const list = byParent.get(s.parent_span_id) ?? [];
    list.push(s);
    byParent.set(s.parent_span_id, list);
  }
  const out: StoredSpan[] = [];
  const walk = (parent: string) => {
    for (const s of byParent.get(parent) ?? []) {
      out.push(s);
      walk(s.span_id);
    }
  };
  walk(rootId);
  return out;
}

function actualParent(
  span: StoredSpan & { owner: string },
  spanMap: Map<string, StoredSpan & { owner: string }>,
): string | null {
  if (span.depth === 0 || !span.parent_span_id) return span.owner;
  let parentId: string | null = span.parent_span_id;
  while (parentId) {
    const parent = spanMap.get(`${span.owner}\0${parentId}`);
    if (!parent) return span.owner;
    if (parent.type === 'delegation' && parent.linked_trace_id) return parent.linked_trace_id;
    parentId = parent.parent_span_id;
  }
  return span.owner;
}

/** 事务内把有效根树派生汇总写回 traces，不改 raw / 原始 spans / 时间。未变化的行不重写。 */
export function persistDerivedRollups(db: Database.Database, projectId: string): void {
  const index = new ProjectIndex(db, projectId);
  const current = db.prepare(
    `SELECT input_tokens, output_tokens, total_tokens, models, error_count, metadata FROM traces WHERE id = ?`,
  );
  const update = db.prepare(
    `UPDATE traces SET input_tokens = ?, output_tokens = ?, total_tokens = ?, models = ?,
                       error_count = ?, metadata = ? WHERE id = ?`,
  );
  for (const head of index.heads.values()) {
    const roll = index.rollup(head.trace_id);
    const packed = splitObserveMeta(safeMeta(head.metadata));
    const metadata = JSON.stringify(
      mergeObserveMeta(packed.metadata, {
        ...packed.observe,
        coverage: roll.coverage,
        usageStatus: roll.usageStatus,
        executionErrors: roll.executionErrors,
        blockedSteps: roll.blockedSteps,
        retries: roll.retries,
      }),
    );
    const models = JSON.stringify(roll.models);
    const row = current.get(head.id) as {
      input_tokens: number | null;
      output_tokens: number | null;
      total_tokens: number | null;
      models: string;
      error_count: number;
      metadata: string;
    };
    if (
      row.input_tokens === roll.inputTokens &&
      row.output_tokens === roll.outputTokens &&
      row.total_tokens === roll.totalTokens &&
      row.models === models &&
      row.error_count === roll.errorCount &&
      row.metadata === metadata
    ) {
      continue;
    }
    update.run(
      roll.inputTokens,
      roll.outputTokens,
      roll.totalTokens,
      models,
      roll.errorCount,
      metadata,
      head.id,
    );
    head.metadata = metadata;
  }
}

function safeMeta(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}
