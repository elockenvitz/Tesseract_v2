#!/usr/bin/env node
/**
 * Emit a SANITIZED security inventory of a live database, for drift detection.
 *
 * The counterpart to the raw `pg_dump` snapshot, which stays outside the
 * repository (`%USERPROFILE%\.tesseract\schema-baselines\`). This is the part
 * that IS version controlled: enough structure to prove nothing moved, and no
 * logic that would leak the security model or a secret.
 *
 * ── What is included, and what is deliberately not ────────────────────────
 *
 *   included   table names, RLS enablement/forcing, per-table grants,
 *              policy names + command + roles + permissive flag,
 *              function names + signature + owner + security mode +
 *              search_path pinned? + execute grants, trigger names,
 *              storage buckets and their policy shapes, aggregate counts
 *
 *   HASHED     policy USING / WITH CHECK expressions, function bodies,
 *              trigger definitions — a change is visible, the content is not
 *
 *   COUNTED    per policy side, the number of top-level OR branches and how
 *              many of them place no condition on the caller. Two integers
 *              cannot be read back into an expression, and they are the only
 *              thing that would have caught `layout_collab_view_own`, whose
 *              class was a truthful UNKNOWN.
 *
 *   CLASSIFIED policy predicates, as UNCONDITIONAL / AUTH_ONLY / SCOPED /
 *              DENY / EMPTY / UNKNOWN. Enough for the guard to tell a real
 *              boundary from one that only looks like one; not enough to
 *              reconstruct the predicate. A hash cannot answer that question,
 *              which is why `portfolio_team` went unnoticed for so long.
 *
 *   excluded   every row of application data, every function body verbatim,
 *              every literal default
 *
 * A hash tells you a policy changed and which one. To see HOW it changed you
 * open the local raw snapshot. That is the intended split: the repo answers
 * "did anything move?", the local file answers "what exactly?".
 *
 * ── Reproducibility ───────────────────────────────────────────────────────
 *
 * Output is deterministic: every list is ordered by a stable key and JSON keys
 * are emitted in a fixed order, so `git diff` shows only real change. The one
 * volatile field is `captured_at`, which is the point of a baseline.
 *
 * ── Usage ─────────────────────────────────────────────────────────────────
 *
 *   node scripts/audit/schema-baseline.mjs                      # prod, from .mcp.json
 *   node scripts/audit/schema-baseline.mjs --project-ref=<ref>  # another project
 *   node scripts/audit/schema-baseline.mjs --out=docs/audit/baselines/x.json
 *   node scripts/audit/schema-baseline.mjs --summary            # markdown to stdout
 *
 * Credentials resolve the same way `scripts/apply-migrations-to-staging.mjs`
 * does: SUPABASE_ACCESS_TOKEN from the environment, falling back to .mcp.json
 * in the repository root. READ-ONLY: every statement below is a SELECT, and
 * the runner refuses anything else.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { reviewedHelperSignatures } from '../unconditional-policy-guard.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyPredicateText, callerBindingProfile } from '../lib/policy-predicate.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const argv = process.argv.slice(2)
const arg = name => argv.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=')
const SUMMARY_ONLY = argv.includes('--summary')

/**
 * `--ci-minimal` — the subset `scripts/unconditional-policy-guard.mjs` reads,
 * and nothing else, for committing so the guard can run in CI without
 * credentials.
 *
 * The full inventory is deliberately NOT carried on `main`: sanitized as it
 * is, it maps every table, policy, function, trigger and bucket in production
 * (see docs/audit/baselines/README.md). This mode exists because the guard is
 * worthless if it only ever runs on one laptop, and it narrows the published
 * surface to what the guard actually consumes:
 *
 *   dropped   the function map (371 entries incl. SECURITY DEFINER and
 *             search_path state), the trigger map, storage buckets, every
 *             hash, the server version, the project-ref prefix
 *   kept      per table: name, RLS flags, anon/authenticated privilege sets
 *             per policy: table, name, command, roles, permissive, whether
 *             the predicate is unconditional, the two predicate CLASSES, and
 *             the per-side OR-branch / caller-free-branch counts
 *             per role:  name, can-login, bypass-RLS, API-reachable
 *
 * What remains is still a policy map, which is why it is a separate file under
 * a separate name — a reader should not be able to confuse it with a full
 * capture, and un-ignoring one filename should not quietly un-ignore the other.
 */
const CI_MINIMAL = argv.includes('--ci-minimal')
const OUT = arg('out') ?? (CI_MINIMAL
  ? 'docs/audit/baselines/ci-policy-inventory.json'
  : 'docs/audit/baselines/production-security-inventory.json')

async function credentials() {
  let token = process.env.SUPABASE_ACCESS_TOKEN
  let ref = arg('project-ref') ?? process.env.SUPABASE_PROJECT_REF
  if (!token || !ref) {
    try {
      const mcp = JSON.parse(await readFile(path.join(REPO, '.mcp.json'), 'utf8'))
      const s = mcp.mcpServers?.supabase ?? {}
      token ??= s.env?.SUPABASE_ACCESS_TOKEN
      ref ??= (s.args ?? []).find(a => a.startsWith('--project-ref='))?.split('=')[1]
    } catch { /* fall through to the error below */ }
  }
  if (!token || !ref) {
    console.error('Need SUPABASE_ACCESS_TOKEN and a project ref (--project-ref=… or .mcp.json).')
    process.exit(2)
  }
  return { token, ref }
}

/** Run one read-only statement. Refuses anything that is not a SELECT/WITH. */
async function query({ token, ref }, sql) {
  if (!/^\s*(select|with)\b/i.test(sql)) throw new Error('read-only statements only')
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  })
  const body = await res.json()
  if (!res.ok || body?.message) throw new Error(body?.message ?? `HTTP ${res.status}`)
  return body
}

/**
 * 16 hex chars of SHA-256. Built in since PG11, so no pgcrypto dependency.
 * Truncated because this detects change, it does not defend against a chosen
 * collision — and a readable file is worth more here than 48 extra characters.
 */
const H = expr => `left(encode(sha256(convert_to(coalesce(${expr},''),'UTF8')),'hex'),16)`

/**
 * The privileges `role` holds on the table `c`, comma-joined and alphabetical.
 *
 * ── Why not `information_schema.role_table_grants` ────────────────────────
 *
 * It used to be, and on 2026-11-29 that silently returned EMPTY for every one
 * of 239 tables. Not a production change: those views are specified to show
 * only grants where the current user is the grantor, the grantee, or a member
 * of a grantee role. The capture had been running under a role that was a
 * member of `anon` and `authenticated`; after the Supabase token was rotated to
 * a project-scoped read-only credential it connects as
 * `supabase_read_only_user`, which is a member of neither, so every row
 * vanished.
 *
 * The pre-push hook caught it and blocked, which is the gate working. Had the
 * rewritten capture been committed, the static security gate would have read
 * "anon holds no privilege on anything" — the exact opposite of the truth, and
 * a gate that cannot see the thing it governs.
 *
 * ── Why not `has_table_privilege` alone ──────────────────────────────────
 *
 * Because it answers false when the privilege is held only at COLUMN level,
 * and on this project many are. Measured: `has_table_privilege('authenticated',
 * 'public.assets', 'SELECT')` is FALSE while the app reads `assets` on every
 * page, because the grant is per-column (the restricted-columns posture that
 * src/lib/security/__tests__/assets-restricted-columns.test.ts governs).
 * Table-level alone would under-report in the direction of "looks safer than
 * it is", which is the worse direction.
 *
 * So: table-level OR any-column for the four privileges that have a column
 * form, and table-level only for DELETE, TRUNCATE and TRIGGER, which have
 * none. Both functions take a role NAME and need no membership, so the answer
 * does not depend on who captured it.
 *
 * Verified against the previous committed inventory: this reproduces
 * "DELETE,INSERT,SELECT,UPDATE" where that was recorded, and reports a
 * genuinely narrower set where column-level revokes exist (`assets` is "" for
 * anon; `organization_memberships` is "SELECT" for anon). Those are
 * corrections, not drift.
 */
const GRANTS = role => `
    (select coalesce(string_agg(p, ',' order by p), '')
       from unnest(array['DELETE','INSERT','REFERENCES','SELECT','TRIGGER','TRUNCATE','UPDATE']) p
      where case when p in ('SELECT','INSERT','UPDATE','REFERENCES')
                 then has_table_privilege('${role}', c.oid, p)
                   or has_any_column_privilege('${role}', c.oid, p)
                 else has_table_privilege('${role}', c.oid, p) end)`

const Q = {
  meta: `select current_setting('server_version') as server_version`,

  tables: `
    select c.relname as name,
           c.relrowsecurity as rls,
           c.relforcerowsecurity as rls_forced,
           (select count(*)::int from pg_policies p
              where p.schemaname='public' and p.tablename=c.relname) as policies,
           ${GRANTS('anon')} as anon,
           ${GRANTS('authenticated')} as auth
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','p')
    order by c.relname`,

  // `qual` and `with_check` are selected in the clear so the classifier below
  // can read them, and are DROPPED before anything is written. They exist in
  // this process's memory and never reach the file — see `classifyPolicies`.
  policies: `
    select tablename as "table", policyname as name, cmd,
           array_to_string(roles,',') as roles,
           permissive,
           -- coalesce, because qual is NULL on an INSERT policy, and NULL OR
           -- false is NULL rather than false — which would emit null here and
           -- read as a change on every regeneration.
           coalesce(qual='true' or (qual is null and with_check='true'), false) as unconditional,
           qual, with_check,
           ${H('qual')} as qual_hash,
           ${H('with_check')} as check_hash
    from pg_policies where schemaname in ('public','storage')
    order by schemaname, tablename, cmd, policyname`,

  functions: `
    select p.proname as name,
           pg_get_function_identity_arguments(p.oid) as args,
           pg_get_userbyid(p.proowner) as owner,
           p.prosecdef as definer,
           (p.proconfig is not null and exists (
              select 1 from unnest(p.proconfig) c where c like 'search\\_path=%')) as search_path_pinned,
           case p.provolatile when 'i' then 'i' when 's' then 's' else 'v' end as vol,
           has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
           ${H('pg_get_functiondef(p.oid)')} as body_hash
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prokind='f'
    order by p.proname, pg_get_function_identity_arguments(p.oid)`,

  triggers: `
    select n.nspname as schema, c.relname as "table", t.tgname as name,
           pr.proname as fn, t.tgenabled as enabled,
           ${H('pg_get_triggerdef(t.oid)')} as def_hash
    from pg_trigger t
    join pg_class c on c.oid=t.tgrelid
    join pg_namespace n on n.oid=c.relnamespace
    join pg_proc pr on pr.oid=t.tgfoid
    where not t.tgisinternal and n.nspname in ('public','auth','storage')
    order by n.nspname, c.relname, t.tgname`,

  buckets: `select id, public, file_size_limit from storage.buckets order by id`,

  /**
   * Every role a policy can name, and whether an API caller can actually be it.
   *
   * `tesseract_audience_writer` carries six unconditional write policies and is
   * NOLOGIN with no members but `postgres`, so none of them is reachable. That
   * is a legitimate suppression and it is also exactly the kind of fact that
   * rots: one `GRANT tesseract_audience_writer TO authenticated` turns six inert
   * policies into six live ones, and a guard that hardcoded the role name would
   * stay silent through it. So the fact is captured, not assumed.
   *
   * Reachable means: the role can log in, OR it is reachable (transitively)
   * from `anon`, `authenticated`, `authenticator` or `service_role` — the roles
   * PostgREST sets per request.
   */
  reviewed_helpers_probe: `
    select p.oid::regprocedure::text as sig, md5(pg_get_functiondef(p.oid)) as fingerprint
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.oid::regprocedure::text = any($SIGS$)
     order by 1
  `,

  roles: `
    with recursive entry(oid) as (
      select oid from pg_roles
       where rolname in ('anon','authenticated','authenticator','service_role')
      union
      select am.roleid from pg_auth_members am join entry e on e.oid = am.member
    )
    select r.rolname as name,
           r.rolcanlogin as can_login,
           r.rolbypassrls as bypass_rls,
           (r.oid in (select oid from entry)) as api_reachable
    from pg_roles r
    where r.oid in (select oid from entry)
       or r.rolname in (select distinct unnest(roles) from pg_policies
                         where schemaname in ('public','storage'))
    order by r.rolname`,
}

/**
 * Replace each policy's predicate TEXT with its CLASS, in place.
 *
 * The inventory's rule has always been that a repository is the wrong place to
 * publish every tenant boundary in the product, and that rule does not change
 * here. What changes is that a hash alone cannot answer the question the guard
 * actually needs answered — "does this predicate constrain the caller?" — and
 * `portfolio_team` shipped a bypass for exactly that reason.
 *
 * A class is the smallest thing that answers it. `AUTH_ONLY` says the predicate
 * proves only that someone is logged in; it does not say which columns, tables
 * or helpers were involved, so it leaks nothing an attacker could aim at. The
 * text is read here, used here, and dropped before the file is written.
 */
function classifyPolicies(policies) {
  for (const p of policies) {
    p.qual_class = classifyPredicateText(p.qual)
    p.check_class = classifyPredicateText(p.with_check)

    // Three integers per side: how many top-level OR branches the predicate
    // has, how many of those place no condition on the caller, and how many of
    // THOSE read only the policy's own table. A count cannot be read back into
    // an expression, and the first two are the only thing that would have
    // exposed `layout_collab_view_own` — whose class was a truthful UNKNOWN.
    //
    // The third, `*_open_self`, is what tells a wholly caller-free predicate
    // over its own columns (`model_template_collaborations`, a real hole that
    // escaped every detector) apart from one whose single branch EXISTS-joins
    // another RLS-protected table (`workflow_stakeholders`, reported as live
    // exposure for a day and measured at zero rows). Same predicate shape, same
    // branch counts, different defect — and nothing already in the capture
    // separated them.
    const q = callerBindingProfile(p.qual)
    const c = callerBindingProfile(p.with_check)
    p.qual_branches = q.branches
    p.qual_open = q.open
    p.qual_open_self = q.openSelf
    p.check_branches = c.branches
    p.check_open = c.open
    p.check_open_self = c.openSelf

    delete p.qual
    delete p.with_check
  }
  return policies
}

function summarize(b) {
  const rlsOff = b.tables.filter(t => !t.rls).length
  const noPolicy = b.tables.filter(t => t.rls && t.policies === 0).length
  const perm = b.policies.filter(p => p.unconditional)
  const definerNoPath = b.functions.filter(f => f.definer && !f.search_path_pinned).length
  const anonExec = b.functions.filter(f => f.anon).length
  return {
    tables: b.tables.length,
    tables_rls_disabled: rlsOff,
    tables_rls_on_no_policy: noPolicy,
    policies: b.policies.length,
    policies_unconditional: perm.length,
    policies_unconditional_tables: new Set(perm.map(p => p.table)).size,
    policies_auth_only: b.policies.filter(p => p.qual_class === 'AUTH_ONLY' || p.check_class === 'AUTH_ONLY').length,
    policies_predicate_unknown: b.policies.filter(p => p.qual_class === 'UNKNOWN').length,
    // A predicate that tests the caller in some branches and not in others.
    policies_mixed_caller_binding: b.policies.filter(p =>
      (p.qual_open > 0 && p.qual_open < p.qual_branches) ||
      (p.check_open > 0 && p.check_open < p.check_branches)).length,
    // A predicate where EVERY branch is caller-free and every one of those reads
    // only its own table: row content alone admits the row. The class this
    // capture could not previously express.
    policies_wholly_open_self: b.policies.filter(p =>
      (p.qual_branches > 0 && p.qual_open === p.qual_branches && p.qual_open_self === p.qual_branches) ||
      (p.check_branches > 0 && p.check_open === p.check_branches && p.check_open_self === p.check_branches)).length,
    // Caller-free throughout, but at least one branch consults another relation,
    // so its boundary is that table's RLS. Not a pass: static analysis cannot
    // confirm the other table is protected. Needs a role-context test.
    policies_transitive_only: b.policies.filter(p =>
      (p.qual_branches > 0 && p.qual_open === p.qual_branches && p.qual_open_self < p.qual_branches) ||
      (p.check_branches > 0 && p.check_open === p.check_branches && p.check_open_self < p.check_branches)).length,
    policies_public_role: b.policies.filter(p => p.roles.split(',').includes('public')).length,
    functions: b.functions.length,
    functions_security_definer: b.functions.filter(f => f.definer).length,
    functions_definer_without_search_path: definerNoPath,
    functions_anon_executable: anonExec,
    triggers: b.triggers.length,
    storage_buckets: b.buckets.length,
    storage_buckets_public: b.buckets.filter(x => x.public).length,
  }
}

const creds = await credentials()
const [meta, tables, policies, functions, triggers, buckets, roles] = await Promise.all(
  ['meta', 'tables', 'policies', 'functions', 'triggers', 'buckets', 'roles'].map(k => query(creds, Q[k]))
)

classifyPolicies(policies)

const baseline = {
  // 2 — policies carry `qual_class`/`check_class` alongside the hashes, so the
  //     unconditional-policy guard can reason about predicate shape offline.
  // 3 — policies also carry `*_branches`/`*_open`: the top-level OR branch count
  //     and how many of those branches place no condition on the caller. Plus a
  //     `roles` map, so a policy naming an unreachable role can be suppressed
  //     from the captured fact rather than from a hardcoded name.
  // 4 — policies carry `*_open_self` as well: of the caller-free branches, how
  //     many read ONLY the policy's own table. A version-3 capture cannot answer
  //     the wholly-caller-free question at all, and the guard reports it as
  //     unanalysed rather than clean, because 0 would read as the clean answer
  //     from a file that never looked.
  schema_version: 4,
  captured_at: new Date().toISOString(),
  source_project_ref_prefix: `${creds.ref.slice(0, 6)}…`,
  server_version: meta[0].server_version,
  counts: {},
  tables, policies, functions, triggers, buckets, roles,
  /*
   * Fingerprints of the authorization helpers that a per-finding recognition in
   * the guard rests on. One md5 of pg_get_functiondef per signature -- a
   * fingerprint, not a body, so nothing about the logic leaks into the repo.
   *
   * The signature list is imported from the guard rather than restated here, so
   * the two cannot drift: adding a recognition automatically starts fingerprinting
   * the helper it depends on. If a helper is edited, the fingerprint moves and
   * the guard puts the finding back to NEW -- which is the only reason this
   * exists.
   */
  reviewed_helpers: await reviewedHelperFingerprints(creds),
}
baseline.counts = summarize(baseline)

if (SUMMARY_ONLY) {
  const c = baseline.counts
  console.log(`# Security inventory — ${baseline.server_version}, captured ${baseline.captured_at.slice(0, 10)}\n`)
  for (const [k, v] of Object.entries(c)) console.log(`- ${k.replace(/_/g, ' ')}: **${v}**`)
  process.exit(0)
}

/**
 * Strip to the guard's input. `counts` is retained because the guard's
 * proof-of-work check and its report both lean on table/policy totals, and a
 * count is an aggregate, not a map.
 */
/*
 * Fingerprint each helper a guard recognition depends on.
 *
 * A signature the database does not have is recorded as MISSING rather than
 * omitted: an absent key and a changed key must both break the recognition, and
 * silently dropping it would let a DROPPED helper read as "nothing to check".
 */
async function reviewedHelperFingerprints(creds) {
  const sigs = reviewedHelperSignatures()
  if (!sigs.length) return {}
  const literal = `array[${sigs.map(s => `'${s.replace(/'/g, "''")}'`).join(',')}]::text[]`
  const rows = await query(creds, Q.reviewed_helpers_probe.replace('$SIGS$', literal))
  const got = Object.fromEntries((rows ?? []).map(r => [r.sig, r.fingerprint]))
  return Object.fromEntries(sigs.map(s => [s, got[s] ?? 'MISSING']))
}

function minimal(b) {
  const drop = (o, keys) => Object.fromEntries(
    Object.entries(o).filter(([k]) => !keys.includes(k)))
  return {
    schema_version: b.schema_version,
    captured_at: b.captured_at,
    ci_minimal: true,
    counts: { tables: b.counts.tables, policies: b.counts.policies },
    tables: b.tables.map(t => drop(t, ['policy_hashes'])),
    policies: b.policies.map(p => drop(p, ['qual_hash', 'check_hash'])),
    // Role names and reachability flags only. No membership graph, no password
    // state — and the guard cannot judge a policy's role without them.
    roles: b.roles,
    reviewed_helpers: b.reviewed_helpers,
  }
}

const emitted = CI_MINIMAL ? minimal(baseline) : baseline

const outPath = path.resolve(REPO, OUT)
await mkdir(path.dirname(outPath), { recursive: true })
await writeFile(outPath, JSON.stringify(emitted, null, 2) + '\n', 'utf8')

console.log(`Wrote ${OUT}`)
for (const [k, v] of Object.entries(baseline.counts)) console.log(`  ${k.padEnd(38)} ${v}`)
console.log('\nRaw dumps stay outside the repo. This file contains no bodies and no data.')
