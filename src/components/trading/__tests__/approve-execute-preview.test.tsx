/**
 * The PM must see the consequence before causing it.
 *
 * Under the pilot contract, approving moves the modeled book on click —
 * no OMS, no broker, no queue. The share count is the thing that actually
 * moves it, and the PM never saw a share count: they approved a WEIGHT and
 * the quantity was derived afterwards, out of sight.
 *
 * These assert the rendered strip, not the component's internals, because
 * "the PM can see it" is the requirement.
 */
import { describe, it, expect } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { afterEach } from 'vitest'
import { ApproveExecutePreview } from '../ApproveExecutePreview'
import { currentBook, type HoldingRow } from '../../../lib/holdings/portfolio-context'

afterEach(cleanup)

const ASSET = 'a-shop'

/** The live SHOP book: 12,000 sh @ $82.40 of a $34,779,457.07 portfolio. */
const BOOK = currentBook([
  { portfolio_id: 'p1', asset_id: ASSET, shares: 12000, price: 82.4, date: '2026-09-29' },
  { portfolio_id: 'p1', asset_id: 'a-2', shares: 100000, price: 337.905707, date: '2026-09-29' },
] as unknown as HoldingRow[])

/*
 * `affectedSymbols` is an EMPTY SET by default, not omitted.
 *
 * An empty set means the corporate-action registry answered and named
 * nothing: a verified, clean book, which is the condition every assertion
 * below describes. OMITTING the prop means the registry did not answer, and
 * a commitment against an unverified valuation is held for explicit review
 * rather than previewed.
 *
 * Those two must never be collapsed, so the clean case is stated here
 * rather than left to a default, and the unverified case gets its own
 * describe block at the bottom of this file.
 */
const mount = (over: Partial<Parameters<typeof ApproveExecutePreview>[0]> = {}) =>
  render(
    <ApproveExecutePreview
      book={BOOK}
      portfolioId="p1"
      assetId={ASSET}
      symbol="SHOP"
      sizingInput="-0.5"
      action="sell"
      isModified={false}
      analystWeight={-0.5}
      affectedSymbols={new Set<string>()}
      {...over}
    />,
  )

describe('what the PM sees before approving', () => {
  it('states the concrete trade as a share count and a direction', () => {
    mount()
    // The number that moves the book, which was previously invisible.
    expect(screen.getByText(/Sell 2,110 SHOP/)).toBeTruthy()
  })

  it('shows the dollar amount and the price it was valued at', () => {
    mount()
    expect(screen.getByText(/\$173\.9K/)).toBeTruthy()
    // With cents. A share price rendered as "$82" misstates the basis the
    // share count was derived from.
    expect(screen.getByText(/@ \$82\.40/)).toBeTruthy()
  })

  it('shows the position now and the position after', () => {
    // JSX splits these across text nodes, so read the rendered text as the
    // PM reads it: as one line.
    const { container } = mount()
    const text = (container.textContent ?? '').replace(/\s+/g, ' ')
    // Position now, position after, and the signed change between them.
    expect(text).toMatch(/12,000 sh/)
    expect(text).toMatch(/2\.84%/)
    expect(text).toMatch(/9,890 sh/)
    expect(text).toMatch(/2\.34%/)
    expect(text).toMatch(/-0\.50%/)
    // Before, then after — in that order, so the arrow reads correctly.
    expect(text.indexOf('12,000 sh')).toBeLessThan(text.indexOf('9,890 sh'))
  })

  it('names the valuation date, so the book can be dated', () => {
    mount()
    expect(screen.getByText(/book of 2026-09-29/)).toBeTruthy()
  })

  it('discloses the pilot assumption in plain words', () => {
    mount()
    expect(screen.getByText(/updates Tesseract's modeled holdings immediately/)).toBeTruthy()
    expect(screen.getByText(/pilot\s+assumes execution; there is no broker confirmation/)).toBeTruthy()
  })

  it('says when the PM changed the analyst’s number', () => {
    mount({ isModified: true, analystWeight: -0.25, sizingInput: '-0.5' })
    expect(screen.getByText(/Modified from the analyst's -0\.25%/)).toBeTruthy()
  })

  it('does not claim a modification when there is none', () => {
    mount()
    expect(screen.queryByText(/Modified from the analyst/)).toBeNull()
  })
})

describe('when the trade cannot be sized, it says so instead of guessing', () => {
  it('refuses to preview an unheld asset', () => {
    mount({ assetId: 'never-held' })
    expect(screen.getByText(/Share quantity not previewable/)).toBeTruthy()
    expect(screen.getByText(/Not currently held/)).toBeTruthy()
  })

  it('does not imply the trade will execute anyway', () => {
    mount({ assetId: 'never-held' })
    expect(screen.getByText(/execution only follows if it can be sized/)).toBeTruthy()
  })

  it('shows no fabricated share count', () => {
    mount({ assetId: 'never-held' })
    expect(screen.queryByText(/Sell|Buy/)).toBeNull()
  })

  it('refuses an instruction it cannot execute rather than approximating', () => {
    mount({ sizingInput: 'pair' })
    expect(screen.getByText(/Share quantity not previewable/)).toBeTruthy()
  })

  it('refuses before the book has loaded', () => {
    mount({ book: undefined })
    expect(screen.getByText(/Reading the current book/)).toBeTruthy()
  })
})

describe('an unapplied corporate action on the security being traded', () => {
  it('refuses to preview a share count at all', () => {
    /*
     * `target = current + delta` needs a trustworthy `current`. A share
     * count a verified event has not been applied to is wrong by the event
     * ratio, so the only honest preview is no number.
     */
    mount({ affectedSymbols: new Set(['SHOP']) })
    expect(screen.queryByText(/Sell 2,110 SHOP/)).toBeNull()
    expect(screen.getByText(/SHOP has a verified corporate action/)).toBeTruthy()
  })

  it('offers no review button, because a click cannot fix a wrong share count', () => {
    mount({ affectedSymbols: new Set(['SHOP']) })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('still refuses to imply the trade will execute anyway', () => {
    mount({ affectedSymbols: new Set(['SHOP']) })
    expect(screen.getByText(/execution only follows if it can be sized/)).toBeTruthy()
  })
})

describe('an unapplied corporate action on ANOTHER holding', () => {
  it('blocks a weight-based commitment, because the denominator is wrong', () => {
    mount({ affectedSymbols: new Set(['ROKU']) })
    expect(screen.queryByText(/Sell 2,110 SHOP/)).toBeNull()
    expect(screen.getByText(/ROKU has a verified corporate action/)).toBeTruthy()
  })

  it('names the share-count alternative rather than only refusing', () => {
    mount({ affectedSymbols: new Set(['ROKU']) })
    expect(screen.getByText(/express this trade as a share count/)).toBeTruthy()
  })

  it('ALLOWS a share-count instruction, with the metrics qualified', () => {
    /*
     * The case that keeps the product usable. `#9890` does not divide by the
     * book total, so the instruction is independently valid; what gets
     * qualified is the weights shown beside it.
     */
    const { container } = mount({
      affectedSymbols: new Set(['ROKU']),
      sizingInput: '#9890',
    })
    const text = (container.textContent ?? '').replace(/\s+/g, ' ')
    expect(text).toMatch(/Sell 2,110 SHOP/)
    expect(text).toMatch(/The share count is unaffected/)
    expect(text).toMatch(/provisional/)
  })
})

describe('the registry could not be reached', () => {
  /*
   * TODAY'S REAL STATE, and the reason the review step exists.
   *
   * The batched registry RPC ships in migration 20261211190000, which is not
   * applied, so `fetchUnappliedEvents` returns `ok: false` for every call and
   * every weight-based commitment lands here. Without the review step the
   * Decision Inbox would simply stop sizing trades, and a gate that stops all
   * work gets removed rather than fixed.
   */
  it('holds the commitment rather than treating unknown as clear', () => {
    mount({ affectedSymbols: undefined })
    expect(screen.queryByText(/Sell 2,110 SHOP/)).toBeNull()
    expect(screen.getByText(/verification is unavailable/)).toBeTruthy()
  })

  it('never claims the book is clean', () => {
    mount({ affectedSymbols: undefined })
    expect(screen.getByText(/No problem is known\. Nothing is confirmed either/)).toBeTruthy()
  })

  it('offers an explicit review, so the product stays usable', () => {
    mount({ affectedSymbols: undefined })
    expect(screen.getByRole('button', { name: /I have reviewed this/ })).toBeTruthy()
  })

  it('shows the trade once a person has reviewed it', () => {
    mount({ affectedSymbols: undefined })
    fireEvent.click(screen.getByRole('button', { name: /I have reviewed this/ }))
    expect(screen.getByText(/Sell 2,110 SHOP/)).toBeTruthy()
  })

  it('keeps saying the valuation was unverified after the review', () => {
    // The acknowledgement records that a person accepted the unknown. It
    // does not erase the condition they accepted.
    const { container } = mount({ affectedSymbols: undefined })
    fireEvent.click(screen.getByRole('button', { name: /I have reviewed this/ }))
    expect((container.textContent ?? '')).toMatch(/verification is unavailable/)
  })
})
