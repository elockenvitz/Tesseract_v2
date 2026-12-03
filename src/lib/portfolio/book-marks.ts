/*
 * Canonical book access for surfaces that hold holdings rows for MORE than one
 * portfolio, and for surfaces that need a per-asset lookup.
 *
 * ── Why this exists, and why it is not a sixth valuation engine ─────────────
 *
 * `buildBook` is the pricing authority. It takes one portfolio id, the rows,
 * and the marks, and returns `Position[]` already carrying `price` (the
 * RESOLVED mark), `marketValue`, `weightPct`, `avgCost` and full provenance,
 * plus the book's `totalValue` and `valuationComplete`.
 *
 * Several surfaces could not use it as-is for two uninteresting reasons:
 *
 *   1. they hold rows for several portfolios at once (the trade-idea modals
 *      size the same asset across every selected book), and
 *   2. they iterate their own holdings array and need the canonical figures
 *      for a given `asset_id`, not a positional scan.
 *
 * Both are indexing problems, not valuation problems. Every site that hit them
 * solved it by computing `shares * parseFloat(h.price)` inline, which is how
 * six separate carrying-basis surfaces came to exist.
 *
 * So this file does exactly two things: GROUP rows by portfolio and hand each
 * group to `buildBook`, and INDEX the result by asset. It performs no
 * arithmetic of its own. There is deliberately no fallback, no "or 0", and no
 * second denominator here -- if you find yourself wanting one, the answer you
 * want is already a field on `Position`.
 */

import { buildBook, type Book, type BookMarks, type HoldingRow, type Position } from './holdings'
import type { ClosesLookupRow } from '../market-data/latest-closes'

/*
 * ── Why the input types are loose here ──────────────────────────────────────
 *
 * The callers are React components holding whatever PostgREST returned, which
 * TypeScript sees as `any[]` once it has been through `useQuery`. Every call
 * site was therefore writing `rows as any` and `marks as any`.
 *
 * Those casts are collapsed into this file instead. Four `as any` casts spread
 * across four components are four places for a shape mismatch to hide; one
 * documented narrowing in the canonical accessor is reviewable, and the
 * `Position` fields the callers actually read stay fully typed on the way out.
 */

/** A holdings row as a component's query returns it. */
export type RawHoldingRow = Record<string, unknown>

/** `BookMarks`, as a component can supply it without importing the type. */
export interface RawBookMarks {
  closes?: ReadonlyMap<string, { close: number | string | null; date: string }> | null
  now?: number
}

function narrowRows(rows: readonly RawHoldingRow[] | null | undefined): readonly HoldingRow[] {
  return (rows ?? []) as unknown as readonly HoldingRow[]
}

function narrowMarks(marks: RawBookMarks | null | undefined): BookMarks {
  return {
    closes: marks?.closes ?? undefined,
    now: marks?.now,
  } as unknown as BookMarks
}

/**
 * The `assets` join from each holdings row, for `fetchLatestClosesForAssets`.
 *
 * Exists so a caller does not write `rows.map((h: any) => h.assets ?? {})`,
 * which is both an `any` and a silent no-op when the join was not selected.
 */
export function assetsOf(rows: readonly RawHoldingRow[] | null | undefined): ClosesLookupRow[] {
  return (rows ?? []).map(r => (r.assets ?? {}) as ClosesLookupRow)
}

/** One book, priced through the canonical authority. */
export function bookFor(
  portfolioId: string,
  rows: readonly RawHoldingRow[] | null | undefined,
  marks: RawBookMarks = {},
): Book {
  return buildBook(portfolioId, narrowRows(rows), narrowMarks(marks))
}

/**
 * One `Book` per portfolio present in `rows`, each priced through the
 * canonical authority with the SAME marks.
 *
 * `buildBook` filters to its own portfolio internally, so this only has to
 * discover the distinct ids. One `marks` object is shared across every book so
 * two portfolios cannot be valued at two different clock readings.
 */
export function booksByPortfolio(
  rows: readonly RawHoldingRow[] | null | undefined,
  marks: RawBookMarks = {},
): Map<string, Book> {
  const out = new Map<string, Book>()
  const list = rows ?? []
  if (list.length === 0) return out

  const narrowed = narrowRows(list)
  const narrowedMarks = narrowMarks(marks)

  const ids = new Set<string>()
  for (const r of list) {
    const id = r.portfolio_id
    if (typeof id === 'string' && id.length > 0) ids.add(id)
  }
  for (const id of ids) out.set(id, buildBook(id, narrowed, narrowedMarks))
  return out
}

/** `asset_id` -> canonical `Position`, for a surface iterating its own rows. */
export function positionsByAsset(book: Book | undefined | null): Map<string, Position> {
  const out = new Map<string, Position>()
  for (const p of book?.positions ?? []) out.set(p.assetId, p)
  return out
}

/**
 * The canonical current valuation of one asset in one book.
 *
 * Returns null when the asset is not held, or is held but could not be priced.
 * Null is the honest answer in both cases and callers must handle it: a
 * surface that substituted 0 would publish a position worth nothing, and a
 * surface that substituted the carrying price would reintroduce the mixed
 * basis this whole file exists to prevent.
 */
export function currentValuation(
  books: Map<string, Book>,
  portfolioId: string | null | undefined,
  assetId: string | null | undefined,
): {
  shares: number
  /** The RESOLVED mark. `shares * mark === marketValue`. */
  mark: number
  marketValue: number
  weightPct: number
  /** The book's denominator, for a weight-to-shares conversion. */
  portfolioTotalValue: number
  avgCost: number | null
  priceOrigin: Position['priceOrigin']
  priceAsOf: string | null
  asOf: string | null
  /** False when some other line in this book is unpriced. */
  bookValuationComplete: boolean
} | null {
  if (!portfolioId || !assetId) return null
  const book = books.get(portfolioId)
  if (!book || !(book.totalValue > 0)) return null

  const position = book.positions.find(p => p.assetId === assetId)
  if (!position) return null
  // `buildBook` reports an unpriced line with a zero mark rather than dropping
  // it, so this is the check that keeps an unpriceable position from becoming
  // an actionable quantity.
  if (!(position.price > 0) || !Number.isFinite(position.marketValue)) return null

  return {
    shares: position.shares,
    mark: position.price,
    marketValue: position.marketValue,
    weightPct: position.weightPct,
    portfolioTotalValue: book.totalValue,
    avgCost: position.avgCost,
    priceOrigin: position.priceOrigin,
    priceAsOf: position.priceAsOf,
    asOf: position.asOf,
    bookValuationComplete: book.valuationComplete,
  }
}

/**
 * Target weight -> share count, at the canonical mark and denominator.
 *
 * This is the conversion that was wrong. It used the CARRYING price and a
 * carrying denominator, which round-trips correctly inside a single modal --
 * and therefore looked right -- while producing a share count that does not
 * achieve the target weight against the book's actual market value. On
 * Concentrated Quality it converted at 385.20 where the book was valued at
 * 475.46, about 23% too many shares.
 *
 * Returns null rather than a quantity when it cannot be computed, so a
 * missing mark cannot become an order.
 */
export function sharesForTargetWeight(
  targetWeightPct: number,
  valuation: { mark: number; portfolioTotalValue: number },
): number | null {
  if (!Number.isFinite(targetWeightPct)) return null
  if (!(valuation.mark > 0) || !(valuation.portfolioTotalValue > 0)) return null
  const targetMarketValue = (targetWeightPct / 100) * valuation.portfolioTotalValue
  return Math.round(targetMarketValue / valuation.mark)
}

/**
 * Share count -> weight, at the same mark and denominator.
 *
 * The inverse of `sharesForTargetWeight`, and deliberately in the same file:
 * the two were separately derived at the call sites, which is how a surface
 * came to convert one way at the carrying price and display the other way.
 */
export function weightForShares(
  shares: number,
  valuation: { mark: number; portfolioTotalValue: number },
): number | null {
  if (!Number.isFinite(shares)) return null
  if (!(valuation.mark > 0) || !(valuation.portfolioTotalValue > 0)) return null
  return ((shares * valuation.mark) / valuation.portfolioTotalValue) * 100
}
