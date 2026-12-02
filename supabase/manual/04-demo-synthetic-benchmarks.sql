-- ===========================================================================
-- 04 -- Synthetic demonstration benchmark for the two Tesseract Demo books.
--
-- RUN AS ONE SUBMISSION in the Supabase SQL editor.
--
-- ⚠ THIS IS SYNTHETIC DEMONSTRATION DATA. ⚠
--
-- `source` is the literal string 'TESSERACT_SYNTHETIC_DEMO' on every row, so
-- the label travels with the data rather than living in a document. This is
-- NOT the S&P 500, NOT an MSCI index, and NOT any other proprietary index's
-- constituents or weights. No proprietary index weights were purchased,
-- copied or redistributed to build it. Nothing here may be presented to a
-- customer, a prospect or a regulator as real index data.
--
-- The existing 527,998 rows in this table carry source 'SPY' and are the real
-- SSGA-derived active-risk proxy. This script does not read, modify or delete
-- any of them -- it only INSERTS rows for the two Demo portfolios, which today
-- have ZERO benchmark rows and therefore render no benchmark-relative
-- analytics at all.
--
-- ── Why the weights are derived and not typed in ──────────────────────────
--
-- Every weight below is computed in SQL from each book's OWN holdings. No
-- asset id and no weight is hardcoded, so the data cannot drift from the
-- portfolios it describes and cannot reference another organization's assets.
--
-- Two deliberate properties, because a benchmark that merely mirrors the book
-- would show an active weight of zero everywhere and demonstrate nothing:
--
--   1. COMPRESSION TOWARD EQUAL WEIGHT.  benchmark = 0.45 x market weight +
--      0.55 x equal weight. A concentrated position therefore sits ABOVE its
--      benchmark weight (positive active weight) and a small position BELOW
--      it. This is what makes concentration visible as a number.
--
--   2. NAMES THE BOOK DOES NOT HOLD.  Up to 8 assets held by the OTHER Demo
--      book but not this one are added at a small weight each, so the
--      benchmark contains exposure the portfolio has none of -- a negative
--      active weight, which is the other half of relative positioning.
--
-- Concentrated Quality holds 11 names and Global Equity Core holds 118, so the
-- two books produce visibly different concentration profiles against their
-- own benchmarks. That difference is the point.
--
-- ── Identifiers, verified read-only against production 2026-12-02 ─────────
--
--   Organization  af5ca65e-e645-4ec9-8d78-f7ead9ec6832  Tesseract Demo
--   Portfolio     5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5  Concentrated Quality
--   Portfolio     b7764e0d-add9-4a28-902b-5c91574213cc  Global Equity Core
--
-- Both portfolio ids are asserted to belong to that organization before any
-- insert, so a mistyped id aborts the transaction rather than writing into
-- another tenant's book.
--
-- `as_of_date` is `current_date`, not a literal: a hardcoded date in seed data
-- is a time bomb, and one has already blocked a deploy in this repository.
--
-- ── Expected row counts ───────────────────────────────────────────────────
--
--   Concentrated Quality .... 11 held + up to 8 not-held  = up to 19 rows
--   Global Equity Core ...... 118 held + up to 8 not-held  = up to 126 rows
--
-- Exact counts are printed by the verification query and asserted to be
-- non-zero; the weights are asserted to sum to exactly 100 per portfolio.
--
-- ── RLS posture ───────────────────────────────────────────────────────────
--
-- Unchanged. `portfolio_benchmark_weights` already has RLS enabled with four
-- portfolio-scoped policies (select/insert/update/delete, each gated on the
-- caller's access to the portfolio). This script adds no table, view, policy
-- or grant, and inserts rows that inherit those existing policies through
-- `portfolio_id`. Ownership is the portfolio, which is org-owned.
--
-- NOTE, pre-existing and NOT introduced here: `anon` holds a SELECT grant on
-- this table. RLS still denies anon every row (anon has no portfolio access),
-- but the grant itself is contrary to the project's no-anon-grant rule. Listed
-- as a separate finding; not changed by this script.
-- ===========================================================================

begin;

-- ─── Guard 1: both portfolios exist AND belong to Tesseract Demo ──────────
do $$ declare n int; begin
  select count(*) into n
  from portfolios
  where id in ('5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
               'b7764e0d-add9-4a28-902b-5c91574213cc')
    and organization_id = 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832';
  if n <> 2 then
    raise exception
      'guard 1: expected both Demo portfolios in org af5ca65e..., found %. Verify the identifiers before writing. STOP.', n;
  end if;
end $$;

-- ─── Guard 2: this must be a load, not a silent second load ───────────────
-- Re-running would double the row set and make the weights sum to 200.
do $$ declare n int; begin
  select count(*) into n
  from portfolio_benchmark_weights
  where portfolio_id in ('5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
                         'b7764e0d-add9-4a28-902b-5c91574213cc');
  if n <> 0 then
    raise exception
      'guard 2: the Demo books already hold % benchmark row(s). Run the rollback first if you mean to reload. STOP.', n;
  end if;
end $$;

-- ─── Guard 3: the real SPY corpus, recorded so it can be proven untouched ─
create temporary table spy_before on commit drop as
select count(*) as n from portfolio_benchmark_weights where source = 'SPY';

-- ═══ BUILD ════════════════════════════════════════════════════════════════

create temporary table bench_raw on commit drop as
with books(portfolio_id, other_id) as (
  values
    ('5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5'::uuid, 'b7764e0d-add9-4a28-902b-5c91574213cc'::uuid),
    ('b7764e0d-add9-4a28-902b-5c91574213cc'::uuid, '5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5'::uuid)
),
-- Each book's own holdings, at market weight.
held as (
  select b.portfolio_id,
         h.asset_id,
         (h.shares * h.price) as mv
  from books b
  join portfolio_holdings h on h.portfolio_id = b.portfolio_id
  where h.shares is not null and h.price is not null and h.shares * h.price > 0
),
held_w as (
  select portfolio_id, asset_id,
         mv / sum(mv) over (partition by portfolio_id) * 100.0 as market_weight,
         100.0 / count(*) over (partition by portfolio_id)     as equal_weight
  from held
),
-- Property 1: compress toward equal weight so active weights are non-zero.
held_bench as (
  select portfolio_id, asset_id,
         (0.45 * market_weight + 0.55 * equal_weight) as raw_weight
  from held_w
),
-- Property 2: up to 8 names the book does NOT hold, from the sibling book.
not_held as (
  select portfolio_id, asset_id, raw_weight
  from (
    select b.portfolio_id,
           oh.asset_id,
           0.75::numeric as raw_weight,
           row_number() over (
             partition by b.portfolio_id order by oh.asset_id
           ) as rn
    from books b
    join portfolio_holdings oh on oh.portfolio_id = b.other_id
    where oh.shares is not null and oh.price is not null and oh.shares * oh.price > 0
      and not exists (
        select 1 from portfolio_holdings mine
        where mine.portfolio_id = b.portfolio_id
          and mine.asset_id = oh.asset_id
      )
    group by b.portfolio_id, oh.asset_id
  ) ranked
  where rn <= 8
)
select portfolio_id, asset_id, raw_weight from held_bench
union all
select portfolio_id, asset_id, raw_weight from not_held;

-- Normalize to exactly 100 per portfolio, to 4 decimal places.
create temporary table bench_norm on commit drop as
select portfolio_id, asset_id,
       round(raw_weight / sum(raw_weight) over (partition by portfolio_id) * 100.0, 4) as weight
from bench_raw;

-- Rounding leaves a residual of a few ten-thousandths. Put ALL of it on each
-- book's largest row so the stated sum is exactly 100 rather than 99.9998.
-- A benchmark whose weights do not sum to 100 produces wrong active weights
-- everywhere, so this is a correctness step and not cosmetic.
create temporary table bench_final on commit drop as
with resid as (
  select portfolio_id, 100.0 - sum(weight) as r
  from bench_norm group by portfolio_id
),
biggest as (
  select distinct on (portfolio_id) portfolio_id, asset_id
  from bench_norm order by portfolio_id, weight desc, asset_id
)
select n.portfolio_id, n.asset_id,
       n.weight + case
         when b.asset_id is not null then r.r
         else 0
       end as weight
from bench_norm n
join resid r on r.portfolio_id = n.portfolio_id
left join biggest b
  on b.portfolio_id = n.portfolio_id and b.asset_id = n.asset_id;

-- ═══ INSERT ═══════════════════════════════════════════════════════════════

insert into portfolio_benchmark_weights
  (portfolio_id, asset_id, weight, source, as_of_date)
select portfolio_id, asset_id, weight, 'TESSERACT_SYNTHETIC_DEMO', current_date
from bench_final;

-- ═══ POST-CHECKS -- any failure aborts the whole transaction ══════════════

-- 1. Weights sum to exactly 100 per portfolio. The most important assertion:
--    if this fails every active weight downstream is wrong.
do $$ declare bad text; begin
  select string_agg(format('portfolio %s sums to %s', portfolio_id, s), '; ')
    into bad
  from (
    select portfolio_id, sum(weight) as s
    from portfolio_benchmark_weights
    where source = 'TESSERACT_SYNTHETIC_DEMO'
    group by portfolio_id
  ) t
  where s <> 100.0;
  if bad is not null then
    raise exception 'post-check 1 FAILED: weights do not sum to 100 -- %', bad;
  end if;
end $$;

-- 2. Both books got rows, and every weight is positive.
do $$ declare books int; nonpos int; begin
  select count(distinct portfolio_id),
         count(*) filter (where weight <= 0)
    into books, nonpos
  from portfolio_benchmark_weights
  where source = 'TESSERACT_SYNTHETIC_DEMO';
  if books <> 2 then
    raise exception 'post-check 2 FAILED: % portfolio(s) loaded, want 2', books;
  end if;
  if nonpos <> 0 then
    raise exception 'post-check 2 FAILED: % row(s) have a non-positive weight', nonpos;
  end if;
end $$;

-- 3. The benchmark must actually DIFFER from the book, or it demonstrates
--    nothing. Assert a real active weight exists in both directions.
do $$ declare over int; under int; begin
  select
    count(*) filter (where active_w > 0.25),
    count(*) filter (where active_w < -0.25)
    into over, under
  from (
    select coalesce(pw.market_weight, 0) - coalesce(bw.weight, 0) as active_w
    from portfolio_benchmark_weights bw
    full join (
      select h.portfolio_id, h.asset_id,
             (h.shares * h.price) / sum(h.shares * h.price)
               over (partition by h.portfolio_id) * 100.0 as market_weight
      from portfolio_holdings h
      where h.portfolio_id in ('5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
                               'b7764e0d-add9-4a28-902b-5c91574213cc')
        and h.shares is not null and h.price is not null and h.shares * h.price > 0
    ) pw on pw.portfolio_id = bw.portfolio_id and pw.asset_id = bw.asset_id
    where bw.source = 'TESSERACT_SYNTHETIC_DEMO' or bw.source is null
  ) t;
  if over = 0 or under = 0 then
    raise exception
      'post-check 3 FAILED: % overweights and % underweights. A benchmark with no active weight in both directions demonstrates nothing.', over, under;
  end if;
end $$;

-- 4. The real SPY corpus is untouched.
do $$ declare before_n int; after_n int; begin
  select n into before_n from spy_before;
  select count(*) into after_n from portfolio_benchmark_weights where source = 'SPY';
  if before_n <> after_n then
    raise exception 'post-check 4 FAILED: the SPY corpus changed from % to %', before_n, after_n;
  end if;
end $$;

-- 5. Nothing was written outside Tesseract Demo.
do $$ declare n int; begin
  select count(*) into n
  from portfolio_benchmark_weights bw
  join portfolios p on p.id = bw.portfolio_id
  where bw.source = 'TESSERACT_SYNTHETIC_DEMO'
    and p.organization_id <> 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832';
  if n <> 0 then
    raise exception 'post-check 5 FAILED: % synthetic row(s) landed outside Tesseract Demo', n;
  end if;
end $$;

commit;

-- ═══ VERIFY -- safe to run on its own, any time ═══════════════════════════
-- Expect 2 rows, one per book, each summing to exactly 100.
select p.name            as portfolio,
       count(*)          as benchmark_rows,
       sum(bw.weight)    as total_weight,
       round(max(bw.weight), 3) as largest_weight,
       bw.source,
       max(bw.as_of_date) as as_of
from portfolio_benchmark_weights bw
join portfolios p on p.id = bw.portfolio_id
where bw.source = 'TESSERACT_SYNTHETIC_DEMO'
group by p.name, bw.source
order by p.name;
