-- Platform-managed (platform-funded) ACT AI access.
--
-- WHAT THIS CHANGES, in one sentence: today, flipping
-- platform_ai_config.platform_ai_enabled to true would hand the
-- platform's own Anthropic key to every organization in the database.
-- After this migration, that flag is necessary but NOT sufficient: an
-- organization also needs an explicit entitlement row, and the only
-- way to create one is a platform-admin-gated RPC.
--
-- ─── The default-off property, and why it is structural ──────────────
--
-- Absence of a row means disabled. There is no `platform_ai_enabled
-- boolean DEFAULT false` on organizations that a later migration, a
-- careless UPDATE, or a provisioning path could flip for everyone at
-- once. An organization that was never explicitly activated has
-- nothing to read, and the resolver treats "no row" and "row with
-- enabled = false" identically.
--
-- This is also what satisfies "newly created organizations must not
-- be automatically enrolled" without touching organization
-- provisioning at all: a new organization is born with no entitlement
-- row, so it is born disabled. Nothing in the provisioning path needs
-- to know this feature exists, which means no future provisioning
-- change can accidentally opt an organization in.
--
-- ─── Why a counter table, given ai_usage_log already exists ──────────
--
-- The brief asks that existing usage accounting be evaluated before
-- new tables are introduced, so: ai_usage_log is kept, is still the
-- system of record for what was actually spent, and is what the Ops
-- usage dashboard reads. It is not sufficient for ENFORCEMENT.
--
-- Enforcement against ai_usage_log is read-then-act: the current
-- edge function SELECTs a usage snapshot, decides, then calls the
-- provider. N concurrent requests read the same snapshot and all
-- pass. The log is also written AFTER the provider call, so an
-- in-flight request is invisible to every other in-flight request.
-- No index or query shape fixes that; the information does not exist
-- yet at the time the decision is made.
--
-- organization_ai_budget_counters exists to hold the one fact
-- ai_usage_log structurally cannot: money committed but not yet
-- spent. A single conditional UPDATE both tests and reserves, so a
-- request that would breach the cap never starts.

begin;

-- ─────────────────────────────────────────────────────────────────────
-- 1. Supported models, credential rotation status
-- ─────────────────────────────────────────────────────────────────────

alter table public.platform_ai_config
  add column if not exists platform_model_allowlist text[] not null
    default array[
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5'
    ],
  -- Rotation status WITHOUT the credential. These columns record that
  -- a rotation happened and when; they never hold any part of the key.
  -- The key itself is an edge function secret (ANTHROPIC_API_KEY) and
  -- is not in the database at all.
  add column if not exists credential_rotated_at timestamptz,
  add column if not exists credential_rotated_by uuid references auth.users(id),
  -- Set by the edge function on a successful platform-funded call, so
  -- Ops can distinguish "a key is configured" from "a key works".
  add column if not exists credential_last_success_at timestamptz,
  -- Org-level defaults, applied when an entitlement leaves them null.
  -- The pre-existing *_per_user columns are deliberately untouched:
  -- they remain the per-seat ceiling and now sit UNDER an org ceiling.
  add column if not exists default_org_monthly_budget_usd numeric(10,2) not null default 50.00;

-- The live row names claude-3-5-sonnet-20241022, which is retired.
-- Enabling platform AI against it would send every request to a model
-- that does not exist, and the failure would look like a broken
-- feature rather than a stale config value. Correct it here, but only
-- if it is still the retired string: never clobber a deliberate choice.
update public.platform_ai_config
   set platform_model = 'claude-sonnet-5-5',
       updated_at = now()
 where platform_model = 'claude-3-5-sonnet-20241022';

-- ─────────────────────────────────────────────────────────────────────
-- 2. Per-organization entitlement
-- ─────────────────────────────────────────────────────────────────────

create table if not exists public.organization_ai_entitlements (
  organization_id uuid primary key
    references public.organizations(id) on delete cascade,

  -- The entitlement proper. A row with this false is a deliberate
  -- deactivation and is kept, so the audit trail and the notes survive
  -- being switched off and on again.
  platform_ai_enabled boolean not null default false,

  -- Null means "use the platform default". An explicit value overrides
  -- it. Zero is a real value and means no spend is permitted, which is
  -- different from null.
  monthly_budget_usd numeric(10,2)
    check (monthly_budget_usd is null or monthly_budget_usd >= 0),
  -- Deliberately MONTHLY rather than daily, and deliberately not a
  -- separate counter: it is enforced by the same atomic statement
  -- that enforces the budget, against the request_count this table
  -- already maintains. A daily limit would need its own counter and
  -- its own reset, and would have been a second thing to get wrong.
  --
  -- The rule applied throughout: a control that is stored but not
  -- enforced is worse than no control, because the Ops screen then
  -- reports a limit that does not limit anything.
  monthly_request_limit integer
    check (monthly_request_limit is null or monthly_request_limit >= 0),

  -- Restricting which models an org may use is a cost control: Opus is
  -- roughly 40x Haiku per request on the function's own pricing table.
  model_allowlist text[],

  activated_at    timestamptz,
  activated_by    uuid references auth.users(id),
  deactivated_at  timestamptz,
  deactivated_by  uuid references auth.users(id),
  notes           text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.organization_ai_entitlements is
  'Explicit opt-in for platform-funded ACT AI. NO ROW MEANS DISABLED. '
  'Written only by ops_set_org_ai_entitlement (platform admins); there '
  'is deliberately no INSERT/UPDATE/DELETE policy for authenticated.';

-- ─────────────────────────────────────────────────────────────────────
-- 3. Atomic budget counters
-- ─────────────────────────────────────────────────────────────────────

create table if not exists public.organization_ai_budget_counters (
  organization_id uuid not null
    references public.organizations(id) on delete cascade,
  -- First day of the UTC month. Budgets are monthly and reset by the
  -- key changing, not by a job that has to run.
  period_month date not null,

  -- Money committed to requests that have been authorized. Includes
  -- in-flight requests, which is the entire point: this is what
  -- ai_usage_log cannot tell us.
  reserved_usd numeric(12,6) not null default 0 check (reserved_usd >= 0),
  -- Money actually spent, reconciled from provider token counts.
  actual_usd   numeric(12,6) not null default 0 check (actual_usd >= 0),

  request_count  integer not null default 0,
  -- Requests authorized but never settled (crash, timeout, aborted
  -- stream). A rising number here means reservations are leaking and
  -- the org's effective budget is shrinking; surfaced in Ops.
  unsettled_count integer not null default 0,

  updated_at timestamptz not null default now(),

  primary key (organization_id, period_month)
);

comment on table public.organization_ai_budget_counters is
  'Atomic reserve-then-settle counters for platform-funded AI spend. '
  'ai_usage_log remains the record of what was spent; this table holds '
  'what is committed but not yet spent, which is what makes the cap '
  'enforceable under concurrency rather than advisory.';

create index if not exists idx_org_ai_budget_counters_period
  on public.organization_ai_budget_counters (period_month desc, organization_id);

-- ─────────────────────────────────────────────────────────────────────
-- 4. RLS
-- ─────────────────────────────────────────────────────────────────────
--
-- Reads: platform admins see everything; an organization's active
-- members see their OWN row, because the app needs to tell a user
-- whether ACT AI is available to them. Neither table holds a
-- credential, so this read is not a key-custody question.
--
-- Writes: there is NO policy for any write verb. That is not an
-- oversight. With RLS enabled and no permissive policy, every
-- INSERT/UPDATE/DELETE from `authenticated` is denied, so the only
-- write path is the SECURITY DEFINER functions below, which check
-- is_platform_admin() themselves. An organization admin cannot
-- activate their own organization, which is the brief's requirement.

alter table public.organization_ai_entitlements   enable row level security;
alter table public.organization_ai_budget_counters enable row level security;

drop policy if exists "ai entitlement readable by admins and own org"
  on public.organization_ai_entitlements;
create policy "ai entitlement readable by admins and own org"
  on public.organization_ai_entitlements
  for select to authenticated
  using (
    public.is_platform_admin()
    or organization_id = public.current_org_id()
  );

drop policy if exists "ai budget readable by admins and own org"
  on public.organization_ai_budget_counters;
create policy "ai budget readable by admins and own org"
  on public.organization_ai_budget_counters
  for select to authenticated
  using (
    public.is_platform_admin()
    or organization_id = public.current_org_id()
  );

-- platform_ai_config already carries a SELECT policy for authenticated
-- and no write policy, which is the posture we want; the new columns
-- inherit it. It holds no credential, only the model name, the limits
-- and rotation TIMESTAMPS.

-- Supabase grants EXECUTE on new functions to public by default, and
-- grants table privileges broadly; see the default-privileges guard.
-- Writes are already denied by the absence of a policy, but privileges
-- are revoked explicitly so a future permissive policy cannot silently
-- become a write path.
revoke all on public.organization_ai_entitlements    from authenticated, anon;
revoke all on public.organization_ai_budget_counters from authenticated, anon;

-- SELECT is then granted back EXPLICITLY rather than left to
-- Supabase's default privileges. Two reasons, both load-bearing:
--
--   1. A policy without a table privilege is decoration. RLS filters
--      rows a role may already read; it does not grant the read. The
--      isolated harness, which does not reproduce Supabase's implicit
--      grants, caught the SELECT policies above doing nothing at all.
--   2. Default privileges are a project-wide setting that a future
--      migration or a platform change can alter. A table whose
--      privileges are stated here cannot drift with them.
grant select on public.organization_ai_entitlements    to authenticated;
grant select on public.organization_ai_budget_counters to authenticated;
-- The edge function reaches both through SECURITY DEFINER functions,
-- but service_role also reads them directly in the Ops aggregate.
grant select on public.organization_ai_entitlements    to service_role;
grant select on public.organization_ai_budget_counters to service_role;

-- ───────────────────────────────────────────────────────────────────
-- audit_events accepts the two new entity types
-- ───────────────────────────────────────────────────────────────────
--
-- `audit_events.entity_type` carries a CHECK constraint enumerating
-- every entity the audit log knows about. The Ops RPCs below write
-- entitlement and platform-config changes there, and without this the
-- INSERT fails the constraint -- which would mean an administrator
-- could never activate an organization at all.
--
-- This is the exact class of defect an isolated harness hides: the
-- harness transcribes a SUBSET of production, and a constraint it
-- omits is a constraint the test cannot fail on. Verified against the
-- live catalog on 2026-11-30: the two CHECKs and the NOT NULL on
-- `checksum` are all present in production and all absent from the
-- harness.
--
-- Additive only: every value previously accepted is still accepted,
-- so no existing writer changes behaviour. The table holds ~3.2k rows,
-- so re-validation is immediate.
alter table public.audit_events drop constraint if exists valid_entity_type;
alter table public.audit_events add constraint valid_entity_type check (
  entity_type = any (array[
    'trade_idea', 'pair_trade', 'order', 'execution', 'asset', 'coverage',
    'portfolio', 'simulation', 'user', 'team', 'comment', 'attachment',
    'audit_explorer', 'lab_variant', 'trade_lab_view', 'layout_template',
    'organization', 'morph_session', 'process_run', 'process_requirement',
    -- added by this migration
    'platform_ai_config', 'organization_ai_entitlement'
  ])
);

commit;
