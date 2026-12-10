/**
 * The Edge-function authorization guard (CLAUDE.md Rule 6) enforces that every
 * function is registered, the service_role flag matches source, service_role
 * functions are reviewed, and user-reachable privileged classes carry a runtime
 * test that (a) exists, (b) contains executable it()/expect() assertions — not an
 * empty placeholder — and (c) lives in the vitest unit scope so `npm test` runs it.
 * These are the decision-core cases, exercised directly.
 *
 * Also asserts the guard is non-vacuous: it FLAGS a deliberately-introduced
 * unregistered service_role function, a service_role/source drift, a missing
 * test, an empty-placeholder test, and a test outside CI scope.
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error — plain .mjs guard, no type decls
import { evaluateAuthz, parseDeployAllowlist, sourceUsesServiceRole, sourceHasUnrecognizedClient, testIsExecutable, pathInCiScope } from '../../../../scripts/edge-authz-guard.mjs'

// A real, runnable test file under src/**/*.test.ts.
const good = () => ({ exists: true, executable: true, inCiScope: true })
const missing = () => ({ exists: false, executable: false, inCiScope: false })
const emptyPlaceholder = () => ({ exists: true, executable: false, inCiScope: true })
const outOfScope = () => ({ exists: true, executable: true, inCiScope: false })

describe('edge-authz guard — decision core', () => {
  it('passes a reviewed platform-admin service_role function with a real, in-scope test', () => {
    const r = evaluateAuthz(
      [{ name: 'seed', usesServiceRole: true }],
      { seed: { serviceRole: true, reviewed: true, authClass: 'platform-admin', test: 'src/x.test.ts' } },
      good,
    )
    expect(r.errors).toEqual([])
  })

  it('FAILS a new unregistered service_role function (regression: privileged fn added without review)', () => {
    const r = evaluateAuthz([{ name: 'rogue', usesServiceRole: true }], {}, good)
    expect(r.errors.some((e: string) => /rogue/.test(e) && /registry/.test(e))).toBe(true)
  })

  it('FAILS a service_role function that is registered but not yet reviewed', () => {
    const r = evaluateAuthz(
      [{ name: 'cron1', usesServiceRole: true }],
      { cron1: { serviceRole: true, reviewed: false, authClass: null, test: null } },
      good,
    )
    expect(r.errors.some((e: string) => /cron1/.test(e) && /pending authorization review/.test(e))).toBe(true)
  })

  it('FAILS when source uses service_role but the registry says it does not (drift)', () => {
    const r = evaluateAuthz(
      [{ name: 'drift', usesServiceRole: true }],
      { drift: { serviceRole: false, reviewed: true, authClass: 'user-jwt' } },
      good,
    )
    expect(r.errors.some((e: string) => /drift/.test(e) && /serviceRole/.test(e))).toBe(true)
  })

  it('FAILS a privileged (platform-admin) class whose referenced test is MISSING', () => {
    const r = evaluateAuthz(
      [{ name: 'seed', usesServiceRole: true }],
      { seed: { serviceRole: true, reviewed: true, authClass: 'platform-admin', test: 'src/missing.test.ts' } },
      missing,
    )
    expect(r.errors.some((e: string) => /seed/.test(e) && /does not exist/.test(e))).toBe(true)
  })

  it('FAILS a privileged class whose test is an EMPTY PLACEHOLDER (exists but no it()/expect())', () => {
    const r = evaluateAuthz(
      [{ name: 'seed', usesServiceRole: true }],
      { seed: { serviceRole: true, reviewed: true, authClass: 'platform-admin', test: 'src/empty.test.ts' } },
      emptyPlaceholder,
    )
    expect(r.errors.some((e: string) => /seed/.test(e) && /empty placeholder/.test(e))).toBe(true)
  })

  it('FAILS a privileged class whose test is outside src/**/*.test.ts (npm test would not run it)', () => {
    const r = evaluateAuthz(
      [{ name: 'seed', usesServiceRole: true }],
      { seed: { serviceRole: true, reviewed: true, authClass: 'user-jwt', test: 'supabase/functions/seed/test.ts' } },
      outOfScope,
    )
    expect(r.errors.some((e: string) => /seed/.test(e) && /npm test/.test(e))).toBe(true)
  })

  it('WARNS (does not error) on an api-key service_role function without a test', () => {
    const r = evaluateAuthz(
      [{ name: 'hk', usesServiceRole: true }],
      { hk: { serviceRole: true, reviewed: true, authClass: 'api-key', test: null } },
      missing,
    )
    expect(r.errors).toEqual([])
    expect(r.warnings.some((w: string) => /hk/.test(w))).toBe(true)
  })

  it('WARNS on a non-service_role function that builds a client with an unrecognized key source', () => {
    const r = evaluateAuthz(
      [{ name: 'odd', usesServiceRole: false, unrecognizedClient: true }],
      { odd: { serviceRole: false, reviewed: true, authClass: 'public-proxy', test: null } },
      missing,
    )
    expect(r.errors).toEqual([])
    expect(r.warnings.some((w: string) => /odd/.test(w) && /unrecognized key source/.test(w))).toBe(true)
  })

  it('does not require a test for non-service_role functions', () => {
    const r = evaluateAuthz(
      [{ name: 'proxy', usesServiceRole: false }],
      { proxy: { serviceRole: false, reviewed: true, authClass: 'public-proxy', test: null } },
      missing,
    )
    expect(r.errors).toEqual([])
  })

  it('sourceUsesServiceRole detects the service-role env var but not the publishable path', () => {
    expect(sourceUsesServiceRole("Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')")).toBe(true)
    expect(sourceUsesServiceRole("createClient(url, requirePublishableKey(req))")).toBe(false)
  })

  it('testIsExecutable rejects an empty placeholder and accepts a real test', () => {
    expect(testIsExecutable('// TODO: write tests')).toBe(false)
    expect(testIsExecutable('describe("x", () => {})')).toBe(false)
    expect(testIsExecutable('it("denies cross-org", () => { expect(x).toBe(1) })')).toBe(true)
  })

  it('pathInCiScope only accepts src/**/*.test.ts(x)', () => {
    expect(pathInCiScope('src/lib/security/__tests__/seed.test.ts')).toBe(true)
    expect(pathInCiScope('supabase/functions/seed/authz.test.ts')).toBe(false)
  })

  it('sourceHasUnrecognizedClient flags a bare createClient but not the publishable helper', () => {
    expect(sourceHasUnrecognizedClient("createClient(url, someMysteryKey)")).toBe(true)
    expect(sourceHasUnrecognizedClient("createClient(url, requirePublishableKey(req))")).toBe(false)
    expect(sourceHasUnrecognizedClient("const x = 1")).toBe(false)
  })
})

/**
 * The deficient classes, added 2026-12-09.
 *
 * Six Edge Functions were found live in production with no source in this
 * repository. That inverted an assumption this guard had baked in — that
 * merge comes before deploy — because for those six, deploy had come first by
 * months and the guard had never seen them.
 *
 * Blocking the merge would have left them running AND unreviewed AND
 * invisible, so a deficient recovered function is allowed to land. What is
 * enforced instead is the pair of things that actually constrain the risk: a
 * written remediation, and absence from the deploy allowlist, so no new
 * version can ship while the authorization is still broken.
 *
 * These tests exist because that is a LOOSENING of the gate, and a loosening
 * with no teeth is how `public-proxy` let an open fetch proxy sit behind a
 * reassuring label for ten months.
 */
describe('edge-authz guard — deficient recovered functions', () => {
  const deficient = (over: Record<string, unknown> = {}) => ({
    serviceRole: true,
    reviewed: true,
    authClass: 'none',
    test: null,
    remediation: 'Add the cron-secret gate before the service_role client.',
    ...over,
  })

  it('lets a deficient function land when it has a remediation and is off the allowlist', () => {
    const r = evaluateAuthz(
      [{ name: 'runner', usesServiceRole: true }],
      { runner: deficient() },
      missing,
      ['ai-chat'],
    )
    expect(r.errors).toEqual([])
  })

  it('still reports it as outstanding, so it cannot go quiet', () => {
    const r = evaluateAuthz(
      [{ name: 'runner', usesServiceRole: true }],
      { runner: deficient() },
      missing,
      ['ai-chat'],
    )
    expect(
      r.warnings.some((w: string) => /runner/.test(w) && /OUTSTANDING REMEDIATION/.test(w)),
    ).toBe(true)
  })

  it('FAILS when a deficient function is on the deploy allowlist', () => {
    // The one thing this class exists to prevent: shipping a new version of a
    // function that has no caller authorization.
    const r = evaluateAuthz(
      [{ name: 'runner', usesServiceRole: true }],
      { runner: deficient() },
      missing,
      ['ai-chat', 'runner'],
    )
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0]).toMatch(/deploy allowlist/)
  })

  it('FAILS when remediation is absent', () => {
    const r = evaluateAuthz(
      [{ name: 'runner', usesServiceRole: true }],
      { runner: deficient({ remediation: undefined }) },
      missing,
      [],
    )
    expect(r.errors.some((e: string) => /remediation/.test(e))).toBe(true)
  })

  it('FAILS when remediation is only whitespace', () => {
    const r = evaluateAuthz(
      [{ name: 'runner', usesServiceRole: true }],
      { runner: deficient({ remediation: '   \n  ' }) },
      missing,
      [],
    )
    expect(r.errors.some((e: string) => /remediation/.test(e))).toBe(true)
  })

  it('applies to a NON service_role deficient function too', () => {
    // fetch-stock-prices is why this is a separate pass. It is
    // serviceRole:false, so while the check lived inside the privileged
    // branch it sailed through with authClass 'none' and neither its
    // remediation nor its allowlist absence was ever looked at.
    const r = evaluateAuthz(
      [{ name: 'prices', usesServiceRole: false }],
      { prices: deficient({ serviceRole: false, remediation: undefined }) },
      missing,
      [],
    )
    expect(r.errors.some((e: string) => /prices/.test(e) && /remediation/.test(e))).toBe(true)
  })

  it('FAILS a non service_role deficient function that is on the allowlist', () => {
    const r = evaluateAuthz(
      [{ name: 'prices', usesServiceRole: false }],
      { prices: deficient({ serviceRole: false }) },
      missing,
      ['prices'],
    )
    expect(r.errors.some((e: string) => /deploy allowlist/.test(e))).toBe(true)
  })

  it('does not demand a runtime test of a deficient class', () => {
    // A test asserting that a function with no authorization correctly denies
    // nobody would be theatre. The remediation is the deliverable.
    const r = evaluateAuthz(
      [{ name: 'runner', usesServiceRole: true }],
      { runner: deficient({ test: null }) },
      missing,
      [],
    )
    expect(r.errors).toEqual([])
  })

  it('skips the allowlist check, rather than passing it, when the allowlist is null', () => {
    // A parser that stops matching the workflow must not silently turn the
    // check off; readDeployAllowlist warns and the core declines to judge.
    const r = evaluateAuthz(
      [{ name: 'runner', usesServiceRole: true }],
      { runner: deficient() },
      missing,
      null,
    )
    expect(r.errors).toEqual([])
  })

  it('leaves the normal classes behaving exactly as before', () => {
    const r = evaluateAuthz(
      [{ name: 'seed', usesServiceRole: true }],
      { seed: { serviceRole: true, reviewed: true, authClass: 'platform-admin', test: null } },
      missing,
      [],
    )
    expect(r.errors.some((e: string) => /requires a runtime authorization test/.test(e))).toBe(true)
  })
})

describe('the deploy allowlist parser reads the real workflow shape', () => {
  it('extracts the slugs from a workflow_dispatch choice block', () => {
    const yaml = [
      'on:',
      '  workflow_dispatch:',
      '    inputs:',
      '      function:',
      '        type: choice',
      '        options:',
      '          - ai-chat',
      '          - calendar-sync',
      '          - yahoo-chart-proxy',
      '      sha:',
      '        required: true',
    ].join('\n')
    expect(parseDeployAllowlist(yaml)).toEqual(['ai-chat', 'calendar-sync', 'yahoo-chart-proxy'])
  })

  it('returns null rather than an empty allowlist when the shape is unrecognised', () => {
    // null means "do not judge"; [] would mean "nothing may deploy", and the
    // two must not be confused — the second would make every deficient
    // function pass the allowlist check for entirely the wrong reason.
    expect(parseDeployAllowlist('on:\n  push:\n    branches: [main]\n')).toBeNull()
    expect(parseDeployAllowlist('')).toBeNull()
  })
})
