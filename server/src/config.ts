import fs from 'fs';
import path from 'path';

const int = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export interface AppConfig {
  port: number;
  host: string;
  /** SQLite 文件路径；':memory:' 用于测试。 */
  databasePath: string;
  /** Dashboard 构建产物目录；不存在时只提供 API。 */
  dashboardDir: string;
  /** 允许只读同步的本地根目录列表（类似 elpis-eval 的 EVAL_ALLOWED_LOCAL_ROOTS）。 */
  allowedLocalRoots: string[];
  /** 建议或默认的 elpis-rag/data 目录（仅用于前端快捷填充，不自动读取）。 */
  suggestedRagDataDir: string | null;
  maxFileBytes: number;
  maxFilesPerUpload: number;
  rateLimitPerMinute: number;
  uploadRateLimitPerMinute: number;
  corsOrigin: string | null;
}

function resolveAllowedRoots(envValue: string | undefined, host: string): string[] {
  if (envValue && envValue.trim()) {
    return envValue
      .split(path.delimiter)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => path.resolve(s));
  }
  // 仅监听本机时默认允许当前仓库及其父级工作区，方便一键同步同级 elpis-rag/data
  if (host === '127.0.0.1' || host === 'localhost') {
    return [path.resolve(process.cwd(), '..')];
  }
  return [];
}

function detectSuggestedRagDataDir(envValue: string | undefined, allowedRoots: string[]): string | null {
  if (envValue && envValue.trim()) {
    return path.resolve(envValue.trim());
  }
  const sibling = path.resolve(process.cwd(), '../elpis-rag/data');
  if (
    fs.existsSync(sibling) &&
    allowedRoots.some((root) => sibling === root || sibling.startsWith(root + path.sep))
  ) {
    return sibling;
  }
  return null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const host = env.HOST || '127.0.0.1';
  const allowedLocalRoots = resolveAllowedRoots(env.OBSERVE_ALLOWED_LOCAL_ROOTS, host);
  return {
    port: int(env.PORT, 8082),
    // 平台没有登录功能，默认只监听本机；容器内由 Dockerfile 设为 0.0.0.0。
    host,
    databasePath: env.DATABASE_PATH || path.resolve(process.cwd(), 'data/observe.db'),
    dashboardDir: env.DASHBOARD_DIR || path.resolve(import.meta.dirname, '../../../dashboard/dist'),
    allowedLocalRoots,
    suggestedRagDataDir: detectSuggestedRagDataDir(env.ELPIS_RAG_DATA_DIR, allowedLocalRoots),
    maxFileBytes: int(env.MAX_FILE_MB, 32) * 1024 * 1024,
    maxFilesPerUpload: int(env.MAX_FILES_PER_UPLOAD, 500),
    rateLimitPerMinute: int(env.RATE_LIMIT_PER_MINUTE, 600),
    uploadRateLimitPerMinute: int(env.UPLOAD_RATE_LIMIT_PER_MINUTE, 120),
    corsOrigin: env.CORS_ORIGIN || null,
  };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
