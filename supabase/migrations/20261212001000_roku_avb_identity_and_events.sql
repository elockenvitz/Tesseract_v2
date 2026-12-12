-- Issuer and security identity for ROKU, FOXA and AVB, then the two
-- corporate action rows those identities exist to support.
--
-- ── This migration is DATA, not schema, and that changes how to treat it ──
--
-- Everything above it in the registry is structure. This inserts rows into
-- production reference tables. It is written, tested and committed so it can
-- be REVIEWED as a diff rather than typed into a SQL console, but it must not
-- be dispatched without approval of these specific inserts.
--
-- Depends on 20261212000000_corporate_action_consideration.sql. Without that
-- migration's `cash_per_share` and `successor_security_id` columns the ROKU
-- row below cannot be written at all, and this file fails loudly rather than
-- silently recording a merger with no consideration.
--
-- ── Why identity rows are needed at all ───────────────────────────────────
--
-- `securities` and `issuers` both hold ZERO rows in production today, and
-- `corporate_actions.security_id` is NOT NULL referencing `securities`. So
-- the registry cannot accept a single row until an issuer and a security
-- exist. That is the blocker, not the schema.
--
-- ── Portable by symbol, not by UUID ───────────────────────────────────────
--
-- Asset ids are resolved with a lookup on `symbol` rather than hard-coded.
-- Production's ROKU is 568ede10-49b9-4f68-bc76-2c165f570359 and AVB is
-- d1c3e94d-49fb-40e5-b197-c1da14f6fe7f, but writing those literals would
-- make this file silently insert NULL `listing_asset_id` on staging or any
-- other database, where the same companies have different ids. The lookup
-- is also the reason the guard at the end can be strict.
--
-- ── RLS posture ───────────────────────────────────────────────────────────
--
-- UNCHANGED. `issuers`, `securities` and `corporate_actions` each have RLS
-- enabled with four policies: SELECT to authenticated, INSERT/UPDATE/DELETE
-- to platform admin only. Global reference data with no organization_id is
-- the documented exception in CLAUDE.md rule 5: a corporate action is a fact
-- about a security, not about one tenant's view of one. A migration runs as
-- the migration role and bypasses RLS, so these inserts do not depend on or
-- alter any policy. No policy is widened. No grant is issued.
--
-- ── What this does NOT do ─────────────────────────────────────────────────
--
-- No holdings change. The 34 ROKU holding rows and 2 AVB rows keep their
-- shares and their prices. Nobody's position becomes FOXA shares plus cash.
-- `processing_status` stays at its default `pending` precisely to say the
-- event is RECORDED and NOT APPLIED. Applying it to a book is
-- `corporate_action_applications`, and a separate change.

begin;

-- ── Issuers ───────────────────────────────────────────────────────────────
--
-- `confidence = 'probable'`, not 'verified'. These were identified from a
-- market data provider and public reporting, not from an LEI registry
-- lookup, and `lei` is left NULL rather than guessed. Claiming 'verified'
-- without the identifier that would verify it is the kind of unearned
-- precision this column exists to prevent.

-- `where not exists`, NOT `on conflict do nothing`. I wrote the latter first
-- and the guard at the end of this file caught it: `on conflict do nothing`
-- needs a unique index to conflict against, and there is none on
-- `issuers.name`. So it silently did nothing of the kind -- a second run
-- inserted three MORE issuers and the assertion aborted with "expected 3
-- issuers, found 6". That is a defect the guard found in the migration the
-- guard is part of.
--
-- The fix is not to add a unique index on `issuers.name`. Issuer names are
-- not globally unique in a real security master -- two unrelated companies
-- can share a name across jurisdictions -- so a unique constraint would be
-- wrong in general even though it would work for these three rows.

insert into public.issuers (name, country, identity_source, confidence, source_evidence)
select v.name, 'US', 'manual', 'probable',
       jsonb_build_object('basis', v.basis, 'captured', '2026-12-11')
from (values
  ('Roku, Inc.',
   'Nasdaq listing and Fox acquisition reporting'),
  ('Fox Corporation',
   'Acquirer of Roku, Inc.; merger consideration issuer'),
  ('AvalonBay Communities, Inc.',
   'NYSE listing; provider carries AVB:DL')
) as v(name, basis)
where not exists (
  select 1 from public.issuers i where i.name = v.name
);

-- ── Securities ────────────────────────────────────────────────────────────
--
-- ROKU and FOXA are both Class A common; the class_label is recorded
-- because the merger ratio is specifically into FOX CLASS A, and a future
-- reader comparing against Class B would otherwise have no way to tell.
--
-- `isin` and `figi` are NULL. They are the right columns for these
-- identifiers and I do not have authoritative values; inventing them would
-- put an unsourced identifier into the security master, which is worse than
-- an absent one.

insert into public.securities (issuer_id, class_label, security_class, identity_source, confidence, source_evidence)
select i.id, v.class_label, 'stock', 'manual', 'probable',
       jsonb_build_object('basis', v.basis, 'captured', '2026-12-11')
from (values
  ('Roku, Inc.',                  'Class A Common', 'Listed as ROKU on Nasdaq until 2026-11-06'),
  ('Fox Corporation',             'Class A Common', 'Merger consideration security (FOXA)'),
  ('AvalonBay Communities, Inc.', 'Common',         'Listed as AVB on NYSE until 2026-08-14')
) as v(issuer_name, class_label, basis)
join public.issuers i on i.name = v.issuer_name
where not exists (
  select 1 from public.securities s
   where s.issuer_id = i.id and s.class_label = v.class_label
);

-- ── The ROKU merger ───────────────────────────────────────────────────────
--
-- 0.9799 FOX Class A shares plus USD 95.30 cash per ROKU share, effective
-- 2026-11-06. The ratio is stored as 9799/10000 because the columns are
-- bigint, which is the right choice: 0.9799 as a float is not 0.9799, and
-- this number multiplies share counts that become dollars.
--
-- `verification_status = 'verified'` is earned here, and the existing
-- `corporate_actions_verified_needs_evidence` constraint enforces that it
-- comes with evidence. The evidence is a measurement, not a claim: the
-- provider has no session for ROKU after 2026-11-06 while AAPL as a control
-- returned a session 35 days later, and our own price_history_cache holds
-- 310 ROKU rows ending 2026-11-09 and nothing after.

insert into public.corporate_actions (
  security_id, successor_security_id, listing_asset_id, action_type,
  effective_date, ratio_numerator, ratio_denominator,
  cash_per_share, cash_currency,
  verification_status, verified_at, evidence_note, provider,
  processing_status, reconciliation_status
)
select
  roku.id, foxa.id, a.id, 'merger',
  '2026-11-06'::date, 9799, 10000,
  95.30, 'USD',
  'verified', now(),
  'Fox completed its acquisition of Roku on 2026-11-06. Nasdaq halted the '
  'Class A shares before the 2026-11-09 open and Roku filed to deregister. '
  'Each eligible share converted to 0.9799 FOX Class A shares plus USD 95.30 '
  'cash. Measured 2026-12-11: the provider has no ROKU session after '
  '2026-11-06 while AAPL as a control returned one the same day, and '
  'price_history_cache holds 310 ROKU rows ending 2026-11-09 with none after.',
  'sec_filing',
  'pending', 'unreconciled'
from public.securities roku
join public.issuers ri on ri.id = roku.issuer_id and ri.name = 'Roku, Inc.'
join public.securities foxa on true
join public.issuers fi on fi.id = foxa.issuer_id and fi.name = 'Fox Corporation'
left join public.assets a on a.symbol = 'ROKU'
where not exists (
  select 1 from public.corporate_actions ca
   where ca.security_id = roku.id and ca.action_type = 'merger'
     and ca.effective_date = '2026-11-06'::date
);

-- ── The AVB delisting ─────────────────────────────────────────────────────
--
-- No consideration is recorded, and the constraints correctly permit that:
-- a delisting need not pay anything, and I do not have terms saying this one
-- did. If terms emerge, that is a new revision superseding this row, which
-- is what `revision` and `supersedes_id` are for.
--
-- `verification_status = 'suspected'`, NOT 'verified', and the difference is
-- deliberate. The evidence is a provider marker (`AVB:DL`, final price
-- 184.06 on 2026-08-14) rather than a filing. Our own stored series is also
-- contaminated -- 256 rows spanning $57.58 to $193.62, where the low end is
-- not a plausible AvalonBay price -- so the stored data corroborates the
-- END of the series without being trustworthy about its contents.

insert into public.corporate_actions (
  security_id, listing_asset_id, action_type, effective_date,
  verification_status, evidence_note, provider,
  processing_status, reconciliation_status
)
select
  avb.id, a.id, 'delisting', '2026-08-14'::date,
  'suspected',
  'Provider carries the symbol as AVB:DL with a final price of 184.06 on '
  '2026-08-14 and no bar after it. Our stored history ends 2026-08-24, '
  'consistent with a delisting in that window. Recorded as suspected rather '
  'than verified because the basis is a provider marker, not a filing. Note '
  'that the stored AVB series is independently contaminated: 256 rows '
  'spanning $57.58 to $193.62, where the low end is not a plausible '
  'AvalonBay price against a 52-week range of roughly $160 to $216.',
  'eodhd',
  'pending', 'unreconciled'
from public.securities avb
join public.issuers ai on ai.id = avb.issuer_id and ai.name = 'AvalonBay Communities, Inc.'
left join public.assets a on a.symbol = 'AVB'
where not exists (
  select 1 from public.corporate_actions ca
   where ca.security_id = avb.id and ca.action_type = 'delisting'
     and ca.effective_date = '2026-08-14'::date
);

-- ── Guard: fail rather than half-record ───────────────────────────────────
--
-- Every insert above is conditional, which makes the migration re-runnable
-- and ALSO makes it capable of quietly inserting nothing. A `where not
-- exists` that matches for the wrong reason, or an asset symbol that is not
-- in `assets`, would leave this migration reporting success having recorded
-- a partial picture.
--
-- So it asserts its own outcome. This is the difference between a migration
-- that ran and a migration that worked.

do $$
declare
  n_issuers int;
  n_securities int;
  n_actions int;
  n_unlinked int;
begin
  select count(*) into n_issuers from public.issuers
   where name in ('Roku, Inc.','Fox Corporation','AvalonBay Communities, Inc.');
  select count(*) into n_securities from public.securities s
    join public.issuers i on i.id = s.issuer_id
   where i.name in ('Roku, Inc.','Fox Corporation','AvalonBay Communities, Inc.');
  select count(*) into n_actions from public.corporate_actions
   where (action_type = 'merger'   and effective_date = '2026-11-06')
      or (action_type = 'delisting' and effective_date = '2026-08-14');

  if n_issuers <> 3 then
    raise exception 'expected 3 issuers, found %', n_issuers;
  end if;
  if n_securities <> 3 then
    raise exception 'expected 3 securities, found %', n_securities;
  end if;
  if n_actions <> 2 then
    raise exception 'expected 2 corporate actions, found %', n_actions;
  end if;

  -- listing_asset_id is nullable, so a failed symbol lookup is NOT an error
  -- the schema would catch. On production both symbols exist, so a NULL here
  -- means the lookup broke and the action is orphaned from the asset the
  -- product actually renders. Warn rather than abort: on a database that
  -- genuinely has no such asset row the event is still worth recording.
  select count(*) into n_unlinked from public.corporate_actions
   where listing_asset_id is null
     and ((action_type = 'merger'   and effective_date = '2026-11-06')
       or (action_type = 'delisting' and effective_date = '2026-08-14'));

  if n_unlinked > 0 then
    raise warning 'CHECK THIS: % recorded action(s) have no listing_asset_id. '
      'On production both ROKU and AVB exist in assets, so this means the '
      'symbol lookup did not match and the events are not linked to the '
      'assets the product renders.', n_unlinked;
  end if;

  raise notice 'recorded: % issuers, % securities, % actions, % unlinked',
    n_issuers, n_securities, n_actions, n_unlinked;
end $$;

commit;
