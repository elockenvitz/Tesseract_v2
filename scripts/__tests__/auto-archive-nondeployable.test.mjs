/**
 * `auto-archive` is preserved, not deployable. These assert that the state is
 * enforced rather than described in a comment.
 *
 * Why it is nondeployable, measured against production 2026-12-11: the
 * `trade_queue_items` UPDATE is checked and throws, the `audit_events` inserts
 * that follow are unchecked, and both of those fail on every row -- `org_id`
 * is `uuid` and receives the string `'default-org'` (22P02), and `checksum` is
 * `text NOT NULL` with no default and is never supplied (23502). Deployed, it
 * would archive live rows and record nothing.
 *
 * Source assertions, for the reason given at length in
 * `seed-pilot-teardown.test.mjs`: the function is Deno with `https://`
 * imports and there is no Deno toolchain here. What is asserted is structural
 * -- a gate exists, and it precedes the privileged client by source position.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => readFileSync(path.join(REPO, rel), 'utf8')

const FN = 'supabase/functions/auto-archive/index.ts'
const DEPLOY_WORKFLOW = '.github/workflows/deploy-edge-function.yml'

describe('auto-archive cannot be deployed by CI', () => {
  it('is absent from the deploy workflow allowlist', () => {
    const wf = read(DEPLOY_WORKFLOW)
    // The allowlist is the `options:` list under the `function` input. An entry
    // here is what makes `gh workflow run -f function=...` accept a name.
    const optionsBlock = wf.slice(wf.indexOf('options:'), wf.indexOf('sha:'))
    expect(optionsBlock).not.toMatch(/auto-archive/)
  })

  it('the allowlist check is reading a real allowlist', () => {
    // Non-vacuity: if the slice were empty or the block moved, the assertion
    // above would pass against nothing. A name known to be allowed must be in
    // it.
    const wf = read(DEPLOY_WORKFLOW)
    const optionsBlock = wf.slice(wf.indexOf('options:'), wf.indexOf('sha:'))
    expect(optionsBlock).toMatch(/yahoo-chart-proxy/)
    expect(optionsBlock.length).toBeGreaterThan(80)
  })
})

describe('auto-archive fails closed if it is deployed anyway', () => {
  it('refuses unless AUTO_ARCHIVE_ENABLED is exactly "true"', () => {
    const src = read(FN)
    expect(src).toMatch(/Deno\.env\.get\('AUTO_ARCHIVE_ENABLED'\) !== 'true'/)
    expect(src).toMatch(/status: 503/)
  })

  it('the gate precedes the service_role client', () => {
    const src = read(FN)
    const gate = src.indexOf("AUTO_ARCHIVE_ENABLED")
    const key = src.indexOf('SUPABASE_SERVICE_ROLE_KEY')
    const client = src.indexOf('createClient(supabaseUrl')

    expect(gate).toBeGreaterThan(-1)
    expect(key).toBeGreaterThan(gate)
    expect(client).toBeGreaterThan(gate)
  })

  it('the gate also precedes the automation secret read', () => {
    const src = read(FN)
    // A disabled function should not evaluate a secret at all.
    expect(src.indexOf('AUTO_ARCHIVE_ENABLED')).toBeLessThan(
      src.indexOf("Deno.env.get('AUTOMATION_SECRET')"),
    )
  })

  it('says why it is off, in the response rather than only in a comment', () => {
    const src = read(FN)
    const body = src.slice(src.indexOf('AUTO_ARCHIVE_ENABLED'), src.indexOf('Authorize before any'))
    expect(body).toMatch(/audit/i)
    expect(body).toMatch(/checksum/)
  })
})

describe('the reason it is preserved rather than deleted stays recorded', () => {
  it('names both live tables it would touch', () => {
    const src = read(FN)
    // Deleting it would be wrong: two of its three targets hold real data.
    expect(src).toMatch(/trade_queue_items/)
    expect(src).toMatch(/audit_events/)
  })

  it('points at the migration that already fixed this exact defect', () => {
    expect(read(FN)).toMatch(/20260418000000_fix_morph_session_audit\.sql/)
  })
})
