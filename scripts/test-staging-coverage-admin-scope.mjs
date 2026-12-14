#!/usr/bin/env node
/**
 * Validate the coverage_admin org-scope migration against the ACTUAL staging
 * database, with authenticated positive and negative tests.
 *
 * ── Why this exists alongside the isolated-cluster runner ──────────────────
 *
 * scripts/test-coverage-admin-org-scope.mjs proves the migration is CORRECT
 * on a disposable PostgreSQL 17 cluster: it reproduces the pre-fix behaviour,
 * applies the migration, and requires six deliberate weakenings to turn the
 * suite red. What it cannot prove is that the migration FITS -- that staging's
 * real tables, real triggers, real defaults and real policy set accept it and
 * behave as intended afterwards. The isolated fixture models only the columns
 * that bear on authorization; staging has the rest.
 *
 * So this runs the same questions against staging itself:
 *   - the legitimate same-organization read and approve still work
 *   - the cross-organization read and approve are denied
 *   - a PENDING membership confers and receives no authority
 *   - the invitation workflow is untouched
 *
 * ── Everything it writes is rolled back ────────────────────────────────────
 *
 * The whole payload runs inside BEGIN ... ROLLBACK. Staging is a shared
 * database that other work depends on, so the fixture users, organizations
 * and requests exist only for the life of the transaction. Nothing is left
 * behind, including on failure -- an exception aborts the transaction, which
 * rolls back for the same reason.
 *
 * ── Credentials ───────────────────────────────────────────────────────────
 *
 * The token is read by this script and never printed, never passed as an
 * argument, and never interpolated into output. Same contract as
 * apply-migrations-to-staging.mjs, which this deliberately mirrors.
 *
 * ── Usage ─────────────────────────────────────────────────────────────────
 *
 *   SUPABASE_PROJECT_REF=<staging-ref> \
 *     node scripts/test-staging-coverage-admin-scope.mjs
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { refuseProductionRef } from './lib/production-ref-guard.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function getAccessToken() {
  if (process.env.SUPABASE_ACCESS_TOKEN) return process.env.SUPABASE_ACCESS_TOKEN
  try {
    const mcp = JSON.parse(await readFile(path.join(REPO_ROOT, '.mcp.json'), 'utf8'))
    return mcp.mcpServers?.supabase?.env?.SUPABASE_ACCESS_TOKEN
  } catch {
    return undefined
  }
}

async function runQuery({ projectRef, token, sql }) {
  const res = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/database/query`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      /*
       * read_only: false is REQUIRED, and its absence is not a no-op.
       *
       * The Management API's /database/query endpoint now opens a read-only
       * transaction by default. Without this flag the payload dies on its
       * first CREATE TEMP TABLE with
       * `25006: cannot execute CREATE TABLE in a read-only transaction`.
       *
       * Note what that means for the fixture: this script needs write access
       * to staging to insert its users, organizations and requests, and it
       * is the BEGIN ... ROLLBACK that keeps them from persisting -- not the
       * endpoint's read-only default. The rollback is the control.
       */
      body: JSON.stringify({ query: sql, read_only: false }),
    },
  )
  return { ok: res.ok, status: res.status, body: await res.text() }
}

/*
 * One payload. The fixture, the checks and the rollback travel together so
 * there is no window in which staging holds the fixture without the rollback
 * that removes it.
 *
 * Results land in a temp table rather than RAISE NOTICE, because the
 * Management API returns rows and discards notices -- a suite reporting
 * through notices here would come back as a clean empty success whatever it
 * found.
 */
const PAYLOAD = `
BEGIN;

CREATE TEMP TABLE _res (n int, name text, pass boolean, detail text) ON COMMIT DROP;

CREATE OR REPLACE FUNCTION pg_temp._rec(p_n int, p_name text, p_pass boolean, p_detail text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  -- NULL counts as failure. A three-valued predicate that returns NULL is a
  -- question that was not answered, and this file exists to stop those
  -- reading as passes.
  INSERT INTO _res VALUES (p_n, p_name, coalesce(p_pass, false), p_detail);
END $f$;

-- Returns the row count a role actually sees, or -1 if the statement was
-- refused outright. Never collapse the two: an error did not see zero rows,
-- it failed to ask.
CREATE OR REPLACE FUNCTION pg_temp._visible(p_role text, p_sub uuid, p_sql text)
RETURNS int LANGUAGE plpgsql AS $f$
DECLARE c int;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql INTO c;
  EXCEPTION WHEN OTHERS THEN c := -1;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN c;
END $f$;

CREATE OR REPLACE FUNCTION pg_temp._try(p_role text, p_sub uuid, p_sql text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE res text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_sub IS NULL THEN '{}' ELSE json_build_object('sub', p_sub)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  BEGIN
    EXECUTE p_sql; res := 'ok';
  EXCEPTION WHEN OTHERS THEN res := SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '{}', true);
  RETURN res;
END $f$;

DO $suite$
DECLARE
  ORG_X uuid; ORG_Y uuid;
  U_ADMIN uuid := gen_random_uuid();
  U_X     uuid := gen_random_uuid();
  U_Y     uuid := gen_random_uuid();
  U_PEND  uuid := gen_random_uuid();
  REQ_X uuid := gen_random_uuid();
  REQ_Y uuid := gen_random_uuid();
  REQ_P uuid := gen_random_uuid();
  tag text := 'covadmin-staging-' || substr(gen_random_uuid()::text, 1, 8);
  c int; st text;
BEGIN
  -- ── Fixture ────────────────────────────────────────────────────────────
  -- auth.users first: staging carries triggers that mirror into public.users,
  -- so the public row must come from the same path the product uses rather
  -- than from a direct insert that would skip them.
  INSERT INTO auth.users (id, email) VALUES
    (U_ADMIN, tag || '-admin@example.invalid'),
    (U_X,     tag || '-x@example.invalid'),
    (U_Y,     tag || '-y@example.invalid'),
    (U_PEND,  tag || '-pending@example.invalid');

  INSERT INTO public.organizations (name, slug) VALUES (tag || ' X', tag || '-x') RETURNING id INTO ORG_X;
  INSERT INTO public.organizations (name, slug) VALUES (tag || ' Y', tag || '-y') RETURNING id INTO ORG_Y;

  -- The mirror trigger may or may not have created the public.users rows.
  -- Upsert so the suite does not depend on which, and so a trigger change
  -- later does not silently turn these checks into no-ops.
  INSERT INTO public.users (id, email) VALUES
    (U_ADMIN, tag || '-admin@example.invalid'),
    (U_X,     tag || '-x@example.invalid'),
    (U_Y,     tag || '-y@example.invalid'),
    (U_PEND,  tag || '-pending@example.invalid')
  ON CONFLICT (id) DO NOTHING;

  UPDATE public.users SET coverage_admin = true,  current_organization_id = ORG_X WHERE id = U_ADMIN;
  UPDATE public.users SET coverage_admin = false, current_organization_id = ORG_X WHERE id = U_X;
  UPDATE public.users SET coverage_admin = false, current_organization_id = ORG_Y WHERE id = U_Y;
  UPDATE public.users SET coverage_admin = false, current_organization_id = ORG_X WHERE id = U_PEND;

  INSERT INTO public.organization_memberships (organization_id, user_id, status, is_org_admin) VALUES
    (ORG_X, U_ADMIN, 'active',  true),
    (ORG_X, U_X,     'active',  false),
    (ORG_Y, U_Y,     'active',  false),
    (ORG_X, U_PEND,  'pending', false);

  INSERT INTO public.team_access_requests (id, user_id, request_type, target_id, status) VALUES
    (REQ_X, U_X,    'portfolio', gen_random_uuid(), 'pending'),
    (REQ_Y, U_Y,    'portfolio', gen_random_uuid(), 'pending'),
    (REQ_P, U_PEND, 'portfolio', gen_random_uuid(), 'pending');

  INSERT INTO public.user_profile_extended (user_id, title) VALUES
    (U_X, tag || ' analyst X'),
    (U_Y, tag || ' analyst Y');

  -- ── Posture ────────────────────────────────────────────────────────────
  PERFORM pg_temp._rec(1, 'is_coverage_admin_for_user exists on staging',
    to_regprocedure('public.is_coverage_admin_for_user(uuid)') IS NOT NULL);

  PERFORM pg_temp._rec(2, 'the helper is SECURITY DEFINER',
    (SELECT p.prosecdef FROM pg_proc p WHERE p.oid = to_regprocedure('public.is_coverage_admin_for_user(uuid)')));

  PERFORM pg_temp._rec(3, 'the old unscoped policies are GONE',
    NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
      AND policyname IN ('Admins can view all access requests','Admins can update access requests')));

  PERFORM pg_temp._rec(4, 'no policy on either table still carries a bare coverage_admin predicate',
    NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname='public'
        AND tablename IN ('team_access_requests','user_profile_extended')
        AND coalesce(qual,'') LIKE '%coverage_admin%'
        AND coalesce(qual,'') NOT LIKE '%is_coverage_admin_for_user%'));

  PERFORM pg_temp._rec(5, 'anon holds no SELECT grant on either table',
    NOT has_table_privilege('anon','public.team_access_requests','SELECT')
    AND NOT has_table_privilege('anon','public.user_profile_extended','SELECT'));

  PERFORM pg_temp._rec(6, 'authenticated KEEPS its SELECT grant on both tables',
    has_table_privilege('authenticated','public.team_access_requests','SELECT')
    AND has_table_privilege('authenticated','public.user_profile_extended','SELECT'));

  PERFORM pg_temp._rec(7, 'anon CANNOT execute the helper',
    NOT has_function_privilege('anon','public.is_coverage_admin_for_user(uuid)','EXECUTE'));

  -- ── POSITIVE: the legitimate same-organization workflow still works ─────
  c := pg_temp._visible('authenticated', U_ADMIN,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_X));
  PERFORM pg_temp._rec(10, 'POSITIVE: the coverage admin CAN see a same-organization request',
    c = 1, format('saw %s, expected 1', c));

  c := pg_temp._visible('authenticated', U_ADMIN,
    format('SELECT count(*)::int FROM public.user_profile_extended WHERE user_id = %L', U_X));
  PERFORM pg_temp._rec(11, 'POSITIVE: the coverage admin CAN see a same-organization extended profile',
    c = 1, format('saw %s, expected 1', c));

  st := pg_temp._try('authenticated', U_ADMIN,
    format('UPDATE public.team_access_requests SET status = ''approved'' WHERE id = %L', REQ_X));
  PERFORM pg_temp._rec(12, 'POSITIVE: the coverage admin CAN approve a same-organization request',
    (SELECT status FROM public.team_access_requests WHERE id = REQ_X) = 'approved',
    format('try=%s status=%s', st, (SELECT status FROM public.team_access_requests WHERE id = REQ_X)));

  c := pg_temp._visible('authenticated', U_X,
    'SELECT count(*)::int FROM public.team_access_requests');
  PERFORM pg_temp._rec(13, 'POSITIVE: a plain member still sees their OWN request',
    c = 1, format('saw %s, expected exactly their own', c));

  -- ── NEGATIVE: cross-organization is denied ─────────────────────────────
  c := pg_temp._visible('authenticated', U_ADMIN,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_Y));
  PERFORM pg_temp._rec(20, 'NEGATIVE: the coverage admin CANNOT see another organization''s request',
    c = 0, format('saw %s, expected 0', c));

  c := pg_temp._visible('authenticated', U_ADMIN,
    format('SELECT count(*)::int FROM public.user_profile_extended WHERE user_id = %L', U_Y));
  PERFORM pg_temp._rec(21, 'NEGATIVE: the coverage admin CANNOT see another organization''s profile',
    c = 0, format('saw %s, expected 0', c));

  -- Asserted on the ROW, not on an exception. RLS denial on UPDATE is a
  -- silent no-op: the statement succeeds having matched nothing, so a test
  -- that only watches for an error passes while the write goes through.
  st := pg_temp._try('authenticated', U_ADMIN,
    format('UPDATE public.team_access_requests SET status = ''approved'' WHERE id = %L', REQ_Y));
  PERFORM pg_temp._rec(22, 'NEGATIVE: the coverage admin CANNOT approve another organization''s request',
    (SELECT status FROM public.team_access_requests WHERE id = REQ_Y) = 'pending',
    format('try=%s status=%s', st, (SELECT status FROM public.team_access_requests WHERE id = REQ_Y)));

  c := pg_temp._visible('authenticated', U_Y,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_X));
  PERFORM pg_temp._rec(23, 'NEGATIVE: a member of the other organization sees nothing of this one',
    c = 0, format('saw %s, expected 0', c));

  -- ── PENDING MEMBERSHIP ─────────────────────────────────────────────────
  -- Both directions, and both are INTENDED.
  --
  -- A pending member has no access to the organization's resources, so a
  -- request for a portfolio inside it is not yet actionable, and a pending
  -- member holding the flag is not yet an administrator of anything.
  --
  -- Checked against production before choosing this: all 20 live requests
  -- come from users who are ALREADY active members, and request_type is
  -- portfolio / division / department / team -- access to resources inside an
  -- organization, not a request to join one. So requiring an active
  -- membership on both sides hides no live row. If that ever stops being
  -- true, check 31 is the one that will fail.
  c := pg_temp._visible('authenticated', U_ADMIN,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_P));
  PERFORM pg_temp._rec(30, 'PENDING subject: their request is NOT administrable (intended)',
    c = 0, format('saw %s, expected 0', c));

  UPDATE public.organization_memberships SET status = 'active'
    WHERE user_id = U_PEND AND organization_id = ORG_X;
  c := pg_temp._visible('authenticated', U_ADMIN,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_P));
  PERFORM pg_temp._rec(31, 'PENDING subject becomes administrable once ACTIVATED',
    c = 1, format('saw %s, expected 1 after activation', c));
  UPDATE public.organization_memberships SET status = 'pending'
    WHERE user_id = U_PEND AND organization_id = ORG_X;

  -- A flag-holder whose own membership is only pending administers nothing.
  UPDATE public.users SET coverage_admin = true WHERE id = U_PEND;
  c := pg_temp._visible('authenticated', U_PEND,
    format('SELECT count(*)::int FROM public.team_access_requests WHERE id = %L', REQ_X));
  PERFORM pg_temp._rec(32, 'PENDING caller holding the flag administers NOTHING',
    c = 0, format('saw %s, expected 0', c));
  UPDATE public.users SET coverage_admin = false WHERE id = U_PEND;

  -- ── INVITATION WORKFLOW ────────────────────────────────────────────────
  -- organization_invites is scoped by current_org_id() and
  -- is_active_org_admin_of_current_org() and never referenced
  -- coverage_admin, so this migration cannot have changed it. Asserted
  -- rather than assumed, because "cannot have changed it" is the kind of
  -- claim that is cheap to make and cheap to check.
  PERFORM pg_temp._rec(40, 'INVITES: no invite policy references coverage_admin',
    NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public'
      AND tablename='organization_invites' AND coalesce(qual,'') LIKE '%coverage_admin%'));

  PERFORM pg_temp._rec(41, 'INVITES: the org-admin and platform-admin policies are both still present',
    (SELECT count(*) FROM pg_policies WHERE schemaname='public'
      AND tablename='organization_invites' AND cmd='SELECT') = 2);

  c := pg_temp._visible('authenticated', U_ADMIN,
    'SELECT count(*)::int FROM public.organization_invites');
  PERFORM pg_temp._rec(42, 'INVITES: an active org admin can still read invites (0 rows is fine, -1 is not)',
    c >= 0, format('got %s; -1 means the read was refused outright', c));

  -- ── anon ───────────────────────────────────────────────────────────────
  c := pg_temp._visible('anon', NULL, 'SELECT count(*)::int FROM public.team_access_requests');
  PERFORM pg_temp._rec(50, 'anon is REFUSED on access requests, not merely filtered',
    c = -1, format('got %s; 0 would mean anon was allowed to ask', c));

  c := pg_temp._visible('anon', NULL, 'SELECT count(*)::int FROM public.user_profile_extended');
  PERFORM pg_temp._rec(51, 'anon is REFUSED on extended profiles',
    c = -1, format('got %s', c));
END $suite$;

SELECT n, name, pass, coalesce(detail,'') AS detail FROM _res ORDER BY n;

ROLLBACK;
`

async function main() {
  const projectRef = process.env.SUPABASE_PROJECT_REF
  if (!projectRef) {
    console.error('ERROR: set SUPABASE_PROJECT_REF (the staging project ref).')
    process.exit(1)
  }
  refuseProductionRef(projectRef, 'run a write-bearing test transaction against the live database')

  const token = await getAccessToken()
  if (!token) {
    console.error('ERROR: no SUPABASE_ACCESS_TOKEN found in env or .mcp.json.')
    process.exit(1)
  }

  const r = await runQuery({ projectRef, token, sql: PAYLOAD })
  if (!r.ok) {
    console.error(`ERROR: HTTP ${r.status}`)
    console.error(r.body.slice(0, 2000))
    process.exit(1)
  }

  let rows
  try {
    rows = JSON.parse(r.body)
  } catch {
    console.error('ERROR: could not parse the response body as JSON:')
    console.error(r.body.slice(0, 2000))
    process.exit(1)
  }
  if (!Array.isArray(rows)) {
    console.error('ERROR: expected an array of check rows, got:')
    console.error(JSON.stringify(rows).slice(0, 2000))
    process.exit(1)
  }

  console.log(`\n--- coverage_admin org-scope on STAGING (${projectRef}) ---`)
  for (const row of rows) {
    console.log(`${row.pass ? 'PASS' : 'FAIL'}  ${row.n}  ${row.name}`)
    if (!row.pass && row.detail) console.log(`        ${row.detail}`)
  }

  const failed = rows.filter((x) => !x.pass).length
  // Zero rows is the failure this guards hardest. An empty result means the
  // DO block never ran or the payload was swallowed, and "no failures" out of
  // nothing is the shape of a vacuous gate.
  if (rows.length === 0) {
    console.log('\nFAIL: the suite returned NO checks. It asserted nothing.')
    process.exit(1)
  }
  if (failed > 0) {
    console.log(`\nFAIL: ${failed} of ${rows.length} check(s) failed on staging.`)
    process.exit(1)
  }
  console.log(`\nPASS: ${rows.length} check(s) on staging. All fixture rows rolled back.`)
}

main().catch((e) => {
  console.error('UNEXPECTED ERROR:', e?.message ?? e)
  process.exit(1)
})
