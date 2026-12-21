import { useState } from 'react'

import { TesseractMark } from './TesseractMark'

/**
 * The app-launcher mark: still by default, turning slowly under a pointer.
 *
 * ── What this replaces ────────────────────────────────────────────────────
 *
 * Eight vertices on eight separate CSS keyframe tracks, each tweening its own
 * cx/cy, plus dashed "dynamic" edges on a ninth. It could not produce a
 * coherent projection because nothing tied the vertices to a shape — they were
 * eight independent animations that happened to start on a cube, which is why
 * the edges drifted out of square as soon as it ran.
 *
 * It is now the same real 4D projection the loader draws, from the same module,
 * so the launcher and the loading state are recognisably one mark.
 *
 * ── Why hover, and why slow ───────────────────────────────────────────────
 *
 * At rest it is a logo and should behave like one: a static, precise isometric
 * hexagon that never competes with the content next to it. Chrome that moves on
 * its own is chrome you learn to tune out.
 *
 * Under a pointer it earns a little life, at 15 seconds a loop against the
 * loader's 4.5. Three times slower is the difference between "this is working"
 * and "this is alive" — a launcher that inverted at loading speed would read as
 * a progress indicator and imply something was happening when nothing was.
 *
 * Touch has no hover, so on a phone this is simply the static mark. That is the
 * correct outcome rather than a gap: the drawer it opens is one tap away, and
 * an animation nobody asked for is not worth a pointer-type branch.
 */

interface TesseractLogoProps {
  size?: number
  className?: string
  /**
   * Play one pass on mount, then settle on the resting frame.
   *
   * For the sign-in pages, where the mark is the first thing the product shows
   * and a single turn introduces it. Everywhere else the logo is chrome on a
   * screen someone is trying to work on, and chrome that moves on arrival is
   * chrome people learn to tune out — so this is opt-in, not the default.
   *
   * One pass, not a loop: it ends on the logo rather than wherever the clock
   * happened to stop. Reduced motion skips it entirely, in the engine.
   */
  entrance?: boolean
}

export function TesseractLogo({
  size = 32, className = '', entrance = false,
}: TesseractLogoProps) {
  const [hovered, setHovered] = useState(false)

  return (
    <div
      className={`cursor-pointer transition-transform duration-200 hover:scale-105 ${className}`}
      style={{ width: size, height: size }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      data-testid="tesseract-logo"
      data-animating={hovered ? 'true' : 'false'}
    >
      <TesseractMark
        size={size}
        // Fifteen seconds. See the header: slow enough to read as life rather
        // than as progress.
        periodMs={15000}
        animate={hovered}
        /* Hover still wins once the entrance has settled: `entrance` only
           decides how the mark arrives, `animate` what it does afterwards. */
        entrance={entrance && !hovered}
        /**
         * Lighter and larger, which is the pairing that makes it legible.
         *
         * It was 3.4 at 56% fill, so at 24px the glyph was about 13px carrying
         * a stroke a quarter of its own width — the lines closed up and the
         * hexagon read as a blob. More presence and a thinner line separates
         * the edges instead of thickening them.
         */
        weight={1.4}
        fill={1.5}
        // No nodes at this size — sixteen dots on a 24px mark close up the
        // gaps between the lines and it reads as a blob.
        showNodes={false}
      />
    </div>
  )
}
