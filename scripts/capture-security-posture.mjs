#!/usr/bin/env node
/**
 * Capture the three security-posture facts that only the live database and the
 * live Edge Function deployment can answer, into
 * docs/audit/baselines/security-posture-capture.json.
 *
 * `scripts/security-posture-guard.mjs` reads that committed file, so CI can run
 * the gate with no credentials and no network. Same split as the
 * unconditional-policy guard and its `ci-policy-inventory.json`, and for the
 * same reason: a gate that needs production access runs nowhere, and a gate
 * that reads the repository alone cannot see production.
 *
 * WHAT IT CAPTURES, and why each one needs the live system:
 *
 *   edgeFunctions   `verify_jwt`, version, `updated_at` and the entrypoint path
 *                   of every DEPLOYED function. None of this is in the
 *                   repository. `verify_jwt` in particular is deployment
 *                   configuration: the repository cannot tell you that
 *                   production served `fetch-url-metadata` with it off for ten
 *                   months.
 *   views           `security_invoker`, owner and the anon/authenticated SELECT
 *                   grants of every view in `public`. Zero of 371 migrations
 *                   mention `security_invoker`; the views were created directly
 *                   in production, so the catalogue is the only source.
 *   anonDefinerFns  every SECURITY DEFINER function in `public` that `anon` may
 *                   EXECUTE, split by whether it returns `trigger` (and is
 *                   therefore not callable through PostgREST at all).
 *
 * CREDENTIALS: `SUPABASE_ACCESS_TOKEN` is read from the environment and used
 * only as an Authorization header. It is never printed, never written to the
 * capture, and never passed as an argv.
 *
 * Usage:
 *   node scripts/capture-security-posture.mjs <project-ref>
 *   node scripts/capture-security-posture.mjs --ref wfcebeagznzgeuyysbnt
 *
 * Read-only: the SQL is a single SELECT per subject and the Functions endpoint
 * is a GET. It never writes to the project.
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'docs', 'audit', 'baselines', 'security-posture-capture.json')

const VIEWS_SQL = `
select c.relname::text as name,
       coalesce((select option_value from pg_options_to_table(c.reloptions)
                 where option_name = 'security_invoker'), 'unset') as security_invoker,
       pg_get_userbyid(c.relowner)::text as owner,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
       has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_select,
       (pg_get_viewdef(c.oid, true) ~* 'current_org_id|is_platform_admin|is_member_of_org|auth[.]uid') as body_tenant_predicate,
       (c.relkind = 'm')::boolean as materialized
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('v','m')
order by c.relname`

const FNS_SQL = `
select p.proname::text as name,
       pg_get_function_identity_arguments(p.oid) as args,
       format_type(p.prorettype, null) as returns,
       (format_type(p.prorettype, null) = 'trigger') as is_trigger,
       case p.provolatile when 'v' then 'VOLATILE' when 's' then 'STABLE' else 'IMMUTABLE' end as volatility,
       (p.proconfig is not null) as search_path_pinned
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prosecdef
  and has_function_privilege('anon', p.oid, 'EXECUTE')
order by (format_type(p.prorettype, null) = 'trigger'), p.proname`

function token() {
  const t = process.env.SUPABASE_ACCESS_TOKEN
  if (!t) {
    console.error('SUPABASE_ACCESS_TOKEN is not set. This script needs read access to the project.')
    process.exit(2)
  }
  return t
}

async function api(path, init = {}) {
  const res = await fetch(`https://api.supabase.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token()}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const text = await res.text()
  if (!res.ok) {
    // The body can echo the request but never the token; print the status and
    // a short body so a 403 is diagnosable without leaking anything.
    console.error(`GET/POST ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`)
    process.exit(2)
  }
  return text ? JSON.parse(text) : null
}

const query = (ref, sql) =>
  api(`/v1/projects/${ref}/database/query`, { method: 'POST', body: JSON.stringify({ query: sql }) })

/**
 * Where a deployed build came from, as far as the platform can tell.
 *
 * `entrypoint_path` is the only provenance signal the Functions API exposes,
 * and it is a real one: a deploy from .github/workflows/deploy-edge-function.yml
 * runs on a GitHub runner and leaves `/home/runner/work/<repo>/...`, while
 * `supabase functions deploy` from a laptop leaves
 * `/tmp/user_fn_<ref>_<id>_<n>/source/...`. So "this build came through the
 * reviewed, allowlisted, required-reviewer gate" is observable.
 *
 * It is NOT a cryptographic attestation and must not be described as one. A
 * laptop deploy whose working directory happened to be /home/runner/work would
 * read as `ci`. That is a contrived case, not a defence, and the guard says so
 * where it uses this.
 */
export function provenanceOf(entrypointPath) {
  if (typeof entrypointPath !== 'string' || entrypointPath === '') return 'unknown'
  if (entrypointPath.includes('/home/runner/work/')) return 'ci'
  if (/\/tmp\/user_fn_/.test(entrypointPath)) return 'cli'
  return 'unknown'
}

async function main() {
  const argv = process.argv.slice(2)
  const refIdx = argv.indexOf('--ref')
  const ref = refIdx !== -1 ? argv[refIdx + 1] : argv.find((a) => !a.startsWith('-'))
  if (!ref || !/^[a-z]{20}$/.test(ref)) {
    console.error('Usage: node scripts/capture-security-posture.mjs <project-ref>')
    process.exit(2)
  }

  const [functions, views, fns] = await Promise.all([
    api(`/v1/projects/${ref}/functions`),
    query(ref, VIEWS_SQL),
    query(ref, FNS_SQL),
  ])

  const edgeFunctions = (functions ?? [])
    .map((f) => ({
      slug: f.slug,
      status: f.status,
      version: f.version,
      verify_jwt: f.verify_jwt,
      updated_at: f.updated_at,
      updated_at_iso: new Date(f.updated_at).toISOString(),
      provenance: provenanceOf(f.entrypoint_path),
      // The BUILT BUNDLE's hash. Deliberately recorded and deliberately NOT
      // compared with any hash of the source: see the guard's header.
      ezbr_sha256: f.ezbr_sha256 ?? null,
    }))
    .sort((a, b) => a.slug.localeCompare(b.slug))

  const callable = (fns ?? []).filter((r) => !r.is_trigger)
  const triggers = (fns ?? []).filter((r) => r.is_trigger)

  const capture = {
    schema_version: 1,
    captured_at: new Date().toISOString(),
    project_ref: ref,
    captured_by: 'scripts/capture-security-posture.mjs',
    edgeFunctions,
    views: views ?? [],
    anonDefinerFunctions: {
      callableCount: callable.length,
      triggerOnlyCount: triggers.length,
      callable: callable.map((r) => ({
        name: r.name,
        args: r.args,
        returns: r.returns,
        volatility: r.volatility,
        search_path_pinned: r.search_path_pinned,
      })),
    },
  }

  const previous = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null
  writeFileSync(OUT, JSON.stringify(capture, null, 2) + '\n')
  console.log(`captured ${edgeFunctions.length} edge function(s), ${capture.views.length} view(s), ` +
    `${callable.length} anon-callable definer function(s) (+${triggers.length} trigger-only)`)
  if (previous) {
    console.log(`previous capture: ${previous.captured_at}`)
  }
  console.log(`wrote docs/audit/baselines/security-posture-capture.json`)
}

if (process.argv[1]?.endsWith('capture-security-posture.mjs')) {
  await main()
}
