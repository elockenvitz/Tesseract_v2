-- =============================================================================
-- price_history_cache — restrict shared storage to providers authorized for it
--
-- WHAT THIS PROTECTS
--
-- `price_history_cache` is global reference data: it has no organization_id,
-- and its only policy is
--
--     SELECT USING (auth.uid() IS NOT NULL)
--
-- so every row is readable by every authenticated user in every organization.
-- It has NO insert/update/delete policy at all, which means RLS denies client
-- writes outright and `service_role` is the sole writer. That part is correct
-- and is left alone.
--
-- The exposure is what a writer may put IN it. EODHD is a single-seat
-- subscription. One row of EODHD data landing in this table would redistribute
-- that subscription to every authenticated user in the product, silently, with
-- no error and no audit trail.
--
-- WHY A CHECK CONSTRAINT AND NOT RLS, A TRIGGER, OR A CODE GUARD
--
-- `service_role` BYPASSES RLS. It is the only writer here, so an RLS policy
-- cannot constrain it at all -- RLS is the wrong instrument for this job.
--
-- A check constraint is NOT bypassed by `service_role`, by `BYPASSRLS`, or by
-- any grant. It is enforced by the storage engine for every INSERT and UPDATE
-- regardless of who issues it. That makes it the only guard here that holds
-- against a privileged writer that is careless, is compromised, or was
-- deployed from a laptop with a bug in it -- all three of which have happened
-- in this repository's history.
--
-- A trigger would also fire for `service_role`, but a trigger can be disabled
-- by the table's owner (`ALTER TABLE ... DISABLE TRIGGER`), and the code guard
-- `mayPersistToSharedCache()` is a TypeScript function that any new write site
-- can simply fail to call -- as every write site currently does, since it has
-- zero callers. Neither is a boundary.
--
-- VERIFIED AGAINST PRODUCTION, TWICE, READ-ONLY:
--
--                      at writing   re-checked 2026-12-01
--     total_rows            48104                   51142
--     null_source               0                       0
--     not_yahoo_prefixed        0                       0
--     yahoo_prefixed        48104                   51142
--     distinct_sources          3                       3
--
--     sources: yahoo_chart_v8, yahoo_chart_v8_edge, yahoo_finance
--
-- The re-check matters more than the first reading. 3,038 rows arrived between
-- them, which proves the table is ACTIVELY WRITTEN -- so "every row complies"
-- is a statement about a moving corpus, and the only honest version of it is
-- one taken immediately before the apply. The writer added rows from the same
-- three sources and introduced no new value, which is the compatibility claim
-- this constraint depends on.
--
-- Every existing row satisfies the constraint, so this applies with NO
-- backfill, NO data change, and no risk of failing validation on existing
-- rows. `source` is also already NOT NULL in practice (zero nulls), and the
-- constraint treats a NULL as a violation rather than letting it through,
-- because an unlabelled row cannot be shown to be authorized.
--
-- RE-CHECK BEFORE APPLYING. Because the table is live, the apply should be
-- preceded by the same count query. A non-complying row arriving first would
-- make `ADD CONSTRAINT` fail -- loudly and harmlessly, since it validates
-- before it commits -- but the reviewer should know that is the failure mode
-- rather than discovering it.
--
-- LOCKING: `ALTER TABLE ... ADD CONSTRAINT ... CHECK` takes ACCESS EXCLUSIVE
-- on the table and validates every existing row under it. At 51k rows that is
-- a brief scan, but it blocks reads and writes for its duration -- including
-- the nightly ingestion and every chart that reads a close. It is a
-- seconds-scale operation at this size, not a migration to run during market
-- hours without reason. `NOT VALID` plus a later `VALIDATE CONSTRAINT` would
-- avoid the long lock, and is deliberately NOT used here: the whole point is
-- that no unauthorized row can exist, and `NOT VALID` leaves a window in
-- which one already does.
--
-- ROLLBACK: `ALTER TABLE public.price_history_cache DROP CONSTRAINT
-- price_history_cache_shared_source_allowlist;`. Instant, no data change, and
-- it is the only rollback needed because this migration writes no rows and
-- alters no column. Note what rollback does NOT undo: any restricted row
-- written while the constraint was absent stays written.
--
-- EXTENSIBILITY -- adding a provider is deliberately a reviewed migration
--
-- The authorized set is a literal in the constraint, not a lookup into a
-- table. That is the point, not a limitation: a check constraint cannot
-- reference another table, and if it could, widening the shared-storage
-- boundary would become a DML statement anybody with database access could
-- run. Keeping it in DDL means widening it requires a migration, a commit, a
-- review and an approved apply -- the same argument the `seed-pilot-data`
-- source-constant allowlist rests on.
--
-- To authorize another provider for SHARED storage, add its prefix here in a
-- new migration, and state in that migration why its licence permits
-- redistribution to every authenticated user. A provider whose data is NOT
-- authorized for sharing does not go here -- it goes in its own restricted,
-- entitlement-gated table.
--
-- NOT IN SCOPE: this does not create the restricted cache, does not grant any
-- entitlement, and does not enable EODHD persistence. It only makes the
-- unauthorized write impossible.
-- =============================================================================

alter table public.price_history_cache
  drop constraint if exists price_history_cache_shared_source_allowlist;

alter table public.price_history_cache
  add constraint price_history_cache_shared_source_allowlist
  check (
    source is not null
    and (
      -- Yahoo: global, unlicensed, already the sole populator of this table.
      source like 'yahoo%'
    )
  );

comment on constraint price_history_cache_shared_source_allowlist
  on public.price_history_cache is
  'Only providers whose data may be redistributed to every authenticated user '
  'may be stored in this globally readable table. service_role bypasses RLS '
  'but NOT check constraints, so this is the enforcement boundary rather than '
  'the code guard mayPersistToSharedCache(). Widening it requires a migration. '
  'A single-seat provider such as EODHD must never appear here; its data '
  'belongs in a restricted, entitlement-gated table.';
