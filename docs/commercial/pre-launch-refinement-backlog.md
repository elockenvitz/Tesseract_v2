# Pre-launch product refinement backlog

Window: **2026-12-16 → 2026-12-22** for material user-facing change, then a UI
freeze for video production. Commercial readiness **2027-01-01**.

Scope, as set by the founder on 2026-12-16: improve the commercial quality,
usability, correctness and coherence of the EXISTING core investment surfaces.
Not a feature freeze on the user experience. No speculative expansion, no
architectural redesign, no cosmetic churn.

---

## How to read the evidence column

The distinction matters more than the ranking, because an item whose evidence is
"code" may evaporate on contact with the running app — that has already happened
once in this engagement, when a reported global-search defect turned out to be a
measurement error and had to be retracted from three documents.

| Level | Means |
|---|---|
| **DB** | Read from the staging or production database this session |
| **LIVE** | Observed in the deployed app from a named authenticated seat |
| **CI** | Read from a GitHub Actions log of a real run |
| **CODE** | Read from source only. Not yet observed running. |

Surfaces audited live this session: **Asset Page** (NVDA, from all three
Brightwater seats), **Dashboard** (PM seat), **Ops client console** (platform
admin). Everything else below is CODE or carried forward from earlier verified
work, and is marked as such. **This is a first tranche, not a complete audit of
all thirteen surfaces.**

---

## Rank 1 — Correctness defects

### 1.1 `users.user_type` is client-writable and the code calls it authoritative

**Evidence: DB (staging and production) + CI.** `has_column_privilege(
'authenticated','public.users','user_type','UPDATE')` is **true on both**.
`enforce_user_authority_columns` guards `current_organization_id` (P0031),
`coverage_admin` (P0032), `is_active` and `is_pilot_user` (P0033) — and not
`user_type`. No RLS policy and no function anywhere reads the column, so the
only consumer is the frontend: `src/lib/permissions/orgGovernance.ts:10` calls
`profile.user_type` *authoritative* for OPS and COMPLIANCE.

All three demo seats set their own to `"Compliance"` in the 2026-12-13 run of
`verify-seat-access.mjs`. Production already carries `Compliance` and
`Operations` on 4 rows, so this is a live governance distinction there.

**Bounded:** `resolveOrgRole` tests `isOrgAdmin` first, and that comes from
membership, so the self-grant cannot reach ORG_ADMIN. No widened database read
was found. The defect is that a compliance role label is self-assertable.

**Fix:** guard `user_type` in that trigger exactly as `coverage_admin` is
guarded. Four lines. **Autonomous** to prepare; needs approval to apply.
**Effort: S. Impact: high (institutional credibility). Dependencies: none.**

### 1.2 The Ops client console under-reports every organization but your own

**Evidence: DB + LIVE (platform admin seat).** `/ops/clients/<kestrel>` renders
**Portfolios 0**. `public.portfolios` holds **Kestrel Opportunities**,
`is_active = true`. The query at `OpsClientDetailPage.tsx:171` is a plain
`.eq('organization_id', orgId)` with no privileged path, and the SELECT policy
is `organization_id = current_org_id() OR team_id IN (teams of current_org)`.
The operator's `current_org_id()` is their own organization, so **every client
org except the operator's own renders as empty**.

The failure shape is the worst available: invisible when you inspect your own
organization, total when you inspect a client's.

**Fix:** read these counts through a platform-admin-authorized path rather than
the operator's own RLS. Needs care — this is privileged code, so it needs a
verified authorization gate and a runtime authorization test per CLAUDE.md §6.
**Effort: M. Impact: high for pilot operations, nil for the six videos.
Dependencies: none. Needs product judgment on the authorization model.**

### 1.3 Outcomes renders `—` for P&L and RETURN on committed-trade matches

**Evidence: carried forward, previously verified.** A committed trade carries no
execution price, so the product declines to print a number it cannot source.
That is the correct behaviour and the wrong presentation: two empty columns on
the surface Video 1 opens on.

**Fix is presentational, not arithmetical:** say why the cell is empty rather
than printing an em dash, or drop the columns from the default view when no row
in the set can populate them. **Do not invent an execution price.**
**Effort: S. Impact: medium (Video 1 is on this screen). Needs product
judgment on which of the two.**

### 1.4 `selectCurrentLadders` picks the superseding row per scenario with no author restriction

**Evidence: CODE + DB.** Carried forward. No staging asset currently triggers
it, confirmed by SQL, so it is latent rather than visible. The same
one-arbitrary-row pattern is inlined in five further hooks. Priority 2 of the
governing brief elevates this to pilot-critical: Tesseract must never silently
combine scenarios from different analysts and present the result as a coherent
valuation.

**Effort: L. Impact: high. Dependencies: needs a product decision on the
semantics before code — see "Requires your judgment" below.**

### 1.5 NFLX feed card shows `TARGET PRICE $67.05`

**Evidence: LIVE, unverified.** Seen on the dashboard feed from the PM seat
beside an `ADD NFLX` idea by Margaret Chen. Not yet traced to its source row, so
it may be correct and merely unfamiliar. **Open question, not yet a defect.**
**Effort: S to investigate.**

---

## Rank 2 — Presentation and information hierarchy

### 2.1 The feed card renders its rationale twice

**Evidence: LIVE.** On the NFLX card, the rationale text has **two painted
copies** 105px apart: a full `<p class="whitespace-pre-line …">` at 91px tall
and a clamped `<p class="cursor-pointer line-clamp-2">` at 42px. Both return
true from `checkVisibility({opacityProperty: true, visibilityProperty: true})`.

That last clause is the whole evidential point, and the reason this is not the
global-search mistake repeated: there, the hidden panels returned **false** from
the same call. Here both copies return true.

**Not yet confirmed by on-screen hit-test** — the feed's scroll container did
not respond to `scrollIntoView`, so `elementFromPoint` could not be aimed at
either copy. Confirm by eye before fixing.

**Effort: S. Impact: medium — it is on screen in Videos 1, 2 and 6.**

### 2.2 NVDA's Overview is empty from every seat, including the covering analyst's

**Evidence: LIVE, all three seats.** `FIRM RATING — / No rating yet` and
`Nobody has written what this company does` render identically from Emily
Thompson (PM), David Mitchell (analyst, who *is* the coverer, shown as "Our view
by David Mitchell (you)") and Margaret Chen (CIO).

**This corrects `video-recording-package.md`,** which advises framing around it
or "record from the analyst seat, where coverage fills them". Seat-switching
does not fill them. Somebody has to type the two fields, and the analyst seat is
where the `Record a rating →` link lives.

**Effort: S (data entry, not code). Impact: high — it is on screen in Video 4.
Requires your judgment:** writing a rating and a company description into
Brightwater is authoring content in an organization record, which the governing
brief restricts.

### 2.3 The price line reads "Delivery unstated"

**Evidence: LIVE.** `Delivery unstated · Dec 16, 4:00 PM · yahoo` on the NVDA
header from all three seats. Honest provenance, institutionally odd phrasing on
a screen a CIO is watching.

**Effort: S. Impact: medium. Needs a wording decision, not a code decision.**

---

## Rank 3 — Not yet audited

These surfaces have had no live pass this session and carry no verified findings
beyond what is recorded elsewhere. Listing them as unaudited is deliberate:
claiming a clean bill for a surface nobody opened is how the retracted
global-search defect got into three documents.

Lists · All Assets · Portfolio · Research · Notes · Investment Pipeline ·
Decision Inbox · Workflows · Projects · ACT AI

Known carried-forward item: **Lists and All Assets have outstanding cell
renderers** (CODE, Priority 5 of the governing brief). All Assets and the Asset
Page were put on one weight helper by PR #615, which is in the deployed build —
so the 7.0% / 7.2% split named in the recording package should be closed.
**Verify on screen before trusting that.**

---

## Acceptance items — verification owed, not work owed

### A.1 Authenticated PRODUCTION asset read after Release 1
**Status: OWED. A staging read cannot substitute for it.**

Release 1 closed the `assets` client write surface on production on
2026-12-17 (run 49937671847). The end state was verified by direct reads:
`authenticated` holds no INSERT/UPDATE/DELETE (column-level for the first two,
table-level for DELETE, which has no column form), `anon` holds nothing, the 3
write policies are gone, the single `SELECT` policy
(`Users can read all assets`, `USING (true)`, to `authenticated`) survives,
and all 912 asset rows are present.

What is NOT yet proven is a **real authenticated read of `public.assets` on
production, executed under RLS as the `authenticated` role.** The evidence on
file establishes that the grant and the policy both exist and that the rows
exist. It does not execute the read. A `SET LOCAL ROLE authenticated` probe
was attempted and failed on the MCP transport, so the proof is pending rather
than obtained.

This matters because the failure mode is the quiet one: a revoke that took
away more than intended would leave the grant table looking right while the
product renders an empty asset universe. Only reading as the role catches
that.

How to close it: open the production app as an authenticated user and confirm
the asset list, Asset Page and search return rows. That is a product
observation, not a database one, and it needs no deploy -- the production app
is already live. **Do not substitute a staging read.** Staging is a different
project (`pdajkwtrrjcqnjsyvyqt`) with a different grant history, and Release 1
was applied to production only.

---

## Lane 2 — bounded presentation work (by Dec 22)

### L2.1 Conflicting official designations are detected but not shown
**Evidence: DB + CODE.** `selectCurrentLadders` now returns `conflictingOfficial`
per ladder, true when two or more distinct analysts each hold an `is_official`
priced row against the **same** scenario. Measured on production 2026-12-16:
**7 scenarios across 4 assets**. Nothing renders it yet, so the flag is
currently contained rather than surfaced — precedence still picks one coherent
ladder, and the reader is not told a colleague is also on the record as
official for that case.

Cause is upstream of any selector and cannot be fixed by one: `is_official` is
set by a trigger from `is_covering_analyst` and is **never cleared when
coverage moves**, so a previous coverer's row stays official indefinitely.

Bounded scope: show the conflict where the ladder is read. `AssetContextStrip`
already renders "N other analysts on record", so the hook exists. Not a feed
redesign, and **not** a data migration — clearing stale `is_official` rows is a
January question, because the rows are part of the record.

### L2.2 Capture's price-target preview is dead
**Evidence: DB + CODE.** `src/hooks/useCapture.ts:327` selects
`bull_target, base_target, bear_target` from `analyst_price_targets`. Those
columns **do not exist** — the table stores one `price` per `scenario_id`
(column list read from `information_schema` on 2026-12-16). PostgREST rejects
the select, and the code returns `data` with no error check, so the preview
silently yields `null` instead of failing visibly.

Pre-existing and unrelated to the valuation author rule. Fix is to select
`price` with its `scenario_id` and shape the preview from the resolved cases,
reusing the canonical selector rather than reintroducing a per-scenario column
model that the schema abandoned.

---

## January backlog — recorded, not scheduled

### J.1 The `Functions` block in `src/types/database.ts` types nothing
**Evidence: CI + CODE.** The block's own comment says entries are "declared
here so the calls are checked". They are not. The typecheck baseline already
contains `TS2345: Argument of type '{...}' is not assignable to parameter of
type 'undefined'` for `set_message_pinned` in `MessagingSection` (2) and
`TradeIdeaDiscussion` (1), plus three in `OpsClientDetailPage` — precisely the
calls that block claims to type. **Every typed RPC call in this repository
falls through to the untyped overload.**

Verified directly: `Database['public']['Functions']['ops_client_portfolios']
['Args']` resolves correctly to `{ p_org_id: string }` when checked in
isolation, and the entry sits at the correct depth under `Database > public >
Functions`. So the declaration is well-formed and the degradation is in how the
client generic is applied — a `Database` shape that no longer satisfies what
the installed `supabase-js` requires, so the generic silently falls back.

Consequence today: an RPC call cannot be made type-safe by declaring it. The
Ops console therefore asserts narrowly at its two call sites with the reason
recorded inline, and pins the argument shape in
`supabase/tests/ops-client-read-path.sql` instead, where it is actually
executed. **No diagnostics were suppressed and the baseline was not edited.**

Not scheduled before January: diagnosing the generic is repository-wide typing
work, and `database.ts` covers 30 of 316 relations, so the fix is entangled
with the larger typing debt.

### J.3 The org-scope scanner accepts a neighbour's `organization_id` as proof
**Evidence: CODE + measured.** `src/lib/org-scope/org-scope-scan.mjs` flags a
query against an org-scoped table unless `organization_id` appears anywhere in
a 40-line window from the `.from(`. That window is not the query. It will
accept an `organization_id` belonging to a **different query** further down the
file, or one sitting in a **comment**.

Measured, not theorised: `useScreenResults`' `analyst_price_targets` read was
unscoped from the day it was written, and the scanner passed it because the
window reached the *coverage* query's `.eq('organization_id', ...)` 36 lines
below. Widening the select for the author rule pushed that match out of the
window, and the scanner reported it as a NEW offender. Scanning the
pre-change and post-change files side by side confirms it: `[]` before, one
offender after, with no change to the query's scoping in between.

The module's own header documents the sibling form of this bug — a window
running into the next query in a `Promise.all` — and fixes it by stopping at
the next `.from(`. That does not help when the false proof is a comment, or
belongs to a query whose `.from(` lies beyond the window.

**Not a security vulnerability, on the evidence available.** The gap it hid was
a client-side filter, and RLS on `analyst_price_targets` was the actual
boundary throughout; the one real instance found has been closed
(`8f65befa`). What is established is that the GATE is unreliable, not that
data was exposed. If evidence of an actual exposure turns up, this is promoted
out of January immediately.

Scope when picked up: make the window the query — terminate it at the
statement end rather than a line count, and ignore matches inside comments.
Then re-scan the whole tree, because every file where a scoped query sits
within 40 lines below an unscoped one is currently unprotected and the true
offender count is unknown.

### J.2 Stale `is_official` rows outlive the coverage that produced them
**Evidence: DB.** The trigger sets `is_official` from `is_covering_analyst` and
never clears it. Production carries 7 conflicting scenario designations across 4
assets as a result. Deciding what to do with a previous coverer's official row
is a product question about the record, not a defect fix. See L2.1 for the
presentation half, which is in scope now.

---

## Can be executed autonomously

- 1.1 — prepare the `user_type` trigger migration, with a deliberate-injection
  test proving the guard refuses the self-grant. Apply needs approval.
- 1.5 — investigate the NFLX target price to a verdict.
- 2.1 — confirm the duplicate by eye, then remove the redundant copy.
- Rank 3 — the live audit pass itself.
- Any defect found in that pass whose fix is local, small, and does not change
  an investment semantic.

## Requires your product judgment

| Item | The question |
|---|---|
| 1.2 | What authorization model should the Ops console read client data under? |
| 1.3 | Explain the empty P&L cell, or hide the columns when nothing can fill them? |
| 1.4 | When two analysts hold overlapping scenarios on one asset, what does the product show? **Do not let me invent this rule.** |
| 2.2 | May I write a rating and a company description into Brightwater's NVDA record on staging? |
| 2.3 | What should the price line say instead of "Delivery unstated"? |

---

## Sequencing against the deadline

| Date | Gate |
|---|---|
| **Dec 17–19** | Rank 3 live audit; 1.1 prepared; 2.1 and 1.5 closed |
| **Dec 20–21** | Rank 1 and 2 fixes batched into ONE release package |
| **Dec 22** | UI freeze. One staging deployment, approved, for video production |
| **Dec 23–31** | Recording. Critical defects, security and financial correctness only |
| **Jan 1** | Commercial readiness |

One staging deployment is budgeted for the Dec 22 freeze. At 15 credits against
a 221-credit balance that is affordable; a per-refinement deploy cadence is not,
which is why everything above accumulates locally first.

---

## Security master confidentiality — for later product review (recorded 2026-12-18)

`assets` is global reference data by documented design: one row per security,
shared by every organization, no `organization_id`.

Observed from the newly provisioned Kestrel seat: a brand new organization
with no holdings, no research and no coverage sees all 39 assets, including
ANT (Anthropic, PBC), which a Brightwater user registered two days earlier.

Only the name, ticker, sector and price cross the boundary. No holdings,
research, contributions, coverage, priorities or processes leak — those are
org-scoped and were correctly empty on the Kestrel seat.

The product question, not a defect report: a firm's security master is itself
a signal. Which names a firm has put on its platform says something about
what it is researching, and today every tenant can read every other tenant's
additions.

Not for today. No redesign, no RLS change. Recorded for product review.
