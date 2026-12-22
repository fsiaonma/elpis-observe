import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { AppModule } from './app.module.js';
import { ApiExceptionFilter } from './common/errors.js';
import { rateLimit } from './common/rate-limit.js';
import { AppConfig, loadConfig } from './config.js';

/** 创建应用但不监听端口；测试直接用它。 */
export async function createApp(
  config: AppConfig = loadConfig(),
  options: { logger?: false } = {},
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(config), {
    ...(options.logger === false ? { logger: false } : {}),
    forceCloseConnections: true,
  });
  const logger = new Logger('HTTP');

  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  if (config.corsOrigin) {
    app.enableCors({ origin: config.corsOrigin.split(',').map((s) => s.trim()) });
  }

  // 访问日志只记录方法、路径、状态和耗时，不记录请求体（Trace 内容可能含敏感数据）
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const start = Date.now();
    res.on('finish', () => {
      if (req.path !== '/health') {
        logger.log(`${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode} ${Date.now() - start}ms`);
      }
    });
    next();
  });
  app.use('/api', rateLimit(config.rateLimitPerMinute, 'api'));
  const uploadLimiter = rateLimit(config.uploadRateLimitPerMinute, 'upload');
  app.use('/api/projects/:projectId/uploads', (req: Request, res: Response, next: NextFunction) =>
    req.method === 'POST' ? uploadLimiter(req, res, next) : next(),
  );

  app.useGlobalFilters(new ApiExceptionFilter());

  // 托管 Dashboard 构建产物（存在时）；非 /api 的 GET 回退到 index.html 以支持前端路由
  const indexHtml = path.join(config.dashboardDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(config.dashboardDir, { index: false, maxAge: '1h' }));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || req.path.startsWith('/api')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  return app;
}
