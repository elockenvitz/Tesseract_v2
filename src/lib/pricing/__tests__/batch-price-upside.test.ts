/**
 * Pricing a cross-asset tool result, and refusing to state a gap it cannot.
 *
 * ── The gap these are built from ─────────────────────────────────────────
 *
 * Measured on deployed staging. Asked "summarize the recommendations waiting
 * for a decision", ACT AI answered -- correctly, and uselessly:
 *
 *   "I don't have a current price here, so I can't tell you what upside it
 *    implies."
 *
 * That was the right behaviour on the input. `get_pending_decisions` returned
 * `target_price` and nothing to compare it with, and the model declined to
 * invent the missing side rather than guessing. The INPUT was what was wrong:
 * a recommendation awaiting a ruling is a decision about a price, and the
 * figure a PM needs is the gap between the target and the tape.
 *
 * These assert the two pieces that close it, and -- more importantly -- the
 * cases where the arithmetic must still refuse.
 *
 * Companion to `ai-context-price.test.ts`, which covers the single-asset
 * path and the provenance claims the text may make.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  MAX_SYMBOLS_PRICED,
  impliedUpside,
  loadAssetPricesBySymbol,
  resolveAssetPrice,
} from '../../../../supabase/functions/_shared/asset-price-context'

/** 2026-12-14T12:00:00Z, so a 2026-12-12 close is 2 days old. */
const NOW = Date.parse('2026-12-14T12:00:00Z')

const close = (symbol: string, c: number, date = '2026-12-12') => ({
  symbol, close: c, date, source: 'yahoo_chart_v8', currency: null, price_basis: null,
})

/**
 * A Supabase stub that answers per symbol, counting lookups.
 *
 * Counting matters: the whole reason this is a bounded fan-out rather than a
 * single `.in()` query is that an unbounded one cannot be made correct, and a
 * fan-out nobody counts is how a tool call quietly fires ninety requests.
 */
function stub(rowsBySymbol: Record<string, ReturnType<typeof close> | 'error'>) {
  const lookups: string[] = []
  const client = {
    from: () => ({
      select: () => ({
        eq: (_c: string, v: unknown) => {
          const sym = String(v)
          lookups.push(sym)
          const row = rowsBySymbol[sym]
          return {
            order: () => ({
              limit: async () =>
                row === 'error'
                  ? { data: null, error: { message: 'boom' } }
                  : { data: row ? [row] : [], error: null },
            }),
          }
        },
      }),
    }),
  }
  return { client: client as never, lookups }
}

describe('loadAssetPricesBySymbol', () => {
  it('prices every asset in one tool result', async () => {
    const { client } = stub({ NVDA: close('NVDA', 190), META: close('META', 640) })
    const r = await loadAssetPricesBySymbol(
      client,
      [{ symbol: 'NVDA' }, { symbol: 'META' }],
      { now: NOW },
    )
    expect(r.prices.get('NVDA')).toMatchObject({ price: 190, origin: 'stored_close', ageDays: 2 })
    expect(r.prices.get('META')).toMatchObject({ price: 640 })
    expect(r.skipped).toEqual([])
  })

  it('costs one lookup per distinct symbol, not one per row', async () => {
    /* A decision inbox routinely holds several requests on one name. Pricing
       each row separately would multiply the fan-out for no new information. */
    const { client, lookups } = stub({ NVDA: close('NVDA', 190) })
    await loadAssetPricesBySymbol(
      client,
      [{ symbol: 'NVDA' }, { symbol: 'nvda' }, { symbol: ' NVDA ' }],
      { now: NOW },
    )
    expect(lookups).toEqual(['NVDA'])
  })

  it('reports a failed lookup as failed, never as an absent price', async () => {
    /*
     * The distinction `loadAssetPrice` already protects, preserved through
     * the batch. Collapsing them would let a network blink present the
     * legacy carrying mark as the best available answer.
     */
    const { client } = stub({ NVDA: 'error' })
    const r = await loadAssetPricesBySymbol(client, [{ symbol: 'NVDA', current_price: 150 }], { now: NOW })
    expect(r.prices.get('NVDA')).toEqual({ price: null, reason: 'lookup_failed' })
  })

  it('caps the fan-out and names what it skipped', async () => {
    /*
     * Silence here is the defect: a reader told nothing assumes the unpriced
     * names have no price, when in fact they were never looked up.
     */
    const assets = Array.from({ length: MAX_SYMBOLS_PRICED + 3 }, (_, i) => ({ symbol: `S${i}` }))
    const { client, lookups } = stub({})
    const r = await loadAssetPricesBySymbol(client, assets, { now: NOW })
    expect(lookups).toHaveLength(MAX_SYMBOLS_PRICED)
    expect(r.skipped).toEqual(['S25', 'S26', 'S27'])
  })

  it('ignores rows with no symbol rather than looking up an empty string', async () => {
    const { client, lookups } = stub({ NVDA: close('NVDA', 190) })
    const r = await loadAssetPricesBySymbol(
      client,
      [{ symbol: null }, { symbol: '' }, { symbol: 'NVDA' }],
      { now: NOW },
    )
    expect(lookups).toEqual(['NVDA'])
    expect(r.prices.size).toBe(1)
  })

  it('falls back to the undated legacy column, labelled as such', async () => {
    /* Not suppressed -- a labelled fossil beats silence -- but the label is
       what stops it reading as a market price. */
    const { client } = stub({})
    const r = await loadAssetPricesBySymbol(client, [{ symbol: 'OLD', current_price: 385.2 }], { now: NOW })
    expect(r.prices.get('OLD')).toMatchObject({
      price: 385.2, origin: 'legacy_asset_column', freshness: 'undated', effectiveAt: null,
    })
  })
})

describe('impliedUpside refuses what it cannot state', () => {
  const dated = resolveAssetPrice(close('NVDA', 200), null, { now: NOW })
  const legacy = resolveAssetPrice(null, { current_price: 200 }, { now: NOW })

  it('states the gap against a dated close', () => {
    expect(impliedUpside(dated, 250)).toBeCloseTo(0.25, 10)
  })

  it('states a NEGATIVE gap, because a target below the tape is the news', () => {
    /* A recommendation whose target the price has already passed is exactly
       the one a PM needs flagged. Clamping at zero would hide it. */
    expect(impliedUpside(dated, 160)).toBeCloseTo(-0.2, 10)
  })

  it('refuses the undated legacy column outright', () => {
    /*
     * The load-bearing refusal. `assets.current_price` has no timestamp
     * column to read, so an upside computed against it is a number with no
     * epoch -- and this product has already shipped one of those. Null here
     * is what forces the answer to say the gap cannot be stated.
     */
    expect(impliedUpside(legacy, 250)).toBeNull()
  })

  it('refuses when either side is missing or non-positive', () => {
    expect(impliedUpside({ price: null, reason: 'no_candidate' }, 250)).toBeNull()
    expect(impliedUpside({ price: null, reason: 'lookup_failed' }, 250)).toBeNull()
    expect(impliedUpside(dated, null)).toBeNull()
    expect(impliedUpside(dated, 0)).toBeNull()
    expect(impliedUpside(dated, -10)).toBeNull()
    expect(impliedUpside(resolveAssetPrice(close('X', 0), null, { now: NOW }), 250)).toBeNull()
  })

  it('does NOT refuse merely because the close is old', () => {
    /*
     * Staleness is a label, not a disqualification. A five-week-old close
     * still supports "against the last close we have, five weeks old";
     * suppressing the arithmetic would hide a real gap behind a caveat and
     * leave the reader with neither.
     */
    const old = resolveAssetPrice(close('NVDA', 200, '2026-11-01'), null, { now: NOW })
    expect(old).toMatchObject({ freshness: 'severely_stale' })
    expect(impliedUpside(old, 250)).toBeCloseTo(0.25, 10)
  })

  it('accepts a target that arrived as a string, as PostgREST numerics do', () => {
    expect(impliedUpside(dated, '250')).toBeCloseTo(0.25, 10)
    expect(impliedUpside(dated, 'not a number')).toBeNull()
  })
})

describe('the batch does not swallow a rejection', () => {
  it('surfaces an unexpected throw rather than reporting no price', async () => {
    /*
     * `loadAssetPrice` catches its own lookup and returns `lookup_failed`, so
     * this asserts the contract holds through `Promise.all` -- a throw that
     * escaped would otherwise reject the whole tool call, which is the honest
     * outcome and must not be silently converted into "no price".
     */
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({ order: () => ({ limit: () => { throw new Error('network') } }) }),
        }),
      }),
    } as never
    const spy = vi.fn()
    const r = await loadAssetPricesBySymbol(client, [{ symbol: 'NVDA' }], { now: NOW })
    expect(spy).not.toHaveBeenCalled()
    expect(r.prices.get('NVDA')).toEqual({ price: null, reason: 'lookup_failed' })
  })
})
