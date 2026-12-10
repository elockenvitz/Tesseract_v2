import { describe, it, expect } from 'vitest'
import { reconcile } from '../edge-deploy-inventory.mjs'

/**
 * The gate exists because production ran 16 Edge Functions while the repo held
 * 14, and nothing anywhere would ever have noticed. These tests hold it to the
 * one promise that matters: it must FAIL when a live function has no reviewable
 * source, and it must fail for each distinct way that can happen.
 *
 * Every test asserts a failure MESSAGE as well as the count, because a gate
 * that fails for the wrong reason is just as misleading as one that passes.
 */

const CAPTURED = '2026-12-09T00:00:00Z'
const NOW = Date.parse('2026-12-10T00:00:00Z') // one day after capture

function manifest(functions, over = {}) {
  return { captured_at: CAPTURED, max_age_days: 90, project_ref: 'test', functions, ...over }
}

const inGit = (slug) => ({
  slug,
  status: 'deployed_in_git',
  repo_path: `supabase/functions/${slug}`,
  verify_jwt: true,
})
const repoOnly = (slug) => ({
  slug,
  status: 'repo_only_undeployed',
  repo_path: `supabase/functions/${slug}`,
})

/** Default: every source is present on disk. */
const allPresent = () => true

/**
 * Default liveSlugs: exactly what the manifest says is deployed.
 *
 * That is, "the production capture agrees with the inventory", which is the
 * state a clean repository is in. Tests that care about check 6 pass
 * `liveSlugs` explicitly so the two disagree.
 *
 * Deliberately NOT null. null means the capture could not be read, which
 * reconcile() treats as a failure, so omitting this would have turned every
 * passing test in this file red for a reason unrelated to what it tests.
 */
const DEPLOYED = new Set([
  'deployed_in_git',
  'deployed_source_recovered',
  'deployed_source_missing',
])

function liveFromManifest(m) {
  const fns = Array.isArray(m?.functions) ? m.functions : []
  return fns
    .filter((f) => DEPLOYED.has(f.status))
    .map((f) => f.slug)
    .filter(Boolean)
    .sort()
}

function run(m, repoFunctions, opts = {}) {
  return reconcile({
    manifest: m,
    repoFunctions,
    now: NOW,
    sourceExists: opts.sourceExists ?? allPresent,
    liveSlugs: 'liveSlugs' in opts ? opts.liveSlugs : liveFromManifest(m),
  })
}

describe('a clean inventory passes', () => {
  it('accepts deployed-with-source plus classified repo-only functions', () => {
    const r = run(manifest([inGit('ai-chat'), repoOnly('attention')]), ['ai-chat', 'attention'])
    expect(r.failures).toEqual([])
  })

  it('counts the states separately', () => {
    const r = run(
      manifest([
        inGit('ai-chat'),
        { ...inGit('sso-token-exchange'), status: 'deployed_source_recovered', verify_jwt: false },
        repoOnly('attention'),
      ]),
      ['ai-chat', 'sso-token-exchange', 'attention'],
    )
    expect(r.counts).toMatchObject({
      deployed: 2,
      in_git: 1,
      recovered: 1,
      missing_source: 0,
      repo_only: 1,
      unauthenticated: 1,
    })
  })
})

describe('the blind spot that actually happened', () => {
  it('FAILS when a repo function is absent from the manifest', () => {
    // This is the reverse view of the original defect: something exists that
    // nobody classified, so nobody asked whether it was running.
    const r = run(manifest([inGit('ai-chat')]), ['ai-chat', 'mystery-function'])
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toContain('mystery-function')
    expect(r.failures[0]).toContain('absent from')
  })

  it('FAILS on status deployed_source_missing, which is the defect named', () => {
    const r = run(
      manifest([{ ...inGit('ghost'), status: 'deployed_source_missing' }]),
      ['ghost'],
    )
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toContain('DEPLOYED with no source')
  })

  it('FAILS when a deployed function is in the manifest but its source is gone', () => {
    const r = run(manifest([inGit('ai-chat')]), [], {
      sourceExists: () => false,
    })
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toContain('does not exist in the repository')
  })

  it('does NOT require source on disk for a repo_only_undeployed entry it also lists', () => {
    // repo_only means the repo has it; if the directory vanished the repo-side
    // loop simply stops reporting it. That is not this gate's business, and
    // inventing a failure here would train people to ignore it.
    const r = run(manifest([repoOnly('attention')]), [], { sourceExists: () => false })
    expect(r.failures).toEqual([])
  })
})

describe('freshness, because an old capture cannot speak for a new deployment', () => {
  it('FAILS when the capture is older than max_age_days', () => {
    const r = reconcile({
      manifest: manifest([inGit('ai-chat')], { max_age_days: 30 }),
      repoFunctions: ['ai-chat'],
      now: Date.parse('2026-12-09T00:00:00Z') + 31 * 86_400_000,
      sourceExists: allPresent,
      // Calls reconcile directly, so the capture has to be supplied here.
      // Left out, liveSlugs defaults to null and check 6 adds a second,
      // unrelated failure.
      liveSlugs: ['ai-chat'],
    })
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toContain('31 days old')
  })

  it('warns, without failing, past half the limit', () => {
    const r = reconcile({
      manifest: manifest([inGit('ai-chat')], { max_age_days: 30 }),
      repoFunctions: ['ai-chat'],
      now: Date.parse('2026-12-09T00:00:00Z') + 20 * 86_400_000,
      sourceExists: allPresent,
      liveSlugs: ['ai-chat'],
    })
    expect(r.failures).toEqual([])
    expect(r.warnings[0]).toContain('20 days old')
  })

  it('FAILS on an unparseable captured_at rather than treating it as fresh', () => {
    const r = run(manifest([inGit('ai-chat')], { captured_at: 'sometime' }), ['ai-chat'])
    expect(r.failures.some((f) => f.includes('unparseable'))).toBe(true)
  })

  it('FAILS on a missing captured_at', () => {
    const r = run(manifest([inGit('ai-chat')], { captured_at: undefined }), ['ai-chat'])
    expect(r.failures.some((f) => f.includes('captured_at'))).toBe(true)
  })
})

describe('the manifest cannot quietly lie about itself', () => {
  it('FAILS on an unknown status rather than ignoring the entry', () => {
    const r = run(manifest([{ ...inGit('x'), status: 'probably_fine' }]), ['x'])
    expect(r.failures.some((f) => f.includes('unknown status'))).toBe(true)
  })

  it('FAILS on a duplicate slug', () => {
    const r = run(manifest([inGit('ai-chat'), inGit('ai-chat')]), ['ai-chat'])
    expect(r.failures.some((f) => f.includes('duplicate'))).toBe(true)
  })

  it('FAILS when repo_path does not match the slug', () => {
    // A mismatched path is how an entry ends up validating a different
    // directory than the one it names.
    const r = run(
      manifest([{ ...inGit('ai-chat'), repo_path: 'supabase/functions/something-else' }]),
      ['ai-chat'],
    )
    expect(r.failures.some((f) => f.includes('repo_path'))).toBe(true)
  })

  it('FAILS on an entry with no slug', () => {
    const r = run(manifest([{ status: 'deployed_in_git' }]), [])
    expect(r.failures.some((f) => f.includes('no slug'))).toBe(true)
  })

  it('FAILS, rather than passing, on a manifest with no functions array', () => {
    const r = reconcile({ manifest: { captured_at: CAPTURED }, repoFunctions: [], now: NOW, sourceExists: allPresent })
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toContain('no `functions` array')
  })

  it('FAILS on a null manifest instead of throwing', () => {
    const r = reconcile({ manifest: null, repoFunctions: [], now: NOW, sourceExists: allPresent })
    expect(r.failures).toHaveLength(1)
  })
})

describe('an empty inventory is not a pass', () => {
  it('reports every repo function when the manifest lists none', () => {
    // The vacuous-pass shape: a manifest that covers nothing would otherwise
    // sail through. It must flag all 3.
    const r = run(manifest([]), ['a', 'b', 'c'])
    expect(r.failures).toHaveLength(3)
  })
})

describe('check 6: a function LIVE in production but absent from the manifest', () => {
  /**
   * This is the blind spot the gate was built for, and until 2026-12-10 the
   * gate could not see it.
   *
   * Checks 1 to 3 reason from the manifest's own list -- they verify that what
   * the manifest CLAIMS is deployed has source. Check 2 reasons from the repo
   * tree. A function running in production and present in NEITHER place was
   * invisible to all of them, which is exactly what the six recovered
   * functions were for months.
   *
   * The old argument was that staleness covered it: a new deployment makes the
   * capture old, the capture fails, a human refreshing it spots the new slug.
   * Indirect, dependent on someone noticing, and silent for up to 90 days.
   */
  it('FAILS when the capture lists a slug the manifest does not', () => {
    const m = manifest([inGit('known')])
    const r = run(m, ['known'], { liveSlugs: ['known', 'ghost-runner'] })
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toMatch(/ghost-runner/)
    expect(r.failures[0]).toMatch(/DEPLOYED in production but absent/)
  })

  it('names EVERY uninventoried function, not just the first', () => {
    const m = manifest([inGit('known')])
    const r = run(m, ['known'], { liveSlugs: ['known', 'ghost-a', 'ghost-b'] })
    expect(r.failures).toHaveLength(2)
    expect(r.failures.join('\n')).toMatch(/ghost-a/)
    expect(r.failures.join('\n')).toMatch(/ghost-b/)
  })

  it('passes when the capture and the manifest agree', () => {
    const m = manifest([inGit('a'), inGit('b')])
    expect(run(m, ['a', 'b'], { liveSlugs: ['a', 'b'] }).failures).toHaveLength(0)
  })

  it('does NOT complain about a repo_only_undeployed function missing from the capture', () => {
    // An undeployed function is not a defect. The capture is the list of what
    // is RUNNING, so a prepared-but-unshipped function is correctly absent
    // from it and this check must stay quiet.
    const m = manifest([inGit('live'), repoOnly('prepared')])
    const r = run(m, ['live', 'prepared'], { liveSlugs: ['live'] })
    expect(r.failures).toHaveLength(0)
  })

  it('FAILS, rather than silently skipping, when the capture cannot be read', () => {
    // Written as a warning first. The injection run then exited 0, which means
    // a corrupted capture would have disabled check 6 while CI stayed green --
    // the precise vacuity this check exists to close. The capture is a
    // committed file, so there is no legitimate reason for it to be absent.
    const m = manifest([inGit('a')])
    const r = run(m, ['a'], { liveSlugs: null })
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toMatch(/CANNOT RUN without it/)
  })

  it('FAILS on a capture that lists zero functions while the manifest claims some are live', () => {
    // The contradiction is the signal. The manifest says one is deployed, the
    // capture says none are; one of them is wrong and neither can be trusted
    // until that is resolved.
    const m = manifest([inGit('a')])
    const r = run(m, ['a'], { liveSlugs: [] })
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toMatch(/ZERO deployed functions/)
    expect(r.failures[0]).toMatch(/claims 1 are deployed/)
  })

  it('does NOT fail on an empty capture that AGREES with an empty manifest', () => {
    // My first version failed on any empty capture, and it broke four existing
    // tests whose manifests legitimately list nothing deployed. The rule was
    // standing in for "the capture looks broken" and catching "there is
    // genuinely nothing deployed" too. A project with no deployed functions
    // has a correctly empty capture.
    const m = manifest([repoOnly('prepared')])
    const r = run(m, ['prepared'], { liveSlugs: [] })
    expect(r.failures).toHaveLength(0)
  })

  it('distinguishes the two empty-ish inputs, because they mean different things', () => {
    const m = manifest([inGit('a')])
    const unreadable = run(m, ['a'], { liveSlugs: null }).failures[0]
    const empty = run(m, ['a'], { liveSlugs: [] }).failures[0]
    expect(unreadable).not.toEqual(empty)
    // "could not run" vs "ran, and the capture contradicts the manifest".
    expect(unreadable).toMatch(/CANNOT RUN/)
    expect(empty).toMatch(/One of the two is wrong/)
  })
})
