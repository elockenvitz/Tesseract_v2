/**
 * sso-token-exchange mints a Supabase session with the service-role key. The
 * only thing standing between "an organization's IdP signed a token" and
 * "that organization is now signed in as somebody else's user" is the
 * org-identity decision in sso-token-exchange/authorize.ts.
 *
 * Handler-level: drives the REAL decision with fake reads shaped exactly like
 * the service-role queries return, through a mini handler tail, and asserts
 * that a refused identity never reaches the privileged steps -- no metadata
 * write, no magic link, no session. A source assertion pins that the handler
 * calls the decision before any of them, because a correct decision placed
 * after the session is issued is not a gate.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  authorizeOrgIdentity,
  emailDomain,
  type OrgIdentityReads,
  type Rows,
} from '../../../../supabase/functions/sso-token-exchange/authorize'

const ORG_ATTACKER = '11111111-1111-1111-1111-111111111111' // has an IdP configured
const ORG_VICTIM = '22222222-2222-2222-2222-222222222222'
const USER_VICTIM = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const EMAIL_VICTIM = 'analyst@victimcorp.com'

/**
 * The world: the victim is an active member of their OWN org, and
 * victimcorp.com is a verified domain of that org. The attacker's org has
 * neither. Exactly the situation the takeover exploits.
 */
const MEMBERSHIPS = [{ org: ORG_VICTIM, user: USER_VICTIM, status: 'active' }]
const DOMAINS = [{ org: ORG_VICTIM, domain: 'victimcorp.com', status: 'verified' }]

function makeReads(overrides: Partial<OrgIdentityReads> = {}) {
  const calls: string[] = []
  const reads: OrgIdentityReads = {
    activeMemberships: async (orgId, userId) => {
      calls.push(`memberships(${orgId},${userId})`)
      return {
        data: MEMBERSHIPS.filter(
          (m) => m.org === orgId && m.user === userId && m.status === 'active',
        ),
        error: null,
      }
    },
    verifiedDomains: async (orgId) => {
      calls.push(`domains(${orgId})`)
      return {
        data: DOMAINS.filter((d) => d.org === orgId && d.status === 'verified').map((d) => ({
          domain: d.domain,
        })),
        error: null,
      }
    },
    ...overrides,
  }
  return { reads, calls }
}

/**
 * The tail of the real handler: authorize, and ONLY on ok do the three
 * privileged things. Each is a spy, so "never reached" is measured rather
 * than assumed.
 */
async function runHandlerTail(
  orgId: string,
  overrides: Partial<OrgIdentityReads> = {},
  identity = { userId: USER_VICTIM, email: EMAIL_VICTIM },
) {
  const { reads, calls } = makeReads(overrides)
  const linkSsoMetadata = vi.fn(async () => undefined)
  const generateMagicLink = vi.fn(async () => 'https://app/session')
  const auditSuccess = vi.fn(async () => undefined)

  const binding = await authorizeOrgIdentity(reads, { orgId, ...identity })
  if (binding.ok) {
    await linkSsoMetadata()
    await generateMagicLink()
    await auditSuccess()
  }

  return {
    binding,
    calls,
    privileged:
      linkSsoMetadata.mock.calls.length +
      generateMagicLink.mock.calls.length +
      auditSuccess.mock.calls.length,
  }
}

describe('sso-token-exchange cross-tenant identity binding', () => {
  it('DENIES another org signing in as a user it has no relationship with', async () => {
    // The takeover. The attacker's IdP signs a token asserting the victim's
    // email; nothing about that signature makes the victim theirs.
    const r = await runHandlerTail(ORG_ATTACKER)
    expect(r.binding).toEqual({ ok: false, reason: 'identity_not_in_org' })
    expect(r.privileged).toBe(0) // no metadata write, no link, no session
  })

  it('ALLOWS the user own organization, on active membership', async () => {
    const r = await runHandlerTail(ORG_VICTIM)
    expect(r.binding).toEqual({ ok: true, via: 'active_membership' })
    expect(r.privileged).toBe(3)
    // One query, not two: membership answered it.
    expect(r.calls).toEqual([`memberships(${ORG_VICTIM},${USER_VICTIM})`])
  })

  it('ALLOWS a verified domain match when membership has not happened yet', async () => {
    const r = await runHandlerTail(ORG_VICTIM, {
      activeMemberships: async () => ({ data: [], error: null }),
    })
    expect(r.binding).toEqual({ ok: true, via: 'verified_domain' })
    expect(r.privileged).toBe(3)
  })

  it('REFUSES a domain that is only claimed, not verified', async () => {
    // A 'pending' organization_domains row is a string somebody typed into a
    // form. Honouring it would let any org assert ownership of any domain.
    const r = await runHandlerTail(ORG_ATTACKER, {
      activeMemberships: async () => ({ data: [], error: null }),
      // The query filters status='verified', so a pending row returns nothing.
      verifiedDomains: async () => ({ data: [], error: null }),
    })
    expect(r.binding).toEqual({ ok: false, reason: 'identity_not_in_org' })
    expect(r.privileged).toBe(0)
  })

  it('refuses a domain that merely contains the verified one', async () => {
    const r = await runHandlerTail(
      ORG_VICTIM,
      { activeMemberships: async () => ({ data: [], error: null }) },
      { userId: USER_VICTIM, email: 'analyst@notvictimcorp.com' },
    )
    expect(r.binding).toEqual({ ok: false, reason: 'identity_not_in_org' })
  })

  it('refuses a domain the verified one is a suffix of', async () => {
    const r = await runHandlerTail(
      ORG_VICTIM,
      { activeMemberships: async () => ({ data: [], error: null }) },
      { userId: USER_VICTIM, email: 'analyst@victimcorp.com.evil.example' },
    )
    expect(r.binding).toEqual({ ok: false, reason: 'identity_not_in_org' })
  })

  it('cannot be widened with a SQL wildcard in the email claim', async () => {
    // The whole reason the comparison is in JavaScript. An `ilike` pattern
    // built from this claim would match victimcorp.com.
    const r = await runHandlerTail(
      ORG_VICTIM,
      { activeMemberships: async () => ({ data: [], error: null }) },
      { userId: USER_VICTIM, email: 'analyst@%' },
    )
    expect(r.binding.ok).toBe(false)
    expect(r.privileged).toBe(0)
  })

  it('FAILS CLOSED when the membership lookup errors', async () => {
    const r = await runHandlerTail(ORG_VICTIM, {
      activeMemberships: async () => ({ data: null, error: { message: 'boom' } }),
    })
    expect(r.binding).toEqual({
      ok: false,
      reason: 'membership_lookup_failed',
      error: 'boom',
    })
    expect(r.privileged).toBe(0)
    // And it does NOT fall through to the domain check: an unreadable
    // membership table must not be answered by a weaker test.
    expect(r.calls).not.toContain(`domains(${ORG_VICTIM})`)
  })

  it('FAILS CLOSED when the domain lookup errors', async () => {
    const r = await runHandlerTail(ORG_VICTIM, {
      activeMemberships: async () => ({ data: [], error: null }),
      verifiedDomains: async () => ({ data: null, error: { message: 'boom' } }),
    })
    expect(r.binding).toEqual({ ok: false, reason: 'domain_lookup_failed', error: 'boom' })
    expect(r.privileged).toBe(0)
  })

  it('treats a null data payload as no rows rather than throwing', async () => {
    const nullRows = async (): Promise<Rows<never>> => ({ data: null, error: null })
    const r = await runHandlerTail(ORG_VICTIM, {
      activeMemberships: nullRows,
      verifiedDomains: nullRows,
    })
    expect(r.binding).toEqual({ ok: false, reason: 'identity_not_in_org' })
  })
})

describe('emailDomain', () => {
  it('takes the last @, not the first', () => {
    // 'a@b@evil.example' splits to 'b' on the first @, which is not where the
    // address routes.
    expect(emailDomain('a@b@evil.example')).toBe('evil.example')
  })

  it('lowercases', () => {
    expect(emailDomain('A@VictimCorp.COM')).toBe('victimcorp.com')
  })

  it('returns empty for anything that is not an address', () => {
    for (const bad of ['', 'no-at-sign', '@leading', 'trailing@']) {
      expect(emailDomain(bad)).toBe('')
    }
  })
})

describe('the handler calls the decision before anything privileged', () => {
  const source = readFileSync(
    join(process.cwd(), 'supabase/functions/sso-token-exchange/index.ts'),
    'utf8',
  )
  // Comments stripped: this file documents the OLD unconditional nonce check
  // and the OLD global email lookup, and a scanner that matches documentation
  // is worse than no scanner.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')

  it('uses the extracted decision rather than an inline copy', () => {
    expect(code).toContain('authorizeOrgIdentity(orgIdentityReads(supabase)')
  })

  it('authorizes BEFORE the metadata write and the magic link', () => {
    const gate = code.indexOf('authorizeOrgIdentity(')
    const link = code.indexOf('updateUserById')
    const magic = code.indexOf('generateLink')
    expect(gate).toBeGreaterThan(-1)
    expect(link).toBeGreaterThan(gate)
    expect(magic).toBeGreaterThan(gate)
  })

  it('returns on refusal instead of continuing', () => {
    const gate = code.indexOf('authorizeOrgIdentity(')
    const refusal = code.indexOf('if (!binding.ok)', gate)
    const link = code.indexOf('updateUserById')
    expect(refusal).toBeGreaterThan(gate)
    expect(refusal).toBeLessThan(link)
    expect(code).toContain('is not associated with the organization')
  })

  it('scopes membership to the org AND the resolved user, not to the email', () => {
    expect(code).toContain("from('organization_memberships')")
    expect(code).toContain(".eq('status', 'active')")
    expect(code).toContain("from('organization_domains')")
    expect(code).toContain(".eq('status', 'verified')")
  })

  it('the nonce check is no longer skippable by omitting the nonce', () => {
    expect(code).not.toMatch(/if\s*\(\s*nonce\s*&&/)
    expect(code).toContain('nonce_missing')
  })

  it('the comment strip above is doing real work', () => {
    // The previous test asserts the skippable nonce construction is ABSENT
    // from the code. That assertion would pass vacuously if the strip ate
    // the whole file, and it would FAIL against a correct function if the
    // strip did nothing -- because the construction is still quoted in the
    // documentation on purpose, so the history stays legible. Both halves:
    expect(source).toMatch(/if \(nonce && payload\.nonce !== nonce\)/) // in the docs
    expect(code).not.toMatch(/if \(nonce && payload\.nonce !== nonce\)/) // not in the code
    expect(code.length).toBeGreaterThan(source.length / 3) // strip did not eat it
  })

  it('authorize.ts records the lookup that made the takeover possible', () => {
    const authz = readFileSync(
      join(process.cwd(), 'supabase/functions/sso-token-exchange/authorize.ts'),
      'utf8',
    )
    expect(authz).toContain(".from('users').select('id').eq('email', email).maybeSingle()")
    // And imports nothing, which is what lets vitest drive it at all.
    expect(authz).not.toMatch(/^\s*import\s/m)
  })
})
