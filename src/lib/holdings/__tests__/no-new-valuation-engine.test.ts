/*
 * STRUCTURAL GUARD: no seventh valuation engine.
 *
 * `cross-surface-valuation-agreement.test.ts` proves the six KNOWN surfaces
 * agree. It cannot prove anything about a surface nobody has thought of, and
 * that is how every one of these was found -- one at a time, by a person
 * noticing a wrong number:
 *
 *   #391  currentBook, usePortfolioLenses
 *   #393  weightHoldings (ACT AI)
 *   #398  the Trade Lab baseline
 *   today basisFromBook (recommendation sizing)
 *
 * Four separate fixes, each correct, each leaving the next undiscovered. This
 * file inverts that: it enumerates every site that derives a portfolio weight
 * from a market value, and FAILS when an unregistered one appears. A new
 * surface then cannot ship silently -- its author must either route through
 * the canonical authority or justify the exemption in the allowlist below.
 *
 * WHY A SOURCE SCAN, GIVEN THIS REPO'S OWN WARNING
 *
 * `CLAUDE.md` records that a source-regex gate "passed for the bug's whole
 * life", and that is the right scepticism. The distinction: this file does
 * NOT assert that any code is correct. Correctness is asserted by the
 * agreement test, which runs real engines on a real fixture. This asserts
 * only a DISCOVERY property -- "the set of weight-deriving sites is the set we
 * have checked" -- which is a claim about the repository, and a source scan is
 * the honest instrument for that. The two are complements: neither alone is
 * sufficient, and the agreement test would have passed today while sizing was
 * wrong, because sizing was not in its surface list until it was added.
 */

import { describe, expect, it, beforeAll } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Depth-first walk of real source files, excluding tests. */
function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    const st = statSync(path)
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === '__tests__') continue
      sourceFiles(path, acc)
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      acc.push(path)
    }
  }
  return acc
}

/*
 * A weight derivation: a market-value-like numerator divided by a
 * total-like denominator, scaled to a percentage.
 *
 * Deliberately narrow. It matches the SHAPE the four real defects had, not
 * every division in the repository -- a pattern that flagged progress bars and
 * sentiment splits would be turned off within a week, which is the documented
 * fate of an over-broad gate here.
 */
const WEIGHT_SHAPE = /\(\s*(?:mv|marketValue|market_value|marketVal|value)\b[^)]{0,40}\/\s*total[A-Za-z_]*\s*\)\s*\*\s*100/

/*
 * Sites allowed to derive a weight, each with the reason.
 *
 * Adding a line here is the deliberate act this gate exists to force. A new
 * surface should almost always NOT be added -- it should call the canonical
 * authority instead.
 */
const REGISTERED: { path: string; why: string }[] = [
  {
    path: 'src/lib/portfolio/holdings.ts',
    why: 'THE canonical authority. buildBook owns markFor; everything else should ask it.',
  },
  {
    path: 'src/lib/holdings/portfolio-context.ts',
    why: 'currentBook. Routes through markFor (#391) and is covered by the agreement test. Serves Explore, Research and the Dashboard.',
  },
  {
    path: 'src/hooks/mobile/usePortfolioLenses.ts',
    why: 'Mobile lenses. Routed through markFor by #391 and asserted by explore-portfolio-weight-agreement.',
  },
  {
    path: 'src/lib/trade-lab/baseline-holdings.ts',
    why: 'Trade Lab baseline. Routed through markFor by #398 and covered by baseline-holdings-basis plus the agreement test.',
  },
  {
    path: 'src/lib/portfolio/book-marks.ts',
    why: 'CANONICAL ACCESS, not a valuation. Groups rows by portfolio for buildBook and indexes the result by asset, so a surface holding several books can read Position fields instead of multiplying its own. weightForShares appears here because the shares-to-weight conversion and its inverse belong in one place; both take the resolved mark and the book total as inputs and neither resolves a price.',
  },
  {
    path: 'src/lib/dashboard/portfolioIntelligence.ts',
    why: 'CANONICAL. Derives its weight from a buildBook result, so it inherits the market basis rather than computing one. Registered because the scan cannot tell a derivation from a re-derivation.',
  },
  {
    path: 'src/lib/pilot/derive-template-positions.ts',
    why: 'LEGITIMATELY DIFFERENT. Computes the weight a seeded book ACHIEVED after whole-share rounding, at seeding time, from the stored closes handed to it. That is a construction-time figure about a book being written, not a report of a current book, and it is the thing #392/#397 added so seeded shares stop being a divided dollar amount.',
  },
]

/*
 * THE KNOWN-GAP LEDGER IS NOW EMPTY, AND THAT IS A MEASUREMENT.
 *
 * When this gate was added it carried SIX "KNOWN GAP" entries: the three
 * desktop Portfolio tabs and the three trade-idea entry surfaces. Each
 * computed a portfolio weight from the carrying price with no canonical
 * reference, so each disagreed with every surface the agreement test covers.
 * On production's Concentrated Quality that was the difference between MSFT at
 * 14.50% and 23.87%, and between COST and V in second place.
 *
 * All six now read the canonical `Position` from `buildBook`:
 *
 *   OverviewTab / PositionsTab / PerformanceTab  via `bookPositions`, built
 *     once in PortfolioTab and passed down, replacing the carrying
 *     `totalValue` that used to come from PortfolioTab.tsx:360.
 *   AddTradeIdeaModal / TradeIdeaDetailModal / QuickTradeIdeaCapture  via
 *     `booksByPortfolio` + `currentValuation`, with both weight<->share
 *     conversions going through `sharesForTargetWeight` / `weightForShares`.
 *
 * A seventh site surfaced while closing them: a second, independent
 * carrying-basis computation inside AddTradeIdeaModal (`positionInfo`) that
 * had NO consumer. It was deleted rather than converted.
 *
 * The count below is therefore 0. It is kept as an assertion rather than
 * removed, because a NEW gap would have to be written into this list to pass,
 * and that is the deliberate act this file exists to force.
 */
const KNOWN_GAPS = REGISTERED.filter(r => r.why.startsWith('KNOWN GAP')).map(r => r.path)

const REGISTERED_PATHS = new Set(REGISTERED.map(r => r.path))

let FOUND: string[] | null = null
function weightSites(): string[] {
  if (FOUND) return FOUND
  FOUND = sourceFiles('src')
    .filter(p => WEIGHT_SHAPE.test(readFileSync(p, 'utf8')))
    .map(p => p.replace(/\\/g, '/'))
    .sort()
  return FOUND
}

// Warm the scan once. A per-test walk of all of `src` exceeds the 5s default.
beforeAll(() => { weightSites() }, 60_000)

describe('every portfolio-weight derivation is a known one', () => {
  it('finds the registered sites, so the scan is not silently matching nothing', () => {
    const found = weightSites()
    /*
     * Without this the test below passes vacuously the moment the pattern
     * stops matching -- a rename of `totalValue` would do it.
     *
     * This was a floor of >= 4 while six carrying-basis consumers still
     * matched. Closing them dropped the real count to 2, so a count floor now
     * measures how much work is LEFT rather than whether the scan works, and
     * would have to be lowered every time a gap closed. Naming the sites the
     * pattern must still hit is the check that keeps its meaning: both are
     * legitimate derivations that are not going away, and if the regex breaks,
     * neither is found and this fails loudly.
     */
    for (const sentinel of [
      'src/lib/dashboard/portfolioIntelligence.ts',
      'src/lib/pilot/derive-template-positions.ts',
    ]) {
      expect(
        found,
        `the scan no longer matches ${sentinel}, so the pattern is broken and `
        + `the unregistered-site test below is passing vacuously`,
      ).toContain(sentinel)
    }
  })

  it('introduces no unregistered weight derivation', () => {
    const unregistered = weightSites().filter(p => !REGISTERED_PATHS.has(p))
    expect(
      unregistered,
      `Unregistered portfolio-weight derivation(s).\n\n`
      + `Each of these computes a weight without going through the canonical\n`
      + `pricing authority, which is how five separate valuation engines got\n`
      + `into this product one at a time.\n\n`
      + `Route it through buildBook / currentBook / markFor, or add it to\n`
      + `REGISTERED in this file with the reason:\n\n`
      + unregistered.map(p => `  ${p}`).join('\n'),
    ).toEqual([])
  })

  it('keeps the allowlist honest: every registered path still exists', () => {
    // A stale allowlist entry is how an exemption outlives the code that
    // needed it, and then quietly covers a new file at the same path.
    for (const { path } of REGISTERED) {
      expect(() => statSync(path), `registered path no longer exists: ${path}`).not.toThrow()
    }
  })

  it('states a reason for every exemption', () => {
    for (const { path, why } of REGISTERED) {
      expect(why.length, `no reason given for ${path}`).toBeGreaterThan(30)
    }
  })

  it('pins the known-gap count at zero, so a new gap is a visible act', () => {
    /*
     * The burn-down number: 6 when this gate was written, 0 now. All six
     * carrying-basis consumers were routed through `buildBook`; see the ledger
     * comment above for which path each one took.
     *
     * Asserting the EMPTY list is not decoration. A future change that wants
     * to ship a weight derivation off the authority has to add a KNOWN GAP
     * entry to REGISTERED, which fails this test and forces the number to be
     * raised in the same diff. Progress, and regress, both become reviewable.
     */
    expect(KNOWN_GAPS.sort()).toEqual([])
  })
})

describe('the canonical authority has exactly one owner', () => {
  it('markFor is defined once', () => {
    const definitions = sourceFiles('src')
      .filter(p => /export function markFor\b/.test(readFileSync(p, 'utf8')))
      .map(p => p.replace(/\\/g, '/'))
    // Two definitions of the price authority would make "ask the authority"
    // ambiguous, which is the condition that produced the original split.
    expect(definitions).toEqual(['src/lib/portfolio/holdings.ts'])
  })
})
