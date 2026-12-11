# Release readiness, measured 2026-12-11

**Publishing is not a small step any more. 269 commits and 120 merged pull
requests sit between production and `main`, and five migrations are
unapplied.** The order you do those two things in matters.

Nothing here has been applied, deployed or unlocked. Every figure is a read.

---

## 1. What production is running

| | |
|---|---|
| Site | `tesseract2025.netlify.app` |
| Live deploy | `6b170fd2dc245491eac832c3` |
| Commit | `1dc7d8e5` (PR #420) |
| Published | **2026-12-07 22:36 UTC** |
| `locked` | **true** |

Locked means merging to `main` does not change what a user sees. That has
been true for four days and it is why the product on screen is older than the
work in the repository.

## 2. The size of the gap

| | |
|---|---|
| Commits on `main` since the live deploy | **269** |
| Merged pull requests in that range | **120** |
| `src/` files changed | **143** |
| Line change under `src/` | +10,477 / -15,068 |

The net reduction is expected: a large part of that range is dead-file
removal. It is still 143 files of user-facing change that no user has seen.

**This is not a routine publish.** A hundred and twenty pull requests landing
at once is the kind of release where, if something breaks, the first question
is which of the hundred and twenty did it. That is worth knowing before you
click publish, not after.

## 3. Five migrations are unapplied, and I verified it against production

Not from the migration ledger, which can disagree with the database, but by
asking production whether each object exists:

| Migration | Creates | Exists in production |
|---|---|---|
| `20261207230000_demo_split_basis_correction` | data correction | n/a |
| `20261210120000_calendar_oauth_state` | `calendar_oauth_states`, `consume_calendar_oauth_state` | **no** |
| `20261211170000_accepted_trade_price_provenance` | index | **no** |
| `20261211190000_verified_unapplied_actions_batch` | `verified_unapplied_actions_for_assets` | **no** |
| `20261211210000_holdings_snapshot_totals_derived` | 2 functions, 4 triggers | **no** |

I also checked `calendar_oauth_states` under both spellings, because the
migration creates the plural table and a singular function and that is the
kind of mismatch that bites after a migration runs. **They are consistent:**
table `calendar_oauth_states`, function `consume_calendar_oauth_state`, and
both callers use those exact names. No naming bug.

## 4. The order, and why it is this way round

**Apply the migrations first. Then publish.**

The undeployed frontend calls `verified_unapplied_actions_for_assets`
(`src/lib/market-data/unapplied-events.ts:212`, typed locally at line 158),
and that function does not exist in production. Publishing first ships code that calls a function that
is not there.

The code handles that correctly, which is worth saying plainly because it
means a wrong order degrades rather than crashes: a failed call returns
`ok: false`, meaning *"the authority could not be reached"*, and the file is
explicit that this must not be confused with *"there are no unapplied
actions"*. A partial answer is the one thing it refuses to invent.

So the wrong order is not a catastrophe. It is a silent loss of a safeguard,
which brings us to the part that matters more.

## 5. The corporate-action safeguard is inert end to end

This is the finding I would act on, and it connects to founder decision 24.

`fetchUnappliedEvents` exists to answer one question: *might this price be
wrong because a corporate action has not been applied?* Right now:

1. It calls an RPC that **does not exist in production** (migration
   `20261211190000`, unapplied).
2. It therefore returns `ok: false` on every call, which is the correct
   "unknown" answer.
3. **Nothing reads that flag.** `book-marks.ts:166` says so in its own words:
   *"Nothing consumes it yet."* `registryOk` is produced at line 210 and has
   no consumer anywhere in `src/`.

So the chain is complete and the result is nothing. The safeguard cannot warn
anyone, because the only thing it produces is a boolean that no screen reads.

**Why this is not a theoretical concern:** ROKU was acquired on 2026-11-06,
Tesseract still prices it at an undated $68.50 against a real terminal value
of $160.52, `corporate_actions` holds zero rows, and this is the exact
mechanism that was built to catch that class of problem. It did not catch it,
and would not have even with the migration applied.

Applying the migration fixes step 1 and 2. **Step 3 needs a product
decision** -- what a user should see when the valuation authority cannot be
reached -- which is why I have not invented the copy for it. The honest
options are a per-book banner, a per-row marker, or suppressing a confident
total. All three are your call.

## 6. What I would do, in order

1. **Apply `20261211170000`** -- already recorded as a hard blocker.
2. **Apply `20261211190000` and `20261211210000`**, the latter with the
   controlled procedure in `apply-20261211210000-procedure.md`.
3. **Authorize the ingestion run** (`market-data-readiness-2026-12-11.md`) so
   a publish does not ship week-old prices.
4. **Then publish**, which needs Netlify unlocked. I will not unlock it.
5. **Decide what `registryOk` should show a user**, then I can wire it.

Steps 1 to 4 are all yours: production DDL, a production write, and an
unlock. Step 5 is a decision I need from you before writing code.

## 7. What is NOT a blocker, so you can ignore it

- **`ai_artifacts`** does not exist and the code knows it. `AiArtifactSave.tsx`
  states "nothing here is reachable" and the landing visuals deliberately omit
  artifacts. This is a documented dead end, not a publish hazard.
- **`Tenant policy guard`** and **`db (live role-context verification)`** fail
  on every pull request and are not required checks. The `db` job fails
  honestly because there are no staging credentials; it refuses to report
  green rather than passing vacuously.
