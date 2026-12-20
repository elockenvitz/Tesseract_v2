# Anonymous-access containment — recommendation, not applied

**Scope: read-only assessment only.** Nothing in this document has been applied
to any database. No production record was modified. No policy was changed. No
guard exemption was added. Every figure below was read with
`transaction_read_only = on`.

Two findings, both surfaced on 2026-12-20 when the expired policy inventory was
refreshed. Neither touches `accepted_trades`, the execution boundary, or any
object in production manifests A, B or C, so neither blocks the financial
release — and the financial release does not make either worse.

---

## Finding 1 — `anon` can write to `team_access_requests`

```
relacl: postgres=arwdDxtm/postgres  anon=awd/postgres
        authenticated=arwd/postgres  service_role=arwdDxtm/postgres
```

`anon` holds **INSERT, UPDATE and DELETE**. It does not hold SELECT. RLS is
enabled, the table holds 20 rows, and all seven policies target role `PUBLIC`,
so they apply to `anon` as well. Three are caller-free:

| Policy | Verb | Why it matters |
|---|---|---|
| `Coverage admins action requests for resources they administer` | UPDATE | **USING and WITH CHECK both caller-free**, reading only this table — row content alone admits the row |
| `Coverage admins view requests for resources they administer` | SELECT | caller-free USING (not anon-reachable: anon has no SELECT) |

Combined with `anon` holding UPDATE, static analysis says an unauthenticated
caller can modify access-request rows — for example moving a pending request
toward approved. The caller cannot read the table, so it cannot confirm the
result or enumerate ids, which bounds the practical risk but does not remove it.

### Cause

`20261214000000_coverage_admin_org_scope.sql` contains exactly one line about
`anon`:

```sql
REVOKE SELECT ON TABLE public.team_access_requests FROM anon;
```

It revoked the verb its author was thinking about and left the other three.
The general lesson: **a remediation naming one verb has not closed a table.**
`has_table_privilege(..., 'SELECT')` returning false says nothing about UPDATE.

### Not tested by writing

I did not attempt the UPDATE. Testing write protection by writing is how a
probe becomes an incident, and that rule does not relax because a finding looks
real. The finding rests on the grant plus the policy predicates, which is
enough to act on and short of confirmed-by-execution. Say so when reporting it.

### Legitimate dependency check — passed

`team_access_requests` has exactly **two** callers in the entire frontend, both
in `src/components/onboarding/SetupWizard.tsx` (lines 343 and 455). Both are
guarded on an authenticated user:

```ts
queryFn: async () => { if (!user?.id) return [] ... }     // line ~340
mutationFn: async () => { if (!user?.id) throw new Error('No user') ... }  // line ~452
```

`SetupWizard` takes `user` from `useAuth()` and is rendered from
`Header.tsx`, inside the authenticated shell. There are **no** Edge Function
callers and **no** landing-page or auth-page callers.

**There is no anonymous onboarding dependency.** Expected application impact of
the revoke below: **none.**

### Exact SQL

```sql
BEGIN;

REVOKE INSERT, UPDATE, DELETE ON TABLE public.team_access_requests FROM anon;

-- Belt and braces: a PUBLIC grant is not implied by, and does not imply, the
-- anon grant. Revoking one and leaving the other is this finding's own cause.
REVOKE ALL ON TABLE public.team_access_requests FROM PUBLIC;

-- Prove the end state inside the same transaction, and fail closed if wrong.
DO $$
BEGIN
  IF has_table_privilege('anon','public.team_access_requests','INSERT')
  OR has_table_privilege('anon','public.team_access_requests','UPDATE')
  OR has_table_privilege('anon','public.team_access_requests','DELETE')
  OR has_table_privilege('anon','public.team_access_requests','SELECT') THEN
    RAISE EXCEPTION 'anon still holds a privilege on team_access_requests';
  END IF;
  IF NOT (has_table_privilege('authenticated','public.team_access_requests','SELECT')
      AND has_table_privilege('authenticated','public.team_access_requests','INSERT')
      AND has_table_privilege('authenticated','public.team_access_requests','UPDATE')) THEN
    RAISE EXCEPTION 'authenticated lost a privilege it needs for onboarding';
  END IF;
  IF NOT has_table_privilege('service_role','public.team_access_requests','INSERT') THEN
    RAISE EXCEPTION 'service_role lost INSERT';
  END IF;
END $$;

COMMIT;
```

### Recovery

```sql
GRANT INSERT, UPDATE, DELETE ON TABLE public.team_access_requests TO anon;
```

Privilege-only, no DML, instantly reversible, and it cannot alter a record.

---

## Finding 2 — two membership oracles executable by `anon`

Four `SECURITY DEFINER` functions from
`20261219150000_asset_lists_tenant_isolation.sql`, all created with
PostgreSQL's default `PUBLIC` EXECUTE and never revoked. ACL on each:
`=X/postgres postgres=X/postgres anon=X/postgres authenticated=X/postgres
service_role=X/postgres` — the leading `=X` is the PUBLIC grant.

| Function | Reachable by `anon`? | Why |
|---|---|---|
| `is_active_member_of_org(uuid)` | No | resolves through `auth.uid()`, NULL for anon, so always false |
| `list_org_gate(uuid, uuid)` | No | same on every branch |
| `user_is_active_member_of_org(uuid, uuid)` | **Yes** | takes a caller-supplied user id, never consults `auth.uid()` |
| `users_share_active_org(uuid, uuid)` | **Yes** | takes two caller-supplied user ids |

The last two answer, without any sign-in, "is this person an active member of
that organization" and "do these two people share an organization", given the
UUIDs. One boolean per call, no write path, and UUIDs are not enumerable — so
this is information disclosure at low severity. The real objection is
structural: these are *policy helpers* that were never meant to be reachable
through PostgREST at all.

### The dependency that makes the obvious fix unsafe

`anon` holds **full `arwd`** on the three asset-list tables whose policies call
these functions:

```
asset_lists               anon=arwd/postgres
asset_list_items          anon=arwd/postgres
asset_list_collaborations anon=arwd/postgres
```

| Function | Policies calling it | Anon-reachable tables among them |
|---|---|---|
| `is_active_member_of_org` | 4 | `asset_lists`, `asset_list_collaborations` |
| `list_org_gate` | 11 | `asset_lists`, `asset_list_items`, `asset_list_collaborations` |
| `user_is_active_member_of_org` | 2 | `asset_list_collaborations` |
| `users_share_active_org` | 2 | `asset_list_collaborations` |

**Revoking EXECUTE alone converts a silent denial into a hard error.** Measured
on an isolated PostgreSQL 17 instance reproducing this shape, not assumed:

```
BEFORE  set role anon; select count(*) from lists;   ->  0 rows, no error
AFTER   revoke execute ... from public, anon;
        set role anon; select count(*) from lists;
        ERROR:  permission denied for function member_pred
```

An anon read of `asset_lists` would stop returning an empty set and start
returning a 500. That is a behaviour change, and on its own it is a regression.

### The safe order — also measured

Revoke the **table** privileges first, which removes anon's need to evaluate
those policies at all, and only then the function EXECUTE:

```
anon table SELECT revoked + function EXECUTE revoked:
  set role anon;          select count(*) from lists;  ->  ERROR: permission denied for table lists
  set role anon;          select member_pred();        ->  ERROR: permission denied for function
  set role authenticated; select count(*) from lists;  ->  0 rows, NO ERROR   <-- unaffected
  set role authenticated; select member_pred();        ->  f                  <-- still callable
```

"Permission denied for table" is the correct answer for a role with no access,
and is already what `anon` gets for `team_access_requests` SELECT today.

### Exact SQL

```sql
BEGIN;

-- 1. Remove anon's reach into the asset-list surface FIRST. This is what makes
--    step 2 safe: with no table privilege, anon never evaluates these policies.
REVOKE ALL ON TABLE public.asset_lists               FROM anon;
REVOKE ALL ON TABLE public.asset_list_items          FROM anon;
REVOKE ALL ON TABLE public.asset_list_collaborations FROM anon;

-- 2. Now close the direct RPC surface. Both revokes are required: on this
--    project neither PUBLIC nor anon implies the other.
REVOKE EXECUTE ON FUNCTION public.user_is_active_member_of_org(uuid, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.users_share_active_org(uuid, uuid)       FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_active_member_of_org(uuid)            FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.list_org_gate(uuid, uuid)                FROM PUBLIC, anon;

-- 3. authenticated must keep EXECUTE explicitly, or every asset-list policy
--    breaks for signed-in users. It has it today; this makes it independent of
--    the PUBLIC grant that step 2 removes.
GRANT EXECUTE ON FUNCTION public.user_is_active_member_of_org(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.users_share_active_org(uuid, uuid)       TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_member_of_org(uuid)            TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_org_gate(uuid, uuid)                TO authenticated, service_role;

DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.user_is_active_member_of_org(uuid,uuid)',
    'public.users_share_active_org(uuid,uuid)',
    'public.is_active_member_of_org(uuid)',
    'public.list_org_gate(uuid,uuid)'
  ] LOOP
    IF has_function_privilege('anon', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'anon still executes %', fn;
    END IF;
    IF NOT has_function_privilege('authenticated', fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'authenticated lost EXECUTE on % -- asset lists would break', fn;
    END IF;
  END LOOP;
  IF has_table_privilege('anon','public.asset_lists','SELECT') THEN
    RAISE EXCEPTION 'anon still reads asset_lists';
  END IF;
  IF NOT has_table_privilege('authenticated','public.asset_lists','SELECT') THEN
    RAISE EXCEPTION 'authenticated lost SELECT on asset_lists';
  END IF;
END $$;

COMMIT;
```

### Expected application impact

**None observed in the code.** Zero frontend references to any of the four
functions, zero Edge Function references, and asset lists are an
authenticated-only feature. The residual risk is a path neither grep nor the
policy graph shows — a public page that renders asset lists anonymously. Verify
by loading the signed-out marketing and legal routes with the browser console
open and confirming no `asset_list*` request returns 401/403 where it
previously returned `[]`.

### Recovery

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_lists               TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_items          TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_collaborations TO anon;
GRANT EXECUTE ON FUNCTION public.user_is_active_member_of_org(uuid, uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.users_share_active_org(uuid, uuid)       TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_member_of_org(uuid)            TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_org_gate(uuid, uuid)                TO PUBLIC;
```

---

## Regression checks to run before and after

| # | Check | Expected before | Expected after |
|---|---|---|---|
| 1 | `has_table_privilege('anon','public.team_access_requests','UPDATE')` | `t` | `f` |
| 2 | `has_table_privilege('authenticated','public.team_access_requests','INSERT')` | `t` | `t` |
| 3 | `has_function_privilege('anon','public.users_share_active_org(uuid,uuid)','EXECUTE')` | `t` | `f` |
| 4 | `has_function_privilege('authenticated','public.users_share_active_org(uuid,uuid)','EXECUTE')` | `t` | `t` |
| 5 | `has_table_privilege('anon','public.asset_lists','SELECT')` | `t` | `f` |
| 6 | `has_table_privilege('authenticated','public.asset_lists','SELECT')` | `t` | `t` |
| 7 | Signed-in user opens Lists: rows render | works | works |
| 8 | Signed-in user completes onboarding access request | works | works |
| 9 | Signed-out load of every public route: no new 401/403 | clean | clean |
| 10 | `npm run guard:policies` — the three `team_access_requests` findings | present | **gone** |
| 11 | `npm run sec:posture` — the four `[C1]` findings | present | **gone** |

Checks 10 and 11 are the point: these revokes should make the two guards go
green **by fixing the finding**, not by acknowledging it. If either still
reports after the change, the change did not do what this document claims.

---

## What this does not cover

`anon` holds `arwd` on many more tables than these four — it is the Supabase
default, and RLS is the only thing standing between. A full table-privilege
sweep is explicitly out of scope here and belongs in January. This document
addresses only the two findings raised.

---

# Verification battery — 2026-12-20, read-only against production

Captured before application, so the recovery statements below are the exact
inverse of what existed rather than a reconstruction from memory.

## Captured table ACLs (verbatim from `pg_class.relacl`)

```
asset_list_collaborations => postgres=arwdDxtm/postgres | anon=arwd/postgres | authenticated=arwd/postgres | service_role=arwdDxtm/postgres
asset_list_items          => postgres=arwdDxtm/postgres | anon=arwd/postgres | authenticated=arwd/postgres | service_role=arwdDxtm/postgres
asset_lists               => postgres=arwdDxtm/postgres | anon=arwd/postgres | authenticated=arwd/postgres | service_role=arwdDxtm/postgres
team_access_requests      => postgres=arwdDxtm/postgres | anon=awd/postgres  | authenticated=arwd/postgres | service_role=arwdDxtm/postgres
```

Note `team_access_requests` is `awd`, **not** `arwd` — anon has no SELECT, which
the 2026-12-14 remediation removed. The recovery below must not restore it.

## Captured function ACLs and signatures (verbatim from `pg_proc`)

```
is_active_member_of_org(p_org_id uuid)              [DEFINER] => =X/postgres | postgres=X | anon=X | authenticated=X | service_role=X
list_org_gate(p_org_id uuid, p_owner uuid)          [DEFINER] => =X/postgres | postgres=X | anon=X | authenticated=X | service_role=X
user_is_active_member_of_org(p_user uuid, p_org_id uuid) [DEFINER] => =X/postgres | postgres=X | anon=X | authenticated=X | service_role=X
users_share_active_org(p_a uuid, p_b uuid)          [DEFINER] => =X/postgres | postgres=X | anon=X | authenticated=X | service_role=X
```

All four signatures resolve on production exactly as the containment SQL names
them, confirmed with `to_regprocedure`:

| Named in the SQL | Resolved on production |
|---|---|
| `user_is_active_member_of_org(uuid,uuid)` | `user_is_active_member_of_org(uuid,uuid)` |
| `users_share_active_org(uuid,uuid)` | `users_share_active_org(uuid,uuid)` |
| `is_active_member_of_org(uuid)` | `is_active_member_of_org(uuid)` |
| `list_org_gate(uuid,uuid)` | `list_org_gate(uuid,uuid)` |

**Both the leading `=X/postgres` (PUBLIC) and the explicit `anon=X` are present
on every one.** This is why the containment revokes from `PUBLIC, anon` — and
why the recovery must restore both. An earlier draft of the recovery restored
only PUBLIC, which would not have been the exact inverse.

## Other grant paths — all closed

| Path | Finding |
|---|---|
| Column-level grants to `anon` on the four tables | **NONE** — a table-level REVOKE is sufficient |
| Roles `anon` inherits from | **(none)** |
| `anon.rolbypassrls` | **false** |

## Dependencies beyond the frontend

**12 policies** across the three asset-list tables call these helpers
(4 on `asset_list_collaborations`, 4 on `asset_list_items`, 4 on `asset_lists`),
covering all four verbs on each.

**One dependent function**, which the frontend grep did not surface:
`asset_lists_block_org_reassignment`, a `SECURITY DEFINER` trigger function
attached to `asset_lists`. It is **not affected**: PostgreSQL does not check the
triggering user's EXECUTE privilege on a trigger function, and as DEFINER its
own call to the membership helper runs as the definer regardless of the caller.

**Dependent views: NONE.**

## Exact inverse recovery, derived from the captured ACLs

Restores precisely what was captured above and nothing more.

```sql
BEGIN;

-- team_access_requests: anon held `awd`. SELECT is deliberately NOT restored --
-- it was already revoked on 2026-12-14 and is not this containment's to give back.
GRANT INSERT, UPDATE, DELETE ON TABLE public.team_access_requests TO anon;

-- The three asset-list tables: anon held `arwd`.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_lists               TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_items          TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.asset_list_collaborations TO anon;

-- The four helpers held BOTH a PUBLIC grant and an explicit anon grant.
-- Restoring only PUBLIC would leave the ACL subtly different from the capture.
GRANT EXECUTE ON FUNCTION public.user_is_active_member_of_org(uuid, uuid) TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.users_share_active_org(uuid, uuid)       TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_member_of_org(uuid)            TO PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_org_gate(uuid, uuid)                TO PUBLIC, anon;

COMMIT;
```

The earlier `GRANT ... FROM anon` line was a typo and would not have parsed.

---

# RESIDUAL EXPOSURE THIS CONTAINMENT DOES NOT CLOSE

Asked directly: can an **authenticated** caller use the membership functions to
query unauthorized cross-organization relationships? **Yes, and containment does
not change that.**

`users_share_active_org(p_a uuid, p_b uuid)` is `STABLE SECURITY DEFINER`, reads
`organization_memberships`, and **never references `auth.uid()`**. Same for
`user_is_active_member_of_org(p_user, p_org_id)`. Containment removes the
anonymous path and explicitly keeps `authenticated`'s EXECUTE, because the 12
policies need it. So after application, any signed-in user can still ask:

* "do users X and Y share an active organization?"
* "is user X an active member of organization Y?"

for arbitrary UUIDs, including users and organizations they have no relationship
to. One boolean per call, no write path, and UUIDs are not enumerable through
these functions — so this is low-severity information disclosure, not access to
data. But it is real, and describing containment as closing the membership
oracle would be wrong: it closes the *anonymous* oracle.

Closing the authenticated path needs materially different SQL — the helpers
would have to take the caller into account, or be moved out of PostgREST's
reachable schema — and that is a change to twelve working policies. It is NOT
proposed here and is not authorized.

The source comment inside `users_share_active_org` is worth reading before
anyone touches it: a `p_a = p_b` short-circuit was removed because it made the
function contradict `is_active_member_of_org` for an expired membership, and it
was load-bearing by accident.

---

# SEV3 `user_profile_extended_select_admin` — NOT an authorization weakness

Assessed on production, read-only.

```
RLS: enabled        rows: 13
ACL: postgres=arwdDxtm | authenticated=arwd | service_role=arwdDxtm
     ^ NO anon grant at all -- anon cannot reach this table by any verb
```

The flagged policy:

```sql
user_profile_extended_select_admin [SELECT] roles=public
USING (EXISTS (
  SELECT 1 FROM organization_memberships subject
  WHERE subject.user_id = user_profile_extended.user_id
    AND subject.status = 'active'
    AND (subject.expires_at IS NULL OR subject.expires_at > now())
    AND is_coverage_admin_for_org(subject.organization_id)))
```

The policy text contains no `auth.uid()`, which is why the guard flags it, and
its role is `public`. Both are true and neither is the whole picture.

`is_coverage_admin_for_org(p_org)` on production **does** consult the caller:

```sql
WHERE ncm.user_id = auth.uid()
  AND ncm.is_coverage_admin = true
  AND ncm.coverage_admin_blocked IS NOT TRUE
```

and additionally requires the caller to hold an active, unexpired membership in
that same organization, with blocked beating granted. Its ACL is
`postgres | authenticated | service_role` — **no anon, no PUBLIC**.

So the effective access is: *a caller may read a profile row only if they are an
active, non-blocked coverage admin on an org-chart node in an organization where
the row's subject is also an active member.* That is appropriate restriction,
and the `roles=public` grant is inert because `anon` has no table privilege.

**Disposition: documented, not corrected.** The finding is a static-analysis
heuristic — "no `auth.uid()` in the policy body" — firing on a policy whose
caller check is one function call away. It is not an external-pilot blocker. No
correction is proposed and no exemption is added; the guard should keep
reporting it, because the heuristic is right to be suspicious of caller-free
policy text even when this instance is sound.

One related fact, recorded because it looks alarming and is not: `users.coverage_admin`
still exists as a global flag and 2 users carry it. **This policy path does not
read it** — `is_coverage_admin_for_org` consults `org_chart_node_members`
instead. The org-scoped authority is the version live on production.
