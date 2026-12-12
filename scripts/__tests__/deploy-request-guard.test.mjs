/**
 * The staging target must not be a route to production.
 *
 * Every assertion here is a request that must FAIL to resolve. A guard that
 * stops guarding looks exactly like a repository where nobody ever picks the
 * wrong dropdown, so the refusals are the subject, not the happy path.
 *
 * The allowlist is compared against the workflow's own `choice` options
 * rather than restated, so the two files cannot drift apart silently.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { parse as parseYaml } from 'yaml'
import { describe, expect, it } from 'vitest'

import {
  REFS,
  ALLOWLIST,
  ENVIRONMENTS,
  resolveDeployRequest,
} from '../deploy-request-guard.mjs'

const PROD = 'wfcebeagznzgeuyysbnt'
const STAGING = 'pdajkwtrrjcqnjsyvyqt'
const SHA = 'a'.repeat(40)

/** A request that resolves, so each refusal below is tested in isolation. */
const good = (over = {}) => ({
  environment: 'staging', fn: 'ai-chat', sha: SHA, confirm: STAGING, ...over,
})

const WORKFLOW_PATH = path.join(process.cwd(), '.github', 'workflows', 'deploy-edge-function.yml')
const workflow = () => readFileSync(WORKFLOW_PATH, 'utf8')

/*
 * Parsed, not sliced. The first version of these assertions matched raw text
 * and all three failed against a CORRECT workflow: the first `options:` block
 * now belongs to the `environment` input, and the long header comment
 * mentions `npm run deploy:fn:prod`, so a text window picked up prose. A test
 * that reports a working subject as broken is as useless as one that reports
 * a broken subject as working.
 */
const parsed = () => parseYaml(workflow())
const steps = () => parsed().jobs.deploy.steps
const stepRunning = (needle) =>
  steps().find(s => typeof s.run === 'string' && s.run.includes(needle))

describe('the two refs are pinned', () => {
  it('maps exactly staging and prod, and nothing else', () => {
    expect(Object.keys(REFS).sort()).toEqual(['prod', 'staging'])
  })

  it('carries the refs verified against the Management API', () => {
    expect(REFS.prod).toBe(PROD)
    expect(REFS.staging).toBe(STAGING)
  })

  it('offers staging FIRST, so an unread dropdown preselects the safe target', () => {
    // A GitHub `choice` input preselects its first option. Reordering these
    // changes which project a careless run ships to.
    expect(ENVIRONMENTS[0]).toBe('staging')
  })
})

describe('a missing or unknown environment is refused, never defaulted', () => {
  for (const bad of [undefined, '', 'production', 'stage', 'dev', 'PROD', 'Prod', PROD]) {
    it(`refuses ${JSON.stringify(bad)} and resolves no ref`, () => {
      const r = resolveDeployRequest(good({ environment: bad }))
      expect(r.ok).toBe(false)
      expect(r.ref).toBeUndefined()
    })
  }

  it('names both environments in the refusal, so the next person does not guess', () => {
    const r = resolveDeployRequest(good({ environment: undefined }))
    expect(r.error).toContain('staging')
    expect(r.error).toContain('prod')
    expect(r.error).toContain('no default')
  })
})

describe('the typed confirmation must match the environment that was chosen', () => {
  it('REFUSES the production ref typed on a staging run, and says so by name', () => {
    // The whole accident, in one assertion.
    const r = resolveDeployRequest(good({ environment: 'staging', confirm: PROD }))
    expect(r.ok).toBe(false)
    expect(r.ref).toBeUndefined()
    expect(r.error).toContain('PRODUCTION ref')
    expect(r.error).toContain('Nothing was deployed')
  })

  it('REFUSES the staging ref typed on a prod run, so the mistake is symmetric', () => {
    const r = resolveDeployRequest(good({ environment: 'prod', confirm: STAGING }))
    expect(r.ok).toBe(false)
    expect(r.ref).toBeUndefined()
    expect(r.error).toContain('STAGING ref')
  })

  it('refuses an empty confirmation', () => {
    expect(resolveDeployRequest(good({ confirm: '' })).ok).toBe(false)
  })

  it('refuses a near-miss ref', () => {
    expect(resolveDeployRequest(good({ confirm: STAGING.slice(0, -1) })).ok).toBe(false)
    expect(resolveDeployRequest(good({ confirm: STAGING.toUpperCase() })).ok).toBe(false)
  })
})

describe('the function must be on the reviewed allowlist', () => {
  it('matches the workflow function options exactly, so the two cannot drift', () => {
    expect(parsed().on.workflow_dispatch.inputs.function.options).toEqual([...ALLOWLIST])
  })

  for (const bad of ['org-deletion-runner', 'export-jobs-runner', 'article-extract',
                     'fetch-stock-prices', 'calendar-oauth-callback', 'sso-token-exchange']) {
    it(`refuses ${bad}, which the authz registry holds off the allowlist`, () => {
      const r = resolveDeployRequest(good({ fn: bad }))
      expect(r.ok).toBe(false)
      expect(r.ref).toBeUndefined()
    })
  }

  it('refuses a missing function', () => {
    expect(resolveDeployRequest(good({ fn: undefined })).ok).toBe(false)
  })
})

describe('the commit must be a full SHA', () => {
  for (const bad of [undefined, '', 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40), 'main', `${'a'.repeat(39)}g`]) {
    it(`refuses ${JSON.stringify(bad)}`, () => {
      expect(resolveDeployRequest(good({ sha: bad })).ok).toBe(false)
    })
  }
})

describe('a well-formed request resolves to the chosen project and nothing else', () => {
  it('sends a staging request to the staging ref', () => {
    const r = resolveDeployRequest(good())
    expect(r.ok).toBe(true)
    expect(r.ref).toBe(STAGING)
    expect(r.ref).not.toBe(PROD)
    expect(r.npmScript).toBe('deploy:fn:staging')
  })

  it('sends a prod request to the production ref', () => {
    const r = resolveDeployRequest(good({ environment: 'prod', confirm: PROD }))
    expect(r.ok).toBe(true)
    expect(r.ref).toBe(PROD)
    expect(r.npmScript).toBe('deploy:fn:prod')
  })

  it('resolves every allowlisted function for staging', () => {
    for (const fn of ALLOWLIST) {
      const r = resolveDeployRequest(good({ fn }))
      expect(r.ok, `${fn} should resolve`).toBe(true)
      expect(r.ref).toBe(STAGING)
    }
  })
})

describe('the workflow wires the two targets as mutually exclusive steps', () => {
  /*
   * Asserted against the workflow text because this part is YAML control
   * flow, which no unit test can execute. It is deliberately narrow: that
   * each deploy command exists and is reachable only for its own
   * environment. The behaviour that CAN be executed is tested above.
   */
  it('runs two separate deploy commands, not one parameterised one', () => {
    expect(stepRunning('npm run deploy:fn:prod --'), 'prod deploy step').toBeTruthy()
    expect(stepRunning('npm run deploy:fn:staging --'), 'staging deploy step').toBeTruthy()
    // A parameterised target would make the project a string substitution.
    for (const s of steps()) {
      expect(typeof s.run === 'string' ? s.run : '').not.toMatch(/npm run deploy:fn:[^ps]/)
    }
  })

  it('gates each deploy step on its own environment, and nothing else', () => {
    expect(stepRunning('npm run deploy:fn:prod --').if).toBe("inputs.environment == 'prod'")
    expect(stepRunning('npm run deploy:fn:staging --').if).toBe("inputs.environment == 'staging'")
  })

  it('leaves no deploy step ungated, so neither can fall through', () => {
    for (const s of steps().filter(s => typeof s.run === 'string' && s.run.includes('npm run deploy:fn:'))) {
      expect(s.if, `${s.name} has no if:`).toBeTruthy()
    }
  })

  it('keeps the required-reviewers check mandatory for prod and absent for staging', () => {
    const gate = steps().find(s => typeof s.run === 'string' && s.run.includes('required_reviewers'))
    expect(gate, 'the reviewer gate step is gone').toBeTruthy()
    expect(gate.if).toBe("inputs.environment == 'prod'")
  })

  it('routes the job to a different GitHub environment per target', () => {
    const env = parsed().jobs.deploy.environment
    expect(env).toContain("inputs.environment == 'prod'")
    expect(env).toContain('production')
    expect(env).toContain('staging')
  })

  it('still answers the CLI prompt in advance on both paths', () => {
    const deploySteps = steps().filter(s => typeof s.run === 'string' && s.run.includes('npm run deploy:fn:'))
    expect(deploySteps).toHaveLength(2)
    for (const s of deploySteps) {
      // Skip comment lines: the prod step's own comment explains why a person
      // running `npm run deploy:fn:prod` by hand should still be prompted.
      const line = s.run.split(/\r?\n/)
        .filter(l => !l.trim().startsWith('#'))
        .find(l => l.includes('npm run deploy:fn:'))
      expect(line, s.name).toBeTruthy()
      expect(line, s.name).toContain('--yes')
    }
  })
})
