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

---

## 4. Company logos (Logo.dev Community)

**What ships:** static logo images under `public/logos/`, the generated
`src/lib/logos/manifest.json`, the `CompanyMark` rewrite (a real logo or no
element), and the attribution link in the public legal-page footer.

**Risk if it ships:** low on the rendering side — a missing image renders
nothing, which is the intended state, and the `<img>` is lazy and
async-decoded so it cannot block a row. The real risk is the ATTRIBUTION.
The provider's free plan requires the link on a public, logged-out page on
the PRODUCTION site. It is implemented and tested, but it has never been
seen on production, because the legal routes are a lazily-loaded chunk and a
new public route has rendered invisibly before on this codebase. **Open the
production legal pages after the deploy and confirm the link is visible.**
Until someone does, the logos are being served outside the terms that make
them free.

**Risk if it does not ship:** none to correctness. Logos simply do not
appear; every surface falls back to no icon.

**STATUS AS OF 18 DECEMBER: acquisition and frontend work COMPLETE.** 245
logos on disk and in the manifest, zero orphans, zero manifest entries
pointing at a missing file. `CompanyMark` is used by all five surfaces:
asset header, global search, All Assets, Lists and Portfolio positions.

**THE ONE THING STILL REQUIRED AT RELEASE:** open the production legal pages
after deploying and confirm the attribution link is visible. It has only
ever been seen in a test. The legal routes are a lazily-loaded chunk and a
new public route has rendered invisibly on this codebase before. Until
someone looks, the logos are being served outside the terms that make them
free.

**Deferred by decision, not blocked:** nine exchange-qualified listings
(ADYEN.AS, PRX.AS, 7203.T, 6758.T, 9984.T, 005930.KS, 0700.HK, 1299.HK,
9988.HK) ran out of credits, not resolution -- suffixed tickers acquired
fine elsewhere (AIR.PA, MC.PA, OR.PA, NESN.SW). Pick them up when the free
allowance renews with:
`node scripts/logos/fetch-logos.mjs --apply --max-credits 20`

**Superseded preconditions, left for the record:**

1. **24 of 25 logos are not acquired.** Only `NVDA.png` exists. The rest
   need one run of `node scripts/logos/fetch-logos.mjs --apply` with a
   Logo.dev **secret** key in `LOGODEV_SECRET_KEY`. The founder holds the
   key; it must not enter a transcript or a repository file.
2. **The acquired images must be committed**, as `NVDA.png` was. Netlify
   builds from the repository, so an image that is only on a local disk
   does not reach production. The alternative — fetching at build time —
   would put the secret key in Netlify's environment, which is a larger
   change and is not what is proposed here.
3. **The surface sweep is incomplete.** `CompanyMark` is used by the asset
   header, global search and the All Assets table. **Lists and Portfolio do
   not use it yet.** Shipping as-is means logos appear on three of five
   surfaces.

**Not in this item, deliberately:** expanding the universe beyond the 25
large caps in `scripts/logos/universe.json`.

---

## 5. Consolidated release gates

Run these together, in this order, before the December 22 release. Each one
exists because something got past the gates that preceded it.

### 5.1 Typecheck
```
npx tsc --noEmit -p tsconfig.json
```
Expect `0 errors`. **This is necessary and NOT sufficient** — see 5.2.

### 5.2 Production build  *(added 2026-12-18)*
```
npm run build
```
Expect exit 0 and `✓ built`.

**Why this is a separate gate.** Four runtime-breaking defects shipped past a
green typecheck in the week to 2026-12-18:

| Defect | What typecheck said |
|---|---|
| `import { CompanyMark }` inserted inside an existing multi-line import, splitting it | 0 errors |
| `{/* … */}` in JSX **attribute** position (All Assets bundle) | 0 errors |
| `{/* … */}` where JSX allows no expression container (Lists toolbar) | 0 errors |
| `sig?.bookId` reading a field that does not exist, through an `any` | 0 errors |

The first three are parse errors that `tsc` tolerates and `esbuild` rejects.
The fourth is a shape mismatch between two `any`s, which neither tool can see
— it is listed because it shows the ceiling of static checking here, not
because the build catches it.

The build gate has already paid for itself: on its first real run it caught
the Lists toolbar error, which would otherwise have shipped a blank Lists
page.

### 5.3 Browser smoke test  *(added 2026-12-18)*
Against the running app, signed in as a demo seat. Minimum path:

1. Dashboard renders — no `ErrorBoundary` fallback, no "Failed to fetch
   dynamically imported module" in the console.
2. Open a populated list. Rows render with data.
3. Switch Monitor → Research → Decide. Columns change; no blank table.
4. Expand a row. The panel renders.
5. Click a ticker. The Asset Page opens **with content** — not a blank tab.
6. Open the Portfolio surface. NAV and the positions table render.

Check the browser console for errors at the end, not just the screen: a lazy
chunk that fails to load leaves a plausible-looking page behind an error
boundary.

**Why.** A build succeeding proves the bundle parses, not that the app runs.
The dead-tab defects were all shape mismatches that built cleanly and failed
only when a user clicked.

### 5.4 Test suites
```
npx vitest run --project unit --project unit-node
```
Capture the TRUE exit status (`cmd > file 2>&1; echo $?`) — a pipeline reports
only its last command, and a suite that finds no test files exits 1 while
printing nothing alarming.

### 5.5 Logo attribution (mandatory, post-deploy)
Confirm `Logos provided by Logo.dev` is visible on a **production** legal
page, reachable **without logging in**. Required by the Logo.dev Community
terms for commercial use. This cannot be verified before the deploy; it is a
release gate, not a pre-release check.

---

## 6. PRE-PILOT RELEASE BLOCKER — list deletion is not atomic

**Status: open. Not fixed in this change. Needs a migration, which is not
authorized here.**

### What is wrong

`ListsPage`'s delete runs two statements:

```
1. delete from asset_list_items where list_id = $1
2. delete from asset_lists      where id      = $1
```

These are two separate PostgREST requests. **A client cannot hold a
transaction across two HTTP calls**, so there is no sense in which they are
atomic. If step 1 succeeds and step 2 fails — a dropped connection, a
timeout, a session that expired between the two, an RLS change, or any future
FK added to `asset_lists` — the result is:

> **a list that still exists and still appears in the index, with every one
> of its securities silently gone.**

The user sees an error (that part works), but the error says "could not be
deleted", which is true of the list and false of its contents. Nothing tells
them the memberships are already gone, and nothing puts them back.

### Why the code is written this way anyway

A single `delete from asset_lists` returns **HTTP 409**. The cascade fires
`log_list_item_activity`, an AFTER DELETE trigger on `asset_list_items` that
inserts into `asset_list_activity` carrying the `list_id` of the row being
deleted. That insert violates the foreign key mid-cascade and Postgres
rejects the transaction. So the single atomic statement does not work, and
the two-step version is what makes the feature function at all.

The ordering is deliberately the safe one of the two: memberships first means
a failure leaves an EMPTY list rather than ORPHANED memberships pointing at a
deleted parent. It does not make the operation atomic.

### The fix (needs approval — DB change)

Either of these restores atomicity; both are one migration:

1. **Make the trigger cascade-aware.** Have `log_list_item_activity` skip its
   insert when the parent list is being deleted — e.g. check that the list
   still exists before logging, or make the activity row's FK
   `ON DELETE CASCADE` *and* defer it (`DEFERRABLE INITIALLY DEFERRED`), so
   the trigger's insert is checked at commit, by which time the cascade has
   removed it.
2. **A `SECURITY DEFINER` RPC** that performs both deletes in one
   transaction, authorized against `created_by = auth.uid()` — the same
   predicate the existing DELETE policy uses. This would need registering in
   `supabase/functions/authz-registry.json` per CLAUDE.md rule 6.

Option 1 is preferred: it fixes the cause, it makes the plain
`delete from asset_lists` work for every caller rather than only the one that
knows the trick, and it leaves no new privileged surface to authorize.

### Scope of the exposure

Low frequency, high consequence. Deleting a list is rare and deliberate, and
the window is the gap between two requests. But the damage is silent data
loss in the one operation a user performs *expecting* to lose data — which is
exactly when they will not notice that they lost the wrong thing.

**Do not ship the pilot without resolving this.**
