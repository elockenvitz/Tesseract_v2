# Security and database integrity — release manifest

**Status: PREPARED, NOT EXECUTED.** Nothing here has been pushed, deployed or
applied to any remote database. Every remote operation needs your approval for
that operation.

Reconciled against measured state on 2026-12-19, not against historical commit
counts. Production (`wfcebeagznzgeuyysbnt`) and staging (`pdajkwtrrjcqnjsyvyqt`)
were read over read-only connections; `transaction_read_only = on` was verified
on production before any read.

---

## THE HEADLINE: production is eight security migrations behind staging

This is the most consequential thing in this document and it was not in the
brief.

| Migration | Staging | Production |
|---|---|---|
| `20261214000000_coverage_admin_org_scope` | applied | **MISSING** |
| `20261214010000_holdings_write_portfolio_authority` | applied | **MISSING** |
| `20261214020000_accepted_trade_execute_authority` | applied | **MISSING** |
| `20261214030000_coverage_admin_org_scoped_authority` | applied | **MISSING** |
| `20261215000000_correct_asset_sector_classifications` | applied | **MISSING** |
| `20261215120000_brightwater_decision_link_and_approval_snapshots` | applied | **MISSING** |
| `20261215190000_register_research_subject` | applied | **MISSING** |
| `20261215200000_register_research_subject_fix_ambiguity` | applied | **MISSING** |
| `20261215210000_close_assets_client_write_surface` | applied | applied |

Note the shape: the NEWEST of the nine is applied to production and the eight
BEFORE it are not. Migrations have been applied to production out of order,
one at a time.

Verified by object presence, not by the ledger, because a missing ledger row
proves nothing on its own:

- `register_research_subject()` — **absent** from production, present on staging
- ~~`coverage_assignments.organization_id` — **absent** from production~~
  **RETRACTED 2026-12-19.** An invalid probe: `coverage_assignments` exists in
  NEITHER environment. The table is `coverage`. Absence from production proved
  nothing, because it is absent from staging too. Replaced by the
  definition-level diff in `2026-12-19-release-execution-plan.md`, which finds
  the real drift — and finds that counting policies would have missed it.
- `is_coverage_admin_for_user()` — **absent** from production, present on staging
- `enforce_accepted_trade_execute_authority` trigger — **absent** from production
- an execute-authority policy on `accepted_trades` — **absent** from production

So three authorization fixes that staging has had since 14 December are not
running in production. Any claim that "the security lane is done" is a claim
about staging.

---

## 1. Repository state, measured

| | |
|---|---|
| Branch | `release/assets-write-surface-manifest` |
| Working tree | clean |
| Ahead of `origin/release/assets-write-surface-manifest` | **111** (112 after this manifest commits) |
| Ahead of `origin/staging` | **118** |
| Ahead of `origin/main` | **400** |
| Behind any remote | 0 |
| Pushes this engagement | 0 |
| Netlify builds / deploys | 0 |

The branch DOES exist on the remote (`7dd18493`), 111 commits behind local.
The previously reported "108 ahead" was against that branch, not against main;
both numbers were right about different things.

`origin/main` is 400 commits behind local. **Do not treat that as one release.**

---

## 2. This assignment's commits

| SHA | What |
|---|---|
| `061ff714` | Investment-list tenant isolation + populated-list deletion integrity (2 migrations, 28-assertion SQL test, fixture) |
| `1f53cb1a` | Org-scope scanner distinguishes selection from filtering; ACT AI refusal mapping |

Changed files:

```
supabase/migrations/20261219150000_asset_lists_tenant_isolation.sql        NEW
supabase/migrations/20261219151000_list_item_activity_cascade_integrity.sql NEW
supabase/tests/asset-lists-tenant-isolation.sql                            NEW
supabase/tests/asset-lists-tenant-isolation-fixture.sql                    NEW
supabase/functions/_shared/platform-ai.ts                                  MODIFIED
supabase/functions/_shared/__tests__/reservation-refusal.test.ts           NEW
supabase/functions/ai-chat/index.ts                                        MODIFIED
src/lib/org-scope/org-scope-scan.mjs                                       MODIFIED
src/lib/org-scope/__tests__/list-scoping-behaviour.test.ts                 NEW
```

No frontend application change was required by this remediation. The RLS
migrations only ever REMOVE access, and the paths the app uses — owner reads,
same-organization collaborator reads and writes — are covered by assertions
1, 2, 8, 11 and 20, which pass.

---

## 3. Proposed migrations

### `20261219150000_asset_lists_tenant_isolation.sql`

Organization gate on `asset_lists`, `asset_list_items`,
`asset_list_collaborations`. Three new SECURITY DEFINER helpers
(`is_active_member_of_org`, `users_share_active_org`,
`user_is_active_member_of_org`), one new helper
(`list_org_gate`), one BEFORE UPDATE trigger blocking organization
reassignment.

**Invariants implemented**

| Requirement | How |
|---|---|
| Belong to an established organization | INSERT WITH CHECK requires active membership of the stamped org |
| Accessible only to authorized members | existing owner/collaborator predicate AND the org gate |
| Respect existing ownership and collaboration | the predicate is unchanged; only ANDed |
| Reject cross-org reads | gate fails for a non-member holding a collaboration row |
| Reject cross-org writes | same gate on items INSERT/UPDATE/DELETE |
| Reject unauthorized membership add/update/remove | items policies carry the gate; `added_by` pinned to the caller |
| Reject unauthorized collaboration creation | target must be a member of the list's org |
| Reject unauthorized collaboration updates | UPDATE is owner-only, with the same target constraint |
| Prevent collaborator self-escalation | USING on collaboration UPDATE is owner-only |
| Prevent assigning unauthorized ownership | UPDATE WITH CHECK pins `created_by = auth.uid()` |
| Prevent organization reassignment | BEFORE UPDATE trigger; only null → a member org is allowed |
| Remove access when membership is revoked | gate uses active, **unexpired** membership |
| Preserve same-org collaboration | assertion 20, which failed on the first draft and caught a real outage |

**Not done, deliberately:** membership is never made *sufficient*. A migration
granting read to all members would publish every analyst's private list to the
firm, and would look like a security improvement doing it.

### `20261219151000_list_item_activity_cascade_integrity.sql`

`log_list_item_activity` skips the DELETE audit row when the parent list no
longer exists — i.e. when the deletion is the cascade of the list's own
removal. Also adds the `SET search_path` the SECURITY DEFINER function lacked.

**Retention is unchanged.** `asset_list_activity.list_id` is already
`ON DELETE CASCADE`, so a deleted list's history was already destroyed with
it. Retaining it would need `ON DELETE SET NULL` plus denormalized tenancy on
orphan rows — a different audit model. **NOT adopted; needs your decision.**

### Dependency order

```
20261219150000   tenant isolation      <- must precede
20261219151000   deletion integrity    <- relies on the DELETE policy above
                                           to decide who may delete at all
```

They are independent of the eight unapplied migrations above in SQL terms, but
see the sequencing recommendation in §6.

---

## 4. What was tested, and what was not

### Locally tested — throwaway PostgreSQL 17.11

28 assertions over the full identity matrix (owner, read collaborator, write
collaborator, same-org non-collaborator, other-org user, multi-org user,
revoked membership, no identity). No assertion runs as superuser or
`service_role`; a run that bypasses RLS proves nothing about user-level
authorization.

| | |
|---|---|
| Live policies only | **17 PASS, 11 FAIL** |
| With both migrations | **28 PASS, 0 FAIL** |

Assertion 23 fails against the live policies with the exact production error:
`insert or update on table "asset_list_activity" violates foreign key
constraint "asset_list_activity_list_id_fkey"`.

Non-vacuity, by injection:
- target-membership check → `true`: assertion 19 FAILS by name
- cascade guard removed: assertion 23 FAILS by name, same FK error
- scanner reverted to the loose test: 3 tests FAIL by name
- destinations stop failing closed: 3 tests FAIL by name
- `request_limit_reached` case renamed: 2 tests FAIL by name

### NOT tested — cannot be claimed

- **PostgREST behaviour.** The fixture exercises PostgreSQL, not the REST layer
  a browser actually talks to.
- **The Supabase grants matrix.** Fixture grants are a reconstruction.
- **Real `auth.users` rows and real JWTs.**
- **Interaction with the rest of the schema.** 316 relations exist; the fixture
  has eight.
- **Production data under the new policies.** 70 of 72 production lists are
  null-organization; the shapes were measured and modelled, but no production
  row was evaluated against the proposed policies.

These require authenticated staging acceptance, which this lane is not
authorized to perform. **See §7 for the approval request.**

---

## 5. Release dependency inventory

### Critical pre-pilot blockers

| Item | State |
|---|---|
| Eight security migrations missing from production | **Awaiting production application** |
| Investment-list tenant isolation | Locally tested; awaiting staging |
| Populated-list deletion | Locally tested; awaiting staging |
| Authenticated bidirectional tenant-isolation acceptance | **Not performed** — needs staging application first |
| Production-specific authenticated security verification | **Not performed** |

### Required release dependencies

| Item | State |
|---|---|
| ACT AI refusal mapping | Locally tested; **inert until `ai-chat` is redeployed** |
| `register_research_subject` RPC | On staging, missing from production |
| Assets client-write surface closure | Applied both |
| Coverage admin org-scoped authority | On staging, missing from production |

### Required for the filmed demonstration

| Item | State |
|---|---|
| Demo sector labels | Fixed on staging (`20261215000000`), **wrong in production** |
| Brightwater decision links and approval snapshots | On staging, missing from production |
| Two disposable test lists in staging Brightwater | `ZZ Screen To List Check` (14 items), `ZZ Screen Engine Check` (0). Visible in the demo seat's Lists pane |

### Unverified acceptance requirements

- Cross-surface quote and valuation basis consistency
- Safe decision approval and execution acceptance
- Outstanding responsive acceptance
- Demo-data completeness

### Nonblocking technical debt

| Item | Release implication |
|---|---|
| `MAX_IDS = 300` in `useListRowSignals.ts` | Row signals stop at 300 securities. Production holds 912 assets but only 216 are priced, so this bites only a list with >300 members; none exists. **Not a release blocker.** |
| Incomplete production market-data ingestion | ~696 of 912 production assets have never had a close ingested. Price-dependent screening reports them as insufficient data, truthfully. **Not a blocker; a disclosure.** |
| `is_member_of_org` ignores `expires_at` | Used by policies across the schema. The list policies use a stricter helper instead. **Post-launch.** |
| Org-scope scanner is static only | Documented; behavioural tests added. **Post-launch.** |

---

## 6. Smallest coherent release sequence

Each step is a separate approval. Do not batch.

**Step 1 — staging database.** Apply `20261219150000` then `20261219151000` to
staging. Validation: re-run `supabase/tests/asset-lists-tenant-isolation.sql`
inside `BEGIN … ROLLBACK` as a non-bypassing role; expect 28/28. Then exercise
the Lists surface from two real seats in different organizations.
Rollback: both migrations are policy/function replacements; reverting means
re-creating the prior policies, which are recorded verbatim in
`supabase/tests/asset-lists-tenant-isolation-fixture.sql`.

**Step 2 — staging authenticated acceptance.** The bidirectional test that
cannot be done locally. Blocks everything below.

**Step 3 — production catch-up, oldest first.** The eight missing migrations,
in version order, each individually approved. This is the larger risk and it
predates this assignment. Do NOT apply the two new ones before these:
production would then be newer than staging in one area and eight behind in
another.

**Step 4 — production list isolation.** `20261219150000`, `20261219151000`.

**Step 5 — `ai-chat` Edge Function deploy.** Carries the refusal mapping. Inert
until then. Independent of steps 1–4; can go earlier if you prefer.

**Step 6 — frontend.** Nothing in this assignment requires it. The frontend
work from the previous assignment is a separate decision and is NOT bundled
here.

### Known incompatible or incomplete dependencies

- Applying the list-isolation migrations to production **before** the eight
  catch-up migrations is not blocked by SQL, but leaves the schema in a state
  no environment has ever been in. Avoid.
- The ACT AI mapping is frontend-visible but Edge-side; deploying the frontend
  without the function leaves the old message in place, which is the current
  state and is safe.

---

## 7. Approvals required from you

1. **Apply `20261219150000` and `20261219151000` to STAGING.** Needed because
   authenticated acceptance (§4, "NOT tested") cannot be done any other way.
   Impact: removes cross-organization access on three tables in staging; no
   data is modified; no row is deleted. Rollback: recreate the prior policies
   from the fixture file.
2. **Apply the eight missing migrations to PRODUCTION**, oldest first, each
   approved individually. This is pre-existing drift, not new work.
3. **Deploy the `ai-chat` Edge Function** so the refusal mapping takes effect.
4. **Decide the audit-retention question**: keep the current model (a deleted
   list's activity is destroyed with it — unchanged by this work), or adopt
   `ON DELETE SET NULL` with denormalized tenancy on orphan rows.
5. **Decide whether to remove the two disposable staging lists** before
   filming. `ZZ Screen To List Check` is populated, so removing it depends on
   step 1 or 4 above.

---

## 8. Confirmation

- No remote pushes. No merges. No Netlify builds, previews, branch deploys or
  production deploys. No Netlify credit consumed.
- No Edge Function deployed. No remote database migration applied. No RLS
  changed on any remote database. No production data modified.
- No external spending. No infrastructure, environment, CI or release-gate
  configuration changed.
- No elevated credential used to bypass authorization; every authorization
  assertion runs as an ordinary authenticated identity.
- Production was read over a verified read-only connection only.
- Type ratchet ceiling unchanged (8026). Known-unscoped baseline byte-identical.
- Working tree clean.
