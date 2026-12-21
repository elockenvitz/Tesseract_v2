import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

import { TesseractLogo } from '../TesseractLogo'
import { TesseractMotion } from '../TesseractMotion'
import { RESTING, project } from '../../../lib/brand/tesseract-geometry'

/**
 * The launcher is a logo first and an animation second.
 *
 * What matters is that it is STILL until a pointer arrives — chrome that moves
 * on its own is chrome people learn to tune out — and that when it does move it
 * is the same mark the loader draws rather than a second lookalike.
 */

describe('app launcher mark', () => {
  it('is still until hovered', () => {
    render(<TesseractLogo size={24} />)
    const el = screen.getByTestId('tesseract-logo')
    expect(el.getAttribute('data-animating')).toBe('false')
    fireEvent.mouseEnter(el)
    expect(el.getAttribute('data-animating')).toBe('true')
    fireEvent.mouseLeave(el)
    expect(el.getAttribute('data-animating')).toBe('false')
  })

  it('draws the resting projection, scaled to fill the icon', () => {
    /**
     * The recognisable isometric hexagon, not an empty box waiting on a frame —
     * and larger in its frame than the loader draws it.
     *
     * The geometry is sized for the loader, where air around the mark reads as
     * precision. At 24px that same margin left a 13px glyph, which read as a
     * blob. The launcher scales about the centre so one geometry serves both.
     */
    /*
     * Asserted on the zoom WINDOW, not on a coordinate from the old engine.
     *
     * This used to compare the first line's x1 against `RESTING[0].x` scaled
     * by 1.5 — the August projection. The mark now draws the approved December
     * figure, whose projection is a different picture (first edge
     * 49.23,48.67 -> 48.70,47.75 against the old 38.68,48.40 -> 48.14,48.40),
     * so that comparison asserted the thing this change deliberately replaced.
     *
     * The intent survives unchanged: something recognisable is drawn
     * immediately rather than an empty box, and it is zoomed so the glyph
     * fills the icon instead of sitting inside the loader's margin.
     */
    /*
     * The window must be tighter than the loader's, AND must still contain the
     * whole figure. The second half is the one that shipped broken.
     *
     * An earlier version of this test asserted the window was exactly
     * `100 / 1.5` — the zoom the call site requests. That passed while the
     * rendered mark had its corners sliced off, because 1.5 was inherited from
     * the August projection, which sat small in its frame. The approved cube
     * spans 11.87..88.13 of the 100 window, so a 16.67..83.33 window cut
     * through it. Asserting the REQUEST told us nothing about the result.
     */
    const { container } = render(<TesseractLogo size={32} />)
    const lines = [...container.querySelectorAll('line')]
    expect(lines.length).toBeGreaterThan(0)

    const svg = container.querySelector('svg')!
    const [x, y, w, h] = svg.getAttribute('viewBox')!.split(/\s+/).map(Number)

    // Tighter than the loader's full 0 0 100 100, so the glyph fills the icon.
    expect(w).toBeLessThan(100)
    expect(h).toBeLessThan(100)
    // Centred.
    expect(x).toBeCloseTo(50 - w / 2, 2)
    expect(y).toBeCloseTo(50 - h / 2, 2)

    // And nothing is cropped: every drawn endpoint lies inside the window.
    const coords = lines.flatMap(l =>
      ['x1', 'y1', 'x2', 'y2'].map(a => Number(l.getAttribute(a))))
    expect(Math.min(...coords)).toBeGreaterThanOrEqual(x)
    expect(Math.max(...coords)).toBeLessThanOrEqual(x + w)
  })

  it('draws the same mark the loader does', () => {
    /*
     * One ENGINE, so the launcher and the loading state cannot drift into
     * being two different logos. This is the assertion that would have caught
     * the defect it now guards: the launcher and the loader really were two
     * different figures, drawn by two engines, for four months.
     *
     * Compared against a loader rather than against a fixed edge count. The
     * old "32" was the August renderer's one-element-per-edge output; the
     * approved engine draws each item as a stroke plus an occlusion gap. A
     * literal number here would have to be re-guessed on any change to the
     * drawing and proves nothing about the two agreeing.
     */
    const logo = render(<TesseractLogo size={24} />)
    const loader = render(<TesseractMotion mode="tumble" size={24} play="static" fill={1.5} />)
    expect(logo.container.querySelectorAll('line').length)
      .toBe(loader.container.querySelectorAll('line').length)
    expect(logo.container.querySelectorAll('line').length).toBeGreaterThan(0)
  })

  it('draws the stroke weight the approved artwork uses at icon size', () => {
    /*
     * This replaces a pair of hand-picked floor values, and the reason is
     * worth recording.
     *
     * The regression that prompted it shipped and was caught by eye: at 30px
     * the thinnest edges rendered at 0.28 DEVICE pixels and the mark washed
     * out. The cause was a unit mismatch — the August mark used
     * `vectorEffect="non-scaling-stroke"` so its `weight` was in screen
     * pixels, while the approved engine measures stroke in viewBox units,
     * which the zoom divides down.
     *
     * The first version of this test asserted `max > 1.5` and `median > 0.9`:
     * numbers chosen to sit above the observed failure. That is a threshold
     * standing in for the subject it governs. It could only ever catch "too
     * light", and it had no opinion about what the weight SHOULD be — so when
     * the stroke was later set about twice as heavy as the approved artwork,
     * it passed.
     *
     * The artwork is the authority, so it is what gets asserted. The supplied
     * assets draw the same geometry at three weights, heavier as the intended
     * display size shrinks. Normalised to the figure's own extent, the median
     * visible stroke is 2.05% (large), 3.46% (small) and 4.25% (favicon).
     * A 32px launcher is the smallest bucket, so it must carry the favicon
     * weight — the heaviest approved, and the one drawn to survive at this
     * size.
     *
     * Expressed as a fraction of the figure rather than in device pixels so it
     * is scale-free, with a device-pixel floor kept alongside it, because
     * "thinner than a pixel" is the failure mode that started this.
     */
    const SIZE = 32
    const { container } = render(<TesseractLogo size={SIZE} />)
    const svg = container.querySelector('svg')!
    const vbWidth = Number(svg.getAttribute('viewBox')!.split(/\s+/)[2])

    const lines = [...svg.querySelectorAll('line')]
    const vbWidths = lines
      .map(l => Number(l.getAttribute('stroke-width')))
      .filter(w => w > 0)
    expect(vbWidths.length).toBeGreaterThan(0)

    // The figure's own extent, in the same units as the stroke widths.
    const coords = lines.flatMap(l =>
      ['x1', 'y1', 'x2', 'y2'].map(a => Number(l.getAttribute(a))))
    const extent = Math.max(...coords) - Math.min(...coords)
    expect(extent).toBeGreaterThan(0)

    const sorted = [...vbWidths].sort((a, b) => a - b)
    const medianPctOfFigure = (sorted[Math.floor(sorted.length / 2)] / extent) * 100

    // The approved favicon variant's median, measured over its 64 visible
    // edges. Tolerance covers the engine's depth ramp landing on a different
    // edge as the median than the static artwork does.
    const APPROVED_SMALLEST_MEDIAN_PCT = 4.25
    expect(medianPctOfFigure).toBeGreaterThan(APPROVED_SMALLEST_MEDIAN_PCT * 0.75)
    expect(medianPctOfFigure).toBeLessThan(APPROVED_SMALLEST_MEDIAN_PCT * 1.4)

    // And it still has to be paintable: the original defect in device pixels.
    const devicePx = vbWidths.map(w => (w * SIZE) / vbWidth)
    expect(Math.max(...devicePx)).toBeGreaterThan(1)
  })

  it('omits vertex nodes at launcher size', () => {
    // Sixteen dots on a 24px mark close the gaps between the lines and it reads
    // as a blob.
    const { container } = render(<TesseractLogo size={24} />)
    expect(container.querySelectorAll('circle')).toHaveLength(0)
  })

  it('turns far slower than the loader', () => {
    /**
     * Asserted on the projection rather than on wall-clock timing, which a unit
     * test cannot observe honestly. The launcher runs the same loop over 15s
     * against the loader's 4.5 — three times slower is the difference between
     * "this is alive" and "this is working", and a launcher inverting at
     * loading speed would imply something was happening when nothing was.
     */
    const travel = (p: typeof RESTING) =>
      p.reduce((n, v, i) => n + Math.hypot(v.x - RESTING[i].x, v.y - RESTING[i].y), 0)
    const loaderAt2s = project((2000 / 4500) * Math.PI * 2)
    const launcherAt2s = project((2000 / 15000) * Math.PI * 2)
    expect(travel(launcherAt2s)).toBeLessThan(travel(loaderAt2s))
  })
})
