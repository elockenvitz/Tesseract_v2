#!/usr/bin/env node
/*
 * Does the readiness gate actually catch an incomplete hierarchy?
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * The gate grew structure assertions only AFTER the founder found the
 * hierarchy empty by reviewing staging himself. Before that, the gate read
 * CAMERA-READY over 0 org_chart_nodes, because it asserted row counts for
 * tables that were populated and never asserted the structure those counts
 * were standing in for.
 *
 * A gate written in response to a defect it did not catch has to prove it
 * would catch it now. Reasoning that "0 nodes is obviously below the
 * threshold of 6" is arithmetic about the threshold, not evidence about the
 * gate -- and asserting a threshold rather than its subject is precisely the
 * recurring defect class this repository documents.
 *
 * So this breaks the structure for real, runs the real gate, and requires it
 * to fail. Then it restores and requires the gate to pass again.
 *
 * ── Why it is safe on the recording environment ──────────────────────────
 *
 * It removes exactly ONE org_chart_node_member row -- captured in full
 * first, restored immediately, and the restore is verified. It runs in the
 * destructive acceptance lane, which already reverts what it probes and
 * which ends by re-running the gate. If this script dies between the break
 * and the restore, the acceptance workflow's own final gate reports NOT
 * READY rather than leaving a silently degraded demo.
 */
import { createClient } from '@supabase/supabase-js'
import { spawnSync } from 'node:child_process'

const REF = process.env.STAGING_REF
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const PROD_REF = 'wfcebeagznzgeuyysbnt'

const abort = (m) => { console.error(`\nABORT: ${m}`); process.exit(1) }

if (!REF) abort('STAGING_REF is not set.')
if (!SERVICE_KEY) abort('SUPABASE_SERVICE_ROLE_KEY is not set.')
if (REF === PROD_REF) abort('STAGING_REF is the production ref. Refusing.')
try {
  const c = JSON.parse(Buffer.from(SERVICE_KEY.split('.')[1], 'base64url').toString())
  if (c.ref !== REF) abort(`the key belongs to "${c.ref}", not "${REF}".`)
  if (c.role !== 'service_role') abort(`expected service_role, got "${c.role}".`)
} catch (e) { abort(`could not decode the key's claims: ${e.message}`) }

const admin = createClient(`https://${REF}.supabase.co`, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

/** Runs the real gate and reports only whether it passed. */
const runGate = () => {
  const r = spawnSync(process.execPath, ['scripts/staging/recording-readiness.mjs'], {
    env: process.env, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024,
  })
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

console.log(`project: ${REF} (staging)\n`)

// ── Baseline: the gate must pass before anything is broken ───────────────

console.log('baseline')
const before = runGate()
if (!before.ok) {
  console.log(before.out.split('\n').filter((l) => /NOT READY/.test(l)).join('\n'))
  abort('the gate already fails, so this self-test cannot attribute a failure to its injection. Fix staging first.')
}
console.log('  pass  the gate reports camera-ready before the injection\n')

// ── Capture one node member in full ──────────────────────────────────────

const { data: org } = await admin
  .from('organizations').select('id').eq('slug', 'brightwater-capital').maybeSingle()
if (!org) abort('Brightwater Capital is missing.')

const { data: nodes } = await admin
  .from('org_chart_nodes').select('id, name, parent_id')
  .eq('organization_id', org.id).eq('is_active', true)
const root = (nodes ?? []).find((n) => !n.parent_id)
if (!root) abort('no root node to probe.')

const { data: victims } = await admin
  .from('org_chart_node_members')
  .select('id, node_id, user_id, role, focus, is_coverage_admin, coverage_admin_blocked, created_by')
  .eq('node_id', root.id)
if (!victims?.length) abort('the root node has no members to probe.')
const victim = victims[0]

console.log(`injection: removing one member from the root node "${root.name}"`)

const restore = async () => {
  const { error } = await admin.from('org_chart_node_members').insert({
    node_id: victim.node_id,
    user_id: victim.user_id,
    role: victim.role,
    focus: victim.focus,
    is_coverage_admin: victim.is_coverage_admin,
    coverage_admin_blocked: victim.coverage_admin_blocked,
    created_by: victim.created_by,
  })
  return error
}

const { error: delErr } = await admin
  .from('org_chart_node_members').delete().eq('id', victim.id)
if (delErr) abort(`could not perform the injection: ${delErr.message}`)

// From here on, ALWAYS restore.
let verdict = 0
try {
  const broken = runGate()
  const named = broken.out.split('\n').filter((l) => /NOT READY/.test(l))

  if (broken.ok) {
    console.log('  FAIL  the gate still reported camera-ready with a member missing from the hierarchy')
    verdict = 1
  } else {
    const blamesStructure = named.some((l) =>
      /appear nowhere in the hierarchy|node member|not placed/i.test(l))
    if (!blamesStructure) {
      console.log('  FAIL  the gate failed, but not for the injected reason:')
      named.forEach((l) => console.log(`        ${l.trim()}`))
      verdict = 1
    } else {
      console.log('  pass  the gate caught it and named the right cause:')
      named.forEach((l) => console.log(`        ${l.trim()}`))
    }
  }
} finally {
  const rErr = await restore()
  if (rErr) {
    console.error(`\nCRITICAL: could not restore the removed member: ${rErr.message}`)
    console.error(`Row: node_id=${victim.node_id} user_id=${victim.user_id} role="${victim.role}"`)
    process.exit(1)
  }
  console.log('\nrestored the removed member')
}

// ── The restore has to be verified, not assumed ──────────────────────────

const after = runGate()
if (!after.ok) {
  console.log(after.out.split('\n').filter((l) => /NOT READY/.test(l)).join('\n'))
  abort('the gate still fails after the restore, so staging is NOT camera-ready. Re-run the seeder.')
}
console.log('  pass  the gate reports camera-ready again after the restore')

console.log('\n────────────────────────────────────────────────────────────')
if (verdict === 0) {
  console.log('THE HIERARCHY ASSERTIONS ARE NOT VACUOUS')
} else {
  console.log('THE GATE DID NOT CATCH ITS OWN FAILURE MODE')
}
process.exit(verdict)
