import { expect, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

import { installNoNetwork } from './no-network'

/*
 * No unit test reaches the network, because the only Supabase project is
 * production. 38 requests carrying the fixture id `a1` arrived there this way
 * between 2026-12-09 23:05 and 2026-12-10 16:28. See `no-network.ts` for the
 * measurement, the scope, and the single-run opt-out.
 */
installNoNetwork(globalThis as never)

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

  /*
   * A subclass rather than a hand-rolled function, so `prototype`, `parse`
   * and `UTC` are inherited instead of assigned. The first version of this
   * assigned to them directly and cost two type errors, which the ratchet
   * caught -- `DateConstructor.prototype` is readonly.
   */
  class ShiftedDate extends RealDate {
    constructor(...args: unknown[]) {
      // Only the no-arg form means "now". Every explicit argument is a
      // deliberate instant and passes through untouched, so
      // `new Date('2026-11-09')` still means that date.
      if (args.length === 0) super(RealDate.now() + shiftMs)
      else super(...(args as ConstructorParameters<typeof RealDate>))
    }

    static override now(): number {
      return RealDate.now() + shiftMs
    }
  }

  globalThis.Date = ShiftedDate as unknown as DateConstructor
}

// Cleanup after each test
afterEach(() => {
  cleanup()
})
