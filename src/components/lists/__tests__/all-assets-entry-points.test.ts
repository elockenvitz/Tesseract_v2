/**
 * All Assets is reachable from two places and is one workspace.
 *
 * ── The product decision ─────────────────────────────────────────────────
 *
 * All Assets keeps its home in the global Assets tab group. The Lists
 * organisation pane now also carries it, as a convenience route for someone
 * already arranging lists. Both must land on the SAME workspace — one
 * canonical universe, one tab identity, one implementation.
 *
 * ── What can break quietly ───────────────────────────────────────────────
 *
 * Three things, each of which fails without an error:
 *
 *   1. The pane dispatches an event nobody listens for. Clicking does
 *      nothing at all; there is no console message and no failed request.
 *   2. The bridge opens a NEW tab type instead of the canonical one. Two
 *      All Assets workspaces, divergent state, and the global Assets group
 *      quietly gains a sibling it was never meant to have.
 *   3. The tab id drifts from `assets-list`, so `applyTabChange` finds no
 *      entry in `parentTypes` and silently falls through to "activate a tab
 *      that does not exist".
 *
 * These are asserted against the source of the two files that have to
 * agree, which is the only place the agreement exists — there is no shared
 * constant to check, and introducing one would mean touching the protected
 * global navigation module. That tradeoff is the finding, not the test.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const PANE = read('src/components/lists/ListsPane.tsx')
const DASHBOARD = read('src/pages/DashboardPage.tsx')

describe('the pane can reach All Assets', () => {
  it('dispatches the event the dashboard listens for', () => {
    expect(PANE).toMatch(/new CustomEvent\('open-assets-list'\)/)
    expect(DASHBOARD).toMatch(/addEventListener\('open-assets-list'/)
  })

  it('removes its listener, so a remount does not stack handlers', () => {
    expect(DASHBOARD).toMatch(/removeEventListener\('open-assets-list'/)
  })

  it('offers All Assets by name, not as an unlabelled glyph', () => {
    expect(PANE).toMatch(/All Assets/)
  })

  it('marks it as system-managed rather than as one of the reader’s lists', () => {
    // It cannot be renamed, shared, deleted, or have a security removed from
    // it. The pane has to say so before someone tries.
    expect(PANE).toMatch(/System/)
  })
})

describe('both entry points land on the one canonical workspace', () => {
  it('routes through handleTabChange rather than creating a tab itself', () => {
    // The pane must not build a tab. `handleTabChange` focuses the open
    // `assets-list` tab and creates the canonical one only when absent.
    const bridge = DASHBOARD.slice(DASHBOARD.indexOf("addEventListener('open-assets-list'") - 600)
    expect(bridge.slice(0, 600)).toMatch(/handleTabChange\('assets-list'\)/)
  })

  it('uses the tab id the parent-type map already knows', () => {
    // A drifted id falls through applyTabChange's `parentTypes` lookup and
    // activates a tab that was never created — a blank workspace, no error.
    expect(DASHBOARD).toMatch(/'assets-list': \{ type: 'assets-list', title: 'Assets' \}/)
  })

  it('adds no second All Assets tab type', () => {
    for (const invented of ['all-assets', 'assets-universe', 'screen-list', 'universe']) {
      expect(DASHBOARD).not.toMatch(new RegExp(`type: '${invented}'`))
      expect(PANE).not.toMatch(new RegExp(`type: '${invented}'`))
    }
  })

  it('does not let the pane mutate global tab state directly', () => {
    // The pane's only route out is a CustomEvent. Reaching for the tab
    // store would make it a second workspace manager.
    // Calls, not prose: the comment above the dispatch names handleTabChange
    // to say where the event lands, which is documentation, not a call.
    expect(PANE).not.toMatch(/\bsetTabs\(/)
    expect(PANE).not.toMatch(/\bsetActiveTabId\(/)
    expect(PANE).not.toMatch(/\bhandleTabChange\(/)
  })
})

describe('the universe entry answers the pane’s own search', () => {
  it('is filtered by the query like every other row', () => {
    // Otherwise it stays pinned at the top of a filtered pane, as though the
    // search had not applied to it.
    expect(PANE).toMatch(/matchesAllAssets/)
  })

  it('does not print "No lists yet" above a visible row', () => {
    // The empty state is about the reader's own lists. With the universe
    // entry showing, the pane is not empty.
    expect(PANE).toMatch(/showEmptyState = totalShown === 0 && !matchesAllAssets/)
  })
})
