# Execution handoff, 2026-12-08

One day of autonomous execution on the stabilization and pilot-readiness
workstreams. The video session ran commercial production independently and was
not interfered with.

---

## A. Executive summary

**What materially improved:** the product's honesty about itself. Four of the
day's six changes were corrections to claims I had previously made and got
wrong, and one fixed a security gate that had been silently reporting stale
data as current. The code changes are small; the change in what you can trust
is not.

**Commercial readiness:** the public access-request CTA **works today** and I
had been telling you it was broken. The form is registered, detected, and has
recorded a submission end to end — the founder's own test of 2026-11-28, which
is the proof the path works, not a waiting customer. Its contents were never
read.

**Controlled pilot readiness:** better than reported. All three
"verified pilot blockers" in the acceptance gate were wrong and are retracted.
No pilot could have acquired a zero-cost holding through a CSV import, and the
template price corrections were already live. One genuine new finding replaces
them, quantified below.

**Are we closer to customer onboarding?** Yes, mostly by subtraction. Three
imaginary blockers are gone; one real one is now measured.

**Most important remaining blocker:** nobody has used the product as an
authenticated user to verify any of this. Every runtime row in the acceptance
gate is still UNTESTED, and I cannot clear them without a session I am not
permitted to open.

---

## B. Completed work

### #426 — the live holdings upload could log an unvaluable file as success
**merged `77f264b2`**

The reachable upload path is `HoldingsUploadPanel` → `useHoldingsUpload`. Its
`warnings` array held only unresolved symbols, so a file whose prices were
missing, unreadable, zero or negative was written to `holdings_upload_log` as
`status: 'success'`. Its snapshot total summed `market_value || 0`, so a row
with no market value silently counted as zero.

`summarizeSnapshotRows` now derives the report: four distinct price findings,
a total that covers only valued rows and says how many, and a status that is
derived rather than asserted.

*Why it mattered:* an operator importing a client's book had no way to tell a
clean import from one the product could not value.

*Verification:* 18 tests. Non-vacuous by two injections (7 of 18, then 2 of
18). `guard:types` PASS at 8496.

**A defect I introduced and caught in review before merge:** the first version
treated an absent price as a finding unconditionally. But `price` is
**optional** in the import contract — `STANDARD_FIELDS` requires only `symbol`
and `shares` — so a custodian export of symbol + shares + market_value is
valid, and my version warned on every row of such a file and downgraded a
clean import to `partial`. That would have been worse than the defect being
fixed, because it teaches an operator to ignore the status field. Corrected in
`cb06b68f`, with two further injections.

### #427 — all three "verified pilot blockers" retracted
**merged `d83aef04`**

| claim | verdict |
|---|---|
| Template portfolios carry impossible prices | **Retracted.** The literals are real but no reachable path seeds them. The only routed seeder resolves prices from `price_history_cache` and was already live at the published commit `1dc7d8e5`. |
| CSV ingestion turns a missing price into zero | **Retracted.** That code is in `ClientOnboardingWizard`, which has **no importer**; the reachable path never writes `portfolio_holdings`. |
| `VITE_ACCESS_REQUEST_EMAIL` unset leaves every CTA inert | **Retracted.** The variable is not what makes the CTA work. |

The third is the one to be most annoyed about. The "4 empty `mailto:`" figure
came from grepping the **minified** bundle for `mailto:"`, which matches the
string-literal prefix of a template concatenation — never evidence of an empty
destination. And the correction was already written in the project memory
`project_netlify_forms_registration`, which states in terms that the variable
is not what makes the CTA work. I had the note and repeated the wrong claim
anyway.

### #428 — the posture guard now says when it could not see production
**merged `3089176b`**

Root cause of three false findings I reported this morning.
`ci.yml`'s `Tenant policy guard` job references
`secrets.SUPABASE_ACCESS_TOKEN` while declaring **no** `environment:`, and
that secret belongs to the `production` environment. It resolved to an empty
string, so both capture-refresh steps — gated on `if: env.… != ''` — were
**skipped on every run**, silently, because a skipped step is green. The guard
then reported an 8.4-day-old capture as if it described production:

| function | capture said | actually deployed |
|---|---|---|
| ai-chat | v35 | **v44** |
| market-news | v18 | **v23** |
| seed-pilot-data | v13 | **v20** |

*Why it mattered:* the reported direction is noise, but the unreported
direction is the risk — a capture taken before a bad deploy shows no drift at
all, and drift is the one thing that check exists to catch.

The guard already had an `unavailable` mechanism whose own comment says
"nothing was found" and "nothing could look" must not print the same way. It
was simply not wired to this case. It is now, and the workflow emits a warning
annotation when the refresh does not run. **No credential was moved.**

*Verification:* 10 new tests, 58 green. Non-vacuous: inverting the function
fails 9 of 58. `ci-integrity` PASS, required check names untouched.

### #429 — one autonomous release configuration
**merged `dff952f8`** — `docs/ops/autonomous-release-configuration.md`

Eleven determinations, a five-item checklist, and the limits named. Summary in
section D.

### #430 — template seeding now reports what it could not price
**open, checks green**

Measured against production: **18 of 113 template symbols cannot be priced.**
16 have no cached close at all; LRCX and ROKU are stale beyond the 10-day
window.

| template | intended weight that becomes cash |
|---|---|
| **Concentrated Value** | **23.22%** (10 of 25 positions) |
| **US Large Cap Growth** | **13.58%** (8 of 40) |
| Tech & Consumer Growth | 0.85% (1 of 35) |
| US Core Equity | 0.00% |

Leaving that weight as cash is correct. Doing it behind a `console.warn` was
not: an operator provisioning a pilot handed a client a book nearly a quarter
in cash that did not match the template's stated weights. It now raises a
toast naming the shortfall and the symbols.

The default pilot template is Tech & Consumer Growth at 0.85%, so the standard
path is not blocked.

*Deliberately not done:* no backfill of the 16 missing symbols. That is a
speculative historical price backfill against a licensed provider.

### #431 — financial reference for the recording session
**open** — `docs/handoff/video-session-financial-reference.md`

Includes the finding that **there is no pending Microsoft recommendation**
(section D).

---

## C. Acceptance results

The gate is `docs/audit/pilot-acceptance-gate.md`, reconciled in #427, not
replaced.

**Changed today:**

| row | was | now |
|---|---|---|
| F2 access request reaches us | BLOCKED | **VERIFIED DATA** — form registered, 1 real submission |
| F4 Netlify form registered | UNTESTED | **PASS (data)** — served markup rewritten by Netlify, which is the proof |

**Everything else runtime remains UNTESTED.** No row moved to PASS, because no
authenticated interaction happened. Per your own standing rule I will not
claim a runtime pass from database inspection.

**Still UNTESTED and needing a browser:** B7 weights render; C2-C4
recommendation reaches a decision; D2-D5 ACT AI answers; F1 landing renders;
F3 legal routes; E6 signup/invite end to end; plus a live template seed and a
live CSV import with a deliberately missing price.

**Deferred technical debt**, recorded, not turned into projects: A4 capture
staleness (now honest, still blind without the credential); no Deno
type-checking for Edge Functions; `chart_annotations` dead and drifted;
duplicate portfolio membership tables; `ProviderManager` with zero callers;
the 8496 TypeScript backlog; `price_history_cache.currency` NULL throughout.

---

## D. Decisions required from you

**1. The form notification, before any outreach. Not urgent otherwise.**

> **Correction, 2026-12-08.** This entry previously said there was an unread
> submission that "may be a real prospect who has been waiting ten days", and
> ranked it the day's first action. **The founder has confirmed the
> 2026-11-28 submission was their own test. There is no outstanding
> prospective customer inquiry.** Its contents were never read, exported or
> disclosed, and will not be. The urgency was mine and it was wrong: I
> inferred a waiting customer from a row count.

What remains is configuration, and it only matters before external outreach:

A stored submission emails nobody until a notification exists. The form itself
works — verified 2026-12-08: `access-request`, id `6b098cf7f6e8e9a9362fab75`,
registered 2026-11-27, `honeypot: true`, `recaptcha: false`,
`submission_count: 1`.

*Recommendation:* add the email notification before the first outreach, not
today.
*Consequence if skipped:* a real access request would be stored and silent.
*Action:* `app.netlify.com/projects/tesseract2025` → Forms → `access-request`
→ Settings & usage → Form notifications → Add notification → Email
notification → event "New form submission" → your address.

*What I could not verify:* whether a notification already exists. The Netlify
MCP surface exposes forms and submissions but not notification configuration,
so this is UNVERIFIED rather than absent. Check the page before adding a
second one.

**2. Publish the frontend, or keep the lock.**
Live is `6b170fd2dc245491eac832c3` at commit `1dc7d8e5`, **`locked: true`**.
The newest reviewable build is **`6b17fc0e83c422b69d469161`** (from #427),
ready and unpublished.
*Recommendation:* keep the lock until the commercials are finished — it is
currently the only thing guaranteeing filmed footage matches a reviewed build
— then publish.
*Reversible:* yes, Netlify rolls back to any prior deploy.
*Review it without publishing:* https://6b17fc0e83c422b69d469161--tesseract2025.netlify.app/

**3. R7 cannot film a Microsoft recommendation, because there isn't one.**
`trade_idea_portfolios` holds zero rows for the demo org; MSFT is at
`deep_research`. AAPL and NVDA are the only `ready_to_recommend` items.
*Recommendation:* take the plan's pre-authorized step 4 fallback and record in
the ledger that the reason is "none exists", not "no movement". Do not seed
one — that fabricates a decision artifact.
*Why you:* it changes what the commercial claims.

**4. The autonomous release configuration — five settings.**
Full detail in `docs/ops/autonomous-release-configuration.md`.
*The honest headline:* **nothing in that plan constrains my current identity,
because it holds `administration` on the repository.** A required check, a
branch rule and an environment reviewer list are all editable with that
permission. Only item 3 below changes that.
  1. Create environment `automation`, no reviewers, deployment branches
     restricted to `main`.
  2. Move `SUPABASE_SERVICE_ROLE_KEY` out of repository secrets into it.
     **Do this with the workflow PR, not before, or nightly ingestion loses
     its credential.**
  3. Create a fine-grained PAT (`contents`, `pull_requests`, `actions` write;
     `checks`, `statuses`, `metadata` read; **no** administration, secrets,
     environments, workflows) and give it to the session instead of the
     current credential.
  4. Keep admin on your account only.
  5. Decide the dry-run credential: one gated `CREATE ROLE` for a
     least-privilege reader (**recommended**), or keep approving dry runs.
*What it removes:* dry-run approvals, and it consolidates migration approvals
into one per release train. **Ordinary additive migrations still need your
approval and no available configuration changes that.**

**5. `VITE_ACCESS_REQUEST_EMAIL` — optional, not a blocker.**
It only fills a mailto fallback shown inside the failure box. Set it if you
want that fallback; the CTA works either way.

---

## E. Release status

| | |
|---|---|
| Current `main` | `dff952f8` (after #429); #430 and #431 open with green checks |
| Published frontend | deploy `6b170fd2dc245491eac832c3`, commit `1dc7d8e5`, **locked** |
| Newest ready build, unpublished | `6b17fc0e83c422b69d469161` (from #427) |
| Rollback target | the currently live locked deploy, unchanged all day |
| Edge Functions | `ai-chat` **v44**, `market-news` v23, `seed-pilot-data` v20 |
| Pending migrations | none. No migration was prepared or applied today |
| Outstanding approvals | the five settings in D4 |

**Merged is not deployed.** The published frontend still predates the
onboarding corrections. Nothing merged today is live.

---

## F. Commercial status

- **Video session dependencies supplied** in #431: verified Global Equity Core
  baseline ($250,001,554.45 over 59 positions, with the double-counting trap
  named), the corrected split rows, the valuation-basis vocabulary, and the
  MSFT finding.
- **Contact CTA:** functional. Needs the notification in D1.
- **Website video integration:** not started. The four films already have
  master, web, poster, SRT and VTT in the video repo's `output/deliver/`, so
  the remaining work is placement in the public site, which depends on D2.
- **Recording environment:** 5190 serves `C:/dev/Tesseract_v2`, which was on
  an unmerged branch during captures. Low practical risk, now merged; the tree
  should return to `main` once the capture sequence is idle. I did not switch
  it mid-capture.

---

## G. Business readiness

Not produced today. P0 and P1 work filled the day and I would rather hand you
five verified corrections than five documents written against a product whose
runtime behaviour is still unverified. The pilot onboarding package, sales
playbook, success framework and readiness checklist remain outstanding, and
they will be better written after the runtime rows in section C are cleared.

---

## H. Tomorrow's five priorities

*Revised 2026-12-08 after the access-request item was closed and #430/#431
merged.*

1. **Clear the runtime acceptance rows** with an authenticated session —
   B7, C2-C4, F1, F3, plus a live template seed and a CSV with a missing
   price. Still the only remaining pilot blocker.
2. **Apply the release configuration checklist** in
   `docs/ops/release-configuration-checklist.md`. Step 3 is the only one that
   creates a boundary; the rest is preparation.
3. **Publish the frontend** once filming is done, then verify the served
   bundle carries the upload and Trade Lab corrections.
4. **Generate the TypeScript diagnostic baseline and wire the new-diagnostic
   guard into CI** — step 2 of the mechanism in #436, which needs a full `tsc`
   run and so needs the local machine free.
5. **Decide the dry-run database credential** (checklist step 5): a gated
   `CREATE ROLE` for a least-privilege reader, or keep approving dry runs.

**Closed, no longer a priority:** the 2026-11-28 form submission was the
founder's own test. Not a waiting customer, and ranking it first was my error.

---

## What I did not touch

No credential moved. No permission, branch protection or environment
protection changed. No database role created. No migration prepared or
applied. No production write of any kind — every production access today was
read-only, verified by `select current_setting('transaction_read_only')`
returning `on`. No other organization's data read or modified. No global
cleanup. No price backfill. No paid service. No external publication. The
video repository was not modified.

One stray untracked file, `e --short HEAD`, sits in the primary worktree from
a malformed command predating today. Left alone rather than deleted.
