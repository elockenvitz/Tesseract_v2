/**
 * The demo-organization allowlist must REFUSE.
 *
 * The seeder holds service_role, which bypasses RLS, so this check is the only
 * thing keeping demo seeding inside the demo tenants. A check in that position
 * is worth nothing unless it has been observed failing.
 *
 * Every case here pairs a refusal with a permission. A suite of refusals alone
 * would pass a guard that rejects everything -- which, for a seeder, reads as
 * "seeding is broken" rather than "the guard works".
 */
import { describe, expect, it } from 'vitest'
import {
  ALLOWED_ORG_SLUGS,
  AllowlistViolation,
  assertAllowlistCoversDemoOrgs,
  assertOnlyAllowlistedOrgs,
  makeOrgGuard,
} from '../org-allowlist.mjs'

const BW = { id: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'Brightwater Capital', slug: 'brightwater-capital' }
const KESTREL = { id: 'aaaaaaaa-0000-0000-0000-000000000002', name: 'Kestrel Asset Management', slug: 'kestrel-asset-management' }
const REAL_TENANT = { id: 'bbbbbbbb-0000-0000-0000-000000000009', name: 'Daniel Adam Capital', slug: 'daniel-adam-capital' }

const reader = (data, error = null) => async () => ({ data, error })

describe('assertOnlyAllowlistedOrgs', () => {
  it('ALLOWS the two synthetic demo tenants', async () => {
    const r = await assertOnlyAllowlistedOrgs(reader([BW, KESTREL]))
    expect(r.checked).toBe(2)
  })

  it('ALLOWS an empty database — a fresh staging legitimately has no orgs', async () => {
    const r = await assertOnlyAllowlistedOrgs(reader([]))
    expect(r.checked).toBe(0)
  })

  // The case this guard exists for: a real tenant has appeared on the database
  // the seeder is about to write to.
  it('REFUSES when any organization is not on the allowlist', async () => {
    await expect(assertOnlyAllowlistedOrgs(reader([BW, KESTREL, REAL_TENANT])))
      .rejects.toThrow(AllowlistViolation)
    await expect(assertOnlyAllowlistedOrgs(reader([BW, REAL_TENANT])))
      .rejects.toThrow(/daniel-adam-capital/)
  })

  it('REFUSES an organization with no slug rather than treating it as allowed', async () => {
    await expect(assertOnlyAllowlistedOrgs(reader([BW, { id: 'x', name: 'No slug' }])))
      .rejects.toThrow(AllowlistViolation)
  })

  // An unreadable allowlist is not an empty one. Without this, a transient
  // read failure would look like "no organizations" and seeding would proceed.
  it('REFUSES when the organizations read fails', async () => {
    await expect(assertOnlyAllowlistedOrgs(reader(null, { message: 'timeout' })))
      .rejects.toThrow(/Refusing to seed/)
  })
})

describe('makeOrgGuard — the per-write check', () => {
  const guard = () => makeOrgGuard([BW, KESTREL])

  it('ALLOWS a write to an allowlisted organization id', () => {
    expect(guard().assertWritable(BW.id)).toBe(BW.id)
    expect(guard().assertWritable(KESTREL.id)).toBe(KESTREL.id)
  })

  // The real hole this closes: the seed request file supplies
  // body.organization_id, and the seeder runs as service_role with RLS
  // bypassed. A request naming another tenant would otherwise be honoured.
  it('REFUSES a write to an organization id that is not allowlisted', () => {
    expect(() => guard().assertWritable(REAL_TENANT.id, 'the seed request'))
      .toThrow(/not on the demo allowlist/)
  })

  it('REFUSES a null or undefined organization id', () => {
    expect(() => guard().assertWritable(null)).toThrow(/no organization_id/)
    expect(() => guard().assertWritable(undefined)).toThrow(/no organization_id/)
  })

  // A guard whose allowlist resolved to nothing permits nothing — which is
  // safe only while it stays fatal. Making it fatal at construction means the
  // empty case can never be mistaken for a working guard.
  it('REFUSES to construct when no allowlisted org resolves to an id', () => {
    expect(() => makeOrgGuard([REAL_TENANT])).toThrow(AllowlistViolation)
    expect(() => makeOrgGuard([])).toThrow(AllowlistViolation)
  })
})

describe('assertAllowlistCoversDemoOrgs — keeping the two lists in step', () => {
  it('ALLOWS the seeder’s current DEMO_ORGS', () => {
    expect(() => assertAllowlistCoversDemoOrgs([...ALLOWED_ORG_SLUGS])).not.toThrow()
  })

  // Without this the lists drift: a third demo org is provisioned, then the
  // allowlist refuses the next run, and the tempting fix is to delete the check.
  it('REFUSES a DEMO_ORGS entry the allowlist does not cover', () => {
    expect(() => assertAllowlistCoversDemoOrgs([...ALLOWED_ORG_SLUGS, 'new-demo-tenant']))
      .toThrow(/new-demo-tenant/)
  })

  it('reports, without failing, an allowlisted org not provisioned this run', () => {
    const r = assertAllowlistCoversDemoOrgs(['brightwater-capital'])
    expect(r.unused).toEqual(['kestrel-asset-management'])
  })
})

describe('the allowlist itself', () => {
  it('contains only the two synthetic demo tenants', () => {
    expect([...ALLOWED_ORG_SLUGS].sort())
      .toEqual(['brightwater-capital', 'kestrel-asset-management'])
  })

  it('is frozen, so a caller cannot widen it at runtime', () => {
    expect(Object.isFrozen(ALLOWED_ORG_SLUGS)).toBe(true)
    expect(() => { ALLOWED_ORG_SLUGS.push('anything') }).toThrow()
  })
})
