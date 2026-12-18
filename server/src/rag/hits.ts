/** 提取 retrieval / rerank span 输出中的 hits，供统计与覆盖率计算复用。 */

export interface ExtractedHit {
  chunkId: string | null;
  documentId: string | null;
  documentName: string | null;
  score: number | null;
  content: string;
}

// 匹配 ASCII 控制字符（排除 \t \n \r），例如 PDF 解析时偶发残留的 \u0001
// eslint-disable-next-line no-control-regex
export const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export function hasControlChars(text: string): boolean {
  return CONTROL_CHAR_RE.test(text);
}

/** 把控制字符替换为可见占位符，方便在预览中一眼识别。 */
export function visiblePreview(text: string, max = 180): string {
  const flat = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '␁')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function extractSpanHits(rawOutput: string | null | undefined): ExtractedHit[] | null {
  if (!rawOutput) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawOutput);
  } catch {
    return null;
  }
  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { hits?: unknown }).hits)
      ? ((parsed as { hits: unknown[] }).hits)
      : null;
  if (!list) {
    return null;
  }
  const out: ExtractedHit[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const o = item as Record<string, unknown>;
    const score = typeof o.score === 'number' && Number.isFinite(o.score) ? o.score : null;
    out.push({
      chunkId: typeof o.chunkId === 'string' && o.chunkId ? o.chunkId : null,
      documentId: typeof o.documentId === 'string' && o.documentId ? o.documentId : null,
      documentName: typeof o.documentName === 'string' && o.documentName ? o.documentName : null,
      score,
      content: typeof o.content === 'string' ? o.content : '',
    });
  }
  return out;
}
