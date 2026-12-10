/**
 * Whose session may sso-token-exchange mint?
 *
 * ── The defect this closes ───────────────────────────────────────────────
 *
 * Authentication in that function was sound: the id_token's signature is
 * verified against the provider's JWKS, with issuer and audience checked.
 * Authorization was not. Having verified the token, it looked the user up by
 * EMAIL ACROSS THE WHOLE INSTANCE and issued a Supabase session for whatever
 * account came back:
 *
 *     .from('users').select('id').eq('email', email).maybeSingle()
 *
 * Nothing connected that account to `org_id`. So any organization with a
 * configured identity provider could mint an id_token asserting any
 * Tesseract user's email address -- a competitor's analyst, the founder --
 * and sign in as them. A provider signs tokens for its own tenant; the
 * signature says nothing about who the subject is to US. Cross-tenant
 * account takeover, and the exact shape of CLAUDE.md rule 6: a verified
 * credential is not authorization for the resource it names.
 *
 * ── Why this is its own module ───────────────────────────────────────────
 *
 * Deno is not installed on this machine and the Edge Function's entry point
 * cannot be imported by vitest -- its first line is a `jsr:` specifier and
 * its body calls `Deno.serve`. A decision left inside that file can only be
 * tested by re-implementing it, which proves the copy works. So the decision
 * lives here, with its database reads injected, exactly as
 * calendar-sync/authorize.ts does. This file imports nothing.
 *
 * ── The two acceptable answers ───────────────────────────────────────────
 *
 * Both come from trusted server-side data, never from a token claim:
 *
 *   active_membership  the resolved user is an ACTIVE member of org_id, so
 *                      this organization already knows them.
 *   verified_domain    the email's domain is a VERIFIED organization_domains
 *                      row for org_id. `status = 'verified'` and nothing
 *                      else: a 'pending' row is a claim somebody typed into
 *                      a form, and honouring it would let an organization
 *                      assert ownership of any domain it liked.
 *
 * Membership is checked first because it is the narrower fact and the common
 * case, so the usual sign-in costs one query rather than two.
 *
 * ── Fails closed ─────────────────────────────────────────────────────────
 *
 * A lookup that ERRORS denies. "I could not tell" must never read as
 * "allowed" in the one function that decides whose session to mint. Both
 * failure modes are distinguishable in the result so the audit log can say
 * which.
 */

export type OrgIdentityBinding =
  | { ok: true; via: 'active_membership' | 'verified_domain' }
  | { ok: false; reason: BindingRefusal; error?: string };

export type BindingRefusal =
  | 'membership_lookup_failed'
  | 'domain_lookup_failed'
  | 'email_has_no_domain'
  | 'identity_not_in_org';

/** The shape a supabase-js select resolves to, narrowed to what is used. */
export type Rows<T> = { data: T[] | null; error: { message: string } | null };

export interface OrgIdentityReads {
  /** Rows of organization_memberships with status='active' for this pair. */
  activeMemberships(orgId: string, userId: string): Promise<Rows<unknown>>;
  /** Rows of organization_domains with status='verified' for this org. */
  verifiedDomains(orgId: string): Promise<Rows<{ domain?: string | null }>>;
}

/**
 * The domain part of an address, lowercased, or '' if there is not one.
 *
 * `lastIndexOf`, not `split('@')[1]`: a claim of `a@b@evil.example` splits to
 * `b`, which is not the domain the address would actually route to.
 */
export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return '';
  return email.slice(at + 1).toLowerCase();
}

export async function authorizeOrgIdentity(
  reads: OrgIdentityReads,
  { orgId, userId, email }: { orgId: string; userId: string; email: string },
): Promise<OrgIdentityBinding> {
  const membership = await reads.activeMemberships(orgId, userId);
  if (membership.error) {
    return {
      ok: false,
      reason: 'membership_lookup_failed',
      error: membership.error.message,
    };
  }
  if ((membership.data ?? []).length > 0) return { ok: true, via: 'active_membership' };

  const domain = emailDomain(email);
  if (!domain) return { ok: false, reason: 'email_has_no_domain' };

  const domains = await reads.verifiedDomains(orgId);
  if (domains.error) {
    return { ok: false, reason: 'domain_lookup_failed', error: domains.error.message };
  }

  // Compared here rather than with a SQL `ilike`: the domain comes from a
  // token claim, and an attacker-chosen `%` in an `ilike` pattern matches
  // domains the organization does not own.
  const match = (domains.data ?? []).some(
    (d) => (d.domain ?? '').trim().toLowerCase() === domain,
  );
  return match
    ? { ok: true, via: 'verified_domain' }
    : { ok: false, reason: 'identity_not_in_org' };
}
