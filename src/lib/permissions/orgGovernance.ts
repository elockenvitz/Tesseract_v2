/**
 * Organization Governance Permission Helpers
 *
 * Centralized role-based checks for the Organization → Teams tab.
 * Resolves a single OrgRole from GRANTED authority, then derives boolean
 * permissions from that role.
 *
 * Role resolution priority:
 *   1. isOrgAdmin flag → ORG_ADMIN
 *   2. isCoverageAdmin flag → COVERAGE_ADMIN
 *   3. Default → INVESTMENT
 *
 * `profile` is accepted for call-site compatibility and is deliberately NOT
 * read: a self-declared onboarding persona is not an organizational grant.
 * The reasoning, the measurements and the recorded gap are on resolveOrgRole.
 *
 * OPS and COMPLIANCE remain in OrgRole but are currently unreachable. See the
 * gap table on resolveOrgRole before adding a branch that returns them.
 *
 * Usage:
 *   const role = resolveOrgRole({ isOrgAdmin, isCoverageAdmin })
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
export function normalizeUserType(value: string | null | undefined): string | null {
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
 * Resolves a single OrgRole from GRANTED authority.
 *
 * Priority:
 *   1. isOrgAdmin → ORG_ADMIN
 *   2. isCoverageAdmin → COVERAGE_ADMIN
 *   3. Default → INVESTMENT
 *
 * ── Why `profile` is no longer read here (2026-12-16) ────────────────────
 *
 * This resolver used to derive OPS and COMPLIANCE from `user_type`, and the
 * header above called that column authoritative. It is not authoritative. It
 * is self-declared.
 *
 * `SetupWizard` is a role PICKER: the user clicks their own role at line 869,
 * and the wizard writes it to both columns on their own row -- the profile
 * upsert at line 405 and, per its own comment "Also update the user's
 * user_type in the main users table", `users` at line 499. The database
 * permits both: `user_profile_extended_update_own` is `auth.uid() = user_id`
 * and `authenticated` holds UPDATE on the column. Measured 2026-12-16 on
 * staging and production.
 *
 * So anyone could select "Compliance" during onboarding and resolve to
 * COMPLIANCE here, which granted `canSeePermissionsTab` and
 * `canSeeAccessSection`. Professional identity and organizational authority
 * are different things, and this function was treating the first as the
 * second.
 *
 * ── What this does NOT claim ─────────────────────────────────────────────
 *
 * It does not claim to have closed a data exposure, because there was none to
 * close. Every surface behind these booleans reads org-scoped tables --
 * `org_chart_nodes`, `org_chart_node_members`, `organization_memberships` --
 * whose RLS confines a member to their own organization; the authenticated
 * acceptance run of 2026-12-13 measured `organization_memberships` returning
 * 0 foreign rows from all three seats. A self-declared compliance user saw
 * their own organization's permission structure, which they could already
 * read at the database level as a member.
 *
 * This is a correction to who the product SAYS holds a governance
 * responsibility. Hiding a tab is not an authorization boundary and is not
 * offered as one.
 *
 * ── The gap, recorded rather than invented around ────────────────────────
 *
 * OPS and COMPLIANCE are now unreachable, and that is deliberate: the
 * existing authorization model has no attribute that means "this person holds
 * operations or compliance responsibility" and is admin-granted.
 *
 *   organization_memberships.is_org_admin  granted, not self-assignable, but
 *                                          over-grants -- it also carries
 *                                          canManageOrgStructure
 *   users.coverage_admin                   granted, trigger-guarded (P0032),
 *                                          audited -- but it means coverage
 *                                          administration, not compliance
 *   org_chart_node_members.role            admin-only by RLS (every write
 *                                          policy is
 *                                          is_active_org_admin_of_current_org)
 *                                          but it is FREE TEXT with no CHECK
 *                                          constraint. The five values in use
 *                                          are all investment titles --
 *                                          Managing Partner, Portfolio
 *                                          Manager, Research Analyst, Chief
 *                                          Investment Officer, Head of
 *                                          Operations. There is no Compliance
 *                                          value.
 *
 * Matching governance on a free-text role string is the same class of defect
 * this file already carries a comment about: the resolver once tested
 * `user_type === 'ops'`, a value neither column can hold, and an Operations
 * user silently lost the whole governance interface. A substring match on
 * "Operations" would reintroduce exactly that fragility.
 *
 * So the gap is documented and no new authority model is invented here.
 * Closing it properly means an explicit, enumerated, admin-granted
 * responsibility attribute, which is a schema decision and not this change.
 *
 * ── Who this affects, measured on production 2026-12-16 ──────────────────
 *
 * Four users resolve to OPS or COMPLIANCE today (2 operations, 2 compliance).
 * TWO of them are also active org admins, so they keep everything through
 * ORG_ADMIN. The other TWO lose `canViewGovernance`,
 * `canViewPermissionsView` and `canViewAccessSection`; neither is a coverage
 * admin, and both hold an active membership, so an org admin can restore them
 * today through the existing People tab. Zero users depend on the legacy
 * ops_departments / compliance_areas fallback.
 *
 * `normalizeUserType` is kept and is now EXPORTED rather than deleted. After
 * this change nothing in this module calls it, so the alternative was to
 * remove it -- but it is the only correct collapser for the two columns'
 * disagreeing casing, and the persona surfaces that still read `user_type`
 * for personalisation (SetupWizard, ProfilePage, OrgPeopleTab) each hand-roll
 * their own `=== 'investor'` comparison. Keeping one exported helper is how
 * the 'ops'-that-nothing-emits defect stops recurring. It has its own tests.
 *
 * Onboarding and every persona-specific surface are untouched by this change.
 */
export function resolveOrgRole(input: OrgPermissionInput): OrgRole {
  const { isOrgAdmin, isCoverageAdmin = false } = input

  // 1. Org admin. Granted through membership, which no member can write to
  //    their own row: every UPDATE policy on organization_memberships is
  //    `is_active_org_admin_of_current_org()` or `is_platform_admin()`, and
  //    INSERT is platform-admin only. Measured on staging 2026-12-16.
  if (isOrgAdmin) return 'ORG_ADMIN'

  // 2. Coverage admin. Also granted, not claimed: `users.coverage_admin` is
  //    client-writable by column grant, and `enforce_user_authority_columns`
  //    raises P0032 unless the actor is an active org admin of a shared
  //    organization. It additionally carries an audit trigger and a
  //    notification trigger, so a grant leaves a record.
  if (isCoverageAdmin) return 'COVERAGE_ADMIN'

  // 3. Default.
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
