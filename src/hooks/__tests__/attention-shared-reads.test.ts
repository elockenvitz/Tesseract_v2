/*
 * The attention pass must ask each question once.
 *
 * Four `collect*` functions in `useAttention` opened with a byte-identical
 * read of `project_assignments`, and because they all start inside one
 * `Promise.all` they all started before any of them finished -- so a result
 * cache could not help, and the cold-load profile showed four identical
 * requests on every pass.
 *
 * ── What these assert, and what they refuse to assert ──────────────────────
 *
 * They count WORK, by counting invocations of the function being coalesced.
 * They do not grep the source for `oncePerPass`: a regex stays green while the
 * thing it describes is dead, and a future change could keep the helper and
 * stop calling it. The behaviour is the subject.
 *
 * They import the real `pass-cache` module. An earlier draft reproduced the
 * helper inside the test file, which proves the reproduction works and nothing
 * about the code that ships.
 *
 * The load-bearing test is "a second pass issues a second request". Without
 * it, a cache that never cleared would pass everything else here and quietly
 * serve assignments from an arbitrarily old pass -- a correctness bug dressed
 * as a performance win.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { oncePerPass, resetPassCache, passCacheSize } from '../attention/pass-cache'

describe('attention pass shared reads', () => {
  beforeEach(() => {
    resetPassCache()
  })

  it('runs the work ONCE when four callers ask in the same tick', async () => {
    const work = vi.fn(async () => {
      // A real round trip yields at least once before resolving.
      await Promise.resolve()
      return ['p1', 'p2']
    })

    const results = await Promise.all([
      oncePerPass('project_assignments:o1:u1', work),
      oncePerPass('project_assignments:o1:u1', work),
      oncePerPass('project_assignments:o1:u1', work),
      oncePerPass('project_assignments:o1:u1', work),
    ])

    expect(work).toHaveBeenCalledTimes(1)
    // Every caller still receives the full answer, not an empty one.
    for (const r of results) expect(r).toEqual(['p1', 'p2'])
  })

  it('keys separately, so one tenant cannot be answered with another tenant\'s data', async () => {
    const work = vi.fn(async (label: string) => [label])

    const [a, b, c] = await Promise.all([
      oncePerPass('project_assignments:o1:u1', () => work('o1-u1')),
      oncePerPass('project_assignments:o2:u1', () => work('o2-u1')),
      oncePerPass('project_assignments:o1:u2', () => work('o1-u2')),
    ])

    /* Three distinct questions, three runs. A cache keyed on the table alone
     * would answer the second organization with the first one's projects,
     * which is a tenant leak wearing a performance improvement's clothes. */
    expect(work).toHaveBeenCalledTimes(3)
    expect(a).toEqual(['o1-u1'])
    expect(b).toEqual(['o2-u1'])
    expect(c).toEqual(['o1-u2'])
  })

  it('DOES run again on the next pass', async () => {
    const work = vi.fn(async () => ['p1'])

    await oncePerPass('k', work)
    expect(work).toHaveBeenCalledTimes(1)

    // What the next refresh does.
    resetPassCache()
    await oncePerPass('k', work)

    /* Two. If this read 1, the cache never clears and a refresh would show
     * assignments from an arbitrarily old pass. This assertion is what makes
     * the first test worth having. */
    expect(work).toHaveBeenCalledTimes(2)
  })

  it('does not pin a failure: a rejected flight is retried, not inherited', async () => {
    const work = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(['p1'])

    await expect(oncePerPass('k', () => work())).rejects.toThrow('network')
    // Same key, same pass: the entry was dropped, so this runs again.
    await expect(oncePerPass('k', () => work())).resolves.toEqual(['p1'])
    expect(work).toHaveBeenCalledTimes(2)
  })

  it('holds nothing after a reset', async () => {
    await oncePerPass('k', async () => 1)
    expect(passCacheSize()).toBe(1)
    resetPassCache()
    expect(passCacheSize()).toBe(0)
  })
})
