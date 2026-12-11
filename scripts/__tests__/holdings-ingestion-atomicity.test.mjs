/**
 * Holdings ingestion must never leave a snapshot that claims to hold value
 * with no positions behind it.
 *
 * ── The defect ────────────────────────────────────────────────────────────
 *
 * Both writers did:
 *
 *   await ....delete().eq('snapshot_id', snapshot.id)   // UNCHECKED
 *   const { error } = await ....insert(positionRows)
 *
 * The destroy came first and was not atomic with the write. Between the two
 * statements the snapshot holds zero positions, so a failed insert left a
 * snapshot row still advertising `total_positions` and `total_market_value`
 * with nothing behind it, and the previous good upload gone.
 *
 * That is the NORMAL same-date re-run path, not an edge case: the snapshot
 * upsert on `(portfolio_id, snapshot_date)` reuses the existing snapshot id.
 *
 * ── The fix these assert ──────────────────────────────────────────────────
 *
 * `(snapshot_id, symbol)` is unique in production
 * (`portfolio_holdings_positions_snapshot_id_symbol_key`, verified
 * 2026-12-11), so the new state is upserted over the old and the symbols no
 * longer present are pruned afterwards. Still two statements -- PostgREST
 * offers no multi-statement transaction -- but the order is the safe one:
 * a failed write leaves the previous upload, a failed prune leaves a
 * superset. Neither leaves a hole.
 *
 * Source assertions; the reason is given at length in
 * `seed-pilot-teardown.test.mjs`. What is asserted here is ordering and the
 * absence of a destructive-first statement, both properties of the source.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const WRITERS = [
  ['holdings-api', 'supabase/functions/holdings-api/index.ts'],
  ['holdings-sftp-sync', 'supabase/functions/holdings-sftp-sync/index.ts'],
]

/** Comments quote the removed defect verbatim, so they must be stripped. */
const strip = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe.each(WRITERS)('%s writes positions before destroying any', (_name, rel) => {
  const code = () => strip(readFileSync(path.join(REPO, rel), 'utf8'))

  it('upserts on the real unique index rather than inserting', () => {
    const src = code()
    // `(snapshot_id, symbol)` is the unique index that exists. A conflict
    // target naming no index is a 42P10, which is a defect class this
    // repository has hit three times.
    expect(src).toMatch(/onConflict: 'snapshot_id,symbol'/)
  })

  it('the position write precedes the position delete', () => {
    const src = code()
    const write = src.indexOf("onConflict: 'snapshot_id,symbol'")
    const del = src.indexOf('.delete()')

    expect(write).toBeGreaterThan(-1)
    expect(del).toBeGreaterThan(-1)
    // The whole property. Reversed, a failed write empties the snapshot.
    expect(write).toBeLessThan(del)
  })

  it('has no unchecked delete', () => {
    const src = code()
    const unchecked = []
    const pattern = /\.delete\(\)/g
    let match
    while ((match = pattern.exec(src)) !== null) {
      // Look back far enough to clear the whole statement, including the
      // `stale.length > 0 ? await supabase.from(...)` ternary in holdings-api.
      const before = src.slice(Math.max(0, match.index - 260), match.index)
      const destructured = /const \{[^}]*error[^}]*\}\s*=[\s\S]*$/.test(before)
      if (!destructured) unchecked.push(before.slice(-70) + match[0])
    }
    expect(unchecked).toEqual([])
  })

  it('prunes by an explicit list, never a hand-built PostgREST filter', () => {
    const src = code()
    // A symbol is caller-supplied text. Quoting it into `not.in.(...)` by hand
    // is a string-injection seam: a symbol with a quote or comma changes which
    // rows the delete matches.
    expect(src).not.toMatch(/\.not\(\s*'symbol'/)
    expect(src).toMatch(/\.in\('symbol', stale\)/)
  })

  it('computes the stale set from what is stored, not from what it hopes', () => {
    const src = code()
    expect(src).toMatch(/\.select\('symbol'\)/)
    expect(src).toMatch(/filter\(\(s[^)]*\) => !incoming\.has\(s\)\)/)
  })

  it('does not report plain success when the prune failed', () => {
    const src = code()
    // Each writer says it its own way -- 207 in the API, a thrown error that
    // the run log records in the feed -- but neither may stay silent.
    expect(src).toMatch(/status: 207|could not be removed/)
  })

  it('the strip has not eaten the file', () => {
    const raw = readFileSync(path.join(REPO, rel), 'utf8')
    expect(raw).toMatch(/UNCHECKED|not atomic/)
    expect(strip(raw)).not.toMatch(/UNCHECKED/)
    expect(strip(raw).length).toBeGreaterThan(3000)
  })
})

describe('neither writer touches the trade-affected holdings table', () => {
  // The brief's requirement is that ingestion must not overwrite holdings a
  // trade has modified. Established rather than assumed: these functions write
  // `portfolio_holdings_positions` and `portfolio_holdings_snapshots`, the
  // custodian-feed tables. `holdings` -- the table executed trades modify, and
  // whose `price` column is COST not market -- is never written here.
  it.each(WRITERS)('%s never writes `holdings`', (_name, rel) => {
    const src = strip(readFileSync(path.join(REPO, rel), 'utf8'))
    expect(src).not.toMatch(/from\('holdings'\)/)
  })
})
