/**
 * ── What broke, and what this suite is for ────────────────────────────────
 *
 * Migration 20261203020000 replaced `price_history_cache`'s
 * `UNIQUE (symbol, date)` with
 *
 *   create unique index price_history_cache_symbol_date_basis_key
 *     on price_history_cache (symbol, date, coalesce(price_basis, 'unknown'))
 *
 * That is the right constraint. It is also impossible to name as a PostgREST
 * conflict target: `on_conflict` takes column NAMES, and Postgres refuses to
 * infer an index whose third key is an EXPRESSION from a bare column list. So
 * both writers of the table started returning
 *
 *   42P10  there is no unique or exclusion constraint matching the
 *          ON CONFLICT specification
 *
 * Measured on production 2026-12-10: the nightly job failed on every run from
 * 2026-12-08, the newest bar in the table was dated 2026-12-04 and the newest
 * row was written 2026-12-05 03:11 UTC. Five days with no daily closes, while
 * the Edge Function's copy of the same bug was swallowed by a `console.warn`.
 *
 * ── Why these assertions and not others ──────────────────────────────────
 *
 * The 42P10 behaviour itself is a property of PostgreSQL, not of this
 * repository, and is proven against a real cluster by
 * `scripts/test-price-history-conflict-target.mjs`, which creates the
 * expression index and watches both forms. That script needs Postgres on the
 * machine, so it is not part of this suite.
 *
 * What CAN be asserted here, in CI, with no database:
 *
 *   1. The settlement rule, driven through the real exported function. This is
 *      behaviour, and it is new behaviour that the insert-only write made
 *      necessary, so it is the part most worth a test.
 *   2. That neither writer has regrown a conflict target. This one IS a source
 *      assertion, and the repository's own rule is to prefer behaviour -- but
 *      the behaviour in question lives in production's schema and cannot be
 *      reached from a unit test. A narrow source assertion that fails loudly
 *      is better than no guard on a defect that cost five days of market data,
 *      and the last test in each group proves the assertion can still fail.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { barIsSettled, partitionSettled, SETTLE_MINUTES_UTC }
  from '../lib/bar-settlement.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => readFileSync(path.join(REPO, rel), 'utf8')

/** `YYYY-MM-DDTHH:MM:00Z` as a Date, so each case states its own clock. */
const at = (iso) => new Date(`${iso}:00Z`)

describe('barIsSettled: a bar is only stored once its close is final', () => {
  it('stores a bar from a previous session at any hour', () => {
    expect(barIsSettled('2026-12-09', at('2026-12-10T00:01'))).toBe(true)
    expect(barIsSettled('2026-12-09', at('2026-12-10T14:35'))).toBe(true)
    expect(barIsSettled('2026-12-01', at('2026-12-10T09:00'))).toBe(true)
  })

  it('withholds today while the US session is still open', () => {
    // 14:35 UTC is 09:35 ET, five minutes after the open.
    expect(barIsSettled('2026-12-10', at('2026-12-10T14:35'))).toBe(false)
    // 20:59 UTC is one minute before a standard-time close.
    expect(barIsSettled('2026-12-10', at('2026-12-10T20:59'))).toBe(false)
  })

  it('withholds today before the open, which is when the 10:00 UTC run fires', () => {
    expect(barIsSettled('2026-12-10', at('2026-12-10T10:00'))).toBe(false)
  })

  it('stores today once the close has settled, which is when the 22:00 UTC run fires', () => {
    expect(barIsSettled('2026-12-10', at('2026-12-10T22:00'))).toBe(true)
  })

  it('switches at exactly 21:30 UTC and not a minute before', () => {
    expect(barIsSettled('2026-12-10', at('2026-12-10T21:29'))).toBe(false)
    expect(barIsSettled('2026-12-10', at('2026-12-10T21:30'))).toBe(true)
    expect(SETTLE_MINUTES_UTC).toBe(21 * 60 + 30)
  })

  it('never stores a bar dated in the future', () => {
    // The chart endpoint has returned next-day stamps. A non-null close on one
    // is not a close, it is a quote, and storing it permanently is the hazard.
    expect(barIsSettled('2026-12-11', at('2026-12-10T22:00'))).toBe(false)
    expect(barIsSettled('2027-01-04', at('2026-12-10T22:00'))).toBe(false)
  })
})

describe('partitionSettled: both halves come back so the run can report them', () => {
  const rows = [
    { symbol: 'MSFT', date: '2026-12-08', close: 1 },
    { symbol: 'MSFT', date: '2026-12-09', close: 2 },
    { symbol: 'MSFT', date: '2026-12-10', close: 3 },
  ]

  it('holds back only the unsettled bar mid-session', () => {
    const { settled, withheld } = partitionSettled(rows, at('2026-12-10T16:00'))
    expect(settled.map((r) => r.date)).toEqual(['2026-12-08', '2026-12-09'])
    expect(withheld.map((r) => r.date)).toEqual(['2026-12-10'])
  })

  it('holds back nothing after the close', () => {
    const { settled, withheld } = partitionSettled(rows, at('2026-12-10T22:00'))
    expect(settled).toHaveLength(3)
    expect(withheld).toHaveLength(0)
  })

  it('loses no rows: the two halves always reconstitute the input', () => {
    for (const clock of ['2026-12-10T09:00', '2026-12-10T16:00', '2026-12-10T22:00']) {
      const { settled, withheld } = partitionSettled(rows, at(clock))
      expect(settled.length + withheld.length).toBe(rows.length)
    }
  })

  it('handles an empty input without inventing rows', () => {
    const { settled, withheld } = partitionSettled([], at('2026-12-10T22:00'))
    expect(settled).toEqual([])
    expect(withheld).toEqual([])
  })
})

describe('neither writer names a conflict target the schema cannot satisfy', () => {
  const SCRIPT = 'scripts/backfill-price-history.mjs'
  const PROXY = 'supabase/functions/yahoo-chart-proxy/index.ts'

  /**
   * Comments explain the defect at length and necessarily quote the broken
   * form. Stripping them is what makes the assertion about code.
   */
  const strip = (src) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('the nightly script sends no on_conflict parameter', () => {
    const code = strip(read(SCRIPT))
    expect(code).toMatch(/price_history_cache/)
    expect(code).not.toMatch(/on_conflict/)
  })

  /*
   * ── This assertion used to be wrong, and it is worth saying how ─────────
   *
   * It read `expect(code).toMatch(/resolution=ignore-duplicates/)`, on the
   * belief that the header with no `on_conflict` parameter makes PostgREST
   * emit a bare `ON CONFLICT DO NOTHING`. It does not. Nightly run
   * 48770847230 on 2026-12-11T11:12 UTC, on a commit that already had the
   * target removed, failed on its FIRST write with
   *
   *   409 23505  Key (symbol, date, COALESCE(price_basis,'unknown'))
   *              =(A, 2025-12-11, unknown) already exists
   *
   * So this test was pinning the broken belief in place: a correct fix would
   * have turned it red. That is the cost of asserting on source text, and it
   * is why the replacement asserts the thing that actually has to hold -- that
   * the writer does not depend on the database tolerating a duplicate.
   */
  it('the nightly script does not rely on conflict resolution at all', () => {
    const code = strip(read(SCRIPT))
    expect(code).not.toMatch(/resolution=ignore-duplicates/)
    expect(code).not.toMatch(/resolution=merge-duplicates/)
    // It filters instead, through the exported decision this suite drives
    // directly in `price-cache-prefilter.test.mjs`.
    expect(code).toMatch(/missingDates/)
    expect(code).toMatch(/collectStoredDates|storedDates/)
  })

  it('the nightly script emits an untargeted ON CONFLICT on the SQL path too', () => {
    const code = strip(read(SCRIPT))
    // `on conflict do nothing` infers no index. `on conflict (` does.
    expect(code).toMatch(/on conflict do nothing/)
    expect(code).not.toMatch(/on conflict\s*\(/)
  })

  it('the Edge Function passes no onConflict option', () => {
    const code = strip(read(PROXY))
    expect(code).toMatch(/from\('price_history_cache'\)/)
    expect(code).not.toMatch(/onConflict/)
  })

  it('the Edge Function filters the stored dates rather than ignoring duplicates', () => {
    const code = strip(read(PROXY))
    // Same correction as the nightly script: `ignoreDuplicates: true` with no
    // target does not disable inference, so the gap-fill cannot be built on
    // it. The function reads the stored dates for the symbol and inserts the
    // complement.
    expect(code).not.toMatch(/ignoreDuplicates/)
    expect(code).not.toMatch(/\.upsert\(/)
    expect(code).toMatch(/\.select\('date'\)/)
    expect(code).toMatch(/\.insert\(missing\)/)
  })

  it('the Edge Function does not insert when it could not read the stored dates', () => {
    const code = strip(read(PROXY))
    // A failed read makes every date look like a gap. Inserting then collides
    // on the first stored row and loses the genuinely new rows with it, so the
    // read error must return rather than fall through.
    expect(code).toMatch(/readError[\s\S]{0,400}?return/)
  })

  it('the nightly script measures the row count rather than trusting the fetch', () => {
    const code = strip(read(SCRIPT))
    // The old criterion counted provider rows as "written" and exited 0 on a
    // run that inserted nothing. The new one reads the table.
    expect(code).toMatch(/rowCount/)
    expect(code).toMatch(/count=exact/)
  })

  /**
   * ── The strip above is doing real work ───────────────────────────────────
   *
   * Both files quote `on_conflict` and `onConflict` inside comments, at
   * length, because that is where the defect is explained. If `strip` silently
   * stopped working -- or ate the whole file -- the four assertions above
   * would flip from "proves something" to "proves nothing", in opposite
   * directions, without a single test failing. So both halves are asserted.
   */
  it('the broken form is still documented, and the strip removes it', () => {
    const rawScript = read(SCRIPT)
    const rawProxy = read(PROXY)

    // Present in the file as written...
    expect(rawScript).toMatch(/on_conflict=symbol,date/)
    expect(rawProxy).toMatch(/onConflict: 'symbol,date'/)

    // ...absent once comments are removed...
    expect(strip(rawScript)).not.toMatch(/on_conflict=symbol,date/)
    expect(strip(rawProxy)).not.toMatch(/onConflict: 'symbol,date'/)

    // ...and the strip did not simply eat everything.
    expect(strip(rawScript).length).toBeGreaterThan(1500)
    expect(strip(rawProxy).length).toBeGreaterThan(1500)
  })
})
