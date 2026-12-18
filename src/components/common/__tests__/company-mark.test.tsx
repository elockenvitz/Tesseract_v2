import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CompanyMark } from '../CompanyMark'
import { markTextClass, monogramFor, markPaletteIndex, MARK_PALETTE } from '../company-mark-identity'

/**
 * The shared company mark.
 *
 * Two properties carry the weight. The colour must be STABLE, because the
 * whole point is that AAPL looks like itself in search and on the header.
 * And the mark must never make a network request on its own initiative,
 * because the obvious implementation (a public logo endpoint keyed on the
 * ticker) would both leak every search keystroke to a third party and put
 * someone else's trademark into a commercial product unlicensed.
 */

describe('the monogram survives real ticker shapes', () => {
  /*
   * ── These three tests specified the defect ───────────────────────────
   *
   * They asserted 'AA' for AAPL, 'BR' for BRK.B and 'NV' for NVDA, and they
   * passed, so a mark that told the reader almost nothing looked like the
   * contract. On a buy-side screen `AA` is worse than uninformative: it is
   * Alcoa's real ticker.
   *
   * The ticker is the mark in this product. Corrected rather than deleted,
   * so the change of intent stays visible in the diff.
   */
  it('draws the whole ticker, not a two-letter slice of it', () => {
    expect(monogramFor('AAPL', 'Apple Inc.')).toBe('AAPL')
    expect(monogramFor('NVDA')).toBe('NVDA')
    expect(monogramFor('CAT')).toBe('CAT')
    expect(monogramFor('V')).toBe('V')
    // The specific regression.
    expect(monogramFor('AAPL')).not.toBe('AA')
  })

  it('trims an exchange or share-class suffix off the symbol', () => {
    // The segment after the separator qualifies the listing; it is not what
    // identifies the company at a glance. The full symbol stays in the
    // accessible label.
    expect(monogramFor('BRK.B')).toBe('BRK')
    expect(monogramFor('RDS-A')).toBe('RDS')
    expect(monogramFor('0700.HK')).toBe('0700')
  })

  it('never draws more than four characters', () => {
    expect(monogramFor('GOOGL')).toHaveLength(4)
    expect(monogramFor('ABCDEFGH')).toHaveLength(4)
  })

  it('handles a single-letter ticker without padding it', () => {
    expect(monogramFor('V', 'Visa Inc.')).toBe('V')
  })

  it('falls back to initials when there is no ticker at all', () => {
    expect(monogramFor(null, 'Morgan Stanley')).toBe('MS')
    expect(monogramFor('', 'Caterpillar')).toBe('CA')
  })

  it('never returns punctuation', () => {
    for (const t of ['...', '-', '  ', '.A']) {
      expect(monogramFor(t, null)).toMatch(/^[A-Z0-9]{1,2}$|^—$/)
    }
  })

  it('has something to render with no inputs', () => {
    expect(monogramFor(null, null)).toBe('—')
  })
})

describe('the colour is an identity cue, so it must be stable', () => {
  it('gives the same symbol the same index every time', () => {
    const a = markPaletteIndex('AAPL')
    for (let i = 0; i < 25; i++) expect(markPaletteIndex('AAPL')).toBe(a)
  })

  it('separates the tickers a user actually compares', () => {
    // Not a hash-quality claim — just that these four, which sit together
    // in a search for common large caps, do not collapse to one colour.
    const idx = ['AAPL', 'MSFT', 'CAT', 'MS'].map(markPaletteIndex)
    expect(new Set(idx).size).toBeGreaterThan(1)
  })

  it('is in range for every input, including empty', () => {
    for (const s of ['', 'A', 'AAPL', 'BRK.B', '0700.HK', 'X'.repeat(200)]) {
      const i = markPaletteIndex(s)
      expect(Number.isInteger(i)).toBe(true)
      expect(i).toBeGreaterThanOrEqual(0)
      expect(i).toBeLessThan(MARK_PALETTE.length)
    }
  })
})

describe('the component renders without reaching the network', () => {
  it('draws a monogram, not an image, when no src is given', () => {
    render(<CompanyMark symbol="AAPL" name="Apple Inc." />)
    const mark = screen.getByTestId('company-mark')
    expect(mark.textContent).toBe('AAPL')
    expect(mark.tagName).toBe('SPAN')
  })

  it('names the security for a screen reader', () => {
    render(<CompanyMark symbol="CAT" name="Caterpillar Inc." />)
    expect(screen.getByLabelText('CAT (Caterpillar Inc.)')).toBeTruthy()
  })

  it('renders an img only when a caller supplies a licensed url', () => {
    const { container } = render(<CompanyMark symbol="AAPL" src="https://example.test/a.png" />)
    const img = container.querySelector('img')
    expect(img).toBeTruthy()
    expect(img?.getAttribute('loading')).toBe('lazy')
  })

  /**
   * Non-vacuity for the claim above: no caller in the application passes
   * `src`, so the img branch is unreachable in production today. If that
   * changes, this is the test that should be revisited alongside the
   * licensing question — not silently satisfied by a new logo provider.
   */
  it('has no src from any application caller yet', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const root = resolve(__dirname, '../../../../')
    for (const f of ['src/components/search/GlobalSearch.tsx', 'src/components/asset/AssetWorkspaceHeader.tsx']) {
      const s = readFileSync(resolve(root, f), 'utf8')
      const at = s.indexOf('<CompanyMark')
      expect(at, f).toBeGreaterThan(-1)
      expect(s.slice(at, s.indexOf('/>', at)), f).not.toContain('src=')
    }
  })

  it('keeps one box size whichever branch renders', () => {
    const { container: a } = render(<CompanyMark symbol="AAPL" size="md" />)
    const { container: b } = render(<CompanyMark symbol="AAPL" size="md" src="https://example.test/a.png" />)
    const cls = (el: Element | null) => (el?.getAttribute('class') ?? '')
    for (const dim of ['h-9', 'w-9']) {
      expect(cls(a.firstElementChild), dim).toContain(dim)
      expect(cls(b.firstElementChild), dim).toContain(dim)
    }
  })
})

/*
 * The box is fixed so a results list cannot reflow as marks render, which
 * means a four-character ticker has to shrink to fit the square a
 * one-character ticker sits in. These assert the type actually steps down —
 * without that, AAPL draws at NVDA's size and overflows the box.
 */
describe('markTextClass', () => {
  it('steps the type down as the ticker gets longer', () => {
    const one = markTextClass(1, 'md')
    const four = markTextClass(4, 'md')
    expect(one).not.toBe(four)
  })

  it('keeps short tickers at the base size for each box', () => {
    expect(markTextClass(1, 'md')).toBe('text-xs')
    expect(markTextClass(2, 'md')).toBe('text-xs')
    expect(markTextClass(1, 'lg')).toBe('text-sm')
    expect(markTextClass(1, 'sm')).toBe('text-[10px]')
  })

  it('returns a class for every length, including out-of-range', () => {
    for (const size of ['sm', 'md', 'lg'] as const) {
      for (const n of [0, 1, 2, 3, 4, 9]) {
        expect(markTextClass(n, size)).toMatch(/^text-/)
      }
    }
  })

  it('scales a real four-letter ticker in the rendered mark', () => {
    render(<CompanyMark symbol="AAPL" name="Apple Inc." size="md" />)
    const mark = screen.getByTestId('company-mark')
    expect(mark.textContent).toBe('AAPL')
    // Four characters must not render at the two-character size.
    expect(mark.className).toContain(markTextClass(4, 'md'))
    expect(mark.className).not.toContain('text-xs ')
  })
})

/**
 * `prefer="name"` — the Asset Page header printed a coloured square reading
 * "NVDA" immediately left of the word "NVDA" in 2xl bold. There is no company
 * logo anywhere in this system to put there instead (no logo column, no
 * domain column, on `assets` or any of the other 315 relations), so the mark
 * stays a monogram; it just stops saying the same thing twice.
 */
describe('a header mark beside the ticker does not repeat it', () => {
  it('draws the brand initials, not the ticker', () => {
    expect(monogramFor('NVDA', 'NVIDIA Corporation', 'name')).toBe('NV')
  })

  it('strips the legal form, which would otherwise name another company', () => {
    /* "NVIDIA Corporation" naively initialled is "NC". */
    expect(monogramFor('AAPL', 'Apple Inc.', 'name')).toBe('AP')
    expect(monogramFor('MSFT', 'Microsoft Corporation', 'name')).toBe('MI')
    expect(monogramFor('UNH', 'UnitedHealth Group Incorporated', 'name')).toBe('UN')
    expect(monogramFor('LLY', 'Eli Lilly and Company', 'name')).toBe('EL')
  })

  it('initials two real words when the name has two', () => {
    expect(monogramFor('TMO', 'Thermo Fisher Scientific Inc.', 'name')).toBe('TF')
  })

  it('falls back to the ticker when there is no name at all', () => {
    /* An em dash in the header would read as missing data, not as a mark. */
    expect(monogramFor('ANT', null, 'name')).toBe('ANT')
    expect(monogramFor('ANT', '   ', 'name')).toBe('ANT')
  })

  it('leaves every other surface on the ticker', () => {
    /* Lists and All Assets scan by ticker at 24px, where "TF" identifies
       nothing. The default must not have moved. */
    expect(monogramFor('TMO', 'Thermo Fisher Scientific Inc.')).toBe('TMO')
    expect(monogramFor('NVDA', 'NVIDIA Corporation')).toBe('NVDA')
  })

  it('keeps one colour per company across both forms', () => {
    /* The hue is the cross-surface identity, and it is seeded on the symbol.
       If this ever diverges, the same company looks like two. */
    render(<CompanyMark symbol="NVDA" name="NVIDIA Corporation" prefer="name" />)
    const named = screen.getByTestId('company-mark')
    const hue = MARK_PALETTE[markPaletteIndex('NVDA')]
    expect(named.className).toContain(hue.split(' ')[0])
    expect(named).toHaveTextContent('NV')
  })
})
