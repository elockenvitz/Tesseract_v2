/**
 * F-017 — the quick_thoughts query must actually APPLY the authored-thought
 * window. This is the wiring half; `lib/ideas/__tests__/authored-thought.test.ts`
 * is the behavioural half.
 *
 * ── Why this one reads the chain instead of running it ────────────────────
 *
 * The subject is the shape of a Supabase query-builder chain inside a
 * react-query `queryFn` inside a hook, alongside seven sibling branches.
 * Reaching it at runtime means a double deep enough that the double's own
 * fidelity becomes the thing under test -- and a double that returns rows
 * returns them whether or not `.or()` was called, which is precisely the bug.
 * `feed-holdings-org-scope.test.ts` in this same directory made the same
 * call for the same reason.
 *
 * This is stated plainly because the repository has been burned by a source
 * regex before: PR #319 shipped a dead search behind a passing source test.
 * So the division of labour is explicit --
 *
 *   the RULE (what bound, for whom, and the exact predicate) is proven
 *   behaviourally against the real functions in authored-thought.test.ts,
 *   including a non-vacuity block that re-implements the old window and
 *   shows it losing 14 of 15 thoughts;
 *
 *   this file proves only that the query is wired to those functions rather
 *   than to the rolling bound -- and it was verified to FAIL when the wiring
 *   is reverted, which a source test that nobody injected against cannot
 *   claim.
 *
 * What neither file proves is end-to-end retrieval against a live database.
 * That is stated as unverified in the PR rather than implied away.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SOURCE = readFileSync(
  path.resolve(__dirname, '..', 'useIdeasFeed.ts'),
  'utf8',
)

/** The builder chain that follows `.from('quick_thoughts')`. */
function quickThoughtsChain(): string {
  const at = SOURCE.indexOf(".from('quick_thoughts')")
  expect(at, "the quick_thoughts query moved or was renamed").toBeGreaterThan(-1)
  const rest = SOURCE.slice(at)
  // A chain ends at the await that consumed it.
  const end = rest.indexOf('const { data, error } = await q')
  expect(end, 'could not find the end of the chain').toBeGreaterThan(-1)
  return rest.slice(0, end)
}

describe('the quick_thoughts query is wired to the authored-thought window', () => {
  const chain = quickThoughtsChain()

  it('bounds created_at by authoredThoughtStart, not by the rolling timeStart', () => {
    // The injected-defect check: reverting this one argument to `timeStart`
    // restores F-017 exactly, and this assertion is what notices.
    expect(chain).toMatch(/\.gte\('created_at',\s*authoredThoughtStart\)/)
    expect(chain).not.toMatch(/\.gte\('created_at',\s*timeStart\)\s*\n\s*\.order/)
  })

  it('computes that bound with authoredThoughtWindowDays', () => {
    expect(SOURCE).toMatch(/authoredThoughtStart\s*=\s*subDays\(\s*\n?\s*new Date\(\),\s*authoredThoughtWindowDays\(/)
  })

  it('re-applies the rolling bound to other authors via authoredThoughtOrFilter', () => {
    // Without this, widening the outer bound would widen it for EVERYONE,
    // which changes what the feed means rather than fixing retrieval.
    expect(chain).toMatch(/authoredThoughtOrFilter\(ctx\.userId,\s*timeStart\)/)
    expect(chain).toMatch(/q\.or\(ownThoughtsOr\)/)
  })

  it('falls back to the plain rolling bound when there is no user', () => {
    expect(chain).toMatch(/else\s*\{[\s\S]*?\.gte\('created_at',\s*timeStart\)/)
  })

  it('selects idea_type, without which the lens split cannot work', () => {
    // `isPrompt` reads item.idea_type. Unselected, the Prompts lens can
    // never fill and the Thoughts lens can never exclude a prompt.
    expect(chain).toMatch(/\.select\('[^']*\bidea_type\b[^']*'\)/)
  })

  it('carries idea_type onto the mapped item, not just into the response', () => {
    const at = SOURCE.indexOf("type: 'quick_thought' as const")
    expect(at).toBeGreaterThan(-1)
    expect(SOURCE.slice(at, at + 600)).toMatch(/idea_type:\s*d\.idea_type/)
  })

  it('still scopes to one organization and excludes archived rows', () => {
    // The widening must not have disturbed either. A regression here is a
    // tenant-boundary regression, not a feed bug.
    expect(chain).toMatch(/\.eq\('organization_id',\s*ctx\.organizationId!\)/)
    expect(chain).toMatch(/\.eq\('is_archived',\s*false\)/)
  })
})
