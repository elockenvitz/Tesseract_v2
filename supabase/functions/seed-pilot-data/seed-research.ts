/**
 * The research side of the demo organization: coverage, notes, valuation
 * scenarios, outcomes, decision reviews and workflows.
 *
 * The existing seeder covers the decision chain (ideas, lab, decision
 * request, accepted trade). This covers the research that precedes it,
 * which is what an analyst walkthrough actually shows.
 *
 * ── Four invariants, all enforced below rather than assumed ───────────
 *
 * 1. ALLOWLISTED ORGANIZATION ONLY. The caller has already passed the
 *    platform-admin gate; this is a second, narrower gate so that bulk
 *    synthetic research cannot land in a customer tenant even by an
 *    authorized admin's typo. See demo-org.ts.
 *
 * 2. EVERY ROW CARRIES organization_id. Not one insert relies on a
 *    default or a trigger to supply it. `assets` is the sole exception
 *    and is never written at all.
 *
 * 3. NO GLOBAL REFERENCE DATA IS TOUCHED. Symbols are resolved against
 *    existing `assets` rows. A symbol that does not resolve is skipped,
 *    never created.
 *
 * 4. IDEMPOTENT BY SCOPED DELETE. Re-seeding removes this seeder's own
 *    prior rows first, matched on organization_id AND demo authorship,
 *    then inserts. Both conditions are required, so a row written by a
 *    real user in the demo org survives, and a demo user's row in
 *    another org is unreachable.
 *
 * ── On workflow drift ─────────────────────────────────────────────────
 *
 * Workflows are created with NO automation rules and with
 * auto_create_branch explicitly false. Three production cron jobs act on
 * workflow state (`execute-workflow-automation-rules` every minute,
 * `check-ending-rules` every five, `process-branch-ending-rules` every
 * fifteen). A workflow with no active rule and no auto-branching is
 * inert to all three, so the demo organization holds still between takes
 * without anyone changing a cron schedule.
 *
 * This module never inserts into workflow_automation_rules.
 */

import {
  COVERAGE,
  NOTES,
  REVIEWS,
  VALUATIONS,
  WORKFLOWS,
  allSymbols,
  daysAgoIso,
  type Seat,
} from './demo-narrative.ts'

/** Minimal shape we need from the service-role client, kept loose on purpose. */
// deno-lint-ignore no-explicit-any
type Admin = any

/**
 * When the demo team's coverage began.
 *
 * A FIXED date, deliberately. The previous `daysAgoIso(365)` was recomputed
 * from the clock on every run, so the same seeding operation produced a
 * different value each calendar day and the coverage audit trail recorded a
 * date change that nobody made. A seeder's output should depend on its
 * narrative, not on when it happened to run.
 */
const COVERAGE_START_DATE = '2025-12-01'

/** One coverage row as this seeder wants it to exist. */
/**
 * A coverage row as `seedCoverageConverging` reads it back.
 *
 * Deliberately NOT `CoverageRow`: that is what the seeder WRITES, and it
 * carries `organization_id` and `created_by` which the read does not select,
 * while this carries `id` which the write does not supply. Conflating them
 * would make the compiler accept a row object that the convergence code
 * cannot actually produce.
 *
 * Keep this in step with the `.select()` list in `seedCoverageConverging`.
 */
export interface ExistingCoverage {
  id: string
  asset_id: string
  user_id: string
  analyst_name: string
  start_date: string
  is_active: boolean
  notes: string | null
  coverage_scope: string
}

export interface CoverageRow {
  organization_id: string
  asset_id: string
  user_id: string
  analyst_name: string
  created_by: string
  notes: string | null
  is_active: boolean
  coverage_scope: string
  start_date: string
}

export interface SeatIds {
  analyst: string
  pm: string
  cio: string
}

export interface SeatNames {
  analyst: string
  pm: string
  cio: string
}

export interface ResearchSeedCounts {
  coverage: number
  notes: number
  /** Rows on analyst_price_targets, which the asset workspace reads. */
  analyst_price_targets: number
  /** Revisions applied, each one a row in analyst_price_target_history. */
  valuation_revisions: number
  /** Outcome rows the triggers created and this seeder then resolved. */
  outcomes_resolved: number
  /** Rows on the plain price_targets table (legacy tab and screener). */
  price_targets: number
  decision_reviews: number
  workflows: number
  skipped_symbols: string[]
  /** Valuations dropped because the global default scenario is absent. */
  skipped_valuations: string[]
}

/**
 * Remove this seeder's own rows for one organization.
 *
 * Exported because teardown calls it too: the same scoped-delete logic
 * serves re-seeding and cleanup, so there is one place where the
 * matching rule lives and one place to get it wrong.
 *
 * Both conditions are always applied. `organization_id` alone would
 * reach a real user's rows in the demo org; authorship alone would reach
 * a demo user's rows elsewhere. Neither is sufficient by itself.
 */
export async function deleteResearchRows(
  admin: Admin,
  organizationId: string,
  seatIds: string[],
  /**
   * Whether to remove the workflow templates too.
   *
   * FALSE on a re-seed, TRUE on teardown, and the difference matters.
   *
   * Re-seeding does not need it: the insert below skips names that already
   * exist, which is what idempotence actually requires here. Attempting the
   * delete makes re-seeding IMPOSSIBLE as soon as a template is in use --
   * a stage, a requirement label or a branch run holds a foreign key into it,
   * and that is the normal state of a populated demo, not a fault:
   *
   *   update or delete on table "workflows" violates foreign key constraint
   *   "asset_checklist_items_workflow_id_fkey"
   *
   * Teardown is removing the organization's demo content wholesale and does
   * want them gone, so it passes true and gets a real error if something
   * still references them.
   */
  includeWorkflows = false,
): Promise<void> {
  if (seatIds.length === 0) return

  // price_target_outcomes and analyst_price_target_history both reference
  // analyst_price_targets with ON DELETE CASCADE, so deleting the target
  // removes its outcome and its revision history with it. The explicit
  // outcome delete below stays anyway: it costs one statement and it
  // cleans up after any earlier run that wrote outcomes directly.
  await admin.from('price_target_outcomes').delete()
    .eq('organization_id', organizationId).in('user_id', seatIds)
  await admin.from('decision_reviews').delete()
    .eq('organization_id', organizationId).in('reviewed_by', seatIds)
  await admin.from('analyst_price_targets').delete()
    .eq('organization_id', organizationId).in('user_id', seatIds)
  await admin.from('price_targets').delete()
    .eq('organization_id', organizationId).in('created_by', seatIds)
  await admin.from('asset_notes').delete()
    .eq('organization_id', organizationId).in('created_by', seatIds)

  /*
   * `coverage` is NOT deleted here, and that is the fix.
   *
   * Deleting and re-inserting made `coverage` itself idempotent and left
   * `coverage_history` permanently dirtier for it. Every cycle fires
   * `log_coverage_change` twice per row -- once `deleted`, once `created` --
   * and nothing ever deletes history, so the audit trail grew by roughly
   * 76 rows a run forever. Measured on staging at 3,762 machine rows against
   * 38 real ones.
   *
   * Upserting is not enough either. The UPDATE branch of that trigger ends
   * in `ELSE v_change_type := 'dates_changed'`, so it writes a history row
   * for an update that changed NOTHING. There is no quiet path through it.
   *
   * So coverage is CONVERGED instead: read what is there, insert only what
   * is missing, update only what genuinely differs, and leave a row that
   * already matches completely untouched. A seeder that re-runs should
   * reach the same state, not re-perform the same history.
   *
   * See `seedCoverageConverging` below.
   */

  /*
   * The delete's error is CHECKED now. It was discarded, and that is why
   * twenty-five workflow templates accumulated where five were wanted: once
   * anything references a workflow -- a stage, a requirement label, a branch
   * run -- this delete fails on a foreign key, the failure was thrown away,
   * and the unconditional insert below then added another five. Five seeds,
   * five copies of each name.
   */
  if (includeWorkflows) {
    const { error: wfDelErr } = await admin.from('workflows').delete()
      .eq('organization_id', organizationId).in('created_by', seatIds)
    if (wfDelErr) {
      throw new Error(
        `Could not clear the demo workflow templates: ${wfDelErr.message}. `
        + 'Something still references them -- a stage, a requirement label or a '
        + 'branch run. Remove those first rather than leaving the teardown '
        + 'half-done.',
      )
    }
  }
}

/**
 * The coverage rows this seeder wants, reconciled against the rows that are
 * already there, writing only the difference.
 *
 * Returns how many it inserted, updated and left alone, so the caller can
 * report that a repeat run wrote nothing -- which is the only way to see that
 * the convergence works rather than to assume it.
 */
export async function seedCoverageConverging(
  admin: Admin,
  organizationId: string,
  seatIds: string[],
  desired: CoverageRow[],
): Promise<{ inserted: number; updated: number; unchanged: number }> {
  const { data, error: readErr } = await admin.from('coverage')
    .select('id, asset_id, user_id, analyst_name, start_date, is_active, notes, coverage_scope')
    .eq('organization_id', organizationId).in('user_id', seatIds)
  if (readErr) throw new Error(`Could not read existing coverage: ${readErr.message}`)

  /*
   * Named, rather than left to inference.
   *
   * `deno check` could not infer a row shape from the builder here, so every
   * field read below came back as TS2339 "does not exist on type '{}'" and
   * the map callback as TS7006 -- seven diagnostics, which is exactly the
   * number that put repo-wide type errors over the `guard:types` ceiling
   * (8033 against 8026) and failed `guard:edge` at the same time.
   *
   * The shape is not a guess: it is the column list in the `.select()` two
   * lines above, and `ExistingCoverage` sits beside it so the two have to be
   * edited together. Nullability follows the table -- `notes` is the only
   * one of these that is nullable, and the comparison below already treats
   * it that way.
   */
  const existing = (data ?? []) as ExistingCoverage[]

  const key = (r: { asset_id: string; user_id: string }) => `${r.asset_id}|${r.user_id}`
  const byKey = new Map<string, ExistingCoverage>(existing.map((r) => [key(r), r]))

  const toInsert: CoverageRow[] = []
  const toUpdate: { id: string; patch: Partial<CoverageRow> }[] = []
  let unchanged = 0

  for (const row of desired) {
    const found = byKey.get(key(row))
    if (!found) {
      toInsert.push(row)
      continue
    }
    /* Compared field by field. A row that matches is skipped entirely --
     * not re-written with the same values, because the trigger cannot tell
     * the difference and would log it as a change. */
    const patch: Partial<CoverageRow> = {}
    if (found.analyst_name !== row.analyst_name) patch.analyst_name = row.analyst_name
    if (found.start_date !== row.start_date) patch.start_date = row.start_date
    if (found.is_active !== row.is_active) patch.is_active = row.is_active
    if ((found.notes ?? null) !== (row.notes ?? null)) patch.notes = row.notes
    if (found.coverage_scope !== row.coverage_scope) patch.coverage_scope = row.coverage_scope

    if (Object.keys(patch).length === 0) unchanged += 1
    else toUpdate.push({ id: found.id, patch })
  }

  if (toInsert.length) {
    const { error } = await admin.from('coverage').insert(toInsert)
    if (error) throw new Error(`Failed to insert coverage: ${error.message}`)
  }
  for (const u of toUpdate) {
    const { error } = await admin.from('coverage').update(u.patch).eq('id', u.id)
    if (error) throw new Error(`Failed to update coverage ${u.id}: ${error.message}`)
  }

  return { inserted: toInsert.length, updated: toUpdate.length, unchanged }
}

/**
 * Seed the research side. Assumes the caller has verified platform-admin
 * status AND that the organization is allowlisted.
 */
export async function seedResearch(
  admin: Admin,
  organizationId: string,
  /**
   * Unused. Kept so the call in index.ts reads in the same order as the
   * portfolio seeding that precedes it. Research rows attach to assets and
   * ideas, not to a portfolio: coverage has a nullable portfolio_id, and
   * leaving it null is correct for org-scope coverage.
   */
  _portfolioId: string,
  seats: SeatIds,
  names: SeatNames,
  /** Links reviews to real idea rows the main seeder inserted. */
  ideasByAssetId: Map<string, string>,
): Promise<ResearchSeedCounts> {
  const seatIds = [seats.analyst, seats.pm, seats.cio]
  const idFor = (seat: Seat) => seats[seat]
  const nameFor = (seat: Seat) => names[seat]

  // ── Resolve symbols against EXISTING global assets ──────────────────
  // Never insert. A symbol that is absent is reported, not created.
  const symbols = allSymbols()
  const { data: assetRows, error: assetErr } = await admin
    .from('assets')
    .select('id, symbol')
    .in('symbol', symbols)

  if (assetErr) throw new Error(`Failed to resolve assets: ${assetErr.message}`)

  const assetId = new Map<string, string>(
    (assetRows || []).map((a: { id: string; symbol: string }) => [a.symbol, a.id]),
  )
  const skipped = symbols.filter(s => !assetId.has(s))

  // ── Idempotence: clear our own prior rows ───────────────────────────
  await deleteResearchRows(admin, organizationId, seatIds)

  // ── Coverage ────────────────────────────────────────────────────────
  const coverageRows: CoverageRow[] = COVERAGE
    .filter(c => assetId.has(c.symbol))
    .map(c => ({
      organization_id: organizationId,
      asset_id: assetId.get(c.symbol)!,
      user_id: idFor(c.seat),
      analyst_name: nameFor(c.seat),
      created_by: idFor(c.seat),
      notes: c.note,
      is_active: true,
      coverage_scope: 'org',
      /*
       * A FIXED date, not `daysAgoIso(365)`.
       *
       * Relative to today, this value moves every calendar day, so the
       * convergence below would see a real difference and write a real
       * `dates_changed` record -- once a day, forever, describing nothing
       * that happened. "Coverage began on this date" is a fact about the
       * narrative, so it is written down rather than recomputed.
       */
      start_date: COVERAGE_START_DATE,
    }))

  const cov = await seedCoverageConverging(admin, organizationId, seatIds, coverageRows)
  console.log(
    `coverage: ${cov.inserted} inserted, ${cov.updated} updated, `
    + `${cov.unchanged} already correct and left alone`,
  )

  // ── Research notes ──────────────────────────────────────────────────
  const noteRows = NOTES
    .filter(n => assetId.has(n.symbol))
    .map(n => ({
      organization_id: organizationId,
      asset_id: assetId.get(n.symbol)!,
      title: n.title,
      content: n.body,
      created_by: idFor(n.seat),
      created_at: daysAgoIso(n.daysAgo),
      updated_at: daysAgoIso(n.daysAgo),
      is_deleted: false,
    }))

  if (noteRows.length) {
    const { error } = await admin.from('asset_notes').insert(noteRows)
    if (error) throw new Error(`Failed to seed asset notes: ${error.message}`)
  }

  // ── Valuation scenarios ─────────────────────────────────────────────
  //
  // These go on `analyst_price_targets`, which is what the asset
  // workspace reads (useAssetWorkspace, useAnalystPriceTargets,
  // MobileCaseTargets, PriceTargetHistoryChart, useTargetOutcomes and
  // fifteen other call sites). It carries a real `probability` column, so
  // nothing has to be folded into the reasoning text.
  //
  // Scenarios are resolved against the GLOBAL defaults and never created:
  // scenarios_set_organization_id() derives the tenant from
  // current_org_id(), which is null under service_role, so an insert here
  // would raise rather than silently mis-tenant a row.
  const scenarioRows = await admin
    .from('scenarios')
    .select('id, asset_id, name')
    .eq('is_default', true)
    .in('asset_id', [...assetId.values()])

  if (scenarioRows.error) {
    throw new Error(`Failed to resolve scenarios: ${scenarioRows.error.message}`)
  }

  const scenarioKey = (aid: string, name: string) => `${aid}:${name}`
  const scenarioId = new Map<string, string>(
    (scenarioRows.data || []).map((s: { id: string; asset_id: string; name: string }) => [
      scenarioKey(s.asset_id, s.name),
      s.id,
    ]),
  )

  /** Valuations whose scenario does not exist as a global default. */
  const skippedValuations: string[] = []

  const valuations = VALUATIONS.filter(v => {
    const aid = assetId.get(v.symbol)
    if (!aid) return false
    if (!scenarioId.has(scenarioKey(aid, v.scenarioName))) {
      skippedValuations.push(`${v.symbol} ${v.scenarioName}`)
      return false
    }
    return true
  })

  // Insert at the ORIGINAL price. A revision is applied afterwards as a
  // real update, so the superseded number lands in
  // analyst_price_target_history exactly as it would for a person.
  const aptRows = valuations.map(v => ({
    organization_id: organizationId,
    asset_id: assetId.get(v.symbol)!,
    scenario_id: scenarioId.get(scenarioKey(assetId.get(v.symbol)!, v.scenarioName))!,
    user_id: idFor(v.seat),
    price: v.price,
    probability: v.probability,
    reasoning: v.reasoning,
    timeframe: v.timeframe ?? '12 months',
    timeframe_type: 'preset',
    is_rolling: false,
    is_official: true,
    created_at: daysAgoIso(v.daysAgo),
    updated_at: daysAgoIso(v.daysAgo),
  }))

  let insertedTargets: { id: string; asset_id: string; scenario_id: string }[] = []
  if (aptRows.length) {
    const { data, error } = await admin.from('analyst_price_targets').insert(aptRows)
      .select('id, asset_id, scenario_id')
    if (error) throw new Error(`Failed to seed analyst price targets: ${error.message}`)
    insertedTargets = data || []
  }

  const targetIdFor = (symbol: string, name: string): string | undefined => {
    const aid = assetId.get(symbol)
    if (!aid) return undefined
    const sid = scenarioId.get(scenarioKey(aid, name))
    if (!sid) return undefined
    return insertedTargets.find(t => t.asset_id === aid && t.scenario_id === sid)?.id
  }

  // ── Revisions: the existing history mechanism, not a second row ─────
  let revisions = 0
  for (const v of valuations) {
    if (!v.revisedTo) continue
    const id = targetIdFor(v.symbol, v.scenarioName)
    if (!id) continue

    const { error } = await admin.from('analyst_price_targets').update({
      price: v.revisedTo.price,
      probability: v.revisedTo.probability,
      reasoning: v.revisedTo.reasoning,
      updated_at: daysAgoIso(v.revisedTo.daysAgo),
    }).eq('id', id).eq('organization_id', organizationId)

    if (error) throw new Error(`Failed to revise ${v.symbol} ${v.scenarioName}: ${error.message}`)
    revisions += 1
  }

  // ── Price target outcomes ───────────────────────────────────────────
  // create_outcome_for_target() already made one row per non-rolling
  // target on insert, and reset it on each revision above. It supplies
  // target_price, target_date and target_set_date, which are NOT NULL, and
  // set_price_target_outcome_org() derives organization_id from the parent
  // target. So this step UPDATES the rows the database created; it must
  // not insert them, and it must not set organization_id.
  let outcomesResolved = 0
  for (const v of valuations) {
    if (!v.outcome) continue
    const id = targetIdFor(v.symbol, v.scenarioName)
    if (!id) continue

    const { error } = await admin.from('price_target_outcomes').update({
      status: v.outcome.status,
      notes: v.outcome.notes,
      evaluated_at: daysAgoIso(v.outcome.evaluatedDaysAgo),
      price_at_expiry: v.outcome.priceAtExpiry,
      // The trigger stamps CURRENT_DATE. The narrative needs the date the
      // mark was actually set, or the ledger shows a target set today that
      // somehow already expired.
      target_set_date: daysAgoIso(v.daysAgo).slice(0, 10),
    }).eq('price_target_id', id)

    if (error) throw new Error(`Failed to resolve the ${v.symbol} ${v.scenarioName} outcome: ${error.message}`)
    outcomesResolved += 1
  }

  // ── The plain price_targets trio ────────────────────────────────────
  // The legacy Asset tab (createPriceTargetMutation) and the screener
  // (useScreenResults) still read this table, so the demo populates it
  // too, at the CURRENT price: it has no history concept and one row per
  // (organization, asset, type).
  //
  // This is only safe because 20261128120000 scoped its uniqueness key to
  // the organization. Under the old global UNIQUE (asset_id, type) these
  // inserts would have collided with another tenant's rows and, where
  // they did not, claimed the slot for every other tenant.
  //
  // ANALYST SEAT ONLY. This table has one row per (organization, asset,
  // type) with no author in the key, so it can hold exactly one firm view
  // per scenario. The portfolio manager's resolved marks above share a
  // scenario with the analyst's live ones, and including them here would
  // collide on (organization, asset, type).
  const typeFor: Record<string, string> = { Bull: 'bull', Base: 'base', Bear: 'bear' }
  const ptRows = valuations.filter(v => v.seat === 'analyst').map(v => ({
    organization_id: organizationId,
    asset_id: assetId.get(v.symbol)!,
    type: typeFor[v.scenarioName],
    price: v.revisedTo ? v.revisedTo.price : v.price,
    timeframe: '12 months',
    reasoning: v.revisedTo ? v.revisedTo.reasoning : v.reasoning,
    created_by: idFor(v.seat),
    created_at: daysAgoIso(v.daysAgo),
    updated_at: daysAgoIso(v.revisedTo ? v.revisedTo.daysAgo : v.daysAgo),
  }))

  if (ptRows.length) {
    const { error } = await admin.from('price_targets').insert(ptRows)
    if (error) throw new Error(`Failed to seed price targets: ${error.message}`)
  }

  // ── Decision reviews ────────────────────────────────────────────────
  // decision_reviews carries exactly ONE typed subject per row, enforced
  // by a CHECK constraint: trade_queue_item_id requires
  // subject_type 'idea'. We link to the idea rows the main seeder
  // inserted where one exists for the symbol, and skip the review
  // otherwise rather than writing subject_type 'unknown', which would be
  // an untyped record and exactly what this product is against.
  const reviewRows = REVIEWS
    .filter(r => assetId.has(r.symbol))
    .map(r => {
      const aid = assetId.get(r.symbol)!
      const ideaId = ideasByAssetId.get(aid)
      if (!ideaId) return null
      return {
        organization_id: organizationId,
        decision_id: ideaId,
        subject_type: 'idea',
        trade_queue_item_id: ideaId,
        decision_quality: r.decisionQuality,
        thesis_played_out: r.thesisPlayedOut,
        sizing_quality: r.sizingQuality,
        process_note: r.processNote,
        reviewed_by: idFor(r.seat),
        reviewed_at: daysAgoIso(r.daysAgo),
        created_at: daysAgoIso(r.daysAgo),
        updated_at: daysAgoIso(r.daysAgo),
      }
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)

  if (reviewRows.length) {
    const { error } = await admin.from('decision_reviews').insert(reviewRows)
    if (error) throw new Error(`Failed to seed decision reviews: ${error.message}`)
  }

  // ── Workflows ───────────────────────────────────────────────────────
  // No automation rules, no auto-branching. See the header note on drift.
  const workflowRows = WORKFLOWS.map(w => ({
    organization_id: organizationId,
    name: w.name,
    description: w.description,
    scope_type: w.scope,
    created_by: idFor(w.seat),
    status: 'active',
    is_default: false,
    is_public: true,
    auto_create_branch: false,
    archived: false,
    deleted: false,
    created_at: daysAgoIso(200),
    updated_at: daysAgoIso(200),
  }))

  /*
   * Insert only the names that are not already there.
   *
   * This was an unconditional insert paired with a delete whose error was
   * discarded, which is how twenty-five templates accumulated where five
   * were wanted -- five identically named copies of each, twenty of them
   * empty shells on screen. The delete now reports its failures, and this
   * no longer adds a second copy of a name that exists.
   *
   * Matched on (organization_id, name) rather than on an id, because the
   * rows are created without one and the name is what a reader sees twice.
   */
  const { data: liveWf, error: wfReadErr } = await admin.from('workflows')
    .select('name').eq('organization_id', organizationId).is('parent_workflow_id', null)
  if (wfReadErr) throw new Error(`Could not read existing workflows: ${wfReadErr.message}`)

  const haveName = new Set((liveWf ?? []).map((w: { name: string }) => w.name))
  const missingWf = workflowRows.filter(w => !haveName.has(w.name))

  if (missingWf.length) {
    const { error: wfErr } = await admin.from('workflows').insert(missingWf)
    if (wfErr) throw new Error(`Failed to seed workflows: ${wfErr.message}`)
  }
  console.log(
    `workflow templates: ${missingWf.length} inserted, `
    + `${workflowRows.length - missingWf.length} already present and left alone`,
  )

  return {
    coverage: coverageRows.length,
    notes: noteRows.length,
    analyst_price_targets: aptRows.length,
    valuation_revisions: revisions,
    outcomes_resolved: outcomesResolved,
    price_targets: ptRows.length,
    decision_reviews: reviewRows.length,
    workflows: workflowRows.length,
    skipped_symbols: skipped,
    skipped_valuations: skippedValuations,
  }
}
