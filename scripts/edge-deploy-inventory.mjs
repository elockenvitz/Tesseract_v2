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
 *
 * Check 2 is the one that actually closes the loop. A new function deployed
 * and committed passes. A new function deployed and NOT committed is invisible
 * to the repo tree, so only a refreshed capture catches it -- which is why
 * staleness fails. A function committed and not deployed is fine and must be
 * classified repo_only_undeployed, because an undeployed function is not a
 * defect; it may be prepared future work.
 *
 * Usage:  node scripts/edge-deploy-inventory.mjs [--json]
 */

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FUNCTIONS_DIR = join(ROOT, 'supabase', 'functions')
const MANIFEST = join(FUNCTIONS_DIR, 'deployed-inventory.json')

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
export function reconcile({ manifest, repoFunctions, now = Date.now(), sourceExists }) {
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

  console.log('\nPASS: every deployed function has reviewable source, and every')
  console.log('      repository function is classified.')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
