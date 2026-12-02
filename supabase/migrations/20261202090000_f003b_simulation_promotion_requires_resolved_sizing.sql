-- F-003b: a simulation-sourced trade may not be CREATED without resolved
-- sizing. Server-side, so a direct RPC or raw PostgREST insert cannot bypass
-- the client guard in `bulkPromoteFromSimulation`.
--
-- ── What this refuses ─────────────────────────────────────────────────────
--
-- One row shape, and only one:
--
--     source = 'simulation'
--     AND coalesce(target_shares, delta_shares) IS NULL
--     AND price_at_acceptance IS NULL
--
-- which is the production row this exists to prevent another of:
--
--     MSFT  source simulation  sizing_input '+0.5'
--     target_shares NULL  delta_shares NULL  price_at_acceptance NULL
--     execution_status 'in_progress'   portfolio Global Equity Core
--
-- A committed trade carrying an instruction and no quantity. It can never
-- execute -- `apply_trade_to_holdings` returns `applied: false` with no share
-- quantity, so nothing moves -- and nothing said so.
--
-- ── What this deliberately does NOT refuse ────────────────────────────────
--
-- Rows with no quantity whose source is NOT 'simulation'. Three exist in
-- production and all three are legitimate:
--
--     AAPL  inbox  '7.75'   an Inbox accept that could not be priced
--     CLOV  inbox  'pair'   awaiting sizing
--     ORCL  inbox  '2'      awaiting sizing
--
-- The service states the invariant those depend on: "a decision is never lost
-- because it could not be priced". Refusing them would delete a decision in
-- order to prevent a write that was already impossible. A promotion is
-- different in kind: it is the act of committing an ALREADY RESOLVED number,
-- so an unresolved one has nothing to commit.
--
-- A simulation row with shares and no price is also allowed through, for the
-- same reason the service allows it: the apply RPC refuses, the trade rests at
-- `not_started`, and the reason lands on `execution_note`. The decision
-- survives, visibly unexecuted. What is refused is the row that has NEITHER.
--
-- ── Why a trigger and not a CHECK constraint ──────────────────────────────
--
-- A CHECK -- even one added NOT VALID -- is re-evaluated whenever a row is
-- UPDATED, including a row that predates it. The MSFT row violates the
-- predicate, so a CHECK would make that row permanently immutable: any later
-- attempt to cancel it, annotate it, or fill in its sizing would be rejected
-- by the very constraint meant to stop more of them appearing. The brief
-- preserves that row as evidence AND leaves its disposition open, so locking
-- it is the wrong outcome.
--
-- A BEFORE INSERT trigger enforces at the only moment the defect happens --
-- creation -- and leaves every existing row fully curatable. It also carries
-- a message a human can act on, which a CHECK violation does not.
--
-- ── Existing data ─────────────────────────────────────────────────────────
--
-- Nothing is validated, rewritten or deleted. The MSFT row is untouched and
-- remains exactly as it is.

create or replace function public.assert_simulation_sizing_resolved()
returns trigger
language plpgsql
as $$
begin
  if new.source = 'simulation'
     and coalesce(new.target_shares, new.delta_shares) is null
     and new.price_at_acceptance is null
  then
    raise exception
      'F-003b: refusing to commit a simulation trade with no resolved sizing (asset_id %, sizing_input %). A promotion commits a number the simulation already resolved; re-size in Trade Lab and promote again.',
      new.asset_id, coalesce(new.sizing_input, '(none)')
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

comment on function public.assert_simulation_sizing_resolved() is
  'F-003b. Refuses INSERT of a source=''simulation'' accepted_trade carrying '
  'neither a share quantity nor a price. Inbox and ad-hoc rows with no '
  'quantity are deliberately unaffected: a decision must survive a missing '
  'price. Enforces on INSERT only, so the preserved MSFT evidence row stays '
  'curatable.';

drop trigger if exists trg_assert_simulation_sizing_resolved on public.accepted_trades;

create trigger trg_assert_simulation_sizing_resolved
  before insert on public.accepted_trades
  for each row
  execute function public.assert_simulation_sizing_resolved();

/*
 * Grants: none added.
 *
 * A trigger function is executed by the engine as part of the statement that
 * fired it, not called by the client, so it needs no EXECUTE grant. It is
 * deliberately NOT `security definer` -- it reads only the row being inserted
 * and touches no other table, so it needs no privilege beyond the caller's.
 * Per this project's default-grants note, every public function is born
 * anon-executable; this one being invoker-rights and argument-free means
 * calling it directly does nothing but fail on a missing trigger context.
 *
 * RLS posture: unchanged. This adds no table, view or policy, and reads no
 * row other than NEW. It narrows what may be INSERTED into
 * `accepted_trades`; it does not widen who may insert, select, update or
 * delete anything. The existing `accepted_trades` policies continue to be the
 * only thing deciding access.
 */
