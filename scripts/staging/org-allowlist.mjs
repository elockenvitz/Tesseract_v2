/**
 * The allowlist of synthetic demo organizations the staging seeder may write.
 *
 * ── Why an allowlist is needed at all ────────────────────────────────────────
 *
 * The seeder holds the service-role key, and service_role BYPASSES RLS. Every
 * tenant-isolation policy in the database -- the ones this project ships a
 * regression test for with each feature -- is simply not consulted on any
 * write the seeder makes. So the usual protection is absent exactly here, and
 * the only thing that can keep demo seeding inside the demo tenants is an
 * explicit check in this process.
 *
 * The seeder already named two organizations it CREATES. That is not the same
 * property: creating only two says nothing about which organization the
 * hundreds of subsequent row writes land in.
 *
 * ── Why this is a hard precondition and not a before/after comparison ───────
 *
 * Measured on staging 2026-12-14: the database contains exactly these two
 * organizations and no others. So the strongest available check is also the
 * simplest -- refuse to seed at all if an organization exists that is not on
 * this list -- rather than fingerprinting other tenants' row counts and
 * comparing afterwards.
 *
 * A comparison would detect damage after the fact. This refuses before any
 * write happens, which is the difference between a smoke alarm and a lock.
 *
 * If staging legitimately gains a third organization, this refuses and someone
 * decides deliberately whether it belongs on the list. That is the intended
 * behaviour: the failure mode of an allowlist should be a stopped run, never a
 * widened one.
 */

/**
 * Slugs the seeder may write to. Keep in step with DEMO_ORGS in
 * seed-staging.mjs -- `assertAllowlistCoversDemoOrgs` enforces that, so the
 * two cannot drift apart silently.
 *
 * Both are synthetic. "Brightwater Capital" is the primary demo tenant;
 * "Kestrel Asset Management" exists so tenant isolation can be tested against
 * a tenant the demo account is NOT a member of.
 */
export const ALLOWED_ORG_SLUGS = Object.freeze([
  'brightwater-capital',
  'kestrel-asset-management',
])

/** The production project ref, pinned so it can be refused rather than merely absent. */
export const PROD_REF = 'wfcebeagznzgeuyysbnt'

export class AllowlistViolation extends Error {
  constructor(message) {
    super(message)
    this.name = 'AllowlistViolation'
  }
}

/**
 * Refuse unless EVERY organization in the database is on the allowlist.
 *
 * Takes a reader rather than a client so it is testable without a database:
 * `read()` returns `{ data, error }` shaped like a supabase-js select.
 */
export async function assertOnlyAllowlistedOrgs(read) {
  const { data, error } = await read()
  if (error) {
    throw new AllowlistViolation(
      `Could not read organizations to check the allowlist: ${error.message}. ` +
      'Refusing to seed -- an unreadable allowlist is not an empty one.',
    )
  }
  const orgs = data ?? []
  if (orgs.length === 0) {
    // Not a violation. A fresh staging database legitimately has none, and the
    // seeder provisions the two it needs.
    return { orgs: [], allowed: [], checked: 0 }
  }

  const offenders = orgs.filter((o) => !ALLOWED_ORG_SLUGS.includes(o.slug))
  if (offenders.length > 0) {
    throw new AllowlistViolation(
      `${offenders.length} organization(s) on this database are not on the demo allowlist: ` +
      `${offenders.map((o) => o.slug ?? '(no slug)').join(', ')}. ` +
      'Refusing to seed. Either this is not the staging database, or a real ' +
      'tenant has appeared on it -- both are reasons to stop rather than write.',
    )
  }

  return { orgs, allowed: orgs, checked: orgs.length }
}

/**
 * Resolve the allowlisted slugs to ids, and refuse if a write target is not
 * among them. This is the per-write half: `assertOnlyAllowlistedOrgs` says the
 * database contains nothing it should not, and this says a given id is one the
 * seeder may write.
 */
export function makeOrgGuard(orgs) {
  const allowedIds = new Set(
    (orgs ?? [])
      .filter((o) => ALLOWED_ORG_SLUGS.includes(o.slug))
      .map((o) => o.id),
  )
  if (allowedIds.size === 0) {
    throw new AllowlistViolation(
      'No allowlisted organization resolved to an id. Refusing to seed, ' +
      'because a guard with an empty allowlist would permit nothing and so ' +
      'be indistinguishable from one that permits everything if it is ever ' +
      'made non-fatal.',
    )
  }

  return {
    allowedIds,
    /** Throw unless `id` is an allowlisted organization. */
    assertWritable(id, what = 'a write') {
      if (id == null) {
        throw new AllowlistViolation(
          `${what} has no organization_id. Refusing: an unowned row cannot be ` +
          'shown to be inside the allowlist.',
        )
      }
      if (!allowedIds.has(id)) {
        throw new AllowlistViolation(
          `${what} targets organization ${id}, which is not on the demo ` +
          'allowlist. Refusing.',
        )
      }
      return id
    },
  }
}

/**
 * Keep the allowlist and the seeder's DEMO_ORGS in step.
 *
 * Without this the two lists drift: someone adds a third demo organization to
 * DEMO_ORGS, the seeder provisions it, and then the allowlist refuses the next
 * run -- or worse, someone "fixes" that by deleting the check.
 */
export function assertAllowlistCoversDemoOrgs(demoOrgSlugs) {
  const missing = demoOrgSlugs.filter((s) => !ALLOWED_ORG_SLUGS.includes(s))
  if (missing.length > 0) {
    throw new AllowlistViolation(
      `seed-staging.mjs provisions organization(s) the allowlist does not ` +
      `cover: ${missing.join(', ')}. Add them to ALLOWED_ORG_SLUGS ` +
      'deliberately, or stop provisioning them.',
    )
  }
  const unused = ALLOWED_ORG_SLUGS.filter((s) => !demoOrgSlugs.includes(s))
  // Not fatal: an allowlisted org may already exist without being provisioned
  // again. Reported so the drift is visible.
  return { missing, unused }
}
