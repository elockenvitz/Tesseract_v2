-- Fixture for register_research_subject, on top of 00-harness.sql.
--
-- The harness already creates a minimal `public.assets` (id, symbol,
-- company_name) and four tables hold a foreign key to it, so this ALTERs that
-- table up to the live shape rather than dropping it -- a DROP ... CASCADE
-- here would silently take `coverage` and three others with it and the suite
-- would still pass.
--
-- Everything below was read out of the live staging catalogue rather than
-- invented. The two details that matter, and that a hand-written stand-in
-- would have got wrong:
--
--   1. `assets_symbol_key` is a UNIQUE CONSTRAINT on bare `symbol`, not a
--      composite on (symbol, exchange) and not merely an index. The whole
--      conflict path depends on which of those it is, and `ON CONFLICT ON
--      CONSTRAINT` requires a constraint rather than an index.
--   2. `assets_asset_type_check` has NO `IS NULL` branch, so it PASSES on a
--      null asset_type -- a CHECK that evaluates to NULL passes. The function
--      relies on that. A fixture that helpfully added `OR asset_type IS NULL`
--      would hide the day somebody tightens the real one.
--
-- No production or staging data is present and none is reachable from here.

\set ON_ERROR_STOP on

ALTER TABLE public.assets
  ALTER COLUMN symbol SET NOT NULL,
  ALTER COLUMN company_name SET NOT NULL,
  ADD COLUMN IF NOT EXISTS exchange         text,
  ADD COLUMN IF NOT EXISTS asset_type       text,
  ADD COLUMN IF NOT EXISTS currency         text,
  ADD COLUMN IF NOT EXISTS mic              text,
  ADD COLUMN IF NOT EXISTS isin             text,
  ADD COLUMN IF NOT EXISTS sector           text,
  ADD COLUMN IF NOT EXISTS industry         text,
  ADD COLUMN IF NOT EXISTS country          text,
  ADD COLUMN IF NOT EXISTS market_cap       numeric,
  ADD COLUMN IF NOT EXISTS current_price    numeric,
  ADD COLUMN IF NOT EXISTS completeness     integer,
  ADD COLUMN IF NOT EXISTS identity_source  text,
  ADD COLUMN IF NOT EXISTS lifecycle_status text,
  ADD COLUMN IF NOT EXISTS created_by       uuid,
  ADD COLUMN IF NOT EXISTS created_at       timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at       timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assets_symbol_key') THEN
    ALTER TABLE public.assets ADD CONSTRAINT assets_symbol_key UNIQUE (symbol);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assets_asset_type_check') THEN
    ALTER TABLE public.assets ADD CONSTRAINT assets_asset_type_check
      CHECK (asset_type = ANY (ARRAY['stock','etf','mutual_fund','crypto','forex',
                                     'commodity','index','bond','warrant',
                                     'preferred','unknown']));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assets_completeness_check') THEN
    ALTER TABLE public.assets ADD CONSTRAINT assets_completeness_check
      CHECK (completeness >= 0 AND completeness <= 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assets_lifecycle_status_check') THEN
    ALTER TABLE public.assets ADD CONSTRAINT assets_lifecycle_status_check
      CHECK (lifecycle_status = ANY (ARRAY['active','renamed','delisted','unresolved']));
  END IF;
END $$;

ALTER TABLE public.assets ENABLE ROW LEVEL SECURITY;

-- The live policies. The function is SECURITY DEFINER so it does not run
-- under these; they are here so the suite can prove the pre-existing client
-- INSERT hole is neither widened nor relied upon by this feature.
DROP POLICY IF EXISTS assets_select ON public.assets;
CREATE POLICY assets_select ON public.assets FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS assets_insert ON public.assets;
CREATE POLICY assets_insert ON public.assets FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = created_by);
DROP POLICY IF EXISTS assets_update ON public.assets;
CREATE POLICY assets_update ON public.assets FOR UPDATE TO authenticated
  USING (auth.uid() = created_by);
DROP POLICY IF EXISTS assets_delete ON public.assets;
CREATE POLICY assets_delete ON public.assets FOR DELETE TO authenticated
  USING (auth.uid() = created_by);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.assets TO authenticated;

-- ── Seats ───────────────────────────────────────────────────────────────────
--
-- An analyst in one org, an analyst in a second org, and a signed-in user with
-- NO active membership -- the three cases the authorization stage separates.

INSERT INTO public.organizations (id, name) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Org A'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Org B'),
  ('cccccccc-cccc-cccc-cccc-cccccccccccc', 'Org C')
ON CONFLICT (id) DO NOTHING;

INSERT INTO auth.users (id) VALUES
  ('11111111-1111-1111-1111-111111111111'),
  ('22222222-2222-2222-2222-222222222222'),
  ('33333333-3333-3333-3333-333333333333')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.users (id, current_organization_id) VALUES
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'),
  ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'),
  ('33333333-3333-3333-3333-333333333333', 'cccccccc-cccc-cccc-cccc-cccccccccccc')
ON CONFLICT (id) DO UPDATE SET current_organization_id = EXCLUDED.current_organization_id;

INSERT INTO public.organization_memberships (user_id, organization_id, status) VALUES
  ('11111111-1111-1111-1111-111111111111', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'active'),
  ('22222222-2222-2222-2222-222222222222', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'active')
ON CONFLICT DO NOTHING;
-- User 3 is signed in and has a current_organization_id but NO active
-- membership, so current_org_id() returns null. That is the
-- 'no_active_organization' path, and it is a different case from signed out.

-- Two securities already in the universe, one of them on a non-US venue, so
-- the ambiguous-ticker path has something real to collide with.
INSERT INTO public.assets (symbol, company_name, exchange, identity_source, lifecycle_status)
VALUES ('NVDA', 'NVIDIA Corporation', 'NASDAQ', 'seed', 'active'),
       ('BARC', 'Barclays PLC',       'LSE',    'seed', 'active')
ON CONFLICT (symbol) DO NOTHING;
