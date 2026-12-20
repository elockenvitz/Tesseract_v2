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
import { fetchBookMarks, marksAssetsOf } from '../portfolio/book-marks'
import {
  assessCorporateActionGate,
  sizingKindOf,
  type CorporateActionGateDecision,
  type TradeIntent,
} from '../portfolio/corporate-action-gate'
import { isCashLine } from '../signals/instruments'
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
/**
 * How a purchase in this book is funded.
 *
 * It changes the ARITHMETIC, not just the disclosure, which is why it belongs
 * on the sizing basis rather than only in the UI:
 *
 *   cash_funded     cash is reallocated, so NAV does not change and a target
 *                   weight w solves as  s = w*N / p.
 *   unfunded_model  the purchase ADDS to NAV, so w must be solved against the
 *                   POST-transaction denominator:
 *                       s1 = w*(N - s0*p) / (p*(1 - w))
 *   unknown         no cash line and no declaration. Not sizable: whether the
 *                   denominator grows cannot be established, so neither can
 *                   the share count.
 */
export type FundingModel = 'cash_funded' | 'unfunded_model' | 'unknown'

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
   * Omitted means `cash_funded`, which is the historical behaviour and what
   * 33 of the 40 production portfolios actually are. It is NOT a safe default
   * in general -- `resolveAcceptSizingBasis`, the commit path, always states
   * it explicitly and refuses `unknown`. The default exists so that callers
   * which cannot yet establish it (Trade Lab's own simulation sizing) keep
   * their current behaviour rather than silently changing.
   */
  fundingModel?: FundingModel
  /**
   * The corporate-action registry's answer, carried as FACTS rather than as
   * a decision or a sentence.
   *
   * ── Why facts and not a verdict ────────────────────────────────────────
   *
   * The decision cannot be made here. What an unapplied corporate action
   * forbids depends on how the size was expressed: a target WEIGHT divides
   * by the book total and is therefore exposed to another holding's
   * valuation, while a share count is not. The framework is only known once
   * the sizing input has been parsed, which happens in
   * `computeAcceptSizing`.
   *
   * So this type carries what was observed and
   * `assessCorporateActionGate` decides, in ONE place, for every surface.
   * An earlier version of this file baked a finished sentence in here and a
   * second copy of the rule lived in `basisFromBook`, which is how a preview
   * comes to disagree with the commit.
   *
   * `registryOk` false means the registry did not answer. That is NOT the
   * same as an empty `affectedSymbols` on a successful read, and the two
   * must never be collapsed: the first is "nothing is known", the second is
   * "nothing is outstanding". Conflating them is what left ROKU mispriced
   * for 35 days behind a safeguard that was working correctly.
   */
  registryOk: boolean
  /** Symbols the registry named. Empty when it did not answer. */
  affectedSymbols: readonly string[]
}

export type AcceptSizingRefusal = {
  ok: false
  /** Shown to the PM and written to `execution_note`. Must say what is missing. */
  reason: string
  /**
   * Present when the corporate-action gate was the thing that refused.
   *
   * Carried so a surface can tell a gate refusal apart from the other
   * refusals on this path (no price, not held, unparseable sizing) and offer
   * the review step when `requiresReview` is set. Absent for every other
   * refusal, which is how a caller knows a review would not help.
   */
  gate?: CorporateActionGateDecision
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
      /**
       * The corporate-action gate's verdict for this sizing.
       *
       * Present on the SUCCESS branch too, because "allowed" is not the same
       * as "nothing to say": a share-count commit against a book with an
       * affected holding proceeds, and the portfolio metrics beside it are
       * provisional. A surface that renders the number must be able to
       * render that qualification without asking a second source.
       */
      gate: CorporateActionGateDecision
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

/** Which way a position moves. */
type SizingDirection = 'increase' | 'decrease'

/**
 * The direction a recommendation's ACTION intends.
 *
 * Returns null for an action that does not assert one, so the invariant that
 * uses this stays silent rather than guessing. There is no such member of
 * `TradeAction` today; null is here so that adding one (a `hold`, a `switch`)
 * does not silently acquire a direction it never claimed.
 */
function intendedDirectionOf(action: TradeAction): SizingDirection | null {
  switch (action) {
    case 'buy':
    case 'add':
      return 'increase'
    case 'sell':
    case 'trim':
      return 'decrease'
    default:
      return null
  }
}

/**
 * The direction the sizing arithmetic actually RESOLVED to.
 *
 * `delta_shares` is the authority when present — it is the signed number that
 * gets written to the trade and executed against the book. `direction` is the
 * normalizer's own verdict and backs it up for a sizing that resolved a
 * direction without a share delta. Returns null when neither is determinable,
 * so an unknown never manufactures a conflict.
 */
function resolvedDirectionOf(computed: ComputedValues): SizingDirection | null {
  const delta = computed.delta_shares
  if (delta != null && delta !== 0) return delta > 0 ? 'increase' : 'decrease'

  if (computed.direction === 'buy') return 'increase'
  if (computed.direction === 'sell') return 'decrease'
  return null
}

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
    /*
     * `id` and `current_symbol` are selected because the canonical marks read
     * needs both: `fetchLatestClosesForAssets` looks a close up under the
     * TRADED ticker (`current_symbol`), and the corporate-action registry
     * scopes itself by asset id. Without `current_symbol` a renamed position
     * asks `price_history_cache` a question it cannot answer and comes back
     * unpriceable -- which, now that this path fails closed, would refuse the
     * sizing outright rather than quietly mis-size it.
     */
    .select('portfolio_id, asset_id, shares, price, date, assets(id, symbol, current_symbol, asset_type)')
    .eq('portfolio_id', portfolioId)
    // Newest first so a truncating limit drops the OLDEST rows. Unordered,
    // `limit` cut a nondeterministic set and "latest snapshot" became
    // whichever rows happened to survive.
    .order('date', { ascending: false, nullsFirst: false })
    .limit(5000)

  if (error) {
    return { ok: false, reason: `Could not read the portfolio's holdings to size this trade: ${error.message}` }
  }

  /*
   * ── Value this book the way the rest of the product values it ───────────
   *
   * This call used to be `currentBook(rows)` with no marks. `currentBook`
   * defaults `marks` to `{}`, and with no stored close to outrank it
   * `markFor` falls back to the row's own CARRYING price -- so both the
   * numerator and the denominator were cost, and the commit sized against a
   * book nobody else in the product sees.
   *
   * Measured on Brightwater Global Equity, NVDA at 137,223 shares:
   *
   *     carrying basis   186.50   10.3863% of 246,401,838   "Reduce to 8%"
   *     market basis     136.645   7.7045% of 243,376,052   "Add to 8%"
   *
   * An ADD recommendation sized as a SELL of 31,528 shares. The preview had
   * already been fixed -- `basisFromBook` below reads `position.mark` and
   * refuses without one -- but the fix never reached the commit, which is
   * the only path that writes shares, a notional and an execution price.
   *
   * `fetchBookMarks` is the same canonical read the Portfolio lens uses, and
   * it returns the corporate-action registry too, so the separate
   * `fetchUnappliedEvents` call this function used to make is now one read
   * instead of two that could disagree.
   */
  const rows = (data ?? []) as unknown as HoldingRow[]
  const marks = await fetchBookMarks(marksAssetsOf(data ?? []))

  // The snapshot-date rule lives inside `currentBook`, not here. Trusting the
  // caller to pre-filter is what drifted 22 of 27 aggregating query sites.
  const book = currentBook(rows, marks)

  /*
   * ── How this book funds a purchase ──────────────────────────────────────
   *
   * Determined from the holdings already read, plus the portfolio's own
   * declaration, and NOT guessed. It changes the share count, not just the
   * wording: see `applyFundingModel`.
   *
   * A cash line present means cash funds the trade. Absent, the portfolio
   * must SAY it is a model -- 33 of 40 production portfolios have cash and 7
   * do not, and nothing in the holdings distinguishes "this is a model" from
   * "the cash row has not been imported yet". The boundary refuses the
   * second case, so the preview must refuse it too, or it would promise a
   * trade the commit declines.
   */
  const hasCashLine = rows.some(
    (r) =>
      isCashLine(
        // `current_symbol` is selected above but is not on `HoldingRow`'s
        // narrower `assets` type, so it is read through a local widening
        // rather than by broadening the shared row type.
        (r.assets as { current_symbol?: string | null } | null)?.current_symbol
          ?? r.assets?.symbol
          ?? null,
      ) && (r.shares ?? 0) !== 0,
  )
  let fundingModel: FundingModel = hasCashLine ? 'cash_funded' : 'unknown'
  if (!hasCashLine) {
    const { data: pf } = await supabase
      .from('portfolios')
      .select('funding_model')
      .eq('id', portfolioId)
      .maybeSingle()
    const declared = (pf as { funding_model?: string | null } | null)?.funding_model ?? null
    if (declared === 'unfunded_model' || declared === 'cash_funded') fundingModel = declared
  }
  const totals = book.byPortfolio.get(portfolioId)

  if (!totals || !(totals.totalValue > 0)) {
    return {
      ok: false,
      reason: 'This portfolio has no valued holdings snapshot, so a target weight cannot be converted into shares.',
    }
  }

  /*
   * ── Read the corporate-action registry, and only READ it ───────────────
   *
   * This is the authoritative read for the commit. It happens here, server
   * side, from the book this function just loaded, so the commit never rests
   * on a registry answer a client handed it: a preview can be minutes old,
   * or crafted.
   *
   * No decision is taken here. What an unapplied corporate action forbids
   * depends on how the size was expressed, and the sizing input has not been
   * parsed yet. `assessCorporateActionGate` decides once, in
   * `computeAcceptSizing`, for every surface and both intents. An earlier
   * version of this function made the decision inline and a second copy of
   * the rule lived in `basisFromBook`, which is how a preview comes to
   * disagree with the commit it was built to predict.
   *
   * The registry answer now comes from `fetchBookMarks` above, which asked
   * for it over the same rows while fetching the closes. One read, so the
   * marks and the registry cannot describe two different books.
   */
  const affectedSymbols = marks.registryOk ? [...(marks.unappliedEvents ?? [])].sort() : []
  const registryOk = marks.registryOk

  const position = book.byKey.get(`${portfolioId}:${assetId}`)

  if (position) {
    /*
     * `mark`, NOT `price` -- the same rule `basisFromBook` states below, now
     * applied on the path that actually writes.
     *
     * `price` is the carrying value on the holdings row. `totals.totalValue`
     * is the book total on whatever basis `currentBook` was given. Reading
     * `price` here put a COST numerator over that denominator, and because
     * this function also passed no marks, the denominator was cost too: an
     * internally consistent book that no other surface agrees with.
     *
     * No fallback to `price`. A fallback is how the defect returns, silently,
     * for exactly the position whose price is hardest to sanity-check. An
     * unpriceable position cannot be sized, and the refusal is rendered to
     * the PM with its reason.
     */
    const mark = position.mark
    if (mark == null || !(mark > 0)) {
      return {
        ok: false,
        reason:
          'No current market price could be established for this asset, so a target weight cannot be converted into shares. '
          + 'Historical cost is deliberately not substituted.',
      }
    }
    return {
      currentShares: position.shares ?? 0,
      currentWeight: weightOf(position.shares, mark, totals.totalValue),
      price: mark,
      portfolioTotalValue: totals.totalValue,
      fundingModel,
      asOf: totals.asOf,
      isNewPosition: false,
      /*
       * Stated from the mark's real provenance rather than hardcoded, exactly
       * as `basisFromBook` does. Hardcoding 'book_mark' became a false
       * provenance claim the moment this path started pricing at the market
       * close, and provenance is enforced at the write boundary.
       */
      priceBasis: position.markOrigin === 'stored_close' ? 'stored_close' : 'book_mark',
      /*
       * A resolved close carries the date it was true, which is what the
       * freshness policy in `assessSizingPrice` needs to age it. A book mark
       * stays undated by construction: the snapshot date is the day the row
       * is filed under, not the day its price was true, and
       * `apply_trade_to_holdings` copies the previous snapshot's price
       * forward -- so passing the snapshot date is what made the safeguard
       * disarm itself once a book had been traded.
       */
      priceAsOf: position.markAsOf ?? null,
      registryOk,
      affectedSymbols,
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
    fundingModel,
    asOf: totals.asOf,
    isNewPosition: true,
    priceBasis: 'stored_close',
    priceAsOf: (closeRow as { date?: string } | null)?.date ?? null,
    registryOk,
    affectedSymbols,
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
   * Carried through as FACTS, not as a verdict. The decision needs the
   * parsed sizing framework and is taken once, in `computeAcceptSizing`, by
   * `assessCorporateActionGate`. This function used to make the call itself,
   * which meant the rule existed twice.
   *
   * Omitted means the caller has no registry answer, which is NOT the same
   * as a clean one: `registryOk` false is what carries that distinction, and
   * the gate treats the two differently.
   */
  registry?: { ok: boolean; affectedSymbols: ReadonlySet<string> },
  /**
   * How this portfolio funds a purchase.
   *
   * A PARAMETER rather than something read here, for the same reason
   * `affectedSymbols` is a prop on the strip that calls this: the caller
   * already holds portfolio-level data, and this function is synchronous by
   * design so the preview renders without a query client.
   *
   * Omitted keeps the historical `w*N/p` behaviour. The commit path never
   * omits it -- `resolveAcceptSizingBasis` states it -- so the risk of the
   * default is confined to a PREVIEW showing a cash-funded number on an
   * unfunded book, which the boundary then refuses rather than executes.
   */
  fundingModel?: FundingModel,
): AcceptSizingBasis | AcceptSizingRefusal {
  if (!book || !portfolioId || !assetId) {
    return { ok: false, reason: 'Reading the current book…' }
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
    fundingModel,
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
     * The registry's answer, passed straight through. No decision is taken
     * here: `computeAcceptSizing` asks the one gate once the sizing
     * framework is known, so this preview and the commit reach the same
     * verdict by construction rather than by two copies agreeing.
     *
     * `ok` defaults to FALSE when the caller passed nothing. A default of
     * true would have an absent answer report a verified book, which is the
     * original defect in one line.
     */
    registryOk: registry?.ok ?? false,
    affectedSymbols: [...(registry?.affectedSymbols ?? [])].sort(),
  }
}

/**
 * Convert the approved sizing string into executable quantities.
 *
 * Pure given a basis, so the arithmetic is testable without a database.
 */
/**
 * Re-solve a weight against the denominator the book actually has.
 *
 * ── The defect this closes ────────────────────────────────────────────────
 *
 * `normalizeSizing` converts a target weight with `s = w*N/p`, dividing by the
 * PRE-trade book total. That is right when cash funds the purchase: cash
 * leaves, the position arrives, NAV is unchanged.
 *
 * Seven production portfolios hold no cash line. There, a purchase is not
 * funded from inside the book -- it ADDS to it. The denominator the resulting
 * weight is measured against is therefore bigger than the one the sizing
 * divided by, and the trade lands BELOW its target. Measured on the real
 * Brightwater Global Equity book (NAV 243,376,052.07, NVDA 137,223 shares at
 * 136.64500427246094, target 8%):
 *
 *     w*N/p            ->  5,263 delta shares  ->  7.9764% of the book after
 *     the fixed point  ->  5,721 delta shares  ->  8.0000% of the book after
 *
 * 458 shares, in the same direction, every time, on every unfunded book.
 *
 * ── Why it is re-solved HERE rather than in `normalizeSizing` ─────────────
 *
 * `normalizeSizing` is shared with Trade Lab, and changing the formula there
 * would silently move every simulation's numbers too. This correction is
 * scoped to the accept path, which is the path that commits.
 *
 * ── Why a second implementation of the formula is acceptable ──────────────
 *
 * It is the same algebra as `execute_decision_trade`, which is ordinarily a
 * smell. It is tolerable precisely because the boundary does not trust this
 * one: the approval sends its share count as a claim, the boundary re-derives
 * it from its own locked read, and a disagreement REFUSES the trade. So a
 * divergence between these two implementations cannot execute -- it can only
 * block. Before this correction existed, that check refused every approval on
 * an unfunded book, which is how the defect was found.
 */
function applyFundingModel(
  computed: ComputedValues,
  basis: AcceptSizingBasis,
  /**
   * The weight the PM actually asked for, as a percent.
   *
   * It must come from the PARSED INPUT, not from `computed.target_weight`.
   * `normalizeSizing` overwrites `target_weight` with the weight the ROUNDED
   * share count achieves, so re-solving from it applies the lot-rounding
   * error twice and lands a share short: 142,943 where the boundary derives
   * 142,944, which the boundary then refuses. The two engines agree exactly
   * on 142,944 when both are given 8.
   */
  requestedWeightPct: number | null,
): ComputedValues | AcceptSizingRefusal {
  const funding = basis.fundingModel ?? 'cash_funded'

  if (funding === 'unknown') {
    /*
     * Fail closed, matching the boundary. Not "assume cash" and not "assume
     * unfunded": the two give materially different share counts, and nothing
     * in the book distinguishes a portfolio that holds no cash from one whose
     * cash row has not been imported yet.
     */
    return {
      ok: false,
      reason:
        'This portfolio holds no cash line and its funding treatment has not been '
        + 'declared, so a target weight cannot be converted into shares: whether '
        + 'the purchase would be funded from inside the book or add to it changes '
        + 'the answer. Record a cash position, or have an administrator declare '
        + 'the portfolio a model.',
    }
  }

  if (funding === 'cash_funded') return computed

  const w = requestedWeightPct === null ? null : requestedWeightPct / 100
  const p = basis.price
  const nav = basis.portfolioTotalValue
  const s0 = basis.currentShares

  // Only a weight-expressed size needs re-solving. A share count is already a
  // share count, and its resulting weight is reported, not targeted.
  if (w === null || !Number.isFinite(w) || !p || !Number.isFinite(nav)) return computed

  if (w >= 1) {
    return {
      ok: false,
      reason:
        'A target of 100% or more cannot be solved on a portfolio with no cash line, '
        + 'because the purchase itself grows the book it is measured against. Size '
        + 'this trade in shares instead.',
    }
  }

  const targetShares = (w * (nav - s0 * p)) / (p * (1 - w))
  if (!Number.isFinite(targetShares)) return computed

  /*
   * Truncate the TARGET and subtract, which is what the boundary does:
   *
   *     trunc(w/100 * (nav - s0*p) / (p * (1 - w/100))) - s0
   *
   * Rounding the DELTA toward zero instead looks equivalent and is not. On a
   * PURCHASE the two agree. On a SALE they differ by one share, every time,
   * because truncating a positive target rounds the resulting POSITION down
   * (selling marginally more) while rounding the delta toward zero sells
   * marginally less. Measured: a 4% target on the Brightwater book gives
   * -68,729 from the boundary and -68,728 from the delta convention.
   *
   * A one-share disagreement does not mis-size anything -- the boundary
   * refuses it -- but it blocks every sale on an unfunded book, so the client
   * mirrors the server's convention rather than choosing its own.
   */
  const resolvedTarget = Math.trunc(targetShares)
  const deltaShares = resolvedTarget - s0
  const navAfter = nav - s0 * p + resolvedTarget * p

  return {
    ...computed,
    target_shares: resolvedTarget,
    delta_shares: deltaShares,
    shares_change: deltaShares,
    // The weight the trade will actually carry once it has landed, against the
    // denominator it will be measured in. This is the number the PM is shown.
    target_weight: navAfter > 0 ? (resolvedTarget * p * 100) / navAfter : computed.target_weight,
    delta_weight:
      navAfter > 0 ? (resolvedTarget * p * 100) / navAfter - (basis.currentWeight ?? 0) : computed.delta_weight,
  }
}

export function computeAcceptSizing(
  basis: AcceptSizingBasis,
  sizingInput: string,
  action: TradeAction,
  assetId: string,
  /**
   * What the registry's answer is allowed to forbid for this call.
   *
   * `symbol` is needed because the registry answers by symbol while this
   * function is addressed by asset id.
   *
   * `intent` defaults to `commit`, which is the SAFE default: a caller that
   * does not say gets the stricter answer. The approval strip in the
   * Decision Inbox passes `commit` deliberately even though it is a
   * preview, because it previews a commitment: if it claimed `simulate` it
   * would show a weight-based number the commit then refuses, which is the
   * preview/commit divergence this module exists to prevent. Only a genuine
   * what-if, such as a Trade Lab simulation, passes `simulate`.
   */
  gate?: {
    symbol?: string | null
    intent?: TradeIntent
    acknowledgedUnverified?: boolean
  },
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

  /*
   * ── The ONE corporate-action decision ─────────────────────────────────
   *
   * Taken here and nowhere else, because this is the first point at which
   * both halves of the question are known: what the registry said (carried
   * on the basis) and how the size was expressed (just parsed). A target
   * weight divides by the book total and is therefore exposed to another
   * holding's valuation; a share count is not.
   *
   * Everything downstream renders this verdict. No surface re-derives it.
   */
  const decision = assessCorporateActionGate({
    intent: gate?.intent ?? 'commit',
    sizingKind: sizingKindOf(parsed.framework!),
    symbol: gate?.symbol ?? null,
    registryOk: basis.registryOk,
    affectedSymbols: new Set(basis.affectedSymbols),
    acknowledgedUnverified: gate?.acknowledgedUnverified,
  })
  if (!decision.allow) {
    return { ok: false, reason: decision.blockedReason!, gate: decision }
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

  /*
   * Only a weight-EXPRESSED size is re-solved. `weight_target` is the one
   * framework whose number means "this fraction of the book"; a share count,
   * a notional or a delta already names the quantity, and the weight they
   * produce is reported rather than targeted.
   */
  const requestedWeightPct =
    parsed.framework === 'weight_target' && typeof parsed.value === 'number' ? parsed.value : null
  const funded = applyFundingModel(result.computed, basis, requestedWeightPct)
  if ('ok' in funded && funded.ok === false) return funded
  const computed = funded as ComputedValues

  const moves = (computed.delta_shares ?? 0) !== 0 || (computed.target_shares ?? null) !== null
  if (!moves) {
    return { ok: false, reason: 'This sizing resolves to no share change, so there is nothing to execute.' }
  }

  /*
   * ── An investment action may not reverse its own direction ─────────────
   *
   * A recommendation carries an INTENT -- add/buy, or trim/sell -- and the
   * sizing arithmetic produces a DIRECTION. Until now nothing required the
   * two to agree, so a target weight that sat below the current weight
   * silently turned an "add" into a sale. That is not a rounding difference;
   * it is the opposite trade, booked under the analyst's name.
   *
   * Measured on Brightwater Global Equity before the valuation fix above:
   * NVDA "add toward 8%" computed a SELL of 31,528 shares (-$5,879,942),
   * because the current weight came back as 10.39% on a cost basis instead
   * of 7.70% on the market. The valuation fix removes that cause. This
   * invariant removes the CLASS: any future basis, rounding or benchmark
   * defect that flips a sign is refused here instead of being written.
   *
   * Placed in `computeAcceptSizing` deliberately -- the one function both
   * the approval preview and `acceptFromInboxToAcceptedTrade` call. A check
   * in the preview alone would be a label; a check in the commit alone would
   * let the preview promise a trade the commit refuses. Here, the preview
   * renders exactly the refusal the commit would raise, and
   * `acceptFromInboxToAcceptedTrade` already throws `ApproveExecuteError`
   * on a refusal BEFORE `createAcceptedTrade`, so a conflicting direction
   * causes zero writes.
   *
   * It does not decide what the right answer is. A weight target that has
   * already been reached or passed is a legitimate state, and the person who
   * can resolve it is the decision maker: revise the recommendation, or size
   * it explicitly as the reduction it has become.
   */
  const intended = intendedDirectionOf(action)
  const resolved = resolvedDirectionOf(computed)
  if (intended && resolved && intended !== resolved) {
    const intendedWord = intended === 'increase' ? 'increase' : 'reduce'
    const resolvedWord = resolved === 'increase' ? 'an increase' : 'a reduction'
    const shares = Math.abs(computed.delta_shares ?? 0)
    return {
      ok: false,
      reason:
        `This recommendation asks to ${action} (${intendedWord} the position), but the sizing resolves to `
        + `${resolvedWord} of ${shares.toLocaleString()} shares. The position is already at `
        + `${basis.currentWeight.toFixed(2)}% against the requested target. `
        + 'An investment action is not reversed automatically: revise the recommendation, or size it '
        + 'explicitly as the trade it has become.',
    }
  }

  const verdict = result.price_verdict
  const priceWarning = verdict?.gated
    ? `Sized against this portfolio's carrying price for ${symbolLabel(basis)}: ${verdict.reason}. ` +
      'Re-mark the book for a current valuation.'
    : null

  return {
    ok: true,
    computed,
    spec: toSizingSpec(trimmed, parsed),
    basis,
    priceWarning,
    // The verdict travels with the allowed result, because "allowed" still
    // carries a qualification in the share-count and registry-down cases.
    gate: decision,
  }
}

/** The book-basis phrase for a warning, without needing the symbol passed in. */
const symbolLabel = (basis: AcceptSizingBasis): string =>
  basis.isNewPosition ? 'this new position' : 'this position'
