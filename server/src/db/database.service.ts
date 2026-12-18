import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { APP_CONFIG, AppConfig } from '../config.js';

/**
 * 迁移按顺序执行，已执行的版本记录在 schema_migrations。
 * 只追加，不修改已发布的迁移。
 */
const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE projects (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        description   TEXT NOT NULL DEFAULT '',
        -- 采集数据没有记录模型时，用它来估算成本（仅用于计价，不改写数据）
        default_model TEXT,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      );

      CREATE TABLE uploads (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        created_at      INTEGER NOT NULL,
        file_count      INTEGER NOT NULL,
        created_count   INTEGER NOT NULL,
        updated_count   INTEGER NOT NULL,
        unchanged_count INTEGER NOT NULL,
        failed_count    INTEGER NOT NULL,
        report          TEXT NOT NULL
      );
      CREATE INDEX idx_uploads_project ON uploads(project_id, created_at DESC);

      CREATE TABLE traces (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        trace_id        TEXT NOT NULL,
        source          TEXT NOT NULL,
        name            TEXT NOT NULL,
        kind            TEXT,
        status          TEXT NOT NULL,
        input_preview   TEXT NOT NULL DEFAULT '',
        input           TEXT,
        output          TEXT,
        started_at      INTEGER,
        ended_at        INTEGER,
        duration_ms     INTEGER,
        input_tokens    INTEGER,
        output_tokens   INTEGER,
        total_tokens    INTEGER,
        models          TEXT NOT NULL DEFAULT '[]',
        span_count      INTEGER NOT NULL DEFAULT 0,
        error_count     INTEGER NOT NULL DEFAULT 0,
        -- 被其他运行通过 delegation 委派出来的子运行，指向父运行
        parent_trace_id TEXT,
        metadata        TEXT NOT NULL DEFAULT '{}',
        -- 上传的原始记录，原样保留
        raw             TEXT NOT NULL,
        content_hash    TEXT NOT NULL,
        file_name       TEXT,
        upload_id       TEXT,
        imported_at     INTEGER NOT NULL,
        UNIQUE (project_id, trace_id)
      );
      CREATE INDEX idx_traces_project_time     ON traces(project_id, started_at DESC);
      CREATE INDEX idx_traces_project_status   ON traces(project_id, status, started_at DESC);
      CREATE INDEX idx_traces_project_name     ON traces(project_id, name, started_at DESC);
      CREATE INDEX idx_traces_project_duration ON traces(project_id, duration_ms DESC);
      CREATE INDEX idx_traces_project_tokens   ON traces(project_id, total_tokens DESC);
      CREATE INDEX idx_traces_project_parent   ON traces(project_id, parent_trace_id);

      CREATE TABLE spans (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        trace_pk        INTEGER NOT NULL REFERENCES traces(id) ON DELETE CASCADE,
        span_id         TEXT NOT NULL,
        parent_span_id  TEXT,
        seq             INTEGER NOT NULL,
        depth           INTEGER NOT NULL DEFAULT 0,
        name            TEXT NOT NULL,
        type            TEXT NOT NULL,
        category        TEXT NOT NULL,
        status          TEXT NOT NULL,
        started_at      INTEGER,
        ended_at        INTEGER,
        -- 采集数据里记录的耗时
        duration_ms     INTEGER,
        -- 用于时间线/统计的耗时；timing = 'inferred' 时按距上一步的间隔推算
        elapsed_ms      INTEGER,
        timing          TEXT NOT NULL DEFAULT 'recorded',
        input           TEXT,
        output          TEXT,
        metadata        TEXT NOT NULL DEFAULT '{}',
        model           TEXT,
        input_tokens    INTEGER,
        output_tokens   INTEGER,
        total_tokens    INTEGER,
        error_code      TEXT,
        error_message   TEXT,
        linked_trace_id TEXT
      );
      CREATE INDEX idx_spans_trace            ON spans(trace_pk, seq);
      CREATE INDEX idx_spans_project_category ON spans(project_id, category);
      CREATE INDEX idx_spans_project_status   ON spans(project_id, status);
      CREATE INDEX idx_spans_project_model    ON spans(project_id, model);
      CREATE INDEX idx_spans_project_linked   ON spans(project_id, linked_trace_id);

      CREATE TABLE model_prices (
        model              TEXT PRIMARY KEY,
        input_per_million  REAL NOT NULL,
        output_per_million REAL NOT NULL,
        updated_at         INTEGER NOT NULL
      );

      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    sql: `
      -- 为 projects 表补充 elpis-rag 知识库元数据与配置快照
      ALTER TABLE projects ADD COLUMN kb_id          TEXT;
      ALTER TABLE projects ADD COLUMN tags           TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE projects ADD COLUMN status         TEXT NOT NULL DEFAULT 'ready';
      ALTER TABLE projects ADD COLUMN config         TEXT;
      ALTER TABLE projects ADD COLUMN last_synced_at INTEGER;
      CREATE UNIQUE INDEX idx_projects_kb_id ON projects(kb_id) WHERE kb_id IS NOT NULL;

      -- 为 traces 表补充 knowledge_base_id 索引并从历史 metadata 回填
      ALTER TABLE traces ADD COLUMN knowledge_base_id TEXT;
      UPDATE traces SET knowledge_base_id = json_extract(metadata, '$.knowledgeBaseId')
        WHERE knowledge_base_id IS NULL AND json_extract(metadata, '$.knowledgeBaseId') IS NOT NULL;
      CREATE INDEX idx_traces_kb_id ON traces(knowledge_base_id);

      -- 如果已有项目没有绑定 kb_id，且其内部所有 trace 都属于同一个 knowledge_base_id，自动绑定以便后续同步复用
      UPDATE projects
         SET kb_id = (
           SELECT knowledge_base_id FROM traces
            WHERE traces.project_id = projects.id AND knowledge_base_id IS NOT NULL
            GROUP BY knowledge_base_id
            HAVING (SELECT COUNT(DISTINCT knowledge_base_id) FROM traces t2 WHERE t2.project_id = projects.id AND t2.knowledge_base_id IS NOT NULL) = 1
         )
       WHERE kb_id IS NULL;

      -- 知识库文档元数据（来自 elpis-rag/data/documents/<docId>/meta.json）
      CREATE TABLE documents (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        doc_id        TEXT NOT NULL,
        name          TEXT NOT NULL,
        mime_type     TEXT NOT NULL DEFAULT '',
        extension     TEXT NOT NULL DEFAULT '',
        size          INTEGER NOT NULL DEFAULT 0,
        status        TEXT NOT NULL DEFAULT 'completed',
        chunk_count   INTEGER NOT NULL DEFAULT 0,
        index_version INTEGER NOT NULL DEFAULT 1,
        error         TEXT,
        content_hash  TEXT NOT NULL DEFAULT '',
        uploaded_at   INTEGER,
        updated_at    INTEGER,
        UNIQUE (project_id, doc_id)
      );
      CREATE INDEX idx_documents_project ON documents(project_id, updated_at DESC);

      -- 文档分块摘要（来自 elpis-rag/data/documents/<docId>/chunks.json）
      CREATE TABLE chunks (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        doc_id            TEXT NOT NULL,
        chunk_id          TEXT NOT NULL,
        chunk_index       INTEGER NOT NULL DEFAULT 0,
        char_length       INTEGER NOT NULL DEFAULT 0,
        page              INTEGER,
        section           TEXT,
        has_control_chars INTEGER NOT NULL DEFAULT 0,
        preview           TEXT NOT NULL DEFAULT '',
        UNIQUE (project_id, chunk_id)
      );
      CREATE INDEX idx_chunks_project_doc ON chunks(project_id, doc_id);
      CREATE INDEX idx_chunks_project_dirty ON chunks(project_id, has_control_chars);
    `,
  },
];

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly db: Database.Database;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    if (config.databasePath !== ':memory:') {
      fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
    }
    this.db = new Database(config.databasePath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('synchronous = NORMAL');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    const applied = new Set(
      (this.db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map(
        (r) => r.version,
      ),
    );
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) {
        continue;
      }
      this.db.transaction(() => {
        this.db.exec(m.sql);
        this.db
          .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(m.version, Date.now());
      })();
      this.logger.log(`Applied migration v${m.version}`);
    }
  }

  onModuleDestroy(): void {
    this.db.close();
  }
}
