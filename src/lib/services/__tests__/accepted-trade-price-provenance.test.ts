/**
 * The committed trade must record where its price came from.
 *
 * ── What this suite is for, and what it cannot do ─────────────────────────
 *
 * `20261211170000_accepted_trade_price_provenance.sql` adds three columns and
 * a CHECK constraint. The migration is NOT APPLIED, and applying it is
 * production DDL that needs explicit approval, so no test here can execute
 * SQL or observe the real table.
 *
 * What it CAN do, and what matters most, is hold the migration and the write
 * path to each other. The failure this guards against is specific and has
 * happened in this repository before: a payload key that no column accepts.
 * PostgREST rejects the whole insert with
 *
 *     PGRST204  Could not find the 'price_basis' column of 'accepted_trades'
 *
 * which, on this path, means a committed trade cannot be written at all. So
 * the rule the suite enforces is an AGREEMENT: every provenance key the
 * insert sends must be a column the migration adds, and vice versa. Drift in
 * either direction fails.
 *
 * The behavioural half -- that the verdict, not the caller's claim, is what
 * gets stored -- is tested against `assessSizingPrice` directly, which needs
 * no database.
 *
 * ── Why source assertions, and how this differs from the ones that lied ───
 *
 * Two tests in this repository have previously passed while asserting a
 * belief about an external system that was false: one pinned
 * `ignoreDuplicates: true` as a safety property when PostgREST does not treat
 * it as one, and a regex matched source text while the feature it described
 * was dead.
 *
 * The distinction is what the assertion is ABOUT. Those encoded a claim about
 * someone else's runtime. These encode a structural fact about two files in
 * this repository -- that a key in one appears as a column in the other --
 * which is exactly the kind of claim source text can settle, and which no
 * amount of runtime testing against an unapplied migration could.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { assessSizingPrice } from '../../market-data/sizing-price'

const SERVICE = resolve(__dirname, '..', 'accepted-trade-service.ts')
const MIGRATION = resolve(
  __dirname,
  '../../../..',
  'supabase/migrations/20261211170000_accepted_trade_price_provenance.sql',
)

const serviceSrc = readFileSync(SERVICE, 'utf8')
const migrationSrc = readFileSync(MIGRATION, 'utf8')

/** The insert payload only, so a key in a comment or a read cannot satisfy it. */
function insertPayload(src: string): string {
  const start = src.indexOf(".from('accepted_trades')\n    .insert({")
  expect(start, 'the createAcceptedTrade insert should be findable').toBeGreaterThan(-1)
  const end = src.indexOf('.select<AcceptedTradeWithJoins[]>', start)
  expect(end, 'the insert should be followed by its select').toBeGreaterThan(start)
  return src.slice(start, end)
}

/**
 * Strip BOTH comment forms, so a column or keyword named only in prose does
 * not count.
 *
 * `/* *\/` blocks were missing, and it bit immediately: documenting the
 * three-valued-logic bug inside the constraint meant the prose said "VALIDATE
 * CONSTRAINT", and the assertion that the migration never validates started
 * failing on an explanation of why it must not. A text assertion that reads
 * comments is measuring the wrong thing twice over.
 */
function strippedSql(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter(line => !line.trimStart().startsWith('--'))
    .join('\n')
}

const PROVENANCE_COLUMNS = ['price_basis', 'price_as_of', 'price_gated'] as const

describe('the migration and the write path agree', () => {
  const payload = insertPayload(serviceSrc)
  const sql = strippedSql(migrationSrc)

  it('is looking at real content, not an empty slice', () => {
    // Without this, every assertion below could pass vacuously on ''.
    expect(payload.length).toBeGreaterThan(400)
    expect(sql.length).toBeGreaterThan(400)
    expect(payload).toContain('price_at_acceptance')
    expect(sql).toContain('alter table public.accepted_trades')
  })

  it.each(PROVENANCE_COLUMNS)('the migration adds %s', column => {
    expect(sql).toMatch(new RegExp(`add column if not exists ${column}\\b`))
  })

  it.each(PROVENANCE_COLUMNS)('the insert sends %s', column => {
    expect(payload).toMatch(new RegExp(`\\b${column}:`))
  })

  it('sends no provenance key the migration does not add', () => {
    // The real failure mode: a fourth key appears in the payload, nobody adds
    // the column, and every committed trade write starts returning PGRST204.
    const keys = [...payload.matchAll(/^\s{6}(price_[a-z_]+):/gm)].map(m => m[1])
    const known = new Set<string>([...PROVENANCE_COLUMNS, 'price_at_acceptance'])
    expect(keys.length).toBeGreaterThanOrEqual(4)
    for (const key of keys) {
      expect(known.has(key), `${key} is sent but no migration adds it`).toBe(true)
    }
  })

  it('guards the missing-basis case against three-valued logic', () => {
    /*
     * ── THE DEFECT THIS SUITE SHIPPED WITH ─────────────────────────────────
     *
     * The constraint accepted the exact row it was written to reject. With a
     * NULL `price_basis`, `price_basis in ('live_quote', ...)` evaluates to
     * NULL rather than false, so the whole expression came out
     * `false or false or false or NULL` = NULL -- and a CHECK constraint
     * PASSES on NULL. A priced, position-moving trade with no provenance went
     * straight in: `INSERT 0 1`.
     *
     * Every assertion in this file passed while that was true, including the
     * `not valid` one just below, because they all read the SQL TEXT. The
     * words were all present. Three-valued logic does not announce itself in
     * source.
     *
     * Found by applying the migration to an isolated PostgreSQL 17.11 cluster
     * and inserting the row -- not by reading it. The behavioural proof lives
     * in `supabase/tests/accepted-trade-price-provenance-constraint.sql`,
     * which is where it belongs, because only a database can answer this.
     *
     * This assertion is a PROXY and is honest about it: the unit lane has no
     * database, so it pins the one clause whose absence produced the bug.
     * It is not evidence that the constraint works. The SQL suite is.
     */
    expect(sql).toMatch(/price_basis\s+is\s+not\s+null\s+and\s+price_basis\s+in\s*\(/i)
  })

  it('leaves the existing rows alone', () => {
    // 52 priced trades have unknown provenance. Validating the constraint
    // would need either a backfilled lie or a deleted trade.
    //
    // `not valid` was ALSO doing nothing until the guard above landed:
    // `VALIDATE CONSTRAINT` succeeded against a table holding a
    // provenance-less row, because that row evaluated to NULL too. Measured
    // on the isolated cluster: before the fix `ALTER TABLE`, after it
    // "check constraint ... is violated by some row". So this assertion is
    // only meaningful in company with the one above.
    expect(sql).toMatch(/not valid/)
    expect(sql).not.toMatch(/validate constraint/i)
    // And nothing may invent a basis for them.
    expect(sql).not.toMatch(/update\s+public\.accepted_trades/i)
    expect(sql).not.toMatch(/default\s+'(live_quote|stored_close|book_mark)'/i)
  })

  it('changes no policy or grant', () => {
    for (const forbidden of [/create policy/i, /alter policy/i, /drop policy/i, /\bgrant\b/i]) {
      expect(sql).not.toMatch(forbidden)
    }
  })

  it('exempts exactly the shapes the application gate passes through', () => {
    // If the constraint were stricter than the gate it would reject writes the
    // application allows, and a decision would be lost because it could not
    // be priced -- the thing the service is built to prevent.
    expect(sql).toMatch(/price_at_acceptance is null/)
    expect(sql).toMatch(/price_at_acceptance <= 0/)
    expect(sql).toMatch(/target_shares is null and delta_shares is null/)
  })

  it('requires a date for every basis except a book mark', () => {
    expect(sql).toMatch(/price_basis = 'book_mark' or price_as_of is not null/)
    expect(sql).toMatch(/price_basis <> 'book_mark' or \(price_as_of is null/)
  })
})

describe('the verdict is what gets stored, not the caller claim', () => {
  it('a book mark is undated and gated, whatever date the caller passed', () => {
    // This is the whole reason the payload prefers the verdict. Passing the
    // snapshot date through is the defect that made a book traded once read
    // fresh while an untouched one warned.
    const verdict = assessSizingPrice(
      { price: 228.5, basis: 'book_mark', asOf: '2026-12-11' },
      { allowStaleBasis: true },
    )
    expect(verdict.usable).toBe(true)
    expect(verdict.gated).toBe(true)
    expect(verdict.basis).toBe('book_mark')
  })

  it('the payload nulls a book mark date rather than trusting asOf', () => {
    const payload = insertPayload(serviceSrc)
    // The ternary must be on price_as_of specifically.
    expect(payload).toMatch(
      /price_as_of:[\s\S]{0,160}priceVerdict\?\.basis === 'book_mark'[\s\S]{0,40}\?\s*null/,
    )
  })

  it('records null, not false, when the gate formed no opinion', () => {
    // `false` would claim the price was checked and found fresh. It was not
    // checked at all: the trade moves no position, or has no usable price.
    const payload = insertPayload(serviceSrc)
    expect(payload).toMatch(/price_gated: priceVerdict \? priceVerdict\.gated : null/)
  })

  it('an unsourced price is refused outright, so is never stored as null basis', () => {
    const verdict = assessSizingPrice({ price: 100, basis: null, asOf: '2026-12-11' }, {})
    expect(verdict.usable).toBe(false)
    expect(verdict.code).toBe('unsourced')
  })

  it('a dated stored close carries its date through', () => {
    const verdict = assessSizingPrice(
      { price: 101.25, basis: 'stored_close', asOf: new Date().toISOString().slice(0, 10) },
      {},
    )
    expect(verdict.usable).toBe(true)
    expect(verdict.basis).toBe('stored_close')
    expect(verdict.asOf).not.toBeNull()
  })
})
