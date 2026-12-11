/**
 * Symbols the freshness check knows it cannot price, with the reason.
 *
 * ── Why an exception list and not a looser threshold ─────────────────────
 *
 * An alert that is red on the day it ships gets muted, and a muted alert is
 * worse than none: it looks like coverage. One held name cannot be priced
 * today for a reason that has nothing to do with the pipeline, so either the
 * threshold gets widened until it stops catching real outages, or the one
 * name is named. Naming it is the honest option, and it keeps the threshold
 * at the value the application actually acts on.
 *
 * ── Why each entry has to justify itself ─────────────────────────────────
 *
 * The check PRINTS every exception it applied, and fails if an exception is
 * no longer needed. That is deliberate: a list of suppressions that nobody
 * revisits is how a real gap hides. An entry that has started passing is a
 * finished piece of work, and the check says so rather than carrying it
 * silently forever.
 *
 * `fixBy` is not enforced as a deadline -- it is the date someone said they
 * would deal with it, printed beside the entry so it is visible every run.
 */

export const UNPRICEABLE_SYMBOLS = [
  {
    /*
     * AvalonBay was delisted around 2026-08-14. YCharts carries it as
     * `AVB:DL` with a final price of 184.06 on that date and nothing after.
     * The provider serves that one bar and no more, so no feed will ever
     * make this name current again.
     *
     * The real fix is `assets.lifecycle_status = 'delisted'`, which would
     * take it out of the held universe for the ingestion AND for this check
     * in one step -- `heldSymbols()` already excludes delisted names. That is
     * a production data change and is not in this PR's scope.
     *
     * Its stored series is separately wrong: 256 rows from 2025-08-18 to
     * 2026-08-24 at roughly $63-68, which is not a plausible AvalonBay price
     * against a 52-week range of $160-216, with one correct 184.06 row in the
     * middle of it. Marking it delisted does not clean that up.
     */
    symbol: 'AVB',
    reason: 'delisted around 2026-08-14; no provider will price it again',
    recordedOn: '2026-11-07',
    fixBy: 'set assets.lifecycle_status = delisted',
  },
  {
    /*
     * Roku stopped existing as a tradable instrument. Fox completed its
     * acquisition on 2026-11-06 and Roku asked Nasdaq to halt the Class A
     * shares before the 2026-11-09 open, then filed to deregister. Each
     * eligible share converted into 0.9799 FOX Class A shares plus $95.30
     * in cash.
     *
     * MEASURED rather than assumed, because "the feed is missing a symbol"
     * and "the symbol has no sessions left" look identical from inside the
     * pipeline. Querying the provider directly on 2026-12-11:
     *
     *   ROKU  last regular session 2026-11-06 21:00 UTC
     *   AAPL  last regular session 2026-12-11 20:12 UTC   (control)
     *
     * 35 days apart. The provider still answers for ROKU and still quotes
     * $160.52 -- which reconciles with the merger terms against FOX around
     * $66 -- but it has no session after Nov 6. Stored history ends
     * 2026-11-09 with 21 rows in the preceding 60 days and nothing since.
     * There are no closes left to fetch, so no ingestion change can help.
     *
     * ── This exception is NOT the fix, and must not be mistaken for one ──
     *
     * It silences a staleness assertion that is false as a requirement. It
     * does nothing about the valuation, which is separately wrong: the app
     * falls through to the undated `assets.current_price` of $68.50 for
     * ROKU, against a real terminal value of $160.52. That is a 57%
     * understatement of a held position, and it needs a corporate action
     * recorded, not a muted alarm. `corporate_actions` holds 0 rows and
     * ROKU's `lifecycle_status` is NULL, so there is nowhere that currently
     * says any of this. Tracked as a founder decision; it is a production
     * data change and is not in this PR's scope.
     *
     * ROKU remains a supported instrument and a held position. Excepting a
     * symbol from the freshness assertion is not removing it from the
     * universe, and it should not become that: the position is real, and a
     * book that drops a name to make a gauge go green has lost track of it.
     *
     * Why except it at all: this one name has kept the freshness check red
     * continuously since at least 2026-12-03, which is why a four-night
     * ingestion outage beginning 2026-12-08 produced no new signal. A check
     * that is always red reports nothing on the day something new breaks.
     */
    symbol: 'ROKU',
    reason: 'acquired by Fox 2026-11-06, Nasdaq halt before the 2026-11-09 open; no sessions remain',
    recordedOn: '2026-12-11',
    fixBy: 'record the corporate action; then set assets.lifecycle_status',
  },
]

/** The set form, for a membership test. */
export const unpriceableSet = () => new Set(UNPRICEABLE_SYMBOLS.map((e) => e.symbol.toUpperCase()))
