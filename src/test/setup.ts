import { expect, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

/*
 * ── The travelling clock ──────────────────────────────────────────────────
 *
 * On 2026-12-09 at 00:00 UTC two tests went red simultaneously and blocked
 * every open pull request. Nothing had been pushed. Both depended on the gap
 * between a fixture date and the real wall clock:
 *
 *   - `scenario-year-range.test.tsx` pinned `now` in its fixture but the
 *     component fell through to `Date.now()`, so the freshness decision read
 *     the real clock. It passed for 45 days, then failed at midnight.
 *   - `contextual-workspace.test.tsx` used a literal `2026-11-09` against
 *     copy that changes wording at thirty days. It passed for 29 days.
 *
 * Neither is detectable by reading the source. A date literal is only a bomb
 * in relation to a threshold somewhere else, and a regex cannot see that
 * relationship. What DOES detect both is moving the clock and re-running,
 * because a test that depends on real time passing fails as soon as time
 * passes.
 *
 * So `TEST_CLOCK_OFFSET_DAYS` shifts the clock, and `npm run guard:dates`
 * runs the suite at an offset. A test that controls its own time is
 * unaffected, which is exactly the property we want to hold.
 *
 * Only the NO-ARGUMENT forms shift. `new Date('2026-11-09')` keeps meaning
 * that date, because legitimate historical fixtures are not the problem and
 * rewriting them was explicitly out of scope.
 */
const offsetDays = Number(process.env.TEST_CLOCK_OFFSET_DAYS ?? '0')
if (Number.isFinite(offsetDays) && offsetDays !== 0) {
  const shiftMs = offsetDays * 86_400_000
  const RealDate = Date

  const Shifted = function (this: unknown, ...args: unknown[]) {
    // `Date()` called without `new` returns a string and constructs nothing.
    if (!(this instanceof Shifted)) return new RealDate(RealDate.now() + shiftMs).toString()
    // Only the no-arg constructor means "now". Every explicit argument is a
    // deliberate instant and passes through untouched.
    if (args.length === 0) return new RealDate(RealDate.now() + shiftMs)
    return new (RealDate as never)(...(args as []))
  } as unknown as DateConstructor

  Shifted.prototype = RealDate.prototype
  Shifted.now = () => RealDate.now() + shiftMs
  Shifted.parse = RealDate.parse
  Shifted.UTC = RealDate.UTC

  globalThis.Date = Shifted
}

// Cleanup after each test
afterEach(() => {
  cleanup()
})
