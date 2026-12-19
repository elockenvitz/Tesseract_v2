/**
 * The most recent cached close for EVERY security, in one or two reads.
 *
 * ── The problem this solves ──────────────────────────────────────────────
 *
 * `useListPriceHistory` fetches ~130 daily closes per name and caps at 48
 * names, because 48 × 130 ≈ 6,240 rows is already seven pages. A list is a
 * bounded working set, so that budget fits. A SCREEN is not: it evaluates
 * the whole universe, and past the 48th name every price-dependent
 * condition returned "insufficient data" — not because the data was
 * missing but because the read had stopped.
 *
 * ── Why this is cheap ────────────────────────────────────────────────────
 *
 * Most price-dependent screening fields need only the LATEST close:
 * `last_close`, `price_age_days`, `has_price_history`, and every
 * upside/implied-return field, which divides a target by today's basis.
 * Only the 1M and 6M return fields need a series.
 *
 * So this reads a narrow DATE WINDOW across all symbols instead of a long
 * series per symbol, and reduces to one row per symbol client-side. The
 * window is a handful of trading days, so its size scales with the number
 * of securities that trade, not with how much history each one has.
 *
 * Measured on 2026-12-18:
 *   staging     39 symbols →   312 rows   (one page)
 *   production 216 symbols → 1,608 rows   (two pages)
 *
 * That is the ENTIRE production universe for less than the old 48-name
 * list read, which is why the answer to the cap was never to raise it.
 *
 * ── What this does NOT fix ───────────────────────────────────────────────
 *
 * Production holds 912 assets and only 216 of them have ANY row in
 * `price_history_cache`. The remaining ~696 cannot be evaluated on price
 * by any client-side change, because the data has never been ingested.
 * `covered` reports that per symbol so the screen can say "insufficient
 * data" and mean it, rather than implying the universe was priced.
 */

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { useTickerAliases, tradedSymbol } from '../mobile/useTickerAliases'
import type { LatestClose } from '../../lib/lists/price-metrics'

/**
 * Calendar days back to look for a close.
 *
 * Has to clear the longest ordinary market gap: a three-day weekend plus a
 * holiday is four days, and an exchange that is simply slow to ingest adds
 * more. Ten covers that without widening the read much — the row count
 * grows by roughly one trading day's worth of rows per two days added.
 */
const WINDOW_DAYS = 10

/** PostgREST's own ceiling. Reads page at this size. */
const PAGE = 1000

/**
 * Pages to attempt. 8,000 rows is ~1,000 actively-traded securities over a
 * ten-day window; past that the read stops and reports what it covered
 * rather than growing without a bound.
 */
const MAX_PAGES = 8

export interface LatestCloseMap {
  /** The newest cached close for a DISPLAY symbol, or null. */
  closeFor: (symbol?: string | null) => LatestClose | null
  /** How stale that close is, in days, or null when there is none. */
  ageFor: (symbol?: string | null) => number | null
  /**
   * True when this symbol has a close in the window.
   *
   * False means "no recent row in the cache" — which on production is the
   * ordinary case for the ~696 assets that were never ingested. It does
   * NOT mean the read gave up: this read covers every symbol it is given.
   */
  covered: (symbol?: string | null) => boolean
  /** Symbols that produced a close, for an honest coverage statement. */
  coveredCount: number
  isLoading: boolean
  /** True when the read hit MAX_PAGES and may be incomplete. */
  truncated: boolean
}

const EMPTY: LatestCloseMap = {
  closeFor: () => null,
  ageFor: () => null,
  covered: () => false,
  coveredCount: 0,
  isLoading: false,
  truncated: false,
}

function daysBetween(iso: string, now: number): number | null {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return Math.max(0, Math.round((now - t) / 86_400_000))
}

export function useLatestCloses(
  symbols: Array<string | null | undefined>,
  opts: { enabled?: boolean } = {},
): LatestCloseMap {
  const enabled = opts.enabled !== false

  /*
   * The cache is keyed by what an instrument trades as NOW; a row shows
   * what the holdings file called it. Block is `SQ` on the row and `XYZ`
   * in the cache, so asking under the display ticker returns nothing and
   * is indistinguishable from a name with no history. Same correction
   * `useListPriceHistory` makes, for the same reason.
   */
  const { data: aliases } = useTickerAliases()

  const display = useMemo(
    () => [...new Set(symbols.filter((s): s is string => !!s))].sort(),
    [symbols],
  )

  /** display symbol → traded symbol, and the reverse for keying back. */
  const { traded, backToDisplay } = useMemo(() => {
    const traded: string[] = []
    const backToDisplay = new Map<string, string>()
    for (const d of display) {
      const t = (tradedSymbol(d, aliases) || d).toUpperCase()
      traded.push(t)
      // First writer wins: if two display symbols map to one traded symbol
      // they share a series anyway.
      if (!backToDisplay.has(t)) backToDisplay.set(t, d)
    }
    return { traded: [...new Set(traded)].sort(), backToDisplay }
  }, [display, aliases])

  const since = useMemo(() => {
    const d = new Date()
    d.setDate(d.getDate() - WINDOW_DAYS)
    return d.toISOString().slice(0, 10)
  }, [])

  const { data, isLoading } = useQuery({
    queryKey: ['latest-closes', since, traded],
    enabled: enabled && traded.length > 0,
    staleTime: 60 * 60 * 1000,
    queryFn: async () => {
      const rows: Array<{ symbol: string; date: string; close: number }> = []
      let truncated = false

      for (let page = 0; page < MAX_PAGES; page++) {
        const { data, error } = await supabase
          .from('price_history_cache')
          .select('symbol, date, close')
          .in('symbol', traded)
          .gte('date', since)
          // Newest first, so a short read still keeps the newest close for
          // the symbols it reached rather than an arbitrary middle.
          .order('date', { ascending: false })
          .order('symbol', { ascending: true })
          .range(page * PAGE, (page + 1) * PAGE - 1)

        if (error) throw error
        const batch = data ?? []
        rows.push(...(batch as typeof rows))
        if (batch.length < PAGE) break
        if (page === MAX_PAGES - 1) truncated = true
      }

      /*
       * Reduce to one row per symbol: the newest date with a usable close.
       * A zero or negative close is treated as absent, not as a price —
       * the cache carries them and dividing a target by zero would produce
       * an infinite upside that reads as a very good idea.
       */
      const best = new Map<string, LatestClose>()
      for (const r of rows) {
        const close = Number(r.close)
        if (!Number.isFinite(close) || close <= 0) continue
        const prev = best.get(r.symbol)
        if (!prev || r.date > prev.date) best.set(r.symbol, { close, date: r.date })
      }
      return { best, truncated }
    },
  })

  return useMemo(() => {
    if (!enabled) return EMPTY
    const best = data?.best
    if (!best) {
      return { ...EMPTY, isLoading }
    }
    const now = Date.now()
    const lookup = (symbol?: string | null): LatestClose | null => {
      if (!symbol) return null
      const t = (tradedSymbol(symbol, aliases) || symbol).toUpperCase()
      return best.get(t) ?? best.get(symbol) ?? null
    }
    return {
      closeFor: lookup,
      ageFor: (symbol) => {
        const c = lookup(symbol)
        return c ? daysBetween(c.date, now) : null
      },
      covered: (symbol) => !!lookup(symbol),
      coveredCount: best.size,
      isLoading,
      truncated: !!data?.truncated,
    }
  }, [data, isLoading, enabled, aliases, backToDisplay])
}
