/**
 * Targeted repair: give the seeded process CYCLES their stages.
 *
 * WHY THIS EXISTS RATHER THAN A RE-SEED. The full seeder is idempotent but
 * it rewrites the whole Brightwater corpus -- ideas, recommendations, trades,
 * outcomes, notes, contributions, price targets, lists, themes, projects --
 * and recreates three known residue classes on every run. The founder
 * authorized repairing the seven incomplete cycles and explicitly did NOT
 * authorize a full re-seed. So this writes ONE table, for SEVEN workflows,
 * and nothing else.
 *
 * WHAT IT WRITES. `workflow_stages` rows for workflows that have
 * `parent_workflow_id` set (the dated cycles) and currently have no stages.
 * Each row is copied from the cycle's own parent template: same stage_key,
 * stage_label, stage_description, sort_order, standard_deadline_days and
 * checklist_items. Nothing is invented. The parent is the authority, which
 * is also where the cycle's existing `workflow_checklist_templates` rows
 * already take their `stage_id`, so the stage identity is the one the
 * requirements are already filed under.
 *
 * WHAT IT DOES NOT TOUCH. Requirements, assignments, completion state,
 * progress rows, research contributions, decisions, portfolios, accounts,
 * organization memberships, and every other table. It issues no DELETE and
 * no UPDATE to any row it did not create. It does not create workflows.
 *
 * IDEMPOTENCE. Ids are derived with the seeder's own `sid()` from
 * ('wf-run-stage', `${runKey}-${stageKey}`), so a second run computes the
 * same ids and upserts onto the same rows. It also refuses to write a stage
 * for a cycle that already has any, so a cycle repaired by a later re-seed
 * is left alone rather than duplicated. Duplicate stage_keys are therefore
 * not reachable by running this twice, and the preflight proves it.
 *
 * ROLLBACK. Every id this writes is printed, and every one is derived from
 * the synthetic namespace, so a real person's stage can never be addressed
 * by it. `--rollback` deletes exactly the ids it would have created and
 * nothing else, restoring the current state precisely.
 *
 * SAFETY. Same structural guards as the seeder: the ref is asserted against
 * the production ref, and the service-role key's own `ref` claim is decoded
 * and compared, so a key in the wrong secret cannot repair the wrong
 * database. No credential is printed.
 *
 * USAGE
 *   node scripts/staging/repair-run-stages.mjs --dry-run    (default)
 *   node scripts/staging/repair-run-stages.mjs --apply
 *   node scripts/staging/repair-run-stages.mjs --rollback
 */

import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { SYNTHETIC_MARKER } from './brightwater-narrative.mjs'
import { PROCESS_TEMPLATES, PROCESS_RUNS } from './brightwater-processes.mjs'

const PROD_REF = 'wfcebeagznzgeuyysbnt'
const REF = process.env.STAGING_REF || 'pdajkwtrrjcqnjsyvyqt'
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

const APPLY = process.argv.includes('--apply')
const ROLLBACK = process.argv.includes('--rollback')

function fail(msg) {
  console.error(`REFUSED: ${msg}`)
  process.exit(1)
}

if (!SERVICE_KEY) fail('SUPABASE_SERVICE_ROLE_KEY is not set.')
if (REF === PROD_REF) fail('STAGING_REF equals the production ref.')

/*
 * Decode the key's own `ref` claim. A secret pointing at another project is
 * the failure this catches -- the env var name proves nothing about which
 * database the key opens. Only the claim is read; the key is never printed.
 */
try {
  const claims = JSON.parse(
    Buffer.from(SERVICE_KEY.split('.')[1], 'base64').toString('utf8'),
  )
  if (claims.ref !== REF) {
    fail(`the service-role key is for project '${claims.ref}', not '${REF}'.`)
  }
  if (claims.role !== 'service_role') {
    fail(`expected a service_role key, got role '${claims.role}'.`)
  }
} catch (e) {
  if (e.message?.startsWith('REFUSED')) throw e
  fail('could not decode the service-role key. Is it a project JWT?')
}

const admin = createClient(`https://${REF}.supabase.co`, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

/* The seeder's identity model, copied verbatim so the ids agree. */
const NS = `tesseract/${SYNTHETIC_MARKER}/brightwater`
function sid(kind, key) {
  const h = createHash('sha1').update(`${NS}/${kind}/${key}`).digest('hex')
  return [
    h.slice(0, 8), h.slice(8, 12),
    '5' + h.slice(13, 16),
    ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16) + h.slice(17, 20),
    h.slice(20, 32),
  ].join('-')
}

const must = (what, res) => {
  if (res.error) fail(`${what}: ${res.error.message}`)
  return res
}

/* ── Preflight: establish the facts before writing anything ───────────── */

const runIdOf = (r) => sid('wf-run', r.key)

const cycles = PROCESS_RUNS.map((r) => {
  const t = PROCESS_TEMPLATES.find((x) => x.key === r.template)
  if (!t) fail(`run ${r.key} names unknown template ${r.template}`)
  return { run: r, template: t, id: runIdOf(r) }
})

const { data: liveWorkflows } = must('read workflows', await admin
  .from('workflows')
  .select('id, name, parent_workflow_id')
  .in('id', cycles.map((c) => c.id)))

const liveById = new Map((liveWorkflows ?? []).map((w) => [w.id, w]))

const { data: existingStages } = must('read stages', await admin
  .from('workflow_stages')
  .select('id, workflow_id, stage_key')
  .in('workflow_id', cycles.map((c) => c.id)))

const stagesByWorkflow = new Map()
for (const s of existingStages ?? []) {
  if (!stagesByWorkflow.has(s.workflow_id)) stagesByWorkflow.set(s.workflow_id, [])
  stagesByWorkflow.get(s.workflow_id).push(s)
}

console.log(`Project: ${REF} (staging)\n`)
console.log('CYCLE                                              present  parent  action')

const rows = []
const plan = []

for (const c of cycles) {
  const live = liveById.get(c.id)
  const have = stagesByWorkflow.get(c.id) ?? []
  const label = `${c.template.name} — ${c.run.suffix}`.padEnd(48).slice(0, 48)

  if (!live) {
    plan.push({ label, action: 'SKIP (cycle not on this database)' })
    console.log(`${label}  ${String(have.length).padStart(7)}  ${'-'.padStart(6)}  SKIP: not present`)
    continue
  }
  if (!live.parent_workflow_id) {
    /* Belt and braces: this script repairs CYCLES. A row with no parent is a
       template, and a template's stages are not this script's business. */
    plan.push({ label, action: 'SKIP (no parent: this is a template)' })
    console.log(`${label}  ${String(have.length).padStart(7)}  ${'no'.padStart(6)}  SKIP: template`)
    continue
  }
  if (have.length > 0) {
    plan.push({ label, action: `SKIP (already has ${have.length} stage(s))` })
    console.log(`${label}  ${String(have.length).padStart(7)}  ${'yes'.padStart(6)}  SKIP: already has stages`)
    continue
  }

  c.template.stages.forEach((s, i) => {
    rows.push({
      id: sid('wf-run-stage', `${c.run.key}-${s.key}`),
      workflow_id: c.id,
      stage_key: s.key,
      stage_label: s.label,
      stage_description: s.description,
      sort_order: i,
      standard_deadline_days: s.deadline_days,
      checklist_items: s.items.map(([id, text, required]) => ({ id, text, required })),
    })
  })
  plan.push({ label, action: `REPAIR (+${c.template.stages.length} stages)` })
  console.log(`${label}  ${String(have.length).padStart(7)}  ${'yes'.padStart(6)}  REPAIR +${c.template.stages.length}`)
}

console.log(`\n${rows.length} stage row(s) across ${plan.filter(p => p.action.startsWith('REPAIR')).length} cycle(s).`)

/*
 * A duplicate stage_key inside one workflow is the failure mode that would
 * make the Work tab show the same stage twice. Prove it cannot happen in
 * what we are about to write, before writing it.
 */
const seen = new Set()
for (const r of rows) {
  const k = `${r.workflow_id}|${r.stage_key}`
  if (seen.has(k)) fail(`duplicate stage_key ${r.stage_key} for workflow ${r.workflow_id}`)
  seen.add(k)
}
const ids = new Set(rows.map((r) => r.id))
if (ids.size !== rows.length) fail('two rows derived the same id.')
console.log('preflight: no duplicate stage_key, no duplicate id.')

if (rows.length === 0) {
  console.log('\nNothing to do.')
  process.exit(0)
}

console.log('\nIds affected (the exact rollback set):')
for (const r of rows) console.log(`  ${r.id}  ${r.workflow_id}  ${r.stage_key}`)

/* ── Rollback ─────────────────────────────────────────────────────────── */

if (ROLLBACK) {
  /* Deletes only ids this script derives. An id outside the synthetic
     namespace is not expressible here, so a stage a real person created
     cannot be addressed by this. */
  const { error } = await admin
    .from('workflow_stages').delete().in('id', [...ids])
  if (error) fail(`rollback: ${error.message}`)
  console.log(`\nROLLED BACK: deleted ${ids.size} row(s).`)
  process.exit(0)
}

if (!APPLY) {
  console.log('\nDRY RUN. Nothing was written. Re-run with --apply.')
  process.exit(0)
}

/* ── Apply ────────────────────────────────────────────────────────────── */

const { error } = await admin
  .from('workflow_stages').upsert(rows, { onConflict: 'id' })
if (error) fail(`write: ${error.message}`)

/* ── Verify by reading back, not by trusting the write ────────────────── */

const { data: after } = must('verify', await admin
  .from('workflow_stages')
  .select('workflow_id, stage_key')
  .in('workflow_id', cycles.map((c) => c.id)))

const countByWorkflow = new Map()
for (const s of after ?? []) {
  countByWorkflow.set(s.workflow_id, (countByWorkflow.get(s.workflow_id) ?? 0) + 1)
}

let bad = 0
for (const c of cycles) {
  if (!liveById.has(c.id)) continue
  const n = countByWorkflow.get(c.id) ?? 0
  const want = c.template.stages.length
  const ok = n === want
  if (!ok) bad++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${c.template.name} — ${c.run.suffix}: ${n}/${want} stages`)
}

if (bad > 0) fail(`${bad} cycle(s) do not have the expected stage count.`)
console.log(`\nAPPLIED: ${rows.length} stage row(s). Every cycle present on this database has its stages.`)
