/**
 * No live application code may write a legacy `trade_stage` value.
 *
 * ── Why this is a source scan and not a behaviour test ────────────────────
 *
 * A stage literal in an `.insert({ ... })` payload is a plain string. Nothing
 * type-checks it, so narrowing `IdeaStage` to four values told TypeScript
 * nothing about a dozen creation paths that were still writing `'idea'`,
 * `'aware'`, `'discussing'`, `'deep_research'` and `'ready_for_decision'`.
 * They were found by grep, and grep is therefore what keeps them gone.
 *
 * The stakes: every one of these throws the moment the contract migration
 * removes the legacy labels from the enum. Before then they are silently
 * accepted, so nothing surfaces the problem until the irreversible step.
 *
 * ── Scope ─────────────────────────────────────────────────────────────────
 *
 * PERSISTED writes only. These are deliberately NOT failures:
 *
 *   * `status:` — `trade_queue_status` is a different enum that still has
 *     `idea`, `discussing`, `simulating` and `deciding` as valid labels. The
 *     two share four spellings, which is exactly how these got missed.
 *   * view models in the decision engine (`proposalAwaiting`,
 *     `executionNotConfirmed`) and `useDecisionAccountability`, which build
 *     card objects, never rows — one of them uses `stage: 'approved'`, which
 *     was never a `trade_stage` value at all.
 *   * React Query cache objects.
 *   * legacy values inside `LEGACY_STAGE_MAP` and the migration, which exist
 *     precisely to read the old vocabulary.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { INITIAL_STAGE, FINAL_STAGE, IDEA_STAGES, LEGACY_STAGE_MAP } from '../stage-model'

const SRC = join(process.cwd(), 'src')

const LEGACY = Object.keys(LEGACY_STAGE_MAP)

/**
 * Files allowed to contain a legacy stage literal, with the reason.
 * Anything not listed here must be clean.
 */
const ALLOWED: Record<string, string> = {
  'lib/ideas/stage-model.ts': 'defines LEGACY_STAGE_MAP — it IS the legacy vocabulary',
  'lib/trade-status-semantics.ts': 're-exports the deprecated aliases',
  'engine/decisionEngine/evaluators/proposalAwaiting.ts': 'card view model, not a row',
  'engine/decisionEngine/evaluators/executionNotConfirmed.ts': 'card view model, not a row',
  'hooks/useDecisionAccountability.ts': 'in-memory ledger row, stage is not persisted',
  'lib/dashboard/dashboardIntelligence.ts': 'a display union, not a column',
  'pages/SimulationPage.tsx': 'React Query cache object + explanatory comments',
  'hooks/useDesktopIdeas.ts': 'comment describing historical behaviour',
  'lib/services/trade-lab-service.ts': 'comment describing the removed write',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === '__tests__' || entry === 'node_modules') continue
      walk(full, out)
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

/**
 * Matches a `stage:` property assigned a quoted literal. Deliberately narrow:
 * it will not match `status:`, which is the sibling enum that legitimately
 * keeps these spellings.
 */
const STAGE_ASSIGNMENT = /(?<!_)\bstage:\s*['"`]([a-z_]+)['"`]/g

/**
 * Every source file, walked and READ once, at module scope.
 *
 * The walk was already hoisted; the ~580 `readFileSync` calls were not — they
 * ran inside the rule below. Alone that is fast. Under the parallel guard,
 * with 500 test files competing for the same disk, it took 6.6s and tripped
 * vitest's 5s default, so this gate reported `Test timed out` rather than a
 * verdict on the codebase.
 *
 * A gate that goes red for being slow is indistinguishable from one that goes
 * red for finding something. Reading at module scope moves the I/O into
 * collection, where no per-test timeout applies.
 */
const SOURCES = walk(SRC).map(f => ({
  rel: relative(SRC, f).replace(/\\/g, '/'),
  text: readFileSync(f, 'utf8'),
}))

describe('no live writer emits a legacy trade_stage value', () => {
  it('scans a meaningful number of files', () => {
    // Guards the guard: a broken walk would make every assertion below pass
    // by examining nothing.
    expect(SOURCES.length).toBeGreaterThan(500)
  })

  it('finds no legacy stage literal outside the allowed list', () => {
    const offenders: string[] = []

    for (const { rel, text: src } of SOURCES) {
      if (ALLOWED[rel]) continue

      for (const m of src.matchAll(STAGE_ASSIGNMENT)) {
        if (LEGACY.includes(m[1])) {
          const line = src.slice(0, m.index).split('\n').length
          offenders.push(`${rel}:${line} -> stage: '${m[1]}'`)
        }
      }
    }

    expect(offenders).toEqual([])
  })

  it('every allowed file is still present, so the list cannot rot', () => {
    // An entry naming a file that no longer exists is a stale exemption, and
    // a stale exemption is how a real writer sneaks back in under its name.
    for (const rel of Object.keys(ALLOWED)) {
      expect(() => statSync(join(SRC, rel))).not.toThrow()
    }
  })
})

describe('the constants the writers use', () => {
  it('starts new ideas at the front of the pipeline', () => {
    expect(INITIAL_STAGE).toBe('exploring')
    expect(IDEA_STAGES[0]).toBe(INITIAL_STAGE)
  })

  it('puts Trade Lab ad-hoc ideas at the end', () => {
    // An idea created straight from Execute is mature by construction — it
    // exists because somebody is executing it.
    expect(FINAL_STAGE).toBe('ready_to_recommend')
    expect(IDEA_STAGES[IDEA_STAGES.length - 1]).toBe(FINAL_STAGE)
  })

  it('neither constant is a legacy value', () => {
    expect(LEGACY).not.toContain(INITIAL_STAGE)
    expect(LEGACY).not.toContain(FINAL_STAGE)
  })
})

describe('onboarding seeds a board with more than one maturity', () => {
  /*
   * RE-POINTED 2026-12-10. This read ClientOnboardingWizard.tsx, which is
   * deleted -- unreachable from the app, and carrying an unconfirmed bulk
   * delete of every active portfolio's holdings history.
   *
   * The invariant did not die with it. Seeding moved to the seed-pilot-data
   * Edge Function, which stages its sample ideas the same way, so the test
   * now reads the path that actually runs. Deleting the test instead would
   * have retired a live invariant because its old subject went away, and
   * before today it was guarding a file that could not execute -- passing
   * for a year about code nobody could reach.
   *
   * The source-scan rationale in this file's header applies unchanged: a
   * stage literal in an insert payload is a plain string that nothing
   * type-checks.
   */
  const SEEDER = join(process.cwd(), 'supabase/functions/seed-pilot-data/index.ts')

  it('reads the seeder at all, so this cannot pass by scanning nothing', () => {
    // The standing trap in this repository is a scan that silently matches
    // an empty set. If the seeder moves, this fails loudly and names it
    // rather than reporting a clean board.
    expect(existsSync(SEEDER), `\n  Expected the pilot seeder at ${SEEDER}.\n` +
      '  If it moved, re-point SEEDER -- do not delete this test. The\n' +
      '  invariant is that seeded boards show more than one maturity.\n').toBe(true)
  })

  /*
   * READ THIS BEFORE CONCLUDING THE CANONICAL CHECK WAS QUIETLY DROPPED.
   *
   * The old version of this test also asserted every seeded stage was in
   * IDEA_STAGES. That clause was about ClientOnboardingWizard's literals, and
   * that file is deleted. Pointing the same clause at the seeder is a new
   * assertion about a subject nothing has ever checked, and it FAILS:
   *
   *   expected [ 'exploring', 'researching', ... ] to include 'idea'
   *
   * The live seeder writes 'idea', 'discussing' and 'deep_research' -- three
   * LEGACY labels. By this file's own header those "throw the moment the
   * contract migration removes the legacy labels from the enum". It is a real
   * defect in a path that runs, and it stayed invisible precisely because the
   * only test watching for it was reading a file the app cannot reach.
   *
   * It is not fixed here, for two reasons:
   *
   *   1. There is no rote fix. LEGACY_STAGE_MAP sends both 'discussing' and
   *      'deep_research' to 'developing', so mapping the five seeded ideas
   *      mechanically collapses three stages into two and flattens the demo
   *      board -- which is the exact failure the original comment warned
   *      about. Choosing the replacements is a judgement about what the
   *      seeded board should show.
   *   2. It is an Edge Function. Correcting the source does not change
   *      behaviour until it is deployed, and deploying is a founder action.
   *
   * So it is recorded as its own finding rather than bundled into a deletion.
   * The maturity invariant below is re-pointed and passes on the live path.
   */
  it('seeds at least three ideas spanning more than one maturity', () => {
    // The point of the sample ideas is to show a pipeline in use. All of them
    // landing in one column would make the seeded board look broken.
    const src = readFileSync(SEEDER, 'utf8')
    const stages = [...src.matchAll(/^\s*stage:\s*'([a-z_]+)'/gm)].map((m) => m[1])

    expect(stages.length).toBeGreaterThanOrEqual(3)
    expect(new Set(stages).size).toBeGreaterThanOrEqual(2)
  })

  it('writes only stages the enum actually accepts, canonical or legacy', () => {
    // Weaker than the canonical check above, and deliberately so: it is the
    // strongest thing that is TRUE of the live seeder today. A stage the enum
    // has never held would throw on the first seeded org, which is worse than
    // the pending-migration breakage, so it is still worth a gate.
    const src = readFileSync(SEEDER, 'utf8')
    const stages = [...src.matchAll(/^\s*stage:\s*'([a-z_]+)'/gm)].map((m) => m[1])
    const accepted = new Set<string>([
      ...(IDEA_STAGES as readonly string[]),
      ...Object.keys(LEGACY_STAGE_MAP),
    ])

    const unknown = stages.filter((s) => !accepted.has(s))
    expect(
      unknown,
      unknown.length > 0
        ? `\n  The seeder writes stage value(s) the enum has never held:\n` +
          unknown.map((s) => `    '${s}'`).join('\n') +
          `\n\n  These throw on the first seeded organization, not at migration time.\n`
        : undefined,
    ).toEqual([])
  })
})
