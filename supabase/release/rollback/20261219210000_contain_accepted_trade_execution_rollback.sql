-- ============================================================================
-- INVERSE of 20261219210000_contain_accepted_trade_execution.sql.
--
-- READ THIS BEFORE RUNNING IT. Running this restores the ability of signed-in
-- users to commit a trade through the path that sized trades at CARRYING
-- PRICE rather than market and did not check that a trade's direction
-- matched its recorded action. If the corrected application release is not
-- deployed, this reinstates the defect.
--
-- It exists for two legitimate uses:
--   1. An availability emergency, where the loss of execution is worse than
--      the risk of a mis-sized trade.
--   2. The authorized restoration of execution AFTER the corrected release
--      is deployed and verified.
--
-- It is byte-exact against the privileges measured read-only on production
-- 2026-12-19 immediately before containment:
--
--   pg_class.relacl for public.accepted_trades
--     {postgres=arwdDxtm/postgres,
--      anon=arwd/postgres,
--      authenticated=arwd/postgres,
--      service_role=arwdDxtm/postgres}
--   No column-level ACL on any of the table's columns (pg_attribute.attacl
--   null throughout), and no grant carried WITH GRANT OPTION.
--
--   apply_trade_to_holdings(uuid,uuid,numeric,numeric,numeric)
--     EXECUTE held by authenticated, service_role, postgres.
--
-- So the three GRANTs below restore exactly what the three REVOKEs removed,
-- and nothing wider. Note that `anon=arwd` was INERT: all four policies on
-- this table are TO authenticated, so RLS denied anon every verb regardless.
-- It is restored only so that the inverse is a true inverse.
-- ============================================================================

BEGIN;

GRANT INSERT ON public.accepted_trades TO authenticated;

GRANT EXECUTE ON FUNCTION
  public.apply_trade_to_holdings(uuid, uuid, numeric, numeric, numeric)
  TO authenticated;

GRANT INSERT ON public.accepted_trades TO anon;

COMMENT ON TABLE public.accepted_trades IS
  'Committed trades. One row per trade a PM has approved; the only committed '
  'trade record in the system.';

DO $$
BEGIN
  IF NOT has_table_privilege('authenticated', 'public.accepted_trades', 'INSERT') THEN
    RAISE EXCEPTION 'ROLLBACK INCOMPLETE: authenticated did not regain INSERT';
  END IF;
  IF NOT has_table_privilege('anon', 'public.accepted_trades', 'INSERT') THEN
    RAISE EXCEPTION 'ROLLBACK INCOMPLETE: anon did not regain INSERT';
  END IF;
  IF NOT has_function_privilege('authenticated',
       'public.apply_trade_to_holdings(uuid,uuid,numeric,numeric,numeric)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ROLLBACK INCOMPLETE: authenticated did not regain EXECUTE';
  END IF;
  RAISE NOTICE 'Containment lifted. The execution path is open again.';
END
$$;

COMMIT;
