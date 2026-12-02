/**
 * The newest stored close for each of a set of symbols.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * Trade Lab priced trades with `baseline?.price || 100`: the live quote where
 * a provider answered, the book's own last price where one existed, and
 * otherwise the literal 100. A NEW position has no baseline holding, so it
 * took the literal -- and a circuit breaker then disables the provider chain
 * for the rest of the session after one all-fail pass, so every trade booked
 * afterwards took it too.
 *
 * That number is not a display detail. It flows through `normalize-sizing`
 * into `delta_shares`, `target_shares`, `delta_weight` and `notional_value`,
 * is persisted as `accepted_trades.price_at_acceptance`, and is then applied
 * by `apply_trade_to_holdings` to `portfolio_holdings.price`, `.cost` and the
 * portfolio's CASH balance. Live rows carry it today: META at 100 against a
 * real close of 682.31, V at 100 against 369.93, PLTR at 100 against 176.24,
 * LLY at 100 against 1152.44. META's share count is inflated 6.82x.
 *
 * `price_history_cache` is the product's canonical stored market price --
 * dated daily closes, backfilled nightly, already what Research, Today, Ideas,
 * the decision tiles and `lib/outcomes/current-price` measure against. So
 * when the live provider cannot be reached, the honest fallback is the last
 * real close, not a number chosen for being round.
 *
 * ── The window ───────────────────────────────────────────────────────────
 *
 * Ten calendar days, which spans a long weekend plus holidays and still
 * bounds the read. A symbol with nothing that recent falls through to the
 * caller's next source rather than widening this query: a price staler than
 * ten days is not a current price, and `currentPriceFor` already owns the
 * decision about what to do with one.
 *
 * RLS posture: unchanged. `price_history_cache` carries no `organization_id`
 * and is not org-scoped -- a close is a fact about a security, not about a
 * tenant -- and this reads it under its existing policy.
 */
import { supabase } from '../supabase'
import type { CachedClose } from '../outcomes/current-price'
import { pricingSymbolOf } from './identity'

/** How far back a close may sit and still count as "the latest". */
export const LATEST_CLOSE_WINDOW_DAYS = 10

/**
 * Latest close per symbol, keyed by symbol.
 *
 * Symbols with nothing stored in the window are simply absent from the map --
 * never present with a fabricated value. An absent key means "we do not know
 * this price", which is a thing the caller must handle, not paper over.
 */
export async function fetchLatestCloses(
  symbols: readonly string[],
): Promise<Map<string, CachedClose>> {
  const wanted = Array.from(new Set(symbols.filter(Boolean)))
  const out = new Map<string, CachedClose>()
  if (wanted.length === 0) return out

  const since = new Date(Date.now() - LATEST_CLOSE_WINDOW_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10)

  const { data, error } = await supabase
    .from('price_history_cache')
    .select('symbol, date, close')
    .in('symbol', wanted)
    .gte('date', since)
    .order('date', { ascending: false })

  if (error) {
    // A failed read is not a price. The caller falls through to its next
    // real source; nothing here invents one.
    console.warn('[latest-closes] could not read stored closes:', error.message)
    return out
  }

  for (const row of data ?? []) {
    const symbol = (row as { symbol?: string }).symbol
    if (!symbol || out.has(symbol)) continue // rows arrive newest-first
    const close = Number((row as { close: number | string | null }).close)
    if (!Number.isFinite(close) || close <= 0) continue
    out.set(symbol, { close, date: (row as { date: string }).date })
  }

  return out
}

/** The two identity fields a close lookup needs. A subset of an `assets` row. */
export interface ClosesLookupRow {
  symbol?: string | null
  /** The ticker it trades under NOW, when that differs from `symbol`. */
  current_symbol?: string | null
}

/**
 * Latest close per RECORDED symbol, asked for under the TRADED symbol.
 *
 * ── The bug this closes ───────────────────────────────────────────────────
 *
 * `price_history_cache` is keyed by what an instrument trades as TODAY.
 * `portfolio_holdings` joins `assets`, and a book line says what the holdings
 * file said when it was loaded. Those are different strings whenever a ticker
 * has been renamed, and `buildBook` looks a mark up by the recorded one --
 * `marks.closes?.get(symbol)` where `symbol` is `assets.symbol`.
 *
 * So a renamed position asks the cache a question it cannot answer, gets
 * nothing, and is reported UNPRICEABLE. Two live positions in the Small Cap
 * Growth book are in exactly that state:
 *
 *   recorded   trades as   closes stored   what the book showed
 *   ZOOM       ZM          323, to Nov 30  unpriceable
 *   SQ         XYZ         323, to Nov 30  unpriceable
 *
 * Nothing was missing. The data was there, current, under the right name, and
 * the book asked for the wrong one. `assets.current_symbol` already carries
 * `ZM` and `XYZ` on those rows with `lifecycle_status: 'renamed'`, and
 * `pricingSymbolOf` -- which is `coalesce(current_symbol, symbol)` -- has been
 * the stated rule for this since the identity module was written. The desktop
 * valuation path simply never called it. Mobile does, at
 * `MobileDashboard.tsx:1642`, which is why this surfaced on one shell and not
 * the other.
 *
 * ── Why the map is keyed by the RECORDED symbol ───────────────────────────
 *
 * Because that is what the book holds, and `buildBook` should not have to
 * learn the rename rule to value a line. Resolving in one place is the whole
 * point of `lib/market-data/identity`; the alternative is a second alias
 * mapping beside the existing one, which that module's own header records
 * having already happened once and having disagreed with itself.
 *
 * The traded symbol is ALSO keyed, so a caller that holds a traded ticker
 * still resolves. Both keys point at the same `CachedClose` object -- one
 * close, two names for the instrument, not two prices.
 *
 * ── What it does NOT do ──────────────────────────────────────────────────
 *
 * It does not rewrite a holdings row, an asset row, or a recorded symbol.
 * `assets.symbol` stays as the source said; the rename lives in
 * `current_symbol` where the schema put it. A card still shows what the book
 * says it holds, and only the PRICE lookup travels under the new name.
 *
 * It also does not invent a rename. A row with no `current_symbol` resolves to
 * its own symbol, so this is a no-op for the other 147 held symbols.
 *
 * RLS posture: unchanged. Delegates to `fetchLatestCloses`, which reads
 * `price_history_cache` under its existing policy; that table carries no
 * `organization_id` and is not org-scoped by design.
 */
export async function fetchLatestClosesForAssets(
  rows: readonly ClosesLookupRow[],
): Promise<Map<string, CachedClose>> {
  // recorded symbol -> traded symbol, for the rows that carry both.
  const recordedToTraded = new Map<string, string>()

  for (const row of rows) {
    const recorded = (row.symbol ?? '').trim().toUpperCase()
    if (!recorded) continue
    // `pricingSymbolOf` wants an `id`; identity is irrelevant to the rule
    // itself, which reads only the two symbol fields.
    const traded = pricingSymbolOf({
      id: '',
      symbol: row.symbol ?? null,
      current_symbol: row.current_symbol ?? null,
    })
    if (traded) recordedToTraded.set(recorded, traded)
  }

  if (recordedToTraded.size === 0) return new Map()

  const byTraded = await fetchLatestCloses(Array.from(new Set(recordedToTraded.values())))

  const out = new Map<string, CachedClose>()
  for (const [recorded, traded] of recordedToTraded) {
    const close = byTraded.get(traded)
    if (!close) continue // absent still means "we do not know this price"
    out.set(recorded, close)
    out.set(traded, close)
  }

  return out
}
