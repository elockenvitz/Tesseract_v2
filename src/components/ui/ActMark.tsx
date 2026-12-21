/**
 * The ACT AI mark: the approved dots figure, untiled.
 *
 * ── Why dots and not a second cube ───────────────────────────────────────
 *
 * The cube is Tesseract. The dots are ACT AI. They are the same sixteen
 * vertices — the dots are what the cube becomes at the end of the approved
 * Mode B dissolve — which is exactly why they work as a pair: the assistant is
 * visibly made of the product rather than bolted onto it. Two identical cubes
 * in one header would say the two things are the same thing.
 *
 * ── Why the circles are written out rather than drawn by the engine ──────
 *
 * `mountTesseract`'s dots mode opens on the cube and dissolves; frame 0 is a
 * cube, so a static mount of it would draw the wrong figure. Reproducing the
 * dissolved end state would mean re-deriving a projection the brand work has
 * already settled.
 *
 * These thirteen circles are the approved artwork itself, lifted from
 * `public/brand/dots/tesseract-dots-icon-white.svg` with the background rect
 * dropped. Centres, radii and fills are byte-for-byte that file's. Depth is
 * carried the way the approved artwork carries it — nearer dots are larger and
 * more saturated, from `r=2.83 #f9c764` at the back to `r=4.68 #f5a300` at the
 * front — so this is a reproduction, not an interpretation.
 *
 * Thirteen, not sixteen, is correct: three pairs of vertices coincide under
 * this projection, which is a property of the approved viewing angle.
 *
 * ── Untiled ──────────────────────────────────────────────────────────────
 *
 * Every supplied variant ships with a background rect — `#0A0E17` for dark,
 * `#F1F3F6` light, `#FFFFFF` white. That tile belongs to favicons and app
 * icons, where the mark has to survive on an arbitrary background. In the
 * header it would be a coloured box among flat glyphs, which is the exact
 * defect that removed the previous gradient chip from this control: a box
 * cannot pick up the button's hover and pressed colours. Dropping the rect
 * lets the button's own background show through, so the pressed state still
 * reads.
 */

import { useState } from 'react'

/**
 * The approved dots, in the artwork's own order (back to front). Painted in
 * this order so the nearer, larger dots overlap the further ones correctly.
 */
const DOTS: ReadonlyArray<{ cx: number; cy: number; r: number; fill: string }> = [
  { cx: 66.52, cy: 78.61, r: 2.83, fill: '#f9c764' },
  { cx: 15.19, cy: 49.10, r: 3.00, fill: '#f9c45a' },
  { cx: 66.63, cy: 19.40, r: 3.00, fill: '#f9c45a' },
  { cx: 56.94, cy: 62.02, r: 3.15, fill: '#f8c153' },
  { cx: 35.38, cy: 49.62, r: 3.22, fill: '#f8bf4f' },
  { cx: 56.98, cy: 37.15, r: 3.22, fill: '#f8bf4f' },
  { cx: 43.02, cy: 62.85, r: 3.54, fill: '#f7b93e' },
  { cx: 64.62, cy: 50.38, r: 3.54, fill: '#f7b93e' },
  { cx: 43.06, cy: 37.98, r: 3.61, fill: '#f7b83a' },
  { cx: 33.37, cy: 80.60, r: 3.76, fill: '#f7b532' },
  { cx: 84.81, cy: 50.90, r: 3.76, fill: '#f7b532' },
  { cx: 33.48, cy: 21.39, r: 3.93, fill: '#f7b229' },
  { cx: 51.67, cy: 52.89, r: 4.68, fill: '#f5a300' },
]

/**
 * The artwork's own frame, and how much of it to show.
 *
 * The supplied variants are 1024px app icons, so they carry icon padding: the
 * frame runs -6..106 while the dots themselves only span about 10.5..89.5.
 * At 1024px that margin reads as composure. At 20px it is most of the box, and
 * the mark rendered as a faint scatter of roughly one-pixel dots — visibly
 * lighter than the 32px cube beside it in the header and weaker than the glyph
 * it replaced.
 *
 * So the frame is cropped toward the geometry, which is the same correction
 * `TesseractLogo` already applies to the cube through `fill`. Nothing about
 * the artwork changes: the dots keep their centres, radii and colours, and
 * only the window onto them tightens.
 */
const VIEW_BOX_SIZE = 112
const DEFAULT_FILL = 1.4

const viewBoxFor = (fill: number): string => {
  const size = VIEW_BOX_SIZE / fill
  const origin = 50 - size / 2
  return `${origin} ${origin} ${size} ${size}`
}

interface ActMarkProps {
  /** Rendered size in px. The control's existing dimensions, unchanged. */
  size?: number
  /**
   * Restrained hover motion. The dot field eases up by 6% about its centre.
   *
   * Deliberately not the Mode B dissolve. Mode B opens on the cube, so playing
   * it on hover would turn the ACT AI mark into the Tesseract mark and back
   * every time a pointer crossed the control — the one thing the pairing is
   * meant to keep distinct. A scale about the centre moves no vertex relative
   * to another, so the approved figure stays the approved figure.
   */
  hover?: boolean
  className?: string
  /**
   * Zoom about the centre, cropping the icon padding. Same meaning as
   * `TesseractMark`'s prop of the same name.
   */
  fill?: number
}

export function ActMark({
  size = 20, hover = true, className = '', fill = DEFAULT_FILL,
}: ActMarkProps) {
  const [hovered, setHovered] = useState(false)
  const active = hover && hovered

  return (
    <svg
      width={size}
      height={size}
      viewBox={viewBoxFor(fill)}
      className={className}
      data-testid="act-mark"
      data-hovered={active ? 'true' : 'false'}
      role="img"
      aria-label="ACT AI"
      {...(hover
        ? {
            onMouseEnter: () => setHovered(true),
            onMouseLeave: () => setHovered(false),
          }
        : {})}
    >
      <g
        /*
         * `motion-reduce` drops BOTH the transition and the scale, so a reader
         * who has asked for no motion gets a mark that does not move at all
         * rather than one that jumps between two sizes instantly. An
         * instantaneous scale is still motion.
         */
        className="motion-reduce:!transition-none motion-reduce:!transform-none"
        style={{
          transformOrigin: '50px 50px',
          transform: active ? 'scale(1.06)' : 'scale(1)',
          // Matches the 200ms the launcher mark already uses, so the two
          // header marks respond at the same speed.
          transition: 'transform 200ms ease-out',
        }}
      >
        {DOTS.map((d, i) => (
          <circle key={i} cx={d.cx} cy={d.cy} r={d.r} fill={d.fill} />
        ))}
      </g>
    </svg>
  )
}
