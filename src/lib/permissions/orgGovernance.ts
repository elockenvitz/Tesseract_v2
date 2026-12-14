/**
 * Organization Governance Permission Helpers
 *
 * Centralized role-based checks for the Organization → Teams tab.
 * Resolves a single OrgRole from membership flags and profile data,
 * then derives boolean permissions from that role.
 *
 * Role resolution priority:
 *   1. isOrgAdmin flag → ORG_ADMIN
 *   2. profile.user_type (authoritative) → OPS | COMPLIANCE
 *   3. Legacy fallback: ops_departments / compliance_areas arrays
 *      (only when user_type is null/undefined — NOT when user_type is set)
 *   4. isCoverageAdmin flag → COVERAGE_ADMIN
 *   5. Default → INVESTMENT
 *
 * Usage:
 *   const role = resolveOrgRole({ isOrgAdmin, isCoverageAdmin, profile })
 *   if (canSeeGovernanceUI(role)) { ... }
 *
 *   // Or use the combined resolver:
 *   const perms = resolveOrgPermissions(input)
 */

import type { OrganizationMembership, UserProfileData } from '../../types/organization'

// ─── Normalized role enum ───────────────────────────────────────────────

export type OrgRole =
  | 'ORG_ADMIN'
  | 'OPS'
  | 'COMPLIANCE'
  | 'COVERAGE_ADMIN'
  | 'INVESTMENT'

// ─── Input type (what we receive from the page) ─────────────────────────

export interface OrgPermissionInput {
  isOrgAdmin: boolean
  isCoverageAdmin?: boolean
  profile?: UserProfileData | null
}

// ─── Resolved permissions (what components consume) ─────────────────────

export interface OrgPermissions {
  /** The resolved role for this user */
  role: OrgRole
  /** Can see governance header, risk badges, health scores, risk filter */
  canViewGovernance: boolean
  /** Can add/delete/edit org chart nodes */
  canManageOrgStructure: boolean
  /** Can see the Permissions sub-tab */
  canViewPermissionsView: boolean
  /** Can see the Access section in node details drawer */
  canViewAccessSection: boolean
  /** True when user is a pure investment professional with no admin/ops/compliance role */
  isInvestmentOnly: boolean
}

// ─── user_type normalization ────────────────────────────────────────────

/**
 * Collapses every spelling of a user type the database can hold to one token.
 *
 * TWO columns are called `user_type`, and they do NOT agree on casing. Both
 * are CHECK-constrained, so these lists are the complete set of values either
 * can hold -- not a guess:
 *
 *   user_profile_extended.user_type  'investor' | 'operations' | 'compliance'
 *     -- users_profile lowercase; this is the column that reaches this
 *     function, via organization_members_v's `profile_user_type` alias.
 *
 *   users.user_type                  'Investor' | 'Operations' | 'Compliance'
 *     -- capitalised. SetupWizard writes it alongside the profile row.
 *
 * This resolver previously tested `user_type === 'ops'`, which NEITHER column
 * can produce. The effect was not a dead branch but a misclassification: an
 * Operations user arrived as 'operations', matched no branch, and -- because
 * the legacy array fallback fires only when user_type is null -- fell through
 * to INVESTMENT and silently lost the whole governance interface.
 *
 * 'compliance' matched by luck, so Compliance worked and Operations did not.
 *
 * The unit tests agreed with the bug: they passed `user_type: 'ops'` and went
 * green, asserting a value that cannot exist. They now enumerate the values
 * the CHECK constraints actually allow.
 *
 * 'ops' is still accepted. Nothing can emit it today, but it is the spelling
 * the rest of the codebase reaches for, and silently ignoring it is how this
 * defect happened in the first place.
 */
function normalizeUserType(value: string | null | undefined): string | null {
  if (value == null) return null
  const v = value.trim().toLowerCase()
  // '' is deliberately NOT collapsed to null. An existing test asserts that an
  // empty user_type suppresses the legacy array fallback, and both CHECK
  // constraints reject '', so the case is unreachable from the database --
  // not worth inverting documented behaviour over.
  if (v === 'ops' || v === 'operations') return 'operations'
  if (v === 'compliance') return 'compliance'
  return v
}

// ─── Role resolution ────────────────────────────────────────────────────

/**
 * Resolves a single OrgRole from membership flags and profile data.
 *
 * Priority:
 *   1. isOrgAdmin → ORG_ADMIN
 *   2. user_type resolves to operations → OPS
 *   3. user_type resolves to compliance → COMPLIANCE
 *   4. Legacy fallback (user_type is null/undefined):
 *      - ops_departments non-empty → OPS
 *      - compliance_areas non-empty → COMPLIANCE
 *   5. isCoverageAdmin → COVERAGE_ADMIN
 *   6. Default → INVESTMENT
 */
export function resolveOrgRole(input: OrgPermissionInput): OrgRole {
  const { isOrgAdmin, isCoverageAdmin = false, profile } = input

  // 1. Org admin flag takes priority over everything
  if (isOrgAdmin) return 'ORG_ADMIN'

  // 2–3. Profile-based role detection
  if (profile) {
    const userType = normalizeUserType(profile.user_type)

    if (userType === 'operations') return 'OPS'
    if (userType === 'compliance') return 'COMPLIANCE'

    // 4. Legacy fallback — ONLY when user_type is null/undefined.
    //    If user_type is set (e.g. 'analyst'), arrays do NOT override it.
    //    Unchanged by this fix, including for '' (see normalizeUserType).
    if (userType == null) {
      if (profile.ops_departments && profile.ops_departments.length > 0) return 'OPS'
      if (profile.compliance_areas && profile.compliance_areas.length > 0) return 'COMPLIANCE'
    }
  }

  // 5. Coverage admin flag
  if (isCoverageAdmin) return 'COVERAGE_ADMIN'

  // 6. Default
  return 'INVESTMENT'
}

// ─── Role-based permission helpers ──────────────────────────────────────

/** Can see the governance header, risk badges, health scores, risk filter */
export function canSeeGovernanceUI(role: OrgRole): boolean {
  return role !== 'INVESTMENT'
}

/** Can see the Permissions sub-tab */
export function canSeePermissionsTab(role: OrgRole): boolean {
  return role === 'ORG_ADMIN' || role === 'COMPLIANCE'
}

/** Can add/delete/edit org chart nodes */
export function canManageStructure(role: OrgRole): boolean {
  return role === 'ORG_ADMIN'
}

/** Can see the Access section in node details drawer */
export function canSeeAccessSection(role: OrgRole): boolean {
  return role === 'ORG_ADMIN' || role === 'COMPLIANCE'
}

// ─── Main resolver ──────────────────────────────────────────────────────

/**
 * Resolves governance permissions from membership + profile data.
 * Derives all booleans from the resolved OrgRole.
 */
export function resolveOrgPermissions(input: OrgPermissionInput): OrgPermissions {
  const role = resolveOrgRole(input)

  return {
    role,
    canViewGovernance: canSeeGovernanceUI(role),
    canManageOrgStructure: canManageStructure(role),
    canViewPermissionsView: canSeePermissionsTab(role),
    canViewAccessSection: canSeeAccessSection(role),
    isInvestmentOnly: role === 'INVESTMENT',
  }
}

// ─── Convenience: resolve from raw OrganizationMembership ───────────────

/**
 * Shortcut that extracts flags directly from an OrganizationMembership record.
 * Useful when you have the full membership object available.
 */
export function resolveFromMembership(
  membership: OrganizationMembership | undefined | null,
  isCoverageAdmin = false,
): OrgPermissions {
  if (!membership) {
    return {
      role: 'INVESTMENT',
      canViewGovernance: false,
      canManageOrgStructure: false,
      canViewPermissionsView: false,
      canViewAccessSection: false,
      isInvestmentOnly: true,
    }
  }
  return resolveOrgPermissions({
    isOrgAdmin: membership.is_org_admin,
    isCoverageAdmin,
    profile: membership.profile,
  })
}
