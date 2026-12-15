/*
 * The one rule deciding which price a TARGET SIGNAL may be measured against.
 *
 * ── Why this is a module and not four lines in the hook ─────────────────────
 *
 * It started as four lines in `usePortfolioLenses`, and the regression suite
 * for the NVDA defect asserted it by RE-IMPLEMENTING the same predicate in the
 * test file. That suite then passed with a carrying-price fallback injected
 * back into the hook -- it was testing its own copy of the rule, which is the
 * failure mode `CLAUDE.md` calls a gate that cannot observe its own failure.
 *
 * So the rule has exactly one definition, the hook calls it, and the tests call
 * the same function. An injected fallback now fails them.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 *
 * A target claim ("NVDA has reached the target you set for it") is an
 * investment signal. It may only be measured against a DATED MARKET
 * observation.
 *
 * A `book_mark` is not one. `portfolio_holdings.price` records no column
 * saying when it was last a market price, and `apply_trade_to_holdings` copies
 * it forward onto each new snapshot, so one trade re-dates every mark in a book
 * without anyone re-marking anything. Its age is unknowable, which is the same
 * reason `assessSizingPrice` refuses it for a trade.
 *
 * On production NVDA the carrying mark was 178.60 against a 150.00 base target
 * while the latest close was 151.485: +19% versus +1%, with the card's own
 * chart drawing the close.
 *
 * There is deliberately NO fallback. Returning the carrying price when no close
 * exists reads as defensive and is the opposite -- it restores exactly the
 * number this file exists to exclude. The caller raises no card instead.
 */

/** The shape `markFor` returns, narrowed to what this decision needs. */
export interface ResolvedMark {
  priced: boolean
  price: number
  origin: string
}

/**
 * Price origins that are NOT a market observation.
 *
 * A set rather than a `!== 'book_mark'` comparison so a future origin that is
 * also undated is excluded by adding one line here, in the place that explains
 * why, rather than by widening a condition at a call site.
 */
export const NON_MARKET_ORIGINS: ReadonlySet<string> = new Set([
  // The book's carrying price. Undated by construction; see the header.
  'book_mark',
  // No price resolved at all. Distinct from an unpriced line only in prose.
  'none',
])

/**
 * The market price a target signal may use, or null.
 *
 * Null means "raise no signal". It does not mean zero, and callers must not
 * substitute one: a zero would render as a position that has collapsed.
 */
export function marketObservationFor(resolved: ResolvedMark): number | null {
  if (!resolved.priced) return null
  if (!(resolved.price > 0)) return null
  if (NON_MARKET_ORIGINS.has(resolved.origin)) return null
  return resolved.price
}

/**
 * Which ladder case the price has actually reached NOW, or null.
 *
 * Three rules, all load-bearing:
 *
 *   1. The LOWEST case never counts as reached. A ladder runs bear < base <
 *      bull, and a price above the bear case is the downside not happening, not
 *      the thesis playing out. Reported on AMZN: "it says the target is
 *      reached, based on the bear case". A single-case name has no floor to
 *      exclude, so that one still counts.
 *   2. A case NAMED as the downside never counts as reached, whatever its
 *      position in the ladder. Rule 1 is positional and that is not enough:
 *      an analyst who has written only a Bear case has a one-rung ladder with
 *      no floor to drop, so the downside scenario became the headline and the
 *      card announced an objective achieved. Passing a bear case is the thing
 *      you feared not happening. It is never an achievement, and the product
 *      must not congratulate anyone for it.
 *   3. Of the cases that do qualify, the HIGHEST one wins -- a price through
 *      bull has also passed base, and reporting base would understate it.
 *
 * Rule 1 assumes the ladder is ordered bear < base < bull, which is only true
 * WITHIN ONE ANALYST'S ladder. `analyst_price_targets` is keyed per user, so a
 * caller that merges two analysts' cases and sorts by price breaks the
 * assumption and gets rule 1 discarding an arbitrary row. See `allCases` in
 * `usePortfolioLenses` for the GOOGL card that produced.
 *
 * `price` is the CURRENT market observation, so this answers current proximity
 * and not a historical crossing. A name that once traded through its target and
 * has since fallen back returns null, which is the accurate representation:
 * "has reached" is a claim about the present.
 *
 * This lens deliberately does not assert a historical crossing. Doing that
 * honestly needs the price series, a high-water mark and a crossing date, and
 * it is a different claim with a different card.
 */
export function reachedCase<T extends { price: number; name?: string | null }>(
  price: number | null,
  ladderAscending: readonly T[],
): T | null {
  if (price == null || !(price > 0)) return null
  const reachable = ladderAscending.length > 1 ? ladderAscending.slice(1) : ladderAscending
  const passed = reachable.filter(c => price >= c.price && !isDownsideCase(c.name))
  return passed.length ? passed[passed.length - 1] : null
}

/** One rung of one analyst's ladder, as the lenses carry it. */
export interface LadderCase {
  id: string
  name: string
  price: number
}

/** An `analyst_price_targets` row, reduced to what grouping needs. */
export interface LadderRow {
  id: string
  assetId: string | null
  authorId: string | null
  scenarioName: string | null
  price: unknown
}

export interface AnalystLadders {
  /** That analyst's cases on that asset, ascending. Empty if none. */
  ladderFor(assetId: string, authorId: string | null): LadderCase[]
  /** How many distinct analysts hold a ladder on the asset. */
  authorsFor(assetId: string): number
}

/**
 * Group price-target rows into ONE LADDER PER ANALYST.
 *
 * ── Why this is a function and not four lines in the hook ────────────────
 *
 * Because it was four lines in the hook, and it was wrong for months without
 * a single test moving.
 *
 * `analyst_price_targets` is keyed (organization_id, scenario_id, user_id).
 * Two analysts can each hold a Bear, a Base and a Bull on one name, and those
 * are two ladders rather than six rungs of one. `usePortfolioLenses` grouped
 * on `asset_id` alone and then sorted by price, which merges them -- and once
 * merged, the list is no longer ordered bear < base < bull, so `reachedCase`'s
 * positional "the lowest rung is the floor" rule discards an arbitrary row.
 *
 * On Brightwater's GOOGL at $269.72 -- Thompson Base $185, Mitchell Bear $190,
 * Mitchell Base $285, Mitchell Bull $340 -- the merge dropped THOMPSON'S BASE
 * as the floor and returned MITCHELL'S BEAR as the highest rung passed. The
 * dashboard announced a target reached at $190 while the author's own base
 * case was 5.4% above the market.
 *
 * That lived inside a hook that issues Supabase queries, so nothing could
 * reach it. Reverting the fix in place left all 1,135 tests in the signals and
 * mobile suites green. Pulling the rule out here is what makes it assertable,
 * and `ladder-per-analyst.test.ts` now fails by name when it regresses.
 *
 * Rows with no asset are dropped; rows with no author group under a single
 * `unattributed` ladder rather than being silently merged into someone's.
 */
export function groupLaddersByAnalyst(rows: readonly LadderRow[]): AnalystLadders {
  const key = (assetId: string, authorId: string | null) => `${assetId}|${authorId ?? 'unattributed'}`
  const byKey = new Map<string, LadderCase[]>()
  const authorsByAsset = new Map<string, Set<string>>()

  for (const r of rows) {
    const price = Number(r.price)
    if (!r.assetId || !Number.isFinite(price) || price <= 0) continue
    const k = key(r.assetId, r.authorId)
    const list = byKey.get(k) ?? []
    list.push({ id: r.id, name: r.scenarioName ?? 'Target', price })
    byKey.set(k, list)
    const authors = authorsByAsset.get(r.assetId) ?? new Set<string>()
    authors.add(String(r.authorId ?? 'unattributed'))
    authorsByAsset.set(r.assetId, authors)
  }

  for (const list of byKey.values()) list.sort((a, b) => a.price - b.price)

  return {
    ladderFor: (assetId, authorId) => byKey.get(key(assetId, authorId)) ?? [],
    authorsFor: (assetId) => authorsByAsset.get(assetId)?.size ?? 0,
  }
}

/**
 * Does this case name the DOWNSIDE?
 *
 * Matched on the word rather than on ladder position, because position only
 * works inside a complete ladder and the corpus is full of partial ones.
 * Deliberately narrow: it matches the scenario vocabulary this product
 * actually writes, and anything it does not recognise is treated as a normal
 * case rather than suppressed. A false negative shows a card that should not
 * have fired; a false positive silently hides a real one, and of the two the
 * second is harder to notice.
 *
 * `Bear` and `Downside` are what `scenarios.name` holds today. `Worst` and
 * `Low` are included because they are the obvious things somebody would type
 * next, and none of the four has a non-downside reading in this context.
 */
export function isDownsideCase(name: string | null | undefined): boolean {
  if (!name) return false
  return /\b(bear|downside|worst|low)\b/i.test(name)
}
