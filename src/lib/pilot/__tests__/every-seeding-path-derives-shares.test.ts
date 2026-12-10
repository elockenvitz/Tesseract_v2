/**
 * Every template seeding path must derive share counts. None may seed the
 * template's `shares` literal.
 *
 * ── Why this test exists ───────────────────────────────────────────────────
 *
 * The pilot seeding defect was fixed once, in `OpsClientsPage`, and declared
 * done. It was not done: `ClientOnboardingWizard` seeds the same templates
 * through three more write sites and still used the literals, so the defect
 * stayed fully alive on what is probably the more travelled route.
 *
 * The fix was applied where the defect was FOUND rather than everywhere it
 * LIVED. A test asserting the corrected call site would have passed the whole
 * time and proved nothing, which is the failure mode this repository keeps
 * rediscovering.
 *
 * So this test does not check a call site. It enumerates every module that
 * imports the templates and asserts a property of each: if you read the
 * templates, you must also derive. Add a fourth consumer and it fails until
 * that consumer derives too.
 *
 * ── Why source inspection, and what stops it being vacuous ────────────────
 *
 * Normally "assert behaviour, not source text" applies, and the behavioural
 * assertions do exist -- `derive-template-positions.test.ts` proves a stale
 * literal cannot move a resulting weight.
 *
 * But the defect here is structural: a consumer that never calls the deriver.
 * No unit test of the deriver can observe a caller that does not call it, and
 * mounting the wizard would test one branch of one component rather than the
 * invariant. The invariant is "no consumer bypasses the deriver", and the set
 * of consumers is exactly what must be checked.
 *
 * The guard against vacuity is the discovery assertion: the test fails if it
 * finds fewer consumers than it knows exist. A scan that silently matches
 * nothing is the standing trap here, so it cannot pass by finding nothing.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Walk `src/`, skipping tests, and return every .ts/.tsx path. */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue
      sourceFiles(full, out)
      continue
    }
    if (/\.(ts|tsx)$/.test(entry.name)) out.push(full)
  }
  return out
}

/**
 * Modules that read TEMPLATE_PORTFOLIOS, excluding the template module itself
 * and the deriver (which legitimately handles the raw intent).
 *
 * Memoized. Walking `src/` and reading every file costs seconds, and four
 * tests each repeating it blew vitest's 5s default — the same budget problem
 * PR #390 fixed for the other two whole-tree scanners. One scan, shared.
 */
let CONSUMERS: { path: string; src: string }[] | null = null

function templateConsumers(): { path: string; src: string }[] {
  if (CONSUMERS) return CONSUMERS
  CONSUMERS = sourceFiles('src')
    .map(path => ({ path: path.replace(/\\/g, '/'), src: readFileSync(path, 'utf8') }))
    .filter(f => /TEMPLATE_PORTFOLIOS|template-portfolios/.test(f.src))
    .filter(f => !f.path.endsWith('src/lib/pilot/template-portfolios.ts'))
    .filter(f => !f.path.endsWith('src/lib/pilot/derive-template-positions.ts'))
  return CONSUMERS
}

describe('every template seeding path derives its share counts', () => {
  /*
   * Warm the one scan here, with its own budget. The walk reads every file
   * under `src/` and costs seconds on a loaded machine; paying it inside the
   * first `it` put that test over vitest's 5s default, which is a timeout
   * masquerading as a failed assertion. The timeout is not the assertion.
   */
  beforeAll(() => {
    templateConsumers()
  }, 30_000)

  it('finds the consumers it expects, so the scan cannot pass by matching nothing', () => {
    const paths = templateConsumers().map(f => f.path)

    // Every known consumer must be discovered. If a refactor renames or moves
    // one, this fails loudly rather than silently scanning an empty set.
    //
    // 2026-12-10: was two consumers, OpsClientsPage and
    // ClientOnboardingWizard. The wizard is deleted -- unreachable from the
    // app, and carrying an unconfirmed bulk delete of every active
    // portfolio's holdings history.
    //
    // The number here went 2 -> 1 because a consumer genuinely went away, NOT
    // to make a red test green. The distinction matters and is checkable: the
    // surviving consumer is named explicitly below, and OpsClientsPage is
    // reachable from the app (confirmed against npm run audit:unreached), so
    // this still guards a live write path rather than an empty set. Had the
    // remaining consumer also been dead, the right change would have been to
    // delete the whole suite along with the defect class it guards.
    //
    // If a second consumer is ever added, add it here. The point of naming
    // them is that the count cannot drift away from reality unnoticed.
    expect(paths).toEqual(
      expect.arrayContaining([expect.stringContaining('OpsClientsPage')]),
    )
    expect(paths.length).toBeGreaterThanOrEqual(1)
  })

  it('no consumer writes a template share count straight to the database', () => {
    const offenders: string[] = []

    for (const { path, src } of templateConsumers()) {
      // A write that takes `shares` from a template-shaped iteration. The
      // derived positions are iterated as `derived.positions` / `tplDerived.
      // positions`, so a bare `tpl.positions.map` or `selectedTemplate.
      // positions.map` feeding a `shares:` field is the defect.
      const rawIteration =
        /(?:tpl|template|selectedTemplate)\.positions\s*\r?\n?\s*\.?\s*(?:\.map|\.filter)[\s\S]{0,400}?\bshares:\s*p\.shares/g

      if (rawIteration.test(src)) offenders.push(path)
    }

    expect(
      offenders,
      'these modules seed the template\'s stale `shares` literal instead of deriving from allocation intent',
    ).toEqual([])
  })

  it('every consumer that seeds holdings imports the deriver', () => {
    const missing: string[] = []

    for (const { path, src } of templateConsumers()) {
      // Does this module write holdings at all? A module that only RENDERS
      // template tiles has nothing to derive and is legitimately exempt.
      const seedsHoldings =
        /\.from\(\s*['"]portfolio_holdings(_positions)?['"]\s*\)|seed_pilot_template_portfolio|upload.*holdings/i.test(src)

      if (!seedsHoldings) continue
      if (!/deriveTemplatePositions/.test(src)) missing.push(path)
    }

    expect(
      missing,
      'these modules seed holdings from the templates without deriving share counts',
    ).toEqual([])
  })

  it('every consumer that derives also prices from a stored close, not the literal', () => {
    const missing: string[] = []

    for (const { path, src } of templateConsumers()) {
      if (!/deriveTemplatePositions/.test(src)) continue

      // The resolver must come from the price cache. Passing a resolver that
      // returns the template's own `price` would satisfy the deriver's
      // signature and reintroduce the whole defect, so the import of the
      // closes reader is the thing worth asserting.
      if (!/fetchLatestClosesForAssets/.test(src)) missing.push(path)
    }

    expect(
      missing,
      'these modules derive shares but do not read a stored close, so the basis is still the stale literal',
    ).toEqual([])
  })
})
