# Invitation-only onboarding — security acceptance matrix

Added 2026-12-18, when public signup was enabled on **staging only**
(`pdajkwtrrjcqnjsyvyqt`) so that the real customer onboarding path could be
exercised rather than bypassed with a Supabase administrator invitation.
Production authentication was not touched.

**The premise this matrix exists to defend:** with signup open, anyone may
create an *account*. An account must grant nothing. Every route to an
organization's data runs through `accept_org_invite`, and that is the surface
these checks hold.

## The five acceptance items

| # | Item | Status | Proven by |
|---|---|---|---|
| 1 | A registered, confirmed user with no membership cannot reach protected organizational data | **Gap — no direct test** | nearest: `multi-org-isolation.sql`, which tests a member of *another* org, not a member of none |
| 2 | Invalid, expired and revoked invitations cannot grant membership | Partly covered | `ops-invite-authority.sql` (acceptance controls); expiry path untested against a row that HAS an expiry |
| 3 | An invitation cannot be accepted by a different email address | **Covered** | `ops-invite-authority.sql` — email-matching |
| 4 | A newly registered user cannot grant themselves administrator privileges | Partly covered | `ops-invite-authority.sql` denies the privileged op to an ordinary user; self-elevation via `organization_memberships` write is covered by the client-write sweep |
| 5 | Bidirectional Brightwater ↔ Kestrel isolation | **Gap — Kestrel had 0 members** | becomes testable once the Kestrel seat exists |

Items 1, 2 (expiry) and 5 are **not yet proven** and are the outstanding work.
Listing them as green because the code looks right is the failure mode this
register exists to prevent.

## What the code actually enforces today

Read line by line from the live staging definition of `accept_org_invite`
(SECURITY DEFINER) on 2026-12-18:

- **Identity comes from `auth.users`**, lower-cased. `public.users.email` is
  client-writable and is deliberately never consulted.
- **The address check runs BEFORE the status checks**, so a stranger holding a
  leaked token learns nothing about the invitation's state.
- `revoked_at`, `status IN ('pending','sent')`, and expiry are each checked.
- **Email confirmation is required** unless the identity is in the frozen
  `early_access_grandfathered_identities` set.
- The invitation row is locked `FOR UPDATE`, so two concurrent accepts of one
  token cannot both pass.
- **Membership is created for the authenticated caller only** — the invite
  never names a user id, so a token cannot be redeemed on someone else's
  behalf.
- The admin flag is OR'd and only onto a membership still `invited`,
  `inactive` or `pending`, so replaying an old admin-flagged invite cannot
  upgrade an existing ordinary member.

Email confirmation is genuinely in force on staging: all four existing
identities confirmed later than they were created, so nothing is being
auto-stamped by `mailer_autoconfirm`.

## Open finding: legacy invitations that never expire

`create_org_invite` does not set `expires_at` at all. Expiry comes from a
column default, and that default works — the invitation issued 2026-12-18 for
`elockenvitz+kestrel@gmail.com` expires 2026-12-25.

One row predates the default and has `expires_at` NULL:
`cio@kestrel.invalid`, created 2026-12-12, still `pending`.

The function's guard is
`IF v_invite.expires_at IS NOT NULL AND v_invite.expires_at < now()`, so **a
NULL expiry never expires**. This is the NULL-passes-the-check shape: the
guard is correct and the data slips past it.

Not exploitable as it stands — `.invalid` is an unroutable reserved TLD by RFC
2606, so no one can receive mail at that address or confirm an identity for
it, and the address check would refuse any other identity. It should still be
revoked rather than left pending.

**Action:** revoke it through the Ops client detail page when a platform
administrator session is available. Recorded here rather than investigated
further, per instruction.

**Residual question, not an investigation:** whether `create_org_invite`
should set `expires_at` explicitly instead of relying on a column default. A
default is silently dropped by any future insert path that names its columns.
Not changed today.

## Staging configuration change made

| Setting | Project | From | To |
|---|---|---|---|
| Allow new users to sign up (Email provider) | `pdajkwtrrjcqnjsyvyqt` (staging) | off | on |

**Why:** the product's onboarding calls client-side `supabase.auth.signUp()`.
GoTrue's `DISABLE_SIGNUP` rejects that with "Signups not allowed for this
instance", so the invitation flow could not complete. Production already has
signup enabled; this aligns staging with it.

**Security implication:** account creation becomes open on staging. Account
spam is the exposure; organizational data is not, because membership requires
a token matching a confirmed address. RLS is untouched.

**Verification required before this is considered accepted:** items 1, 2 and 5
above, run as the `authenticated` role rather than reasoned about.
