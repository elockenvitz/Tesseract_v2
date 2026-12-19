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
import { ChevronLeft, ChevronRight, Filter, Layers, Plus, Search, Star, Users, X, MoreHorizontal } from 'lucide-react'
import clsx from 'clsx'
import { useAuth } from '../../hooks/useAuth'
import { useDeleteList } from '../../hooks/lists/useDeleteList'
import { ConfirmDialog } from '../ui/ConfirmDialog'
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
  /* Which row's contextual menu is open, and which list a delete is
     confirming against. Both are pane-local; neither is persisted. */
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const { user } = useAuth()
  const userId = user?.id ?? null
  const deleteList = useDeleteList(() => setDeleteTarget(null))

  /*
   * An open menu closes on the next click anywhere else, and on Escape.
   * Without this the only way to dismiss it is to pick something.
   */
  useEffect(() => {
    if (!menuFor) return
    const close = () => setMenuFor(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuFor(null) }
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuFor])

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

    /*
     * ── A saved screen is not a static list ───────────────────────────
     *
     * A list stores explicit membership; a screen stores criteria and
     * evaluates its membership on every run. Mixed into "My lists" they
     * looked identical, and the item count made it worse: `item_count`
     * comes from `asset_list_items`, which a screen has none of by design,
     * so the pane printed `0` beside a screen matching fourteen
     * securities. A zero that is really "not stored here" is the
     * missing-data-as-a-value defect in the sidebar.
     *
     * Screens are therefore lifted into their own section, drawn with a
     * filter glyph instead of a colour dot and with no count at all. A
     * favourited screen stays in Favourites — the reader put it there —
     * and is still drawn as a screen.
     */
    const isScreen = (l: ListSurface) => l.content_mode === 'screen'
    const screens = [...mine, ...collab, ...shared].filter(l => isScreen(l) && !favIds.has(l.id))
    const screenIds = new Set(screens.map(l => l.id))
    const notScreen = (l: ListSurface) => !screenIds.has(l.id)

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
      {
        key: 'mine',
        label: 'My lists',
        icon: null,
        lists: mine.filter(l => !favIds.has(l.id) && notScreen(l)),
      },
      {
        key: 'collab',
        label: 'Collaborative',
        icon: Users,
        lists: collab.filter(l => !favIds.has(l.id) && notScreen(l)),
      },
      {
        key: 'shared',
        label: 'Shared with me',
        icon: Users,
        lists: shared.filter(l => !favIds.has(l.id) && notScreen(l)),
      },
      /* Last, because criteria are a smaller part of most days' work than
         the lists themselves, and because it keeps the ownership groups
         adjacent to each other. */
      { key: 'screens', label: 'Saved screens', icon: Filter, lists: screens, countless: true },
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

  /*
   * All Assets answers the pane's search like any other row.
   *
   * Matched on the words a user would actually type for it. Without this the
   * entry would stay pinned at the top of a filtered pane, as though the
   * search had not been applied to it.
   */
  const matchesAllAssets = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return true
    return ['all assets', 'universe', 'securities', 'screen'].some(t => t.includes(needle))
  }, [query])

  /*
   * "No lists yet" must not appear while All Assets is the only row.
   *
   * The empty state is about the reader's own lists; with the universe entry
   * present the pane is not empty, and an empty-state line above a visible
   * row reads as a bug.
   */
  const showEmptyState = totalShown === 0 && !matchesAllAssets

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
          {!isLoading && showEmptyState && (
            <div className="px-2 py-2 text-[11px] text-gray-500 dark:text-gray-400">
              {query ? `No list matches “${query}”.` : 'No lists yet.'}
            </div>
          )}

          {/*
            * ── All Assets: the system-managed universe ──────────────────
            *
            * The second authorised entry point. All Assets keeps its home in
            * the global Assets tab group; this is a convenience route for
            * someone already organising lists, and it lands on exactly that
            * workspace — `open-assets-list` calls `handleTabChange`, which
            * focuses the existing `assets-list` tab or creates the canonical
            * one. No new tab type, no second workspace, no duplicate
            * implementation.
            *
            * Visually separated from the ownership groups by its own rule
            * and a layers glyph rather than a colour dot, because it is not
            * a list anyone owns: nobody can rename it, share it, delete it,
            * or remove a security from it. Hiding it when a search is
            * running would be wrong in the other direction — it is matched
            * against the query like everything else, so "all" finds it.
            */}
          {!isLoading && matchesAllAssets && (
            <div className="mb-1 border-b border-gray-900/[0.06] pb-1.5 dark:border-white/[0.06]">
              <div className="flex items-center gap-1 px-2 pt-2 pb-1">
                <span className="text-[10px] font-semibold uppercase tracking-[0.045em] text-[#6b7b91] dark:text-gray-400">
                  Universe
                </span>
              </div>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('open-assets-list'))}
                title="Open All Assets — every registered security"
                className="flex w-full min-w-0 items-center gap-2 rounded-[5px] px-[9px] py-2 text-left text-[12px] leading-[1.25] text-[#4c5b70] hover:bg-gray-900/[0.05] hover:text-gray-900 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 dark:text-gray-300 dark:hover:bg-white/[0.06]"
              >
                <Layers className="h-3 w-3 flex-shrink-0 text-[#8793a3]" aria-hidden />
                <span className="min-w-0 flex-1 truncate">All Assets</span>
                {/*
                  * No count. The pane prints item counts from
                  * `asset_lists.item_count`; All Assets has no membership
                  * row to count, and printing the universe size here would
                  * need a second query on every pane render to state a
                  * number nobody asked for.
                  */}
                <span className="flex-shrink-0 text-[9.5px] uppercase tracking-[0.04em] text-gray-400">
                  System
                </span>
              </button>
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
                /*
                 * Who may manage this list.
                 *
                 * Ownership only, from the row the surface already carries.
                 * The menu shows nothing it cannot perform: a reader looking
                 * at a list someone else owns gets the settings entry and no
                 * delete, rather than a greyed-out verb that looks like a
                 * permission problem.
                 */
                const owned = !!userId && list.created_by === userId
                return (
                  <div
                    key={list.id}
                    className="group relative flex items-center"
                  >
                  <button
                    type="button"
                    onClick={() => openList(list)}
                    aria-current={active ? 'true' : undefined}
                    title={active ? `${list.name} — showing now` : `Open ${list.name}`}
                    className={clsx(
                      /* 34px rows, as the prototype has them: tall enough to
                         scan a name without the pane turning into a wall of
                         text, and a comfortable pointer target. */
                      'flex w-full min-w-0 items-center gap-2 rounded-[5px] px-[9px] py-2 text-left text-[12px] leading-[1.25] focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500',
                      active
                        /* Restrained: a tinted ground and a weight shift, no
                           border and no bar. The prototype's #e9eefb/#2449a9
                           at 650, which reads as selected rather than as a
                           second kind of button. */
                        ? 'bg-[#e9eefb] font-[650] text-[#2449a9] dark:bg-blue-500/15 dark:text-blue-200'
                        : 'text-[#4c5b70] hover:bg-gray-900/[0.05] hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.06]'
                    )}
                  >
                    {/*
                      * A screen is marked wherever it appears — including in
                      * Favourites, where it sits beside static lists. The
                      * glyph is the distinction §25 asks for and it travels
                      * with the row rather than with the section, so a
                      * favourited screen is not silently reclassified as a
                      * list by its position.
                      *
                      * Otherwise the list's own colour, where it has one. A
                      * dot, not a badge: it identifies without competing
                      * with the name.
                      */}
                    {list.content_mode === 'screen' ? (
                      <Filter
                        aria-hidden
                        className={clsx(
                          'h-2.5 w-2.5 flex-shrink-0',
                          active ? 'text-[#2449a9] dark:text-blue-200' : 'text-[#8793a3]',
                        )}
                      />
                    ) : (
                      <span
                        aria-hidden
                        className={clsx(
                          'h-1.5 w-1.5 flex-shrink-0 rounded-full',
                          !list.color && 'bg-gray-300 dark:bg-gray-600'
                        )}
                        style={list.color ? { backgroundColor: list.color } : undefined}
                      />
                    )}
                    <span className="min-w-0 flex-1 truncate">{list.name}</span>
                    {/*
                      * No count for a screen, in any section. `item_count`
                      * reads `asset_list_items`, which a screen has none of,
                      * so the number was always 0 however many securities it
                      * matched. A blank states nothing; a 0 states something
                      * false.
                      */}
                    {!group.countless && list.content_mode !== 'screen' && (
                      <span
                        className={clsx(
                          'flex-shrink-0 text-[10.5px] tabular-nums',
                          active ? 'text-blue-700 dark:text-blue-300' : 'text-gray-400',
                          /* Yields to the menu button on hover rather than
                             sitting beside it: two small numbers-and-glyphs
                             at the same end of a 12px row is noise. */
                          'group-hover:opacity-0 group-focus-within:opacity-0',
                          menuFor === list.id && 'opacity-0',
                        )}
                      >
                        {list.item_count}
                      </span>
                    )}
                  </button>

                  {/*
                    * List management, where the list is.
                    *
                    * Everything here already existed and was reachable only
                    * through the manager dialog, which opens on its create
                    * form -- so from the pane there was no route to a list's
                    * own settings and no route at all to deleting one. The
                    * menu performs nothing itself: settings open the manager
                    * the application already has, and the delete is the same
                    * mutation that dialog runs, now shared.
                    */}
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      setMenuFor(menuFor === list.id ? null : list.id)
                    }}
                    aria-haspopup="menu"
                    aria-expanded={menuFor === list.id}
                    aria-label={`Manage ${list.name}`}
                    title={`Manage ${list.name}`}
                    className={clsx(
                      'absolute right-[5px] flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-[#8793a3]',
                      'opacity-0 transition-opacity hover:bg-white hover:text-gray-900 focus:outline-none',
                      'focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-blue-500',
                      'group-hover:opacity-100 group-focus-within:opacity-100',
                      menuFor === list.id && 'opacity-100 bg-white text-gray-900',
                      'dark:hover:bg-white/10 dark:hover:text-gray-100',
                    )}
                  >
                    <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
                  </button>

                  {menuFor === list.id && (
                    <div
                      role="menu"
                      className="absolute right-0 top-[30px] z-30 w-44 overflow-hidden rounded-md border border-[#e2e7ee] bg-white py-1 shadow-lg dark:border-white/10 dark:bg-gray-800"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setMenuFor(null); openList(list) }}
                        className="block w-full px-3 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-white/[0.06]"
                      >
                        Open list
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setMenuFor(null); setManagerOpen(true) }}
                        className="block w-full px-3 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-white/[0.06]"
                      >
                        List settings…
                      </button>
                      {/* Sharing lives on the open list's own header, where
                          the collaborator list is. Routing there beats a
                          second copy of that dialog. */}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setMenuFor(null); openList(list) }}
                        className="block w-full px-3 py-1.5 text-left text-[12px] text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-white/[0.06]"
                      >
                        Open to share…
                      </button>
                      {owned && (
                        <>
                          <div className="my-1 border-t border-[#edf0f4] dark:border-white/[0.07]" />
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              setMenuFor(null)
                              deleteList.reset()
                              setDeleteTarget({ id: list.id, name: list.name })
                            }}
                            className="block w-full px-3 py-1.5 text-left text-[12px] text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10"
                          >
                            Delete list
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  </div>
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

      {/*
        * Names the list it is about to delete, and says what survives.
        *
        * A list owns its membership rows and nothing else: the securities,
        * their research, the holdings and every investment record belong to
        * the organisation, not to the list, and none of them are touched.
        * Saying so is the difference between a confirmation a reader can act
        * on and one they have to guess at.
        */}
      <ConfirmDialog
        isOpen={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => { if (deleteTarget) deleteList.mutate(deleteTarget.id) }}
        title="Delete list"
        message={deleteTarget
          ? (deleteList.isError
            ? `"${deleteTarget.name}" could not be deleted. A list that still holds `
              + 'securities cannot be removed yet: the database records the removal of '
              + 'each one against the list itself, which is gone by then. Remove the '
              + 'securities from the list first, then delete it. This is a known defect '
              + 'and it has been reported.'
            : `Delete "${deleteTarget.name}"? The list and its membership rows go; `
              + 'the securities, their research and any holdings stay. This cannot be undone.')
          : ''}
        confirmText={deleteList.isError ? 'Try again' : 'Delete list'}
        cancelText="Cancel"
        variant="danger"
        isLoading={deleteList.isPending}
      />
    </>
  )
}
