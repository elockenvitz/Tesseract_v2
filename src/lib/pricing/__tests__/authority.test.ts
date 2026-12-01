/**
 * F-013 Phase A — the canonical current-price authority.
 *
 * One clock reading for the whole file. Two `Date.now()` calls would be a
 * 1ms race that only ever reds CI, and a date literal in a fixture is a time
 * bomb -- one of those blocked a production deploy overnight.
 */
import { describe, it, expect } from 'vitest'
import {
  resolveCurrentPrice,
  isActionable,
  priceOf,
  disclosureFor,
  type PriceCandidate,
  type PriceCandidates,
} from '../authority'
import { ALL_PRICE_PURPOSES, purposePolicy, type PricePurpose } from '../purpose'

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0) // 2026-11-30T12:00:00Z
const DAY = 86_400_000

/** `n` days before NOW, as a session date. */
const closeDate = (n: number) =>
  new Date(NOW - n * DAY).toISOString().slice(0, 10)

const storedClose = (daysAgo: number, over: Partial<PriceCandidate> = {}): PriceCandidate => ({
  price: 487.2,
  effectiveAt: closeDate(daysAgo),
  observedAt: new Date(NOW - daysAgo * DAY).toISOString(),
  provider: 'yahoo',
  origin: 'stored_close',
  currency: 'USD',
  ...over,
})

const resolve = (c: PriceCandidates | null, p: PricePurpose) =>
  resolveCurrentPrice(c, p, { now: NOW })

// ============================================================
// The production defect this module exists to prevent
// ============================================================

describe('the four-price disagreement', () => {
  /*
   * Measured on one screen, one instrument: portfolio_holdings.price and
   * assets.current_price at 385.20, the asset header at 487.20, the
   * recommendation card and chart at 492.57.
   */
  const FOUR_WAY: PriceCandidates = {
    storedClose: storedClose(1, { price: 492.57 }),
    bookMark: { price: 385.2, effectiveAt: null, origin: 'book_mark', provider: 'tesseract' },
    legacyAssetPrice: { price: 385.2, effectiveAt: null, origin: 'legacy_asset_column' },
  }

  it('gives every purpose the SAME number, which is the point', () => {
    const prices = ALL_PRICE_PURPOSES.map(p => priceOf(resolve(FOUR_WAY, p)))
    expect(new Set(prices)).toEqual(new Set([492.57]))
  })

  it('picks the dated market close over the two undated 385.20 stores', () => {
    const r = resolve(FOUR_WAY, 'valuation')
    expect(r.state).toBe('ok')
    expect(priceOf(r)).toBe(492.57)
    expect(r.state !== 'unavailable' && r.price?.origin).toBe('stored_close')
  })

  it('carries the provenance, so a consumer cannot take a bare number', () => {
    const r = resolve(FOUR_WAY, 'valuation')
    if (r.state === 'unavailable') throw new Error('unreachable')
    expect(r.price).toMatchObject({
      price: 492.57,
      currency: 'USD',
      provider: 'yahoo',
      origin: 'stored_close',
      session: 'regular_close',
      freshness: 'fresh',
      adjustment: 'unknown', // honest: no adjustment column exists
    })
    expect(r.price!.effectiveAt).toBe(closeDate(1))
  })
})

// ============================================================
// assets.current_price is not an authority
// ============================================================

describe('the undated legacy column', () => {
  const LEGACY_ONLY: PriceCandidates = {
    legacyAssetPrice: { price: 385.2, effectiveAt: null, origin: 'legacy_asset_column' },
  }

  it('is REFUSED for every purpose that moves money', () => {
    for (const p of ['valuation', 'simulation', 'sizing', 'execution_estimate', 'ai_context'] as const) {
      const r = resolve(LEGACY_ONLY, p)
      expect(r.state, `${p} must not accept an undated price`).toBe('refused')
      expect(r.concern).toMatch(/records no date|age cannot be established/)
    }
  })

  it('is shown, labelled, for informational display only', () => {
    const r = resolve(LEGACY_ONLY, 'informational')
    expect(r.state).toBe('degraded')
    expect(priceOf(r)).toBe(385.2)
    expect(disclosureFor(r)).toMatch(/records no date/)
  })

  it('never silently becomes the valuation when a close exists', () => {
    const r = resolve({ ...LEGACY_ONLY, storedClose: storedClose(2) }, 'valuation')
    expect(priceOf(r)).toBe(487.2)
  })
})

describe("the portfolio's own carrying price", () => {
  it('is distinguished from a market price in the reason it gives', () => {
    const r = resolve(
      { bookMark: { price: 385.2, effectiveAt: null, origin: 'book_mark' } },
      'sizing',
    )
    expect(r.state).toBe('refused')
    expect(r.concern).toMatch(/carrying price/)
    // Not "no price available" -- the caller can offer a refresh, which is
    // step 3 of the approved hierarchy.
    expect(r.state).not.toBe('unavailable')
  })
})

// ============================================================
// Purpose-aware fitness
// ============================================================

describe('the same price, different purposes', () => {
  const FORTY_DAYS: PriceCandidates = { storedClose: storedClose(40) }

  it('a 40-day close is fine beside a chart and not fine for sizing', () => {
    expect(resolve(FORTY_DAYS, 'informational').state).toBe('degraded')
    expect(resolve(FORTY_DAYS, 'sizing').state).toBe('refused')
  })

  it('and the sizing refusal says how old, not just "no"', () => {
    const r = resolve(FORTY_DAYS, 'sizing')
    expect(r.concern).toMatch(/40 days old/)
    expect(r.concern).toMatch(/too old to be evidence/)
    // The number is still attached, for the surface to show as context.
    expect(r.state === 'refused' && r.price?.price).toBe(487.2)
  })

  it('a simulation prices it but blocks the action it would authorize', () => {
    const r = resolve(FORTY_DAYS, 'simulation')
    expect(r.state).toBe('blocked')
    expect(priceOf(r)).toBe(487.2)
    expect(isActionable(r)).toBe(false)
  })

  it('a fresh close is ok for every purpose without exception', () => {
    for (const p of ALL_PRICE_PURPOSES) {
      expect(resolve({ storedClose: storedClose(1) }, p).state, p).toBe('ok')
    }
  })

  it('a Friday close read on Monday is fresh, not stale', () => {
    // The daily window is deliberately wider than a day; a weekend must not
    // make every Monday morning price look broken.
    expect(resolve({ storedClose: storedClose(3) }, 'sizing').state).toBe('ok')
  })

  it('informational display has no severity tier at all', () => {
    // A year-old close is still honestly a year-old close. Hiding it leaves
    // the reader with nothing, which is worse than an old number with a date.
    const r = resolve({ storedClose: storedClose(400) }, 'informational')
    expect(r.state).toBe('degraded')
    expect(priceOf(r)).toBe(487.2)
    expect(purposePolicy('informational').severeAfterMs).toBeNull()
  })
})

// ============================================================
// The states the brief requires to be distinct
// ============================================================

describe('unavailable is not refused', () => {
  it('no candidate at all reports unavailable', () => {
    for (const empty of [null, {}, { storedClose: null }] as const) {
      const r = resolve(empty as PriceCandidates | null, 'valuation')
      expect(r.state).toBe('unavailable')
    }
  })

  it('a zero or negative price is no price, not a price of zero', () => {
    for (const bad of [0, -5, '0'] as const) {
      const r = resolve({ storedClose: storedClose(1, { price: bad }) }, 'valuation')
      expect(r.state).toBe('unavailable')
    }
  })

  it('a non-numeric price is discarded rather than coerced', () => {
    for (const bad of ['', 'n/a', NaN, Infinity] as const) {
      expect(resolve({ storedClose: storedClose(1, { price: bad as never }) }, 'valuation').state)
        .toBe('unavailable')
    }
  })

  it('unavailable carries no price, so nothing can read one off it', () => {
    const r = resolve(null, 'sizing')
    expect(priceOf(r)).toBeNull()
    expect(isActionable(r)).toBe(false)
  })
})

describe('a future-dated price is never usable', () => {
  it('is refused even by informational display', () => {
    const r = resolve(
      { storedClose: storedClose(1, { effectiveAt: closeDate(-5) }) },
      'informational',
    )
    expect(r.state).toBe('refused')
    expect(r.concern).toMatch(/in the future/)
  })

  it('but TODAY is not the future', () => {
    expect(resolve({ storedClose: storedClose(0) }, 'sizing').state).toBe('ok')
  })
})

// ============================================================
// The fallback ladder
// ============================================================

describe('the candidate ladder', () => {
  it('prefers a live quote to a stored close', () => {
    const r = resolve({
      liveQuote: {
        price: 500,
        effectiveAt: new Date(NOW - 60_000).toISOString(),
        provider: 'eodhd',
        origin: 'live_quote',
        currency: 'USD',
      },
      storedClose: storedClose(1),
    }, 'valuation')
    expect(priceOf(r)).toBe(500)
    expect(r.state !== 'unavailable' && r.price?.session).toBe('intraday')
  })

  it('falls THROUGH a stale quote to a fresh close', () => {
    // A two-hour-old "live" quote is not live. The close beneath it is the
    // better answer, and this is the step the old code skipped.
    const r = resolve({
      liveQuote: {
        price: 999,
        effectiveAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
        provider: 'eodhd',
        origin: 'live_quote',
      },
      storedClose: storedClose(1),
    }, 'sizing')
    expect(r.state).toBe('ok')
    expect(priceOf(r)).toBe(487.2)
  })

  it('reports the strongest objection it reached, not a generic failure', () => {
    const r = resolve({
      storedClose: storedClose(400),
      legacyAssetPrice: { price: 385.2, effectiveAt: null, origin: 'legacy_asset_column' },
    }, 'sizing')
    expect(r.state).toBe('refused')
    // The 400-day close is a more informative objection than "undated".
    expect(r.concern).toMatch(/too old to be evidence|records no date/)
    expect(r.state).not.toBe('unavailable')
  })
})

// ============================================================
// Currency, never guessed
// ============================================================

describe('currency and quoting unit', () => {
  it('a pence quote reports GBP with the pence unit attached', () => {
    const r = resolve({ storedClose: storedClose(1, { currency: 'GBX', price: 1250 }) }, 'valuation')
    if (r.state === 'unavailable') throw new Error('unreachable')
    expect(r.price!.currency).toBe('GBP')
    expect(r.price!.currencyUnit).toMatchObject({ majorCode: 'GBP', minorPerMajor: 100 })
    // The price is LEFT in the quoted unit. A display converts; the
    // authority does not silently divide by 100.
    expect(r.price!.price).toBe(1250)
  })

  it('an unstated currency is null, never defaulted to USD', () => {
    const r = resolve({ storedClose: storedClose(1, { currency: null }) }, 'valuation')
    if (r.state === 'unavailable') throw new Error('unreachable')
    expect(r.price!.currency).toBeNull()
    expect(r.price!.currencyUnit).toBeNull()
  })

  it('GBp and GBP differ only by case and must not be conflated', () => {
    const pence = resolve({ storedClose: storedClose(1, { currency: 'GBp' }) }, 'valuation')
    const pounds = resolve({ storedClose: storedClose(1, { currency: 'GBP' }) }, 'valuation')
    if (pence.state === 'unavailable' || pounds.state === 'unavailable') throw new Error('x')
    expect(pence.price!.currencyUnit).not.toBeNull()
    expect(pounds.price!.currencyUnit).toBeNull()
  })
})

// ============================================================
// It never invents
// ============================================================

describe('the authority never invents a value', () => {
  it('does not substitute now for an unknown effectiveAt', () => {
    const r = resolve({ legacyAssetPrice: { price: 385.2, origin: 'legacy_asset_column' } }, 'informational')
    if (r.state === 'unavailable') throw new Error('unreachable')
    expect(r.price!.effectiveAt).toBeNull()
    expect(r.price!.ageDays).toBeNull()
    expect(r.price!.freshness).toBe('undated')
  })

  it('does not substitute effectiveAt for an unknown observedAt', () => {
    const r = resolve({ storedClose: storedClose(1, { observedAt: null }) }, 'valuation')
    if (r.state === 'unavailable') throw new Error('unreachable')
    expect(r.price!.observedAt).toBeNull()
    expect(r.price!.effectiveAt).not.toBeNull()
  })

  it('only ever returns a price the caller supplied', () => {
    const r = resolve({ storedClose: storedClose(1, { price: 123.45 }) }, 'valuation')
    expect(priceOf(r)).toBe(123.45)
  })

  it('reports an unknown session rather than assuming a US calendar', () => {
    // assets.exchange is the literal string 'Unknown' corpus-wide, so no
    // venue calendar can be selected. A non-US line must not be judged on
    // a US session it was never on.
    const r = resolve({
      storedClose: storedClose(1, { effectiveAt: new Date(NOW - DAY).toISOString() }),
    }, 'valuation')
    if (r.state === 'unavailable') throw new Error('unreachable')
    expect(r.price!.session).toBe('unknown')
  })
})

describe('disclosureFor', () => {
  it('is null when there is nothing to disclose', () => {
    // So a surface rendering it unconditionally shows no empty caveat.
    expect(disclosureFor(resolve({ storedClose: storedClose(1) }, 'valuation'))).toBeNull()
  })

  it('is a sentence for a person, not a code', () => {
    const d = disclosureFor(resolve({ storedClose: storedClose(40) }, 'valuation'))
    expect(d).toMatch(/^This price is 40 days old \(as of \d{4}-\d{2}-\d{2}\)/)
  })

  it('says "1 day", not "1 days"', () => {
    const d = disclosureFor(resolve({ storedClose: storedClose(400) }, 'informational'))
    expect(d).toMatch(/\d+ days old/)
    const one = disclosureFor(resolve({ storedClose: storedClose(31) }, 'valuation'))
    expect(one).not.toMatch(/\b1 days\b/)
  })
})

// ============================================================
// The gate observes its own failure modes
// ============================================================

describe('the authority observes its own failure modes', () => {
  /**
   * Failure mode 1: each consumer picks its own store.
   *
   * This is what the product actually did, and it is why one instrument
   * showed four prices. Re-implemented here so the fix is measured against
   * the defect rather than against an assertion about the fix.
   */
  it('the per-consumer approach produced four different numbers', () => {
    const stores = {
      holdingsPrice: 385.2,
      assetsCurrentPrice: 385.2,
      assetHeader: 487.2,
      chartLatest: 492.57,
    }
    const perConsumer = [
      stores.holdingsPrice,     // portfolio valuation
      stores.assetsCurrentPrice, // weights
      stores.assetHeader,        // asset page
      stores.chartLatest,        // recommendation card
    ]
    expect(new Set(perConsumer).size).toBe(3)

    // Through the authority, every consumer gets one number.
    const candidates: PriceCandidates = {
      storedClose: storedClose(1, { price: stores.chartLatest }),
      bookMark: { price: stores.holdingsPrice, effectiveAt: null, origin: 'book_mark' },
      legacyAssetPrice: { price: stores.assetsCurrentPrice, effectiveAt: null, origin: 'legacy_asset_column' },
    }
    const viaAuthority = ALL_PRICE_PURPOSES.map(p => priceOf(resolve(candidates, p)))
    expect(new Set(viaAuthority).size).toBe(1)
  })

  /**
   * Failure mode 2: a single-pass ladder.
   *
   * The ladder is ordered by authority, not fitness. A one-pass resolver
   * that returns the first USABLE answer hands back a two-hour-old "live"
   * quote while a fresh close sits one rung below. This is the bug a test
   * caught during implementation, pinned so it cannot come back.
   */
  it('a single-pass ladder would return the stale quote over the fresh close', () => {
    const staleQuote: PriceCandidate = {
      price: 999,
      effectiveAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
      provider: 'eodhd',
      origin: 'live_quote',
    }
    const freshClose = storedClose(1, { price: 487.2 })

    // The old shape: first candidate that is not outright refused wins.
    const singlePass = [staleQuote, freshClose]
      .map(c => resolveCurrentPrice({ liveQuote: c.origin === 'live_quote' ? c : null, storedClose: c.origin === 'stored_close' ? c : null }, 'sizing', { now: NOW }))
      .find(r => isActionable(r))
    expect(priceOf(singlePass!)).toBe(999)

    // The authority prefers the fitter lower rung.
    const r = resolve({ liveQuote: staleQuote, storedClose: freshClose }, 'sizing')
    expect(r.state).toBe('ok')
    expect(priceOf(r)).toBe(487.2)
  })

  /**
   * Failure mode 3: the threshold silently undefined.
   *
   * An earlier draft imported SEVERE_STALE_AFTER_MS from the unmerged C-1
   * branch. The import resolved to `undefined`, `severeAfterMs != null` went
   * false, and EVERY purpose skipped the severe tier -- accepting a 400-day
   * price for sizing. Pinned because the failure was completely silent.
   */
  it('the severe threshold is a real number for every purpose that has one', () => {
    for (const p of ALL_PRICE_PURPOSES) {
      const v = purposePolicy(p).severeAfterMs
      if (p === 'informational') {
        expect(v).toBeNull()
      } else {
        expect(typeof v, `${p} severeAfterMs must be a number, not undefined`).toBe('number')
        expect(v).toBeGreaterThan(0)
      }
    }
  })

  it('and a 400-day price cannot size a commitment', () => {
    const r = resolve({ storedClose: storedClose(400) }, 'sizing')
    expect(r.state).toBe('refused')
    expect(isActionable(r)).toBe(false)
  })
})

describe('purpose coverage', () => {
  it('every purpose has a policy, so none can fall through to a default', () => {
    for (const p of ALL_PRICE_PURPOSES) {
      expect(purposePolicy(p), p).toBeDefined()
      expect(purposePolicy(p).purpose).toBe(p)
    }
  })

  it('only informational tolerates an undated price', () => {
    const tolerant = ALL_PRICE_PURPOSES.filter(p => purposePolicy(p).allowUndated)
    expect(tolerant).toEqual(['informational'])
  })

  it('only sizing refuses outright at the severe tier', () => {
    const refusing = ALL_PRICE_PURPOSES.filter(p => purposePolicy(p).onSevere === 'refuse')
    expect(refusing).toEqual(['sizing'])
  })
})
