import { Module } from '@nestjs/common';
import { AnalyticsService } from './analytics/analytics.service.js';
import {
  AutoUploadController,
  CompareController,
  HealthController,
  ProjectsController,
  SettingsController,
  SyncController,
} from './api.controllers.js';
import { APP_CONFIG, AppConfig, loadConfig } from './config.js';
import { DatabaseService } from './db/database.service.js';
import { DocumentsService } from './documents/documents.service.js';
import { IngestService } from './ingest/ingest.service.js';
import { ProjectsService } from './projects/projects.service.js';
import { PricingService } from './settings/pricing.service.js';
import { SyncService } from './sync/sync.service.js';
import { EvalService } from './traces/eval.service.js';
import { TracesService } from './traces/traces.service.js';

@Module({})
export class AppModule {
  static register(config: AppConfig = loadConfig()) {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        ProjectsController,
        CompareController,
        SyncController,
        AutoUploadController,
        SettingsController,
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        DatabaseService,
        ProjectsService,
        IngestService,
        DocumentsService,
        SyncService,
        PricingService,
        TracesService,
        EvalService,
        AnalyticsService,
      ],
    };
  }
}
