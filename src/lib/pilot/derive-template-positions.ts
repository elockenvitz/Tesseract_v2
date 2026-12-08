/**
 * Derive a seeded portfolio's share counts from its ALLOCATION INTENT.
 *
 * ── The defect this removes ───────────────────────────────────────────────
 *
 * `TEMPLATE_PORTFOLIOS` declares four things per position: `weight_pct`,
 * `shares`, `price`, and a portfolio-level `total_value`. Three of those are
 * redundant, and the redundancy was allowed to rot.
 *
 *     { symbol: 'NOW', shares: 1500, price: 815.70, weight_pct: 2.45 }
 *
 * Internally exact: 1500 x 815.70 / 50,000,000 = 2.447%. But 815.70 is a
 * PRE-SPLIT ServiceNow price, and NOW split 5-for-1 on 2025-12-17. The price
 * cache is split-adjusted, so when the application valued that seeded
 * position it computed
 *
 *     1500 shares x 188.46 (adjusted close) = $282,690
 *
 * against an intended $1,225,000 -- one fifth of the position, and a weight of
 * 0.49% where 2.45% was meant. Measured across ~30 pilot organizations and 33
 * rows, and the same mechanism produced the Tesseract Demo discrepancy.
 *
 * The hardcoded `shares` is the rotting field. A share count is only
 * meaningful beside the price it was derived from, and nothing kept those two
 * in step. `weight_pct` and `total_value` ARE the intent, and they do not go
 * stale -- "2.45% of the book" means the same thing in any year.
 *
 * So this derives the share count at seed time, from the intent and from a
 * price on the basis the application will later value it against. The stale
 * `shares` and `price` literals stop being inputs.
 *
 * ── On pricing basis ─────────────────────────────────────────────────────
 *
 * The resolver is INJECTED. Onboarding supplies one that reads the project's
 * own `price_history_cache`; it must never issue a live provider request,
 * because automated onboarding is not an authorized consumer of licensed
 * market data. A caller with no cache entry may supply an explicitly
 * synthetic basis instead. Either way the basis is recorded per position, and
 * `mixedBases` reports when more than one was used -- a book priced half from
 * the cache and half from a literal is exactly the silent mixing that caused
 * the original defect.
 */

export interface TemplatePositionIntent {
  symbol: string
  company_name: string
  sector: string
  /** THE intent. Does not go stale. */
  weight_pct: number
  /** Retained only as a last-resort synthetic basis, never as a share count. */
  price?: number
}

/** What a resolver returns for one symbol. */
export interface ResolvedPrice {
  price: number
  /** Where it came from. Recorded so a mixed-basis book is detectable. */
  basis: string
  /** The date the price is effective on, or null for a synthetic basis. */
  asOf: string | null
}

export type PriceResolver = (symbol: string) => ResolvedPrice | null

export interface DerivedPosition {
  symbol: string
  company_name: string
  sector: string
  /** Whole shares, rounded DOWN. */
  shares: number
  /** The price the share count was derived from. */
  price: number
  basis: string
  asOf: string | null
  /** The intent this was derived from. */
  intendedWeightPct: number
  /** shares x price. */
  marketValue: number
  /** What the position actually came to, as a share of `total_value`. */
  actualWeightPct: number
}

export interface SkippedPosition {
  symbol: string
  intendedWeightPct: number
  reason: string
}

export interface DerivedPortfolio {
  positions: DerivedPosition[]
  /** Positions with no usable price. Their weight falls to residual cash. */
  skipped: SkippedPosition[]
  /**
   * `total_value` minus everything allocated. Always >= 0 because every share
   * count rounds DOWN, so a seeded book can hold cash but can never be
   * over-allocated.
   */
  residualCash: number
  /** Distinct bases used. More than one means the book mixes price bases. */
  basesUsed: string[]
  mixedBases: boolean
}

/**
 * Derive share counts for one template.
 *
 * Rounds DOWN, deliberately and in two senses:
 *
 *   - a seeded book must never exceed its own stated size, and
 *   - it matches `toward_zero`, the approved rounding default for new pilot
 *     portfolios, so a seeded position and a traded one round the same way.
 *
 * The leftover is returned as `residualCash` rather than being absorbed into
 * the last position, because a seeded book that silently carries someone
 * else's rounding error in one name is not a model portfolio.
 */
export function deriveTemplatePositions(
  template: { total_value: number; positions: readonly TemplatePositionIntent[] },
  resolvePrice: PriceResolver,
): DerivedPortfolio {
  const total = Number(template.total_value)
  if (!Number.isFinite(total) || total <= 0) {
    throw new Error(
      `deriveTemplatePositions: total_value must be a positive number, got ${template.total_value}. ` +
      'A share count derived from a non-positive book size is meaningless.',
    )
  }

  const positions: DerivedPosition[] = []
  const skipped: SkippedPosition[] = []
  const bases = new Set<string>()

  for (const p of template.positions) {
    const intendedWeightPct = Number(p.weight_pct)
    if (!Number.isFinite(intendedWeightPct) || intendedWeightPct <= 0) {
      skipped.push({
        symbol: p.symbol,
        intendedWeightPct: 0,
        reason: `its intended weight is not a positive number (${p.weight_pct})`,
      })
      continue
    }

    const resolved = resolvePrice(p.symbol)
    // Unavailable prices are handled deliberately: the position is NOT seeded
    // and its intended weight becomes cash. Seeding it from the stale literal
    // is what produced the defect; seeding it at zero shares would claim a
    // holding that is not there.
    if (!resolved || !Number.isFinite(resolved.price) || resolved.price <= 0) {
      skipped.push({
        symbol: p.symbol,
        intendedWeightPct,
        reason: 'no usable price was available on an authorized basis, so its allocation was left as cash',
      })
      continue
    }

    const targetValue = (intendedWeightPct / 100) * total
    const shares = Math.floor(targetValue / resolved.price)

    if (shares <= 0) {
      skipped.push({
        symbol: p.symbol,
        intendedWeightPct,
        reason: `its intended allocation of ${targetValue.toFixed(2)} is smaller than one share at ${resolved.price}`,
      })
      continue
    }

    const marketValue = shares * resolved.price
    bases.add(resolved.basis)
    positions.push({
      symbol: p.symbol,
      company_name: p.company_name,
      sector: p.sector,
      shares,
      price: resolved.price,
      basis: resolved.basis,
      asOf: resolved.asOf,
      intendedWeightPct,
      marketValue,
      actualWeightPct: (marketValue / total) * 100,
    })
  }

  const allocated = positions.reduce((s, p) => s + p.marketValue, 0)
  const basesUsed = [...bases].sort()

  return {
    positions,
    skipped,
    // Floor rounding guarantees this is non-negative; clamped anyway so a
    // caller never sees -0.
    residualCash: Math.max(0, total - allocated),
    basesUsed,
    mixedBases: basesUsed.length > 1,
  }
}

/**
 * How much of a template's intended allocation could not be priced.
 *
 * `skipped` was only ever read by a `console.warn` at the two call sites, so
 * an operator seeding a new pilot book saw nothing. Measured against the live
 * `price_history_cache` on 2026-12-08:
 *
 *   Concentrated Value      23.22% of intended weight unpriceable (10 of 25)
 *   US Large Cap Growth     13.58% (8 of 40)
 *   Tech & Consumer Growth   0.85% (1 of 35)
 *   US Core Equity           0.00% (0 of 69)
 *
 * 16 template symbols have no cached close at all (BILL, C, CI, F, GM, INTU,
 * IP, MET, MMM, NUE, PANW, SNPS, TWLO, USB, VEEV, VLO) and two are stale
 * beyond the product's 10-day window (LRCX 2026-11-13, ROKU 2026-11-09).
 *
 * Leaving that weight as cash is the correct behaviour -- seeding a stale
 * literal is the defect this module exists to prevent, and seeding zero shares
 * would claim a holding that is not there. What was wrong is that it happened
 * silently: a prospective customer's first view of "Concentrated Value" is a
 * book nearly a quarter in cash, with nothing on screen saying why.
 *
 * No threshold is applied here. The caller gets the figure and the names and
 * decides; inventing a "material" cutoff would be a judgement this function
 * has no standing to make.
 */
export function describeSkippedWeight(result: Pick<DerivedPortfolio, 'skipped'>): {
  count: number
  weightPct: number
  symbols: string[]
} {
  const skipped = result.skipped ?? []
  const weightPct = skipped.reduce(
    (s, p) => s + (Number.isFinite(p.intendedWeightPct) ? p.intendedWeightPct : 0),
    0,
  )
  return {
    count: skipped.length,
    // Two decimals: these are weights, and a tenth of a percent on a $75m
    // book is $75,000.
    weightPct: Math.round(weightPct * 100) / 100,
    symbols: skipped.map((p) => p.symbol),
  }
}
