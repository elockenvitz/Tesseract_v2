/**
 * Turning a PM's approval into an executable trade.
 *
 * ── The defect this closes ───────────────────────────────────────────────
 *
 * The Decision Inbox accept path wrote `accepted_trades` with the raw
 * `sizing_input` string and NOTHING ELSE: `delta_shares`, `delta_weight`,
 * `target_shares`, `target_weight`, `notional_value` and
 * `price_at_acceptance` were all null. `apply_trade_to_holdings` opens with
 * `IF p_target_shares IS NULL AND p_delta_shares IS NULL` and RETURNS
 * `applied:false` rather than raising, so nothing moved and nothing threw.
 *
 * Before Decision Execution Truth that produced a silent lie — two
 * production trades still read `complete` with null sizing and no evidence
 * row. Afterwards it produces an honest refusal. Neither is a trade.
 *
 * Trade Lab never had this problem because it runs `normalizeSizing` upstream
 * at variant-create time and passes `computed` through. The Inbox had no
 * equivalent step. This module is that step.
 *
 * ── One valuation snapshot per decision ──────────────────────────────────
 *
 * Price and portfolio value come from the SAME holdings snapshot that
 * produced the weight the PM was shown, and that is a deliberate product
 * decision rather than convenience.
 *
 * Production makes the reason concrete. SHOP carries three prices: the book
 * marks it at $82.40, the newest cached close is $149.09, and
 * `assets.current_price` says $78.90. The PM approved "trim 50bp" against a
 * 2.8430576% weight — a number that only exists because the book is marked
 * at $82.40. Sizing that approval at $149.09 sells ~6,534 shares instead of
 * 2,110 for the same instruction, and lands the position at a weight the PM
 * never approved. `target = current + delta` only closes if both sides are
 * measured in the same money.
 *
 * So: the book's own price basis, or refuse. Never a third number, and never
 * a fabricated one — `proposal-sizing.ts` substitutes a price of 100 when it
 * has none, which is exactly the trap this path must not fall into.
 */

import { supabase } from '../supabase'
import { currentBook, type HoldingRow } from '../holdings/portfolio-context'
import { fetchUnappliedEvents } from '../market-data/unapplied-events'
import { normalizeSizing, type NormalizationContext } from '../trade-lab/normalize-sizing'
import { parseSizingInput, toSizingSpec } from '../trade-lab/sizing-parser'
import type { TradeAction, ComputedValues, SizingSpec } from '../../types/trading'
import type { PriceBasis } from '../market-data/sizing-price'

/**
 * The valuation snapshot a single decision is sized against.
 *
 * Every field comes from one `portfolio_holdings` date. `asOf` is carried so
 * a caller can say WHEN the book was true rather than implying "now".
 */
export interface AcceptSizingBasis {
  currentShares: number
  currentWeight: number
  /** The book's carrying price for this asset, in the snapshot's money. */
  price: number
  portfolioTotalValue: number
  asOf: string | null
  /** True when the asset is not in the book — a genuinely new position. */
  isNewPosition: boolean
  /**
   * Which rung supplied `price`, and the date it was true.
   *
   * Carried explicitly rather than inferred from `isNewPosition`, because the
   * two rungs have different dates: a held position is marked as of the
   * holdings snapshot, while a new position is priced off the newest close on
   * or BEFORE that snapshot date, which can be earlier.
   */
  priceBasis: PriceBasis
  priceAsOf: string | null
  /**
   * Set when ANOTHER holding in this book carries a verified corporate
   * action that has not been applied to its share count.
   *
   * Not a refusal, and the distinction is the whole of it. This asset's own
   * share count and price are sound, so `target = current + delta` still
   * closes in the money it is measured in. What is off is the DENOMINATOR:
   * the affected holding's share count is wrong, so `portfolioTotalValue` is
   * wrong, so the target WEIGHT this trade is expressed as is a share of a
   * book that does not add up.
   *
   * The PM is told in words rather than having the number withheld, because
   * the share delta is still the right one for the weight they asked for.
   * When the asset being sized is ITSELF affected this path REFUSES instead:
   * a delta cannot be derived from a base that is provably wrong.
   *
   * Null when the registry could not be reached. That is deliberate and is
   * not the same as "clean": an unreachable registry is reported at the
   * portfolio level by `assessValuationReliability`, and repeating it on
   * every sizing attempt would put a warning on every approval until the
   * batched RPC is deployed, which is how a warning becomes wallpaper.
   */
  registryWarning: string | null
}

export type AcceptSizingRefusal = {
  ok: false
  /** Shown to the PM and written to `execution_note`. Must say what is missing. */
  reason: string
}

export type AcceptSizingResult =
  | {
      ok: true
      computed: ComputedValues
      spec: SizingSpec | null
      basis: AcceptSizingBasis
      /**
       * Set when the trade was sized against a dated but out-of-policy price.
       *
       * Not a refusal: this path's whole rule is to use the book's own basis.
       * It exists so the PM is told, in words, that the number they are
       * approving rests on a mark that is N days old.
       */
      priceWarning: string | null
    }
  | AcceptSizingRefusal

/**
 * Lot rounding for the pilot.
 *
 * Whole shares, rounded toward zero, matching the only other caller that
 * sizes outside Trade Lab (`SuggestionReviewPanel`). No portfolio-level
 * rounding config is read anywhere on this path; when one exists it belongs
 * here rather than as a second literal somewhere else.
 */
/**
 * The position's share of the book, computed rather than read.
 *
 * `CurrentBook.weightPct` is deliberately null when the book holds fewer
 * than `MIN_POSITIONS_FOR_WEIGHT` positions — a DISPLAY rule, because a
 * percentage of a three-name book misleads a reader of a signal card. That
 * rule has no business here: `shares × price / totalValue` is exact
 * arithmetic at any position count, and sizing a trade is not a claim about
 * how meaningful the percentage is.
 *
 * Reading `weightPct ?? 0` instead would reintroduce the exact conflation
 * the Decision Inbox was just fixed for — "we could not say" rendered as
 * "we hold none" — except here it would silently mis-size a real trade
 * rather than mis-draw a label.
 */
const weightOf = (shares: number | null, price: number, totalValue: number): number =>
  totalValue > 0 ? (100 * (shares ?? 0) * price) / totalValue : 0

const PILOT_ROUNDING = {
  lot_size: 1,
  min_lot_behavior: 'round' as const,
  round_direction: 'toward_zero' as const,
}

/**
 * Read the book once and derive everything a decision needs from it.
 *
 * Returns a refusal rather than a guess when the book cannot price the
 * asset. A new position is allowed — its price then comes from the close on
 * the book's OWN snapshot date, which keeps the valuation moment consistent
 * even though the position itself is absent.
 */
export async function resolveAcceptSizingBasis(
  portfolioId: string,
  assetId: string,
  symbol: string | null,
): Promise<AcceptSizingBasis | AcceptSizingRefusal> {
  const { data, error } = await supabase
    .from('portfolio_holdings')
    /*
     * `assets(symbol)` is joined so the registry can be asked about the whole
     * book, not just the asset being sized. The registry answers by SYMBOL,
     * and without this join `currentBook` leaves every `symbol` null, so a
     * corporate action on another holding in the same book would be
     * unaskable: the denominator would be wrong with nothing able to say so.
     */
    .select('portfolio_id, asset_id, shares, price, date, assets(symbol, asset_type)')
    .eq('portfolio_id', portfolioId)
    // Newest first so a truncating limit drops the OLDEST rows. Unordered,
    // `limit` cut a nondeterministic set and "latest snapshot" became
    // whichever rows happened to survive.
    .order('date', { ascending: false, nullsFirst: false })
    .limit(5000)

  if (error) {
    return { ok: false, reason: `Could not read the portfolio's holdings to size this trade: ${error.message}` }
  }

  // The snapshot-date rule lives inside `currentBook`, not here. Trusting the
  // caller to pre-filter is what drifted 22 of 27 aggregating query sites.
  const book = currentBook((data ?? []) as unknown as HoldingRow[])
  const totals = book.byPortfolio.get(portfolioId)

  if (!totals || !(totals.totalValue > 0)) {
    return {
      ok: false,
      reason: 'This portfolio has no valued holdings snapshot, so a target weight cannot be converted into shares.',
    }
  }

  /*
   * ── Ask the corporate-action registry before sizing anything ───────────
   *
   * This path had no registry consultation at all, which mattered because it
   * is a commitment boundary: `createAcceptedTrade` is the only insert that
   * writes a share count, a notional and an assumed execution price.
   *
   * One batched call for the whole book. The two outcomes are deliberately
   * different, because they are different problems:
   *
   *   the sized asset is affected   REFUSE. `target = current + delta` needs
   *                                 a trustworthy `current`, and a share
   *                                 count a verified event has not been
   *                                 applied to is wrong by exactly the
   *                                 ratio. A delta off that base is a
   *                                 confidently wrong order.
   *
   *   another holding is affected   WARN. This asset's own figures are
   *                                 sound, so the share delta is right for
   *                                 the weight the PM asked for. What is
   *                                 wrong is the denominator the weight is a
   *                                 share of, and the honest answer is to
   *                                 say so rather than withhold a number
   *                                 that is correct on its own terms.
   *
   * A registry that does not answer changes nothing here. That is not a
   * judgement that all is well: an unreachable registry is reported at the
   * portfolio level, and repeating it on every sizing attempt would warn on
   * every approval until the batched RPC is deployed, which is how a warning
   * becomes wallpaper and stops being read.
   */
  const bookPositions = book.positions.filter(p => p.portfolioId === portfolioId)
  const registry = await fetchUnappliedEvents(
    bookPositions.map(p => ({ id: p.assetId, symbol: p.symbol })),
  )

  let registryWarning: string | null = null
  if (registry.ok && registry.symbols.size > 0) {
    const sizedSymbol = symbol ?? bookPositions.find(p => p.assetId === assetId)?.symbol ?? null
    if (sizedSymbol && registry.symbols.has(sizedSymbol)) {
      return {
        ok: false,
        reason:
          `${sizedSymbol} has a verified corporate action that has not been applied to ` +
          'its share count, so the current position is wrong by the event ratio and a ' +
          'target weight cannot be converted into a share delta. Apply the corporate ' +
          'action to this holding first.',
      }
    }
    const others = [...registry.symbols].filter(s => s !== sizedSymbol).sort()
    if (others.length > 0) {
      registryWarning =
        `${others.join(', ')} ${others.length === 1 ? 'has' : 'have'} a verified corporate ` +
        'action that has not been applied, so this book total is wrong and the target ' +
        'weight is a share of a book that does not add up. The share delta below is ' +
        'correct for the weight requested.'
    }
  }

  const position = book.byKey.get(`${portfolioId}:${assetId}`)

  if (position) {
    const price = position.price
    if (price == null || !(price > 0)) {
      return {
        ok: false,
        reason: 'The holdings snapshot carries no price for this asset, so a weight cannot be converted into shares.',
      }
    }
    return {
      currentShares: position.shares ?? 0,
      currentWeight: weightOf(position.shares, price, totals.totalValue),
      price,
      portfolioTotalValue: totals.totalValue,
      asOf: totals.asOf,
      isNewPosition: false,
      priceBasis: 'book_mark',
      /*
       * NOT `totals.asOf`. The snapshot date is the day the holdings row is
       * filed under, not the day its price was true, and
       * `apply_trade_to_holdings` copies the previous snapshot's price
       * forward onto today -- so the first trade in a book re-dates every
       * mark in it without anyone re-marking anything.
       *
       * Passing the snapshot date here is what made the safeguard disarm
       * itself: an untouched book warned, and a book that had been traded
       * once reported a current price and said nothing. `assessSizingPrice`
       * now treats a `book_mark` as undated by construction and always
       * gates it, so this field is the honest null rather than a date that
       * means something else.
       */
      priceAsOf: null,
      registryWarning,
    }
  }

  /*
   * Not held. There is no carrying price to borrow, so take the close on the
   * book's own snapshot date — the same valuation moment, which is the
   * property that matters. Deliberately NOT the newest close: that would
   * reintroduce the mixed-basis error for exactly the trades where the PM
   * has least intuition about the number.
   */
  if (!symbol || !totals.asOf) {
    return {
      ok: false,
      reason: 'This asset is not held and has no price on the portfolio’s snapshot date, so a new position cannot be sized.',
    }
  }

  const { data: closeRow } = await supabase
    .from('price_history_cache')
    .select('close, date')
    .eq('symbol', symbol)
    .lte('date', totals.asOf)
    .order('date', { ascending: false })
    .limit(1)
    .maybeSingle()

  const close = (closeRow as { close?: number; date?: string } | null)?.close
  if (close == null || !(close > 0)) {
    return {
      ok: false,
      reason: `No price for ${symbol} on or before ${totals.asOf}, so a new position cannot be sized against this book.`,
    }
  }

  return {
    currentShares: 0,
    currentWeight: 0,
    price: Number(close),
    portfolioTotalValue: totals.totalValue,
    asOf: totals.asOf,
    isNewPosition: true,
    priceBasis: 'stored_close',
    priceAsOf: (closeRow as { date?: string } | null)?.date ?? null,
    registryWarning,
  }
}

/** Narrow a basis-or-refusal. */
export const isRefusal = (v: AcceptSizingBasis | AcceptSizingRefusal): v is AcceptSizingRefusal =>
  (v as AcceptSizingRefusal).ok === false

/**
 * The same basis, from a book the caller already has.
 *
 * The Decision Inbox holds a `CurrentBook` for the row it is rendering, so
 * the PM's preview can be computed with no extra query and — the point —
 * from the IDENTICAL inputs the commit will use. A preview sized from a
 * different basis than the commit would be a more subtle version of the bug
 * this whole change exists to fix.
 *
 * Returns a refusal for an unheld asset: the book cannot price what it does
 * not hold, and the close lookup that covers that case needs a round trip
 * the server side does. The preview says so rather than guessing.
 */
export function basisFromBook(
  book: {
    byKey: Map<string, {
      shares: number | null
      price: number | null
      mark?: number | null
      markOrigin?: string | null
      markAsOf?: string | null
      weightPct: number | null
    }>
    byPortfolio: Map<string, { totalValue: number; asOf: string | null }>
  } | undefined,
  portfolioId: string | null | undefined,
  assetId: string | null | undefined,
  /**
   * The registry's answer, when the caller has it.
   *
   * ── Why the PREVIEW has to be told, not just the commit ────────────────
   *
   * This function's whole reason for existing is that the preview and the
   * commit must be computed from identical inputs. If the commit path
   * refuses an affected asset and the preview does not know about the
   * registry, the PM is shown a confident share count and then handed a
   * refusal when they act on it. That is a more subtle version of exactly
   * the defect this file was written to fix.
   *
   * `symbol` is needed alongside the set because the registry answers by
   * symbol while this function is addressed by asset id.
   *
   * Omitted means the caller has no registry answer, which is NOT the same
   * as a clean one. It produces no warning here because an unreachable
   * registry is reported at the portfolio level; see `registryWarning`.
   */
  registry?: { affectedSymbols: ReadonlySet<string>; symbol: string | null },
): AcceptSizingBasis | AcceptSizingRefusal {
  if (!book || !portfolioId || !assetId) {
    return { ok: false, reason: 'Reading the current book…' }
  }
  const sizedSymbol = registry?.symbol ?? null
  if (sizedSymbol && registry?.affectedSymbols.has(sizedSymbol)) {
    return {
      ok: false,
      reason:
        `${sizedSymbol} has a verified corporate action that has not been applied to its ` +
        'share count, so the current position is wrong by the event ratio and a target ' +
        'weight cannot be converted into a share delta.',
    }
  }
  const totals = book.byPortfolio.get(portfolioId)
  if (!totals || !(totals.totalValue > 0)) {
    return { ok: false, reason: 'This portfolio has no valued holdings snapshot.' }
  }
  const position = book.byKey.get(`${portfolioId}:${assetId}`)
  if (!position) {
    return { ok: false, reason: 'Not currently held — the share count is computed on approval.' }
  }
  /*
   * `mark`, NOT `price`.
   *
   * `price` is the carrying mark on the holdings row. `totals.totalValue` is
   * the MARKET total. Dividing one by the other mixed two bases inside a
   * single division, and the result was sizing a real approval off a wrong
   * weight: on production's Concentrated Quality this reported MSFT at 19.33%
   * when the book held 23.87%, and converted a target weight into shares at
   * 385.20 rather than 475.46 -- roughly 23% too many shares.
   *
   * `mark` is the price `marketValue` and `weightPct` were built from, so the
   * numerator and the denominator are now on one basis by construction.
   *
   * No fallback to `price` on purpose. A fallback would restore exactly the
   * bug above whenever a mark was missing, and silently. Refusing is correct:
   * an unpriceable position cannot be sized, and the caller already renders
   * the refusal reason.
   */
  const mark = position.mark
  if (mark == null || !(mark > 0)) {
    return { ok: false, reason: 'No current price for this asset, so it cannot be sized.' }
  }
  return {
    currentShares: position.shares ?? 0,
    currentWeight: weightOf(position.shares, mark, totals.totalValue),
    price: mark,
    portfolioTotalValue: totals.totalValue,
    asOf: totals.asOf,
    isNewPosition: false,
    // Stated from the mark's real provenance rather than hardcoded. It was
    // hardcoded to 'book_mark', which became a false provenance claim the
    // moment the book started pricing at the market close -- and provenance
    // is enforced in this product, so a wrong label is a defect of its own.
    priceBasis: position.markOrigin === 'stored_close' ? 'stored_close' : 'book_mark',
    // Null for a book mark, which is undated by construction: the snapshot
    // date is when the book asserted the mark, not when it was true.
    priceAsOf: position.markAsOf ?? null,
    /*
     * Another holding in this book is affected. Same split as the server
     * path: this asset's own figures are sound, so the delta is right for
     * the weight requested, but the denominator it is a share of is not.
     */
    registryWarning: (() => {
      const others = [...(registry?.affectedSymbols ?? [])]
        .filter(s => s !== sizedSymbol)
        .sort()
      if (others.length === 0) return null
      return (
        `${others.join(', ')} ${others.length === 1 ? 'has' : 'have'} a verified corporate ` +
        'action that has not been applied, so this book total is wrong and the target ' +
        'weight is a share of a book that does not add up. The share delta shown is ' +
        'correct for the weight requested.'
      )
    })(),
  }
}

/**
 * Convert the approved sizing string into executable quantities.
 *
 * Pure given a basis, so the arithmetic is testable without a database.
 */
export function computeAcceptSizing(
  basis: AcceptSizingBasis,
  sizingInput: string,
  action: TradeAction,
  assetId: string,
): AcceptSizingResult {
  const trimmed = (sizingInput ?? '').trim()
  if (!trimmed) {
    return { ok: false, reason: 'No sizing was supplied, so there is nothing to execute.' }
  }

  const parsed = parseSizingInput(trimmed, { has_benchmark: false })
  if (!parsed.is_valid) {
    return {
      ok: false,
      reason: `“${trimmed}” is not a sizing instruction this path can execute${parsed.error ? `: ${parsed.error}` : ''}. Size it in Trade Lab instead.`,
    }
  }

  const ctx: NormalizationContext = {
    action,
    sizing_input: trimmed,
    current_position: {
      shares: basis.currentShares,
      weight: basis.currentWeight,
      cost_basis: null,
      active_weight: null,
    },
    portfolio_total_value: basis.portfolioTotalValue,
    price: {
      asset_id: assetId,
      price: basis.price,
      // The book's snapshot date, not now. A card that shows a book number
      // must be able to say when the book was true.
      timestamp: basis.asOf ?? new Date().toISOString(),
      source: 'close',
      as_of: basis.priceAsOf,
      basis: basis.priceBasis,
    },
    rounding_config: PILOT_ROUNDING,
    // Active-weight frameworks (@t / @d) need a benchmark this path does not
    // load. `normalizeSizing` rejects them rather than inventing one.
    active_weight_config: null,
    has_benchmark: false,
    trigger: 'user_edit',
    /*
     * Fail closed on a price that cannot be verified, and GATE one that can
     * be but is old.
     *
     * `allow_stale_basis` is set here and nowhere else. This path sizes
     * against the book's own carrying price on purpose -- `target = current +
     * delta` only closes when both sides are measured in the same money -- so
     * a mark that is weeks old is the deliberate basis rather than a stale
     * feed, and refusing it would block every approval on a book that has not
     * been re-marked. What it must not do is pass silently: the verdict comes
     * back on the result as `priceWarning`, and `price_basis` / `price_as_of`
     * / `price_gated` are recorded on the trade so a decision sized off a
     * four-week-old mark is findable afterwards.
     *
     * Undated and unsourced prices are still refused. That is not a
     * hypothetical here: a 2026-10-05 approval on this path was sized at
     * 228.50 because the book had been marked at 228.50 since September while
     * AAPL closed at 332.89 -- 743 shares bought where the same instruction
     * at the real close is ~510, and $169,776 of cash moved instead of
     * $247,337. The mark was dated, so this gate records rather than refuses
     * it; re-marking the books is the fix for the number itself.
     */
    price_enforcement: 'enforce',
    allow_stale_basis: true,
    /*
     * C-1. `allow_severely_stale_basis` is deliberately absent, and the
     * absence is the correction.
     *
     * The paragraph above argues correctly that a dated mark weeks old is
     * the deliberate basis and refusing it would block every approval on a
     * book that has not been re-marked. That argument holds for weeks. It
     * does not hold for the measured case it describes: a September mark
     * sizing an October approval at 228.50 while the instrument closed at
     * 332.89 is not "the money the weight was expressed in", it is a number
     * that stopped tracking the instrument months earlier. Recording it was
     * an improvement on silence; it is not a safeguard, because the trade
     * still books.
     *
     * So the line moves from "record everything" to "record the stale,
     * refuse the severely stale", with the threshold in one named constant
     * (SEVERE_STALE_AFTER_MS) rather than spread across call sites. A
     * refusal here names the age, the as-of and the recovery action.
     */
  }

  const result = normalizeSizing(ctx)
  if (!result.is_valid || !result.computed) {
    return {
      ok: false,
      reason: result.error
        ? `This sizing could not be converted into shares: ${result.error}`
        : 'This sizing could not be converted into shares.',
    }
  }

  const computed = result.computed
  const moves = (computed.delta_shares ?? 0) !== 0 || (computed.target_shares ?? null) !== null
  if (!moves) {
    return { ok: false, reason: 'This sizing resolves to no share change, so there is nothing to execute.' }
  }

  const verdict = result.price_verdict
  const priceWarning = verdict?.gated
    ? `Sized against this portfolio's carrying price for ${symbolLabel(basis)}: ${verdict.reason}. ` +
      'Re-mark the book for a current valuation.'
    : null

  return { ok: true, computed, spec: toSizingSpec(trimmed, parsed), basis, priceWarning }
}

/** The book-basis phrase for a warning, without needing the symbol passed in. */
const symbolLabel = (basis: AcceptSizingBasis): string =>
  basis.isNewPosition ? 'this new position' : 'this position'
