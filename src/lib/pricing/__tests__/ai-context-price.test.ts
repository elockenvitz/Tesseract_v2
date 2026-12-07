/**
 * ACT AI may not present a carrying mark as a current market price.
 *
 * ── The production case these are built from ────────────────────────────────
 *
 * Measured 2026-12-07 against the live project. For MSFT:
 *
 *   assets.current_price            385.20   no timestamp, equals the
 *                                            2026-11-30 carrying mark
 *   price_history_cache latest      450.00   2026-12-04, yahoo_chart_v8,
 *                                            end of a continuous declining
 *                                            series 487.20 -> 476.54 ->
 *                                            475.46 -> 467.11 -> 450
 *
 * ai-chat printed `Current Price: $385.20`. Three false claims in one line:
 * the figure was not current, no currency was ever recorded for it, and its
 * age was not merely omitted but unknowable, because the column has no
 * timestamp column to read.
 *
 * Corpus-wide at the same reading: `assets.current_price` is NULL for 844 of
 * 912 assets, and `price_history_cache.currency` is NULL on all 51,740 rows.
 *
 * ── What is asserted ───────────────────────────────────────────────────────
 *
 * The CLAIMS the text and the tool payload may make, never an exact string.
 * A wording test would pin today's phrasing and break on a copy edit while
 * catching none of the defects above. The one exception is the two numeric
 * thresholds, which are read from the frontend policy rather than written
 * here, because a silent divergence between the two is the actual risk.
 */
import { describe, expect, it } from 'vitest'

import {
  SEVERELY_STALE_AFTER_DAYS,
  STALE_AFTER_DAYS,
  classifyFreshness,
  describeAssetPrice,
  formatPriceAmount,
  hasPrice,
  loadAssetPrice,
  resolveAssetPrice,
} from '../../../../supabase/functions/_shared/asset-price-context'
import { SEVERE_STALE_AFTER_MS } from '../purpose'
import { DAILY_CLOSE_POLICY } from '../../market-data/freshness'

/** 2026-12-07T12:00:00Z, so a 2026-12-04 close is 3 days old. */
const NOW = Date.parse('2026-12-07T12:00:00Z')

const MSFT_CLOSE = {
  close: 450,
  date: '2026-12-04',
  source: 'yahoo_chart_v8',
  currency: null,
  price_basis: null,
}
const MSFT_FOSSIL = { current_price: 385.2 }

describe('the thresholds do not drift from the frontend authority', () => {
  it('uses the same severe-stale boundary as src/lib/pricing/purpose.ts', () => {
    expect(SEVERELY_STALE_AFTER_DAYS).toBe(SEVERE_STALE_AFTER_MS / 86_400_000)
  })

  it('uses the same daily-close freshness window as the frontend policy', () => {
    expect(STALE_AFTER_DAYS).toBe(DAILY_CLOSE_POLICY.maxAgeMs / 86_400_000)
  })
})

describe('the production MSFT case', () => {
  it('prefers the stored close over the fossil column', () => {
    const r = resolveAssetPrice(MSFT_CLOSE, MSFT_FOSSIL, { now: NOW })
    expect(hasPrice(r)).toBe(true)
    if (!hasPrice(r)) return
    // THE regression. 385.20 is the number that shipped.
    expect(r.price).toBe(450)
    expect(r.price).not.toBe(385.2)
    expect(r.origin).toBe('stored_close')
    expect(r.effectiveAt).toBe('2026-12-04')
    expect(r.ageDays).toBe(3)
    expect(r.freshness).toBe('fresh')
  })

  it('states the date, so the model cannot imply a live quote', () => {
    const text = describeAssetPrice(resolveAssetPrice(MSFT_CLOSE, MSFT_FOSSIL, { now: NOW }))
    expect(text).toContain('2026-12-04')
    expect(text).toMatch(/not a live quote/i)
  })

  it('never calls it the "Current Price"', () => {
    const text = describeAssetPrice(resolveAssetPrice(MSFT_CLOSE, MSFT_FOSSIL, { now: NOW }))
    expect(text).not.toMatch(/current price/i)
  })

  it('does not print a dollar sign when no currency was recorded', () => {
    const text = describeAssetPrice(resolveAssetPrice(MSFT_CLOSE, MSFT_FOSSIL, { now: NOW }))
    expect(text).not.toContain('$')
    expect(text).toMatch(/currency not recorded/i)
  })
})

describe('a dated close outranks the undated column even when it is old', () => {
  it('prefers a two-year-old close over an undated fossil', () => {
    const r = resolveAssetPrice(
      { close: 100, date: '2024-12-04', source: 'yahoo_chart_v8' },
      { current_price: 385.2 },
      { now: NOW },
    )
    if (!hasPrice(r)) throw new Error('expected a price')
    expect(r.origin).toBe('stored_close')
    expect(r.price).toBe(100)
    // The point: an old close can be LABELLED. An undated fossil cannot, so
    // preferring the fossil for seeming newer prefers an unmeasurable claim
    // over a measurable one.
    expect(r.freshness).toBe('severely_stale')
    expect(describeAssetPrice(r)).toMatch(/placeholder/i)
    expect(describeAssetPrice(r)).toContain('2024-12-04')
  })
})

describe('the legacy column, when it is all there is', () => {
  const r = resolveAssetPrice(null, MSFT_FOSSIL, { now: NOW })

  it('is reported as undated, not as fresh', () => {
    if (!hasPrice(r)) throw new Error('expected a price')
    expect(r.origin).toBe('legacy_asset_column')
    expect(r.freshness).toBe('undated')
    expect(r.effectiveAt).toBeNull()
    expect(r.ageDays).toBeNull()
  })

  it('is named a carrying mark and denied the word current', () => {
    const text = describeAssetPrice(r)
    expect(text).toMatch(/carrying mark/i)
    expect(text).toMatch(/not a current market price/i)
    expect(text).toMatch(/unknown age/i)
  })
})

describe('an absent price is stated, not left silent', () => {
  it('distinguishes no candidate from a failed lookup', () => {
    const none = resolveAssetPrice(null, null, { now: NOW })
    expect(none.price).toBeNull()
    if (none.price === null && 'reason' in none) expect(none.reason).toBe('no_candidate')
    expect(describeAssetPrice(none)).toMatch(/none recorded/i)
    expect(describeAssetPrice(none)).toMatch(/do not infer/i)

    const failed = describeAssetPrice({ price: null, reason: 'lookup_failed' })
    expect(failed).toMatch(/lookup failed/i)
    expect(failed).toMatch(/do not infer/i)
    // The two must not read the same: one means "there is no price", the
    // other means "we could not find out", and only the second is a fault.
    expect(failed).not.toBe(describeAssetPrice(none))
  })

  it('a failed lookup does NOT fall through to the fossil', async () => {
    const supabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: async () => ({ data: null, error: { message: 'timeout' } }),
            }),
          }),
        }),
      }),
    }
    const r = await loadAssetPrice(supabase, { symbol: 'MSFT', current_price: 385.2 }, { now: NOW })
    // Falling back here would present the carrying mark as the best available
    // answer because the network blinked -- silently, and only sometimes.
    expect(r.price).toBeNull()
    if (r.price === null && 'reason' in r) expect(r.reason).toBe('lookup_failed')
  })

  it('reads the latest close through the caller-scoped client', async () => {
    const calls: string[] = []
    const supabase = {
      from: (t: string) => {
        calls.push(t)
        return {
          select: () => ({
            eq: () => ({
              order: (col: string, o: { ascending: boolean }) => {
                calls.push(`order:${col}:${o.ascending}`)
                return { limit: async () => ({ data: [MSFT_CLOSE], error: null }) }
              },
            }),
          }),
        }
      },
    }
    const r = await loadAssetPrice(supabase, { symbol: 'msft', current_price: 385.2 }, { now: NOW })
    if (!hasPrice(r)) throw new Error('expected a price')
    expect(r.price).toBe(450)
    expect(calls).toContain('price_history_cache')
    // Newest first, or "latest close" is whichever row the planner returned.
    expect(calls).toContain('order:date:false')
  })
})

describe('freshness tiers sit exactly on the boundaries', () => {
  it.each([
    [0, 'fresh'],
    [STALE_AFTER_DAYS, 'fresh'],
    [STALE_AFTER_DAYS + 1, 'stale'],
    [SEVERELY_STALE_AFTER_DAYS, 'stale'],
    [SEVERELY_STALE_AFTER_DAYS + 1, 'severely_stale'],
    [186, 'severely_stale'],
  ])('%i days old is %s', (days, expected) => {
    expect(classifyFreshness(days as number)).toBe(expected)
  })

  it('an unknown age is undated, never fresh', () => {
    expect(classifyFreshness(null)).toBe('undated')
  })
})

describe('currency is never invented', () => {
  it('prints a bare number when nothing recorded a currency', () => {
    expect(formatPriceAmount(450, null)).toBe('450.00')
  })

  it('prints pence as pence, matching on case', () => {
    // 'GBp' and 'GBP' differ only by case and mean different units, so a
    // case-insensitive match here would report pence as pounds.
    expect(formatPriceAmount(450, 'GBp')).toBe('450.00 GBp')
    expect(formatPriceAmount(450, 'GBP')).toBe('450.00 GBP')
    expect(formatPriceAmount(450, 'GBp')).not.toBe(formatPriceAmount(450, 'GBP'))
  })

  it('uses a dollar sign only when USD was actually recorded', () => {
    expect(formatPriceAmount(450, 'USD')).toBe('$450.00')
  })
})

describe('a zero or negative price is not a price', () => {
  it.each([0, -1, null, undefined, 'abc', NaN])('rejects %s and falls to the next candidate', (bad) => {
    const r = resolveAssetPrice(
      { close: bad as number, date: '2026-12-04' },
      { current_price: 385.2 },
      { now: NOW },
    )
    if (!hasPrice(r)) throw new Error('expected the fossil to be used')
    expect(r.origin).toBe('legacy_asset_column')
  })
})

/*
 * Non-vacuous check: the assertions above must actually be capable of
 * failing. These reproduce the OLD behaviour and show each claim rejected.
 */
describe('the old line would fail these assertions', () => {
  const oldLine = (asset: { current_price: number }) => `Current Price: $${asset.current_price}`

  it('is rejected for the number, the word current, and the dollar sign', () => {
    const text = oldLine(MSFT_FOSSIL)
    expect(text).toContain('385.2')
    expect(text).toMatch(/current price/i)
    expect(text).toContain('$')
    // The same three assertions the new text passes.
    expect(text).not.toContain('2026-12-04')
  })
})
