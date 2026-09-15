/**
 * Small, process-local cache used by the staff messaging screens.
 *
 * This is intentionally not persistent storage: inbox rows can contain
 * customer contact information and must never survive the browser session.
 * Entries are scoped by the authenticated staff identity, have a bounded
 * LRU-ish size, and may be served stale only for a short grace period while
 * the page revalidates with the server.
 */
export interface ScopedCacheRead<T> {
  value: T;
  /** False when this is stale-while-revalidate data. */
  fresh: boolean;
}

export interface ScopedMemoryCacheOptions {
  maxEntries?: number;
  maxAgeMs?: number;
  staleWhileRevalidateMs?: number;
}

interface CacheEntry<T> {
  identity: string;
  key: string;
  value: T;
  writtenAt: number;
  lastAccessedAt: number;
}

const cacheInstances = new Set<IdentityScopedMemoryCache<unknown>>();
const lifecycleListeners = new Set<() => void>();

export class IdentityScopedMemoryCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly maxEntries: number;
  private readonly maxAgeMs: number;
  private readonly staleWhileRevalidateMs: number;

  constructor(options: ScopedMemoryCacheOptions = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? 40));
    this.maxAgeMs = Math.max(0, options.maxAgeMs ?? 30_000);
    this.staleWhileRevalidateMs = Math.max(0, options.staleWhileRevalidateMs ?? 90_000);
    cacheInstances.add(this as unknown as IdentityScopedMemoryCache<unknown>);
  }

  private entryKey(identity: string, key: string): string {
    return `${identity}\u0000${key}`;
  }

  read(identity: string | null | undefined, key: string, now = Date.now()): ScopedCacheRead<T> | null {
    if (!identity) return null;
    const entryKey = this.entryKey(identity, key);
    const entry = this.entries.get(entryKey);
    if (!entry) return null;

    const age = Math.max(0, now - entry.writtenAt);
    if (age > this.maxAgeMs + this.staleWhileRevalidateMs) {
      this.entries.delete(entryKey);
      return null;
    }

    entry.lastAccessedAt = now;
    return { value: entry.value, fresh: age <= this.maxAgeMs };
  }

  write(identity: string | null | undefined, key: string, value: T, now = Date.now()): void {
    if (!identity) return;
    const entryKey = this.entryKey(identity, key);
    this.entries.set(entryKey, {
      identity,
      key,
      value,
      writtenAt: now,
      lastAccessedAt: now,
    });
    this.evictIfNeeded();
  }

  invalidate(identity: string | null | undefined, key?: string): void {
    if (!identity) return;
    if (key !== undefined) {
      this.entries.delete(this.entryKey(identity, key));
      return;
    }
    this.clearIdentity(identity);
  }

  /** Update cached rows in place without widening their identity scope. */
  update(identity: string | null | undefined, updater: (value: T) => T): void {
    if (!identity) return;
    for (const entry of this.entries.values()) {
      if (entry.identity === identity) entry.value = updater(entry.value);
    }
  }

  /**
   * Invalidate without throwing away SWR data. This keeps a just-patched row
   * paintable while forcing the next read to revalidate.
   */
  markStale(identity: string | null | undefined, key?: string): void {
    if (!identity) return;
    const now = Date.now();
    for (const entry of this.entries.values()) {
      if (entry.identity !== identity || (key !== undefined && entry.key !== key)) continue;
      entry.writtenAt = Math.min(entry.writtenAt, now - this.maxAgeMs - 1);
    }
  }

  clearIdentity(identity: string | null | undefined): void {
    if (!identity) return;
    for (const [entryKey, entry] of this.entries) {
      if (entry.identity === identity) this.entries.delete(entryKey);
    }
  }

  clearAll(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  private evictIfNeeded(): void {
    while (this.entries.size > this.maxEntries) {
      let oldestKey: string | null = null;
      let oldestAt = Number.POSITIVE_INFINITY;
      for (const [entryKey, entry] of this.entries) {
        if (entry.lastAccessedAt < oldestAt) {
          oldestAt = entry.lastAccessedAt;
          oldestKey = entryKey;
        }
      }
      if (!oldestKey) return;
      this.entries.delete(oldestKey);
    }
  }
}

/** Register mounted page fences so true auth loss also fences late callbacks. */
export function registerInboxPerformanceLifecycle(listener: () => void): () => void {
  lifecycleListeners.add(listener);
  return () => {
    // Fence work started by this mount before it leaves the global registry.
    // Otherwise a completion after logout could restore cleared private data.
    listener();
    lifecycleListeners.delete(listener);
  };
}

/**
 * Called by the authenticated session lifecycle, including logout while the
 * Messaging pages are already unmounted. In-memory caches and mounted request
 * fences are cleared together.
 */
export function clearAllInboxPerformanceCaches(): void {
  for (const cache of cacheInstances) cache.clearAll();
  for (const listener of lifecycleListeners) {
    try { listener(); } catch { /* one page must not block another from clearing */ }
  }
}

/**
 * A generation fence for async page work. Incrementing the generation on
 * logout, identity change, unmount, or a newer query makes late completions
 * harmless without needing to cancel the underlying request.
 */
export class RequestGenerationFence {
  private generation = 0;

  next(): number {
    this.generation += 1;
    return this.generation;
  }

  current(): number {
    return this.generation;
  }

  isCurrent(generation: number): boolean {
    return generation === this.generation;
  }

  clear(): void {
    this.generation += 1;
  }
}

/** Scope-aware variant used by async inbox work that is both user and thread bound. */
export class InboxRequestFence {
  private generation = 0;
  private identity: string | null = null;
  private threadId: string | null = null;

  begin(identity: string, threadId: string | null): number {
    this.generation += 1;
    this.identity = identity;
    this.threadId = threadId;
    return this.generation;
  }

  clear(): void {
    this.generation += 1;
    this.identity = null;
    this.threadId = null;
  }

  isCurrent(generation: number, identity: string, threadId: string | null): boolean {
    return (
      this.generation === generation &&
      this.identity === identity &&
      this.threadId === threadId
    );
  }
}