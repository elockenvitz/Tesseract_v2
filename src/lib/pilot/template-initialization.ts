/**
 * Template portfolio initialization against resolved market observations.
 *
 * ## The defect this replaces
 *
 * `ClientOnboardingWizard` used to seed a template book like this:
 *
 *     price: p.price,          // a literal from template-portfolios.ts
 *     cost: p.price,           // the same literal, as the cost basis
 *     date: snapshotDate,      // today
 *
 * Three untrue claims in three lines. The literals in
 * `template-portfolios.ts` were authored at some unrecorded past date -- NVDA
 * 875.30, DECK 895.20, NFLX 780.20, NOW 815.70 are all ABOVE those symbols'
 * entire observed price history, because they predate real forward splits. So
 * a pilot organization onboarded today received holdings dated TODAY at prices
 * from years ago, with the cost basis set to the same stale number. Market
 * value, cost basis, unrealized P&L, weights and exposure were all wrong from
 * the first page load, and nothing on screen said so.
 *
 * ## What this module does instead
 *
 * A model portfolio is a set of WEIGHTS. It is not a set of share counts and
 * it is certainly not a set of prices. So:
 *
 *   1. Resolve a real, recent close per symbol from `price_history_cache`.
 *   2. Derive the dollar allocation from the template's intended weight and
 *      intended total value.
 *   3. Derive shares from that allocation and the resolved price.
 *   4. Set the cost basis equal to the resolved price, and say in the
 *      provenance that this is SYNTHETIC -- there was no purchase.
 *   5. Put each mark's own observation date on its row, not today.
 *
 * The template's `price` and `shares` literals are never read. That is
 * enforced by this module's input type, which does not carry them.
 *
 * ## Failing rather than guessing
 *
 * If any symbol cannot be resolved to a recent close, initialization FAILS and
 * names the symbols. It does not fall back to the literal, does not substitute
 * a sibling symbol's price, and does not write a partial book. A pilot book
 * that is quietly missing six of forty names looks exactly like one that
 * worked.
 *
 * `currency` and `price_basis` are NULL on every row in
 * `price_history_cache` today. This module therefore reports them as UNKNOWN
 * rather than assuming USD and rather than asserting an adjustment basis. An
 * unknown stated as unknown is honest; an unknown presented as verified is the
 * class of defect this module exists to end.
 */

/** A close older than this is not a basis for initializing a book. */
export const TEMPLATE_PRICE_MAX_AGE_DAYS = 10

/** Share quantities are stored at 4 dp, matching `portfolio_holdings.shares`. */
const SHARE_DP = 4

/** What a template actually specifies. Note the absence of price and shares. */
export interface TemplateAllocation {
  symbol: string
  weight_pct: number
}

/** One usable close, as read from the price cache. */
export interface ObservedClose {
  symbol: string
  close: number
  /** ISO date the close belongs to. Never "now". */
  date: string
  /** NULL on every production row today. Reported, never assumed. */
  currency: string | null
  /** NULL on every production row today. Reported, never assumed. */
  priceBasis: string | null
}

export interface ResolvedMark {
  symbol: string
  price: number
  /** The market observation date -- the date the price belongs to. */
  observedAt: string
  ageDays: number
  currency: string | null
  adjustment: string | null
}

export type UnresolvedReason = 'no_observation' | 'stale_observation' | 'unusable_close'

export interface UnresolvedSymbol {
  symbol: string
  reason: UnresolvedReason
  /** Present for `stale_observation`, so the operator can see how stale. */
  ageDays?: number
  observedAt?: string
}

export interface TemplateHoldingRow {
  symbol: string
  shares: number
  price: number
  cost: number
  /** The mark's own observation date, NOT the snapshot date. */
  date: string
}

export interface TemplateProvenance {
  /** The date the portfolio snapshot is taken -- distinct from every mark's date. */
  snapshotDate: string
  /** Earliest and latest market observation date across the resolved marks. */
  observedFrom: string
  observedTo: string
  costBasis: 'synthetic_initialization'
  /** Distinct currencies seen; `null` entries mean the source did not state one. */
  currencies: Array<string | null>
  adjustments: Array<string | null>
  /** Total value the weights were applied to. */
  intendedTotalValue: number
  /** Sum of shares * price actually produced. */
  realizedTotalValue: number
  note: string
}

export type TemplateInitResult =
  | { ok: true; rows: TemplateHoldingRow[]; provenance: TemplateProvenance }
  | { ok: false; unresolved: UnresolvedSymbol[] }

function usableClose(value: unknown): number | null {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
}

function round(value: number, dp: number): number {
  const f = 10 ** dp
  return Math.round(value * f) / f
}

/**
 * Days between an ISO date and `now`, floored, never negative.
 *
 * A close dated tomorrow (a feed clock ahead of ours) is age 0, not -1, so it
 * cannot pass a freshness test that a genuinely current close would fail.
 */
export function observationAgeDays(isoDate: string, now: number): number | null {
  const t = new Date(isoDate).getTime()
  if (!Number.isFinite(t)) return null
  return Math.max(0, Math.floor((now - t) / 86_400_000))
}

/**
 * Pick the newest usable close per symbol and judge its age.
 *
 * Takes rows in any order and sorts, rather than trusting a caller's ordering:
 * a reversed series would otherwise silently initialize the whole book off the
 * OLDEST close in the window, which looks exactly like a correct number.
 */
export function resolveMarks(
  symbols: string[],
  closes: ObservedClose[],
  now: number = Date.now(),
  maxAgeDays: number = TEMPLATE_PRICE_MAX_AGE_DAYS,
): { marks: Map<string, ResolvedMark>; unresolved: UnresolvedSymbol[] } {
  const bySymbol = new Map<string, ObservedClose[]>()
  for (const row of closes) {
    if (!row?.symbol || !row.date) continue
    const list = bySymbol.get(row.symbol) ?? []
    list.push(row)
    bySymbol.set(row.symbol, list)
  }

  const marks = new Map<string, ResolvedMark>()
  const unresolved: UnresolvedSymbol[] = []

  for (const symbol of symbols) {
    const rows = bySymbol.get(symbol)
    if (!rows || rows.length === 0) {
      unresolved.push({ symbol, reason: 'no_observation' })
      continue
    }

    const newest = [...rows].sort((a, b) => String(b.date).localeCompare(String(a.date)))[0]
    const price = usableClose(newest.close)
    if (price == null) {
      unresolved.push({ symbol, reason: 'unusable_close', observedAt: String(newest.date) })
      continue
    }

    const ageDays = observationAgeDays(String(newest.date), now)
    if (ageDays == null) {
      unresolved.push({ symbol, reason: 'unusable_close', observedAt: String(newest.date) })
      continue
    }
    if (ageDays > maxAgeDays) {
      unresolved.push({
        symbol,
        reason: 'stale_observation',
        ageDays,
        observedAt: String(newest.date),
      })
      continue
    }

    marks.set(symbol, {
      symbol,
      price,
      observedAt: String(newest.date),
      ageDays,
      currency: newest.currency ?? null,
      adjustment: newest.priceBasis ?? null,
    })
  }

  return { marks, unresolved }
}

/**
 * Build the holding rows for a template, or fail naming every symbol that
 * could not be priced.
 *
 * All-or-nothing by design. A partial book is the failure mode that hides:
 * the operator sees the portfolio appear, the weights look plausible because
 * they are renormalized over what landed, and the absence is only discovered
 * later from a report.
 */
export function buildTemplateHoldings(input: {
  allocations: TemplateAllocation[]
  intendedTotalValue: number
  closes: ObservedClose[]
  snapshotDate: string
  now?: number
  maxAgeDays?: number
}): TemplateInitResult {
  const { allocations, intendedTotalValue, closes, snapshotDate } = input
  const now = input.now ?? Date.now()

  const symbols = allocations.map(a => a.symbol)
  const { marks, unresolved } = resolveMarks(symbols, closes, now, input.maxAgeDays)

  if (unresolved.length > 0) {
    return { ok: false, unresolved }
  }

  const rows: TemplateHoldingRow[] = []
  for (const alloc of allocations) {
    const mark = marks.get(alloc.symbol)!
    const dollars = intendedTotalValue * (alloc.weight_pct / 100)
    const shares = round(dollars / mark.price, SHARE_DP)
    rows.push({
      symbol: alloc.symbol,
      shares,
      price: mark.price,
      // Synthetic: the book is being initialized, not reporting a purchase.
      // Equal to the mark so unrealized P&L opens at zero rather than at an
      // invented gain or loss. The provenance says so in words.
      cost: mark.price,
      date: mark.observedAt,
    })
  }

  const observedDates = rows.map(r => r.date).sort((a, b) => a.localeCompare(b))
  const currencies = [...new Set([...marks.values()].map(m => m.currency))]
  const adjustments = [...new Set([...marks.values()].map(m => m.adjustment))]
  const realizedTotalValue = round(
    rows.reduce((s, r) => s + r.shares * r.price, 0),
    2,
  )

  const unknownCurrency = currencies.some(c => c == null)
  const unknownAdjustment = adjustments.some(a => a == null)

  const note = [
    `Initialized from template weights against resolved market observations.`,
    `Portfolio snapshot date ${snapshotDate}.`,
    `Market observations ${observedDates[0]} to ${observedDates[observedDates.length - 1]}.`,
    `Cost basis is SYNTHETIC: set equal to the observed close at initialization.`,
    `These positions were not purchased and this is not an acquisition cost.`,
    unknownCurrency
      ? `Currency not stated by the price source: UNKNOWN, not assumed.`
      : `Currency: ${currencies.filter(Boolean).join(', ')}.`,
    unknownAdjustment
      ? `Split and dividend adjustment basis not stated by the price source: UNKNOWN.`
      : `Adjustment basis: ${adjustments.filter(Boolean).join(', ')}.`,
  ].join(' ')

  return {
    ok: true,
    rows,
    provenance: {
      snapshotDate,
      observedFrom: observedDates[0],
      observedTo: observedDates[observedDates.length - 1],
      costBasis: 'synthetic_initialization',
      currencies,
      adjustments,
      intendedTotalValue,
      realizedTotalValue,
      note,
    },
  }
}

/** Row shape as `price_history_cache` returns it. */
interface CacheRow {
  symbol: string | null
  date: string | null
  close: number | string | null
  currency: string | null
  price_basis: string | null
}

/**
 * Read recent closes for a symbol list.
 *
 * Bounded by date rather than by row count: a plain `limit` over a multi-symbol
 * `in` filter lets one heavily-quoted symbol crowd every other symbol out of
 * the page, which would report the rest as having no observation at all.
 */
export async function fetchRecentCloses(
  client: {
    from: (table: string) => {
      select: (cols: string) => {
        in: (col: string, vals: string[]) => {
          gte: (col: string, value: string) => Promise<{ data: CacheRow[] | null; error: unknown }>
        }
      }
    }
  },
  symbols: string[],
  now: number = Date.now(),
  maxAgeDays: number = TEMPLATE_PRICE_MAX_AGE_DAYS,
): Promise<ObservedClose[]> {
  if (symbols.length === 0) return []
  const cutoff = new Date(now - maxAgeDays * 86_400_000).toISOString().slice(0, 10)
  const { data, error } = await client
    .from('price_history_cache')
    .select('symbol, date, close, currency, price_basis')
    .in('symbol', symbols)
    .gte('date', cutoff)

  // An error is not an absence. Returning [] here would report every symbol as
  // having no market observation, which reads as a data problem rather than as
  // the query failure it is.
  if (error) {
    throw new Error(
      `Could not read market observations for template initialization: ${
        (error as { message?: string })?.message ?? String(error)
      }`,
    )
  }

  const out: ObservedClose[] = []
  for (const row of data ?? []) {
    if (!row?.symbol || !row.date) continue
    out.push({
      symbol: String(row.symbol),
      close: Number(row.close),
      date: String(row.date),
      currency: row.currency ?? null,
      priceBasis: row.price_basis ?? null,
    })
  }
  return out
}

/** Operator-facing text for a failed initialization. Names every symbol. */
export function describeUnresolved(unresolved: UnresolvedSymbol[]): string {
  const parts = unresolved.map(u => {
    if (u.reason === 'stale_observation') {
      return `${u.symbol} (last observed ${u.observedAt}, ${u.ageDays} days old)`
    }
    if (u.reason === 'unusable_close') return `${u.symbol} (no usable close)`
    return `${u.symbol} (no market observation)`
  })
  return (
    `Cannot initialize this template: ${unresolved.length} symbol(s) have no ` +
    `recent market observation, so no verified price exists to build the book ` +
    `from. Nothing was written. ${parts.join(', ')}.`
  )
}
