-- ===========================================================================
-- Stage 4: the corporate action registry
-- ===========================================================================
--
-- WHY THIS EXISTS, AND WHAT IT REFUSES TO DO
--
-- Stage 2 shipped `assessBasisCompatibility`, which refuses to value a
-- position when a verified corporate action stands between its share count
-- and its price. That predicate takes a `hasUnappliedEvent` boolean and every
-- caller currently passes `false`, because nothing could answer the question.
-- This is the thing that answers it.
--
-- The design constraint is a correction, not a feature. An earlier version of
-- this workstream identified "incompatible" positions by scanning for a book
-- mark and a cached close that disagreed by a large factor. That is price
-- dispersion, which is a gain or a loss, and the conclusion was wrong. So:
--
--   A CORPORATE ACTION MAY NEVER BE INFERRED FROM PRICE DISPERSION.
--
-- That is enforced here in the schema, not left to a convention:
-- `verification_status = 'verified'` is impossible without an evidence
-- reference (`corporate_actions_verified_needs_evidence`). A row with no
-- source document cannot be verified, and only a VERIFIED row can ever block
-- a valuation. A suspected anomaly is recorded, surfaced and ignored by the
-- financial path.
--
-- The worked example is BKNG: a 25-for-1 forward split effective 2026-04-02,
-- evidenced by SEC Form 8-K under CIK 1075531. The ratio comes from that
-- filing. It is not derived from the fact that 4,985.00 and 150.50 differ.
--
-- ---------------------------------------------------------------------------
-- TENANT POSTURE -- two tables, two DIFFERENT answers
-- ---------------------------------------------------------------------------
--
-- `corporate_actions` is GLOBAL REFERENCE DATA and has no organization_id.
-- A split is a property of a security, not of a firm: every org holding BKNG
-- experienced the same 25-for-1 event. This is `CLAUDE.md`'s documented
-- exception, and it is stated here so it is never inferred from an omission.
-- Reads are open to `authenticated`; writes are platform-admin only, matching
-- `issuers` / `securities` from Stage 1.
--
-- `corporate_action_applications` is ORG-OWNED and gets the full treatment.
-- It records that a specific event was applied to a specific holding, trade or
-- observation, which is one organization's position data. It carries an
-- explicit `organization_id`, set at write time and never derived from a
-- mutable session value, with RLS on all four verbs scoped to active
-- membership via the audited `is_member_of_org()` definer helper. A policy
-- subquery would run under the caller's own RLS and silently return nothing;
-- the definer helper is the reason this works.
--
-- ---------------------------------------------------------------------------
-- IDEMPOTENCY -- the property that makes re-ingestion safe
-- ---------------------------------------------------------------------------
--
-- Two separate guarantees, because they fail in different ways:
--
--   1. The same PROVIDER EVENT must not become two registry rows.
--      `corporate_actions_provider_event_key` -- unique (provider,
--      source_event_id, revision) where source_event_id is present.
--
--   2. The same EVENT must not be applied to the same TARGET twice.
--      `corporate_action_applications_once` -- unique (corporate_action_id,
--      target_kind, target_id). This is what stops a 25-for-1 split
--      multiplying a share count by 625.
--
-- A REVISED event is a new row carrying `revision + 1` and `supersedes_id`,
-- not an UPDATE. The superseded row stays, marked `superseded`, so an
-- application recorded against it remains explicable. Overwriting would
-- destroy the record of what was applied and why.

-- ---------------------------------------------------------------------------
-- 1. corporate_actions -- the registry
-- ---------------------------------------------------------------------------

create table if not exists public.corporate_actions (
  id uuid primary key default gen_random_uuid(),

  -- The subject. `security_id` is required: an event without a security is
  -- not actionable by anything. `listing_asset_id` narrows it to one listing
  -- for the cases that are listing-specific (a ticker change, a delisting on
  -- one venue) and is NULL for events that affect the security everywhere,
  -- which is most of them.
  security_id uuid not null references public.securities(id) on delete restrict,
  listing_asset_id uuid null references public.assets(id) on delete set null,

  action_type text not null check (action_type in (
    -- Quantity-and-price-changing. These are the ones that can make a price
    -- and a quantity incompatible.
    'forward_split',
    'reverse_split',
    'stock_dividend',
    -- Identity-changing. No quantity effect, but a price series spans two
    -- symbols and must not be read as one continuous instrument.
    'ticker_change',
    'redenomination',
    -- Structure-changing. Quantity effects exist but are not a single ratio,
    -- so they are recorded as unresolved rather than given a false ratio.
    'spinoff',
    'merger',
    'rights_issue',
    -- Cash. No quantity effect at all; present because a dividend-adjusted
    -- price series is built from these, and that series is not a quote.
    'cash_dividend',
    'special_dividend',
    -- Terminal.
    'delisting'
  )),

  -- `effective_date` is the date the quantity basis changes and is the only
  -- date the compatibility predicate needs. The others are recorded because
  -- providers key on them and reconciliation needs to match.
  effective_date date not null,
  ex_date date null,
  record_date date null,

  -- THE RATIO, as an exact fraction. 25-for-1 is 25/1, not 25.0.
  -- A float ratio on a share count is how you get 545.9999999 shares.
  ratio_numerator bigint null,
  ratio_denominator bigint null,

  -- ── Verified versus suspected ─────────────────────────────────────────
  --
  -- The distinction the whole table exists to carry. Only 'verified' may
  -- influence a financial calculation.
  --
  --   verified   -- an authoritative source says this happened. Evidence
  --                REQUIRED by constraint.
  --   suspected  -- something looks like an event (a series discontinuity, a
  --                provider hint). Recorded so it can be investigated.
  --                MUST NOT drive an adjustment or block a valuation.
  --   rejected   -- investigated and found not to be an event. Kept so the
  --                same anomaly is not re-raised every scan.
  --   superseded -- replaced by a later revision. See `supersedes_id`.
  verification_status text not null default 'suspected'
    check (verification_status in
           ('verified', 'suspected', 'rejected', 'superseded')),

  -- Evidence. A URL to the filing, or a note naming the document. One of
  -- these is mandatory for 'verified' -- see the constraint below.
  evidence_url text null,
  evidence_note text null,
  verified_by uuid null references auth.users(id) on delete set null,
  verified_at timestamptz null,

  -- ── Provenance and idempotency ────────────────────────────────────────
  provider text not null default 'manual'
    check (provider in ('manual', 'sec_filing', 'eodhd', 'yahoo',
                        'alpha_vantage', 'inferred', 'unknown')),
  -- The provider's own identifier for the event. The anchor for not
  -- ingesting the same event twice.
  source_event_id text null,
  source_payload jsonb null,

  revision integer not null default 1 check (revision >= 1),
  supersedes_id uuid null references public.corporate_actions(id)
    on delete set null,

  -- ── Processing and reconciliation ─────────────────────────────────────
  processing_status text not null default 'pending'
    check (processing_status in
           ('pending', 'in_progress', 'applied', 'partially_applied',
            'failed', 'not_applicable')),
  processing_error text null,
  processed_at timestamptz null,

  -- Whether the holdings and observations affected by this event have been
  -- checked. Distinct from `processing_status`: an event can be applied and
  -- still unreconciled if nobody has confirmed the result.
  reconciliation_status text not null default 'unreconciled'
    check (reconciliation_status in
           ('unreconciled', 'reconciled', 'discrepancy', 'not_applicable')),
  reconciliation_note text null,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- ── Constraints that carry the design ─────────────────────────────────

  -- THE one that stops a corporate action being invented. 'verified' without
  -- a document is impossible, so price dispersion alone can never produce a
  -- row that blocks a valuation.
  constraint corporate_actions_verified_needs_evidence check (
    verification_status <> 'verified'
    or evidence_url is not null
    or evidence_note is not null
  ),

  -- A split without a ratio is not usable, and a ratio that is merely
  -- plausible is worse than absent. Required where the event type IS a
  -- single ratio; deliberately NOT required for spinoff/merger/rights_issue,
  -- whose quantity effects are not one fraction.
  constraint corporate_actions_ratio_required_for_splits check (
    action_type not in ('forward_split', 'reverse_split', 'stock_dividend')
    or (ratio_numerator is not null and ratio_denominator is not null)
  ),
  constraint corporate_actions_ratio_positive check (
    (ratio_numerator is null and ratio_denominator is null)
    or (ratio_numerator > 0 and ratio_denominator > 0)
  ),
  -- A forward split increases the share count and a reverse split decreases
  -- it. A row claiming otherwise is a data error, and catching it here is
  -- cheaper than catching it in a holdings reconciliation.
  constraint corporate_actions_split_direction check (
    action_type <> 'forward_split'
    or ratio_numerator >= ratio_denominator
  ),
  constraint corporate_actions_reverse_split_direction check (
    action_type <> 'reverse_split'
    or ratio_numerator <= ratio_denominator
  ),

  -- A cash event must not carry a quantity ratio; that combination means
  -- somebody has modelled a dividend as a split.
  constraint corporate_actions_cash_has_no_ratio check (
    action_type not in ('cash_dividend', 'special_dividend')
    or (ratio_numerator is null and ratio_denominator is null)
  ),

  constraint corporate_actions_verified_has_who check (
    verification_status <> 'verified' or verified_at is not null
  ),

  -- A revision above 1 must say what it replaces, or the chain is unreadable.
  constraint corporate_actions_revision_names_predecessor check (
    revision = 1 or supersedes_id is not null
  ),

  constraint corporate_actions_no_self_supersede check (
    supersedes_id is null or supersedes_id <> id
  )
);

comment on table public.corporate_actions is
  'Global reference data: verified and suspected corporate actions, by '
  'security. NO organization_id by design -- a split is a property of the '
  'security, not of a firm (CLAUDE.md documented exception). Only '
  'verification_status = ''verified'' may influence a financial '
  'calculation, and ''verified'' is impossible without evidence. A '
  'corporate action is NEVER inferred from price dispersion.';

comment on column public.corporate_actions.verification_status is
  'verified = an authoritative source says so, evidence REQUIRED by '
  'constraint. suspected = looks like an event, recorded for investigation, '
  'MUST NOT drive an adjustment or block a valuation. rejected = '
  'investigated and not an event. superseded = replaced by a later revision.';

comment on column public.corporate_actions.ratio_numerator is
  'An exact fraction with ratio_denominator. 25-for-1 is 25/1, never 25.0: '
  'a float ratio applied to a share count produces 545.9999999 shares.';

comment on column public.corporate_actions.effective_date is
  'The date the quantity basis changes. The only date the basis '
  'compatibility predicate needs; the others exist for provider matching.';

-- Idempotency guarantee 1: one provider event is one row per revision.
create unique index if not exists corporate_actions_provider_event_key
  on public.corporate_actions (provider, source_event_id, revision)
  where source_event_id is not null;

-- A security cannot have two live rows for the same event on the same day.
-- Superseded and rejected rows are excluded so a correction is possible.
create unique index if not exists corporate_actions_live_event_key
  on public.corporate_actions (security_id, action_type, effective_date)
  where verification_status in ('verified', 'suspected');

create index if not exists idx_corporate_actions_security_effective
  on public.corporate_actions (security_id, effective_date desc);
-- The index the compatibility predicate will use: verified events only.
create index if not exists idx_corporate_actions_verified
  on public.corporate_actions (security_id, effective_date desc)
  where verification_status = 'verified';
create index if not exists idx_corporate_actions_unresolved
  on public.corporate_actions (verification_status, processing_status)
  where verification_status = 'suspected'
     or processing_status in ('pending', 'failed');

-- ---------------------------------------------------------------------------
-- 2. corporate_action_applications -- org-owned, idempotent
-- ---------------------------------------------------------------------------
--
-- One row per (event, target). The unique constraint is the whole point: it
-- is what stops a 25-for-1 split being applied twice and turning 546 shares
-- into 341,250.

create table if not exists public.corporate_action_applications (
  id uuid primary key default gen_random_uuid(),
  corporate_action_id uuid not null
    references public.corporate_actions(id) on delete cascade,

  -- EXPLICIT and STABLE, set at write time. Never derived from
  -- current_org_id() at read time, which is mutable within a session.
  organization_id uuid not null
    references public.organizations(id) on delete cascade,

  target_kind text not null check (target_kind in
    ('holding', 'price_observation', 'accepted_trade', 'simulation_position')),
  -- TEXT because the targets do not share a key type: portfolio_holdings and
  -- accepted_trades are uuid, a price observation is (symbol, date). Typed
  -- per-kind FKs would be four nullable columns and four more constraints for
  -- no added guarantee, since the uniqueness that matters is on the pair.
  target_id text not null,

  -- What actually changed. Recorded so an application can be explained and,
  -- if wrong, reversed from evidence rather than from a recomputation.
  from_quantity numeric null,
  to_quantity numeric null,
  from_price numeric null,
  to_price numeric null,

  -- Aggregate cost must survive a split: 546 x 4985 == 13650 x 199.40.
  -- Recorded per application so the invariant is checkable after the fact.
  from_total_cost numeric null,
  to_total_cost numeric null,

  reconciliation_status text not null default 'reconciled'
    check (reconciliation_status in
           ('reconciled', 'discrepancy', 'reversed', 'unresolved')),
  reconciliation_note text null,

  applied_by uuid null references auth.users(id) on delete set null,
  applied_at timestamptz not null default now(),
  created_at timestamptz not null default now(),

  -- Idempotency guarantee 2. THE constraint that prevents double adjustment.
  constraint corporate_action_applications_once
    unique (corporate_action_id, target_kind, target_id)
);

comment on table public.corporate_action_applications is
  'ORG-OWNED: records that a corporate action was applied to one '
  'organization''s holding, trade, observation or simulation. Carries an '
  'explicit organization_id set at write time, with RLS on all four verbs '
  'scoped to active membership. The unique constraint on '
  '(corporate_action_id, target_kind, target_id) is what prevents the same '
  'event adjusting the same target twice.';

comment on column public.corporate_action_applications.target_id is
  'TEXT because targets do not share a key type: holdings and trades are '
  'uuid, a price observation is (symbol, date). The guarantee that matters '
  'is the uniqueness of the pair, not a typed FK.';

create index if not exists idx_ca_applications_action
  on public.corporate_action_applications (corporate_action_id);
create index if not exists idx_ca_applications_org
  on public.corporate_action_applications (organization_id);
create index if not exists idx_ca_applications_target
  on public.corporate_action_applications (target_kind, target_id);
create index if not exists idx_ca_applications_unresolved
  on public.corporate_action_applications (organization_id, reconciliation_status)
  where reconciliation_status in ('discrepancy', 'unresolved');

-- ---------------------------------------------------------------------------
-- 3. RLS -- enabled on both, all four verbs, with the grants that make the
--    policies the control rather than decoration
-- ---------------------------------------------------------------------------

alter table public.corporate_actions enable row level security;
alter table public.corporate_action_applications enable row level security;

-- ── corporate_actions: global read, platform-admin write ──────────────────
--
-- Matches issuers / securities from Stage 1. Reference data every org needs
-- to read and no org may write.

drop policy if exists corporate_actions_select_authenticated
  on public.corporate_actions;
create policy corporate_actions_select_authenticated
  on public.corporate_actions
  for select to authenticated using (true);

drop policy if exists corporate_actions_insert_platform_admin
  on public.corporate_actions;
create policy corporate_actions_insert_platform_admin
  on public.corporate_actions
  for insert to authenticated with check (public.is_platform_admin());

drop policy if exists corporate_actions_update_platform_admin
  on public.corporate_actions;
create policy corporate_actions_update_platform_admin
  on public.corporate_actions
  for update to authenticated
  using (public.is_platform_admin())
  with check (public.is_platform_admin());

drop policy if exists corporate_actions_delete_platform_admin
  on public.corporate_actions;
create policy corporate_actions_delete_platform_admin
  on public.corporate_actions
  for delete to authenticated using (public.is_platform_admin());

-- ── corporate_action_applications: strict org scoping ─────────────────────
--
-- `is_member_of_org()` is a SECURITY DEFINER helper. That matters: a policy
-- subquery against organization_memberships would run under the CALLER's own
-- RLS and could silently return no rows, which reads as "denied" and looks
-- like a working policy while actually being a dead feature.
--
-- A removed member fails these because the helper requires status = 'active'.

drop policy if exists ca_applications_select_member
  on public.corporate_action_applications;
create policy ca_applications_select_member
  on public.corporate_action_applications
  for select to authenticated
  using (public.is_member_of_org(organization_id));

-- The fix goes in WITH CHECK: without it a member of org A could insert a
-- row stamped with org B and it would be accepted, then be invisible to them.
drop policy if exists ca_applications_insert_member
  on public.corporate_action_applications;
create policy ca_applications_insert_member
  on public.corporate_action_applications
  for insert to authenticated
  with check (public.is_member_of_org(organization_id));

-- Both halves. USING decides which rows may be targeted; WITH CHECK decides
-- what they may become. Omitting the latter allows moving a row to another
-- org, which is the writer-controlled-publication defect class.
drop policy if exists ca_applications_update_member
  on public.corporate_action_applications;
create policy ca_applications_update_member
  on public.corporate_action_applications
  for update to authenticated
  using (public.is_member_of_org(organization_id))
  with check (public.is_member_of_org(organization_id));

drop policy if exists ca_applications_delete_member
  on public.corporate_action_applications;
create policy ca_applications_delete_member
  on public.corporate_action_applications
  for delete to authenticated
  using (public.is_member_of_org(organization_id));

-- Grants. A policy on a table nobody may touch is decoration; the grant makes
-- the policy the thing that decides. anon gets nothing on either table.
grant select on public.corporate_actions to authenticated;
grant insert, update, delete on public.corporate_actions to authenticated;
revoke all on public.corporate_actions from anon;

grant select, insert, update, delete
  on public.corporate_action_applications to authenticated;
revoke all on public.corporate_action_applications from anon;

-- ---------------------------------------------------------------------------
-- 4. The read the compatibility predicate will use
-- ---------------------------------------------------------------------------
--
-- VERIFIED events only, by design. A suspected anomaly must never block a
-- valuation, and keeping that rule in one place means a consumer cannot get
-- it wrong by forgetting a WHERE clause.
--
-- `security_definer` is deliberate and narrow: it reads only global reference
-- data that `authenticated` may already select, and it exists so the filter
-- cannot be bypassed. It takes no caller-supplied authority.

create or replace function public.verified_unapplied_actions_for_asset(
  p_asset_id uuid,
  p_as_of date default current_date
)
returns table (
  corporate_action_id uuid,
  action_type text,
  effective_date date,
  ratio_numerator bigint,
  ratio_denominator bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select ca.id,
         ca.action_type,
         ca.effective_date,
         ca.ratio_numerator,
         ca.ratio_denominator
    from public.corporate_actions ca
    join public.assets a
      on a.security_id = ca.security_id
   where a.id = p_asset_id
     -- VERIFIED only. This is the line that keeps a suspected anomaly out of
     -- the financial path.
     and ca.verification_status = 'verified'
     -- Only events that have actually taken effect.
     and ca.effective_date <= p_as_of
     -- Only the types that change a share count. A cash dividend or a ticker
     -- change never makes a price and a quantity incompatible.
     and ca.action_type in ('forward_split', 'reverse_split', 'stock_dividend')
     -- Not already applied to this organization's holding of this listing.
     and not exists (
       select 1
         from public.corporate_action_applications app
        where app.corporate_action_id = ca.id
          and app.target_kind = 'holding'
          and app.organization_id = public.current_org_id()
          and app.reconciliation_status <> 'reversed'
     );
$$;

comment on function public.verified_unapplied_actions_for_asset(uuid, date) is
  'VERIFIED, effective, quantity-changing corporate actions not yet applied '
  'to the calling org''s holding of this listing. Feeds hasUnappliedEvent in '
  'assessBasisCompatibility. Suspected anomalies are excluded by design: '
  'only a verified event may block a valuation.';

-- Born anon-executable, like every public function in this project. Fixed
-- immediately rather than left to the posture sweep.
revoke all on function
  public.verified_unapplied_actions_for_asset(uuid, date) from public, anon;
grant execute on function
  public.verified_unapplied_actions_for_asset(uuid, date)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. updated_at
-- ---------------------------------------------------------------------------

create or replace function public.touch_corporate_actions_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_corporate_actions_touch on public.corporate_actions;
create trigger trg_corporate_actions_touch
  before update on public.corporate_actions
  for each row execute function public.touch_corporate_actions_updated_at();

revoke all on function public.touch_corporate_actions_updated_at()
  from public, anon;

-- ---------------------------------------------------------------------------
-- NOT DONE HERE, deliberately
-- ---------------------------------------------------------------------------
--
-- No seed rows, including BKNG's verified split. Inserting a corporate action
-- changes what the valuation authority refuses to value, so the first verified
-- row is a production data decision with its own approval, not a side effect
-- of a schema migration.
--
-- No historical price-basis backfill. It depends on this registry (that is why
-- this is Stage 4 and the backfill is Stage 7), and for the 45,769
-- bulk-ingested cache rows the original pre-adjustment values no longer exist,
-- so their basis cannot be established retroactively. Recorded in
-- docs/release/HANDOFF.md rather than papered over.
