import { TesseractMotion } from './TesseractMotion'

/**
 * The brand mark, drawn by the approved December engine.
 *
 * ── What this replaces, and why it had to ────────────────────────────────
 *
 * This component used to draw its own SVG from `lib/brand/tesseract-draw`
 * and `RESTING` in `lib/brand/tesseract-geometry` — the August engine. The
 * December branding work added a second engine, `lib/brand/tesseract-sequence`,
 * and wired it into exactly two surfaces: the loader and ACT AI. Everything
 * else in the application and on the marketing site still came through here,
 * so nine placements went on drawing the old figure.
 *
 * The two were not the same picture. Sharing `VERTICES` and `EDGES` was not
 * enough, because the projection, the line weights and the depth model all
 * live downstream of those:
 *
 *   approved artwork   first edge 49.23,48.67 -> 48.70,47.75
 *                      stroke-width 1.17, depth carried in COLOUR (#fbd68e)
 *   August resting     first edge 38.68,48.40 -> 48.14,48.40
 *                      stroke-width 2.6, depth carried in OPACITY, 32 edges
 *
 * So this is now a thin adapter onto the approved engine rather than a second
 * renderer. There is one picture in the product again.
 *
 * ── Why the props did not change ─────────────────────────────────────────
 *
 * Nine call sites pass `size`, `periodMs`, `animate`, `weight`, `fill` and
 * `showNodes`, several with values tuned for a specific placement. Changing
 * the signature would have meant editing all nine in the same change, which
 * is how a visual regression gets into four of them unnoticed. The surface
 * stays; what it draws underneath is what moved.
 *
 * `showNodes` is the one prop with no counterpart. The approved figure owns
 * when its vertices appear — that is Mode B's whole subject — so the flag is
 * accepted and ignored rather than silently changing the mode under a caller
 * that asked for a still logo. It is marked deprecated so the call sites can
 * be cleaned up separately from this change.
 */

interface TesseractMarkProps {
  size: number
  /** Duration of one full pass while animating, ms. */
  periodMs: number
  animate: boolean
  /**
   * @deprecated Accepted for call-site compatibility and ignored.
   *
   * This was a SCREEN-pixel width: the August mark drew with
   * `vectorEffect="non-scaling-stroke"`, so `weight={1.4}` meant 1.4 device
   * pixels whatever the figure was scaled to. The approved engine measures
   * stroke in viewBox units, which the zoom then scales down.
   *
   * Passing the old number straight through treated one unit as the other and
   * made every logo render far too light — at 30px the thinnest edges came out
   * at 0.28 device pixels, below what a display can paint, so the line work
   * washed out. The engine picks its own width from the rendered size, which
   * is what keeps the approved weights in proportion.
   */
  weight?: number
  /**
   * @deprecated The approved figure owns its own vertex nodes. Accepted for
   * call-site compatibility and ignored.
   */
  showNodes?: boolean
  /**
   * Zoom about the centre.
   *
   * Clamped by the engine so it cannot crop the figure. Callers inherited
   * `1.5` from the August projection, which sat small in its frame; the
   * approved cube already fills about 76% of the window, so that value is now
   * a request the engine will quietly reduce rather than an instruction.
   */
  fill?: number
  className?: string
  /** Hex #RRGGBB of the surface underneath. Resolved from the DOM if omitted. */
  background?: string
  /**
   * One pass on mount, then the resting frame. Overrides `animate`, which is
   * a continuous loop — an entrance that looped would not be an entrance.
   */
  entrance?: boolean
}

export function TesseractMark({
  size, periodMs, animate, fill = 1, className, background,
  entrance = false,
}: TesseractMarkProps) {
  return (
    <TesseractMotion
      /*
       * Mode A, always. The approved hierarchy gives the depth tumble to the
       * mark and to the loaders, and reserves the dissolve to dots for ACT AI
       * thinking. A logo that dissolved would read as the assistant working.
       */
      mode="tumble"
      size={size}
      play={entrance ? 'once' : animate ? 'loop' : 'static'}
      periodMs={periodMs}
      /* No `lineWidth`: the engine derives it from the rendered size, which is
         how the approved weights stay in proportion. See `weight` above. */
      fill={fill}
      label="Tesseract"
      {...(className ? { className } : {})}
      {...(background ? { background } : {})}
    />
  )
}
