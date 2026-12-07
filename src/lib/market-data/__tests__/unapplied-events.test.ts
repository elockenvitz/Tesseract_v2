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

  it('keeps the symbols it DID read when only some assets fail', async () => {
    // A partial failure must not discard good evidence, and must still say
    // the read was incomplete.
    rpc
      .mockResolvedValueOnce({ data: [VERIFIED_SPLIT], error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    const res = await fetchUnappliedEvents([
      { id: 'a1', symbol: 'BKNG' },
      { id: 'a2', symbol: 'MSFT' },
    ])
    expect([...res.symbols]).toEqual(['BKNG'])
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
    expect(rpc).toHaveBeenCalledWith('verified_unapplied_actions_for_asset', {
      p_asset_id: 'a1',
    })
  })

  it('never passes an organization id, so scoping stays server-side', async () => {
    // A caller-supplied org id is the shape that invites passing another
    // org's. The RPC derives the org from current_org_id() internally.
    rpc.mockResolvedValue({ data: [], error: null })
    await fetchUnappliedEvents([{ id: 'a1', symbol: 'AAPL' }])
    const args = rpc.mock.calls[0][1] as Record<string, unknown>
    expect(Object.keys(args)).toEqual(['p_asset_id'])
  })
})
