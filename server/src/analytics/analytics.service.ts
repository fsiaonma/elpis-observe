import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service.js';
import { classifyExecution, countEvidence, markRetries, usageStatusOf } from '../ingest/evidence.js';
import { Project } from '../projects/projects.service.js';
import { extractSpanHits, hasControlChars } from '../rag/hits.js';
import { CostResult, Pricer, PricingService, UsageRow } from '../settings/pricing.service.js';
import { ProjectIndex, type StoredSpan } from '../traces/tree.js';

export interface AnalyticsQuery {
  from?: number;
  to?: number;
  /** 客户端时区相对 UTC 的偏移（分钟，东区为正），用于按本地日/小时对齐分桶。 */
  tzOffsetMinutes: number;
  source?: string;
  name?: string;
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
  output: string | null;
}

interface UsageAgg {
  trace_pk: number;
  model: string | null;
  calls: number;
  i: number | null;
  o: number | null;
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
    if (query.source) {
      where.push('t.source = ?');
      params.push(query.source);
    }
    if (query.name) {
      where.push('t.name = ?');
      params.push(query.name);
    }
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
                input_tokens, output_tokens, total_tokens, error_count, output
           FROM traces t WHERE ${clause}`,
      )
      .all(...params) as TraceRow[];

    const index = new ProjectIndex(db, project.id, {
      roots: traces.filter((t) => t.source === 'elpis-agent').map((t) => t.trace_id),
    });
    const rootSpans = new Map<number, StoredSpan[]>();
    const usage: UsageAgg[] = [];
    const usageByTrace = new Map<number, UsageRow[]>();
    for (const t of traces) {
      const spans = this.rootSpans(index, t);
      rootSpans.set(t.id, spans);
      if (t.source === 'elpis-agent') {
        const roll = index.rollup(t.trace_id);
        t.input_tokens = roll.inputTokens;
        t.output_tokens = roll.outputTokens;
        t.total_tokens = roll.totalTokens;
        t.error_count = roll.errorCount;
      }
      const rows =
        t.source === 'elpis-agent'
          ? index.rollup(t.trace_id).usage
          : spans
              .filter((s) => s.type !== 'delegation' && s.total_tokens !== null)
              .map((s) => ({
                model: s.model,
                inputTokens: s.input_tokens,
                outputTokens: s.output_tokens,
                totalTokens: s.total_tokens!,
              }));
      for (const r of rows) {
        usage.push({
          trace_pk: t.id,
          model: r.model,
          calls: 1,
          i: r.inputTokens,
          o: r.outputTokens,
          t: r.totalTokens,
        });
      }
      if (rows.length) usageByTrace.set(t.id, rows);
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
    const tracesWithUsage = traces.filter((t) => usageByTrace.has(t.id));
    const sumTokens = (pick: (u: UsageRow) => number | null) => {
      if (!tracesWithUsage.length) return null;
      const rows = tracesWithUsage.flatMap((t) => usageByTrace.get(t.id) ?? []);
      if (rows.some((u) => pick(u) === null)) return null;
      return rows.reduce((n, u) => n + pick(u)!, 0);
    };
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
      outputCount: traces.filter((t) => t.source === 'elpis-agent' && t.output !== null).length,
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
      inputTokens: sumTokens((u) => u.inputTokens),
      outputTokens: sumTokens((u) => u.outputTokens),
      totalTokens: sumTokens((u) => u.totalTokens),
      tracesWithUsage: tracesWithUsage.length,
      cost,
      avgCostPerRequest: this.avgCost(traces, usageByTrace, pricer),
      tracesWithStepErrors: traces.filter((t) => t.error_count > 0).length,
      stepErrorCount: traces.reduce((n, t) => n + t.error_count, 0),
      latencySamples: durations.length,
      ...this.executionSummary(traces, index, rootSpans),
    };

    return {
      range: this.range(traces, query),
      currency: this.pricing.currency(),
      defaultModel: project.defaultModel,
      summary,
      series: this.series(traces, usageByTrace, pricer, query),
      models: this.models(usage, pricer),
      spanCategories: this.spanCategories(traces, rootSpans),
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
      errors: this.errors(traces, rootSpans),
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

  private rootSpans(index: ProjectIndex, t: TraceRow): StoredSpan[] {
    if (t.source === 'elpis-agent') return index.expand(t.trace_id).spans;
    return this.database.db
      .prepare('SELECT * FROM spans WHERE trace_pk = ? ORDER BY seq')
      .all(t.id) as StoredSpan[];
  }

  private executionSummary(
    traces: TraceRow[],
    index: ProjectIndex,
    rootSpans: Map<number, StoredSpan[]>,
  ) {
    return this.unifiedExecution(traces, index, rootSpans);
  }

  private unifiedExecution(
    traces: TraceRow[],
    _index: ProjectIndex,
    rootSpans: Map<number, StoredSpan[]>,
  ) {
    if (!traces.length) {
      return {
        executionErrorRequests: 0,
        executionErrors: 0,
        blockedSteps: 0,
        retries: 0,
        executionErrorRate: null as number | null,
        usageStatus: 'unknown' as const,
      };
    }
    let executionErrors = 0;
    let blockedSteps = 0;
    let retries = 0;
    const failedRoots = new Set<number>();
    const statuses: Array<'complete' | 'partial' | 'unknown'> = [];
    for (const t of traces) {
      const spans = rootSpans.get(t.id) ?? [];
      const marked = spans.map((s) => ({
        spanId: s.span_id,
        parentSpanId: s.parent_span_id,
        type: s.type,
        name: s.name,
        linkedTraceId: s.linked_trace_id,
        execution: classifyExecution(s.type, s.error_code, s.error_message),
      }));
      markRetries(marked, t.trace_id);
      const counted = countEvidence(marked);
      executionErrors += counted.executionErrors;
      blockedSteps += counted.blockedSteps;
      retries += counted.retries;
      if (counted.executionErrors) failedRoots.add(t.id);
      statuses.push(
        usageStatusOf(
          spans.map((s) => ({
            type: s.type,
            totalTokens: s.total_tokens,
            inputTokens: s.input_tokens,
            outputTokens: s.output_tokens,
          })),
        ),
      );
    }
    const usageStatus = statuses.every((s) => s === 'unknown')
      ? 'unknown'
      : statuses.every((s) => s === 'complete')
        ? 'complete'
        : 'partial';
    return {
      executionErrorRequests: failedRoots.size,
      executionErrors,
      blockedSteps,
      retries,
      executionErrorRate: traces.length ? failedRoots.size / traces.length : null,
      usageStatus,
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
        const withUsage = list.filter((t) => usageByTrace.has(t.id));
        const tokens = (pick: (u: UsageRow) => number | null) => {
          if (!withUsage.length) return null;
          const rows = withUsage.flatMap((t) => usageByTrace.get(t.id) ?? []);
          if (rows.some((u) => pick(u) === null)) return null;
          return rows.reduce((n, u) => n + pick(u)!, 0);
        };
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
          inputTokens: tokens((u) => u.inputTokens),
          outputTokens: tokens((u) => u.outputTokens),
          totalTokens: tokens((u) => u.totalTokens),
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
          inputTokens: rows.some((r) => r.i === null) ? null : rows.reduce((n, r) => n + r.i!, 0),
          outputTokens: rows.some((r) => r.o === null) ? null : rows.reduce((n, r) => n + r.o!, 0),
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

  private spanCategories(traces: TraceRow[], rootSpans: Map<number, StoredSpan[]>) {
    const groups = new Map<
      string,
      { category: string; count: number; errorCount: number; inferredCount: number; totalDurationMs: number; samples: number[] }
    >();
    for (const t of traces) {
      for (const s of rootSpans.get(t.id) ?? []) {
        if (s.category === 'delegation') continue;
        const g = groups.get(s.category) ?? {
          category: s.category,
          count: 0,
          errorCount: 0,
          inferredCount: 0,
          totalDurationMs: 0,
          samples: [],
        };
        g.count += 1;
        if (s.status === 'error') g.errorCount += 1;
        if (s.timing === 'inferred') g.inferredCount += 1;
        if (s.elapsed_ms !== null) {
          g.totalDurationMs += s.elapsed_ms;
          g.samples.push(s.elapsed_ms);
        }
        groups.set(s.category, g);
      }
    }
    return [...groups.values()]
      .map((g) => ({
        category: g.category,
        count: g.count,
        errorCount: g.errorCount,
        inferredCount: g.inferredCount,
        totalDurationMs: g.totalDurationMs,
        avgDurationMs: g.samples.length ? g.samples.reduce((a, b) => a + b, 0) / g.samples.length : null,
        maxDurationMs: g.samples.length ? Math.max(...g.samples) : null,
      }))
      .sort((a, b) => b.totalDurationMs - a.totalDurationMs);
  }

  private errors(traces: TraceRow[], rootSpans: Map<number, StoredSpan[]>) {
    type Hit = {
      step: string;
      category: string;
      code: string | null;
      message: string | null;
      traceId: string;
      startedAt: number | null;
    };
    const hits: Hit[] = [];
    for (const t of traces) {
      for (const s of rootSpans.get(t.id) ?? []) {
        if (s.status !== 'error') continue;
        hits.push({
          step: s.name,
          category: s.category,
          code: s.error_code,
          message: s.error_message,
          traceId: t.trace_id,
          startedAt: t.started_at,
        });
      }
    }
    const topMap = new Map<string, { step: string; category: string; code: string | null; message: string | null; count: number; traces: Set<string>; lastSeenAt: number | null; sampleTraceId: string }>();
    const stepMap = new Map<string, { step: string; category: string; count: number; traces: Set<string> }>();
    for (const h of hits) {
      const key = `${h.step}\0${h.category}\0${h.code ?? ''}\0${h.message ?? ''}`;
      const cur = topMap.get(key) ?? {
        step: h.step,
        category: h.category,
        code: h.code,
        message: h.message,
        count: 0,
        traces: new Set<string>(),
        lastSeenAt: null as number | null,
        sampleTraceId: h.traceId,
      };
      cur.count += 1;
      cur.traces.add(h.traceId);
      if (h.startedAt !== null && (cur.lastSeenAt === null || h.startedAt >= cur.lastSeenAt)) {
        cur.lastSeenAt = h.startedAt;
        cur.sampleTraceId = h.traceId;
      }
      topMap.set(key, cur);
      const sk = `${h.step}\0${h.category}`;
      const st = stepMap.get(sk) ?? { step: h.step, category: h.category, count: 0, traces: new Set<string>() };
      st.count += 1;
      st.traces.add(h.traceId);
      stepMap.set(sk, st);
    }
    const top = [...topMap.values()]
      .sort((a, b) => b.count - a.count || (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0))
      .slice(0, 20)
      .map((r) => ({
        step: r.step,
        category: r.category,
        code: r.code,
        message: r.message,
        count: r.count,
        traceCount: r.traces.size,
        lastSeenAt: r.lastSeenAt,
        sampleTraceId: r.sampleTraceId,
      }));
    const failedSteps = [...stepMap.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 20)
      .map((r) => ({ step: r.step, category: r.category, count: r.count, traceCount: r.traces.size }));
    return { total: hits.length, top, failedSteps };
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
