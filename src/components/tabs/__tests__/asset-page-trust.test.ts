import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * Increment 1 of Asset Page 2.0: the page may not assert what it has not read.
 *
 * Both defects here were invisible in review and invisible at runtime — one
 * failed a request and swallowed the error, the other turned a warning off by
 * declining to fetch. Neither had a test, and neither would have produced a
 * stack trace. So they are pinned against the source: these are 4,500-line
 * components that cannot be mounted affordably, and the thing worth guarding
 * is one expression in each.
 *
 * Every assertion runs on COMMENT-STRIPPED text. Without that, the long
 * explanations now sitting above both fixes would satisfy the gate on their
 * own, and this file would guard nothing.
 */

const SRC = resolve(__dirname, '../../..')
const codeOf = (s: string) =>
  s.split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')

const ASSET_TAB = codeOf(readFileSync(resolve(SRC, 'components/tabs/AssetTab.tsx'), 'utf8'))
const HISTORY = codeOf(
  readFileSync(resolve(SRC, 'components/contributions/ThesisHistoryView.tsx'), 'utf8'),
)

/*
 * The quote query's ANCHOR has now changed twice, and its invariant never has.
 *
 * The key was `['stock-quote', asset.symbol]`, then `quoteQueryKey(asset
 * .symbol)` when three components were unified onto one cache entry, and is
 * now `quoteQueryKey(asset.symbol, marketDataProvider)` because the provider
 * has to be part of the key — without it, an entitled session and an
 * unentitled one in the same browser tab share one entry, and the second
 * reads the first one's licensed price with no request made.
 *
 * The two assertions below are unchanged across all three moves: the quote
 * must still be gated on a symbol and must still NOT be gated on holdings.
 *
 * The anchor is matched loosely on purpose — `quoteQueryKey\(asset\.symbol`
 * with no closing paren — so adding a further argument moves it again without
 * silencing the guard. The empty-anchor check at the end of this block is
 * what made the second move fail loudly rather than go quiet, which is
 * exactly what it did.
 */
const QUOTE_QUERY = /queryKey: quoteQueryKey\(asset\.symbol[\s\S]{0,700}?\}\)/
describe('a price is fetched for every security, held or not', () => {
  /** THE regression. */
  it('does not gate the quote on owning the asset', () => {
    /*
     * `enabled: !!asset.symbol && portfolioHoldings && portfolioHoldings.length > 0`
     * meant a research candidate had no price, so its upside rendered blank
     * and its rating-vs-EV divergence warning was suppressed — on precisely
     * the assets nobody holds yet.
     */
    const quoteQuery = QUOTE_QUERY.exec(ASSET_TAB)?.[0] ?? ''
    expect(quoteQuery, 'the stock-quote query should still exist').toContain('enabled')
    expect(quoteQuery).not.toMatch(/portfolioHoldings/)
    expect(quoteQuery).toMatch(/enabled:\s*!!asset\.symbol\s*,/)
  })

  it('still declines to fetch without a symbol', () => {
    // The one real precondition: there is nothing to ask a provider for.
    const quoteQuery = QUOTE_QUERY.exec(ASSET_TAB)?.[0] ?? ''
    expect(quoteQuery).toMatch(/!!asset\.symbol/)
  })

  it('finds the query at all, so the two assertions above cannot go vacuous', () => {
    /*
     * The failure mode this closes: `.exec(...)?.[0] ?? ''` yields an empty
     * string when the anchor stops matching, and `expect('')` satisfies both
     * `.not.toMatch(/portfolioHoldings/)` and `.toContain` never runs — so a
     * renamed query key would turn the guard off silently instead of failing.
     * That has now happened twice — when the key moved to `quoteQueryKey`,
     * and again when the provider was added to it — and both times this is
     * the assertion that said so.
     */
    const quoteQuery = QUOTE_QUERY.exec(ASSET_TAB)?.[0] ?? ''
    expect(quoteQuery, 'the quote query anchor no longer matches AssetTab').not.toBe('')
    expect(quoteQuery.length).toBeGreaterThan(40)
    /*
     * The fetch is still a real provider call, not a placeholder.
     *
     * It was `financialDataService.getQuote` directly; it is now
     * `fetchRoutedQuote`, which calls exactly that for every user who is not
     * entitled to EODHD. The invariant is "a real provider answers this",
     * and the routing layer is where the provider is now chosen.
     */
    expect(quoteQuery).toContain('fetchRoutedQuote')
  })
})

describe('the thesis history does not read an abandoned table', () => {
  /** THE regression. */
  it('no longer selects a column that does not exist', () => {
    // `price_targets` has `price`, not `target_price` (types/database.ts:725).
    // The request was rejected and the error swallowed, so the timeline
    // rendered with no price-target events and said nothing about it.
    expect(HISTORY).not.toMatch(/target_price/)
  })

  it('does not query the legacy ladder table at all', () => {
    /*
     * Renaming the column would have been worse than leaving it broken:
     * `price_targets` has no writers (its only two are callerless, at
     * AssetTab.tsx:1645 and :1660), so a working query would render a frozen
     * snapshot of targets nobody maintains, in a view called History.
     */
    expect(HISTORY).not.toMatch(/from\('price_targets'\)/)
  })

  it('leaves no loop over a permanently empty array', () => {
    // Dead consumers outlive the query that fed them and read as live code.
    expect(HISTORY).not.toMatch(/priceTargetHistory/)
  })
})

describe('the capital bar strikes every figure at one price', () => {
  /*
   * Net Exposure summed `shares * (currentPrice || held)` — the live quote —
   * while the weight beside it was `(shares * held) / ptotal`, a book price
   * over a book-priced NAV. Two tiles from one array described different
   * portfolios, and a reader could divide the two visible columns of a
   * Current Exposure row and not recover the percentage printed next to them.
   *
   * The denominator (`portfolioTotals`) is never repriced, so the fix is to
   * strike both sides at the book price rather than reprice the numerator —
   * `useAssetLiveWeights.ts:34-37`: "repricing only the numerator against a
   * stale denominator is worse than leaving both stale."
   */
  /* The block is guarded on the mode now — Work and History share it,
     because History's capital bar needs the holdings arithmetic. */
  const bar = /activeMode === 'work' \|\| activeMode === 'history'[\s\S]{0,1600}?holdingMetrics\.reduce/
    .exec(ASSET_TAB)?.[0] ?? ''

  it('finds the capital bar', () => {
    expect(bar, 'the decisions sub-page block should be locatable').toContain('holdingMetrics')
  })

  it('does not mix a live quote into market value', () => {
    expect(bar).not.toMatch(/currentPrice\s*\|\|\s*held/)
  })

  it('uses the same price in the numerator and the weight', () => {
    /*
     * Both sides now come out of ONE book, which is a stronger form of the
     * same property: `exposureIn` returns `weightPct` and `marketValue` from
     * a single `buildBook` reduction, so there is no second denominator to
     * disagree with.
     *
     * This used to pin the literal expression
     * `(shares * held) / ptotal * 100`, which is how the snapshot-mixing
     * defect survived — that expression was present and correct about price
     * basis while being wrong about WHICH BOOK the denominator came from.
     * See src/lib/holdings/__tests__/asset-page-weight-snapshot.test.ts for
     * the arithmetic; this only holds the component to reading one source.
     */
    expect(bar).toMatch(/weight:\s*exposure\?\.weightPct/)
    expect(bar).toMatch(/mktVal:\s*exposure\?\.marketValue/)
    // And no separately-fetched total survives anywhere on the page.
    expect(ASSET_TAB).not.toContain('portfolioTotals?.[')
  })

  it('prices the Current Exposure row the same way', () => {
    expect(ASSET_TAB).not.toMatch(/const currentValue = shares \* \(currentPrice \|\| held\)/)
    expect(ASSET_TAB).toMatch(/const currentValue = shares \* held/)
  })

  it('does not gate a book-priced exposure on having a quote', () => {
    // The old gate rendered an active-styled em-dash while a perfectly good
    // book-priced exposure was available.
    expect(ASSET_TAB).not.toMatch(/netExposure > 0 && currentPrice > 0/)
  })

  it('still reads the newest row per portfolio, not every upload', () => {
    /*
     * The documented holdings-collapse class: `portfolio_holdings` is dated,
     * so a book uploaded three times otherwise appears three times.
     *
     * `latestSnapshotRows` is deliberately gone. It reduced to the
     * portfolio's newest snapshot DATE while the numerator reduced to the
     * newest row PER ASSET, and dividing one by the other is the 190.91%
     * defect. `buildBook` runs `currentRows` and then sums exactly the rows
     * it kept, so one reduction serves both sides.
     * `scripts/holdings-collapse-audit.mjs` recognises both as satisfying the
     * collapse invariant and records why they are not interchangeable.
     */
    expect(ASSET_TAB).toMatch(/currentRows\(/)
    expect(ASSET_TAB).toMatch(/buildBook\(portfolioId/)
    expect(ASSET_TAB).not.toMatch(/latestSnapshotRows\(/)
  })
})

describe('the legacy ladder table keeps no live writer', () => {
  it('is written only from code with no callers, pending removal', () => {
    /*
     * Not a fix — a tripwire. `handlePriceTargetSave` and the two mutations
     * it reaches are callerless today, so the legacy table is inert. If a
     * future change wires a button to them, the second ladder becomes live
     * again and an asset's targets acquire two incompatible homes. This
     * fails if that happens, and the fix is to delete them, not to adjust
     * this number.
     */
    const writers = ASSET_TAB.match(/from\('price_targets'\)/g) ?? []
    expect(writers.length).toBeLessThanOrEqual(3)
    expect(ASSET_TAB.match(/handlePriceTargetSave/g) ?? []).toHaveLength(1)
  })
})

describe('a figure says which price struck it', () => {
  /*
   * Found by reading the History tab against staging as Emily Thompson.
   * NVDA showed, on one screen, about four inches apart:
   *
   *   Net Exposure   $18,905,213     captioned "at book price"
   *   Mkt Val        $25,592,089.50  in a column headed "Mkt Val"
   *
   * 137,223 shares. The first is that times $137.77, the latest close. The
   * second is that times $186.50, the book price. So the figure captioned
   * "book" was the market one and the column headed "market" was the book
   * one -- each labelled as the other, 35% apart, on one position.
   *
   * Neither NUMBER was wrong, and neither is changed. `exposureIn` is
   * documented as "the one accessor all three exposure surfaces read, so
   * ... cannot drift apart again", and the table cell deliberately does not
   * use it, because its value has to agree with the weight beside it, which
   * is struck against the same book. Both choices are right. The captions
   * were what lied.
   *
   * Pinned against comment-stripped source for the reason this whole file
   * exists: AssetTab is ~6,600 lines and cannot be mounted affordably.
   */
  it('does not caption the net exposure as book-priced unconditionally', () => {
    /* The literal must no longer stand alone -- it is now one arm of a
       conditional on what actually priced the sum. */
    expect(ASSET_TAB).toMatch(/netExposureFromBook/)
    expect(ASSET_TAB).toMatch(/netExposureFromBook \? 'at book price' : 'at latest close'/)
    expect(
      ASSET_TAB.match(/sub: 'at book price'/g) ?? [],
      'an unconditional "at book price" caption is the defect this guards',
    ).toHaveLength(0)
  })

  it('derives the caption from which source priced the holding', () => {
    /* `fromBook` must be read off the accessor's own result, not guessed
       from whether a quote happens to be in scope. */
    expect(ASSET_TAB).toMatch(/fromBook: exposure\?\.marketValue == null/)
  })

  it('does not call the book-priced column a market value', () => {
    /* The cell is `shares * held` where `held` is the book price. Calling
       that column "Mkt Val" beside a close-priced tile is the defect. */
    expect(
      ASSET_TAB.match(/>Mkt Val</g) ?? [],
      'the book-priced column must not be headed "Mkt Val"',
    ).toHaveLength(0)
    expect(ASSET_TAB).toMatch(/>Book Val</)
  })

  it('still strikes the two figures from their different, deliberate sources', () => {
    /* The point is the labels, not the arithmetic. If either expression
       below disappears the fix has turned into a valuation change, which
       is a different decision and not this one. */
    expect(ASSET_TAB).toMatch(/exposure\?\.marketValue \?\?/)
    expect(ASSET_TAB).toMatch(/const currentValue = shares \* held/)
  })
})
