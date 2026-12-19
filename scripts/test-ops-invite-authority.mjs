#!/usr/bin/env node
/**
 * Prove the authority behind the Ops console's "Invite a member" control --
 * on a disposable PostgreSQL 17 cluster.
 *
 *   node scripts/test-ops-invite-authority.mjs
 *   node scripts/test-ops-invite-authority.mjs --inject
 *
 * There is no migration and no new RPC under test. `create_org_invite` was
 * already deployed and already authorized on `is_platform_admin()`; the
 * defect was that no frontend surface passed a client organization's id, so
 * an org with zero members could never be given its first member. This
 * runner loads the production authorization surface verbatim and proves the
 * properties the new control leans on -- above all that an ordinary user,
 * including an ordinary ORG ADMIN, cannot invoke the privileged operation.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PGBIN = process.env.PGBIN ?? 'C:/pgsql/bin'
const PORT = process.env.PGPORT_TEST ?? '55446'
const INJECT = process.argv.includes('--inject')

const HARNESS = 'scripts/sql/isolated/00-harness.sql'
const FIXTURE = 'scripts/sql/isolated/17-ops-invite-authority-fixture.sql'
const FIXTURES = [FIXTURE]
const SUITE = 'supabase/tests/ops-invite-authority.sql'

const bin = (n) => path.join(PGBIN, process.platform === 'win32' ? `${n}.exe` : n)

let DATA, WORK, server
const results = []
const check = (name, cond, detail) => results.push({ name, pass: Boolean(cond), detail })

function psql(args, { expectFail = false } = {}) {
  const r = spawnSync(
    bin('psql'),
    ['-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', 'postgres',
      '-v', 'ON_ERROR_STOP=1', '-X', ...args],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'postgres' } },
  )
  const out = (r.stdout ?? '') + (r.stderr ?? '')
  if (expectFail) return { failed: r.status !== 0, out }
  if (r.status !== 0) throw new Error(`psql failed (status ${r.status}):\n${out}`)
  return { failed: false, out }
}

const runFile = (rel, opts) => psql(['-q', '-f', path.join(ROOT, rel)], opts)
const runSql = (sql, opts) => psql(['-q', '-c', sql], opts)
const loadFixtures = () => { for (const f of FIXTURES) runFile(f) }

function startCluster() {
  WORK = mkdtempSync(path.join(tmpdir(), 'opsinvite-pg-'))
  DATA = path.join(WORK, 'data')
  const pw = path.join(WORK, 'pw.txt')
  writeFileSync(pw, 'postgres')
  execFileSync(bin('initdb'),
    ['-D', DATA, '-U', 'postgres', '--pwfile', pw, '-E', 'UTF8', '--no-sync'],
    { stdio: 'ignore' })
  server = spawn(bin('postgres'),
    ['-D', DATA, '-p', PORT, '-h', '127.0.0.1',
      '-c', 'fsync=off', '-c', 'full_page_writes=off'],
    { stdio: 'ignore' })
  const deadline = Date.now() + 30000
  for (;;) {
    try {
      execFileSync(bin('pg_isready'), ['-h', '127.0.0.1', '-p', PORT], { stdio: 'ignore' })
      return
    } catch {
      if (Date.now() > deadline) throw new Error('postgres did not become ready')
      execFileSync(process.platform === 'win32' ? 'cmd' : 'sh',
        process.platform === 'win32' ? ['/c', 'ping -n 2 127.0.0.1 >NUL'] : ['-c', 'sleep 1'],
        { stdio: 'ignore' })
    }
  }
}

function stopCluster() {
  try { server?.kill() } catch { /* already gone */ }
  try { execFileSync(bin('pg_ctl'), ['-D', DATA, '-m', 'immediate', 'stop'], { stdio: 'ignore' }) } catch { /* ok */ }
  try { rmSync(WORK, { recursive: true, force: true, maxRetries: 5 }) } catch { /* windows */ }
}

/*
 * Each injection is a plausible wrong version of this authority model. The
 * suite must fail BY NAME for each -- an exit status alone would not
 * distinguish "the suite caught it" from "psql could not parse the
 * injection".
 */
const INJECTIONS = [
  {
    name: 'can_invite_members() also accepts an ordinary ORG ADMIN (the obvious "surely an admin can invite" "fix")',
    sql: `CREATE OR REPLACE FUNCTION public.can_invite_members() RETURNS boolean
          LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT public.is_platform_admin()
                OR EXISTS (SELECT 1 FROM organization_memberships
                            WHERE user_id = auth.uid() AND status = 'active'
                              AND is_org_admin);
          $$;`,
    expect: /cannot invite into their OWN org|denial is P0042/,
  },
  {
    name: 'can_invite_members() returns true unconditionally',
    sql: `CREATE OR REPLACE FUNCTION public.can_invite_members() RETURNS boolean
          LANGUAGE sql STABLE AS $$ SELECT true $$;`,
    expect: /ordinary user CANNOT invite|cannot invite into their OWN org/,
  },
  {
    name: 'the authority check is removed from create_org_invite entirely',
    sql: `CREATE OR REPLACE FUNCTION public.create_org_invite(
            p_organization_id uuid, p_email text, p_is_org_admin boolean, p_preassignments jsonb
          ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
          DECLARE v_id uuid;
          BEGIN
            INSERT INTO organization_invites (organization_id, email, invited_by, invited_is_org_admin)
            VALUES (p_organization_id, lower(btrim(p_email)), auth.uid(), p_is_org_admin)
            RETURNING id INTO v_id;
            RETURN jsonb_build_object('invite_id', v_id);
          END $fn$;`,
    expect: /ordinary user CANNOT invite|cannot invite into their OWN org/,
  },
  {
    name: 'the function ignores p_organization_id and uses the CALLER\'S current org (the original defect shape)',
    sql: `CREATE OR REPLACE FUNCTION public.create_org_invite(
            p_organization_id uuid, p_email text, p_is_org_admin boolean, p_preassignments jsonb
          ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
          DECLARE v_id uuid;
          BEGIN
            IF NOT public.can_invite_members() THEN
              RAISE EXCEPTION 'Not authorized' USING ERRCODE = 'P0042';
            END IF;
            INSERT INTO organization_invites (organization_id, email, invited_by, invited_is_org_admin)
            VALUES (public.current_org_id(), lower(btrim(p_email)), auth.uid(), p_is_org_admin)
            RETURNING id INTO v_id;
            RETURN jsonb_build_object('invite_id', v_id);
          END $fn$;`,
    expect: /landed against the CLIENT org|platform admin CAN create an invitation|INITIAL organization administrator/,
  },
  {
    name: 'the admin flag is dropped on the way to the row, so the initial administrator arrives as an ordinary member',
    sql: `CREATE OR REPLACE FUNCTION public.create_org_invite(
            p_organization_id uuid, p_email text, p_is_org_admin boolean, p_preassignments jsonb
          ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
          DECLARE v_id uuid;
          BEGIN
            IF NOT public.can_invite_members() THEN
              RAISE EXCEPTION 'Not authorized' USING ERRCODE = 'P0042';
            END IF;
            INSERT INTO organization_invites (organization_id, email, invited_by, invited_is_org_admin)
            VALUES (p_organization_id, lower(btrim(p_email)), auth.uid(), false)
            RETURNING id INTO v_id;
            RETURN jsonb_build_object('invite_id', v_id);
          END $fn$;`,
    expect: /admin flag is actually persisted/,
  },
  {
    name: 'anon is granted execute on create_org_invite',
    sql: `GRANT EXECUTE ON FUNCTION public.create_org_invite(uuid, text, boolean, jsonb) TO anon;`,
    expect: /anon cannot execute the function/,
  },
  {
    name: 'the email-match check is removed from accept_org_invite (a leaked token becomes a seat)',
    sql: `CREATE OR REPLACE FUNCTION public.accept_org_invite(p_token uuid) RETURNS jsonb
          LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
          DECLARE v_invite RECORD;
          BEGIN
            SELECT * INTO v_invite FROM organization_invites WHERE token = p_token;
            IF NOT FOUND THEN RAISE EXCEPTION 'Invite not found' USING ERRCODE = 'P0002'; END IF;
            UPDATE organization_invites SET status='accepted', accepted_at=now(), accepted_by=auth.uid()
             WHERE id = v_invite.id;
            INSERT INTO organization_memberships (organization_id, user_id, status, is_org_admin)
            VALUES (v_invite.organization_id, auth.uid(), 'active', v_invite.invited_is_org_admin)
            ON CONFLICT (organization_id, user_id) DO NOTHING;
            RETURN jsonb_build_object('status','accepted');
          END $fn$;`,
    expect: /DIFFERENT address cannot accept|neither refusal granted a membership/,
  },
  {
    name: 'the email-confirmation check is removed from accept_org_invite',
    sql: `CREATE OR REPLACE FUNCTION public.accept_org_invite(p_token uuid) RETURNS jsonb
          LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $fn$
          DECLARE v_invite RECORD; v_email text;
          BEGIN
            SELECT * INTO v_invite FROM organization_invites WHERE token = p_token;
            IF NOT FOUND THEN RAISE EXCEPTION 'Invite not found' USING ERRCODE = 'P0002'; END IF;
            SELECT lower(email) INTO v_email FROM auth.users WHERE id = auth.uid();
            IF v_email IS DISTINCT FROM lower(v_invite.email) THEN
              RAISE EXCEPTION 'This invite was sent to a different email address' USING ERRCODE = 'P0022';
            END IF;
            UPDATE organization_invites SET status='accepted', accepted_at=now(), accepted_by=auth.uid()
             WHERE id = v_invite.id;
            INSERT INTO organization_memberships (organization_id, user_id, status, is_org_admin)
            VALUES (v_invite.organization_id, auth.uid(), 'active', v_invite.invited_is_org_admin)
            ON CONFLICT (organization_id, user_id) DO NOTHING;
            RETURN jsonb_build_object('status','accepted');
          END $fn$;`,
    expect: /UNCONFIRMED cannot accept|neither refusal granted a membership/,
  },
  {
    name: 'the browser is granted INSERT on organization_invites, bypassing the definer function',
    sql: `GRANT INSERT ON public.organization_invites TO authenticated;`,
    expect: /cannot INSERT the invite row directly/,
  },
]

function runSuite({ expectFail = false } = {}) {
  return runFile(SUITE, { expectFail })
}

// Rebuild a clean authorization surface between injections. Dropping the
// functions first means a reload cannot silently keep an injected body.
function rebuild() {
  runSql(`DROP FUNCTION IF EXISTS public.create_org_invite(uuid, text, boolean, jsonb);
          DROP FUNCTION IF EXISTS public.accept_org_invite(uuid);
          DROP FUNCTION IF EXISTS public.can_invite_members();
          REVOKE ALL ON public.organization_invites FROM authenticated, anon;`)
  runFile(FIXTURE)
}

try {
  console.log(`cluster: starting PostgreSQL on 127.0.0.1:${PORT}`)
  startCluster()
  runFile(HARNESS)
  loadFixtures()
  console.log(`fixtures: ${FIXTURES.length} loaded\n`)

  if (INJECT) {
    let allCaught = true
    for (const inj of INJECTIONS) {
      runSql(inj.sql)
      const { failed, out } = runSuite({ expectFail: true })
      const failLines = out.split('\n').filter((l) => l.includes('FAIL'))
      const named = failLines.some((l) => inj.expect.test(l))
      const caught = failed && named
      if (!caught) allCaught = false
      check(`injection caught: ${inj.name}`, caught,
        failed
          ? (named
            ? 'the expected check failed by name'
            : `suite failed but NOT on the expected check. FAIL lines:\n${failLines.join('\n')}`)
          : 'THE SUITE PASSED WITH THE DEFECT INJECTED')
      rebuild()
    }
    console.log('\n── injection results ──')
    for (const r of results) {
      console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `\n      ${r.detail}` : ''}`)
    }
    console.log(`\n${results.filter((r) => r.pass).length} of ${results.length} injections caught`)
    if (!allCaught) {
      console.error('\nFAIL: at least one injected defect did not fail the suite by name.')
      process.exitCode = 1
    } else {
      console.log('\nPASS: every injected defect failed the suite by name.')
    }
  } else {
    const { out } = runSuite()
    console.log(out.trim())
    console.log('\nPASS: the ops invite authority suite is green on the production surface.')
  }
} catch (err) {
  console.error(`\nERROR: ${err.message}`)
  process.exitCode = 1
} finally {
  stopCluster()
}
