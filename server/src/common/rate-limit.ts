import type { NextFunction, Request, Response } from 'express';

/** 按客户端 IP 的固定窗口限流（单进程内存计数，足够单实例部署使用）。 */
export function rateLimit(limitPerMinute: number, scope: string) {
  const windowMs = 60_000;
  const hits = new Map<string, { count: number; resetAt: number }>();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) {
      if (entry.resetAt <= now) {
        hits.delete(key);
      }
    }
  }, windowMs);
  sweep.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${scope}:${req.ip ?? 'unknown'}`;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    res.setHeader('X-RateLimit-Limit', String(limitPerMinute));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limitPerMinute - entry.count)));
    if (entry.count > limitPerMinute) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      res.status(429).json({ success: false, code: 42901, message: '请求过于频繁，请稍后再试' });
      return;
    }
    next();
  };
}
