import { describe, it, expect } from 'vitest'
import { DEMO_ORGANIZATION_IDS, authorizeDemoResearchSeeding } from '../../../../supabase/functions/seed-pilot-data/demo-org'

/* Pins the PROVISIONED allowlist, not a fixture. The id was created on
   2026-11-29 and confirmed by read-only query. If someone empties the
   allowlist or retargets it, this fails. */
describe('the live demo allowlist', () => {
  const DEMO = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'

  it('contains exactly the provisioned demo organization', () => {
    expect(DEMO_ORGANIZATION_IDS).toEqual([DEMO])
  })

  it('permits the demo organization', () => {
    expect(authorizeDemoResearchSeeding(DEMO)).toEqual({ ok: true })
  })

  it('permits it case-insensitively, since a hand-copied id may be upper case', () => {
    expect(authorizeDemoResearchSeeding(DEMO.toUpperCase())).toEqual({ ok: true })
  })

  it('denies the founder real organization, which must never be seeded', () => {
    expect(authorizeDemoResearchSeeding('4b4713e8-d5da-4dc9-a465-c06a71248a12'))
      .toEqual({ ok: false, status: 403, reason: 'organization_not_demo' })
  })

  it('denies a near-miss id rather than silently seeding nothing', () => {
    expect(authorizeDemoResearchSeeding('af5ca65e-e645-4ec9-8d78-f7ead9ec6833'))
      .toEqual({ ok: false, status: 403, reason: 'organization_not_demo' })
  })
})
