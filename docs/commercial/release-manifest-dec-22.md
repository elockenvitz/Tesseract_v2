# Consolidated release manifest — 22 December 2026

The UI freeze is 22 December; commercial readiness is 1 January. This file
lists what must be **deployed or applied** on that date, as distinct from code
that merely needs to be merged. Nothing here is deployed yet, and nothing here
may be deployed before the 22nd.

Each entry says what breaks if it ships and what breaks if it does not. An
entry without both is not ready to be in this list.

---

## 1. Edge Function: `ai-chat` — research vocabulary resolution

**Status:** code complete, tested, NOT deployed. Local commits only.

**What it fixes.** ACT AI filters contributions on the five current section
names at three retrieval sites. Fourteen of the 22 Brightwater assets have
their research filed under older names (`differentiated_view`, `risks`), so
the assistant retrieves nothing for them and answers that no research exists.
On staging that is demonstrably wrong for AMZN, ASML, AVGO, COST, GE, GOOGL,
HD, JPM, LIN, PG, SHW, UNH, V and WMT.

**Why it is not a one-line filter change.** Two of the three sites then group
the rows into a `Map` keyed by the RAW section name and read it back using
canonical names only. Widening the query alone leaves those rows fetched,
held, and never rendered. Both halves are fixed.

**Risk if it ships.** The assistant receives more research than before on
those 14 assets, which costs prompt tokens. Resolution is per author and
canonical-first, so no asset gains duplicate prose, and `valuation` is
deliberately excluded because the ladder is already supplied numerically.
Expected increase is one to two paragraphs per affected asset.

**Risk if it does not ship.** ACT AI denies the existence of research on 64%
of the demo corpus. **Do not film ACT AI against any asset outside NVDA,
MSFT, AAPL, CAT, LLY, META, NFLX and TSM until this deploys.**

**Deploy route:** `.github/workflows/deploy-staging-functions.yml` for staging;
production deployment is a separate authorization. Touch the request file —
a code-only push deploys nothing.

**Verification after deploy:** ask ACT AI "what is our differentiated view on
GOOGL". Before: no research. After: the paragraph that has been in
`asset_contributions` since the corpus was seeded.

---

## 2. Migration `20261023140000_fix_auto_create_workflow_branch_columns.sql`

**Status:** written, reviewed, has a DOWN rollback, UNAPPLIED on **staging and
production both**.

**What it fixes.** `auto_create_workflow_branch` inserts into
`workflow_stages (… stage_order, checklist_template)`. Neither column exists —
the table has `sort_order` and `checklist_items`. Both the versioned branch
and the fallback branch use the wrong names, so the function throws `42703` on
every path. Verified live on staging by `select stage_order from
workflow_stages` returning `ERROR: 42703: column "stage_order" does not exist`,
and the same broken body is present in production.

**What this means today.** Automatic cycle creation does not work. When a
scheduled rule fires to open next quarter's review, it errors. This is the
only one of the five stage-copying functions affected; the other four use the
correct columns.

**Risk if it ships.** It is a `CREATE OR REPLACE FUNCTION` with a rollback. The
function cannot currently execute at all, so there is no working behaviour to
regress.

**Risk if it does not ship.** Process cycles can only ever be created by the
seeder or by hand. For a product whose premise is a recurring research
process, that is a core promise that does not work.

**This needs explicit human approval for the statement**, per the production
database rules. It is NOT covered by any authorization given so far.

---

## 3. Staging data repair: the seven stage-less cycles

**Status:** script written and guarded, NOT run. `scripts/staging/repair-run-stages.mjs`.

Not strictly a 22 December item — it is staging demo data, not product — but
it gates filming, so it belongs in the same decision.

**Blocked on a route, not on approval.** The founder authorized the repair. Its
sanctioned mechanism is a push to `staging`, which the same instruction
forbids; the local route needs a service-role key, which is not in the
environment and must not be put into one by hand. See the commit message on
`27140e1f` for the full statement of the blocker.

---

## Already corrected in the seeder, for the next seed

`seed-brightwater-history.mjs` now copies stages per cycle, and its
verification gained `every process run has stages` beside the long-standing
`every process template has stages`, which was green throughout because it
checked the half nobody opens. These change nothing until a seed runs.

---

## Explicitly NOT in this release

- Any production DDL or DML beyond item 2, which needs its own approval.
- Netlify deployments or previews of any kind.
- The research ontology redesign. The vocabulary correction resolves existing
  section names against each other and does not change what a section is.
