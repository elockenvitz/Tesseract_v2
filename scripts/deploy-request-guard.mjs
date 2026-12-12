#!/usr/bin/env node
/**
 * Decide whether an edge-function deploy request may proceed, and to WHICH
 * project.
 *
 * ── Why this is a module and not a shell block ────────────────────────────
 *
 * The workflow used to validate its inputs in an inline `run:` script. That
 * worked, and it could not be tested: a refusal that stops refusing is
 * indistinguishable from a repository where nobody ever passes bad arguments.
 * This repository has a documented history of gates that pass while the
 * subject is broken, so the decision lives here, as a pure function, and the
 * refusals are asserted.
 *
 * ── The accident this exists to prevent ──────────────────────────────────
 *
 * Adding a staging target to a production deploy workflow means the target
 * stops being a constant. That is exactly how a staging deploy becomes a
 * production deploy. Three independent things have to agree before anything
 * ships, and any disagreement is a refusal rather than a default:
 *
 *   1. `environment` must be one of the two names. There is NO default --
 *      an absent value is refused, never resolved to either project.
 *   2. `confirm_ref` must be the ref of the environment that was CHOSEN.
 *      Typing the production ref on a staging run is refused by name, and so
 *      is the reverse, so a half-changed request cannot ship to the other
 *      project.
 *   3. The ref is derived from the chosen environment through the frozen map
 *      below. It is never read from, or interpolated out of, operator input.
 *
 * The deploy step itself is the fourth: the workflow runs two separate,
 * mutually exclusive `npm run deploy:fn:<env>` steps rather than one
 * parameterised command, so the literal target appears in the job log and in
 * the diff. The ref ultimately comes from scripts/supabase-target.mjs, which
 * refuses a missing environment too -- so the credential never decides the
 * target. A production token used on a staging run still deploys to staging,
 * because the ref is what selects the project.
 *
 * ── Usage ─────────────────────────────────────────────────────────────────
 *
 * Reads its inputs from the environment so nothing lands in a process
 * argument list, and prints the resolved ref on stdout for the job log:
 *
 *     IN_ENV=staging IN_FUNCTION=ai-chat IN_SHA=<40 hex> IN_CONFIRM=<ref> \
 *       node scripts/deploy-request-guard.mjs
 *
 * ── Secrets ───────────────────────────────────────────────────────────────
 *
 * Reads none and prints none. Project refs are public identifiers, not
 * credentials, which is why they can be pinned in a reviewable file.
 */

/**
 * The only two projects that exist, and the only two names for them.
 *
 * `staging` is first deliberately. A GitHub `choice` input offers its first
 * option as the pre-selected value, so the safe target is the one a careless
 * run gets. Reordering these two changes which project an unread dropdown
 * ships to, which is why the order is asserted in the tests.
 */
export const REFS = Object.freeze({
  staging: 'pdajkwtrrjcqnjsyvyqt',
  prod: 'wfcebeagznzgeuyysbnt',
})

/**
 * Functions with a reviewed route to a deployment.
 *
 * Kept in lockstep with the workflow's own `choice` options by a test that
 * compares the two files, rather than by a comment asking the next person to
 * remember. Everything absent from this list is absent on purpose -- the
 * authz registry records six functions held off it for having no caller
 * authorization at all.
 */
export const ALLOWLIST = Object.freeze([
  'ai-chat',
  'calendar-sync',
  'eodhd-market-data',
  'fetch-url-metadata',
  'market-events',
  'market-news',
  'seed-pilot-data',
  'yahoo-chart-proxy',
])

const FULL_SHA = /^[0-9a-f]{40}$/

/** The environment names, in declaration order, for messages and tests. */
export const ENVIRONMENTS = Object.freeze(Object.keys(REFS))

/**
 * Resolve a deploy request into a target, or into a refusal.
 *
 * Pure. Every failure returns a reason instead of throwing, so the caller
 * prints it and exits non-zero and a test can assert on the text.
 */
export function resolveDeployRequest(input = {}) {
  const environment = input.environment
  const fn = input.fn
  const sha = input.sha
  const confirm = input.confirm

  // 1. The environment. No default, in either direction.
  if (!environment) {
    return { ok: false, error: `No environment given. Expected one of: ${ENVIRONMENTS.join(', ')}. There is no default.` }
  }
  if (!Object.prototype.hasOwnProperty.call(REFS, environment)) {
    return { ok: false, error: `Unknown environment "${environment}". Expected one of: ${ENVIRONMENTS.join(', ')}.` }
  }

  const ref = REFS[environment];

  // 2. The typed confirmation has to match the environment that was chosen.
  //    The two cross-wired cases get their own message, because "did not
  //    match" is not actionable when what you actually did was pick one
  //    project and type the other one's ref.
  if (!confirm) {
    return { ok: false, error: `No confirm_ref given. Type the ${environment} project ref (${ref}) to confirm.` }
  }
  if (confirm !== ref) {
    if (environment === 'staging' && confirm === REFS.prod) {
      return {
        ok: false,
        error: `Refusing: environment is "staging" but confirm_ref is the PRODUCTION ref (${REFS.prod}). Nothing was deployed. Pick prod, or type the staging ref (${REFS.staging}).`,
      }
    }
    if (environment === 'prod' && confirm === REFS.staging) {
      return {
        ok: false,
        error: `Refusing: environment is "prod" but confirm_ref is the STAGING ref (${REFS.staging}). Nothing was deployed. Pick staging, or type the production ref (${REFS.prod}).`,
      }
    }
    return { ok: false, error: `confirm_ref did not match the ${environment} ref (${ref}). Refusing.` }
  }

  // 3. The function.
  if (!fn) {
    return { ok: false, error: 'No function given.' }
  }
  if (!ALLOWLIST.includes(fn)) {
    return { ok: false, error: `"${fn}" is not on the approved allowlist (${ALLOWLIST.join(' ')}).` }
  }

  // 4. The commit. A short SHA is ambiguous and an abbreviation cannot be
  //    checked for ancestry the same way, so only the full form is accepted.
  if (!sha || !FULL_SHA.test(sha)) {
    return { ok: false, error: 'sha must be a full 40-character lowercase hex commit SHA.' }
  }

  /*
   * The invariant, asserted rather than assumed. If the map above is ever
   * edited so that staging resolves to the production ref, every check so far
   * still passes and the deploy goes to the wrong project. This is the one
   * failure the rest of the function cannot catch.
   */
  if (environment !== 'prod' && ref === REFS.prod) {
    return { ok: false, error: `Refusing: environment "${environment}" resolved to the production ref. The ref map is wrong.` }
  }

  return { ok: true, environment, ref, fn, sha, npmScript: `deploy:fn:${environment}` }
}

/* Entry point. Inputs come from the environment, never from argv. */
const invokedDirectly = process.argv[1] && process.argv[1].endsWith('deploy-request-guard.mjs')
if (invokedDirectly) {
  const result = resolveDeployRequest({
    environment: process.env.IN_ENV,
    fn: process.env.IN_FUNCTION,
    sha: process.env.IN_SHA,
    confirm: process.env.IN_CONFIRM,
  })
  if (!result.ok) {
    console.error(`::error::${result.error}`)
    process.exit(1)
  }
  console.log(`environment : ${result.environment}`)
  console.log(`project ref : ${result.ref}`)
  console.log(`function    : ${result.fn}`)
  console.log(`commit      : ${result.sha}`)
  console.log(`deploy via  : npm run ${result.npmScript}`)
  // Published for the job's later steps. A ref is not a secret.
  if (process.env.GITHUB_OUTPUT) {
    const { appendFileSync } = await import('node:fs')
    appendFileSync(process.env.GITHUB_OUTPUT, `ref=${result.ref}\n`)
  }
}
