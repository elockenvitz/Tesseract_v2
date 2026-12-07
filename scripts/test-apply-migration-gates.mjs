#!/usr/bin/env node
/**
 * Proves the input gates in .github/workflows/apply-migration.yml actually
 * reject bad input.
 *
 * WHY THIS EXISTS, AND WHY IT IS NOT A DISPATCH
 *
 * `apply-migration.yml` applies production DDL. Dispatching it to see whether
 * its gates work would mean activating a production deployment workflow, which
 * is exactly what nobody has approved. So instead this EXTRACTS the validation
 * shell out of the YAML and runs it locally with deliberately bad inputs.
 *
 * It extracts rather than copies on purpose. A copy of the validation logic
 * would drift from the workflow the moment someone edited one and not the
 * other, and would then prove something about this file rather than about the
 * thing that runs in CI. CLAUDE.md records "ratchets that assert a threshold
 * rather than the subject the threshold governs" as a recurring defect class
 * here; a copied regex is the same mistake.
 *
 * WHAT THIS DOES NOT PROVE
 *
 * Only the two steps whose logic is self-contained shell: input validation,
 * and the one-matching-migration-file check. It says NOTHING about:
 *
 *   - the required_reviewers gate      (needs the GitHub API)
 *   - the ancestor-of-origin-main gate (needs the remote)
 *   - the oldest-pending check          (needs the production database)
 *   - whether `migration repair` or `migration up` behave as described
 *
 * Those are real gates and they are untested. The first run of this workflow
 * should be `dry_run=true`, which exercises every one of them and changes
 * nothing. That is the actual verification step, and it needs a human to
 * dispatch it.
 *
 * Run: node scripts/test-apply-migration-gates.mjs
 */

import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const WORKFLOW = '.github/workflows/apply-migration.yml'

/**
 * Pull one step's `run:` block out of the workflow by its `name:`.
 * Dedents by the block's own first-line indent so the shell is runnable.
 */
function extractRunBlock(yaml, stepName) {
  const lines = yaml.split(/\r?\n/)
  const nameIdx = lines.findIndex(l => l.includes(`- name: ${stepName}`))
  if (nameIdx === -1) {
    throw new Error(`step not found in ${WORKFLOW}: "${stepName}"`)
  }
  let runIdx = -1
  for (let i = nameIdx; i < Math.min(nameIdx + 12, lines.length); i += 1) {
    if (/^\s*run:\s*\|\s*$/.test(lines[i])) { runIdx = i; break }
    if (/^\s*- name:/.test(lines[i]) && i > nameIdx) break
  }
  if (runIdx === -1) throw new Error(`no "run: |" block under step "${stepName}"`)

  const body = []
  const baseIndent = (lines[runIdx + 1].match(/^(\s*)/) ?? ['', ''])[1].length
  for (let i = runIdx + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.trim() === '') { body.push(''); continue }
    const indent = (line.match(/^(\s*)/) ?? ['', ''])[1].length
    if (indent < baseIndent) break
    body.push(line.slice(baseIndent))
  }
  const script = body.join('\n').trimEnd()
  if (script.length === 0) throw new Error(`empty run block for "${stepName}"`)
  return script
}

const yaml = readFileSync(WORKFLOW, 'utf8')
const validateScript = extractRunBlock(yaml, 'Validate inputs (prod confirmation, version shape, full SHA)')
const fileScript = extractRunBlock(yaml, 'Verify exactly one migration file matches, and show it')

const work = mkdtempSync(join(tmpdir(), 'apply-migration-gates-'))
writeFileSync(join(work, 'validate.sh'), validateScript)
writeFileSync(join(work, 'checkfile.sh'), fileScript)

const PROD_REF = 'wfcebeagznzgeuyysbnt'
const GOOD = {
  PROD_REF,
  IN_MODE: 'repair',
  IN_VERSION: '20261201090000',
  IN_SHA: 'a'.repeat(40),
  IN_CONFIRM: PROD_REF,
  IN_DRY: 'true',
}

function runShell(script, env, cwd = work) {
  try {
    const out = execFileSync('bash', [script], {
      cwd,
      env: { ...process.env, ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, out }
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` }
  }
}

let failures = 0
function expect(label, got, want) {
  const ok = got === want
  if (!ok) failures += 1
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}  (exit ${got}, expected ${want})`)
}

console.log('\nInput validation gate')
console.log('---------------------')
console.log('Control: fully valid input must be ACCEPTED, or every rejection below')
console.log('would prove nothing (a script that always exits 1 "catches" everything).')
expect('valid input accepted', runShell('validate.sh', GOOD).code, 0)

const REJECTIONS = [
  ['wrong confirm_prod_ref', { IN_CONFIRM: 'not-the-ref' }],
  ['empty confirm_prod_ref', { IN_CONFIRM: '' }],
  ['confirm ref off by one char', { IN_CONFIRM: `${PROD_REF}x` }],
  ['unknown mode', { IN_MODE: 'reset' }],
  ['empty mode', { IN_MODE: '' }],
  ['version too short', { IN_VERSION: '2026120109000' }],
  ['version too long', { IN_VERSION: '202612010900000' }],
  ['version non-numeric', { IN_VERSION: '2026120109000x' }],
  ['version with a path traversal', { IN_VERSION: '../../etc/passwd' }],
  ['sha too short', { IN_SHA: 'a'.repeat(39) }],
  ['sha uppercase', { IN_SHA: 'A'.repeat(40) }],
  ['sha non-hex', { IN_SHA: `${'a'.repeat(39)}z` }],
  ['sha is a branch name', { IN_SHA: 'main' }],
]
for (const [label, override] of REJECTIONS) {
  expect(label, runShell('validate.sh', { ...GOOD, ...override }).code, 1)
}

console.log('\nOne-matching-migration-file gate')
console.log('--------------------------------')
// A throwaway tree, so this never depends on which migrations happen to be in
// the repo today -- a test whose expectations shift with unrelated commits is
// not a gate.
const tree = mkdtempSync(join(tmpdir(), 'apply-migration-tree-'))
mkdirSync(join(tree, 'supabase', 'migrations'), { recursive: true })
writeFileSync(join(tree, 'supabase', 'migrations', '20261201090000_one.sql'), 'select 1;\n')
writeFileSync(join(tree, 'supabase', 'migrations', '20261201090001_dup.sql'), 'select 1;\n')
writeFileSync(join(tree, 'supabase', 'migrations', '20261201090001_dup_again.sql'), 'select 1;\n')
writeFileSync(join(tree, 'supabase', 'migrations', '20261201090002_drops.sql'), 'TRUNCATE accepted_trades;\n')
writeFileSync(join(tree, 'supabase', 'migrations', '20261201090003_drop_schema.sql'), 'drop schema public cascade;\n')
writeFileSync(join(tree, 'supabase', 'migrations', '20261201090004_safe_drop.sql'),
  '-- drops one obsolete index, which is a legitimate migration\ndrop index if exists idx_old;\n')

const checkPath = join(work, 'checkfile.sh')
function checkFile(version) {
  return runShell(checkPath, { ...GOOD, IN_VERSION: version }, tree).code
}
expect('exactly one match accepted', checkFile('20261201090000'), 0)
expect('no match rejected', checkFile('20261130000000'), 1)
expect('two matches rejected', checkFile('20261201090001'), 1)
expect('TRUNCATE rejected', checkFile('20261201090002'), 1)
expect('DROP SCHEMA public rejected', checkFile('20261201090003'), 1)
// The refusal is deliberately narrow. `drop index` and `drop policy` are
// ordinary migration content, and a gate that blocked every DROP would be
// turned off by the first person who needed one.
expect('ordinary DROP INDEX still accepted', checkFile('20261201090004'), 0)

console.log('\nDry-run containment gate')
console.log('------------------------')
/*
 * The question this answers is the one that must be settled BEFORE anyone
 * dispatches this workflow: can `dry_run: true` change production?
 *
 * The honest answer depends on a detail that is easy to get wrong. The plan
 * step ends with `exit 0`, which ends that STEP, not the job -- Actions
 * continues to the next step. So a dry run is non-mutating only because
 * every step after the plan carries `inputs.dry_run == false`. A step added
 * later without that guard would silently make dry runs mutate, and the step
 * name alone used to imply otherwise.
 *
 * So this asserts the property structurally: after the plan step, a step
 * either runs nothing that could change production, or it is guarded.
 */
const parsed = (await import('js-yaml')).default.load(readFileSync(WORKFLOW, 'utf8'))
const job = parsed.jobs.migrate
const steps = job.steps

// Trigger surface: a dispatch-only workflow cannot fire on a merge.
expect('workflow_dispatch is the ONLY trigger', Object.keys(parsed.on).join(',') === 'workflow_dispatch' ? 0 : 1, 0)
expect('job is pinned to the production environment', job.environment === 'production' ? 0 : 1, 0)
expect('token permissions are contents: read', parsed.permissions?.contents === 'read' ? 0 : 1, 0)
expect('db push is never invoked', /db\s+push/.test(JSON.stringify(steps)) ? 1 : 0, 0)

const planIdx = steps.findIndex(s => /Print the plan/.test(s.name ?? ''))
expect('the plan step is present', planIdx >= 0 ? 0 : 1, 0)

// Lines that would actually change production. `echo`-ed text and comments
// are excluded: the plan step PRINTS these commands on purpose, and a gate
// that could not tell printing from running would force that text out of the
// log, which is where the approver reads it.
function mutatingLines(run) {
  return String(run ?? '')
    .split('\n')
    .filter(l => !/^\s*(#|echo\b)/.test(l))
    // A `--help` probe reads the CLI's own usage text and touches no
    // database. The flag-resolution step runs `migration repair --help` to
    // DISCOVER the remote-target flag rather than hardcode a version-specific
    // one, and that step is deliberately unguarded because it must run on a
    // dry run too. Narrowed to `--help` only: anything else matching below
    // is still treated as a mutation.
    .filter(l => !/--help\b/.test(l))
    .filter(l => /(^|[;&|(]|\s)(supabase\s+(migration\s+(repair|up)|db\s+push)|psql)\b/.test(l))
}

let guardedCount = 0
for (let i = planIdx + 1; i < steps.length; i += 1) {
  const s = steps[i]
  const label = (s.name ?? s.uses ?? `step ${i}`).slice(0, 44)
  const mutates = mutatingLines(s.run).length > 0
  if (!mutates) continue
  const guarded = /inputs\.dry_run\s*==\s*false/.test(String(s.if ?? ''))
  expect(`mutating step guarded: ${label}`, guarded ? 0 : 1, 0)
  guardedCount += 1
}
// Without this, the loop above proves nothing when it finds no mutating step
// -- which is exactly what a refactor that renamed the commands would cause.
expect('at least two mutating steps were found and checked',
  guardedCount >= 2 ? 0 : 1, 0)
console.log(`  (checked ${guardedCount} mutating step(s) after the plan step)`)

// The plan step itself must not run a mutation, since it is UNguarded.
expect('the plan step itself runs nothing mutating',
  mutatingLines(steps[planIdx]?.run).length === 0 ? 0 : 1, 0)

// Steps BEFORE the plan are unguarded by design, so they must be read-only
// too. `supabase link` and `migration list` are reads and are allowed.
let preMutating = 0
for (let i = 0; i < planIdx; i += 1) preMutating += mutatingLines(steps[i].run).length
expect('no step before the plan mutates', preMutating === 0 ? 0 : 1, 0)

/*
 * ===========================================================================
 * Every `supabase migration` call must name its target explicitly
 * ===========================================================================
 *
 * The defect, 2026-12-07. A human approval was spent on a dry run that then
 * failed, because `supabase link` does NOT change where the `migration`
 * subcommands point. CLI 3.4.0 said so itself:
 *
 *   Target: local stack (127.0.0.1:54322) · default;
 *           pass --remote for Tesseract (wfcebeagznzgeuyysbnt)
 *   failed to connect to postgres: ... ECONNREFUSED 127.0.0.1:54322
 *
 * The inventory step merely failed, loudly, and wrote nothing. The step that
 * mattered was the ordering guard inside the apply: it read the inventory
 * with `2>/dev/null || echo '[]'`, so the refused connection became an empty
 * pending set, `oldest` came out empty, and the refusal NEVER FIRED. The
 * gate that was supposed to stop an out-of-order apply was decoration --
 * exactly the class CLAUDE.md names.
 *
 * Two properties are asserted, and the second is behavioural rather than
 * structural, because a source scan cannot tell a guard that refuses from one
 * that shrugs.
 */
console.log('\nRemote-target discipline')
console.log('------------------------')

/*
 * A `--help` invocation is excluded on purpose. The flag-resolution step
 * reads the CLI's own help to DISCOVER the target flag, so requiring a target
 * flag there would be circular -- and `--help` touches no database.
 */
const isHelpProbe = (line) => /--help\b/.test(line)

function migrationCallLines(run) {
  return String(run ?? '')
    .split('\n')
    .filter(l => !/^\s*(#|echo\b)/.test(l))
    .filter(l => /supabase\s+migration\s+(list|repair|up)\b/.test(l))
    .filter(l => !isHelpProbe(l))
}

const migrationCalls = []
for (const s of steps) {
  for (const line of migrationCallLines(s.run)) {
    migrationCalls.push({ step: s.name ?? '(unnamed)', line: line.trim() })
  }
}
// Without this the loop below proves nothing if a rename hides every call.
expect('at least four supabase migration calls were found',
  migrationCalls.length >= 4 ? 0 : 1, 0)
for (const c of migrationCalls) {
  const targeted = /\$\{?REMOTE_FLAG\}?|--remote|--linked/.test(c.line)
  expect(`names its target: ${c.line.slice(0, 56)}`, targeted ? 0 : 1, 0)
}
console.log(`  (checked ${migrationCalls.length} supabase migration call(s))`)

// The flag must be resolved, not assumed, and resolved BEFORE first use.
const flagIdx = steps.findIndex(s => /remote-target flag/i.test(s.name ?? ''))
expect('a step resolves the remote-target flag', flagIdx >= 0 ? 0 : 1, 0)
const firstUseIdx = steps.findIndex(s => migrationCallLines(s.run).length > 0)
expect('it runs before the first migration call',
  flagIdx >= 0 && firstUseIdx >= 0 && flagIdx < firstUseIdx ? 0 : 1, 0)
expect('it fails closed when no known flag is found',
  /::error::.*neither --remote nor --linked/.test(String(steps[flagIdx]?.run ?? '')) ? 0 : 1, 0)

/*
 * The ordering guard, exercised rather than read.
 *
 * The real guard's first act is to read the inventory. Here `supabase` is a
 * stub on PATH, so the three cases below are the three ways that read can go
 * wrong -- and all three must REFUSE. Before this fix, cases 1 and 2 both
 * proceeded to `supabase migration up`.
 */
console.log('\nOrdering guard, run against a stubbed CLI')
console.log('-----------------------------------------')

const applyStep = steps.find(s => /Apply the migration/i.test(s.name ?? ''))
expect('the apply step is present', applyStep ? 0 : 1, 0)

const guardDir = mkdtempSync(join(tmpdir(), 'apply-migration-guard-'))
const binDir = join(guardDir, 'bin')
mkdirSync(binDir, { recursive: true })

// The guard script, with the real `migration up` replaced by a marker so a
// pass-through is visible as output instead of attempting anything.
const guardBody = String(applyStep?.run ?? '').replace(
  /supabase migration up "\$REMOTE_FLAG"/,
  'echo GUARD_PASSED_THROUGH_TO_APPLY',
)
writeFileSync(join(guardDir, 'guard.sh'), guardBody)

function stubCli(behaviour) {
  writeFileSync(
    join(binDir, 'supabase'),
    `#!/usr/bin/env bash\n${behaviour}\n`,
    { mode: 0o755 },
  )
}

function runGuard(label, behaviour, wantCode, wantPassThrough) {
  stubCli(behaviour)
  const r = runShell('guard.sh', {
    PATH: `${binDir}:${process.env.PATH}`,
    REMOTE_FLAG: '--remote',
    IN_VERSION: '20261202090000',
  }, guardDir)
  const passed = /GUARD_PASSED_THROUGH_TO_APPLY/.test(r.out)
  expect(`${label}: exit`, r.code === 0 ? 0 : 1, wantCode)
  expect(`${label}: reached apply`, passed ? 1 : 0, wantPassThrough)
}

// 1. THE REGRESSION. The connection is refused, exactly as on 2026-12-07.
//    Before the fix this produced `[]` and sailed through.
runGuard('inventory read fails', 'echo "dial error ECONNREFUSED" >&2; exit 1', 1, 0)

// 2. The inventory is readable but names no pending version. On an apply the
//    requested version is pending by definition, so this means "not read".
runGuard('inventory reports nothing pending', 'echo "[]"', 1, 0)

// 3. An older migration really is pending. The original purpose of the gate.
runGuard(
  'an older migration is pending',
  `echo '[{"local":"20261125120000","remote":""},{"local":"20261202090000","remote":""}]'`,
  1,
  0,
)

// 4. Control. Without this the three refusals above would be satisfied by a
//    guard that refuses everything, which is the other way to be vacuous.
runGuard(
  'the requested version IS the oldest pending',
  `echo '[{"local":"20261202090000","remote":""}]'`,
  0,
  1,
)

console.log('\n----------------------------------------')
if (failures > 0) {
  console.log(`${failures} gate assertion(s) FAILED. The workflow's input gates do not behave as documented.`)
  process.exit(1)
}
console.log('All gate assertions passed.')
console.log('')
console.log('Covered here: input validation, the one-migration-file check, and')
console.log('dry-run containment (every mutating step is guarded, nothing before')
console.log('the plan mutates, dispatch-only trigger, production environment).')
console.log('')
console.log('NOT covered, because each needs a network: the required-reviewer gate')
console.log('(GitHub API), the ancestor-of-origin-main gate (the remote) and the')
console.log('oldest-pending check (the production database). Those three are what a')
console.log('single dry_run=true dispatch exercises -- and the containment')
console.log('assertions above are the evidence that such a dispatch cannot write.')
