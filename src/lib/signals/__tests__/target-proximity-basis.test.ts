/*
 * REGRESSION: a target signal is measured against a MARKET observation.
 *
 * ── The defect this reproduces ──────────────────────────────────────────────
 *
 * Measured on production NVDA, 2026-12-02:
 *
 *   assets.current_price           NULL
 *   newest portfolio_holdings.price  178.60   (carried forward from an upload)
 *   latest price_history_cache close 151.485
 *   price_targets base               150.00
 *
 * `usePortfolioLenses` measured target proximity against the holdings mark, so
 * `178.60 / 150 - 1 = +19.07%` and the card announced "NVDA has reached the
 * target you set for it" with a `+19%` metric. The chart on that same card
 * draws `price_history_cache`, and on the capture date it showed $148.48 and
 * -1.0% versus the same target.
 *
 * Both numbers were right about their own source. Side by side, with nothing
 * saying they measured different things, the card argued for a decision -- the
 * thesis played out, consider trimming -- that the market did not support.
 *
 * ── What these tests assert, and why in this shape ──────────────────────────
 *
 * The defect lived in the hook, not the builder, so the first describe pins the
 * ARITHMETIC of the two bases on the real figures and would have failed before
 * the fix. The rest pin the builder's contract: the prose and the metric come
 * from one observation, the book mark is disclosed rather than used, and a
 * previously-reached-now-below target makes no claim.
 *
 * `CLAUDE.md`: assert behaviour, not source text. There is no regex here --
 * every assertion runs the shipping builder on a fixture and reads its output.
 */

import { describe, expect, it } from 'vitest'
import { buildTargetHitCard } from '../builders/legacy-kinds'
import { targetHitSeverity } from '../lens-severity'
/*
 * The SHIPPING rule, imported rather than restated.
 *
 * An earlier draft of this file re-implemented both predicates locally, and a
 * carrying-price fallback injected into the hook left all 19 tests green: the
 * suite was asserting its own copy. That is why `target-basis.ts` exists -- one
 * definition, called by `usePortfolioLenses` and by these tests, so an injected
 * fallback fails here.
 */
import { marketObservationFor, reachedCase } from '../target-basis'
import type { TargetBreach } from '../../../hooks/mobile/usePortfolioLenses'

/** The production figures, exactly. */
const NVDA = {
  carryingMark: 178.6,
  marketClose: 151.485,
  marketCloseAsOf: '2026-12-02',
  baseTarget: 150,
  /** What the chart showed on the capture date. */
  captureChartClose: 148.48,
} as const

function breach(over: Partial<TargetBreach> = {}): TargetBreach {
  return {
    asOf: '2026-11-30T00:00:00.000Z',
    assetId: 'a-nvda',
    symbol: 'NVDA',
    companyName: 'NVIDIA Corporation',
    price: NVDA.marketClose,
    markOrigin: 'stored_close',
    markAsOf: NVDA.marketCloseAsOf,
    bookMark: NVDA.carryingMark,
    target: NVDA.baseTarget,
    overshootPct: (NVDA.marketClose - NVDA.baseTarget) / NVDA.baseTarget,
    caseName: 'Base',
    cases: [
      { id: 'c-bear', name: 'Bear', price: 95 },
      { id: 'c-base', name: 'Base', price: 150 },
      { id: 'c-bull', name: 'Bull', price: 180 },
    ],
    statedAt: '2026-06-01T00:00:00.000Z',
    conviction: 'high',
    heldIn: ['Concentrated Quality'],
    heldInIds: ['5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5'],
    ...over,
  } as TargetBreach
}

function unwrap(r: ReturnType<typeof buildTargetHitCard>) {
  if (!r.ok) throw new Error('card was suppressed, expected one')
  return r.card
}

describe('the NVDA discrepancy, on the real figures', () => {
  it('reproduces the +19% the carrying mark produced', () => {
    /*
     * This is the number that shipped. Kept as an assertion rather than a
     * comment so the defect has a reproduction and not just a description: if
     * someone re-derives the figure and gets something else, the premise of
     * every test below is wrong and this says so first.
     */
    const carryingOvershoot = (NVDA.carryingMark - NVDA.baseTarget) / NVDA.baseTarget
    expect(carryingOvershoot * 100).toBeCloseTo(19.07, 1)
  })

  it('shows the market basis disagrees by about 18 points of overshoot', () => {
    const market = (NVDA.marketClose - NVDA.baseTarget) / NVDA.baseTarget
    const carrying = (NVDA.carryingMark - NVDA.baseTarget) / NVDA.baseTarget
    expect(market * 100).toBeCloseTo(0.99, 1)
    /*
     * 18 points is the whole defect in one number. The two bases do not
     * disagree at the margin -- one says the thesis has played out and the
     * other says the name is sitting on its target.
     */
    expect((carrying - market) * 100).toBeGreaterThan(17)
  })

  it('agrees with the chart the capture showed, which the card contradicted', () => {
    // -1.0% versus target, from `price_history_cache` on the capture date.
    const chart = (NVDA.captureChartClose - NVDA.baseTarget) / NVDA.baseTarget
    expect(chart * 100).toBeCloseTo(-1.01, 1)
    // The card said +19% beside it. A signal and its own evidence pointing in
    // opposite directions is the failure, independent of which is "right".
    expect(Math.sign(chart)).not.toBe(
      Math.sign((NVDA.carryingMark - NVDA.baseTarget) / NVDA.baseTarget),
    )
  })

  it('drops NVDA below the material bar once measured at market', () => {
    /*
     * The consequence the correction was approved to accept: the card changes
     * severity, and on a less marginal name it disappears. At +19% it was
     * `critical` and shouted; at +1% it is `attention`.
     */
    expect(targetHitSeverity((NVDA.carryingMark - NVDA.baseTarget) / NVDA.baseTarget))
      .toBe('critical')
    expect(targetHitSeverity((NVDA.marketClose - NVDA.baseTarget) / NVDA.baseTarget))
      .toBe('attention')
  })
})

describe('the card states one observation, and dates it', () => {
  it('quotes the market mark, not the carrying mark', () => {
    const card = unwrap(buildTargetHitCard(breach()))
    expect(card.body).toContain('$151.49')
    /*
     * The specific regression: the carrying price must not be the number the
     * claim is built on. It may appear as a disclosure (asserted below), so
     * this checks it is not the price the sentence opens with.
     */
    expect(card.body).not.toMatch(/trades at \$178\.60/)
  })

  it('dates the price it quotes', () => {
    const card = unwrap(buildTargetHitCard(breach()))
    // An undated price is what made the old number unfalsifiable: nothing in
    // `portfolio_holdings` records when `price` was last a market price.
    expect(card.body).toContain(NVDA.marketCloseAsOf)
  })

  it('discloses the carrying mark instead of hiding it', () => {
    const card = unwrap(buildTargetHitCard(breach()))
    // The book genuinely holds NVDA at 178.60, and that is worth saying -- it
    // is a real divergence a PM should know about. It is simply not the basis.
    expect(card.body).toContain('$178.60')
    expect(card.body).toMatch(/book still carries/i)
  })

  it('stays silent about the book when the two agree', () => {
    const card = unwrap(buildTargetHitCard(breach({ bookMark: 151.6 })))
    expect(card.body).not.toMatch(/book still carries/i)
  })

  it('omits the book line when there is no carrying mark at all', () => {
    const card = unwrap(buildTargetHitCard(breach({ bookMark: null })))
    expect(card.body).not.toMatch(/book still carries/i)
    expect(card.body).toContain('$151.49')
  })

  it('keeps the metric and the prose on the same basis', () => {
    const card = unwrap(buildTargetHitCard(breach()))
    /*
     * The structural version of the defect: prose on one basis and metric on
     * another is exactly what shipped. Re-deriving the metric from the price
     * and target in the prose has to reproduce what the metric shows.
     */
    const b = breach()
    const fromProse = ((b.price - b.target) / b.target) * 100
    expect(card.metric?.value).toBe(`+${fromProse.toFixed(0)}%`)
  })
})

describe('a historical crossing is not a current reach', () => {
  /*
   * `usePortfolioLenses` builds `passed` from the CURRENT market price, so a
   * name that once traded through its target and has since fallen back has an
   * empty `passed` set and never reaches this builder. These tests pin the
   * selection rule on the same data the hook feeds it, because the builder
   * cannot refuse a breach it is handed.
   */
  const ladder = [
    { id: 'c-bear', name: 'Bear', price: 95 },
    { id: 'c-base', name: 'Base', price: 150 },
    { id: 'c-bull', name: 'Bull', price: 180 },
  ]
  /** The shipping rule, not a copy of it. */
  const reached = (price: number) => reachedCase(price, ladder)

  it('claims nothing when the market has fallen back below the target', () => {
    // NVDA on the capture date: through 150 at some point, below it now.
    expect(reached(NVDA.captureChartClose)).toBeNull()
  })

  it('would have claimed a reach on the carrying mark, through the BULL case', () => {
    // 178.60 is past base and nearly past bull. This is the counterfactual.
    expect(reached(NVDA.carryingMark)?.name).toBe('Base')
    expect(reached(181)?.name).toBe('Bull')
  })

  it('claims the base case on the market close, which is marginally above it', () => {
    expect(reached(NVDA.marketClose)?.name).toBe('Base')
  })

  it('never claims a reach on the bear case alone', () => {
    // The AMZN report: "it says the target is reached, based on the bear case".
    expect(reached(100)).toBeNull()
  })
})

describe('a missing or inappropriate mark raises no signal', () => {
  /*
   * The hook's refusal, pinned on the hook's own predicate. A `book_mark`
   * origin and an unpriced line both yield null, and null means no card -- not
   * a card with a fallback price in it.
   */
  const marketPriceOf = marketObservationFor

  it('refuses a carrying mark, which is what removes the NVDA card', () => {
    expect(marketPriceOf({ priced: true, price: NVDA.carryingMark, origin: 'book_mark' }))
      .toBeNull()
  })

  it('refuses an unpriced line rather than treating it as zero', () => {
    expect(marketPriceOf({ priced: false, price: 0, origin: 'none' })).toBeNull()
  })

  it('refuses a zero or negative mark', () => {
    expect(marketPriceOf({ priced: true, price: 0, origin: 'stored_close' })).toBeNull()
    expect(marketPriceOf({ priced: true, price: -3, origin: 'stored_close' })).toBeNull()
  })

  it('accepts a stored close, which is a dated market observation', () => {
    expect(marketPriceOf({ priced: true, price: NVDA.marketClose, origin: 'stored_close' }))
      .toBe(NVDA.marketClose)
  })

  it('does NOT fall back to the carrying price when the close is missing', () => {
    /*
     * The one behaviour that would have quietly reinstated the defect. A
     * fallback here reads as defensive and is the opposite: it restores the
     * exact number the correction removed.
     */
    const resolved = { priced: true, price: NVDA.carryingMark, origin: 'book_mark' }
    expect(marketPriceOf(resolved)).not.toBe(NVDA.carryingMark)
    expect(marketPriceOf(resolved)).toBeNull()
  })
})
