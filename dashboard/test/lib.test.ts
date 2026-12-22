import { afterEach, describe, expect, it } from 'vitest';
import { costLabel, formatCompact, formatDuration, formatMoney, formatPercent } from '../src/lib/format';
import { lang, LANGUAGE_STORAGE_KEY, setLang, t } from '../src/lib/i18n';
import { rangeFromQuery, rangeToQuery, resolveRange } from '../src/lib/range';
import { buildSpanTree, extractHits, flattenTree, isRedacted, rerankChanges, timelineBar } from '../src/lib/trace';
import { batchFiles, isAccepted, totalsOf } from '../src/lib/upload';
import { cost, span } from './helpers';

afterEach(() => {
  setLang('en');
  localStorage.removeItem(LANGUAGE_STORAGE_KEY);
});

describe('format', () => {
  it('formats durations across magnitudes', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(0)).toBe('0 ms');
    expect(formatDuration(528)).toBe('528 ms');
    expect(formatDuration(2501)).toBe('2.50 s');
    expect(formatDuration(22_600)).toBe('22.6 s');
    expect(formatDuration(65_000)).toBe('1m 5s');
    expect(formatDuration(3_725_000)).toBe('1h 2m');
  });

  it('formats numbers, percentages and money', () => {
    expect(formatCompact(999)).toBe('999');
    expect(formatCompact(5906)).toBe('5.9K');
    expect(formatCompact(24_174_805)).toBe('24.17M');
    expect(formatCompact(null)).toBe('—');
    expect(formatPercent(0.9602)).toBe('96.0%');
    expect(formatPercent(null)).toBe('—');
    expect(formatMoney(0.014, 'USD')).toBe('$0.0140');
    expect(formatMoney(12.5, 'CNY')).toBe('¥12.50');
    expect(formatMoney(0.00001, 'USD')).toBe('<$0.0001');
  });

  it('never renders an unknown cost as zero', () => {
    expect(costLabel(cost({ status: 'unknown' }), 'USD')).toBe('Unknown');
    expect(costLabel(cost({ status: 'no_usage' }), 'USD')).toBe('—');
    expect(costLabel(cost({ status: 'partial', amount: 0.014 }), 'USD')).toBe('≥ $0.0140');
    expect(costLabel(cost({ status: 'complete', amount: 0 }), 'USD')).toBe('$0');
    expect(costLabel(null, 'USD')).toBe('—');
    setLang('zh');
    expect(costLabel(cost({ status: 'unknown' }), 'USD')).toBe('未知');
  });
});

describe('i18n', () => {
  it('defaults to English, persists selection, and updates document lang', () => {
    expect(lang.value).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(t('projects.title')).toBe('Knowledge Bases');

    setLang('zh');
    expect(lang.value).toBe('zh');
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('zh');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(t('projects.title')).toBe('知识库');
  });
});

describe('range', () => {
  it('defaults to all time and round-trips through the query string', () => {
    expect(rangeFromQuery({})).toEqual({ preset: 'all' });
    expect(rangeFromQuery({ range: 'bogus' })).toEqual({ preset: 'all' });
    expect(rangeFromQuery({ range: '7d' })).toEqual({ preset: '7d' });
    const custom = { preset: 'custom' as const, from: 1000, to: 2000 };
    expect(rangeFromQuery(rangeToQuery(custom) as Record<string, string>)).toEqual(custom);
    expect(rangeToQuery({ preset: 'all' })).toEqual({ range: undefined, from: undefined, to: undefined });
  });

  it('resolves relative presets against now', () => {
    expect(resolveRange({ preset: 'all' })).toEqual({});
    expect(resolveRange({ preset: '24h' }, 100_000_000)).toEqual({ from: 100_000_000 - 86_400_000, to: 100_000_000 });
    expect(resolveRange({ preset: 'custom', from: 5 })).toEqual({ from: 5, to: undefined });
  });
});

describe('span tree', () => {
  const spans = [
    span({ spanId: 's1', seq: 0, metadata: { iteration: 1 } }),
    span({ spanId: 's2', seq: 1, type: 'delegation', category: 'delegation', metadata: { iteration: 2 } }),
    span({ spanId: 's2.1', seq: 2, parentSpanId: 's2', depth: 1 }),
    span({ spanId: 's2.2', seq: 3, parentSpanId: 's2', depth: 1 }),
    span({ spanId: 's3', seq: 4, metadata: { iteration: 2 } }),
    span({ spanId: 'orphan', seq: 5, parentSpanId: 'missing' }),
  ];

  it('rebuilds parent/child relations and keeps orphans at the root', () => {
    const tree = buildSpanTree(spans);
    expect(tree.map((n) => n.span.spanId)).toEqual(['s1', 's2', 's3', 'orphan']);
    expect(tree[1]!.children.map((n) => n.span.spanId)).toEqual(['s2.1', 's2.2']);
  });

  it('flattens to rows with depth, honouring collapsed nodes and iteration boundaries', () => {
    const tree = buildSpanTree(spans);
    const rows = flattenTree(tree, new Set());
    expect(rows.map((r) => [r.span.spanId, r.depth])).toEqual([
      ['s1', 0], ['s2', 0], ['s2.1', 1], ['s2.2', 1], ['s3', 0], ['orphan', 0],
    ]);
    expect(rows.find((r) => r.span.spanId === 's2')!.hasChildren).toBe(true);
    expect(rows.find((r) => r.span.spanId === 's2')!.newIteration).toBe(true);
    expect(rows.find((r) => r.span.spanId === 's3')!.newIteration).toBe(false);
    expect(flattenTree(tree, new Set(['s2'])).map((r) => r.span.spanId)).toEqual(['s1', 's2', 's3', 'orphan']);
  });

  it('places bars on the timeline; inferred spans extend backwards from their end', () => {
    const trace = { startedAt: 1000, durationMs: 4000 };
    const recorded = span({ spanId: 'a', startedAt: 2000, endedAt: 3000, durationMs: 1000, elapsedMs: 1000 });
    expect(timelineBar(recorded, trace)).toEqual({ left: 25, width: 25, offsetMs: 1000 });
    const inferred = span({ spanId: 'b', startedAt: 5000, endedAt: 5000, durationMs: 0, elapsedMs: 2000, timing: 'inferred' });
    expect(timelineBar(inferred, trace)).toEqual({ left: 50, width: 50, offsetMs: 2000 });
    expect(timelineBar(span({ spanId: 'c', startedAt: null, endedAt: null }), trace)).toBeNull();
    expect(timelineBar(recorded, { startedAt: 1000, durationMs: 0 })).toEqual({ left: 0, width: 100, offsetMs: 1000 });
  });
});

describe('retrieval helpers', () => {
  const hit = (n: number, score: number) => ({
    chunkId: `c${n}`, documentId: `d${n}`, documentName: `doc-${n}.pdf`, content: `text ${n}`, score, page: n,
    metadata: { source: `kb/${n}` },
  });

  it('reads hits from `{ hits }` and from a bare array', () => {
    const fromObject = extractHits({ query: 'q', hits: [hit(1, 0.9), hit(2, 0.5)] })!;
    expect(fromObject.map((h) => [h.rank, h.id, h.documentName, h.score, h.page, h.source])).toEqual([
      [1, 'c1', 'doc-1.pdf', 0.9, 1, 'kb/1'],
      [2, 'c2', 'doc-2.pdf', 0.5, 2, 'kb/2'],
    ]);
    expect(extractHits([hit(7, 0.8)])![0]!.content).toBe('text 7');
  });

  it('does not mistake ordinary data for hits', () => {
    expect(extractHits({ total: 82 })).toBeNull();
    expect(extractHits([1, 2, 3])).toBeNull();
    expect(extractHits([])).toBeNull();
    expect(extractHits('text')).toBeNull();
    expect(extractHits([{ jobId: 'j', title: 't' }])).toBeNull();
  });

  it('compares ranks before and after reranking', () => {
    const changes = rerankChanges(
      { documents: [hit(1, 0.9), hit(2, 0.8), hit(3, 0.7)] },
      [hit(3, 0.99), hit(1, 0.6), hit(9, 0.5)],
    )!;
    expect(changes.rows.map((r) => [r.hit.id, r.hit.rank, r.before, r.beforeScore])).toEqual([
      ['c3', 1, 3, 0.7],
      ['c1', 2, 1, 0.9],
      ['c9', 3, null, null],
    ]);
    expect(changes.dropped.map((h) => h.id)).toEqual(['c2']);
    expect(rerankChanges({ topK: 3 }, [hit(1, 1)])).toBeNull();
  });

  it('recognises collector-side redaction markers only', () => {
    expect(isRedacted({ redacted: true })).toBe(true);
    expect(isRedacted({ redacted: true, content: 'x' })).toBe(false);
    expect(isRedacted({ redacted: false })).toBe(false);
    expect(isRedacted('redacted')).toBe(false);
  });
});

describe('upload helpers', () => {
  it('accepts only trace file extensions', () => {
    expect(isAccepted('a.json')).toBe(true);
    expect(isAccepted('A.JSONL')).toBe(true);
    expect(isAccepted('.gitkeep')).toBe(false);
    expect(isAccepted('a.json.123.tmp')).toBe(false);
  });

  it('splits files into batches by count and size, keeping every file', () => {
    const small = Array.from({ length: 95 }, (_, i) => ({ size: 1000, i }));
    const batches = batchFiles(small);
    expect(batches.map((b) => b.length)).toEqual([40, 40, 15]);
    expect(batches.flat()).toEqual(small);

    const big = [{ size: 10 << 20 }, { size: 10 << 20 }, { size: 1 }, { size: 30 << 20 }, { size: 1 }];
    expect(batchFiles(big).map((b) => b.length)).toEqual([1, 2, 1, 1]);
    expect(batchFiles([])).toEqual([]);
  });

  it('totals per-file reports', () => {
    expect(
      totalsOf([
        { fileName: 'a', status: 'ok', traces: [{ traceId: '1', source: 's', name: 'n', result: 'created' }] },
        {
          fileName: 'b', status: 'partial', recordErrors: ['x'],
          traces: [
            { traceId: '2', source: 's', name: 'n', result: 'updated' },
            { traceId: '3', source: 's', name: 'n', result: 'unchanged' },
          ],
        },
        { fileName: 'c', status: 'failed', error: 'bad', traces: [] },
      ]),
    ).toEqual({ files: 3, created: 1, updated: 1, unchanged: 1, failed: 2 });
  });
});

describe('cost reasons and recorded zeros', async () => {
  const { costHint, missingSplit } = await import('../src/lib/format');
  const { hasCost, hasUsage } = await import('../src/lib/analyticsCharts');
  const cost = (status: string, amount: number | null = null) => ({ amount, status, pricedTokens: 0, unpricedTokens: 88, assumedModel: false }) as never;

  it('tells a missing input/output split apart from a missing price', () => {
    const totalOnly = { inputTokens: null, outputTokens: null, totalTokens: 88 };
    expect(missingSplit(cost('unknown'), totalOnly)).toBe(true);
    expect(missingSplit(cost('partial', 0.1), { inputTokens: 10, outputTokens: null, totalTokens: 88 })).toBe(true);
    expect(missingSplit(cost('unknown'), { inputTokens: 60, outputTokens: 28, totalTokens: 88 })).toBe(false);
    expect(missingSplit(cost('unknown'), { inputTokens: null, outputTokens: null, totalTokens: 0 })).toBe(false);
    expect(missingSplit(cost('complete', 0.1), totalOnly)).toBe(false);
    expect(missingSplit(cost('no_usage'), totalOnly)).toBe(false);
    expect(missingSplit(cost('unknown'), undefined)).toBe(false);

    expect(costHint(cost('unknown'), totalOnly)).toMatch(/input\/output split/);
    expect(costHint(cost('unknown'), totalOnly)).not.toMatch(/no price configured/);
    // 不知道用量拆分时，通用说明要把三种原因都列出来
    expect(costHint(cost('unknown'))).toMatch(/model is missing.*no price configured.*input\/output split/);
    expect(costHint(cost('partial', 0.1), totalOnly)).toMatch(/without an input\/output split/);
  });

  it('treats recorded zero usage and a computed zero cost as data, not as missing', () => {
    const analytics = (totalTokens: number | null, amount: number | null, point = { totalTokens: 0, cost: amount }) =>
      ({ summary: { totalTokens, cost: { amount } }, series: [point] }) as never;
    expect(hasUsage(analytics(0, 0))).toBe(true);
    expect(hasUsage(analytics(null, null))).toBe(false);
    expect(hasUsage(analytics(null, null, { totalTokens: 5, cost: null }))).toBe(true);
    expect(hasUsage(null)).toBe(false);
    expect(hasCost(analytics(0, 0))).toBe(true);
    expect(hasCost(analytics(88, null))).toBe(false);
  });
});
