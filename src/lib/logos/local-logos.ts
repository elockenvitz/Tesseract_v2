/**
 * Company logos, served from our own origin and nowhere else.
 *
 * ── Why there is no runtime call to the provider ──────────────────────────
 *
 * The obvious integration is `img.logo.dev/ticker/NVDA?token=...` straight
 * from the browser. We are not doing that, and the reason is not performance.
 *
 * A CDN request keyed on a ticker, made at the moment a user opens that
 * ticker, TRANSMITS THE TICKER. Over a session it transmits the whole
 * sequence: which names this firm looks at, in what order, how often, from
 * which IP. For a buy-side client that is the investment interest itself --
 * the single most confidential thing the product holds -- and it would leave
 * the building as an ordinary image request, with no holdings table ever
 * being read.
 *
 * So the browser only ever asks OUR origin for a file that is already there.
 * Logos are acquired ahead of time, by `scripts/logos/fetch-logos.mjs`, for a
 * FIXED PUBLIC UNIVERSE checked into this repository -- not for whatever the
 * customer happened to look at. The provider learns which large-cap tickers a
 * build script fetched once, which is public information and the same list
 * for every customer.
 *
 * ── Why a generated manifest ──────────────────────────────────────────────
 *
 * The alternative is to point an <img> at `/logos/NVDA.png` and let a 404
 * fall back. That makes a failed request per logo-less security on every
 * render, and leaves the browser console full of 404s that mask real ones.
 * The manifest is the list of files that actually exist, so a security
 * without a logo renders no <img> at all -- which is also the requirement:
 * no logo means NO ICON, not a monogram and not a coloured square.
 */
import manifest from './manifest.json'

/** Tickers we hold a local logo file for. Generated, never hand-edited. */
const AVAILABLE: ReadonlySet<string> = new Set(
  (manifest as { tickers?: string[] }).tickers ?? [],
)

/**
 * Exchange suffixes, for the acquisition script's ticker resolution.
 *
 * The provider keys non-US listings as `AZN.L`, `7203.T`. We store the file
 * under the BARE symbol the security master uses, because that is what every
 * surface already has in hand; the suffix exists only to ask the provider the
 * right question at acquisition time.
 */
export const EXCHANGE_SUFFIX: Readonly<Record<string, string>> = {
  LSE: '.L', XLON: '.L',
  TSE: '.T', XTKS: '.T',
  TSX: '.TO', XTSE: '.TO',
  HKEX: '.HK', XHKG: '.HK',
  XETRA: '.DE', XETR: '.DE',
  EPA: '.PA', XPAR: '.PA',
  SIX: '.SW', XSWX: '.SW',
  ASX: '.AX', XASX: '.AX',
}

/**
 * The local file for a security, or null when we hold none.
 *
 * Null is a real answer and the caller must render nothing for it. Returning
 * a placeholder path here would reintroduce exactly the invented-icon
 * behaviour this module exists to avoid.
 */
export function localLogoSrc(symbol?: string | null): string | null {
  const key = (symbol ?? '').trim().toUpperCase()
  if (!key) return null
  return AVAILABLE.has(key) ? `/logos/${encodeURIComponent(key)}.png` : null
}

/** For tests and for the acquisition script's reporting. */
export function logoCount(): number {
  return AVAILABLE.size
}
