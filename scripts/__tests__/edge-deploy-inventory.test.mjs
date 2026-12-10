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

function run(m, repoFunctions, opts = {}) {
  return reconcile({
    manifest: m,
    repoFunctions,
    now: NOW,
    sourceExists: opts.sourceExists ?? allPresent,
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
