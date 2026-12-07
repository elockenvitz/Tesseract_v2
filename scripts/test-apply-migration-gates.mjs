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
 *
 * The oldest-pending check and the target verification used to be on that
 * list. They are not any more: both are now exercised BEHAVIOURALLY, by
 * extracting the step's own script from this YAML and running it against a
 * stubbed `supabase` on PATH. That is the difference between asserting a
 * guard is present and asserting it refuses.
 *   - whether `migration repair` or `migration up` behave as described
 *
 * Those are real gates and they are untested. The first run of this workflow
 * should be `dry_run=true`, which exercises every one of them and changes
 * nothing. That is the actual verification step, and it needs a human to
 * dispatch it.
 *
 * Run: node scripts/test-apply-migration-gates.mjs
 */

import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync } from 'node:fs'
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
const MUTATING_RE =
  /(^|[;&|(]|\s)(supabase\s+(migration\s+(repair|up)|db\s+push)|psql)\b/

/**
 * Split a shell line into independently-executed segments.
 *
 * A line is not a command. `a; b`, `a && b`, `a || b` and `a | b` each run two
 * commands, so a property asserted over the whole LINE can be satisfied by one
 * half while the other half does something else entirely.
 *
 * This matters because of the `--help` exemption below. Without segmentation,
 *
 *     supabase migration up "$REMOTE_FLAG"; supabase migration list --help
 *
 * is one line containing `--help`, and a whole-line exemption would wave the
 * real `migration up` straight through an unguarded step. Segmenting makes the
 * exemption apply only to the segment that actually is a help probe.
 */
function shellSegments(line) {
  return String(line).split(/(?:\|\||&&|[;&|])/)
}

function mutatingLines(run) {
  return String(run ?? '')
    .split('\n')
    .filter(l => !/^\s*(#|echo\b)/.test(l))
    .filter(line =>
      shellSegments(line).some(seg => {
        // A `--help` probe reads the CLI's own usage text and touches no
        // database. The flag-resolution step runs `migration <sub> --help` to
        // DISCOVER the remote-target flag rather than hardcode a
        // version-specific one, and that step is deliberately unguarded
        // because it must run on a dry run too.
        //
        // Scoped to the SEGMENT, and to `--help` alone. Every other segment
        // on the same line is still judged on its own.
        if (/--help\b/.test(seg)) return false
        if (/^\s*echo\b/.test(seg)) return false
        return MUTATING_RE.test(seg)
      }),
    )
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
/**
 * Real `supabase migration` invocations, per SEGMENT rather than per line, for
 * the same reason `mutatingLines` segments: a line can hold a help probe and a
 * real call at once, and the real one must still be checked.
 */
function migrationCallSegments(run) {
  const out = []
  for (const line of String(run ?? '').split('\n')) {
    if (/^\s*#/.test(line)) continue
    for (const seg of shellSegments(line)) {
      if (/^\s*echo\b/.test(seg)) continue
      if (/--help\b/.test(seg)) continue
      if (/supabase\s+migration\s+(list|repair|up)\b/.test(seg)) out.push(seg.trim())
    }
  }
  return out
}

const migrationCalls = []
for (const s of steps) {
  for (const seg of migrationCallSegments(s.run)) {
    migrationCalls.push({ step: s.name ?? '(unnamed)', line: seg })
  }
}
// Without this the loop below proves nothing if a rename hides every call.
expect('at least four supabase migration calls were found',
  migrationCalls.length >= 4 ? 0 : 1, 0)
/*
 * A call may name its target through a local variable, but only if that
 * variable is itself assigned from one of the resolved remote-flag variables
 * IN THE SAME STEP. Resolving exactly one level of indirection keeps the
 * property real: `supabase migration list "$flag"` passes only when `flag`
 * demonstrably came from `$REMOTE_FLAG` or `$BARE_REMOTE_FLAG`, and a line
 * that invents its own target still fails.
 */
const FLAG_VAR = /\$\{?(?:REMOTE_FLAG|BARE_REMOTE_FLAG)\}?/

function indirectTargetNames(run) {
  const body = String(run ?? '')
  const names = new Set()

  // Form 1: a local assigned straight from a resolved flag.
  //   flag="$REMOTE_FLAG"
  for (const m of body.matchAll(
    /\b([A-Za-z_][A-Za-z0-9_]*)=["']?\$\{?(?:REMOTE_FLAG|BARE_REMOTE_FLAG)\}?["']?/g,
  )) names.add(m[1])

  /*
   * Form 2: a local assigned from a POSITIONAL parameter inside a function,
   *   fn() { local flag="$1"; ... }
   * accepted only when EVERY call of that function in this step passes a
   * resolved flag. That is the part which keeps the check honest: if any
   * caller passed something else, the name is not accepted and the migration
   * call inside the function is reported as untargeted.
   */
  for (const fn of body.matchAll(
    /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(\)\s*\{([\s\S]*?)\n\s*\}/g,
  )) {
    const [, fnName, fnBody] = fn
    const params = [...fnBody.matchAll(
      /\b(?:local\s+)?([A-Za-z_][A-Za-z0-9_]*)=["']?\$\{?([1-9])\}?["']?/g,
    )]
    if (params.length === 0) continue

    const calls = [...body.matchAll(
      new RegExp(`^\\s*${fnName}\\s+(.+)$`, 'gm'),
    )].map(c => c[1])
    // No callers at all means nothing is proven, so do not accept the name.
    if (calls.length === 0) continue
    if (!calls.every(args => FLAG_VAR.test(args))) continue

    for (const [, varName] of params) names.add(varName)
  }
  return names
}
const stepTargetNames = new Map(
  steps.map(s => [s.name ?? '(unnamed)', indirectTargetNames(s.run)]),
)

for (const c of migrationCalls) {
  const direct = /\$\{?(?:REMOTE_FLAG|BARE_REMOTE_FLAG)\}?|--remote|--linked/.test(c.line)
  const viaLocal = [...(stepTargetNames.get(c.step) ?? [])].some(n =>
    new RegExp(`\\$\\{?${n}\\}?\\b`).test(c.line),
  )
  const targeted = direct || viaLocal
  expect(`names its target: ${c.line.slice(0, 56)}`, targeted ? 0 : 1, 0)
}
console.log(`  (checked ${migrationCalls.length} supabase migration call(s))`)

// The flag must be resolved, not assumed, and resolved BEFORE first use.
const flagIdx = steps.findIndex(s => /remote-target flag/i.test(s.name ?? ''))
expect('a step resolves the remote-target flag', flagIdx >= 0 ? 0 : 1, 0)
const firstUseIdx = steps.findIndex(s => migrationCallSegments(s.run).length > 0)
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
/*
 * ===========================================================================
 * The `--help` exemption must not launder a real mutation
 * ===========================================================================
 *
 * The exemption was introduced so the flag-resolution step, which must run on
 * a dry run and is therefore unguarded, can read `migration repair --help`.
 * Its first form tested the whole LINE, which meant
 *
 *     supabase migration up "$REMOTE_FLAG"; supabase migration list --help
 *
 * would be exempted in full. These cases assert the detector reasons about
 * each shell segment, so a help probe cannot cover for a sibling command.
 * They test the DETECTOR directly, because the detector is what every
 * containment assertion above depends on.
 */
console.log('\nThe --help exemption is segment-scoped, not line-scoped')
console.log('-------------------------------------------------------')

const EXEMPTION_CASES = [
  // [label, line, how many mutating lines it must report]
  ['a bare help probe is exempt', 'supabase migration repair --help', 0],
  ['a help probe in a pipeline is exempt',
    'supabase migration repair --help 2>&1 | grep -q -- "--yes"', 0],
  ['a real repair is caught', 'supabase migration repair "$REMOTE_FLAG" --status applied "$V"', 1],
  ['semicolon: help cannot launder a real up',
    'supabase migration up "$REMOTE_FLAG"; supabase migration list --help', 1],
  ['semicolon, other order',
    'supabase migration list --help; supabase migration up "$REMOTE_FLAG"', 1],
  ['&&: help cannot launder a real repair',
    'supabase migration list --help && supabase migration repair --status applied "$V"', 1],
  ['||: help cannot launder a real up',
    'supabase migration list --help || supabase migration up "$REMOTE_FLAG"', 1],
  ['pipe: help cannot launder a real up',
    'supabase migration list --help | supabase migration up "$REMOTE_FLAG"', 1],
  ['&: help cannot launder a backgrounded up',
    'supabase migration list --help & supabase migration up "$REMOTE_FLAG"', 1],
  ['db push is still caught beside a help probe',
    'supabase migration list --help; supabase db push', 1],
  ['psql is still caught beside a help probe',
    'supabase migration list --help; psql -c "drop table x"', 1],
  // The control. Without it, every case above is satisfied by a detector that
  // reports everything as mutating.
  ['an echo of a command is not a command',
    'echo "  supabase migration up $REMOTE_FLAG"', 0],
]
for (const [label, line, want] of EXEMPTION_CASES) {
  expect(label, mutatingLines(line).length === want ? 0 : 1, 0)
}

/*
 * ===========================================================================
 * The target verification, run against a stubbed CLI
 * ===========================================================================
 *
 * `--remote` with no argument means "the linked project", which comes from
 * CLI state. `supabase/.temp/linked-project.json` is TRACKED in this repo and
 * already holds the production ref, so a disk-based check would pass whether
 * or not linking did anything. That is why the target is verified from the
 * command's own report instead.
 *
 * The local form below is quoted from run 47839086994, not invented.
 */
console.log('\nTarget verification, run against a stubbed CLI')
console.log('----------------------------------------------')

const invStep = steps.find(s => /print the pending inventory/i.test(s.name ?? ''))
expect('the inventory step is present', invStep ? 0 : 1, 0)

const invDir = mkdtempSync(join(tmpdir(), 'apply-migration-target-'))
const invBin = join(invDir, 'bin')
mkdirSync(invBin, { recursive: true })
writeFileSync(join(invDir, 'inventory.sh'), String(invStep?.run ?? ''))

const LOCAL_REPORT =
  'Target: local stack (127.0.0.1:54322) · default; pass --remote for Tesseract (wfcebeagznzgeuyysbnt)'
const REMOTE_REPORT =
  'Target: project Tesseract (wfcebeagznzgeuyysbnt) · production'

function runInventory(label, listBehaviour, explicit, wantCode) {
  writeFileSync(
    join(invBin, 'supabase'),
    `#!/usr/bin/env bash\n`
    + `if [ "\${1:-}" = "link" ]; then echo "Finished supabase link."; exit 0; fi\n`
    + `${listBehaviour}\n`,
    { mode: 0o755 },
  )
  const r = runShell('inventory.sh', {
    PATH: `${invBin}:${process.env.PATH}`,
    PROD_REF,
    REMOTE_FLAG: '--remote',
    REMOTE_TARGET_IS_EXPLICIT: String(explicit),
    // Non-empty placeholders. The step only checks that they are set.
    SUPABASE_ACCESS_TOKEN: 'placeholder-not-a-credential',
    SUPABASE_DB_PASSWORD: 'placeholder-not-a-credential',
  }, invDir)
  expect(label, r.code === 0 ? 0 : 1, wantCode)
}

// THE REGRESSION. This is what run 47839086994 actually printed.
runInventory('a LOCAL target is refused', `echo '${LOCAL_REPORT}'; exit 1`, 0, 1)
// Even if the CLI had somehow exited 0 while addressing local.
runInventory('a LOCAL target is refused even on exit 0', `echo '${LOCAL_REPORT}'`, 0, 1)
// A non-zero exit against a remote-looking target is still a failure.
runInventory('a failed remote read is refused', `echo '${REMOTE_REPORT}'; exit 1`, 0, 1)
// Bare flag, and the report does not name production: unverified, so refuse.
runInventory('an unnamed target is refused with a bare flag',
  `echo 'Target: some other place'`, 0, 1)
// Bare flag, report names production: verified.
runInventory('a report naming production is accepted', `echo '${REMOTE_REPORT}'`, 0, 0)
// Explicit ref: the command named its own target, so no inference is needed.
runInventory('an explicit ref needs no name in the output',
  `echo 'Target: elsewhere-unnamed'`, 1, 0)

/*
 * ===========================================================================
 * The IPv4 fallback
 * ===========================================================================
 *
 * Run 47865545060 named production correctly and then failed on "IPv6 is not
 * supported on your current network". A GitHub runner has no IPv6 route and
 * Supabase's direct database host is IPv6-only without the paid add-on, so
 * the step retries with the linked-project form, which carries the IPv4
 * details `supabase link` configured.
 *
 * The stub tells the two forms apart by whether the flag contains `=`, so
 * these cases prove the retry uses a DIFFERENT form rather than repeating the
 * one that just failed.
 */
const IPV6_FAIL =
  'Target: project Tesseract (wfcebeagznzgeuyysbnt) · production\\nIPv6 is not supported on your current network'
const LINK_OK = `if [ "\${1:-}" = "link" ]; then echo "Finished supabase link."; exit 0; fi`

const FALLBACK_STUB =
  `${LINK_OK}\ncase "$*" in\n`
  + `  *=*) printf '%b\\n' '${IPV6_FAIL}'; exit 1 ;;\n`
  + `  *)   echo '${REMOTE_REPORT}'; exit 0 ;;\nesac`

const BOTH_FAIL_STUB = `${LINK_OK}\nprintf '%b\\n' '${IPV6_FAIL}'; exit 1`

function runFallback(label, behaviour, wantCode, wantPattern) {
  writeFileSync(join(invBin, 'supabase'), `#!/usr/bin/env bash\n${behaviour}\n`, { mode: 0o755 })
  const ghEnv = join(invDir, 'gh-env.txt')
  writeFileSync(ghEnv, '')
  const r = runShell('inventory.sh', {
    PATH: `${invBin}:${process.env.PATH}`,
    PROD_REF,
    REMOTE_FLAG: `--remote=${PROD_REF}`,
    BARE_REMOTE_FLAG: '--remote',
    REMOTE_TARGET_IS_EXPLICIT: '1',
    SUPABASE_ACCESS_TOKEN: 'placeholder-not-a-credential',
    SUPABASE_DB_PASSWORD: 'placeholder-not-a-credential',
    GITHUB_ENV: ghEnv,
  }, invDir)
  expect(`${label}: exit`, r.code === 0 ? 0 : 1, wantCode)
  if (wantPattern) expect(`${label}: log says why`, wantPattern.test(r.out) ? 0 : 1, 0)
  return { ...r, ghEnv: readFileSync(ghEnv, 'utf8') }
}

// THE REGRESSION: the explicit form fails on IPv6, the bare form carries it.
const fb = runFallback('an IPv6 failure falls back to the linked form',
  FALLBACK_STUB, 0, /attempt 2: --remote ---/)
expect('the fallback names the form that connected',
  /Connected via the linked-project form/.test(fb.out) ? 0 : 1, 0)
// The later steps must be told which form worked, or repair/apply would
// repeat the one that just failed.
expect('the working form is exported for later steps',
  /^REMOTE_FLAG=--remote$/m.test(fb.ghEnv) ? 0 : 1, 0)
// And the target claim must be downgraded, since the command no longer names
// production on its own command line.
expect('the explicit-target claim is withdrawn',
  /^REMOTE_TARGET_IS_EXPLICIT=0$/m.test(fb.ghEnv) ? 0 : 1, 0)

// Both forms fail: refuse, and say it is a network problem rather than
// implying the credentials are wrong.
runFallback('both forms failing refuses', BOTH_FAIL_STUB, 1, /NETWORK reachability problem/)

// The control. A working explicit form must not trigger the fallback at all,
// otherwise "it fell back" would be true of every run and prove nothing.
const noFb = runFallback('a working explicit form does not fall back',
  `${LINK_OK}\necho 'Target: elsewhere-unnamed'`, 0, null)
expect('no second attempt when the first works',
  /attempt 2/.test(noFb.out) ? 1 : 0, 0)

/*
 * ===========================================================================
 * The IPv4 pooler input
 * ===========================================================================
 *
 * Run 47869443991 proved BOTH target-flag forms fail on the same IPv6 error:
 * `db.wfcebeagznzgeuyysbnt.supabase.co` has an AAAA record and NO A record,
 * and a GitHub runner has no IPv6 route. The pooler has IPv4, so its host is
 * an input and every migration command is pointed at it with `--db-url=`.
 *
 * The thing these cases protect is the credential boundary: the URL must
 * never contain the password, because a URL on a command line is visible to
 * other processes and captured in logs.
 */
console.log('\nThe IPv4 pooler input')
console.log('---------------------')

const resolveStep = steps.find(s => /Resolve the CLI/i.test(s.name ?? ''))
expect('the flag-resolution step is present', resolveStep ? 0 : 1, 0)
const resolveBody = String(resolveStep?.run ?? '')

// THE credential rule. The URL is assembled from the ref and the host with a
// bare `@`, so there is no field a password could occupy.
expect('the pooler URL contains no password field',
  /postgresql:\/\/postgres\.\$\{PROD_REF\}@/.test(resolveBody) ? 0 : 1, 0)
expect('no password variable is interpolated into any URL',
  /postgresql:\/\/[^\s"']*(PASSWORD|PASS|PGPASS)/i.test(resolveBody) ? 1 : 0, 0)
// A hostname is not a secret; a password would be. Assert the input is the
// host only, so nobody later widens it into a full connection string.
expect('the input is a host, not a connection string',
  /pooler_host/.test(JSON.stringify(parsed.on.workflow_dispatch.inputs)) ? 0 : 1, 0)

function runResolve(label, poolerHost, poolerPort, wantCode, checks = {}) {
  writeFileSync(join(invBin, 'supabase'), `#!/usr/bin/env bash\necho "--remote=REF --yes"\n`, { mode: 0o755 })
  writeFileSync(join(invDir, 'resolve.sh'), resolveBody)
  const ghEnv = join(invDir, 'gh-env-resolve.txt')
  writeFileSync(ghEnv, '')
  const r = runShell('resolve.sh', {
    PATH: `${invBin}:${process.env.PATH}`,
    PROD_REF,
    IN_POOLER_HOST: poolerHost,
    IN_POOLER_PORT: poolerPort,
    // A job-level env var in the workflow, so the harness must supply it or
    // the host allowlist check compares against an empty string and refuses.
    APPROVED_POOLER_HOST: 'aws-0-us-east-1.pooler.supabase.com',
    // A placeholder, not a credential. Required because the pooler path
    // writes a .pgpass and refuses an empty password before connecting; HOME
    // is redirected so the real one is never touched.
    SUPABASE_DB_PASSWORD: 'placeholder-not-a-credential',
    HOME: mkdtempSync(join(tmpdir(), 'apply-migration-resolve-home-')),
    GITHUB_ENV: ghEnv,
  }, invDir)
  expect(`${label}: exit`, r.code === 0 ? 0 : 1, wantCode)
  const env = readFileSync(ghEnv, 'utf8')
  for (const [name, re] of Object.entries(checks)) {
    expect(`${label}: ${name}`, re.test(env) ? 0 : 1, 0)
  }
  return { ...r, env }
}

// Transaction mode does not hold session state, so migrations and their
// advisory locks break on it. Refused rather than silently attempted.
runResolve('port 6543 (transaction mode) is refused',
  'aws-0-us-east-1.pooler.supabase.com', '6543', 1)

/*
 * Condition 2: the pooler host is an ALLOWLIST, not a free input.
 *
 * `pooler_host` arrives by workflow_dispatch, so without this a dispatcher
 * could point the run at any host and the six-condition check would be
 * verifying a target nobody agreed to trust. aws-1 is a REAL Supabase pooler
 * host that resolves to a real IPv4 address, which is exactly why "it looks
 * like a pooler" cannot be the test.
 */
runResolve('an unapproved pooler host is refused',
  'aws-1-us-east-1.pooler.supabase.com', '5432', 1)
runResolve('a lookalike host is refused',
  'aws-0-us-east-1.pooler.supabase.com.evil.test', '5432', 1)

// THE REGRESSION for the bug this commit fixes. The pooler block used to
// `exit 0`, which ended the step before the --yes detection below it --
// leaving YES_FLAG unset and the repair facing an interactive prompt with no
// TTY. The flags have to be decided in one place or not at all.
const withPooler = runResolve('a pooler host still resolves YES_FLAG',
  'aws-0-us-east-1.pooler.supabase.com', '5432', 0, {
    'YES_FLAG is set': /^YES_FLAG=--yes$/m,
    'REMOTE_FLAG is the pooler URL': /^REMOTE_FLAG=--db-url=postgresql:\/\/postgres\.wfcebeagznzgeuyysbnt@aws-0-us-east-1\.pooler\.supabase\.com:5432\/postgres$/m,
    'the explicit-target claim is withdrawn': /^REMOTE_TARGET_IS_EXPLICIT=0$/m,
    'the pooler is recorded as in use': /^POOLER_IN_USE=1$/m,
  })
// The exported URL must not carry a password even if one leaked into the env.
expect('no password appears in the exported flag',
  /db-url=[^\n]*:[^@\n/]*@/.test(withPooler.env) ? 1 : 0, 0)

// The control: with no pooler host the original behaviour is untouched.
runResolve('no pooler host leaves the flag resolution alone', '', '5432', 0, {
  'YES_FLAG is still set': /^YES_FLAG=--yes$/m,
  'the ref form is used': /^REMOTE_FLAG=--remote=wfcebeagznzgeuyysbnt$/m,
  'and the target is explicit': /^REMOTE_TARGET_IS_EXPLICIT=1$/m,
})
expect('no pooler host means no POOLER_IN_USE',
  /POOLER_IN_USE/.test(
    runResolve('(control re-read)', '', '5432', 0).env,
  ) ? 1 : 0, 0)

/*
 * ===========================================================================
 * The pooler password, and where it must never appear
 * ===========================================================================
 *
 * Run 47873300019 reached the pooler and failed at AUTHENTICATION:
 *
 *   Target: custom Postgres (aws-0-us-east-1.pooler.supabase.com:5432)
 *   SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string
 *
 * "must be a string" means absent, not wrong -- so host, port, user and the
 * IPv4 route were all correct, and the CLI does not apply
 * SUPABASE_DB_PASSWORD to a --db-url connection.
 *
 * These cases are mostly about the CREDENTIAL BOUNDARY rather than the
 * mechanism: a password may be an env var or a 0600 file, never an argument
 * and never a logged value.
 */
/*
 * ===========================================================================
 * Conditions 4-6 on the pooler path, against run 47877317155's real output
 * ===========================================================================
 *
 * That run AUTHENTICATED and READ production's inventory, then was refused by
 * this workflow's own target check -- because the pooler reports
 * `Target: custom Postgres (aws-0-...:5432)` and never prints the project
 * ref, so the ref-grep could not succeed.
 *
 * The fixture below is that run's output, sanitized: real version numbers and
 * the real table shape, nothing else. Using invented output would prove the
 * check works on output the CLI does not produce, which is the mistake the
 * earlier local-stack fixture avoided by quoting run 47839086994 verbatim.
 */
console.log('\nPooler target verification, on run 47877317155\'s real output')
console.log('------------------------------------------------------------')

// Verbatim shape from run 47877317155. The two applied anchors and the
// pending repair target are the actual values that run reported.
const RUN6_INVENTORY = [
  'Warning: --db-url is deprecated and will be removed in v4. Use --remote=<db-url> instead',
  'Target: custom Postgres (aws-0-us-east-1.pooler.supabase.com:5432)',
  '',
  '   Local            | Remote           | Time (UTC)            ',
  '   `20260203004535` | `20260203004535` | `2026-02-03 00:45:35` ',
  '   `20260203004619` | `20260203004619` | `2026-02-03 00:46:19` ',
  '   `20261116020000` | `20261116020000` | `2026-11-16 02:00:00` ',
  '   `20261120010000` | ` `              | `2026-11-20 01:00:00` ',
  '   `20261203030000` | ` `              | `2026-12-03 03:00:00` ',
].join('\n')

function runPoolerVerify(label, inventory, wantCode, wantPattern) {
  writeFileSync(
    join(invBin, 'supabase'),
    `#!/usr/bin/env bash\n`
    + `if [ "\${1:-}" = "link" ]; then echo "Finished supabase link."; exit 0; fi\n`
    + `cat <<'INV'\n${inventory}\nINV\n`,
    { mode: 0o755 },
  )
  const r = runShell('inventory.sh', {
    PATH: `${invBin}:${process.env.PATH}`,
    PROD_REF,
    REMOTE_FLAG: `--db-url=postgresql://postgres.${PROD_REF}@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    BARE_REMOTE_FLAG: `--db-url=postgresql://postgres.${PROD_REF}@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    REMOTE_TARGET_IS_EXPLICIT: '0',
    POOLER_PRECONDITIONS_MET: '1',
    EXPECTED_APPLIED_ANCHORS: '20260203004535 20260203004619',
    EXPECTED_PENDING_ANCHOR: '20261120010000',
    SUPABASE_ACCESS_TOKEN: 'placeholder-not-a-credential',
    SUPABASE_DB_PASSWORD: 'placeholder-not-a-credential',
    PGPASSWORD: 'placeholder-not-a-credential',
    GITHUB_ENV: join(invDir, 'gh-env-pool.txt'),
  }, invDir)
  const exitMismatch = (r.code === 0 ? 0 : 1) !== wantCode
  expect(`${label}: exit`, r.code === 0 ? 0 : 1, wantCode)
  if (wantPattern) expect(`${label}: log says why`, wantPattern.test(r.out) ? 0 : 1, 0)
  /*
   * Print the step's own tail when a case does not behave as expected.
   *
   * Without this, a failing assertion says only "exit 1, expected 0" and the
   * reason -- which the step prints as a `::error::` line -- is thrown away.
   * Debugging the pipefail regression meant hand-reconstructing the step's
   * output from a CI log to find out which condition had objected. The
   * harness had the answer in `r.out` and discarded it.
   */
  if (exitMismatch || (wantPattern && !wantPattern.test(r.out))) {
    const tail = String(r.out).trimEnd().split('\n').slice(-12)
    console.log(`        ---- step output (last ${tail.length} lines) ----`)
    for (const line of tail) console.log(`        | ${line}`)
  }
  return r
}

// THE REGRESSION. Run 6's own output must now verify, where it was refused.
runPoolerVerify('run 6\'s real output VERIFIES', RUN6_INVENTORY, 0,
  /conditions 1-6 all hold/)

/*
 * ── THE SIZE-DEPENDENT REGRESSION ───────────────────────────────────────────
 *
 * Run 47883325507 read production's inventory and was refused with "no
 * 'Local | Remote' header" -- against output that DID contain the header.
 *
 * The cause was not the regex. It was `printf '%s' "$x" | grep -q` under
 * `set -o pipefail`:
 *
 *   grep -q exits 0 on its FIRST match and closes the pipe
 *   -> printf, still writing, takes SIGPIPE and dies with 141
 *   -> pipefail makes the PIPELINE's status 141, a failure
 *   -> `if ! pipeline` takes the error branch even though grep MATCHED
 *
 * Reproduced locally at the real size: 77,378 bytes fails, a few hundred
 * bytes passes. The threshold is the 64 KiB pipe buffer -- while the output
 * fits in the buffer, printf finishes before grep exits and there is no
 * SIGPIPE at all.
 *
 * So the ONLY fixture that can catch this is one bigger than the buffer.
 * Every assertion above used a hand-written fixture of a few hundred bytes,
 * which is precisely why they all passed while production failed. A faithful
 * fixture has to be faithful in SIZE, not just in shape.
 *
 * The same bug sat on the LOCAL-STACK guard, where it was a safety hole
 * rather than a nuisance: a local target matches, the pipeline "fails", the
 * `if` reads false, and the run proceeds against the local stack.
 */
/*
 * The filler goes AFTER the matched lines, and that detail is the whole test.
 *
 * SIGPIPE only happens if `printf` still has data to write when `grep -q`
 * exits. So what matters is not just total size but how much follows the
 * MATCH. Production's header sits at line 35 of 1174, with ~75 KiB of rows
 * after it -- grep matches early, printf is still writing, SIGPIPE.
 *
 * A first version of this helper inserted filler BEFORE the header. The
 * fixture was the right size and still did not reproduce the bug, because
 * grep had to read almost the whole stream before matching and printf was
 * already finished. Padding in the wrong place is a fixture that looks
 * faithful and is not.
 */
function padInventoryTo(bytes, lines) {
  const out = [...lines]
  let i = 0
  while (out.join('\n').length < bytes) {
    // Realistic trailing rows: the table is 1100+ lines long, all after the
    // header the shape check matches on.
    // Sequential and deterministic. An earlier version of this helper
    // generated versions from `i % 89` and `i % 28`, which produced an
    // accidental 20258543227xxx -- containing `54322`, which the local-stack
    // guard then matched as a local Postgres port. That accident found a real
    // false positive in the guard (now a named case below), but a fixture
    // should not depend on luck to do it.
    const v = `20240101${String(i).padStart(6, '0')}`
    out.push(`   \` \`              | \`${v}\` | \`2024-01-01 00:00:00\` `)
    i += 1
  }
  return out.join('\n')
}

// Comfortably over the 64 KiB pipe buffer, like the real 77,378 bytes.
const RUN6_INVENTORY_FULL_SIZE = padInventoryTo(80_000, RUN6_INVENTORY.split('\n'))
expect('the large fixture really does exceed the pipe buffer',
  RUN6_INVENTORY_FULL_SIZE.length > 65_536 ? 0 : 1, 0)

runPoolerVerify('a FULL-SIZE inventory verifies (the pipefail regression)',
  RUN6_INVENTORY_FULL_SIZE, 0, /conditions 1-6 all hold/)

/*
 * ── The log print must be BOUNDED, and must not be able to fail the step ────
 *
 * Run 47891623314 authenticated, read the inventory, and then died on the
 * line that merely PRINTED it:
 *
 *   line 66: printf: write error: Resource temporarily unavailable
 *
 * EAGAIN. The runner's log pipe is non-blocking, a single 77 KB write does
 * not complete, and bash's printf does not retry a partial write. `set -e`
 * then ended the step -- after the read it was reporting had succeeded.
 *
 * Two properties are asserted, because either alone is insufficient:
 *   - the excerpt is BOUNDED, so there is no 77 KB write to fail
 *   - it still contains the lines a human needs: the header, the pending
 *     rows, and the repair target
 *
 * A bounded print that omitted the pending rows would pass a size assertion
 * and leave the log useless, which is the failure mode of "fix it by
 * printing less".
 */
{
  const r = runPoolerVerify('a full-size inventory still verifies while printing',
    RUN6_INVENTORY_FULL_SIZE, 0, /conditions 1-6 all hold/)
  const out = String(r.out)
  const printed = out.split('\n').length
  const sourceLines = RUN6_INVENTORY_FULL_SIZE.split('\n').length

  // Bounded: the step's whole log must stay far below the source listing,
  // which is where the 77 KB single write came from.
  expect(`the printed log is bounded (${printed} lines vs ${sourceLines} source)`,
    printed < sourceLines / 4 ? 0 : 1, 0)

  // And still informative. These are the lines that carry the decision.
  expect('the excerpt keeps the three-column header',
    /Local\s*\|\s*Remote/.test(out) ? 0 : 1, 0)
  expect('the excerpt keeps the repair target as a pending row',
    /`20261120010000`\s*\|\s*` `/.test(out) ? 0 : 1, 0)
  expect('the excerpt keeps the CLI target announcement',
    /Target: custom Postgres/.test(out) ? 0 : 1, 0)

  // And it drops the noise: ~1,100 "Skipping migration" lines are why the
  // write was 77 KB in the first place.
  expect('the excerpt drops the Skipping-migration noise',
    /Skipping migration/.test(out) ? 1 : 0, 0)
}

// And the local-stack guard must still fire at full size, where the SIGPIPE
// bug made it silently pass.
runPoolerVerify('the local-stack guard fires at FULL SIZE',
  padInventoryTo(80_000, [
    'Target: local stack (127.0.0.1:54322) · default',
    ...RUN6_INVENTORY.split('\n'),
  ]),
  1, /reported a LOCAL target/)

/*
 * ── A legitimate version containing 54322 must NOT read as a local stack ────
 *
 * Migration versions are timestamps. A migration created at 05:43:22 is
 * version 20251115054322, which CONTAINS 54322 -- and the local-target guard
 * used to list `54322` as a bare alternative alongside `local stack` and
 * `127.0.0.1`.
 *
 * So a real production inventory containing one such migration would have
 * been refused, with an error blaming a local database that was never
 * involved. Nothing in the suite would have explained it, because the only
 * fixtures were hand-written and none happened to contain those five digits.
 *
 * Dropping the bare port costs nothing: the CLI's local announcement is
 * `Target: local stack (127.0.0.1:54322)`, which still matches twice.
 */
runPoolerVerify('a real migration whose version contains 54322 still verifies',
  RUN6_INVENTORY.replace(
    '   `20261203030000` | ` `              | `2026-12-03 03:00:00` ',
    '   `20261203030000` | ` `              | `2026-12-03 03:00:00` \n'
    + '   `20251115054322` | `20251115054322` | `2025-11-15 05:43:22` '),
  0, /conditions 1-6 all hold/)

// And the guard must still catch the real local announcement, which is the
// only thing it was ever meant to catch.
runPoolerVerify('the real local-stack announcement is still caught',
  `Target: local stack (127.0.0.1:54322) · default\n${RUN6_INVENTORY}`,
  1, /reported a LOCAL target/)

// 6a must still refuse at full size: a wrong database with a big inventory
// is exactly the case the bug would have waved through.
runPoolerVerify('6a still refuses a wrong database at FULL SIZE',
  padInventoryTo(80_000,
    RUN6_INVENTORY.replace(/20260203004535/g, '20260299999999').split('\n')),
  1, /Expected migration 20260203004535 to be RECORDED AS APPLIED/)

// Condition 5: an error page with digits in it is not an inventory.
runPoolerVerify('an error page is not an inventory',
  'Target: custom Postgres (aws-0-us-east-1.pooler.supabase.com:5432)\n'
  + '<html>502 Bad Gateway `20260203004535` | `20260203004535`</html>',
  1, /no 'Local \| Remote' header/)

// Condition 6a: the wrong database. Same shape, anchors absent.
runPoolerVerify('a database missing the known-applied anchors is refused',
  RUN6_INVENTORY.replace(/20260203004535/g, '20260299999999'),
  1, /Expected migration 20260203004535 to be RECORDED AS APPLIED/)

// Condition 6a, subtler: the anchor is LISTED but not applied remotely. This
// is the case a plain substring grep would have passed.
runPoolerVerify('an anchor present LOCALLY but not applied remotely is refused',
  RUN6_INVENTORY.replace(
    '`20260203004535` | `20260203004535`',
    '`20260203004535` | ` `              ',
  ),
  1, /Expected migration 20260203004535 to be RECORDED AS APPLIED/)

// Condition 6b: the repair target already applied means wrong DB or done.
runPoolerVerify('an already-applied repair target is refused',
  RUN6_INVENTORY.replace(
    '`20261120010000` | ` `              ',
    '`20261120010000` | `20261120010000`',
  ),
  1, /already recorded as applied/)

// And the local-stack check still outranks all of it.
runPoolerVerify('a local stack is still refused on the pooler path',
  'Target: local stack (127.0.0.1:54322) · default\n' + RUN6_INVENTORY,
  1, /reported a LOCAL target/)

console.log('\nThe pooler password')
console.log('-------------------')

// Every step that runs a migration command needs PGPASSWORD, or the pooler
// path authenticates in some steps and not others.
const migrationStepNames = steps
  .filter(s => migrationCallSegments(s.run).length > 0)
  .map(s => s.name ?? '(unnamed)')
for (const s of steps) {
  if (migrationCallSegments(s.run).length === 0) continue
  expect(`PGPASSWORD is set for: ${(s.name ?? '').slice(0, 44)}`,
    s.env && 'PGPASSWORD' in s.env ? 0 : 1, 0)
}
expect('at least two steps run migration commands',
  migrationStepNames.length >= 2 ? 0 : 1, 0)

// THE BOUNDARY. A password must never be echoed, nor become an argument.
/*
 * Backslash-newline continuations are collapsed FIRST. Without this, a
 * password could become a command-line argument across a continuation and
 * every line-scoped check below would miss it -- the same line-versus-logical
 * -statement hole that made the `--help` exemption unsound earlier in this
 * file. These checks care about logical statements, not source lines.
 */
const allRun = steps
  .map(s => String(s.run ?? ''))
  .join('\n')
  .replace(/\\\n\s*/g, ' ')
expect('no step echoes the password',
  /echo[^\n]*\$\{?(SUPABASE_DB_PASSWORD|PGPASSWORD)\}?/.test(allRun) ? 1 : 0, 0)
expect('the password is never a command-line argument',
  /(--db-url|--password|-W|psql)[^\n]*\$\{?(SUPABASE_DB_PASSWORD|PGPASSWORD)\}?/.test(allRun)
    ? 1 : 0, 0)
// It may only ever reach a file by redirection, which does not log it.
expect('the password reaches .pgpass only by redirection',
  /printf[^\n]*\$SUPABASE_DB_PASSWORD[^\n]*>\s*"\$pgpass"/.test(allRun) ? 0 : 1, 0)
expect('the .pgpass file is mode 600',
  /chmod 600 "\$pgpass"/.test(allRun) ? 0 : 1, 0)

// Behavioural: the file must be written with the five libpq fields, and the
// step must refuse when the secret is empty rather than fail at SASL.
function runPassword(label, password, wantCode, checks = {}) {
  writeFileSync(join(invBin, 'supabase'), `#!/usr/bin/env bash\necho "--remote=REF --yes"\n`, { mode: 0o755 })
  writeFileSync(join(invDir, 'resolve.sh'), String(resolveStep?.run ?? ''))
  const home = mkdtempSync(join(tmpdir(), 'apply-migration-home-'))
  const ghEnv = join(invDir, 'gh-env-pw.txt')
  writeFileSync(ghEnv, '')
  const r = runShell('resolve.sh', {
    PATH: `${invBin}:${process.env.PATH}`,
    PROD_REF,
    HOME: home,
    IN_POOLER_HOST: 'aws-0-us-east-1.pooler.supabase.com',
    IN_POOLER_PORT: '5432',
    APPROVED_POOLER_HOST: 'aws-0-us-east-1.pooler.supabase.com',
    SUPABASE_DB_PASSWORD: password,
    GITHUB_ENV: ghEnv,
  }, invDir)
  expect(`${label}: exit`, r.code === 0 ? 0 : 1, wantCode)
  for (const [name, fn] of Object.entries(checks)) {
    expect(`${label}: ${name}`, fn({ out: r.out, home, env: readFileSync(ghEnv, 'utf8') }) ? 0 : 1, 0)
  }
  return r
}

const PW = 'probe-password-not-real'
runPassword('a password writes a 0600 .pgpass', PW, 0, {
  'the file exists with five fields': ({ home }) => {
    const f = join(home, '.pgpass')
    if (!existsSync(f)) return false
    return readFileSync(f, 'utf8').trim().split(':').length === 5
  },
  'it names the pooler user and host': ({ home }) =>
    /aws-0-us-east-1\.pooler\.supabase\.com:5432:postgres:postgres\.wfcebeagznzgeuyysbnt:/
      .test(readFileSync(join(home, '.pgpass'), 'utf8')),
  'PGPASSFILE is exported': ({ env }) => /^PGPASSFILE=/m.test(env),
  // THE one that matters: the step's own log must not contain the secret.
  'the password is absent from the log': ({ out }) => !out.includes(PW),
  'and absent from the exported env file': ({ env }) => !env.includes(PW),
})

// Fail before the attempt rather than at SASL, which is a clearer diagnosis.
runPassword('an empty password refuses before connecting', '', 1, {
  'the error names the cause': ({ out }) => /SUPABASE_DB_PASSWORD is empty/.test(out),
})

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

/*
 * Malformed inventory output.
 *
 * Each of these is a real shape a CLI or a proxy in front of one can emit,
 * and each contains or could contain 14 consecutive digits. "I found a
 * number" is not "I read an inventory", so all of them must refuse.
 */
runGuard('output is an HTML error page',
  `echo '<html><body>502 Bad Gateway 20261202090000</body></html>'`, 1, 0)
runGuard('output is a plain-text message',
  `echo 'Error: could not reach 20261202090000'`, 1, 0)
runGuard('output is truncated JSON',
  `echo '[{"local":"2026120209'`, 1, 0)
runGuard('output is empty', `echo ''`, 1, 0)
runGuard('output is JSON with no local key',
  `echo '[{"remote":"20261202090000"}]'`, 1, 0)
runGuard('output is JSON whose version is not 14 digits',
  `echo '[{"local":"2026","remote":""}]'`, 1, 0)

/*
 * The case the JSON-shape check exists for, and the only one it alone catches.
 *
 * Every malformed shape above is also caught downstream, because none of them
 * yields a `"local":"<14 digits>"` match, so `oldest` comes out empty and the
 * empty-inventory refusal fires. I checked: removing the shape check leaves
 * all of them passing, which made it decoration by this repo's own standard.
 *
 * This one is different. It is an ERROR MESSAGE that happens to quote the
 * requested version in the inventory's own notation. Extraction succeeds,
 * `oldest` equals IN_VERSION, the ordering comparison is satisfied, and the
 * apply proceeds -- on an inventory that was never read. Only a check on the
 * shape of the PAYLOAD can tell this from a real answer.
 */
runGuard('output is an error message quoting the requested version',
  `echo 'Error: could not fetch pending list for "local":"20261202090000" from the API'`, 1, 0)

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
console.log('Covered behaviourally, against a stubbed CLI rather than by reading')
console.log('the source: the target verification (a local target is refused) and')
console.log('the oldest-pending check (an unreadable, malformed, empty or')
console.log('out-of-order inventory is refused, and the correct one proceeds).')
console.log('')
console.log('NOT covered, because each needs a network: the required-reviewer gate')
console.log('(GitHub API) and the ancestor-of-origin-main gate (the remote). Those')
console.log('two are what a single dry_run=true dispatch exercises -- and the')
console.log('containment assertions above are the evidence it cannot write.')
