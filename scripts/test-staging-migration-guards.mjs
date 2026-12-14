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
// STAGING's pooler shard, from the dashboard. aws-1, not the aws-0 that
// production uses -- see the note on APPROVED_POOLER_HOST in the workflow.
const APPROVED_HOST = 'aws-1-us-east-1.pooler.supabase.com'
// Production's shard. Named here so a case can assert that the staging
// workflow refuses it: the two differ by one character, and the failure mode
// of getting it wrong looks like an authentication problem, not a routing one.
const PROD_HOST = 'aws-0-us-east-1.pooler.supabase.com'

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
function runStep(namePrefix, env, { stubGit = false, stubSupabase = null } = {}) {
  const script = stepScript(namePrefix)
  const file = path.join(WORK, 'step.sh')
  // GITHUB_ENV is a real file on a runner; several steps append to it.
  const ghEnv = path.join(WORK, 'github_env')
  writeFileSync(ghEnv, '')
  // Stub the two commands that would reach the network, so a guard that is
  // SUPPOSED to refuse before them is proven to refuse before them. If a guard
  // fails to fire, the stub records that the step got further than it should.
  let prelude = stubGit
    ? 'git() { echo "GIT CALLED: $*"; return 1; }\n'
    : ''
  /*
   * Stub the Supabase CLI so the inventory step's REAL comparison logic runs
   * against a known history. The alternative -- re-implementing the pending-set
   * parse inside this test -- would pass forever after the workflow changed,
   * which is the failure mode these suites exist to avoid.
   *
   * `supabase migration list` writes to stdout and the step pipes it to tee,
   * so a shell function is a faithful stand-in.
   */
  if (stubSupabase !== null) {
    const rows = stubSupabase
      .map(([local, remote]) => `   \`${local}\` | \`${remote || ' '}\` | \`x\` `)
      .join('\n')
    prelude += `supabase() { cat <<'INVENTORY_EOF'\n`
      + `        LOCAL      |     REMOTE     |     TIME (UTC)\n`
      + `  -----------------|----------------|---------------------\n`
      + `${rows}\n`
      + `INVENTORY_EOF\n}\n`
  }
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
const BRANCH = 'Refuse unless this is the staging branch'
const REQUEST = 'Read the request file'
const TARGET = 'Build the connection target and REFUSE if production appears in it'
const PASSWORD = 'Fail closed unless the staging DB password is configured'
const FILE_STEP = 'Confirm the migration file exists at this commit'

const GOOD_VALIDATE = {
  STAGING_REF,
  PROD_REF,
  IN_VERSION: '20261214020000',
  IN_CONFIRM: STAGING_REF,
  IN_DRY: 'true',
  GITHUB_SHA: 'a'.repeat(40),
}
const GOOD_TARGET = {
  STAGING_REF,
  PROD_REF,
  APPROVED_POOLER_HOST: APPROVED_HOST,
  IN_POOLER_HOST: APPROVED_HOST,
  IN_POOLER_PORT: '5432',
  /*
   * Not a real password: a non-empty placeholder.
   *
   * The target step now writes a 0600 .pgpass and REFUSES when the password
   * is empty, so without this the control case fails -- which is the step
   * behaving correctly and the fixture being wrong. The value is never sent
   * anywhere; the step only writes it to a file under the runner's HOME,
   * which here is this process's HOME.
   */
  SUPABASE_DB_PASSWORD: 'fixture-not-a-real-password',
  HOME: process.env.RUNNER_TEMP || process.env.TMPDIR || '/tmp',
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

  // ── Guard: dry_run must be an explicit boolean ──────────────────────────
  //
  // This replaced the sha-shape checks when the trigger changed. It matters
  // more than it looks: the apply step runs on `IN_DRY == 'false'` and the
  // dry-run stop runs on `== 'true'`, so an unrecognised value would skip
  // BOTH and the run would report success having done nothing. Rejecting it
  // up front is the only reading that fails in the safe direction.
  for (const [bad, label] of [
    ['yes', 'a non-boolean word'],
    ['TRUE', 'the wrong case'],
    ['1', 'a numeric truthy'],
    ['', 'empty'],
  ]) {
    r = runStep(VALIDATE, { ...GOOD_VALIDATE, IN_DRY: bad })
    check(`REFUSES: dry_run=${JSON.stringify(bad)} (${label})`,
      r.status !== 0 && /dry_run must be true or false/.test(r.out), `exit=${r.status}`)
  }

  r = runStep(VALIDATE, { ...GOOD_VALIDATE, IN_DRY: 'false' })
  check('CONTROL: dry_run=false is accepted (an apply must be possible)',
    r.status === 0, `exit=${r.status}`)

  // ── Guard: the branch assertion ─────────────────────────────────────────
  r = runStep(BRANCH, { GITHUB_REF: 'refs/heads/staging', GITHUB_SHA: 'abc123' })
  check('CONTROL: refs/heads/staging is accepted', r.status === 0, `exit=${r.status}`)

  for (const bad of ['refs/heads/main', 'refs/heads/feature/x', 'refs/tags/v1']) {
    r = runStep(BRANCH, { GITHUB_REF: bad, GITHUB_SHA: 'abc123' })
    check(`REFUSES: a run from ${bad}`,
      r.status !== 0 && /only runs on refs\/heads\/staging/.test(r.out), `exit=${r.status}`)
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

  /*
   * The production pooler shard is refused BY NAME.
   *
   * This is not a redundant case. aws-0 and aws-1 differ by one character,
   * production uses aws-0, and the first real run of this workflow failed
   * because this value had been copied from production. The pooler refuses a
   * project that is not on its shard with "tenant/user not found", which reads
   * as a credentials problem and sends you looking in the wrong place.
   *
   * Pointing the STAGING workflow at the PRODUCTION shard is the one wrong
   * host most likely to be typed here, so it gets its own assertion rather
   * than relying on "some unapproved host is refused".
   */
  /*
   * The empty-password refusal, exercised rather than grepped.
   *
   * The structural check above only proves the message is present in the file.
   * This proves the step actually stops. Without it the run would reach the
   * pooler and fail at authentication several steps later, with an error that
   * blames the credential rather than its absence.
   */
  r = runStep(TARGET, { ...GOOD_TARGET, SUPABASE_DB_PASSWORD: '' })
  check('REFUSES: an empty DB password, before any connection is attempted',
    r.status !== 0 && /is empty here/.test(r.out), `exit=${r.status}`)

  r = runStep(TARGET, { ...GOOD_TARGET, IN_POOLER_HOST: PROD_HOST })
  check("REFUSES: production's pooler shard, which differs by one character",
    r.status !== 0 && /agreed to trust/.test(r.out), `exit=${r.status}`)

  /*
   * And the workflow's approved host must be the one this suite tests against.
   * Without this the suite can pass while testing a host the workflow does not
   * use -- the gate asserting its own fixture rather than its subject, which
   * is a named recurring defect class in this repository.
   */
  check('the workflow and this suite agree on the approved pooler host',
    new RegExp(`APPROVED_POOLER_HOST:\\s*${APPROVED_HOST}\\s*$`, 'm')
      .test(readFileSync(WF, 'utf8')),
    `suite expects ${APPROVED_HOST}`)

  /*
   * ── Guard: the pending set must be exactly what the request declares ────
   *
   * This is the newest and most important guard, and it exists because the
   * first SUCCESSFUL dry run proved the workflow's central promise false.
   *
   * `supabase migration up` has no "apply only this one" mode. It applies
   * every pending migration. Staging had THREE pending, so a request naming
   * one version would have applied all three, and the verify step -- checking
   * only the named version -- would have reported success. The workflow would
   * have been right about what it checked and wrong about what it did.
   *
   * Each case below runs the REAL inventory step against a stubbed CLI, so
   * the parse being tested is the parse that ships.
   */
  const INV = 'Report the remote migration inventory'
  const THREE = [
    ['20261212001000', '20261212001000'],
    ['20261214000000', ''],
    ['20261214010000', ''],
    ['20261214020000', ''],
  ]
  const GOOD_INV = {
    ...GOOD_TARGET,
    DB_URL: `postgresql://postgres.${STAGING_REF}@${APPROVED_HOST}:5432/postgres`,
    IN_VERSION: '20261214000000',
    IN_EXPECT: '20261214000000 20261214010000 20261214020000',
  }

  r = runStep(INV, GOOD_INV, { stubSupabase: THREE })
  check('CONTROL: the declared set matching the pending set is ACCEPTED',
    r.status === 0 && /Pending on staging : 20261214000000 20261214010000 20261214020000/.test(r.out),
    `exit=${r.status} :: ${r.out.slice(-400)}`)

  // The dangerous direction: staging has a migration the request never named.
  r = runStep(INV, { ...GOOD_INV, IN_EXPECT: '20261214000000 20261214010000' },
    { stubSupabase: THREE })
  check('REFUSES: a pending migration the request did not declare',
    r.status !== 0 && /not the set this request declares/.test(r.out), `exit=${r.status}`)

  // The stale direction: the request names something not pending, so it was
  // written against a different database state.
  r = runStep(INV, { ...GOOD_INV, IN_EXPECT: `${GOOD_INV.IN_EXPECT} 20261299000000` },
    { stubSupabase: THREE })
  check('REFUSES: a declared version that is not pending',
    r.status !== 0 && /not the set this request declares/.test(r.out), `exit=${r.status}`)

  r = runStep(INV, { ...GOOD_INV, IN_EXPECT: '' }, { stubSupabase: THREE })
  check('REFUSES: an empty expect_versions',
    r.status !== 0 && /expect_versions is empty/.test(r.out), `exit=${r.status}`)

  r = runStep(INV, { ...GOOD_INV, IN_EXPECT: '20261214010000 20261214020000' },
    { stubSupabase: THREE })
  check('REFUSES: expect_versions that omits the named version itself',
    r.status !== 0 && /contradicts itself/.test(r.out), `exit=${r.status}`)

  // Already applied: the named version carries a REMOTE entry.
  r = runStep(INV, GOOD_INV, {
    stubSupabase: [['20261214000000', '20261214000000'], ['20261214010000', '']],
  })
  check('REFUSES: a version already recorded as applied on staging',
    r.status !== 0 && /ALREADY recorded/.test(r.out), `exit=${r.status}`)

  // Nothing pending at all must not read as "the declared set matched".
  r = runStep(INV, GOOD_INV, { stubSupabase: [['20261212001000', '20261212001000']] })
  check('REFUSES: nothing pending when the request declares three versions',
    r.status !== 0 && /not the set this request declares/.test(r.out), `exit=${r.status}`)

  /*
   * ── The POST-APPLY verification step ────────────────────────────────────
   *
   * Added because an injection proved this step had NO coverage: changing it
   * to verify only the named version instead of the whole applied set left
   * the suite green. Every other guard was exercised; this one was read and
   * assumed. "Injecting where the gate looks proves one path" is a recorded
   * defect class here, and this was an instance of it.
   *
   * It matters more than its size suggests: it is the step that decides
   * whether "the apply exited 0" becomes "the migrations are applied".
   */
  const VERIFY = 'Verify the migration is now recorded'
  const ALL_APPLIED = [
    ['20261212001000', '20261212001000'],
    ['20261214000000', '20261214000000'],
    ['20261214010000', '20261214010000'],
    ['20261214020000', '20261214020000'],
  ]
  const GOOD_VERIFY = {
    ...GOOD_INV,
    PENDING_SET: '20261214000000 20261214010000 20261214020000',
  }

  r = runStep(VERIFY, GOOD_VERIFY, { stubSupabase: ALL_APPLIED })
  check('CONTROL: verification ACCEPTS a history where the whole set is applied',
    r.status === 0 && /Nothing remains pending/.test(r.out),
    `exit=${r.status} :: ${r.out.slice(-300)}`)

  // A partial apply: the first two landed, the third did not. This is the
  // case that checking only the named version would have passed.
  r = runStep(VERIFY, GOOD_VERIFY, {
    stubSupabase: [
      ['20261212001000', '20261212001000'],
      ['20261214000000', '20261214000000'],
      ['20261214010000', '20261214010000'],
      ['20261214020000', ''],
    ],
  })
  // Asserted on the SPECIFIC message, not on "it failed somehow". The two
  // guards in this step cover each other, so a loose assertion would let
  // either be deleted while the suite stayed green -- which is exactly what
  // happened on the first attempt at this case.
  check('REFUSES: a PARTIAL apply, naming the version that did not land',
    r.status !== 0 && /still NOT recorded as applied:\s*20261214020000/.test(r.out),
    `exit=${r.status} :: ${r.out.slice(-300)}`)

  // The apply reported success and nothing landed at all.
  r = runStep(VERIFY, GOOD_VERIFY, {
    stubSupabase: [
      ['20261212001000', '20261212001000'],
      ['20261214000000', ''],
      ['20261214010000', ''],
      ['20261214020000', ''],
    ],
  })
  check('REFUSES: a history where NOTHING from the set was applied',
    r.status !== 0 && /still NOT recorded/.test(r.out), `exit=${r.status}`)

  /*
   * The case that ONLY the still-pending guard can catch: every version the
   * request declared is applied, but the database still has something pending.
   * The per-version loop passes cleanly here, so without the second guard this
   * history would be reported as a clean success.
   */
  r = runStep(VERIFY, GOOD_VERIFY, {
    stubSupabase: [...ALL_APPLIED, ['20261215000000', '']],
  })
  check('REFUSES: the declared set applied but something ELSE still pending',
    r.status !== 0 && /still pending after the apply:\s*20261215000000/.test(r.out),
    `exit=${r.status} :: ${r.out.slice(-300)}`)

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

  /*
   * The password reaches the database, and never through argv.
   *
   * Two failure modes, opposite directions, both already hit for real:
   *
   *  - Absent. The CLI does not apply SUPABASE_DB_PASSWORD to a `--db-url`
   *    connection, so a run reaches the pooler and dies at authentication
   *    with "client password must be a string". That is what happened once the
   *    host was corrected, and it reads like a credentials problem when it is
   *    really a plumbing one.
   *  - In argv. Putting it in the URL fixes authentication and leaks the
   *    secret: an argument is visible to every other process and is captured
   *    in logs. CLAUDE.md forbids it outright.
   *
   * So: every step that connects must carry PGPASSWORD, and no connection
   * string in this file may ever contain a password field.
   */
  const connectSteps = raw.split(/^      - name: /m).filter((s) => /supabase migration/.test(s))
  check('the connect-step scan found the steps that connect',
    connectSteps.length >= 3, `${connectSteps.length} found`)
  const missingPg = connectSteps
    .filter((s) => !/PGPASSWORD:/.test(s))
    .map((s) => s.split('\n')[0].trim())
  check('every step that runs `supabase migration` carries PGPASSWORD',
    missingPg.length === 0, missingPg.join(' | '))
  // postgresql://user:password@host -- the colon before the @ is the tell.
  check('no connection string in the workflow carries a password field',
    !/postgresql:\/\/[^@\s"']*:[^@\s"']*@/.test(raw),
    'a password in a URL becomes an argument, which is logged and world-readable')
  check('the workflow refuses an EMPTY password before attempting to connect',
    /SUPABASE_DB_PASSWORD is empty here[\s\S]{0,200}exit 1/.test(raw))
  check('the password file is written 0600 and never echoed',
    /chmod 600 "\$pgpass"/.test(raw) && !/echo[^\n]*\$SUPABASE_DB_PASSWORD/.test(raw))

  /*
   * No EMPTY GitHub expression anywhere in the file.
   *
   * This check exists because the workflow failed at startup and nothing here
   * caught it. A shell comment inside a `run:` block read:
   *
   *     # ... never as <two-brace expression> inside a `run`.
   *
   * GitHub substitutes expressions inside a `run` block too -- it does not care
   * that the line is a shell comment -- and an EMPTY expression is
   * unparseable. Every run died in 0s with "a workflow file issue", with no job
   * created, so there were no logs and no failing step to read.
   *
   * js-yaml parsed the file perfectly, which is the lesson: a workflow can be
   * valid YAML and still be rejected by GitHub. The 43 checks that existed at
   * the time all passed on a file that could not run at all.
   */
  const OPEN = '$' + '{{'
  check('the workflow contains no EMPTY GitHub expression',
    !new RegExp('\\$\\{\\{\\s*\\}\\}').test(raw),
    'an empty two-brace expression is unparseable and kills the run at startup, before any job')

  /*
   * The stricter rule for this file: no GitHub expression inside a `run:`
   * block at all. Every value a script here needs arrives through `env:`,
   * which is also what stops a crafted request field becoming shell.
   */
  const runBlocks = []
  {
    const lines = raw.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      const m = /^(\s*)run: \|/.exec(lines[i])
      if (!m) continue
      const indent = m[1].length
      for (let j = i + 1; j < lines.length; j += 1) {
        const l = lines[j]
        if (l.trim() !== '' && (l.length - l.trimStart().length) <= indent) break
        runBlocks.push({ line: j + 1, text: l })
      }
    }
  }
  // Asserted first: a scan that found nothing would make the next check pass
  // for the wrong reason, which is the same shape of defect as the bug itself.
  check('the run-block scan actually found run blocks to scan',
    runBlocks.length > 50, `${runBlocks.length} lines scanned`)
  const offending = runBlocks.filter((l) => l.text.includes(OPEN))
  check('no GitHub expression appears inside any `run:` block',
    offending.length === 0,
    offending.map((l) => `line ${l.line}: ${l.text.trim()}`).join(' | '))

  // The trigger moved from workflow_dispatch -- which could not be invoked at
  // all, because GitHub registers a dispatchable workflow only from the
  // DEFAULT branch and this file lives on staging -- to a push gated on its
  // own request file. These assert the new shape is still narrow.
  check('the only trigger is a push',
    Object.keys(doc.on).length === 1 && 'push' in doc.on,
    Object.keys(doc.on).join(','))
  check('the push trigger is restricted to the staging branch',
    JSON.stringify(doc.on.push.branches) === '["staging"]',
    JSON.stringify(doc.on.push.branches))
  check('the push trigger fires ONLY on its own request file',
    JSON.stringify(doc.on.push.paths) === '[".github/apply-migration-staging.request"]',
    JSON.stringify(doc.on.push.paths))
  // The committed request file must be VALID, not permanently a dry run.
  //
  // My first version of this check asserted dry_run === true, which would have
  // made the workflow impossible to use: CI runs this test, so the very commit
  // that flips dry_run to false in order to apply would fail CI and never
  // reach the push. A safety property that forbids the operation it guards is
  // not a safety property.
  //
  // What IS invariant: the file parses, names a 14-digit version, and confirms
  // the staging ref. A malformed request should fail here, in CI, rather than
  // halfway through a run against the database.
  const reqRaw = readFileSync(
    path.join(ROOT, '.github/apply-migration-staging.request'), 'utf8')
  const reqBody = reqRaw.split('\n').filter((l) => !/^\s*(#|$)/.test(l)).join('')
  let req = null
  try { req = JSON.parse(reqBody) } catch { /* reported below */ }
  check('the committed request file is valid JSON', req !== null, reqBody.slice(0, 120))
  check('the request names a 14-digit migration version',
    /^\d{14}$/.test(String(req?.version)), String(req?.version))
  check('the request confirms the STAGING ref',
    req?.confirm_staging_ref === STAGING_REF, String(req?.confirm_staging_ref))
  check('the request does NOT name the production ref anywhere',
    !reqBody.includes(PROD_REF))
  check('the job runs in the `staging` environment', job.environment === 'staging')
  check('the workflow holds no write permissions',
    JSON.stringify(doc.permissions) === '{"contents":"read"}',
    JSON.stringify(doc.permissions))
  // Both directions, because the apply and the stop are gated on SEPARATE
  // comparisons rather than on each other's negation. Asserting only one
  // would miss a value that satisfies neither and so skips both, leaving a
  // run that reports success having done nothing.
  const stepIf = (prefix) =>
    String(job.steps.find((s) => (s.name ?? '').startsWith(prefix))?.if ?? '')
  check('the APPLY step runs only when IN_DRY is exactly false',
    /env\.IN_DRY\s*==\s*'false'/.test(stepIf('Apply the one migration')),
    stepIf('Apply the one migration'))
  check('the VERIFY step runs only when IN_DRY is exactly false',
    /env\.IN_DRY\s*==\s*'false'/.test(stepIf('Verify the migration is now recorded')),
    stepIf('Verify the migration is now recorded'))
  check('the dry-run STOP step runs only when IN_DRY is exactly true',
    /env\.IN_DRY\s*==\s*'true'/.test(stepIf('Stop here on a dry run')),
    stepIf('Stop here on a dry run'))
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
