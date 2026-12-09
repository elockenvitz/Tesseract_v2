#!/usr/bin/env node
/**
 * Fail on a NEW TypeScript diagnostic, independently of the aggregate ceiling.
 *
 *   node scripts/typecheck-new-diagnostics.mjs           check against baseline
 *   node scripts/typecheck-new-diagnostics.mjs --accept   rewrite the baseline
 *
 * Complements `typecheck-cards.mjs`, which holds the repo-wide total. Both are
 * needed: the ceiling stops the backlog growing in bulk, this stops a specific
 * new defect hiding inside an unchanged or falling total. On 2026-12-02 two
 * `TS2304: Cannot find name 'totalValue'` diagnostics shipped to production
 * under a green required check for exactly that reason.
 *
 * ── Exit status is the product ───────────────────────────────────────────
 *
 * Never put this on the left of a pipe. `node script | tail` reports the exit
 * code of `tail`, which is always 0, and the guard silently stops guarding.
 * Redirect to a file and read the file instead:
 *
 *   npm run guard:types:new > out.log 2>&1; echo "EXIT=$?"
 *
 * The same hazard is why this script runs tsc with execFileSync and inspects
 * `status` itself rather than shelling out through a pipeline.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import {
  parseDiagnostics,
  compareToBaseline,
  isFailure,
  nextBaseline,
  describeFingerprint,
  RUNTIME_CRITICAL_CODES,
} from './lib/ts-diagnostics.mjs'
import { parseTscOutput, assessTscCompletion } from './lib/tsc-report.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
/*
 * ── Why this is NOT in docs/audit/baselines/ ─────────────────────────────
 *
 * It was, and that path could never have worked. `.gitignore` line 68 is
 * `docs/audit/baselines/*.json`, so the baseline would have been written
 * locally, never committed, and `existsSync` would have been false in CI --
 * the guard failing every pull request with "no baseline", or worse, someone
 * "fixing" that by treating a missing baseline as an empty one, which passes
 * everything.
 *
 * That ignore rule is deliberate and should not be widened here. It exists
 * because a sanitized security inventory is still a complete map of the
 * product's tenant boundaries, and the directory's README governs exactly
 * two committed exceptions, each approved and each narrowed by name. This
 * file is not that kind of artifact: it holds source paths, TS error codes
 * and compiler messages, and nothing about the security surface. Adding a
 * third negation would make a security exception look broader than it is,
 * for a file with no security content, so the file moved out of the
 * directory instead of the rule bending around it.
 *
 * It MUST be committed. It is the contract this guard checks against; a
 * gitignored contract is the failure mode `guard:mcp-readonly` already
 * documents, where the only copy lives on one laptop.
 */
const BASELINE = resolve(ROOT, 'docs/audit/typescript-diagnostics-baseline.json')
const PROJECT = 'tsconfig.app.json'

/**
 * Run tsc and return its output AND its exit status.
 *
 * tsc exits non-zero whenever it reports any diagnostic, so a non-zero status
 * is normal here and is NOT by itself a failure. What matters is telling that
 * apart from a run that never type-checked anything: a bad config, an OOM, a
 * missing tsconfig. Those also exit non-zero but print no parseable
 * diagnostics, and "no diagnostics" must never read the same as "no
 * diagnostics could be collected".
 *
 * The discriminator is NOT a summary line. An earlier version of this script
 * looked for `Found N errors`, and that was wrong: with `--pretty` off --
 * the default whenever stdout is not a TTY, so always in CI and always under
 * a redirect -- tsc prints the diagnostic lines and NO summary. The check
 * therefore fired on every real run and refused to write a baseline.
 *
 * It failed closed, which is the right direction to be wrong in. But it was
 * a second, weaker completion heuristic invented next to a working one.
 * `scripts/lib/tsc-report.mjs` already owns this question for the repo-wide
 * ratchet and answers it far better: grammar diagnostics (TypeScript reports
 * those INSTEAD of type errors, so one syntax error silently empties the
 * whole result), compiler configuration and resolution errors, and a floor on
 * the number of source files tsc actually listed.
 *
 * Two completion authorities would eventually disagree, and the one that
 * disagreed quietly is the one that would still be trusted. So use that one.
 * `--listFiles` is what the file-count floor needs.
 */
function runTsc() {
  const args = [
    resolve(ROOT, 'node_modules/typescript/lib/tsc.js'),
    '-p', PROJECT,
    '--noEmit',
    '--listFiles',
  ]
  try {
    const stdout = execFileSync(process.execPath, args, {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    })
    return { stdout, status: 0 }
  } catch (err) {
    if (err.status == null) {
      // Never even started: ENOENT, OOM kill, signal.
      return { stdout: String(err.stdout || ''), status: null, fatal: err.message }
    }
    return { stdout: String(err.stdout || ''), status: err.status }
  }
}

/** Same floor as the repo-wide ratchet: fewer listed files means no program. */
const MIN_FILES = 2200

function loadBaseline() {
  if (!existsSync(BASELINE)) return null
  try {
    const raw = JSON.parse(readFileSync(BASELINE, 'utf8'))
    return raw.diagnostics || {}
  } catch (err) {
    console.error(`FAIL: baseline at ${BASELINE} is not readable JSON: ${err.message}`)
    console.error('Not treating an unreadable baseline as an empty one -- that would pass everything.')
    process.exit(1)
  }
}

function main() {
  const accept = process.argv.includes('--accept')

  console.log(`typecheck-new-diagnostics: running tsc -p ${PROJECT} --noEmit`)
  const { stdout, status, fatal } = runTsc()

  if (status === null) {
    console.error(`FAIL: tsc did not run: ${fatal}`)
    process.exit(1)
  }
  // Behaviour 5: a crashed run must not read as clean. Delegated to the
  // repo's existing completion authority rather than guessed at here.
  const report = parseTscOutput(stdout)
  const incomplete = assessTscCompletion(report, { minFiles: MIN_FILES })
  if (incomplete.length > 0) {
    console.error('FAIL: this run did not type-check the repository.')
    console.error('A run that collected no diagnostics is NOT a run with no diagnostics.')
    for (const problem of incomplete) console.error(`  ${problem}`)
    process.exit(1)
  }
  console.log(`  source files listed: ${report.files.length}`)

  const current = parseDiagnostics(stdout)
  console.log(`  diagnostics parsed: ${current.length}`)

  if (accept) {
    const { baseline, refused, refusedFingerprints, refusedOccurrences } = nextBaseline(current)
    if (refused.length > 0) {
      // Both numbers: several occurrences of one unbound identifier share a
      // single fingerprint, and reporting only the fingerprint count
      // understates what is actually wrong with the program.
      console.error(
        `FAIL: refusing to baseline ${refusedOccurrences} runtime-critical diagnostic(s)`
        + ` across ${refusedFingerprints} distinct fingerprint(s).`,
      )
      console.error('These mean the program is already broken. Fix them; do not accept them.')
      for (const r of refused) {
        console.error(`  x${r.count}  ${describeFingerprint(r.fingerprint)}`)
      }
      process.exit(1)
    }
    writeFileSync(
      BASELINE,
      `${JSON.stringify({
        note: 'Known TypeScript diagnostics, keyed by file+code+message and counted. '
          + 'Regenerate ONLY with `npm run guard:types:accept`, and expect the diff to be '
          + 'reviewed: a growing baseline is new debt, not a formality. Runtime-critical '
          + `codes (${RUNTIME_CRITICAL_CODES.join(', ')}) are refused and can never appear here.`,
        project: PROJECT,
        capturedAt: new Date().toISOString(),
        total: current.length,
        diagnostics: baseline,
      }, null, 2)}\n`,
    )
    console.log(`  wrote ${Object.keys(baseline).length} fingerprint(s), ${current.length} diagnostic(s)`)
    console.log('PASS (baseline written)')
    return
  }

  const baseline = loadBaseline()
  if (baseline === null) {
    console.error(`FAIL: no baseline at ${BASELINE}.`)
    console.error('Create it with `npm run guard:types:accept` and commit it.')
    process.exit(1)
  }

  const v = compareToBaseline(current, baseline)

  console.log(`  baseline total: ${v.baselineTotal}`)
  console.log(`  current total:  ${v.currentTotal}`)
  if (v.removed.length > 0) console.log(`  debt paid down: ${v.removed.length}`)
  for (const mv of v.moves) {
    console.log(`  move recognised: ${mv.from} -> ${mv.to} (${mv.count} diagnostic(s), none forgiven)`)
  }

  if (v.critical.length > 0) {
    console.error(`\n  ${v.critical.length} RUNTIME-CRITICAL diagnostic(s). The program is broken, not under-typed:`)
    for (const d of v.critical) {
      console.error(`    ${d.file}(${d.line},${d.column}): ${d.code}: ${d.message}`)
    }
  }

  if (v.added.length > 0) {
    console.error(`\n  ${v.added.length} NEW diagnostic(s) not in the baseline:`)
    for (const fp of v.added) console.error(`    ${describeFingerprint(fp)}`)
  }

  if (isFailure(v)) {
    console.error(
      `\nFAIL: ${v.added.length} new, ${v.critical.length} runtime-critical.`
      + `${v.currentTotal <= v.baselineTotal
        ? ' Note the total did NOT rise -- which is exactly why the aggregate ceiling cannot catch this.'
        : ''}`,
    )
    process.exit(1)
  }

  // Passing means no NEW debt. It never means no debt.
  console.log(`\nPASS: no new diagnostics. ${v.currentTotal} known diagnostic(s) remain outstanding.`)
}

main()
