-- Corporate action consideration: the cash leg and the successor security.
--
-- ── Why ───────────────────────────────────────────────────────────────────
--
-- `corporate_actions` can already SAY that a merger happened. It cannot say
-- what holders received. That makes the two events we need to record
-- unrecordable without flattening them into `evidence_note` free text, which
-- is exactly the thing this codebase is built not to do.
--
-- ROKU, acquired by Fox and ceased trading 2026-11-06. Each eligible share
-- converted to 0.9799 FOX Class A shares PLUS USD 95.30 cash. Today:
--
--   * the 0.9799 fits `ratio_numerator`/`ratio_denominator` as 9799/10000 --
--     but nothing in the row says 0.9799 OF WHAT. The ratio names no
--     counterparty security, so on a merger it is a number without a unit.
--   * the USD 95.30 has nowhere to go at all. There is no cash column on
--     this table.
--
-- A WIDER GAP THAN THE ONE I WENT LOOKING FOR. The absent cash column is not
-- only a merger problem. `action_type` accepts `cash_dividend` and
-- `special_dividend`, and the existing constraint
-- `corporate_actions_cash_has_no_ratio` deliberately forces their ratio
-- columns NULL -- so a cash dividend can currently record THAT it happened
-- and never HOW MUCH. Every dividend row in this table is amount-less by
-- construction. That is worth fixing in the same change because it is the
-- same missing column, not a second feature.
--
-- ── What this does NOT do ─────────────────────────────────────────────────
--
-- No holdings are touched, no shares restated, no cash posted to a
-- portfolio. This migration adds columns and constraints so the EVENT can be
-- described accurately. Applying an event to a book is
-- `corporate_action_applications`, which already exists, and is a separate
-- change that needs its own review.
--
-- ── RLS posture ───────────────────────────────────────────────────────────
--
-- UNCHANGED, and deliberately so. `corporate_actions` has RLS enabled with
-- four policies: SELECT to authenticated, and INSERT/UPDATE/DELETE to
-- platform admin only. This is global reference data with no
-- organization_id -- the documented exception in CLAUDE.md rule 5 -- because
-- a corporate action is a fact about a security, not about one tenant's view
-- of it. Adding columns to a table does not alter its policies, and these
-- columns are readable and writable under exactly the existing posture:
-- any authenticated user can read them, only a platform admin can write
-- them. No policy is widened here. No new grant is issued.

begin;

-- ── The cash leg ──────────────────────────────────────────────────────────

alter table public.corporate_actions
  add column if not exists cash_per_share numeric(20,6),
  add column if not exists cash_currency  text;

comment on column public.corporate_actions.cash_per_share is
  'Cash paid per share of security_id, in cash_currency. The cash leg of a '
  'merger or the amount of a dividend. numeric, never float: this figure '
  'reaches a user as money and binary floating point does not represent '
  'money exactly.';

comment on column public.corporate_actions.cash_currency is
  'ISO 4217 code for cash_per_share. Required whenever cash_per_share is '
  'present -- a bare amount is not a quantity of money.';

-- ── The successor security ────────────────────────────────────────────────

alter table public.corporate_actions
  add column if not exists successor_security_id uuid
    references public.securities(id) on delete restrict;

comment on column public.corporate_actions.successor_security_id is
  'The security holders RECEIVED, when it differs from security_id. On a '
  'merger or spinoff this is what ratio_numerator/ratio_denominator are a '
  'ratio OF: without it the ratio has no unit. NULL on actions where the '
  'security is unchanged (a split, a ticker change, a delisting).';

create index if not exists corporate_actions_successor_security_id_idx
  on public.corporate_actions (successor_security_id)
  where successor_security_id is not null;

-- ── Constraints ───────────────────────────────────────────────────────────
--
-- Each one is dropped first, because Postgres has no
-- `add constraint if not exists` and the columns above DO use
-- `if not exists`. Without this the migration is half idempotent: a second
-- run skips the columns and then fails on the first constraint.
--
-- I know that because I ran it twice and got psql exit 3. The first time I
-- checked, `$?` read 0 -- it was the exit code of the `head` the output was
-- piped through, not psql's. A pipe had masked the failure, which is the
-- same trap that has hidden a guard result in this repo before.
--
-- The whole file is one transaction, so even without this a failed re-run
-- rolls back and leaves nothing half-applied. This is about not handing
-- someone a red workflow run that looks like a real problem when they
-- dispatch the same migration twice.
alter table public.corporate_actions
  drop constraint if exists corporate_actions_cash_needs_currency,
  drop constraint if exists corporate_actions_cash_non_negative,
  drop constraint if exists corporate_actions_cash_currency_shape,
  drop constraint if exists corporate_actions_successor_is_different,
  drop constraint if exists corporate_actions_merger_states_consideration,
  drop constraint if exists corporate_actions_merger_ratio_needs_successor;

-- An amount of money needs a currency. A bare 95.30 is not a quantity.
-- Written as a biconditional so neither column can appear without the other:
-- a currency with no amount is equally meaningless.
alter table public.corporate_actions
  add constraint corporate_actions_cash_needs_currency
  check ((cash_per_share is null) = (cash_currency is null));

-- Cash is an amount, not a direction. Zero is allowed because a terminated
-- action can legitimately pay nothing; negative is not a thing a holder
-- RECEIVES, and would silently invert any arithmetic downstream.
alter table public.corporate_actions
  add constraint corporate_actions_cash_non_negative
  check (cash_per_share is null or cash_per_share >= 0);

-- Currency is a 3-letter ISO 4217 code, uppercase. Narrow deliberately: the
-- display layer branches on currency (GBp is pence, not pounds), so a
-- lowercase or 4-character value here surfaces as a wrong number rather
-- than an error.
alter table public.corporate_actions
  add constraint corporate_actions_cash_currency_shape
  check (cash_currency is null or cash_currency ~ '^[A-Z]{3}$');

-- A successor security must actually be a different one. Pointing it at
-- security_id says "holders received the thing they already held", which is
-- not an event.
alter table public.corporate_actions
  add constraint corporate_actions_successor_is_different
  check (successor_security_id is null or successor_security_id <> security_id);

-- A merger or spinoff must state SOME consideration: shares of a successor,
-- cash, or both. Without this the table accepts a merger row that records
-- the date and nothing a holder received, which is the hole this migration
-- exists to close.
--
-- Deliberately NOT extended to the other action types. A delisting may pay
-- nothing. A ticker change pays nothing by definition. Requiring
-- consideration there would make correct rows unwritable.
alter table public.corporate_actions
  add constraint corporate_actions_merger_states_consideration
  check (
    action_type not in ('merger','spinoff')
    or successor_security_id is not null
    or cash_per_share is not null
  );

-- A ratio on a merger or spinoff needs a successor to be a ratio OF. This is
-- the specific defect that made 0.9799 meaningless.
alter table public.corporate_actions
  add constraint corporate_actions_merger_ratio_needs_successor
  check (
    action_type not in ('merger','spinoff')
    or ratio_numerator is null
    or successor_security_id is not null
  );

commit;
