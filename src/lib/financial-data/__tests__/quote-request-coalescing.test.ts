import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import { financialDataService } from '../browser-client'

/**
 * Concurrent callers for the same symbol must produce ONE network request.
 *
 * ── The defect, as measured in the running app ────────────────────────────
 *
 * Deployed staging, 2026-12-13, one cold signed-in dashboard load:
 *
 *   170 data requests, of which 57 were EXACT duplicates (37%)
 *   worst offender `/.netlify/functions/quote`: 17, 15 and 6 calls
 *   for three symbols -- 38 wasted round trips
 *   the quote endpoint's own tail latency: ~1,365 ms
 *
 * Seventeen is not a retry loop. It is seventeen dashboard tiles independently
 * asking for the same symbol inside the same tick.
 *
 * `BrowserFinancialService` had a 5-minute freshness cache, and it was working
 * correctly -- it is simply the wrong tool for this. The cache is written
 * AFTER the network call resolves, so every caller arriving while the first
 * request is still in the air reads an empty cache, fires its own request, and
 * then writes the same entry. No cache TTL can fix that; what is missing is an
 * in-flight map holding the PROMISE.
 *
 * ── Why these tests are shaped this way ───────────────────────────────────
 *
 * The first test is the non-vacuity proof: it asserts the fetch count is 1 for
 * N concurrent callers. Delete the `inFlight` map from browser-client.ts and it
 * reports 5. It cannot pass for the wrong reason, because it also asserts all
 * five callers received the same price -- a dedupe that returned stale or
 * mismatched data to the later callers would be a correctness regression
 * dressed as a performance win.
 *
 * The rest hold the two properties that make request coalescing safe rather
 * than merely fast, and both are the usual ways it is got wrong:
 *
 *   - a FAILED flight must not be pinned in the map, or one transient network
 *     error becomes permanent for the life of the page,
 *   - two DIFFERENT symbols must not be collapsed into one another.
 */

const CHART = (price: number) => ({
  chart: {
    result: [
      {
        meta: {
          regularMarketPrice: price,
          chartPreviousClose: price - 1,
          previousClose: price - 1,
          regularMarketTime: Math.floor(Date.parse('2026-12-11T21:00:00Z') / 1000),
          currency: 'USD',
          exchangeTimezoneName: 'America/New_York',
          symbol: 'TEST',
        },
        timestamp: [Math.floor(Date.parse('2026-12-11T21:00:00Z') / 1000)],
        indicators: {
          quote: [
            { close: [price], open: [price], high: [price], low: [price], volume: [1000] },
          ],
        },
      },
    ],
  },
})

/** Resolves only when released, so every caller is genuinely concurrent. */
function gate() {
  let release!: () => void
  const opened = new Promise<void>((r) => {
    release = r
  })
  return { opened, release }
}

describe('getQuote request coalescing', () => {
  beforeEach(() => {
    financialDataService.clearCache()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    financialDataService.clearCache()
  })

  it('makes ONE request for five concurrent callers, and gives all five the same price', async () => {
    const { opened, release } = gate()
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1
        // Still in the air while the other four callers arrive. Without the
        // in-flight map this is where the other four requests are issued.
        await opened
        return { ok: true, status: 200, json: async () => CHART(123.45) } as unknown as Response
      }),
    )

    const pending = Promise.all([
      financialDataService.getQuote('AAPL'),
      financialDataService.getQuote('AAPL'),
      financialDataService.getQuote('aapl'),
      financialDataService.getQuote('AAPL'),
      financialDataService.getQuote('AAPL'),
    ])
    release()
    const quotes = await pending

    // The assertion that fails at 5 if the dedupe is removed.
    expect(calls).toBe(1)

    // And the assertion that stops this passing for the wrong reason: every
    // caller must get a real, identical quote, not null and not a stale one.
    expect(quotes.every((q) => q !== null)).toBe(true)
    expect(quotes.map((q) => q?.price)).toEqual([123.45, 123.45, 123.45, 123.45, 123.45])
  })

  it('normalises case, so AAPL and aapl are one flight and not two', async () => {
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1
        return { ok: true, status: 200, json: async () => CHART(50) } as unknown as Response
      }),
    )

    await Promise.all([financialDataService.getQuote('msft'), financialDataService.getQuote('MSFT')])
    expect(calls).toBe(1)
  })

  it('does NOT pin a failed flight, so a later call retries instead of inheriting the failure', async () => {
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1
        if (calls === 1) throw new Error('network down')
        return { ok: true, status: 200, json: async () => CHART(77) } as unknown as Response
      }),
    )

    // First flight fails on every provider and has nothing cached.
    const first = await financialDataService.getQuote('NVDA')
    expect(first).toBeNull()

    // The map must be empty again. If the rejected promise were still held,
    // this would return null forever and one blip would break the page until
    // reload -- strictly worse than the duplicate requests being fixed.
    const second = await financialDataService.getQuote('NVDA')
    expect(second?.price).toBe(77)
    expect(calls).toBeGreaterThan(1)
  })

  it('keeps different symbols separate, so coalescing never serves one symbol another price', async () => {
    const { opened, release } = gate()
    const seen: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        seen.push(url)
        await opened
        const price = url.includes('GOOGL') ? 268.85 : 11.11
        return { ok: true, status: 200, json: async () => CHART(price) } as unknown as Response
      }),
    )

    const pending = Promise.all([
      financialDataService.getQuote('GOOGL'),
      financialDataService.getQuote('ROKU'),
      financialDataService.getQuote('GOOGL'),
      financialDataService.getQuote('ROKU'),
    ])
    release()
    const [g1, r1, g2, r2] = await pending

    // Two flights for two symbols -- deduped within each, never across.
    expect(seen.length).toBe(2)
    expect(g1?.price).toBe(268.85)
    expect(g2?.price).toBe(268.85)
    expect(r1?.price).toBe(11.11)
    expect(r2?.price).toBe(11.11)
  })

  /*
   * This test exists because the suite above PASSED against a version of
   * `resolveQuote` whose catch block was broken.
   *
   * Splitting `getQuote` in two, the first attempt declared `const symbol =
   * upperSymbol` inside the `try`. A `const` there is not in scope in the
   * `catch`, so the handler referenced an undefined name and would have thrown
   * `ReferenceError: symbol is not defined` -- from inside the one block whose
   * entire job is to turn a provider failure into a null plus a cached
   * fallback. The type gate caught it as two runtime-critical diagnostics; the
   * tests did not, and the reason is worth keeping:
   *
   *   `fetchFromYahooFinance` and `fetchFromFinnhub` each catch their OWN
   *   errors, so a throwing `fetch` never reaches `resolveQuote`'s catch at
   *   all. Every test above went down the "both providers returned null" path,
   *   which is a different branch.
   *
   * So this one rejects the provider method itself, which is the only way into
   * that handler.
   */
  it('survives a provider that REJECTS, and still serves the expired cache', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, json: async () => CHART(42) }) as unknown as Response),
    )

    // Populate the cache through the normal path.
    const warm = await financialDataService.getQuote('BRK.B')
    expect(warm?.price).toBe(42)

    // Now make the provider throw rather than return null, which is the only
    // route into resolveQuote's own catch.
    const svc = financialDataService as unknown as {
      fetchFromYahooFinance: (s: string) => Promise<unknown>
      cache: Map<string, { data: { price: number }; timestamp: number }>
    }
    const spy = vi
      .spyOn(svc, 'fetchFromYahooFinance')
      .mockRejectedValue(new Error('provider blew up'))

    // Expire the cache entry so the fresh-cache short circuit cannot answer,
    // forcing the call through resolveQuote and into the catch.
    const entry = svc.cache.get('BRK.B')!
    entry.timestamp = Date.now() - 10 * 60 * 1000

    // Must not throw, and must hand back the expired-but-real price.
    const after = await financialDataService.getQuote('BRK.B')
    expect(after?.price).toBe(42)

    spy.mockRestore()
  })

  it('still serves a fresh cache hit without opening a flight at all', async () => {
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls += 1
        return { ok: true, status: 200, json: async () => CHART(99) } as unknown as Response
      }),
    )

    await financialDataService.getQuote('CAT')
    expect(calls).toBe(1)

    // Sequential, after the first flight settled: the freshness cache answers.
    await financialDataService.getQuote('CAT')
    await financialDataService.getQuote('CAT')
    expect(calls).toBe(1)
  })
})
