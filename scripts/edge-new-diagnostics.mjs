#!/usr/bin/env node
/**
 * Fail on a NEW Edge Function diagnostic, independently of any aggregate
 * ceiling.
 *
 *   node scripts/edge-new-diagnostics.mjs            check against baseline
 *   node scripts/edge-new-diagnostics.mjs --accept    rewrite the baseline
 *
 * ── Why the ceiling it replaces was not enough ────────────────────────────
 *
 * The `Edge functions (Deno)` job shipped on 2026-12-09 holding one number:
 * total errors must not exceed 53. That is exactly the protection the
 * frontend lane had before `typecheck-new-diagnostics.mjs`, and exactly the
 * protection that let two `TS2304: Cannot find name 'totalValue'` reach
 * production under a green required check. Remove one existing error, add a
 * different one, and the total is unchanged. The gate sees nothing.
 *
 * This is not hypothetical and it did not need an argument. On the same day,
 * in the frontend lane, a change moved six diagnostics away and brought two
 * back under a new filename. The repo-wide total FELL, from 8416 to 8412 --
 * and the per-diagnostic guard still failed, printing:
 *
 *     2 NEW diagnostic(s) not in the baseline:
 *       src/lib/services/holdings-snapshot-write.ts: TS2769: ...
 *     FAIL: 2 new, 0 runtime-critical. Note the total did NOT rise.
 *
 * A ceiling would have passed that. The Edge lane guards the most privileged
 * code in the system -- sixteen functions holding `service_role` clients --
 * so it is the last place that hole should stay open.
 *
 * ── What is reused, deliberately ──────────────────────────────────────────
 *
 * Everything except the parser. `scripts/lib/ts-diagnostics.mjs` already
 * does fingerprinting, baseline comparison, move detection and the refusal to
 * baseline a runtime-critical code, and none of that is `tsc`-specific. The
 * only new code is `lib/deno-diagnostics.mjs`, which reshapes Deno's output.
 * The mandate asked for the existing protection extended, not another
 * framework, and one parser is the whole difference.
 *
 * ── Exit status is the product ────────────────────────────────────────────
 *
 * Never put this on the left of a pipe. `node script | tail` reports tail's
 * exit code, which is always 0, and the guard silently stops guarding.
 * Redirect and read the file:
 *
 *   node scripts/edge-new-diagnostics.mjs > out.log 2>&1; echo "EXIT=$?"
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve, join, relative } from 'node:path'
import {
  compareToBaseline,
  isFailure,
  nextBaseline,
  describeFingerprint,
  describeDiagnostic,
  RUNTIME_CRITICAL_CODES,
} from './lib/ts-diagnostics.mjs'
import { parseDenoDiagnostics } from './lib/deno-diagnostics.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const FUNCTIONS = join(ROOT, 'supabase', 'functions')
const BASELINE = join(ROOT, 'docs', 'audit', 'edge-diagnostics-baseline.json')

/*
 * A floor on how many files must be found before the result is believed.
 *
 * The lane's worst failure mode is not a missed error, it is typechecking
 * NOTHING and reporting zero. A glob that stops matching, a renamed
 * directory, a `find` that silently returns nothing: each reads as a clean
 * pass. The repo holds 14 function directories and a shared module tree, well
 * over 15 TypeScript files, so a count below this means the lane is broken
 * rather than the code is clean.
 */
const MIN_FILES = 15

const ACCEPT = process.argv.includes('--accept')

function collect(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) collect(full, acc)
    else if (name.endsWith('.ts')) acc.push(full)
  }
  return acc
}

function fail(message) {
  console.error(`\n${message}`)
  process.exit(1)
}

if (!existsSync(FUNCTIONS)) {
  fail(`FAIL: ${relative(ROOT, FUNCTIONS)} does not exist. The lane cannot be checking anything.`)
}

const files = collect(FUNCTIONS).sort()
console.log(`edge-new-diagnostics: ${files.length} TypeScript file(s) under supabase/functions`)

if (files.length < MIN_FILES) {
  fail(
    `FAIL: found only ${files.length} file(s), expected at least ${MIN_FILES}.\n` +
      'That is a broken lane, not clean code. Check the directory layout before\n' +
      'lowering this floor.',
  )
}

console.log('edge-new-diagnostics: running deno check')

let stdout = ''
let status = 0
try {
  stdout = execFileSync(
    'deno',
    ['check', '--no-lock', '--node-modules-dir=auto', ...files.map(f => relative(ROOT, f))],
    {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      // Plain output. The parser strips colour anyway, but output with no
      // escape codes in it is output that cannot be misread because of them.
      env: { ...process.env, NO_COLOR: '1' },
    },
  )
} catch (err) {
  // A non-zero exit is the NORMAL case while a backlog exists: `deno check`
  // exits 1 when it finds type errors. The output is still what matters.
  stdout = `${err.stdout || ''}${err.stderr || ''}`
  status = typeof err.status === 'number' ? err.status : 1
  if (err.code === 'ENOENT') {
    fail('FAIL: `deno` is not on PATH. Install Deno, or run this in CI where it is.')
  }
}

/*
 * Did deno get as far as typechecking?
 *
 * `error: Failed resolving types. Could not find a matching package for
 * 'npm:openai@^4.52.5'` is a RESOLUTION failure. It aborts before any
 * typechecking, prints no `Found N errors.`, and would otherwise be read as
 * "zero diagnostics" -- a clean pass for a lane that checked nothing. This
 * exact failure happened on the Deno lane's first CI run.
 */
const resolutionFailure = /^error: /m.test(stdout)
const { diagnostics, unplaceable, reportedTotal } = parseDenoDiagnostics(stdout)

if (reportedTotal === null && resolutionFailure) {
  const first = stdout.split(/\r?\n/).find(l => /^error: /.test(l)) || ''
  fail(
    'FAIL: deno check aborted before it typechecked anything.\n' +
      `  ${first}\n` +
      'This is NOT zero diagnostics. Nothing was checked.',
  )
}

if (unplaceable.length > 0) {
  fail(
    `FAIL: ${unplaceable.length} diagnostic(s) could not be attributed to a file:\n` +
      unplaceable.map(u => `  ${u.code}: ${u.message}${u.rawPath ? ` (path: ${u.rawPath})` : ''}`).join('\n') +
      '\nA diagnostic the gate cannot fingerprint is one it cannot hold. Fix the\n' +
      'parser in scripts/lib/deno-diagnostics.mjs rather than ignoring these.',
  )
}

/*
 * Deno's own count against ours.
 *
 * If these disagree the parser has drifted from the tool, and every number
 * printed below is invented. Better to stop than to report a confident total
 * that is not the tool's.
 */
if (reportedTotal !== null && reportedTotal !== diagnostics.length) {
  fail(
    `FAIL: deno reported ${reportedTotal} error(s); this script parsed ${diagnostics.length}.\n` +
      'The parser has drifted from deno check output. Fix\n' +
      'scripts/lib/deno-diagnostics.mjs. Do not adjust the baseline to match.',
  )
}

if (reportedTotal === null && status !== 0 && diagnostics.length === 0) {
  fail(
    `FAIL: deno check exited ${status} and printed no diagnostics this script could read.\n` +
      'Treating that as a pass would be exactly the vacuous-gate failure mode.\n' +
      `--- deno output ---\n${stdout.slice(0, 4000)}`,
  )
}

console.log(`  diagnostics parsed: ${diagnostics.length}`)

if (ACCEPT) {
  const { baseline, refused, refusedFingerprints, refusedOccurrences } = nextBaseline(diagnostics)
  if (refused.length > 0) {
    console.error(`\n  REFUSED to baseline ${refusedOccurrences} runtime-critical diagnostic(s) in ${refusedFingerprints} fingerprint(s):`)
    for (const r of refused) {
      console.error(`    ${describeFingerprint(r.fingerprint)}  x${r.count}`)
    }
    fail(
      `FAIL: a runtime-critical code (${RUNTIME_CRITICAL_CODES.join(', ')}) cannot be\n` +
        'accepted into the baseline. Fix it. These crash at runtime; they are not debt.',
    )
  }
  writeFileSync(
    BASELINE,
    `${JSON.stringify({ total: diagnostics.length, fingerprints: baseline }, null, 2)}\n`,
    'utf8',
  )
  console.log(`  wrote ${Object.keys(baseline).length} fingerprint(s), ${diagnostics.length} diagnostic(s)`)
  console.log('\nPASS (baseline written)')
  process.exit(0)
}

if (!existsSync(BASELINE)) {
  fail(
    `FAIL: no baseline at ${relative(ROOT, BASELINE)}.\n` +
      'A missing baseline is NOT an empty one: treating it as empty would pass\n' +
      'everything. Run with --accept to create it deliberately.',
  )
}

const stored = JSON.parse(readFileSync(BASELINE, 'utf8'))
const baseline = stored.fingerprints || {}
const baselineTotal = typeof stored.total === 'number' ? stored.total : null

const verdict = compareToBaseline(diagnostics, baseline)

if (baselineTotal !== null) {
  console.log(`  baseline total: ${baselineTotal}`)
  console.log(`  current total:  ${diagnostics.length}`)
  if (diagnostics.length < baselineTotal) {
    console.log(`  debt paid down: ${baselineTotal - diagnostics.length}`)
  }
}

if (verdict.moves.length > 0) {
  console.log(`\n  ${verdict.moves.length} group(s) of diagnostics only MOVED. Not a failure:`)
  for (const mv of verdict.moves) {
    console.log(`    ${mv.count} from ${mv.from} to ${mv.to}`)
  }
}

if (verdict.critical.length > 0) {
  console.error(`\n  ${verdict.critical.length} RUNTIME-CRITICAL diagnostic(s):`)
  // Objects, not fingerprints. See describeDiagnostic for why this is called
  // out: getting it wrong here crashed the gate with a TypeError the first
  // time a runtime-critical diagnostic appeared.
  for (const d of verdict.critical) console.error(`    ${describeDiagnostic(d)}`)
}

if (verdict.added.length > 0) {
  console.error(`\n  ${verdict.added.length} NEW diagnostic(s) not in the baseline:`)
  for (const fp of verdict.added) console.error(`    ${describeFingerprint(fp)}`)
}

if (isFailure(verdict)) {
  const note =
    diagnostics.length <= baselineTotal
      ? '\nNote the total did NOT rise -- which is exactly why an aggregate ceiling\ncannot catch this.'
      : ''
  fail(
    `FAIL: ${verdict.added.length} new, ${verdict.critical.length} runtime-critical.${note}\n` +
      'If a new diagnostic is genuinely acceptable debt, run:\n' +
      '  npm run guard:edge:accept\n' +
      'and say in the commit message why.',
  )
}

console.log(`\nPASS: no new diagnostics. ${diagnostics.length} known diagnostic(s) remain outstanding.`)
