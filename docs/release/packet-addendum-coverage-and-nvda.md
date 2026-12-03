# Packet addendum — coverage demo data, the NVDA target basis, and the fresh-simulation procedure

Appended to `RELEASE-EXECUTION-PACKET.md` rather than written as a parallel
checklist. Read it after step 5 and before step 8.

Written 2026-12-03. Every figure measured read-only against production
(`transaction_read_only = on`).

---

## A. The NVDA dashboard target discrepancy is NOT fixed by the valuation PRs

**Answer: no.** This is a distinct, uncorrected defect in a different code
path, and the code says so about itself.

### The arithmetic, confirmed exactly

| | |
|---|---|
| `assets.current_price` for NVDA | **NULL** |
| Newest `portfolio_holdings.price` | **178.60** (2026-11-29 / 11-30) |
| Older holdings rows | 875.30, 29 snapshots, 2026-04-21 to 2026-11-20 (pre-split) |
| Latest `price_history_cache` close | **151.485** (2026-12-02) |
| `price_targets` | base **150.00**, bull 180.00, bull 210.00, bear 95.00 |

`178.60 / 150.00 - 1 = +19.07%` — the figure in the capture. The chart's
`148.48` and `-1.0%` came from `price_history_cache` on the capture date.
**Both numbers were right about their own source**; the card put them side by
side without saying they measured different things.

### Why the valuation PRs do not reach it

#391/#393/#398/#401/#403 corrected the **weight and market-value** path:
`buildBook`, `currentBook`, the Trade Lab baseline, recommendation sizing, the
three Portfolio tabs and the three trade-idea surfaces. Target proximity is a
different calculation — a price against `price_targets.price` — computed in the
signals builders, which none of those PRs touched.

The owner is `src/lib/signals/builders/legacy-kinds.ts`, the `target_hit`
builder. Its own comment at line 986 states the position:

> *"NOT fixed here, and deliberately: which price SHOULD drive `overshootPct`
> is a calculation decision, not a rendering one. A mark carried forward from
> an upload can sit well away from the last traded close, and 'has this target
> been reached' arguably deserves the closer of the two. Changing it would move
> every target_hit card in and out of existence, which is beyond a phase about
> response controls."*

An earlier phase fixed the **wording** ("The position is marked at $X", not
"the price is $X") and left the **maths**. So this is a known deferral, not a
regression and not something #403 missed.

`scenarioGap.ts`, by contrast, is already correct — it uses a live quote and
documents that it is "NOT a holdings mark".

### Severity, stated honestly

| Dimension | Assessment |
|---|---|
| **Commercial capture** | **HIGH.** The card's headline is *"NVDA has reached the target you set for it"* with a `+19%` metric, while the chart beside it shows the market ~1% **below** the target. On camera that is a visible self-contradiction on a decision surface |
| **Product correctness** | **MEDIUM.** It prompts a decision that the market does not support — a PM could be pushed to trim a position that has not hit its target |
| **Financial enforcement** | **LOW.** It cannot become a wrongly sized trade. See section D |
| **Release relevance** | **On the critical path for the NVDA capture only.** Nothing else in the release depends on it |

### The decision for you, which I have NOT made

Fixing it is a one-line basis change with a product-visible consequence the
code already names: **every `target_hit` card moves in or out of existence.**
NVDA stops claiming a hit, and other assets may start.

| Option | Effect |
|---|---|
| **A — Change the basis** to the resolved mark (`markFor`), so target proximity uses the same authority as everything else | Correct and consistent. Changes which cards exist across the whole demo corpus, so the other three videos would need re-checking |
| **B — Leave it, and shoot around NVDA** | Zero risk to the other captures. The defect stays, documented |
| **C — Change the basis AND re-verify the four scripts** | The right end state, but it is a new verification pass, not a release step |

**My recommendation: B for this release, A immediately after.** You are in
controlled release execution and A changes the content of the dashboard feed —
the single most-filmed surface — after the scripts were already verified
against it. That is the wrong week for it. B costs one shot.

---

## B. Coverage roles and organizational structure — verified

All three of the video session's findings are confirmed, and **two more** were
found that the session did not report.

### Pre-state, measured

```sql
-- Demo org: af5ca65e-e645-4ec9-8d78-f7ead9ec6832
select
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as cov_rows,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and role is null) as role_null,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and team_id is null) as team_null,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and portfolio_id is null) as portfolio_null,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and is_lead) as leads,
  (select count(*) from org_chart_nodes where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as org_nodes,
  (select count(*) from coverage_settings where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as settings_rows;
```

| Measure | Value | Reported by the session? |
|---|---|---|
| Coverage rows, all `is_active` | **38** | yes |
| Distinct analysts | **2** | yes |
| `role IS NULL` | **38 of 38** | yes |
| `org_chart_nodes` in the demo org | **0** | yes |
| **`team_id IS NULL`** | **38 of 38** | **no** |
| **`portfolio_id IS NULL`** | **38 of 38** | **no** |
| **`is_lead` true** | **0** | **no** |
| **`coverage_settings` rows** | **0** | **no — and this is the actual blocker** |

The analysts:

| user_id | analyst_name | assets | start_date |
|---|---|---|---|
| `c80d125f-20f6-44b0-80fc-9c04e52671ef` | David Mitchell | **26** | 2025-11-29 |
| `1823032c-613f-415b-b6a7-9e21cb5f4f03` | Emily Thompson | **12** | 2025-11-29 |

All 38 are `coverage_scope = 'org'`, `visibility = 'team'`.

### Two facts that change the fix

**1. `coverage_settings` has no row, so roles do not render at all.**
`enable_hierarchy` defaults to **`false`**, and `CoverageManager` gates the
entire role UI behind `coverageSettings?.enable_hierarchy`
(`CoverageManager.tsx:5248`, `:5289`, `:5675`). **Populating `role` on all 38
rows would change nothing on screen.** The settings row is the real blocker,
and a defaults-only insert would not help either — `enable_hierarchy` must be
set `true` explicitly.

**2. `coverage.team_id` references `org_chart_nodes`, not `teams`.**

```
coverage_team_id_fkey  FOREIGN KEY (team_id) REFERENCES org_chart_nodes(id) ON DELETE SET NULL
```

So the "teams" Coverage groups by **are** org-chart nodes. With zero nodes,
team assignment is not merely empty — it is unsettable. The `teams` table is
also empty for this org (0 rows), so there are no "existing demo teams" to
reuse. That part of the request's premise does not hold, and the minimum
coherent fix therefore has to create a small node tree.

### Vocabulary the app actually accepts

- `role` has **no** check constraint; the values the UI offers are
  `primary`, `secondary`, `tertiary`.
- **Lead is NOT `role = 'lead'`.** It is `role = NULL, is_lead = true`
  (`CoverageManager.tsx:5359`). Writing `role = 'lead'` would produce a row the
  UI cannot render in its selector.
- `node_type` must be one of `division`, `department`, `team`, `portfolio`,
  `custom`.
- `coverage_scope` must be `personal` or `org`; `visibility` must be `team`,
  `division` or `firm`.
- `coverage_personal_carries_no_authority`: a `personal` row may not carry
  `team_id` or `is_lead`. All 38 rows are `org`, so this does not bite.

---

## C. The coverage correction — exact SQL, safeguards, verification, rollback

**Three statements. No new tables, no schema change, no new product
behaviour.** It creates the smallest node tree that makes the existing
Workload and Gaps views render, turns on the hierarchy flag the role UI is
already gated behind, and assigns roles from the coverage that already exists.

> **Run these in the Supabase SQL editor, not through MCP.** MCP is read-only
> and must stay that way. Each statement is scoped to the demo org by
> `organization_id` in its `WHERE`/`VALUES` — read the predicate before you
> run it.

### C0 — Baseline, to compare against afterwards

```sql
select 'pre' as phase,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as cov,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and role is not null) as roled,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and is_lead) as leads,
  (select count(*) from org_chart_nodes where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as nodes,
  (select count(*) from coverage_settings where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as settings;
-- Expect: cov 38 | roled 0 | leads 0 | nodes 0 | settings 0
-- STOP if cov is not 38: the corpus changed since this was measured.
```

### C1 — The minimum org structure (3 rows)

One division with two teams under it, named after the coverage that already
exists. Nothing else.

```sql
insert into org_chart_nodes (organization_id, parent_id, node_type, name, description, sort_order, is_active)
values ('af5ca65e-e645-4ec9-8d78-f7ead9ec6832', null, 'division', 'Public Equities',
        'Demo division for the commercial walkthrough', 1, true)
returning id;
-- Record the returned id as :division_id

insert into org_chart_nodes (organization_id, parent_id, node_type, name, description, sort_order, is_active)
values
  ('af5ca65e-e645-4ec9-8d78-f7ead9ec6832', :division_id, 'team', 'Technology & Communications',
   'Demo team for the commercial walkthrough', 1, true),
  ('af5ca65e-e645-4ec9-8d78-f7ead9ec6832', :division_id, 'team', 'Financials & Industrials',
   'Demo team for the commercial walkthrough', 2, true)
returning id, name;
-- Record both ids as :team_tech and :team_fin
```

### C2 — Enable the hierarchy the role UI is gated behind (1 row)

```sql
insert into coverage_settings (organization_id, default_visibility, enable_hierarchy,
                               hierarchy_levels, allow_multiple_coverage)
values ('af5ca65e-e645-4ec9-8d78-f7ead9ec6832', 'team', true,
        '["Lead Analyst", "Analyst"]'::jsonb, true);
-- Without this row the role selector does not render and C3 is invisible.
```

### C3 — Assign roles, teams and leads from the coverage that exists

Sector-driven, so it is derivable rather than invented: the analyst with more
assets in a sector leads it. `role` and `is_lead` are mutually exclusive by the
UI's own convention.

```sql
-- 3a. Team, from the asset's own sector. No new sectors invented.
update coverage c
set team_id = case
      when a.sector in ('Technology', 'Communication Services', 'Consumer Discretionary')
        then :team_tech
      else :team_fin
    end,
    updated_at = now()
from assets a
where a.id = c.asset_id
  and c.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and c.team_id is null;
-- Expect: UPDATE 38

-- 3b. Lead on the analyst's single largest sector holding; primary elsewhere.
--     Lead is role=NULL + is_lead=true, which is the UI's representation.
with ranked as (
  select c.id,
         row_number() over (partition by c.user_id, a.sector order by a.symbol) as rn
  from coverage c
  join assets a on a.id = c.asset_id
  where c.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
)
update coverage c
set role    = case when r.rn = 1 then null else 'primary' end,
    is_lead = (r.rn = 1),
    updated_at = now()
from ranked r
where r.id = c.id
  and c.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832';
-- Expect: UPDATE 38

-- 3c. Portfolio responsibility, ONLY where the asset is actually held.
--     Left NULL where it is not: an unheld asset has no portfolio
--     responsibility, and inventing one would be a false record.
update coverage c
set portfolio_id = h.portfolio_id, updated_at = now()
from (
  select distinct on (ph.asset_id) ph.asset_id, ph.portfolio_id
  from portfolio_holdings ph
  join portfolios p on p.id = ph.portfolio_id
  where p.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  order by ph.asset_id, ph.date desc
) h
where h.asset_id = c.asset_id
  and c.organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832'
  and c.portfolio_id is null;
-- Expect: UPDATE <= 38. A row count BELOW 38 is correct, not a failure.
```

### Tenant safeguards

- **Every statement carries `organization_id = 'af5ca65e-...'`** in its
  `WHERE` or `VALUES`. No statement can reach another org.
- **3c joins through `portfolios.organization_id`**, so a holding in another
  org's book cannot be attached to a demo coverage row. This is the one place
  a cross-tenant leak was possible and it is closed in the predicate.
- **`coverage.organization_id` is `NOT NULL`** and set at write time, so the
  new structure inherits ownership rather than deriving it from
  `current_org_id()` at read time.
- `org_chart_nodes.organization_id` is `NOT NULL` with
  `ON DELETE CASCADE` to `organizations`.
- **RLS posture: unchanged.** No policy is created, altered or widened. These
  are DML and three INSERTs against tables that already have policies. Per
  `project_coverage_reality`, coverage RLS is **admin-only** — so run this as
  the platform admin, and be aware a non-admin demo identity may not see the
  result. **Verify visibility with the demo login before filming.**
- No statement touches `accepted_trades`, `portfolio_holdings`, `simulations`
  or any price table.

### Verification

```sql
select 'post' as phase,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as cov,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and role='primary') as primary_rows,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and is_lead) as leads,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and team_id is not null) as teamed,
  (select count(*) from coverage where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832' and portfolio_id is not null) as with_portfolio,
  (select count(*) from org_chart_nodes where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as nodes,
  (select bool_and(enable_hierarchy) from coverage_settings where organization_id='af5ca65e-e645-4ec9-8d78-f7ead9ec6832') as hierarchy_on;
-- Expect: cov 38 (UNCHANGED) | leads > 0 | teamed 38 | nodes 3 | hierarchy_on true
-- cov MUST still be 38. If it changed, a statement inserted instead of updating.
```

Then, and this is the part that actually matters:

- [ ] Open Coverage as the **demo identity**, not a platform admin
- [ ] **List** view shows a role badge per row
- [ ] **Matrix** view renders
- [ ] **Workload** view shows both analysts with team buckets populated
- [ ] **Gaps** view still renders (it should be unaffected)
- [ ] No org other than Tesseract Demo shows new nodes

### Rollback

Reversible in full, because every change is an addition or a null-to-value
update on columns that were uniformly null.

```sql
-- Reverse C3
update coverage
set role = null, is_lead = false, team_id = null, portfolio_id = null, updated_at = now()
where organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832';
-- Expect: UPDATE 38 — returns the table to exactly the measured pre-state

-- Reverse C2
delete from coverage_settings
where organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832';
-- Expect: DELETE 1

-- Reverse C1 — the division CASCADEs to its two teams
delete from org_chart_nodes
where organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832';
-- Expect: DELETE 3
```

**Rollback limitation, stated plainly.** The pre-state is recoverable because
all four columns were uniformly NULL/false across all 38 rows — that is
measured, not assumed. It is only true *until someone edits coverage in the
UI*. After that, the blanket reset above would discard their edit too. If you
intend to roll back, do it before anyone works in Coverage.

---

## D. Obsolete drafts cannot silently produce incorrectly sized trades

**Confirmed, and the enforcement is real rather than nominal.** Two
independent refusals stand between an obsolete baseline and a written trade.

**1. A variant with no recorded price basis is refused.**
`assertVariantPriceIsBookable` (`execute-sim-variants-service.ts:582`) rejects
it. Its own comment records the measurement: *21 such variants exist in
production, the oldest from May priced at 310.92, one carrying the literal
100.* None can execute.

**2. A carrying mark is refused unless the caller explicitly asks for it.**
`assessSizingPrice` (`sizing-price.ts:390`) returns
`usable: allowStaleBasis` for `basis === 'book_mark'`, and `allowStaleBasis`
**defaults to `false`** (`:322`). `createAcceptedTrade` — the only insert into
`accepted_trades` — passes `input.allow_stale_basis ?? false`.

The reasoning is documented at `sizing-price.ts:357` and is worth knowing: a
book mark is **undated by construction**, because `apply_trade_to_holdings`
copies `price` and `cost` forward onto today's snapshot. So one trade in a book
re-dates every mark in it without anyone re-marking anything. An earlier
version passed the snapshot date as the price date, which *inverted* the
warning — untouched books warned, actively traded books went silent. It now
gates **every** book mark.

**The one deliberate exception** is `accept-sizing` (recommendation sizing),
which does want the book mark because `target = current + delta` only closes
when both sides are in the same money — and the gating is **recorded on the
trade**, not suppressed.

### So where is the remaining gap?

**Not in the write path. In the display path.** Nothing stops an obsolete draft
from *showing* a PM a wrong weight or a wrong "% to target" and prompting a
decision on it. #403 closed that for the Portfolio and trade-entry surfaces;
section A is the one remaining instance, in the dashboard target card.

That is the honest statement of the boundary: **you cannot book a trade at an
unverifiable price, but you can still be shown a number that argues for one.**

---

## E. Creating a fresh, financially verified demo simulation

Run this **after** step 6a. Before the deploy it reproduces the old basis.

### Why a new one is required rather than a refresh

`simulations.baseline_holdings` is persisted at creation. #398 and #403 change
what gets *written*, not what was written. Measured: **27 of 31** baselines are
>90% priced off the latest close (17 trade-free drafts, 9 drafts with trades,
1 completed).

### Genuinely incorrect versus legitimately historical

| Class | Count | Reading |
|---|---|---|
| **Completed** | 1 (2025-11-26) | **Legitimately historical.** Its baseline was true when written and it records a finished exercise. Not a defect. Never rewrite it |
| **Draft with trades** | 9 | **Ambiguous, treat as historical.** The trades were sized against that baseline, so repricing it changes what the recorded trades mean. Do not touch |
| **Draft, no trades** | 17 | **Genuinely incorrect and disposable.** No work in them; nothing is lost by recreating |

The distinction is not the number — it is whether anything downstream depends
on the baseline. A completed sim and a traded draft both have dependants.

### The procedure

1. **Confirm the deploy.** The live Netlify build SHA must be the one built
   from `ace485fa`. Verify by build SHA, not by eye.
2. **Baseline the row count first** — opening Trade Lab auto-creates a
   simulation, which is how the stray Workbench row came to exist:
   ```sql
   select count(*) as simulations_before from simulations;
   ```
3. **Sign in as the authorized demo identity**, in Tesseract Demo
   (`af5ca65e-e645-4ec9-8d78-f7ead9ec6832`). **Not a personal browser
   session.**
4. **Open Trade Lab and select Concentrated Quality.** Expect exactly **one**
   new `simulations` row.
5. **Verify the baseline is on the market basis before filming anything:**
   ```sql
   with newest as (
     select id, name, created_at, baseline_holdings
     from simulations order by created_at desc limit 1
   ), rows_x as (
     select n.id, h->>'symbol' as symbol,
            (h->>'price')::numeric as baseline_price,
            (h->>'weight')::numeric as baseline_weight
     from newest n, jsonb_array_elements(n.baseline_holdings) h
   ), cl as (
     select symbol, close::numeric as close,
            row_number() over (partition by symbol order by date desc) rn
     from price_history_cache
   )
   select r.symbol, r.baseline_price, c.close, round(r.baseline_weight, 2) as weight
   from rows_x r left join cl c on c.symbol = r.symbol and c.rn = 1
   order by r.baseline_weight desc;
   ```
   **Accept only if** `baseline_price` matches `close` for every priced
   symbol.

   **The carrying-basis tell — if you see these weights, the fix is not
   live:** MSFT 14.50 / COST 12.50 / V 11.50 / BRK.B 10.00.
   **The correct market basis is:** MSFT 16.74 / V 14.37 / COST 13.80 /
   BRK.B 12.61. Note that **V outranks COST** on the market basis and the
   reverse on the carrying basis — the ordering alone tells you which you are
   looking at.
6. **Confirm no extra rows were created:**
   ```sql
   select count(*) as simulations_after from simulations;
   -- Expect: simulations_before + 1, exactly
   ```
7. **Record the new simulation's id in the shot list** and film only that one.
8. **Do not delete** `83d5e518-f61a-49fe-a46d-db757a2ea2ee` as part of this —
   its remediation is step 2 and is a separate, confirmed decision.

---

## F. The ledger after #403

| | Count | |
|---|---|---|
| **A** Opening backlog | 7 | |
| **B** Newly discovered | **7** | +1: the dashboard target basis (section A) |
| **C** Reopened | 1 | |
| **D** Gross = A+B+C | **15** | |
| **E** Corrected in code | 13 | |
| **F** Merged to `main` | **13** | all of them, at `ace485fa` |
| **G** **Verified closed in production** | **0** | nothing is deployed |
| **H** Closing backlog = D − G | **15** | |

**Merged code is not a closed production defect, and G is the only column that
counts one.** It is zero.

### The remaining uncorrected engineering defect

**One**, and it is the dashboard target basis in section A. Everything else
outstanding is not engineering:

| Item | Class | Blocking the release? |
|---|---|---|
| Dashboard `target_hit` price basis | **engineering, uncorrected** | the NVDA shot only |
| 27 obsolete simulation baselines | data | no — section E |
| 12 of 35 mis-sized pilot template symbols | data | step 5e, optional |
| Demo coverage roles / org structure | data | section C |
| Requirement/workflow tenant FK (Migration B) | unapplied migration | no |
| Checklist attachment orphans | low, open | no |
| Branch trigger schema drift | low, not deployed | no |
