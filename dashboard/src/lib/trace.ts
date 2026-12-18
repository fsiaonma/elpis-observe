import type { Span, TraceDetail } from '../api';

export interface SpanNode {
  span: Span;
  children: SpanNode[];
}

/** 按 parentSpanId 还原父子树；找不到父节点的 Span 挂在根下，保证不丢数据。 */
export function buildSpanTree(spans: Span[]): SpanNode[] {
  const nodes = new Map<string, SpanNode>();
  for (const span of spans) {
    nodes.set(span.spanId, { span, children: [] });
  }
  const roots: SpanNode[] = [];
  for (const span of [...spans].sort((a, b) => a.seq - b.seq)) {
    const node = nodes.get(span.spanId)!;
    const parent = span.parentSpanId ? nodes.get(span.parentSpanId) : undefined;
    if (parent && parent !== node) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

export interface SpanRow {
  span: Span;
  depth: number;
  hasChildren: boolean;
  /** 同一层里，这一步是否开启了新的 iteration（用于在列表里画分隔）。 */
  iteration: number | null;
  newIteration: boolean;
}

/** 把树展开成渲染用的行，跳过折叠节点的子孙。 */
export function flattenTree(nodes: SpanNode[], collapsed: ReadonlySet<string>, depth = 0): SpanRow[] {
  const rows: SpanRow[] = [];
  let previous: number | null = null;
  for (const node of nodes) {
    const raw = node.span.metadata?.iteration;
    const iteration = typeof raw === 'number' ? raw : null;
    rows.push({
      span: node.span,
      depth,
      hasChildren: node.children.length > 0,
      iteration,
      newIteration: iteration !== null && previous !== null && iteration !== previous,
    });
    if (iteration !== null) {
      previous = iteration;
    }
    if (node.children.length && !collapsed.has(node.span.spanId)) {
      rows.push(...flattenTree(node.children, collapsed, depth + 1));
    }
  }
  return rows;
}

export interface TimelineBar {
  /** 相对 Trace 起点的百分比位置与宽度 */
  left: number;
  width: number;
  offsetMs: number;
}

/**
 * Span 在时间线上的位置。
 * 耗时为推算值的步骤（完成时打点）以结束时间为准，向前回推 elapsedMs。
 */
export function timelineBar(
  span: Span,
  trace: Pick<TraceDetail, 'startedAt' | 'durationMs'>,
): TimelineBar | null {
  const end = span.endedAt ?? span.startedAt;
  if (trace.startedAt === null || end === null) {
    return null;
  }
  const elapsed = span.elapsedMs ?? 0;
  const start = span.timing === 'inferred' ? end - elapsed : (span.startedAt ?? end);
  const offsetMs = Math.max(0, start - trace.startedAt);
  const total = trace.durationMs ?? 0;
  if (total <= 0) {
    return { left: 0, width: 100, offsetMs };
  }
  const left = Math.min(100, (offsetMs / total) * 100);
  const width = Math.min(100 - left, (elapsed / total) * 100);
  return { left, width, offsetMs };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface RetrievalHit {
  rank: number;
  id: string | null;
  documentId: string | null;
  documentName: string | null;
  source: string | null;
  page: number | null;
  score: number | null;
  content: string | null;
  raw: Obj;
}

const str = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function looksLikeHit(v: unknown): v is Obj {
  return (
    isObj(v) &&
    ('score' in v || 'content' in v || 'text' in v || 'chunkId' in v || 'documentId' in v || 'docId' in v)
  );
}

/**
 * 从一个步骤的 input / output 中找出检索结果列表。
 * 兼容 elpis-rag 的 `{ hits: [...] }` 和直接返回数组两种形态，以及常见的同义字段。
 */
export function extractHits(value: unknown): RetrievalHit[] | null {
  let list: unknown;
  if (Array.isArray(value)) {
    list = value;
  } else if (isObj(value)) {
    list = value.hits ?? value.documents ?? value.results ?? value.chunks ?? value.items;
  }
  if (!Array.isArray(list) || !list.length || !list.every(looksLikeHit)) {
    return null;
  }
  return (list as Obj[]).map((h, index) => {
    const meta = isObj(h.metadata) ? h.metadata : isObj(h.meta) ? h.meta : {};
    return {
      rank: index + 1,
      id: str(h.chunkId ?? h.id),
      documentId: str(h.documentId ?? h.docId ?? meta.documentId),
      documentName: str(h.documentName ?? h.title ?? h.name ?? meta.documentName),
      source: str(h.source ?? h.url ?? meta.source ?? meta.url ?? meta.path),
      page: num(h.page ?? meta.page),
      score: num(h.score ?? h.similarity ?? h.relevanceScore),
      content: str(h.content ?? h.text ?? h.pageContent),
      raw: h,
    };
  });
}

export interface RerankRow {
  hit: RetrievalHit;
  /** 重排前的名次；重排前不存在（新出现）时为 null */
  before: number | null;
  /** 重排前的分数 */
  beforeScore: number | null;
}

const hitKey = (h: RetrievalHit) => h.id ?? h.documentId ?? h.content;

/** 对比重排前（input）后（output）的名次变化；任一侧取不到列表时返回 null。 */
export function rerankChanges(input: unknown, output: unknown): { rows: RerankRow[]; dropped: RetrievalHit[] } | null {
  const before = extractHits(input);
  const after = extractHits(output);
  if (!before || !after) {
    return null;
  }
  const beforeByKey = new Map(before.map((h) => [hitKey(h), h]));
  const afterKeys = new Set(after.map(hitKey));
  return {
    rows: after.map((hit) => {
      const prev = beforeByKey.get(hitKey(hit));
      return { hit, before: prev?.rank ?? null, beforeScore: prev?.score ?? null };
    }),
    dropped: before.filter((h) => !afterKeys.has(hitKey(h))),
  };
}

/** 采集端标记为已脱敏的内容（例如 elpis-rag 的 `{ redacted: true }`）。 */
export function isRedacted(value: unknown): boolean {
  return isObj(value) && value.redacted === true && Object.keys(value).length === 1;
}
