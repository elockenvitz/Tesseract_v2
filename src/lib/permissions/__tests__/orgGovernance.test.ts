import { describe, it, expect } from 'vitest'
import {
  resolveOrgRole,
  resolveOrgPermissions,
  resolveFromMembership,
  normalizeUserType,
  canSeeGovernanceUI,
  canSeePermissionsTab,
  canManageStructure,
  canSeeAccessSection,
} from '../orgGovernance'
import type { OrgPermissionInput, OrgRole } from '../orgGovernance'
import type { OrganizationMembership, UserProfileData } from '../../../types/organization'

/**
 * Governance authority comes from a GRANT, not from a self-description.
 *
 * These tests were rewritten on 2026-12-16. The previous suite asserted the
 * opposite of most of what is below: that `profile.user_type` resolved to OPS
 * and COMPLIANCE. That was the defect, not the contract. `SetupWizard` is a
 * role picker -- the user clicks their own role and the wizard writes it to
 * their own rows, which the database permits -- so every one of those
 * positives was a self-grant of a governance role.
 *
 * The old positives are kept here as NEGATIVES rather than deleted, because
 * "selecting compliance during onboarding does not grant compliance
 * authority" is the property worth defending, and the clearest way to defend
 * it is with the exact inputs that used to succeed.
 */

// ─── Helper ──────────────────────────────────────────────────────────────

function makeProfile(overrides: Partial<UserProfileData> = {}): UserProfileData {
  return {
    user_type: null,
    sector_focus: [],
    investment_style: [],
    market_cap_focus: [],
    geography_focus: [],
    time_horizon: [],
    ops_departments: [],
    compliance_areas: [],
    ...overrides,
  }
}

/**
 * Every value a self-declared user_type can carry.
 *
 * THESE ARE THE DATABASE'S VALUES, NOT INVENTED. Both columns named user_type
 * are CHECK-constrained, so this is the complete set either can hold:
 *
 *   user_profile_extended.user_type  'investor' | 'operations' | 'compliance'
 *     -- the column that reaches this code, through organization_members_v's
 *        profile_user_type alias
 *   users.user_type                  'Investor' | 'Operations' | 'Compliance'
 *
 * The casing variants and 'ops' are kept from the previous suite. An earlier
 * version of the resolver tested `user_type === 'ops'`, a value NEITHER column
 * can produce, and an Operations user arriving as 'operations' matched no
 * branch and silently lost the governance interface. The old tests passed
 * 'ops' and went green while that was broken. Enumerating what the database
 * can actually emit is how that stopped being invisible, and it still matters
 * here: a resolver that regressed to reading the profile would have to be
 * caught for every spelling, not just the tidy one.
 */
const SELF_DECLARED_USER_TYPES = [
  ['operations', 'user_profile_extended: the value that reaches this code'],
  ['Operations', 'users.user_type: the capitalised sibling column'],
  ['OPERATIONS', 'defensive: casing would be normalized, not matched'],
  ['  operations  ', 'defensive: surrounding whitespace would be trimmed'],
  ['ops', 'the legacy token the rest of the codebase reaches for'],
  ['compliance', 'user_profile_extended: the value that reaches this code'],
  ['Compliance', 'users.user_type: the capitalised sibling column'],
  ['investor', 'the third permitted value'],
  ['Investor', 'the third permitted value, capitalised'],
] as const

// ─── resolveOrgRole ──────────────────────────────────────────────────────

describe('resolveOrgRole', () => {
  // ── The security property ──

  it.each(SELF_DECLARED_USER_TYPES)(
    'does NOT grant a governance role for self-declared user_type=%j (%s)',
    (userType) => {
      expect(resolveOrgRole({
        isOrgAdmin: false,
        profile: makeProfile({ user_type: userType }),
      })).toBe('INVESTMENT')
    },
  )

  it('does NOT grant a governance role for the legacy ops_departments array', () => {
    expect(resolveOrgRole({
      isOrgAdmin: false,
      profile: makeProfile({ user_type: null, ops_departments: ['trading_ops', 'risk_ops'] }),
    })).toBe('INVESTMENT')
  })

  it('does NOT grant a governance role for the legacy compliance_areas array', () => {
    expect(resolveOrgRole({
      isOrgAdmin: false,
      profile: makeProfile({ user_type: null, compliance_areas: ['aml', 'kyc'] }),
    })).toBe('INVESTMENT')
  })

  it('does NOT grant a governance role for both legacy arrays together', () => {
    expect(resolveOrgRole({
      isOrgAdmin: false,
      profile: makeProfile({
        user_type: null,
        ops_departments: ['trading_ops'],
        compliance_areas: ['aml'],
      }),
    })).toBe('INVESTMENT')
  })

  // OPS and COMPLIANCE are still members of OrgRole, and the role -> boolean
  // helpers below still map them, so a future grant mechanism can reach them
  // without touching those. Nothing resolves to them today, and this asserts
  // that rather than leaving it to be discovered.
  it('cannot reach OPS or COMPLIANCE from any profile input', () => {
    const reached = new Set<OrgRole>()
    for (const [userType] of SELF_DECLARED_USER_TYPES) {
      for (const isCoverageAdmin of [false, true]) {
        for (const ops of [[], ['trading_ops']]) {
          for (const comp of [[], ['aml']]) {
            reached.add(resolveOrgRole({
              isOrgAdmin: false,
              isCoverageAdmin,
              profile: makeProfile({ user_type: userType, ops_departments: ops, compliance_areas: comp }),
            }))
          }
        }
      }
    }
    expect(reached.has('OPS')).toBe(false)
    expect(reached.has('COMPLIANCE')).toBe(false)
    // And the sweep did exercise both of the reachable non-admin outcomes,
    // so this is not vacuously true over an empty or single-valued set.
    expect([...reached].sort()).toEqual(['COVERAGE_ADMIN', 'INVESTMENT'])
  })

  // ── Granted authority still resolves ──

  it('returns ORG_ADMIN when the membership flag is set', () => {
    expect(resolveOrgRole({ isOrgAdmin: true, profile: null })).toBe('ORG_ADMIN')
  })

  it('returns ORG_ADMIN regardless of what the profile claims', () => {
    expect(resolveOrgRole({
      isOrgAdmin: true,
      profile: makeProfile({ user_type: 'compliance' }),
    })).toBe('ORG_ADMIN')
  })

  it('returns COVERAGE_ADMIN when the granted flag is set', () => {
    expect(resolveOrgRole({
      isOrgAdmin: false,
      isCoverageAdmin: true,
      profile: null,
    })).toBe('COVERAGE_ADMIN')
  })

  // Ordering change, stated explicitly: the profile branch used to outrank
  // isCoverageAdmin, so a self-declared ops user beat a granted coverage
  // admin. Now the grant is the only thing present, so it wins by default --
  // but a regression that restored the profile branch ABOVE this one would be
  // caught here and not only by the sweep above.
  it('returns COVERAGE_ADMIN even when the profile claims operations', () => {
    expect(resolveOrgRole({
      isOrgAdmin: false,
      isCoverageAdmin: true,
      profile: makeProfile({ user_type: 'ops' }),
    })).toBe('COVERAGE_ADMIN')
  })

  it('prefers ORG_ADMIN over COVERAGE_ADMIN', () => {
    expect(resolveOrgRole({
      isOrgAdmin: true,
      isCoverageAdmin: true,
      profile: null,
    })).toBe('ORG_ADMIN')
  })

  // ── Absent input ──

  it('returns INVESTMENT for a null profile', () => {
    expect(resolveOrgRole({ isOrgAdmin: false, profile: null })).toBe('INVESTMENT')
  })

  it('returns INVESTMENT for an undefined profile', () => {
    expect(resolveOrgRole({ isOrgAdmin: false })).toBe('INVESTMENT')
  })

  it('returns INVESTMENT for an unknown user_type', () => {
    expect(resolveOrgRole({
      isOrgAdmin: false,
      profile: makeProfile({ user_type: 'intern' }),
    })).toBe('INVESTMENT')
  })
})

// ─── normalizeUserType ───────────────────────────────────────────────────
//
// Exported rather than deleted when the resolver stopped calling it: it is
// the only correct collapser for the two columns' disagreeing casing, and the
// persona surfaces that still read user_type for personalisation each
// hand-roll their own comparison. These are its tests.

describe('normalizeUserType', () => {
  it.each([
    ['operations', 'operations'],
    ['Operations', 'operations'],
    ['OPERATIONS', 'operations'],
    ['  operations  ', 'operations'],
    ['ops', 'operations'],
    ['compliance', 'compliance'],
    ['Compliance', 'compliance'],
    ['investor', 'investor'],
    ['Investor', 'investor'],
  ])('collapses %j to %j', (input, expected) => {
    expect(normalizeUserType(input)).toBe(expected)
  })

  it('returns null for null and undefined', () => {
    expect(normalizeUserType(null)).toBeNull()
    expect(normalizeUserType(undefined)).toBeNull()
  })

  // '' is deliberately NOT collapsed to null. Both CHECK constraints reject
  // '', so it cannot arrive from the database; inverting the documented
  // behaviour is not worth it.
  it('leaves the empty string distinct from absent', () => {
    expect(normalizeUserType('')).toBe('')
  })
})

// ─── Permission helper functions ─────────────────────────────────────────
//
// Unchanged by the 2026-12-16 correction: these map a role to booleans and
// know nothing about where the role came from. OPS and COMPLIANCE are still
// mapped so that a future grant mechanism does not have to touch them.

describe('canSeeGovernanceUI', () => {
  it('returns true for all non-INVESTMENT roles', () => {
    const roles: OrgRole[] = ['ORG_ADMIN', 'OPS', 'COMPLIANCE', 'COVERAGE_ADMIN']
    for (const role of roles) {
      expect(canSeeGovernanceUI(role)).toBe(true)
    }
  })

  it('returns false for INVESTMENT', () => {
    expect(canSeeGovernanceUI('INVESTMENT')).toBe(false)
  })
})

describe('canSeePermissionsTab', () => {
  it('returns true for ORG_ADMIN and COMPLIANCE', () => {
    expect(canSeePermissionsTab('ORG_ADMIN')).toBe(true)
    expect(canSeePermissionsTab('COMPLIANCE')).toBe(true)
  })

  it('returns false for OPS, COVERAGE_ADMIN, INVESTMENT', () => {
    expect(canSeePermissionsTab('OPS')).toBe(false)
    expect(canSeePermissionsTab('COVERAGE_ADMIN')).toBe(false)
    expect(canSeePermissionsTab('INVESTMENT')).toBe(false)
  })
})

describe('canManageStructure', () => {
  it('returns true only for ORG_ADMIN', () => {
    expect(canManageStructure('ORG_ADMIN')).toBe(true)
  })

  it('returns false for all other roles', () => {
    const roles: OrgRole[] = ['OPS', 'COMPLIANCE', 'COVERAGE_ADMIN', 'INVESTMENT']
    for (const role of roles) {
      expect(canManageStructure(role)).toBe(false)
    }
  })
})

describe('canSeeAccessSection', () => {
  it('returns true for ORG_ADMIN and COMPLIANCE', () => {
    expect(canSeeAccessSection('ORG_ADMIN')).toBe(true)
    expect(canSeeAccessSection('COMPLIANCE')).toBe(true)
  })

  it('returns false for OPS, COVERAGE_ADMIN, INVESTMENT', () => {
    expect(canSeeAccessSection('OPS')).toBe(false)
    expect(canSeeAccessSection('COVERAGE_ADMIN')).toBe(false)
    expect(canSeeAccessSection('INVESTMENT')).toBe(false)
  })
})

// ─── resolveOrgPermissions (combined) ────────────────────────────────────

describe('resolveOrgPermissions', () => {
  it('grants all permissions for an org admin', () => {
    const input: OrgPermissionInput = { isOrgAdmin: true, profile: null }
    const perms = resolveOrgPermissions(input)
    expect(perms.role).toBe('ORG_ADMIN')
    expect(perms.canViewGovernance).toBe(true)
    expect(perms.canManageOrgStructure).toBe(true)
    expect(perms.canViewPermissionsView).toBe(true)
    expect(perms.canViewAccessSection).toBe(true)
    expect(perms.isInvestmentOnly).toBe(false)
  })

  // This is the production case. Two users resolve to COMPLIANCE today and are
  // not org admins; after this change they are INVESTMENT until an org admin
  // grants them something. Asserting every boolean, not just the role, is the
  // point -- the Permissions tab and the Access section are what they lose.
  it('grants nothing for a self-declared compliance persona', () => {
    const input: OrgPermissionInput = {
      isOrgAdmin: false,
      profile: makeProfile({ user_type: 'compliance' }),
    }
    const perms = resolveOrgPermissions(input)
    expect(perms.role).toBe('INVESTMENT')
    expect(perms.canViewGovernance).toBe(false)
    expect(perms.canManageOrgStructure).toBe(false)
    expect(perms.canViewPermissionsView).toBe(false)
    expect(perms.canViewAccessSection).toBe(false)
    expect(perms.isInvestmentOnly).toBe(true)
  })

  it('grants nothing for a self-declared operations persona', () => {
    const input: OrgPermissionInput = {
      isOrgAdmin: false,
      profile: makeProfile({ user_type: 'operations' }),
    }
    const perms = resolveOrgPermissions(input)
    expect(perms.role).toBe('INVESTMENT')
    expect(perms.canViewGovernance).toBe(false)
    expect(perms.isInvestmentOnly).toBe(true)
  })

  it('grants the governance view for a granted coverage admin', () => {
    const input: OrgPermissionInput = { isOrgAdmin: false, isCoverageAdmin: true, profile: null }
    const perms = resolveOrgPermissions(input)
    expect(perms.role).toBe('COVERAGE_ADMIN')
    expect(perms.canViewGovernance).toBe(true)
    expect(perms.canManageOrgStructure).toBe(false)
    expect(perms.canViewPermissionsView).toBe(false)
    expect(perms.canViewAccessSection).toBe(false)
    expect(perms.isInvestmentOnly).toBe(false)
  })

  it('restricts an investment-only user from governance', () => {
    const input: OrgPermissionInput = {
      isOrgAdmin: false,
      isCoverageAdmin: false,
      profile: makeProfile({ user_type: 'investor', sector_focus: ['tech'] }),
    }
    const perms = resolveOrgPermissions(input)
    expect(perms.role).toBe('INVESTMENT')
    expect(perms.canViewGovernance).toBe(false)
    expect(perms.isInvestmentOnly).toBe(true)
  })

  it('restricts a user with a null profile', () => {
    const perms = resolveOrgPermissions({ isOrgAdmin: false, profile: null })
    expect(perms.role).toBe('INVESTMENT')
    expect(perms.canViewGovernance).toBe(false)
    expect(perms.isInvestmentOnly).toBe(true)
  })

  it('restricts a user with an undefined profile', () => {
    const perms = resolveOrgPermissions({ isOrgAdmin: false })
    expect(perms.role).toBe('INVESTMENT')
    expect(perms.canViewGovernance).toBe(false)
    expect(perms.isInvestmentOnly).toBe(true)
  })
})

// ─── resolveFromMembership ───────────────────────────────────────────────

describe('resolveFromMembership', () => {
  const membership = (overrides: Partial<OrganizationMembership> = {}): OrganizationMembership => ({
    id: 'm1',
    organization_id: 'org1',
    user_id: 'u1',
    is_org_admin: false,
    title: null,
    status: 'active',
    profile: null,
    ...overrides,
  })

  it('returns investment-only for a null membership', () => {
    const perms = resolveFromMembership(null)
    expect(perms.role).toBe('INVESTMENT')
    expect(perms.isInvestmentOnly).toBe(true)
    expect(perms.canViewGovernance).toBe(false)
  })

  it('returns admin permissions for an admin membership', () => {
    const perms = resolveFromMembership(membership({ is_org_admin: true }))
    expect(perms.role).toBe('ORG_ADMIN')
    expect(perms.canViewGovernance).toBe(true)
    expect(perms.canManageOrgStructure).toBe(true)
  })

  it('respects the coverage admin flag', () => {
    const perms = resolveFromMembership(membership(), true)
    expect(perms.role).toBe('COVERAGE_ADMIN')
    expect(perms.canViewGovernance).toBe(true)
  })

  // The membership row carries the profile, so this is the path a real
  // self-grant would have travelled.
  it('does not resolve a governance role from the membership profile', () => {
    const perms = resolveFromMembership(membership({ profile: makeProfile({ user_type: 'ops' }) }))
    expect(perms.role).toBe('INVESTMENT')
    expect(perms.canViewGovernance).toBe(false)
  })
})
