-- ===========================================================================
-- ROLLBACK for 04-demo-synthetic-benchmarks.sql
--
-- RUN AS ONE SUBMISSION in the Supabase SQL editor.
--
-- Deletes ONLY rows whose source is the literal 'TESSERACT_SYNTHETIC_DEMO'.
-- The real SPY corpus is matched by neither the source predicate nor the
-- portfolio predicate, and post-check 2 asserts its row count is unchanged.
--
-- This is a complete rollback: the two Demo books held ZERO benchmark rows
-- before the load, so deleting the synthetic rows restores the exact prior
-- state. Nothing else referenced them.
-- ===========================================================================

begin;

create temporary table spy_before on commit drop as
select count(*) as n from portfolio_benchmark_weights where source = 'SPY';

create temporary table synth_before on commit drop as
select count(*) as n from portfolio_benchmark_weights
where source = 'TESSERACT_SYNTHETIC_DEMO';

-- Guard: there must be something to remove, and it must be only Demo rows.
do $$ declare n int; stray int; begin
  select count(*) into n from portfolio_benchmark_weights
  where source = 'TESSERACT_SYNTHETIC_DEMO';
  if n = 0 then
    raise exception 'rollback guard: no synthetic benchmark rows found. Nothing to do. STOP.';
  end if;

  select count(*) into stray
  from portfolio_benchmark_weights bw
  join portfolios p on p.id = bw.portfolio_id
  where bw.source = 'TESSERACT_SYNTHETIC_DEMO'
    and p.organization_id <> 'af5ca65e-e645-4ec9-8d78-f7ead9ec6832';
  if stray <> 0 then
    raise exception
      'rollback guard: % synthetic row(s) sit outside Tesseract Demo. Investigate before deleting. STOP.', stray;
  end if;
end $$;

-- ═══ DOWN ═════════════════════════════════════════════════════════════════

delete from portfolio_benchmark_weights
where source = 'TESSERACT_SYNTHETIC_DEMO';

-- ═══ POST-CHECKS ══════════════════════════════════════════════════════════

-- 1. Every synthetic row is gone, and the Demo books are back to zero.
do $$ declare synth int; demo int; begin
  select count(*) into synth from portfolio_benchmark_weights
  where source = 'TESSERACT_SYNTHETIC_DEMO';
  select count(*) into demo from portfolio_benchmark_weights
  where portfolio_id in ('5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
                         'b7764e0d-add9-4a28-902b-5c91574213cc');
  if synth <> 0 then
    raise exception 'rollback post-check 1 FAILED: % synthetic row(s) remain', synth;
  end if;
  if demo <> 0 then
    raise exception
      'rollback post-check 1 FAILED: the Demo books still hold % benchmark row(s), which is not the pre-load state', demo;
  end if;
end $$;

-- 2. The real SPY corpus is untouched. This is the assertion that proves the
--    delete was scoped by source and not by table.
do $$ declare before_n int; after_n int; begin
  select n into before_n from spy_before;
  select count(*) into after_n from portfolio_benchmark_weights where source = 'SPY';
  if before_n <> after_n then
    raise exception 'rollback post-check 2 FAILED: the SPY corpus changed from % to %', before_n, after_n;
  end if;
end $$;

commit;

-- ═══ VERIFY ═══════════════════════════════════════════════════════════════
-- Expect synthetic_rows 0, demo_rows 0, and spy_rows at its original figure.
select
  (select count(*) from portfolio_benchmark_weights
    where source = 'TESSERACT_SYNTHETIC_DEMO') as synthetic_rows,
  (select count(*) from portfolio_benchmark_weights
    where portfolio_id in ('5484b0a1-2577-48a9-9d5d-3dd7c70dd6e5',
                           'b7764e0d-add9-4a28-902b-5c91574213cc')) as demo_rows,
  (select count(*) from portfolio_benchmark_weights where source = 'SPY') as spy_rows;
