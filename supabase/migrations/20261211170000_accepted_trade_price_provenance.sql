-- Record where a committed trade's price came from, and when it was true.
--
-- ── The gap ───────────────────────────────────────────────────────────────
--
-- `accepted_trades` is the only committed trade in this system. It stores
-- `price_at_acceptance numeric` and NOTHING ELSE about that price: no basis,
-- no as-of date, no record of whether the price was accepted only because a
-- caller waived a staleness rule.
--
-- That is not an oversight in the application layer. `CreateAcceptedTradeInput`
-- already carries `price_basis`, `price_as_of`, `allow_stale_basis` and
-- `allow_severely_stale_basis`; `assertTradePriceIsBookable` reads them at the
-- write boundary and refuses an unsourced or undated price. Then the insert
-- DISCARDS them, because the columns do not exist. Measured on production
-- 2026-12-11: 56 accepted trades, 52 of them priced, zero carrying any
-- provenance.
--
-- `src/lib/market-data/sizing-price.ts` states the requirement itself, about
-- the `gated` verdict flag:
--
--     "Callers must record this on whatever they write, so that a trade sized
--      off a four-week-old book mark can be found later."
--
-- No caller can. This migration gives them somewhere to put it.
--
-- It matters because of what the gate exists to stop. A price of 100.00 is
-- positive, and a five-month-old carrying mark is positive. The two known
-- contaminations in this book are a literal 100 that booked 16,550 shares of
-- ABT, and a 228.50 book mark that bought 743 shares where the real close
-- bought about 510. Both would be findable in one query with these columns,
-- and are currently findable only by hand.
--
-- ── What the columns mean ─────────────────────────────────────────────────
--
-- price_basis   OUR ladder, not the provider's: 'live_quote', 'stored_close'
--               or 'book_mark'. The vocabulary is `PriceBasis` in
--               sizing-price.ts and there is deliberately no 'unknown'
--               member -- a price whose basis nobody recorded is refused
--               rather than labelled.
--
-- price_as_of   When the price was TRUE. Never when it was read. NULL for a
--               'book_mark' BY CONSTRUCTION: `portfolio_holdings` has no
--               column recording when its `price` was last a market price,
--               and `apply_trade_to_holdings` copies marks forward onto
--               today, so one trade in a book re-dates every mark in it.
--               Passing the snapshot date here is the defect that made an
--               untouched book warn and a traded book read clean.
--
-- price_gated   TRUE when the price was usable only because the caller
--               waived a staleness rule. Always TRUE for a book mark. This is
--               the flag the comment above asks to be recorded, and it is the
--               one that makes "which trades were sized off something we knew
--               was stale" a query instead of an investigation.
--
-- ── Why nothing is backfilled ─────────────────────────────────────────────
--
-- The 52 existing priced trades get NULL on all three. Their provenance is
-- genuinely unknown, and inventing it -- defaulting them to 'stored_close',
-- say -- would convert "we do not know" into a false claim that survives
-- every future audit. NULL here means "committed before provenance was
-- persisted", which is true and checkable.
--
-- ── Why the constraint is NOT VALID ───────────────────────────────────────
--
-- `not valid` constrains new and updated rows while leaving the 52 existing
-- ones alone. Validating it would require either backfilling a lie or
-- deleting committed trades, and neither is acceptable for a financial
-- record. Do NOT run `VALIDATE CONSTRAINT` on this without a separate,
-- reasoned decision about those rows.
--
-- The predicate is a mirror of what `assessSizingPrice` already refuses, so
-- it cannot reject a write the application would have allowed. It is
-- deliberately narrower than the application gate in one way: it says nothing
-- about staleness, because an age threshold belongs where the clock is, not
-- in a CHECK that is evaluated years later against a different "now".
--
-- The three shapes the application deliberately PASSES THROUGH are exempt,
-- for the reason the service records: a decision must survive a missing
-- price, and refusing here would delete the decision to prevent a write that
-- was already impossible.
--
--   * no share quantity        -- nothing moves, nothing to protect
--   * no price, or price <= 0  -- `apply_trade_to_holdings` already refuses
--
-- ── RLS posture ───────────────────────────────────────────────────────────
--
-- UNCHANGED, and verified rather than assumed, 2026-12-11:
--
--   * RLS is enabled on `accepted_trades` (relrowsecurity = true).
--   * Four policies exist, one per verb, every one scoped to `authenticated`.
--     `anon` holds the table grant but has no policy, so RLS denies it.
--   * Grants are TABLE-level, not column-level (`information_schema.
--     column_privileges` returns no rows for these grantees), so new columns
--     inherit the existing grants and no GRANT is needed. A column-level
--     regime would have silently made these columns unwritable by the client.
--   * The UPDATE policy has `USING` and no `WITH CHECK`. That is not a hole:
--     Postgres uses the USING expression as the WITH CHECK expression when
--     the latter is omitted, so a row cannot be updated into another org's
--     portfolio.
--
-- Adding nullable columns to an existing table changes no policy and widens
-- no access. No policy is created, altered or dropped here.

alter table public.accepted_trades
  add column if not exists price_basis text null,
  add column if not exists price_as_of timestamptz null,
  add column if not exists price_gated boolean null;

comment on column public.accepted_trades.price_basis is
  'Our price ladder for price_at_acceptance: live_quote | stored_close | book_mark. NULL means the trade was committed before provenance was persisted (on or before 2026-12-11). Never invent a value here.';

comment on column public.accepted_trades.price_as_of is
  'When price_at_acceptance was TRUE, not when it was read. NULL by construction for a book_mark, because portfolio_holdings records no such date.';

comment on column public.accepted_trades.price_gated is
  'TRUE when the price was usable only because the caller waived a staleness rule. Always TRUE for a book mark.';

-- Mirrors `assessSizingPrice`. See the header for why NOT VALID, and for the
-- three exempt shapes.
alter table public.accepted_trades
  drop constraint if exists accepted_trades_price_provenance;

alter table public.accepted_trades
  add constraint accepted_trades_price_provenance check (
    -- Exempt: the shapes the application gate passes through on purpose.
    price_at_acceptance is null
    or price_at_acceptance <= 0
    or (target_shares is null and delta_shares is null)
    -- Constrained: a positive price on a trade that moves a position.
    or (
      /*
       * ── `is not null` FIRST, and it is the whole constraint ─────────────
       *
       * Without this clause the constraint accepted the very row it was
       * written to reject. `price_basis in (...)` with a NULL basis evaluates
       * to NULL, not false. So the whole expression came out
       * `false or false or false or NULL` = NULL -- and a CHECK constraint
       * PASSES on NULL. A priced, position-moving trade with no provenance at
       * all went straight in.
       *
       * It also made `not valid` pointless: `VALIDATE CONSTRAINT` succeeded
       * against a table holding exactly such a row, because that row
       * evaluated to NULL too. The marker looked load-bearing and was
       * carrying nothing.
       *
       * Found by applying this migration to an isolated PostgreSQL 17.11
       * cluster and inserting the row it is supposed to refuse. It reported
       * `INSERT 0 1`. The suite that shipped with it asserted on the SQL
       * TEXT -- that `not valid` appeared, that the column names appeared --
       * and every one of those assertions was true of a constraint that
       * checked nothing. Three-valued logic does not announce itself in
       * source.
       *
       * The three clauses below are already NULL-safe (`is null`,
       * `is not null`, `is true`). It was only the set membership that
       * leaked.
       */
      price_basis is not null
      and price_basis in ('live_quote', 'stored_close', 'book_mark')
      -- Anything but a book mark must say when the price was true.
      and (price_basis = 'book_mark' or price_as_of is not null)
      -- A book mark is undated by construction, and always gated.
      and (price_basis <> 'book_mark' or (price_as_of is null and price_gated is true))
    )
  ) not valid;

-- Finding the two known contamination shapes becomes one query. Partial, so
-- it costs nothing on the rows that are fine.
create index if not exists accepted_trades_price_gated_idx
  on public.accepted_trades (portfolio_id, created_at desc)
  where price_gated is true;
