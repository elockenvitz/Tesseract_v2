/**
 * The pro-forma baseline total must come from the positions, never from the
 * snapshot's cached `total_market_value`.
 *
 * ── The defect ────────────────────────────────────────────────────────────
 *
 * `getProFormaBaseline` fetched the latest snapshot, fetched that snapshot's
 * positions, and then returned the snapshot's CACHED aggregate as the
 * baseline total -- ignoring the detail rows it was already holding.
 *
 * Measured on production 2026-12-11: of 32 portfolios that have any snapshot,
 * the latest snapshot of 14 of them carries a `total_market_value` that
 * disagrees with the sum of its own positions by more than a dollar. The
 * largest book claimed 250,001,554.45 against positions summing to
 * 246,251,520.58 -- a 1.5% error in the denominator a weight-to-shares
 * conversion divides by.
 *
 * What wrote those rows is NOT established here, and this suite does not
 * claim it. Ten of them claim the identical 33,625,507.07 across ten
 * different portfolios, which points at seeding. The verified claim is
 * narrower and sufficient: the column and the positions disagree, and the
 * function had both.
 *
 * ── Why these are behavioural and not a regex over the source ─────────────
 *
 * A source assertion here would pass against the broken version. The old code
 * read `snapshot.total_market_value`, the new code calls `sumLivePositions`,
 * and both are "a line that produces a total". The only assertion that can
 * tell them apart is one where the cache and the positions DISAGREE and the
 * returned number is checked -- which is the whole point of the fix.
 *
 * Proven non-vacuous by construction: in `disagrees with its own positions`
 * the mock serves a cached total of 999 against positions worth 300. The old
 * implementation returns 999 and the assertion fails.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

interface PositionRow {
  asset_id: string
  symbol: string
  shares: number
  price: number | null
  market_value: number | null
  weight_pct: number | null
  sector: string | null
}

/**
 * One mutable fixture the mock reads, so each case sets the world it needs.
 *
 * `cachedTotal` is served on the snapshot row. It should never influence the
 * result; it is here so a case can prove that by setting it to something the
 * positions do not sum to.
 */
const world: {
  holdingsSource: string
  snapshot: { id: string; snapshot_date: string; total_market_value: number | null } | null
  positions: PositionRow[]
  selectedSnapshotColumns: string | null
} = {
  holdingsSource: 'paper',
  snapshot: null,
  positions: [],
  selectedSnapshotColumns: null,
}

vi.mock('../../supabase', () => {
  const chain = (resolve: () => { data: unknown; error: null }) => {
    const builder: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'limit', 'in', 'is', 'not', 'neq']) {
      builder[m] = () => builder
    }
    builder.maybeSingle = async () => resolve()
    builder.single = async () => resolve()
    builder.then = (onOk: (v: unknown) => unknown) => Promise.resolve(resolve()).then(onOk)
    return builder
  }

  return {
    supabase: {
      from(table: string) {
        if (table === 'portfolios') {
          return chain(() => ({ data: { holdings_source: world.holdingsSource }, error: null }))
        }
        if (table === 'portfolio_holdings_snapshots') {
          const b = chain(() => ({ data: world.snapshot, error: null })) as Record<string, unknown>
          // Record what the service asked for, so a case can prove the cached
          // column is not even selected any more.
          b.select = (cols?: string) => {
            world.selectedSnapshotColumns = cols ?? ''
            return b
          }
          return b
        }
        if (table === 'portfolio_holdings_positions') {
          return chain(() => ({ data: world.positions, error: null }))
        }
        // Everything else is the L1 pending-commitment path, which these
        // cases do not exercise. An empty answer, not a throw: the service
        // reads several tables for L1 and naming them here would couple this
        // suite to that query shape.
        return chain(() => ({ data: [], error: null }))
      },
    },
  }
})

const pos = (symbol: string, marketValue: number | null): PositionRow => ({
  asset_id: `asset-${symbol}`,
  symbol,
  shares: 10,
  price: marketValue == null ? null : marketValue / 10,
  market_value: marketValue,
  weight_pct: null,
  sector: null,
})

async function baseline() {
  const mod = await import('../pro-forma-baseline-service')
  return mod.getProFormaBaseline('portfolio-1')
}

describe('pro-forma baseline total', () => {
  beforeEach(() => {
    world.holdingsSource = 'paper'
    world.snapshot = { id: 'snap-1', snapshot_date: '2026-12-10', total_market_value: null }
    world.positions = []
    world.selectedSnapshotColumns = null
  })

  it('sums the positions', async () => {
    world.positions = [pos('AAPL', 100), pos('MSFT', 200)]
    const r = await baseline()
    expect(r.total_market_value).toBe(300)
  })

  it('disagrees with its own positions and the POSITIONS win', async () => {
    /*
     * The case the fix exists for, and the one that fails against the old
     * implementation. 999 is the cached column; 300 is the truth.
     *
     * This is the production shape in miniature: the largest book's snapshot
     * claimed 250,001,554.45 while its positions summed to 246,251,520.58.
     */
    world.snapshot = { id: 'snap-1', snapshot_date: '2026-12-10', total_market_value: 999 }
    world.positions = [pos('AAPL', 100), pos('MSFT', 200)]
    const r = await baseline()
    expect(r.total_market_value).toBe(300)
    expect(r.total_market_value).not.toBe(999)
  })

  it('does not even select the cached column', async () => {
    world.positions = [pos('AAPL', 100)]
    await baseline()
    expect(world.selectedSnapshotColumns).not.toBeNull()
    expect(world.selectedSnapshotColumns).not.toMatch(/total_market_value/)
  })

  it('returns null, NOT zero, when no position has a known market value', async () => {
    /*
     * Zero asserts the book is worth nothing. A sizing surface dividing a
     * target weight by zero gets an infinity or a silent zero-share order;
     * dividing by null gets a type error or a visible "unknown", which is
     * recoverable. This repository has chosen null over zero in the same
     * situation before and the reasoning is the same.
     */
    world.positions = [pos('AAPL', null), pos('MSFT', null)]
    const r = await baseline()
    expect(r.total_market_value).toBeNull()
    expect(r.total_market_value).not.toBe(0)
  })

  it('returns null when the portfolio has no snapshot at all', async () => {
    world.snapshot = null
    world.positions = []
    const r = await baseline()
    expect(r.total_market_value).toBeNull()
    expect(r.snapshot_id).toBeNull()
    expect(r.live_positions).toEqual([])
  })

  it('counts the positions that DO have a value and ignores the ones that do not', async () => {
    /*
     * Partial beats absent. One unpriced line should not erase the value of
     * the thirty that are priced -- but the caller can tell, because
     * `live_positions` carries the null and is returned alongside.
     */
    world.positions = [pos('AAPL', 100), pos('MSFT', null), pos('NVDA', 50)]
    const r = await baseline()
    expect(r.total_market_value).toBe(150)
    expect(r.live_positions.filter(p => p.market_value == null)).toHaveLength(1)
  })

  it('sums a negative position rather than dropping it', async () => {
    // A short is a real position with a negative market value. Treating it as
    // absent would overstate the book.
    world.positions = [pos('AAPL', 100), pos('TSLA', -40)]
    const r = await baseline()
    expect(r.total_market_value).toBe(60)
  })
})
