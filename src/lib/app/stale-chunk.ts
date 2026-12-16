/**
 * Recovering from a deploy that landed under an open tab.
 *
 * ── The failure ───────────────────────────────────────────────────────────
 *
 * The app is code-split, so a route is a lazy `import()` of a hashed chunk:
 * `ListTab-D3N0ZjlK.js`. A deploy rewrites those hashes. A tab that has been
 * open since before the deploy still holds the OLD index, so the next
 * navigation requests a filename that no longer exists, the import rejects,
 * and the error boundary renders "Oops! Something went wrong".
 *
 * Observed on staging on 2026-12-16:
 *
 *   TypeError: Failed to fetch dynamically imported module:
 *     https://.../assets/ListTab-D3N0ZjlK.js
 *
 * Nothing is wrong with the app or the user's data. The tab is simply reading
 * a version that no longer exists, and a reload fixes it completely. But the
 * message says "unexpected error", which is the one thing it is not — this is
 * the most predictable crash the product has, firing for every user with a tab
 * open every time we ship.
 *
 * It matters beyond tidiness. We deploy during the working day, and a PM who
 * sees a red crash screen mid-session does not know their data is safe no
 * matter what the paragraph underneath claims.
 *
 * ── Why a guard, and why sessionStorage ───────────────────────────────────
 *
 * Reloading on a chunk failure is only safe if it CANNOT loop. If a deploy is
 * genuinely broken — a chunk that 404s for everyone, not just stale tabs — an
 * unguarded reload turns one crash into an infinite refresh, which is far
 * worse than the crash: it burns the user's battery, hammers the CDN, and
 * leaves no screen on which to read the error.
 *
 * So the reload happens at most once per tab. `sessionStorage`, not
 * `localStorage`: the guard must reset when the tab closes, so a user who hits
 * a stale chunk next week gets the recovery again rather than being told
 * forever that they have already tried.
 *
 * After the one reload, the boundary shows a DIFFERENT message naming the
 * real cause. A second failure means the chunk is actually missing, and
 * "a new version was released, reload" would then be a lie.
 */

/** The message every engine uses for a chunk that would not load. */
const STALE_CHUNK_PATTERNS: readonly RegExp[] = [
  // Chrome, Edge
  /Failed to fetch dynamically imported module/i,
  // Firefox
  /error loading dynamically imported module/i,
  // Safari
  /Importing a module script failed/i,
  // Vite's own preload helper, which wraps the above
  /Unable to preload CSS/i,
  /dynamically imported module.*\.js/i,
]

/** Key under which the one-shot guard is recorded. */
export const STALE_CHUNK_RELOAD_KEY = 'tesseract:stale-chunk-reloaded'

/**
 * Is this the deploy-under-an-open-tab failure?
 *
 * Matched on the MESSAGE rather than the error type, because every engine
 * throws a plain `TypeError` here and only the text distinguishes it from an
 * ordinary network failure in application code.
 */
export function isStaleChunkError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === 'string'
        ? error
        : ''
  if (message === '') return false
  return STALE_CHUNK_PATTERNS.some((re) => re.test(message))
}

/** The slice of `Storage` this needs, so a test need not fake the whole API. */
export interface ReloadGuardStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/**
 * Should the app reload itself to recover?
 *
 * True only for a stale-chunk error that has not already caused one reload in
 * this tab. **Records the attempt as a side effect**, so a caller that asks
 * twice gets one yes — the decision and the guard cannot drift apart if they
 * are the same step.
 *
 * A storage that throws (Safari private browsing, a blocked third-party
 * context) is treated as "already reloaded": refusing to reload shows a
 * message the user can act on, whereas reloading without a working guard is
 * the infinite loop this exists to prevent. **Fail closed.**
 */
export function shouldReloadForStaleChunk(
  error: unknown,
  store: ReloadGuardStore | null | undefined,
): boolean {
  if (!isStaleChunkError(error)) return false
  if (!store) return false
  try {
    if (store.getItem(STALE_CHUNK_RELOAD_KEY) !== null) return false
    store.setItem(STALE_CHUNK_RELOAD_KEY, String(Date.now()))
    return true
  } catch {
    return false
  }
}

/*
 * ── Why there is no "clear the guard on a clean render" ───────────────────
 *
 * The obvious next feature is to clear the guard once the app renders
 * successfully, so a tab open across TWO deploys gets the recovery twice.
 * That reintroduces the loop this guard exists to prevent, just more slowly:
 *
 *   crash → reload → renders clean → guard cleared → navigate → crash →
 *   reload → renders clean → ...
 *
 * A genuinely missing chunk only fails on NAVIGATION, which is after the
 * clean render that would have cleared the guard. So the cycle sustains
 * itself indefinitely.
 *
 * One reload per tab is therefore the whole guarantee. A tab open across two
 * deploys is rare; a refresh loop in front of a customer is not recoverable.
 * The second failure shows a message naming the cause and asks the user to
 * reload, which costs them one keystroke and cannot misbehave.
 */
