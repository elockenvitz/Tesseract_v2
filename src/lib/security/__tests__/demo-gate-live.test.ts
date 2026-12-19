import { describe, it, expect } from 'vitest'
import {
  DEMO_ORGANIZATIONS,
  DEMO_ORGANIZATION_IDS,
  authorizeDemoResearchSeeding,
  expectedDemoOrganizationName,
} from '../../../../supabase/functions/seed-pilot-data/demo-org'

/* Pins the PROVISIONED allowlist, not a fixture. Each id was created by the
   provisioning RPC and confirmed by read-only query against its own project.
   If someone empties the allowlist, retargets an entry, or renames the org an
   entry expects, this fails. */
describe('the live demo allowlist', () => {
  const PROD_DEMO = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  const STAGING_DEMO = '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75'

  it('contains exactly the provisioned demo organizations', () => {
    expect(DEMO_ORGANIZATION_IDS).toEqual([PROD_DEMO, STAGING_DEMO])
  })

  /* The pairing is the whole point of the change that introduced it: one
     shared name could not describe two orgs with two different names, and an
     id without a name would drop the second signal entirely. */
  it('pairs each id with the name its organization must have', () => {
    expect(DEMO_ORGANIZATIONS).toEqual([
      { id: PROD_DEMO, name: 'Tesseract Demo' },
      { id: STAGING_DEMO, name: 'Brightwater Capital' },
    ])
  })

  it('keeps the production entry on Tesseract Demo, which staging must not change', () => {
    expect(expectedDemoOrganizationName(PROD_DEMO)).toBe('Tesseract Demo')
  })

  it('expects the staging entry to be Brightwater Capital', () => {
    expect(expectedDemoOrganizationName(STAGING_DEMO)).toBe('Brightwater Capital')
  })

  /* A non-allowlisted id has NO expected name. This matters: if it fell back
     to a default, the caller's `org.name !== expected` check would pass for
     any organization that happened to carry that default name. */
  it('has no expected name for an id that is not allowlisted', () => {
    expect(expectedDemoOrganizationName('4b4713e8-d5da-4dc9-a465-c06a71248a12')).toBeUndefined()
  })

  it('resolves the expected name case-insensitively, as the id check is', () => {
    expect(expectedDemoOrganizationName(STAGING_DEMO.toUpperCase())).toBe('Brightwater Capital')
  })

  it('permits the production demo organization', () => {
    expect(authorizeDemoResearchSeeding(PROD_DEMO)).toEqual({ ok: true })
  })

  it('permits the staging demo organization', () => {
    expect(authorizeDemoResearchSeeding(STAGING_DEMO)).toEqual({ ok: true })
  })

  it('permits them case-insensitively, since a hand-copied id may be upper case', () => {
    expect(authorizeDemoResearchSeeding(PROD_DEMO.toUpperCase())).toEqual({ ok: true })
    expect(authorizeDemoResearchSeeding(STAGING_DEMO.toUpperCase())).toEqual({ ok: true })
  })

  it('denies the founder real organization, which must never be seeded', () => {
    expect(authorizeDemoResearchSeeding('4b4713e8-d5da-4dc9-a465-c06a71248a12'))
      .toEqual({ ok: false, status: 403, reason: 'organization_not_demo' })
  })

  it('denies a near-miss id rather than silently seeding nothing', () => {
    expect(authorizeDemoResearchSeeding('af5ca65e-e645-4ec9-8d78-f7ead9ec6833'))
      .toEqual({ ok: false, status: 403, reason: 'organization_not_demo' })
  })

  it('denies a near-miss of the staging id too', () => {
    expect(authorizeDemoResearchSeeding('456942a9-d8d9-4ac7-abd2-6fc72a6c5a76'))
      .toEqual({ ok: false, status: 403, reason: 'organization_not_demo' })
  })

  /* The empty-allowlist case stays 503 rather than 403: the request may be
     legitimate but the server is not configured to honour it, and a denial
     sends the operator looking in the wrong place. */
  it('still reports an unconfigured allowlist as 503 rather than a denial', () => {
    expect(authorizeDemoResearchSeeding(PROD_DEMO, []))
      .toEqual({ ok: false, status: 503, reason: 'research_seeding_not_configured' })
  })
})
