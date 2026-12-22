import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { DatabaseService } from '../db/database.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import { mergeObserveMeta, usageStatusOf } from './evidence.js';
import { MAX_RECORDS_PER_FILE, type TimingMode } from './limits.js';
import { NormalizedTrace, detectSource, normalizeTrace, parseTraceFile } from './normalize.js';
import { rebuildAgentGraph } from './relations.js';

export interface UploadedFile {
  name: string;
  content: Buffer | string;
}

export type TraceImportResult = 'created' | 'updated' | 'unchanged';

export interface FileReport {
  fileName: string;
  status: 'ok' | 'partial' | 'failed';
  error?: string;
  traces: { traceId: string; source: string; name: string; result: TraceImportResult; kbId?: string | null; projectId?: string }[];
  /** 文件内无法导入的记录（文件整体可解析，但个别记录不合格）。 */
  recordErrors?: string[];
}

export interface UploadReport {
  id: string;
  projectId: string;
  createdAt: number;
  fileCount: number;
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
  files: FileReport[];
}

export interface ImportOptions {
  timingMode?: TimingMode;
}

const json = (v: unknown): string | null => (v === undefined ? null : JSON.stringify(v));

function contentHash(raw: string, source: string, timingMode: TimingMode): string {
  const payload = source === 'elpis-agent' ? `${raw}\0${timingMode}` : raw;
  return createHash('sha256').update(payload).digest('hex');
}

function coverageOf(trace: NormalizedTrace): 'complete' | 'missing' {
  const delegations = trace.spans.filter((s) => s.type === 'delegation');
  if (!delegations.length) return 'complete';
  const nested = new Set(trace.spans.filter((s) => s.parentSpanId).map((s) => s.parentSpanId));
  return delegations.every((d) => nested.has(d.spanId) || !d.linkedTraceId) ? 'complete' : 'missing';
}

@Injectable()
export class IngestService {
  private readonly logger = new Logger(IngestService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly projects: ProjectsService,
  ) {}

  /**
   * 上传并按 Trace 内的 knowledgeBaseId 自动归类到对应知识库。
   * 找不到对应知识库时自动创建占位知识库。
   */
  importFilesAuto(files: UploadedFile[]): UploadReport & { routedKbs: { id: string; kbId: string; name: string; count: number }[] } {
    const uploadId = randomUUID();
    const createdAt = Date.now();
    const reports: FileReport[] = [];
    const routed = new Map<string, { id: string; kbId: string; name: string; count: number }>();
    const touched = new Set<string>();

    for (const file of files) {
      const report: FileReport = { fileName: file.name, status: 'ok', traces: [] };
      reports.push(report);
      let records: unknown[];
      try {
        const text = typeof file.content === 'string' ? file.content : file.content.toString('utf-8');
        records = parseTraceFile(text);
        this.assertRecordLimit(records);
      } catch (error) {
        report.status = 'failed';
        report.error = (error as Error).message;
        continue;
      }

      const recordErrors: string[] = [];
      records.forEach((record, index) => {
        try {
          const trace = normalizeTrace(record);
          const kbId = typeof trace.metadata.knowledgeBaseId === 'string' && trace.metadata.knowledgeBaseId.trim()
            ? trace.metadata.knowledgeBaseId.trim()
            : null;
          if (!kbId) {
            throw new Error('缺少 knowledgeBaseId 字段，无法自动归类到知识库');
          }
          const kb = this.projects.ensureByKbId(kbId);
          const result = this.database.db.transaction(() =>
            this.upsertTrace(kb.id, trace, record, file.name, uploadId, createdAt, 'auto'),
          )();
          touched.add(kb.id);
          report.traces.push({
            traceId: trace.traceId,
            source: trace.source,
            name: trace.name,
            result,
            kbId,
            projectId: kb.id,
          });
          const entry = routed.get(kb.id) ?? { id: kb.id, kbId, name: kb.name, count: 0 };
          entry.count += 1;
          routed.set(kb.id, entry);
        } catch (error) {
          recordErrors.push(
            records.length > 1
              ? `第 ${index + 1} 条记录：${(error as Error).message}`
              : (error as Error).message,
          );
        }
      });

      if (recordErrors.length) {
        if (report.traces.length) {
          report.status = 'partial';
          report.recordErrors = recordErrors;
        } else {
          report.status = 'failed';
          report.error = recordErrors[0];
        }
      }
    }

    for (const projectId of touched) {
      this.database.db.transaction(() => rebuildAgentGraph(this.database.db, projectId))();
    }

    const count = (r: TraceImportResult) =>
      reports.reduce((n, f) => n + f.traces.filter((t) => t.result === r).length, 0);
    return {
      id: uploadId,
      projectId: 'auto',
      createdAt,
      fileCount: files.length,
      created: count('created'),
      updated: count('updated'),
      unchanged: count('unchanged'),
      failed: reports.filter((f) => f.status !== 'ok').length,
      files: reports,
      routedKbs: [...routed.values()],
    };
  }

  /** 供本地目录同步服务复用：直接写入单条原始 Trace 记录。 */
  importSingleRecord(
    projectId: string,
    record: unknown,
    fileName: string,
    uploadId: string | null = null,
    now = Date.now(),
  ): TraceImportResult {
    const trace = normalizeTrace(record);
    const result = this.database.db.transaction(() =>
      this.upsertTrace(projectId, trace, record, fileName, uploadId, now, 'auto'),
    )();
    if (trace.source === 'elpis-agent') {
      this.database.db.transaction(() => rebuildAgentGraph(this.database.db, projectId))();
    }
    return result;
  }

  /**
   * 导入一批文件。每个文件单独处理：坏文件只影响自己，并在报告里说明原因。
   * 同一项目内按 traceId 幂等：内容没变则跳过，变了（例如运行结束后重新导出）则整体替换。
   */
  importFiles(projectId: string, files: UploadedFile[], options: ImportOptions = {}): UploadReport {
    const timingMode = options.timingMode ?? 'auto';
    const uploadId = randomUUID();
    const createdAt = Date.now();
    const reports: FileReport[] = [];

    for (const file of files) {
      const report: FileReport = { fileName: file.name, status: 'ok', traces: [] };
      reports.push(report);
      let records: unknown[];
      try {
        const text = typeof file.content === 'string' ? file.content : file.content.toString('utf-8');
        records = parseTraceFile(text);
        this.assertRecordLimit(records);
      } catch (error) {
        report.status = 'failed';
        report.error = (error as Error).message;
        continue;
      }

      const recordErrors: string[] = [];
      records.forEach((record, index) => {
        try {
          const source = detectSource(record);
          const trace = normalizeTrace(record, source === 'elpis-agent' ? { timingMode } : {});
          const result = this.database.db.transaction(() =>
            this.upsertTrace(projectId, trace, record, file.name, uploadId, createdAt, timingMode),
          )();
          report.traces.push({
            traceId: trace.traceId,
            source: trace.source,
            name: trace.name,
            result,
          });
        } catch (error) {
          recordErrors.push(
            records.length > 1
              ? `第 ${index + 1} 条记录：${(error as Error).message}`
              : (error as Error).message,
          );
        }
      });

      if (recordErrors.length) {
        if (report.traces.length) {
          report.status = 'partial';
          report.recordErrors = recordErrors;
        } else {
          report.status = 'failed';
          report.error = recordErrors[0];
        }
      }
    }

    this.database.db.transaction(() => rebuildAgentGraph(this.database.db, projectId))();

    const count = (r: TraceImportResult) =>
      reports.reduce((n, f) => n + f.traces.filter((t) => t.result === r).length, 0);
    const summary: UploadReport = {
      id: uploadId,
      projectId,
      createdAt,
      fileCount: files.length,
      created: count('created'),
      updated: count('updated'),
      unchanged: count('unchanged'),
      failed: reports.filter((f) => f.status !== 'ok').length,
      files: reports,
    };

    this.database.db
      .prepare(
        `INSERT INTO uploads (id, project_id, created_at, file_count, created_count, updated_count,
                              unchanged_count, failed_count, report)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        uploadId, projectId, createdAt, summary.fileCount, summary.created, summary.updated,
        summary.unchanged, summary.failed, JSON.stringify(reports),
      );
    this.logger.log(
      `upload ${uploadId} project=${projectId} files=${summary.fileCount} created=${summary.created} ` +
        `updated=${summary.updated} unchanged=${summary.unchanged} failed=${summary.failed}`,
    );
    return summary;
  }

  rebuildRelations(projectId: string): void {
    this.database.db.transaction(() => rebuildAgentGraph(this.database.db, projectId))();
  }

  private assertRecordLimit(records: unknown[]): void {
    if (records.length > MAX_RECORDS_PER_FILE) {
      throw new Error(`每文件最多 ${MAX_RECORDS_PER_FILE} 条记录`);
    }
  }

  private upsertTrace(
    projectId: string,
    trace: NormalizedTrace,
    record: unknown,
    fileName: string,
    uploadId: string | null,
    now: number,
    timingMode: TimingMode,
  ): TraceImportResult {
    const db = this.database.db;
    const raw = JSON.stringify(record);
    const hash = contentHash(raw, trace.source, timingMode);

    const existing = db
      .prepare('SELECT id, content_hash, source, metadata FROM traces WHERE project_id = ? AND trace_id = ?')
      .get(projectId, trace.traceId) as
      | { id: number; content_hash: string; source: string; metadata: string }
      | undefined;
    if (existing && existing.source !== trace.source) {
      throw new Error('同项目同 ID 已存在其他来源的记录，拒绝覆盖');
    }
    const legacyHash = createHash('sha256').update(raw).digest('hex');
    if (existing && (existing.content_hash === hash || (timingMode === 'auto' && existing.content_hash === legacyHash))) {
      return 'unchanged';
    }
    if (existing) {
      db.prepare('DELETE FROM traces WHERE id = ?').run(existing.id);
    }

    const knowledgeBaseId =
      typeof trace.metadata.knowledgeBaseId === 'string' && trace.metadata.knowledgeBaseId.trim()
        ? trace.metadata.knowledgeBaseId.trim()
        : null;

    const observe = {
      ...(trace.source === 'elpis-agent' ? { timingMode } : {}),
      coverage: coverageOf(trace),
      usageStatus: usageStatusOf(trace.spans),
    };
    const storedMeta = mergeObserveMeta(trace.metadata, observe);

    const info = db
      .prepare(
        `INSERT INTO traces (
           project_id, trace_id, source, name, kind, status, input_preview, input, output,
           started_at, ended_at, duration_ms, input_tokens, output_tokens, total_tokens, models,
           span_count, error_count, parent_trace_id, knowledge_base_id, metadata, raw, content_hash, file_name,
           upload_id, imported_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        projectId, trace.traceId, trace.source, trace.name, trace.kind, trace.status,
        trace.inputPreview, json(trace.input), json(trace.output), trace.startedAt, trace.endedAt,
        trace.durationMs, trace.inputTokens, trace.outputTokens, trace.totalTokens,
        JSON.stringify(trace.models), trace.spanCount, trace.errorCount, null,
        knowledgeBaseId, JSON.stringify(storedMeta), raw, hash, fileName, uploadId, now,
      );
    const tracePk = Number(info.lastInsertRowid);

    const insertSpan = db.prepare(
      `INSERT INTO spans (
         project_id, trace_pk, span_id, parent_span_id, seq, depth, name, type, category, status,
         started_at, ended_at, duration_ms, elapsed_ms, timing, input, output, metadata, model,
         input_tokens, output_tokens, total_tokens, error_code, error_message, linked_trace_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of trace.spans) {
      const spanMeta = s.ambiguousTiming
        ? { ...s.metadata, _observe: { ambiguousTiming: true } }
        : s.metadata;
      insertSpan.run(
        projectId, tracePk, s.spanId, s.parentSpanId, s.seq, s.depth, s.name, s.type, s.category,
        s.status, s.startedAt, s.endedAt, s.durationMs, s.elapsedMs, s.timing, json(s.input),
        json(s.output),
        JSON.stringify(spanMeta), s.model, s.inputTokens, s.outputTokens, s.totalTokens,
        s.errorCode, s.errorMessage, s.linkedTraceId,
      );
    }

    return existing ? 'updated' : 'created';
  }

  listUploads(projectId: string, limit = 30): Omit<UploadReport, 'files'>[] {
    return (
      this.database.db
        .prepare(
          `SELECT id, project_id, created_at, file_count, created_count, updated_count,
                  unchanged_count, failed_count
             FROM uploads WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`,
        )
        .all(projectId, limit) as Record<string, number | string>[]
    ).map((r) => ({
      id: r.id as string,
      projectId: r.project_id as string,
      createdAt: r.created_at as number,
      fileCount: r.file_count as number,
      created: r.created_count as number,
      updated: r.updated_count as number,
      unchanged: r.unchanged_count as number,
      failed: r.failed_count as number,
    }));
  }

  getUpload(projectId: string, uploadId: string): UploadReport | null {
    const r = this.database.db
      .prepare('SELECT * FROM uploads WHERE project_id = ? AND id = ?')
      .get(projectId, uploadId) as Record<string, number | string> | undefined;
    if (!r) {
      return null;
    }
    return {
      id: r.id as string,
      projectId: r.project_id as string,
      createdAt: r.created_at as number,
      fileCount: r.file_count as number,
      created: r.created_count as number,
      updated: r.updated_count as number,
      unchanged: r.unchanged_count as number,
      failed: r.failed_count as number,
      files: JSON.parse(r.report as string) as FileReport[],
    };
  }
}