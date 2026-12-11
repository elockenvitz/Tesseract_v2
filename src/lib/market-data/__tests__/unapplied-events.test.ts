/*
 * The bridge from the corporate action registry to the valuation authority.
 *
 * These assertions exist because the seam has a counter-intuitive failure
 * mode that must stay counter-intuitive on purpose: a failed read returns an
 * EMPTY set, so nothing is blocked. Getting that backwards would turn a
 * transient network error into "no position in this book has a value", which
 * reads to a user as a total outage of the product's core number.
 *
 * `ok: false` is what carries the failure instead, and the test that matters
 * most is that an empty-because-failed result is distinguishable from an
 * empty-because-nothing-outstanding one. `data || []` once made a failed read
 * look like an empty firm in this codebase; this is the same trap.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
vi.mock('../../supabase', () => ({
  supabase: { rpc: (...args: unknown[]) => rpc(...args) },
}))

const { fetchUnappliedEvents } = await import('../unapplied-events')

const VERIFIED_SPLIT = {
  // The batched RPC returns asset_id so a row can find its symbol. A fixture
  // without it would pass the shape check and route nowhere, which is the
  // failure this column exists to prevent.
  asset_id: 'a1',
  corporate_action_id: 'ca-1',
  action_type: 'forward_split',
  effective_date: '2026-04-02',
  ratio_numerator: 25,
  ratio_denominator: 1,
}

beforeEach(() => {
  rpc.mockReset()
})

describe('the happy path', () => {
  it('returns the symbol of an asset with a verified unapplied split', async () => {
    rpc.mockResolvedValue({ data: [VERIFIED_SPLIT], error: null })
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'BKNG' }])
    expect(res.ok).toBe(true)
    expect([...res.symbols]).toEqual(['BKNG'])
    expect(res.bySymbol.get('BKNG')?.[0].ratioNumerator).toBe(25)
    expect(res.bySymbol.get('BKNG')?.[0].ratioDenominator).toBe(1)
  })

  it('keeps the ratio as an exact fraction, not a decimal', async () => {
    // 25/1, never 25.0. A float ratio on a share count produces 545.9999999
    // shares, which is the whole reason the registry stores two integers.
    rpc.mockResolvedValue({ data: [VERIFIED_SPLIT], error: null })
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'BKNG' }])
    const ev = res.bySymbol.get('BKNG')![0]
    expect(Number.isInteger(ev.ratioNumerator)).toBe(true)
    expect(Number.isInteger(ev.ratioDenominator)).toBe(true)
  })

  it('uppercases and trims the symbol, matching what markFor looks up', async () => {
    rpc.mockResolvedValue({ data: [VERIFIED_SPLIT], error: null })
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: '  bkng ' }])
    expect([...res.symbols]).toEqual(['BKNG'])
  })
})

describe('an empty result is not the same as a failure', () => {
  it('reports ok WITH an empty set when nothing is outstanding', async () => {
    rpc.mockResolvedValue({ data: [], error: null })
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'AAPL' }])
    expect(res.symbols.size).toBe(0)
    // THE distinction. Empty and fine.
    expect(res.ok).toBe(true)
  })

  it('reports NOT ok with an empty set when the read fails', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'network' } })
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'AAPL' }])
    expect(res.symbols.size).toBe(0)
    // Empty and NOT fine. A caller must be able to tell these apart before
    // telling a user "no corporate action is outstanding".
    expect(res.ok).toBe(false)
  })

  it('does NOT block anything when the read fails', async () => {
    /*
     * The deliberate asymmetry, asserted so nobody "fixes" it into
     * fail-closed later.
     *
     * A false empty mis-values the few positions with a genuine unapplied
     * event -- today zero, since corporate_actions has no rows. A false
     * non-empty refuses to value positions that are fine, which on a
     * transient error is every position in the book.
     */
    rpc.mockResolvedValue({ data: null, error: { message: 'timeout' } })
    const res = await fetchUnappliedEvents([
      { id: 'a1', symbol: 'AAPL' },
      { id: 'a2', symbol: 'MSFT' },
    ])
    expect([...res.symbols]).toEqual([])
    expect(res.ok).toBe(false)
  })

  it('keeps the rows it DID understand when one cannot be routed', async () => {
    /*
     * This replaces a per-asset partial-failure case, and the property it
     * guards survived the change: good evidence is kept, and the read still
     * reports itself incomplete.
     *
     * With one call there is no longer a per-asset failure to have. What is
     * left is a row that cannot be attributed -- an asset_id that was not
     * asked for. That row is DROPPED rather than guessed at, because
     * attributing a split to the wrong listing is worse than not knowing
     * about it, and `ok` goes false so a caller cannot read the remainder as
     * the whole answer.
     */
    rpc.mockResolvedValue({
      data: [VERIFIED_SPLIT, { ...VERIFIED_SPLIT, asset_id: 'not-asked-for' }],
      error: null,
    })
    const res = await fetchUnappliedEvents([
      { id: 'a1', symbol: 'BKNG' },
      { id: 'a2', symbol: 'MSFT' },
    ])
    expect([...res.symbols]).toEqual(['BKNG'])
    expect(res.ok).toBe(false)
  })

  it('treats a non-array body as a failure, not as an empty answer', async () => {
    // `data || []` turning a broken read into "nothing outstanding" is a
    // recorded defect in this codebase. Refused explicitly.
    rpc.mockResolvedValue({ data: null, error: null })
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'AAPL' }])
    expect(res.symbols.size).toBe(0)
    expect(res.ok).toBe(false)
  })

  it('reports NOT ok for EVERY asset when the single call fails', async () => {
    /*
     * The honest consequence of batching, asserted so it is not mistaken for
     * a regression later.
     *
     * Per-asset, a failure marked the book incomplete for the assets whose
     * own call failed. One call means a failure says nothing is known about
     * any of them -- and a partial answer is the one thing that must not be
     * invented. Nothing is BLOCKED either way: the set stays empty.
     */
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    const res = await fetchUnappliedEvents([
      { id: 'a1', symbol: 'BKNG' },
      { id: 'a2', symbol: 'MSFT' },
      { id: 'a3', symbol: 'NOW' },
    ])
    expect([...res.symbols]).toEqual([])
    expect(res.bySymbol.size).toBe(0)
    expect(res.ok).toBe(false)
  })
})

describe('it does not call out when there is nothing to ask about', () => {
  it('returns an ok empty result for no assets, without an RPC', async () => {
    const res = await fetchUnappliedEvents([])
    expect(res.ok).toBe(true)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('skips assets with no symbol rather than querying for them', async () => {
    rpc.mockResolvedValue({ data: [], error: null })
    await fetchUnappliedEvents([
      { id: 'a1', symbol: null },
      { id: 'a2', symbol: '   ' },
    ])
    expect(rpc).not.toHaveBeenCalled()
  })

  it('skips an asset with no id, which cannot be scoped', async () => {
    rpc.mockResolvedValue({ data: [], error: null })
    await fetchUnappliedEvents([{ id: '', symbol: 'AAPL' }])
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('it asks the registry, not the price cache', () => {
  it('calls the verified-only RPC with the asset id', async () => {
    /*
     * The non-vacuity assertion for the "suspected is never returned" claim.
     *
     * This module cannot itself filter by verification status -- the RPC
     * does, and a verified row is impossible without evidence. So the
     * property worth asserting here is that it calls THAT function and not
     * some broader read it could filter wrongly.
     */
    rpc.mockResolvedValue({ data: [], error: null })
    await fetchUnappliedEvents([{ id: 'a1', symbol: 'AAPL' }])
    expect(rpc).toHaveBeenCalledWith('verified_unapplied_actions_for_assets', {
      p_asset_ids: ['a1'],
    })
  })

  it('never passes an organization id, so scoping stays server-side', async () => {
    // A caller-supplied org id is the shape that invites passing another
    // org's. The RPC derives the org from current_org_id() internally, and
    // batching does not change that: arity is not authorization.
    rpc.mockResolvedValue({ data: [], error: null })
    await fetchUnappliedEvents([{ id: 'a1', symbol: 'AAPL' }])
    const args = rpc.mock.calls[0][1] as Record<string, unknown>
    expect(Object.keys(args)).toEqual(['p_asset_ids'])
  })

  it('asks ONCE for many assets, not once per asset', async () => {
    /*
     * The reason the safeguard could be connected at all.
     *
     * Per asset, the largest production book (149 symbols) meant up to 149
     * round trips per book build, on a dashboard already measured at 377
     * requests. This asserts the cost property directly -- a count, not a
     * comment -- because a comment claiming "batched" is what a later
     * refactor back to a loop would leave untouched.
     */
    rpc.mockResolvedValue({ data: [], error: null })
    const many = Array.from({ length: 149 }, (_, i) => ({
      id: `a${i}`,
      symbol: `S${i}`,
    }))
    await fetchUnappliedEvents(many)
    expect(rpc).toHaveBeenCalledTimes(1)
    const args = rpc.mock.calls[0][1] as { p_asset_ids: string[] }
    expect(args.p_asset_ids).toHaveLength(149)
  })

  it('de-duplicates assets so one listing is not asked about twice', async () => {
    rpc.mockResolvedValue({ data: [], error: null })
    await fetchUnappliedEvents([
      { id: 'a1', symbol: 'AAPL' },
      { id: 'a1', symbol: 'AAPL' },
    ])
    const args = rpc.mock.calls[0][1] as { p_asset_ids: string[] }
    expect(args.p_asset_ids).toEqual(['a1'])
  })
})

describe('a THROWN failure, not a returned one', () => {
  /*
   * ── The gap these cover ───────────────────────────────────────────────
   *
   * Everything above drives the `{ data, error }` shape. A rejected promise
   * is a DIFFERENT failure and was not handled: a transport error, an
   * offline client or an absent method rejects rather than resolving with
   * an error field.
   *
   * It stopped being academic when this function gained a caller on a trade
   * commit path. The exception propagated out of the corporate-action check
   * and surfaced as an opaque TypeError, so a failed registry read became a
   * broken Execute button rather than a clean "nothing is known".
   *
   * Same class as the recorded `PostgrestBuilder` defect in this codebase,
   * where a missing rejection path cost a false 500 on holdings ingestion.
   */
  it('reports ok false instead of propagating the exception', async () => {
    rpc.mockRejectedValue(new Error('network down'))
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'BKNG' }])
    expect(res.ok).toBe(false)
  })

  it('reports an empty set, so nothing is wrongly blocked', async () => {
    rpc.mockRejectedValue(new Error('network down'))
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'BKNG' }])
    expect(res.symbols.size).toBe(0)
    expect(res.bySymbol.size).toBe(0)
  })

  it('survives a non-Error throw', async () => {
    // A rejection carrying a bare string is what some transport layers
    // actually do, and reading `.message` off it yields undefined.
    rpc.mockRejectedValue('offline')
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'BKNG' }])
    expect(res.ok).toBe(false)
  })

  it('survives the method being absent entirely', async () => {
    /*
     * The exact shape that broke two Trade Lab suites: a client with no
     * `rpc` at all, which is also what a partially initialised client looks
     * like.
     */
    rpc.mockImplementation(() => {
      throw new TypeError('registry.rpc is not a function')
    })
    const res = await fetchUnappliedEvents([{ id: 'a1', symbol: 'BKNG' }])
    expect(res.ok).toBe(false)
  })
})
