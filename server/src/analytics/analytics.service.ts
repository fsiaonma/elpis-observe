import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service.js';
import { Project } from '../projects/projects.service.js';
import { extractSpanHits, hasControlChars } from '../rag/hits.js';
import { CostResult, Pricer, PricingService, UsageRow } from '../settings/pricing.service.js';

export interface AnalyticsQuery {
  from?: number;
  to?: number;
  /** 客户端时区相对 UTC 的偏移（分钟，东区为正），用于按本地日/小时对齐分桶。 */
  tzOffsetMinutes: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 最近邻法分位数；输入必须已升序排列。 */
export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) {
    return null;
  }
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
}

export function bucketSizeFor(spanMs: number): number {
  if (spanMs <= 2 * HOUR) return 5 * MINUTE;
  if (spanMs <= 2 * DAY) return HOUR;
  if (spanMs <= 120 * DAY) return DAY;
  return 7 * DAY;
}

const avg = (values: number[]): number | null =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

interface TraceRow {
  id: number;
  trace_id: string;
  name: string;
  kind: string | null;
  source: string;
  status: string;
  input_preview: string;
  started_at: number | null;
  duration_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  error_count: number;
}

interface UsageAgg {
  trace_pk: number;
  model: string | null;
  calls: number;
  i: number;
  o: number;
  t: number;
}

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly pricing: PricingService,
  ) {}

  /**
   * 统计口径：
   *  - 「请求」= 根 Trace（被 delegation 委派出来的子运行已包含在父运行里，不重复计数）；
   *  - Token / 成本按 Span 上采集到的用量汇总；
   *  - 所有数值都由已导入的 Trace / Span 实时计算。
   */
  overview(project: Project, query: AnalyticsQuery) {
    const db = this.database.db;
    const pricer = this.pricing.pricer(project.defaultModel);

    const where = ['t.project_id = ?', 't.parent_trace_id IS NULL'];
    const params: (string | number)[] = [project.id];
    if (query.from !== undefined) {
      where.push('t.started_at >= ?');
      params.push(query.from);
    }
    if (query.to !== undefined) {
      where.push('t.started_at <= ?');
      params.push(query.to);
    }
    const clause = where.join(' AND ');

    const traces = db
      .prepare(
        `SELECT id, trace_id, name, kind, source, status, input_preview, started_at, duration_ms,
                input_tokens, output_tokens, total_tokens, error_count
           FROM traces t WHERE ${clause}`,
      )
      .all(...params) as TraceRow[];

    const usage = db
      .prepare(
        `SELECT s.trace_pk, s.model, COUNT(*) AS calls,
                COALESCE(SUM(s.input_tokens), 0) AS i, COALESCE(SUM(s.output_tokens), 0) AS o,
                COALESCE(SUM(s.total_tokens), 0) AS t
           FROM spans s JOIN traces t ON t.id = s.trace_pk
          WHERE ${clause} AND s.total_tokens IS NOT NULL
          GROUP BY s.trace_pk, s.model`,
      )
      .all(...params) as UsageAgg[];
    const usageByTrace = new Map<number, UsageRow[]>();
    for (const u of usage) {
      const list = usageByTrace.get(u.trace_pk) ?? [];
      list.push({ model: u.model, inputTokens: u.i, outputTokens: u.o, totalTokens: u.t });
      usageByTrace.set(u.trace_pk, list);
    }

    // ---- 汇总 -------------------------------------------------------------
    const total = traces.length;
    const countStatus = (s: string) => traces.filter((t) => t.status === s).length;
    const success = countStatus('success');
    const error = countStatus('error');
    const incomplete = countStatus('incomplete');
    const blocked = countStatus('blocked');
    const durations = traces
      .map((t) => t.duration_ms)
      .filter((d): d is number => d !== null)
      .sort((a, b) => a - b);
    const tracesWithUsage = traces.filter((t) => t.total_tokens !== null);
    const sumTokens = (pick: (t: TraceRow) => number | null) =>
      tracesWithUsage.length ? tracesWithUsage.reduce((n, t) => n + (pick(t) ?? 0), 0) : null;
    const allUsage: UsageRow[] = usage.map((u) => ({
      model: u.model,
      inputTokens: u.i,
      outputTokens: u.o,
      totalTokens: u.t,
    }));
    const cost = pricer.cost(allUsage);
    const rate = (n: number) => (total ? n / total : null);

    const summary = {
      totalRequests: total,
      successCount: success,
      errorCount: error,
      incompleteCount: incomplete,
      blockedCount: blocked,
      successRate: rate(success),
      errorRate: rate(error),
      incompleteRate: rate(incomplete),
      avgLatencyMs: avg(durations),
      p50LatencyMs: percentile(durations, 50),
      p95LatencyMs: percentile(durations, 95),
      p99LatencyMs: percentile(durations, 99),
      maxLatencyMs: durations.length ? durations[durations.length - 1]! : null,
      inputTokens: sumTokens((t) => t.input_tokens),
      outputTokens: sumTokens((t) => t.output_tokens),
      totalTokens: sumTokens((t) => t.total_tokens),
      tracesWithUsage: tracesWithUsage.length,
      cost,
      avgCostPerRequest: this.avgCost(traces, usageByTrace, pricer),
      tracesWithStepErrors: traces.filter((t) => t.error_count > 0).length,
      stepErrorCount: traces.reduce((n, t) => n + t.error_count, 0),
    };

    return {
      range: this.range(traces, query),
      currency: this.pricing.currency(),
      defaultModel: project.defaultModel,
      summary,
      series: this.series(traces, usageByTrace, pricer, query),
      models: this.models(usage, pricer),
      spanCategories: this.spanCategories(clause, params),
      slowest: [...traces]
        .filter((t) => t.duration_ms !== null)
        .sort((a, b) => b.duration_ms! - a.duration_ms!)
        .slice(0, 10)
        .map((t) => ({
          traceId: t.trace_id,
          name: t.name,
          status: t.status,
          inputPreview: t.input_preview,
          startedAt: t.started_at,
          durationMs: t.duration_ms,
          totalTokens: t.total_tokens,
        })),
      errors: this.errors(clause, params),
      names: this.names(traces),
      rag: this.rag(project, traces, clause, params),
    };
  }

  /** 多知识库横向对比：配置快照 + 文档/分块摘要 + 检索/延迟指标。 */
  compare(kbs: Project[], query: AnalyticsQuery) {
    const db = this.database.db;
    return kbs.map((kb) => {
      const ov = this.overview(kb, query);
      const doc = db
        .prepare('SELECT COUNT(*) AS total, SUM(status = \'failed\') AS failed FROM documents WHERE project_id = ?')
        .get(kb.id) as { total: number; failed: number | null };
      const chunk = db
        .prepare('SELECT COUNT(*) AS total, SUM(has_control_chars = 1) AS dirty FROM chunks WHERE project_id = ?')
        .get(kb.id) as { total: number; dirty: number | null };
      const totalChunks = chunk.total ?? 0;
      let coverageRate: number | null = null;
      if (totalChunks > 0) {
        const hitSet = new Set<string>();
        const spans = db
          .prepare(
            `SELECT output FROM spans WHERE project_id = ? AND category IN ('retrieval', 'rerank')`,
          )
          .all(kb.id) as { output: string | null }[];
        for (const s of spans) {
          for (const h of extractSpanHits(s.output) ?? []) {
            if (h.chunkId) hitSet.add(h.chunkId);
          }
        }
        coverageRate = hitSet.size / totalChunks;
      }
      return {
        id: kb.id,
        kbId: kb.kbId,
        name: kb.name,
        description: kb.description,
        status: kb.status,
        config: kb.config,
        lastSyncedAt: kb.lastSyncedAt,
        documents: {
          documentCount: doc.total ?? 0,
          failedDocumentCount: doc.failed ?? 0,
          chunkCount: totalChunks,
          dirtyChunks: chunk.dirty ?? 0,
          coverageRate,
        },
        metrics: {
          totalRequests: ov.summary.totalRequests,
          chatCount: ov.rag.chatCount,
          retrievalCount: ov.rag.retrievalCount,
          successRate: ov.summary.successRate,
          errorRate: ov.summary.errorRate,
          avgLatencyMs: ov.summary.avgLatencyMs,
          p95LatencyMs: ov.summary.p95LatencyMs,
          avgRetrievalMs: ov.rag.latencyBreakdown.retrievalMs,
          avgLlmMs: ov.rag.latencyBreakdown.llmMs,
          totalTokens: ov.summary.totalTokens,
          avgTop1Score: ov.rag.avgTop1Score,
          avgHitScore: ov.rag.avgHitScore,
          zeroHitRate: ov.rag.zeroHitRate,
          zeroHitCount: ov.rag.zeroHitCount,
          dirtyHitCount: ov.rag.dirtyHitCount,
        },
      };
    });
  }

  private rag(project: Project, traces: TraceRow[], clause: string, params: (string | number)[]) {
    const db = this.database.db;
    const chatCount = traces.filter((t) => t.kind === 'chat' || t.name === 'rag-chat').length;
    const retrievalCount = traces.filter((t) => t.kind === 'retrieval' || t.name === 'rag-retrieval').length;
    const topK = project.config?.retrieval?.topK ?? null;

    const traceMap = new Map<number, TraceRow>();
    for (const t of traces) traceMap.set(t.id, t);

    const spanRows = db
      .prepare(
        `SELECT s.trace_pk, s.category, s.elapsed_ms, s.output
           FROM spans s JOIN traces t ON t.id = s.trace_pk
          WHERE ${clause}
          ORDER BY s.trace_pk, s.seq ASC`,
      )
      .all(...params) as { trace_pk: number; category: string; elapsed_ms: number | null; output: string | null }[];

    const lastRetrievalOut = new Map<number, string | null>();
    const retDurByTrace = new Map<number, number>();
    const llmDurByTrace = new Map<number, number>();
    const otherDurByTrace = new Map<number, number>();

    for (const s of spanRows) {
      if (s.category === 'retrieval' || s.category === 'rerank') {
        lastRetrievalOut.set(s.trace_pk, s.output);
        if (s.elapsed_ms !== null) {
          retDurByTrace.set(s.trace_pk, (retDurByTrace.get(s.trace_pk) ?? 0) + s.elapsed_ms);
        }
      } else if (s.category === 'llm') {
        if (s.elapsed_ms !== null) {
          llmDurByTrace.set(s.trace_pk, (llmDurByTrace.get(s.trace_pk) ?? 0) + s.elapsed_ms);
        }
      } else if (s.elapsed_ms !== null) {
        otherDurByTrace.set(s.trace_pk, (otherDurByTrace.get(s.trace_pk) ?? 0) + s.elapsed_ms);
      }
    }

    const scoreBuckets = [
      { label: '0–0.2', min: -Infinity, max: 0.2, top1: 0, all: 0 },
      { label: '0.2–0.4', min: 0.2, max: 0.4, top1: 0, all: 0 },
      { label: '0.4–0.6', min: 0.4, max: 0.6, top1: 0, all: 0 },
      { label: '0.6–0.8', min: 0.6, max: 0.8, top1: 0, all: 0 },
      { label: '0.8–1.0', min: 0.8, max: Infinity, top1: 0, all: 0 },
    ];
    const putBucket = (score: number, key: 'top1' | 'all') => {
      const b = scoreBuckets.find((x) => score >= x.min && score < x.max);
      if (b) b[key] += 1;
    };

    const top1Scores: number[] = [];
    const allScores: number[] = [];
    const hitCounts: number[] = [];
    let totalRetrievals = 0;
    let zeroHitCount = 0;
    let underTopKCount = 0;
    let dirtyHitCount = 0;

    const docAgg = new Map<string, { documentId: string | null; documentName: string; hits: number; scoreSum: number; scoreCnt: number; chunks: Set<string> }>();
    const queryScores: {
      traceId: string;
      kind: string | null;
      query: string;
      hitCount: number;
      top1Score: number | null;
      startedAt: number | null;
      durationMs: number | null;
    }[] = [];

    for (const [tracePk, out] of lastRetrievalOut.entries()) {
      const hits = extractSpanHits(out);
      if (!hits) continue;
      totalRetrievals += 1;
      hitCounts.push(hits.length);
      if (hits.length === 0) {
        zeroHitCount += 1;
      }
      if (topK !== null && hits.length < topK) {
        underTopKCount += 1;
      }
      const top1 = hits[0]?.score ?? null;
      if (top1 !== null) {
        top1Scores.push(top1);
        putBucket(top1, 'top1');
      }
      for (const h of hits) {
        if (h.score !== null) {
          allScores.push(h.score);
          putBucket(h.score, 'all');
        }
        if (hasControlChars(h.content)) {
          dirtyHitCount += 1;
        }
        const docKey = h.documentId ?? h.documentName ?? '__unknown__';
        const entry = docAgg.get(docKey) ?? {
          documentId: h.documentId,
          documentName: h.documentName ?? h.documentId ?? 'Unknown',
          hits: 0,
          scoreSum: 0,
          scoreCnt: 0,
          chunks: new Set<string>(),
        };
        entry.hits += 1;
        if (h.score !== null) {
          entry.scoreSum += h.score;
          entry.scoreCnt += 1;
        }
        if (h.chunkId) entry.chunks.add(h.chunkId);
        docAgg.set(docKey, entry);
      }

      const tr = traceMap.get(tracePk);
      if (tr) {
        queryScores.push({
          traceId: tr.trace_id,
          kind: tr.kind,
          query: tr.input_preview || tr.trace_id,
          hitCount: hits.length,
          top1Score: top1,
          startedAt: tr.started_at,
          durationMs: tr.duration_ms,
        });
      }
    }

    const lowScoreQueries = queryScores
      .sort((a, b) => {
        // 零命中排最前，其次按 top1 升序
        if (a.hitCount === 0 && b.hitCount > 0) return -1;
        if (b.hitCount === 0 && a.hitCount > 0) return 1;
        const sa = a.top1Score ?? -1;
        const sb = b.top1Score ?? -1;
        return sa - sb;
      })
      .slice(0, 12);

    const topDocuments = [...docAgg.values()]
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 10)
      .map((d) => ({
        documentId: d.documentId,
        documentName: d.documentName,
        hits: d.hits,
        avgScore: d.scoreCnt ? d.scoreSum / d.scoreCnt : null,
        uniqueChunks: d.chunks.size,
      }));

    const chatPks = traces.filter((t) => t.kind === 'chat' || t.name === 'rag-chat').map((t) => t.id);
    const basisPks = chatPks.length ? chatPks : traces.map((t) => t.id);
    const meanMap = (m: Map<number, number>) => {
      if (!basisPks.length) return null;
      const vals = basisPks.filter((id) => m.has(id)).map((id) => m.get(id)!);
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    };

    return {
      chatCount,
      retrievalCount,
      totalRetrievals,
      zeroHitCount,
      zeroHitRate: totalRetrievals ? zeroHitCount / totalRetrievals : null,
      underTopKCount,
      underTopKRate: topK !== null && totalRetrievals ? underTopKCount / totalRetrievals : null,
      configuredTopK: topK,
      configuredThreshold: project.config?.retrieval?.scoreThreshold ?? null,
      avgTop1Score: avg(top1Scores),
      avgHitScore: avg(allScores),
      avgHitsPerQuery: avg(hitCounts),
      dirtyHitCount,
      scoreHistogram: scoreBuckets.map(({ label, top1, all }) => ({ label, top1, all })),
      latencyBreakdown: {
        retrievalMs: meanMap(retDurByTrace),
        llmMs: meanMap(llmDurByTrace),
        otherMs: meanMap(otherDurByTrace),
      },
      topDocuments,
      lowScoreQueries,
    };
  }

  private avgCost(
    traces: TraceRow[],
    usageByTrace: Map<number, UsageRow[]>,
    pricer: Pricer,
  ): { amount: number | null; pricedRequests: number } {
    // 只对成本可知的请求求平均；不可知的请求不当作 0 拉低均值。
    const amounts: number[] = [];
    for (const t of traces) {
      const c = pricer.cost(usageByTrace.get(t.id) ?? []);
      if (c.status === 'complete') {
        amounts.push(c.amount!);
      }
    }
    return { amount: avg(amounts), pricedRequests: amounts.length };
  }

  private range(traces: TraceRow[], query: AnalyticsQuery) {
    const times = traces.map((t) => t.started_at).filter((v): v is number => v !== null);
    const dataFrom = times.length ? Math.min(...times) : null;
    const dataTo = times.length ? Math.max(...times) : null;
    const from = query.from ?? dataFrom;
    const to = query.to ?? dataTo;
    return {
      from,
      to,
      dataFrom,
      dataTo,
      bucketMs: from !== null && to !== null ? bucketSizeFor(to - from) : DAY,
    };
  }

  private series(
    traces: TraceRow[],
    usageByTrace: Map<number, UsageRow[]>,
    pricer: Pricer,
    query: AnalyticsQuery,
  ) {
    const { from, to, bucketMs } = this.range(traces, query);
    if (from === null || to === null) {
      return [];
    }
    const offset = query.tzOffsetMinutes * MINUTE;
    const bucketOf = (t: number) => Math.floor((t + offset) / bucketMs) * bucketMs - offset;

    const groups = new Map<number, TraceRow[]>();
    // 桶数量合理时补齐空桶，让趋势图的时间轴连续
    const first = bucketOf(from);
    const last = bucketOf(to);
    if ((last - first) / bucketMs <= 400) {
      for (let b = first; b <= last; b += bucketMs) {
        groups.set(b, []);
      }
    }
    for (const t of traces) {
      if (t.started_at === null) {
        continue;
      }
      const b = bucketOf(t.started_at);
      const list = groups.get(b) ?? [];
      list.push(t);
      groups.set(b, list);
    }

    return [...groups.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([bucket, list]) => {
        const durations = list
          .map((t) => t.duration_ms)
          .filter((d): d is number => d !== null)
          .sort((a, b) => a - b);
        const withUsage = list.filter((t) => t.total_tokens !== null);
        const tokens = (pick: (t: TraceRow) => number | null) =>
          withUsage.length ? withUsage.reduce((n, t) => n + (pick(t) ?? 0), 0) : null;
        const cost: CostResult = pricer.cost(list.flatMap((t) => usageByTrace.get(t.id) ?? []));
        const errors = list.filter((t) => t.status === 'error').length;
        return {
          t: bucket,
          requests: list.length,
          success: list.filter((t) => t.status === 'success').length,
          error: errors,
          incomplete: list.filter((t) => t.status === 'incomplete').length,
          errorRate: list.length ? errors / list.length : null,
          avgLatencyMs: avg(durations),
          p95LatencyMs: percentile(durations, 95),
          inputTokens: tokens((t) => t.input_tokens),
          outputTokens: tokens((t) => t.output_tokens),
          totalTokens: tokens((t) => t.total_tokens),
          cost: cost.amount,
          costStatus: cost.status,
          stepErrors: list.reduce((n, t) => n + t.error_count, 0),
        };
      });
  }

  private models(usage: UsageAgg[], pricer: Pricer) {
    const byModel = new Map<string | null, UsageAgg[]>();
    for (const u of usage) {
      const list = byModel.get(u.model) ?? [];
      list.push(u);
      byModel.set(u.model, list);
    }
    return [...byModel.entries()]
      .map(([model, rows]) => {
        const row: UsageRow = {
          model,
          inputTokens: rows.reduce((n, r) => n + r.i, 0),
          outputTokens: rows.reduce((n, r) => n + r.o, 0),
          totalTokens: rows.reduce((n, r) => n + r.t, 0),
        };
        return {
          // model 为 null 表示采集数据里没有记录模型
          pricedAs: pricer.effectiveModel(model),
          calls: rows.reduce((n, r) => n + r.calls, 0),
          requests: new Set(rows.map((r) => r.trace_pk)).size,
          ...row,
          cost: pricer.priceRow(row),
        };
      })
      .sort((a, b) => b.totalTokens - a.totalTokens);
  }

  private spanCategories(clause: string, params: (string | number)[]) {
    return this.database.db
      .prepare(
        `SELECT s.category AS category, COUNT(*) AS count,
                SUM(s.status = 'error') AS errorCount,
                SUM(s.timing = 'inferred') AS inferredCount,
                COALESCE(SUM(s.elapsed_ms), 0) AS totalDurationMs,
                AVG(s.elapsed_ms) AS avgDurationMs,
                MAX(s.elapsed_ms) AS maxDurationMs
           FROM spans s JOIN traces t ON t.id = s.trace_pk
          WHERE ${clause} AND s.category != 'delegation'
          GROUP BY s.category ORDER BY totalDurationMs DESC`,
      )
      .all(...params) as {
      category: string;
      count: number;
      errorCount: number;
      /** 耗时为推算值（而非采集记录值）的 Span 数量 */
      inferredCount: number;
      totalDurationMs: number;
      avgDurationMs: number | null;
      maxDurationMs: number | null;
    }[];
  }

  private errors(clause: string, params: (string | number)[]) {
    const db = this.database.db;
    const base = `FROM spans s JOIN traces t ON t.id = s.trace_pk WHERE ${clause} AND s.status = 'error'`;
    const top = db
      .prepare(
        `SELECT s.name AS step, s.category AS category, s.error_code AS code, s.error_message AS message,
                COUNT(*) AS count, COUNT(DISTINCT s.trace_pk) AS traceCount,
                MAX(t.started_at) AS lastSeenAt,
                MAX(t.trace_id) AS sampleTraceId
           ${base}
          GROUP BY s.name, s.category, s.error_code, s.error_message
          ORDER BY count DESC, lastSeenAt DESC LIMIT 20`,
      )
      .all(...params);
    const failedSteps = db
      .prepare(
        `SELECT s.name AS step, s.category AS category, COUNT(*) AS count,
                COUNT(DISTINCT s.trace_pk) AS traceCount
           ${base}
          GROUP BY s.name, s.category ORDER BY count DESC LIMIT 20`,
      )
      .all(...params);
    const total = (db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...params) as { n: number }).n;
    return { total, top, failedSteps };
  }

  private names(traces: TraceRow[]) {
    const groups = new Map<string, TraceRow[]>();
    for (const t of traces) {
      const list = groups.get(t.name) ?? [];
      list.push(t);
      groups.set(t.name, list);
    }
    return [...groups.entries()]
      .map(([name, list]) => {
        const durations = list
          .map((t) => t.duration_ms)
          .filter((d): d is number => d !== null)
          .sort((a, b) => a - b);
        const withUsage = list.filter((t) => t.total_tokens !== null);
        return {
          name,
          requests: list.length,
          success: list.filter((t) => t.status === 'success').length,
          error: list.filter((t) => t.status === 'error').length,
          incomplete: list.filter((t) => t.status === 'incomplete').length,
          avgLatencyMs: avg(durations),
          p95LatencyMs: percentile(durations, 95),
          totalTokens: withUsage.length ? withUsage.reduce((n, t) => n + t.total_tokens!, 0) : null,
        };
      })
      .sort((a, b) => b.requests - a.requests);
  }
}
