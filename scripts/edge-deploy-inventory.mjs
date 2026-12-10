#!/usr/bin/env node
/**
 * edge-deploy-inventory — reconcile DEPLOYED Edge Functions against repo source.
 *
 * The defect this exists to catch
 * ------------------------------
 * On 2026-12-09 production was running 16 Edge Functions while the repository
 * held 14, and they were not the same 14. Six were live with no source in Git,
 * two of them reachable without authentication and one able to delete
 * organizations. Nobody can review code that is not in the repository, the
 * Deno gate cannot typecheck it, and every security sweep here reads the repo
 * tree -- so all six had been invisible to all of them, indefinitely, with no
 * check anywhere that would ever have noticed.
 *
 * The lesson is narrow and worth stating plainly: **a repository is not an
 * inventory of production.** Absence of a file is not absence of a running
 * service. This script is the smallest thing that makes the gap visible.
 *
 * Why the capture is manual
 * -------------------------
 * The deployed list comes from the Supabase management API, whose token is
 * account-wide and deliberately not available to CI. A capture job in CI would
 * have no credentials and would pass vacuously -- exactly the failure mode
 * documented for the policy inventory and for guard:mcp-readonly. So capture is
 * an MCP-assisted step that writes deployed-inventory.json, and this script
 * only VALIDATES that file against the repo tree. It needs no credentials and
 * no network, which is why it can be a required check.
 *
 * That split has a cost, and the cost is freshness: a manifest captured months
 * ago cannot tell you about a function deployed yesterday. So staleness is
 * itself a failure (max_age_days in the manifest), and the age is printed on
 * every run whether it passes or not. An old capture must never read as
 * verification of a newer deployment.
 *
 * What it checks
 * --------------
 *   1. Every function the manifest marks deployed has its repo source present.
 *   2. Every function directory in the repo appears in the manifest.
 *   3. No function sits at status deployed_source_missing.
 *   4. The capture is not older than max_age_days.
 *   5. The manifest itself is well-formed: known statuses, no duplicate slugs,
 *      repo_path consistent with slug.
 *   6. Every function LIVE in the posture capture appears in the manifest.
 *
 * Check 6 is the one that actually closes the loop, and it was added after the
 * fact. Checks 1 to 3 all reason from the manifest's own list -- they verify
 * that what the manifest CLAIMS is deployed has source. Check 2 reasons from
 * the repo tree. Neither can see a function that is running in production and
 * appears in neither place, which is precisely what the six recovered
 * functions were.
 *
 * This header previously argued that staleness covered that case: a new
 * deployment makes the capture old, the capture fails, and whoever refreshes
 * it notices the new slug. That is true, but it is indirect, it relies on a
 * person spotting a slug while editing JSON, and it stays silent for up to
 * max_age_days (90). A gate that fails later, for a different reason, so that
 * a human can catch the real thing, is not the gate catching it.
 *
 * A function committed and not deployed is fine and must be classified
 * repo_only_undeployed, because an undeployed function is not a defect; it may
 * be prepared future work.
 *
 * Usage:  node scripts/edge-deploy-inventory.mjs [--json]
 */

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FUNCTIONS_DIR = join(ROOT, 'supabase', 'functions')
const MANIFEST = join(FUNCTIONS_DIR, 'deployed-inventory.json')
/** The same capture security-posture-guard.mjs reads. Not a second source. */
const CAPTURE = join(ROOT, 'docs', 'audit', 'baselines', 'security-posture-capture.json')

const DEPLOYED_STATUSES = new Set([
  'deployed_in_git',
  'deployed_source_recovered',
  'deployed_source_missing',
])
const KNOWN_STATUSES = new Set([...DEPLOYED_STATUSES, 'repo_only_undeployed'])

/** Directories under supabase/functions that are not functions. */
const NOT_A_FUNCTION = new Set(['_shared'])

export function listRepoFunctions(functionsDir = FUNCTIONS_DIR) {
  if (!existsSync(functionsDir)) return []
  return readdirSync(functionsDir)
    .filter((name) => !NOT_A_FUNCTION.has(name))
    .filter((name) => {
      const p = join(functionsDir, name)
      return statSync(p).isDirectory()
    })
    .sort()
}

/**
 * Pure reconciliation, so the tests can drive it without touching the disk.
 * Returns { failures: string[], warnings: string[], counts }.
 */
/** How many manifest entries claim to be deployed. */
function counts_deployed(entries) {
  return entries.filter((f) => DEPLOYED_STATUSES.has(f.status)).length
}

export function reconcile({
  manifest,
  repoFunctions,
  now = Date.now(),
  sourceExists,
  liveSlugs = null,
}) {
  const failures = []
  const warnings = []

  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.functions)) {
    return {
      failures: ['manifest is missing or has no `functions` array'],
      warnings,
      counts: {},
    }
  }

  const entries = manifest.functions
  const bySlug = new Map()

  for (const fn of entries) {
    if (!fn.slug) {
      failures.push('manifest entry with no slug')
      continue
    }
    if (bySlug.has(fn.slug)) {
      failures.push(`duplicate manifest entry for "${fn.slug}"`)
      continue
    }
    bySlug.set(fn.slug, fn)

    if (!KNOWN_STATUSES.has(fn.status)) {
      failures.push(`"${fn.slug}" has unknown status "${fn.status}"`)
      continue
    }

    const expectedPath = `supabase/functions/${fn.slug}`
    if (fn.repo_path !== expectedPath) {
      failures.push(
        `"${fn.slug}" repo_path is "${fn.repo_path}", expected "${expectedPath}"`,
      )
    }

    // 3. The blind spot itself.
    if (fn.status === 'deployed_source_missing') {
      failures.push(
        `"${fn.slug}" is DEPLOYED with no source in the repository. ` +
          `It cannot be reviewed, typechecked, or security-swept. Recover it ` +
          `read-only from the deployed bundle and commit it.`,
      )
      continue
    }

    // 1. Deployed functions must have their source present.
    if (DEPLOYED_STATUSES.has(fn.status) && !sourceExists(fn.slug)) {
      failures.push(
        `"${fn.slug}" is deployed (status ${fn.status}) but ${expectedPath} ` +
          `does not exist in the repository`,
      )
    }
  }

  // 2. Every repo function must be classified.
  for (const slug of repoFunctions) {
    if (!bySlug.has(slug)) {
      failures.push(
        `"${slug}" exists in the repository but is absent from ` +
          `deployed-inventory.json. Classify it: is it deployed, or ` +
          `repo_only_undeployed? An unclassified function is how the ` +
          `original blind spot stayed open.`,
      )
    }
  }

  // 6. A function that is LIVE but absent from the manifest.
  //
  // This is the check the original blind spot actually needed, and until now
  // it did not exist. Checks 1 to 3 all reason from the manifest's own list:
  // they verify that what the manifest CLAIMS is deployed has source. Check 2
  // reasons from the repo tree. Neither can see a function that is running in
  // production and appears in neither place -- which is exactly what the six
  // recovered functions were.
  //
  // The script's own header used to argue that staleness covered this: a new
  // deployment makes the capture old, the capture fails, and whoever
  // refreshes it notices. That is true but it is indirect, it depends on a
  // person spotting the new slug while updating a JSON file, and it is silent
  // for up to max_age_days (90). "The gate fails eventually, for a different
  // reason, and then a human catches it" is not the gate catching it.
  //
  // The posture capture at docs/audit/baselines/security-posture-capture.json
  // already holds the live list from the management API, slug by slug. It is
  // the same file security-posture-guard.mjs reads. So this uses existing
  // operational tooling rather than adding any.
  //
  // An unreadable capture FAILS, it does not warn.
  //
  // I wrote this as a warning first, ran the injection, and it exited 0. A
  // warning that lets CI pass means a corrupted capture silently disables
  // check 6 -- the precise vacuity this file is supposed to be closing. The
  // capture is a committed repository file, present in every checkout, so
  // there is no legitimate reason for it to be missing or malformed. If it
  // is, that is a defect in the repository, not a condition to tolerate.
  if (liveSlugs === null) {
    failures.push(
      'the live capture at docs/audit/baselines/security-posture-capture.json ' +
        'is missing, unreadable, or has no edgeFunctions array. Check 6 ' +
        '(deployed-but-uninventoried functions) CANNOT RUN without it, and a ' +
        'check that cannot run must not report a pass.',
    )
  } else if (liveSlugs.length === 0 && counts_deployed(entries) > 0) {
    // An empty capture is only wrong when it CONTRADICTS the manifest.
    //
    // My first version failed on any empty capture, which broke four existing
    // tests whose manifests legitimately list nothing deployed. The rule was
    // standing in for "the capture looks broken" and catching "there is
    // genuinely nothing deployed" as well. A project with no deployed
    // functions has a correctly empty capture.
    //
    // The contradiction is the real signal: the manifest says functions are
    // live, the capture says none are. One of them is wrong and neither can
    // be trusted until that is resolved. An empty capture that AGREES with an
    // empty manifest is just an accurate description of nothing.
    failures.push(
      'the live capture lists ZERO deployed functions, but the manifest ' +
        `claims ${counts_deployed(entries)} are deployed. One of the two is ` +
        'wrong. An empty capture cannot confirm that nothing is ' +
        'uninventoried, so this is not a pass.',
    )
  } else {
    for (const slug of liveSlugs) {
      if (!bySlug.has(slug)) {
        failures.push(
          `"${slug}" is DEPLOYED in production but absent from ` +
            `deployed-inventory.json. This is the original blind spot: a ` +
            `function running with no inventory entry is reviewed by nobody. ` +
            `Add it, with its source, or remove the deployment.`,
        )
      }
    }
  }

  // 4. Freshness. An old capture is not verification of a new deployment.
  const maxAgeDays = Number(manifest.max_age_days) || 90
  const captured = Date.parse(manifest.captured_at)
  if (!Number.isFinite(captured)) {
    failures.push(`captured_at is missing or unparseable: ${manifest.captured_at}`)
  } else {
    const ageDays = Math.floor((now - captured) / 86_400_000)
    if (ageDays > maxAgeDays) {
      failures.push(
        `the deployed capture is ${ageDays} days old (limit ${maxAgeDays}). ` +
          `It cannot speak for anything deployed since. Refresh it with the ` +
          `Supabase MCP read-only tools and update captured_at.`,
      )
    } else if (ageDays > maxAgeDays / 2) {
      warnings.push(`capture is ${ageDays} days old (limit ${maxAgeDays})`)
    }
  }

  const counts = {
    manifest: entries.length,
    repo: repoFunctions.length,
    deployed: entries.filter((f) => DEPLOYED_STATUSES.has(f.status)).length,
    in_git: entries.filter((f) => f.status === 'deployed_in_git').length,
    recovered: entries.filter((f) => f.status === 'deployed_source_recovered').length,
    missing_source: entries.filter((f) => f.status === 'deployed_source_missing').length,
    repo_only: entries.filter((f) => f.status === 'repo_only_undeployed').length,
    unauthenticated: entries.filter((f) => f.verify_jwt === false).length,
    locally_deployed: entries.filter((f) => f.entrypoint_origin === 'local').length,
  }

  return { failures, warnings, counts }
}

/**
 * The live deployed slugs, from the posture capture.
 *
 * Returns null -- distinct from [] -- when the capture cannot be read or has
 * no edgeFunctions array. Both are failures in reconcile(), for different
 * reasons: null means check 6 could not run at all, [] means the capture
 * claims nothing is deployed. Neither may read as a clean result.
 */
export function readLiveSlugs(capturePath = CAPTURE) {
  if (!existsSync(capturePath)) return null
  let capture
  try {
    capture = JSON.parse(readFileSync(capturePath, 'utf8'))
  } catch {
    return null
  }
  if (!capture || !Array.isArray(capture.edgeFunctions)) return null
  return capture.edgeFunctions
    .map((f) => f?.slug)
    .filter((s) => typeof s === 'string' && s.length > 0)
    .sort()
}

function main() {
  const asJson = process.argv.includes('--json')

  if (!existsSync(MANIFEST)) {
    console.error(`edge-deploy-inventory: FAIL — ${MANIFEST} does not exist.`)
    process.exit(1)
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  } catch (err) {
    console.error(`edge-deploy-inventory: FAIL — manifest is not valid JSON: ${err.message}`)
    process.exit(1)
  }

  const repoFunctions = listRepoFunctions()
  const { failures, warnings, counts } = reconcile({
    manifest,
    repoFunctions,
    sourceExists: (slug) => existsSync(join(FUNCTIONS_DIR, slug, 'index.ts')),
    liveSlugs: readLiveSlugs(),
  })

  if (asJson) {
    console.log(JSON.stringify({ failures, warnings, counts }, null, 2))
    process.exit(failures.length ? 1 : 0)
  }

  const captured = Date.parse(manifest.captured_at)
  const ageDays = Number.isFinite(captured)
    ? Math.floor((Date.now() - captured) / 86_400_000)
    : null

  console.log(`edge-deploy-inventory: project ${manifest.project_ref}`)
  console.log(
    `  capture: ${manifest.captured_at}` +
      (ageDays === null ? ' (UNPARSEABLE)' : ` (${ageDays} day(s) ago)`),
  )
  console.log(
    `  deployed ${counts.deployed}  (in git ${counts.in_git}, ` +
      `recovered ${counts.recovered}, MISSING SOURCE ${counts.missing_source})`,
  )
  console.log(`  repo-only, undeployed: ${counts.repo_only}`)
  console.log(`  repo function directories: ${counts.repo}`)
  console.log(
    `  unauthenticated (verify_jwt false): ${counts.unauthenticated}` +
      `   deployed from a laptop, not CI: ${counts.locally_deployed}`,
  )

  for (const w of warnings) console.log(`  WARN: ${w}`)

  if (failures.length) {
    console.error(`\nedge-deploy-inventory: FAIL — ${failures.length} problem(s):`)
    for (const f of failures) console.error(`  - ${f}`)
    process.exit(1)
  }

  // State what was actually verified, and against which capture. A pass
  // message that does not say what it checked cannot be distinguished from a
  // pass message from a run that checked less.
  const live = readLiveSlugs()
  console.log('\nPASS: every deployed function has reviewable source, every')
  console.log('      repository function is classified, and all')
  console.log(`      ${live ? live.length : '?'} functions live in the capture have an inventory entry.`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
