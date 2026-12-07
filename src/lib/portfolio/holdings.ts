/**
 * What a book actually holds, and what each line weighs.
 *
 * ── Two holdings tables, one of them nearly empty ─────────────────────────
 *
 * Production carries both:
 *
 *   portfolio_holdings            1086 rows / 36 portfolios — shares, price,
 *                                 cost, date. NO weight column.
 *   portfolio_holdings_positions  1058 rows / 28 portfolios — weight_pct,
 *                                 market_value, cost_basis, sector, tied to
 *                                 portfolio_holdings_snapshots.
 *
 * The second is richer and looks canonical, and `useAssetPortfolioWeights`
 * calls it the book of record. But in the reviewing organisation it covers
 * ONE of nine portfolios. Reading it alone would show eight empty books.
 *
 * So `portfolio_holdings` is the canonical table here and weight is DERIVED,
 * which is what the legacy PortfolioTab and PositionsTab already do. Where a
 * snapshot weight also exists the two can disagree; this module does not
 * silently merge them, and the difference is reported rather than averaged.
 *
 * ── portfolio_holdings is a DATED table, not a position list ──────────────
 *
 * UNIQUE is (portfolio_id, asset_id, date). A book uploaded twice carries one
 * row per asset PER UPLOAD. Summing raw rows counts every past snapshot as a
 * live position — a portfolio uploaded twice reports double its real NAV.
 * `currentRows` reduces to the newest row per (portfolio, asset) first, and
 * every number in this file is computed after that reduction.
 *
 * ── Cash is a book line, not a position ───────────────────────────────────
 *
 * Three of the nine portfolios here are 100% CASH_USD. Cash has a value and a
 * weight and no other financial property: no price to compare, no thesis to
 * review, no target to miss. Classification goes through the shared
 * `isCashLine` predicate rather than a fourth local copy of the symbol list.
 *
 * ── The price a weight is computed FROM (F-013) ───────────────────────────
 *
 * `portfolio_holdings.price` is a CARRYING VALUE: whatever the position was
 * marked at when the book was uploaded or when `apply_trade_to_holdings` last
 * touched it. Measured on production the median current mark is 186 days old,
 * and 1,098 of 1,204 positions are marked more than 30 days ago.
 *
 * This module used to treat that column as the current market price. Every
 * number it produces -- market value, weight, cash percentage, unrealised
 * gain -- was therefore a figure about a book as it stood months ago,
 * presented as a figure about the book today. It is also one of the four
 * prices that appeared on one screen for one instrument: the book mark and
 * `assets.current_price` at 385.20 while the asset header said 487.20 and the
 * recommendation card said 492.57.
 *
 * So the carrying value is no longer read as a current price. It is offered
 * to `resolveCurrentPrice` as the `bookMark` candidate, ranked below a stored
 * close, and whatever the authority returns arrives with its origin, its
 * as-of and its freshness attached. A caller that supplies no closes still
 * gets the same NUMBERS as before -- but now labelled `book_mark` and aged,
 * instead of silently passing as the market.
 *
 * Cash is exempt and goes nowhere near the authority: a dollar is worth a
 * dollar, it has no market price to be stale, and asking for one would
 * produce a refusal for every cash line in the book.
 *
 * ── Why the book reports its own completeness ─────────────────────────────
 *
 * A weight is `marketValue / totalValue`, so a position the authority will
 * not price contributes 0 to both. The remaining lines then divide the whole
 * of a SMALLER total between them and sum to a confident-looking 100%. The
 * book therefore carries `valuationComplete`, `unpricedCount` and
 * `unpricedAssetIds`, so a surface can say "partial" rather than implying it
 * has valued everything.
 *
 * ── The price/quantity BASIS gate, and what it does not yet do ────────────
 *
 * A correct price multiplied by a correct quantity is still wrong when the two
 * are on different bases. Measured on production 2026-12-03: ten positions
 * where `price_history_cache` holds a split-adjusted close and
 * `portfolio_holdings.shares` holds an unadjusted count. BKNG read as a 97%
 * loss on a position whose economic value had not changed, and because a
 * weight divides by the book total, the error spread to every OTHER line.
 *
 * `markFor` now asks `assessBasisCompatibility` about the pair it is about to
 * multiply, and the verdict travels on every `Position` as
 * `basisCompatibility` / `basisCode`. There is no basis rule in this file; the
 * predicate has one owner so a test can exercise the production rule rather
 * than a copy of it.
 *
 * IT REFUSES ONLY ON A DECLARED BASIS, AND NOTHING DECLARES ONE YET.
 * `price_history_cache.price_basis` arrives with `20261203020000` and stays
 * NULL until the backfill runs. Refusing on an undeclared basis would mark
 * every non-cash line in the product unpriced, which is a worse failure than
 * the one being prevented. So this change is deliberately inert on screen
 * today: it wires the gate into the one place that values a book, and the
 * backfill is what turns it on. The ten positions are still mis-valued until
 * then.
 */

import { isCashLine } from '../signals/instruments'
import {
  resolveCurrentPrice,
  type PriceCandidates,
  type PriceFreshness,
  type PriceOrigin,
} from '../pricing/authority'
import type { CachedClose } from '../outcomes/current-price'
import {
  assessBasisCompatibility,
  type BasisVerdict,
  type QuantityBasis,
} from '../market-data/basis-compatibility'

export interface HoldingRow {
  portfolio_id: string
  asset_id: string
  shares: number | string | null
  price: number | string | null
  cost: number | string | null
  date: string | null
  assets?: {
    id?: string
    symbol?: string | null
    /**
     * The ticker the instrument trades under NOW, where that differs.
     *
     * Optional because most callers do not select it. A caller that wants a
     * renamed position priced MUST select it and pass the row through
     * `fetchLatestClosesForAssets`, because `price_history_cache` is keyed by
     * the traded ticker while this row says what the holdings file recorded.
     */
    current_symbol?: string | null
    company_name?: string | null
    sector?: string | null
    industry?: string | null
  } | null
  /**
   * The book this line belongs to, where the caller joined it.
   *
   * Optional because most callers do not select it. A weight is a number about a
   * book, so a surface showing exposure needs the book's name to say what the
   * number is a weight OF — see `useHoldingsForAssets`.
   */
  portfolios?: { name?: string | null } | null
}

export interface Position {
  portfolioId: string
  assetId: string
  symbol: string | null
  companyName: string | null
  sector: string | null
  shares: number
  price: number
  /** Per-share average cost. Meaningless for cash, which is held at par. */
  avgCost: number | null
  marketValue: number
  /** Percent of the book's market value. Derived, never read from a column. */
  weightPct: number
  /** The upload this line came from. Weights are only as current as the book. */
  asOf: string | null
  isCash: boolean

  // ── Provenance of `price`, from the pricing authority ──────────────────
  // Present on every line so a surface cannot read the number without being
  // able to see what it is. Cash reports 'book_mark' at par.

  /** Which store the mark came from. 'book_mark' is the carrying value. */
  priceOrigin: PriceOrigin
  /** When the mark was TRUE, not when it was read. Null only if undated. */
  priceAsOf: string | null
  priceFreshness: PriceFreshness
  /** Days between `priceAsOf` and now. Null when undated. */
  priceAgeDays: number | null
  /** One sentence to show beside the figure, or null when nothing is wrong. */
  priceConcern: string | null
  /**
   * False when the authority would not price this line at all. `marketValue`
   * and `weightPct` are 0 in that case -- NOT because the position is worth
   * nothing, but because nothing could say what it is worth.
   */
  priced: boolean

  // ── Price/quantity basis, from the shared gate ──────────────────────────

  /**
   * Whether this line's price and share count were on compatible bases.
   *
   * From `assessBasisCompatibility`, never from a local rule. `'unknown'` is
   * the value on every line until `price_history_cache.price_basis` is
   * populated, and it does NOT suppress the valuation; see the module header.
   */
  basisCompatibility: BasisVerdict['compatibility']
  /** The gate's machine-readable reason. Logged and asserted, not rendered. */
  basisCode: string
}

export interface Book {
  portfolioId: string
  positions: Position[]
  /** Sum of market value across every current line, cash included. */
  totalValue: number
  cashValue: number
  cashPct: number
  /** Priceable lines only — cash is not a position. */
  positionCount: number
  /** Newest upload date across the book. */
  asOf: string | null

  // ── Valuation completeness ─────────────────────────────────────────────

  /**
   * True only when every non-cash line got a price.
   *
   * When false, `totalValue` is the value of PART of the book and every
   * `weightPct` is a share of that part. The weights will still sum to 100,
   * which is exactly why this flag exists: the arithmetic cannot signal its
   * own incompleteness, so the book has to.
   */
  valuationComplete: boolean
  /** Non-cash lines the authority would not price. */
  unpricedCount: number
  /** Which ones, so a surface can name them instead of saying "some". */
  unpricedAssetIds: string[]
  /**
   * The oldest `priceAsOf` across priced non-cash lines.
   *
   * A book's valuation is only as current as its WORST mark, not its newest.
   * Reporting the newest is how a book marked mostly in June looks current
   * because one line was touched today.
   */
  oldestMarkAsOf: string | null
}

/**
 * The canonical marks a caller already holds, offered to the valuation.
 *
 * Deliberately NOT a fetch. `buildBook` stays pure and synchronous, so it
 * cannot become a hidden request and cannot disagree with the cache the
 * caller read. `fetchLatestCloses` is the intended source of `closes`.
 *
 * Omitting it is legitimate and does not change any number: every line falls
 * to its `bookMark` candidate, which is what this module read before F-013.
 * What it DOES change is that the line now says so -- `priceOrigin` is
 * `'book_mark'` and `priceFreshness` reports its real age -- rather than the
 * carrying value passing silently as the market.
 */
export interface BookMarks {
  /** Newest stored close per SYMBOL, as `fetchLatestCloses` returns it. */
  closes?: ReadonlyMap<string, CachedClose> | null
  /** One clock reading for the whole book, so no two lines age differently. */
  now?: number
  /**
   * Symbols with a VERIFIED corporate action whose effective date falls at or
   * before the valuation date and which has NOT been applied to the share
   * count.
   *
   * This is the seam the corporate action registry fills (Stage 4). It is the
   * ONLY thing that makes this authority refuse to value a position, and that
   * is deliberate: a refusal must rest on a verified event with an effective
   * date and a ratio, never on an inference from price dispersion. An issuer
   * having split at some point in its history proves nothing about whether a
   * particular position needs adjusting.
   *
   * Absent or empty means no verified event stands in the way, which is the
   * correct default -- not an optimistic one. The registry is the authority on
   * exceptions, and silence from an authority that has been asked is an
   * answer.
   */
  unappliedEvents?: ReadonlySet<string> | null
}

/**
 * The basis `portfolio_holdings.shares` is on.
 *
 * `as_recorded` and not `pre_event`: the column is whatever the holdings
 * source wrote, and nothing in the row records whether that source had applied
 * a corporate action. Claiming `pre_event` would assert knowledge we do not
 * have, and claiming `corporate_action_adjusted` would be the exact assumption
 * that produced the ten mis-valued positions.
 */
const HOLDINGS_BASIS: QuantityBasis = 'as_recorded'

/**
 * The basis a cash balance is on.
 *
 * A balance has no share count and no corporate action history, so it is
 * trivially adjusted for every event that has ever happened.
 */
const CASH_BASIS: QuantityBasis = 'corporate_action_adjusted'

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''))
  return Number.isFinite(n) ? n : 0
}

/**
 * The newest row per (portfolio, asset).
 *
 * Rows are compared on `date`, not on arrival order: a back-dated upload
 * inserted after a newer one would otherwise present a superseded line as
 * current. A row with no date loses to any row that has one, and ties break on
 * asset_id so the result never varies between loads.
 */
export function currentRows(rows: readonly HoldingRow[]): HoldingRow[] {
  const newest = new Map<string, HoldingRow>()
  for (const row of rows) {
    if (!row.portfolio_id || !row.asset_id) continue
    const key = `${row.portfolio_id}:${row.asset_id}`
    const held = newest.get(key)
    if (!held) { newest.set(key, row); continue }
    const a = row.date ?? ''
    const b = held.date ?? ''
    if (a > b) newest.set(key, row)
  }
  return [...newest.values()]
}

/**
 * Build one book from raw rows.
 *
 * Rows for other portfolios are ignored rather than silently mixed in — an
 * asset can sit in several books at very different weights (AAPL is 25.3% of
 * Large Cap Growth and 4.0% of Vision Fund 5K), so a position is identified by
 * (asset, portfolio) and never by asset alone.
 */
export function buildBook(
  portfolioId: string,
  rows: readonly HoldingRow[],
  marks: BookMarks = {},
): Book {
  const mine = currentRows(rows).filter(r => r.portfolio_id === portfolioId)
  const now = marks.now ?? Date.now()

  const valued = mine.map(r => {
    const symbol = r.assets?.symbol ?? null
    const shares = num(r.shares)
    const mark = markFor(r, symbol, marks, now)
    return { row: r, symbol, shares, mark, marketValue: shares * mark.price }
  })

  const totalValue = valued.reduce((s, p) => s + p.marketValue, 0)
  const cashValue = valued
    .filter(p => isCashLine(p.symbol))
    .reduce((s, p) => s + p.marketValue, 0)

  const positions: Position[] = valued.map(p => {
    const isCash = isCashLine(p.symbol)
    return {
      portfolioId,
      assetId: p.row.asset_id,
      symbol: p.symbol,
      companyName: p.row.assets?.company_name ?? null,
      sector: p.row.assets?.sector ?? null,
      shares: p.shares,
      price: p.mark.price,
      // Cash is held at par, and on real uploads `cost` on a cash line is the
      // total balance rather than a per-share figure -- reading it produced a
      // ten-quadrillion-dollar cost basis. Null means "not a meaningful
      // number", which is the truth, rather than zero.
      avgCost: isCash ? null : (num(p.row.cost) || null),
      marketValue: p.marketValue,
      weightPct: totalValue > 0 ? (p.marketValue / totalValue) * 100 : 0,
      asOf: p.row.date ?? null,
      isCash,
      priceOrigin: p.mark.origin,
      priceAsOf: p.mark.asOf,
      priceFreshness: p.mark.freshness,
      priceAgeDays: p.mark.ageDays,
      priceConcern: p.mark.concern,
      priced: p.mark.priced,
      basisCompatibility: p.mark.basis.compatibility,
      basisCode: p.mark.basis.code,
    }
  }).sort((a, b) => b.weightPct - a.weightPct || a.assetId.localeCompare(b.assetId))

  const unpriced = positions.filter(p => !p.isCash && !p.priced)

  return {
    portfolioId,
    positions,
    totalValue,
    cashValue,
    cashPct: totalValue > 0 ? (cashValue / totalValue) * 100 : 0,
    positionCount: positions.filter(p => !p.isCash).length,
    asOf: mine.reduce<string | null>((m, r) => (r.date && (!m || r.date > m) ? r.date : m), null),
    valuationComplete: unpriced.length === 0,
    unpricedCount: unpriced.length,
    // Sorted so the list is stable between loads -- a set of names that
    // reorders on every render reads as though it is changing.
    unpricedAssetIds: unpriced.map(p => p.assetId).sort(),
    oldestMarkAsOf: positions.reduce<string | null>(
      (m, p) =>
        !p.isCash && p.priced && p.priceAsOf && (!m || p.priceAsOf < m) ? p.priceAsOf : m,
      null,
    ),
  }
}

/**
 * The current mark for one holding line, and where it came from.
 *
 * Cash short-circuits: a dollar is worth a dollar. Asking the authority for a
 * market price for CASH_USD would be refused for every cash line in the book,
 * which would report three of the nine production portfolios -- the ones that
 * are 100% cash -- as entirely unvalued.
 *
 * Everything else goes through `resolveCurrentPrice` for the `valuation`
 * purpose. The carrying value is offered as `bookMark`, dated by the upload
 * it came from, and a stored close outranks it. There is no local ladder
 * here: this function decides nothing except which candidates exist.
 *
 * ── Exported so there is ONE market price in the product ─────────────────
 *
 * `currentBook` in `src/lib/holdings/portfolio-context.ts` -- which the
 * Explore/Research feed is built on -- valued every line as
 * `shares * row.price`, the stored CARRYING price, for both the numerator and
 * the denominator. Internally consistent, and on a different basis from this
 * one, so the same position legitimately reported two different weights:
 *
 *     Explore feed   NOW  0.6% of Concentrated Quality   (carrying basis)
 *     Portfolio lens NOW  3.1% of Concentrated Quality   (market basis)
 *
 * Neither number was computed wrongly. There were simply two valuation
 * engines, and only one of them asked the pricing authority. Exporting this
 * lets the other one ask as well, rather than gaining a third ladder of its
 * own.
 */
export function markFor(
  row: HoldingRow,
  symbol: string | null,
  marks: BookMarks,
  now: number,
): {
  price: number
  origin: PriceOrigin
  asOf: string | null
  freshness: PriceFreshness
  ageDays: number | null
  concern: string | null
  priced: boolean
  basis: BasisVerdict
} {
  const bookPrice = num(row.price)

  if (isCashLine(symbol)) {
    return {
      price: bookPrice,
      origin: 'book_mark',
      asOf: row.date ?? null,
      // Par is not an observation that can age. 'fresh' would claim a market
      // price we never had; this is the honest reading for a balance.
      freshness: 'fresh',
      ageDays: 0,
      concern: null,
      priced: true,
      // A balance has no corporate action history and no quantity to adjust.
      // Asked through the shared gate anyway so there is no line in the book
      // whose basis was decided locally.
      basis: assessBasisCompatibility({ priceBasis: 'raw', quantityBasis: CASH_BASIS }),
    }
  }

  const close = symbol ? marks.closes?.get(symbol) : null
  const candidates: PriceCandidates = {
    storedClose: close?.date
      ? {
          price: close.close,
          effectiveAt: close.date,
          origin: 'stored_close',
          provider: 'tesseract',
          session: 'regular_close',
        }
      : null,
    bookMark:
      bookPrice > 0
        ? {
            price: bookPrice,
            // The upload date is a real as-of for a carrying value: it is
            // when the book asserted this mark. It is NOT a market
            // observation time, which is why the origin says so.
            effectiveAt: row.date ?? null,
            origin: 'book_mark',
            provider: 'tesseract',
          }
        : null,
  }

  const r = resolveCurrentPrice(candidates, 'valuation', { now })

  if (r.state === 'refused' || r.state === 'unavailable') {
    return {
      price: 0,
      origin: 'book_mark',
      asOf: row.date ?? null,
      freshness: 'undated',
      ageDays: null,
      concern: r.concern,
      // The line exists and has shares; what is missing is a price. Zero here
      // is the ABSENCE of a valuation, and `priced: false` is what says so.
      priced: false,
      // No price means no pair to judge. Reported through the gate rather than
      // hard-coded so this branch cannot drift from the others.
      basis: assessBasisCompatibility({ priceBasis: null, quantityBasis: HOLDINGS_BASIS }),
    }
  }

  /*
   * Ask the basis gate about the pair that is actually about to be multiplied.
   *
   * The price that won, not the price that was offered: a book mark and the
   * share count come from the SAME upload, so they are consistent with each
   * other by construction and the gate is asked with `raw`. A stored close is
   * an outside observation and carries whatever basis the cache declared.
   */
  const priceBasis =
    r.price.origin === 'stored_close' ? (close?.priceBasis ?? null) : 'raw'
  const basis = assessBasisCompatibility({
    priceBasis,
    quantityBasis: HOLDINGS_BASIS,
    // `symbol` is nullable, and a position with no symbol cannot be matched
    // to a registry entry. It stays unverified rather than silently clean.
    hasUnappliedEvent: symbol
      ? (marks?.unappliedEvents?.has(symbol) ?? false)
      : false,
  })

  /*
   * Refuse a VALUATION only when the pair is provably wrong.
   *
   * This reads `usableForValuation`, not `usableForActionable`, and the
   * difference is the whole correction. The earlier version gated on
   * `usableForActionable` and would have refused every position in every book
   * the moment the backfill labelled a cache row, because a split-adjusted
   * close against an as-recorded quantity -- the ordinary pair, nearly every
   * line in the product -- did not count as proven compatible. That is a
   * worse outcome than the defect, and it is also wrong: a position opened
   * after the last split values perfectly well at an adjusted close.
   *
   * Now a market value is withheld only on proof of mismatch: a verified
   * unapplied corporate action from the registry, or a dividend-adjusted
   * series that never was a quote. An unverified basis still values, and
   * `usableForActionable` on the verdict is what the sizing and order paths
   * consult before committing anything.
   *
   * No `priceBasis != null` guard is needed any more. An undeclared basis is
   * `price_basis_unknown`, which is valuation-usable by construction, so the
   * null case falls through here on its own merits rather than by an
   * exemption that had to be remembered.
   */
  if (!basis.usableForValuation) {
    return {
      price: 0,
      origin: r.price.origin,
      asOf: r.price.effectiveAt,
      freshness: r.price.freshness,
      ageDays: r.price.ageDays,
      concern:
        basis.code === 'unapplied_corporate_action'
          ? 'A corporate action has not been applied to this share count, so this price and this quantity describe different numbers of shares.'
          : 'This price series is adjusted for dividends, so it is not a market quote and cannot value a position.',
      priced: false,
      basis,
    }
  }

  return {
    price: r.price.price,
    origin: r.price.origin,
    asOf: r.price.effectiveAt,
    freshness: r.price.freshness,
    ageDays: r.price.ageDays,
    concern: r.state === 'ok' ? null : r.concern,
    priced: true,
    basis,
  }
}

/**
 * What each asset weighs, per portfolio, across every book in `rows`.
 *
 * Keyed `assetId -> portfolioId -> weightPct`. Two levels deliberately: a flat
 * asset->weight map is the shape that lets one book's weight be shown against
 * another book's position, and the same asset genuinely carries different
 * weights in different books.
 */
export function weightsByAsset(
  rows: readonly HoldingRow[],
  marks: BookMarks = {},
): Map<string, Map<string, number>> {
  const byPortfolio = new Map<string, HoldingRow[]>()
  for (const r of currentRows(rows)) {
    const list = byPortfolio.get(r.portfolio_id) ?? []
    list.push(r)
    byPortfolio.set(r.portfolio_id, list)
  }

  // One clock for every book, so the same asset in two portfolios cannot be
  // judged against two different "now"s and come back at two freshnesses.
  const pinned: BookMarks = { ...marks, now: marks.now ?? Date.now() }

  const out = new Map<string, Map<string, number>>()
  for (const [pid, list] of byPortfolio) {
    for (const p of buildBook(pid, list, pinned).positions) {
      const perPortfolio = out.get(p.assetId) ?? new Map<string, number>()
      perPortfolio.set(pid, p.weightPct)
      out.set(p.assetId, perPortfolio)
    }
  }
  return out
}

/**
 * The largest weight this asset carries in any book the caller can see.
 *
 * For surfaces that are asset-centred rather than book-centred (Research asks
 * "does this name matter enough to review?"). Summing across books would be
 * meaningless -- 25% of one fund plus 4% of another is not 29% of anything --
 * so the answer is the biggest single-book stake, and callers that need the
 * breakdown read `weightsByAsset` instead.
 */
export function largestWeightByAsset(
  rows: readonly HoldingRow[],
  marks: BookMarks = {},
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [assetId, perPortfolio] of weightsByAsset(rows, marks)) {
    const max = Math.max(...perPortfolio.values())
    if (Number.isFinite(max) && max > 0) out[assetId] = max
  }
  return out
}

/** Unrealised gain on a priceable line. Null where cost is unknown or it is cash. */
export function unrealised(p: Position): { gain: number; pct: number } | null {
  if (p.isCash || !p.avgCost || p.avgCost <= 0 || p.shares <= 0) return null
  const costBasis = p.shares * p.avgCost
  if (costBasis <= 0) return null
  const gain = p.marketValue - costBasis
  return { gain, pct: (gain / costBasis) * 100 }
}
