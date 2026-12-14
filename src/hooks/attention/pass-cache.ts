/*
 * Ask each question once per attention pass.
 *
 * ── The problem this solves ─────────────────────────────────────────────────
 *
 * Every `collect*` function in `useAttention` runs inside a single
 * `Promise.all`, so they all start in the same tick. FOUR of them opened with
 * a byte-identical read of the projects the user is assigned to, which is
 * three wasted round trips on every pass. It appeared in the cold-load profile
 * as `rest/v1/project_assignments` x4 -- one of the groups behind "57 of 170
 * requests are exact duplicates".
 *
 * ── Why a PROMISE cache, not a result cache ─────────────────────────────────
 *
 * A result cache cannot help here. It is written after the first call
 * resolves, and all four of these start before any of them finishes: each
 * reads an empty cache, fires, and then writes the same entry. Storing the
 * promise collapses them, because callers two through four await the first
 * caller's request and receive the identical value.
 *
 * Same shape as the fix in `financial-data/browser-client.ts`, which took
 * `/.netlify/functions/quote` from 38 calls to 3. Deliberately the same shape,
 * so the two read as one pattern rather than two inventions.
 *
 * ── Lifetime, which is the part that could go wrong ─────────────────────────
 *
 * Cleared at the START of a pass, never on resolve and never on a timer.
 *
 *   - On resolve would defeat it: the four callers start together, so the
 *     first to finish would evict the entry the others are awaiting.
 *   - On a timer would be worse: whether the data is current would depend on
 *     wall-clock timing rather than on the refresh the user asked for.
 *
 * A pass lasts milliseconds, so nothing here can serve a later pass stale
 * data -- provided `resetPassCache()` is actually called, which is why the
 * test suite asserts a second pass issues a second request rather than only
 * asserting that one pass issues one.
 *
 * It lives in a module rather than inside `useAttention` so the behaviour can
 * be tested directly. A test that reproduces the helper instead of importing
 * it proves the reproduction works.
 */

const passCache = new Map<string, Promise<unknown>>()

/** Begin a new pass. Everything cached for the previous one is discarded. */
export function resetPassCache(): void {
  passCache.clear()
}

/** How many flights are currently held. For assertions and debugging only. */
export function passCacheSize(): number {
  return passCache.size
}

/**
 * Run `work` once for this `key` for the duration of the current pass.
 *
 * A rejected flight is NOT pinned: it is removed so that the next caller --
 * in this pass or a later one -- issues a fresh request instead of inheriting
 * the failure. A cached rejection would turn one dropped packet into an empty
 * attention feed for as long as the entry lived.
 */
export function oncePerPass<T>(key: string, work: () => Promise<T>): Promise<T> {
  const existing = passCache.get(key)
  if (existing) return existing as Promise<T>

  const flight = work().catch((err) => {
    passCache.delete(key)
    throw err
  })
  passCache.set(key, flight)
  return flight
}
