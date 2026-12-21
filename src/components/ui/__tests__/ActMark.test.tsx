import { describe, expect, it } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { ActMark } from '../ActMark'

/**
 * ACT AI's mark is the approved dots artwork, reproduced rather than redrawn.
 *
 * The defect these guard against is the one the whole branding assignment was
 * about: a component that LOOKS like the brand work but is actually a second,
 * slightly different drawing. The only way to catch that is to compare against
 * the approved file itself, so that is what the first test does.
 */

const ARTWORK = join(
  process.cwd(), 'public', 'brand', 'dots', 'tesseract-dots-icon-white.svg')

type Dot = { cx: string; cy: string; r: string; fill: string }

const dotsOf = (svg: string): Dot[] =>
  [...svg.matchAll(
    /<circle cx="([0-9.]+)" cy="([0-9.]+)" r="([0-9.]+)" fill="(#[0-9a-f]+)"/g)]
    .map(m => ({ cx: m[1], cy: m[2], r: m[3], fill: m[4] }))

describe('the ACT AI mark is the approved dots artwork', () => {
  it('reproduces every circle of the approved file, in order', () => {
    // Centres, radii and fills, against the artwork on disk. A redraw, a
    // re-projection or a "tidied up" palette fails here.
    const approved = dotsOf(readFileSync(ARTWORK, 'utf8'))
    expect(approved.length).toBe(13)

    const { container } = render(<ActMark />)
    const rendered = [...container.querySelectorAll('circle')].map(c => ({
      cx: c.getAttribute('cx')!,
      cy: c.getAttribute('cy')!,
      r: c.getAttribute('r')!,
      fill: c.getAttribute('fill')!,
    }))

    /*
     * Compared numerically, not as strings: the artwork writes `r="3.00"` and
     * `cy="49.10"`, and a JS number literal renders those as "3" and "49.1".
     * That is the same dot in the same place, so a string compare would fail
     * on formatting and tell us nothing about fidelity.
     */
    expect(rendered).toHaveLength(approved.length)
    approved.forEach((want, i) => {
      const got = rendered[i]
      expect(Number(got.cx)).toBeCloseTo(Number(want.cx), 2)
      expect(Number(got.cy)).toBeCloseTo(Number(want.cy), 2)
      expect(Number(got.r)).toBeCloseTo(Number(want.r), 2)
      expect(got.fill).toBe(want.fill)
    })
  })

  it('crops the icon padding so the mark is legible at control size', () => {
    /*
     * The supplied variants are 1024px app icons and carry icon padding: the
     * frame runs -6..106 while the dots span about 10.5..89.5. Rendered
     * uncropped at 20px the mark was a faint scatter of ~1px dots, visibly
     * lighter than the 32px cube next to it in the header.
     *
     * Asserted on the window, not on the dots, because the dots must NOT move
     * -- that is the fidelity test above. Only the frame tightens.
     */
    const { container } = render(<ActMark />)
    const [x, y, w, h] = container.querySelector('svg')!
      .getAttribute('viewBox')!.split(/\s+/).map(Number)
    expect(w).toBeCloseTo(80, 1)
    expect(h).toBeCloseTo(80, 1)
    expect(x).toBeCloseTo(10, 1)
    expect(y).toBeCloseTo(10, 1)
    // Tighter than the artwork's own frame, and still containing every dot.
    expect(w).toBeLessThan(112)
    expect(x).toBeLessThan(10.5)
    expect(x + w).toBeGreaterThan(89.5)
  })

  it('can show the full artwork frame when asked', () => {
    const { container } = render(<ActMark fill={1} />)
    expect(container.querySelector('svg')!.getAttribute('viewBox'))
      .toBe('-6 -6 112 112')
  })

  it('is untiled', () => {
    /*
     * Every supplied variant ships a background rect. In the header that would
     * be a coloured box that cannot pick up the button's pressed colours --
     * the exact defect that removed the previous gradient chip from this
     * control. The tile belongs to favicons and app icons.
     */
    const { container } = render(<ActMark />)
    expect(container.querySelectorAll('rect')).toHaveLength(0)
  })

  it('is not the cube', () => {
    // The pairing only works if the two marks stay different. The cube is
    // drawn with lines; the dots are drawn with circles.
    const { container } = render(<ActMark />)
    expect(container.querySelectorAll('line')).toHaveLength(0)
    expect(container.querySelectorAll('circle').length).toBeGreaterThan(0)
  })
})

describe('restrained hover', () => {
  it('rests until a pointer arrives, and settles again after it leaves', () => {
    const { container } = render(<ActMark />)
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('data-hovered')).toBe('false')
    fireEvent.mouseEnter(svg)
    expect(svg.getAttribute('data-hovered')).toBe('true')
    fireEvent.mouseLeave(svg)
    expect(svg.getAttribute('data-hovered')).toBe('false')
  })

  it('moves no vertex relative to another', () => {
    /*
     * The hover is a scale about the centre, deliberately NOT the Mode B
     * dissolve: Mode B opens on the cube, so playing it here would turn the
     * ACT AI mark into the Tesseract mark on every pointer crossing. Asserting
     * the circles themselves are untouched is what keeps that true.
     */
    const { container } = render(<ActMark />)
    const svg = container.querySelector('svg')!
    const geometry = () => [...container.querySelectorAll('circle')]
      .map(c => `${c.getAttribute('cx')},${c.getAttribute('cy')},${c.getAttribute('r')}`)
      .join(' ')

    const atRest = geometry()
    fireEvent.mouseEnter(svg)
    expect(geometry()).toBe(atRest)
  })

  it('can be opted out of, for placements that are not controls', () => {
    const { container } = render(<ActMark hover={false} />)
    const svg = container.querySelector('svg')!
    fireEvent.mouseEnter(svg)
    expect(svg.getAttribute('data-hovered')).toBe('false')
  })

  it('drops both the transition and the transform under reduced motion', () => {
    // An instantaneous scale is still motion.
    const { container } = render(<ActMark />)
    const g = container.querySelector('g')!
    expect(g.getAttribute('class')).toContain('motion-reduce:!transition-none')
    expect(g.getAttribute('class')).toContain('motion-reduce:!transform-none')
  })
})

describe('the pre-JS splash paints the approved cube', () => {
  it('is the approved geometry, not the August resting frame', () => {
    /*
     * The splash is inlined in index.html and paints before any JavaScript, so
     * it was showing the OLD cube on every cold load and then being replaced
     * by the approved one when React mounted. Two different cubes, one after
     * the other, on every boot.
     *
     * Asserted against the approved artwork's own first edge and against the
     * absence of the old renderer's signatures.
     */
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
    const splash = (html.match(
      /<div id="tesseract-boot-loader">[\s\S]*?<\/svg>/) || [])[0]
    expect(splash).toBeTruthy()

    // The approved artwork's first edge.
    expect(splash).toContain('x1="49.23" y1="48.67" x2="48.70" y2="47.75"')

    // The old engine's signatures: opacity depth, a 2.6 stroke, vertex circles.
    expect(splash).not.toContain('opacity=')
    expect(splash).not.toContain('stroke-width="2.6"')
    expect(splash).not.toContain('<circle')

    // Depth carried in colour means many distinct strokes, not one amber.
    const strokes = new Set((splash!.match(/stroke="#[0-9a-fA-F]{6}"/g) || []))
    expect(strokes.size).toBeGreaterThan(10)
  })

  it('uses the engine coordinate space, so the 96px loader continues it', () => {
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
    const splash = (html.match(
      /<div id="tesseract-boot-loader">[\s\S]*?<\/svg>/) || [])[0]!
    expect(splash).toContain('viewBox="0 0 100 100"')
  })

  it('occludes against the loader background it is actually painted on', () => {
    /*
     * The approved cube hides its far edges behind gap lines stroked in the
     * BACKGROUND colour. Ship the light variant's #F1F3F6 gaps onto the
     * splash's #f9fafb and those gaps show as pale streaks across the figure.
     */
    const html = readFileSync(join(process.cwd(), 'index.html'), 'utf8')
    const splash = (html.match(
      /<div id="tesseract-boot-loader">[\s\S]*?<\/svg>/) || [])[0]!
    const bg = (html.match(/#tesseract-boot-loader\s*\{[\s\S]*?background:\s*(#[0-9a-fA-F]{6})/) || [])[1]
    expect(bg).toBeTruthy()
    expect(splash.toLowerCase()).toContain(`stroke="${bg!.toLowerCase()}"`)
    expect(splash).not.toContain('#F1F3F6')
  })
})
