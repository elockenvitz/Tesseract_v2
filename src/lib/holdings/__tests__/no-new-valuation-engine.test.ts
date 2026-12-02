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
    path: 'src/components/portfolio/tabs/OverviewTab.tsx',
    why: 'KNOWN GAP, not an approved exemption. Computes weight inline from parseFloat(h.price) -- the CARRYING basis -- with a carrying totalValue passed down from PortfolioTab.tsx:360. Internally consistent, so no number on this tab contradicts another ON it, but it disagrees with every surface in the agreement test. Tracked as a finding; this entry exists so the gate stays green on a known state rather than being deleted.',
  },
  {
    path: 'src/components/portfolio/tabs/PerformanceTab.tsx',
    why: 'KNOWN GAP, same cause as OverviewTab: shares * parseFloat(h.price) over a carrying total.',
  },
  {
    path: 'src/components/portfolio/tabs/PositionsTab.tsx',
    why: 'KNOWN GAP, same cause as OverviewTab.',
  },
  {
    path: 'src/lib/dashboard/portfolioIntelligence.ts',
    why: 'CANONICAL. Derives its weight from a buildBook result, so it inherits the market basis rather than computing one. Registered because the scan cannot tell a derivation from a re-derivation.',
  },
  {
    path: 'src/lib/pilot/derive-template-positions.ts',
    why: 'LEGITIMATELY DIFFERENT. Computes the weight a seeded book ACHIEVED after whole-share rounding, at seeding time, from the stored closes handed to it. That is a construction-time figure about a book being written, not a report of a current book, and it is the thing #392/#397 added so seeded shares stop being a divided dollar amount.',
  },
  {
    path: 'src/components/trading/AddTradeIdeaModal.tsx',
    why: 'KNOWN GAP. `holding.shares * holding.price` over a carrying total, with no canonical reference. This is a trade-idea ENTRY surface, so the weight a PM types a target against is on the carrying basis.',
  },
  {
    path: 'src/components/trading/TradeIdeaDetailModal.tsx',
    why: 'KNOWN GAP, and the most consequential of the three: line 660 converts a share count into an absolute weight with the carrying price (`absoluteShares * price / portfolioAum`), so both the weight shown and the quantity implied by a target weight are on the carrying basis.',
  },
  {
    path: 'src/components/thoughts/QuickTradeIdeaCapture.tsx',
    why: 'KNOWN GAP, same cause as AddTradeIdeaModal.',
  },
]

/*
 * THE SIX "KNOWN GAP" ENTRIES ARE A LEDGER, NOT AN APPROVAL.
 *
 * They are registered so this gate runs green against a MEASURED state and
 * therefore keeps catching anything new. Every one of them computes a
 * portfolio weight from the carrying price with no canonical reference, and
 * so disagrees with the six surfaces the agreement test covers. On
 * production's Concentrated Quality that is the difference between MSFT at
 * 14.50% and 23.87% on this fixture, and between COST and V in second place.
 *
 * They were NOT fixed in the change that added this file, deliberately: a
 * coordinated edit across the main Portfolio page and the trade-entry path is
 * not a release-eve change, and bundling it would make both unreviewable.
 * Removing an entry below should mean the file now asks the authority -- never
 * that the gate was in the way.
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
    // Without this the test below passes vacuously the moment the pattern
    // stops matching -- a rename of `totalValue` would do it.
    expect(found.length, 'the scan found no weight derivations at all, so it is broken').toBeGreaterThanOrEqual(4)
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

  it('pins the known-gap count, so closing one is a visible act', () => {
    /*
     * This is the burn-down number. It is 6 today. When a gap is genuinely
     * closed, this test fails and the person closing it updates the count --
     * which is the point: progress on cross-surface consistency becomes a
     * diff rather than a claim. If it ever RISES, an unregistered site was
     * added to the allowlist instead of being fixed.
     */
    expect(KNOWN_GAPS.sort()).toEqual([
      'src/components/portfolio/tabs/OverviewTab.tsx',
      'src/components/portfolio/tabs/PerformanceTab.tsx',
      'src/components/portfolio/tabs/PositionsTab.tsx',
      'src/components/thoughts/QuickTradeIdeaCapture.tsx',
      'src/components/trading/AddTradeIdeaModal.tsx',
      'src/components/trading/TradeIdeaDetailModal.tsx',
    ])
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
