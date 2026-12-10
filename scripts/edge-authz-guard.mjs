#!/usr/bin/env node
/**
 * Edge Function authorization guard (CLAUDE.md Standing Rule 6).
 *
 * Enforces a PROCESS, not a naming heuristic: every function under
 * supabase/functions/ must be declared in authz-registry.json, the registry's
 * service_role flag must match the source, and any service_role function must
 * have been explicitly reviewed (reviewed:true + an authClass). User-reachable
 * privileged classes (platform-admin, user-jwt) additionally require a runtime
 * authorization test that (a) exists, (b) contains executable it()/expect()
 * assertions — not an empty placeholder — and (c) lives in the vitest unit
 * scope so `npm test` actually runs it. The static check complements the runtime
 * test; it does not replace it, and it does not accept an imported auth helper
 * as proof.
 *
 * Practical, not a full analyzer: it flags unrecognized Supabase client
 * constructions for human review rather than trying to prove their safety.
 * Decision core (evaluateAuthz) is pure and unit-tested from vitest.
 */
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FUNCTIONS_DIR = join(ROOT, 'supabase', 'functions')
const REGISTRY = join(FUNCTIONS_DIR, 'authz-registry.json')

/** Classes whose exploitability makes a runtime authorization test mandatory. */
export const TEST_REQUIRED_CLASSES = new Set(['platform-admin', 'user-jwt'])
/** Service-role classes where a test is recommended but not blocking. */
export const TEST_RECOMMENDED_CLASSES = new Set(['api-key', 'cron-secret', 'webhook'])

/**
 * Classes describing a function ALREADY RUNNING in production whose
 * authorization was reviewed and found DEFICIENT.
 *
 * These exist because this gate had an assumption baked in that turned out to
 * be false: that merge comes before deploy. On 2026-12-09 six functions were
 * found live with no source in this repository at all, so for them the order
 * was reversed -- they had served traffic for months and this gate had never
 * seen them, because a gate that reads the repo tree cannot see a function
 * that is not in the repo tree.
 *
 * Refusing the merge would have been the wrong answer. It would have left
 * them running AND unreviewed AND invisible, which is strictly worse than
 * running and reviewed. So a deficient recovered function may land, and what
 * is enforced instead is the thing that actually constrains risk: it must
 * carry a written remediation, and it must NOT appear on the deploy
 * allowlist, so no new version of it can ship through CI while it is broken.
 *
 * That second check is enforcement, not a label: the allowlist is parsed out
 * of the deploy workflow rather than asserted in prose.
 *
 * Never use these for new code. A new function with no authorization is not
 * reviewable, and `none` is a statement about history, not a permitted design.
 */
export const DEFICIENT_CLASSES = new Set(['none', 'oidc-id-token'])

/**
 * Pure decision core.
 * @param {{name:string, usesServiceRole:boolean, unrecognizedClient?:boolean}[]} functions
 * @param {Record<string, any>} registry  authz-registry.json `functions` map
 * @param {(p:string)=>{exists:boolean, executable:boolean, inCiScope:boolean}} testEvidence
 * @returns {{errors:string[], warnings:string[]}}
 */
export function evaluateAuthz(functions, registry, testEvidence, deployAllowlist = null) {
  const errors = []
  const warnings = []

  for (const fn of functions) {
    const entry = registry[fn.name]
    if (!entry) {
      errors.push(
        `${fn.name}: not in authz-registry.json. ` +
        (fn.usesServiceRole
          ? 'A new service_role function must be reviewed and registered (Rule 6) before merge.'
          : 'Register it (serviceRole:false + authClass) so authorization is reviewed.')
      )
      continue
    }
    if (entry.serviceRole !== fn.usesServiceRole) {
      errors.push(
        `${fn.name}: registry serviceRole=${entry.serviceRole} but source ${fn.usesServiceRole ? 'DOES' : 'does NOT'} construct a service_role client. Fix the registry (and re-review).`
      )
    }
    if (fn.unrecognizedClient && !fn.usesServiceRole) {
      warnings.push(`${fn.name}: constructs a Supabase client with an unrecognized key source — confirm how it authorizes (not the publishable key + forwarded JWT pattern).`)
    }
    if (fn.usesServiceRole) {
      if (!entry.reviewed || !entry.authClass) {
        errors.push(
          `${fn.name}: service_role function pending authorization review (reviewed:${!!entry.reviewed}, authClass:${entry.authClass ?? 'null'}). Review it, set an authClass, and add a regression test.`
        )
        continue
      }
      const ev = entry.test ? testEvidence(entry.test) : { exists: false, executable: false, inCiScope: false }
      const testOk = ev.exists && ev.executable && ev.inCiScope
      if (TEST_REQUIRED_CLASSES.has(entry.authClass)) {
        if (!entry.test) errors.push(`${fn.name}: authClass '${entry.authClass}' requires a runtime authorization test but none is referenced.`)
        else if (!ev.exists) errors.push(`${fn.name}: referenced test '${entry.test}' does not exist.`)
        else if (!ev.executable) errors.push(`${fn.name}: referenced test '${entry.test}' has no executable it()/test() + expect() — empty placeholder does not satisfy the gate.`)
        else if (!ev.inCiScope) errors.push(`${fn.name}: referenced test '${entry.test}' is not under src/**/*.test.ts, so 'npm test' will not run it.`)
      } else if (TEST_RECOMMENDED_CLASSES.has(entry.authClass) && !testOk) {
        warnings.push(`${fn.name}: authClass '${entry.authClass}' — a runtime regression test is recommended (follow-up).`)
      }
    }
  }

  // Deficient classes are checked for EVERY function, not only the
  // service_role ones. fetch-stock-prices is the reason: it is
  // serviceRole:false, so when this block lived inside the privileged branch
  // it sailed through with authClass 'none' and neither its remediation nor
  // its allowlist absence was ever checked. A function can have no
  // authorization and no service_role and still be privileged in what it
  // SPENDS -- which is the whole lesson of the public-proxy class.
  for (const fn of functions) {
    const entry = registry[fn.name]
    if (!entry) continue
    if (DEFICIENT_CLASSES.has(entry.authClass)) {
      {
        if (!entry.remediation || !String(entry.remediation).trim()) {
          errors.push(
            `${fn.name}: authClass '${entry.authClass}' means its authorization is KNOWN DEFICIENT, ` +
            `so it must carry a non-empty "remediation" saying what will fix it and what holds it back. ` +
            `Without that this class is just a way to mark a broken function reviewed.`
          )
        }
        if (deployAllowlist && deployAllowlist.includes(fn.name)) {
          errors.push(
            `${fn.name}: authClass '${entry.authClass}' (authorization known deficient) but it IS on the ` +
            `deploy allowlist in .github/workflows/deploy-edge-function.yml. Remove it from the allowlist, ` +
            `or fix the authorization and give it a real class. Shipping a new version of a function that ` +
            `has no caller authorization is the one thing this class exists to prevent.`
          )
        }
        warnings.push(
          `${fn.name}: OUTSTANDING REMEDIATION — authClass '${entry.authClass}'. ` +
          `Deployed and reviewed, authorization deficient, held off the deploy allowlist.`
        )
      }
    }
  }

  for (const name of Object.keys(registry)) {
    if (name.startsWith('$')) continue
    if (!functions.some((f) => f.name === name)) {
      warnings.push(`${name}: in registry but no supabase/functions/${name}/ on disk (stale entry?).`)
    }
  }
  return { errors, warnings }
}

/**
 * A real service-role client needs the secret key; match how a function can
 * reach one.
 *
 * The first two patterns are the env var read directly. The third is the
 * `_shared/secret-key.ts` seam: `requireSecretKey`/`resolveSecretKey` resolve
 * the new `SUPABASE_SECRET_KEYS` dictionary and fall back to the legacy
 * `SUPABASE_SERVICE_ROLE_KEY`, so a function that calls one of them holds a
 * service-role credential while naming no env var of its own. Without this
 * third pattern the guard reads such a function as unprivileged and waves it
 * through -- exactly the blind spot the registry exists to close.
 */
export function sourceUsesServiceRole(src) {
  return /SUPABASE_SERVICE_ROLE_KEY/.test(src)
    || /\bSERVICE_ROLE_KEY\b/.test(src)
    || /\b(?:require|resolve)SecretKey\s*\(/.test(src)
    || /SUPABASE_SECRET_KEYS/.test(src)
}

/** Flag a client built from neither the publishable/anon key nor the service-role env — review how it authorizes. */
export function sourceHasUnrecognizedClient(src) {
  if (!/createClient\s*\(/.test(src)) return false
  const recognized = /requirePublishableKey|resolvePublishableKey|PUBLISHABLE|ANON_KEY|supabaseAnonKey|SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY|requireSecretKey|resolveSecretKey|SUPABASE_SECRET_KEYS/
  return !recognized.test(src)
}

/** Does a test file contain at least one executable test with an assertion? */
export function testIsExecutable(src) {
  return /(?:^|\W)(?:it|test)\s*\(/.test(src) && /\bexpect\s*\(/.test(src)
}

/** vitest 'unit' project include is src/ **.test.ts(x) — only those run under `npm test`. */
export function pathInCiScope(p) {
  return /^src\/.*\.test\.(ts|tsx)$/.test(p.replace(/\\/g, '/'))
}

function discoverFunctions(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
    .map((d) => {
      const idx = join(dir, d.name, 'index.ts')
      const src = existsSync(idx) ? readFileSync(idx, 'utf8') : ''
      return {
        name: d.name,
        usesServiceRole: sourceUsesServiceRole(src),
        unrecognizedClient: sourceHasUnrecognizedClient(src),
        hasIndex: !!src,
      }
    })
    .filter((f) => f.hasIndex)
}

/**
 * The function slugs CI is allowed to deploy, read out of the deploy
 * workflow's `workflow_dispatch` choice allowlist.
 *
 * Parsed from the workflow rather than kept in a second list, because two
 * lists that must agree eventually do not. Returns null if the shape cannot
 * be recognised, and a null allowlist means the allowlist check is skipped
 * rather than silently passing every slug -- a parser that stops matching
 * must not quietly turn the check off, so the caller reports that instead.
 */
export function parseDeployAllowlist(workflowYaml) {
  // The block is:  options:\n          - ai-chat\n          - ...
  const block = workflowYaml.match(/^\s*options:\s*\n((?:\s*-\s*[\w-]+\s*\n)+)/m)
  if (!block) return null
  const slugs = [...block[1].matchAll(/-\s*([\w-]+)/g)].map((m) => m[1])
  return slugs.length ? slugs : null
}

function readDeployAllowlist() {
  const wf = join(ROOT, '.github', 'workflows', 'deploy-edge-function.yml')
  try {
    const list = parseDeployAllowlist(readFileSync(wf, 'utf8'))
    if (!list) {
      console.error(
        '  WARN  could not parse the deploy allowlist from deploy-edge-function.yml; ' +
        'the deficient-class allowlist check is NOT running.',
      )
    }
    return list
  } catch {
    console.error('  WARN  deploy-edge-function.yml not readable; allowlist check NOT running.')
    return null
  }
}

function main() {
  if (!existsSync(REGISTRY)) {
    console.error(`edge-authz-guard: missing ${REGISTRY}`)
    process.exit(1)
  }
  const registry = JSON.parse(readFileSync(REGISTRY, 'utf8')).functions ?? {}
  const functions = discoverFunctions(FUNCTIONS_DIR)
  const testEvidence = (p) => {
    const abs = join(ROOT, p)
    let exists = false
    let src = ''
    try { exists = statSync(abs).isFile(); if (exists) src = readFileSync(abs, 'utf8') } catch { exists = false }
    return { exists, executable: exists && testIsExecutable(src), inCiScope: pathInCiScope(p) }
  }
  const { errors, warnings } = evaluateAuthz(
    functions,
    registry,
    testEvidence,
    readDeployAllowlist(),
  )

  for (const w of warnings) console.error(`  WARN  ${w}`)
  for (const e of errors) console.error(`  ERROR ${e}`)
  console.error(`\nedge-authz-guard: ${functions.length} functions, ${errors.length} error(s), ${warnings.length} warning(s).`)
  process.exit(errors.length > 0 ? 1 : 0)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
