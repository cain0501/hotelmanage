/**
 * Short-lived, per-instance cache for successful supplier hotel rate results.
 *
 * It is deliberately not a durable store: an Edge Function instance may be
 * replaced at any time, and permissions/environment are re-checked before a
 * cached value is used. Cache keys are scoped by the caller's account/audience
 * and include the channel, hotel/date/occupancy/currency/filter request and
 * the channel/config marker. Failures and sandbox results are never stored.
 */
type CacheEntry = { value: unknown; expiresAt: number };

export class TravelQueryCache {
  private entries = new Map<string, CacheEntry>();
  private pending = new Map<string, Promise<unknown>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: { ttlMs?: number; maxEntries?: number; now?: () => number } = {}) {
    this.ttlMs = Math.max(0, options.ttlMs ?? 10 * 60 * 1000);
    this.maxEntries = Math.max(1, options.maxEntries ?? 500);
    this.now = options.now || Date.now;
  }

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
    while (this.entries.size > this.maxEntries) {
      const first = this.entries.keys().next().value;
      if (!first) break;
      this.entries.delete(first);
    }
  }

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs = this.ttlMs): void {
    if (!(ttlMs > 0)) return;
    this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
    this.prune();
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.pending.clear();
  }

  /**
   * Coalesce identical in-flight loads and reuse a still-fresh success. The
   * loader is called exactly once per key. `shared` means another caller was
   * already loading the same key; it still avoids a second supplier call.
   */
  async getOrLoad<T>(
    key: string,
    loader: () => Promise<T>,
    shouldCache: (value: T) => boolean,
    ttlMs = this.ttlMs,
  ): Promise<{ value: T; cacheHit: boolean; shared: boolean }> {
    // ttlMs <= 0 means "do not read a persisted entry" (the model tool path),
    // while still coalescing an identical request that is already in flight.
    const cached = ttlMs > 0 ? this.get<T>(key) : undefined;
    if (cached !== undefined) return { value: cached, cacheHit: true, shared: false };
    const existing = this.pending.get(key);
    if (existing) return { value: await existing as T, cacheHit: false, shared: true };
    const promise = (async () => {
      try {
        const value = await loader();
        if (ttlMs > 0 && shouldCache(value)) this.set(key, value, ttlMs);
        return value;
      } finally {
        this.pending.delete(key);
      }
    })();
    this.pending.set(key, promise);
    return { value: await promise, cacheHit: false, shared: false };
  }
}

/** One instance-local cache shared by quote requests on this Edge worker. */
export const travelQueryCache = new TravelQueryCache();
