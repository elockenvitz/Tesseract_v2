/**
 * One severe-staleness threshold, one owner.
 *
 * ── The defect this exists to prevent ────────────────────────────────────
 *
 * F-013 and C-1 were developed in parallel and BOTH declared
 * `SEVERE_STALE_AFTER_MS = 30 days`. Two constants with the same value are
 * not harmless: the next person to change one changes it for sizing and not
 * for valuation, or the reverse, and nothing fails. That is the same defect
 * class F-013 exists to close -- four stores holding three different prices
 * for one instrument, with nothing able to notice the disagreement.
 *
 * It already bit once, in the other direction. An earlier draft of
 * `pricing/purpose.ts` imported the constant from the then-unmerged C-1
 * branch, the import resolved to `undefined`, `severeAfterMs != null` went
 * false, and EVERY purpose silently skipped the severe tier -- accepting a
 * 400-day-old price to size a financial commitment. Five tests caught it.
 * Nothing else would have.
 *
 * ── Why two kinds of assertion ───────────────────────────────────────────
 *
 * A value-equality test alone is not enough. Two independent literals that
 * happen to both say `30 * 24 * 60 * 60 * 1000` satisfy it on the day they
 * are written and stop satisfying it the day one is edited -- which is
 * exactly the window the defect lives in. So:
 *
 *   1. BEHAVIOUR: every money-moving purpose, and C-1's sizing path, must
 *      resolve the same number through their own public import paths.
 *   2. STRUCTURE: `sizing-price.ts` must not contain a declaration at all,
 *      because a declaration is the thing that can drift. A re-export
 *      cannot.
 *
 * Assertion 2 is a source check, which this repo has learned to distrust --
 * PR #319 shipped a dead feature behind a passing source regex. It is
 * acceptable here only because it is paired with assertion 1 and because
 * the subject genuinely IS the module's structure: "there is no second
 * declaration" is not a behaviour any single call can observe.
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  ALL_PRICE_PURPOSES,
  SEVERE_STALE_AFTER_MS as CANONICAL,
  purposePolicy,
} from '../purpose'
import { SEVERE_STALE_AFTER_MS as VIA_SIZING_PRICE } from '../../market-data/sizing-price'
import { DAILY_CLOSE_POLICY } from '../../market-data/freshness'

const SIZING_PRICE_SOURCE = join(
  process.cwd(),
  'src/lib/market-data/sizing-price.ts',
)

describe('the severe-staleness threshold has exactly one owner', () => {
  it('is the same binding through the pricing authority and through C-1 sizing', () => {
    // Not `toEqual`: these must be the SAME value arrived at by import, not
    // two literals that agree today.
    expect(VIA_SIZING_PRICE).toBe(CANONICAL)
  })

  it('is a real number, not an undefined import', () => {
    // The exact failure mode from the earlier draft. `undefined` here made
    // every `severeAfterMs != null` guard go false, silently.
    expect(typeof CANONICAL).toBe('number')
    expect(Number.isFinite(CANONICAL)).toBe(true)
    expect(CANONICAL).toBeGreaterThan(0)
  })

  it('every purpose with a severe tier uses the canonical value', () => {
    const withSevereTier = ALL_PRICE_PURPOSES.map(purposePolicy).filter(
      (p) => p.severeAfterMs != null,
    )

    // Guard against the whole assertion going vacuous: if a refactor ever
    // leaves no purpose with a severe tier, this test must fail rather than
    // pass by iterating nothing.
    expect(withSevereTier.length).toBeGreaterThanOrEqual(5)

    for (const policy of withSevereTier) {
      expect(policy.severeAfterMs).toBe(CANONICAL)
    }
  })

  it('sits strictly beyond the ordinary freshness policy', () => {
    // The two tiers must stay ordered. A severe threshold inside the
    // freshness window would make "stale" unreachable.
    expect(CANONICAL).toBeGreaterThan(DAILY_CLOSE_POLICY.maxAgeMs)
  })

  it('is 30 days, the value under review', () => {
    // Pinned deliberately. The value is a placeholder awaiting the user's
    // decision, so a change to it should be a failing test that forces the
    // change to be noticed -- not a silent edit.
    expect(CANONICAL).toBe(30 * 24 * 60 * 60 * 1000)
  })
})

describe('sizing-price.ts consumes the policy and does not own it', () => {
  const source = readFileSync(SIZING_PRICE_SOURCE, 'utf8')

  it('reads the source file it claims to (fixture non-vacuity)', () => {
    // Without this, a bad path would make every assertion below pass
    // against an empty string.
    expect(source.length).toBeGreaterThan(1000)
    expect(source).toContain('SEVERE_STALE_AFTER_MS')
  })

  it('declares no local severe-staleness constant', () => {
    expect(source).not.toMatch(/export\s+const\s+SEVERE_STALE_AFTER_MS\s*=/)
    expect(source).not.toMatch(/^\s*const\s+SEVERE_STALE_AFTER_MS\s*=/m)
  })

  it('imports the threshold from the pricing authority', () => {
    expect(source).toMatch(
      /import\s*\{[^}]*SEVERE_STALE_AFTER_MS[^}]*\}\s*from\s*'\.\.\/pricing\/purpose'/,
    )
  })

  it('still re-exports it, so existing callers keep a stable import path', () => {
    expect(source).toMatch(/export\s*\{\s*SEVERE_STALE_AFTER_MS\s*\}/)
  })
})
