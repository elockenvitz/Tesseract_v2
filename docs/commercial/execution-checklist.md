# Commercial MVP execution checklist

Live state of the approved commercial-readiness and pilot-readiness backlog.
Updated as work lands. One row per task; evidence is a command, a PR, or a
measured figure, never "verified".

Session of 2026-12-15 / overnight 16 Dec. Last updated after PR #623.

---

## Legend

| Status | Meaning |
|---|---|
| `DONE` | Complete and verified against a running system |
| `DEPLOY` | Complete, merged, awaiting a deploy to be observable |
| `UNVERIF` | Implemented and merged, not yet verified on the deployed app |
| `WIP` | In progress now |
| `BLOCKED` | Needs the founder, or needs something outside this session's authority |
| `TODO` | Approved, not started |

---

## A. Valuation consistency (P0)

| # | Task | Status | Evidence |
|---|---|---|---|
| A1 | One case-resolution contract, shared src + Deno | `DONE` | PR #606 → `77997c4d`. `src/lib/valuation/case-resolution.ts` + `supabase/functions/_shared/valuation-cases.ts` |
| A2 | Mirror test pinning the two copies | `DONE` | `valuation-mirror.test.ts`, 34 tests. 4 injections caught by name; 2 initially PASSED and exposed real holes (no tied-timestamp fixture, no fixture near the tolerance line) |
| A3 | Never blend probabilities across analysts | `DONE` | Injection 1 (edge copy blends) → 10 tests fail by name |
| A4 | Never call a coverage case a firm target | `DONE` | `firm_established` documented unreachable; injection 4 → 9 fail. DOM check on 3 assets: `firm target`/`firm view`/`the firm's` ABSENT |
| A5 | Preserve superseded cases and attribution | `DONE` | `superseded[]` on the contract; header shows "1 other analyst on record" |
| A6 | Asset Page verified on the deployed app | `DONE` | AMZN `$278 +10.9%`, GOOGL `$280 +6.5%`, NVDA `$160 +33.8%`, all "coverage view, weighted across 3 cases" |
| A7 | ACT AI verified on the deployed function | `DONE` | ai-chat v8. AMZN went from refusing at 125% of weight to "278.25 … the current coverage case … Another Bear mark is on record and superseded … It is not in the 278.25" |
| A8 | NVDA control did not move | `DONE` | `$160 / +33.8% / 3 cases`, no other-analyst line, before and after |
| A9 | Cost measured, not assumed | `DONE` | `ai_usage_log`: input 6,009→7,902 (+31.5%), cost $0.04553→$0.04954 (+8.8%), latency 9,328→7,283 ms (2.0 s FASTER), no truncation |
| A10 | **Superseded author has no NAME** | `TODO` | ACT AI said "I can't name either author from what I have". `case_resolution` carries `author_user_id` (a UUID) only. The header has the same limit. Attribution is preserved but not legible |
| A11 | Dashboard signals + Lists use the contract | `TODO` | Neither surface was touched. The SQL census showed only AMZN/GOOGL diverge, so no wrong number is expected — but this is unchecked, not proven |
| A12 | Contextual Asset Workspace | `DONE` | Inspected: already resolves through `selectPublishedTarget` with coverage authority, refuses to blend an unweighted ladder, and treats a FAILED coverage read as "we do not know" rather than "nobody covers this". No change needed |

---

## B. ANT / asset registration (P0)

| # | Task | Status | Evidence |
|---|---|---|---|
| B1 | Audit every writer to `assets` | `DONE` | Repo-wide: **no `src` code inserts into the table**. The 3 `.from('assets')` hits are the storage BUCKET of the same name. Only writer is `scripts/staging/seed-staging.mjs` (service_role, staging) |
| B2 | Audit the authenticated INSERT policy on production | `DONE` | SELECT `USING(true)`; INSERT `WITH CHECK (auth.uid()=created_by)`; UPDATE/DELETE on `created_by` — all to `authenticated`. Grants are **column-level**: `has_table_privilege(INSERT)` reads FALSE while `has_any_column_privilege` reads TRUE, on **22 of 34 columns** including `identity_source`, `lifecycle_status`, `current_price` |
| B3 | Close the bypass | `DONE` (staging) | PR #608 → `32056a16`, **APPLIED to staging** 2026-12-16 (dry run 49713462783, apply 49713711055). Before-state read first, so the after is checked against something: INSERT/UPDATE/DELETE all **false** (were true), **3 write policies → 0**, SELECT policy `Users can read all assets` **alive**, both blank-classification constraints **present**, the 1 blank row normalised, `sector`'s `''::text` DEFAULT dropped, RPC intact, 39 rows unchanged. **Staging's policy names are NOT production's** -- that is exactly the case the first draft got wrong, where a name-based DROP IF EXISTS applied green having dropped nothing. Production NOT authorised |
| B4 | Prove nothing legitimate breaks | `DONE` | Production census: 912 rows, all `yahoo_chart_v8:*`, 406 service_role + 506 from one 2025 account, **0 provisional rows** |
| B5 | Regression suite, red before / green after | `DONE` | `npm run test:migration-assets-write-surface` 9/9; `--inject` 14/14, five injections by name |
| B6 | Empty sector is not a classification | `DONE` | `UPDATE … SET sector = NULL WHERE sector = ''` + `CHECK (sector <> '')`, both columns |
| B7 | Rate limits, concurrency, idempotency | `TODO` | Deliberately excluded from #608 and recorded as excluded in its body |
| B8 | Bare-symbol uniqueness limitation | `DONE` (documented) | PR #613. `assets_symbol_key` is `UNIQUE (symbol)`, non-partial; the ISIN/MIC and FIGI keys are PARTIAL so they do not constrain a provisional row. Recommended mitigation: return the existing row's identity on conflict so the client can ask. Advises AGAINST `UNIQUE (symbol, exchange)` — 406 production rows need a backfill |
| B9 | Provisional rows must not pollute other orgs | `TODO` | Production has 0 provisional rows, so there is no live exposure. The visibility model itself is unaddressed |
| B10 | No financial calculation on an unverified identity | `TODO` | Not audited |
| B11 | EODHD discovery within current entitlement | `TODO` | Not investigated this session |

### A11: Lists and the dashboard were 65 points wrong on the filming asset

`useBatchedTargets` selected `asset_id, price, is_official, updated_at`, ordered
by `updated_at` and took ONE row per asset. A row of `analyst_price_targets` is
one SCENARIO of a ladder, so the list published a scenario as the view. All
three rows of each ladder were written the same day, so the order tied and the
winner was whatever Postgres returned first.

Measured from the PM seat, before and after PR #611:

| | Before | After | Weighted value | Row it had picked |
|---|---|---|---|---|
| **NVDA** | **$85.00 (−28.7%)** | **$159.50 (+33.8%)** | 159.50 | **Bear** |
| **MSFT** | **$620.00 (+46.8%)** | **$506.00 (+19.8%)** | 506.00 | **Bull** |
| **UNH** | **$470.00 (+39.2%)** | **$365.50 (+8.2%)** | 365.50 | **Bull** |
| PG | $165.00 (−4.0%) | $166.50 (−3.1%) | 166.50 | Base |
| META (control) | $720.00 (+9.5%) | $720.00 — unmoved | 720.00 | Base |

NVDA is the asset the recording package designates as the SAFE one to film,
precisely because the Asset Page and ACT AI were verified to agree on it. Two
of the five looked right, which is why it survived review. The dashboard
embeds the same component, so one defect, two surfaces, one fix.

Four injections caught by name. The first PERSISTED through `git checkout --`
because the test file was untracked; caught by grepping for the marker.

### A14: I shipped the same defect class I had just fixed

#609 added a Weight column reading `portfolio_holdings_positions.weight_pct`
directly, on the reasoning that a stored figure is the traceable one. It is
traceable, and it was still wrong: it is a THIRD source for a number two
surfaces already agreed on. Caught on the deployed app, not in review.

| Source | MSFT |
|---|---|
| `weight_pct`, as stored | **9.00%** |
| that snapshot's own `market_value / total_market_value` | **9.38%** |
| `largestWeightByAsset`, which Lists, Research and Ideas use | **9.32%** |

The stored weights are round numbers (9, 7.5, 7) summing to 96.00 -- seeded,
not computed. Video 4 shows both surfaces.

PR #615 puts All Assets on the canonical helper. **Verified on the deployed
app**: MSFT 9.0% → **9.3%**, AAPL 7.5% → **7.8%**, and NVDA now reads
**7.2% on All Assets and 7.2% in the Asset Page header**. Two fewer requests,
and a shared cache entry with every other surface asking the same question.

The first test compared two helpers to each other, neither used by the hook --
it would have stayed green through a revert. The reduction was extracted to
`presenceFrom` so the test covers the code the page runs. Of three injections,
the zero-weight guard one **PASSED** first: no fixture had a zero-weight book,
so a sold-out line would have read "Yes" in the Held column.

### The two migration defects the suite caught

Both found by RUNNING it, not by reading it:

1. Policies were dropped **by production's names**; the fixture names them
   differently, so `IF EXISTS` made it a **silent no-op** — the migration
   applied green having dropped nothing.
2. The blank-string DEFAULT was cleared on `sector` but **not `industry`**, so
   the new CHECK rejected **every insert including `register_research_subject`'s
   own**. That reproduces the original user incident by another route.

---

## C. ACT AI commercial readiness (P0/P1)

| # | Task | Status | Evidence |
|---|---|---|---|
| C1 | Token budget starvation fixed | `DONE` | Prior session: +1.6% cost, 435 ms faster |
| C2 | Valuation consistency in ACT AI | `DONE` | A7 above |
| C3 | Demonstration conversations 1–8 | `WIP` | 1 verified live this session (valuation + current price, on AMZN). ~26 requests remain this month |
| C4 | Author names in `case_resolution` | `TODO` | = A10 |
| C5 | Presentation review on rendered output | `TODO` | |

---

## D. Lists and All Assets (P1)

| # | Task | Status | Evidence |
|---|---|---|---|
| D1 | All Assets: held status + portfolio weights | `UNVERIF` | PR #609 → `da4804cb`. Two columns through `renderExtraCell`; no table change needed. Not yet looked at on the deployed app |
| D2 | All Assets: default-column preset that reaches a reader | `UNVERIF` | PR #609. The surface passed **no `columnPreset`**, so version was null on both sides of `mergeSavedColumns` → stored layout won in full → **no `DEFAULT_COLUMNS` change could reach any existing user** |
| D3 | Preserve existing customisation | `UNVERIF` | Three-way merge; tests prove a chosen width and a deliberate hide both survive the bump |
| D4 | Useful default sort | `UNVERIF` | `initialSortBy="weight"` desc. Was `updated_at`, which read "19h ago" on every row |
| D5 | No blank columns exposed | `UNVERIF` | `RENDERABLE` + `assertPresetIsRenderable`. 19 of ~40 declared columns render |
| D6 | Holdings collapse avoided | `UNVERIF` | Latest snapshot per portfolio; weights never summed across books |
| D7 | Asset Page access preserved | `DONE` | `OPEN_COLUMN` untouched |
| D8 | Missing cell renderers implemented | `TODO` | `price_target`, `upside`, `rating`, `market_cap`, fundamentals. Separate change by design |
| D9 | Lists pass | `DONE` | PR #611. The valuation defect above, plus a permanently-zero "0 collaborative" dropped from the header. Reviewed the deployed surface from the PM seat first, as the brief asked |
| D10 | Verify on the deployed app from the PM seat | `TODO` | After #609 deploys |

---

## E. Asset Page finishing (P1)

| # | Task | Status | Evidence |
|---|---|---|---|
| E1 | Assess whether it is already presentable | `TODO` | |

---

## F. Commercial video package (P1)

| # | Task | Status | Evidence |
|---|---|---|---|
| F1 | Package corrected against the deployed app | `DONE` | PR #607 → `0856b636`; **re-verified** in PR #617 |
| F7 | **Re-verification after the valuation fixes** | `DONE` | PR #617. Two findings change what to film. (1) NVDA -- the asset the package designates as SAFE -- read **$85.00 / −28.7%** in Lists until #611, beside an Asset Page saying +33.8%; the list is on screen in Videos 1, 2 and 4, so **do not record from a build earlier than `875bd409`**. (2) **AMZN went from banned to the best record for the disagreement scene**: ACT AI now names both analysts, keeps 278.25, and distinguishes two Bears that agree on price and disagree on the risk. Also replaced the pinned "+27.4% against a 125.18 close", which goes stale daily, with the live reading and an instruction to narrate the sub-label |
| F2 | NVDA replaces AMZN/GOOGL | `DONE` | Video 4 retitled "The coverage case, not the best case"; a blockquote forbids filming AMZN/GOOGL |
| F3 | Blockers cleared | `DONE` | #600 cleared with the measured header; Video 1's #602 and Video 5's ANT blocker cleared |
| F4 | Recording order requires both ANT migrations | `DONE` | |
| F5 | Capture actual footage | `BLOCKED` | **Entering a password to authenticate is prohibited.** Filming from the analyst/CIO seats needs the founder to sign in |

---

## G. Authenticated security acceptance (P0)

| # | Task | Status | Evidence |
|---|---|---|---|
| G1 | coverage_admin org-scoped authority | `TODO` | Shipped to staging; authenticated acceptance not run |
| G2 | Holdings / trade authorization matrix | `TODO` | |
| G3 | AI + registration authorization | `TODO` | |

---

## H. Financial correctness (P0)

| # | Task | Status | Evidence |
|---|---|---|---|
| H1 | NOW / BKNG corporate actions | `DONE` (prepared) | PR #621. **`corporate_actions` exists on production and holds ZERO rows** -- the infrastructure for authoritative records with no record of any corporate action. That is the blocker, and adjusting a basis without one is fabricating financial history. **BKNG needs NOTHING**: one basis value, 199.4000, zero rows otherwise -- carrying it as outstanding was wrong. **NOW** is 33 rows at 815.70 across 28 orgs, blocked on one verified `corporate_actions` row. The other nine symbols must NOT be screened by magnitude: the high/low ratio runs 6.12 → 1.26 with no break, and AAPL carries SEVEN distinct basis values |
| H2 | Production sector remediation tiers | `DONE` (prepared) | PR #623. **The Tier 1 SQL would have ABORTED on production.** One `V` position row carries `sector = NULL`; the UPDATE guard skips it (`NULL is not distinct from 'Consumer Staples'` is false) while the assertion flags it (`NULL is distinct from 'Financials'` is true), so the transaction raises and none of the 13 corrections lands. Found by running the plan's own guards as READS. Fixed with `or p.sector is null`. Scope: of 119 rows, 112 already correct, 6 to update, 1 the NULL. Tier 2 verified clear of the same trap and needs no second-copy update |

---

## I. Performance (P1)

| # | Task | Status | Evidence |
|---|---|---|---|
| I1 | Request coalescing | `DONE` | Prior session, 8x→1x |
| I2 | PR #585 progressive paint | `BLOCKED` | Measured to buy **nothing**: chrome already painted at 1.2 s. Still open |
| I3 | Bundle / route splitting | `TODO` | |

---

## J. Production release preparation (P0)

| # | Task | Status | Evidence |
|---|---|---|---|
| J1 | Isolated ANT remediation plan | `DONE` | PR #613, `docs/security/ant-production-remediation-plan.md`. **Splits into two releases** on the finding that production's frontend has NO registration UI (`src/lib/asset-discovery/` is staging-only, `origin/main` has none): Release A closes the escalation and breaks nothing but helps the user not at all; Release B is their actual fix and depends on A. Release A is genuinely isolated — none of the other 13 unapplied migrations is required |
| J2 | Isolated security remediation | `TODO` | |
| J3 | Financial data remediation | `TODO` | = H1, H2 |
| J4 | Coordinated MVP release manifest | `TODO` | |

---

## K. Pilot onboarding docs

| # | Task | Status | Evidence |
|---|---|---|---|
| K1 | Onboarding guide | `DONE` | PR #618, `docs/commercial/pilot-onboarding.md`. Seven acceptance criteria for a ~90 minute first session; coverage assignment placed THIRD because it is what makes every later surface non-empty. Names the limitations before a prospect finds them: EODHD is per-USER, holdings.price is COST, approving AUTO-EXECUTES |

---

## Standing constraints

- **No production changes.** Production is read-only through MCP; verified by
  one read, `current_setting('transaction_read_only')` = `on`. Never by
  attempting a write.
- **No new spending**, no AI budget increase.
- **A credential must never enter the transcript.**
- Entering a password to authenticate is prohibited, which is what blocks F5.
- Merges go to `staging` via a PR with required checks. A merge to `staging`
  deploys **no** edge function — that needs a touch to
  `.github/deploy-staging-functions.request`.

## Adjacent problems

### Found tonight, fixed as separate changes

- **A deploy under an open tab crashed the app.** PR #622 → `fa1b34de`.
  Observed during this session's own merges: a lazy chunk 404s when a deploy
  rewrites its hash, and the boundary rendered "Oops! Something went wrong.
  We encountered an unexpected error." It is the most PREDICTABLE crash the
  product has -- every user with a tab open, every time we ship, during the
  working day. Now recognised, reloaded once, and failing to a message that
  names the cause. The reload is one-shot per tab and FAILS CLOSED when
  storage throws, because an unguarded reload turns one crash into an infinite
  refresh. Four injections by name.

### Found tonight, NOT fixed

- ~~**Global search** renders its error state on load.~~ **RETRACTED, and it
  was mine.** `GlobalSearch` mounts all three state panels at once and hides
  the inactive ones with `opacity-0` rather than unmounting them.
  `document.body.innerText` reports text inside an `opacity-0` element, so
  every page read all session appeared to contain "Search is unavailable
  right now". Checked properly -- `checkVisibility({opacityProperty: true})`,
  hit-testing with `elementFromPoint`, and whether the dropdown was open at
  all -- **all three say zero visible, and the dropdown was closed.** There is
  no defect here. `innerText` is not a visibility oracle, and I used it as one.
- **`selectCurrentLadders` picks the superseding row per scenario with no
  author restriction**, so a ladder COULD mix two analysts. No staging asset
  triggers it today -- verified by SQL, and the query proven non-vacuous.
- **The same one-arbitrary-row pattern** is inlined in `usePortfolioLenses`,
  `useGlobalDecisionEngine`, `useDecisionEngine`, `useTodayEnrichment` and
  `useSignalCards`. `useSignalCards` selects only `asset_id` (safe);
  `useTodayEnrichment` uses `selectCurrentLadders` (whole ladder);
  `usePortfolioLenses` selects the ladder but NO `probability`. Not audited to
  completion.
- **NVDA's Overview** says nobody has rated it and nobody has written what the
  company does; the price line reads "Delivery unstated". All three are on
  camera in Video 4.
- **Seven older PRs** (#550, #552-#556, #585) are all failing or conflicting
  against the now much-advanced staging branch. Stale, not quick wins.
