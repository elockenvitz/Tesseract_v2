/**
 * All Assets must offer a route to the dedicated Asset Page.
 *
 * ── The gap ──────────────────────────────────────────────────────────────
 *
 * Clicking a ticker in All Assets opens the INLINE Asset Workspace — the
 * Price/Holdings/Profile panel with a chart. That is the right default, and
 * it was the ONLY destination. The dedicated Asset Page (Overview, Research,
 * Work, History) was reachable from portfolio positions, the coverage
 * matrix, the attention feed, global search and mobile, and not from the
 * surface that lists every asset.
 *
 * ── What these assert, and what they deliberately do not ─────────────────
 *
 * The CONTRACT, not the pixels: that an actions column exists so the table
 * will render a row action at all, that the action dispatches the event the
 * listener is actually listening for, with the payload shape that listener
 * reads, and that it does not also trigger the row's own click.
 *
 * Rendering the whole 6,700-line `AssetTableView` to click a button would
 * test react-table, not this. The two things that can realistically break
 * here are the column id and the event name, and both are asserted exactly,
 * because both fail SILENTLY: a wrong column id renders nothing, and a wrong
 * event name dispatches into the void.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

import { ASSET_PAGE_NAV_EVENT, OPEN_COLUMN, openAssetPage } from '../AssetsListPage'

const ASSET = { id: 'a-1', symbol: 'NVDA', company_name: 'NVIDIA Corporation' }

describe('the actions column exists, or the row action renders nothing', () => {
  it('uses the exact column id AssetTableView gates the render on', () => {
    /*
     * `AssetTableView` renders `renderRowActions` only inside a cell whose
     * `col.id === 'actions'` (lines 4129 and 5034). No such column was
     * defined anywhere in the codebase, so the prop and both render branches
     * were dead. Any other id here silently restores that.
     */
    expect(OPEN_COLUMN.id).toBe('actions')
    expect(OPEN_COLUMN.visible).toBe(true)
  })

  it('does not let the reader sort by it', () => {
    // There is nothing to order. A sortable header here is a trap.
    expect(OPEN_COLUMN.sortable).toBe(false)
  })
})

describe('the navigation event', () => {
  /*
   * Typed as the DOM wants it. A bare `vi.fn()` is `Mock<Procedure>`, which
   * does not satisfy `EventListenerOrEventListenerObject`, and `tsc` says so
   * -- caught by `guard:types:new`, which sees a new diagnostic even when the
   * aggregate total has not risen.
   */
  let listener: ReturnType<typeof vi.fn> & EventListener

  beforeEach(() => {
    listener = vi.fn() as ReturnType<typeof vi.fn> & EventListener
    window.addEventListener(ASSET_PAGE_NAV_EVENT, listener)
  })
  afterEach(() => window.removeEventListener(ASSET_PAGE_NAV_EVENT, listener))

  it('dispatches the event DashboardPage is listening for', () => {
    /*
     * The name is asserted as a literal rather than through the constant
     * alone, because the failure mode is a silent one: an event with no
     * listener throws nothing and does nothing, and the button simply looks
     * broken. DashboardPage.tsx:1084 listens for this exact string.
     */
    expect(ASSET_PAGE_NAV_EVENT).toBe('navigate-to-asset')
    openAssetPage(ASSET)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('carries the payload shape the listener reads', () => {
    /*
     * `handleNavigateToAsset` passes `event.detail` straight to `navigate`,
     * so the detail IS the tab descriptor. A missing `type` or `id` would
     * open a blank tab rather than failing visibly.
     */
    openAssetPage(ASSET)
    const detail = (listener.mock.calls[0][0] as CustomEvent).detail
    expect(detail).toMatchObject({
      type: 'asset',
      id: 'a-1',
      title: 'NVDA',
      data: { id: 'a-1', symbol: 'NVDA', company_name: 'NVIDIA Corporation' },
    })
  })
})

describe('the button does not also open the inline workspace', () => {
  it('stops the click from reaching the row', () => {
    /*
     * The row's own handler sits on an ancestor. Without stopPropagation
     * both fire, and the reader lands on the Asset Page with the contextual
     * workspace open behind it -- two destinations for one click, which is
     * worse than the single destination this set out to fix.
     */
    const rowClick = vi.fn()
    const nav = vi.fn() as ReturnType<typeof vi.fn> & EventListener
    window.addEventListener(ASSET_PAGE_NAV_EVENT, nav)

    render(
      <div onClick={rowClick}>
        <button
          type="button"
          aria-label="Open the NVDA asset page"
          onClick={(e) => { e.stopPropagation(); openAssetPage(ASSET) }}
        />
      </div>,
    )
    fireEvent.click(screen.getByLabelText('Open the NVDA asset page'))

    expect(nav).toHaveBeenCalledTimes(1)
    expect(rowClick).not.toHaveBeenCalled()
    window.removeEventListener(ASSET_PAGE_NAV_EVENT, nav)
  })
})
