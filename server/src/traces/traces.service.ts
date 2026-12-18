import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/errors.js';
import { DatabaseService } from '../db/database.service.js';
import { Project } from '../projects/projects.service.js';
import { CostResult, PricingService, UsageRow } from '../settings/pricing.service.js';

export interface TraceListQuery {
  q?: string;
  status?: string;
  source?: string;
  name?: string;
  model?: string;
  from?: number;
  to?: number;
  hasError?: boolean;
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

type Row = Record<string, string | number | null>;

const parseJson = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : undefined);

function traceSummary(r: Row) {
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
    fileName: r.file_name as string | null,
    importedAt: r.imported_at as number,
  };
}

const SUMMARY_COLUMNS = `id, trace_id, source, name, kind, status, input_preview, started_at, ended_at,
  duration_ms, input_tokens, output_tokens, total_tokens, models, span_count, error_count,
  parent_trace_id, file_name, imported_at`;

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
      where.push('EXISTS (SELECT 1 FROM spans s WHERE s.trace_pk = t.id AND s.model = ?)');
      params.push(query.model);
    }
    if (query.hasError) {
      where.push('t.error_count > 0');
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
    const total = (
      db.prepare(`SELECT COUNT(*) AS n FROM traces t WHERE ${clause}`).get(...params) as { n: number }
    ).n;
    const column = SORT_COLUMN[query.sort];
    const direction = query.order === 'asc' ? 'ASC' : 'DESC';
    const rows = db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM traces t WHERE ${clause}
          ORDER BY t.${column} IS NULL, t.${column} ${direction}, t.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, query.pageSize, (query.page - 1) * query.pageSize) as Row[];

    const costs = this.costsFor(project, rows.map((r) => r.id as number));
    return {
      items: rows.map((r) => ({ ...traceSummary(r), cost: costs.get(r.id as number)! })),
      total,
      page: query.page,
      pageSize: query.pageSize,
      currency: this.pricing.currency(),
    };
  }

  private costsFor(project: Project, tracePks: number[]): Map<number, CostResult> {
    const pricer = this.pricing.pricer(project.defaultModel);
    const usage = new Map<number, UsageRow[]>();
    if (tracePks.length) {
      const rows = this.database.db
        .prepare(
          `SELECT trace_pk, model, COALESCE(SUM(input_tokens), 0) AS i, COALESCE(SUM(output_tokens), 0) AS o,
                  COALESCE(SUM(total_tokens), 0) AS t
             FROM spans
            WHERE trace_pk IN (${tracePks.map(() => '?').join(',')}) AND total_tokens IS NOT NULL
            GROUP BY trace_pk, model`,
        )
        .all(...tracePks) as { trace_pk: number; model: string | null; i: number; o: number; t: number }[];
      for (const r of rows) {
        const list = usage.get(r.trace_pk) ?? [];
        list.push({ model: r.model, inputTokens: r.i, outputTokens: r.o, totalTokens: r.t });
        usage.set(r.trace_pk, list);
      }
    }
    return new Map(tracePks.map((pk) => [pk, pricer.cost(usage.get(pk) ?? [])]));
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
    const row = this.row(project.id, traceId);
    const pricer = this.pricing.pricer(project.defaultModel);

    const spans = (
      db.prepare('SELECT * FROM spans WHERE trace_pk = ? ORDER BY seq').all(row.id) as Row[]
    ).map((s) => {
      const hasUsage = s.total_tokens !== null;
      const cost = hasUsage
        ? pricer.cost([
            {
              model: s.model as string | null,
              inputTokens: (s.input_tokens as number | null) ?? 0,
              outputTokens: (s.output_tokens as number | null) ?? 0,
              totalTokens: s.total_tokens as number,
            },
          ])
        : null;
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
        metadata: parseJson(s.metadata) as Record<string, unknown>,
        model: s.model as string | null,
        inputTokens: s.input_tokens as number | null,
        outputTokens: s.output_tokens as number | null,
        totalTokens: s.total_tokens as number | null,
        cost,
        errorCode: s.error_code as string | null,
        errorMessage: s.error_message as string | null,
        linkedTraceId: s.linked_trace_id as string | null,
        linkedTraceAvailable: false,
      };
    });

    // delegation 指向的子运行是否已导入（已导入才能跳转）
    const linked = [...new Set(spans.map((s) => s.linkedTraceId).filter((v): v is string => !!v))];
    if (linked.length) {
      const present = new Set(
        (
          db
            .prepare(
              `SELECT trace_id FROM traces WHERE project_id = ? AND trace_id IN (${linked.map(() => '?').join(',')})`,
            )
            .all(project.id, ...linked) as { trace_id: string }[]
        ).map((r) => r.trace_id),
      );
      for (const s of spans) {
        s.linkedTraceAvailable = !!s.linkedTraceId && present.has(s.linkedTraceId);
      }
    }

    return {
      ...traceSummary(row),
      input: parseJson(row.input),
      output: parseJson(row.output),
      metadata: parseJson(row.metadata) as Record<string, unknown>,
      cost: this.costsFor(project, [row.id as number]).get(row.id as number)!,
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
      db.prepare('UPDATE traces SET parent_trace_id = NULL WHERE project_id = ? AND parent_trace_id = ?').run(
        projectId,
        traceId,
      );
    })();
  }

  /** 删除某个时间点之前的 Trace（数据保留策略的手动清理）。返回删除条数。 */
  purgeBefore(projectId: string, before: number): number {
    const db = this.database.db;
    return db.transaction(() => {
      const n = db
        .prepare('DELETE FROM traces WHERE project_id = ? AND started_at IS NOT NULL AND started_at < ?')
        .run(projectId, before).changes;
      db.prepare(
        `UPDATE traces SET parent_trace_id = NULL
          WHERE project_id = ? AND parent_trace_id IS NOT NULL
            AND parent_trace_id NOT IN (SELECT trace_id FROM traces WHERE project_id = ?)`,
      ).run(projectId, projectId);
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
      names: col('SELECT DISTINCT name AS v FROM traces WHERE project_id = ? ORDER BY name'),
      sources: col('SELECT DISTINCT source AS v FROM traces WHERE project_id = ? ORDER BY source'),
      models: col(
        'SELECT DISTINCT model AS v FROM spans WHERE project_id = ? AND model IS NOT NULL ORDER BY model',
      ),
      firstTraceAt: bounds.min,
      lastTraceAt: bounds.max,
    };
  }
}
