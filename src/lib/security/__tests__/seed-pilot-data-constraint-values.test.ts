import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The seeder writes literal strings into CHECK-constrained columns, and a
 * wrong one is not caught until the insert runs against production.
 *
 * Measured 2026-11-29 against wfcebeagznzgeuyysbnt: the seeder wrote
 * `sharing_visibility: 'portfolio'`, but
 *
 *   trade_queue_items_visibility_check
 *     CHECK (sharing_visibility = ANY (ARRAY['private','team','public']))
 *
 * so every run died with
 *
 *   new row for relation "trade_queue_items" violates check constraint
 *   "trade_queue_items_visibility_check"
 *
 * after having already created the three demo auth users -- an Edge
 * Function is not a transaction, so the seats survived and the next run
 * could not start either.
 *
 * These assertions are deliberately about the SOURCE TEXT, which is
 * normally the weaker kind of test. The reason is that the handler's
 * `serve` callback cannot be imported and the values are inline literals
 * in the row builders, so there is no seam to call. The constraint arrays
 * below are transcribed from the live catalogue, not from a migration,
 * because migrations do not describe this database.
 *
 * This catches a regression to a value production rejects. It cannot catch
 * a NEW constrained column being added -- for that, re-run the catalogue
 * query in the commit message.
 */
const SEEDER = resolve(
  __dirname, '../../../../supabase/functions/seed-pilot-data/index.ts',
)

/** Transcribed from pg_constraint on the live project, 2026-11-29. */
const LIVE_CONSTRAINTS: Record<string, readonly string[]> = {
  sharing_visibility: ['private', 'team', 'public'],
  urgency: ['low', 'medium', 'high', 'urgent'],
  conviction: ['low', 'medium', 'high'],
  time_horizon: ['short', 'medium', 'long'],
  decision_outcome: ['accepted', 'deferred', 'rejected'],
  subject_type: ['idea', 'decision', 'trade', 'unknown'],
  coverage_scope: ['personal', 'org'],
  timeframe_type: ['preset', 'date', 'custom'],
  scope_type: ['asset', 'portfolio', 'general', 'theme'],
  source_type: ['platform', 'uploaded', 'external_link'],
}

const source = readFileSync(SEEDER, 'utf8')

/** Every `key: 'value'` the seeder assigns, ignoring commented-out lines. */
function assignedValues(key: string): string[] {
  const found = new Set<string>()
  for (const line of source.split('\n')) {
    const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '')
    const m = code.match(new RegExp(`\\b${key}:\\s*'([^']*)'`))
    if (m) found.add(m[1])
  }
  return [...found]
}

describe('the seeder only writes values production accepts', () => {
  for (const [column, allowed] of Object.entries(LIVE_CONSTRAINTS)) {
    it(`${column}: every written value is in [${allowed.join(', ')}]`, () => {
      const written = assignedValues(column)
      const rejected = written.filter((v) => !allowed.includes(v))
      expect(rejected).toEqual([])
    })
  }

  it("sharing_visibility is 'team', the value that replaced the rejected 'portfolio'", () => {
    const written = assignedValues('sharing_visibility')
    expect(written).toContain('team')
    expect(written).not.toContain('portfolio')
  })

  it('actually reads the seeder, so the suite cannot pass on an empty file', () => {
    // Without this, a moved or renamed seeder would make every assertion
    // above vacuously true: no text, no violations.
    expect(source.length).toBeGreaterThan(5000)
    expect(source).toContain('trade_queue_items')
    expect(assignedValues('sharing_visibility').length).toBeGreaterThan(0)
  })
})
