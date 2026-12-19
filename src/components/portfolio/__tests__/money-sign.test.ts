/**
 * A loss must look like a loss.
 *
 * `fmtCcy`'s prefix read:
 *
 *   opts?.sign ? (value >= 0 ? '+' : '') : (value < 0 ? '-' : '')
 *
 * so asking for a sign REMOVED the only sign that changes a number's
 * meaning. Every figure rendered with `{ sign: true }` lost its minus, and
 * the book's headline unrealized P&L -- a loss of $3.0M on Brightwater
 * Global Equity -- rendered as "$3.0M", byte-for-byte what a $3.0M GAIN
 * renders as. Only the red text told them apart, which is no distinction in
 * a screenshot, in print, in a PDF sent to an investor, or for a reader who
 * cannot separate red from green.
 *
 * These assert the rendered STRING, not the colour class, because the string
 * is what survives being copied, screenshotted or read aloud.
 */
import { describe, it, expect } from 'vitest'
import { fmtCcy } from '../tabs/OverviewTab'

describe('a signed currency keeps its minus', () => {
  it('shows the minus on a compact loss', () => {
    // The exact figure from the book that exposed this.
    expect(fmtCcy(-3_025_786, { sign: true, compact: true })).toBe('-$3.0M')
  })

  it('does not render a loss identically to a gain', () => {
    const loss = fmtCcy(-3_025_786, { sign: true, compact: true })
    const gain = fmtCcy(3_025_786, { sign: true, compact: true })
    expect(loss).not.toBe(gain)
  })

  it('still adds the plus to a gain', () => {
    expect(fmtCcy(3_025_786, { sign: true, compact: true })).toBe('+$3.0M')
  })

  it('keeps the minus at every magnitude and in both modes', () => {
    expect(fmtCcy(-510_000, { sign: true, compact: true })).toBe('-$510K')
    expect(fmtCcy(-4_350, { sign: true })).toBe('-$4,350')
    expect(fmtCcy(-12.5, { sign: true })).toBe('-$12.50')
  })

  it('leaves unsigned formatting alone', () => {
    // Every other caller must be unaffected.
    expect(fmtCcy(-3_025_786, { compact: true })).toBe('-$3.0M')
    expect(fmtCcy(3_025_786, { compact: true })).toBe('$3.0M')
  })

  it('still reports no figure as an em-dash', () => {
    expect(fmtCcy(null, { sign: true })).toBe('—')
  })
})
