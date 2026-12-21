-- Raise the Brightwater DEMO organization's monthly AI request allowance from
-- 40 to 100. Staging-only, demo-data only, authorized 2026-12-19 for video
-- recording.
--
-- ── Why the request limit and NOT the budget ────────────────────────────────
--
-- Measured on staging 2026-12-19: request_count 40 of 40 (exhausted) while
-- actual_usd was $0.793681 of a $2.00 cap. The counter stopped the org at 40%
-- of its approved spend. Average cost per request was $0.0198, so the approved
-- $2.00 covers roughly 100 requests. The money is not the constraint and is
-- deliberately left alone.
--
-- `monthly_budget_usd` IS NOT TOUCHED by this migration. The $2.00 cap stays.
--
-- ── Why that cap still binds after this change ─────────────────────────────
--
-- reserve_platform_ai_budget() tests both ceilings as separate AND'd
-- predicates in ONE atomic UPDATE:
--
--     and c.reserved_usd + p_estimate_usd <= v_budget
--     and (v_req_limit is null or c.request_count < v_req_limit)
--
-- Raising v_req_limit cannot relax the money predicate. If spend would exceed
-- $2.00 the UPDATE still matches no row, and the refusal resolves to
-- 'budget_exhausted' rather than 'request_limit_reached'. The cap is a limit,
-- not a reporting threshold.
--
-- ── Why this is safe to carry in migration history ─────────────────────────
--
-- Scoped to one organization id that EXISTS ONLY ON STAGING. Verified against
-- production on 2026-12-19: 0 rows in `organizations` and 0 rows in
-- `organization_ai_entitlements` for this id. Against production this
-- statement matches nothing and is a no-op. It does not create an entitlement,
-- so it can never switch AI on for an org that is not already entitled.
--
-- Idempotent: re-running sets the same value.

do $$
declare
  v_org    uuid := '456942a9-d8d9-4ac7-abd2-6fc72a6c5a75';
  v_before integer;
  v_budget numeric;
  v_rows   integer;
begin
  select monthly_request_limit, monthly_budget_usd
    into v_before, v_budget
    from public.organization_ai_entitlements
   where organization_id = v_org;

  if not found then
    raise notice 'No AI entitlement row for % — nothing to do (expected on production).', v_org;
    return;
  end if;

  update public.organization_ai_entitlements
     set monthly_request_limit = 100,
         notes = coalesce(notes, '')
                 || ' Request limit raised 40 -> 100 on 2026-12-19 for demonstration'
                 || ' recording, under the UNCHANGED $2.00 monthly cap.',
         updated_at = now()
   where organization_id = v_org;

  get diagnostics v_rows = row_count;

  -- The budget must come through untouched. Assert it rather than trust it:
  -- this migration's whole claim is that it moves one ceiling and not the other.
  if (select monthly_budget_usd
        from public.organization_ai_entitlements
       where organization_id = v_org) is distinct from v_budget then
    raise exception 'monthly_budget_usd changed (% -> %). Refusing.',
      v_budget,
      (select monthly_budget_usd from public.organization_ai_entitlements where organization_id = v_org);
  end if;

  raise notice 'Brightwater demo AI request limit: % -> 100 (% row). Budget unchanged at %.',
    v_before, v_rows, v_budget;
end $$;
