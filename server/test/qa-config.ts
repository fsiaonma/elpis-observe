import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadConfig, type AppConfig } from '../src/config.js';

const repoRoot = resolve(import.meta.dirname, '../../..');

/** 裸跑 npm test 时自动落到本仓隔离目录，避免探测真实 data。 */
export function ensureQaDir(): string {
  if (process.env.QA) return process.env.QA;
  const dir = resolve(repoRoot, 'node_modules/.cache/observe-qa', `bare-${process.pid}`);
  mkdirSync(resolve(dir, 'rag'), { recursive: true });
  mkdirSync(resolve(dir, 'tmp'), { recursive: true });
  process.env.QA = dir;
  return dir;
}

/** 测试专用：显式隔离路径，避免 loadConfig({}) 探测仓库外目录。 */
export function isolatedConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const qa = ensureQaDir();
  const rag = resolve(qa, 'rag');
  const base = loadConfig({
    HOST: '127.0.0.1',
    DATABASE_PATH: ':memory:',
    DASHBOARD_DIR: '/nonexistent',
    OBSERVE_ALLOWED_LOCAL_ROOTS: rag,
    ELPIS_RAG_DATA_DIR: rag,
  });
  return {
    ...base,
    databasePath: ':memory:',
    dashboardDir: '/nonexistent',
    allowedLocalRoots: [rag],
    suggestedRagDataDir: null,
    rateLimitPerMinute: 100_000,
    uploadRateLimitPerMinute: 100_000,
    ...overrides,
  };
}
