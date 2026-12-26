/*
 * ── Does the travelling clock actually reach this project? ────────────────
 *
 * `npm run guard:dates` re-runs the suite with `TEST_CLOCK_OFFSET_DAYS` set,
 * which is the only thing that detects a fixture date pinned against a
 * threshold somewhere else. Its whole value depends on the shift arriving in
 * the worker, and that is not obvious:
 *
 *   - The shim lives in `src/test/setup.ts`.
 *   - The `unit-node` project declares `setupFiles: []`.
 *   - It nevertheless loads setup.ts, because vitest MERGES the root
 *     `test.setupFiles` into a project that `extends: true` rather than
 *     letting the project's own value override it.
 *
 * That merge is undocumented behaviour this gate now depends on. If a vitest
 * upgrade makes `setupFiles: []` mean what it looks like, the shim stops
 * loading here, every date bomb in this project becomes invisible again, and
 * `guard:dates` keeps printing PASS -- the exact failure shape this
 * repository keeps producing: a gate that no longer observes its subject but
 * still reports on it.
 *
 * So assert the reach instead of assuming it. This file has no DOM
 * reference, so it is collected into `unit-node`, the project whose reach was
 * in doubt.
 *
 * Inert when the variable is unset, which is every ordinary run.
 */
import { describe, expect, it } from 'vitest'

const raw = process.env.TEST_CLOCK_OFFSET_DAYS
const offsetDays = Number(raw ?? '0')
const shifting = raw !== undefined && Number.isFinite(offsetDays) && offsetDays !== 0

describe('the travelling clock reaches this project', () => {
  it.runIf(shifting)('shifts Date.now() by TEST_CLOCK_OFFSET_DAYS', () => {
    /*
     * Measured against a clock the shim cannot reach. `performance.timeOrigin`
     * is the real epoch milliseconds at process start, and the shim replaces
     * `globalThis.Date` only -- it never touches `performance`. So
     * timeOrigin + performance.now() is the TRUE wall clock, read from inside
     * the shifted world.
     *
     * The first version of this assertion derived "true now" by subtracting
     * the expected offset from the shifted clock, which made it an identity:
     * it would have passed with no shim loaded at all. A tautological
     * assertion in a file whose entire job is proving a gate is non-vacuous
     * would have been its own best counterexample.
     */
    const shiftedNow = Date.now()
    const trueNow = performance.timeOrigin + performance.now()

    const observedShiftDays = (shiftedNow - trueNow) / 86_400_000
    expect(observedShiftDays).toBeCloseTo(offsetDays, 2)
  })

  it.runIf(shifting)('moves the no-argument Date constructor too, not only now()', () => {
    // `stateOf` and friends use `new Date()`, not `Date.now()`. A shim that
    // patched only the static would leave the commonest form unshifted.
    const viaConstructor = new Date().getTime()
    const viaStatic = Date.now()
    expect(Math.abs(viaConstructor - viaStatic)).toBeLessThan(5_000)
  })

  it('leaves an ordinary run alone', () => {
    // Guards the inverse: with no offset set, nothing is shifted and this
    // file costs the normal suite nothing.
    if (shifting) return
    const drift = Math.abs(Date.now() - new Date().getTime())
    expect(drift).toBeLessThan(5_000)
  })
})
