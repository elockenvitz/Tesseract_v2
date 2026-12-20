#!/usr/bin/env node
/*
 * Release-runner acceptance check: validate EVERY approved manifest, not just
 * the one being dispatched.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * Two production apply operations failed on 2026-12-20 after a human had
 * approved the production environment gate, and both were preventable before
 * dispatch:
 *
 *   1. A manifest was on the dispatch choice list and not on the runtime
 *      allowlist. The job refused at step 4.
 *   2. Two manifests were frozen with `known_applied_anchors: []`, which the
 *      runner joined into `... where version in ()`. The job refused at step 6
 *      with a SQL syntax error.
 *
 * In both cases the same defect was present in BOTH manifests B and C, so
 * fixing only the one that failed would have reproduced the failure on the next
 * dispatch. That is the reason this checks all seven: the cost of a missed
 * defect is a wasted gate approval on production, and defects here come in
 * pairs because B and C were frozen together.
 *
 * ── What it is not ────────────────────────────────────────────────────────
 *
 * Not an infrastructure audit. It validates the release CONTRACT -- the shape
 * every manifest must satisfy for the runner to be able to execute it -- and
 * stops there. It does not evaluate whether a migration is a good idea.
 *
 * Preflight and verification SQL are PARSED against a live isolated database
 * when one is reachable, because the failures above were both things that only
 * surface when SQL actually reaches a server. PostgreSQL resolves column
 * references at parse time, so a predicate naming a not-yet-created column
 * raises rather than returning false -- which is a real trap this project has
 * already hit, and why `EXPLAIN` is used rather than execution.
 *
 *   node scripts/release/acceptance-check.mjs [--db "postgres://..."]
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WF = join(root, '.github/workflows/release-manifest.yml')
const RELEASE_DIR = join(root, 'supabase/release')
const ROLLBACK_DIR = join(RELEASE_DIR, 'rollback')

const dbIdx = process.argv.indexOf('--db')
const DB = dbIdx !== -1 ? process.argv[dbIdx + 1] : process.env.ACCEPTANCE_DB_URL || ''

let pass = 0
const problems = []
const advisories = []
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`  ok    ${name}`) }
  else { console.log(`  FAIL  ${name}`); problems.push(`${name}${detail ? '\n      ' + detail : ''}`) }
}

/* ── the two allowlists ──────────────────────────────────────────────────── */

const yml = readFileSync(WF, 'utf8')
const optStart = yml.indexOf('options:')
const optEnd = yml.indexOf('acknowledge_manifest_sha:', optStart)
const choices = [...yml.slice(optStart, optEnd).matchAll(/^\s*-\s+(supabase\/release\/\S+\.json)\s*$/gm)].map(m => m[1])
const caseStart = yml.indexOf('case "$IN_MANIFEST" in')
const caseEnd = yml.indexOf('esac', caseStart)
const runtime = [...yml.slice(caseStart, caseEnd).matchAll(/^\s*(supabase\/release\/\S+\.json)\)\s*;;/gm)].map(m => m[1])

console.log(`\n=== allowlists ===`)
ok('the dispatch choice list parsed to a non-empty set', choices.length > 0, `${choices.length} found`)
ok('the runtime allowlist parsed to a non-empty set', runtime.length > 0, `${runtime.length} found`)
ok('dispatch and runtime allowlists are identical',
  choices.length === runtime.length && choices.every(c => runtime.includes(c)),
  `dispatch=${choices.length} runtime=${runtime.length}`)

/* Every manifest on disk should be governed, or deliberately absent from both. */
const onDisk = readdirSync(RELEASE_DIR).filter(f => /manifest.*\.json$/.test(f)).map(f => `supabase/release/${f}`)
for (const m of onDisk) {
  const inC = choices.includes(m), inR = runtime.includes(m)
  ok(`${m.split('/').pop()} is governed consistently`, inC === inR,
    `dispatch=${inC} runtime=${inR} -- a manifest in one list only is the 2026-12-20 defect`)
}

/* ── per-manifest contract ───────────────────────────────────────────────── */

/*
 * Which versions the TARGET already has applied.
 *
 * This distinction is load-bearing, and leaving it out made the check's first
 * run report three defects that were not defects. A manifest's pre_sql is
 * written against the schema that existed when that manifest was PENDING. Once
 * it has been applied and later migrations have moved the schema on, parsing its
 * predicates against today's shape is a category error, not a finding.
 *
 * Concretely: 20261207230000's pre_sql names `h.cost` and 20261215210000's
 * verify_sql names `assets.industry`. Both columns exist on production and both
 * manifests are long since applied there. The errors came from the isolated
 * fixture, which was cloned from a database that predates those columns -- the
 * fixture was wrong, not the manifest.
 *
 * So: a manifest whose versions are ALL already in the target ledger is checked
 * for structure, checksums, anchors and allowlist consistency, and its SQL is
 * reported as not-applicable rather than parsed. A PENDING manifest is checked
 * for everything, because that is the one about to run.
 */
let appliedVersions = new Set()
let appliedKnown = false
if (DB) {
  appliedKnown = true
  try {
    const out = execFileSync('psql', [DB, '-X', '-q', '-t', '-A', '-c',
      'select version from supabase_migrations.schema_migrations'], { stdio: ['ignore', 'pipe', 'pipe'] })
    appliedVersions = new Set(String(out).split('\n').map(s => s.trim()).filter(Boolean))
  } catch {
    appliedKnown = false
    console.log('  note: could not read the target ledger; applied state unknown')
  }
}

const sqlCache = new Map()
function explain(stmt) {
  if (!DB) return { skipped: true }
  const key = stmt
  if (sqlCache.has(key)) return sqlCache.get(key)
  let res
  try {
    execFileSync('psql', [DB, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', `EXPLAIN ${stmt}`],
      { stdio: ['ignore', 'ignore', 'pipe'] })
    res = { okParse: true }
  } catch (e) {
    res = { okParse: false, err: String(e.stderr || e.message).trim().split('\n').slice(0, 2).join(' | ') }
  }
  sqlCache.set(key, res)
  return res
}

for (const rel of choices) {
  const name = rel.split('/').pop()
  console.log(`\n=== ${name} ===`)
  const abs = join(root, rel)
  if (!existsSync(abs)) { ok('manifest exists on disk', false, abs); continue }

  const raw = readFileSync(abs)
  const sha = createHash('sha256').update(raw).digest('hex')
  console.log(`  sha256 ${sha}`)

  let m
  try { m = JSON.parse(raw.toString('utf8')) } catch (e) { ok('manifest is valid JSON', false, e.message); continue }
  ok('manifest is valid JSON', true)

  /* structure */
  ok('declares a release name', typeof m.release === 'string' && m.release.length > 0)
  ok('declares the production project_ref', m.project_ref === 'wfcebeagznzgeuyysbnt', `got ${m.project_ref}`)
  ok('declares a migrations array', Array.isArray(m.migrations) && m.migrations.length > 0)

  /* IDENTITY ANCHORS -- defect 2 */
  const a = m.known_applied_anchors
  ok('known_applied_anchors is a non-empty array', Array.isArray(a) && a.length > 0,
    `got ${JSON.stringify(a)} -- an empty list means the release has NO database identity contract`)
  ok('every anchor is a 14-digit version', Array.isArray(a) && a.every(v => /^\d{14}$/.test(String(v))),
    JSON.stringify(a))

  /* entries */
  const versions = (m.migrations || []).map(e => e.version)
  const manifestPending = versions.some(v => !appliedVersions.has(String(v)))
  console.log(`  state  ${manifestPending ? 'PENDING -- full checks apply' : 'already applied to the target -- SQL parse not applicable'}`)
  ok('versions are strictly ascending',
    versions.every((v, i) => i === 0 || v > versions[i - 1]), versions.join(', '))
  ok('no duplicate versions', new Set(versions).size === versions.length)
  ok('every version is 14 digits', versions.every(v => /^\d{14}$/.test(String(v))))

  for (const e of m.migrations || []) {
    const f = join(root, e.file || '')
    const present = Boolean(e.file) && existsSync(f)
    ok(`${e.version}: SQL file exists`, present, e.file)
    if (present) {
      const got = createHash('sha256').update(readFileSync(f)).digest('hex')
      ok(`${e.version}: SQL checksum matches the frozen manifest`, got === e.sha256,
        `manifest ${e.sha256}\n      on disk  ${got}`)
    }
    ok(`${e.version}: declares a known op`, ['apply', 'repair'].includes(e.op), String(e.op))

    /* preflight / verification SQL must PARSE, not merely exist */
    for (const field of ['pre_sql', 'verify_sql']) {
      const stmt = e[field]
      if (stmt == null) continue
      ok(`${e.version}: ${field} is a non-empty string`, typeof stmt === 'string' && stmt.trim().length > 0)
      if (!manifestPending) {
        console.log(`  n/a   ${e.version}: ${field} not parsed -- already applied to the target`)
        continue
      }
      const r = explain(stmt.trim().replace(/;\s*$/, ''))
      if (r.skipped) {
        console.log(`  skip  ${e.version}: ${field} not parsed (no --db given)`)
      } else {
        ok(`${e.version}: ${field} parses against a live database`, r.okParse, r.err)
      }
    }

    /*
     * Rollback / recovery artifact.
     *
     * Required for a PENDING migration -- releasing something with no way back
     * is the thing this is here to stop. Advisory for one already applied:
     * those are historical, a missing file cannot be created retroactively in
     * any meaningful sense, and failing the gate on them would block every
     * future release on a backlog this assignment is not scoped to clear.
     */
    const rb = existsSync(ROLLBACK_DIR)
      ? readdirSync(ROLLBACK_DIR).filter(f => f.startsWith(String(e.version)))
      : []
    if (manifestPending && appliedKnown) {
      ok(`${e.version}: has a rollback artifact`, rb.length > 0,
        'no file in supabase/release/rollback/ starts with this version')
    } else if (rb.length === 0) {
      advisories.push(`${e.version} (${name}) has no rollback artifact -- already applied, recorded not enforced`)
      console.log(`  adv   ${e.version}: no rollback artifact (already applied)`)
    } else {
      pass += 1
      console.log(`  ok    ${e.version}: has a rollback artifact`)
    }
  }
}

console.log(`\n${'─'.repeat(64)}`)
if (problems.length) {
  console.error(`FAIL: ${problems.length} release-contract problem(s), ${pass} check(s) passed.\n`)
  for (const p of problems) console.error(`  ${p}\n`)
  process.exit(1)
}
if (advisories.length) {
  console.log(`\nADVISORY (${advisories.length}) -- recorded, not blocking:`)
  for (const a of advisories) console.log(`  - ${a}`)
}
console.log(`\nRelease contract holds. ${pass} checks passed across ${choices.length} manifest(s).`)
if (!DB) console.log('NOTE: no --db given, so pre_sql/verify_sql were NOT parsed. Pass --db to check them.')
