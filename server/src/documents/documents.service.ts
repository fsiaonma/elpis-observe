import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service.js';
import { extractSpanHits } from '../rag/hits.js';

interface DocRow {
  doc_id: string;
  name: string;
  mime_type: string;
  extension: string;
  size: number;
  status: string;
  chunk_count: number;
  index_version: number;
  error: string | null;
  uploaded_at: number | null;
  updated_at: number | null;
}

interface ChunkRow {
  doc_id: string;
  chunk_id: string;
  chunk_index: number;
  char_length: number;
  page: number | null;
  section: string | null;
  has_control_chars: number;
  preview: string;
}

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
}

const LENGTH_BUCKETS: { label: string; min: number; max: number }[] = [
  { label: '0–200', min: 0, max: 200 },
  { label: '200–400', min: 200, max: 400 },
  { label: '400–600', min: 400, max: 600 },
  { label: '600–800', min: 600, max: 800 },
  { label: '800–1000', min: 800, max: 1000 },
  { label: '1000+', min: 1000, max: Infinity },
];

@Injectable()
export class DocumentsService {
  constructor(private readonly database: DatabaseService) {}

  analyze(projectId: string) {
    const db = this.database.db;
    const docs = db
      .prepare('SELECT * FROM documents WHERE project_id = ? ORDER BY updated_at DESC, name ASC')
      .all(projectId) as DocRow[];
    const chunks = db
      .prepare('SELECT * FROM chunks WHERE project_id = ? ORDER BY doc_id, chunk_index ASC')
      .all(projectId) as ChunkRow[];

    // 统计所有 retrieval / rerank span 中命中过的 documentId 与 chunkId
    const spanRows = db
      .prepare(
        `SELECT trace_pk, output FROM spans
          WHERE project_id = ? AND category IN ('retrieval', 'rerank')
          ORDER BY trace_pk, seq ASC`,
      )
      .all(projectId) as { trace_pk: number; output: string | null }[];
    const lastByTrace = new Map<number, string | null>();
    for (const s of spanRows) {
      lastByTrace.set(s.trace_pk, s.output);
    }

    const docHits = new Map<string, number>();
    const chunkHits = new Map<string, number>();
    for (const out of lastByTrace.values()) {
      const hits = extractSpanHits(out);
      if (!hits) continue;
      for (const h of hits) {
        if (h.documentId) {
          docHits.set(h.documentId, (docHits.get(h.documentId) ?? 0) + 1);
        }
        if (h.chunkId) {
          chunkHits.set(h.chunkId, (chunkHits.get(h.chunkId) ?? 0) + 1);
        }
      }
    }

    const chunksByDoc = new Map<string, ChunkRow[]>();
    const lengths: number[] = [];
    let dirtyChunks = 0;
    let hitChunks = 0;
    const bucketCounts = LENGTH_BUCKETS.map(() => 0);

    for (const c of chunks) {
      const list = chunksByDoc.get(c.doc_id) ?? [];
      list.push(c);
      chunksByDoc.set(c.doc_id, list);
      lengths.push(c.char_length);
      if (c.has_control_chars) dirtyChunks += 1;
      if (chunkHits.has(c.chunk_id)) hitChunks += 1;
      const bi = LENGTH_BUCKETS.findIndex((b) => c.char_length >= b.min && c.char_length < b.max);
      if (bi >= 0) bucketCounts[bi] = (bucketCounts[bi] ?? 0) + 1;
    }

    lengths.sort((a, b) => a - b);
    const totalChunks = chunks.length;
    const avgChunkLength = totalChunks
      ? Math.round(lengths.reduce((a, b) => a + b, 0) / totalChunks)
      : null;

    const statusMap = new Map<string, number>();
    const docNameById = new Map<string, string>();
    let totalSizeBytes = 0;
    let completedDocuments = 0;
    let failedDocuments = 0;

    const items = docs.map((d) => {
      docNameById.set(d.doc_id, d.name);
      statusMap.set(d.status, (statusMap.get(d.status) ?? 0) + 1);
      totalSizeBytes += d.size;
      if (d.status === 'completed') completedDocuments += 1;
      if (d.status === 'failed') failedDocuments += 1;
      const docChunks = chunksByDoc.get(d.doc_id) ?? [];
      const docChunkCount = docChunks.length || d.chunk_count;
      const docHitChunks = docChunks.filter((c) => chunkHits.has(c.chunk_id)).length;
      const docDirtyChunks = docChunks.filter((c) => c.has_control_chars === 1).length;
      const docAvgLen = docChunks.length
        ? Math.round(docChunks.reduce((a, b) => a + b.char_length, 0) / docChunks.length)
        : null;
      return {
        docId: d.doc_id,
        name: d.name,
        extension: d.extension,
        size: d.size,
        status: d.status,
        chunkCount: docChunkCount,
        indexVersion: d.index_version,
        error: d.error,
        hitCount: docHits.get(d.doc_id) ?? 0,
        hitChunkCount: docHitChunks,
        coverageRate: docChunks.length ? docHitChunks / docChunks.length : null,
        dirtyChunkCount: docDirtyChunks,
        avgChunkLength: docAvgLen,
        uploadedAt: d.uploaded_at,
        updatedAt: d.updated_at,
      };
    });

    const dirtySamples = chunks
      .filter((c) => c.has_control_chars === 1)
      .slice(0, 30)
      .map((c) => ({
        docId: c.doc_id,
        docName: docNameById.get(c.doc_id) ?? c.doc_id,
        chunkId: c.chunk_id,
        chunkIndex: c.chunk_index,
        page: c.page,
        section: c.section,
        charLength: c.char_length,
        preview: c.preview,
      }));

    return {
      summary: {
        totalDocuments: docs.length,
        completedDocuments,
        failedDocuments,
        totalSizeBytes,
        totalChunks,
        avgChunkLength,
        minChunkLength: lengths.length ? lengths[0]! : null,
        maxChunkLength: lengths.length ? lengths[lengths.length - 1]! : null,
        p50ChunkLength: percentile(lengths, 50),
        p95ChunkLength: percentile(lengths, 95),
        dirtyChunks,
        hitChunks,
        coverageRate: totalChunks ? hitChunks / totalChunks : null,
      },
      lengthHistogram: LENGTH_BUCKETS.map((b, i) => ({ label: b.label, count: bucketCounts[i] ?? 0 })),
      statuses: [...statusMap.entries()].map(([status, count]) => ({ status, count })),
      documents: items,
      dirtySamples,
    };
  }
}
