import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { DatabaseService } from '../db/database.service.js';
import {
  classifyExecution,
  countEvidence,
  markRetries,
  projectSandbox,
  splitObserveMeta,
  usageStatusOf,
  type Coverage,
  type UsageStatus,
} from '../ingest/evidence.js';
import { rebuildAgentGraph } from '../ingest/relations.js';
import { Project } from '../projects/projects.service.js';
import { CostResult, PricingService, UsageRow } from '../settings/pricing.service.js';
import { ProjectIndex, type StoredSpan } from './tree.js';

export interface TraceListQuery {
  q?: string;
  status?: string;
  source?: string;
  name?: string;
  model?: string;
  from?: number;
  to?: number;
  hasError?: boolean;
  hasExecutionError?: boolean;
  hasOutput?: boolean;
  includeChildren?: boolean;
  sort: 'startedAt' | 'durationMs' | 'totalTokens';
  order: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

const SORT_COLUMN: Record<TraceListQuery['sort'], string> = {
  startedAt: 'started_at',
  durationMs: 'duration_ms',
  totalTokens: 'total_tokens',
};

type Row = Record<string, string | number | boolean | null | undefined>;

const parseJson = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : undefined);

function parentAvailable(row: Row, present: Set<string>): boolean | undefined {
  const parent = row.parent_trace_id as string | null;
  if (!parent) return undefined;
  return row.source === 'elpis-agent' && present.has(parent);
}

function overlayRoot(index: ProjectIndex, row: Row): Row {
  if (row.source !== 'elpis-agent') return row;
  const roll = index.rollup(row.trace_id as string);
  const packed = splitObserveMeta(
    typeof row.metadata === 'string' ? (JSON.parse(row.metadata) as Record<string, unknown>) : {},
  );
  return {
    ...row,
    input_tokens: roll.inputTokens,
    output_tokens: roll.outputTokens,
    total_tokens: roll.totalTokens,
    models: JSON.stringify(roll.models),
    error_count: roll.errorCount,
    execution_errors: roll.executionErrors,
    blocked_steps: roll.blockedSteps,
    retries: roll.retries,
    usage_status: roll.usageStatus,
    metadata: JSON.stringify({
      ...packed.metadata,
      _observe: { ...packed.observe, coverage: roll.coverage, usageStatus: roll.usageStatus },
    }),
  };
}

function traceSummary(r: Row) {
  const meta = splitObserveMeta(
    typeof r.metadata === 'string' ? (JSON.parse(r.metadata) as Record<string, unknown>) : {},
  );
  return {
    traceId: r.trace_id as string,
    source: r.source as string,
    name: r.name as string,
    kind: r.kind as string | null,
    status: r.status as string,
    inputPreview: r.input_preview as string,
    startedAt: r.started_at as number | null,
    endedAt: r.ended_at as number | null,
    durationMs: r.duration_ms as number | null,
    inputTokens: r.input_tokens as number | null,
    outputTokens: r.output_tokens as number | null,
    totalTokens: r.total_tokens as number | null,
    models: JSON.parse(r.models as string) as string[],
    spanCount: r.span_count as number,
    errorCount: r.error_count as number,
    parentTraceId: r.parent_trace_id as string | null,
    parentTraceAvailable: r.parent_trace_available === undefined
      ? undefined
      : Boolean(r.parent_trace_available),
    fileName: r.file_name as string | null,
    importedAt: r.imported_at as number,
    hasOutput: r.output !== null && r.output !== undefined,
    executionErrors: (r.execution_errors as number | undefined) ?? meta.observe.executionErrors ?? 0,
    blockedSteps: (r.blocked_steps as number | undefined) ?? meta.observe.blockedSteps ?? 0,
    retries: (r.retries as number | undefined) ?? meta.observe.retries ?? 0,
    coverage: (meta.observe.coverage ?? 'complete') as Coverage,
    usageStatus: ((r.usage_status as UsageStatus | undefined) ??
      meta.observe.usageStatus ??
      (r.total_tokens === null ? 'unknown' : 'complete')) as UsageStatus,
  };
}

const SUMMARY_COLUMNS = `t.id, t.trace_id, t.source, t.name, t.kind, t.status, t.input_preview, t.started_at, t.ended_at,
  t.duration_ms, t.input_tokens, t.output_tokens, t.total_tokens, t.models, t.span_count, t.error_count,
  t.parent_trace_id, t.file_name, t.imported_at, t.output, t.metadata`;

@Injectable()
export class TracesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly pricing: PricingService,
  ) {}

  list(project: Project, query: TraceListQuery) {
    const where: string[] = ['t.project_id = ?'];
    const params: (string | number)[] = [project.id];

    if (!query.includeChildren) {
      where.push('t.parent_trace_id IS NULL');
    }
    if (query.q) {
      const like = `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(
        "(t.trace_id LIKE ? ESCAPE '\\' OR t.name LIKE ? ESCAPE '\\' OR t.input_preview LIKE ? ESCAPE '\\')",
      );
      params.push(like, like, like);
    }
    if (query.status) {
      where.push('t.status = ?');
      params.push(query.status);
    }
    if (query.source) {
      where.push('t.source = ?');
      params.push(query.source);
    }
    if (query.name) {
      where.push('t.name = ?');
      params.push(query.name);
    }
    if (query.model) {
      where.push('EXISTS (SELECT 1 FROM json_each(t.models) je WHERE je.value = ?)');
      params.push(query.model);
    }
    if (query.hasError) {
      where.push('t.error_count > 0');
    }
    if (query.hasExecutionError) {
      where.push(`COALESCE(CAST(json_extract(t.metadata, '$._observe.executionErrors') AS INTEGER), 0) > 0`);
    }
    if (query.hasOutput) {
      where.push(`t.source = 'elpis-agent' AND t.output IS NOT NULL`);
    }
    if (query.from !== undefined) {
      where.push('t.started_at >= ?');
      params.push(query.from);
    }
    if (query.to !== undefined) {
      where.push('t.started_at <= ?');
      params.push(query.to);
    }

    const db = this.database.db;
    const clause = where.join(' AND ');
    const column = SORT_COLUMN[query.sort];
    const direction = query.order === 'asc' ? 'ASC' : 'DESC';
    const total = (
      db.prepare(`SELECT COUNT(*) AS n FROM traces t WHERE ${clause}`).get(...params) as { n: number }
    ).n;
    const pageRows = db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM traces t WHERE ${clause}
          ORDER BY t.${column} IS NULL, t.${column} ${direction}, t.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, query.pageSize, (query.page - 1) * query.pageSize) as Row[];

    const roots = pageRows.filter((r) => r.source === 'elpis-agent').map((r) => r.trace_id as string);
    const index = roots.length ? new ProjectIndex(db, project.id, { roots }) : null;
    const costs = this.costsFor(project, index, pageRows);
    const present = new Set(
      (db.prepare(`SELECT trace_id FROM traces WHERE project_id = ? AND source = 'elpis-agent'`).all(project.id) as {
        trace_id: string;
      }[]).map((r) => r.trace_id),
    );
    return {
      items: pageRows.map((r) => ({
        ...traceSummary({
          ...r,
          parent_trace_available: parentAvailable(r, present),
        }),
        cost: costs.get(r.id as number)!,
      })),
      total,
      page: query.page,
      pageSize: query.pageSize,
      currency: this.pricing.currency(),
    };
  }

  private usageRows(index: ProjectIndex | null, row: Row): UsageRow[] {
    if (row.source === 'elpis-agent') {
      return index!.rollup(row.trace_id as string).usage;
    }
    const spans = this.database.db
      .prepare(
        `SELECT model, input_tokens, output_tokens, total_tokens FROM spans
          WHERE trace_pk = ? AND total_tokens IS NOT NULL AND type != 'delegation'`,
      )
      .all(row.id) as { model: string | null; input_tokens: number | null; output_tokens: number | null; total_tokens: number }[];
    return spans.map((s) => ({
      model: s.model,
      inputTokens: s.input_tokens,
      outputTokens: s.output_tokens,
      totalTokens: s.total_tokens,
    }));
  }

  private costsFor(project: Project, index: ProjectIndex | null, rows: Row[]): Map<number, CostResult> {
    const pricer = this.pricing.pricer(project.defaultModel);
    return new Map(rows.map((r) => [r.id as number, pricer.cost(this.usageRows(index, r))]));
  }

  private spansForEvidence(index: ProjectIndex, row: Row): StoredSpan[] {
    if (row.source === 'elpis-agent') {
      return index.expand(row.trace_id as string).spans;
    }
    return this.database.db
      .prepare('SELECT * FROM spans WHERE trace_pk = ? ORDER BY seq')
      .all(row.id) as StoredSpan[];
  }

  private evidenceFor(
    index: ProjectIndex,
    rows: Row[],
  ): Map<number, { execution_errors: number; blocked_steps: number; retries: number; usage_status: UsageStatus }> {
    const out = new Map<number, { execution_errors: number; blocked_steps: number; retries: number; usage_status: UsageStatus }>();
    for (const row of rows) {
      const stored = this.spansForEvidence(index, row);
      const spans = stored.map((s) => ({
        spanId: s.span_id,
        parentSpanId: s.parent_span_id,
        type: s.type,
        name: s.name,
        linkedTraceId: s.linked_trace_id,
        execution: classifyExecution(s.type, s.error_code, s.error_message),
      }));
      markRetries(spans, row.trace_id as string);
      const counted = countEvidence(spans);
      const usage = usageStatusOf(
        stored.map((s) => ({
          type: s.type,
          totalTokens: s.total_tokens,
          inputTokens: s.input_tokens,
          outputTokens: s.output_tokens,
        })),
      );
      out.set(row.id as number, {
        execution_errors: counted.executionErrors,
        blocked_steps: counted.blockedSteps,
        retries: counted.retries,
        usage_status: usage,
      });
    }
    return out;
  }

  private row(projectId: string, traceId: string): Row {
    const row = this.database.db
      .prepare('SELECT * FROM traces WHERE project_id = ? AND trace_id = ?')
      .get(projectId, traceId) as Row | undefined;
    if (!row) {
      throw ApiError.notFound('Trace 不存在');
    }
    return row;
  }

  detail(project: Project, traceId: string) {
    const db = this.database.db;
    const rawRow = this.row(project.id, traceId);
    const index = new ProjectIndex(db, project.id, {
      payloads: true,
      roots: rawRow.source === 'elpis-agent' ? [traceId] : [],
    });
    const row = overlayRoot(index, rawRow);
    const pricer = this.pricing.pricer(project.defaultModel);
    const storedSpans = this.spansForEvidence(index, row);
    const spans = storedSpans.map((s) => {
      const hasUsage = s.total_tokens !== null;
      const cost = hasUsage
        ? pricer.cost([
            {
              model: s.model as string | null,
              inputTokens: s.input_tokens as number | null,
              outputTokens: s.output_tokens as number | null,
              totalTokens: s.total_tokens as number,
            },
          ])
        : null;
      const rawMeta = (typeof s.metadata === 'string' ? parseJson(s.metadata) : s.metadata) as Record<string, unknown> ?? {};
      const { metadata, observe } = splitObserveMeta(rawMeta);
      const sandbox = projectSandbox(metadata.sandbox);
      const execution = classifyExecution(
        s.type as string,
        s.error_code as string | null,
        s.error_message as string | null,
      );
      return {
        spanId: s.span_id as string,
        parentSpanId: s.parent_span_id as string | null,
        seq: s.seq as number,
        depth: s.depth as number,
        name: s.name as string,
        type: s.type as string,
        category: s.category as string,
        status: s.status as string,
        startedAt: s.started_at as number | null,
        endedAt: s.ended_at as number | null,
        durationMs: s.duration_ms as number | null,
        elapsedMs: s.elapsed_ms as number | null,
        timing: s.timing as string,
        input: parseJson(s.input),
        output: parseJson(s.output),
        metadata,
        model: s.model as string | null,
        inputTokens: s.input_tokens as number | null,
        outputTokens: s.output_tokens as number | null,
        totalTokens: s.total_tokens as number | null,
        cost,
        errorCode: s.error_code as string | null,
        errorMessage: s.error_message as string | null,
        linkedTraceId: s.linked_trace_id as string | null,
        linkedTraceAvailable: false,
        ...(execution ? { execution } : {}),
        ...(s.type === 'tool' && metadata.source === 'mcp' ? { mcp: true } : {}),
        ...(sandbox ? { sandbox } : {}),
        ...((observe as { ambiguousTiming?: boolean }).ambiguousTiming ? { ambiguousTiming: true } : {}),
      };
    });
    markRetries(spans, row.trace_id as string);

    const present = index.present;
    for (const s of spans) {
      s.linkedTraceAvailable = !!s.linkedTraceId && present.has(s.linkedTraceId);
    }

    const evidence = this.evidenceFor(index, [row]).get(row.id as number)!;
    const packed = splitObserveMeta((parseJson(row.metadata) as Record<string, unknown>) ?? {});
    const expanded = row.source === 'elpis-agent' ? index.expand(row.trace_id as string) : null;
    return {
      ...traceSummary({
        ...row,
        ...evidence,
        parent_trace_available: parentAvailable(row, present),
        ...(expanded ? { metadata: row.metadata } : {}),
      }),
      coverage: (expanded?.coverage ?? packed.observe.coverage ?? 'complete') as Coverage,
      input: parseJson(row.input),
      output: parseJson(row.output),
      metadata: packed.metadata,
      ...(packed.observe.timingMode ? { timingMode: packed.observe.timingMode } : {}),
      cost: this.costsFor(project, index, [row]).get(row.id as number)!,
      currency: this.pricing.currency(),
      defaultModel: project.defaultModel,
      spans,
    };
  }

  raw(projectId: string, traceId: string): string {
    return this.row(projectId, traceId).raw as string;
  }

  remove(projectId: string, traceId: string): void {
    const row = this.row(projectId, traceId);
    const db = this.database.db;
    db.transaction(() => {
      db.prepare('DELETE FROM traces WHERE id = ?').run(row.id);
      rebuildAgentGraph(db, projectId);
    })();
  }

  /** 删除某个时间点之前的 Trace（数据保留策略的手动清理）。返回删除条数。 */
  purgeBefore(projectId: string, before: number): number {
    const db = this.database.db;
    return db.transaction(() => {
      const n = db
        .prepare('DELETE FROM traces WHERE project_id = ? AND started_at IS NOT NULL AND started_at < ?')
        .run(projectId, before).changes;
      rebuildAgentGraph(db, projectId);
      return n;
    })();
  }

  purgeAll(projectId: string): number {
    const db = this.database.db;
    return db.transaction(() => {
      const n = db.prepare('DELETE FROM traces WHERE project_id = ?').run(projectId).changes;
      db.prepare('DELETE FROM uploads WHERE project_id = ?').run(projectId);
      return n;
    })();
  }

  /** 列表筛选项：项目内实际出现过的名称、模型、来源，以及数据的时间范围。 */
  filters(projectId: string) {
    const db = this.database.db;
    const col = (sql: string) => (db.prepare(sql).all(projectId) as { v: string }[]).map((r) => r.v);
    const bounds = db
      .prepare('SELECT MIN(started_at) AS min, MAX(started_at) AS max FROM traces WHERE project_id = ?')
      .get(projectId) as { min: number | null; max: number | null };
    return {
      names: col(
        'SELECT DISTINCT name AS v FROM traces WHERE project_id = ? AND parent_trace_id IS NULL ORDER BY name',
      ),
      sources: col('SELECT DISTINCT source AS v FROM traces WHERE project_id = ? ORDER BY source'),
      models: col(
        'SELECT DISTINCT model AS v FROM spans WHERE project_id = ? AND model IS NOT NULL ORDER BY model',
      ),
      firstTraceAt: bounds.min,
      lastTraceAt: bounds.max,
    };
  }
}
