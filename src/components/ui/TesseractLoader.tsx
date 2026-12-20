import { TesseractMotion, LOADER_HOLD_MS } from './TesseractMotion'

/**
 * The branded loading state: the Tesseract turning through itself.
 *
 * The geometry, the schedules and the drawing all live in
 * `lib/brand/tesseract-geometry` and `TesseractMark`, shared with the app
 * launcher. This file is now only the loading COMPOSITION — the mark at a
 * readable size with a line of copy under it — because everything else was
 * identical to what the launcher needed, and a second copy would have drifted.
 *
 * See the geometry module for why the rotation is ZW rather than XW, why the
 * camera is isometric, and why the loop is phrased rather than constant.
 */

interface TesseractLoaderProps {
  size?: number
  className?: string
  showText?: boolean
  text?: string
  /**
   * Smaller type for in-surface use. The default is the app-boot treatment,
   * where the loader IS the screen and a large heading is right; inside the
   * feed it is one element among a header and a mode switch, and a heading
   * that size reads as an error state.
   */
  compact?: boolean
}

/*
 * ── 2026-12-20: Mode A, the approved application loading animation ──
 *
 * This drew `TesseractMark` on a 4500ms three-beat loop. It now plays Mode A
 * ("depth tumble") through the shared engine in `lib/brand/tesseract-sequence`,
 * which is the same code that drew the approved review preview and which takes
 * its VERTICES and EDGES from `lib/brand/tesseract-geometry`. One animation
 * system, one geometry.
 *
 * `TesseractMark` is NOT retired: it remains the static logo mark used by
 * `TesseractLogo` in the header, nav drawer, auth layout and landing page. This
 * change is scoped to the LOADING state.
 *
 * The resting interval is 400ms rather than Mode A's native 1200ms. 1200ms is
 * right when the mode opens the stitched marketing sequence and too long when
 * the animation is what stands between someone and their dashboard.
 *
 * Nothing here gates rendering. The loader is shown while data is in flight and
 * is unmounted the moment its caller has what it needs, mid-animation if that
 * is when it happens — there is no minimum display time and no "wait for the
 * animation to finish" anywhere in this file or in the engine.
 */

export function TesseractLoader({
  size = 80,
  className = '',
  showText = true,
  text = 'Loading...',
  compact = false,
}: TesseractLoaderProps) {
  return (
    <div className={`flex flex-col items-center justify-center ${className}`} data-testid="tesseract-loader">
      <TesseractMotion mode="tumble" size={size} holdMs={LOADER_HOLD_MS} />

      {showText && (
        <p className={compact
          ? 'mt-4 text-[13px] font-medium text-gray-500 dark:text-gray-400'
          : 'mt-6 text-2xl font-bold text-gray-900 dark:text-white'}>
          {text}
        </p>
      )}
    </div>
  )
}
