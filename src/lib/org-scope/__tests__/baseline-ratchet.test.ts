import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import baseline from '../known-unscoped-queries.json'

/**
 * The allowlist may only shrink.
 *
 * known-unscoped-queries.json is a register of files that query org-scoped
 * tables without an org filter and rely on RLS to hold the tenant boundary.
 * The guard next door fails when a file *not* on the list introduces one —
 * which makes adding a line the cheapest possible way to turn the build
 * green, and is how the register reached 109 entries.
 *
 * So the count is ratcheted. Fixing a file lowers MAX and the ratchet holds
 * at the new level; adding one fails the build with no way to make it pass
 * except doing the work.
 *
 * There is no temporary exception, because a temporary exception is exactly
 * how this got to 109.
 *
 * Lowered 109 -> 99 by the quick_thoughts tenant-isolation work: ten files
 * came off the register, either because they now carry an explicit
 * organization filter or because they were dead code and were deleted.
 *
 * ── Lowered 99 -> 97 by Security C1 ──────────────────────────────────────
 *
 * Two files came off. `useScreenResults` read `coverage` unscoped, which fed
 * three screen criteria (has_coverage, analyst_name, coverage_count) — an
 * analyst-name screen matching another firm's analysts is the same defect as
 * the research one C1 was already fixing there, so it was scoped rather than
 * left for later. The second is bookkeeping: the register held one more entry
 * than the scanner now finds.
 *
 * This number is measured, not chosen. It is whatever
 * `node src/lib/org-scope/org-scope-scan.mjs` reports after the work — a
 * ratchet, not a target.
 */
// 2026-12-09: 97 -> 95. Moving the holdings snapshot write into
// `holdings-snapshot-write` was the occasion, not the cause: the two position
// queries it now owns carry an explicit `organization_id` filter rather than
// the scanner exemption they would otherwise have needed. Safe to filter
// because all 1,199 position rows in production carry an organization_id,
// which was checked. The SNAPSHOT lookup is deliberately left unfiltered --
// three snapshot rows have a null organization_id, so filtering there would
// make an occupied date look free.
// 95 -> 94 on 2026-12-10: src/hooks/workflow/useWorkflowQueries.ts was
// deleted (zero importers, and it queried `investment_themes`, which does not
// exist in production), so its entry went with it. The shrink test below now
// FAILS rather than warns when this number lags the list, which is how the
// one free slot that deletion created was found at all.
// 94 -> 93 on 2026-12-10: ClientOnboardingWizard.tsx deleted -- unreachable,
// and carrying an unconfirmed bulk delete of every active portfolio's holdings
// history. Worth recording that the shrink test above caught this slot the
// FIRST time it mattered, hours after it was written, with no injection
// needed: the ratchet reported 93 vs 94 before anybody had to think about it.
const MAX_KNOWN_UNSCOPED = 93

/**
 * `org-scope-exempt` is the scanner's escape hatch: a comment within three
 * lines of a query suppresses it entirely.
 *
 * It is sometimes the right tool — `useObjectSearch` reads `portfolios`,
 * whose RLS is genuinely org-aware, and a client filter there would be
 * *narrower* than the policy and would hide legacy rows carrying team_id with
 * a null organization_id. But an uncounted escape hatch is the allowlist
 * problem in miniature: the cheapest way to silence the scanner, with nothing
 * stopping the next one.
 *
 * So exemptions ratchet too. Adding one fails the build until somebody raises
 * this number in a commit that says why.
 *
 * ── Raised 1 -> 5 by the quick_thoughts tenant-isolation work ─────────────
 *
 * All four additions are INSERTs, and they are exempt for the same reason:
 * the client is not permitted to send organization_id at all.
 *
 *   thoughts/QuickThoughtCapture.tsx   quick_thoughts
 *   thoughts/PromptModal.tsx           quick_thoughts
 *   ui/checklist/DecisionItemCard.tsx  quick_thoughts
 *   hooks/useHoldingsUpload.ts         portfolio_holdings_positions
 *
 * A BEFORE INSERT trigger derives the column from `current_org_id()` (or,
 * for holdings positions, from the parent portfolio) and *raises* on a
 * supplied value that disagrees. So the filter the scanner is asking for
 * cannot be written: adding `organization_id` to the payload is the exact
 * thing the write boundary exists to refuse.
 *
 * That makes these different in kind from the `useObjectSearch` case above.
 * That one is a read where RLS is trusted to be equivalent to a client
 * filter. These are writes where a client filter is prohibited, and the
 * boundary is a trigger that fails loudly rather than a policy that quietly
 * returns less.
 *
 * The holdings one is not new behaviour — it was invisible until the scanner
 * stopped reading the following query's filter as this one's, and it is
 * annotated rather than "fixed" because there is nothing there to fix.
 */
/*
 * Raised 5 -> 6 on 2026-11-15 for `pages/AuditExplorerPage.tsx`, deliberately
 * and with the reason here rather than only at the call site.
 *
 * It is the second case of the `useObjectSearch` kind, not the trigger kind: a
 * READ where RLS is trusted to be equivalent to a client filter. `coverage`
 * has exactly one SELECT policy, read from production that day —
 *
 *   coverage_select_org_members  USING (organization_id = current_org_id())
 *
 * — so the database narrows the read to the caller's active organisation
 * before the client sees a row.
 *
 * Why it is an exemption and not a fix: the page has no organisation context
 * of any kind. Adding one so that it can restate a filter the policy already
 * applies would create a second source of truth for the active org, which is
 * the failure this directory exists to catch.
 *
 * Why it appeared at all: the line used to read `coverage_assignments`, a
 * table that does not exist and therefore is not in ORG_SCOPED_TABLES. The
 * query was never scoped; it was unscoped AND returning nothing, so the
 * scanner had nothing to say. Fixing the table name is what made the real
 * posture visible — which is the argument for keeping this number small
 * rather than for treating a rise in it as automatically bad.
 */
const MAX_EXEMPTIONS = 6

/** Every .ts/.tsx under src, excluding the org-scope module itself. */
function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, acc)
    else if (name.endsWith('.ts') || name.endsWith('.tsx')) acc.push(full)
  }
  return acc
}

describe('unscoped-query allowlist ratchet', () => {
  /**
   * 20s, not the 5s default.
   *
   * This walks every file under src/ and it passed in isolation at 840ms while
   * timing out at 5068ms inside the full suite — CPU contention, not a real
   * failure. A required gate that fails by luck is worse than no gate: it
   * teaches everyone to re-run CI until it goes green, which is how a genuine
   * failure gets clicked past.
   */
  it('never grows', { timeout: 20_000 }, () => {
    const entries = baseline as string[]
    expect(
      entries.length,
      entries.length > MAX_KNOWN_UNSCOPED
        ? `\n  The allowlist grew from ${MAX_KNOWN_UNSCOPED} to ${entries.length}.\n` +
          `  Adding an entry is not an available fix — add the org filter to the\n` +
          `  query instead. See the note at the top of this file.\n`
        : undefined,
    ).toBeLessThanOrEqual(MAX_KNOWN_UNSCOPED)
  })

  /*
   * This used to warn and then assert `entries.length >= 0`, which cannot
   * fail. Two things were wrong with that, and the comment it carried said
   * the first one out loud:
   *
   *   "A list that shrank without MAX following it leaves headroom for a
   *    future regression to slip in unnoticed."
   *
   * That is a description of a defect, not a reason to warn about it. A
   * console.warn inside a passing test is read by nobody; the whole point of
   * a ratchet is that it tightens without anyone having to notice.
   *
   * And `toBeGreaterThanOrEqual(0)` on a length is the exact pattern CLAUDE.md
   * names as a recurring defect class here -- "ratchets that assert a
   * threshold rather than the subject the threshold governs". It asserted
   * nothing at all.
   *
   * Found because a deletion today took the list from 95 to 94 and left MAX
   * at 95: one free slot for the next unscoped query to occupy silently.
   */
  it('FAILS when the list shrinks and the ratchet has not followed it', () => {
    const entries = baseline as string[]
    expect(
      MAX_KNOWN_UNSCOPED,
      entries.length < MAX_KNOWN_UNSCOPED
        ? `\n  The allowlist is down to ${entries.length} but MAX_KNOWN_UNSCOPED is still\n` +
          `  ${MAX_KNOWN_UNSCOPED}, which leaves ${MAX_KNOWN_UNSCOPED - entries.length} slot(s) a new unscoped query\n` +
          `  could fill without failing anything.\n\n` +
          `  Lower MAX_KNOWN_UNSCOPED to ${entries.length} in this file. That is the whole fix.\n`
        : undefined,
    ).toBe(entries.length)
  })

  /*
   * An entry for a file that no longer exists is dead weight AND a free
   * slot: it holds a place in the count while exempting nothing.
   *
   * Three separate allowlists referenced one hook deleted today -- this one,
   * the relation register, and scripts/lib/tenant-allowlist.mjs. Only the
   * third failed loudly. The relation register fails as of #495. This closes
   * the last of the three.
   */
  it('holds no entry for a file that no longer exists', () => {
    const entries = baseline as string[]
    // The paths in the register are repo-relative, and this file sits at
    // src/lib/org-scope/__tests__/, so three levels up is `src` and four is
    // the repo root. Same derivation the scanner-exemption ratchet below uses.
    const repoRoot = resolve(__dirname, '../../../..')
    const gone = entries.filter((p) => !existsSync(resolve(repoRoot, p)))
    expect(
      gone,
      gone.length > 0
        ? `\n  ${gone.length} allowlist entr(ies) name a file that is not there:\n` +
          gone.map((p) => `    ${p}`).join('\n') +
          `\n\n  This is NOT a finding about the frontend -- the queries are gone,\n` +
          `  which is good. Delete the lines from known-unscoped-queries.json and\n` +
          `  lower MAX_KNOWN_UNSCOPED to match.\n`
        : undefined,
    ).toEqual([])
  })

  it('holds no duplicates — a duplicate is a silent slot for a regression', () => {
    const entries = baseline as string[]
    expect(new Set(entries).size).toBe(entries.length)
  })
})

describe('scanner exemption ratchet', () => {
  /**
   * 20s, not the 5s default.
   *
   * This walks every file under src/ and it passed in isolation at 840ms while
   * timing out at 5068ms inside the full suite — CPU contention, not a real
   * failure. A required gate that fails by luck is worse than no gate: it
   * teaches everyone to re-run CI until it goes green, which is how a genuine
   * failure gets clicked past.
   */
  it('never grows', { timeout: 20_000 }, () => {
    const root = resolve(__dirname, '../../..')
    const orgScopeDir = join('lib', 'org-scope')
    const hits: string[] = []

    for (const file of sourceFiles(root)) {
      // The scanner and the guard test both *describe* the marker. Only real
      // uses count, so the module that defines it is excluded.
      if (file.includes(orgScopeDir)) continue
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        // Marker plus a colon: an exemption must carry a reason to count as
        // one, and a bare mention in prose is not an exemption.
        if (/org-scope-exempt\s*:/.test(line)) {
          hits.push(`${file.replace(root, '')}: ${line.trim().slice(0, 70)}`)
        }
      }
    }

    expect(
      hits.length,
      hits.length > MAX_EXEMPTIONS
        ? `\n  Exemptions grew from ${MAX_EXEMPTIONS} to ${hits.length}:\n` +
          hits.map(h => `    ${h}`).join('\n') +
          `\n\n  An exemption means RLS alone holds the tenant boundary there.\n` +
          `  Raise MAX_EXEMPTIONS deliberately, in a commit that says why.\n`
        : undefined,
    ).toBeLessThanOrEqual(MAX_EXEMPTIONS)
  })
})
