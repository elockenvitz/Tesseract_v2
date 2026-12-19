import { describe, it, expect } from 'vitest'
import {
  isStaleChunkError,
  shouldReloadForStaleChunk,
  STALE_CHUNK_RELOAD_KEY,
  type ReloadGuardStore,
} from '../stale-chunk'

/**
 * A deploy that lands under an open tab must not look like a fault, and the
 * recovery must not be able to loop.
 *
 * Both halves matter and they pull in opposite directions: recognising too
 * little leaves the generic crash screen in front of a customer mid-session,
 * and recognising too much reloads the app on an ordinary network failure,
 * which hides a real bug behind a refresh.
 */

/** A `sessionStorage` stand-in, so the guard can be tested without a DOM. */
const store = (initial: Record<string, string> = {}): ReloadGuardStore & {
  data: Record<string, string>
} => {
  const data = { ...initial }
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v
    },
  }
}

/** A storage that throws on access, as Safari private browsing does. */
const hostileStore = (): ReloadGuardStore => ({
  getItem() {
    throw new Error('SecurityError: The operation is insecure.')
  },
  setItem() {
    throw new Error('SecurityError: The operation is insecure.')
  },
})

describe('isStaleChunkError', () => {
  /* The exact message observed on staging on 2026-12-16. */
  it('recognises the Chrome message, verbatim from production', () => {
    const real = new TypeError(
      'Failed to fetch dynamically imported module: ' +
        'https://tesseract-platform-staging.netlify.app/assets/ListTab-D3N0ZjlK.js',
    )
    expect(isStaleChunkError(real)).toBe(true)
  })

  it('recognises the other engines, which word it differently', () => {
    expect(
      isStaleChunkError(new TypeError('error loading dynamically imported module: /assets/x.js')),
    ).toBe(true)
    expect(
      isStaleChunkError(new TypeError('Importing a module script failed.')),
    ).toBe(true)
  })

  it('does NOT claim an ordinary network failure', () => {
    // The single most important negative: this is what a dropped Supabase
    // request looks like, and reloading the app on one would hide real bugs
    // behind a refresh.
    expect(isStaleChunkError(new TypeError('Failed to fetch'))).toBe(false)
    expect(isStaleChunkError(new TypeError('NetworkError when attempting to fetch resource.'))).toBe(false)
  })

  it('does NOT claim an application bug', () => {
    expect(
      isStaleChunkError(new TypeError("Cannot read properties of undefined (reading 'AssetsListPage')")),
    ).toBe(false)
    expect(isStaleChunkError(new Error('boom'))).toBe(false)
  })

  it('survives being handed something that is not an Error', () => {
    expect(isStaleChunkError(null)).toBe(false)
    expect(isStaleChunkError(undefined)).toBe(false)
    expect(isStaleChunkError({})).toBe(false)
    expect(isStaleChunkError('Failed to fetch dynamically imported module: /a.js')).toBe(true)
  })
})

describe('shouldReloadForStaleChunk', () => {
  const stale = new TypeError('Failed to fetch dynamically imported module: /assets/ListTab-X.js')

  it('reloads once, then NEVER again in the same tab', () => {
    const s = store()
    expect(shouldReloadForStaleChunk(stale, s)).toBe(true)
    // This is the whole loop protection. A second yes is a refresh loop in
    // front of a customer, which is worse than the crash it replaces.
    expect(shouldReloadForStaleChunk(stale, s)).toBe(false)
    expect(shouldReloadForStaleChunk(stale, s)).toBe(false)
  })

  it('records the attempt as part of deciding, so the two cannot drift', () => {
    const s = store()
    expect(s.data[STALE_CHUNK_RELOAD_KEY]).toBeUndefined()
    shouldReloadForStaleChunk(stale, s)
    expect(s.data[STALE_CHUNK_RELOAD_KEY]).toBeDefined()
  })

  it('refuses for any error that is not a stale chunk', () => {
    const s = store()
    expect(shouldReloadForStaleChunk(new TypeError('Failed to fetch'), s)).toBe(false)
    expect(shouldReloadForStaleChunk(new Error('boom'), s)).toBe(false)
    // And refusing must not have burned the one allowed reload.
    expect(s.data[STALE_CHUNK_RELOAD_KEY]).toBeUndefined()
    expect(shouldReloadForStaleChunk(stale, s)).toBe(true)
  })

  it('FAILS CLOSED when storage is unavailable or throws', () => {
    /*
     * Without a working guard there is no way to count reloads, so reloading
     * would be unbounded. Refusing shows a message the user can act on;
     * reloading could loop forever. Closed is the safe direction.
     */
    expect(shouldReloadForStaleChunk(stale, null)).toBe(false)
    expect(shouldReloadForStaleChunk(stale, undefined)).toBe(false)
    expect(shouldReloadForStaleChunk(stale, hostileStore())).toBe(false)
  })

  it('treats a guard already present at entry as already spent', () => {
    // A tab that reloaded, then hit the same failure again: the chunk really
    // is missing, and "a new version was released" would be a lie.
    const s = store({ [STALE_CHUNK_RELOAD_KEY]: '1766000000000' })
    expect(shouldReloadForStaleChunk(stale, s)).toBe(false)
  })
})
