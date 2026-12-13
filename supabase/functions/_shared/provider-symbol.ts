/**
 * Canonical symbol -> Yahoo's spelling of it, applied at the EGRESS BOUNDARY
 * and nowhere else.
 *
 * ── The problem ─────────────────────────────────────────────────────────
 *
 * Yahoo spells a US class share with a hyphen. Berkshire Hathaway class B is
 * `BRK-B` to Yahoo and `BRK.B` everywhere else -- in `assets.symbol`, in
 * `price_history_cache.symbol`, on the screen, and in every holdings row.
 * Asking Yahoo for `BRK.B` returns an error, which is why the staging price
 * warm-up logged one 502 out of 38 symbols.
 *
 * ── Why this is a translation and not a rename ──────────────────────────
 *
 * The obvious fix -- store history under `BRK-B` -- is the wrong one, and it
 * is worth being explicit about why, because it looks like it works. The
 * cache is joined to `assets.symbol`. A row keyed `BRK-B` matches no asset,
 * so the price would be fetched, stored, and then never found: a silent
 * `no price` on a name whose history is sitting in the table. Renaming the
 * asset instead would change the identity the whole product keys on,
 * including `security_id`, corporate actions and every holdings row.
 *
 * So the canonical symbol is never touched. It is translated on the way OUT
 * to the provider and the response is stored under the canonical symbol,
 * which is already what `dailyClosesFromYahooChart` does -- it keys rows on
 * the symbol it was ASKED for and never reads `meta.symbol` back out of the
 * payload. That is the property that makes this safe.
 *
 * ── Why a rule and not a table of tickers ───────────────────────────────
 *
 * `BRK.B` is not special. Every US class share has this shape: `BF.B`,
 * `LEN.B`, `HEI.A`. A hardcoded list of one would be a bug waiting for the
 * second name.
 *
 * ── Why the rule is a LETTER SET and not "a dot plus one character" ─────
 *
 * The first version of this rule was "a trailing dot followed by a single
 * letter is a share class". It is wrong, and the agreement test below caught
 * it: `BP.L` is BP on the London exchange and `7203.T` is Toyota on Tokyo.
 * Both are a dot followed by exactly one letter, and both are spellings
 * Yahoo wants kept. Rewriting them to `BP-L` and `7203-T` would have broken
 * two working paths to fix one broken one.
 *
 * So the suffix must be a share-class letter, and the set is explicit:
 * A, B and C. Those three are not Yahoo exchange suffixes, which is the
 * property that makes the set decidable without having to enumerate every
 * exchange code Yahoo uses -- a list this file has no way to keep correct.
 *
 * The cost is that a class D or later share would not be translated and
 * would 502, exactly as `BRK.B` did. That is the right direction to fail:
 * a 502 is visible in the logs and shows up as a missing price, whereas a
 * wrong translation stores history under a symbol that joins to no asset and
 * reads as "this name has no price" forever.
 *
 * Deliberately NOT rewritten:
 *   - a single-letter EXCHANGE suffix: `BP.L`, `7203.T`, `SAP.F`, `ABC.V`
 *   - a multi-character exchange suffix: `ASML.AS`, `NESN.SW`, `0700.HK`
 *   - a futures or FX symbol: `ES=F`, `EURUSD=X`
 *   - anything without a dot
 *   - a leading `^`, which is Yahoo's own index prefix (`^GSPC`)
 *
 * This file is mirrored in `netlify/functions/quote.mjs`, which runs on Node
 * rather than Deno and cannot import it. The two are held in agreement by
 * `src/lib/security/__tests__/provider-symbol.test.ts`, which imports BOTH
 * implementations and asserts they return the same answer for every case --
 * so a change to one that is not made to the other fails CI rather than
 * producing a quote path and a history path that disagree.
 */

/**
 * A trailing dot plus one of the share-class letters.
 *
 * A, B and C only, and deliberately so: see the header. None of the three is
 * a Yahoo exchange suffix, which is what keeps `BP.L` and `7203.T` out.
 */
const SHARE_CLASS_SUFFIX = /^([A-Za-z0-9]+)\.([ABCabc])$/

/**
 * The symbol to ask Yahoo for. Returns the input unchanged whenever no
 * translation applies, so this is safe to call on every symbol.
 */
export function toYahooSymbol(symbol: string): string {
  const trimmed = (symbol ?? '').trim()
  if (!trimmed) return trimmed
  // `^GSPC` and friends are Yahoo's own spelling already.
  if (trimmed.startsWith('^')) return trimmed

  const match = SHARE_CLASS_SUFFIX.exec(trimmed)
  if (!match) return trimmed
  return `${match[1]}-${match[2]}`
}
