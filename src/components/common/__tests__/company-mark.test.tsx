import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

/**
 * The shared company mark, after monograms were removed.
 *
 * This component used to draw a coloured square with the ticker in it when
 * no logo was available, and the tests here pinned that behaviour. Both are
 * gone. A real logo or nothing: an invented mark is not identity, and in a
 * list it dresses absent data up as present data.
 *
 * What the tests now defend is narrower and more important:
 *   - a missing logo renders NO ELEMENT, not a box and not a monogram;
 *   - the image source never leaves our origin;
 *   - a broken image collapses instead of leaving a broken-image glyph;
 *   - loading can never block a render.
 */
vi.mock('../../../lib/logos/manifest.json', () => ({
  default: { tickers: ['NVDA', 'AAPL'], acquiredAt: '2026-12-18T00:00:00Z' },
}))

const { CompanyMark } = await import('../CompanyMark')

describe('a security with a logo', () => {
  it('renders the local image', () => {
    render(<CompanyMark symbol="NVDA" name="NVIDIA Corporation" />)
    const img = screen.getByTestId('company-mark')
    expect(img.tagName).toBe('IMG')
    expect(img.getAttribute('src')).toBe('/logos/NVDA.png')
  })

  it('never points at the provider', () => {
    render(<CompanyMark symbol="AAPL" name="Apple Inc." />)
    const src = screen.getByTestId('company-mark').getAttribute('src')!
    expect(src).not.toContain('logo.dev')
    expect(src).not.toMatch(/^https?:/)
  })

  it('names the company for a screen reader', () => {
    render(<CompanyMark symbol="NVDA" name="NVIDIA Corporation" />)
    expect(screen.getByTestId('company-mark')).toHaveAttribute('alt', 'NVDA (NVIDIA Corporation)')
  })

  it('cannot block a render', () => {
    /* A logo is decoration. If it ever becomes eager and synchronous it can
       hold up the row it sits in, and in a virtualised table that is every
       row. */
    render(<CompanyMark symbol="NVDA" />)
    const img = screen.getByTestId('company-mark')
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img).toHaveAttribute('decoding', 'async')
  })
})

describe('a security with no logo renders no icon at all', () => {
  it('renders nothing, not a placeholder', () => {
    /* The whole point. A grey box reserved for an image that never arrives
       is the coloured monogram again in another colour. */
    const { container } = render(<CompanyMark symbol="ANT" name="Anthropic, PBC" />)
    expect(screen.queryByTestId('company-mark')).toBeNull()
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when there is no symbol', () => {
    const { container } = render(<CompanyMark name="Some Private Holding" />)
    expect(container).toBeEmptyDOMElement()
  })

  it('collapses when the image fails to load', () => {
    /* A file listed in the manifest but missing on disk must not leave a
       broken-image glyph in a results list. */
    render(<CompanyMark symbol="NVDA" />)
    const img = screen.getByTestId('company-mark')
    fireEvent.error(img)
    expect(screen.queryByTestId('company-mark')).toBeNull()
  })
})

describe('an explicit src overrides the lookup', () => {
  it('uses what the caller passed', () => {
    render(<CompanyMark symbol="ANT" src="/uploads/custom.png" />)
    expect(screen.getByTestId('company-mark').getAttribute('src')).toBe('/uploads/custom.png')
  })
})
