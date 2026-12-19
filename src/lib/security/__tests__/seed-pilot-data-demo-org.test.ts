/**
 * The demo-organization gate and the research seeder.
 *
 * seed-pilot-data already had a platform-admin gate, tested in
 * seed-pilot-data-auth.test.ts. This file covers what was added for the
 * commercial demo organization, where the risk is different: the caller
 * IS an authorized platform admin, and the thing being prevented is bulk
 * synthetic research landing in a real customer tenant, or a teardown
 * reaching rows it does not own.
 *
 * The gate module is pure and is exercised directly. The seeder is Deno
 * but takes its database client as an argument, so it is driven with a
 * recording fake and asserted on WHAT IT DID rather than on its source
 * text. A source regex passes while the behavior is broken; a recorded
 * insert does not.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  authorizeDemoResearchSeeding,
} from '../../../../supabase/functions/seed-pilot-data/demo-org'
import {
  deleteResearchRows,
  seedResearch,
} from '../../../../supabase/functions/seed-pilot-data/seed-research'
import { COVERAGE, NOTES, REVIEWS, allSymbols } from '../../../../supabase/functions/seed-pilot-data/demo-narrative'

const DEMO_ORG = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
/** A real organization from the live inventory. Must never be seedable. */
const CUSTOMER_ORG = '4b4713e8-d5da-4dc9-a465-c06a71248a12'

const SEATS = {
  analyst: 'ana11111-1111-4111-8111-111111111111',
  pm:      'pm222222-2222-4222-8222-222222222222',
  cio:     'cio33333-3333-4333-8333-333333333333',
}
const NAMES = { analyst: 'David Mitchell', pm: 'Emily Thompson', cio: 'Margaret Chen' }

// ============================================================================
// Recording fake for the service-role client
// ============================================================================

interface Recorded {
  table: string
  op: 'insert' | 'delete' | 'update' | 'select'
  rows?: Record<string, unknown>[]
  filters: Record<string, unknown>
}

function makeAdmin(presentSymbols: string[], symbolsWithoutScenarios: string[] = []) {
  const calls: Recorded[] = []
  let idSeq = 0

  const assetRows = presentSymbols.map(symbol => ({
    id: `asset-${symbol}`,
    symbol,
  }))

  /**
   * The global default scenarios, as production holds them: one Bull, one
   * Base and one Bear per covered asset, with no organization_id. Some
   * assets genuinely have none (COST in the live data), which is why a
   * symbol can be excluded here.
   */
  const scenarioRows = presentSymbols
    .filter(s => !symbolsWithoutScenarios.includes(s))
    .flatMap(symbol => ['Bull', 'Base', 'Bear'].map(name => ({
      id: `scenario-${symbol}-${name}`,
      asset_id: `asset-${symbol}`,
      name,
    })))

  function builder(table: string) {
    const rec: Recorded = { table, op: 'select', filters: {} }
    let pushed = false
    const push = () => {
      if (!pushed) { calls.push(rec); pushed = true }
    }

    function resultFor(): { data: unknown; error: null } {
      if (rec.op === 'select' && table === 'assets') {
        const want = rec.filters['symbol__in'] as string[] | undefined
        return {
          data: assetRows.filter(a => !want || want.includes(a.symbol)),
          error: null,
        }
      }
      if (rec.op === 'select' && table === 'scenarios') {
        const want = rec.filters['asset_id__in'] as string[] | undefined
        return {
          data: scenarioRows.filter(s => !want || want.includes(s.asset_id)),
          error: null,
        }
      }
      if (rec.op === 'insert') {
        return {
          data: (rec.rows ?? []).map(r => ({
            ...r,
            id: `row-${++idSeq}`,
          })),
          error: null,
        }
      }
      return { data: null, error: null }
    }

    const b = {
      select(cols?: string) { void cols; push(); return b },
      insert(rows: Record<string, unknown> | Record<string, unknown>[]) {
        rec.op = 'insert'
        rec.rows = Array.isArray(rows) ? rows : [rows]
        push()
        return b
      },
      delete() { rec.op = 'delete'; push(); return b },
      update(patch: unknown) { rec.op = 'update'; void patch; push(); return b },
      eq(col: string, val: unknown) { rec.filters[col] = val; return b },
      in(col: string, val: unknown) { rec.filters[`${col}__in`] = val; return b },
      /*
       * `.is()` exists because the workflow seeding became idempotent: it now
       * reads the live template names with
       * `.is('parent_workflow_id', null)` -- templates are the rows with no
       * parent; branch runs have one -- and inserts only the missing names.
       *
       * Without this method the mock threw
       * `admin.from(...).select(...).eq(...).is is not a function`, which
       * failed TWENTY assertions in this file at once and read like twenty
       * separate regressions. A chainable mock that implements a subset of the
       * client silently pins which subset the code may use.
       *
       * Recorded as `col__is` rather than merged into `filters[col]`, so an
       * assertion can tell `.is(x, null)` from `.eq(x, null)`. They are
       * different SQL -- IS NULL versus = NULL, the latter matching nothing.
       */
      is(col: string, val: unknown) { rec.filters[`${col}__is`] = val; return b },
      maybeSingle() { push(); return Promise.resolve(resultFor()) },
      then<T>(ok: (v: { data: unknown; error: null }) => T, bad?: (e: unknown) => T) {
        push()
        return Promise.resolve(resultFor()).then(ok, bad)
      },
    }
    return b
  }

  return { admin: { from: builder }, calls }
}

const inserts = (calls: Recorded[]) => calls.filter(c => c.op === 'insert')
const deletes = (calls: Recorded[]) => calls.filter(c => c.op === 'delete')
const insertedInto = (calls: Recorded[], table: string) =>
  inserts(calls).filter(c => c.table === table).flatMap(c => c.rows ?? [])

/** Every symbol in the narrative, so nothing is skipped in the happy path. */
const ALL_PRESENT = allSymbols()

const updates = (calls: Recorded[]) => calls.filter(c => c.op === 'update')
const updatedTables = (calls: Recorded[]) => updates(calls).map(c => c.table)

async function runSeed(
  opts: { present?: string[]; ideas?: Map<string, string>; noScenarios?: string[] } = {},
) {
  const { admin, calls } = makeAdmin(opts.present ?? ALL_PRESENT, opts.noScenarios ?? [])
  const ideas = opts.ideas ?? new Map(
    (opts.present ?? ALL_PRESENT).map(s => [`asset-${s}`, `idea-${s}`]),
  )
  const counts = await seedResearch(
    admin, DEMO_ORG, 'pf-1', SEATS, NAMES, ideas,
  )
  return { calls, counts }
}

// ============================================================================
// The gate
// ============================================================================

describe('which organization may receive demo research content', () => {
  it('seeds nothing while the allowlist is unconfigured (503)', () => {
    expect(authorizeDemoResearchSeeding(DEMO_ORG, [])).toEqual({
      ok: false, status: 503, reason: 'research_seeding_not_configured',
    })
  })

  it('refuses a real customer organization even for a platform admin (403)', () => {
    // The platform-admin gate has already passed at this point. This is
    // the gate that stops an authorized operator's typo.
    expect(authorizeDemoResearchSeeding(CUSTOMER_ORG, [DEMO_ORG])).toEqual({
      ok: false, status: 403, reason: 'organization_not_demo',
    })
  })

  it('allows only an exact id match', () => {
    expect(authorizeDemoResearchSeeding(DEMO_ORG, [DEMO_ORG])).toEqual({ ok: true })
    // One character different.
    expect(authorizeDemoResearchSeeding('aaaaaaaa-1111-4111-8111-aaaaaaaaaaab', [DEMO_ORG]).ok)
      .toBe(false)
  })

  it('matches case-insensitively, so a hand-copied id is not a silent no-op', () => {
    expect(authorizeDemoResearchSeeding(DEMO_ORG.toUpperCase(), [DEMO_ORG])).toEqual({ ok: true })
  })

  it('does not treat the organization name as authorization', () => {
    // The gate's only input is the id. There is no name parameter to pass,
    // which is the point: a renamed org cannot talk its way in.
    expect(authorizeDemoResearchSeeding.length).toBeLessThanOrEqual(2)
  })
})

// ============================================================================
// Teardown safety
// ============================================================================

describe('teardown cannot reach rows it does not own', () => {
  /*
   * What teardown deletes BY DEFAULT.
   *
   * `coverage` and `workflows` were both removed from this list, each for its
   * own reason, and both removals are the point rather than an oversight:
   *
   *   - `coverage` is no longer deleted AT ALL. Deleting and re-inserting all
   *     38 rows each run fired `log_coverage_change` twice per row per run and
   *     wrote 3,762 actorless `coverage_history` rows into what is meant to be
   *     an audit trail. `seedCoverageConverging` now inserts what is missing
   *     and updates only genuinely-different fields. Upserting would NOT have
   *     fixed it: that trigger's UPDATE branch ends in
   *     `ELSE v_change_type := 'dates_changed'`, so it writes history for an
   *     update that changed nothing.
   *   - `workflows` is now CONDITIONAL on the fourth parameter, which defaults
   *     to false. The call below passes three arguments, so it gets the
   *     default.
   */
  const RESEARCH_TABLES = [
    'price_target_outcomes', 'decision_reviews', 'analyst_price_targets',
    'price_targets', 'asset_notes',
  ]

  it('applies BOTH an organization filter and an authorship filter to every delete', async () => {
    const { admin, calls } = makeAdmin([])
    await deleteResearchRows(admin, DEMO_ORG, [SEATS.analyst, SEATS.pm, SEATS.cio])

    const del = deletes(calls)
    expect(del.map(d => d.table).sort()).toEqual([...RESEARCH_TABLES].sort())

    for (const d of del) {
      expect(d.filters['organization_id'], `${d.table} delete is not org-scoped`)
        .toBe(DEMO_ORG)
      const authorFilter = Object.keys(d.filters).find(k => k.endsWith('__in'))
      expect(authorFilter, `${d.table} delete has no authorship filter`).toBeDefined()
      expect(d.filters[authorFilter!]).toEqual([SEATS.analyst, SEATS.pm, SEATS.cio])
    }
  })

  it('NEVER deletes coverage, because that is what polluted the audit trail', async () => {
    /*
     * The narrow assertion that replaces coverage's place in the list above.
     * Dropping it from RESEARCH_TABLES alone would leave nothing watching:
     * a future change could reinstate the delete and this suite would pass.
     *
     * 3,762 actorless coverage_history rows came from the delete+insert this
     * forbids. `log_coverage_change` stamps `changed_by` from `auth.uid()`,
     * which is null under service_role, so every machine-written row is
     * actorless and every human one is not -- an exact discriminator, and the
     * reason the cleanup could be scoped without guessing from dates.
     */
    const { admin, calls } = makeAdmin([])
    await deleteResearchRows(admin, DEMO_ORG, [SEATS.analyst, SEATS.pm, SEATS.cio])
    expect(deletes(calls).map(d => d.table)).not.toContain('coverage')
  })

  it('clears workflow templates ONLY when explicitly asked', async () => {
    /*
     * The fourth parameter is load-bearing and defaults to false. The re-seed
     * route runs on EVERY re-seed, and clearing templates there fails the
     * moment anything references a workflow
     * (`asset_checklist_items_workflow_id_fkey`) -- the error that blocked two
     * staging seed runs. Safe to omit because `seedResearch` skips template
     * names that already exist, so they cannot accumulate.
     *
     * Both directions asserted: omitted/false must NOT delete, true MUST.
     * Asserting only one side would let the parameter be ignored entirely.
     */
    const off = makeAdmin([])
    await deleteResearchRows(off.admin, DEMO_ORG, [SEATS.analyst], false)
    expect(deletes(off.calls).map(d => d.table)).not.toContain('workflows')

    const on = makeAdmin([])
    await deleteResearchRows(on.admin, DEMO_ORG, [SEATS.analyst], true)
    expect(deletes(on.calls).map(d => d.table)).toContain('workflows')
  })

  it('deletes nothing at all when there are no demo users to match', async () => {
    const { admin, calls } = makeAdmin([])
    await deleteResearchRows(admin, DEMO_ORG, [])
    expect(deletes(calls)).toHaveLength(0)
  })

  it('removes outcomes before the price targets they reference', async () => {
    const { admin, calls } = makeAdmin([])
    await deleteResearchRows(admin, DEMO_ORG, [SEATS.analyst])
    const order = deletes(calls).map(d => d.table)
    expect(order.indexOf('price_target_outcomes'))
      .toBeLessThan(order.indexOf('analyst_price_targets'))
    expect(order.indexOf('price_target_outcomes'))
      .toBeLessThan(order.indexOf('price_targets'))
  })

  it('clears analyst_price_targets, whose history and outcomes cascade from it', async () => {
    const { admin, calls } = makeAdmin([])
    await deleteResearchRows(admin, DEMO_ORG, [SEATS.analyst])
    const apt = deletes(calls).find(d => d.table === 'analyst_price_targets')
    expect(apt, 'the live valuation table is never cleared, so re-seeding would duplicate').toBeDefined()
    expect(apt!.filters['organization_id']).toBe(DEMO_ORG)
    expect(apt!.filters['user_id__in']).toEqual([SEATS.analyst])
  })
})

// ============================================================================
// The seeder's behavior
// ============================================================================

describe('research seeding', () => {
  it('never writes global reference data', async () => {
    const { calls } = await runSeed()
    expect(inserts(calls).map(c => c.table)).not.toContain('assets')
    // It may only READ assets.
    const assetCalls = calls.filter(c => c.table === 'assets')
    expect(assetCalls.length).toBeGreaterThan(0)
    for (const c of assetCalls) expect(c.op).toBe('select')
  })

  it('never creates a workflow automation rule', async () => {
    // This is the drift guard. execute-workflow-automation-rules runs
    // every minute in production; a rule here would mutate the demo org
    // between recording takes.
    const { calls } = await runSeed()
    expect(inserts(calls).map(c => c.table)).not.toContain('workflow_automation_rules')
  })

  it('creates workflows with auto-branching explicitly off', async () => {
    const { calls } = await runSeed()
    const wf = insertedInto(calls, 'workflows')
    expect(wf.length).toBeGreaterThan(0)
    for (const w of wf) expect(w.auto_create_branch).toBe(false)
  })

  it('stamps organization_id on every single inserted row', async () => {
    const { calls } = await runSeed()
    const rows = inserts(calls).flatMap(c => (c.rows ?? []).map(r => ({ table: c.table, r })))
    expect(rows.length).toBeGreaterThan(50)
    for (const { table, r } of rows) {
      expect(r.organization_id, `a ${table} row was inserted without organization_id`)
        .toBe(DEMO_ORG)
    }
  })

  it('clears its own rows before inserting, so re-seeding cannot duplicate', async () => {
    const { calls } = await runSeed()
    const firstInsertAt = calls.findIndex(c => c.op === 'insert')
    const lastDeleteAt = calls.map(c => c.op).lastIndexOf('delete')
    expect(lastDeleteAt).toBeGreaterThanOrEqual(0)
    expect(lastDeleteAt).toBeLessThan(firstInsertAt)
  })

  it('is idempotent: two consecutive runs insert identical row counts', async () => {
    const a = await runSeed()
    const b = await runSeed()
    const shape = (c: Recorded[]) =>
      inserts(c).map(x => `${x.table}:${(x.rows ?? []).length}`).sort()
    expect(shape(b.calls)).toEqual(shape(a.calls))
  })

  it('skips a symbol that is absent rather than creating it', async () => {
    const present = ALL_PRESENT.filter(s => s !== 'NVDA' && s !== 'COST')
    const { calls, counts } = await runSeed({ present })

    expect(counts.skipped_symbols.sort()).toEqual(['COST', 'NVDA'])
    expect(inserts(calls).map(c => c.table)).not.toContain('assets')

    // And nothing references the missing assets.
    const all = inserts(calls).flatMap(c => c.rows ?? [])
    for (const r of all) {
      expect(r.asset_id).not.toBe('asset-NVDA')
      expect(r.asset_id).not.toBe('asset-COST')
    }
  })

  it('seeds the content volume the demo needs', async () => {
    const { counts } = await runSeed()
    expect(counts.coverage).toBeGreaterThanOrEqual(30)
    expect(counts.notes).toBeGreaterThanOrEqual(25)
    expect(counts.analyst_price_targets).toBeGreaterThanOrEqual(10)
    expect(counts.price_targets).toBeGreaterThanOrEqual(8)
    expect(counts.workflows).toBeGreaterThanOrEqual(4)
    expect(counts.decision_reviews).toBeGreaterThanOrEqual(4)
  })

  it('reports the exact counts the runbook tells the operator to expect', async () => {
    // Pinned deliberately. The runbook says what a correct seed returns,
    // and an operator checking the response against it is the only
    // integration check that exists on the first production run. A content
    // change that moves these numbers must move the runbook too.
    const { counts } = await runSeed()
    expect({
      coverage: counts.coverage,
      notes: counts.notes,
      analyst_price_targets: counts.analyst_price_targets,
      valuation_revisions: counts.valuation_revisions,
      outcomes_resolved: counts.outcomes_resolved,
      price_targets: counts.price_targets,
      decision_reviews: counts.decision_reviews,
      workflows: counts.workflows,
    }).toEqual({
      coverage: 38,
      notes: 30,
      analyst_price_targets: 15,
      valuation_revisions: 2,
      outcomes_resolved: 2,
      price_targets: 13,
      decision_reviews: 5,
      workflows: 5,
    })
    expect(counts.skipped_symbols).toEqual([])
    expect(counts.skipped_valuations).toEqual([])
  })
})

// ============================================================================
// Valuations: the live table, the global scenarios, and history
// ============================================================================

describe('valuation scenarios', () => {
  it('writes valuations to analyst_price_targets, which the asset workspace reads', async () => {
    const { calls } = await runSeed()
    const apt = insertedInto(calls, 'analyst_price_targets')
    expect(apt.length).toBeGreaterThanOrEqual(10)
    for (const r of apt) {
      expect(r.organization_id).toBe(DEMO_ORG)
      expect(r.scenario_id).toBeTruthy()
      expect(r.user_id).toBeTruthy()
      expect(typeof r.price).toBe('number')
      // The table has a real probability column, so nothing is smuggled
      // into the reasoning text.
      expect(typeof r.probability).toBe('number')
    }
  })

  it('never creates a scenario, because scenarios are global reference data', async () => {
    const { calls } = await runSeed()
    expect(inserts(calls).map(c => c.table)).not.toContain('scenarios')
    expect(updatedTables(calls)).not.toContain('scenarios')
    const scenarioCalls = calls.filter(c => c.table === 'scenarios')
    expect(scenarioCalls.length).toBeGreaterThan(0)
    for (const c of scenarioCalls) expect(c.op).toBe('select')
  })

  it('resolves only the global default scenarios', async () => {
    const { calls } = await runSeed()
    const read = calls.find(c => c.table === 'scenarios')!
    expect(read.filters['is_default']).toBe(true)
  })

  it('skips a valuation whose scenario does not exist rather than inventing one', async () => {
    const { calls, counts } = await runSeed({ noScenarios: ['MSFT'] })
    expect(counts.skipped_valuations.length).toBeGreaterThan(0)
    for (const r of insertedInto(calls, 'analyst_price_targets')) {
      expect(r.asset_id).not.toBe('asset-MSFT')
    }
    // The name keeps its coverage and notes; only the valuation is dropped.
    expect(insertedInto(calls, 'coverage').some(r => r.asset_id === 'asset-MSFT')).toBe(true)
  })

  it('records a superseded assumption as a revision, not a second live row', async () => {
    const { calls, counts } = await runSeed()
    expect(counts.valuation_revisions).toBeGreaterThanOrEqual(2)

    // Exactly one live row per (asset, scenario, author).
    const keys = insertedInto(calls, 'analyst_price_targets')
      .map(r => `${r.asset_id}|${r.scenario_id}|${r.user_id}`)
    expect(new Set(keys).size).toBe(keys.length)

    // The revision is an UPDATE of that row, scoped to the demo org.
    const revised = updates(calls).filter(c => c.table === 'analyst_price_targets')
    expect(revised.length).toBe(counts.valuation_revisions)
    for (const u of revised) {
      expect(u.filters['organization_id']).toBe(DEMO_ORG)
      expect(u.filters['id']).toBeTruthy()
    }
  })

  it('updates the outcome rows the trigger creates instead of inserting them', async () => {
    const { calls, counts } = await runSeed()
    // price_target_outcomes carries three NOT NULL columns with no default
    // (target_price, target_date, target_set_date) that only
    // create_outcome_for_target supplies. Inserting here would fail 23502,
    // and would also collide with UNIQUE (price_target_id).
    expect(inserts(calls).map(c => c.table)).not.toContain('price_target_outcomes')
    const resolved = updates(calls).filter(c => c.table === 'price_target_outcomes')
    expect(resolved.length).toBe(counts.outcomes_resolved)
    expect(counts.outcomes_resolved).toBeGreaterThanOrEqual(2)
    for (const u of resolved) expect(u.filters['price_target_id']).toBeTruthy()
  })

  it('keeps one firm view per scenario on the plain price_targets table', async () => {
    const { calls } = await runSeed()
    const rows = insertedInto(calls, 'price_targets')
    // UNIQUE (organization_id, asset_id, type) after the migration, with no
    // author in the key, so a second seat's view would collide.
    const keys = rows.map(r => `${r.organization_id}|${r.asset_id}|${r.type}`)
    expect(new Set(keys).size).toBe(keys.length)
    for (const r of rows) {
      expect(r.organization_id).toBe(DEMO_ORG)
      expect(['bull', 'base', 'bear']).toContain(r.type)
    }
  })
})

// ============================================================================
// Decision reviews and attribution
// ============================================================================

describe('decision reviews and attribution', () => {
  it('writes only typed decision reviews, never an untyped subject', async () => {
    const { calls } = await runSeed()
    const reviews = insertedInto(calls, 'decision_reviews')
    expect(reviews.length).toBeGreaterThan(0)
    for (const r of reviews) {
      // The CHECK constraint pairs subject_type 'idea' with
      // trade_queue_item_id. 'unknown' would be an untyped record.
      expect(r.subject_type).toBe('idea')
      expect(r.trade_queue_item_id).toBeTruthy()
      expect(r.decision_id).toBe(r.trade_queue_item_id)
    }
  })

  it('drops a review whose idea does not exist rather than writing subject_type unknown', async () => {
    const { calls } = await runSeed({ ideas: new Map() })
    expect(insertedInto(calls, 'decision_reviews')).toHaveLength(0)
  })

  it('attributes every row to one of the three demo seats', async () => {
    const { calls } = await runSeed()
    const seatIds = Object.values(SEATS)
    const authorCols = ['created_by', 'user_id', 'reviewed_by']
    for (const c of inserts(calls)) {
      for (const r of c.rows ?? []) {
        const col = authorCols.find(k => k in r)
        if (!col) continue
        expect(seatIds, `${c.table}.${col} is not a demo seat`).toContain(r[col])
      }
    }
  })
})

// ============================================================================
// Content integrity
// ============================================================================

describe('the demo narrative itself', () => {
  it('carries the website\'s Microsoft arithmetic without drift', async () => {
    const { calls } = await runSeed()
    // The live table is seeded at the ORIGINAL prices and then revised, so
    // the website's published distribution is what lands: 620 / 540 / 380,
    // which weights to 528 at 25 / 55 / 20.
    const seeded = insertedInto(calls, 'analyst_price_targets')
      .filter(r => r.asset_id === 'asset-MSFT')
    expect(seeded.map(r => r.price).sort((a, b) => Number(a) - Number(b)))
      .toEqual([380, 540, 620])

    const weighted = seeded.reduce(
      (acc, r) => acc + Number(r.price) * (Number(r.probability) / 100), 0)
    expect(weighted).toBeCloseTo(528, 6)

    // The plain table carries the CURRENT view, so the base case is the
    // rebuilt 505 rather than the superseded 540.
    const plain = insertedInto(calls, 'price_targets')
      .filter(r => r.asset_id === 'asset-MSFT')
    expect(plain.map(r => r.price).sort((a, b) => Number(a) - Number(b)))
      .toEqual([380, 505, 620])
  })

  it('uses no date literals, so a regenerated demo is never stale', () => {
    // Offsets only. A literal year in the narrative would be correct on
    // the day it was written and wrong every day after.
    for (const n of NOTES) {
      expect(typeof n.daysAgo).toBe('number')
    }
    const src = readFileSync(
      resolve(__dirname, '../../../../supabase/functions/seed-pilot-data/demo-narrative.ts'),
      'utf8',
    )
    // Allow years inside the header commentary, not inside the content arrays.
    const contentStart = src.indexOf('export const COVERAGE')
    expect(src.slice(contentStart)).not.toMatch(/\b20[0-9]{2}-[01][0-9]-[0-3][0-9]\b/)
  })

  it('declares its figures hypothetical wherever it prints one', () => {
    const financial = /[$€£]\s?\d|\b\d+%/
    for (const n of NOTES) {
      if (!financial.test(n.body)) continue
      expect(
        n.body.toLowerCase(),
        `note "${n.title}" prints a financial figure without declaring it hypothetical`,
      ).toContain('hypothetical')
    }
  })

  it('uses no em dashes, matching the house copy rule', () => {
    const bodies = [
      ...NOTES.map(n => `${n.title}\n${n.body}`),
      ...COVERAGE.map(c => c.note),
    ]
    for (const text of bodies) {
      expect(text, 'em dash in seeded application copy').not.toMatch(/—/)
    }
  })

  it('spreads review verdicts rather than claiming every decision was good', () => {
    // A review table where everything went well reads as a brochure.
    const qualities = new Set(REVIEWS.map(r => r.decisionQuality))
    expect(qualities.size).toBeGreaterThan(1)
    const played = new Set(REVIEWS.map(r => r.thesisPlayedOut))
    expect(played.size).toBeGreaterThan(1)
    const sizing = new Set(REVIEWS.map(r => r.sizingQuality))
    expect(sizing.size).toBeGreaterThan(1)
  })
})

// ============================================================================
// Handler ordering
// ============================================================================

describe('handler creates nothing before the demo gate', () => {
  const src = readFileSync(
    resolve(__dirname, '../../../../supabase/functions/seed-pilot-data/index.ts'),
    'utf8',
  )

  it('runs the demo-organization gate before the first createUser', () => {
    const gate = src.indexOf('authorizeDemoResearchSeeding(')
    const createUser = src.indexOf('auth.admin.createUser')
    expect(gate).toBeGreaterThan(0)
    expect(createUser).toBeGreaterThan(gate)
  })

  it('creates the leadership seat only under the research flag', () => {
    expect(src).toMatch(/if \(wantsResearch\) \{[\s\S]{0,400}demo-cio|DEMO_CIO/)
    // And pilot onboarding keeps its two users: the CIO insert rows are
    // all conditional on cioId.
    expect(src).toContain('...(cioId ? [{')
  })

  it('removes research rows during teardown', () => {
    /*
     * Deliberately NOT pinned to the client's identifier.
     *
     * This read `toContain('deleteResearchRows(admin, organization_id,
     * demoUserIds)')` and broke when the handler gained a typed client and
     * the raw one was renamed `rawAdmin` -- a pure rename, with the teardown
     * behaviour untouched. The property worth asserting is that teardown
     * passes the org and the demo user ids to `deleteResearchRows`, not which
     * local variable holds the client.
     *
     * It then broke a SECOND time, the same way, when the function gained a
     * fourth parameter: the pattern ended `demoUserIds\s*\)`, so it pinned the
     * call's ARITY, which is precisely the kind of incidental detail the
     * comment above says not to pin. Trailing arguments are now allowed.
     */
    expect(src).toMatch(/deleteResearchRows\(\s*(\/\/[^\n]*\n\s*)*\w+,\s*organization_id,\s*demoUserIds\s*[,)]/)
  })

  it('does NOT clear workflow templates on the re-seed path', () => {
    /*
     * Widened above, so this narrows where it actually matters -- the fourth
     * argument is load-bearing and nothing was asserting it.
     *
     * `deleteResearchRows` takes `includeWorkflows`, and this route runs on
     * EVERY re-seed, not only on a teardown. Passing `true` makes the delete
     * fail the moment anything references a workflow
     * (`asset_checklist_items_workflow_id_fkey`), which is the error that
     * blocked two staging seed runs. It is safe to omit the clear because
     * `seedResearch` skips template names that already exist, so they cannot
     * accumulate.
     *
     * Asserting the VALUE, not just that a fourth argument exists: `true`
     * here would compile, read plausibly, and reintroduce the failure.
     */
    expect(src).toMatch(/deleteResearchRows\([\s\S]{0,200}?demoUserIds,\s*false\s*\)/)
    expect(src).not.toMatch(/deleteResearchRows\([\s\S]{0,200}?demoUserIds,\s*true\s*\)/)
  })
})
