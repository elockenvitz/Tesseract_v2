/**
 * Trade Lab's execute path refuses what the Decision Inbox refuses.
 *
 * ── Why this suite exists separately from the gate's own ─────────────────
 *
 * The rule is tested in `corporate-action-gate.test.ts`. What is tested here
 * is that Trade Lab actually ASKS, with the right facts, and that it asks
 * before it writes.
 *
 * Two properties matter more than the rest, because both have failed in this
 * codebase before:
 *
 * 1. **It reads the whole book, not only the traded assets.** The case the
 *    gate exists for is a holding that is NOT being traded: ROKU's unapplied
 *    action makes the book total a partial sum, which invalidates the WEIGHT
 *    of every other trade in the batch. A registry read scoped to the
 *    variants would come back clean and let all of them through.
 *
 * 2. **Nothing is written when it refuses.** The batch row is inserted at
 *    the top of `executeSimVariants`, so a gate placed after it would leave
 *    an orphan batch behind on every refusal. Asserted by counting writes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

/*
 * Every table read and write, in order, so a refusal can be shown to have
 * written nothing rather than merely claimed to.
 */
const calls: Array<{ table: string; op: string }> = []

/** Which symbols the registry reports, and whether it answers at all. */
let registryState: { ok: boolean; symbols: string[] } = { ok: true, symbols: [] }

/** Asset ids and symbols the fake `portfolio_holdings` returns. */
let bookRows: Array<{ asset_id: string; assets: { symbol: string } }> = []

/*
 * The fake registry answers ONLY about the assets it was actually asked
 * about, exactly as the real RPC does.
 *
 * This detail is the difference between a real test and a decorative one. An
 * earlier version of this mock returned `registryState.symbols` whatever it
 * was passed, which made the "reads the whole book" assertions
 * unfalsifiable: narrowing the production read back to the traded variants
 * left all 15 tests green. The mock, not the code, was doing the work.
 */
vi.mock('../../market-data/unapplied-events', () => ({
  fetchUnappliedEvents: vi.fn(async (assets: ReadonlyArray<{ symbol: string | null }>) => {
    const asked = new Set(assets.map(a => (a.symbol ?? '').toUpperCase()).filter(Boolean))
    return {
      ok: registryState.ok,
      symbols: new Set(
        registryState.ok ? registryState.symbols.filter(s => asked.has(s)) : [],
      ),
      bySymbol: new Map(),
    }
  }),
}))

vi.mock('../../supabase', () => {
  const builder = (table: string) => {
    const chain: Record<string, unknown> = {}
    const self = () => chain
    for (const m of ['select', 'eq', 'in', 'order', 'limit', 'single', 'maybeSingle']) {
      chain[m] = vi.fn(() => {
        if (m === 'single' || m === 'maybeSingle') {
          return Promise.resolve({ data: null, error: null })
        }
        return self()
      })
    }
    // `select(...).eq(...)` is awaited directly on the holdings read, so the
    // chain itself has to be thenable.
    chain.then = (resolve: (v: unknown) => unknown) =>
      resolve({
        data: table === 'portfolio_holdings' ? bookRows : [],
        error: null,
      })
    for (const m of ['insert', 'update', 'upsert', 'delete']) {
      chain[m] = vi.fn(() => {
        calls.push({ table, op: m })
        return self()
      })
    }
    return chain
  }
  return {
    supabase: {
      from: vi.fn((table: string) => {
        calls.push({ table, op: 'from' })
        return builder(table)
      }),
    },
  }
})

const { assertCorporateActionAllowsExecution, CorporateActionReviewRequiredError } =
  await import('../execute-sim-variants-service')

const variant = (symbol: string, sizing: string, assetId = `a-${symbol}`) =>
  ({
    id: `v-${symbol}`,
    asset_id: assetId,
    portfolio_id: 'p1',
    sizing_input: sizing,
    asset: { symbol },
  }) as never

beforeEach(() => {
  calls.length = 0
  registryState = { ok: true, symbols: [] }
  bookRows = [
    { asset_id: 'a-AAPL', assets: { symbol: 'AAPL' } },
    { asset_id: 'a-ROKU', assets: { symbol: 'ROKU' } },
  ]
})

const run = (variants: unknown[]) =>
  assertCorporateActionAllowsExecution(variants as never, 'p1')

describe('a clean, verified book executes', () => {
  it('does not throw', async () => {
    await expect(run([variant('AAPL', '5')])).resolves.toBeUndefined()
  })

  it('writes nothing of its own', async () => {
    await run([variant('AAPL', '5')])
    expect(calls.filter(c => c.op !== 'from')).toEqual([])
  })
})

describe('the security being traded is affected', () => {
  beforeEach(() => { registryState = { ok: true, symbols: ['AAPL'] } })

  it('refuses, naming the security', async () => {
    await expect(run([variant('AAPL', '5')])).rejects.toThrow(
      /Refusing to execute AAPL: AAPL has a verified corporate action/,
    )
  })

  it('refuses a SHARE instruction too', async () => {
    await expect(run([variant('AAPL', '#500')])).rejects.toThrow(/Refusing to execute AAPL/)
  })

  it('writes nothing', async () => {
    await expect(run([variant('AAPL', '5')])).rejects.toThrow()
    expect(calls.filter(c => c.op !== 'from')).toEqual([])
  })
})

describe('a HELD but UNTRADED holding is affected', () => {
  /*
   * The property that a variant-scoped registry read would miss entirely,
   * and the reason this function reads `portfolio_holdings`.
   */
  beforeEach(() => { registryState = { ok: true, symbols: ['ROKU'] } })

  it('refuses a weight-based trade in a DIFFERENT security', async () => {
    await expect(run([variant('AAPL', '5')])).rejects.toThrow(
      /ROKU has a verified corporate action/,
    )
  })

  it('explains that the book total is a partial sum', async () => {
    await expect(run([variant('AAPL', '5')])).rejects.toThrow(/partial sum/)
  })

  it('ALLOWS a share-based trade in that security', async () => {
    // A share count does not divide by the book total, so the instruction is
    // independently valid. This is what keeps Trade Lab usable while a
    // reconciliation is outstanding.
    await expect(run([variant('AAPL', '#500')])).resolves.toBeUndefined()
  })

  it('reads the holdings table to find it', async () => {
    await expect(run([variant('AAPL', '5')])).rejects.toThrow()
    expect(calls.some(c => c.table === 'portfolio_holdings')).toBe(true)
  })
})

describe('only the LATEST holdings snapshot counts', () => {
  /*
   * ── Why this is not just tidiness ─────────────────────────────────────
   *
   * `portfolio_holdings` is a series of dated snapshots, so an unfiltered
   * read returns every date the portfolio has ever had. A position sold
   * three snapshots ago is still in those rows.
   *
   * Without the filter, a corporate action on a security the portfolio NO
   * LONGER HOLDS would block a trade. That is a false refusal on a real
   * commit path, and the kind that is very hard to diagnose from the
   * message: it names a symbol the PM cannot see in their book.
   *
   * The card-layout CI guard caught the unfiltered read. These assert the
   * behaviour rather than trusting that the guard stays green.
   */
  beforeEach(() => {
    registryState = { ok: true, symbols: ['ROKU'] }
    bookRows = [
      // Current snapshot: AAPL only. ROKU was sold.
      { asset_id: 'a-AAPL', assets: { symbol: 'AAPL' }, portfolio_id: 'p1', date: '2026-12-04' },
      // An older snapshot that still carries ROKU.
      { asset_id: 'a-ROKU', assets: { symbol: 'ROKU' }, portfolio_id: 'p1', date: '2026-11-20' },
      { asset_id: 'a-AAPL', assets: { symbol: 'AAPL' }, portfolio_id: 'p1', date: '2026-11-20' },
    ] as never
  })

  it('does NOT block on a holding that is only in an older snapshot', async () => {
    await expect(run([variant('AAPL', '5')])).resolves.toBeUndefined()
  })

  it('still blocks when the affected holding IS in the current snapshot', async () => {
    bookRows = [
      { asset_id: 'a-AAPL', assets: { symbol: 'AAPL' }, portfolio_id: 'p1', date: '2026-12-04' },
      { asset_id: 'a-ROKU', assets: { symbol: 'ROKU' }, portfolio_id: 'p1', date: '2026-12-04' },
    ] as never
    await expect(run([variant('AAPL', '5')])).rejects.toThrow(/ROKU/)
  })

  it('keeps undated rows when a portfolio has no dated rows at all', async () => {
    // Snapshots predating the date column must not empty the book, or the
    // gate would stop seeing affected holdings for older tenants.
    bookRows = [
      { asset_id: 'a-ROKU', assets: { symbol: 'ROKU' }, portfolio_id: 'p1' },
      { asset_id: 'a-AAPL', assets: { symbol: 'AAPL' }, portfolio_id: 'p1' },
    ] as never
    await expect(run([variant('AAPL', '5')])).rejects.toThrow(/ROKU/)
  })
})

describe('the registry could not be reached', () => {
  /*
   * ── Now consistent with the Decision Inbox ────────────────────────────
   *
   * This used to default to NOT blocking, because Trade Lab had no way to
   * ask a person anything and blocking would have turned Execute off
   * entirely while the registry was unreachable, which is today's state.
   *
   * Trade Lab now has a real review step, so the honest reading of "require
   * explicit review at commitment" is available: this refuses with a TYPED
   * error, the screen offers the review, and the PM's answer comes back as
   * `acknowledgedUnverified` on a second call.
   *
   * The error type is the load-bearing part. A screen that matched on the
   * message would start offering a review for every refusal the day someone
   * reworded a sentence, and the sentences live in the gate.
   */
  beforeEach(() => { registryState = { ok: false, symbols: [] } })

  it('blocks by default now that a review step exists', async () => {
    await expect(run([variant('AAPL', '5')])).rejects.toThrow(
      /verification is unavailable/,
    )
  })

  it('throws the REVIEWABLE error type, so the screen can offer the step', async () => {
    await expect(run([variant('AAPL', '5')])).rejects.toBeInstanceOf(
      CorporateActionReviewRequiredError,
    )
  })

  it('carries the decision on the error, so the prompt quotes the gate', async () => {
    const err = await run([variant('AAPL', '5')]).catch((e) => e)
    expect(err).toBeInstanceOf(CorporateActionReviewRequiredError)
    expect(err.decision.requiresReview).toBe(true)
    expect(err.decision.blockedReason).toMatch(/Nothing is confirmed either/)
  })

  it('writes nothing when it blocks', async () => {
    await expect(run([variant('AAPL', '5')])).rejects.toThrow()
    expect(calls.filter(c => c.op !== 'from')).toEqual([])
  })

  it('proceeds once a person has actually reviewed it', async () => {
    await expect(
      assertCorporateActionAllowsExecution([variant('AAPL', '5')] as never, 'p1', true),
    ).resolves.toBeUndefined()
  })

  it('can still be told not to block, for a caller with nobody to ask', async () => {
    await expect(
      assertCorporateActionAllowsExecution([variant('AAPL', '5')] as never, 'p1', false, false),
    ).resolves.toBeUndefined()
  })
})

describe('a review can never clear a refusal a person cannot settle', () => {
  /*
   * The property that keeps the review step from becoming an override. An
   * affected security and a short book total are FACTS: looking at them
   * does not make the share count right. Only the unverified case is an
   * uncertainty a PM is entitled to accept.
   *
   * If these ever start resolving, the review step has quietly become a
   * bypass button.
   */
  it('does not clear an affected traded security', async () => {
    registryState = { ok: true, symbols: ['AAPL'] }
    await expect(
      assertCorporateActionAllowsExecution([variant('AAPL', '5')] as never, 'p1', true),
    ).rejects.toThrow(/Refusing to execute AAPL/)
  })

  it('does not clear a weight-based execution against a short book total', async () => {
    registryState = { ok: true, symbols: ['ROKU'] }
    await expect(
      assertCorporateActionAllowsExecution([variant('AAPL', '5')] as never, 'p1', true),
    ).rejects.toThrow(/partial sum/)
  })

  it('throws a PLAIN error for those, so no review is offered', async () => {
    registryState = { ok: true, symbols: ['AAPL'] }
    const err = await run([variant('AAPL', '5')]).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(CorporateActionReviewRequiredError)
  })
})

describe('a batch is refused whole, not in part', () => {
  beforeEach(() => { registryState = { ok: true, symbols: ['AAPL'] } })

  it('refuses the batch when any one variant is blocked', async () => {
    /*
     * A batch is a single intent. Committing the clean half would leave the
     * PM working out which trades went through, which is harder to unwind
     * than refusing the lot.
     */
    await expect(
      run([variant('MSFT', '#100'), variant('AAPL', '5'), variant('NVDA', '#200')]),
    ).rejects.toThrow(/Refusing to execute AAPL/)
  })

  it('still writes nothing, even with executable variants present', async () => {
    await expect(
      run([variant('MSFT', '#100'), variant('AAPL', '5')]),
    ).rejects.toThrow()
    expect(calls.filter(c => c.op !== 'from')).toEqual([])
  })
})

describe('variants without a sizing instruction', () => {
  it('are skipped rather than refused, because the caller guards them', async () => {
    registryState = { ok: true, symbols: ['ROKU'] }
    await expect(run([variant('AAPL', '')])).resolves.toBeUndefined()
  })
})
