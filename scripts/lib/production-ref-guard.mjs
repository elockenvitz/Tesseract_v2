/**
 * Refuse to point a seeding or migration script at the production project.
 *
 * ── The hazard ────────────────────────────────────────────────────────────
 *
 * `seed-staging.mjs` and `apply-migrations-to-staging.mjs` both authenticate
 * from an ACCOUNT-WIDE `SUPABASE_ACCESS_TOKEN`, falling back to reading it out
 * of `.mcp.json`. Neither checked WHICH project it was about to write. They
 * refused an EMPTY `SUPABASE_PROJECT_REF` and accepted any non-empty one,
 * including production.
 *
 * `apply-migrations-to-staging.mjs` even prints "Refusing to default --
 * accidentally pointing this at prod" while accepting the production ref the
 * moment it is supplied explicitly. And `seed-staging.mjs` carried the
 * production ref in its own usage block, in copy-pasteable form, under the
 * heading "For prod (don't do this casually)".
 *
 * So the only thing between a seed run and the live database was the operator
 * reading the right line of a docstring. There is one production project, it
 * holds real pilot data, and there are no point-in-time backups.
 *
 * ── Why a named override and not a prompt ─────────────────────────────────
 *
 * A prompt cannot work here: these scripts run non-interactively in shells
 * and CI, and an unanswered prompt either hangs or is auto-confirmed. An
 * environment variable that has to be spelled out in full is a deliberate act
 * that shows up in shell history and in a CI diff, which is what we want for
 * an operation nobody should perform casually.
 */

/** The one live project. There is no second production environment. */
export const PRODUCTION_REF = 'wfcebeagznzgeuyysbnt'

export const OVERRIDE_VAR = 'I_UNDERSTAND_THIS_WRITES_PRODUCTION'

/**
 * @param {string} ref  the project ref the script is about to write
 * @param {string} what a short description of the write, for the message
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]} reasons to refuse; empty means proceed
 */
export function assessProductionRef(ref, what, env = process.env) {
  if (ref !== PRODUCTION_REF) return []
  if (env[OVERRIDE_VAR] === '1') return []
  return [
    `REFUSING: ${ref} is the PRODUCTION project, and this would ${what}.`,
    '',
    'There is one live project, it holds real pilot data, and point-in-time',
    'recovery is off. A seed or migration script authenticating from an',
    'account-wide token is not the way to change it.',
    '',
    'Production DDL and DML go through the migration workflow with a human',
    'present, per docs/production-database-access.md.',
    '',
    `If you genuinely mean it, set ${OVERRIDE_VAR}=1 in the same command.`,
    'Spelling it out is the point: it lands in shell history and in review.',
  ]
}

/** Exits 1 with an explanation when the ref is production and unauthorised. */
export function refuseProductionRef(ref, what, env = process.env) {
  const reasons = assessProductionRef(ref, what, env)
  if (reasons.length === 0) return
  for (const line of reasons) console.error(line)
  process.exit(1)
}
