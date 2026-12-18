import React from 'react'
import { useState, useCallback, useEffect } from 'react'
import { clsx } from 'clsx'
import { Eye, X, Archive } from 'lucide-react'
import { Header } from './Header'
import { TabManager, type Tab } from './TabManager'
import { CommunicationPane } from '../communication/CommunicationPane'
import { supabase } from '../../lib/supabase'
import { subscribeToEngagement } from '../../lib/engagement'
import type { EngagementTarget } from '../../lib/engagement'
import { NotificationPane } from '../notifications/NotificationPane'
import { isNavigableNotificationTarget } from '../../lib/notifications/routing'
import { useCommunication } from '../../hooks/useCommunication'
import { useNotifications } from '../../hooks/useNotifications'
import { useSidebarStore, type InspectableItemType } from '../../stores/sidebarStore'
/* The capture channel's one parser. See its note for why the listener below
   does not read `event.detail` directly. */
import { readCaptureOpen } from '../../lib/capture/prefill'
import { useOrganization } from '../../contexts/OrganizationContext'
import { useIsMobile } from '../../hooks/useMediaQuery'
import { MobileNavDrawer } from '../mobile/MobileNavDrawer'
import { OverflowAuditOverlay } from '../mobile/OverflowAuditOverlay'
import { ownsMobileViewport } from '../../lib/mobile/mobile-surfaces'
import { createScrollMemory, useRememberedScroll } from '../../lib/ui/scroll-memory'

/**
 * Where each tab had been scrolled to.
 *
 * ── Why the Asset Page loses its place, and why the fix is here ───────────
 *
 * Reported: "Both the canonical Asset Page and embedded Asset Workspace
 * appear to reload when I navigate to another application tab and return."
 *
 * The Asset Page does not own a scroller. `asset` is not in
 * `FULL_WIDTH_TAB_TYPES`, so it renders into the one `overflow-auto` div
 * below, which every other non-full-width tab also renders into. That div is
 * not keyed by tab and does not unmount, so the element SURVIVES the tab
 * change -- and its `scrollTop` does not survive what happens next: the new
 * tab's content is a different height, the browser clamps the offset to that
 * height, and coming back the reader is at the top of a page they had read
 * a long way down. Nothing had reloaded. They had been moved.
 *
 * That is why this is in `Layout` and not in `AssetTab`. A page cannot
 * remember a position in a scroller it does not own, and fixing it here
 * fixes it for every tab that shares the scroller rather than for one.
 *
 * Twelve, because a session's worth of open tabs is the thing being moved
 * between, and it is cheap: one number per tab.
 */
const tabScroll = createScrollMemory(12)

interface LayoutProps {
  children: React.ReactNode
  tabs: Tab[]
  activeTabId?: string
  onTabChange: (tabId: string) => void
  onTabClose: (tabId: string) => void
  onCloseTabs?: (tabIds: string[]) => void
  onNewTab: () => void
  onTabReorder: (fromIndex: number, toIndex: number) => void
  onTabsReorder?: (newTabs: Tab[]) => void
  onSearchResult?: (result: any) => void
  onFocusSearch?: () => void
  hideNewTab?: boolean
}

/*
  Tab types that should render full-width without padding.

  A surface belongs here when it owns its own frame -- its own header band, its
  own scrollport, its own internal gutters. The wrapper's `px-3 py-4 sm:px-6
  sm:py-6 lg:px-8` is for a page that is CONTENT inside a chrome, and putting
  it around a page that is already a chrome draws a second, narrower window
  inside the first: 32px of white on both sides and 24px top and bottom,
  measured, around a surface whose own header already starts at `px-6`.

  `dashboard-next` was the one such surface missing from this list, which is
  why it alone sat inset while `dashboard`, `ideas` and `today` -- the lenses
  it is a replacement for -- did not.

  `charting` was the other. It owns its frame as plainly as any surface here
  -- its own command bar, its own drawing rail, its own canvas that sizes
  itself to whatever box it is given -- and it was still being handed the
  content wrapper. Measured at 1920x889 before this: the canvas got 1812x680,
  94% of the width and 76% of the height, with 32px of white down each side
  and 24px top and bottom. A chart is the one surface where that white is
  never decoration: every pixel taken from the canvas is a bar the analyst
  cannot see.
*/
/*
 * `'list'` is singular and deliberate, and it is NOT a duplicate of `'lists'`.
 *
 * `'lists'` is the index — the page that lists your lists. `'list'` is one
 * list open as a workspace, which is the surface that now carries its own
 * organisation pane. The index was made full-width long ago; the individual
 * list never was, so the shared wrapper went on handing it 32px down each
 * side and 24px top and bottom. That inset is what stopped the pane from
 * reaching the left edge or the bottom of the workspace: it started 32px in
 * and floated, which read as a component dropped into a padded page rather
 * than a structural part of it.
 *
 * This is scoped to one tab type. Every other surface keeps the wrapper and
 * its padding exactly as before; the Lists workspace now owns its own
 * spacing, which it sets internally rather than inheriting.
 */
const FULL_WIDTH_TAB_TYPES = ['trade-lab', 'trade-queue', 'trade-book', 'coverage', 'organization', 'templates', 'dashboard', 'dashboard-next', 'audit', 'lists', 'list', 'idea-generator', 'today', 'ideas', 'ideas-v2', 'research-v2', 'portfolio-v2', 'decisions-v2', 'charting']

export function Layout({
  children,
  tabs,
  activeTabId,
  onTabChange,
  onTabClose,
  onCloseTabs,
  onNewTab,
  onTabReorder,
  onTabsReorder,
  onSearchResult,
  onFocusSearch,
  hideNewTab,
}: LayoutProps) {
  const {
    isCommPaneOpen,
    isCommPaneFullscreen,
    currentCitation,
    toggleCommPane,
    toggleCommPaneFullscreen,
    cite: originalCite,
    clearCitation,
    openCommPane
  } = useCommunication()

  const [commPaneView, setCommPaneView] = useState<'notifications' | 'profile' | 'ai' | 'direct-messages' | 'thoughts' | 'discuss'>('thoughts')
  const [commPaneContext, setCommPaneContext] = useState<{ contextType?: string, contextId?: string, contextTitle?: string } | null>(null)
  /**
   * The object + issue the pane was opened about, when it was opened via
   * the engagement seam rather than by following the active tab.
   *
   * Held alongside commPaneContext rather than replacing it: the existing
   * override (openThoughtsCapture) and the tab derivation both still work
   * exactly as before, and this adds the one thing neither could carry —
   * WHY the user is here.
   */
  const [engagementTarget, setEngagementTarget] = useState<EngagementTarget | null>(null)
  const [isFocusMode, setIsFocusMode] = useState(false)
  const { hasUnreadNotifications } = useNotifications()

  /*
   * The shared scroller's offset, per tab. See `tabScroll` above for why the
   * Asset Page cannot do this for itself.
   *
   * Keyed on the tab id and not on what the tab holds: two asset tabs are two
   * places the reader has been, and one offset for both would move each of
   * them to the other's position. A tab that is closed and reopened is a new
   * id and starts at the top, which is right -- closing it was the reader
   * saying they were done with it.
   */
  const { scroller: scrollport, onScroll: onScrollportScroll } =
    useRememberedScroll<HTMLDivElement>(tabScroll, activeTabId ?? null)

  // On phones the tab strip is replaced by a nav drawer opened from the
  // Tesseract mark — the Chrome-tab metaphor assumes you are juggling several
  // surfaces at once, which does not survive a 390px viewport.
  const isMobile = useIsMobile()
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false)

  // Close the drawer if the viewport grows back to desktop mid-session
  // (rotation, or a resized browser window), so it cannot get stranded open.
  useEffect(() => {
    if (!isMobile) setIsMobileNavOpen(false)
  }, [isMobile])

  // Global sidebar store for thoughts capture/inspect modes
  const {
    sidebarMode,
    selectedItem,
    openCaptureSidebar,
    openInspector,
    backToCapture
  } = useSidebarStore()

  // Wrap cite function to exit focus mode after citing
  const cite = useCallback((content: string, fieldName?: string) => {
    originalCite(content, fieldName)
    // Exit focus mode after citing a component
    if (isFocusMode) {
      setIsFocusMode(false)
    }
  }, [originalCite, isFocusMode])

  const handleShowCoverageManager = useCallback(() => {
    // Open coverage as a tab instead of modal
    onSearchResult?.({
      id: 'coverage',
      title: 'Coverage',
      type: 'coverage',
      data: { initialView: 'active' }
    })
  }, [onSearchResult])

  /**
   * Uncover the page before taking the reader to it.
   *
   * ── The defect this closes ────────────────────────────────────────────────
   *
   * Expanded, the pane is `left-0 right-0 top-16 bottom-0`: it covers the tab
   * strip and the entire page and leaves only the header reachable. So the
   * header search bar, the one control still in reach, opened the asset tab
   * BEHIND the conversation. The screen did not change. Searching an asset
   * from inside ACT AI looked like it had navigated within ACT AI, because the
   * only thing a reader could see afterwards was still ACT AI.
   *
   * Collapse, not close. On the desktop rail the pane drops back to its 384px
   * width, so the asset page appears beside a conversation that is still
   * open — the reader asked a question about a name and then went to look at
   * it, and throwing the thread away would punish them for doing both. On a
   * phone there is no narrow form (the pane is a full-height sheet), so there
   * it is hidden instead, which is what the nav drawer already did for this
   * same reason.
   *
   * It is a hide either way, never an unmount: `CommunicationPane` stays
   * mounted and merely translated, so a half-typed question and an
   * in-progress Quick Idea both survive the trip. See `capture-draft.test`.
   */
  const revealPageBehindPane = useCallback(() => {
    if (isCommPaneFullscreen) toggleCommPaneFullscreen()
    if (isMobile && isCommPaneOpen) toggleCommPane()
  }, [isCommPaneFullscreen, toggleCommPaneFullscreen, isMobile, isCommPaneOpen, toggleCommPane])

  /** Navigation that came from the app chrome, which the pane may be covering. */
  const handleChromeNavigation = useCallback((result: any) => {
    revealPageBehindPane()
    onSearchResult?.(result)
  }, [revealPageBehindPane, onSearchResult])

  // Each toolbar button toggles its own view: clicking when its view is
  // already open closes the right pane; clicking otherwise opens it on
  // that view. Previously the same click always opened, never closed —
  // users had no obvious way to dismiss the pane without clicking some
  // other view first.
  const handleShowNotifications = () => {
    if (isCommPaneOpen && commPaneView === 'notifications') {
      toggleCommPane()
      return
    }
    setCommPaneView('notifications')
    if (!isCommPaneOpen) toggleCommPane()
  }

  const handleShowDirectMessages = () => {
    if (isCommPaneOpen && commPaneView === 'direct-messages') {
      toggleCommPane()
      return
    }
    setCommPaneView('direct-messages')
    if (!isCommPaneOpen) toggleCommPane()
  }

  const handleShowProfile = () => {
    if (isCommPaneOpen && commPaneView === 'profile') {
      toggleCommPane()
      return
    }
    setCommPaneView('profile')
    if (!isCommPaneOpen) toggleCommPane()
  }

  const handleShowAI = () => {
    if (isCommPaneOpen && commPaneView === 'ai') {
      toggleCommPane()
      return
    }
    setCommPaneView('ai')
    if (!isCommPaneOpen) toggleCommPane()
  }

  const handleShowThoughts = () => {
    if (isCommPaneOpen && commPaneView === 'thoughts') {
      toggleCommPane()
      return
    }
    // Use sidebar store to open in capture mode
    openCaptureSidebar()
    setCommPaneView('thoughts')
    if (!isCommPaneOpen) toggleCommPane()
  }

  const handleNotificationClick = useCallback((notification: any) => {

    // Handle coverage_manager_requests type - open as a tab
    if (notification.type === 'coverage_manager_requests') {
      onSearchResult?.({
        id: 'coverage-requests',
        title: 'Coverage',
        type: 'coverage',
        data: { initialView: 'requests' }
      })
      // Close the comm pane
      if (isCommPaneOpen) {
        toggleCommPane()
      }
      return
    }

    // Handle workflow access requests - navigate to workflow Team & Admins tab
    if (notification.type === 'workflow' && notification.tab === 'admins') {
      // Create a workflow search result with the tab parameter
      onSearchResult({
        ...notification,
        type: 'workflow',
        activeTab: 'admins' // Pass the tab to open
      })
      // Close the comm pane
      if (isCommPaneOpen) {
        toggleCommPane()
      }
      return
    }

    /*
      Everything else the pane resolved.

      This used to read `if (notification.type === 'asset')`, so only asset
      destinations navigated. NotificationPane also resolves notes, lists and
      price targets, and each of those was a dead tap: nothing opened, nothing
      closed, no feedback of any kind. On a phone that is worse than on
      desktop, because the pane is a full-height sheet — the tap appeared to do
      nothing at all rather than revealing a tab behind a 384px rail.

      The pane decides where a notification goes; this only carries the reader
      there and gets the sheet out of the way.
    */
    if (isNavigableNotificationTarget(notification)) {
      onSearchResult?.(notification)
      if (isCommPaneOpen) {
        toggleCommPane()
      }
    }
  }, [isCommPaneOpen, toggleCommPane, onSearchResult])

  const handleFocusMode = useCallback((enable: boolean) => {
    setIsFocusMode(enable)
    // Focus mode is no longer tied to context conversations.
    // Keep the flag for any citation-based features that remain.
  }, [isCommPaneOpen, toggleCommPane])

  // ESC key listener to exit focus mode
  useEffect(() => {
    const handleEscKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isFocusMode) {
        handleFocusMode(false)
      }
    }

    document.addEventListener('keydown', handleEscKey)
    return () => document.removeEventListener('keydown', handleEscKey)
  }, [isFocusMode, handleFocusMode])

  // Listen for custom event to open direct messages
  useEffect(() => {
    const handleOpenDirectMessage = (event: CustomEvent) => {
      const { conversationId } = event.detail
      // Switch to direct-messages view
      setCommPaneView('direct-messages')

      // Open the comm pane if not already open
      if (!isCommPaneOpen) {
        toggleCommPane()
      }

      // Set the conversation ID in the URL or state
      // The DirectMessagesSection will pick it up
      const url = new URL(window.location.href)
      url.searchParams.set('conversation', conversationId)
      window.history.pushState({}, '', url.toString())
    }

    window.addEventListener('openDirectMessage', handleOpenDirectMessage as EventListener)
    return () => window.removeEventListener('openDirectMessage', handleOpenDirectMessage as EventListener)
  }, [isCommPaneOpen, toggleCommPane])

  /**
   * Open an asset tab from a bare ticker.
   *
   * ── The event had no listener at all ──────────────────────────────────────
   *
   * `AISection` turns every $TICKER the model mentions into a pill and
   * dispatches `open-asset-by-symbol` on click. Its own comment said so:
   * "Until that listener is wired, the pill renders but clicks are a no-op --
   * visual win first, navigation later." Nothing was ever wired, so every
   * ticker pill in the AI pane was dead: it looked exactly like a link,
   * highlighted on hover, and did nothing at all when clicked.
   *
   * This is the listener. It belongs here because `Layout` is where tabs are
   * reached (`tabs`, `onTabChange`, `onSearchResult`) and where the app's
   * other window-event seams already live.
   *
   * ── A symbol is not enough to open a tab ──────────────────────────────────
   *
   * The tab wants the asset's id, so the symbol has to be resolved first.
   * `ilike` rather than `eq` because a model writes "$aapl" as readily as
   * "$AAPL", and the same lookup in `AddTradeIdeaModal` is already
   * case-insensitive.
   *
   * An already-open tab is switched to rather than duplicated, matching
   * `handleContextChange` below. The match is on the tab's symbol, which is
   * what this event has, instead of the id it does not yet.
   *
   * Silent on a symbol that resolves to nothing: the model can invent a
   * ticker, and an error toast for a plausible-looking hallucination would
   * blame the reader for the model's guess.
   */
  useEffect(() => {
    const openAsset = async (symbol: string) => {
      const open = tabs.find(
        t => t.type === 'asset' &&
          String(t.data?.symbol ?? '').toUpperCase() === symbol.toUpperCase(),
      )
      if (open) {
        onTabChange(open.id)
        return
      }

      const { data } = await supabase
        .from('assets')
        .select('id, symbol, company_name, sector')
        .ilike('symbol', symbol)
        .limit(1)

      /* Named at the boundary: an untyped Supabase select infers `never[]`
         here, as most queries in this app do, so reading `.id` off the row
         is an error until the shape is stated once. */
      const found = (data as unknown as Array<{
        id: string; symbol: string; company_name: string | null; sector: string | null
      }> | null)?.[0]
      if (!found) return

      onSearchResult?.({
        id: found.id,
        title: found.symbol,
        type: 'asset',
        data: found,
      })
    }

    /* Sync listener around the async work, rather than an async handler cast
       to `EventListener`: the cast is the thing TypeScript objects to, and
       `addEventListener` discards a returned promise anyway. */
    const handleOpenAssetBySymbol = (event: Event) => {
      const detail = (event as CustomEvent).detail
      const symbol = String(detail?.symbol ?? '').trim()
      if (!symbol) return
      void openAsset(symbol)
    }

    window.addEventListener('open-asset-by-symbol', handleOpenAssetBySymbol)
    return () => window.removeEventListener('open-asset-by-symbol', handleOpenAssetBySymbol)
  }, [tabs, onTabChange, onSearchResult])

  // Listen for custom event to open thoughts capture (from Attention Dashboard)
  useEffect(() => {
    const handleOpenThoughtsCapture = (event: CustomEvent) => {
      /*
       * Parsed, not destructured.
       *
       * This listener used to pull four fields off `event.detail` and drop the
       * rest, which is why `prefillText` -- dispatched by the AI action
       * catalogue since it was written -- never reached a form. `readCaptureOpen`
       * validates the whole request in one place and says which prefills the
       * forms can actually honour.
       */
      const request = readCaptureOpen(event.detail)
      if (!request) return
      const { contextType, contextId, contextTitle, captureType, prefill } = request

      // Set context if provided
      if (contextType && contextId) {
        setCommPaneContext({ contextType, contextId, contextTitle })
      }

      // Use store to open in capture mode (with optional auto-select type)
      openCaptureSidebar(captureType, prefill ?? null)

      // Switch to thoughts view
      setCommPaneView('thoughts')

      // Open the comm pane if not already open
      if (!isCommPaneOpen) {
        toggleCommPane()
      }
    }

    window.addEventListener('openThoughtsCapture', handleOpenThoughtsCapture as EventListener)
    return () => window.removeEventListener('openThoughtsCapture', handleOpenThoughtsCapture as EventListener)
  }, [isCommPaneOpen, toggleCommPane, openCaptureSidebar])

  /**
   * The engagement seam.
   *
   * One subscriber for every surface. A surfaced item calls
   * openEngagement(target, mode) and this binds the object into the pane the
   * app already has — so the user never re-types the ticker, re-finds the
   * idea, or restates the problem to open AI or a team thread.
   *
   * The commPaneContext override is set as well as engagementTarget so that
   * everything downstream which still reads contextType/contextId — the
   * conversation list, the citation flow, the thoughts capture — keeps
   * working. Where the target has no taggable object of its own, this falls
   * back to the asset it hangs off, matching toAITags.
   */
  useEffect(() => subscribeToEngagement(({ target, mode }) => {
    setEngagementTarget(target)

    const taggable = ['asset', 'portfolio', 'theme', 'note']
    if (taggable.includes(target.objectType)) {
      setCommPaneContext({
        contextType: target.objectType,
        contextId: target.objectId,
        contextTitle: target.label,
      })
    } else if (target.assetId) {
      setCommPaneContext({
        contextType: 'asset',
        contextId: target.assetId,
        contextTitle: target.symbol ?? target.label,
      })
    } else {
      setCommPaneContext(null)
    }

    // The requested mode is honoured exactly, including when the object
    // cannot hold a thread.
    //
    // An earlier revision substituted AI for an unsupported Discuss. That was
    // wrong: it silently changed what the user asked for, and the substitution
    // was invisible — a user who asked to talk to a person would have found
    // themselves talking to a model without being told. Surfaces avoid the
    // situation by asking canDiscuss() before offering the control; if a
    // request arrives anyway, EngagementThread renders an explicit unavailable
    // state that names why. Failing visibly beats redirecting quietly.
    setCommPaneView(mode)
    openCommPane()
  }), [openCommPane])

  // Listen for custom event to open thought detail (from Ideas tab)
  useEffect(() => {
    const handleOpenThoughtDetail = (event: CustomEvent) => {
      const { thoughtId, itemType } = event.detail || {}
      if (!thoughtId) return

      // Use store to open in inspect mode
      const type = (itemType || 'quick_thought') as InspectableItemType
      openInspector(type, thoughtId)

      // Switch to thoughts view
      setCommPaneView('thoughts')

      // Open the comm pane if not already open
      if (!isCommPaneOpen) {
        toggleCommPane()
      }
    }

    window.addEventListener('openThoughtDetail', handleOpenThoughtDetail as EventListener)
    return () => window.removeEventListener('openThoughtDetail', handleOpenThoughtDetail as EventListener)
  }, [isCommPaneOpen, toggleCommPane, openInspector])

  // Determine communication context from active tab
  const getCommContext = () => {
    if (!activeTabId) return { contextType: undefined, contextId: undefined, contextTitle: undefined }
    
    const activeTab = tabs.find(tab => tab.id === activeTabId)
    if (!activeTab) return { contextType: undefined, contextId: undefined, contextTitle: undefined }
    
    // Extract context from tab type and data
    if (activeTab.type === 'asset' && activeTab.data?.id) {
      // Use full format: "SYMBOL - Company Name" to match recent conversations
      const symbol = activeTab.data.symbol || activeTab.title
      const companyName = activeTab.data.company_name
      const contextTitle = companyName ? `${symbol} - ${companyName}` : symbol

      return {
        contextType: 'asset' as const,
        contextId: activeTab.data.id,
        contextTitle
      }
    }
    
    if (activeTab.type === 'portfolio' && activeTab.data?.id) {
      return {
        contextType: 'portfolio' as const,
        contextId: activeTab.data.id,
        contextTitle: activeTab.data.name || activeTab.title
      }
    }
    
    if (activeTab.type === 'theme' && activeTab.data?.id) {
      return {
        contextType: 'theme' as const,
        contextId: activeTab.data.id,
        contextTitle: activeTab.data.name || activeTab.title
      }
    }
    
    if (activeTab.type === 'notebook' && activeTab.data?.id) {
      return {
        contextType: 'note' as const,
        contextId: activeTab.data.id,
        contextTitle: activeTab.data.name || activeTab.title
      }
    }

    if (activeTab.type === 'project' && activeTab.data?.id) {
      return {
        contextType: 'project' as const,
        contextId: activeTab.data.id,
        contextTitle: activeTab.data.title || activeTab.title
      }
    }

    if (activeTab.type === 'list' && activeTab.data?.id) {
      return {
        contextType: 'list' as const,
        contextId: activeTab.data.id,
        contextTitle: activeTab.data.name || activeTab.title
      }
    }

    // For other tab types (dashboard, etc.), don't provide context
    return { contextType: undefined, contextId: undefined, contextTitle: undefined }
  }

  // Use override context if set, otherwise fall back to tab-based context
  const tabContext = getCommContext()
  const hasOverride = commPaneContext !== null
  const { contextType, contextId, contextTitle } = hasOverride
    ? commPaneContext
    : tabContext

  const handleContextChange = useCallback((contextType: string, contextId: string, contextTitle: string, contextData?: any) => {
    // If context is being cleared (back to conversation list), clear the override
    if (!contextType || !contextId) {
      setCommPaneContext({ contextType: undefined, contextId: undefined, contextTitle: undefined })
      return
    }
    // Set the override context
    setCommPaneContext({ contextType, contextId, contextTitle })

    // Find if there's already a tab for this context
    const existingTab = tabs.find(tab =>
      tab.data?.id === contextId && tab.type === contextType
    )

    if (existingTab) {
      // Switch to existing tab
      onTabChange(existingTab.id)
    } else {
      // Create new tab for this context
      if (onSearchResult) {
        // For assets, use just the symbol as the title, not the full "SYMBOL - Company Name"
        let tabTitle = contextTitle
        if (contextType === 'asset' && contextData?.symbol) {
          tabTitle = contextData.symbol
        }

        onSearchResult({
          id: contextId,
          title: tabTitle,
          type: contextType,
          data: contextData || { id: contextId, [contextType === 'asset' ? 'symbol' : 'name']: contextTitle }
        })
      }
    }
  }, [tabs, onTabChange, onSearchResult])

  const { isOrgArchived } = useOrganization()

  return (
    <div className="h-viewport flex flex-col bg-white dark:bg-gray-900 overflow-hidden">
      <Header
        /* Every destination the header reaches — search, the nav menus, the
           recents lists — goes out through this one prop, and all of them
           were landing behind an expanded pane. */
        onSearchResult={handleChromeNavigation}
        onShowDirectMessages={handleShowDirectMessages}
        onShowNotifications={handleShowNotifications}
        onShowCoverageManager={handleShowCoverageManager}
        isCommPaneOpen={isCommPaneOpen}
        onToggleCommPane={toggleCommPane}
        commPaneView={commPaneView}
        onShowAI={handleShowAI}
        onShowThoughts={handleShowThoughts}
        onOpenMobileNav={() => setIsMobileNavOpen(true)}
      />
      {isOrgArchived && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 flex items-center justify-center gap-2 text-sm text-amber-800">
          <Archive className="w-4 h-4 flex-shrink-0" />
          <span className="font-medium">This organization is archived.</span>
          <span className="text-amber-600">All data is read-only. Contact a platform administrator to restore.</span>
        </div>
      )}
      {!isMobile && (
        <TabManager
          tabs={tabs}
          activeTabId={activeTabId}
          onTabChange={onTabChange}
          onTabClose={onTabClose}
          onCloseTabs={onCloseTabs}
          onNewTab={onNewTab}
          onTabReorder={onTabReorder}
          onTabsReorder={onTabsReorder}
          onFocusSearch={onFocusSearch}
          hideNewTab={hideNewTab}
        />
      )}
      <main className="flex-1 min-h-0 overflow-hidden">
        {(() => {
          const activeTab = tabs.find(tab => tab.id === activeTabId)
          const isFullWidth = activeTab && FULL_WIDTH_TAB_TYPES.includes(activeTab.type)
          const isCompactPad = activeTab && ['outcomes'].includes(activeTab.type)
          /*
            A note on a phone is a writing surface, and this wrapper was taxing
            it twice. `py-4` top and bottom is 32px of page margin around an
            editor that already owns a header, a format bar and a save row; and
            `overflow-auto` puts a second scrollport around a component whose
            body is already `flex-1 overflow-y-auto`, which is the nested
            scroller that makes a phone editor feel like it is dragging.

            Both go away at phone width for the note tab only. The horizontal
            padding stays, because the editor's own `max-sm:-mx-3` is what
            reclaims it and the two have to agree. Desktop is untouched.
          */
          const isMobileNote = !!activeTab && activeTab.type === 'note' && isMobile
          /*
            Surfaces that own the phone viewport get it whole — no padding, no
            wrapping scrollport — exactly as a full-width tab does.

            Declared per surface in the mobile registry rather than inferred
            here from what a page's root happens to look like; see
            `ownsViewportOnMobile`. Phone only: on desktop these pages keep the
            standard wrapper, so nothing about the wide layout moves.
          */
          const ownsViewport = !!activeTab && isMobile && ownsMobileViewport(activeTab.type)
          const isBare = isFullWidth || ownsViewport
          return (
            <div
              ref={scrollport}
              onScroll={onScrollportScroll}
              data-slot="tab-scrollport"
              className={clsx(
              "relative h-full flex flex-col",
              isBare || isMobileNote ? "overflow-hidden" : isCompactPad ? "overflow-hidden p-2" : "overflow-auto",
              !isBare && !isCompactPad && (isMobileNote ? "px-3" : "px-3 py-4 sm:px-6 sm:py-6 lg:px-8"),
              "transition-[margin] duration-300 ease-in-out",
              // The comm pane becomes a bottom sheet on phones, so it must not
              // reserve a 384px right margin out of a 390px viewport.
              isCommPaneOpen && !isCommPaneFullscreen && !isMobile ? "mr-96" : "mr-0",
              isFocusMode && "ring-4 ring-primary-400 ring-opacity-50"
            )}>
          {isFocusMode && (
            <div className="fixed top-20 left-1/2 transform -translate-x-1/2 z-50 bg-primary-600 text-white px-6 py-3 rounded-full shadow-lg flex items-center space-x-3">
              <Eye className="h-5 w-5" />
              <span className="font-medium">Focus Mode: Click any component to cite it • Press ESC to exit</span>
              <button
                onClick={() => handleFocusMode(false)}
                className="ml-2 hover:bg-primary-700 rounded-full p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {React.cloneElement(children as React.ReactElement, { onCite: cite, isFocusMode })}
            </div>
          )
        })()}
      </main>
      
      <CommunicationPane
        isMobile={isMobile}
        isOpen={isCommPaneOpen}
        onToggle={toggleCommPane}
        isFullscreen={isCommPaneFullscreen}
        onToggleFullscreen={toggleCommPaneFullscreen}
        view={commPaneView}
        onViewChange={setCommPaneView}
        contextType={contextType}
        contextId={contextId}
        contextTitle={contextTitle}
        engagementTarget={engagementTarget}
        /*
          Where the reader is ACTUALLY standing — the active tab, before the
          override above is applied.

          `commPaneContext` and `engagementTarget` are both set on every
          engagement and neither is cleared on navigation, so after resuming
          a thread from AAPL and walking to MSFT all three of the pane's
          notions of "what this is about" still said AAPL. The tab is the
          only one that follows the reader, so it is the one the pane
          compares the open conversation against.
        */
        tabSubject={tabContext.contextType && tabContext.contextId
          ? {
              type: tabContext.contextType,
              id: tabContext.contextId,
              label: tabContext.contextTitle ?? null,
            }
          : null}
        citedContent={currentCitation?.content}
        fieldName={currentCitation?.fieldName}
        onCite={cite}
        onContextChange={handleContextChange}
        onShowCoverageManager={handleShowCoverageManager}
        onFocusMode={handleFocusMode}
        isFocusMode={isFocusMode}
        onNotificationClick={handleNotificationClick}
        sidebarMode={sidebarMode}
        selectedItem={selectedItem}
        onBackToCapture={backToCapture}
        onOpenInspector={openInspector}
        onOpenSettings={() => {
          // Dispatch event to open settings modal in Header
          window.dispatchEvent(new CustomEvent('openSettings'))
          // Close the comm pane
          if (isCommPaneOpen) {
            toggleCommPane()
          }
        }}
      />

      {/* Inert unless the URL carries ?overflow=1 */}
      <OverflowAuditOverlay />

      {isMobile && (
        <MobileNavDrawer
          open={isMobileNavOpen}
          onClose={() => setIsMobileNavOpen(false)}
          /*
            Navigating from the drawer gets the pane out of the way.

            ── The defect this closes ──────────────────────────────────────
            On a phone the communication pane is a full-height sheet. Open
            Quick Ideas, reach past it to the menu button in the header, pick
            another surface — and the new surface opened BEHIND the sheet,
            which stayed exactly where it was. Nothing looked like it had
            happened, and the way out was to find the sheet's own close
            control.

            Hiding it is the whole fix, and it must be a hide rather than an
            unmount: `CommunicationPane` is always mounted and merely
            translated off-screen, so an in-progress capture keeps its type and
            everything typed into it. Closing the pane preserves the draft;
            tearing it down would not. See `capture-draft.test`.

            Both callbacks now use the shared `revealPageBehindPane`, so the
            drawer and the header search bar cannot drift apart on what
            "get out of the way" means.
          */
          onSearchResult={handleChromeNavigation}
          onOpenSearch={onFocusSearch}
          tabs={tabs}
          activeTabId={activeTabId}
          onTabChange={tabId => {
            revealPageBehindPane()
            onTabChange(tabId)
          }}
          onTabClose={onTabClose}
        />
      )}
    </div>
  )
}