# Overnight handoff, 2026-12-10

> **Superseded by `handoff-2026-12-11-overnight.md`.** One claim in this
> document is now known to be wrong: the live `assets?id=in.(a1)` 400s were
> not users hitting an error. They came from a Node process using fixture
> data. See section 7 of the 12-11 handoff.

Main `c596d2d4`. Merged: **#471, #472, #473, #474, #475, #476**.
Nothing was deployed. Nothing was published. No production record was written.

Two things landed after the body of this document was written, and they are
recorded at the end rather than woven in, so the order in which things were
learned stays visible: **#476**, which closes a hole in the inventory gate I
shipped in #471, and a §13 financial-integrity check that found no defect.

---

## A. Executive summary

**Read this first.** There is a **reflected XSS live in production right
now**, in `calendar-oauth-callback`, and it needs no secrets, no
configuration and no account to exploit. The `error` query parameter is
interpolated straight into a `<script>` block in a `text/html` response, at
an endpoint with `verify_jwt: false`, in a branch reached before any
authentication, any database lookup and any secret:

```
/functions/v1/calendar-oauth-callback?error='}); <payload>; //
```

Live since **2026-01-24**. Invisible because the function was deployed with
no source in the repository — nobody reviews what they cannot read.

**What it is worth, stated accurately rather than inflated:** the origin is
the project's `supabase.co` subdomain, not the app's own domain, so it cannot
read the app's session. What it *can* do is run script on a domain the user
has reason to trust and reach `window.opener`, which is the real application
window because the app opens this as a popup. Navigating the opener to a
credential-phishing page is the obvious use, and it works.

**Unlike everything else on this page, its exposure is not gated behind zero
configured rows.** Fixed and **merged** in #475, **but not deployed — so
production is still vulnerable right now.** This is the one item on this page
where the gap between "fixed" and "deployed" matters today, and merging it
did not close it. Founder queue item 9a has the two options.

**The second finding is a defect that has been running since 2026-02-24**,
and I only found it because the source finally entered the repository.
`sso-token-exchange` calls `supabase.auth.admin.updateUser(...)`. That method
does not exist on the GoTrue admin API — it is `updateUserById`. At runtime
it is a TypeError, and it sits on the branch every **returning** SSO user
takes. SSO sign-in has been broken for repeat users for ten months.

It has harmed nobody, and I established that before escalating it:
`organization_identity_providers` holds **zero rows** and its RLS forbids all
client writes, so no organization can configure an identity provider and
nothing reaches that line. It would have become a live incident on the first
customer SSO sign-in. Fixed and **merged** in #473, not deployed.

**The third finding is about the checks rather than the product, and it
matters more than one bug.** Three gates were reporting falsely last night,
and one of them was code I wrote yesterday:

1. The Deno diagnostics gate **crashed** the first time it had something
   serious to report. It shipped with four non-vacuity proofs, none of which
   reached the crashing line, because that line only runs on failure.
2. Eleven security findings were **false**. Acknowledgements were pinned to a
   Supabase `version` number that advances without a deployment — measured:
   fourteen functions kept a byte-identical bundle hash while every version
   rose by five.
3. Yesterday's recovery exemption had a **two-day hole** that would have
   hidden the very next change to recovered source. The next change landed
   inside it.

All three are fixed and all three now fail when they should, demonstrated.

**What is now true that was not:** all 16 deployed Edge Functions have
reviewable source and a reviewed auth class, up from 10. Posture findings 9 →
1. The repo type-error ceiling moved **down** for the first time, 8412 → 8406.

**One number the Ops console shows is now correct.** It read 36 positions for
an organization holding 37.

---

## B. Engineering delivery

| PR | state | what it changes |
|---|---|---|
| #471 | **merged** | Six recovered Edge Function sources; `guard:edge-inventory` gate; two new auth classes with enforced remediation; Deno gate crash fix; A4 recovery exemption; posture acknowledgements pinned to bundle hash |
| #472 | **merged** | Ops position counts derived from rows; `OpsSnapshotRow` typed boundary; `MAX_REPO_ERRORS` lowered 8412 → 8406 |
| #473 | **merged** | `updateUserById` fix; unchecked-error fix; A4 exemption pinned to the recovery commit |
| #474 | **open** | this handoff, the tracker, four new founder decisions |
| #475 | **open** | the live reflected XSS in `calendar-oauth-callback` |

Using the distinctions the mandate asks for:

- **Investigated and implemented and merged:** source recovery, the inventory
  gate, the three gate corrections, the position-count fix.
- **Integrated into the actual active caller:** the position-count fix, yes —
  both Ops display sites. The recovered functions, **no**: they are in the
  repository and reviewed, and production still runs the deployed bundles.
- **Unit tested:** everything above. 19 + 71 + 17 + 33 + 26 new or extended.
- **Database verified:** the position-count drift and the RLS posture, by
  read-only query against production.
- **Runtime verified:** **nothing.** No authenticated UI run happened
  tonight. The Ops fix is verified by unit test and by production data
  arithmetic, not by looking at the page.
- **Deployed:** nothing.

---

## C. Deployed Edge Functions

Inventory is in `supabase/functions/deployed-inventory.json`, enforced in CI
by `guard:edge-inventory`.

```
deployed 16  (in git 16, MISSING SOURCE 0)
repo-only, undeployed: 4
unauthenticated (verify_jwt false): 2
deployed from a laptop, not CI: 11
```

All six recovered sources are faithful to the deployed bundles.
`article-extract` is proven byte-identical against an independent copy; the
other five are recorded as `byte_identity_proven: false`, which is honest —
the recovery method was validated on the one case where an independent copy
existed to check against.

`article-extract` is no longer byte-identical at HEAD: one **type-only** edit
replaced an unresolvable DOM `Document` cast. A cast is erased before
anything runs. The inventory records this as `"at recovery only"` with the
reason, and the byte-identical form is preserved in git.

### Security review, exposure established first

| function | finding | exposure today |
|---|---|---|
| `sso-token-exchange` | cross-org takeover shape: trusts a client-supplied `organization_id` next to an unverified `id_token`. Plus the `updateUser` TypeError. | **nil** — 0 provider rows, RLS forbids all client writes |
| `calendar-oauth-callback` | unsigned OAuth state; a reflected XSS branch | 0 connections. The XSS branch needs no secrets |
| `org-deletion-runner` | privileged, **zero** authorization | bounded by `service_role`-requiring RPCs; 0 scheduled deletions; **no cron invokes it** |
| `export-jobs-runner` | privileged, **zero** authorization | 0 export jobs; no cron invokes it |
| `fetch-stock-prices` | returns `price: 0` on failure — a silent wrong number | superseded in the product |
| `article-extract` | SSRF guard checks only the initial host, then follows redirects | orphaned; superseded by the Netlify function |

I did **not** invoke any of these endpoints. The two runners are destructive
by design and the mandate forbids testing them by calling them. Exposure was
established from the database and from the cron inventory.

### The blind spot, closed with enforcement

`guard:edge-inventory` fails when a deployed function has no source, when a
repo function is unclassified, when the capture is stale, and when the
manifest is malformed. Proven non-vacuous four ways. A capture job cannot run
in CI — the management token is not available there, so such a job would pass
vacuously with nothing to inspect. Staleness is therefore itself a failure.

---

## D. Deno diagnostics

**52 → 65.** Every one of the thirteen additions is a defect that was already
running in production and was invisible because the source was absent. None
is new.

| count | function | diagnostic |
|---|---|---|
| 12 | `calendar-oauth-callback` | TS18047 `'tokens' is possibly 'null'` |
| 1 | `fetch-stock-prices` | TS18046 `'error' is of type 'unknown'` |
| ~~1~~ | ~~`sso-token-exchange`~~ | ~~TS2339 `updateUser`~~ — **fixed in #473**, baseline 66 → 65 |
| ~~1~~ | ~~`article-extract`~~ | ~~TS2304 `Document`~~ — **fixed**, type-only |

Accepted explicitly, not silently: the arithmetic is stated in the commit
(52 + 14 = 66, then −1 for the fix), the file's `total` and the sum of its
per-fingerprint counts agree, and keys are sorted. Written by hand because
Deno is not installed on this machine and `guard:edge:accept` runs
`deno check`; every entry was copied from CI's own report.

**A classification limit worth recording.** `article-extract`'s TS2304 was
flagged RUNTIME-CRITICAL, correctly for TS2304 in general and wrongly for
that instance: the identifier appeared in a **type** position, and a cast
cannot throw. I did not teach the gate to guess at type positions from a
column number. A false alarm that makes someone read the line is the right
failure direction for this check.

---

## E. Database typing

**Not attempted tonight, deliberately, and the reason is measured.**
`src/types/database.ts` omits the `Relationships` key that
`@supabase/postgrest-js` requires, so the whole schema fails `GenericSchema`
and every selected row types as `never`. That one cause is behind all 8,406
repo-wide diagnostics. Supplying `Relationships` to the existing file takes
diagnostics **8,412 → 9,952**, because the file covers 37 of several hundred
tables. Regeneration is its own change.

What did happen: `OpsSnapshotRow` declares the columns the two Ops queries
actually select, at the query boundary. That is more type safety than the
`never` it replaces and more than the `any` next to it, it is not a
suppression, and it paid down **six** existing diagnostics. It becomes
redundant the day the schema is regenerated, and deleting it then is a decent
test that the regeneration worked.

**The ceiling moved down for the first time: 8412 → 8406.** Proven to bite —
set to 8405, one below actual, it exits 1.

### The authoritative schema, generated and measured

Late in the night I generated the real schema from production (a read; the
session was `transaction_read_only = on` throughout) and put it on a
candidate branch, `types/authoritative-candidate`, which is **not merged**.

The size of the gap was worse than I had described it above:

| | in the repo | authoritative |
|---|---|---|
| file size | 40 KB | 702 KB |
| tables and views | **30** | **316** |
| `Relationships` keys | 3 | 314 |
| `Views` / `Functions` / `Enums` blocks | absent | present |

So I had the cause only half right. I had been saying the file "omits
`Relationships`". It does, but the larger fact is that **it describes 30 of
316 relations** — under 10% of the database. Nearly every query in the
application is typed against a schema that does not contain its table, which
is why adding `Relationships` to the existing file made things *worse*
(8,412 → 9,952): it switched on strict checking against a schema that was
mostly missing.

**I have no diagnostic count for it, and the reason is a mistake of mine.**
`tsc` against the 702 KB schema was still running after ten minutes, so I
went off to do other work — and while it was running I stashed the candidate
`database.ts` and switched branches to update these documents. `tsc` reads
files progressively, so I pulled its input out from under it mid-run. I
stopped it rather than report whatever it would have printed, because that
number would have described a tree that no longer existed.

So: **no measurement, and I am not going to estimate one.** A long-running
check is not a background process you can safely walk away from if your other
work touches the same working tree. The candidate branch exists and the run
can be repeated cleanly in a worktree nothing else is using.

One thing the aborted run does establish, because it was true for its whole
ten minutes: typechecking a 702 KB schema is **slow**, possibly too slow for
CI. If that holds, the answer is generating types for the tables the app
actually queries rather than all 316, which is a design decision rather than
a regeneration — and it is the question to settle before anyone spends a day
on this.

## F. Holdings and financial integrity

### §7 holdings ingestion — verified, no change required

I investigated and wrote no code, which is the honest outcome. #466 already
handles the whole of it, through the real UI path
(`HoldingsUploadPanel` → `useHoldingsUpload` → `writeHoldingsSnapshot`):
it resolves the unique-key conflict instead of colliding with it, refuses to
replace a snapshot unless the caller asks (because trade activity mutates the
latest snapshot in place), reports how many positions are at stake, counts
positions rather than reading `total_positions`, and checks the number of
rows a delete actually removed against what was there — which is the RLS
silent-delete trap.

The delete-then-insert is **not atomic**, and cannot be from a PostgREST
client. #466 handles that explicitly: if the insert fails, the snapshot
exists with zero positions, which the next attempt detects as a conflict and
can replace. True atomicity would need a server-side RPC, which is a new
privileged surface needing its own RLS and tests. Recorded, not decided.

### §8 position counts — fixed, #472

| snapshot_date | stored | actual | |
|---|---|---|---|
| 2026-05-21 | 36 | 37 | +1, a bought position |
| 2026-03-26 | 10 | 36 | +26, seeded, never a real ingestion |
| 2026-02-19 | 8 | 7 | −1, a sold position |

`accepted-trade-service` adds and removes snapshot position rows without
touching `total_positions`, which five other paths write once and none
maintains. The Ops overview also **summed** the cached count across every
snapshot date and labelled it "Positions" — zero present effect, because no
real organization yet holds two distinct dates, but #466 had just made
re-uploading work, so a second date was the next likely thing.

No backfill. The column keeps its honest ingestion-time meaning; the display
stops misreading it.

---

## G. Security and infrastructure

Posture capture refreshed (it was 10.4 days old against a 10-day limit, so
the guard was reporting UNVERIFIED). Findings **9 → 1**, ratchet 19 → 12.

> **Run it today and you will see 3, not 1. That is the gate working.**
> The two additions are my own fixes, committed and not deployed:
> `calendar-oauth-callback` (the XSS, source 319 days newer than the deployed
> build) and `sso-token-exchange` (`updateUserById`, 289 days newer). "A
> security fix is committed and production is not running it" is precisely
> the finding this check exists to produce, so it would be wrong to suppress
> it — and it disappears by deploying, not by editing the guard.
>
> It also confirms the A4 repair from #473 on live data rather than only in
> tests: the recovery exemption is pinned to the recovery commit, so editing
> a recovered file after recovery **re-arms** the check. Under the old
> date-window version both of these would have been silently excused.

**The one survivor is real and pre-dates tonight:** `market-news` has
committed source ~10 days newer than the deployed build. If any of that is a
security fix, production is not running it. Left for its own decision rather
than bundled in.

Three further real A4 findings existed before my fix and two remain visible
in that class: `ai-chat` (21 days) and `seed-pilot-data` (41 days) resolved
when the capture refreshed and showed them actually redeployed; `market-news`
did not.

All production access was read-only. `transaction_read_only` was verified
`on` before any query.

**RLS posture.** No policy, grant or migration was touched tonight. The one
new read path (`portfolio_holdings_positions`) was verified by read-only
catalogue query to carry
`(organization_id = current_org_id()) OR is_platform_admin()` — identical to
the policy on the snapshots table the same pages already read. No new
exposure, nothing widened.

---

## H. Frontend release

Untouched tonight beyond the two Ops display sites. Production remains
locked, at Netlify deploy `6b170fd2dc245491eac832c3`, commit `1dc7d8e5`.
Main has advanced further ahead of it. **I did not unlock or publish
anything.** The release candidate is still the tip of `main`, now
`78b61cb4`, and the exact minimum action for you is unchanged from
`docs/ops/release-candidate-2026-12-09.md`.

---

## I. Pilot and commercial readiness

No progress, and no fabricated progress. Nothing tonight was authenticated
runtime work, so the acceptance gate is unmoved. I did not touch commercial
material, did not render anything, and made no paid AI calls.

---

## J. Founder decisions

1. **Delete or keep `article-extract`?** Deployed, orphaned, superseded by
   the Netlify function, holds a `service_role` key, and its SSRF guard
   follows redirects after checking only the first host. Recommend deleting
   the deployment.
2. **Delete or keep `fetch-stock-prices`?** Deployed, superseded, returns
   `price: 0` on failure.
3. **`sso-token-exchange` authorization redesign.** #473 fixes a method name,
   not the auth model. It still trusts a client-supplied `organization_id`
   beside an unverified `id_token`. Must be redesigned before SSO is sold.
   It is held off the deploy allowlist, which is enforced.
4. **`org-deletion-runner` and `export-jobs-runner`:** privileged with no
   authorization at all. Harmless today. Decide: authorize, or delete.
5. **`market-news` undeployed change.** Ten days of committed source
   production is not running. Deploy it or revert it.
6. **`total_positions`:** drop it, document it as historical-only, or
   maintain it. The display no longer depends on the answer.
7. **Should `#473` be deployed?** The fix is committed and production is
   still running the broken version. Deploying an Edge Function is not
   authorized to me.

---

## K. Accountability

### Incorrect assumptions I corrected overnight

- **"The position-count drift is max +1."** Wrong. One snapshot understates
  by 26. I had reasoned from the trade paths and had not looked at the rows.
- **"guard:types:new 8412, unchanged"**, in a commit message. That number
  came from a run on a **different branch**, before the code existed. CI
  caught it. I ran the right check on the wrong tree and reported it as if
  it covered the change. A measurement belongs to a working tree, not to a
  session.
- **"Eleven functions were deployed outside the gate."** False. The version
  numbers moved; the code did not.
- **"article-extract is byte-identical."** True at recovery, not at HEAD
  after a type-only edit. Corrected in the inventory rather than left
  overstated.
- **I claimed an `org-scope-exempt` marker was needed** for the new query. It
  was not — the query applies its org filter and the scanner follows a
  deferred builder. The ratchet caught me.
- **"`database.ts` omits `Relationships`."** Half right, and the half I had
  wrong was the bigger half. It does omit the key, but it also describes only
  **30 of the database's 316** tables and views. I had been explaining the
  8,406 diagnostics with a missing key when the real story is a type file
  that does not contain most of the tables being queried. Measured by
  generating the authoritative schema, not by reading the file harder.
- **My first XSS test asserted that the payload text was absent** from the
  escaped output. It is not absent: a single quote needs no escaping in JSON,
  so the payload appears verbatim and inert inside a double-quoted string.
  The assertion failed on safe output — and the same style of assertion would
  have passed on dangerous output. Rewritten to execute the script and watch
  a canary.

### Tests found to be misleading

One, and it was mine from yesterday's lineage: the posture test that required
the words *"the deployed version moved 6 -> 7, so the acknowledgement has
expired"*. The assertion encoded a false belief and was holding it in place.
It now asserts the true claim, and a second test asserts the word "expired"
**is** used when the bundle hash moves. The guard still warns on identical
input. Flagging it explicitly because "a test had to change" is how weakened
gates get described, and that is not what happened.

### Work attempted but not completed

- **Database typing (§6).** Started, not measured. The authoritative schema
  is generated and on `types/authoritative-candidate`, and the gap it reveals
  is bigger than I had been describing (30 of 316 relations, not just a
  missing key). But **I ruined my own measurement** by stashing the candidate
  file and switching branches while `tsc` was still reading it, so there is
  no diagnostic count. Section E has the detail and says so plainly.
- **§9–§25 largely unreached:** market-data reliability, corporate-action
  safeguards, migration reconciliation, broader TypeScript root-cause,
  testing-gap audit, pilot acceptance, backup and recovery, release
  autonomy, obsolete-code removal, staging preparation, commercial work.
- **The 12 `calendar-oauth-callback` nullability diagnostics** are baselined,
  not fixed. They belong with that function's remaining security remediation
  (the unsigned OAuth `state` blob), not spread across tonight. The reflected
  XSS in the same function **was** fixed, in #475.
- **The unsigned `state` blob in `calendar-oauth-callback`** is untouched and
  is the more serious of that function's two defects, in the sense that it
  writes data. It is unexploited only because `calendar_connections` holds 0
  rows.
- **`fetch-stock-prices` `price: 0`** is recorded as its remediation, not
  fixed.

### Decisions made without explicit founder guidance

- **Inventing two auth classes** (`none`, `oidc-id-token`) rather than
  mislabelling six functions to satisfy a gate. This is a loosening, so it
  carries enforcement: a written remediation is required, and the slug must
  be absent from the deploy allowlist.
- **Letting the recovered functions land despite deficient authorization**,
  because blocking would have left them running AND unreviewed AND invisible,
  which is strictly worse.
- **Deleting seven obsolete acknowledgement entries** and lowering the
  ratchet 19 → 12, which the guard explicitly asked for.
- **Not fixing the 12 nullability diagnostics**, to keep recovery separate
  from behavioural change.

### Verification limitations

- **No authenticated runtime verification of anything.** No UI was exercised.
- **Deno is not installed here**, so the Deno lane only ever ran in CI and
  the baseline was edited by hand from CI's report.
- **`Tenant policy guard` reports UNVERIFIED in CI** by design: the posture
  token is scoped to the `production` environment and that job declares none,
  so the guard speaks for the capture file rather than for production. The
  capture must be refreshed locally. I refreshed it tonight.
- **Five of six recovered sources have no independent copy** to prove
  byte-identity against.

### Remaining operational risks

1. **The `calendar-oauth-callback` XSS is live.** Fixed on `main`, not
   deployed. This is the only risk here that a stranger can act on today, and
   it is item 9a in the founder queue with two $0 options.
2. **The unsigned `state` blob in the same function** lets a crafted request
   cause calendar tokens to be written for any claimed userId, with
   `service_role`. Unexploited because `calendar_connections` holds 0 rows.
   Not fixed, and it is the reason the slug is kept off the deploy allowlist.
3. `market-news` is running code ten days older than the repository.
4. Eleven of sixteen functions were last deployed from a laptop, not CI.
5. Four functions in the registry are not deployed at all, so their entries
   describe nothing running.
6. Production is locked at `1dc7d8e5` and main is far ahead; the gap keeps
   growing and every day of it makes the eventual release less reviewed.
7. The holdings replace path is not atomic. Recoverable by design, but a
   failed insert leaves a snapshot with zero positions until someone retries.

---

## L. Added after the body above was written

Kept separate on purpose. Folding these in would have hidden the order in
which things were learned, and one of them is a correction to my own work
earlier the same night.

### #476 — the inventory gate could not see what it was built for

`guard:edge-inventory`, which I shipped in #471 and reported as closing the
blind spot permanently, **could not detect a function deployed to production
and absent from the inventory.** That is the exact condition the six
recovered functions were in for months.

Every check it had reasoned either from the manifest's own list (verifying
that what the manifest *claims* is deployed has source) or from the repo
tree. A function present in neither was invisible to all of them. The
script's header argued that staleness covered the case — a new deployment
makes the capture old, the capture fails, and whoever refreshes it notices
the new slug. True, but indirect, dependent on a person spotting a slug while
editing JSON, and silent for up to 90 days.

Check 6 now requires every slug in the live posture capture to have an
inventory entry, read from the same capture file `security-posture-guard.mjs`
already uses. Injecting a ghost slug exits 1 and names it.

**Two of the three injections changed the code**, which is the part worth
your attention:

- I wrote the unreadable-capture branch as a **warning**. The injection
  exited 0. A corrupted committed capture would have silently disabled check
  6 while CI stayed green — precisely the vacuity the check exists to close.
  It fails now.
- My first empty-capture rule failed on *any* empty capture and broke four
  existing tests whose manifests legitimately list nothing deployed. The rule
  was standing in for "the capture looks broken" and also catching "there is
  genuinely nothing deployed". What is never legitimate is the
  **contradiction** — manifest says live, capture says none — and that is
  what fails now.

25 tests, the capture restored byte-identical after every injection, and the
pass line now states what it verified rather than leaving the reader to
assume.

### §13 financial integrity — checked, no defect found

The open item from the five-valuation-engines work was never a sixth engine;
it was that **nothing asserted every weight-producing surface uses one
basis**, so a fifth had survived four fixes.

I looked for a sixth. `MobileSizingSheet.tsx:100` derives a portfolio weight
from `shares × price / total` and is not among the five, which made it the
obvious candidate. **It is consistent.** `SimulationPage.tsx:1706-1713`
already reasons about exactly this hazard and passes `valuation_price`
explicitly so the weight arithmetic stays in one basis; the mobile sheet
draws both its `price` and its `portfolioTotalValue` from that same baseline.
Someone had already thought this through and left the reasoning in a comment.

**What I did NOT build**, and the reason matters: a ratchet enumerating
weight-derivation sites, which is the durable fix for lesson 1. A scan showed
the arithmetic signature (`x / total * 100`) is dominated by unrelated
percentages — coverage ratios, probability bars, contribution shares. A
ratchet tuned that loosely would be answered with exemptions, and an
exemption habit is worse than no ratchet. It needs a signature narrow enough
to be credible, and that is real design work rather than something to bolt on
at the end of a session.

`guard:holdings` already ratchets the *date-constraint* defect class on these
same files, so the pattern to copy exists. The basis class is still unratched
and that remains the open item.
