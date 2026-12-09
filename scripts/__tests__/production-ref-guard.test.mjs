/**
 * The staging scripts must refuse the production project.
 *
 * ── What was wrong ────────────────────────────────────────────────────────
 *
 * `seed-staging.mjs` and `apply-migrations-to-staging.mjs` both authenticate
 * from an account-wide `SUPABASE_ACCESS_TOKEN`, falling back to reading it
 * from `.mcp.json`, and neither checked WHICH project it was about to write.
 * Both refused an EMPTY ref and accepted any non-empty one.
 *
 * `apply-migrations-to-staging.mjs` printed "Refusing to default --
 * accidentally pointing this at prod" and then accepted the production ref
 * the instant it was supplied explicitly. `seed-staging.mjs` carried that ref
 * in its own usage block, copy-pasteable, under "For prod (don't do this
 * casually)".
 *
 * So the only thing between a seed run and the live database was the operator
 * reading the right line of a docstring. One production project, real pilot
 * data, no point-in-time recovery.
 *
 * ── What this asserts ────────────────────────────────────────────────────
 *
 * Behaviour, not source text. These call the predicate with each ref and
 * check the verdict, including the two cases a weaker test would miss: that
 * staging is still allowed, and that the override actually works. A guard
 * that refused everything would pass a refusal-only test.
 */
import { describe, it, expect } from 'vitest'
import {
  assessProductionRef,
  PRODUCTION_REF,
  OVERRIDE_VAR,
} from '../lib/production-ref-guard.mjs'

const STAGING_REF = 'pdajkwtrrjcqnjsyvyqt'

describe('the staging scripts refuse the production project', () => {
  it('refuses the production ref', () => {
    const reasons = assessProductionRef(PRODUCTION_REF, 'seed rows', {})
    expect(reasons.length).toBeGreaterThan(0)
    expect(reasons[0]).toContain('REFUSING')
    expect(reasons[0]).toContain(PRODUCTION_REF)
  })

  it('says what the write would have been, so the message is not generic', () => {
    const reasons = assessProductionRef(PRODUCTION_REF, 'replay every migration', {})
    expect(reasons[0]).toContain('replay every migration')
  })

  it('names the override instead of leaving the operator stuck', () => {
    const joined = assessProductionRef(PRODUCTION_REF, 'seed rows', {}).join('\n')
    expect(joined).toContain(OVERRIDE_VAR)
  })

  /*
   * The two that make the test non-vacuous. A guard that refused every ref,
   * or one that refused unconditionally, would pass the three cases above.
   */
  it('ALLOWS the staging ref, which is the whole point of the scripts', () => {
    expect(assessProductionRef(STAGING_REF, 'seed rows', {})).toEqual([])
  })

  it('allows any other non-production ref', () => {
    expect(assessProductionRef('someotherprojectref0', 'seed rows', {})).toEqual([])
  })

  it('allows production when the override is spelled out in full', () => {
    expect(
      assessProductionRef(PRODUCTION_REF, 'seed rows', { [OVERRIDE_VAR]: '1' }),
    ).toEqual([])
  })

  it('does NOT accept a truthy-but-wrong override value', () => {
    for (const value of ['true', 'yes', 'TRUE', '0', '']) {
      expect(
        assessProductionRef(PRODUCTION_REF, 'seed rows', { [OVERRIDE_VAR]: value }),
        `override value ${JSON.stringify(value)} should not unlock production`,
      ).not.toEqual([])
    }
  })

  it('reads the override from the passed env, not the ambient process', () => {
    /* So a variable left set in a shell cannot silently unlock a later run
       that did not ask for it. */
    const before = process.env[OVERRIDE_VAR]
    try {
      process.env[OVERRIDE_VAR] = '1'
      expect(assessProductionRef(PRODUCTION_REF, 'seed rows', {})).not.toEqual([])
    } finally {
      if (before === undefined) delete process.env[OVERRIDE_VAR]
      else process.env[OVERRIDE_VAR] = before
    }
  })
})
