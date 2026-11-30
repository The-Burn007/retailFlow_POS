interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Lightweight bounded in-memory sliding-window rate limiter for auth endpoints.
 */
export class AuthRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;

  constructor(maxAttempts = 12, windowMs = 15 * 60 * 1000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  checkAndConsume(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    // Periodic bound to prevent unbounded memory growth
    if (this.buckets.size > 2000) {
      for (const [k, b] of this.buckets.entries()) {
        if (b.resetAt <= now) {
          this.buckets.delete(k);
        }
      }
    }

    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }

    if (existing.count >= this.maxAttempts) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}
