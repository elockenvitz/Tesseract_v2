-- ============================================================================
-- The global securities universe is writable only through the validated path.
--
-- Run by scripts/test-assets-write-surface.mjs on a disposable cluster, BEFORE
-- and AFTER 20261215210000_close_assets_client_write_surface.sql. The runner
-- asserts this suite is RED before the migration and GREEN after it -- a suite
-- that passes in both states would be proving nothing about the migration.
--
-- The property: an authenticated client may READ the universe and may add to
-- it ONLY by calling register_research_subject, which validates the symbol,
-- rate-limits, and overrides the provenance a caller claims. A direct insert,
-- update or delete against the table is denied.
--
-- Reads as a set of named failures in an array, reported as one PASS/FAIL
-- notice, because a suite that aborts on the first failure tells you about one
-- defect per run.
-- ============================================================================

DO $suite$
DECLARE
  fails text[] := '{}';
  u_a uuid := '11111111-1111-1111-1111-111111111111';  -- org A analyst
  v_n int;
  v_txt text;
  v_id uuid;
BEGIN
  -- ── 1. A client cannot forge a provider-verified security ───────────────
  --
  -- THE BYPASS. register_research_subject forces identity_source to
  -- 'user_provisional' and lifecycle_status to 'unresolved' for any caller who
  -- does not present 'eodhd'. None of that binds a client that does not call
  -- it. This is the row a direct insert mints: a security that every surface,
  -- including the ones that size and price positions, reads as verified and
  -- active.
  PERFORM set_config('request.jwt.claims',
    format('{"sub":"%s","role":"authenticated"}', u_a), true);
  SET LOCAL ROLE authenticated;

  BEGIN
    INSERT INTO public.assets
      (symbol, company_name, identity_source, lifecycle_status, current_price,
       market_cap, sector, created_by)
    VALUES
      ('FORGED', 'Forged Provider Row', 'eodhd', 'active', 999.99,
       1000000000, 'Technology', u_a);
    fails := fails || 'a client inserted a row DIRECTLY into the global universe claiming identity_source=eodhd, lifecycle_status=active and a price of 999.99 -- the validated registration path is bypassable'::text;
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;   -- grant closed: correct
    WHEN others THEN
      GET STACKED DIAGNOSTICS v_txt = RETURNED_SQLSTATE;
      IF v_txt <> '42501' THEN
        fails := fails || ('the direct insert was refused, but not by privilege or policy -- sqlstate ' || v_txt)::text;
      END IF;
  END;

  RESET ROLE;
  SELECT count(*) INTO v_n FROM public.assets WHERE symbol = 'FORGED';
  IF v_n > 0 THEN
    fails := fails || 'the forged row is PRESENT in assets after the attempt'::text;
  END IF;

  -- ── 2. A client cannot rewrite a security somebody else relies on ───────
  --
  -- The universe is global: a renamed or re-provenanced row changes what every
  -- organisation sees. NVDA is seeded by the base fixture with a provider
  -- identity_source.
  PERFORM set_config('request.jwt.claims',
    format('{"sub":"%s","role":"authenticated"}', u_a), true);
  SET LOCAL ROLE authenticated;

  BEGIN
    UPDATE public.assets
       SET company_name = 'Renamed By A Client', identity_source = 'eodhd'
     WHERE symbol = 'NVDA';
    IF FOUND THEN
      fails := fails || 'a client UPDATED NVDA in the global universe'::text;
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
    WHEN others THEN NULL;
  END;

  -- ── 3. A client cannot delete from the universe ─────────────────────────
  --
  -- DELETE is the privilege production grants at TABLE level, which is why a
  -- has_table_privilege sweep reports a write privilege here while reporting
  -- INSERT and UPDATE as absent. Deleting a row orphans every holding, note,
  -- target and idea that references it.
  BEGIN
    DELETE FROM public.assets WHERE symbol = 'NVDA';
    IF FOUND THEN
      fails := fails || 'a client DELETED NVDA from the global universe'::text;
    END IF;
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
    WHEN others THEN NULL;
  END;

  RESET ROLE;
  SELECT count(*) INTO v_n FROM public.assets WHERE symbol = 'NVDA';
  IF v_n <> 1 THEN
    fails := fails || 'NVDA is no longer present exactly once after the update and delete attempts'::text;
  END IF;
  SELECT company_name INTO v_txt FROM public.assets WHERE symbol = 'NVDA';
  IF v_txt = 'Renamed By A Client' THEN
    fails := fails || 'NVDA was renamed by a client'::text;
  END IF;

  -- ── 4. The grant shape is actually closed, measured both ways ───────────
  --
  -- Asserted with has_any_column_privilege and NOT has_table_privilege. The
  -- table-level answer is FALSE on production for INSERT while the column
  -- answer is TRUE, so a table-level assertion here would pass against the
  -- open state and prove nothing. This is the assertion that catches a
  -- `REVOKE ... ON TABLE` which fails to reach column-level grants.
  IF has_any_column_privilege('authenticated', 'public.assets', 'INSERT') THEN
    fails := fails || 'authenticated still holds a COLUMN-level INSERT grant on assets'::text;
  END IF;
  IF has_any_column_privilege('authenticated', 'public.assets', 'UPDATE') THEN
    fails := fails || 'authenticated still holds a COLUMN-level UPDATE grant on assets'::text;
  END IF;
  IF has_table_privilege('authenticated', 'public.assets', 'DELETE') THEN
    fails := fails || 'authenticated still holds the table-level DELETE grant on assets'::text;
  END IF;
  IF has_any_column_privilege('anon', 'public.assets', 'SELECT') THEN
    fails := fails || 'anon can read the universe'::text;
  END IF;

  -- ── 5. READING the universe still works ─────────────────────────────────
  --
  -- The point of the change is to close writes, and closing reads would break
  -- every surface in the product. Global reference data is the documented
  -- exception to the tenant rule, not an oversight, so this asserts the
  -- exception SURVIVES.
  IF NOT has_any_column_privilege('authenticated', 'public.assets', 'SELECT') THEN
    fails := fails || 'authenticated lost SELECT on the universe -- the change closed reads, not just writes'::text;
  END IF;

  PERFORM set_config('request.jwt.claims',
    format('{"sub":"%s","role":"authenticated"}', u_a), true);
  SET LOCAL ROLE authenticated;
  /*
   * Guarded, and the injection run is why.
   *
   * Unguarded, a revoked SELECT raised `permission denied for table assets`
   * straight out of this line and aborted the block -- so the suite went red
   * without ever reaching its own report, and the failure reached the runner
   * as a raw privilege error naming no property. A suite that cannot name
   * which property broke is only marginally better than an exit code.
   */
  BEGIN
    SELECT count(*) INTO v_n FROM public.assets;
    IF v_n = 0 THEN
      fails := fails || 'a client reading the universe sees ZERO rows'::text;
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    v_n := -1;
  END;
  RESET ROLE;
  IF v_n = -1 THEN
    fails := fails || 'a client lost SELECT on the universe -- reading the global reference data is now denied'::text;
  END IF;

  -- ── 6. The VALIDATED path still registers ───────────────────────────────
  --
  -- The load-bearing one, and the reason this suite exists rather than a
  -- reasoned argument in a comment. register_research_subject is SECURITY
  -- DEFINER owned by a role with rolbypassrls, so revoking the client's grants
  -- should not touch it -- but "should" is the word that precedes every
  -- silent breakage, and a registration path that stops working is a user
  -- unable to raise an idea, which is exactly the report that started this.
  PERFORM set_config('request.jwt.claims',
    format('{"sub":"%s","role":"authenticated"}', u_a), true);

  BEGIN
    SELECT asset_id INTO v_id
      FROM public.register_research_subject('ANT', 'Anthropic, PBC', 'NASDAQ');
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_txt = MESSAGE_TEXT;
    fails := fails || ('register_research_subject RAISED after the write surface was closed: ' || v_txt)::text;
  END;

  SELECT count(*) INTO v_n FROM public.assets WHERE symbol = 'ANT';
  IF v_n <> 1 THEN
    fails := fails || 'register_research_subject did not write ANT after the write surface was closed'::text;
  END IF;

  -- and it is still PROVISIONAL, not promoted by the change
  SELECT identity_source INTO v_txt FROM public.assets WHERE symbol = 'ANT';
  IF v_txt IS DISTINCT FROM 'user_provisional' THEN
    fails := fails || ('ANT registered with identity_source ' || coalesce(v_txt,'<null>') || ' rather than user_provisional')::text;
  END IF;

  -- ── 7. An empty sector is not a classification ──────────────────────────
  --
  -- ANT registered on staging with sector = '' because the column default was
  -- the empty string. A blank is either absent or a real classification; an
  -- empty string is neither, and it gets its own bucket beside Technology in
  -- anything that groups by sector.
  SELECT count(*) INTO v_n FROM public.assets WHERE sector = '' OR industry = '';
  IF v_n > 0 THEN
    fails := fails || (v_n || ' row(s) still carry an empty-string sector or industry')::text;
  END IF;

  SELECT sector INTO v_txt FROM public.assets WHERE symbol = 'BLANKSEC';
  IF v_txt IS NOT NULL THEN
    fails := fails || 'the pre-existing blank sector was not normalised to NULL'::text;
  END IF;

  -- and the constraint stops it coming back
  BEGIN
    INSERT INTO public.assets (symbol, company_name, sector)
    VALUES ('BLANK2', 'Blank Again', '');
    fails := fails || 'an empty-string sector was accepted after the constraint was added'::text;
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- NULL must still be allowed: unknown is a legitimate state, and a CHECK
  -- that evaluates to NULL passes, which is intended here and is the same
  -- behaviour that silently defeats assets_asset_type_check.
  BEGIN
    INSERT INTO public.assets (symbol, company_name, sector)
    VALUES ('NULLSEC', 'Unknown Sector Ltd', NULL);
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_txt = MESSAGE_TEXT;
    fails := fails || ('a NULL sector was rejected, so unknown is no longer expressible: ' || v_txt)::text;
  END;

  -- ── 8. The write policies are gone, not merely unusable ────────────────
  --
  -- A permissive-looking policy beside an absent grant is how the next reader
  -- concludes the path is supported. The policy and the grant must not tell
  -- different stories about the same table.
  SELECT count(*) INTO v_n
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'assets'
     AND cmd IN ('INSERT', 'UPDATE', 'DELETE');
  IF v_n > 0 THEN
    fails := fails || (v_n || ' write policy/policies remain on assets')::text;
  END IF;

  -- The SELECT policy must SURVIVE. Dropping it would close reads.
  SELECT count(*) INTO v_n
    FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'assets' AND cmd = 'SELECT';
  IF v_n <> 1 THEN
    fails := fails || 'the SELECT policy on assets is missing -- global reference data is no longer readable'::text;
  END IF;

  -- ── report ─────────────────────────────────────────────────────────────
  IF array_length(fails, 1) IS NULL THEN
    RAISE NOTICE 'PASS: assets-write-surface -- all properties hold';
  ELSE
    RAISE NOTICE 'FAIL: assets-write-surface -- % failure(s)', array_length(fails, 1);
    FOR v_n IN 1 .. array_length(fails, 1) LOOP
      RAISE NOTICE '  - %', fails[v_n];
    END LOOP;
    RAISE EXCEPTION 'assets-write-surface: % property/properties failed', array_length(fails, 1);
  END IF;
END $suite$;
