import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AnalyticsService } from './analytics/analytics.service.js';
import { ApiError, ok, parse } from './common/errors.js';
import { loadConfig } from './config.js';
import { DatabaseService } from './db/database.service.js';
import { DocumentsService } from './documents/documents.service.js';
import { IngestService } from './ingest/ingest.service.js';
import { isTimingMode } from './ingest/limits.js';
import { ProjectsService } from './projects/projects.service.js';
import { PricingService } from './settings/pricing.service.js';
import { SyncService } from './sync/sync.service.js';
import { EvalService } from './traces/eval.service.js';
import { TracesService } from './traces/traces.service.js';

const config = loadConfig();

const name = z.string().trim().min(1, '不能为空').max(80);
const modelName = z.string().trim().min(1).max(120);
const kbIdSchema = z.string().trim().min(1).max(120);

const projectCreate = z.object({
  name,
  kbId: kbIdSchema.nullable().optional().or(z.literal('').transform(() => null)),
  description: z.string().trim().max(500).optional(),
  defaultModel: modelName.nullable().optional(),
});
const projectPatch = z.object({
  name: name.optional(),
  kbId: kbIdSchema.nullable().optional().or(z.literal('').transform(() => null)),
  description: z.string().trim().max(500).optional(),
  defaultModel: modelName.nullable().optional().or(z.literal('').transform(() => null)),
});

const timestamp = z.coerce.number().int().nonnegative();
const flag = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const traceListQuery = z.object({
  q: z.string().trim().max(200).optional(),
  status: z.enum(['success', 'error', 'incomplete', 'blocked']).optional(),
  source: z.enum(['elpis-agent', 'elpis-rag']).optional(),
  name: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  from: timestamp.optional(),
  to: timestamp.optional(),
  hasError: flag.optional(),
  hasExecutionError: flag.optional(),
  hasOutput: flag.optional(),
  includeChildren: flag.optional(),
  sort: z.enum(['startedAt', 'durationMs', 'totalTokens']).default('startedAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

const analyticsQuery = z.object({
  from: timestamp.optional(),
  to: timestamp.optional(),
  tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).default(0),
  source: z.enum(['elpis-agent', 'elpis-rag']).optional(),
  name: z.string().max(200).optional(),
});

const priceBody = z.object({
  inputPerMillion: z.number().nonnegative().max(1_000_000),
  outputPerMillion: z.number().nonnegative().max(1_000_000),
});

@Controller('api/health')
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get()
  health() {
    // 做一次真实的数据库读取：数据库不可用时这里抛错，健康检查返回 500
    this.database.db.prepare('SELECT 1').get();
    return ok({ status: 'ok', time: Date.now() });
  }
}

@Controller('api/projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly ingest: IngestService,
    private readonly traces: TracesService,
    private readonly analytics: AnalyticsService,
    private readonly documents: DocumentsService,
    private readonly evalPreview: EvalService,
  ) {}

  @Get()
  list() {
    return ok(this.projects.list());
  }

  @Post()
  create(@Body() body: unknown) {
    const project = this.projects.create(parse(projectCreate, body));
    return ok({ ...project, ...this.projects.capabilities(project.id, project) });
  }

  @Get(':projectId')
  get(@Param('projectId') projectId: string) {
    const project = this.projects.require(projectId);
    return ok({ ...project, stats: this.projects.stats(projectId), ...this.projects.capabilities(projectId, project) });
  }

  @Patch(':projectId')
  update(@Param('projectId') projectId: string, @Body() body: unknown) {
    return ok(this.projects.update(projectId, parse(projectPatch, body)));
  }

  @Delete(':projectId')
  remove(@Param('projectId') projectId: string) {
    this.projects.remove(projectId);
    return ok({ deleted: true });
  }

  // ---- 上传 ---------------------------------------------------------------

  @Post(':projectId/uploads')
  @HttpCode(200)
  @UseInterceptors(
    FilesInterceptor('files', config.maxFilesPerUpload, {
      limits: { fileSize: config.maxFileBytes, files: config.maxFilesPerUpload },
    }),
  )
  upload(
    @Param('projectId') projectId: string,
    @UploadedFiles() files: { originalname: string; buffer: Buffer }[] | undefined,
    @Req() req: Request,
  ) {
    this.projects.require(projectId);
    if (!files?.length) {
      throw ApiError.badRequest('没有收到文件：请用 multipart/form-data 的 files 字段上传');
    }
    const rawMode = (req.body as { timingMode?: unknown } | undefined)?.timingMode;
    if (rawMode !== undefined && rawMode !== '' && !isTimingMode(rawMode)) {
      throw ApiError.badRequest('Invalid timingMode');
    }
    const timingMode = isTimingMode(rawMode) ? rawMode : 'auto';
    return ok(
      this.ingest.importFiles(
        projectId,
        files.map((f) => ({
          // multer 按 latin1 解码文件名，这里还原成 UTF-8
          name: Buffer.from(f.originalname, 'latin1').toString('utf-8'),
          content: f.buffer,
        })),
        { timingMode },
      ),
    );
  }

  @Get(':projectId/uploads')
  uploads(@Param('projectId') projectId: string) {
    this.projects.require(projectId);
    return ok(this.ingest.listUploads(projectId));
  }

  @Get(':projectId/uploads/:uploadId')
  uploadDetail(@Param('projectId') projectId: string, @Param('uploadId') uploadId: string) {
    this.projects.require(projectId);
    const report = this.ingest.getUpload(projectId, uploadId);
    if (!report) {
      throw ApiError.notFound('上传记录不存在');
    }
    return ok(report);
  }

  // ---- Trace --------------------------------------------------------------

  @Get(':projectId/filters')
  filters(@Param('projectId') projectId: string) {
    this.projects.require(projectId);
    return ok(this.traces.filters(projectId));
  }

  @Get(':projectId/traces')
  listTraces(@Param('projectId') projectId: string, @Query() query: unknown) {
    const project = this.projects.require(projectId);
    return ok(this.traces.list(project, parse(traceListQuery, query)));
  }

  @Get(':projectId/traces/:traceId')
  trace(@Param('projectId') projectId: string, @Param('traceId') traceId: string) {
    const project = this.projects.require(projectId);
    return ok(this.traces.detail(project, traceId));
  }

  @Post(':projectId/traces/:traceId/eval-preview')
  @HttpCode(200)
  evalPreviewTrace(
    @Param('projectId') projectId: string,
    @Param('traceId') traceId: string,
    @Body() body: unknown,
  ) {
    const project = this.projects.require(projectId);
    return ok(this.evalPreview.preview(project, traceId, (body ?? {}) as Record<string, unknown>));
  }

  @Get(':projectId/traces/:traceId/raw')
  @Header('Content-Type', 'application/json; charset=utf-8')
  raw(
    @Param('projectId') projectId: string,
    @Param('traceId') traceId: string,
    @Res() res: Response,
  ) {
    this.projects.require(projectId);
    const raw = this.traces.raw(projectId, traceId);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${traceId.replace(/[^a-zA-Z0-9_-]/g, '_')}.json"`,
    );
    res.send(raw);
  }

  @Delete(':projectId/traces/:traceId')
  removeTrace(@Param('projectId') projectId: string, @Param('traceId') traceId: string) {
    this.projects.require(projectId);
    this.traces.remove(projectId, traceId);
    return ok({ deleted: true });
  }

  @Post(':projectId/purge')
  @HttpCode(200)
  purge(@Param('projectId') projectId: string, @Body() body: unknown) {
    this.projects.require(projectId);
    const input = parse(
      z.union([z.object({ before: timestamp }), z.object({ all: z.literal(true) })]),
      body,
    );
    const deleted =
      'all' in input ? this.traces.purgeAll(projectId) : this.traces.purgeBefore(projectId, input.before);
    return ok({ deleted });
  }

  // ---- Analytics & Documents ----------------------------------------------

  @Get(':projectId/analytics')
  overview(@Param('projectId') projectId: string, @Query() query: unknown) {
    const project = this.projects.require(projectId);
    const q = parse(analyticsQuery, query);
    if (q.from !== undefined && q.to !== undefined && q.from > q.to) {
      throw ApiError.badRequest('from 不能晚于 to');
    }
    return ok(this.analytics.overview(project, q));
  }

  @Get(':projectId/documents')
  documentAnalysis(@Param('projectId') projectId: string) {
    this.projects.require(projectId);
    return ok(this.documents.analyze(projectId));
  }
}

@Controller('api/compare')
export class CompareController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly analytics: AnalyticsService,
  ) {}

  @Get()
  compare(@Query() query: unknown) {
    const q = parse(
      analyticsQuery.extend({
        ids: z.string().optional(),
      }),
      query,
    );
    if (q.from !== undefined && q.to !== undefined && q.from > q.to) {
      throw ApiError.badRequest('from 不能晚于 to');
    }
    const idList = q.ids
      ? q.ids
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const kbs = idList.length
      ? idList.map((id) => this.projects.require(id))
      : this.projects.list().slice(0, 6);
    return ok(this.analytics.compare(kbs, q));
  }
}

@Controller('api/sync')
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Get('status')
  status() {
    return ok(this.sync.status());
  }

  @Post()
  @HttpCode(200)
  run(@Body() body: unknown) {
    const parsed = parse(
      z.object({ dataDir: z.string().trim().max(1000).optional() }).default({}),
      body ?? {},
    );
    return ok(this.sync.syncDirectory(parsed.dataDir));
  }
}

@Controller('api/uploads')
export class AutoUploadController {
  constructor(private readonly ingest: IngestService) {}

  @Post('auto')
  @HttpCode(200)
  @UseInterceptors(
    FilesInterceptor('files', config.maxFilesPerUpload, {
      limits: { fileSize: config.maxFileBytes, files: config.maxFilesPerUpload },
    }),
  )
  uploadAuto(@UploadedFiles() files: { originalname: string; buffer: Buffer }[] | undefined) {
    if (!files?.length) {
      throw ApiError.badRequest('没有收到文件：请用 multipart/form-data 的 files 字段上传');
    }
    return ok(
      this.ingest.importFilesAuto(
        files.map((f) => ({
          name: Buffer.from(f.originalname, 'latin1').toString('utf-8'),
          content: f.buffer,
        })),
      ),
    );
  }
}

@Controller('api/settings')
export class SettingsController {
  constructor(private readonly pricing: PricingService) {}

  @Get('pricing')
  pricingSettings() {
    return ok({ currency: this.pricing.currency(), prices: this.pricing.list() });
  }

  @Put('pricing/currency')
  setCurrency(@Body() body: unknown) {
    const { currency } = parse(z.object({ currency: z.enum(['USD', 'CNY']) }), body);
    this.pricing.setCurrency(currency);
    return ok({ currency });
  }

  @Put('pricing/models/:model')
  setPrice(@Param('model') model: string, @Body() body: unknown) {
    const price = parse(priceBody, body);
    return ok(this.pricing.upsert(parse(modelName, model), price.inputPerMillion, price.outputPerMillion));
  }

  @Delete('pricing/models/:model')
  removePrice(@Param('model') model: string) {
    if (!this.pricing.remove(model)) {
      throw ApiError.notFound('该模型没有配置单价');
    }
    return ok({ deleted: true });
  }
}
