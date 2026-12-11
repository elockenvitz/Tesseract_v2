/**
 * Showing a price in the currency it is actually in.
 *
 * The bug these close was in every chart in the product: `$${v.toFixed(2)}`.
 * For a US book that is right by accident. For SHEL.L it is wrong twice over
 * — the currency is pounds, not dollars, and the number is in PENCE, so the
 * label understates the currency and overstates the magnitude a hundredfold
 * in the same breath, and the result looks like an ordinary price.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  classifyQuotingCurrency,
  displayMoney,
  formatMoney,
  resolveDisplayUnit,
  toDisplayValue,
} from '../currency'

const WIRE_SRC = readFileSync(
  resolve(__dirname, '../../../../supabase/functions/_shared/eodhd.ts'),
  'utf8',
)

/* ──────────────────────────── the GBp/GBP trap ─────────────────────────── */

describe('pence and pounds are never confused', () => {
  it('reads GBp as pence, reporting GBP with a GBX unit', () => {
    // Yahoo's spelling for London.
    expect(classifyQuotingCurrency('GBp')).toEqual({
      currency: 'GBP',
      currencyUnit: { code: 'GBX', majorCode: 'GBP', minorPerMajor: 100 },
    })
  })

  it('reads GBX as pence too, in any case', () => {
    // EODHD's spelling. No same-letters major counterpart, so case is safe.
    for (const spelling of ['GBX', 'gbx', 'GBx']) {
      expect(classifyQuotingCurrency(spelling).currencyUnit?.code, spelling).toBe('GBX')
    }
  })

  it('reads GBP as pounds, with NO minor unit', () => {
    /*
     * THE trap. `GBp` and `GBP` differ only by case. Any lookup that
     * lowercases first makes them equal, and then a pounds price gets
     * divided by 100 or a pence price does not — a hundredfold error in
     * whichever direction.
     */
    expect(classifyQuotingCurrency('GBP')).toEqual({ currency: 'GBP' })
    expect(classifyQuotingCurrency('GBP').currencyUnit).toBeUndefined()
  })

  it('keeps the same distinction for the other minor units', () => {
    expect(classifyQuotingCurrency('ZAc').currencyUnit?.code).toBe('ZAC')
    expect(classifyQuotingCurrency('ZAR').currencyUnit).toBeUndefined()
    expect(classifyQuotingCurrency('ILa').currencyUnit?.code).toBe('ILA')
    expect(classifyQuotingCurrency('ILS').currencyUnit).toBeUndefined()
  })

  it('upper-cases an ordinary code and states no unit', () => {
    expect(classifyQuotingCurrency('usd')).toEqual({ currency: 'USD' })
    expect(classifyQuotingCurrency(' cad ')).toEqual({ currency: 'CAD' })
  })

  it('says nothing at all when the provider said nothing', () => {
    for (const value of [undefined, null, '', '   ', 42, {}, []]) {
      expect(classifyQuotingCurrency(value), JSON.stringify(value)).toEqual({})
    }
  })

  it('agrees with the server copy of the same table', () => {
    /*
     * The rule is stated twice — here for the browser, and in the edge
     * function, which cannot be imported into the bundle. A drift means the
     * pence rule is fixed on one side only, and the two sides label the same
     * instrument differently.
     */
    expect(WIRE_SRC).toMatch(/MINOR_UNIT_EXACT/)
    expect(WIRE_SRC).toMatch(/GBp:\s*PENCE/)
    expect(WIRE_SRC).toMatch(/minorPerMajor:\s*100/)
    // And the server must not be lowercasing before the exact match.
    const fn = /export function classifyQuotingCurrency[\s\S]*?\n\}/.exec(WIRE_SRC)?.[0] ?? ''
    expect(fn, 'the server classifier was not found').not.toBe('')
    expect(fn.indexOf('MINOR_UNIT_EXACT')).toBeLessThan(fn.indexOf('toLowerCase'))
  })
})

/* ───────────────────────── no silent dollar default ────────────────────── */

describe('an unknown currency is never shown as dollars', () => {
  it('renders a bare number when nothing stated a currency', () => {
    /*
     * THE regression. A reader seeing `2,847.50` knows they do not know the
     * currency. A reader seeing `$2,847.50` believes something false. Only
     * the second can act on it and be wrong.
     */
    expect(formatMoney(2847.5)).not.toContain('$')
    expect(formatMoney(2847.5)).toBe('2,847.50')
    expect(displayMoney(2847.5, null).text).not.toContain('$')
    expect(displayMoney(2847.5, {}).text).not.toContain('$')
  })

  it('does not fall back to USD for a malformed code', () => {
    expect(formatMoney(100, 'DOLLARS')).toBe('100.00 DOLLARS')
    expect(formatMoney(100, 'X')).toBe('100.00 X')
    expect(formatMoney(100, 'DOLLARS')).not.toContain('$')
  })

  it('names a minor unit rather than attaching a major-unit symbol to it', () => {
    // An unconverted pence figure. `£2,847.50` would be the hundredfold lie.
    const out = formatMoney(2847.5, 'GBX')
    expect(out).toContain('GBX')
    expect(out).not.toContain('£')
  })

  it('reports a non-finite value as a dash, not as zero', () => {
    expect(formatMoney(Number.NaN)).toBe('—')
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe('—')
  })
})

/* ───────────────────────── the four required currencies ────────────────── */

describe('each currency renders as itself', () => {
  const textOf = (value: number, currency?: string) => formatMoney(value, currency)

  it('USD renders in dollars', () => {
    expect(textOf(241.3, 'USD')).toMatch(/\$\s?241\.30/)
  })

  it('CAD renders distinguishably from USD', () => {
    /*
     * The one that matters most, because a bare `$` is ambiguous between
     * them and SHOP.TO is in the book. `Intl` renders CAD as `CA$`.
     */
    const cad = textOf(132.45, 'CAD')
    const usd = textOf(132.45, 'USD')
    expect(cad).not.toBe(usd)
    expect(cad).toMatch(/CA\$|CAD|\$/)
    expect(cad).toContain('132.45')
  })

  it('EUR renders in euros', () => {
    const out = textOf(89.2, 'EUR')
    expect(out).toMatch(/€|EUR/)
    expect(out).toContain('89.20')
  })

  it('GBX converts to GBP with no hundredfold error', () => {
    const out = displayMoney(2847.5, {
      currency: 'GBP',
      currencyUnit: { code: 'GBX', majorCode: 'GBP', minorPerMajor: 100 },
    })
    expect(out.currency).toBe('GBP')
    expect(out.converted).toBe(true)
    expect(out.text).toContain('28.48')
    // And emphatically NOT the raw pence figure.
    expect(out.text).not.toContain('2,847')
    expect(out.text).toMatch(/£|GBP/)
  })

  it('GBP in pounds is left alone', () => {
    const out = displayMoney(28.475, { currency: 'GBP' })
    expect(out.converted).toBe(false)
    expect(out.text).toContain('28.48')
  })
})

/* ────────────────────── axis, tooltip and label agree ─────────────────── */

describe('every price on one screen uses one scale', () => {
  const pence = {
    currency: 'GBP',
    currencyUnit: { code: 'GBX', majorCode: 'GBP', minorPerMajor: 100 },
  }

  it('scales an axis value exactly as the label is scaled', () => {
    /*
     * THE failure this prevents: an axis converted to pounds beside a
     * "Current" label left in pence puts the same price on screen twice, a
     * hundredfold apart, both looking reasonable. `toDisplayValue` and
     * `displayMoney` must agree on the factor.
     */
    const raw = 2847.5
    expect(toDisplayValue(raw, pence)).toBe(28.475)
    expect(displayMoney(raw, pence).text).toContain('28.48')
  })

  it('leaves a major-unit value untouched on both paths', () => {
    expect(toDisplayValue(241.3, { currency: 'USD' })).toBe(241.3)
    expect(toDisplayValue(241.3, undefined)).toBe(241.3)
  })

  it('prefers the first candidate that actually states something', () => {
    expect(resolveDisplayUnit(null, { currency: 'CAD' })).toEqual({ currency: 'CAD' })
    expect(resolveDisplayUnit({}, { currency: 'CAD' })).toEqual({ currency: 'CAD' })
    expect(resolveDisplayUnit({ currency: 'USD' }, { currency: 'CAD' }))
      .toEqual({ currency: 'USD' })
  })

  it('returns undefined when no candidate states anything', () => {
    // Which renders a bare number. Not a guess.
    expect(resolveDisplayUnit(null, undefined, {})).toBeUndefined()
  })

  it('refuses to convert against a nonsense scale rather than producing one', () => {
    expect(() => toDisplayValue(100, {
      currency: 'GBP',
      currencyUnit: { code: 'GBX', majorCode: 'GBP', minorPerMajor: 0 },
    })).toThrow(/Refusing to convert/)
  })
})

/* ─────────────────────── the charts actually use it ────────────────────── */

describe('no chart renders a hardcoded dollar sign on a price', () => {
  const stripComments = (s: string) =>
    s.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')

  const read = (p: string) =>
    stripComments(readFileSync(resolve(__dirname, '../../..', p), 'utf8'))

  /*
   * ── This block used to name two files, and both were deleted ────────────
   *
   * It asserted the property against `AdvancedChart.tsx` and
   * `FinancialChart.tsx` by path. On 2026-12-11 both were removed as
   * unreachable, which turned four cases red -- not because the property
   * broke, but because the subject was gone.
   *
   * Naming files is what made that possible. The gate now ENUMERATES the
   * chart directory, so it covers whatever charts exist: a new one is
   * governed the day it lands, and deleting one cannot quietly shrink the
   * gate to nothing. The floor below is what stops that.
   *
   * The two deleted files' specific assertions are not reproduced. They
   * pinned identifiers (`currentQuote.price`, `[chartData, displayUnit]`)
   * that existed only in those files, and an assertion about a file that does
   * not exist proves nothing. The general rules they were instances of are
   * kept.
   */
  const chartDir = resolve(__dirname, '../../..', 'components/charts')
  const chartFiles = readdirSync(chartDir).filter((f) => f.endsWith('.tsx'))

  it('is actually looking at some charts', () => {
    // The floor. Without it, a directory that lost every file would make every
    // case below pass against an empty list -- the exact way a gate becomes
    // decoration.
    expect(chartFiles.length).toBeGreaterThanOrEqual(3)
    expect(chartFiles).toContain('ChartScrubSurface.tsx')
    expect(chartFiles).toContain('PriceChart.tsx')
    expect(chartFiles).toContain('SimpleChart.tsx')
  })

  it.each(chartFiles)('%s renders no hardcoded currency symbol on a price', (file) => {
    const src = read(`components/charts/${file}`)

    // A literal `$` in JSX text or immediately before an interpolated price.
    // GBp is pence and JPY has no minor unit, so a baked-in `$` is wrong
    // output, not a style preference.
    expect(src, `${file} renders a bare '$'`).not.toMatch(/'\$'/)
    expect(src, `${file} prefixes an interpolated price with '$'`)
      .not.toMatch(/\$\$\{[^}]*(price|Price|value|Value|close|Close)/)
    expect(src).not.toMatch(/>\s*\$\s*\{/)
  })

  it.each(chartFiles)('%s declares every unit binding above its first use', (file) => {
    /*
     * A temporal dead zone check, not a style check. A `const` declared after
     * a dependency array that names it throws on every render, because the
     * array is built during render. That exact failure once broke the feed in
     * banner code, which is why it is asserted rather than assumed.
     */
    const src = read(`components/charts/${file}`)
    const declaration = src.indexOf('const displayUnit =')
    if (declaration === -1) return // this chart does not resolve a unit

    const firstOtherUse = src.indexOf('displayUnit')
    expect(firstOtherUse, `${file} reads displayUnit inside its temporal dead zone`)
      .toBe(declaration + 'const '.length)
  })
})
