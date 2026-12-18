/*
 * ListsPane — local organisation of lists inside the Lists workspace.
 *
 * WHAT THIS IS NOT
 * ----------------
 * This is not application navigation. It lives entirely below the global
 * header and the global workspace tab bar, inside one Lists tab's own body,
 * and it owns no tab state. Selecting a list here goes out through the
 * `navigate-to-list` event that DashboardPage already listens for — the same
 * seam the mobile capture sheet uses — so tab identity, ordering, grouping
 * and restoration stay exactly where they were. Nothing in this file touches
 * TabManager, Header, DashboardPage or any routing.
 *
 * WHY SELECTING A LIST MOVES YOU TO ITS TAB
 * -----------------------------------------
 * In the prototype, picking a list swaps the table underneath you and the
 * workspace stays put. That cannot be copied literally here, because in this
 * application a Lists tab's id IS the list's id. Swapping the content in
 * place would leave a tab whose id and title name list A while it renders
 * list B — the exact tab-identity drift the brief protects. So selection
 * routes through the existing navigation API instead, which focuses the tab
 * for that list when one is already open (`findExistingTab` in
 * DashboardPage) and opens one when it is not. You still get one-click list
 * switching; you also get a tab bar that never lies about what it is showing.
 *
 * DATA
 * ----
 * No new fetching. `useListSurfaces` is the same hook the Lists page uses, so
 * the pane reads a React Query cache that is usually already warm and shares
 * every invalidation with the rest of the surface.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Plus, Search, Star, Users, X } from 'lucide-react'
import clsx from 'clsx'
import { useListSurfaces, type ListSurface } from '../../hooks/lists/useListSurfaces'
import { AssetListManager } from './AssetListManager'

const COLLAPSE_KEY = 'lists-pane-collapsed'

/*
 * Read the stored preference during the first render rather than in an
 * effect. An effect would paint the pane expanded and then yank it shut on
 * the next frame, which reads as a glitch every single time the workspace
 * opens.
 */
function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1'
  } catch {
    return false
  }
}

interface ListsPaneProps {
  /** The list this workspace is showing. Drives the active row only. */
  activeListId: string
  /** Its name, so the pane can still name it when it owns no group. */
  activeListName?: string
}

export function ListsPane({ activeListId, activeListName }: ListsPaneProps) {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [query, setQuery] = useState('')
  const [managerOpen, setManagerOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  /*
   * `collaborative` is the third bucket the hook returns and it must not be
   * dropped. The split is: collaborative is `list_type === 'collaborative'`
   * whoever owns it; `myLists` and `sharedWithMe` are the non-collaborative
   * remainder, split on ownership. Reading only the latter two silently hid
   * an entire class of list. Staging has none today — all 19 rows are
   * `mutual` — which is exactly why this would have shipped unnoticed.
   */
  const { myLists, sharedWithMe, collaborative, favoriteSet, isLoading } = useListSurfaces('recent')

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0')
    } catch {
      /* A private-mode browser is not a reason to break the pane. */
    }
  }, [collapsed])

  /*
   * Group from what the hook already decided.
   *
   * `myLists` and `sharedWithMe` are the application's own ownership split,
   * and `favoriteSet` is the real `asset_list_favorites` table. No category
   * here is invented: there is deliberately no "Team", "Firm" or "Personal"
   * section, because this product has no such scopes to put in them.
   */
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const match = (l: ListSurface) =>
      !needle ||
      l.name.toLowerCase().includes(needle) ||
      (l.description || '').toLowerCase().includes(needle)

    const mine = (myLists || []).filter(match)
    const shared = (sharedWithMe || []).filter(match)
    const collab = (collaborative || []).filter(match)

    // A favourite is shown once, at the top, and not again in its own group.
    const isFav = (l: ListSurface) => favoriteSet?.has(l.id)
    const favs = [...mine, ...collab, ...shared].filter(isFav)
    const favIds = new Set(favs.map(l => l.id))

    const base: Array<{
      key: string
      label: string
      icon: typeof Star | null
      lists: ListSurface[]
      /* The synthetic current-list row has no count to show. Printing a 0
         there would assert the list is empty, which is a claim, not a blank. */
      countless?: boolean
    }> = [
      { key: 'fav', label: 'Favourites', icon: Star, lists: favs },
      { key: 'mine', label: 'My lists', icon: null, lists: mine.filter(l => !favIds.has(l.id)) },
      { key: 'collab', label: 'Collaborative', icon: Users, lists: collab.filter(l => !favIds.has(l.id)) },
      { key: 'shared', label: 'Shared with me', icon: Users, lists: shared.filter(l => !favIds.has(l.id)) },
    ]

    /*
     * The pane must never omit the list you are looking at.
     *
     * `myLists` and `sharedWithMe` cover lists you own or collaborate on.
     * A workspace can legitimately be showing one that is in neither — a list
     * opened from a link, from search, or seeded under another seat (most of
     * the demo corpus is owned by the demo users, so from the founder's seat
     * every populated list falls through both groups). Without this, the pane
     * would list five unrelated lists and silently fail to mention the one on
     * screen, with no row highlighted anywhere. It gets its own section
     * rather than being filed under an ownership it does not have.
     */
    const known = [...mine, ...collab, ...shared].some(l => l.id === activeListId)
    if (!known && activeListId && activeListName && !needle) {
      base.unshift({
        key: 'current',
        label: 'Showing now',
        icon: null,
        lists: [{ id: activeListId, name: activeListName, color: null, item_count: 0 } as ListSurface],
        countless: true,
      })
    }

    return base.filter(g => g.lists.length > 0)
  }, [myLists, sharedWithMe, collaborative, favoriteSet, query, activeListId, activeListName])

  const totalShown = groups.reduce((n, g) => n + g.lists.length, 0)

  const openList = (list: Pick<ListSurface, 'id' | 'name'>) => {
    if (list.id === activeListId) return
    window.dispatchEvent(
      new CustomEvent('navigate-to-list', { detail: { id: list.id, name: list.name } })
    )
  }

  /*
   * Collapsed is a 32px rail, not a hidden pane.
   *
   * Hiding it completely would mean putting the re-open control somewhere
   * else — and the only somewhere else is the global header or tab bar, which
   * this work is not allowed to touch. A rail keeps the control adjacent to
   * the thing it controls and costs 2.5% of a 1280px viewport.
   */
  if (collapsed) {
    return (
      <div
        data-testid="lists-pane-rail"
        className="w-8 flex-shrink-0 border-r border-[#e2e7ee] bg-[#f9fafc] flex flex-col items-center pt-3 dark:border-white/[0.07] dark:bg-white/[0.02]"
      >
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          title="Expand lists pane"
          aria-label="Expand lists pane"
          aria-expanded={false}
          className="p-1 rounded text-gray-500 hover:text-gray-900 hover:bg-gray-900/[0.05] focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 dark:text-gray-400 dark:hover:text-white"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    )
  }

  return (
    <>
      <div
        data-testid="lists-pane"
        className="w-[220px] flex-shrink-0 border-r border-[#e2e7ee] bg-[#f9fafc] flex flex-col min-h-0 dark:border-white/[0.07] dark:bg-white/[0.02]"
      >
        {/* Header: the pane's own name and its collapse control. The list's
            identity is not repeated here — that is the list header's job.
            One 12px gutter runs the length of the pane, so the heading, the
            search field, the section labels and the list names all start on
            the same vertical line. */}
        <div className="flex items-center justify-between gap-1 px-3 pt-3 pb-2">
          <span className="text-[10px] font-[650] uppercase tracking-[0.045em] text-[#6b7b91] dark:text-gray-400">
            Lists
          </span>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            title="Collapse lists pane"
            aria-label="Collapse lists pane"
            aria-expanded
            className="p-1 -mr-1 rounded text-[#8793a3] ring-1 ring-transparent hover:text-gray-900 hover:bg-white hover:ring-[#e2e7ee] focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 dark:hover:text-white"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="px-3 pb-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-gray-400" />
            <input
              ref={searchRef}
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape' && query) {
                  e.stopPropagation()
                  setQuery('')
                }
              }}
              placeholder="Find a list"
              aria-label="Find a list"
              className="w-full rounded-[5px] border border-gray-900/10 bg-white pl-7 pr-6 py-[5px] text-[11.5px] text-gray-900 placeholder:text-gray-400 focus:outline-none focus:border-blue-500 dark:border-white/10 dark:bg-white/5 dark:text-white"
            />
            {query && (
              <button
                type="button"
                onClick={() => { setQuery(''); searchRef.current?.focus() }}
                title="Clear the search"
                aria-label="Clear the search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-1 pb-1">
          {isLoading && (
            <div className="px-2 py-2 text-[11px] text-gray-400">Loading lists…</div>
          )}

          {/* A search that finds nothing says so, rather than showing an
              empty pane that looks like a failure to load. */}
          {!isLoading && totalShown === 0 && (
            <div className="px-2 py-2 text-[11px] text-gray-500 dark:text-gray-400">
              {query ? `No list matches “${query}”.` : 'No lists yet.'}
            </div>
          )}

          {groups.map(group => (
            <div key={group.key} className="mb-1.5">
              <div className="flex items-center gap-1 px-2 pt-2 pb-1">
                {group.icon && <group.icon className="h-2.5 w-2.5 text-gray-400" />}
                {/* 9.5px gray-400 was a label you had to look for. The
                    prototype's muted tone at 10px with a tighter track is
                    legible as structure without competing with the rows. */}
                <span className="text-[10px] font-semibold uppercase tracking-[0.045em] text-[#6b7b91] dark:text-gray-400">
                  {group.label}
                </span>
              </div>
              {group.lists.map(list => {
                const active = list.id === activeListId
                return (
                  <button
                    key={list.id}
                    type="button"
                    onClick={() => openList(list)}
                    aria-current={active ? 'true' : undefined}
                    title={active ? `${list.name} — showing now` : `Open ${list.name}`}
                    className={clsx(
                      /* 34px rows, as the prototype has them: tall enough to
                         scan a name without the pane turning into a wall of
                         text, and a comfortable pointer target. */
                      'group flex w-full items-center gap-2 rounded-[5px] px-[9px] py-2 text-left text-[12px] leading-[1.25] focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500',
                      active
                        /* Restrained: a tinted ground and a weight shift, no
                           border and no bar. The prototype's #e9eefb/#2449a9
                           at 650, which reads as selected rather than as a
                           second kind of button. */
                        ? 'bg-[#e9eefb] font-[650] text-[#2449a9] dark:bg-blue-500/15 dark:text-blue-200'
                        : 'text-[#4c5b70] hover:bg-gray-900/[0.05] hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.06]'
                    )}
                  >
                    {/* The list's own colour, where it has one. A dot, not a
                        badge: it identifies without competing with the name. */}
                    <span
                      aria-hidden
                      className={clsx(
                        'h-1.5 w-1.5 flex-shrink-0 rounded-full',
                        !list.color && 'bg-gray-300 dark:bg-gray-600'
                      )}
                      style={list.color ? { backgroundColor: list.color } : undefined}
                    />
                    <span className="min-w-0 flex-1 truncate">{list.name}</span>
                    {!group.countless && (
                      <span
                        className={clsx(
                          'flex-shrink-0 text-[10.5px] tabular-nums',
                          active ? 'text-blue-700 dark:text-blue-300' : 'text-gray-400'
                        )}
                      >
                        {list.item_count}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          ))}
        </div>

        {/* Creation and bulk list management are not reimplemented here. This
            opens the manager the application already has. */}
        <div className="border-t border-gray-900/[0.07] px-1 py-1.5 dark:border-white/[0.07]">
          <button
            type="button"
            onClick={() => setManagerOpen(true)}
            title="Create or manage lists"
            className="flex w-full items-center gap-2 rounded-[5px] px-[9px] py-2 text-[12px] text-[#4c5b70] hover:bg-gray-900/[0.05] hover:text-gray-900 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 dark:text-gray-400 dark:hover:bg-white/[0.06] dark:hover:text-white"
          >
            <Plus className="h-3.5 w-3.5" />
            New list
          </button>
        </div>
      </div>

      <AssetListManager
        isOpen={managerOpen}
        onClose={() => setManagerOpen(false)}
        onListSelect={(list: { id: string; name: string }) => {
          setManagerOpen(false)
          openList(list)
        }}
      />
    </>
  )
}
