import { useEffect, useState } from 'react'

import { TesseractLoader } from './TesseractLoader'

/**
 * The branded loader, with the timing a branded loader needs.
 *
 * ── Why a spinner could go straight in and this cannot ────────────────────
 *
 * A spinner is a stateless loop: every frame looks like every other frame, so
 * it can appear and vanish at any moment and still look deliberate. The
 * Tesseract is a PHRASED animation — invert, turn, invert, over 4.5 seconds —
 * and a phrase cut off after 150ms is not a shortened phrase, it is a flicker.
 * Dropping it into 300 call sites unchanged would have traded a neutral
 * indicator for a mark that glitches on every fast query.
 *
 * So two thresholds, which is what makes the swap safe:
 *
 * **A delay before it appears.** Under `DELAY_MS` nothing renders at all.
 * Most queries in a warm cache return inside that window, and a loader that
 * never appears is better than one that flashes — the screen simply changes.
 * This is the older of the two rules and the one that matters most.
 *
 * ── 2026-12-20: the minimum visible time was REMOVED ─────────────────────
 *
 * There used to be a second rule here: having committed to showing the mark, it
 * stayed for `MIN_VISIBLE_MS` (450ms) even if the data landed immediately
 * after. The argument was that the delay alone just moves the flicker, since a
 * request taking 210ms would show the loader for 10ms.
 *
 * That argument is real but it was paid for in the wrong currency. The cost was
 * that a screen which was READY TO DRAW was held back — a load finishing at
 * 210ms kept the reader waiting until 650ms, and the application was made
 * slower to make an animation look better. The approved contract is that the
 * application renders the moment it is ready, always.
 *
 * The 200ms delay stays and does the real work: it is the rule that stops most
 * flickers, because a warm query returns inside it and the loader never appears
 * at all. What remains possible is a narrow case — a load finishing just after
 * 200ms shows the mark briefly. That is accepted deliberately in exchange for
 * never making anyone wait on a frame.
 *
 * Note that the original "a phrase cut off is a flicker" reasoning is also
 * weaker now than when it was written: Mode A rests for 400ms per cycle rather
 * than running a 4.5s three-beat phrase, so there is less of a phrase to cut.
 *
 * ── Where this belongs, and where it does not ─────────────────────────────
 *
 * Route-level loads, where this IS the screen and the reader has nothing else
 * to look at. Not buttons: at 16px the mark is twenty-four projected edges in a
 * space that can carry one stroke, and it resolves to a smudge — a rotating arc
 * stays legible there and the button already says "Saving…". Not content areas
 * with a known shape either; a skeleton says what is coming, and a loader of
 * any kind says only that nothing is here yet.
 */

/**
 * Long enough that a warm query never trips it, short enough that a cold one
 * does not feel unanswered. The usual quoted floor for "instant" is 100ms and
 * the usual ceiling for "responsive" is around 300.
 */
export const DELAY_MS = 200

/**
 * There is deliberately no minimum visible duration.
 *
 * Kept as a named export at 0 so a caller or test that still imports it reads
 * as "no hold" rather than failing to resolve, and so the intent is greppable:
 * the absence of a hold here is a decision, not an oversight someone should
 * helpfully restore. Nothing in the component reads it.
 */
export const MIN_VISIBLE_MS = 0

interface PageLoaderProps {
  /** Whether the thing being waited on is still pending. */
  loading?: boolean
  text?: string
  size?: number
  /**
   * Centre within the parent instead of the viewport.
   *
   * Almost never what you want — see `LOADER_ANCHOR`. Kept for a loader that
   * genuinely belongs to a panel rather than to the screen.
   */
  inline?: boolean
  className?: string
}

/**
 * Whether to paint a loader right now, given how long the wait has run.
 *
 * Exported so the thresholds are testable without a timer-driven render, and
 * so the two rules can be read as one function rather than inferred from two
 * `setTimeout` calls.
 */
export function useDeferredLoading(loading: boolean): boolean {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!loading) {
      /*
       * Ready: clear immediately, with no timer at all. This is the half of the
       * contract that was previously a 450ms setTimeout, and it is now
       * synchronous — there is nothing to schedule, so there is nothing that can
       * fire after an unmount or outlive a navigation.
       *
       * Setting state to a value it already holds is a no-op in React, so the
       * common case (never became visible) costs no render.
       */
      setVisible(false)
      return
    }
    // Still waiting: nothing at all until the wait has proved itself long. The
    // cleanup cancels this on unmount and on any change of `loading`, so a fast
    // load that resolves inside the window never shows the loader and never
    // leaves a timer behind.
    const t = setTimeout(() => setVisible(true), DELAY_MS)
    return () => clearTimeout(t)
  }, [loading])

  return visible
}

/**
 * One vertical anchor for every loading state in the app.
 *
 * ── Why the viewport and not the container ────────────────────────────────
 *
 * The pre-JS boot element is `position: fixed; inset: 0`, because at the moment
 * it paints there is no layout to belong to. Every React loader centred inside
 * whatever box it happened to be in — and those boxes sit BELOW the app header,
 * so the mark landed lower than the one it was replacing. The figure jumped
 * down the screen partway through a single wait, which is exactly the seam all
 * the phase work was there to remove.
 *
 * Fixed and centred puts every mark in the same place as the boot element, on
 * every screen, with no header height to guess at — and a guess is what any
 * padding-based fix would be, since the header carries
 * `env(safe-area-inset-top)` and is a different height on every device.
 *
 * `pointer-events-none` because this is transparent: the header underneath
 * stays visible and usable while the wait runs, which is the reason not to just
 * cover the screen instead.
 *
 * ── Why z-20, and not z-40 ────────────────────────────────────────────────
 *
 * It was z-40, which put it ABOVE the communication pane at z-30 — so opening
 * Quick Ideas on a phone and then letting anything behind it revalidate drew
 * the Tesseract mark on top of the open pane. A lazy tab chunk resolving was
 * enough to do it.
 *
 * z-40 was claiming boot-level ownership of the screen, and none of these
 * waits is the boot. First paint belongs to `#tesseract-boot-loader` in
 * index.html — a `position: fixed` element outside React that paints before
 * this component can exist, and at a moment when there is no pane to cover.
 * DashboardPage's post-boot branch says as much in its own comment: it renders
 * `null` until first paint has happened, and after that wants "the rest of the
 * app chrome" to stay visible. It could not, at z-40.
 *
 * So every React loader is a BACKGROUND wait, and sits below the things a
 * reader has deliberately opened:
 *
 *   z-[70]  nav drawer
 *   z-[60]  bottom sheet
 *   z-50    app header
 *   z-30    communication pane   ← Quick Ideas
 *   z-20    this                 ← background waits
 *   z-10    page content         ← what a wait may legitimately veil
 *
 * Not an arbitrary large number in the other direction either: raising the
 * pane would have left the same defect for the drawer and every sheet.
 */
export const LOADER_ANCHOR =
  'fixed inset-0 z-20 flex items-center justify-center pointer-events-none'

export function PageLoader({
  /*
   * The default stays 96: it is the COLD-START size.
   *
   * The approved hierarchy wants 48px for workspace-level waits, and it was
   * tempting to change this default to get all of them at once. That breaks the
   * handover invariant. The pre-JS splash paints the mark at 96px before any
   * JavaScript runs, and whichever loader React mounts first has to occupy the
   * same box in the same coordinate space or the mount reads as a SECOND
   * loading screen rather than a continuation of one wait. `PageLoader` is
   * sometimes that first mount.
   *
   * So the size is chosen per call site instead: 96 (the default) where the
   * wait can follow the splash, and an explicit `size={48}` where the
   * application chrome has already painted and only a region is resolving.
   */
  loading = true, text = 'Loading…', size = 96, inline = false, className = '',
}: PageLoaderProps) {
  const visible = useDeferredLoading(loading)
  if (!visible) return null
  return (
    <div
      data-testid="page-loader"
      // `role="status"` and `aria-live="polite"`: a screen reader gets told the
      // wait has begun without the announcement interrupting whatever is being
      // read. The mark itself is `role="img"` and carries its own label.
      role="status"
      aria-live="polite"
      className={`${inline ? 'flex h-full min-h-[240px] w-full items-center justify-center' : LOADER_ANCHOR} ${className}`}
    >
      <TesseractLoader size={size} text={text} compact />
    </div>
  )
}
