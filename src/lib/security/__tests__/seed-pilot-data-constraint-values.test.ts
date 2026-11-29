import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The seeder writes literal strings into CHECK-constrained columns, and a
 * wrong one is not caught until the insert runs against production.
 *
 * Measured against wfcebeagznzgeuyysbnt on 2026-11-29, THREE of its values
 * were rejected, each of which stopped the run:
 *
 *   trade_queue_items.sharing_visibility  'portfolio'
 *     CHECK (... = ANY (ARRAY['private','team','public']))
 *   organization_memberships.role         'pm' / 'analyst' / 'cio'
 *     CHECK (... = ANY (ARRAY['admin','member','ops','compliance','coverage_admin']))
 *   accepted_trades.source                'trade_lab'
 *     CHECK (... = ANY (ARRAY['inbox','simulation','adhoc']))
 *
 * So this seeder could never have completed against this database, and the
 * first failure came after the three demo auth users had already been
 * created -- an Edge Function is not a transaction.
 *
 * ── Why these assertions read source text ──────────────────────────────
 *
 * Normally the weaker kind of test. Here the handler's `serve` callback
 * cannot be imported and the values are inline literals in row builders,
 * so there is no seam to call.
 *
 * ── Why they are TABLE-AWARE ───────────────────────────────────────────
 *
 * `role` is constrained on organization_memberships but completely free on
 * portfolio_team, where 'pm' / 'analyst' / 'cio' are correct and in use in
 * production. A scan by column name alone would therefore give a false
 * verdict in one direction or the other: either flagging the legitimate
 * portfolio_team values, or passing the rejected membership ones. Each
 * ambiguous column is checked inside the region of its own insert.
 *
 * The constraint arrays are transcribed from pg_constraint on the LIVE
 * project, not from a migration, because migrations do not describe this
 * database.
 */
const SEEDER = resolve(
  __dirname, '../../../../supabase/functions/seed-pilot-data/index.ts',
)
const source = readFileSync(SEEDER, 'utf8')

/** Strip comments so a documented bad value is not read as a written one. */
const code = source
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => l.replace(/\/\/.*$/, ''))
  .join('\n')

/** Values assigned to `key` anywhere in the seeder. */
function assigned(key: string, text: string = code): string[] {
  const found = new Set<string>()
  const re = new RegExp(`\\b${key}:\\s*'([^']*)'`, 'g')
  for (const m of text.matchAll(re)) found.add(m[1])
  return [...found]
}

/**
 * Every slice of code belonging to one table, each running from a
 * `.from('tbl')` to the next `.from(` call, concatenated.
 *
 * ALL occurrences, not the first: the seeder reads
 * organization_memberships in the existing-seats guard BEFORE it writes
 * them, so taking only the first region returned the `.select('user_id')`
 * and found no roles at all -- which made the membership assertion fail on
 * an empty set rather than on a wrong value. A column is checked across
 * every region of its own table and no other table's.
 */
function writeRegion(table: string): string {
  const marker = `from('${table}')`
  const regions: string[] = []
  let at = code.indexOf(marker)
  while (at !== -1) {
    const rest = code.slice(at + marker.length)
    const next = rest.indexOf(".from('")
    regions.push(next === -1 ? rest : rest.slice(0, next))
    at = code.indexOf(marker, at + marker.length)
  }
  return regions.join('\n')
}

/** Columns whose name is unambiguous across every table the seeder writes. */
const UNAMBIGUOUS: Record<string, readonly string[]> = {
  sharing_visibility: ['private', 'team', 'public'],
  urgency: ['low', 'medium', 'high', 'urgent', 'critical'],
  conviction: ['low', 'medium', 'high'],
  time_horizon: ['short', 'medium', 'long'],
  decision_outcome: ['accepted', 'deferred', 'rejected'],
  subject_type: ['idea', 'decision', 'trade', 'unknown'],
  coverage_scope: ['personal', 'org'],
  timeframe_type: ['preset', 'date', 'custom'],
  scope_type: ['asset', 'portfolio', 'general', 'theme'],
  source_type: ['platform', 'uploaded', 'external_link'],
  execution_status: ['not_started', 'in_progress', 'complete', 'cancelled'],
  reconciliation_status: ['pending', 'matched', 'partial', 'deviated', 'unmatched'],
  comment_type: ['note', 'sizing_change', 'execution_update', 'system', 'reflection'],
  onboarding_policy: ['open', 'approval_required', 'invite_only'],
}

describe('the seeder only writes values production accepts', () => {
  for (const [column, allowed] of Object.entries(UNAMBIGUOUS)) {
    it(`${column} is within [${allowed.join(', ')}]`, () => {
      expect(assigned(column).filter((v) => !allowed.includes(v))).toEqual([])
    })
  }

  // ── Ambiguous: same column name, different constraint per table ──

  it('organization_memberships.role is an ORG role, not an investment role', () => {
    const allowed = ['admin', 'member', 'ops', 'compliance', 'coverage_admin']
    const written = assigned('role', writeRegion('organization_memberships'))
    expect(written.length).toBeGreaterThan(0)
    expect(written.filter((v) => !allowed.includes(v))).toEqual([])
  })

  it('portfolio_team.role still carries the INVESTMENT role', () => {
    // Unconstrained in production, and these values are the point of the
    // demo: the seats must be distinguishable as PM vs analyst vs CIO.
    const written = assigned('role', writeRegion('portfolio_team'))
    expect(written).toContain('pm')
    expect(written).toContain('analyst')
  })

  it('accepted_trades.source is a value the Trade Book can read back', () => {
    const allowed = ['inbox', 'simulation', 'adhoc']
    const written = assigned('source')
    expect(written.length).toBeGreaterThan(0)
    expect(written.filter((v) => !allowed.includes(v))).toEqual([])
  })

  // ── The three measured regressions, pinned individually ──

  it("sharing_visibility is 'team', not the rejected 'portfolio'", () => {
    expect(assigned('sharing_visibility')).toContain('team')
    expect(assigned('sharing_visibility')).not.toContain('portfolio')
  })

  it("accepted_trades.source is 'simulation', not the rejected 'trade_lab'", () => {
    expect(assigned('source')).toContain('simulation')
    expect(assigned('source')).not.toContain('trade_lab')
  })

  it('no membership role is one of the rejected investment roles', () => {
    const written = assigned('role', writeRegion('organization_memberships'))
    for (const bad of ['pm', 'analyst', 'cio']) expect(written).not.toContain(bad)
  })

  // ── Anti-vacuity ──

  it('actually read the seeder, so nothing above can pass on an empty file', () => {
    expect(source.length).toBeGreaterThan(5000)
    expect(code).toContain('trade_queue_items')
    expect(assigned('sharing_visibility').length).toBeGreaterThan(0)
    expect(assigned('source').length).toBeGreaterThan(0)
  })

  it('writeRegion really isolates a table, rather than returning everything', () => {
    // If this broke and returned the whole file, the membership-role test
    // would silently start reading portfolio_team's values and pass.
    const region = writeRegion('organization_memberships')
    expect(region.length).toBeGreaterThan(0)
    expect(region.length).toBeLessThan(code.length / 2)
    expect(writeRegion('a_table_that_does_not_exist')).toBe('')
  })
})
