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
 * Two rules, both load-bearing:
 *
 *   1. The LOWEST case never counts as reached. A ladder runs bear < base <
 *      bull, and a price above the bear case is the downside not happening, not
 *      the thesis playing out. Reported on AMZN: "it says the target is
 *      reached, based on the bear case". A single-case name has no floor to
 *      exclude, so that one still counts.
 *   2. Of the cases that do qualify, the HIGHEST one wins -- a price through
 *      bull has also passed base, and reporting base would understate it.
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
export function reachedCase<T extends { price: number }>(
  price: number | null,
  ladderAscending: readonly T[],
): T | null {
  if (price == null || !(price > 0)) return null
  const reachable = ladderAscending.length > 1 ? ladderAscending.slice(1) : ladderAscending
  const passed = reachable.filter(c => price >= c.price)
  return passed.length ? passed[passed.length - 1] : null
}
