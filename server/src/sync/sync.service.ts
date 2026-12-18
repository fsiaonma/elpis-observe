import { Inject, Injectable, Logger } from '@nestjs/common';
import fs from 'fs';
import path from 'path';
import { ApiError } from '../common/errors.js';
import { APP_CONFIG, AppConfig } from '../config.js';
import { DatabaseService } from '../db/database.service.js';
import { IngestService } from '../ingest/ingest.service.js';
import { toMillis } from '../ingest/normalize.js';
import { KnowledgeBaseConfig, ProjectsService } from '../projects/projects.service.js';
import { hasControlChars, visiblePreview } from '../rag/hits.js';

export interface SyncReport {
  dataDir: string;
  syncedAt: number;
  durationMs: number;
  kbsSynced: number;
  documentsSynced: number;
  chunksSynced: number;
  tracesCreated: number;
  tracesUpdated: number;
  tracesUnchanged: number;
  tracesSkipped: number;
  errors: string[];
}

export interface SyncStatus {
  dataDir: string | null;
  suggestedDataDir: string | null;
  allowedLocalRoots: string[];
  lastSyncAt: number | null;
  lastReport: SyncReport | null;
}

const KEY_DATA_DIR = 'sync.ragDataDir';
const KEY_LAST_AT = 'sync.lastSyncAt';
const KEY_LAST_REPORT = 'sync.lastReport';

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly database: DatabaseService,
    private readonly projects: ProjectsService,
    private readonly ingest: IngestService,
  ) {}

  private getSetting(key: string): string | null {
    const row = this.database.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  private setSetting(key: string, value: string): void {
    this.database.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  status(): SyncStatus {
    const rawReport = this.getSetting(KEY_LAST_REPORT);
    let lastReport: SyncReport | null = null;
    if (rawReport) {
      try {
        lastReport = JSON.parse(rawReport) as SyncReport;
      } catch {
        lastReport = null;
      }
    }
    const lastAtRaw = this.getSetting(KEY_LAST_AT);
    return {
      dataDir: this.getSetting(KEY_DATA_DIR),
      suggestedDataDir: this.config.suggestedRagDataDir,
      allowedLocalRoots: this.config.allowedLocalRoots,
      lastSyncAt: lastAtRaw ? Number(lastAtRaw) : null,
      lastReport,
    };
  }

  private resolveSafeDir(inputDir: string): string {
    const trimmed = inputDir.trim();
    if (!trimmed) {
      throw ApiError.badRequest('请填写本地 elpis-rag/data 目录路径');
    }
    const resolved = path.resolve(trimmed);
    if (!fs.existsSync(resolved)) {
      throw ApiError.badRequest(`目录不存在：${resolved}`);
    }
    const real = fs.realpathSync(resolved);
    if (!fs.statSync(real).isDirectory()) {
      throw ApiError.badRequest(`路径不是目录：${real}`);
    }
    const allowed = this.config.allowedLocalRoots.map((r) => {
      try {
        return fs.realpathSync(r);
      } catch {
        return path.resolve(r);
      }
    });
    if (!allowed.length) {
      throw ApiError.badRequest('未配置 OBSERVE_ALLOWED_LOCAL_ROOTS，禁止读取本地目录');
    }
    const ok = allowed.some((root) => real === root || real.startsWith(root + path.sep));
    if (!ok) {
      throw ApiError.badRequest(`目录不在允许的根目录范围内（允许：${allowed.join(', ')}）`);
    }
    return real;
  }

  /**
   * 只读扫描 elpis-rag/data 目录：
   *  - knowledge-bases/*.json
   *  - documents/<docId>/meta.json + chunks.json
   *  - rag-traces/*.json
   */
  syncDirectory(inputDir?: string): SyncReport {
    const started = Date.now();
    const target = inputDir?.trim() || this.getSetting(KEY_DATA_DIR) || this.config.suggestedRagDataDir || '';
    const dataDir = this.resolveSafeDir(target);

    const errors: string[] = [];
    let kbsSynced = 0;
    let documentsSynced = 0;
    let chunksSynced = 0;
    let tracesCreated = 0;
    let tracesUpdated = 0;
    let tracesUnchanged = 0;
    let tracesSkipped = 0;

    // 1. 同步 knowledge-bases/*.json
    const kbDir = path.join(dataDir, 'knowledge-bases');
    if (fs.existsSync(kbDir) && fs.statSync(kbDir).isDirectory()) {
      for (const file of fs.readdirSync(kbDir)) {
        if (!file.endsWith('.json')) continue;
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(kbDir, file), 'utf-8')) as {
            id?: string;
            name?: string;
            description?: string;
            tags?: string[];
            status?: string;
            config?: KnowledgeBaseConfig;
          };
          if (!raw.id || typeof raw.id !== 'string') continue;
          this.projects.upsertFromRagKb({
            id: raw.id,
            name: raw.name,
            description: raw.description,
            tags: raw.tags,
            status: raw.status,
            config: raw.config,
          });
          kbsSynced += 1;
        } catch (e) {
          errors.push(`knowledge-bases/${file}: ${(e as Error).message}`);
        }
      }
    }

    // 2. 同步 documents/<docId>/{meta.json, chunks.json}
    const docsDir = path.join(dataDir, 'documents');
    const seenDocsByProject = new Map<string, Set<string>>();
    if (fs.existsSync(docsDir) && fs.statSync(docsDir).isDirectory()) {
      const db = this.database.db;
      const upsertDoc = db.prepare(
        `INSERT INTO documents (
           project_id, doc_id, name, mime_type, extension, size, status, chunk_count,
           index_version, error, content_hash, uploaded_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, doc_id) DO UPDATE SET
           name = excluded.name,
           mime_type = excluded.mime_type,
           extension = excluded.extension,
           size = excluded.size,
           status = excluded.status,
           chunk_count = excluded.chunk_count,
           index_version = excluded.index_version,
           error = excluded.error,
           content_hash = excluded.content_hash,
           uploaded_at = excluded.uploaded_at,
           updated_at = excluded.updated_at`,
      );
      const clearDocChunks = db.prepare('DELETE FROM chunks WHERE project_id = ? AND doc_id = ?');
      const insertChunk = db.prepare(
        `INSERT OR REPLACE INTO chunks (
           project_id, doc_id, chunk_id, chunk_index, char_length, page, section,
           has_control_chars, preview
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const entry of fs.readdirSync(docsDir)) {
        const sub = path.join(docsDir, entry);
        if (!fs.statSync(sub).isDirectory()) continue;
        const metaPath = path.join(sub, 'meta.json');
        if (!fs.existsSync(metaPath)) continue;
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
          const kbId = typeof meta.knowledgeBaseId === 'string' ? meta.knowledgeBaseId.trim() : '';
          const docId = typeof meta.id === 'string' ? meta.id.trim() : entry;
          if (!kbId) continue;
          const kb = this.projects.ensureByKbId(kbId);

          const set = seenDocsByProject.get(kb.id) ?? new Set<string>();
          set.add(docId);
          seenDocsByProject.set(kb.id, set);

          const chunksPath = path.join(sub, 'chunks.json');
          let chunkList: Record<string, unknown>[] = [];
          if (fs.existsSync(chunksPath)) {
            const parsed = JSON.parse(fs.readFileSync(chunksPath, 'utf-8')) as unknown;
            if (Array.isArray(parsed)) {
              chunkList = parsed.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null);
            }
          }

          db.transaction(() => {
            upsertDoc.run(
              kb.id,
              docId,
              typeof meta.name === 'string' ? meta.name : docId,
              typeof meta.mimeType === 'string' ? meta.mimeType : '',
              typeof meta.extension === 'string' ? meta.extension : '',
              typeof meta.size === 'number' ? meta.size : 0,
              typeof meta.status === 'string' ? meta.status : 'completed',
              typeof meta.chunkCount === 'number' ? meta.chunkCount : chunkList.length,
              typeof meta.indexVersion === 'number' ? meta.indexVersion : 1,
              typeof meta.error === 'string' ? meta.error : null,
              typeof meta.contentHash === 'string' ? meta.contentHash : '',
              toMillis(meta.uploadedAt),
              toMillis(meta.updatedAt),
            );
            clearDocChunks.run(kb.id, docId);
            chunkList.forEach((c, idx) => {
              const content = typeof c.content === 'string' ? c.content : '';
              const chunkId = typeof c.chunkId === 'string' && c.chunkId ? c.chunkId : `${docId}#${idx}`;
              insertChunk.run(
                kb.id,
                docId,
                chunkId,
                typeof c.chunkIndex === 'number' ? c.chunkIndex : idx,
                content.length,
                typeof c.page === 'number' ? c.page : null,
                typeof c.section === 'string' ? c.section : null,
                hasControlChars(content) ? 1 : 0,
                visiblePreview(content),
              );
            });
          })();
          documentsSynced += 1;
          chunksSynced += chunkList.length;
        } catch (e) {
          errors.push(`documents/${entry}: ${(e as Error).message}`);
        }
      }
    }

    // 3. 同步 rag-traces/*.json
    const tracesDir = path.join(dataDir, 'rag-traces');
    const touchedProjects = new Set<string>(seenDocsByProject.keys());
    if (fs.existsSync(tracesDir) && fs.statSync(tracesDir).isDirectory()) {
      for (const file of fs.readdirSync(tracesDir)) {
        if (!file.endsWith('.json')) continue;
        try {
          const record = JSON.parse(fs.readFileSync(path.join(tracesDir, file), 'utf-8')) as Record<string, unknown>;
          const kbId = typeof record.knowledgeBaseId === 'string' ? record.knowledgeBaseId.trim() : '';
          if (!kbId) {
            tracesSkipped += 1;
            continue;
          }
          const kb = this.projects.ensureByKbId(kbId);
          const result = this.ingest.importSingleRecord(kb.id, record, file, null, started);
          touchedProjects.add(kb.id);
          if (result === 'created') tracesCreated += 1;
          else if (result === 'updated') tracesUpdated += 1;
          else tracesUnchanged += 1;
        } catch (e) {
          errors.push(`rag-traces/${file}: ${(e as Error).message}`);
        }
      }
    }

    const syncedAt = Date.now();
    for (const pid of touchedProjects) {
      this.projects.update(pid, { lastSyncedAt: syncedAt });
    }

    const report: SyncReport = {
      dataDir,
      syncedAt,
      durationMs: syncedAt - started,
      kbsSynced,
      documentsSynced,
      chunksSynced,
      tracesCreated,
      tracesUpdated,
      tracesUnchanged,
      tracesSkipped,
      errors: errors.slice(0, 50),
    };

    this.setSetting(KEY_DATA_DIR, dataDir);
    this.setSetting(KEY_LAST_AT, String(syncedAt));
    this.setSetting(KEY_LAST_REPORT, JSON.stringify(report));
    this.logger.log(
      `sync ${dataDir}: kbs=${kbsSynced} docs=${documentsSynced} chunks=${chunksSynced} ` +
        `traces=+${tracesCreated}/~${tracesUpdated}/=${tracesUnchanged} errors=${errors.length} (${report.durationMs}ms)`,
    );
    return report;
  }
}
