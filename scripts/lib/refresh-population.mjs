/**
 * Which securities get a scheduled daily close, and why each one qualifies.
 *
 * ── The gap this closes ─────────────────────────────────────────────────
 *
 * `backfill-price-history.mjs` refreshed exactly one population: symbols some
 * book HOLDS. Measured against production on 2026-12-10:
 *
 *   held                          148
 *   under research coverage       105   (49 of them held by nobody)
 *   with an open recommendation    35   (12 of them held by nobody)
 *   ------------------------------------
 *   union                         205   (+57 over held alone)
 *
 * Those 57 are the names an analyst is actively working on and the names a
 * recommendation is open against -- the two populations whose price matters
 * most for a decision that has not been made yet, and the two the nightly job
 * never asked for. A symbol with no close inside the application's 10-day
 * window is not merely stale: every price for it falls through to the undated
 * `assets.current_price`, which is wrong data with no date on it.
 *
 * ── What this does NOT do ───────────────────────────────────────────────
 *
 * It adds no provider and no spend. These are Yahoo chart requests, the same
 * unauthenticated endpoint the job already uses, so the whole change is +57
 * requests a night against a free source. EODHD is per-user entitled and is
 * not touched here.
 *
 * It does not refresh the other 706 symbols in `assets`. An inactive security
 * nobody holds, covers or has a recommendation on gets nothing on a schedule
 * and is fetched on demand, which is the stated policy.
 *
 * ── Deduplication is the point, not an optimisation ─────────────────────
 *
 * Ten portfolios holding MSFT is ONE request. The populations overlap heavily
 * (205 distinct out of 288 memberships), so the union is taken on the SYMBOL,
 * before any provider call exists.
 *
 * Pure and injected on purpose: the pager is passed in, so every rule below is
 * exercised from vitest with no database and no network.
 */

/** CASH_USD is a book line, not a listed instrument. */
export const NOT_AN_INSTRUMENT = new Set(['CASH_USD'])

/**
 * Recommendation states that mean "a decision is still open".
 *
 * From the `trade_queue_status` enum. Excluded deliberately: `executed` (the
 * position it created is now HELD, so the holdings population covers it),
 * `rejected`, `cancelled`, `deleted`, `archived` -- nothing is pending on any
 * of those, and refreshing them would be paying for history nobody is waiting
 * on.
 */
export const OPEN_RECOMMENDATION_STATES = [
  'idea',
  'discussing',
  'approved',
  'deciding',
  'simulating',
]

/**
 * The three scheduled populations, each as a PostgREST path.
 *
 * Every row carries its asset embedded, because the filter rules need
 * `current_symbol` and `lifecycle_status` and a second round trip per symbol
 * would be 205 extra requests to learn what one join already knows.
 */
export const REFRESH_SOURCES = [
  {
    key: 'held',
    why: 'some book holds it, so its price moves a portfolio valuation',
    path: 'portfolio_holdings?select=assets(symbol,current_symbol,lifecycle_status)',
  },
  {
    key: 'covered',
    why: 'an analyst is under active research coverage for it',
    path: 'coverage?select=assets(symbol,current_symbol,lifecycle_status)',
  },
  {
    key: 'open_recommendation',
    why: 'a recommendation is open and unresolved against it',
    path:
      'trade_queue_items?select=assets(symbol,current_symbol,lifecycle_status)' +
      `&status=in.(${OPEN_RECOMMENDATION_STATES.join(',')})`,
  },
]

/**
 * The equivalent single statement for the management-API credential path.
 *
 * Kept beside the REST paths so the two cannot drift into refreshing different
 * populations -- which is the failure the comment in `upsert` records for the
 * write semantics, in the same file, for the same reason.
 */
export const REFRESH_SQL = `
  select distinct upper(coalesce(a.current_symbol, a.symbol)) as symbol
    from assets a
   where coalesce(a.current_symbol, a.symbol) is not null
     and a.symbol <> 'CASH_USD'
     and coalesce(a.lifecycle_status, 'active') <> 'delisted'
     and (
       exists (select 1 from portfolio_holdings h where h.asset_id = a.id)
       or exists (select 1 from coverage c where c.asset_id = a.id)
       or exists (
            select 1 from trade_queue_items t
             where t.asset_id = a.id
               and t.status in (${OPEN_RECOMMENDATION_STATES.map((s) => `'${s}'`).join(', ')})
          )
     )
   order by 1`

/**
 * The symbol a row contributes, or null when it contributes none.
 *
 * `current_symbol` wins. A renamed instrument still trades, under a different
 * ticker: fetching by the ticker in the holdings file returns 404 forever,
 * which is why SQ and ZOOM had zero price rows while both were held.
 *
 * A delisted name is dropped rather than fetched. There is nothing to fetch,
 * and asking anyway spends one request a night to be told so.
 *
 * Both embedded shapes are handled. PostgREST returns a to-one embed as an
 * object, but returns an ARRAY when it resolves the relationship as to-many --
 * and which one you get depends on the foreign keys, not on the query. A
 * silently unread array would empty the whole population.
 */
export function symbolFromRow(row) {
  const embedded = row?.assets
  const asset = Array.isArray(embedded) ? embedded[0] : embedded
  if (!asset) return null

  const base = asset.symbol
  if (!base || NOT_AN_INSTRUMENT.has(base)) return null
  if (asset.lifecycle_status === 'delisted') return null

  const symbol = String(asset.current_symbol || base).trim().toUpperCase()
  return symbol === '' || NOT_AN_INSTRUMENT.has(symbol) ? null : symbol
}

/** Every distinct symbol a page of rows contributes. */
export function symbolsFromRows(rows) {
  const out = new Set()
  for (const row of rows ?? []) {
    const symbol = symbolFromRow(row)
    if (symbol) out.add(symbol)
  }
  return out
}

/** How many rows one page asks for. PostgREST caps a response at 1,000. */
export const PAGE = 1000

/**
 * The union of all three populations, with the per-source counts.
 *
 * @param readPage async (path, from, to) => rows. One page of a source.
 * @returns { symbols: string[], perSource: Record<string, number>, pages: number }
 *
 * Paginated because a `limit` does NOT defeat PostgREST's max-rows cap:
 * `portfolio_holdings` held 1,086 rows when that was first missed and holds
 * 1,466 now, so an unpaginated read silently drops the tail. The first version
 * of that query returned the right answer anyway, purely because the dropped
 * rows happened to contain no symbol the kept ones lacked. That is luck.
 */
export async function collectRefreshSymbols(readPage, sources = REFRESH_SOURCES) {
  const all = new Set()
  const perSource = {}
  const sourceErrors = []
  let pages = 0

  for (const source of sources) {
    const found = new Set()
    try {
      for (let from = 0; ; from += PAGE) {
        const rows = await readPage(source.path, from, from + PAGE - 1)
        pages += 1
        for (const symbol of symbolsFromRows(rows)) {
          found.add(symbol)
          all.add(symbol)
        }
        // A short page is the last page. A full one is not proof of more, so
        // the loop asks again and stops on the empty answer.
        if (!rows || rows.length < PAGE) break
      }
    } catch (err) {
      /**
       * One broken source must not cost every price.
       *
       * Broadening from one population to three multiplies the ways this
       * query can fail -- a renamed table, an ambiguous embed, a policy
       * change. Before, any of those threw and the job wrote nothing at all.
       * Losing the 49 covered-but-unheld names for a night is a far smaller
       * failure than losing the 148 held ones, so a source that fails is
       * recorded and the rest proceed.
       *
       * It is not swallowed: the caller prints it, and the run still fails if
       * EVERY source failed, because that is indistinguishable from having no
       * universe to refresh.
       */
      sourceErrors.push(`${source.key}: ${err?.message ?? String(err)}`)
      perSource[source.key] = null
      continue
    }
    perSource[source.key] = found.size
  }

  if (sourceErrors.length === sources.length && sources.length > 0) {
    throw new Error(
      `every symbol source failed, so there is no universe to refresh: ${sourceErrors.join('; ')}`,
    )
  }

  return { symbols: [...all].sort(), perSource, pages, sourceErrors }
}
