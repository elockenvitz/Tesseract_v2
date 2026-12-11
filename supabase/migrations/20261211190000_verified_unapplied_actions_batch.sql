-- Batch the corporate-action safeguard lookup, so it can actually be wired in.
--
-- ── The state this corrects ───────────────────────────────────────────────
--
-- The corporate-action safeguard is built end to end and connected nowhere.
-- Measured against production on 2026-12-11:
--
--   layer                                          state
--   ---------------------------------------------- --------------------------
--   corporate_actions                              applied, RLS on, 4
--                                                  policies, authenticated
--                                                  SELECT, anon denied,
--                                                  0 rows
--   corporate_action_applications                  same, 0 rows
--   securities                                     same, 0 rows
--   verified_unapplied_actions_for_asset(uuid,date) exists, SECURITY DEFINER,
--                                                  authenticated EXECUTE,
--                                                  anon denied
--   src/lib/market-data/unapplied-events.ts        implemented, degrades
--                                                  safely on error,
--                                                  ZERO callers
--   holdings.ts `hasUnappliedEvent`                reads marks.unappliedEvents
--                                                  -- set ONLY in a test
--                                                  fixture, so always false
--
-- Four layers, one missing call. `holdings.ts` says of the registry that
-- "silence from an authority that has been asked is an answer". The authority
-- has never been asked.
--
-- ── Why a batched function rather than just adding the call ───────────────
--
-- `fetchUnappliedEvents` calls the singular function once per asset inside a
-- `Promise.all`. Wiring that into the shared marks path would issue one RPC
-- per position on every book build. The largest book in production holds 149
-- symbols, and `buildBook` runs on the dashboard, the asset page, the ideas
-- feed, the decisions surface and the portfolio tab. That is a request-count
-- regression measured in hundreds, against a dashboard already recorded at
-- 377 requests on first load. A safeguard that makes the product slower every
-- time it is consulted gets switched off, and then it is not a safeguard.
--
-- So the lookup becomes one call for N assets. The predicate is COPIED from
-- `verified_unapplied_actions_for_asset`, not reinvented: same verification
-- filter, same effective-date bound, same three share-changing action types,
-- same not-already-applied check against the caller's org. The only change is
-- the arity and the asset_id in the output, which the client needs to route
-- each row back to its asset.
--
-- The singular function is KEPT. It has an in-repo caller today and removing
-- it would be a second change bundled into this one.
--
-- ── Authorization posture ─────────────────────────────────────────────────
--
-- SECURITY DEFINER for the same reason the singular one is: it reads
-- `corporate_actions` and `corporate_action_applications`, whose RLS policies
-- would otherwise be evaluated inside the function under the caller's own
-- context, and a policy subquery run transitively under the caller's RLS is a
-- documented trap in this codebase.
--
-- Authority is NOT taken from any argument. `p_asset_ids` names assets, never
-- an organization; the org comes from `public.current_org_id()`, which is
-- server-derived. A caller passing another org's asset ids learns only
-- whether a VERIFIED, globally-recorded corporate action exists for that
-- listing -- reference data about an issuer, not another tenant's holdings --
-- and learns nothing at all about whether that org has applied it, because
-- the not-exists clause is pinned to the caller's own org.
--
-- `search_path` is pinned. EXECUTE is granted to `authenticated` only;
-- `anon` is revoked explicitly rather than left to the default, because
-- functions in this project are born anon-executable.
--
-- Deployment order: this migration must be applied BEFORE the frontend that
-- calls it ships. Production's Netlify deploy is locked at 1dc7d8e5, so the
-- calling code can sit in main without reaching users.

create or replace function public.verified_unapplied_actions_for_assets(
  p_asset_ids uuid[],
  p_as_of date default current_date
)
returns table (
  asset_id uuid,
  corporate_action_id uuid,
  action_type text,
  effective_date date,
  ratio_numerator bigint,
  ratio_denominator bigint
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select a.id,
         ca.id,
         ca.action_type,
         ca.effective_date,
         ca.ratio_numerator,
         ca.ratio_denominator
    from public.corporate_actions ca
    join public.assets a
      on a.security_id = ca.security_id
   where a.id = any(p_asset_ids)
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

comment on function public.verified_unapplied_actions_for_assets(uuid[], date) is
  'Batched form of verified_unapplied_actions_for_asset. Same predicate, one '
  'round trip for N assets, asset_id in the output so the caller can route '
  'rows back. Org comes from current_org_id(), never from an argument.';

-- Born anon-executable is the default in this project. Close it explicitly.
revoke all on function public.verified_unapplied_actions_for_assets(uuid[], date) from public;
revoke all on function public.verified_unapplied_actions_for_assets(uuid[], date) from anon;
grant execute on function public.verified_unapplied_actions_for_assets(uuid[], date) to authenticated;
