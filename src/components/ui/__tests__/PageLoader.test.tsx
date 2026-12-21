import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act } from '@testing-library/react'

// MIN_VISIBLE_MS is deliberately NOT imported: the 450ms hold it named was
// removed, the constant is retained at 0 only so an older import still resolves,
// and importing it unused is a typecheck error.
import { PageLoader, DELAY_MS, LOADER_ANCHOR } from '../PageLoader'

/**
 * The thresholds are the whole reason this component exists, so they are what
 * is tested. A spinner needs none of this; a phrased animation does.
 */

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const shown = (c: HTMLElement) => !!c.querySelector('[data-testid="page-loader"]')

describe('it does not flicker on a fast load', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows nothing at all before the delay', () => {
    // Most queries against a warm cache return inside this window, and a loader
    // that never appears beats one that flashes: the screen simply changes.
    const { container } = render(<PageLoader loading />)
    expect(shown(container)).toBe(false)
    tick(DELAY_MS - 20)
    expect(shown(container)).toBe(false)
  })

  it('never appears when the wait finishes inside the delay', () => {
    const { container, rerender } = render(<PageLoader loading />)
    tick(DELAY_MS - 50)
    rerender(<PageLoader loading={false} />)
    tick(1000)
    expect(shown(container)).toBe(false)
  })

  it('appears once the wait has proved itself long', () => {
    const { container } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    expect(shown(container)).toBe(true)
  })
})

/*
 * ── 2026-12-20: the approved loading contract ─────────────────────────────
 *
 * This block used to assert the OPPOSITE: that the loader held for 450ms once
 * shown, even when the data had already landed. That minimum was removed by
 * explicit decision, so these tests now assert the contract that replaced it.
 *
 * They are not relaxed. "Clears immediately" is a strictly stronger claim than
 * "clears within 450ms", and the stranding test below is kept verbatim in
 * intent, because the failure it guards -- a loader that never clears -- is
 * still possible for other reasons and is the worst outcome in this file.
 */
describe('it clears the moment the application is ready', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('clears immediately when the data lands just after it appeared', () => {
    // The case the old 450ms minimum deliberately delayed. A screen that is
    // ready to draw is never held back now.
    const { container, rerender } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    expect(shown(container)).toBe(true)

    rerender(<PageLoader loading={false} />)
    // No tick at all: not "cleared soon", cleared on the same commit.
    expect(shown(container)).toBe(false)
  })

  it('clears immediately after a long wait too', () => {
    const { container, rerender } = render(<PageLoader loading />)
    tick(DELAY_MS + 5000)
    expect(shown(container)).toBe(true)
    rerender(<PageLoader loading={false} />)
    expect(shown(container)).toBe(false)
  })

  it('never waits for an animation cycle to finish', () => {
    /*
     * Mode A rests 400ms and runs 2200ms per cycle. Becoming ready 1ms into the
     * animation must clear the loader at 1ms, not at the end of the phrase --
     * the explicit "never wait for completion of an animation cycle" rule.
     */
    const { container, rerender } = render(<PageLoader loading />)
    tick(DELAY_MS + 1)
    expect(shown(container)).toBe(true)
    rerender(<PageLoader loading={false} />)
    expect(shown(container)).toBe(false)
  })

  it('does not strand the loader on screen forever', () => {
    const { container, rerender } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    rerender(<PageLoader loading={false} />)
    tick(5000)
    expect(shown(container)).toBe(false)
  })

  it('leaves no timer that can fire after the loader is gone', () => {
    /*
     * The removed hold was a setTimeout that outlived readiness by design. With
     * it gone, going ready must leave NOTHING pending -- a stale timer is how a
     * loader reappears after the screen has drawn, or warns about setting state
     * on an unmounted tree.
     */
    const { container, rerender, unmount } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    rerender(<PageLoader loading={false} />)
    expect(shown(container)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    unmount()
    tick(10000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels the pending appearance when a fast load finishes inside the delay', () => {
    // The loader must never appear at all here, and must leave no timer.
    const { container, rerender, unmount } = render(<PageLoader loading />)
    tick(DELAY_MS - 50)
    rerender(<PageLoader loading={false} />)
    tick(1000)
    expect(shown(container)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    unmount()
  })

  it('survives loading flapping true/false/true without duplicating timers', () => {
    const { container, rerender } = render(<PageLoader loading />)
    tick(50)
    rerender(<PageLoader loading={false} />)
    rerender(<PageLoader loading />)
    rerender(<PageLoader loading={false} />)
    rerender(<PageLoader loading />)
    // Exactly one pending appearance timer, however many times it flapped.
    expect(vi.getTimerCount()).toBe(1)
    tick(DELAY_MS + 10)
    expect(shown(container)).toBe(true)
  })

  it('unmounting mid-wait leaves nothing pending', () => {
    const { unmount } = render(<PageLoader loading />)
    tick(50)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    tick(10000)
  })
})

describe('it announces itself without interrupting', () => {
  it('is a polite status region', () => {
    vi.useFakeTimers()
    const { container } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    const el = container.querySelector('[data-testid="page-loader"]')!
    expect(el.getAttribute('role')).toBe('status')
    expect(el.getAttribute('aria-live')).toBe('polite')
    vi.useRealTimers()
  })

  it('carries the mark, which labels itself', () => {
    vi.useFakeTimers()
    const { container } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    const motion = container.querySelector('[data-testid="tesseract-motion"]')
    expect(motion).toBeTruthy()
    // "labels itself" is the point of this test, so assert the label rather than
    // only the element: the engine puts role/aria-label on the <svg> it mounts.
    const svg = motion!.querySelector('svg')!
    expect(svg.getAttribute('role')).toBe('img')
    expect(svg.getAttribute('aria-label')).toBeTruthy()
    vi.useRealTimers()
  })
})

describe('one figure across the whole cold start', () => {
  it('draws the same mark the boot splash paints, at the same size', () => {
    // The pre-JS splash in index.html renders the resting frame at 96px from
    // the same geometry module. Matching here is what makes React's mount a
    // handover rather than a second loading screen.
    vi.useFakeTimers()
    const { container } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    // 2026-12-20: Mode A replaced the resting mark here. The handover invariant
    // is UNCHANGED and is the reason this test exists -- the splash and React's
    // first frame must occupy the same box in the same coordinate space, or the
    // mount reads as a second loading screen instead of a continuation.
    //
    // The 96px box moved to the host element and the coordinate space stayed on
    // the <svg>, so both halves are still asserted, just one level apart. The
    // engine's resting frame is drawn from the same VERTICES/EDGES the splash
    // uses, and Mode A opens on that resting frame, so the first thing React
    // paints is what the splash was already showing.
    const host = container.querySelector('[data-testid="tesseract-motion"]') as HTMLElement
    expect(host.style.width).toBe('96px')
    expect(host.style.height).toBe('96px')
    const svg = host.querySelector('svg')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 100 100')
    vi.useRealTimers()
  })
})

describe('every loading state sits in the same place', () => {
  it('anchors to the viewport, not to whatever box it is rendered in', () => {
    // Centred in its parent, the mark landed BELOW the app header — so it
    // stepped down the screen as the pre-JS boot element handed over to it,
    // midway through a single wait. Fixed and centred matches the boot
    // element on every screen, with no header height to guess at: that header
    // carries `env(safe-area-inset-top)` and is a different height on every
    // device, so any padding-based fix would be a guess.
    vi.useFakeTimers()
    const { container } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    const el = container.querySelector('[data-testid="page-loader"]')!
    expect(el.className).toContain(LOADER_ANCHOR)
    vi.useRealTimers()
  })

  it('does not swallow the header it is drawn over', () => {
    // The overlay is transparent, so the chrome underneath stays visible —
    // which is the reason it can cover the screen rather than sit below it.
    vi.useFakeTimers()
    const { container } = render(<PageLoader loading />)
    tick(DELAY_MS + 10)
    expect(container.querySelector('[data-testid="page-loader"]')!.className)
      .toContain('pointer-events-none')
    vi.useRealTimers()
  })

  it('can still be told to belong to a panel', () => {
    vi.useFakeTimers()
    const { container } = render(<PageLoader loading inline />)
    tick(DELAY_MS + 10)
    const el = container.querySelector('[data-testid="page-loader"]')!
    expect(el.className).not.toContain('fixed')
    vi.useRealTimers()
  })
})
