/**
 * Which organization may receive the commercial demo research content.
 *
 * ── Why this is a separate gate from authorizeSeedRequest ─────────────
 *
 * seed-pilot-data is called by ClientOnboardingWizard for REAL pilot
 * clients. Restricting the whole function to an allowlist would break
 * pilot onboarding for every genuine customer, so the allowlist here
 * gates only the research-seeding extension: coverage, notes, price
 * targets, outcomes, reviews and workflows.
 *
 * Existing pilot behavior is reached by exactly the same request shape as
 * before and is not affected by anything in this module.
 *
 * ── Why a source constant rather than an environment variable ─────────
 *
 * The brief asks for an explicit, immutable allowlist, and an env var is
 * not immutable: anyone with dashboard access can repoint it, and the
 * change leaves no reviewable trace. A constant in version control means
 * retargeting the bulk content at a different tenant requires a commit, a
 * review and a deploy.
 *
 * The consequence is a deliberate two-phase provisioning: create the
 * organization, put its id here, deploy, then seed. The empty-by-default
 * state is the safe state, because an unconfigured allowlist seeds
 * nothing rather than seeding anything.
 *
 * ── Why the display name is not used ──────────────────────────────────
 *
 * `organizations.name` is mutable and not unique. Two organizations can
 * be called "Tesseract Demo", and one can be renamed to match. The id is
 * the only stable identity. The name below is a comment for humans, and
 * the seeder additionally CONFIRMS the name matches as a second signal,
 * but the id is what authorizes.
 */

/**
 * Organization ids permitted to receive demo research content.
 *
 * Never add a customer organization to this list. The content is openly
 * synthetic and marked hypothetical; seeding it into a real tenant would
 * put invented research alongside that firm's own work.
 *
 * The id below was returned by `bootstrap_organization` on 2026-11-29 and
 * then confirmed by read-only query against wfcebeagznzgeuyysbnt: one row
 * in `organizations` with slug `tesseract-demo` and name `Tesseract Demo`.
 * It is not transcribed from a console log.
 */
export const DEMO_ORGANIZATIONS: readonly { id: string; name: string }[] = [
  // Production (wfcebeagznzgeuyysbnt). Unchanged, and deliberately first.
  { id: 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832', name: 'Tesseract Demo' },
  /*
   * Staging (pdajkwtrrjcqnjsyvyqt), provisioned 2026-12-12 by
   * `provision_client_org` and confirmed by read-only query: one row in
   * `organizations` with slug `brightwater-capital` and name
   * `Brightwater Capital`. Not transcribed from a console log.
   *
   * It carries a realistic firm name because the demo content is what a
   * prospective client sees on screen, and "Tesseract Demo" reads as a
   * product tour rather than an investment process. The id is still what
   * authorizes; the name is still confirmed, now against this entry.
   *
   * This id does not exist on production, so the entry is inert there.
   */
  { id: '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75', name: 'Brightwater Capital' },
]

/*
 * ── Why the expected name moved onto each entry ─────────────────────────
 *
 * It was a single module-level constant, so every allowlisted org had to
 * share one name. That was fine with one entry and became a contradiction
 * with two: production's demo org is `Tesseract Demo` and staging's is
 * `Brightwater Capital`, and a single global name would have made the
 * second one fail the confirmation with
 * `allowlisted_organization_name_mismatch` -- or, if the constant were
 * simply changed, broken production's seeding instead.
 *
 * The safeguard is not weakened by this, it is tightened: the id still
 * authorizes, and the name is still confirmed, but now against the name
 * recorded FOR THAT id rather than against a value shared across all of
 * them. An allowlisted id that resolves to a differently-named org is still
 * refused.
 */

/** Ids permitted to receive demo research content, derived from the pairs above. */
export const DEMO_ORGANIZATION_IDS: readonly string[] = DEMO_ORGANIZATIONS.map((o) => o.id)

/**
 * The name expected on a given allowlisted org, or undefined if the id is not
 * allowlisted. Callers use this instead of a shared constant.
 */
export function expectedDemoOrganizationName(organizationId: string): string | undefined {
  const target = organizationId.toLowerCase()
  return DEMO_ORGANIZATIONS.find((o) => o.id.toLowerCase() === target)?.name
}

/** Shortest acceptable demo seat password. */
export const MIN_SEAT_PASSWORD_LENGTH = 16

/**
 * May the seeder create the demo seats?
 *
 * The seats are real auth users on the production project, reachable from
 * the public sign-in page, so they need a real password. It comes from the
 * DEMO_SEAT_PASSWORD function secret, set by the operator: not from this
 * source, which would put it in git history, and not generated and returned
 * in the response, which would put a working credential for three accounts
 * into an HTTP body that gets pasted around.
 *
 * Measured 2026-11-29: createUser was called with no `password` at all, so
 * the seats were created and then could not be signed into by anybody. The
 * addresses are @demo.tesseract.app, which receives no mail, so the
 * email-based recovery flows were no route in either.
 *
 * FAILS CLOSED, and lives here as a pure function so that property is
 * TESTED rather than asserted about source text -- the handler's `serve`
 * callback cannot be imported into vitest.
 */
export function isSeatPasswordAcceptable(
  readEnv: (name: string) => string | undefined,
): boolean {
  const v = readEnv('DEMO_SEAT_PASSWORD') ?? ''
  return v.length >= MIN_SEAT_PASSWORD_LENGTH
}

export type DemoGateFailure =
  | 'research_seeding_not_configured'
  | 'organization_not_demo'
  | 'demo_seat_password_not_configured'

export type DemoGateResult =
  | { ok: true }
  | { ok: false; status: 403 | 503; reason: DemoGateFailure }

/**
 * May this organization receive demo research content?
 *
 * Pure, so it is exercised directly from vitest rather than inferred from
 * the handler's behavior. Fails closed in both directions: an
 * unconfigured allowlist permits nothing, and a configured allowlist
 * permits only exact id matches.
 *
 * Case-sensitivity: ids are compared after lowercasing, because Postgres
 * renders uuids lowercase but a hand-copied id may not be, and a
 * near-miss should not silently seed nothing while reporting success.
 */
export function authorizeDemoResearchSeeding(
  organizationId: string,
  allowlist: readonly string[] = DEMO_ORGANIZATION_IDS,
): DemoGateResult {
  if (allowlist.length === 0) {
    // 503 rather than 403: the request may be legitimate, but the server
    // is not configured to honour it yet. A 403 would read as "you are
    // not allowed", which sends the operator looking in the wrong place.
    return { ok: false, status: 503, reason: 'research_seeding_not_configured' }
  }

  const target = organizationId.toLowerCase()
  const permitted = allowlist.some(id => id.toLowerCase() === target)

  if (!permitted) {
    return { ok: false, status: 403, reason: 'organization_not_demo' }
  }

  return { ok: true }
}
