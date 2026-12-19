import { useState } from 'react'
import { clsx } from 'clsx'
import { localLogoSrc } from '../../lib/logos/local-logos'

/**
 * One company's visual mark, used everywhere a security is named.
 *
 * ── A real logo, or nothing ───────────────────────────────────────────────
 *
 * This component used to draw a coloured monogram when no logo was
 * available. It no longer does, anywhere. An invented mark is not identity:
 * a green square reading "NV" beside the word NVDA tells a reader nothing
 * they did not already have, and in a list it dresses absent data up as
 * present data. When there is no logo, this renders NOTHING and the caller's
 * layout closes up.
 *
 * ── Where the image comes from ────────────────────────────────────────────
 *
 * Our own origin, always. `localLogoSrc` resolves a ticker against a
 * generated manifest of files acquired ahead of time for a fixed public
 * universe. There is no runtime request to the logo provider, because a CDN
 * request keyed on a ticker transmits that ticker -- see `local-logos.ts`
 * for why that is the whole point.
 *
 * `src` remains an explicit override for a caller that has its own image.
 */
interface Props {
  /** The ticker. Drives both the monogram and the colour. */
  symbol?: string | null
  /** Used for the accessible name, and for the monogram when there is no ticker. */
  name?: string | null
  /**
   * An explicit image URL, overriding the local lookup. A load failure
   * renders nothing rather than leaving a broken-image glyph in a list.
   */
  src?: string | null
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

/*
 * Size no longer carries the type size: `markTextClass` does, because the
 * mark now draws the whole ticker and a four-character symbol has to shrink
 * into the same square a one-character symbol sits in.
 */
const SIZE = {
  sm: 'h-6 w-6 rounded',
  // 36px, which is exactly the icon box every other global-search row
  // draws. A security row and a portfolio row must occupy the same height
  // or the list jolts as the result mix changes between keystrokes.
  md: 'h-9 w-9 rounded-lg',
  lg: 'h-10 w-10 rounded-md',
} as const

export function CompanyMark({ symbol, name, src, size = 'md', className }: Props) {
  const [failed, setFailed] = useState(false)

  const resolved = src ?? localLogoSrc(symbol)
  const label = symbol ? `${symbol}${name ? ` (${name})` : ''}` : (name ?? 'Security')

  /*
   * No logo, no element. Not an empty box either: a reserved square that
   * never fills is just the coloured placeholder again in grey, and it would
   * hold a gap open in every row of a list that has no logos at all.
   */
  if (!resolved || failed) return null

  return (
    <img
      src={resolved}
      alt={label}
      /* Never blocks: lazy and async-decoded, so a logo cannot hold up first
         paint or the row it sits in. */
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      data-testid="company-mark"
      className={clsx(
        'shrink-0 object-contain bg-white dark:bg-gray-800 ring-1 ring-black/5',
        SIZE[size],
        className,
      )}
    />
  )
}
