/**
 * A token bucket, for Edge Functions that make an outbound request on a
 * caller's behalf.
 *
 * ── What it is for, and what it is honestly worth ────────────────────────
 *
 * It bounds how often ONE verified user can make this function fetch
 * something, and how often a single warm instance will do so for everybody.
 * That is proportionate to the abuse it addresses: a signed-in pilot user
 * looping a metadata fetch, deliberately or through a broken retry.
 *
 * It is NOT a defence against a distributed attacker, and the reason is
 * structural rather than a missing feature: the state lives in the instance's
 * memory, Supabase runs as many instances as it likes, and a cold start begins
 * with full buckets. A limiter that actually bounded the project would need
 * shared state (a table or Redis), which costs a write per request on a path
 * whose whole job is to be cheap.
 *
 * So the layering is: `verify a real user` is the control that keeps strangers
 * out, and this is the control that keeps a legitimate credential from being
 * expensive. Said plainly here because a rate limiter in the source invites
 * the reader to assume more than it does.
 *
 * Pure and clock-injected, so the refill arithmetic is tested without waiting.
 */

export interface BucketConfig {
  /** Tokens a full bucket holds, and therefore the largest burst allowed. */
  capacity: number
  /** Tokens added per second. `capacity / refillPerSecond` is the drain time. */
  refillPerSecond: number
}

interface BucketState {
  tokens: number
  updatedAt: number
}

export interface RateLimitDecision {
  allowed: boolean
  /** Whole seconds until one token exists. 0 when allowed. */
  retryAfterSeconds: number
  remaining: number
}

/**
 * A fixed-capacity map of buckets.
 *
 * `maxKeys` exists because the key is caller-supplied identity: without a
 * bound, a limiter is itself a memory-growth primitive. When full, the least
 * recently updated key is evicted — which is the one closest to being full
 * again anyway, so eviction returns the most permissive state.
 */
export class TokenBuckets {
  private readonly buckets = new Map<string, BucketState>()

  constructor(
    private readonly config: BucketConfig,
    private readonly maxKeys = 10_000,
  ) {}

  /** Take one token for `key`. `now` is milliseconds. */
  take(key: string, now: number): RateLimitDecision {
    const { capacity, refillPerSecond } = this.config
    let state = this.buckets.get(key)

    if (!state) {
      if (this.buckets.size >= this.maxKeys) this.evictOldest()
      state = { tokens: capacity, updatedAt: now }
    } else {
      const elapsedSeconds = Math.max(0, (now - state.updatedAt) / 1000)
      state.tokens = Math.min(capacity, state.tokens + elapsedSeconds * refillPerSecond)
      state.updatedAt = now
    }

    if (state.tokens >= 1) {
      state.tokens -= 1
      // Re-set rather than rely on mutation: a bucket built fresh above is not
      // in the map yet.
      this.buckets.set(key, state)
      return { allowed: true, retryAfterSeconds: 0, remaining: Math.floor(state.tokens) }
    }

    this.buckets.set(key, state)
    const deficit = 1 - state.tokens
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(deficit / refillPerSecond)),
      remaining: 0,
    }
  }

  private evictOldest(): void {
    let oldestKey: string | null = null
    let oldestAt = Infinity
    for (const [k, v] of this.buckets) {
      if (v.updatedAt < oldestAt) {
        oldestAt = v.updatedAt
        oldestKey = k
      }
    }
    if (oldestKey !== null) this.buckets.delete(oldestKey)
  }

  /** Test seam. */
  get size(): number {
    return this.buckets.size
  }
}
