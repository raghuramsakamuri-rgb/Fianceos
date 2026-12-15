import "server-only";

/**
 * Fixed-window rate limiter, in memory. Good enough for a single instance / MVP.
 * On multi-instance deployments (Vercel), swap for a shared store such as Upstash Redis —
 * the call sites only depend on `rateLimit(key, limit, windowMs)`.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit: number, windowMs: number): { ok: boolean; retryAfterSec: number } {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    if (buckets.size > 10_000) {
      for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    }
    return { ok: true, retryAfterSec: 0 };
  }
  if (b.count >= limit) return { ok: false, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) };
  b.count++;
  return { ok: true, retryAfterSec: 0 };
}

export class RateLimitError extends Error {
  constructor(retryAfterSec: number) {
    super(`Too many requests. Try again in ${retryAfterSec}s.`);
    this.name = "RateLimitError";
  }
}

export function enforceRateLimit(key: string, limit: number, windowMs: number) {
  const r = rateLimit(key, limit, windowMs);
  if (!r.ok) throw new RateLimitError(r.retryAfterSec);
}
