# Runtime acceptance gate

Status as of 2026-12-08. **No row may be marked PASS from database inspection
alone.** A PASS requires an observation of the running product.

Legend: **PASS** observed in the running product · **UNTESTED** not yet observed
· **BLOCKED** cannot be observed until a listed dependency clears · **VERIFIED
(data)** the underlying records were checked read-only, which is *not* a PASS.

---

## A. Deployment and build state

| # | Item | Status | Evidence |
|---|---|---|---|
| A1 | Published frontend is the reviewed build | VERIFIED (data) | `index-CuHQlfQo.js`, deploy `6b170fd2`, no non-test `src/` change since `1dc7d8e5` |
| A2 | Production lock intact | VERIFIED (data) | no `src/` publish between review and now |
| A3 | ai-chat deployed at the pricing fix | VERIFIED (data) | v44 ACTIVE, CI entrypoint, `loadAssetPrice` x4, `describeAssetPrice` x4, zero live `Current Price` emission |
| A4 | Five required CI checks green on main | PASS | run at tip: Unit tests, Card layout, Type check (cards), Invite entry, static all SUCCESS |
| A5 | Split correction applied atomically | PASS | release run 47959069651, `20261207230000 committed`, independent read `1 of 1` |
| A6 | Valuation authority present in the live bundle | VERIFIED (data) | `stored_close` x8, `legacy_asset_column` x2, `severely_stale` x6, `book_mark` x12 |

## B. Financial correctness, demo org

| # | Item | Status | Evidence |
|---|---|---|---|
| B1 | NOW restated, carrying value preserved | VERIFIED (data) | 12,630 @ 188.46 x2 and 92,860 @ 188.46; values 2,380,249.80 / 17,500,395.60 unchanged |
| B2 | BKNG restated, carrying value preserved | VERIFIED (data) | 13,650 @ 199.40 x2; 2,721,810.00 unchanged |
| B3 | `cost` moved with `price` | VERIFIED (data) | cost totals identical to value totals on all five rows |
| B4 | Other tenants untouched | VERIFIED (data) | NOW still 36 rows / 29 orgs; 33 rows at 815.70 in 28 other orgs |
| B5 | Both stale Workbench drafts gone | VERIFIED (data) | 0 of 2 remaining |
| B6 | Every demo carrying mark is a level the series printed | VERIFIED (data) | NOW 188.46 (23 rows), ORCL 214.70 (6), NKE 76.20 (7); all other demo marks below market |
| B7 | Portfolio weights render correctly | UNTESTED | needs the running product |
| B8 | Trade Lab pro-forma table arithmetic | UNTESTED | film R6; verify every weight, `Sim $`, shares, deltas, CASH_USD, book total |
| B9 | Trade Lab portfolio impact | UNTESTED | film R7; sector %, Top 5, Top 10, largest position, cash delta |
| B10 | Outcomes chart `Now` figure | UNTESTED | avoid rows whose note asserts a price-derived outcome |

## C. Core investment workflow

| # | Item | Status | Evidence |
|---|---|---|---|
| C1 | Genuine MSFT recommendation exists end to end | VERIFIED (data) | `88758ddc`, 4.5999% `delta_weight`, analyst to PM, `pending` |
| C2 | PM inbox shows the recommendation with reasoning | **PASS** | observed 2026-12-11 on production `6b170fd2`, signed in. "What deserves attention" renders "David Mitchell recommends you add MSFT in Global Equity Core", 4.6% proposed weight, Global Equity Core, Add, "Waiting 11 days", the analyst's own reasoning ("Adding on the capex timing, not on a higher terminal value. The base case moved from 540 to 505 ...") and "Open the decision". Matches C1's `88758ddc` / 4.5999% |
| C3 | Approve / Reject / Defer trio present | PARTLY: code and data verified, runtime NOT observed | the trio exists in `AttentionCard.tsx` gated on `attention_type === 'decision_required'`, with Approve primary / Reject secondary / Defer tertiary, a two-step arm so a stray Reject cannot commit an armed Approve, and Defer deliberately personal. Produced only from `trade_queue_items.status = 'deciding'` (and `asset_list_suggestions`), same org, caller has not already voted. MEASURED 2026-12-11: **9 qualifying items in the Tesseract org, 0 already voted**, so it should render. NOT clicked: the feed card routes to "Open the decision" rather than inlining the trio, and a page load in this app can write (opening Trade Lab auto-creates a simulation), so following it is not a read-only observation. Needs one authorized click |
| C4 | Recommendation reaches Trade Lab | UNTESTED | |
| C5 | Research editor writes and persists | UNTESTED | |
| C6 | Asset workspace Research tab scrolls | UNTESTED | |
| C7 | Quarterly thesis review | UNTESTED | |
| C8 | Decision chain records four linked records | UNTESTED | |
| C9 | Navigation drawer and work view | UNTESTED | |
| C10 | Global search returns a known row | UNTESTED | known unreliable in UI, RPC returns the row |

## D. ACT AI

| # | Item | Status | Evidence |
|---|---|---|---|
| D1 | Deployed source carries the price fix | VERIFIED (data) | see A3 |
| D2 | Answer states price with provenance, not a bare figure | UNTESTED | one paid request, first turn in a fresh panel |
| D3 | No fabricated `Current Price:` line | UNTESTED | |
| D4 | Second-largest-position query names the right holding | UNTESTED | previously wrong under the carrying basis |
| D5 | Thinking-block replay does not hard-fail | UNTESTED | F-020; first turn in a fresh panel avoids it |

## E. Tenancy and access

| # | Item | Status | Evidence |
|---|---|---|---|
| E1 | Cross-org read denied | VERIFIED (data) | DB suites in `supabase/tests/*.sql` |
| E2 | Removed-member read denied | VERIFIED (data) | same |
| E3 | Security posture guard green | PASS | `static` SUCCESS at main tip |
| E4 | Policy capture fresh | PASS | captured 2026-12-07, 305 tables / 983 policies |
| E5 | Edge authz registry complete | VERIFIED (data) | 14 entries, every one with an auth class |
| E6 | Signup / invite flow end to end | UNTESTED | signup is open and unverified and dead-ends |

## F. Commercial site

| # | Item | Status | Evidence |
|---|---|---|---|
| F1 | Landing page renders | UNTESTED | |
| F2 | Access request reaches us | **VERIFIED DATA** | Netlify form `access-request` (`6b098cf7f6e8e9a9362fab75`) registered 2026-11-27, all 7 declared fields, honeypot on, **`submission_count: 1`**, last submission 2026-11-28T17:37:54Z. Not a runtime PASS: no browser click verified since. |
| F3 | Legal routes reachable | UNTESTED | a new public route renders invisibly; jsdom cannot see it |
| F4 | Netlify form registered | **PASS (data)** | `/forms/access-request.html` serves 200 live and its tag reads `<form hidden method='post' name='access-request'>`. Netlify consumes `data-netlify`/`netlify-honeypot` and adds `method='post'` only for a form it registered, so the rewrite IS the proof. Source still carries `data-netlify="true"`. Parity test green (5 tests). POST probes: no `form-name` 404, unknown `form-name` 404, so no submission was created by this check. |

---

## Verified pilot blockers

**None of the three previously listed here survived verification.** All three
were retracted on 2026-12-08 for the reasons below. They are kept, struck
through, because each was reported to the founder as a blocker and the
correction matters more than a tidy list.

1. ~~**Template portfolios carry impossible prices.**~~ **RETRACTED.** The
   literals in `src/lib/pilot/template-portfolios.ts` are real (NVDA 875.30,
   DECK 895.20, NFLX 780.20, NOW 815.70, and the rest, each above that
   symbol's observed series high), but no reachable path seeds them. The only
   routed template seeder is `OpsClientsPage`, which calls
   `deriveTemplatePositions` and resolves every price from
   `price_history_cache`. That correction was already live at the published
   commit `1dc7d8e5`. The literals are dead input retained only as a
   last-resort synthetic basis, and `every-seeding-path-derives-shares.test.ts`
   gates against a new consumer reading them as share counts.
2. ~~**CSV ingestion turns a missing price into zero.**~~ **RETRACTED.** That
   code is in `ClientOnboardingWizard`, which has **no importer**:
   `src/components/ProtectedRoute.tsx:10` records its removal, and none of its
   strings appear in any chunk of the built bundle. The reachable upload path
   is `HoldingsUploadPanel` -> `useHoldingsUpload`, which writes
   `portfolio_holdings_snapshots` and `portfolio_holdings_positions` (nullable
   `price`) and never `portfolio_holdings`. A sweep of `src/` confirms the only
   mutating `portfolio_holdings` sites are that dead wizard and
   `accepted-trade-service`. **No pilot could have acquired a zero-cost holding
   through a CSV import.** The genuine live defects on that path were narrower
   (an unvaluable file logged `success`, and a snapshot total that counted an
   absent market value as zero) and are fixed in PR #426.
3. ~~**`VITE_ACCESS_REQUEST_EMAIL` unset, so every commercial CTA is inert.**~~
   **RETRACTED, twice over.** The variable is not what makes the CTA work:
   `access-request-contract.ts` defaults to `mode: 'inline'`, which posts to
   Netlify Forms and "needs nothing configured". The variable only fills a
   mailto fallback shown inside the failure box. The "4 empty `mailto:`" figure
   came from grepping the minified bundle for `mailto:"`, which matches the
   string-literal prefix of a template concatenation; it was never evidence of
   an empty destination. See F2 and F4: the form is registered and has a real
   submission. `project_netlify_forms_registration` had already recorded this
   correction before it was repeated.

### The one real gap in that chain

A stored submission **emails nobody** until a notification is added under
Netlify -> Forms -> Notifications. Needed before external outreach; not a
launch blocker for the application.

The single stored submission, 2026-11-28, is the **founder's own test** --
confirmed by them on 2026-12-08. It is the evidence that the POST path works
end to end, not an outstanding inquiry. There is no waiting prospective
customer. Its contents were never read, exported or disclosed.

An earlier version of this file, and my report of it, treated that row as a
possible real prospect waiting ten days and made it the first founder action.
That urgency was inferred from a row count and was wrong.

**UNVERIFIED, not absent:** whether a form notification already exists. The
Netlify MCP surface exposes forms and submissions but not notification
configuration, so this cannot be read from here.

## Suspected, not established

- `price_history_cache.currency` and `price_basis` are NULL on all 51,740 rows,
  so no surface can state an adjustment basis even where it states freshness.
- Marginal marks slightly above the observed high (CRM 272.30 vs 266.23, TEAM
  238.50 vs 227.61) may be real marks predating the 2025-08 series window.
  Unknown, not defects.
- Market-data entitlement for pilot users is per-user, not per-org; whether a
  new pilot member can resolve prices at all is unverified.

## Deferred technical debt

- No Deno type-checking for any Edge Function.
- `chart_annotations` is dead and drifted; its hook has zero callers.
- Duplicate portfolio membership tables block recommendation submission for two
  pairs.
- `ProviderManager` in `src/lib/market-data` has zero callers.
- **`security-posture-guard` A4 compares against a committed capture, not live
  deployment state.** `docs/audit/baselines/security-posture-capture.json` is
  read at `scripts/security-posture-guard.mjs:122`, and its freshness
  tolerance is `maxCaptureAgeDays ?? 10` (line 370). Inside that window a
  deploy can land and make every A4 finding wrong. Measured 2026-12-08 with a
  capture 8.4 days old, so NOT flagged stale:

  | function | capture | live (Management API) |
  |---|---|---|
  | ai-chat | v35 | v44 |
  | market-news | v18 | v23 |
  | seed-pilot-data | v13 | v20 |

  All three A4 "committed source is NEWER than the deployed build" findings
  were artifacts of the capture's age; each function had since been deployed
  past its committed source. The guard's own header states the principle
  correctly ("a stale capture does not speak for production") but a 10-day
  window is far longer than the deploy cadence: ai-chat moved nine versions
  inside it.

  The reported direction is noise. The unreported direction is the risk: A4
  cannot see any deployment newer than the capture, so it is blind to real
  drift occurring after a capture, which is the failure mode it exists to
  catch. Deployment status must therefore be read live, not from a snapshot.

  Deferred as infrastructure work, not fixed here. Do NOT resolve this by
  refreshing the capture: that clears the symptom for ten days and leaves the
  gate just as blind. `Tenant policy guard` is not a required check, so this
  does not block main. Verified live deployment status and committed capture
  status are distinct and must stay labelled as such in any report.

---

## Observed in the running product, 2026-12-11

Production `tesseract2025.netlify.app`, deploy `6b170fd2` -- still the locked
2026-12-07 build, unchanged. Signed in under an existing session. **No writes:
nothing submitted, no decision acted on, no irreversible control clicked.**

### What a demo looks like today

The dashboard renders properly for a signed-in user. "What deserves
attention" carries a real decision (C2 above) and the feed carries trade
ideas with author, portfolio, stage, urgency, reasoning and a three-month
price sparkline. The core recommendation workflow is demonstrable.

### The one thing that would undercut a recording

**Every price on the feed is seven days old**, labelled honestly with its
date:

| Card | Price | As of |
|---|---|---|
| ADD MSFT | $450.00 | Dec 4 |
| GOOGL case vs price | $285.39 | Dec 4 |
| AAPL case vs price | $345.87 | Dec 4 |
| AMZN target reached | $254.52 | Dec 4 |

The labelling is the product working correctly; the data behind it is stale
because daily ingestion failed four nights running. Cause, merged fix and the
authorized trigger are in `docs/ops/market-data-readiness-2026-12-11.md`.
**A demo recorded before that run shows week-old prices.**

### Adjacent, found while observing, NOT fixed

1. **Three bold zeros on the capture bands.** `CaptureActionBands.tsx:138`
   renders `{band.count !== null && ...}`, so a count of `0` prints a literal
   "0" beside Pipeline, Prompts and Recommend, and line 130 announces "0
   awaiting a decision" to a screen reader. The `null` case already means
   "render no number" and is used for "all thoughts".

   **The number is correct** -- `pendingRecommendationCount` is the user's own
   OUTBOUND recommendations awaiting a PM, and the inbound MSFT decision is a
   different thing. So this is presentation, not arithmetic.

   Worth raising only because this codebase already states the opposite rule
   for the same phrase, in `IdeasWorkspace.tsx:512`: *"say so by saying
   nothing, not by printing '0 awaiting a decision'"*, and guards it on line
   523. Two components, two choices, one of them documented. Which is right is
   a product call, so it is recorded rather than changed: three bold zeros
   next to a full feed read as an empty product on a recording.

2. **A corporate action on a researched-but-unheld name is invisible.** The
   freshness check only asserts over held symbols. A name you cover or have
   an open recommendation on gets its price fetched but never freshness
   checked, so a stale price can reach a conviction card with nothing
   flagging it. See founder decision 24.
