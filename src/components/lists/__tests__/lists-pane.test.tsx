/**
 * The Lists pane, and the boundary it must not cross.
 *
 * Two things here are worth pinning, and both are invisible to a typecheck:
 *
 *   1. SELECTING A LIST GOES OUT THROUGH THE EXISTING NAVIGATION EVENT.
 *      The pane is forbidden from owning tab state. The only sanctioned way
 *      for it to move the workspace is the `navigate-to-list` event that
 *      DashboardPage already listens for, which focuses an open tab for that
 *      list or opens one. If somebody later "improves" this into a direct
 *      setState, a router push, or a new event DashboardPage does not handle,
 *      list switching silently stops working — or worse, starts working while
 *      the tab bar names the wrong list. The event, its name, and the id and
 *      name it carries are therefore asserted directly.
 *
 *   2. THE PANE NEVER OMITS THE LIST ON SCREEN.
 *      Its groups come from ownership (`myLists`, `sharedWithMe`). A workspace
 *      can be showing a list in neither — the demo corpus is seeded under the
 *      demo seats, so from the founder's own seat EVERY populated list falls
 *      through both groups. The first build of this pane listed five unrelated
 *      lists and never mentioned the one being displayed, with no row
 *      highlighted anywhere. That case is a test, not a comment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const surfaces = vi.hoisted(() => ({
  myLists: [] as any[],
  sharedWithMe: [] as any[],
  collaborative: [] as any[],
  favoriteSet: new Set<string>(),
  isLoading: false,
}))

vi.mock('../../../hooks/lists/useListSurfaces', () => ({
  useListSurfaces: () => surfaces,
}))

// The manager is a heavy modal with its own queries; the pane only has to be
// able to open it, which is asserted through the control, not by rendering it.
vi.mock('../AssetListManager', () => ({
  AssetListManager: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="asset-list-manager" /> : null,
}))

/*
 * The pane owns a delete mutation now (`useDeleteList`, shared with the
 * manager dialog), so it needs a QueryClient. Mocked rather than provided:
 * these tests are about grouping, selection and navigation, and a real client
 * would let a stray fetch decide whether they pass. Every assertion below is
 * unchanged.
 */
vi.mock('../../../hooks/lists/useDeleteList', () => ({
  useDeleteList: () => ({ mutate: vi.fn(), isPending: false, isError: false, reset: vi.fn() }),
}))

vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}))

import { ListsPane } from '../ListsPane'

const list = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  description: null,
  color: null,
  item_count: 3,
  ...extra,
})

describe('ListsPane', () => {
  beforeEach(() => {
    surfaces.myLists = [list('a', 'Core Holdings'), list('b', 'Dividend Compounders')]
    surfaces.sharedWithMe = [list('c', 'Healthcare Coverage')]
    surfaces.collaborative = [list('d', 'Semis Watch')]
    surfaces.favoriteSet = new Set<string>()
    surfaces.isLoading = false
    localStorage.clear()
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('groups lists by the ownership the application already decided', () => {
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)

    expect(screen.getByText('My lists')).toBeInTheDocument()
    expect(screen.getByText('Shared with me')).toBeInTheDocument()
    expect(screen.getByText('Core Holdings')).toBeInTheDocument()
    expect(screen.getByText('Healthcare Coverage')).toBeInTheDocument()

    // Invented scopes are the failure mode this guards. The product has no
    // team or firm list scope, so the pane must not imply one.
    expect(screen.queryByText('Team lists')).not.toBeInTheDocument()
    expect(screen.queryByText('Firm lists')).not.toBeInTheDocument()
  })

  it('renders every bucket the hook returns, collaborative included', () => {
    /*
     * The hook splits lists THREE ways: collaborative by `list_type`
     * whoever owns it, then the non-collaborative remainder by ownership.
     * The pane first read only two of the three, so a collaborative list
     * vanished. Staging has none -- all 19 rows are `mutual` -- so no
     * fixture and no amount of clicking would have shown it.
     */
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)

    expect(screen.getByText('Semis Watch')).toBeInTheDocument()
    expect(screen.getByText('Collaborative')).toBeInTheDocument()
  })

  it('does not fall back to "Showing now" for a list it already lists', () => {
    // The fallback is for a list outside your buckets. A collaborative list
    // is inside them, so naming it twice would be a bug.
    render(<ListsPane activeListId="d" activeListName="Semis Watch" />)

    expect(screen.queryByText('Showing now')).not.toBeInTheDocument()
    expect(screen.getAllByText('Semis Watch')).toHaveLength(1)
  })

  it('marks the list the workspace is showing, and only that one', () => {
    render(<ListsPane activeListId="b" activeListName="Dividend Compounders" />)

    const current = screen.getAllByRole('button').filter(b => b.getAttribute('aria-current') === 'true')
    expect(current).toHaveLength(1)
    expect(current[0]).toHaveTextContent('Dividend Compounders')
  })

  it('selecting a list emits the navigation event the app already listens for', async () => {
    const seen: Array<{ id: string; name: string }> = []
    const onNav = (e: Event) => seen.push((e as CustomEvent).detail)
    window.addEventListener('navigate-to-list', onNav)

    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)
    await userEvent.click(screen.getByText('Healthcare Coverage'))

    window.removeEventListener('navigate-to-list', onNav)

    // The name travels with the id so the tab opens correctly titled rather
    // than reading "List" until a fetch lands.
    expect(seen).toEqual([{ id: 'c', name: 'Healthcare Coverage' }])
  })

  it('does not re-navigate to the list already on screen', async () => {
    const seen: unknown[] = []
    const onNav = (e: Event) => seen.push((e as CustomEvent).detail)
    window.addEventListener('navigate-to-list', onNav)

    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)
    await userEvent.click(screen.getByText('Core Holdings'))

    window.removeEventListener('navigate-to-list', onNav)
    expect(seen).toEqual([])
  })

  it('still names the active list when it belongs to neither group', () => {
    // Exactly the founder's seat against the demo corpus: the lists you own
    // are not the list you are looking at.
    render(<ListsPane activeListId="zz" activeListName="Positions Under Review" />)

    expect(screen.getByText('Showing now')).toBeInTheDocument()
    const current = screen.getAllByRole('button').filter(b => b.getAttribute('aria-current') === 'true')
    expect(current).toHaveLength(1)
    expect(current[0]).toHaveTextContent('Positions Under Review')

    // Its item count is unknown here, and a printed 0 would assert the list is
    // empty. Nothing is a blank; "0" is a claim.
    expect(current[0]).not.toHaveTextContent('0')
  })

  it('collapses to a rail that can reopen it, and remembers the choice', async () => {
    const { unmount } = render(<ListsPane activeListId="a" activeListName="Core Holdings" />)

    await userEvent.click(screen.getByLabelText('Collapse lists pane'))
    expect(screen.queryByTestId('lists-pane')).not.toBeInTheDocument()
    expect(screen.getByTestId('lists-pane-rail')).toBeInTheDocument()
    expect(screen.getByLabelText('Expand lists pane')).toBeInTheDocument()
    expect(localStorage.getItem('lists-pane-collapsed')).toBe('1')

    // The preference has to survive the workspace being torn down and rebuilt,
    // which is what happens on every tab switch.
    unmount()
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)
    expect(screen.getByTestId('lists-pane-rail')).toBeInTheDocument()
  })

  it('filters by name and says so when nothing matches', async () => {
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)

    await userEvent.type(screen.getByLabelText('Find a list'), 'divid')
    expect(screen.getByText('Dividend Compounders')).toBeInTheDocument()
    expect(screen.queryByText('Healthcare Coverage')).not.toBeInTheDocument()

    await userEvent.clear(screen.getByLabelText('Find a list'))
    await userEvent.type(screen.getByLabelText('Find a list'), 'zzzz')
    expect(screen.getByText(/No list matches/)).toBeInTheDocument()
  })

  it('reuses the existing list manager rather than its own creation flow', async () => {
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)

    expect(screen.queryByTestId('asset-list-manager')).not.toBeInTheDocument()
    await userEvent.click(screen.getByText('New list'))
    expect(screen.getByTestId('asset-list-manager')).toBeInTheDocument()
  })
})

/*
 * The architectural boundary, asserted against the source.
 *
 * Every behavioural test above would still pass if somebody imported
 * DashboardPage's internals or TabManager into the pane and drove tabs
 * directly — the event would still fire. This is the only check that notices,
 * and the constraint it guards ("do not modify global navigation") is the
 * single most important one in the brief, so it is worth one source read.
 */
describe('the pane stays below the global navigation', () => {
  const read = () => {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/lists/ListsPane.tsx'), 'utf8')
    // Strip comments so this file's own prose cannot satisfy or trip the check.
    return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  }

  it('imports nothing from the tab, routing or workspace-state layer', () => {
    const code = read()
    for (const forbidden of ['DashboardPage', 'TabManager', 'TabStateManager', 'react-router', 'useNavigate']) {
      expect(code).not.toContain(forbidden)
    }
  })

  it('moves the workspace only by dispatching events the dashboard owns', () => {
    const code = read()
    expect(code).toContain("new CustomEvent('navigate-to-list'")
    // All Assets is the second authorised entry point. It routes through
    // `handleTabChange('assets-list')`, so the pane still creates no tab.
    expect(code).toContain("new CustomEvent('open-assets-list'")

    /*
     * This used to assert exactly one `dispatchEvent`, which was a proxy for
     * "there is one thing to audit". With a second authorised route the
     * count is no longer the invariant, so the events are enumerated
     * instead — which is stricter than the count ever was: a count of one
     * admitted ANY single event name, while this admits only these two and
     * fails on a third the moment it appears.
     */
    const dispatched = [...code.matchAll(/new CustomEvent\('([^']+)'/g)].map(m => m[1])
    expect(new Set(dispatched)).toEqual(new Set(['navigate-to-list', 'open-assets-list']))
    expect(code.match(/dispatchEvent/g) || []).toHaveLength(dispatched.length)
  })
})

/*
 * The workspace owns its own edges.
 *
 * The shared scrollport in Layout gives most tabs `px-3 py-4 sm:px-6 sm:py-6
 * lg:px-8`. With that inset the pane started 32px from the left and stopped
 * 24px short of the bottom, which is what made it read as a component
 * dropped into a padded page rather than part of the workspace.
 *
 * `'list'` is singular and is NOT `'lists'`: the index page was made
 * full-width long ago, the individual list workspace never was. The scope of
 * this change is exactly one tab type, which is the thing worth pinning —
 * widening it to every surface is a decision, not a refactor.
 */
describe('the Lists workspace renders full-width', () => {
  const fullWidthList = () => {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/layout/Layout.tsx'), 'utf8')
    const start = src.indexOf('const FULL_WIDTH_TAB_TYPES')
    return src.slice(start, src.indexOf(']', start))
  }

  it('exempts the individual list tab from the padded scrollport', () => {
    expect(fullWidthList()).toContain("'list'")
  })

  it('leaves padded surfaces padded', () => {
    /*
     * Non-vacuity in the direction that matters. A blanket change — dropping
     * the wrapper's padding for everything — would also satisfy the check
     * above, so this names surfaces that must NOT have been swept in.
     */
    const list = fullWidthList()
    for (const stillPadded of ["'asset'", "'portfolio'", "'note'", "'theme'"]) {
      expect(list).not.toContain(stillPadded)
    }
  })
})

/*
 * List management, reachable from the list.
 *
 * Everything the menu offers already existed and was reachable only through
 * the manager dialog, which opens on its create form -- so from the pane
 * there was no route to a list's settings and none at all to deleting one.
 */
describe('the contextual menu on a pane row', () => {
  beforeEach(() => {
    surfaces.myLists = [list('a', 'Core Holdings', { created_by: 'u1' })]
    surfaces.sharedWithMe = [list('c', 'Healthcare Coverage', { created_by: 'someone-else' })]
    surfaces.collaborative = []
    surfaces.favoriteSet = new Set<string>()
  })

  it('gives every list a named management control', () => {
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)
    expect(screen.getByRole('button', { name: 'Manage Core Holdings' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Manage Healthcare Coverage' })).toBeInTheDocument()
  })

  it('offers delete on a list the reader owns', async () => {
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)
    await userEvent.click(screen.getByRole('button', { name: 'Manage Core Holdings' }))
    expect(screen.getByRole('menuitem', { name: 'Delete list' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /List settings/ })).toBeInTheDocument()
  })

  it('does NOT offer delete on a list owned by somebody else', async () => {
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)
    await userEvent.click(screen.getByRole('button', { name: 'Manage Healthcare Coverage' }))
    // Absent, not disabled: a greyed-out verb reads as a bug, not a boundary.
    expect(screen.queryByRole('menuitem', { name: 'Delete list' })).not.toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /List settings/ })).toBeInTheDocument()
  })

  it('names the exact list in the confirmation, and what survives it', async () => {
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)
    await userEvent.click(screen.getByRole('button', { name: 'Manage Core Holdings' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete list' }))

    const dialog = screen.getByText(/Delete "Core Holdings"\?/)
    expect(dialog).toBeInTheDocument()
    expect(dialog.textContent).toMatch(/securities, their research and any holdings stay/)
    expect(dialog.textContent).toMatch(/cannot be undone/)
  })

  it('opens one row\'s menu at a time', async () => {
    render(<ListsPane activeListId="a" activeListName="Core Holdings" />)
    await userEvent.click(screen.getByRole('button', { name: 'Manage Core Holdings' }))
    expect(screen.getAllByRole('menu')).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Manage Healthcare Coverage' }))
    expect(screen.getAllByRole('menu')).toHaveLength(1)
  })
})
