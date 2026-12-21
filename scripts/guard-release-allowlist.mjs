#!/usr/bin/env node
/**
 * The release workflow holds TWO manifest allowlists. They must agree.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * On 2026-12-20 manifest B was dispatched to production, the production
 * environment gate was approved by a human, and the job then refused at its
 * first step: "manifest 'supabase/release/price-provenance-install-manifest.json'
 * is not on the approved allowlist."
 *
 * Nothing was wrong with the manifest. `price-provenance-install-manifest.json`
 * had been added to the `workflow_dispatch` `options:` list when it was frozen,
 * and not to the runtime `case "$IN_MANIFEST" in` allowlist that step 4
 * enforces. One decision, two lists, one of them updated.
 *
 * The allowlist was right to refuse -- an unlisted manifest is indistinguishable
 * from an operator aiming the runner at an arbitrary file, which is precisely
 * what it is there to stop. So the fix is not to merge the lists or to drop one:
 * the dispatch list bounds what a human can SELECT, the runtime list bounds what
 * the runner will ACT ON, and defence in depth means they are allowed to be
 * separate. What is not allowed is for them to drift silently, and that is what
 * this guard watches.
 *
 * This is the same defect class as the 2026-12-14 remediation that revoked
 * SELECT on `team_access_requests` and left INSERT, UPDATE and DELETE: a change
 * that names one of several places, applied to one of several places.
 *
 * ── What it checks ────────────────────────────────────────────────────────
 *
 *   1. Every dispatch choice appears in the runtime allowlist. A manifest a
 *      human can select but the runner refuses wastes a gate approval, which is
 *      exactly what happened.
 *   2. Every runtime-allowed manifest appears in the dispatch choices. A
 *      manifest the runner would act on but nobody can select is dead weight at
 *      best, and at worst a path reachable by editing a dispatch payload.
 *   3. Every manifest named by either list exists on disk.
 *
 * Exits non-zero and names the offending manifests. It never edits either list:
 * adding a manifest to a production release allowlist is an authorization
 * decision, not something a guard should perform on anyone's behalf.
 */

import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const WF = join(root, '.github/workflows/release-manifest.yml')

if (!existsSync(WF)) {
  console.error(`FAIL: ${WF} not found.`)
  process.exit(1)
}
const yml = readFileSync(WF, 'utf8')

/*
 * Parse the dispatch choices from the `options:` block.
 *
 * Anchored on the indented `- supabase/release/*.json` list items rather than on
 * a contiguous run of lines: the real block has explanatory comments interleaved
 * between entries, and a "consecutive lines" pattern silently stops at the first
 * comment. An earlier version of this check did exactly that and reported 2 of
 * the 7 entries -- a guard that reads less than it claims to is worse than none,
 * because its pass is believed.
 */
const optStart = yml.indexOf('options:')
const optEnd = yml.indexOf('acknowledge_manifest_sha:', optStart)
if (optStart === -1 || optEnd === -1) {
  console.error('FAIL: could not locate the options: block in release-manifest.yml.')
  process.exit(1)
}
const choices = [...yml.slice(optStart, optEnd).matchAll(/^\s*-\s+(supabase\/release\/\S+\.json)\s*$/gm)]
  .map(m => m[1])

/* Parse the runtime allowlist from the case/esac arms. */
const caseStart = yml.indexOf('case "$IN_MANIFEST" in')
const caseEnd = yml.indexOf('esac', caseStart)
if (caseStart === -1 || caseEnd === -1) {
  console.error('FAIL: could not locate the runtime case/esac allowlist.')
  process.exit(1)
}
const runtime = [...yml.slice(caseStart, caseEnd).matchAll(/^\s*(supabase\/release\/\S+\.json)\)\s*;;/gm)]
  .map(m => m[1])

if (choices.length === 0 || runtime.length === 0) {
  console.error(`FAIL: parsed ${choices.length} dispatch choice(s) and ${runtime.length} runtime entr(ies).`)
  console.error('An empty parse would make every comparison below vacuously true. Refusing to pass.')
  process.exit(1)
}

const problems = []
for (const c of choices) {
  if (!runtime.includes(c)) {
    problems.push(
      `${c}\n      is a DISPATCH CHOICE but is NOT on the runtime allowlist.\n`
      + '      A human can select it, approve the production gate, and the job will\n'
      + '      then refuse at step 4. Add it to the case/esac block.',
    )
  }
}
for (const r of runtime) {
  if (!choices.includes(r)) {
    problems.push(
      `${r}\n      is on the RUNTIME ALLOWLIST but is NOT a dispatch choice.\n`
      + '      Nothing can select it through the UI. Either add it to options: or\n'
      + '      remove it from the case/esac block.',
    )
  }
}
for (const m of new Set([...choices, ...runtime])) {
  if (!existsSync(join(root, m))) {
    problems.push(`${m}\n      is named by an allowlist but does NOT exist on this commit.`)
  }
}

console.log(`  dispatch choices:  ${choices.length}`)
console.log(`  runtime allowlist: ${runtime.length}`)
for (const m of new Set([...choices, ...runtime])) {
  const inC = choices.includes(m)
  const inR = runtime.includes(m)
  console.log(`    ${inC && inR ? 'ok  ' : 'DRIFT'}  ${inC ? 'dispatch' : '--------'}  ${inR ? 'runtime' : '-------'}  ${m}`)
}

if (problems.length) {
  console.error(`\nFAIL: ${problems.length} release-allowlist problem(s).\n`)
  for (const p of problems) console.error(`  ${p}\n`)
  console.error('  The allowlist is a security control. Fix the drift; do not remove it.')
  process.exit(1)
}

console.log(`\nRelease allowlists agree. ${choices.length} manifest(s) authorized consistently.`)
