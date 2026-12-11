-- ===========================================================================
-- The snapshot summary becomes a DERIVED fact, maintained by the database.
--
-- ── What is wrong today, measured on production 2026-12-11 ────────────────
--
-- Of 32 portfolios that have any holdings snapshot, the LATEST snapshot of
-- 14 carries a `total_market_value` that disagrees with the sum of that same
-- snapshot's own positions by more than a dollar. The largest book claims
-- 250,001,554.45 against positions summing to 246,251,520.58.
--
-- ── The cause, established rather than guessed ────────────────────────────
--
-- I first assumed seeded junk, because ten of the fourteen claim the
-- IDENTICAL 33,625,507.07. That was half the story and the wrong half. Three
-- measurements settled it:
--
--   * All 14 drifting portfolios are `paper` or `manual_eod` -- the only two
--     holdings modes where executing a trade reflects into holdings.
--   * 5 of the 14 have a position row written more than a minute after the
--     snapshot row was created. The other 9 are explained by `update` and
--     `delete`, neither of which moves `created_at`.
--   * ZERO consistent portfolios have a later position write. Every
--     portfolio with one is drifting. No counterexample.
--
-- `accepted-trade-service` reflects an executed trade into the LATEST
-- snapshot: it upserts a position, updates `shares`, or deletes the row when
-- the position closes. It never touches `total_market_value` or
-- `total_positions`. So the identical claimed figure is the frozen upload,
-- and the differing actual figures are the trades that happened afterwards.
--
-- Both holdings Edge writers have a second, narrower version of the same
-- problem: they write the summary BEFORE the positions it describes, so a
-- failed position write leaves the summary describing an upload that never
-- landed.
--
-- ── Why a trigger and not a stored procedure ──────────────────────────────
--
-- The obvious fix is one RPC that writes snapshot and positions in a single
-- transaction, and every caller switched to it. That fixes the callers I
-- change. It does nothing for:
--
--   * `accepted-trade-service`'s two trade-reflection paths, which are the
--     actual cause;
--   * `carry_forward_holdings_all_portfolios` and
--     `carry_forward_holdings_for_portfolio`, which COPY the previous
--     snapshot's cached aggregates rather than deriving them from the
--     positions they copy -- so an inconsistent snapshot propagates forward
--     every day, forever;
--   * the holdings-diff job, the seeder, and anything added next year.
--
-- A trigger on the positions table makes the invariant STRUCTURAL. It holds
-- for every writer, including the ones this change does not touch and the
-- ones that do not exist yet, and it runs inside whatever transaction did
-- the write -- so a rolled-back position write rolls back the summary with
-- it. That is the "partial failure" case answered properly, rather than by
-- reordering two statements and hoping.
--
-- It also answers the carry-forward propagation for free: those functions
-- copy the positions, the trigger fires on that copy, and the stale
-- aggregate they inserted a moment earlier is overwritten with the derived
-- truth. They need no edit.
--
-- ── STATEMENT level, with transition tables, deliberately ─────────────────
--
-- A row-level trigger would recompute the whole snapshot once per row: a
-- 149-symbol upload would run 149 full aggregations over its own positions.
-- `REFERENCING NEW TABLE` / `OLD TABLE` with `FOR EACH STATEMENT` gives one
-- recompute per statement regardless of row count.
--
-- ── NULL, not zero, for the value ────────────────────────────────────────
--
-- `sum(market_value)` over rows that are all NULL returns NULL in Postgres,
-- which is exactly the wanted semantics and is why it is not wrapped in
-- `coalesce`. Zero would assert the book is worth nothing, and a sizing
-- surface dividing a target weight by it gets an infinity or a silent
-- zero-share order. A priced position among unpriced ones contributes its
-- value rather than poisoning the sum -- `sum` ignores NULLs -- which agrees
-- with `sumLivePositions` in `pro-forma-baseline-service`, deliberately.
--
-- `total_positions` is `count(*)`, where zero IS the honest answer: a
-- snapshot with no position rows holds no positions.
--
-- ── What this migration does NOT do ──────────────────────────────────────
--
-- It does NOT backfill the 14 rows. Their provenance is now understood but
-- the correct historical value is not recoverable -- the summary was frozen
-- at upload and the positions moved underneath it, so neither number is "the
-- truth as of the snapshot date". Rewriting them would be inventing history.
--
-- Note the consequence plainly: the next time ANY position under one of
-- those snapshots changes, the trigger fires and the summary becomes
-- consistent with the positions at that moment. That is the invariant
-- working, not a backfill, but it does mean those rows will change on their
-- own eventually.
-- ===========================================================================

create or replace function public.recompute_holdings_snapshot_totals()
returns trigger
language plpgsql
-- SECURITY INVOKER (the default), stated because it matters: the trigger
-- must carry no privilege of its own. It runs as whoever wrote the position,
-- updating the parent of a row that writer was already allowed to write. A
-- DEFINER trigger here would be a way to update a snapshot you cannot
-- otherwise reach.
--
-- `search_path` is still pinned: a trigger function resolves `public` at run
-- time under the writer's path otherwise.
set search_path to 'public'
as $$
declare
  v_touched uuid[];
begin
  /*
   * Which snapshots this statement disturbed. Both transition tables,
   * because an UPDATE that moves a position between snapshots -- which
   * nothing does today, but the FK permits -- disturbs two.
   *
   * `tg_op` guards the table references: referencing OLD TABLE in an INSERT
   * trigger is a runtime error, not a no-op.
   */
  if tg_op = 'INSERT' then
    select array_agg(distinct snapshot_id) into v_touched from new_rows;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct snapshot_id) into v_touched from old_rows;
  else
    select array_agg(distinct s) into v_touched
      from (
        select snapshot_id as s from new_rows
        union
        select snapshot_id as s from old_rows
      ) u;
  end if;

  if v_touched is null or cardinality(v_touched) = 0 then
    return null;
  end if;

  /*
   * One UPDATE ... FROM over the disturbed snapshots.
   *
   * A LEFT JOIN, not an inner one: a statement that deletes every position
   * of a snapshot must leave that snapshot saying 0 positions and NULL
   * value, not leave its stale figures standing. An inner join would skip
   * it, which is the exact failure this trigger exists to prevent.
   */
  update public.portfolio_holdings_snapshots s
     set total_positions   = coalesce(agg.n, 0),
         total_market_value = agg.v
    from unnest(v_touched) as t(id)
    left join (
      select p.snapshot_id, count(*) as n, sum(p.market_value) as v
        from public.portfolio_holdings_positions p
       where p.snapshot_id = any(v_touched)
       group by p.snapshot_id
    ) agg on agg.snapshot_id = t.id
   where s.id = t.id
     -- Write only on a real change. Without this, every trade on an already
     -- consistent book issues a no-op UPDATE, taking a row lock and burning
     -- a WAL record. `is distinct from` and not `<>`, because both columns
     -- are nullable and `null <> null` is null.
     and (s.total_positions is distinct from coalesce(agg.n, 0)
          or s.total_market_value is distinct from agg.v);

  return null;
end;
$$;

comment on function public.recompute_holdings_snapshot_totals() is
  'Keeps portfolio_holdings_snapshots.total_positions and total_market_value '
  'derived from portfolio_holdings_positions. Statement-level so a bulk '
  'upsert recomputes once. See migration 20261211210000 for why this is a '
  'trigger rather than a stored procedure.';

-- Three triggers rather than one: a single trigger cannot declare both
-- transition tables for all three events, because Postgres rejects
-- `REFERENCING OLD TABLE` on an INSERT trigger and `NEW TABLE` on a DELETE
-- trigger. The function branches on `tg_op` to match.
drop trigger if exists trg_holdings_positions_totals_ins
  on public.portfolio_holdings_positions;
create trigger trg_holdings_positions_totals_ins
  after insert on public.portfolio_holdings_positions
  referencing new table as new_rows
  for each statement
  execute function public.recompute_holdings_snapshot_totals();

drop trigger if exists trg_holdings_positions_totals_upd
  on public.portfolio_holdings_positions;
create trigger trg_holdings_positions_totals_upd
  after update on public.portfolio_holdings_positions
  referencing new table as new_rows old table as old_rows
  for each statement
  execute function public.recompute_holdings_snapshot_totals();

drop trigger if exists trg_holdings_positions_totals_del
  on public.portfolio_holdings_positions;
create trigger trg_holdings_positions_totals_del
  after delete on public.portfolio_holdings_positions
  referencing old table as old_rows
  for each statement
  execute function public.recompute_holdings_snapshot_totals();

-- ===========================================================================
-- The snapshot side. Without this the triggers above have a HOLE, and it is
-- the one the whole exercise started from.
--
-- ── The hole, reproduced before it was closed ─────────────────────────────
--
-- An upload is two separate PostgREST requests, which are two separate
-- transactions. Request 1 commits the snapshot row carrying the writer's
-- CLAIM. Request 2 writes the positions. If request 2 fails or never
-- happens, no position is ever written -- so the trigger above never fires,
-- and the claim stands unchallenged over zero positions.
--
-- Measured on the scratch cluster with only the position triggers installed:
--
--     HOLE CONFIRMED: orphan snapshot still claims 250000000 / 149
--                     with ZERO positions
--
-- A trigger that reacts to position writes cannot fix a case where no
-- position is written. Reordering the two statements cannot either: whatever
-- order they are in, each commits alone.
--
-- ── The fix: the claim is never accepted in the first place ───────────────
--
-- A BEFORE trigger on the snapshot row overwrites both columns with the
-- derived values on every insert and every update. For a brand-new snapshot
-- that is `0` positions and `NULL` value, which is the honest description of
-- a snapshot with nothing under it -- and it is what an interrupted upload
-- now leaves behind instead of a $250m claim.
--
-- This makes the three upload writers' payload genuinely inert rather than
-- merely redundant. They can keep sending it; it is discarded. That is why
-- no writer needs to change and why there is no deployment-ordering hazard
-- in either direction.
--
-- ── Row level, necessarily ───────────────────────────────────────────────
--
-- A BEFORE trigger has to be row-level to modify NEW. That is fine here:
-- snapshot writes are one row per portfolio per day plus the position
-- trigger's own updates, not bulk. The position triggers stay statement-level
-- where the row counts actually are.
--
-- Column defaults are applied before BEFORE triggers run, so `new.id` is
-- populated on INSERT even when it comes from `gen_random_uuid()`.
--
-- ── Deliberate redundancy ────────────────────────────────────────────────
--
-- The position triggers compute the aggregates and UPDATE them; this trigger
-- then recomputes the same values from the same committed state and arrives
-- at the same answer. Two aggregations per position statement instead of
-- one, which on a 149-symbol upload is two rather than one -- not a cost
-- worth optimising against a correctness invariant.
--
-- Kept redundant on purpose: each trigger is independently correct, so
-- neither depends on the other being present or right.
--
-- ── One consequence, stated rather than discovered later ─────────────────
--
-- A manual `UPDATE ... SET total_market_value = ...` is now silently
-- overridden, because the summary has exactly one owner and it is the
-- positions table. That removes the "repair the 14 rows by hand" option
-- without disabling the trigger first -- which is moot, since the decision
-- was to leave them, and they will become consistent on their own the next
-- time a position under them changes.
--
-- It also means an unrelated update to a snapshot row -- editing `notes`,
-- say -- recomputes the aggregates. That is the invariant applying, not a
-- side effect to work around.
-- ===========================================================================

create or replace function public.force_holdings_snapshot_totals()
returns trigger
language plpgsql
-- SECURITY INVOKER, for the same reason as the function above: it must carry
-- no privilege of its own. It only reads positions and rewrites two fields of
-- the row being written.
set search_path to 'public'
as $$
begin
  /*
   * `count(*)` always yields a number -- 0 for a snapshot with no positions,
   * which is the honest answer. `sum(market_value)` yields NULL when nothing
   * is priced, which is also the honest answer and is why neither is
   * coalesced into the other's shape.
   */
  select count(*), sum(p.market_value)
    into new.total_positions, new.total_market_value
    from public.portfolio_holdings_positions p
   where p.snapshot_id = new.id;

  return new;
end;
$$;

comment on function public.force_holdings_snapshot_totals() is
  'Overwrites portfolio_holdings_snapshots.total_positions and '
  'total_market_value with values derived from portfolio_holdings_positions '
  'on every insert and update, so a writer''s claim can never survive -- '
  'including the orphan-snapshot case where no position write ever fires the '
  'statement triggers. See migration 20261211210000.';

drop trigger if exists trg_holdings_snapshot_totals_forced
  on public.portfolio_holdings_snapshots;
create trigger trg_holdings_snapshot_totals_forced
  before insert or update on public.portfolio_holdings_snapshots
  for each row
  execute function public.force_holdings_snapshot_totals();
