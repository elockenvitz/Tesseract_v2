import { useEffect, useRef, useState } from 'react'
import { mountTesseract, type TesseractPlayMode } from '../../lib/brand/tesseract-sequence'

/**
 * The React seam onto the approved animation engine.
 *
 * ONE SHARED SYSTEM. This renders nothing itself: it owns a host element and
 * hands it to `mountTesseract`, which is the same engine that drew the review
 * preview and which imports its VERTICES and EDGES from
 * `lib/brand/tesseract-geometry`. Geometry, resting orientation, camera and
 * depth shading are therefore not re-expressed here, and cannot drift from the
 * approved artwork by anything this file does.
 *
 * WHY A WRAPPER AND NOT A REWRITE IN JSX. The engine draws by mutating two
 * pooled <line> elements per edge inside one <svg>, reusing them across frames.
 * Expressing that as React state would re-render ~170 elements at 60fps for no
 * benefit, so the imperative mount stays and React owns only its lifetime.
 *
 * `background` MUST be the colour this actually sits on. The engine paints a
 * short gap line in that colour under each crossing edge to fake occlusion, so
 * a wrong value shows as notches where edges cross rather than as a wrong
 * backdrop. That is why callers pass a surface colour and not a theme name.
 */

/**
 * Find the colour this element is actually painted on.
 *
 * Walks up until it meets a non-transparent background, because the loader's
 * own host and several wrappers above it are transparent. Returns null when it
 * cannot tell, so the caller can fall back rather than guess wrong.
 *
 * This is resolved from the live DOM rather than hardcoded per theme on
 * purpose: the loader is mounted on at least four different surfaces (boot
 * screen, workspace panel, mobile dashboard, SSO callback), a hardcoded pair
 * would be wrong on most of them, and any future surface would silently get
 * notched crossings.
 */
function resolveSurface(from: HTMLElement | null): string | null {
  let node: HTMLElement | null = from
  while (node) {
    const bg = getComputedStyle(node).backgroundColor
    const m = bg.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?/)
    if (m && (m[4] === undefined || Number(m[4]) > 0.95)) {
      const hex = (n: string) => Number(n).toString(16).padStart(2, '0')
      return `#${hex(m[1] as string)}${hex(m[2] as string)}${hex(m[3] as string)}`.toUpperCase()
    }
    node = node.parentElement
  }
  return null
}

export interface TesseractMotionProps {
  /** Approved: 'tumble' for app/workspace loaders, 'dots' for ACT AI. */
  mode: TesseractPlayMode
  /** Rendered size in px. The engine picks its line weight from this. */
  size: number
  /**
   * Hex #RRGGBB of the surface underneath, when the caller knows it. Omit to
   * resolve it from the DOM, which is correct on any surface and follows theme
   * changes. Not a theme name — see above.
   */
  background?: string
  /** Per-cycle resting interval. 400ms for loaders; omit for native pacing. */
  holdMs?: number
  color?: string
  className?: string
  label?: string
}

export function TesseractMotion({
  mode,
  size,
  background,
  holdMs,
  color,
  className = '',
  label,
}: TesseractMotionProps) {
  const host = useRef<HTMLDivElement | null>(null)
  /*
   * Bumped when the theme flips, to force a remount against the new surface.
   * Without this the loader keeps painting its occlusion gaps in the old
   * theme's colour, which shows as notches at every crossing — the exact
   * failure the `background` contract exists to prevent, just delayed until
   * someone toggles the theme with a loader on screen.
   */
  const [themeTick, setThemeTick] = useState(0)

  useEffect(() => {
    const root = document.documentElement
    const obs = new MutationObserver(() => setThemeTick(t => t + 1))
    obs.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    const el = host.current
    if (!el) return
    /*
     * The teardown is the engine's own: it cancels the animation frame, removes
     * the prefers-reduced-motion listener and removes the SVG. Returning it
     * directly means there is one cleanup path rather than a second
     * reimplementation here that could fall out of step.
     *
     * `size` is in the dependency list because the engine reads `clientWidth`
     * once at mount to choose its line weight; a resize must remount to be
     * drawn correctly rather than scaling a stale weight.
     */
    return mountTesseract(el, {
      mode,
      background: background ?? resolveSurface(el) ?? '#FFFFFF',
      holdFirst: holdMs,
      ...(color ? { color } : {}),
      ...(label ? { label } : {}),
    })
  }, [mode, size, background, holdMs, color, label, themeTick])

  return (
    <div
      ref={host}
      className={className}
      style={{ width: size, height: size }}
      data-testid="tesseract-motion"
      data-mode={mode}
    />
  )
}

/**
 * The approved per-cycle rest for application loading states.
 *
 * Mode A rests for 1200ms natively, which is right when it opens the stitched
 * marketing sequence and wrong when it is the thing between someone and their
 * dashboard. Approved range was 300-500ms.
 */
export const LOADER_HOLD_MS = 400
