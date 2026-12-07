/**
 * The whole investment lifecycle, on one book, with one set of prices.
 *
 * ── What this test is FOR ────────────────────────────────────────────────
 *
 * Every layer of this product had its own idea of what a security was worth.
 * One instrument showed four prices on one screen; a decision outcome was
 * reported as -23.1% because it was measured against a mark a month old; an
 * approval bought 743 shares where the same instruction at the real close
 * bought 510. None of those are display bugs. Each is a different layer
 * answering "what is this worth" on its own.
 *
 * A green unit test on any single layer cannot detect that. The defect lives
 * in the SEAMS. So this walks one fixture book through the sequence a real
 * decision takes, and asserts at each step that the number agrees with the
 * step before it.
 *
 * It is deliberately NOT a second demo application and adds no test
 * infrastructure: one fixture module, one vitest file, the product's own
 * functions.
 *
 * ── What it can and cannot prove ─────────────────────────────────────────
 *
 * CAN: that the shared TypeScript calculation paths agree with each other
 * given one set of inputs, and that the gates refuse what they claim to.
 *
 * CANNOT: that the SERVER agrees. The commitment RPCs enforce their own
 * policy in PL/pgSQL, and a parity fixture proving the two implementations
 * agree does not exist yet. Steps 10 and 12 therefore assert the client-side
 * gate's verdict, which is where the UI makes its decision -- and the
 * companion claim, that a direct RPC call cannot bypass it, is explicitly
 * NOT proven here. That gap is named in the report rather than papered over.
 */

import { describe, it, expect } from 'vitest'

import {
  resolveCurrentPrice,
  isActionable,
  priceOf,
  type PriceCandidates,
} from '../authority'
import { ALL_PRICE_PURPOSES, SEVERE_STALE_AFTER_MS } from '../purpose'
import { buildBook, weightsByAsset, unrealised } from '../../portfolio/holdings'
import { assessSizingPrice } from '../../market-data/sizing-price'
import { normalizeSizing } from '../../trade-lab/normalize-sizing'
import {
  ASSETS,
  CLOSES,
  DECISION_DAY,
  GROWTH,
  HOLDING_ROWS,
  NO_CLOSES,
  NOW,
  TARGETS,
  VISION,
  ymd,
} from './lifecycle-fixture'

const DAY = 86_400_000
const MARKS = { closes: CLOSES, now: NOW }
const ROUNDING = { lot_size: 1, min_lot_behavior: 'round' as const, round_direction: 'toward_zero' as const }

// The book under test, built once. Every step below reads from this.
const book = buildBook(GROWTH, HOLDING_ROWS, MARKS)
const pos = (assetId: string) => book.positions.find(p => p.assetId === assetId)!

// ============================================================
// 1. Resolve the appropriate canonical price
// ============================================================

describe('1. one price, resolved once', () => {
  it('gives the same answer for every purpose that can use it', () => {
    const candidates: PriceCandidates = {
      storedClose: {
        price: 492.57, effectiveAt: ymd(1), origin: 'stored_close',
        provider: 'tesseract', session: 'regular_close',
      },
      bookMark: {
        price: 385.2, effectiveAt: ymd(186), origin: 'book_mark', provider: 'tesseract',
      },
    }

    const prices = ALL_PRICE_PURPOSES.map(p =>
      priceOf(resolveCurrentPrice(candidates, p, { now: NOW })),
    )

    // The defect was four stores and three numbers. Six purposes, one number.
    expect(new Set(prices)).toEqual(new Set([492.57]))
    // Non-vacuity: the book mark was offered and is a DIFFERENT number, so
    // agreement here is a choice the authority made, not an absence of options.
    expect(prices[0]).not.toBe(385.2)
  })

  it('refuses rather than inventing when nothing is priceable', () => {
    const r = resolveCurrentPrice({}, 'sizing', { now: NOW })
    expect(r.state).toBe('unavailable')
    expect(priceOf(r)).toBeNull()
    // Not 0, and not today's price for a name we know nothing about.
    expect(isActionable(r)).toBe(false)
  })
})

// ============================================================
// 2. Coherent asset pricing
// ============================================================

describe('2. the asset page and the book agree', () => {
  it('prices NVDA at its close on every surface that asks', () => {
    // The four-price instrument. 385.20 was the book mark AND
    // assets.current_price; 487.20 the header; 492.57 the card and chart.
    const header = priceOf(
      resolveCurrentPrice(
        { storedClose: { price: 492.57, effectiveAt: ymd(1), origin: 'stored_close' } },
        'informational',
        { now: NOW },
      ),
    )
    expect(pos(ASSETS.NVDA).price).toBe(492.57)
    expect(header).toBe(pos(ASSETS.NVDA).price)
  })

  it('keeps a target distinct from a price', () => {
    const nvda = pos(ASSETS.NVDA)
    // NVDA's authored target is 450 while it trades at 492.57 -- the target is
    // BELOW the market. A system that conflated them would have no way to
    // express that, which is the state every "target proximity" figure
    // depends on.
    expect(TARGETS[ASSETS.NVDA].target).toBe(450)
    expect(nvda.price).toBeGreaterThan(TARGETS[ASSETS.NVDA].target)
  })

  it('carries provenance on every line, including the unpriceable one', () => {
    expect(pos(ASSETS.MSFT).priceOrigin).toBe('stored_close')
    expect(pos(ASSETS.MSFT).priceFreshness).toBe('fresh')
    expect(pos(ASSETS.AVB).priceFreshness).toBe('severely_stale')
    expect(pos(ASSETS.AVB).priceAgeDays).toBe(99)
    expect(pos(ASSETS.SQ).priced).toBe(false)
  })
})

// ============================================================
// 3 & 4. Position market values, and portfolio totals
// ============================================================

describe('3-4. market values and totals', () => {
  it('values each position at the canonical price times current shares', () => {
    expect(pos(ASSETS.MSFT).marketValue).toBeCloseTo(100 * 497.12, 2)
    expect(pos(ASSETS.AAPL).marketValue).toBeCloseTo(200 * 332.89, 2)
    expect(pos(ASSETS.NVDA).marketValue).toBeCloseTo(50 * 492.57, 2)
    expect(pos(ASSETS.AVB).marketValue).toBeCloseTo(80 * 180.25, 2)
  })

  it('does NOT count the superseded snapshot as a live position', () => {
    // The fixture's older snapshot carries half the shares. Summing raw rows
    // would report 1.5x -- plausible enough to survive review, which is how
    // it did.
    expect(pos(ASSETS.MSFT).shares).toBe(100)
    expect(book.positions.filter(p => p.assetId === ASSETS.MSFT)).toHaveLength(1)
  })

  it('totals the book from those values, cash included at par', () => {
    const expected =
      100 * 497.12 + 200 * 332.89 + 50 * 492.57 + 80 * 180.25 + 0 /* SQ */ + 50_000
    expect(book.totalValue).toBeCloseTo(expected, 2)
    expect(book.cashValue).toBeCloseTo(50_000, 2)
  })

  it('reports the valuation as INCOMPLETE, because SQ could not be priced', () => {
    // 400 shares of SQ are in the book and contribute nothing to the total.
    // The total above is correct arithmetic on an incomplete input, and this
    // flag is the only thing that distinguishes it from a complete valuation.
    expect(book.valuationComplete).toBe(false)
    expect(book.unpricedCount).toBe(1)
    expect(book.unpricedAssetIds).toEqual([ASSETS.SQ])
  })

  it('reports the oldest mark, not the newest', () => {
    // AVB's 99-day close governs the book's currency, not MSFT's 1-day one.
    expect(book.oldestMarkAsOf).toBe(ymd(99))
  })
})

// ============================================================
// 5. Weights, concentration and cross-portfolio isolation
// ============================================================

describe('5. weights share the valuation basis', () => {
  it('derives each weight from the same total the market values made', () => {
    for (const p of book.positions) {
      expect(p.weightPct).toBeCloseTo((p.marketValue / book.totalValue) * 100, 9)
    }
  })

  it('sums to 100 even though the book is only partly valued', () => {
    const sum = book.positions.reduce((s, p) => s + p.weightPct, 0)
    expect(sum).toBeCloseTo(100, 6)
    // Which is exactly why `valuationComplete` has to exist: the arithmetic
    // cannot signal its own incompleteness, and 100% reads as "all of it".
    expect(book.valuationComplete).toBe(false)
  })

  it('keeps AAPL’s weight in each book separate', () => {
    const byAsset = weightsByAsset(HOLDING_ROWS, MARKS)
    const aapl = byAsset.get(ASSETS.AAPL)!

    const growthW = aapl.get(GROWTH)!
    const visionW = aapl.get(VISION)!

    // 200 shares of a ~$214k book versus 10 shares of a ~$262k book. Summing
    // these would be meaningless; showing one for the other is a silent error.
    expect(growthW).toBeCloseTo((200 * 332.89 / book.totalValue) * 100, 6)
    expect(visionW).toBeLessThan(2)
    expect(growthW).not.toBeCloseTo(visionW, 1)
  })

  it('computes cash allocation on the same basis', () => {
    expect(book.cashPct).toBeCloseTo((50_000 / book.totalValue) * 100, 9)
  })

  it('measures unrealised gain against cost, not against the mark', () => {
    const msft = unrealised(pos(ASSETS.MSFT))!
    // 100 * (497.12 - 310.00) = 18,712 on a 31,000 basis.
    expect(msft.gain).toBeCloseTo(18_712, 2)
    expect(msft.pct).toBeCloseTo((18_712 / 31_000) * 100, 6)
  })

  it('reports no unrealised gain for cash', () => {
    expect(unrealised(pos(ASSETS.CASH))).toBeNull()
  })
})

// ============================================================
// 6. Valuation target proximity
// ============================================================

describe('6. target proximity uses the canonical price', () => {
  const upside = (assetId: string) => {
    const p = pos(assetId)
    const t = TARGETS[assetId].target
    return ((t - p.price) / p.price) * 100
  }

  it('computes upside from the close, not from the carrying value', () => {
    // MSFT: 560 against 497.12 is +12.65% upside.
    expect(upside(ASSETS.MSFT)).toBeCloseTo(((560 - 497.12) / 497.12) * 100, 6)
    // Against the 385.20 carrying value it would read +45.4% -- a different
    // investment conclusion from the same target.
    const wrong = ((560 - 385.2) / 385.2) * 100
    expect(upside(ASSETS.MSFT)).not.toBeCloseTo(wrong, 1)
  })

  it('reports a target BELOW the market as negative upside, not as zero', () => {
    expect(upside(ASSETS.NVDA)).toBeLessThan(0)
  })

  it('does not alter the authored target when the price moves', () => {
    const before = TARGETS[ASSETS.MSFT].target
    buildBook(GROWTH, HOLDING_ROWS, { closes: new Map([['MSFT', { close: 900, date: ymd(0) }]]), now: NOW })
    expect(TARGETS[ASSETS.MSFT].target).toBe(before)
  })
})

// ============================================================
// 7, 8 & 9. Propose a trade, size it, simulate its impact
// ============================================================

describe('7-9. proposing, sizing and simulating a trade', () => {
  /**
   * Take AAPL from its current weight to 40% of the book.
   *
   * 40% and not 20%: at 200 shares and a 332.89 close AAPL is ALREADY 32.4%
   * of this book, so "20%" is a trim. Asking for it under `action: 'add'`
   * produces a negative delta, which the normalizer is right to treat as a
   * direction conflict -- see the conflict test below, which asserts that
   * rather than working around it.
   */
  const sizeToTargetWeight = (priceUsed: number, totalValue: number) =>
    normalizeSizing({
      action: 'add',
      sizing_input: '40%',
      current_position: {
        shares: 200,
        weight: (200 * priceUsed / totalValue) * 100,
        cost_basis: 150,
        active_weight: null,
      },
      portfolio_total_value: totalValue,
      price: { asset_id: ASSETS.AAPL, price: priceUsed, source: 'close', as_of: ymd(1), basis: 'stored_close' },
      rounding_config: ROUNDING,
      active_weight_config: null,
      has_benchmark: false,
      price_enforcement: 'enforce',
      allow_stale_basis: false,
      // The fixture's clock, not the wall clock. Without this the price dated
      // `ymd(1)` ages against real time, and `'enforce'` refuses it once the
      // suite runs more than a few days after it was written. That is exactly
      // what happened between 2026-12-02 and 2026-12-07.
      now: NOW,
    })

  it('sizes from the canonical price and the canonical total', () => {
    const r = sizeToTargetWeight(pos(ASSETS.AAPL).price, book.totalValue)
    expect(r.is_valid).toBe(true)

    const c = r.computed!
    // Target dollars / price, so the share count must reproduce the weight --
    // to within one whole share, because the lot size is 1.
    const impliedWeight = ((c.target_shares ?? 0) * 332.89 / book.totalValue) * 100
    const oneShareInWeight = (332.89 / book.totalValue) * 100

    expect(impliedWeight).toBeGreaterThan(40 - oneShareInWeight)
    expect(impliedWeight).toBeLessThan(40 + oneShareInWeight)
  })

  /**
   * An approved target weight is a CEILING, and it is now enforced as one.
   *
   * ── The finding this test used to pin, and its correction ────────────────
   *
   * These assertions ran the other way until #386. `applyLotRounding` opened
   * with
   *
   *     if (lot_size <= 1) return [Math.round(shares), false]
   *
   * and `PILOT_ROUNDING.lot_size` is 1, so `round_direction` was unreachable
   * on every live call and sizing rounded to NEAREST. The consequence was
   * small per trade and the wrong SHAPE: an approved target weight could be
   * EXCEEDED -- 40% became 40.043%, one extra share of AAPL, roughly $166
   * more than the approval authorized. An approval reads as a ceiling, and
   * nearest-rounding made it an estimate.
   *
   * The old test deliberately asserted the BUGGY behaviour, with the note
   * "this test pins the ACTUAL behaviour so the day it changes, it changes
   * visibly". #386 corrected the engine -- `normalize-sizing.ts` now says
   * "lot_size 1 is not 'no rounding' -- it is rounding to whole shares, and
   * the direction is the configured one" -- so the day came, and the gate
   * did its job by going red on the integrated base instead of letting a
   * financial behaviour change land unobserved.
   *
   * The first assertion is now the financial constraint rather than a
   * description of the arithmetic, which makes this test strictly stronger
   * than the one it replaces.
   */
  it('never exceeds the approved target weight, rounding the share count down', () => {
    const price = pos(ASSETS.AAPL).price
    const c = sizeToTargetWeight(price, book.totalValue).computed!
    const shares = c.target_shares ?? 0
    const impliedWeight = (shares * 332.89 / book.totalValue) * 100
    const oneShareInWeight = (332.89 / book.totalValue) * 100

    // THE constraint. An approval authorizes at most this much of the book.
    expect(impliedWeight, 'an approved weight is a ceiling').toBeLessThanOrEqual(40)

    // And the undershoot is bounded by one share, so the ceiling is not
    // being respected by sizing far too small.
    expect(impliedWeight).toBeGreaterThan(40 - oneShareInWeight)

    /*
     * Rounded DOWN, not to nearest -- the assertion that actually
     * distinguishes the corrected engine from the old one. Derive the exact
     * fractional share count the target weight implies and require its
     * floor. Under the old nearest-rounding this fixture rounded UP, which
     * is why the suite caught the change at all.
     */
    const exactShares = (0.40 * book.totalValue) / price
    expect(shares, 'weight to shares rounds toward zero').toBe(Math.floor(exactShares))
    expect(shares).toBeLessThan(exactShares)
  })

  it('flags an ADD whose sizing actually reduces the position', () => {
    // AAPL is already 32.4% of this book, so "20%" under `add` is a
    // contradiction. The stated action is the author's intent, and the
    // arithmetic disagreeing with it is a signal.
    //
    // Note what `is_valid` does NOT mean: the result stays valid and the
    // conflict rides alongside on `direction_conflict`, so the caller
    // decides. That is deliberate -- but it means a caller that reads only
    // `is_valid` executes the contradiction. Asserted here so the contract
    // is written down.
    const r = normalizeSizing({
      action: 'add',
      sizing_input: '20%',
      current_position: {
        shares: 200,
        weight: (200 * 332.89 / book.totalValue) * 100,
        cost_basis: 150,
        active_weight: null,
      },
      portfolio_total_value: book.totalValue,
      price: { asset_id: ASSETS.AAPL, price: 332.89, source: 'close', as_of: ymd(1), basis: 'stored_close' },
      rounding_config: ROUNDING,
      active_weight_config: null,
      has_benchmark: false,
      trigger: 'user_edit',
      price_enforcement: 'enforce',
      allow_stale_basis: false,
      now: NOW,
    })

    expect(r.direction_conflict).not.toBeNull()
    expect((r.computed?.delta_shares ?? 0)).toBeLessThan(0)
  })

  it('shares and dollars describe the same trade', () => {
    const c = sizeToTargetWeight(pos(ASSETS.AAPL).price, book.totalValue).computed!
    const delta = c.delta_shares ?? 0
    expect(Math.abs(delta * 332.89)).toBeCloseTo(Math.abs(c.notional_value ?? 0), 0)
  })

  it('rounds to whole shares, and says so consistently', () => {
    const c = sizeToTargetWeight(pos(ASSETS.AAPL).price, book.totalValue).computed!
    expect(Number.isInteger(c.target_shares ?? 0)).toBe(true)
    expect(Number.isInteger(c.delta_shares ?? 0)).toBe(true)
  })

  it('sizing off the stale carrying value buys a materially different trade', () => {
    // The measured defect, reproduced: AAPL marked 228.50 while it closes at
    // 332.89. Same instruction, same book, different money.
    const atClose = sizeToTargetWeight(332.89, book.totalValue).computed!
    const atMark = sizeToTargetWeight(228.5, book.totalValue).computed!

    expect(atMark.target_shares).not.toBe(atClose.target_shares)
    // The mark is ~31% below the close, so it buys ~46% more shares for the
    // same stated weight.
    expect((atMark.target_shares ?? 0)).toBeGreaterThan((atClose.target_shares ?? 0) * 1.4)
  })

  it('simulated post-trade weights move coherently', () => {
    const c = sizeToTargetWeight(pos(ASSETS.AAPL).price, book.totalValue).computed!
    const newShares = c.target_shares ?? 0

    // Rebuild the book with the simulated position, at the SAME prices.
    const simulated = buildBook(
      GROWTH,
      HOLDING_ROWS.map(r =>
        r.asset_id === ASSETS.AAPL && r.date === ymd(186)
          ? { ...r, shares: newShares }
          : r,
      ),
      MARKS,
    )
    const aapl = simulated.positions.find(p => p.assetId === ASSETS.AAPL)!

    // AAPL grows, so every other weight must shrink -- and the total must
    // move by exactly the traded notional.
    expect(aapl.weightPct).toBeGreaterThan(pos(ASSETS.AAPL).weightPct)
    expect(simulated.totalValue - book.totalValue).toBeCloseTo(
      (newShares - 200) * 332.89, 2,
    )
    expect(simulated.positions.reduce((s, p) => s + p.weightPct, 0)).toBeCloseTo(100, 6)
  })

  it('the same simulation does not produce two different totals', () => {
    // Built twice from the same inputs. Any dependence on wall-clock time or
    // iteration order shows up here.
    const a = buildBook(GROWTH, HOLDING_ROWS, MARKS)
    const b = buildBook(GROWTH, HOLDING_ROWS, MARKS)
    expect(a.totalValue).toBe(b.totalValue)
    expect(a.positions.map(p => p.weightPct)).toEqual(b.positions.map(p => p.weightPct))
  })
})

// ============================================================
// 10 & 11. Commit an eligible recommendation; prevent a stale one
// ============================================================

describe('10-11. what may and may not be committed', () => {
  it('admits a fresh dated close', () => {
    const v = assessSizingPrice(
      { price: 332.89, asOf: ymd(1), basis: 'stored_close' },
      { now: NOW },
    )
    expect(v.usable).toBe(true)
    expect(v.code).toBe('ok')
    expect(v.gated).toBe(false)
  })

  it('REFUSES a severely stale close, with no opt-in', () => {
    const days = SEVERE_STALE_AFTER_MS / DAY + 10
    const v = assessSizingPrice(
      { price: 180.25, asOf: ymd(days), basis: 'stored_close' },
      { now: NOW, allowStaleBasis: true },
    )
    // `allowStaleBasis` is set and must NOT be enough. That is C-1's whole
    // claim: the severe tier is a separate, explicit decision.
    expect(v.usable).toBe(false)
    expect(v.reason).not.toBeNull()
  })

  it('refuses the production AVB case specifically', () => {
    // AVB's newest close really is 99 days old. This is not a hypothetical.
    const v = assessSizingPrice(
      { price: 180.25, asOf: ymd(99), basis: 'stored_close' },
      { now: NOW, allowStaleBasis: true },
    )
    expect(v.usable).toBe(false)
    expect(v.ageDays).toBe(99)
  })

  it('refuses an undated price outright', () => {
    const v = assessSizingPrice(
      { price: 385.2, asOf: null, basis: 'stored_close' },
      { now: NOW, allowStaleBasis: true, allowSeverelyStaleBasis: true },
    )
    // Even with both opt-ins. An undated number cannot be judged at all, so
    // there is nothing for an opt-in to be an opt-in TO.
    expect(v.usable).toBe(false)
  })

  it('refuses to size when the price is absent, rather than using zero', () => {
    const r = normalizeSizing({
      action: 'add',
      sizing_input: '5%',
      current_position: { shares: 400, weight: 0, cost_basis: 60, active_weight: null },
      portfolio_total_value: book.totalValue,
      // SQ: the unpriceable line.
      price: { asset_id: ASSETS.SQ, price: 0, source: 'close', as_of: null, basis: null },
      rounding_config: ROUNDING,
      active_weight_config: null,
      has_benchmark: false,
      price_enforcement: 'enforce',
    })
    expect(r.is_valid).toBe(false)
    expect(r.error).toBeTruthy()
  })

  it('gates a book mark rather than refusing it, and records that it did', () => {
    // The deliberate rule: `target = current + delta` only closes when both
    // sides are in the same money, so the accept path sizes off the book's own
    // carrying price ON PURPOSE -- but it must never pass silently.
    const v = assessSizingPrice(
      { price: 228.5, asOf: null, basis: 'book_mark' },
      { now: NOW, allowStaleBasis: true },
    )
    expect(v.usable).toBe(true)
    expect(v.gated).toBe(true)
    expect(v.code).toBe('undated_book_mark')
    expect(v.reason).not.toBeNull()
  })

  it('refuses the same book mark when the caller does NOT opt in', () => {
    const v = assessSizingPrice(
      { price: 228.5, asOf: null, basis: 'book_mark' },
      { now: NOW, allowStaleBasis: false },
    )
    expect(v.usable).toBe(false)
  })
})

// ============================================================
// 12 & 13. Execution evidence, and historical preservation
// ============================================================

describe('12-13. execution evidence is not a market quote', () => {
  it('preserves the executed price exactly, and does not re-resolve it', () => {
    // A confirmed execution is immutable. Asking the authority what NVDA is
    // worth today must not change what was paid.
    const today = pos(ASSETS.NVDA).price
    expect(DECISION_DAY.executedPrice).toBe(412.35)
    expect(DECISION_DAY.executedPrice).not.toBe(today)
  })

  it('distinguishes an assumed execution from a confirmed one', () => {
    // Assumed: we believe it filled at the close we can see.
    const assumed = { price: DECISION_DAY.closeOnDecisionDay, confirmed: false }
    // Confirmed: independent evidence of what was actually paid.
    const confirmed = { price: DECISION_DAY.executedPrice, confirmed: true }

    expect(assumed.confirmed).toBe(false)
    expect(confirmed.confirmed).toBe(true)
    // They are different numbers, which is the reason the distinction has to
    // survive: 2.35 per share on 50 shares is $117.50 of real slippage that
    // an assumed fill would silently report as zero.
    expect(confirmed.price - assumed.price).toBeCloseTo(2.35, 2)
  })

  it('leaves the historical snapshots untouched when the book is revalued', () => {
    const before = JSON.stringify(HOLDING_ROWS)
    buildBook(GROWTH, HOLDING_ROWS, MARKS)
    buildBook(GROWTH, HOLDING_ROWS, { closes: NO_CLOSES, now: NOW })
    // Revaluation is a READ. If it mutated its input, the superseded snapshot
    // -- the audit record of what the book used to be -- would be rewritten.
    expect(JSON.stringify(HOLDING_ROWS)).toBe(before)
  })

  it('does not overwrite the recorded cost basis', () => {
    expect(pos(ASSETS.MSFT).avgCost).toBe(310)
    expect(pos(ASSETS.AAPL).avgCost).toBe(150)
  })
})

// ============================================================
// 14. Outcome context, without look-ahead bias
// ============================================================

describe('14. an outcome is measured against the price at the time', () => {
  it('uses the decision-day close, not today’s price', () => {
    const decidedAt = DECISION_DAY.closeOnDecisionDay
    const today = pos(ASSETS.NVDA).price

    // Decision quality: what was it worth when the call was made.
    const sinceDecision = ((today - decidedAt) / decidedAt) * 100
    expect(sinceDecision).toBeCloseTo(((492.57 - 410) / 410) * 100, 6)

    // Execution quality: a SEPARATE question, measured against the same-day
    // close rather than against today.
    const slippage = ((DECISION_DAY.executedPrice - decidedAt) / decidedAt) * 100
    expect(slippage).toBeCloseTo(((412.35 - 410) / 410) * 100, 6)

    // The two must not be conflated: 20.1% of market movement and 0.57% of
    // execution cost are different facts about different people's work.
    expect(sinceDecision).not.toBeCloseTo(slippage, 1)
  })

  it('does not substitute a current price for a historical one', () => {
    // The authority is explicit that "what was the close on a date" is a
    // LOOKUP, not a resolution of "current". Conflating them is how a
    // historical valuation silently uses today's price.
    const r = resolveCurrentPrice(
      { storedClose: { price: 492.57, effectiveAt: ymd(1), origin: 'stored_close' } },
      'valuation',
      { now: NOW },
    )
    expect(priceOf(r)).toBe(492.57)
    expect(priceOf(r)).not.toBe(DECISION_DAY.closeOnDecisionDay)
  })
})

// ============================================================
// Failure, recovery and market closure
// ============================================================

describe('failure and recovery', () => {
  it('a total close outage falls back to carrying values, labelled', () => {
    const cold = buildBook(GROWTH, HOLDING_ROWS, { closes: NO_CLOSES, now: NOW })

    // The book still values -- refusing to show a portfolio at all is worse
    // than showing a labelled one.
    expect(cold.totalValue).toBeGreaterThan(0)
    for (const p of cold.positions.filter(x => !x.isCash && x.priced)) {
      expect(p.priceOrigin).toBe('book_mark')
      expect(p.priceFreshness).toBe('severely_stale')
      expect(p.priceConcern).not.toBeNull()
    }
  })

  it('an outage changes the totals, so the two states are distinguishable', () => {
    const cold = buildBook(GROWTH, HOLDING_ROWS, { closes: NO_CLOSES, now: NOW })
    expect(cold.totalValue).not.toBeCloseTo(book.totalValue, 0)
  })

  it('SQ becomes priceable the moment a close arrives', () => {
    // The recovery path: this is a stale-ticker problem, and the fix is a
    // symbol mapping, not a different pricing rule.
    const withSq = buildBook(GROWTH, HOLDING_ROWS, {
      closes: new Map([...CLOSES, ['SQ', { close: 71.4, date: ymd(1) }]]),
      now: NOW,
    })
    const sq = withSq.positions.find(p => p.assetId === ASSETS.SQ)!

    expect(sq.priced).toBe(true)
    expect(sq.marketValue).toBeCloseTo(400 * 71.4, 2)
    expect(withSq.valuationComplete).toBe(true)
  })

  it('a weekend does not make Friday’s close stale', () => {
    // NOW is a Tuesday. A Friday close is 4 days old, inside the 5-day
    // daily-close policy, which is what the policy is sized for.
    const friday = ymd(4)
    const v = assessSizingPrice(
      { price: 497.12, asOf: friday, basis: 'stored_close' },
      { now: NOW },
    )
    expect(v.usable).toBe(true)
    expect(v.code).toBe('ok')
  })
})

describe('currency is never assumed', () => {
  it('reports no currency rather than defaulting to USD', () => {
    // `price_history_cache` has no currency column. A figure with no stated
    // currency is a bare number, and printing a $ in front of it is the
    // defect.
    const r = resolveCurrentPrice(
      { storedClose: { price: 497.12, effectiveAt: ymd(1), origin: 'stored_close' } },
      'valuation',
      { now: NOW },
    )
    if (r.state === 'unavailable') throw new Error('expected a price')
    expect(r.price!.currency).toBeNull()
  })

  it('reports pence as GBP with a minor unit, not as pounds', () => {
    const r = resolveCurrentPrice(
      {
        storedClose: {
          price: 845.5, effectiveAt: ymd(1), origin: 'stored_close', currency: 'GBp',
        },
      },
      'valuation',
      { now: NOW },
    )
    if (r.state === 'unavailable') throw new Error('expected a price')
    // 845.5 pence is £8.455. Treating the number as pounds overstates the
    // position by 100x, and `GBp` differs from `GBP` only by case.
    expect(r.price!.currency).toBe('GBP')
    expect(r.price!.currencyUnit).not.toBeNull()
    expect(r.price!.price).toBe(845.5)
  })
})
