/**
 * Is a daily bar safe to STORE yet?
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * `scripts/backfill-price-history.mjs` writes into `price_history_cache`
 * insert-only (`ON CONFLICT DO NOTHING`) rather than merge-on-conflict. That
 * change was forced -- migration 20261203020000 replaced the table's
 * `UNIQUE (symbol, date)` with a unique index over the EXPRESSION
 * `coalesce(price_basis, 'unknown')`, which PostgREST cannot name as a
 * conflict target -- and it is also the behaviour this codebase's financial
 * rules want, because Yahoo restates its daily history retroactively after a
 * corporate action and a stored close is meant to be a dated observation.
 *
 * But insert-only has one sharp edge: a bar written while the session is still
 * open is a PARTIAL price, and no later run will ever correct it. A wrong
 * number in a financial record is worse than a missing one. So the current
 * day's bar is only stored once the close has settled.
 *
 * Its own module, not a function inside the script, because the script exits
 * at import time when credentials are absent -- so a test that imported it
 * would kill the test run rather than assert anything. Same reason and same
 * shape as `scripts/lib/production-ref-guard.mjs`.
 */

/**
 * US regular trading closes at 21:00 UTC (20:00 UTC during US DST), and the
 * chart endpoint takes a few minutes to settle the final print. 21:30 UTC is
 * after both, year round.
 *
 * Deliberately NOT derived from a timezone library. The only thing that would
 * buy is a 60-minute-earlier cutoff for half the year, in exchange for a
 * dependency and a DST edge case in a financial write path.
 */
export const SETTLE_MINUTES_UTC = 21 * 60 + 30

/**
 * @param {string} barDate ISO `YYYY-MM-DD`, the bar's own date.
 * @param {Date}   now      One clock reading, passed in by the caller.
 * @returns {boolean} true when this bar may be stored.
 */
export function barIsSettled(barDate, now) {
  const today = now.toISOString().slice(0, 10)
  // Any previous session: settled by definition.
  if (barDate < today) return true
  // A stamp in the future is never a settled close. The chart endpoint has
  // returned next-day stamps with a null close before; those are dropped
  // earlier for being null, but a non-null one must not slip through here.
  if (barDate > today) return false
  return now.getUTCHours() * 60 + now.getUTCMinutes() >= SETTLE_MINUTES_UTC
}

/**
 * Split rows into the ones to write and the ones to hold back.
 *
 * Returns both halves rather than filtering in place, so the caller can REPORT
 * what it withheld. A silent filter in an unattended nightly job is how a
 * pipeline comes to write nothing while printing success.
 *
 * @param {{symbol: string, date: string}[]} rows
 * @param {Date} now
 */
export function partitionSettled(rows, now) {
  const settled = []
  const withheld = []
  for (const row of rows) {
    ;(barIsSettled(row.date, now) ? settled : withheld).push(row)
  }
  return { settled, withheld }
}
