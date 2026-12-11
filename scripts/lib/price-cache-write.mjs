/**
 * Deciding which daily closes to send to `price_history_cache`.
 *
 * ── Why this is a decision and not a conflict clause ────────────────────
 *
 * The table's uniqueness is enforced by
 *
 *   unique index price_history_cache_symbol_date_basis_key
 *     on price_history_cache (symbol, date, coalesce(price_basis, 'unknown'))
 *
 * which is the right CONSTRAINT -- two adjustment bases may coexist while
 * unlabelled rows still collide -- and an EXPRESSION key cannot be named as a
 * PostgREST conflict target. Two attempts to work around that both failed, and
 * both failed by assuming something about the SQL PostgREST generates:
 *
 *   1. `on_conflict=symbol,date` -> 42P10, no matching constraint. Every write
 *      from 2026-12-08 was rejected.
 *   2. `resolution=ignore-duplicates` with NO target, on the belief that it
 *      emits a bare `ON CONFLICT DO NOTHING`. It does not. Measured: nightly
 *      run 48770847230 on 2026-12-11T11:12 UTC, on a commit that already
 *      carried the target removal, returned on its FIRST write
 *
 *        409 23505  Key (symbol, date, COALESCE(price_basis,'unknown'))
 *                   =(A, 2025-12-11, unknown) already exists
 *
 *      and the rejected batch took all 205 symbols of that run with it.
 *
 * So the duplicate is not sent. That needs no clause, cannot be broken by a
 * change to which index enforces uniqueness, and keeps the insert-only
 * semantics the financial rules ask for: a stored close is a dated
 * observation and this writer's job is to add the ones that are missing.
 *
 * Lives in `scripts/lib/` rather than in the script because the script has a
 * top-level main that calls `process.exit`, so importing it from a test aborts
 * the runner.
 */

/**
 * The dates already stored for one symbol inside a date window.
 *
 * `readPage` takes a PostgREST path and resolves to the parsed array, so the
 * paging is testable without a database and a read failure propagates rather
 * than being mistaken for "nothing stored" -- which would send duplicates in
 * exactly the situation where the table is unreadable.
 *
 * Paged explicitly: PostgREST caps a response at 1,000 rows by default, and
 * `--range=5y` is roughly 1,260 trading days for one symbol. A single GET
 * would truncate, the missing tail would read as gaps, and the writer would
 * send duplicates again -- in the one case nobody runs by hand.
 */
export async function collectStoredDates(readPage, symbol, fromDate, toDate, pageSize = 1000) {
  const dates = new Set()
  for (let offset = 0; ; offset += pageSize) {
    const page = await readPage(
      `price_history_cache?select=date&symbol=eq.${encodeURIComponent(symbol)}` +
        `&date=gte.${fromDate}&date=lte.${toDate}` +
        `&order=date.asc&limit=${pageSize}&offset=${offset}`,
    )
    for (const row of page) dates.add(row.date)
    if (page.length < pageSize) return dates
  }
}

/** The provider rows whose dates are not stored yet. Does not mutate `rows`. */
export function missingDates(rows, stored) {
  return rows.filter(r => !stored.has(r.date))
}
