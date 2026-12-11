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
import { fetchLatestClosesForAssets, type ClosesLookupRow } from '../market-data/latest-closes'
import { fetchUnappliedEvents } from '../market-data/unapplied-events'
import {
  assessValuationReliability,
  type ValuationReliability,
} from './valuation-reliability'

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
  /**
   * Verified unapplied corporate actions, by symbol.
   *
   * This field was MISSING from this interface, and `narrowMarks` therefore
   * dropped it. That mattered more than it looks: this file is the canonical
   * book accessor, so every surface routed through `bookFor` or
   * `booksByPortfolio` lost the registry answer even when it had one, and
   * `holdings.ts` saw `undefined` and read it as "no verified event stands in
   * the way". A narrowing function that silently discards a field is a place
   * where a safeguard goes to die.
   */
  unappliedEvents?: ReadonlySet<string> | null
  /**
   * Whether the registry answered, carried so a surface holding only
   * `RawBookMarks` can still assess reliability.
   *
   * **Absent means UNKNOWN, which `bookReliability` treats as `false`.** It
   * does NOT mean the registry succeeded. An optional flag defaulting to
   * "fine" is how the original defect would come back in one keystroke: a
   * caller that forgot to pass it would silently report a verified book.
   */
  registryOk?: boolean
}

function narrowRows(rows: readonly RawHoldingRow[] | null | undefined): readonly HoldingRow[] {
  return (rows ?? []) as unknown as readonly HoldingRow[]
}

function narrowMarks(marks: RawBookMarks | null | undefined): BookMarks {
  return {
    closes: marks?.closes ?? undefined,
    now: marks?.now,
    unappliedEvents: marks?.unappliedEvents ?? undefined,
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

/** The identity fields BOTH marks reads need. A superset of `ClosesLookupRow`. */
export interface MarksLookupRow extends ClosesLookupRow {
  id?: string | null
}

/** `assetsOf`, keeping the `id` the registry lookup needs to scope itself. */
export function marksAssetsOf(
  rows: readonly RawHoldingRow[] | null | undefined,
): MarksLookupRow[] {
  return (rows ?? []).map(r => (r.assets ?? {}) as MarksLookupRow)
}

export interface BookMarksResult extends RawBookMarks {
  now: number
  /**
   * Whether the registry answered. `false` means `unappliedEvents` is empty
   * because the read FAILED, not because nothing is outstanding.
   */
  registryOk: boolean
}

/**
 * Closes and verified unapplied corporate actions, on ONE clock reading.
 *
 * ── Why this function exists ──────────────────────────────────────────────
 *
 * The corporate-action safeguard was built end to end and connected nowhere.
 * Measured on 2026-12-11:
 *
 *   - `corporate_actions`, `corporate_action_applications` and `securities`
 *     are applied, RLS on, four policies each, `authenticated` SELECT and
 *     `anon` denied. All three hold ZERO rows.
 *   - `verified_unapplied_actions_for_asset` is live, SECURITY DEFINER,
 *     `authenticated` EXECUTE, `anon` denied.
 *   - `fetchUnappliedEvents` reads it and degrades safely. It had ZERO
 *     callers.
 *   - `holdings.ts` consumes `marks.unappliedEvents` to set
 *     `hasUnappliedEvent`. It was set only in a test fixture, so in production
 *     it was `false` for every position, always.
 *   - and `RawBookMarks` above did not carry the field at all, so even a
 *     caller that fetched it lost it on the way through this file.
 *
 * `holdings.ts` says of the registry that "silence from an authority that has
 * been asked is an answer". The authority had never been asked, and silence
 * from an authority nobody consulted is not an answer -- it is an assumption.
 *
 * What kept it disconnected was cost. Every caller built its own
 * `{ closes, now }` and would have needed a second fetch, and the registry
 * lookup was one RPC per asset: up to 149 extra round trips per book build on
 * the largest production book, across the dashboard, the asset page, the ideas
 * feed, the decisions surface and the portfolio tab, on a first load already
 * measured at 377 requests. So the lookup was batched first (migration
 * 20261211190000) and the assembly was given one home, here, beside the
 * accessor that already owns "one marks object so two portfolios cannot be
 * valued at two different clock readings".
 *
 * ── What this does NOT change ─────────────────────────────────────────────
 *
 * No valuation moves today. The registry holds zero rows, so the event set
 * comes back empty and `hasUnappliedEvent` stays `false` for every position,
 * exactly as before. What changes is that the answer is READ instead of
 * assumed, so the day a verified split is recorded the safeguard fires without
 * another deploy.
 *
 * ── Failure posture, deliberately asymmetric ──────────────────────────────
 *
 *   - A failed close read yields `closes: null`, and every line falls back to
 *     its carrying value reporting `book_mark` with its real age.
 *   - A failed registry read yields an EMPTY event set, so nothing is blocked.
 *
 * The second is the counter-intuitive one, and it is on purpose. A false empty
 * mis-values the few positions with a genuine unapplied event -- today zero. A
 * false non-empty refuses to value positions that are fine, which on a
 * transient error is every position in the book, and reads to a user as a
 * total outage of the product's core number.
 *
 * `registryOk` carries that distinction out. Nothing consumes it yet; it is
 * returned rather than dropped because a surface that wants to tell a user "no
 * corporate action is outstanding" needs to know which of the two it has.
 *
 * ONE `Date.now()`, taken here. Two readings on one card describe the position
 * at two different moments.
 *
 * `allSettled`, not `all`: a rejection in either read must not take the other
 * down with it.
 *
 * RLS posture: unchanged. `fetchLatestClosesForAssets` reads
 * `price_history_cache`, which carries no `organization_id` and is not
 * org-scoped by design. `fetchUnappliedEvents` calls a SECURITY DEFINER
 * function whose org scope comes from `current_org_id()` server-side, never
 * from an argument.
 *
 * DEPLOYMENT ORDER: `verified_unapplied_actions_for_assets` ships in
 * 20261211190000 and is NOT applied. Until it is, the registry read fails and
 * returns an empty set with `registryOk: false` -- the same posture as any
 * transient failure, so nothing is blocked and no valuation changes. Apply the
 * migration before this code reaches users.
 */
export async function fetchBookMarks(
  rows: readonly MarksLookupRow[],
): Promise<BookMarksResult> {
  const now = Date.now()

  const [closesResult, registryResult] = await Promise.allSettled([
    fetchLatestClosesForAssets(rows),
    fetchUnappliedEvents(
      rows.map(r => ({ id: r.id ?? '', symbol: r.symbol ?? null })),
    ),
  ])

  const closes = closesResult.status === 'fulfilled' ? closesResult.value : null

  // A rejection and a returned `ok: false` mean the same thing to a caller:
  // the registry did not answer. Both land on an empty set.
  const registry = registryResult.status === 'fulfilled' ? registryResult.value : null

  return {
    closes,
    now,
    unappliedEvents: registry?.symbols ?? null,
    registryOk: registry?.ok ?? false,
  }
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
 * How much a book's valuation can be trusted, from the book and the marks
 * the caller already holds.
 *
 * Lives here rather than being re-derived per surface for the same reason
 * `bookFor` does: every site that computed its own answer is a site that can
 * disagree with the others. A corporate-action warning that appears on the
 * positions tab and not on the overview is worse than none, because the
 * reader learns the absence of a warning means nothing.
 *
 * An absent `registryOk` is read as `false`. See `RawBookMarks.registryOk`.
 */
export function bookReliability(
  book: Book | null | undefined,
  marks: RawBookMarks = {},
): ValuationReliability {
  return assessValuationReliability({ book, registryOk: marks.registryOk === true })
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
