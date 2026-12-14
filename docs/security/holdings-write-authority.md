# Holdings write authority

Companion to `supabase/migrations/20261214010000_holdings_write_portfolio_authority.sql`.

## What changed

Writing portfolio holdings now requires authority over **that portfolio**, not
just membership of the organization that owns it.

Before, the INSERT and UPDATE policies on `portfolio_holdings_positions` and
`portfolio_holdings_snapshots` scoped writes to the caller's organization and
carried no test of the portfolio. Holdings are the basis of every weight,
exposure and active-risk number the product shows, so write authority over
them is worth stating precisely rather than inferring from organization
membership.

Impact analysis is deliberately not in this repository. It is in the local
security triage note.

Reads are unchanged — organization-wide, as the dashboards and asset weight
views require. Deletes are unchanged — active organization admins only.

## Who can write, after the change

| Caller | Can write |
|---|---|
| Portfolio member (including the PM) | **Yes** |
| Active organization admin, on any portfolio in their org | **Yes** — the operational-upload workflow |
| Platform admin | **Yes** |
| Admin inside an active, unexpired morph session into a member | **Yes** |
| Same-org member who is *not* on the portfolio | No |
| Member of another organization | No |
| Removed org member who still has a `portfolio_memberships` row | No |
| Expired morph session | No |
| `anon` | No |

## The one portfolio this makes read-only

At the time of writing, 32 portfolios hold positions and **31** have at least
one `portfolio_memberships` row, so their writers are unaffected.

One does not. It has 36 positions, no portfolio members, and its organization
has **zero active organization admins** — so after this change no client-path
caller can write it.

That is the correct outcome, not a casualty. A portfolio with no members in an
organization with no admins has no legitimate writer; what changes is that the
database now says so, instead of accepting writes from anyone who happens to
share the organization. Granting someone membership, or making someone an
organization admin, restores write access immediately — and either is an
authorization decision that should be made deliberately.

It is not named here. Find it, and any others as the data grows, with:

```sql
-- Portfolios holding positions that no client-path caller can now write.
select distinct h.portfolio_id,
       (select count(*) from portfolio_holdings_positions x
          where x.portfolio_id = h.portfolio_id) as positions
from portfolio_holdings_positions h
where not exists (
        select 1 from portfolio_memberships m where m.portfolio_id = h.portfolio_id)
  and not exists (
        select 1 from organization_memberships om
        where om.organization_id = h.organization_id
          and om.status = 'active' and om.is_org_admin);
```

Worth re-running after any bulk portfolio or membership change.

## Evidence

```
npm run test:migration-holdings-write-authority
npm run test:migration-holdings-write-authority -- --inject
```

Disposable PostgreSQL 17 cluster. The runner reproduces the pre-fix behaviour
first — a member of one portfolio rewriting another portfolio's shares and
inserting a position into it, same organization — and fails if that behaviour
is absent, so a pass cannot mean the fixture was never faithful.

22 suite checks, then **7 injections, all caught**: the old unscoped INSERT
policy left beside the new one, the old unscoped UPDATE policy likewise, the
UPDATE policy losing its `WITH CHECK`, the organization half of the `AND`
dropped, the org-admin escape hatch removed, the DELETE policy widened, and
the SELECT policy narrowed (which this migration must *not* do).

### The stub that would have made a denial-only suite green

`scripts/sql/isolated/00-harness.sql` stubs
`is_active_org_admin_of_current_org()` as `SELECT false`. Against that stub,
every "an org admin CAN write" check fails — and, far worse, every "a
non-admin CANNOT write" check passes **for the wrong reason**. A suite
containing only denials would have been uniformly green on a predicate
hardcoded to `false`.

The fixture now replaces it with production's definition, verbatim. It was
caught by the paired positive assertions, which is the concrete case for
pairing every denial with a permission rather than a principle about it.

## Follow-ups, not covered here

- **`supabase/functions/holdings-api`** is `service_role` and bypasses RLS
  entirely. It authenticates a hashed API key and rejects a portfolio whose
  organization differs from the key's, so it is organization-scoped but **not
  portfolio-scoped** — the same gap this migration closes for the client path,
  reachable only by a holder of that organization's own integration key.
  Defensible for an integration credential, and listed so it is not mistaken
  for something this change covered. Its registry entry already notes that a
  regression test is recommended.
- **Read scope** for holdings is organization-wide and untouched. Narrowing it
  is a product decision with a wide blast radius, not a security fix.
