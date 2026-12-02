/**
 * F-003b — a simulation may only be promoted on a COMPLETE resolved sizing.
 *
 * ── The defect, as it exists in production ────────────────────────────────
 *
 * One row, measured 2026-12-01:
 *
 *   symbol MSFT   source simulation   sizing_input "+0.5"
 *   target_shares NULL   delta_shares NULL   price_at_acceptance NULL
 *   notional_value NULL  execution_status "in_progress"
 *   portfolio      Global Equity Core
 *
 * A committed trade that carries an instruction and no quantity, sitting in
 * `in_progress` as though it were on its way to a fill. It can never execute:
 * `apply_trade_to_holdings` returns `applied: false` when there is no share
 * quantity, so nothing will ever move, and nothing says so.
 *
 * ── Why the shared write gate does not catch it ──────────────────────────
 *
 * `assertTradePriceIsBookable` opens with
 *
 *     const movesPosition = input.target_shares != null || input.delta_shares != null
 *     if (!movesPosition) return
 *
 * and that early return is CORRECT where it was written. An Inbox accept that
 * could not be priced, and an ad-hoc entry awaiting sizing, are decisions that
 * must survive a missing price -- "a decision is never lost because it could
 * not be priced". Three production rows are legitimately that shape.
 *
 * What is NOT legitimate is reaching that pass-through from a PROMOTION. A
 * promotion is the act of committing a number the simulation already
 * resolved. If there is no number, there is nothing to commit, and the honest
 * answer is to refuse and say what is missing -- the "fail closed" that class
 * 5 of the pricing authority specifies.
 *
 * So the refusal belongs here, on the promotion path, and not in the shared
 * gate. Widening the shared gate would break the three Inbox rows it exists
 * to protect.
 *
 * ── How the null got there ───────────────────────────────────────────────
 *
 * `bulkPromoteFromSimulation` read the variant's sizing as
 *
 *     const computed = variant.computed as any
 *     target_shares: computed?.target_shares ?? null,
 *     price_at_acceptance: computed?.price_used ?? null,
 *
 * `as any` removed every compile-time guarantee, and `?? null` turned "this
 * variant was never successfully sized" into a committed row rather than an
 * error. This module is the typed, asserted replacement for that read.
 */

/** What a promotion needs in hand before it may write a committed trade. */
export interface ResolvedPromotionSizing {
  /** Whole shares. One of target/delta is the instruction; both may be present. */
  targetShares: number | null
  deltaShares: number | null
  targetWeight: number | null
  deltaWeight: number | null
  notionalValue: number | null
  /** The price the share count was derived from. Positive. */
  priceUsed: number
  /** The date that price is effective on. A price with no date is not datable. */
  priceAsOf: string
  /** How the price was obtained. */
  priceBasis: string
  /** The book the variant was sized AGAINST. */
  portfolioId: string
}

export type PromotionSizingVerdict =
  | { promotable: true; sizing: ResolvedPromotionSizing }
  | { promotable: false; reasons: string[] }

/** The shape this reads off a variant. Deliberately loose at the boundary. */
export interface VariantSizingInput {
  id: string
  assetSymbol: string | null
  sizingInput: string | null
  /** The variant's OWN portfolio, which is the one it was sized against. */
  portfolioId: string | null
  computed: unknown
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim() : null

/**
 * Is this variant's sizing complete enough to commit, and into THIS book?
 *
 * `intoPortfolioId` is the portfolio the caller is promoting into. It is
 * checked rather than assumed because `bulkPromoteFromSimulation` applied one
 * caller-supplied id to every variant in the batch while `lab_variants` has
 * carried its own `portfolio_id` all along. A variant sized as "+0.5% of
 * Global Equity Core" promoted into Concentrated Quality would have carried
 * Global Equity Core's share count into a different book, at a weight that
 * means nothing there. Nothing in the old path could notice.
 */
export function assessPromotionSizing(
  variant: VariantSizingInput,
  intoPortfolioId: string,
): PromotionSizingVerdict {
  const reasons: string[] = []
  const c = (variant.computed ?? null) as Record<string, unknown> | null

  if (c == null || typeof c !== 'object') {
    // The whole point of F-003b: no resolved sizing at all.
    return {
      promotable: false,
      reasons: [
        `it has never been sized (the instruction "${variant.sizingInput ?? '(none)'}" was never resolved to a share count)`,
      ],
    }
  }

  const targetShares = num(c.target_shares)
  const deltaShares = num(c.delta_shares)
  const priceUsed = num(c.price_used)
  const priceAsOf = str(c.price_as_of)
  const priceBasis = str(c.price_basis)
  const notionalValue = num(c.notional_value)

  // ── 1. A share quantity, and a whole one ────────────────────────────────
  const shares = targetShares ?? deltaShares
  if (shares == null) {
    reasons.push(
      `it resolved no share quantity (the instruction "${variant.sizingInput ?? '(none)'}" produced neither a target nor a delta)`,
    )
  } else if (shares !== Math.trunc(shares)) {
    // A fractional share count has not finished going through rounding.
    reasons.push(`its share count ${shares} is not a whole number, so rounding has not been applied`)
  }

  // ── 2. A positive price ─────────────────────────────────────────────────
  if (priceUsed == null || !(priceUsed > 0)) {
    reasons.push('it carries no usable price, so the share count cannot be derived or checked')
  }

  // ── 3. A DATED price ────────────────────────────────────────────────────
  // An undated price is the book-mark trap: positive, plausible, and with no
  // way to tell how old it is. The shared bookable-price gate judges staleness
  // and needs a date to do it.
  if (priceAsOf == null) {
    reasons.push('its price has no effective date, so its staleness cannot be judged')
  }
  if (priceBasis == null) {
    reasons.push('its price records no basis, so its provenance cannot be stated')
  }

  // ── 4. Shares and dollars must agree ────────────────────────────────────
  // Both get written to the committed row and both get read by downstream
  // surfaces. If they disagree, one of them is wrong and we do not know which.
  if (shares != null && priceUsed != null && priceUsed > 0 && notionalValue != null) {
    const implied = Math.abs(shares) * priceUsed
    const stated = Math.abs(notionalValue)
    // One share's worth of slack: the notional is the rounded quantity's
    // value, so it may legitimately differ by less than a single share.
    if (Math.abs(implied - stated) > priceUsed) {
      reasons.push(
        `its share and dollar quantities disagree (${Math.abs(shares)} x ${priceUsed} = ${implied.toFixed(2)}, but the notional says ${stated.toFixed(2)})`,
      )
    }
  }

  // ── 5. The right book ───────────────────────────────────────────────────
  if (variant.portfolioId != null && variant.portfolioId !== intoPortfolioId) {
    reasons.push(
      `it was sized against a different portfolio (${variant.portfolioId}), so its share count does not describe this book`,
    )
  }

  if (reasons.length > 0) return { promotable: false, reasons }

  return {
    promotable: true,
    sizing: {
      targetShares,
      deltaShares,
      targetWeight: num(c.target_weight),
      deltaWeight: num(c.delta_weight),
      notionalValue,
      priceUsed: priceUsed as number,
      priceAsOf: priceAsOf as string,
      priceBasis: priceBasis as string,
      portfolioId: variant.portfolioId ?? intoPortfolioId,
    },
  }
}

/** One variant's refusal, for a message a PM can act on. */
export interface PromotionRefusal {
  variantId: string
  assetSymbol: string | null
  reasons: string[]
}

/**
 * Raised when a promotion is refused, naming every variant and every reason.
 *
 * Carries the whole batch's refusals rather than only the first, because a PM
 * who has selected eight variants needs to know which to re-size, not to
 * discover them one failed promotion at a time.
 */
export class UnresolvedSizingError extends Error {
  readonly refusals: PromotionRefusal[]
  constructor(refusals: PromotionRefusal[]) {
    const lines = refusals.map(
      r => `  ${r.assetSymbol ?? r.variantId}: ${r.reasons.join('; ')}`,
    )
    super(
      `Refusing to promote ${refusals.length} ` +
      `${refusals.length === 1 ? 'trade' : 'trades'} from simulation:\n` +
      `${lines.join('\n')}\n` +
      'Re-size in Trade Lab and promote again. Nothing was committed.',
    )
    this.name = 'UnresolvedSizingError'
    this.refusals = refusals
  }
}
