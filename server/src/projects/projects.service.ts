import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ApiError } from '../common/errors.js';
import { DatabaseService } from '../db/database.service.js';
import { extractSpanHits } from '../rag/hits.js';

export interface KnowledgeBaseConfig {
  embeddingModelKey?: string;
  llmModelKey?: string;
  vectorStore?: {
    driver?: string;
    collection?: string;
    url?: string;
  };
  chunking?: {
    strategy?: string;
    size?: number;
    overlap?: number;
  };
  retrieval?: {
    topK?: number;
    scoreThreshold?: number;
  };
  prompts?: {
    system?: string;
    contextTemplate?: string;
  };
}

export interface Project {
  id: string;
  /** 对应的 elpis-rag knowledgeBaseId，用于同步与上传自动归类。 */
  kbId: string | null;
  name: string;
  description: string;
  tags: string[];
  status: string;
  config: KnowledgeBaseConfig | null;
  defaultModel: string | null;
  lastSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectStats {
  traceCount: number;
  rootTraceCount: number;
  chatCount: number;
  retrievalCount: number;
  spanCount: number;
  errorTraceCount: number;
  incompleteTraceCount: number;
  totalTokens: number | null;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  avgTop1Score: number | null;
  zeroHitCount: number;
  documentCount: number;
  failedDocumentCount: number;
  chunkCount: number;
  dirtyChunkCount: number;
  firstTraceAt: number | null;
  lastTraceAt: number | null;
  lastUploadAt: number | null;
  sources: { source: string; count: number }[];
}

interface ProjectRow {
  id: string;
  kb_id: string | null;
  name: string;
  description: string;
  tags: string | null;
  status: string | null;
  config: string | null;
  default_model: string | null;
  last_synced_at: number | null;
  created_at: number;
  updated_at: number;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  kbId: r.kb_id ?? null,
  name: r.name,
  description: r.description,
  tags: safeJson<string[]>(r.tags, []),
  status: r.status || 'ready',
  config: safeJson<KnowledgeBaseConfig | null>(r.config, null),
  defaultModel: r.default_model,
  lastSyncedAt: r.last_synced_at ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
}

@Injectable()
export class ProjectsService {
  constructor(private readonly database: DatabaseService) {}

  capabilities(id: string, project?: Project): { hasAgent: boolean; hasRag: boolean } {
    const p = project ?? this.require(id);
    const db = this.database.db;
    const sources = db
      .prepare('SELECT DISTINCT source FROM traces WHERE project_id = ?')
      .all(id) as { source: string }[];
    const hasAgent = sources.some((s) => s.source === 'elpis-agent');
    const docs = (db.prepare('SELECT COUNT(*) AS n FROM documents WHERE project_id = ?').get(id) as { n: number }).n;
    const hasRag =
      !!p.kbId ||
      !!p.lastSyncedAt ||
      docs > 0 ||
      sources.some((s) => s.source === 'elpis-rag');
    return { hasAgent, hasRag };
  }

  list(): (Project & { stats: ProjectStats; hasAgent: boolean; hasRag: boolean })[] {
    const rows = this.database.db
      .prepare('SELECT * FROM projects ORDER BY created_at DESC')
      .all() as ProjectRow[];
    return rows.map((r) => {
      const project = toProject(r);
      return { ...project, stats: this.stats(r.id), ...this.capabilities(r.id, project) };
    });
  }

  /** 知识库不存在时抛 404；所有按知识库读取数据的入口都先经过这里。 */
  require(id: string): Project {
    const row = this.database.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as
      | ProjectRow
      | undefined;
    if (!row) {
      throw ApiError.notFound('知识库不存在');
    }
    return toProject(row);
  }

  findByKbId(kbId: string): Project | null {
    const row = this.database.db
      .prepare('SELECT * FROM projects WHERE kb_id = ? OR id = ? LIMIT 1')
      .get(kbId, kbId) as ProjectRow | undefined;
    return row ? toProject(row) : null;
  }

  create(input: {
    id?: string;
    kbId?: string | null;
    name: string;
    description?: string;
    tags?: string[];
    status?: string;
    config?: KnowledgeBaseConfig | null;
    defaultModel?: string | null;
  }): Project {
    const now = Date.now();
    const id = input.id?.trim() || randomUUID();
    const kbId = input.kbId?.trim() || null;
    if (kbId) {
      const existing = this.findByKbId(kbId);
      if (existing) {
        throw ApiError.badRequest(`knowledgeBaseId "${kbId}" 已绑定到知识库「${existing.name}」`);
      }
    }
    this.database.db
      .prepare(
        `INSERT INTO projects (id, kb_id, name, description, tags, status, config, default_model, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        kbId,
        input.name,
        input.description ?? '',
        JSON.stringify(input.tags ?? []),
        input.status ?? 'ready',
        input.config ? JSON.stringify(input.config) : null,
        input.defaultModel || null,
        now,
        now,
      );
    return this.require(id);
  }

  update(
    id: string,
    patch: {
      kbId?: string | null;
      name?: string;
      description?: string;
      tags?: string[];
      status?: string;
      config?: KnowledgeBaseConfig | null;
      defaultModel?: string | null;
      lastSyncedAt?: number | null;
    },
  ): Project {
    const current = this.require(id);
    const nextKbId = patch.kbId === undefined ? current.kbId : patch.kbId?.trim() || null;
    if (nextKbId && nextKbId !== current.kbId) {
      const existing = this.findByKbId(nextKbId);
      if (existing && existing.id !== id) {
        throw ApiError.badRequest(`knowledgeBaseId "${nextKbId}" 已绑定到知识库「${existing.name}」`);
      }
    }
    this.database.db
      .prepare(
        `UPDATE projects
            SET kb_id = ?, name = ?, description = ?, tags = ?, status = ?, config = ?,
                default_model = ?, last_synced_at = ?, updated_at = ?
          WHERE id = ?`,
      )
      .run(
        nextKbId,
        patch.name ?? current.name,
        patch.description ?? current.description,
        JSON.stringify(patch.tags ?? current.tags),
        patch.status ?? current.status,
        patch.config === undefined
          ? current.config
            ? JSON.stringify(current.config)
            : null
          : patch.config
            ? JSON.stringify(patch.config)
            : null,
        patch.defaultModel === undefined ? current.defaultModel : patch.defaultModel || null,
        patch.lastSyncedAt === undefined ? current.lastSyncedAt : patch.lastSyncedAt,
        Date.now(),
        id,
      );
    return this.require(id);
  }

  /** 按 knowledgeBaseId 查找或创建占位知识库（用于上传自动归类或同步）。 */
  ensureByKbId(kbId: string): Project {
    const existing = this.findByKbId(kbId);
    if (existing) return existing;
    return this.create({ id: kbId, kbId, name: kbId });
  }

  /** 从 elpis-rag/data/knowledge-bases/<id>.json 同步知识库配置与元信息。 */
  upsertFromRagKb(raw: {
    id: string;
    name?: string;
    description?: string;
    tags?: string[];
    status?: string;
    config?: KnowledgeBaseConfig;
  }): Project {
    const existing = this.findByKbId(raw.id);
    const now = Date.now();
    if (existing) {
      return this.update(existing.id, {
        kbId: raw.id,
        name: raw.name || existing.name,
        description: raw.description ?? existing.description,
        tags: Array.isArray(raw.tags) ? raw.tags : existing.tags,
        status: raw.status || existing.status,
        config: raw.config ?? existing.config,
        defaultModel: existing.defaultModel ?? raw.config?.llmModelKey ?? null,
        lastSyncedAt: now,
      });
    }
    const created = this.create({
      id: raw.id,
      kbId: raw.id,
      name: raw.name || raw.id,
      description: raw.description ?? '',
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      status: raw.status || 'ready',
      config: raw.config ?? null,
      defaultModel: raw.config?.llmModelKey ?? null,
    });
    return this.update(created.id, { lastSyncedAt: now });
  }

  remove(id: string): void {
    this.require(id);
    // traces / spans / uploads / documents / chunks 通过外键级联删除
    this.database.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  stats(id: string): ProjectStats {
    const db = this.database.db;
    const t = db
      .prepare(
        `SELECT COUNT(*) AS trace_count,
                SUM(parent_trace_id IS NULL) AS root_count,
                SUM(kind = 'chat') AS chat_count,
                SUM(kind = 'retrieval') AS retrieval_count,
                SUM(parent_trace_id IS NULL AND error_count > 0) AS error_count,
                SUM(parent_trace_id IS NULL AND status = 'incomplete') AS incomplete_count,
                SUM(CASE WHEN parent_trace_id IS NULL THEN total_tokens END) AS total_tokens,
                AVG(CASE WHEN parent_trace_id IS NULL THEN duration_ms END) AS avg_latency_ms,
                MIN(started_at) AS first_at,
                MAX(started_at) AS last_at,
                COALESCE(SUM(span_count), 0) AS span_count
           FROM traces WHERE project_id = ?`,
      )
      .get(id) as Record<string, number | null>;

    const durs = (
      db
        .prepare(
          'SELECT duration_ms FROM traces WHERE project_id = ? AND parent_trace_id IS NULL AND duration_ms IS NOT NULL ORDER BY duration_ms ASC',
        )
        .all(id) as { duration_ms: number }[]
    ).map((r) => r.duration_ms);

    const upload = db
      .prepare('SELECT MAX(created_at) AS at FROM uploads WHERE project_id = ?')
      .get(id) as { at: number | null };

    const doc = db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(status = 'failed') AS failed FROM documents WHERE project_id = ?`,
      )
      .get(id) as { total: number; failed: number | null };

    const chunk = db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(has_control_chars = 1) AS dirty FROM chunks WHERE project_id = ?`,
      )
      .get(id) as { total: number; dirty: number | null };

    // 计算检索 Top-1 均分与零命中次数
    const retSpans = db
      .prepare(
        `SELECT trace_pk, output FROM spans
          WHERE project_id = ? AND category IN ('retrieval', 'rerank')
          ORDER BY trace_pk, seq ASC`,
      )
      .all(id) as { trace_pk: number; output: string | null }[];
    const lastByTrace = new Map<number, string | null>();
    for (const s of retSpans) {
      lastByTrace.set(s.trace_pk, s.output);
    }
    let top1Sum = 0;
    let top1Count = 0;
    let zeroHitCount = 0;
    for (const out of lastByTrace.values()) {
      const hits = extractSpanHits(out);
      if (!hits) continue;
      if (!hits.length) {
        zeroHitCount += 1;
        continue;
      }
      if (hits[0]!.score !== null) {
        top1Sum += hits[0]!.score;
        top1Count += 1;
      }
    }

    const sources = db
      .prepare(
        'SELECT source, COUNT(*) AS count FROM traces WHERE project_id = ? GROUP BY source ORDER BY count DESC',
      )
      .all(id) as { source: string; count: number }[];

    return {
      traceCount: t.trace_count ?? 0,
      rootTraceCount: t.root_count ?? 0,
      chatCount: t.chat_count ?? 0,
      retrievalCount: t.retrieval_count ?? 0,
      spanCount: t.span_count ?? 0,
      errorTraceCount: t.error_count ?? 0,
      incompleteTraceCount: t.incomplete_count ?? 0,
      totalTokens: t.total_tokens,
      avgLatencyMs: t.avg_latency_ms ?? null,
      p95LatencyMs: percentile(durs, 95),
      avgTop1Score: top1Count ? top1Sum / top1Count : null,
      zeroHitCount,
      documentCount: doc.total ?? 0,
      failedDocumentCount: doc.failed ?? 0,
      chunkCount: chunk.total ?? 0,
      dirtyChunkCount: chunk.dirty ?? 0,
      firstTraceAt: t.first_at,
      lastTraceAt: t.last_at,
      lastUploadAt: upload.at,
      sources,
    };
  }
}
