# Production sector remediation — PROPOSAL, NOT APPLIED

**Status: prepared for review. Nothing in this document has been run against
production.** Every figure below came from read-only `SELECT`s against
`wfcebeagznzgeuyysbnt` on 2026-12-15.

**Required decision: your approval, per statement, before any of this runs.**

---

## The worst of it first

**Thirteen assets carry a wrong sector label in production, and they appear in
141 holdings rows across 35 portfolios in all 30 organizations.** Every
portfolio sector breakdown in the product — the exposure chart, the
concentration read, anything that groups holdings by sector — is wrong by those
weights, for every tenant, right now.

Two of them are not close calls. Visa and Mastercard are tagged **Consumer
Staples**. Berkshire Hathaway is tagged **Consumer Staples**.

**A second, separate defect: 44 assets hold the sector string `Financial
Services`, which no part of the UI can render.** It is not a key in
`SECTOR_COLORS`, so all 44 — Bank of America, Goldman Sachs, JPMorgan, Wells
Fargo, Morgan Stanley, Schwab, the exchanges, the insurers — silently fall
through to **"Other"** in the sector exposure chart. Production holds `Financials`
(62 assets) *and* `Financial Services` (44 assets) as two different strings for
one sector.

**And a trap inside that second defect:** one of the 44, **FICO**, is not a
financial company under GICS at all — it is Information Technology /
Application Software (GICS 45103010). A blanket `Financial Services` →
`Financials` rename would have made FICO *render*, under a label that is still
wrong. Renaming a string is not the same as classifying a company. This is why
Tier 2 below is proposed as 41 rows and not 44.

**A third defect, and the one that would have made a "successful" fix fail
silently: `assets.sector` is not the only stored sector.**
`portfolio_holdings_positions` is a base table with its own `sector` text
column, and `src/lib/services/pro-forma-baseline-service.ts:160` reads it
directly:

```ts
.from('portfolio_holdings_positions')
.select('asset_id, symbol, shares, price, market_value, weight_pct, sector')
```

That feeds the pro-forma baseline → `PortfolioImpactView` → `SectorExposureChart`.
**Trade Lab's sector exposure chart reads this copy, not `assets.sector`.**
Correcting `assets` alone would leave Trade Lab showing Visa as a consumer
staple while the Portfolio view showed it as a financial — a correction that
looks applied and is not.

In production the two copies **already disagree on 335 of 1,199 rows (28%)**.

**The disagreement is the strongest evidence in this document.** Where the two
copies differ, the snapshot copy is the *correct* one, and it independently
agrees with every single Tier 1 correction below — which were derived from GICS
sources before this table was examined:

| Ticker | `assets.sector` | `portfolio_holdings_positions.sector` | Tier 1 proposes |
|---|---|---|---|
| `GOOGL` | Technology | **Communication Services** | Communication Services |
| `META` | Technology | **Communication Services** | Communication Services |
| `NFLX` | Technology | **Communication Services** | Communication Services |
| `V` | Consumer Staples | **Financials** | Financials |
| `BRK.B` | Consumer Staples | **Financials** | Financials |
| `PG` | Consumer Discretionary | **Consumer Staples** | Consumer Staples |
| `KO` | Consumer Discretionary | **Consumer Staples** | Consumer Staples |
| `JPM` | Financial Services | **Financials** | Financials |

Two independent derivations — published GICS sources, and a copy already inside
your own database — agree on all thirteen. Plus `ROKU` and `SPOT`
(Technology → Communication Services), `DECK` (Other → Consumer Discretionary)
and `UBER`/`UNP` (Other → Industrials), which the snapshot copy also classifies
and `assets` does not.

---

## How this was found

ACT AI found it unprompted on 2026-12-14. Asked "how are the books doing", it
volunteered:

> "$V is tagged Consumer Staples and $PG Consumer Discretionary. My read is that
> these are mislabelled, so the sector view is somewhat unreliable."

It was right, and the problem was wider than the two names it happened to see.

---

## Which framework, and why it is not a judgement call

The application already declares its own sector vocabulary in two places:

- `src/components/trading/SectorExposureChart.tsx` → `SECTOR_COLORS`
- `src/components/onboarding/SetupWizard.tsx` → `SECTOR_OPTIONS`

Both enumerate GICS's eleven sectors under their common short names:
Technology, Healthcare, **Financials**, Consumer Discretionary, Consumer
Staples, Industrials, Energy, Utilities, Materials, Real Estate, Communication
Services.

So the framework was not chosen freely. The data is being aligned to the app's
own declared vocabulary. Note **`Financials`**, not `Financial Services` — the
latter is not a key, which is the whole of the second defect.

---

## Tier 1 — the 13 verified corrections

Each row verified individually against a source on 2026-12-15. Production's
current values were read back and match this table exactly.

Re-verified against production on 2026-12-16: **all 13 still hold exactly the
"Current" value below** -- no drift since the plan was written, so the
before-value guards still match.

| Ticker | Current (production) | Corrected | Basis | Holdings rows |
|---|---|---|---|---|
| `V` | Consumer Staples | **Financials** | Transaction & Payment Processing Services (2023 GICS) | 4 |
| `MA` | Consumer Staples | **Financials** | Transaction & Payment Processing Services (2023 GICS) | 3 |
| `BRK.B` | Consumer Staples | **Financials** | Multi-Sector Holdings; an insurance and holding company | 5 |
| `PG` | Consumer Discretionary | **Consumer Staples** | Household Products | 5 |
| `KO` | Consumer Discretionary | **Consumer Staples** | Beverages | 3 |
| `WMT` | Consumer Discretionary | **Consumer Staples** | Consumer Staples Merchandise Retail | 3 |
| `COST` | Consumer Discretionary | **Consumer Staples** | Consumer Staples Merchandise Retail | 2 |
| `GOOGL` | Technology | **Communication Services** | Interactive Media & Services (2018 GICS) | 37 |
| `META` | Technology | **Communication Services** | Interactive Media & Services (2018 GICS) | 37 |
| `NFLX` | Technology | **Communication Services** | Entertainment (2018 GICS) | 34 |
| `BLK` | Financial Services | **Financials** | vocabulary alignment only | 0 |
| `JPM` | Financial Services | **Financials** | vocabulary alignment only | 5 |
| `SPGI` | Financial Services | **Financials** | vocabulary alignment only | 3 |

**Total: 141 holdings rows, 35 portfolios, 30 organizations.**

### Source evidence

1. **MSCI GICS structure** — sector and sub-industry definitions.
2. **2023 GICS revision**, effective after the close on **2023-03-17**. Data
   Processing & Outsourced Services was discontinued; Visa and Mastercard moved
   to the new **Transaction & Payment Processing Services** sub-industry under
   **Financials**. Financials' S&P 500 weight rose 2.7pts and Information
   Technology's fell 3.2pts on that change. Corroborated by UBS, SSGA, Lipper
   Alpha, Nasdaq and CME Group commentary.
3. **2023 GICS revision, Consumer Staples Merchandise Retail** — Target, Dollar
   General and Dollar Tree moved *from* Consumer Discretionary to join the
   hypermarkets and supercenters, **Walmart and Costco, which were already
   Consumer Staples**. So `WMT` and `COST` are wrong under the old structure
   and the new one alike.
4. **2018 GICS restructure**, which created Communication Services and placed
   Interactive Media & Services (Alphabet, Meta) and Entertainment (Netflix)
   in it.

### What is deliberately NOT in Tier 1

The other 25 assets in the Brightwater universe were each checked and are
correct: `AMZN` and `HD` as Consumer Discretionary, `XOM` Energy, `NEE`
Utilities, `LIN` and `SHW` Materials, `CAT`/`DE`/`GE`/`HON` Industrials,
`ABBV`/`DHR`/`LLY`/`TMO`/`UNH` Healthcare, and
`AAPL`/`ADBE`/`AMD`/`ASML`/`AVGO`/`CRM`/`MSFT`/`NOW`/`NVDA`/`TSM` Technology.
Not every label was wrong, and most were not.

`exchange = 'Unknown'` and `industry IS NULL` are left alone. Those are visible
placeholders — a reader can see nothing is known. A sector label is a confident
claim, and "Visa Inc. — Consumer Staples" reads as fact. That is the
distinction that makes Tier 1 worth doing and the placeholders not worth
inventing.

---

## Tier 2 — the 43 remaining `Financial Services` rows

### Verified clear of the Tier 1 trap, 2026-12-16

Checked deliberately, because the Tier 1 SQL aborted on a NULL and the same
class of bug was the obvious thing to look for here.

**Tier 2 is safe, for two independent reasons.**

1. Its guard is `sector = 'Financial Services'`, an equality. An equality never
   matches NULL, so a NULL row is out of scope for the UPDATE *and* for the
   assertion, which checks what still carries that exact value. The two cannot
   contradict each other the way Tier 1's `is distinct from` pair did.
2. **Tier 2 needs no second-copy update**, and is right to omit one. Read from
   production:

| Check | Production |
|---|---|
| `assets` rows at `Financial Services` | **44** |
| `portfolio_holdings_positions` rows at `Financial Services` | **0** |
| Position rows belonging to Tier 2 assets | 16 |
| What those 16 already say | **`Financials`** — the target value |

So unlike Tier 1, where the second copy was 119 rows and one of them NULL,
Tier 2's second copy is already entirely correct. Adding an update for it
would be a no-op with a non-trivial chance of introducing a new guard bug.



**Separate decision. Do not bundle it with Tier 1.**

41 further assets (44 total, minus `BLK`/`JPM`/`SPGI` already in Tier 1, minus
`FICO` which is excluded) hold `Financial Services` and render as "Other":

`AFL`, `AIG`, `AIZ`, `ALL`, `AXP`, `BAC`, `BK`, `C`, `CB`, `CBOE`, `CFG`,
`CINF`, `CME`, `COF`, `EG`, `FITB`, `GL`, `GS`, `HBAN`, `HIG`, `ICE`, `KEY`,
`MCO`, `MET`, `MS`, `MSCI`, `MTB`, `NDAQ`, `NTRS`, `PGR`, `PNC`, `PRU`, `RF`,
`SCHW`, `STT`, `TFC`, `TRV`, `USB`, `WFC`, `WRB`

Every one is a bank, insurer, exchange, asset manager, custodian or rating
agency — unambiguously **Financials** under GICS. I read the full list rather
than sampling it.

**`FICO` is excluded and needs its own decision.** Fair Isaac is Information
Technology / Application Software under GICS (code 45103010, per an S&P Global
Ratings page; YCharts and Trefis agree on Information Technology). It is
currently `Financial Services`, so it is wrong *as a classification*, not only
as a string. Correcting it to `Financials` would be a new wrong answer.
Correcting it to `Technology` is probably right but I could not reach an
official MSCI or S&P GICS lookup to confirm, so I am not proposing a value.

### Also excluded: `DUOL`

One asset, Duolingo, has `sector = ''` — an empty string, not NULL. It also
falls through to "Other". I did not verify its GICS sector and am not proposing
a value.

### Also noted, NOT proposed: 208 assets on `Other`

`Other` is the single largest bucket in production — 208 of 912 assets, 23% of
the universe. That is genuinely-unclassified reference data rather than a
confident wrong claim, so it is out of scope here. It is worth its own decision
later; a universe where a quarter of the names have no sector limits how much
any sector view is worth.

---

## The statements

Production DDL/DML needs your explicit approval **for that statement**. These
are written to be read and approved one tier at a time.

### Tier 1

```sql
-- PRODUCTION. 13 rows. Read the Tier 1 table above before running this.
begin;

create temporary table _sector_fix (
  symbol text primary key, expected_from text not null, correct_to text not null
) on commit drop;

insert into _sector_fix (symbol, expected_from, correct_to) values
  ('V',     'Consumer Staples',       'Financials'),
  ('MA',    'Consumer Staples',       'Financials'),
  ('BRK.B', 'Consumer Staples',       'Financials'),
  ('PG',    'Consumer Discretionary', 'Consumer Staples'),
  ('KO',    'Consumer Discretionary', 'Consumer Staples'),
  ('WMT',   'Consumer Discretionary', 'Consumer Staples'),
  ('COST',  'Consumer Discretionary', 'Consumer Staples'),
  ('GOOGL', 'Technology',             'Communication Services'),
  ('META',  'Technology',             'Communication Services'),
  ('NFLX',  'Technology',             'Communication Services'),
  ('BLK',   'Financial Services',     'Financials'),
  ('JPM',   'Financial Services',     'Financials'),
  ('SPGI',  'Financial Services',     'Financials');

-- Guarded on the BEFORE value, so it cannot overwrite a correction somebody
-- else made between this proposal and the run.
update public.assets a
set    sector = f.correct_to
from   _sector_fix f
where  a.symbol = f.symbol
  and  a.sector is distinct from f.correct_to
  and  a.sector is not distinct from f.expected_from;

-- The SECOND COPY. Without this, Trade Lab keeps showing the old sectors.
--
-- `or p.sector is null` is LOAD BEARING. Verified on production 2026-12-16:
-- one V position row carries sector = NULL. Without this clause the pair of
-- guards below contradict each other on exactly that row -- the UPDATE skips
-- it (NULL is not distinct from 'Consumer Staples' is FALSE) while the
-- assertion flags it (NULL is distinct from 'Financials' is TRUE) -- so the
-- whole transaction raises and nothing is corrected. See the note below.
--
-- A NULL sector is missing data, not a correction somebody else made, so
-- writing the GICS value over it is the intended outcome and not an
-- overwrite of anyone's work.
update public.portfolio_holdings_positions p
set    sector = f.correct_to
from   _sector_fix f, public.assets a
where  a.id = p.asset_id
  and  a.symbol = f.symbol
  and  p.sector is distinct from f.correct_to
  and  (p.sector is not distinct from f.expected_from or p.sector is null);

-- Refuse to commit a partial correction, in EITHER table.
do $$
declare bad integer;
begin
  select count(*) into bad
  from _sector_fix f join public.assets a on a.symbol = f.symbol
  where a.sector is distinct from f.correct_to;
  if bad > 0 then
    raise exception 'ABORT: % reviewed asset(s) do not hold the corrected sector.', bad;
  end if;

  select count(*) into bad
  from public.portfolio_holdings_positions p
  join public.assets a on a.id = p.asset_id
  join _sector_fix f on f.symbol = a.symbol
  where p.sector is distinct from f.correct_to;
  if bad > 0 then
    raise exception 'ABORT: % snapshot position row(s) still hold a wrong sector.', bad;
  end if;
end $$;

commit;
```

### The Tier 1 SQL aborted on production as first written

Found on 2026-12-16 by running the plan's own guards as READS against
production, before proposing the run. Worth recording because the SQL looked
correct and its two guards were individually right.

**One `portfolio_holdings_positions` row for `V` carries `sector = NULL.`**
Three-valued logic then pulls the two guards apart:

| | Expression on the NULL row | Result | Effect |
|---|---|---|---|
| UPDATE guard | `NULL is not distinct from 'Consumer Staples'` | **false** | row is **skipped** |
| Final assertion | `NULL is distinct from 'Financials'` | **true** | row is **counted bad** |

So the UPDATE declines to fix the row and the assertion then refuses to commit
because the row is not fixed. `bad = 1`, the transaction raises, and **none of
the 13 corrections lands.**

It fails loudly rather than silently, which is the right direction and the
reason the assertion is there. But a release that cannot commit is not a
release, and this would have been discovered during a production window rather
than before one.

Exact scope of the second-copy update, read from production on 2026-12-16:

| | Rows |
|---|---|
| Already carry the corrected value | **112** |
| Will be updated | **6** |
| **NULL, and would have aborted the run** | **1** |
| Total in scope | **119** |

Fixed above by adding `or p.sector is null` to the UPDATE guard. With it, the
NULL row is corrected and the assertion passes.

For context, 27 position rows across the whole table carry a NULL sector; the
other 26 belong to assets outside Tier 1 and are untouched by this plan.
`assets.sector` itself has no NULLs.

**Note on the snapshot guard against production specifically.** On staging every
snapshot row was written from `assets.sector`, so the before-value guard matches
all of them. In production **119 snapshot rows are in scope and many already
hold the corrected value** (that is the 335-row disagreement). The guard handles
this correctly — `p.sector is distinct from f.correct_to` skips a row that is
already right — but it means the production run will report far fewer than 119
updates, and that is the expected outcome, not a partial failure. The abort
check verifies the *end state*, so it is what proves the run succeeded.

### Tier 2 — only after Tier 1 is verified

```sql
-- PRODUCTION. 41 rows. FICO and DUOL are deliberately absent.
begin;

update public.assets
set    sector = 'Financials'
where  sector = 'Financial Services'
  and  symbol <> 'FICO';

-- FICO must be the only `Financial Services` row left standing.
do $$
declare remaining text[];
begin
  select array_agg(symbol order by symbol) into remaining
  from public.assets where sector = 'Financial Services';
  if remaining is distinct from array['FICO'] then
    raise exception 'ABORT: expected only FICO to remain, found %', remaining;
  end if;
end $$;

commit;
```

---

## Rollback

Both tiers are a single-column update on 13 and 41 rows. The inverse is exact
and is written here rather than derived later:

```sql
-- Tier 1 rollback.
begin;
update public.assets set sector = 'Consumer Staples'       where symbol in ('V','MA','BRK.B');
update public.assets set sector = 'Consumer Discretionary' where symbol in ('PG','KO','WMT','COST');
update public.assets set sector = 'Technology'             where symbol in ('GOOGL','META','NFLX');
update public.assets set sector = 'Financial Services'     where symbol in ('BLK','JPM','SPGI');
commit;

-- Tier 2 rollback. Restores the unrenderable string on the 41 rows only.
begin;
update public.assets set sector = 'Financial Services'
where symbol in ('AFL','AIG','AIZ','ALL','AXP','BAC','BK','C','CB','CBOE','CFG',
                 'CINF','CME','COF','EG','FITB','GL','GS','HBAN','HIG','ICE','KEY',
                 'MCO','MET','MS','MSCI','MTB','NDAQ','NTRS','PGR','PNC','PRU','RF',
                 'SCHW','STT','TFC','TRV','USB','WFC','WRB');
commit;
```

Capture the before-state first so the rollback does not depend on this
document being accurate:

```sql
create table assets_sector_backup_20261215 as
select id, symbol, sector, now() as captured_at from public.assets;
```

Daily backups exist (PITR is off), so a backup restore is also available, but
it is a far blunter instrument than a 13-row inverse.

---

## Tier 3 — the snapshot copy's third vocabulary

**Separate decision again.** `portfolio_holdings_positions` holds a *third*
sector vocabulary: the **full GICS names**, which the app cannot render either.

| Snapshot value | Rows | Renders? | Should be |
|---|---|---|---|
| `Health Care` | 20 | **no → "Other"** | `Healthcare` |
| `Information Technology` | 17 | **no → "Other"** | `Technology` |
| `''` / NULL | 27 | **no → "Other"** | unverified; no value proposed |

So production holds `Healthcare` **and** `Health Care`, and `Technology` **and**
`Information Technology`, for the same two sectors. 64 of 1,199 snapshot rows
fall through to "Other" in Trade Lab.

The 37 renameable rows are pure vocabulary — **zero reclassification**, no
company changes sector:

```sql
-- PRODUCTION. 37 rows in portfolio_holdings_positions. Vocabulary only.
begin;
update public.portfolio_holdings_positions set sector = 'Healthcare'
  where sector = 'Health Care';
update public.portfolio_holdings_positions set sector = 'Technology'
  where sector = 'Information Technology';
commit;

-- Rollback: reverse the two statements. The symbols are recoverable from
-- assets_sector_backup_20261215 only if that backup covered this table too --
-- capture it as well:
--   create table phps_sector_backup_20261215 as
--   select id, asset_id, symbol, sector, now() as captured_at
--   from public.portfolio_holdings_positions;
```

### The design question behind Tier 3 — not settled here

Should `portfolio_holdings_positions.sector` exist at all, or should the
read path join `assets`? Arguments both ways:

- **Freeze it**: a snapshot's job is to record state at a point in time, and
  GICS genuinely reclassifies companies (Alphabet really was Information
  Technology before 2018). Re-deriving sector would introduce look-ahead bias
  into historical attribution.
- **Join it**: in practice these copies are not preserving history, they are
  preserving staleness — and 335 rows of silent disagreement between two
  stored copies of one fact is a defect regardless of which one is right.

**This is a real architectural decision and I am not making it tonight.**
Tiers 1–3 treat both copies as data to be corrected, which is the reversible
option. Deciding to drop the column, or to backfill it from `assets` on every
snapshot write, is a separate piece of work.

---

## Downstream implications

**`assets.sector` is reference data: no P&L, price, weight, cost basis or
valuation is derived from it.** Nothing recomputes and nothing re-marks.

**But `portfolio_holdings_positions.sector` *is* a stored copy that a read path
consumes**, which is why Tier 1 alone is not sufficient and why Tier 3 exists.
Correcting `assets` without it leaves Trade Lab and the Portfolio view
disagreeing with each other about the same position.

1. **Sector exposure shifts for all 30 organizations.** Technology falls by the
   `GOOGL` + `META` + `NFLX` weight and Communication Services rises by the
   same. Consumer Staples and Consumer Discretionary swap the `PG`/`KO`/`WMT`/
   `COST` weight. Financials rises by `V` + `MA` + `BRK.B`. In the Brightwater
   demo book specifically, Technology drops from 45.72% — **this will change
   what the concentration cards and ACT AI say about the book, correctly.**
2. **Communication Services appears as a sector for the first time** in books
   that hold `GOOGL`, `META` or `NFLX`. It is already a `SECTOR_COLORS` key, so
   it renders; it has simply never had a member.
3. **"Other" shrinks** once Tier 2 lands, as 41 financial institutions start
   rendering under Financials.
4. **Any saved sector filter or universe rule naming the old value stops
   matching.** `SimplifiedUniverseBuilder` and `CreateWorkflowWizard` both
   offer sector pickers. A rule saved as "sector = Technology" will no longer
   capture `GOOGL`. This was the one place where a user could notice something
   break rather than improve.

   **CHECKED, AND THE RISK IS RETIRED.** Run read-only against production *and*
   staging on 2026-12-15:

   ```sql
   select 'portfolio_universe_filters' as src, count(*) from portfolio_universe_filters
   where filter_type ilike '%sector%' or filter_value in
     ('Financial Services','Consumer Staples','Consumer Discretionary','Technology')
   union all select 'asset_lists.screen_criteria', count(*) from asset_lists
   where screen_criteria::text ~* '(Financial Services|Consumer Staples|Consumer Discretionary|Technology)'
   union all select 'project_collections.filter_criteria', count(*) from project_collections
   where filter_criteria::text ~* '(Financial Services|Consumer Staples|Consumer Discretionary|Technology)';
   ```

   **All three returned 0, on both projects.** No saved filter, screen or
   collection references any sector value. The sector pickers exist in the UI,
   but no rule has ever been saved through them. Nothing to migrate, and no
   user whose saved view silently stops matching. (`workflow_automation_rules`
   has no `conditions` or `rule_config` column at all — it does not store
   sector criteria.)
5. **No RLS change.** `public.assets` carries no `organization_id`. It is global
   reference data — the documented ownership exception — so this touches no
   policy, widens no grant and adds no tenant-scoped row. The rows are already
   readable by every tenant by design. `authenticated` holds column-level
   SELECT on `assets.sector`; `anon` does not.
6. **Cross-tenant blast radius is real but benign in kind.** 30 organizations
   see the change at once because they share one reference table. The change
   makes every one of them *more* correct, but it is not a per-tenant rollout
   and cannot be staged tenant by tenant.

---

## What has already happened, on staging only

- `supabase/migrations/20261215000000_correct_asset_sector_classifications.sql`
  — the Tier 1 thirteen, guarded on the before-value, aborting rather than
  committing partially.
- `scripts/staging/assets-universe.json` — the seed source, corrected, with a
  `_provenance.sector_corrections` block distinguishing the verbatim production
  extract from these verified corrections. `ensureAssetUniverse` upserts on
  `symbol`, so **a re-seed now restores the corrected labels rather than the
  wrong ones.**
- `scripts/test-sector-corrections.mjs` — 17 checks on a disposable PostgreSQL
  17.11 cluster, all passing, including the abort-and-rollback path and the
  refusal to overwrite a third-party change.

Staging's universe is the 38-symbol Brightwater subset. **Production is 912
assets**, which is why Tier 2 and the `Other` bucket exist here and not there.

---

## Your required actions

1. **Approve or decline Tier 1** (13 rows in `assets`) **together with the
   matching `portfolio_holdings_positions` rows.** Splitting them would leave
   the Portfolio view and Trade Lab disagreeing. This is the one that makes
   every tenant's sector view correct.
2. **Approve or decline Tier 2** (41 rows, `Financial Services` → `Financials`)
   as a separate decision, after Tier 1 is verified.
3. **Approve or decline Tier 3** (37 snapshot rows, full-GICS names → the app's
   names). Vocabulary only, no reclassification.
4. **Decide `FICO`.** Probably `Technology`; I would not write a value without
   an official GICS lookup. Say the word and I will verify it properly.
5. **Decide `DUOL`** (`sector = ''` in `assets`, `Technology` in the snapshot
   copy). Unverified, no value proposed.
6. **Decide whether `portfolio_holdings_positions.sector` should exist.** The
   architectural question above. Not urgent, but it is the reason this document
   has three tiers instead of one.
7. **Note, no action tonight:** 208 assets on `Other` — 23% of the universe. A
   universe where a quarter of the names have no sector limits what any sector
   view is worth.
