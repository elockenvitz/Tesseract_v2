#!/usr/bin/env node
/**
 * Prove the staging migration workflow's guards REFUSE.
 *
 * The guards in .github/workflows/apply-migration-staging.yml are shell, and
 * shell that has never been observed failing is a comment rather than a
 * control. This extracts the ACTUAL `run:` blocks from the workflow -- not a
 * copy of them -- and executes each against crafted inputs.
 *
 * Extracting rather than re-typing is the point. A test holding its own copy
 * of the logic passes forever after the workflow is edited.
 *
 *   npm run test:staging-migration-guards
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// WF_PATH lets the injection harness point this at a deliberately weakened
// COPY of the workflow, so proving the guards non-vacuous never risks editing
// the real file and leaving it broken.
const WF = process.env.WF_PATH
  ? path.resolve(process.env.WF_PATH)
  : path.join(ROOT, '.github/workflows/apply-migration-staging.yml')

const STAGING_REF = 'pdajkwtrrjcqnjsyvyqt'
const PROD_REF = 'wfcebeagznzgeuyysbnt'
const APPROVED_HOST = 'aws-0-us-east-1.pooler.supabase.com'

const results = []
const check = (name, pass, detail) => results.push({ name, pass: Boolean(pass), detail })

const doc = yaml.load(readFileSync(WF, 'utf8'))
const job = doc.jobs['migrate-staging']
const jobEnv = job.env

/** Pull one step's real `run` script out of the workflow, by name prefix. */
function stepScript(namePrefix) {
  const step = job.steps.find((s) => (s.name ?? '').startsWith(namePrefix))
  if (!step) throw new Error(`no step whose name starts with ${JSON.stringify(namePrefix)}`)
  if (typeof step.run !== 'string') throw new Error(`step ${namePrefix} has no run: block`)
  return step.run
}

const WORK = mkdtempSync(path.join(tmpdir(), 'wf-guards-'))

/**
 * Run a step's script under bash with the given env. Returns its exit status
 * and output. The workflow's own job-level env is applied first, so the script
 * sees exactly the variables it would see on a runner.
 */
function runStep(namePrefix, env, { stubGit = false } = {}) {
  const script = stepScript(namePrefix)
  const file = path.join(WORK, 'step.sh')
  // GITHUB_ENV is a real file on a runner; several steps append to it.
  const ghEnv = path.join(WORK, 'github_env')
  writeFileSync(ghEnv, '')
  // Stub the two commands that would reach the network, so a guard that is
  // SUPPOSED to refuse before them is proven to refuse before them. If a guard
  // fails to fire, the stub records that the step got further than it should.
  const prelude = stubGit
    ? 'git() { echo "GIT CALLED: $*"; return 1; }\n'
    : ''
  writeFileSync(file, prelude + script)
  const r = spawnSync('bash', [file], {
    encoding: 'utf8',
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME ?? process.env.USERPROFILE,
      ...Object.fromEntries(
        Object.entries(jobEnv).filter(([, v]) => typeof v === 'string' && !v.includes('${{')),
      ),
      GITHUB_ENV: ghEnv,
      ...env,
    },
  })
  return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') }
}

const VALIDATE = 'Validate inputs and refuse the production ref'
const TARGET = 'Build the connection target and REFUSE if production appears in it'
const PASSWORD = 'Fail closed unless the staging DB password is configured'
const FILE_STEP = 'Confirm the migration file exists at this commit'

const GOOD_VALIDATE = {
  STAGING_REF,
  PROD_REF,
  IN_VERSION: '20261214020000',
  IN_SHA: 'a'.repeat(40),
  IN_CONFIRM: STAGING_REF,
  IN_DRY: 'true',
}
const GOOD_TARGET = {
  STAGING_REF,
  PROD_REF,
  APPROVED_POOLER_HOST: APPROVED_HOST,
  IN_POOLER_HOST: APPROVED_HOST,
  IN_POOLER_PORT: '5432',
}

try {
  // ── The control: a correct dispatch must be ACCEPTED ────────────────────
  //
  // Without this, every guard below could pass by refusing everything.
  let r = runStep(VALIDATE, GOOD_VALIDATE)
  check('CONTROL: a correct staging dispatch is accepted', r.status === 0,
    `exit=${r.status} :: ${r.out.trim().split('\n').slice(-2).join(' | ')}`)

  r = runStep(TARGET, GOOD_TARGET)
  check('CONTROL: a correct target is built and accepted', r.status === 0,
    `exit=${r.status} :: ${r.out.trim().split('\n').slice(-2).join(' | ')}`)

  const builtUrl = readFileSync(path.join(WORK, 'github_env'), 'utf8')
  check('CONTROL: the built URL names the STAGING project',
    builtUrl.includes(`postgres.${STAGING_REF}@`) && !builtUrl.includes(PROD_REF),
    builtUrl.trim())

  // ── Guard: the production ref typed into the confirmation ───────────────
  r = runStep(VALIDATE, { ...GOOD_VALIDATE, IN_CONFIRM: PROD_REF })
  check('REFUSES: the PRODUCTION ref typed as the confirmation',
    r.status !== 0 && /applies to staging only/.test(r.out),
    `exit=${r.status} :: ${r.out.trim()}`)

  r = runStep(VALIDATE, { ...GOOD_VALIDATE, IN_CONFIRM: 'yes' })
  check('REFUSES: a confirmation that is neither ref',
    r.status !== 0 && /did not match the staging ref/.test(r.out),
    `exit=${r.status}`)

  // ── Guard: the workflow edited to point at production ───────────────────
  //
  // The subtle one. If STAGING_REF is replaced with the production ref, every
  // comparison against STAGING_REF still passes -- including the operator's
  // typed confirmation, since they would be typing the value the workflow
  // asks for. Only an explicit inequality catches it.
  r = runStep(VALIDATE, {
    ...GOOD_VALIDATE,
    STAGING_REF: PROD_REF,
    IN_CONFIRM: PROD_REF,
  })
  check('REFUSES: STAGING_REF edited to the production ref, with a matching confirmation',
    r.status !== 0 && /edited to point at production/.test(r.out),
    `exit=${r.status} :: ${r.out.trim()}`)

  // ── Guard 3: the production ref present in the ASSEMBLED URL ────────────
  //
  // This check had to be rewritten after an injection exposed it. It first
  // passed `${PROD_REF}.pooler.supabase.com` as the host -- but that is
  // rejected by the host ALLOWLIST several lines earlier, so the case never
  // reached guard 3 and the test was asserting the allowlist while claiming to
  // assert guard 3. Disabling guard 3 entirely left it green.
  //
  // To isolate guard 3 the host must be the APPROVED one, so every earlier
  // check passes, with the production ref arriving through the ref itself.
  // (The VALIDATE step catches that too, but it is a different step: guard 3
  // is what stands if the steps are ever reordered or one is removed.)
  r = runStep(TARGET, { ...GOOD_TARGET, STAGING_REF: PROD_REF })
  check('REFUSES: the production ref present in the assembled URL, approved host and all',
    r.status !== 0 && /production ref appears in the resolved connection target/.test(r.out),
    `exit=${r.status} :: ${r.out.trim()}`)

  // The host allowlist, asserted as itself rather than as a stand-in.
  r = runStep(TARGET, {
    ...GOOD_TARGET,
    IN_POOLER_HOST: `${PROD_REF}.pooler.supabase.com`,
  })
  check('REFUSES: a production-looking pooler host (via the allowlist)',
    r.status !== 0 && /agreed to trust/.test(r.out),
    `exit=${r.status} :: ${r.out.trim()}`)

  // NOT asserted: guard 3's "staging ref absent from the URL" branch. The URL
  // is built FROM $STAGING_REF, so it always contains it and the branch cannot
  // fire today. It is defence against a future edit that builds the URL some
  // other way. No test claims to prove it, because a test that cannot be made
  // to fail proves nothing.

  // ── Guard: version shape ────────────────────────────────────────────────
  for (const [bad, label] of [
    ['latest', 'a word instead of a timestamp'],
    ['2026121402000', '13 digits'],
    ['202612140200000', '15 digits'],
    ['20261214020000_accepted', 'the full filename'],
  ]) {
    r = runStep(VALIDATE, { ...GOOD_VALIDATE, IN_VERSION: bad })
    check(`REFUSES: version=${JSON.stringify(bad)} (${label})`,
      r.status !== 0 && /exactly 14 digits/.test(r.out), `exit=${r.status}`)
  }

  // ── Guard: sha shape ────────────────────────────────────────────────────
  for (const [bad, label] of [
    ['HEAD', 'a ref name'],
    ['a1b2c3d', 'an abbreviated sha'],
    ['A'.repeat(40), 'uppercase hex'],
  ]) {
    r = runStep(VALIDATE, { ...GOOD_VALIDATE, IN_SHA: bad })
    check(`REFUSES: sha=${JSON.stringify(bad)} (${label})`,
      r.status !== 0 && /40-character lowercase hex/.test(r.out), `exit=${r.status}`)
  }

  // ── Guard: pooler port ──────────────────────────────────────────────────
  r = runStep(TARGET, { ...GOOD_TARGET, IN_POOLER_PORT: '6543' })
  check('REFUSES: pooler_port=6543 (transaction mode breaks DDL)',
    r.status !== 0 && /TRANSACTION mode/.test(r.out), `exit=${r.status}`)

  r = runStep(TARGET, { ...GOOD_TARGET, IN_POOLER_PORT: '5433' })
  check('REFUSES: an arbitrary pooler port',
    r.status !== 0 && /must be 5432/.test(r.out), `exit=${r.status}`)

  // ── Guard: pooler host allowlist ────────────────────────────────────────
  r = runStep(TARGET, { ...GOOD_TARGET, IN_POOLER_HOST: 'evil.example.com' })
  check('REFUSES: an unapproved pooler host',
    r.status !== 0 && /agreed to trust/.test(r.out), `exit=${r.status}`)

  // ── Guard: the DB password must be configured ──────────────────────────
  r = runStep(PASSWORD, { HAS_PW: 'false' })
  check('REFUSES: SUPABASE_DB_PASSWORD absent, and names where to set it',
    r.status !== 0 && /Settings > Environments > staging/.test(r.out),
    `exit=${r.status} :: ${r.out.trim()}`)

  r = runStep(PASSWORD, { HAS_PW: 'true' })
  check('CONTROL: the password step passes when the secret is present',
    r.status === 0, `exit=${r.status}`)

  // ── Guard: the migration file must exist at the commit ─────────────────
  // Discovered, not hardcoded. A pinned version rots the moment the test runs
  // on a branch that does not carry that migration -- which is exactly how
  // this control first failed.
  const realVersion = readdirSync(path.join(ROOT, 'supabase/migrations'))
    .filter((f) => /^\d{14}_.*\.sql$/.test(f))
    .sort()
    .at(-1)
    ?.slice(0, 14)
  check('a 14-digit migration exists on this branch to test the file step with',
    Boolean(realVersion), String(realVersion))

  r = runStep(FILE_STEP, { IN_VERSION: realVersion })
  check(`CONTROL: a real migration version (${realVersion}) is found and hashed`,
    r.status === 0 && /sha256/.test(r.out),
    `exit=${r.status} :: ${r.out.trim().split('\n').slice(-2).join(' | ')}`)

  r = runStep(FILE_STEP, { IN_VERSION: '19990101000000' })
  check('REFUSES: a version with no migration file',
    r.status !== 0 && /found 0/.test(r.out), `exit=${r.status} :: ${r.out.trim()}`)

  // ── Structural: the things that must never appear ──────────────────────
  const raw = readFileSync(WF, 'utf8')
  const code = raw.replace(/#.*$/gm, '')
  check('the workflow never invokes `supabase db push`', !/db push/.test(code))
  check('the workflow is workflow_dispatch ONLY',
    Object.keys(doc.on).length === 1 && 'workflow_dispatch' in doc.on,
    Object.keys(doc.on).join(','))
  check('dry_run defaults to true',
    doc.on.workflow_dispatch.inputs.dry_run.default === true)
  check('the job runs in the `staging` environment', job.environment === 'staging')
  check('the workflow holds no write permissions',
    JSON.stringify(doc.permissions) === '{"contents":"read"}',
    JSON.stringify(doc.permissions))
  check('the apply step is skipped on a dry run',
    job.steps.some((s) => (s.name ?? '').startsWith('Apply the one migration')
      && String(s.if).includes('!inputs.dry_run')))
  check('a post-apply verification step reads the history back',
    job.steps.some((s) => (s.name ?? '').startsWith('Verify the migration is now recorded')))
} catch (e) {
  check('runner completed', false, String(e?.message ?? e))
} finally {
  try { rmSync(WORK, { recursive: true, force: true, maxRetries: 5 }) } catch { /* windows */ }
}

console.log('\n--- staging migration workflow: guards ---')
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`)
  if (!r.pass && r.detail) console.log(`      ${r.detail}`)
}
const failed = results.filter((r) => !r.pass).length
if (results.length === 0) {
  console.log('\nFAIL: asserted NOTHING.')
  process.exit(1)
} else if (failed > 0) {
  console.log(`\nFAIL: ${failed} of ${results.length} check(s) failed.`)
  process.exit(1)
} else {
  console.log(`\nPASS: ${results.length} check(s).`)
}
