import { useState, useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bell, Mail, User, Users, Settings, LogOut, ChevronDown, Menu, Lightbulb, Building2, FileText, Target, Calendar, FolderKanban, TrendingUp, Briefcase, List, Repeat, LineChart, FolderOpen, ListTodo, BookOpen, Plus, Shield, Beaker, Lock, Sparkles, Tag, StickyNote, Search, Sun } from 'lucide-react'
import { clsx } from 'clsx'
import { useAuth } from '../../hooks/useAuth'
import { useNotifications } from '../../hooks/useNotifications'
import { useOrganization } from '../../contexts/OrganizationContext'
import { useMorphSession } from '../../hooks/useMorphSession'
import { supabase } from '../../lib/supabase'
import { readUnreadDirectMessages } from '../../lib/messaging/unread-direct-messages'
import { GlobalSearch } from '../search/GlobalSearch'
import { FeedbackWidget } from '../feedback/FeedbackWidget'
import { MorphBanner } from '../support/MorphBanner'
import { usePilotMode } from '../../hooks/usePilotMode'
import { ProfilePage } from '../../pages/ProfilePage'
import { SettingsPage } from '../../pages/SettingsPage'
import { SetupWizard } from '../onboarding/SetupWizard'
import { TesseractLogo } from '../ui/TesseractLogo'
import { ActMark } from '../ui/ActMark'
import { useIsMobile } from '../../hooks/useMediaQuery'
import { MobileSearchOverlay } from '../mobile/MobileSearchOverlay'
import { OrgLogo } from '../organization/OrgLogo'
import { ACT_AI } from '../../lib/ai/brand'
// SetupWizard removed — org creation disabled for normal users

interface HeaderProps {
  onSearchResult: (result: any) => void
  onFocusSearch?: () => void
  onShowDirectMessages?: () => void
  onShowNotifications?: () => void
  onShowCoverageManager?: () => void
  isCommPaneOpen?: boolean
  onToggleCommPane?: () => void
  commPaneView?: string
  onShowAI?: () => void
  onShowThoughts?: () => void
  /** Phone only — the Tesseract mark opens the nav drawer instead of the
   *  app-launcher dropdown, which is wider than a phone viewport. */
  onOpenMobileNav?: () => void
}

export function Header({
  onSearchResult,
  onFocusSearch,
  onShowDirectMessages,
  onShowNotifications,
  onShowCoverageManager,
  isCommPaneOpen,
  onToggleCommPane,
  commPaneView = 'thoughts',
  onShowAI = () => {},
  onShowThoughts = () => {},
  onOpenMobileNav
}: HeaderProps) {
  const isMobile = useIsMobile()
  const [showMobileSearch, setShowMobileSearch] = useState(false)
  const [showUserMenu, setShowUserMenu] = useState(false)
  const [showAppMenu, setShowAppMenu] = useState(false)
  const [showOrgSwitcher, setShowOrgSwitcher] = useState(false)
  const [showProfile, setShowProfile] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showCustomization, setShowCustomization] = useState(false)
  // showOrgWizard removed — org creation disabled for normal users
  const userMenuRef = useRef<HTMLDivElement>(null)
  const appMenuRef = useRef<HTMLDivElement>(null)
  const orgSwitcherRef = useRef<HTMLDivElement>(null)
  const { user, signOut } = useAuth()
  const { hasUnreadNotifications, unreadCount } = useNotifications()
  const { currentOrg, currentOrgId, userOrgs, switchOrg, isLoading } = useOrganization()
  /*
   * A workspace is named, and the list has not placed it yet.
   *
   * Only happens while the durable org is being verified against the
   * database, which is the one moment it is absent from the cached list
   * without being gone. Saying "Choose workspace" there claims something
   * not yet known, so the label waits instead.
   */
  const orgUnresolved = !currentOrg && !!currentOrgId
  /*
   * Openable when there is a choice to make, or when no workspace is
   * active. One organization that is already current has nothing to
   * switch to; one that nobody is in still has to be enterable.
   */
  const canOpenOrgSwitcher = userOrgs.length > 1 || !currentOrg

  /*
   * There was a `new Image()` preload loop here, keyed on `[userOrgs]`.
   *
   * It existed to warm the browser cache so the switcher dropdown would not
   * flash empty squares. It could never do that: `userOrgs` was rebuilt by
   * its query on every refetch — every 60 seconds, and on every window
   * refocus — and each rebuild carried a newly signed logo URL. A new URL is
   * a new cache key, so the loop did not warm a cache, it defeated one, and
   * downloaded 1.44 MB per org per refetch whether or not the menu was ever
   * opened. It was 86.1% of this project's Supabase egress.
   *
   * The dropdown rows now resolve the logo themselves via `OrgLogo` below,
   * which shares one cached signed URL per (bucket, path). The URL is stable
   * for fifty minutes, so the browser's own image cache does the warming
   * that this loop was trying to force.
   */
  const { activeSession } = useMorphSession()
  const pilotMode = usePilotMode()

  // During an active morph session, display the target user's identity in the
  // header/user menu so the admin sees "what the user sees". auth.uid() stays
  // the admin, so mutations and audit trails remain correct.
  const { data: morphTargetUser } = useQuery({
    queryKey: ['morph-target-user', activeSession?.target_user_id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('users')
        .select('email, first_name, last_name, full_name, user_type')
        .eq('id', activeSession!.target_user_id)
        .maybeSingle()
      if (error) return null
      return data
    },
    enabled: !!activeSession?.target_user_id,
    staleTime: 5 * 60 * 1000,
  })

  // Platform admin check — gates "Create Organization" for multi-org users
  const { data: isPlatformAdmin = false } = useQuery({
    queryKey: ['is-platform-admin', user?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('is_platform_admin')
      if (error) return false
      return data === true
    },
    enabled: !!user?.id,
    staleTime: 10 * 60 * 1000,
  })

  // User details are already loaded in the user object from useAuth.
  // When morphing, overlay target user's display fields (name, email, avatar,
  // role) so the header reflects who the admin is viewing-as.
  const userDetails = (morphTargetUser
    ? { ...(user as any), ...morphTargetUser }
    : (user as any))

  /*
   * Check for unread direct messages (conversation_messages table only).
   *
   * The 1+N loop that used to be inline here is now one RPC. See
   * `src/lib/messaging/unread-direct-messages.ts` for the measurement and for
   * why there is still a fallback path.
   *
   * ── On the interval ─────────────────────────────────────────────────────
   *
   * 5s with `staleTime: 0` meant this badge was the most frequently executed
   * query in the product. 20s, because the thing it drives is a dot on an
   * icon, and because the two responsiveness paths that actually matter are
   * kept:
   *
   *   - `refetchOnWindowFocus` is retained, so coming back to the tab checks
   *     immediately. That is how a returning reader notices, not the timer.
   *   - Sending or reading a message invalidates this key directly, so the
   *     badge reacts to the reader's own actions without waiting.
   *
   * `staleTime` is 15s rather than 0 so focus and interval cannot both fire a
   * request within the same few seconds; with 0 they did.
   *
   * This is NOT the path that would make incoming chat feel live. That needs
   * `conversation_messages` in the realtime publication, which it is not in,
   * and which is a separate decision. The subscription below is wired to that
   * table today and has therefore never delivered an event.
   */
  const { data: hasUnreadDirectMessages, refetch: refetchDirectMessagesUnstable } = useQuery({
    queryKey: ['unread-direct-messages', user?.id],
    queryFn: () => readUnreadDirectMessages(user!.id),
    enabled: !!user?.id,
    refetchInterval: 20000,
    refetchOnWindowFocus: true,
    staleTime: 15000,
  })

  // Stable ref for refetch to avoid re-creating realtime subscription on every render
  const refetchDMRef = useRef(refetchDirectMessagesUnstable)
  refetchDMRef.current = refetchDirectMessagesUnstable

  // Listen for openSettings event from AI section
  useEffect(() => {
    const handleOpenSettings = () => {
      setShowSettings(true)
    }
    window.addEventListener('openSettings', handleOpenSettings)
    return () => window.removeEventListener('openSettings', handleOpenSettings)
  }, [])

  // The mobile nav drawer's search row opens the same overlay. An event keeps
  // the drawer (rendered by Layout) from having to thread state through Header.
  useEffect(() => {
    const handler = () => setShowMobileSearch(true)
    window.addEventListener('open-mobile-search', handler)
    return () => window.removeEventListener('open-mobile-search', handler)
  }, [])

  // Subscribe to real-time message updates
  useEffect(() => {
    if (!user?.id) return

    // Subscribe to new conversation messages for immediate notification.
    // Uses broadcast channel as a reliable fallback alongside postgres_changes,
    // since RLS can prevent realtime events from reaching the subscriber.
    const channel = supabase
      .channel('header-messages')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'conversation_messages'
        },
        () => {
          // Small delay to ensure DB write is committed before refetch
          setTimeout(() => refetchDMRef.current(), 500)
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'conversation_participants',
          filter: `user_id=eq.${user.id}`
        },
        () => {
          refetchDMRef.current()
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [user?.id])

  // Listen for open-app-launcher event so other surfaces (e.g. the
  // Outcomes graduation banner) can pop the launcher menu open without
  // having to wire a prop or context through to here.
  useEffect(() => {
    const handler = () => setShowAppMenu(true)
    window.addEventListener('open-app-launcher', handler)
    return () => window.removeEventListener('open-app-launcher', handler)
  }, [])

  // Close dropdowns when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
        setShowUserMenu(false)
      }
      if (appMenuRef.current && !appMenuRef.current.contains(event.target as Node)) {
        setShowAppMenu(false)
      }
      if (orgSwitcherRef.current && !orgSwitcherRef.current.contains(event.target as Node)) {
        setShowOrgSwitcher(false)
      }
    }

    if (showUserMenu || showAppMenu || showOrgSwitcher) {
      document.addEventListener('mousedown', handleClickOutside)
      return () => document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [showUserMenu, showAppMenu, showOrgSwitcher])

  const handleSignOut = async () => {
    try {
      await signOut()
      setShowUserMenu(false)
    } catch (error) {
      console.error('Failed to sign out:', error)
    }
  }

  // Function to get user initials from first and last name, fallback to email
  const getUserInitials = () => {
    if (userDetails?.first_name && userDetails?.last_name) {
      return (userDetails.first_name[0] + userDetails.last_name[0]).toUpperCase()
    }

    // Fallback to email-based initials
    const email = userDetails?.email || user?.email
    if (!email) return ''

    const parts = email.split('@')[0].split('.')
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase()
    }

    const name = email.split('@')[0]
    return name.length >= 2 ? name.substring(0, 2).toUpperCase() : name.toUpperCase()
  }

  // Function to get display name
  const getDisplayName = () => {
    if (userDetails?.first_name && userDetails?.last_name) {
      return `${userDetails.first_name} ${userDetails.last_name}`
    }
    
    // Fallback to email username
    const email = userDetails?.email || user?.email
    if (!email) return ''

    // Try to parse name from email if it follows firstname.lastname@domain format
    const emailParts = email.split('@')[0].split('.')
    if (emailParts.length >= 2) {
      return emailParts.map((part: string) =>
        part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
      ).join(' ')
    }

    return email.split('@')[0]
  }

  return (
    /*
      `flex-shrink-0`, and that is the whole bug.

      ── Why the app bar disappeared ─────────────────────────────────────────
      `Layout` is `h-viewport flex flex-col overflow-hidden`. This header is a
      flex child of that column and had no shrink rule, so it defaulted to
      `flex: 0 1 auto` — shrinkable. Its sibling `<main>` is `flex-1`, which
      shrinks first, but once the column itself gets shorter than its content
      the header gives way too and collapses toward zero height.

      `h-viewport` is `100dvh`, which shrinks when the keyboard opens and when
      the URL bar appears. That is why the bar vanished "sometimes" rather than
      on any particular screen: it tracks the keyboard, not the route. Nothing
      conditionally hides it — `Layout` renders it unconditionally — so the
      cause was never a visibility branch.

      `sticky top-0 z-40` stays for the stacking context its dropdowns rely on,
      though the sticky itself is inert here: the scrollport is inside `main`,
      not around the shell.
    */
    <header className="flex-shrink-0 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700 sticky top-0 z-40">
      <div className="px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16 min-w-0 gap-1">
          {/* Logo, Org Switcher, and Search */}
          {/* min-w-0 lets this column shrink below its content width; without
              it the flex row refuses to compress and overflows the viewport. */}
          <div className="flex items-center flex-1 min-w-0">
            {/* App Launcher — icon only */}
            <div className="relative" ref={appMenuRef}>
              <button
                onClick={() => {
                  // Tick off post-graduation Get Started step 1.
                  // PilotPostGradGetStarted listens for this and marks
                  // the stage; markStage is self-deduped so re-clicks
                  // don't repeatedly hit the DB.
                  window.dispatchEvent(new CustomEvent('pilot-postgrad:app-launcher-opened'))
                  if (isMobile && onOpenMobileNav) {
                    onOpenMobileNav()
                    return
                  }
                  setShowAppMenu(!showAppMenu)
                }}
                className={clsx(
                  'flex items-center justify-center gap-1 h-11 px-1 -ml-1 rounded-lg transition-colors',
                  'hover:bg-gray-100 dark:hover:bg-gray-800',
                  'md:w-9 md:h-9 md:px-0'
                )}
                aria-label={isMobile ? 'Open menu' : 'App launcher'}
                aria-haspopup="menu"
                title={isMobile ? 'Menu' : 'App launcher'}
              >
                <TesseractLogo size={32} />
                {/* A hamburger is the unambiguous "this opens navigation"
                    signal on a phone; a chevron reads as a dropdown. Desktop
                    keeps the bare mark, where the launcher grid is familiar. */}
                <Menu className="md:hidden h-4 w-4 text-gray-600 dark:text-gray-300" />
              </button>


              {/* App Launcher Panel */}
              {showAppMenu && !isMobile && pilotMode.effectiveIsPilot && (
                <div className="absolute left-0 top-full mt-2 w-80 bg-white dark:bg-gray-800 rounded-xl shadow-xl border border-gray-200 dark:border-gray-700 py-3 z-50">
                  {/* Pilot badge */}
                  <div className="px-4 pb-2 flex items-center gap-1.5">
                    <Sparkles className="w-3 h-3 text-primary-500" />
                    <span className="text-xs font-semibold text-primary-700 uppercase tracking-wider">Pilot</span>
                  </div>

                  {/* The canonical Dashboard leads. The pre-Today one is
                      still reachable directly beneath it, named as legacy so
                      the two never read as competing primary surfaces. */}
                  <div className="px-2 pb-2">
                    <button
                      onClick={() => {
                        setShowAppMenu(false)
                        onSearchResult({ id: 'today', title: 'Dashboard', type: 'today', data: null })
                      }}
                      className="w-full flex items-center gap-3 p-3 rounded-lg ring-1 ring-primary-200 bg-primary-50/40 hover:bg-primary-50 transition-colors"
                    >
                      <div className="w-10 h-10 rounded-lg flex items-center justify-center bg-primary-100 shrink-0">
                        <Sun className="h-5 w-5 text-primary-600" />
                      </div>
                      <div className="flex-1 text-left">
                        <div className="text-sm font-semibold text-gray-900 dark:text-white">Dashboard</div>
                        <div className="text-[11px] text-gray-500 dark:text-gray-400">The few things worth your morning</div>
                      </div>
                    </button>

                  </div>

                  {/* Secondary tiles — the pilot decision loop. Idea
                      Pipeline → Trade Lab sit alongside each other as
                      the two routing paths into a decision. */}
                  <div className="grid grid-cols-2 gap-1 px-2 pb-2">
                    <button
                      onClick={() => {
                        setShowAppMenu(false)
                        onSearchResult({ id: 'trade-queue', title: 'Idea Pipeline', type: 'trade-queue', data: null })
                      }}
                      className="flex flex-col items-center p-3 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                    >
                      <div className="w-9 h-9 rounded-lg flex items-center justify-center mb-1 bg-amber-50">
                        <Lightbulb className="h-5 w-5 text-amber-500" />
                      </div>
                      <span className="text-[11px] font-medium text-gray-700 dark:text-gray-200">Idea Pipeline</span>
                    </button>
                    <button
                      onClick={() => {
                        setShowAppMenu(false)
                        window.dispatchEvent(new CustomEvent('openTradeLab', { detail: {} }))
                      }}
                      className="flex flex-col items-center p-3 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                    >
                      <div className="w-9 h-9 rounded-lg flex items-center justify-center mb-1 bg-primary-50">
                        <Beaker className="h-5 w-5 text-primary-600" />
                      </div>
                      <span className="text-[11px] font-medium text-gray-700 dark:text-gray-200">Trade Lab</span>
                    </button>
                  </div>

                  {/* Teaser: downstream surfaces (preview until unlocked) */}
                  <div className="border-t border-gray-100 dark:border-gray-700 pt-3 px-4 pb-2 flex items-center justify-between">
                    <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Connected surfaces</span>
                    <Lock className="w-3 h-3 text-gray-300" />
                  </div>
                  <div className="grid grid-cols-2 gap-1 px-2 pb-2">
                    {[
                      { key: 'tradeBook' as const, type: 'trade-book', title: 'Trade Book',  icon: BookOpen, bg: 'bg-indigo-50', color: 'text-indigo-500' },
                      { key: 'outcomes'  as const, type: 'outcomes',   title: 'Outcomes',    icon: Target,   bg: 'bg-teal-50',    color: 'text-teal-500' },
                    ].map(item => {
                      const level = pilotMode.accessFor(item.key)
                      if (level === 'hidden') return null
                      return (
                        <button
                          key={item.type}
                          onClick={() => {
                            setShowAppMenu(false)
                            if (level === 'full') {
                              onSearchResult({ id: item.type, title: item.title, type: item.type, data: null })
                            } else {
                              window.dispatchEvent(new CustomEvent('pilot-teaser', {
                                detail: { featureLabel: item.title, reason: 'preview' }
                              }))
                            }
                          }}
                          className="flex flex-col items-center p-3 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors opacity-75"
                          title={level === 'preview' ? 'Pilot preview — unlocks after your first accepted decision' : undefined}
                        >
                          <div className={clsx('w-9 h-9 rounded-lg flex items-center justify-center mb-1 relative', item.bg)}>
                            <item.icon className={clsx('h-5 w-5', item.color)} />
                            {level === 'preview' && (
                              <div className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-white flex items-center justify-center shadow-sm dark:bg-gray-800">
                                <Lock className="w-2 h-2 text-gray-400" />
                              </div>
                            )}
                          </div>
                          <span className="text-[11px] font-medium text-gray-600 dark:text-gray-300">{item.title}</span>
                        </button>
                      )
                    })}
                  </div>

                  {/*
                    Coverage — the pilot's own setup, still reachable.

                    It opens once they have declared any, through the same
                    access map every other tile here reads; nothing routes
                    around the gate. Editing it has no bearing on the mission
                    or on graduation, which is why it sits down here with
                    Organization rather than among the decision-loop tiles.
                  */}
                  {pilotMode.canUse('coverage') && (
                    <div className="border-t border-gray-100 dark:border-gray-700 pt-2 px-2 pb-1">
                      <button
                        onClick={() => {
                          setShowAppMenu(false)
                          onSearchResult({ id: 'coverage', title: 'Coverage', type: 'coverage', data: null })
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                      >
                        <Users className="h-4 w-4 text-gray-400" />
                        <span className="text-xs font-medium text-gray-500 dark:text-gray-400">Coverage</span>
                      </button>
                    </div>
                  )}

                  {/* Organization (always allowed so pilots can manage members) */}
                  {pilotMode.canSee('organization') && (
                    <div className="border-t border-gray-100 dark:border-gray-700 pt-2 px-2 pb-1">
                      <button
                        onClick={() => {
                          setShowAppMenu(false)
                          onSearchResult({ id: 'organization', title: 'Organization', type: 'organization', data: null })
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                      >
                        <Building2 className="h-4 w-4 text-gray-400" />
                        <span className="text-xs font-medium text-gray-500 dark:text-gray-400">Organization</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Full (non-pilot) app menu */}
              {showAppMenu && !isMobile && !pilotMode.effectiveIsPilot && (
                <div className="absolute left-0 top-full mt-2 w-80 bg-white dark:bg-gray-800 rounded-xl shadow-xl border border-gray-200 dark:border-gray-700 py-3 z-50">
                  {/* Future: System status row can be added here */}

                  {/* The canonical Decision OS, grouped and named as the
                      product rather than as build stages. Internal ids and
                      event contracts are untouched -- only the labels the user
                      reads change, which is the smallest safe way to retire
                      "Ideas V2" and "Book". */}
                  {/*
                    RESEARCH, PORTFOLIO AND DECISIONS ARE NOT LISTED HERE.

                    They were, and each one opened `DashboardShell` on its own
                    lens -- the SAME component with the same props the lens bar
                    inside Dashboard already mounts. Clicking "Research" here
                    and clicking Dashboard -> Research produced an identical
                    screen, except this one spent a second tab on it. There was
                    no answer to "why would I go to one rather than the other",
                    because there was no difference.

                    So the lens bar is the only way in, and these three are
                    reachable in one click from Dashboard. The `research-v2` /
                    `portfolio-v2` / `decisions-v2` tab types still exist and
                    still render: saved sessions and deep links carry them, and
                    `DashboardPage` mounts each on its lens exactly as before.
                    This removes a duplicate DOOR, not a surface.

                    Global search never offered these three (`useObjectSearch`
                    lists Dashboard, Ideas and Today only), so this menu was
                    the single duplicate door and there is no second one left
                    behind.

                    The grid stays `grid-cols-3` with two entries. The "More"
                    group below is also three across, and shared column edges
                    with one empty cell reads better than two icon grids on
                    different tracks in one menu.
                  */}
                  <div className="px-4 pb-2">
                    <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Decision OS</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 px-2 pb-3">
                    {[
                      { id: 'today', title: 'Dashboard', type: 'today', icon: Sun, color: 'text-blue-600', bg: 'bg-blue-50' },
                      /*
                        AND "IDEAS" WAS HERE, FOR THE SAME REASON AS THE THREE
                        ABOVE.

                        `DashboardNext` carries Ideas and Explore as its two
                        lenses, behind one bar, and "Dashboard" above opens it.
                        So this was a door onto a lens of the surface the entry
                        beside it already opened -- the duplicate-door case the
                        note at the top of this menu removed `research-v2`,
                        `portfolio-v2` and `decisions-v2` for.

                        The `ideas` tab type still exists and still renders:
                        saved sessions and deep links carry it, and
                        `IdeasAppPage` mounts on it exactly as before. This
                        removes a door, not a surface.

                        Global search's own `ideas` entry goes with it, for the
                        same reason and in the same commit. Unlike the three
                        above, Ideas WAS listed there, so leaving it would have
                        left the second door standing and made this half a fix.
                      */
                      /*
                        A THIRD ENTRY WAS HERE, AND IT DECIDED.

                        "Dashboard (new)" opened `DashboardNext` in a tab of
                        its own, on purpose and temporarily: the Dashboard
                        rebuilt as the feed was being decided, and a reader
                        cannot decide that without being able to open both and
                        go back. The note said this entry would disappear when
                        it did, "either because the trial lost or because
                        'Dashboard' above starts opening it."

                        The second one. "Dashboard" above opens it now, so
                        this was a second door onto the same surface -- which
                        is what the note at the top of this menu removed three
                        other entries for.
                      */
                    ].map(item => (
                      <button
                        key={item.id}
                        onClick={() => {
                          setShowAppMenu(false)
                          onSearchResult({ id: item.id, title: item.title, type: item.type, data: null })
                        }}
                        className="flex flex-col items-center p-3 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                      >
                        <div className={clsx('w-9 h-9 rounded-lg flex items-center justify-center mb-1.5', item.bg)}>
                          <item.icon className={clsx('h-[18px] w-[18px]', item.color)} />
                        </div>
                        <span className="text-[11px] text-gray-700 dark:text-gray-300 text-center leading-tight">{item.title}</span>
                      </button>
                    ))}
                  </div>

                  {/* Everything the Decision OS has not yet replaced. Demoted
                      out of the primary group, not removed -- these still work
                      and people still use them. */}
                  <div className="px-4 pb-2">
                    <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">More</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 px-2 pb-3">
                    {[
                      { id: 'trade-queue', title: 'Pipeline', type: 'trade-queue', icon: ListTodo, color: 'text-amber-500', bg: 'bg-amber-50' },
                      { id: 'assets-list', title: 'Assets', type: 'assets-list', icon: TrendingUp, color: 'text-blue-500', bg: 'bg-blue-50' },
                      { id: 'portfolios-list', title: 'Portfolios', type: 'portfolios-list', icon: Briefcase, color: 'text-emerald-500', bg: 'bg-emerald-50' },
                      { id: 'themes-list', title: 'Themes', type: 'themes-list', icon: Tag, color: 'text-fuchsia-500', bg: 'bg-fuchsia-50' },
                      { id: 'trade-lab', title: 'Trade Lab', type: 'trade-lab', icon: Beaker, color: 'text-orange-500', bg: 'bg-orange-50' },
                      { id: 'trade-book', title: 'Trade Book', type: 'trade-book', icon: BookOpen, color: 'text-indigo-500', bg: 'bg-indigo-50' },
                      { id: 'outcomes', title: 'Outcomes', type: 'outcomes', icon: Target, color: 'text-teal-500', bg: 'bg-teal-50' },
                    ].map(item => (
                      <button
                        key={item.id}
                        onClick={() => {
                          setShowAppMenu(false)
                          onSearchResult({ id: item.id, title: item.title, type: item.type, data: null })
                        }}
                        className="flex flex-col items-center p-3 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors group/tile"
                      >
                        <div className={clsx('w-10 h-10 rounded-lg flex items-center justify-center mb-1.5', item.bg)}>
                          <item.icon className={clsx('h-5 w-5', item.color)} />
                        </div>
                        <span className="text-xs font-medium text-gray-700 dark:text-gray-200 text-center leading-tight">{item.title}</span>
                      </button>
                    ))}
                  </div>

                  {/* Work Management */}
                  <div className="border-t border-gray-100 dark:border-gray-700 pt-3 px-4 pb-2">
                    <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Work Management</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 px-2 pb-3">
                    {[
                      { id: 'lists', title: 'Lists', type: 'lists', icon: List, color: 'text-violet-500', bg: 'bg-violet-50' },
                      { id: 'notes-list', title: 'Notes', type: 'notes-list', icon: StickyNote, color: 'text-yellow-600', bg: 'bg-yellow-50' },
                      { id: 'workflows', title: 'Process', type: 'workflows', icon: Repeat, color: 'text-cyan-500', bg: 'bg-cyan-50' },
                      { id: 'projects-list', title: 'Projects', type: 'projects-list', icon: FolderKanban, color: 'text-indigo-500', bg: 'bg-indigo-50' },
                      { id: 'templates', title: 'Templates', type: 'templates', icon: FileText, color: 'text-amber-600', bg: 'bg-amber-50' },
                      { id: 'coverage', title: 'Coverage', type: 'coverage', icon: Users, color: 'text-sky-500', bg: 'bg-sky-50' },
                    ].map(item => (
                      <button
                        key={item.id}
                        onClick={() => {
                          setShowAppMenu(false)
                          onSearchResult({ id: item.id, title: item.title, type: item.type, data: null })
                        }}
                        className="flex flex-col items-center p-3 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors group/tile"
                      >
                        <div className={clsx('w-10 h-10 rounded-lg flex items-center justify-center mb-1.5', item.bg)}>
                          <item.icon className={clsx('h-5 w-5', item.color)} />
                        </div>
                        <span className="text-xs font-medium text-gray-700 dark:text-gray-200 text-center leading-tight">{item.title}</span>
                      </button>
                    ))}
                    {/* Ops Portal: access via /ops directly — no product UI link */}
                  </div>

                  {/* Tools - visually de-emphasized */}
                  <div className="border-t border-gray-100 dark:border-gray-700 pt-3 px-4 pb-2">
                    <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider">Tools</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 px-2 pb-1">
                    {[
                      { id: 'charting', title: 'Charting', type: 'charting', icon: LineChart, color: 'text-gray-400', bg: 'bg-gray-100 dark:bg-gray-800' },
                      { id: 'files', title: 'Files', type: 'files', icon: FolderOpen, color: 'text-gray-400', bg: 'bg-gray-100 dark:bg-gray-800' },
                      { id: 'calendar', title: 'Calendar', type: 'calendar', icon: Calendar, color: 'text-gray-400', bg: 'bg-gray-100 dark:bg-gray-800' },
                    ].map(item => (
                      <button
                        key={item.id}
                        onClick={() => {
                          setShowAppMenu(false)
                          onSearchResult({ id: item.id, title: item.title, type: item.type, data: null })
                        }}
                        className="flex flex-col items-center p-2.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors group/tile"
                      >
                        <div className={clsx('w-8 h-8 rounded-md flex items-center justify-center mb-1', item.bg)}>
                          <item.icon className={clsx('h-4 w-4', item.color)} />
                        </div>
                        <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400 text-center leading-tight">{item.title}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Search, on the left where the desktop search field is, separated
                from the launcher by the same divider the org switcher uses.
                Unfilled: a solid pill read as a button competing with the
                launcher, where this is really the head of the content column. */}
            <div className="md:hidden h-5 w-px bg-gray-200 dark:bg-gray-700 mx-2 flex-shrink-0" />
            <button
              onClick={() => setShowMobileSearch(true)}
              className="md:hidden inline-flex items-center justify-center h-9 w-9 rounded-full no-touch-target text-gray-400 dark:text-gray-500 active:bg-gray-100 dark:active:bg-gray-800 transition-colors"
              aria-label="Search"
              title="Search"
            >
              {/* The word went. Eight controls were competing across a 390px
                  bar and this one spent ~50px restating a magnifier that every
                  phone user already reads. `aria-label` keeps it named for
                  assistive tech, and it still opens the same full overlay.
                  Desktop is unaffected — it has a real search FIELD, not this. */}
              <Search className="h-[18px] w-[18px] shrink-0" />
            </button>

            {/* Divider + Org Switcher. Hidden on phones: the drawer carries
                the org name and switcher, which frees the top bar for the
                controls that have to be one tap away. */}
            {/*
              Shown whenever the reader belongs to an organization — NOT only
              when the current one resolves.

              This was gated on `currentOrg`, which is `userOrgs.find(o => o.id
              === currentOrgId)`. So the moment the durable current org stopped
              naming a workspace in the list — it was deleted, the membership
              list is a beat behind, or the heal decision handed back null
              because several remain and the reader must pick — the entire
              switcher disappeared. The one control that can fix a bad current
              org vanished exactly when it was the only thing needed, and a
              newly provisioned org had nowhere to be selected from.

              The dropdown also required two or more organizations, which is
              right when one of them is already active and wrong when none is:
              a single workspace nobody is in still has to be enterable.
            */}
            {userOrgs.length > 0 && (
              <>
              <div className="hidden md:block h-5 w-px bg-gray-200 dark:bg-gray-700 mx-1.5 md:mx-3 flex-shrink-0" />
              <div className="hidden md:block relative" ref={orgSwitcherRef}>
                <button
                  data-slot="org-switcher-trigger"
                  onClick={() => { if (canOpenOrgSwitcher) setShowOrgSwitcher(!showOrgSwitcher) }}
                  className={clsx(
                    'flex items-center gap-1.5 px-2 py-1 rounded-md text-sm transition-colors',
                    canOpenOrgSwitcher
                      ? 'hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer'
                      : 'cursor-default'
                  )}
                  aria-label={currentOrg ? 'Switch organization' : 'Choose organization'}
                  title={canOpenOrgSwitcher ? 'Switch organization' : currentOrg?.name}
                >
                  <span className={clsx(
                    'font-semibold text-sm md:text-base max-w-[104px] md:max-w-[200px] truncate',
                    currentOrg
                      ? 'text-gray-800 dark:text-gray-200'
                      : 'text-amber-700 dark:text-amber-400',
                  )}>
                    {/* Says what is true. A reader whose workspace is gone is
                        not in an unnamed one; they are in none. */}
                    {currentOrg?.name ?? (orgUnresolved ? '…' : 'Choose workspace')}
                  </span>
                  {!!currentOrg?.settings?.pilot_mode && (
                    <span className="px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 rounded">
                      Pilot
                    </span>
                  )}
                  {canOpenOrgSwitcher && (
                    <ChevronDown className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                  )}
                </button>

                {showOrgSwitcher && canOpenOrgSwitcher && (
                  <div className="absolute left-0 top-full mt-1 w-64 bg-white dark:bg-gray-800 rounded-lg shadow-xl border border-gray-200 dark:border-gray-700 py-1 z-50">
                    <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-700">
                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                        {currentOrg ? 'Switch Organization' : 'Choose Organization'}
                      </p>
                    </div>
                    {userOrgs.map((org) => (
                      <button
                        key={org.id}
                        onClick={async () => {
                          try {
                            await switchOrg(org.id)
                            setShowOrgSwitcher(false)
                          } catch (err: any) {
                            console.error('Failed to switch org:', err)
                          }
                        }}
                        className={clsx(
                          'w-full flex items-center space-x-3 px-3 py-2.5 text-sm transition-colors text-left',
                          org.id === currentOrg?.id
                            ? 'bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-300'
                            : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
                        )}
                      >
                        <OrgLogo path={org.logo_url} />
                        <span className="font-medium truncate">{org.name}</span>
                        {org.id === currentOrg?.id && (
                          <span className="ml-auto text-indigo-500 text-xs">Active</span>
                        )}
                      </button>
                    ))}
                    {/* Create Organization removed — orgs are provisioned by platform admin only */}
                  </div>
                )}
              </div>
              </>
            )}

            {/* Search. Hidden on phones: an <input> has an intrinsic
                min-content width from its default `size` (~20 chars), which
                `min-w-0` on the wrapper cannot shrink past — it held the header
                wider than the viewport and pushed the profile off-screen. Phones
                get a search icon that opens MobileSearchOverlay instead. */}
            <div className="hidden md:block flex-1 min-w-0 md:max-w-lg md:ml-5">
              <GlobalSearch onSelectResult={onSearchResult} onFocusSearch={onFocusSearch} />
            </div>

            {/* Feedback pill — lives next to the search bar so it's
                always reachable without floating over the page.
                Mounted at every width, not just md+: the widget owns the
                `open-feedback-widget` listener, and MobileNavDrawer's
                feedback row dispatches at it. Gating the mount on md meant
                phone users had no way to report anything at all — the one
                surface a tester most needs, missing exactly where most of
                the testing happens. The trigger button itself is still
                desktop-only; the component hides it below md. */}
            <div className="ml-3 flex-shrink-0">
              <FeedbackWidget />
            </div>

            {/* Morph-session indicator — only renders when actively morphing */}
            <div className="hidden md:block ml-3 flex-shrink-0">
              <MorphBanner />
            </div>
          </div>

          {/* Right side actions. Search has moved to the left beside the
              launcher, which leaves room for capture, AI, DMs, notifications
              and the avatar. */}
          <div className="flex items-center flex-shrink-0 gap-1 md:gap-2">
            {/* Capture Thought Button */}
            <button
              onClick={() => {
                onShowThoughts()
              }}
              className={clsx(
                // Kept on phones: capturing an idea the moment you have one is
                // the point of the mobile app, so it must be reachable from
                // every screen. Amber on mobile so it reads as the one
                // create action rather than another grey utility icon.
                "inline-flex items-center justify-center h-9 w-9 rounded-full transition-colors relative no-touch-target hover:bg-gray-100 dark:hover:bg-gray-800",
                isCommPaneOpen && commPaneView === 'thoughts'
                  ? "text-amber-600 bg-amber-100 dark:bg-amber-900/40"
                  : "text-amber-500 md:text-gray-400 md:hover:text-gray-600 dark:hover:text-gray-300"
              )}
              title="Capture an idea"
            >
              <Lightbulb className="h-5 w-5" />
            </button>

            {/* AI Button */}
            <button
              onClick={() => {
                onShowAI()
              }}
              className={clsx(
                "inline-flex items-center justify-center h-9 w-9 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors relative no-touch-target",
                isCommPaneOpen && commPaneView === 'ai'
                  ? "text-primary-600 bg-primary-100 dark:bg-primary-900/40 dark:text-primary-300"
                  : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
              )}
              title={ACT_AI}
            >
              {/* The ACT AI identity: the approved dots mark, untiled.
                  The cube is Tesseract, the dots are ACT AI — the same
                  vertices, which is what makes them read as a pair rather than
                  as two logos.

                  This replaced `Sparkles`, which had itself replaced a gradient
                  chip. The chip's defect was that it was its own coloured BOX:
                  a filled rectangle cannot pick up the button's hover and
                  pressed colours, so AI was the one control in the bar that
                  never looked pressed. The dots do not reintroduce that — they
                  are thirteen small marks on transparency, so the button's own
                  `bg-primary-100` pressed background shows through between them
                  and the state still reads.

                  They do not take `currentColor`: the approved artwork's amber
                  depth ramp IS the identity, and tinting it grey to match the
                  other glyphs would discard the thing being integrated.

                  Distinct from capture on purpose: amber lightbulb is Quick
                  Ideas, the dot figure is ACT AI. Same button, same
                  `onShowAI()`, same route — only the mark changed. */}
              <ActMark size={20} />
            </button>
            
            {/* Direct Messages Button */}
            <button
              onClick={() => {
                onShowDirectMessages?.()
              }}
              className={clsx(
                "inline-flex items-center justify-center h-9 w-9 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors relative no-touch-target",
                isCommPaneOpen && commPaneView === 'direct-messages'
                  ? "text-primary-600 bg-primary-100 dark:bg-primary-900/40 dark:text-primary-300"
                  : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
              )}
              title="Direct messages"
            >
              <Mail className="h-5 w-5" />
              {hasUnreadDirectMessages && (
                <span className="absolute top-1.5 right-1.5 block h-2 w-2 rounded-full bg-red-500 ring-2 ring-white dark:ring-gray-900"></span>
              )}
            </button>
            
            {/* Notifications Button */}
            <button
              onClick={() => {
                onShowNotifications?.()
              }}
              className={clsx(
                "inline-flex items-center justify-center h-9 w-9 rounded-full transition-colors relative no-touch-target hover:bg-gray-100 dark:hover:bg-gray-800",
                isCommPaneOpen && commPaneView === 'notifications'
                  ? "text-primary-600 bg-primary-100 dark:bg-primary-900/40 dark:text-primary-300"
                  : "text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
              )}
              title="View notifications"
            >
              <Bell className="h-5 w-5" />
              {hasUnreadNotifications && (
                <span className="absolute top-0 right-0 flex items-center justify-center min-w-[17px] h-[17px] px-1 text-[10px] font-bold text-white bg-error-500 rounded-full ring-2 ring-white dark:ring-gray-900">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
            
            {/* Profile Button */}
            <div className="relative" ref={userMenuRef}>
              <button
                onClick={() => setShowUserMenu(!showUserMenu)}
                className="flex items-center justify-center gap-0 md:gap-3 h-9 w-9 md:h-auto md:w-auto md:px-2 md:py-1.5 no-touch-target text-gray-700 hover:text-gray-900 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full md:rounded-lg transition-colors dark:hover:text-white dark:text-gray-300"
                title="Account menu"
              >
                <div className="w-7 h-7 md:w-8 md:h-8 shrink-0 rounded-full bg-primary-600 flex items-center justify-center">
                  <span className="text-white text-sm font-semibold">
                    {getUserInitials()}
                  </span>
                </div>
                <div className="hidden md:block text-left">
                  <p className="text-sm font-medium text-gray-900 dark:text-white">
                    {getDisplayName()}
                  </p>
                  <p className="text-xs text-gray-500 capitalize dark:text-gray-400">{userDetails?.user_role || 'Investor'}</p>
                </div>
                <ChevronDown className="hidden md:block h-4 w-4 text-gray-400" />
              </button>

              {/* User Menu Dropdown */}
              {showUserMenu && (
                <div className="absolute right-0 top-full mt-2 w-48 bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 py-1 z-50">
                  {/* Menu Items */}
                  <button
                    onClick={() => {
                      setShowUserMenu(false)
                      setShowProfile(true)
                    }}
                    className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center transition-colors"
                  >
                    <User className="h-4 w-4 mr-3 text-gray-400" />
                    Profile
                  </button>

                  <button
                    onClick={() => {
                      setShowUserMenu(false)
                      onSearchResult({
                        id: 'templates',
                        title: 'Templates',
                        type: 'templates'
                      })
                    }}
                    className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center transition-colors"
                  >
                    <FileText className="h-4 w-4 mr-3 text-gray-400" />
                    Templates
                  </button>

                  <button
                    onClick={() => {
                      setShowUserMenu(false)
                      onShowCoverageManager?.()
                    }}
                    className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center transition-colors"
                  >
                    <Users className="h-4 w-4 mr-3 text-gray-400" />
                    Coverage
                  </button>

                  <button
                    onClick={() => {
                      setShowUserMenu(false)
                      onSearchResult({
                        id: 'organization',
                        title: 'Organization',
                        type: 'organization',
                        data: null
                      })
                    }}
                    className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center transition-colors"
                  >
                    <Building2 className="h-4 w-4 mr-3 text-gray-400" />
                    Organization
                  </button>

                  <button
                    onClick={() => {
                      setShowUserMenu(false)
                      setShowCustomization(true)
                    }}
                    className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center transition-colors"
                  >
                    <Sparkles className="h-4 w-4 mr-3 text-gray-400" />
                    Customize workspace
                  </button>

                  <button
                    onClick={() => {
                      setShowUserMenu(false)
                      setShowSettings(true)
                    }}
                    className="w-full px-4 py-2 text-left text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 flex items-center transition-colors"
                  >
                    <Settings className="h-4 w-4 mr-3 text-gray-400" />
                    Settings
                  </button>

                  {/* Sign Out */}
                  <div className="border-t border-gray-200 dark:border-gray-700 mt-1 pt-1">
                    <button
                      onClick={handleSignOut}
                      className="w-full px-4 py-2 text-left text-sm text-error-600 hover:bg-error-50 flex items-center transition-colors"
                    >
                      <LogOut className="h-4 w-4 mr-3" />
                      Sign Out
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      
      {/* Profile Modal */}
      {showProfile && (
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div 
            className="fixed inset-0 bg-black bg-opacity-50 transition-opacity"
            onClick={() => setShowProfile(false)}
          />
          <div className="flex min-h-full items-center justify-center p-4">
            <div className="relative bg-white dark:bg-gray-900 rounded-xl shadow-xl max-w-2xl w-full mx-auto transform transition-all p-8">
              <ProfilePage onClose={() => setShowProfile(false)} />
            </div>
          </div>
        </div>
      )}
      
      {/* Settings Modal */}
      {showSettings && (
        <div className="fixed inset-0 z-50 overflow-y-auto">
          <div
            className="fixed inset-0 bg-black bg-opacity-50 transition-opacity"
            onClick={() => setShowSettings(false)}
          />
          <div className="flex min-h-full items-center justify-center p-2 sm:p-4">
            {/* dvh, not vh: on a phone `90vh` is measured against a viewport
                that includes the area behind the URL bar, so the bottom tenth
                of the dialog — where the actions are — sat off-screen and
                could not be scrolled to. `p-8` on a 320px screen also left
                256px of content inside a 320px dialog. */}
            <div className="relative bg-white dark:bg-gray-900 rounded-xl shadow-xl max-w-4xl w-full max-h-viewport-90 mx-auto transform transition-all flex flex-col overflow-hidden">
              {/* Inner scroll container so the scrollbar respects the rounded corners */}
              <div className="overflow-y-auto overscroll-contain p-4 sm:p-8">
                <SettingsPage onClose={() => setShowSettings(false)} />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Customize Workspace Modal — opens the SetupWizard in
          'workspace_customization' framing. Reachable from the user
          menu so it's always discoverable, not just from the
          dashboard prompt card. */}
      {showCustomization && (
        <div className="fixed inset-0 z-[100] bg-black/60 flex items-center justify-center p-2 sm:p-4">
          {/* Same URL-bar problem as the settings dialog above: a hard 90vh
              wizard put its Next button below the visible viewport on a phone,
              which is a dead end in a flow that has no other way forward. */}
          <div className="w-full max-w-3xl h-viewport-90 overflow-hidden bg-white dark:bg-gray-800 rounded-2xl shadow-2xl">
            <SetupWizard
              mode="workspace_customization"
              onComplete={() => setShowCustomization(false)}
              onSkip={() => setShowCustomization(false)}
              isModal
            />
          </div>
        </div>
      )}

      {/* Org Setup Wizard — only manually triggered, never auto-opens */}
      {/* Org creation is disabled for normal users; provisioned by platform admin only */}
      <MobileSearchOverlay
        open={showMobileSearch}
        onClose={() => setShowMobileSearch(false)}
        onSelectResult={onSearchResult}
      />
    </header>
  )
}