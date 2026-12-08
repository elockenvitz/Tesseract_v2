/**
 * What a CSV row is allowed to become in `portfolio_holdings`.
 *
 * ## The defects this replaces
 *
 * The onboarding wizard wrote uploaded holdings like this:
 *
 *     price: p.price || 0,
 *     cost: p.price || 0,
 *     date: snapshotDate,
 *
 * Four separate problems in three lines:
 *
 *  1. `|| 0` turned a MISSING price into a zero-valued, zero-cost holding.
 *     The position then contributes nothing to market value, nothing to
 *     weight, and shows a 100% loss against any target.
 *  2. Missing and INVALID were indistinguishable. `parseNumber` returns null
 *     for an empty cell and null for `"N/A"`, and an explicit `0` in the file
 *     is a third, different thing again. All three collapsed to the same row.
 *  3. `cost` was set from the PRICE, while the import contract has a
 *     `cost_basis` column that was parsed and then discarded. The customer's
 *     own acquisition basis was thrown away and replaced by a mark.
 *  4. Rows whose symbol did not resolve were silently filtered out, and the
 *     upload log still recorded `status: 'success'` with the PRE-filter count.
 *     A log entry claimed positions landed that did not.
 *
 * `portfolio_holdings.price` and `.cost` are both NOT NULL, so a row with no
 * price cannot be represented there honestly at all. It is rejected from that
 * table rather than written as zero. It still lands in
 * `portfolio_holdings_positions`, whose `price` is nullable, so nothing the
 * customer uploaded is lost -- the snapshot keeps the full file, and the
 * current-positions table keeps only rows it can state truthfully.
 */

/** What the file said about a price, kept distinct. */
export type PriceDisposition =
  | { kind: 'supplied'; price: number }
  /** The cell held a literal 0. A real datum, but not a price. */
  | { kind: 'explicit_zero' }
  /** The column was absent, or the cell was empty. */
  | { kind: 'missing' }
  /** The cell held something that is not a number. */
  | { kind: 'invalid'; raw: string }
  /** A negative number. Not a price; possibly a short marked wrong. */
  | { kind: 'negative'; value: number }

/**
 * Classify a raw price cell.
 *
 * Takes the RAW string, not `parseNumber`'s output, because that function maps
 * empty and unparseable to the same null and the whole point here is to tell
 * them apart.
 */
export function classifyPriceCell(raw: string | null | undefined): PriceDisposition {
  if (raw === null || raw === undefined) return { kind: 'missing' }
  const trimmed = String(raw).trim()
  if (trimmed === '') return { kind: 'missing' }

  const cleaned = trimmed.replace(/[$,%\s]/g, '')
  if (cleaned === '') return { kind: 'missing' }

  const n = Number(cleaned)
  if (!Number.isFinite(n)) return { kind: 'invalid', raw: trimmed }
  if (n === 0) return { kind: 'explicit_zero' }
  if (n < 0) return { kind: 'negative', value: n }
  return { kind: 'supplied', price: n }
}

export type CostBasisUnit = 'per_share' | 'total' | 'ambiguous'

export interface CostBasisResolution {
  /** Per-share cost to store, or null when it could not be determined. */
  perShare: number | null
  unit: CostBasisUnit
  /** True when the import price was used because no basis was usable. */
  fellBackToPrice: boolean
  note: string | null
}

/** Ratio band inside which a candidate is credible as a per-share basis. */
const BASIS_RATIO_MIN = 0.1
const BASIS_RATIO_MAX = 10

/**
 * Work out whether a `cost_basis` cell is per-share or a position total.
 *
 * The import contract does not say which, and both conventions are common in
 * real custodian exports. Writing a position TOTAL into the per-share `cost`
 * column would invent a cost basis orders of magnitude wrong and show it as
 * the customer's own figure -- worse than the defect being fixed.
 *
 * So both readings are tested against the row's price, and one is chosen only
 * when exactly one is credible. When both or neither are, the result is
 * `ambiguous`: the basis is NOT applied, the import price is used, and the row
 * carries a note saying so. A flagged fallback is honest; a guessed cost basis
 * is not.
 */
export function resolveCostBasis(input: {
  costBasis: number | null
  shares: number
  price: number
}): CostBasisResolution {
  const { costBasis, shares, price } = input

  if (costBasis === null || !Number.isFinite(costBasis) || costBasis <= 0) {
    return {
      perShare: price,
      unit: 'ambiguous',
      fellBackToPrice: true,
      note: 'No cost basis supplied. Cost set equal to the imported price; this is not an acquisition cost.',
    }
  }

  const asPerShare = costBasis
  const asTotal = shares > 0 ? costBasis / shares : null

  const credible = (candidate: number | null) => {
    if (candidate === null || !Number.isFinite(candidate) || candidate <= 0) return false
    const ratio = candidate / price
    return ratio >= BASIS_RATIO_MIN && ratio <= BASIS_RATIO_MAX
  }

  const perShareOk = credible(asPerShare)
  const totalOk = credible(asTotal)

  if (perShareOk && !totalOk) {
    return { perShare: asPerShare, unit: 'per_share', fellBackToPrice: false, note: null }
  }
  if (totalOk && !perShareOk) {
    return { perShare: asTotal!, unit: 'total', fellBackToPrice: false, note: null }
  }

  return {
    perShare: price,
    unit: 'ambiguous',
    fellBackToPrice: true,
    note:
      `Cost basis ${costBasis} could not be read as either a per-share or a ` +
      `position-total figure against a price of ${price}. It was NOT applied. ` +
      `Cost set equal to the imported price; this is not an acquisition cost.`,
  }
}

export type RejectionReason =
  | 'price_missing'
  | 'price_invalid'
  | 'price_explicit_zero'
  | 'price_negative'
  | 'symbol_unresolved'
  | 'shares_not_positive'

export interface IngestInputRow {
  symbol: string
  shares: number
  /** The RAW price cell, so missing and invalid stay distinguishable. */
  rawPrice: string | null | undefined
  costBasis: number | null
  /** Resolved from the assets table, or null when the symbol is unknown. */
  assetId: string | null
}

export interface AcceptedRow {
  symbol: string
  assetId: string
  shares: number
  price: number
  cost: number
  costBasisUnit: CostBasisUnit
  notes: string[]
}

export interface RejectedRow {
  symbol: string
  reason: RejectionReason
  detail: string
}

export interface IngestClassification {
  accepted: AcceptedRow[]
  rejected: RejectedRow[]
  /** 'success' only when nothing was rejected. */
  status: 'success' | 'partial' | 'failed'
}

const REJECTION_DETAIL: Record<RejectionReason, string> = {
  price_missing: 'No price supplied, and portfolio_holdings.price cannot be null. Not imported as a current position.',
  price_invalid: 'Price cell is not a number. Not imported as a current position.',
  price_explicit_zero: 'Price is explicitly zero. A zero is a value but not a price. Not imported as a current position.',
  price_negative: 'Price is negative. Not imported as a current position.',
  symbol_unresolved: 'Symbol does not resolve to a known asset. Not imported as a current position.',
  shares_not_positive: 'Share quantity is not a positive number. Not imported as a current position.',
}

/**
 * Split the parsed file into what may be written and what may not, with a
 * reason per rejected row.
 *
 * Nothing is dropped silently and `status` is derived from the outcome rather
 * than asserted by the caller, so an upload log cannot claim success over a
 * partial import.
 */
export function classifyIngest(rows: IngestInputRow[]): IngestClassification {
  const accepted: AcceptedRow[] = []
  const rejected: RejectedRow[] = []

  for (const row of rows) {
    const reject = (reason: RejectionReason) =>
      rejected.push({ symbol: row.symbol, reason, detail: REJECTION_DETAIL[reason] })

    if (!Number.isFinite(row.shares) || row.shares <= 0) {
      reject('shares_not_positive')
      continue
    }

    const disposition = classifyPriceCell(row.rawPrice)
    if (disposition.kind === 'missing') { reject('price_missing'); continue }
    if (disposition.kind === 'invalid') { reject('price_invalid'); continue }
    if (disposition.kind === 'explicit_zero') { reject('price_explicit_zero'); continue }
    if (disposition.kind === 'negative') { reject('price_negative'); continue }

    // Checked after the price so a row with BOTH problems reports the price
    // one too on a later run, rather than the symbol masking it.
    if (!row.assetId) { reject('symbol_unresolved'); continue }

    const basis = resolveCostBasis({
      costBasis: row.costBasis,
      shares: row.shares,
      price: disposition.price,
    })

    accepted.push({
      symbol: row.symbol,
      assetId: row.assetId,
      shares: row.shares,
      price: disposition.price,
      cost: basis.perShare ?? disposition.price,
      costBasisUnit: basis.unit,
      notes: basis.note ? [basis.note] : [],
    })
  }

  const status: IngestClassification['status'] =
    rejected.length === 0 ? 'success' : accepted.length === 0 ? 'failed' : 'partial'

  return { accepted, rejected, status }
}

/**
 * The SNAPSHOT path's summary, which is a different contract from the one
 * above.
 *
 * `classifyIngest` governs writes to `portfolio_holdings`, where `price` is
 * NOT NULL and an unpriceable row therefore cannot be stored honestly, so it
 * is rejected. The snapshot path writes `portfolio_holdings_positions`, whose
 * `price` IS nullable: every row is stored exactly as supplied, including one
 * with no price. Nothing is rejected and nothing is coerced.
 *
 * What was wrong there was the REPORT, not the write. `warnings` held only
 * unresolved symbols, so a file of rows the product cannot value was logged
 * `status: 'success'`, and the snapshot total silently treated a missing
 * market value as zero.
 */
export interface SnapshotRow {
  symbol: string
  assetId: string | null
  rawPrice: string | null | undefined
  marketValue: number | null
}

export interface SnapshotSummary {
  warnings: string[]
  status: 'success' | 'partial' | 'failed'
  /** Sum over rows that HAVE a market value, never treating absent as zero. */
  totalMarketValue: number
  valuedCount: number
  /** Rows the product can both identify and value. */
  usableCount: number
}

export function summarizeSnapshotRows(rows: SnapshotRow[]): SnapshotSummary {
  const warnings: string[] = []
  let usableCount = 0

  for (const row of rows) {
    if (!row.assetId) {
      warnings.push(`Symbol "${row.symbol}" not found in asset database`)
    }

    // `price` is OPTIONAL in the import contract: `STANDARD_FIELDS` requires
    // only `symbol` and `shares`. A custodian export carrying
    // symbol + shares + market_value is a perfectly valid file, and a
    // position with a market value IS valued whether or not a unit price came
    // with it. So an absent price is only a finding when there is also no
    // market value to stand in for it -- otherwise a legitimate file would be
    // downgraded to `partial` and every row labelled unvaluable.
    //
    // A price that is PRESENT but unusable is different: the file asserted
    // something about that position and the assertion is wrong. That is always
    // reported, even when a market value makes the row valuable anyway.
    const hasMarketValue = row.marketValue != null
    const d = classifyPriceCell(row.rawPrice)
    let priced = false

    switch (d.kind) {
      case 'missing':
        if (!hasMarketValue) {
          warnings.push(
            `${row.symbol}: no price and no market value supplied, so this position cannot be valued.`,
          )
        }
        break
      case 'invalid':
        warnings.push(`${row.symbol}: price "${d.raw}" is not a number.`)
        break
      case 'explicit_zero':
        warnings.push(`${row.symbol}: price is explicitly zero. A zero is a value but not a price.`)
        break
      case 'negative':
        warnings.push(`${row.symbol}: price ${d.value} is negative.`)
        break
      default:
        priced = true
    }

    // Identified, and valued by either route.
    if (row.assetId && (priced || hasMarketValue)) usableCount += 1
  }

  const valued = rows.filter(r => r.marketValue != null)
  const totalMarketValue = valued.reduce((s, r) => s + (r.marketValue ?? 0), 0)
  if (rows.length > 0 && valued.length < rows.length) {
    warnings.push(
      `${rows.length - valued.length} of ${rows.length} row(s) carried no market value, ` +
      `so the snapshot total of ${totalMarketValue} covers only ${valued.length} position(s).`,
    )
  }

  // Every row IS stored, so 'failed' means "nothing here can be valued or
  // identified", not "nothing was written".
  const status: SnapshotSummary['status'] =
    rows.length > 0 && usableCount === 0 ? 'failed' : warnings.length > 0 ? 'partial' : 'success'

  return { warnings, status, totalMarketValue, valuedCount: valued.length, usableCount }
}

/** Operator-facing summary. States both counts, never just the good one. */
export function describeIngest(result: IngestClassification): string {
  const { accepted, rejected, status } = result
  if (status === 'success') {
    return `All ${accepted.length} position(s) imported as current holdings.`
  }
  const byReason = new Map<RejectionReason, string[]>()
  for (const r of rejected) {
    const list = byReason.get(r.reason) ?? []
    list.push(r.symbol)
    byReason.set(r.reason, list)
  }
  const parts = [...byReason.entries()].map(
    ([reason, symbols]) => `${reason.replace(/_/g, ' ')}: ${symbols.join(', ')}`,
  )
  const head =
    status === 'failed'
      ? `No position was imported as a current holding. ${rejected.length} row(s) rejected.`
      : `${accepted.length} position(s) imported, ${rejected.length} rejected.`
  return `${head} The full file is retained in the snapshot. ${parts.join('; ')}.`
}
