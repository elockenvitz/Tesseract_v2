# Onboarding and provisioning maintenance backlog

Defects found while provisioning the commercial demo organization on
2026-11-29. Every one was measured against the live project
`wfcebeagznzgeuyysbnt`, not inferred from migrations — **migrations do not
describe this database**, which is itself the root cause of most of what
follows.

None of these are demo-specific. The demo was the first thing in months to
exercise organization creation end to end, and it found that the path is
broken in several places for **every** new organization, including a real
pilot client.

Status key: **OPEN** needs a decision or a fix · **FIXED** shipped, listed so
the failure mode is on the record.

---

## 1. `bootstrap_organization(p_seed_defaults => true)` cannot succeed — OPEN

The seed block writes columns production does not have:

| Writes | Production has |
|---|---|
| `research_sections.sort_order`, `is_active` | `display_order`, `is_system` |
| `user_role_definitions.role_key`, `label` | `name`, `access_level`, `applies_to` |

The call fails on `research_sections` and rolls back cleanly, so it is not
destructive — but it means **no organization can be created with defaults.**

Corroborating evidence that it has never worked: `user_role_definitions` is
**empty across all 30 organizations**, so that insert has not once succeeded.

Where the columns *do* line up, the values are also wrong: it seeds
`coverage_roles` as `Lead Analyst` / `Backup Analyst` / `PM Oversight`, while
production uses `primary` / `secondary` / `tertiary`. So the flag was both
broken and, if the columns were fixed, would write the wrong defaults.

**Workaround in use:** provision with `p_seed_defaults => false`.

**Decision needed:** fix the function to match the live schema, or delete the
seed block and let the trigger plus §2 own defaults. Do not fix the columns
without also fixing the values.

---

## 2. Nothing seeds the asset research catalog for a new organization — OPEN

Two distinct catalogs are easy to confuse, and only one is seeded:

| Catalog | Tables | Seeded by |
|---|---|---|
| **Theme** research | `theme_research_sections`, `theme_research_fields` | `organizations_seed_theme_research` trigger → `seed_default_theme_research_catalog()` ✅ |
| **Asset** research | `research_sections`, `research_fields` | **nothing** ❌ |

`seed_default_research_catalog(p_org_id uuid)` exists, is idempotent (5 `ON
CONFLICT` clauses) and seeds both asset tables correctly — but it is called
by nothing: not `bootstrap_organization`, not the trigger, not
`seed-pilot-data`. It is also **not executable by `authenticated`**, only
`service_role`/`postgres`, so the application cannot call it either.

Consequence: a new organization has **zero** `research_sections`, and
`useResearchFields` drives the asset Research editor. The editor has no
sections at all.

**Workaround in use:** run it by hand once per organization:

```sql
select public.seed_default_research_catalog('<org id>');
```

For the demo org this produced 4 sections and 29 fields (thesis 10,
catalysts 6, forecasts 10, supporting_docs 3), 0 orphans.

**Decision needed:** call it from the trigger alongside the theme catalog, or
from `bootstrap_organization`. Either way it belongs on the automatic path.

---

## 3. `public.user_capabilities` does not exist — OPEN (inert)

`seed-pilot-data` writes to it and **discards the error**, so that step has
always silently done nothing.

Verified inert: **nothing reads it.** No client code, no SQL function, no RLS
policy, no view. Role behaviour comes from `organization_memberships.role`,
`portfolio_team.role`, and the `demo_role` seat claim.

Left as-is deliberately — surfacing the error would throw and block
provisioning.

**Decision needed:** is the missing table the mistake, or the write? If
capabilities are a real concept, the table needs creating and readers
writing. If not, delete the write. Right now it is dead code that also
hides a real error.

---

## 4. The runbook names three tables that do not exist — OPEN

`docs/demo-org-provisioning.md`'s expected-counts list cannot be verified as
written:

| Runbook says | Actually |
|---|---|
| `valuation_revisions` | no such table — the seeder writes `scenarios` and `price_target_outcomes` |
| `organization_members` | `organization_memberships` |
| `portfolio_members` | `portfolio_memberships` (and it has **no** `organization_id`, so tenant checks must go through `portfolios`) |

Anyone following the runbook literally would verify nothing and report
success.

**Fix:** correct the runbook against the live catalogue.

---

## 5. Three seeder values production rejects — FIXED

`seed-pilot-data` wrote three values no CHECK constraint accepts, so **it
could never have completed against this database:**

| Column | Wrote | Allowed |
|---|---|---|
| `trade_queue_items.sharing_visibility` | `portfolio` | `private, team, public` |
| `organization_memberships.role` | `pm`/`analyst`/`cio` | `admin, member, ops, compliance, coverage_admin` |
| `accepted_trades.source` | `trade_lab` | `inbox, simulation, adhoc` |

The lesson is the checking method, not the three values: the first pass
covered only the nine research tables and missed two of the three. All 21
tables the seeder writes must be checked against `pg_constraint`, and
`role` in particular is constrained on `organization_memberships` while
free on `portfolio_team`, so a column-name-only scan gives a false verdict
in one direction or the other.

Pinned by `src/lib/security/__tests__/seed-pilot-data-constraint-values.test.ts`,
whose constraint arrays are transcribed from the live catalogue. It catches
a regression to a rejected value; **it cannot catch a newly added
constrained column** — re-run the catalogue query when adding a write.

---

## 6. Seeding was not resumable — FIXED

An Edge Function is not a transaction. A run that failed partway had already
created all three demo auth users, and they survived. The next run died
immediately, because `createUser` on an existing address is an error and the
code threw on it.

Provisioning was wedged: it could neither finish nor start again, and the
only ways out were hand-deleting production auth users or editing the
function.

Four steps are now idempotent — seats (adopt only an address already
carrying this organization's demo-seat claims, else throw rather than reset
a live user's password), memberships (upsert on the real unique key),
`portfolio_team`, and trade ideas.

Two silently discarded error returns are now checked, so a failure to add
seats stops the run instead of reporting success.

---

## 7. `portfolio_team` has no unique constraint — OPEN

Only `portfolio_team_pkey` on `id`. Nothing prevents the same user being
added to the same portfolio twice, and a re-run did exactly that — the team
panel would show one person twice.

Worked around inside the seeder by clearing seat rows first, but the
constraint is the real fix and it protects every other writer too.

**Suggested:** `UNIQUE (portfolio_id, user_id)`. Check for existing
duplicates first.

---

## 8. Demo seats were created with no password — FIXED

`createUser` was called with no `password` field. The seats were created with
`email_confirm: true` and then **could not be signed into by anybody** — a
passwordless Supabase user has no password to present, and the addresses are
`@demo.tesseract.app`, which receives no mail, so the email recovery flows
were no route in either.

The failure was silent: the seeder reported success.

Now sourced from the `DEMO_SEAT_PASSWORD` function secret, set by the
operator, and **fails closed** — unset or under 16 characters returns 503
before the first `createUser`, so a run cannot recreate the unusable
accounts. The value is never in the repository, a response body, or a log.

---

## 9. `ALLOWED_ORIGIN` defaulted to a domain that does not resolve — FIXED (config)

Three functions carry `Deno.env.get('ALLOWED_ORIGIN') || 'https://tesseract.app'`:
`seed-pilot-data`, `attention`, `holdings-api`. **`tesseract.app` does not
resolve** (curl: `status=000`); the app is served from
`https://tesseract2025.netlify.app`.

With the secret unset, `seed-pilot-data` therefore accepted browser calls
from an origin that does not exist — unreachable from any browser, including
the pilot onboarding wizard at `src/lib/pilot/seed-demo-data.ts:40`, which
calls it via `supabase.functions.invoke` for real clients.

Fixed by setting `ALLOWED_ORIGIN=https://tesseract2025.netlify.app`.
Verified: the real origin is echoed, `http://localhost:5190` is refused.

**Still open:** the committed default is wrong in all three functions. It
should be the real origin, or absent so the call fails loudly rather than
silently. And see §10.

---

## 10. `attention` and `holdings-api` serve `Access-Control-Allow-Origin: *` — OPEN

Measured live. Their deployed builds predate the `tesseract.app` default and
still answer `*`, so they are **both** undeployed drift and currently
unrestricted.

`attention` has no client callers. `holdings-api` is referenced in Ops
documentation.

**Decision needed:** deploy them (which would point them at §9's dead
default unless the source is fixed first), or fix the source default and
then deploy. Do not deploy before fixing the default.
