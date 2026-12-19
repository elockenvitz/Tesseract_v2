/**
 * AssetTableView - Shared table view component for displaying assets
 *
 * Used by both AssetsListPage and ListTab to provide consistent UI.
 * Includes: toolbar, filters, table/kanban/tree views, selection, bulk actions.
 */

import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  TrendingUp, Search, Filter, Plus, Calendar, Target, FileText, ArrowUpDown,
  ChevronDown, ChevronUp, X, LayoutGrid, List, Table2, Bookmark, BookmarkCheck,
  SlidersHorizontal, CalendarRange, Trash2, Check, CheckSquare, Square,
  Download, Tag, ListPlus, AlertCircle, Loader2, MoreHorizontal, Clock,
  TrendingDown, Bell, RefreshCw, Activity, Settings2, GripVertical, Eye, EyeOff,
  ChevronRight, ChevronLeft, Pin, PinOff, Save, Columns3, GitBranch, FolderTree,
  Layers, GripHorizontal, FolderOpen, Folder, Maximize2, Minimize2, Users, FileEdit,
  Flag, Keyboard, HelpCircle, Sparkles, AlertTriangle, Zap, WrapText, FolderPlus,
  CircleDot
} from 'lucide-react'
import { PriorityBadge } from '../ui/PriorityBadge'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { useOrganization } from '../../contexts/OrganizationContext'
import { useOrgMembers } from '../../hooks/useOrgMembers'
import { Card } from '../ui/Card'
import { Button } from '../ui/Button'
import { Badge } from '../ui/Badge'
import { ListSkeleton } from '../common/LoadingSkeleton'
import { EmptyState } from '../common/EmptyState'
import { useMarketData, useMarketStatus } from '../../hooks/useMarketData'
import { sortCoverageDeterministically, resolveCoverageDefault, type CoverageRow } from '../../lib/coverage/resolveCoverage'
import { formatDistanceToNow, format } from 'date-fns'
import { clsx } from 'clsx'
import { CompanyMark } from '../common/CompanyMark'
// Aliased: this file has its own narrower local `DensityMode` that omits
// `micro`, while the context's (and `DENSITY_CONFIG`) include it. The override
// map below is keyed by the full set so a caller can size every density.
import { DENSITY_CONFIG, type DensityMode as FullDensityMode } from '../../contexts/TableContext'
import { mergeSavedColumns, serializeColumns } from './columnPersistence'
import { DensityToggle } from './DensityToggle'
import { useIsMobile } from '../../hooks/useMediaQuery'
import { useSpreadsheetNavigation } from '../../hooks/useSpreadsheetNavigation'
import { useAssetFlags, FLAG_COLORS, type FlagColor } from '../../hooks/useAssetFlags'
import { MetricPopover } from './MetricPopover'
import { FilterBar } from './FilterBar'
import { KeyboardHelpModal } from './KeyboardHelpModal'
import { formatPrice, formatPriceChange, getPriceChangeClass, formatRelativeTime, getTimestampFreshness, truncateText, getInitials } from './tableUtils'
import { AssetDetailCarousel } from './AssetDetailCarousel'
import { useColumnContentSource, type ContentSourceType } from '../../hooks/useColumnContentSource'
import { useAIColumns, useAIColumnCache, useAIColumnCacheBulk } from '../../hooks/useAIColumns'
import { useGenerateAIColumn } from '../../hooks/useGenerateAIColumn'
import { ContentSourceSelector } from './ContentSourceSelector'
import { AIColumnLibraryDropdown } from './AIColumnLibraryDropdown'
import { CreateAIColumnModal } from './CreateAIColumnModal'
import { QuickPromptInput } from './QuickPromptInput'
import { AIColumnCell } from './AIColumnCell'
import { useUserAssetPriorities, useFirmAssetPriorities, useSpecificUserPriorities, Priority } from '../../hooks/useUserAssetPriority'
import { MiniChart } from '../ideas/widgets/MiniChart'
import { PriceTargetsSummary } from '../outcomes/PriceTargetsSummary'
import './table-styles.css'

// ============================================================================
// Types & Constants
// ============================================================================

type ViewMode = 'table' | 'kanban'
type GroupByOption = 'none' | 'sector' | 'priority' | 'stage' | 'listGroup' | 'contributor' | 'status'
type DensityMode = 'comfortable' | 'compact' | 'ultra'
type KanbanOrganization = 'priority' | 'stage'

const GROUP_BY_OPTIONS: { value: GroupByOption; label: string; icon: any }[] = [
  { value: 'none', label: 'No Grouping', icon: List },
  { value: 'sector', label: 'By Sector', icon: Layers },
  { value: 'priority', label: 'By Priority', icon: AlertCircle },
  { value: 'stage', label: 'By Stage', icon: GitBranch }
]

const KANBAN_ORGANIZATION_OPTIONS: { value: KanbanOrganization; label: string; icon: any }[] = [
  { value: 'priority', label: 'Priority', icon: AlertCircle },
  { value: 'stage', label: 'Process Stage', icon: Target }
]

const PROCESS_STAGES: Record<string, { label: string; color: string }> = {
  outdated: { label: 'Outdated', color: 'bg-gray-100 text-gray-700 dark:text-gray-300 dark:bg-gray-800' },
  prioritized: { label: 'Prioritized', color: 'bg-purple-100 text-purple-700' },
  in_progress: { label: 'In Progress', color: 'bg-blue-100 text-blue-700' },
  recommend: { label: 'Recommend', color: 'bg-green-100 text-green-700' },
  review: { label: 'Review', color: 'bg-yellow-100 text-yellow-700' },
  action: { label: 'Action', color: 'bg-red-100 text-red-700' },
  monitor: { label: 'Monitor', color: 'bg-cyan-100 text-cyan-700' }
}

// Priority configuration matching the asset page's useUserAssetPriority system
const PRIORITY_CONFIG: Record<Priority, { label: string; bg: string; icon: any }> = {
  critical: { label: 'Critical', bg: 'bg-red-600', icon: AlertTriangle },
  high: { label: 'High', bg: 'bg-orange-500', icon: Zap },
  medium: { label: 'Medium', bg: 'bg-blue-500', icon: Target },
  low: { label: 'Low', bg: 'bg-green-500', icon: Clock },
  none: { label: 'None', bg: 'bg-gray-400', icon: Clock }
}

const PRIORITY_OPTIONS: Priority[] = ['critical', 'high', 'medium', 'low', 'none']

// Priority source types for user-specific priority columns
export type PrioritySourceType = 'my' | 'firm' | 'user'

export interface ColumnConfig {
  id: string
  label: string
  visible: boolean
  width: number
  minWidth: number
  sortable: boolean
  pinned: boolean
  canUnpin?: boolean // If false, column cannot be unpinned (default: true)
  category?: 'core' | 'price' | 'research' | 'workflow' | 'fundamentals' | 'ai'
  isCustomAI?: boolean
  aiColumnId?: string
  wrapText?: boolean // If true, text wraps instead of truncating
  // For priority columns - specify whose priority to show
  /**
   * Horizontal alignment of the cell and its header. Defaults to left.
   *
   * Opt-in per column so existing tables are unchanged. `right` is for columns
   * of figures: a watchlist where 5.14% and 12.3% do not line up on the decimal
   * cannot be read down, which is most of what distinguishes a finance table
   * from a CRUD grid.
   */
  align?: 'left' | 'right'
  /**
   * Share of the pane's leftover width this column takes. Default 0 — fixed.
   *
   * Opt-in per column, so a surface that wants its table to own the canvas can
   * say which columns deserve the room (an identity, a reason for attention)
   * and which should stay exactly as wide as the number they hold.
   */
  grow?: number
  prioritySource?: PrioritySourceType
  sourceUserId?: string // User ID when prioritySource is 'user'
  sourceUserName?: string // Display name when prioritySource is 'user'
}

/**
 * Exported so a surface's preset can be measured against the real widths.
 * A width budget asserted against a test fixture measures the fixture.
 */
export const DEFAULT_COLUMNS: ColumnConfig[] = [
  // Core columns
  { id: 'select', label: '', visible: true, width: 32, minWidth: 32, sortable: false, pinned: false, category: 'core' },
  { id: 'ticker', label: 'Ticker', visible: true, width: 100, minWidth: 80, sortable: true, pinned: true, canUnpin: false, category: 'core' },
  { id: 'companyName', label: 'Company', visible: true, width: 220, minWidth: 120, sortable: true, pinned: true, canUnpin: true, category: 'core' },
  { id: 'sector', label: 'Sector', visible: false, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'core' },
  { id: 'industry', label: 'Industry', visible: false, width: 120, minWidth: 80, sortable: true, pinned: false, category: 'core' },

  // Price & Market columns
  { id: 'price', label: 'Price', visible: true, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'price' },
  { id: 'change', label: 'Change %', visible: true, width: 90, minWidth: 70, sortable: true, pinned: false, category: 'price' },
  { id: 'volume', label: 'Volume', visible: false, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'price' },
  { id: 'market_cap', label: 'Market Cap', visible: false, width: 110, minWidth: 90, sortable: true, pinned: false, category: 'price' },
  { id: 'high_52w', label: '52W High', visible: false, width: 90, minWidth: 70, sortable: true, pinned: false, category: 'price' },
  { id: 'low_52w', label: '52W Low', visible: false, width: 90, minWidth: 70, sortable: true, pinned: false, category: 'price' },
  { id: 'avg_volume', label: 'Avg Volume', visible: false, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'price' },

  // Research columns
  { id: 'coverage', label: 'Covered By', visible: true, width: 140, minWidth: 100, sortable: true, pinned: false, category: 'research' },
  { id: 'priority', label: 'My Priority', visible: true, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'research', prioritySource: 'my' },
  { id: 'rating', label: 'Rating', visible: false, width: 80, minWidth: 60, sortable: true, pinned: false, category: 'research' },
  { id: 'price_target', label: 'Price Target', visible: false, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'research' },
  { id: 'upside', label: 'Upside %', visible: false, width: 90, minWidth: 70, sortable: true, pinned: false, category: 'research' },
  { id: 'thesis', label: 'Thesis', visible: false, width: 200, minWidth: 120, sortable: false, pinned: false, category: 'research' },
  { id: 'bull_case', label: 'Bull Case', visible: false, width: 200, minWidth: 120, sortable: false, pinned: false, category: 'research' },
  { id: 'bear_case', label: 'Bear Case', visible: false, width: 200, minWidth: 120, sortable: false, pinned: false, category: 'research' },
  { id: 'base_case', label: 'Base Case', visible: false, width: 200, minWidth: 120, sortable: false, pinned: false, category: 'research' },
  { id: 'where_different', label: 'Where Our Thesis Differs', visible: false, width: 200, minWidth: 120, sortable: false, pinned: false, category: 'research' },
  { id: 'risks_to_thesis', label: 'Risks to Thesis', visible: false, width: 200, minWidth: 120, sortable: false, pinned: false, category: 'research' },
  { id: 'notes', label: 'Notes', visible: false, width: 200, minWidth: 120, sortable: false, pinned: false, category: 'research' },
  { id: 'listNote', label: 'List Note', visible: false, width: 180, minWidth: 100, sortable: false, pinned: false, category: 'research' },

  // Workflow columns
  { id: 'workflows', label: 'Processes', visible: true, width: 120, minWidth: 80, sortable: true, pinned: false, category: 'workflow' },
  { id: 'stage', label: 'Stage', visible: false, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'workflow' },
  { id: 'updated', label: 'Last Updated', visible: true, width: 130, minWidth: 100, sortable: true, pinned: false, category: 'workflow' },
  { id: 'created', label: 'Created', visible: false, width: 130, minWidth: 100, sortable: true, pinned: false, category: 'workflow' },
  { id: 'last_note', label: 'Last Note', visible: false, width: 130, minWidth: 100, sortable: true, pinned: false, category: 'workflow' },

  // Fundamentals columns
  { id: 'pe_ratio', label: 'P/E', visible: false, width: 70, minWidth: 50, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'forward_pe', label: 'Fwd P/E', visible: false, width: 80, minWidth: 60, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'ev_ebitda', label: 'EV/EBITDA', visible: false, width: 90, minWidth: 70, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'pb_ratio', label: 'P/B', visible: false, width: 70, minWidth: 50, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'dividend_yield', label: 'Div Yield', visible: false, width: 90, minWidth: 70, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'eps', label: 'EPS', visible: false, width: 80, minWidth: 60, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'revenue', label: 'Revenue', visible: false, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'revenue_growth', label: 'Rev Growth', visible: false, width: 100, minWidth: 80, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'profit_margin', label: 'Margin', visible: false, width: 80, minWidth: 60, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'roe', label: 'ROE', visible: false, width: 70, minWidth: 50, sortable: true, pinned: false, category: 'fundamentals' },
  { id: 'debt_equity', label: 'D/E', visible: false, width: 70, minWidth: 50, sortable: true, pinned: false, category: 'fundamentals' },
]

const COLUMN_CATEGORIES = {
  core: { label: 'Core', icon: 'Layers' },
  price: { label: 'Price & Market', icon: 'TrendingUp' },
  research: { label: 'Research', icon: 'FileText' },
  workflow: { label: 'Process', icon: 'GitBranch' },
  fundamentals: { label: 'Fundamentals', icon: 'Activity' },
}

// Expanded row height scales with density
const expandedRowHeightS = {
  comfortable: 360,
  compact: 320,
  ultra: 260,
  micro: 220,
} as const

const RESEARCH_FIELDS = [
  { key: 'thesis', label: 'Thesis' },
  { key: 'bull_case', label: 'Bull Case' },
  { key: 'bear_case', label: 'Bear Case' },
  { key: 'base_case', label: 'Base Case' },
  { key: 'where_different', label: 'Where Our Thesis Differs' },
  { key: 'risks_to_thesis', label: 'Key Risks' },
] as const

function summarizeText(text: string | null | undefined, maxLength: number = 60): string {
  if (!text) return ''
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (cleaned.length <= maxLength) return cleaned
  const truncated = cleaned.substring(0, maxLength)
  const lastSpace = truncated.lastIndexOf(' ')
  return (lastSpace > maxLength * 0.7 ? truncated.substring(0, lastSpace) : truncated) + '...'
}

// ============================================================================
// Props Interface
// ============================================================================

interface AssetTableViewProps {
  assets: any[]
  isLoading?: boolean
  /**
   * How many rows survive the search and filters, for a caller that prints a
   * count above the table.
   *
   * The filtering lives in here, so a page header counting its own `assets`
   * prop reports the unfiltered universe and goes quietly wrong the moment
   * anyone types: "39 assets" over five rows. Reported rather than
   * recomputed outside, because a second implementation of the predicate is
   * a second thing to keep in step.
   */
  onVisibleCountChange?: (visible: number) => void
  /**
   * The ids currently surviving search, filters and the active tab.
   *
   * The count alone could say "5 of 39" but not WHICH five, so a caller could
   * report a screen and not act on it. This is what lets All Assets turn a
   * filtered view into a list without re-implementing the filter logic that
   * already lives in `filteredAssets`.
   */
  onVisibleAssetsChange?: (assetIds: string[]) => void
  /**
   * Columns the caller's preset refuses to show, so a stored layout cannot
   * resurrect one the product has removed. See `columnPersistence`.
   */
  columnForcedHidden?: ReadonlySet<string>
  /**
   * Show the toolbar's priority / sector / coverage filter.
   *
   * Off by default, and off on Lists deliberately: that surface has its own
   * Filter control for list attention state, and the two sat 200px apart in
   * the same toolbar both labelled "Filter", which is worse than the problem
   * this button was added to solve. All Assets has no other filter, which is
   * where it belongs.
   */
  showFilterControl?: boolean
  onAssetSelect?: (asset: any) => void
  hideViewModes?: boolean
  extraColumns?: ColumnConfig[]
  renderRowActions?: (asset: any) => React.ReactNode
  emptyState?: React.ReactNode
  storageKey?: string
  /** Bulk action callback - receives array of selected asset IDs */
  onBulkAction?: (assetIds: string[]) => void
  /** Label for bulk action button */
  bulkActionLabel?: string
  /**
   * Non-destructive bulk actions, beside the destructive one.
   *
   * The selection bar offered exactly one action -- "Remove from List" --
   * so the only thing a reader could do to five selected names was delete
   * them from the list. Copy and move had no control at all, on any surface,
   * though both are a plain insert on `asset_list_items`.
   *
   * A list rather than more one-off props, because the next surface wanting
   * a bulk verb should not need a fourth `bulkAction*` triple. Rendered
   * BEFORE the destructive action and in a neutral tone, so the dangerous
   * one is not the first or the most prominent thing in the bar.
   */
  extraBulkActions?: Array<{
    key: string
    label: string
    icon?: React.ReactNode
    /** Selected ASSET ids, matching `onBulkAction`. */
    onClick: (assetIds: string[]) => void
  }>
  /** Icon for bulk action button */
  bulkActionIcon?: React.ReactNode
  /** Hide the entire toolbar (search, filters, view toggles) - useful for embedded tables */
  hideToolbar?: boolean
  /** Fill available height - use flex layout to fill parent container */
  fillHeight?: boolean
  /** Callback to remove a row from list. Receives the row ID (_rowId), not asset ID.
   *  In list context, rowId is the asset_list_items.id for that specific row. */
  onRemoveFromList?: (rowId: string) => void
  /** Per-row removal permission check. Takes the row ID (_rowId || asset.id).
   *  In collaborative lists, the same asset may appear twice with different owners;
   *  this check is per-row so each instance can have different removability. */
  canRemoveRow?: (rowId: string) => boolean
  /** Callback to update the list-specific note for a row */
  onUpdateListNote?: (rowId: string, note: string) => void
  /** List ID for inline add functionality */
  listId?: string
  /** IDs of assets already in the list (to prevent duplicates) */
  existingAssetIds?: string[]
  /** List group data for 'listGroup' grouping mode */
  listGroupData?: { id: string; name: string; color: string | null; sort_order: number }[]
  /** List status taxonomy for 'status' grouping mode (list-scoped) */
  listStatusData?: { id: string; name: string; color: string; sort_order: number }[]
  /** Override the initial groupBy option (e.g., 'contributor' for collaborative lists) */
  initialGroupBy?: GroupByOption
  /** Callback for manual reorder drag within a list */
  onReorderItem?: (fromIndex: number, toIndex: number) => void
  /** Callback for moving an item to a different list group */
  onMoveItemToGroup?: (assetId: string, groupId: string | null) => void
  /** Callback to rename a list group */
  onRenameGroup?: (groupId: string, name: string) => void
  /** Callback to delete a list group */
  onDeleteGroup?: (groupId: string) => void
  /** Callback to create a new list group */
  onCreateGroup?: (params: { name: string; color: string }) => void
  /** Callback to open "Create Trade Idea" modal for a specific asset */
  onCreateTradeIdea?: (assetId: string) => void
  /** Custom kanban boards saved to this list */
  kanbanBoards?: { id: string; name: string }[]
  /** Currently active kanban board ID */
  activeKanbanBoardId?: string | null
  /** Callback when user selects a kanban board (null = back to preset) */
  onSelectKanbanBoard?: (boardId: string | null) => void
  /** Callback to create a new kanban board — returns the created board */
  onCreateKanbanBoard?: (name: string) => Promise<{ id: string }>
  /** Callback to delete a kanban board */
  onDeleteKanbanBoard?: (boardId: string) => void
  /** Callback to rename a kanban board */
  onRenameKanbanBoard?: (boardId: string, name: string) => void
  /** Lanes for the active kanban board */
  kanbanBoardLanes?: { id: string; name: string; color: string; sort_order: number }[]
  /** Lane-item assignments for the active kanban board */
  kanbanBoardLaneItems?: { lane_id: string; asset_list_item_id: string }[]
  /** Callback to create a lane on the active board */
  onCreateKanbanLane?: (name: string, color: string) => void
  /** Callback to delete a lane */
  onDeleteKanbanLane?: (laneId: string) => void
  /** Callback to rename a lane */
  onRenameKanbanLane?: (laneId: string, name: string) => void
  /** Callback to assign an asset to a lane (takes asset ID, parent maps to list item ID) */
  onAssignToKanbanLane?: (laneId: string, assetId: string) => void
  /** Callback to remove an asset from its lane (takes asset ID) */
  onRemoveFromKanbanLane?: (assetId: string) => void
  /** Cell renderer for `extraColumns` entries. Called for any column whose id
   *  isn't handled by the built-in column set. If this returns undefined/null
   *  the cell falls through to the default empty-cell rendering. */
  /**
   * Render a cell for a column the table does not own.
   *
   * `quote` is handed over because this component already resolves it: the row
   * computes `getQuote(asset.symbol)` for its own price cell, and a surface that
   * composes price into a conceptual column would otherwise fall back to
   * `asset.current_price` — the STORED price, which can be a long way from the
   * live one. A list showing a stale price beside a target computed from it
   * produced a visible "+1024% upside", so this is a correctness argument rather
   * than a tidiness one. Optional, so existing callers are unaffected.
   */
  renderExtraCell?: (
    columnId: string,
    asset: any,
    quote?: { price?: number | null; changePercent?: number | null } | null,
  ) => React.ReactNode
  /**
   * Reshape the default column set for this surface.
   *
   * Receives `[...DEFAULT_COLUMNS, ...extraColumns]` and returns the array to
   * use as the surface's baseline — reordered, re-widened, shown or hidden.
   * It is a *default*, not a lock: the user's saved column state still wins
   * once they touch the column settings, exactly as before.
   *
   * This exists so a surface can present a curated set without forking the
   * table. Must be referentially stable (define it at module scope), since the
   * baseline is memoised on it.
   */
  columnPreset?: (base: ColumnConfig[]) => ColumnConfig[]
  /**
   * Bump this whenever `columnPreset` changes what the default should be.
   *
   * Saved column state is layered over the preset, and `visible`/`width` come
   * from storage — so without a version a new preset can never reach anyone who
   * already has saved state, and the persist effect below writes on mount, so
   * that is everyone after one render. Bumping the `storageKey` instead "works"
   * once and discards every real customisation the user made.
   *
   * So the version travels INSIDE the blob: a mismatch discards the stored
   * layout for the new baseline exactly once, and anything the user changes
   * afterwards sticks.
   */
  columnPresetVersion?: string
  /**
   * The sort a surface opens on.
   *
   * Defaults to `updated_at` descending, which was the only option and is a
   * poor one for a reference list: every row in All Assets read "19h ago",
   * because the universe was bulk-loaded, so the most prominent ordering on
   * the surface conveyed nothing and the first screen was arbitrary.
   *
   * Accepts an id from `extraSortComparators` as well as a built-in field, so
   * a surface can open on a column the table knows nothing about -- which is
   * the point: "the positions first, largest first" is the useful default for
   * All Assets and the table cannot compute it.
   *
   * Initial state only. The reader's first click on a header takes over, and
   * this is deliberately NOT persisted: a sort is a question being asked right
   * now, not a layout preference, and a remembered sort is the thing that
   * makes a reader wonder why the list looks wrong on Monday.
   */
  initialSortBy?: string | null
  initialSortOrder?: 'asc' | 'desc'
  /** Replace the default expanded-row detail panel with custom content.
   *  When provided, takes over rendering inside the expanded row (the close
   *  button + outer container remain AssetTableView's). Gets the asset and
   *  the row ID (`_rowId` in list contexts, else asset.id). */
  /**
   * Custom content for an expanded row.
   *
   * `coverage` is handed over because this component already holds it: the
   * `asset-coverage-all` query above builds one map for the whole table, and
   * the slot's consumers would otherwise each issue their own per-asset read
   * to show the same thing. Optional third argument, so existing callers are
   * unaffected.
   */
  expandedRowSlot?: (
    asset: any,
    rowId: string,
    coverage?: Array<{ analyst: string; team: string; isLead: boolean }>,
    /**
     * The column the reader opened the row FROM, when they opened it from a
     * cell rather than the chevron. The field someone clicks states their
     * intent, so the slot can open on the matching content instead of a
     * generic summary. `undefined` means "no particular intent" — the chevron,
     * a double-click on the row body, or a keyboard expand.
     */
    entryColumnId?: string,
    /**
     * Restate the entry from inside the slot, so the row can be re-measured.
     *
     * A row's height comes from its ENTRY — the field that opened it — which
     * is right at the moment of the click and wrong forever after, because an
     * inspector with its own navigation changes what it is showing without
     * the table hearing about it. Opening Lists on a rating and switching to
     * the price chart left a chart-sized panel in a rating-sized row: the plot
     * came out at 13:1, which looked like a broken component rather than a
     * mis-sized one.
     *
     * Calling this with the entry token for whatever the slot now shows makes
     * the table recompute `expandedRowHeightFor` and resize. Idempotent by
     * construction: the token a slot reports maps back to the same view, so a
     * slot that echoes its own state cannot oscillate.
     */
    onEntryChange?: (entryColumnId: string) => void,
    /**
     * The same live quote the table's own price cell resolved for this row.
     *
     * Without it an expanded row has to re-derive a price from whatever it can
     * reach — the workspace cache, a stored `current_price` — and the two
     * disagree: a List row read 1169.60 while the inspector two pixels below it
     * read 1,149.85 for the same name, because one had the live quote and the
     * other had the last cached close. A panel that contradicts the row that
     * opened it is worse than one that admits it has no price.
     */
    quote?: { price?: number | null; changePercent?: number | null } | null,
  ) => React.ReactNode
  /**
   * Columns whose cells open the expanded row, keyed to the mode they mean.
   *
   * Opt-in per surface and deliberately narrow: a table where every click
   * expands a row cannot be navigated. Only pass ids whose cells are inert
   * text — a column with its own editor, popover or button keeps its own
   * behaviour, because the click never reaches the cell wrapper.
   */
  expansionEntryColumns?: ReadonlySet<string>
  /**
   * Open the table with one row already expanded.
   *
   * For a reader who arrived pointing at a security — from Lists home's
   * attention band, say — so they land on the work rather than on the list and
   * a search. `columnId` carries the same intent a click on that cell would,
   * so the inspector opens on the mode `MODE_FOR_COLUMN` names for it.
   *
   * Applied once per (assetId, columnId), not on every render: after it is
   * honoured the reader's own clicks own the expansion, and re-applying it
   * would make the row spring back open every time they closed it.
   */
  initialExpanded?: { assetId: string; columnId?: string }
  /**
   * Reports which row is open, and which field it was opened from.
   *
   * The counterpart to `initialExpanded`: that prop tells the table where to
   * open, this one tells the caller where the reader went afterwards. A
   * surface that wants to restore the row later needs both, and the table is
   * the only thing that knows -- `expandedRowId` is local state here and dies
   * with the component when a tab unmounts.
   *
   * Reporting, not control. The table still owns the state.
   */
  onExpansionChange?: (next: { assetId: string; columnId?: string } | null) => void
  /**
   * Per-density height for an expanded row, overriding the default.
   *
   * The virtualiser must know row sizes up front, so this cannot be measured
   * from the rendered content. A surface whose expansion is a working
   * inspector rather than a detail panel needs more room than the default.
   */
  expandedRowHeights?: Partial<Record<FullDensityMode, number>>
  /**
   * Height for an expanded row, by the entry it was opened from.
   *
   * The honest answer to "size the inspector to its content" given a
   * virtualiser that must know the height BEFORE the content renders: the
   * surface declares what each mode needs, and the entry point already names
   * the mode. A thesis strip and a one-figure recommendation are different
   * shapes, and giving both the tallest of them is what leaves the dead space.
   *
   * Takes precedence over `expandedRowHeights`; returning undefined falls back
   * to it, so a mode with no opinion keeps the density default.
   */
  expandedRowHeightFor?: (entry: string | undefined, density: FullDensityMode) => number | undefined
  /**
   * Let an expanded row be as tall as what it actually renders.
   *
   * Without this the expansion is a fixed budget: the row, the panel and the
   * virtualizer all use `expandedRowHeightFor`, and the panel clips at it.
   * Content that needs more is cut mid-element with no scrollbar and nothing
   * to say more exists; content that needs less leaves the difference as a
   * blank gap before the next security. Both were visible on screen -- the
   * research lens clipped, the position lens padded.
   *
   * With it, the fixed height becomes the ESTIMATE the virtualizer starts
   * from and a minimum for short panels, and the real measured height
   * replaces it once the panel has laid out. Opt-in, because every surface
   * sharing this table would otherwise change how its rows size at once.
   */
  measureExpandedRows?: boolean
  /**
   * Per-density COLLAPSED row height, overriding the density default.
   *
   * A surface whose identity cell carries two lines — a ticker with the company
   * under it — needs more than the shared default, which was sized for one line
   * of text. Like the expanded override, this is a constant per density because
   * the virtualiser must know row sizes up front.
   */
  rowHeights?: Partial<Record<FullDensityMode, number>>
  /**
   * Comparators for columns whose data the table does not hold.
   *
   * Keyed by column id. A surface computing its own columns — a research state,
   * a portfolio weight — can make them sortable without the table learning
   * anything about them. Ascending order; the table inverts for descending.
   * Must be referentially stable, since the filtered list memoises on it.
   */
  extraSortComparators?: Record<string, (a: any, b: any) => number>
  /** Optional slot rendered in the toolbar area, between active filters and
   *  selection actions. Use for list-scoped filter chips. */
  filterBarSlot?: React.ReactNode
  /** Optional per-row accent overrides (list-scoped). Returns a color for the
   *  left-border accent, and `dim: true` to mute rows in terminal states. */
  rowAccentFn?: (asset: any) => { color?: string | null; dim?: boolean } | null | undefined
}

// ============================================================================
// Main Component
// ============================================================================

export function AssetTableView({
  assets,
  isLoading = false,
  onVisibleCountChange,
  onVisibleAssetsChange,
  columnForcedHidden,
  showFilterControl = false,
  onAssetSelect,
  hideViewModes = false,
  extraColumns = [],
  renderRowActions,
  emptyState,
  storageKey = 'assetsTableColumns',
  onBulkAction,
  bulkActionLabel = 'Bulk Action',
  extraBulkActions,
  bulkActionIcon = <Trash2 className="h-4 w-4 mr-1" />,
  hideToolbar = false,
  fillHeight = false,
  onRemoveFromList,
  canRemoveRow,
  onUpdateListNote,
  listId,
  existingAssetIds = [],
  listGroupData,
  listStatusData,
  initialGroupBy,
  onReorderItem,
  onMoveItemToGroup,
  onRenameGroup,
  onDeleteGroup,
  onCreateGroup,
  onCreateTradeIdea,
  kanbanBoards,
  activeKanbanBoardId,
  onSelectKanbanBoard,
  onCreateKanbanBoard,
  onDeleteKanbanBoard,
  onRenameKanbanBoard,
  kanbanBoardLanes,
  kanbanBoardLaneItems,
  onCreateKanbanLane,
  onDeleteKanbanLane,
  onRenameKanbanLane,
  onAssignToKanbanLane,
  onRemoveFromKanbanLane,
  renderExtraCell,
  columnPreset,
  columnPresetVersion,
  initialSortBy,
  initialSortOrder,
  expansionEntryColumns,
  initialExpanded,
  onExpansionChange,
  expandedRowHeights,
  expandedRowHeightFor,
  measureExpandedRows = false,
  rowHeights,
  extraSortComparators,
  expandedRowSlot,
  filterBarSlot,
  rowAccentFn
}: AssetTableViewProps) {
  const { user } = useAuth()
  const { currentOrgId } = useOrganization()
  const queryClient = useQueryClient()

  // Get asset IDs for user priority lookup
  const assetIds = useMemo(() => assets.map(a => a.id), [assets])

  // User priorities hook - fetches current user's priorities for all assets
  const { getPriority: getUserPriority, isLoading: isLoadingPriorities } = useUserAssetPriorities(assetIds)

  // Firm priorities hook - fetches aggregated firm priority (average of covering analysts)
  const { getFirmPriority } = useFirmAssetPriorities(assetIds)

  // Mutation to set user priority with optimistic updates
  const setUserPriorityMutation = useMutation({
    mutationFn: async ({ assetId, priority }: { assetId: string; priority: Priority }) => {
      if (!user?.id) throw new Error('Not authenticated')
      if (!currentOrgId) throw new Error('No active organization')

      if (priority === 'none') {
        // Delete the priority record
        const { error } = await supabase
          .from('user_asset_priorities')
          .delete()
          .eq('organization_id', currentOrgId)
          .eq('asset_id', assetId)
          .eq('user_id', user.id)
        if (error) throw error
      } else {
        // Upsert the priority
        const { error } = await supabase
          .from('user_asset_priorities')
          .upsert({
            organization_id: currentOrgId,
            asset_id: assetId,
            user_id: user.id,
            priority,
            updated_at: new Date().toISOString()
            // The org-composite key, and the table's only unique key besides
            // the primary — the superseded UNIQUE (asset_id, user_id) has
            // been dropped. See useUserAssetPriority.ts for the live check.
          }, { onConflict: 'organization_id,asset_id,user_id' })
        if (error) throw error
      }
    },
    onMutate: async ({ assetId, priority }) => {
      // Cancel outgoing refetches
      await queryClient.cancelQueries({ queryKey: ['user-asset-priorities-batch'] })

      // Snapshot all matching queries
      const queryKey = ['user-asset-priorities-batch', assetIds.sort().join(','), user?.id]
      const previousData = queryClient.getQueryData<Array<{ asset_id: string; priority: string }>>(queryKey)

      // Optimistically update the cache
      queryClient.setQueryData<Array<{ asset_id: string; priority: string }>>(queryKey, (old = []) => {
        if (priority === 'none') {
          return old.filter(p => p.asset_id !== assetId)
        }
        const existing = old.find(p => p.asset_id === assetId)
        if (existing) {
          return old.map(p => p.asset_id === assetId ? { ...p, priority } : p)
        } else {
          return [...old, { asset_id: assetId, priority }]
        }
      })

      return { previousData, queryKey }
    },
    onError: (err, variables, context) => {
      // Rollback on error
      if (context?.previousData && context?.queryKey) {
        queryClient.setQueryData(context.queryKey, context.previousData)
      }
      console.error('Error setting priority:', err)
    },
    onSettled: () => {
      // Always refetch after error or success
      queryClient.invalidateQueries({ queryKey: ['user-asset-priorities-batch'] })
    }
  })

  // Density state
  const [density, setDensity] = useState<DensityMode>(() => {
    const saved = localStorage.getItem('table-density')
    return (saved as DensityMode) || 'comfortable'
  })

  // Row density is a desk affordance: it trades legibility for how many rows
  // fit, which is a choice worth having on a wide screen and not on a phone,
  // where the only sensible height is the one you can read and hit. Wherever
  // this grid still renders on a phone it uses one density and does not offer
  // the switch.
  const isMobileViewport = useIsMobile()
  const effectiveDensity: DensityMode = isMobileViewport ? 'comfortable' : density

  // Listen for density changes via custom event (dispatched by DensityToggle)
  useEffect(() => {
    const handleDensityChange = (e: CustomEvent<{ density: DensityMode }>) => {
      setDensity(e.detail.density)
    }
    window.addEventListener('density-change', handleDensityChange as EventListener)
    return () => window.removeEventListener('density-change', handleDensityChange as EventListener)
  }, [])

  const densityConfig = DENSITY_CONFIG[effectiveDensity]
  const densityRowHeight = rowHeights?.[effectiveDensity] ?? densityConfig.rowHeight
  /*
   * A surface may ask for a taller expansion than the default.
   *
   * The default suits a metric detail panel — one chart and a caption. A
   * two-column inspector needs more: at 320px the Lists workspace had roughly
   * 190px of rail after its header and footer, which clipped labels mid-word.
   * Opt-in, so no other table's rows change height.
   */
  const expandedRowHeight = expandedRowHeights?.[effectiveDensity]
    ?? expandedRowHeightS[effectiveDensity]


  // Filter state
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedPriorities, setSelectedPriorities] = useState<string[]>([])
  const [selectedSectors, setSelectedSectors] = useState<string[]>([])
  const [selectedStages, setSelectedStages] = useState<string[]>([])

  /* Sort state.
     `initialSortBy === undefined` keeps the historical default; an explicit
     `null` means "no sort", which is not the same thing and a surface may want
     it. So the check is for undefined, not for falsiness. */
  const [sortBy, setSortBy] = useState<string | null>(
    initialSortBy === undefined ? 'updated_at' : initialSortBy,
  )
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(initialSortOrder ?? 'desc')

  // UI state
  const [viewMode, setViewMode] = useState<ViewMode>('table')
  /*
   * ── Selection is always available ────────────────────────────────────
   *
   * The checkbox column used to be hidden behind a "Select" button: you
   * clicked Select, the column appeared, you picked rows, and Cancel took
   * the column away again. Two clicks and a mode change stood between an
   * investor and the thing they were trying to do, and the mode was
   * invisible until entered.
   *
   * The column is now permanent and narrow. `selectionMode` stays as a
   * constant rather than being deleted because it threads through roughly
   * a dozen column-layout and sticky-offset calculations further down;
   * removing it would be a wide edit to width arithmetic for no behavioural
   * gain. The bulk toolbar is still gated on a non-empty selection, so
   * nothing reserves vertical space while nothing is selected.
   */
  const selectionMode = true
  const [selectedAssetIds, setSelectedAssetIds] = useState<Set<string>>(new Set())
  const [showLivePrices, setShowLivePrices] = useState(true)

  // Column state
  //
  // `baseColumns` is this surface's baseline: the built-in set plus any
  // caller-provided columns, optionally reshaped by `columnPreset`. Everything
  // that previously read DEFAULT_COLUMNS directly reads this instead, so a
  // preset governs the initial state, the reset button and width-reset alike.
  const baseColumns = useMemo(() => {
    const all = [...DEFAULT_COLUMNS, ...extraColumns]
    return columnPreset ? columnPreset(all) : all
  }, [columnPreset, extraColumns])

  const [columns, setColumns] = useState<ColumnConfig[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      // `mergeSavedColumns` owns the rules — including when a new preset is
      // allowed to override a stored layout. See `columnPersistence`.
      if (saved) return mergeSavedColumns(baseColumns, JSON.parse(saved), columnPresetVersion, columnForcedHidden)
    } catch (e) { console.warn('Failed to load columns:', e) }
    return baseColumns
  })
  /*
   * Re-seed when the surface swaps its preset.
   *
   * `columns` is initialised once, which is right for a surface with a fixed
   * layout and wrong for one with presets: Lists' Monitor / Research / Decide
   * switch changes `columnPreset` AND `storageKey` together, and without this
   * the table kept the first preset's columns forever — the control moved,
   * the headings did not.
   *
   * Keyed on `storageKey` rather than on `columnPreset`'s identity, because a
   * preset built inline would be a new function every render and this would
   * then discard the reader's layout on every keystroke. One key per preset is
   * already the contract (see `storageKeyFor`), so a changed key is exactly
   * "a different saved layout applies now" — and the merge below is the same
   * one the initialiser runs, so a reader's widths come back with it.
   */
  const seededKey = useRef(storageKey)
  useEffect(() => {
    if (seededKey.current === storageKey) return
    seededKey.current = storageKey
    try {
      const saved = localStorage.getItem(storageKey)
      setColumns(saved
        ? mergeSavedColumns(baseColumns, JSON.parse(saved), columnPresetVersion, columnForcedHidden)
        : baseColumns)
    } catch {
      setColumns(baseColumns)
    }
  }, [storageKey, baseColumns, columnPresetVersion, columnForcedHidden])

  const [showColumnSettings, setShowColumnSettings] = useState(false)
  const [draftColumns, setDraftColumns] = useState<ColumnConfig[]>([])
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null)
  const [editingCell, setEditingCell] = useState<{ assetId: string; field: 'priority' | 'stage'; x: number; y: number } | null>(null)
  const [draggedColumn, setDraggedColumn] = useState<string | null>(null)
  const [dragOverColumn, setDragOverColumn] = useState<string | null>(null)
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [editingNoteValue, setEditingNoteValue] = useState('')
  // List note inline editor state (keyed by _rowId, separate from asset notes)
  const [editingListNoteRowId, setEditingListNoteRowId] = useState<string | null>(null)
  const [editingListNoteValue, setEditingListNoteValue] = useState('')
  const [workflowPopover, setWorkflowPopover] = useState<{ assetId: string; x: number; y: number } | null>(null)
  const [columnContextMenu, setColumnContextMenu] = useState<{ columnId: string; x: number; y: number } | null>(null)
  const [addColumnDropdown, setAddColumnDropdown] = useState<{ x: number; y: number } | null>(null)
  const [addColumnSearch, setAddColumnSearch] = useState('')
  const addColumnRef = useRef<HTMLButtonElement>(null)
  const [resizingColumn, setResizingColumn] = useState<string | null>(null)
  const [resizeStartX, setResizeStartX] = useState(0)
  const [resizeStartWidth, setResizeStartWidth] = useState(0)
  const [activeTableFilter, setActiveTableFilter] = useState<string | null>(null)

  // Row context menu state
  const [rowContextMenu, setRowContextMenu] = useState<{ assetId: string; rowId: string; x: number; y: number } | null>(null)

  // Grouping state
  const [groupBy, setGroupBy] = useState<GroupByOption>(initialGroupBy || 'none')
  const [showGroupByMenu, setShowGroupByMenu] = useState(false)
  /*
   * The toolbar's own way into filtering.
   *
   * Priority, sector and coverage filters have existed here all along, but
   * the ONLY way to reach them was to open a column header's context menu on
   * one of those three columns. Nothing on the toolbar said filtering was
   * possible, so on All Assets the screening simply read as missing. This is
   * a second door onto the same state -- `selectedPriorities`,
   * `selectedSectors`, `selectedStages` and `clearAllFilters` are untouched,
   * so the column menu, the active-filter chips and Clear all keep working
   * exactly as before.
   */
  const [showFilterMenu, setShowFilterMenu] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())

  // Group editing state (for listGroup inline rename and kebab menu)
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null)
  const [editingGroupName, setEditingGroupName] = useState('')
  const [groupKebabMenu, setGroupKebabMenu] = useState<{ groupId: string; x: number; y: number } | null>(null)

  // Inline new group creation state
  const [showInlineNewGroup, setShowInlineNewGroup] = useState(false)
  const [inlineNewGroupName, setInlineNewGroupName] = useState('')
  const [inlineNewGroupColor, setInlineNewGroupColor] = useState('#6366f1')
  const [showInlineColorPicker, setShowInlineColorPicker] = useState(false)
  const inlineNewGroupInputRef = useRef<HTMLInputElement>(null)

  // Group drag-and-drop state (for moving assets between custom groups)
  const [dragGroupAssetId, setDragGroupAssetId] = useState<string | null>(null)
  const [dragGroupSourceKey, setDragGroupSourceKey] = useState<string | null>(null)
  const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null)
  const dragExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Kanban state
  const [kanbanOrganization, setKanbanOrganization] = useState<KanbanOrganization>('priority')
  const [kanbanColumnSearch, setKanbanColumnSearch] = useState<Record<string, string>>({})
  const [hiddenKanbanColumns, setHiddenKanbanColumns] = useState<Set<string>>(new Set())
  const [fullscreenKanbanColumn, setFullscreenKanbanColumn] = useState<string | null>(null)
  const [draggedAsset, setDraggedAsset] = useState<string | null>(null)

  // Custom kanban lane management state
  const [showNewLaneInput, setShowNewLaneInput] = useState(false)
  const [newLaneName, setNewLaneName] = useState('')
  const [newLaneColor, setNewLaneColor] = useState('#6366f1')
  const [editingLaneId, setEditingLaneId] = useState<string | null>(null)
  const [editingLaneName, setEditingLaneName] = useState('')
  const [laneKebabMenu, setLaneKebabMenu] = useState<string | null>(null)
  const newLaneInputRef = useRef<HTMLInputElement>(null)

  // Custom kanban board creation state
  const [showNewBoardInput, setShowNewBoardInput] = useState(false)
  const [newBoardName, setNewBoardName] = useState('')
  const newBoardInputRef = useRef<HTMLInputElement>(null)
  const [editingBoardId, setEditingBoardId] = useState<string | null>(null)
  const [editingBoardName, setEditingBoardName] = useState('')
  const [boardKebabMenu, setBoardKebabMenu] = useState<string | null>(null)

  // Row drag-reorder state
  const [dragRowIndex, setDragRowIndex] = useState<number | null>(null)
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null)

  // Refs
  // `| null` in the type parameter, so this is a MutableRefObject: the callback
  // ref below assigns `.current`, which a plain `useRef<T>(null)` forbids.
  const tableContainerRef = useRef<HTMLDivElement | null>(null)
  const columnSettingsRef = useRef<HTMLDivElement>(null)
  const groupByMenuRef = useRef<HTMLDivElement>(null)
  const filterMenuRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Visible width of the horizontally-scrollable table container — used to
  // size the expanded-row content so it stays pinned to the left edge of
  // the viewport regardless of horizontal scroll position (sticky + width).
  const [tableVisibleWidth, setTableVisibleWidth] = useState(0)
  /*
   * Observed through a CALLBACK ref, not through `tableContainerRef.current`.
   *
   * The scroll container is rendered only once there are rows — it sits inside
   * the `filteredAssets.length > 0` branch — so on first paint the effect ran
   * with a null ref, returned early, and never re-ran: its dependencies
   * (`viewMode`, `fillHeight`) do not change when the data lands. The width
   * therefore stayed 0 for the life of the surface.
   *
   * Nothing LOOKED broken, which is why it survived: a zero width only disables
   * the slack distribution below, so every column sat at its floor and the table
   * trailed off into several hundred pixels of white on a wide screen. That read
   * as a sparse spreadsheet and was mistaken for a styling problem.
   *
   * A callback ref fires on attach and detach, so the observer is wired exactly
   * when the element exists. The ref object is kept in sync for the virtualiser
   * and the keyboard-navigation hook, which both want `.current`.
   */
  const [tableEl, setTableEl] = useState<HTMLDivElement | null>(null)
  const attachTableContainer = useCallback((el: HTMLDivElement | null) => {
    tableContainerRef.current = el
    setTableEl(el)
  }, [])
  useEffect(() => {
    if (!tableEl) { setTableVisibleWidth(0); return }

    /*
     * The visible width is the SCROLLPORT's, which is not always this element.
     *
     * `clientWidth` is the visible width only when the element is the thing
     * that scrolls. On Lists it is not: `fillHeight` is never passed, so
     * `.pro-table-container` grows to its content in both axes and a page
     * ancestor does the scrolling. `clientWidth` there is the table's full
     * content width — 1,791px on a 1,568px window — and the expanded row,
     * which is sized from this, rendered 223px wider than the screen. The
     * inspector's rail hung off the right edge where it could only be reached
     * by scrolling the table sideways, and the chart beside it stretched to
     * fill a width nobody could see.
     *
     * So walk up to whatever actually clips horizontally and measure that.
     * When this element IS the scrollport the walk stops immediately and the
     * behaviour is unchanged, which is every other surface using this table.
     */
    const portOf = (el: HTMLElement): HTMLElement => {
      for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
        const ox = getComputedStyle(n).overflowX
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return n
      }
      return document.documentElement
    }
    const update = () => {
      const port = portOf(tableEl)
      // Never wider than the element itself: a narrow table inside a wide
      // page should not have its expansion stretched out to the page.
      setTableVisibleWidth(Math.min(tableEl.clientWidth, port.clientWidth))
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(tableEl)
    const port = portOf(tableEl)
    if (port !== tableEl && port instanceof HTMLElement) ro.observe(port)
    return () => ro.disconnect()
  }, [tableEl])

  // Keyboard help modal state
  const [showKeyboardHelp, setShowKeyboardHelp] = useState(false)

  // Track which column triggered row expansion (for showing metric-specific details)
  const [expandedMetricColumn, setExpandedMetricColumn] = useState<{ assetId: string; columnId: string } | null>(null)

  /**
   * The height THIS expansion needs, given what opened it.
   *
   * Declared per mode by the surface rather than measured, because the
   * virtualiser asks for a row's height before the inspector inside it
   * exists. Recomputed when the reader switches entry, so moving from a
   * one-figure Work panel to the Case strip resizes the row instead of
   * padding the short one out to the tallest mode's budget.
   *
   * Declared HERE, after `expandedMetricColumn` — reading that state above its
   * own declaration is a temporal dead zone, which is a documented recurring
   * defect in this codebase and broke the feed once already.
   */
  const activeExpandedHeight = useMemo(() => {
    if (!expandedRowHeightFor) return expandedRowHeight
    return expandedRowHeightFor(expandedMetricColumn?.columnId, effectiveDensity)
      ?? expandedRowHeight
  }, [expandedRowHeightFor, expandedMetricColumn?.columnId, effectiveDensity, expandedRowHeight])

  // Asset flags for row highlighting
  const { getFlagColor, getFlagStyles, cycleFlag } = useAssetFlags()

  // AI Columns state (optional feature - wrapped in try/catch for safety)
  const aiColumnsHook = useAIColumns()
  const aiActiveColumns = aiColumnsHook?.activeColumns ?? []
  const addColumnToView = aiColumnsHook?.addColumnToView
  const isColumnInView = aiColumnsHook?.isColumnInView
  const [showAIColumnLibrary, setShowAIColumnLibrary] = useState<{ x: number; y: number } | null>(null)
  const [showCreateAIColumnModal, setShowCreateAIColumnModal] = useState(false)
  const [showQuickPrompt, setShowQuickPrompt] = useState<{ x: number; y: number } | null>(null)
  const [quickPromptColumn, setQuickPromptColumn] = useState<{ id: string; name: string; prompt: string } | null>(null)

  // ── AI column generation wiring ────────────────────────────────────
  // Bulk-fetch cache for every (column, asset) pair currently visible so
  // each cell reads from a single shared query rather than fanning out.
  const aiColumnIds = useMemo(() => aiActiveColumns.map(c => c.id), [aiActiveColumns])
  const allAssetIds = useMemo(() => assets.map(a => a.id), [assets])
  const aiCache = useAIColumnCacheBulk(aiColumnIds, allAssetIds)
  const generateAIColumn = useGenerateAIColumn()

  // Per-cell loading state: "columnId:assetId" → true while generating.
  const [aiLoadingKeys, setAiLoadingKeys] = useState<Set<string>>(new Set())
  const [aiErrorKeys, setAiErrorKeys] = useState<Map<string, string>>(new Map())

  const handleGenerateAIColumn = useCallback(async (columnId: string, assetId: string) => {
    const column = aiActiveColumns.find(c => c.id === columnId)
    if (!column) return
    const key = `${columnId}:${assetId}`

    setAiLoadingKeys(prev => { const next = new Set(prev); next.add(key); return next })
    setAiErrorKeys(prev => { const next = new Map(prev); next.delete(key); return next })

    try {
      const response = await generateAIColumn.mutateAsync({
        columnId,
        assetId,
        prompt: column.prompt,
        contextConfig: column.context_config
      })
      aiCache.saveCache(columnId, assetId, response)
    } catch (err: any) {
      setAiErrorKeys(prev => {
        const next = new Map(prev)
        next.set(key, err?.message || 'Generation failed')
        return next
      })
    } finally {
      setAiLoadingKeys(prev => { const next = new Set(prev); next.delete(key); return next })
    }
  }, [aiActiveColumns, generateAIColumn, aiCache])

  const handleRefreshAIColumn = useCallback((columnId: string, assetId: string) => {
    // Refresh = regenerate; saveCache upserts so no need to clear first.
    handleGenerateAIColumn(columnId, assetId)
  }, [handleGenerateAIColumn])

  // Content source state (optional feature)
  const contentSourceHook = useColumnContentSource()
  const getSourceType = contentSourceHook?.getSourceType
  const hasCustomSource = contentSourceHook?.hasCustomSource ?? (() => false)
  const [contentSourceSelector, setContentSourceSelector] = useState<{
    columnId: string
    columnLabel: string
    position: { x: number; y: number }
    assetId?: string
  } | null>(null)

  // Priority column picker state (for adding priority columns from different users)
  const [priorityColumnPicker, setPriorityColumnPicker] = useState<{ x: number; y: number } | null>(null)
  const [priorityColumnPickerSearch, setPriorityColumnPickerSearch] = useState('')

  // Priority source selector state (for changing existing column's priority source)
  const [prioritySourceSelector, setPrioritySourceSelector] = useState<{
    columnId: string
    columnLabel: string
    position: { x: number; y: number }
    currentSource: PrioritySourceType
    currentUserId?: string
    currentUserName?: string
  } | null>(null)
  const [prioritySourceSearch, setPrioritySourceSearch] = useState('')

  // Fetch team members for priority column picker (org-scoped)
  const { data: teamMembers = [] } = useOrgMembers()

  // Get unique user IDs from columns that have priority source set to 'user'
  const specificPriorityUserIds = useMemo(() => {
    return [...new Set(columns.filter(c => c.prioritySource === 'user' && c.sourceUserId).map(c => c.sourceUserId!))]
  }, [columns])

  // Hooks to get specific users' priorities (for columns showing another user's priority)
  // We fetch up to 3 different users' priorities at once
  const specificUserPriority1 = useSpecificUserPriorities(assetIds, specificPriorityUserIds[0])
  const specificUserPriority2 = useSpecificUserPriorities(assetIds, specificPriorityUserIds[1])
  const specificUserPriority3 = useSpecificUserPriorities(assetIds, specificPriorityUserIds[2])

  // Create a map of userId -> getPriority function
  const specificUserPriorityMap = useMemo(() => {
    const map = new Map<string, (assetId: string) => Priority | null>()
    if (specificPriorityUserIds[0]) map.set(specificPriorityUserIds[0], specificUserPriority1.getPriority)
    if (specificPriorityUserIds[1]) map.set(specificPriorityUserIds[1], specificUserPriority2.getPriority)
    if (specificPriorityUserIds[2]) map.set(specificPriorityUserIds[2], specificUserPriority3.getPriority)
    return map
  }, [specificPriorityUserIds, specificUserPriority1.getPriority, specificUserPriority2.getPriority, specificUserPriority3.getPriority])

  // Helper function to get priority based on column configuration
  const getPriorityForColumn = useCallback((col: ColumnConfig, assetId: string): Priority | null => {
    if (col.prioritySource === 'firm') {
      return getFirmPriority(assetId)
    }
    if (col.prioritySource === 'user' && col.sourceUserId) {
      const getUserPriorityFn = specificUserPriorityMap.get(col.sourceUserId)
      return getUserPriorityFn ? getUserPriorityFn(assetId) : null
    }
    // Default to 'my' priority
    return getUserPriority(assetId)
  }, [getUserPriority, getFirmPriority, specificUserPriorityMap])

  // Merge AI columns with regular columns (only if AI columns exist)
  const allColumns = useMemo(() => {
    // Start with base columns
    if (!aiActiveColumns || aiActiveColumns.length === 0) {
      return columns
    }

    const aiCols: ColumnConfig[] = aiActiveColumns.map(c => ({
      id: `ai_${c.id}`,
      label: c.name,
      visible: c.isVisible,
      width: c.width,
      minWidth: 120,
      sortable: false,
      pinned: false,
      category: 'ai' as const,
      isCustomAI: true,
      aiColumnId: c.id,
    }))

    // Add quick prompt column if active
    if (quickPromptColumn) {
      aiCols.push({
        id: `quick_${quickPromptColumn.id}`,
        label: quickPromptColumn.name,
        visible: true,
        width: 200,
        minWidth: 120,
        sortable: false,
        pinned: false,
        category: 'ai' as const,
        isCustomAI: true,
        aiColumnId: quickPromptColumn.id,
      })
    }

    return [...columns, ...aiCols]
  }, [columns, aiActiveColumns, quickPromptColumn])

  // Market data
  const assetSymbols = useMemo(() => assets.map(a => a.symbol).filter(Boolean), [assets])
  const marketStatus = useMarketStatus()
  const { quotes, getQuote, refreshAll, isLoading: marketDataLoading } = useMarketData(
    assetSymbols,
    { refreshInterval: marketStatus.isOpen ? 30000 : 120000, enabled: showLivePrices && assetSymbols.length > 0 }
  )

  // Fetch coverage data
  const { data: coverageData } = useQuery({
    queryKey: ['asset-coverage-all'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('coverage')
        .select(`asset_id, user_id, analyst_name, role, is_lead, is_active, team_id, visibility, updated_at, org_chart_nodes:team_id (id, name)`)
        .eq('is_active', true)
      if (error) throw error
      return data || []
    },
    staleTime: 5 * 60 * 1000,
  })

  const { data: usersData } = useQuery({
    queryKey: ['users-for-coverage'],
    queryFn: async () => {
      const { data, error } = await supabase.from('users').select('id, first_name, last_name')
      if (error) throw error
      return data || []
    },
    staleTime: 10 * 60 * 1000,
  })

  const usersMap = useMemo(() => {
    if (!usersData) return new Map<string, string>()
    const map = new Map<string, string>()
    usersData.forEach(u => {
      const name = `${u.first_name || ''} ${u.last_name || ''}`.trim()
      if (name) map.set(u.id, name)
    })
    return map
  }, [usersData])

  const assetCoverageMap = useMemo(() => {
    if (!coverageData) return new Map<string, Array<{ analyst: string; team: string; isLead: boolean }>>()
    // Group by asset_id, then sort deterministically within each group
    const grouped = new Map<string, CoverageRow[]>()
    coverageData.forEach(cov => {
      const rows = grouped.get(cov.asset_id) || []
      rows.push({
        asset_id: cov.asset_id,
        user_id: cov.user_id,
        analyst_name: cov.analyst_name,
        role: cov.role,
        is_lead: cov.is_lead,
        team_id: cov.team_id,
        visibility: (cov as any).visibility ?? null,
        updated_at: (cov as any).updated_at ?? null,
      })
      grouped.set(cov.asset_id, rows)
    })
    const map = new Map<string, Array<{ analyst: string; team: string; isLead: boolean }>>()
    for (const [assetId, rows] of grouped) {
      const sorted = sortCoverageDeterministically(rows)
      map.set(assetId, sorted.map(r => {
        const orgNode = coverageData.find(c => c.asset_id === assetId && c.user_id === r.user_id)?.org_chart_nodes as any
        const analystName = (r.user_id && usersMap.get(r.user_id)) || r.analyst_name || 'Unknown'
        return { analyst: analystName, team: orgNode?.name || '', isLead: r.is_lead || false }
      }))
    }
    return map
  }, [coverageData, usersMap])

  // Fetch workflow progress (only active, non-deleted workflows)
  const { data: assetWorkflowProgress } = useQuery({
    queryKey: ['asset-workflow-progress-all'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('asset_workflow_progress')
        .select(`asset_id, workflow_id, is_started, is_completed, workflows:workflow_id (id, name, color, status, archived, deleted, parent_workflow_id)`)
        .eq('is_started', true)
        .eq('is_completed', false)
      if (error) throw error
      // Filter to only active, non-archived/deleted workflow branches
      return (data || []).filter(d => {
        const wf = d.workflows as any
        return wf && !wf.archived && !wf.deleted && wf.status === 'active' && wf.parent_workflow_id !== null
      })
    },
    staleTime: 2 * 60 * 1000,
  })

  const assetWorkflowMap = useMemo(() => {
    if (!assetWorkflowProgress) return new Map<string, Array<{ id: string; name: string; color: string }>>()
    const map = new Map<string, Array<{ id: string; name: string; color: string }>>()
    assetWorkflowProgress.forEach(progress => {
      const workflow = progress.workflows as any
      if (!workflow) return
      const existing = map.get(progress.asset_id) || []
      existing.push({ id: workflow.id, name: workflow.name, color: workflow.color || '#6366f1' })
      map.set(progress.asset_id, existing)
    })
    return map
  }, [assetWorkflowProgress])

  // Fetch available workflows that user can add assets to
  const { data: availableWorkflows = [] } = useQuery({
    queryKey: ['available-workflows-for-list', user?.id],
    queryFn: async () => {
      if (!user?.id) return []

      // Get workflow IDs where user is admin (creator) or stakeholder
      const { data: stakeholderWorkflows } = await supabase
        .from('workflow_stakeholders')
        .select('workflow_id')
        .eq('user_id', user.id)

      const stakeholderWorkflowIds = new Set(stakeholderWorkflows?.map(sw => sw.workflow_id) || [])

      // Fetch active asset-scoped workflow branches (not templates) — org-scoped view
      const { data: allBranches, error } = await supabase
        .from('org_workflows_v')
        .select(`
          id,
          name,
          branch_suffix,
          description,
          color,
          status,
          created_by,
          parent_workflow_id,
          scope_type
        `)
        .eq('status', 'active')
        .eq('archived', false)
        .eq('deleted', false)
        .not('parent_workflow_id', 'is', null) // Only branches, not templates
        .or('scope_type.eq.asset,scope_type.is.null') // Only asset-scoped processes
        .order('name', { ascending: true })

      if (error) {
        console.error('Error fetching available workflows:', error)
        return []
      }

      // Also fetch parent workflows to check if they're archived.
      //
      // Skipped entirely when there is no parent to look up. The previous
      // `.in('id', ['none'])` sent the literal string "none" where the column
      // expects a uuid, so PostgREST answered 400 and `parentWorkflows` came
      // back undefined. The outcome happened to be the same -- an empty
      // archived set -- which is exactly why it went unnoticed: a failed
      // request on every render of this view, feeding a filter that silently
      // did nothing.
      const parentIds = [...new Set(allBranches?.map(b => b.parent_workflow_id).filter(Boolean) || [])]
      const { data: parentWorkflows } = parentIds.length > 0
        ? await supabase
            .from('org_workflows_v')
            .select('id, archived')
            .in('id', parentIds)
        : { data: [] }

      const archivedParentIds = new Set(
        parentWorkflows?.filter(p => p.archived).map(p => p.id) || []
      )

      // Filter to only workflows where:
      // 1. User has access (creator or stakeholder)
      // 2. Parent workflow is not archived
      const accessibleWorkflows = allBranches?.filter(w => {
        // Skip if parent is archived
        if (w.parent_workflow_id && archivedParentIds.has(w.parent_workflow_id)) return false

        if (w.created_by === user.id) return true
        if (stakeholderWorkflowIds.has(w.id)) return true
        if (w.parent_workflow_id && stakeholderWorkflowIds.has(w.parent_workflow_id)) return true
        return false
      }) || []

      return accessibleWorkflows
    },
    enabled: !!user?.id,
    staleTime: 2 * 60 * 1000
  })

  // Get unique sectors
  const sectors = useMemo(() => [...new Set(assets.map(a => a.sector).filter(Boolean))].sort(), [assets])
  /* How many filters are on, for the toolbar badge. Search is deliberately
     excluded: it has its own visible chip above the table, and counting it
     here would say "1 filter" over a control whose menu shows none set. */
  const activeFilterCount =
    selectedPriorities.length + selectedSectors.length + selectedStages.length

  // Filter and sort
  const filteredAssets = useMemo(() => {
    let filtered = assets

    if (searchQuery) {
      const query = searchQuery.toLowerCase()
      filtered = filtered.filter(asset =>
        asset.symbol?.toLowerCase().includes(query) ||
        asset.company_name?.toLowerCase().includes(query) ||
        asset.sector?.toLowerCase().includes(query)
      )
    }

    if (selectedPriorities.length > 0) {
      filtered = filtered.filter(a => selectedPriorities.includes(getUserPriority(a.id) || 'none'))
    }

    if (selectedSectors.length > 0) {
      filtered = filtered.filter(a => selectedSectors.includes(a.sector))
    }

    if (selectedStages.length > 0) {
      filtered = filtered.filter(a => selectedStages.includes(a.process_stage))
    }

    // When sortBy is null (manual mode), sort by _sortOrder (persisted drag order)
    if (sortBy === null) {
      filtered = [...filtered].sort((a, b) => (a._sortOrder ?? 999999) - (b._sortOrder ?? 999999))
    } else if (extraSortComparators?.[sortBy]) {
      /*
       * A caller-owned comparator for a caller-owned column.
       *
       * The switch below can only reach fields that live on the asset, and a
       * surface's own columns are computed from data the table has never seen —
       * a research state, a portfolio weight. Without this they could only be
       * rendered, never sorted, which on a fifty-name list means the reader can
       * see which securities need attention but cannot bring them together.
       */
      const cmp = extraSortComparators[sortBy]
      filtered = [...filtered].sort((a, b) => sortOrder === 'asc' ? cmp(a, b) : cmp(b, a))
    } else {
      filtered = [...filtered].sort((a, b) => {
        let aValue: any, bValue: any
        switch (sortBy) {
          case 'symbol': aValue = a.symbol || ''; bValue = b.symbol || ''; break
          case 'current_price': aValue = Number(a.current_price) || 0; bValue = Number(b.current_price) || 0; break
          case 'priority':
            const priorityOrder = { critical: 5, high: 4, medium: 3, low: 2, none: 1 }
            const aPriority = getUserPriority(a.id) || 'none'
            const bPriority = getUserPriority(b.id) || 'none'
            aValue = priorityOrder[aPriority as keyof typeof priorityOrder] || 0
            bValue = priorityOrder[bPriority as keyof typeof priorityOrder] || 0
            break
          case 'manual':
            aValue = a._sortOrder ?? 999999
            bValue = b._sortOrder ?? 999999
            break
          case 'updated_at':
          default:
            aValue = new Date(a.updated_at || 0).getTime()
            bValue = new Date(b.updated_at || 0).getTime()
            break
        }
        if (typeof aValue === 'string') return sortOrder === 'asc' ? aValue.localeCompare(bValue) : bValue.localeCompare(aValue)
        return sortOrder === 'asc' ? aValue - bValue : bValue - aValue
      })
    }

    return filtered
  }, [assets, searchQuery, selectedPriorities, selectedSectors, selectedStages, sortBy, sortOrder, extraSortComparators])

  /* Tell a caller that prints a count how many rows actually survived, so its
     header cannot say "39 assets" over five. */
  useEffect(() => {
    onVisibleCountChange?.(filteredAssets.length)
  }, [filteredAssets.length, onVisibleCountChange])

  /*
   * Keyed on the ids themselves, not the array identity.
   *
   * `filteredAssets` is a new array on every render that touches its inputs,
   * so depending on it directly would fire this on renders where the SET had
   * not changed -- and the caller stores it in state, which would then loop.
   */
  const visibleIdsKey = filteredAssets.map(a => a.id).join(',')
  useEffect(() => {
    onVisibleAssetsChange?.(visibleIdsKey ? visibleIdsKey.split(',') : [])
  }, [visibleIdsKey, onVisibleAssetsChange])

  // Grouped assets for table view
  const groupedAssets = useMemo(() => {
    if (groupBy === 'none') return null

    const groups: { key: string; label: string; color?: string; assets: any[] }[] = []
    const groupMap = new Map<string, any[]>()

    filteredAssets.forEach(asset => {
      let key: string
      switch (groupBy) {
        case 'sector': key = asset.sector || 'Uncategorized'; break
        case 'priority': key = getUserPriority(asset.id) || 'none'; break
        case 'stage': key = asset.process_stage || 'unassigned'; break
        case 'listGroup': key = asset._listGroupId || '__ungrouped__'; break
        case 'contributor': key = asset._addedBy || '__unknown__'; break
        case 'status': key = asset._statusId || '__no_status__'; break
        default: key = 'Other'
      }
      if (!groupMap.has(key)) groupMap.set(key, [])
      groupMap.get(key)!.push(asset)
    })

    // Convert to array with labels and colors
    groupMap.forEach((groupAssets, key) => {
      let label = key
      let color: string | undefined

      if (groupBy === 'priority') {
        const config = PRIORITY_CONFIG[key as Priority]
        label = config?.label || key
        color = config?.bg
      } else if (groupBy === 'stage') {
        const stage = PROCESS_STAGES[key]
        label = stage?.label || (key === 'unassigned' ? 'No Stage' : key)
        color = stage?.color
      } else if (groupBy === 'listGroup') {
        if (key === '__ungrouped__') {
          label = 'Ungrouped'
        } else {
          const gd = listGroupData?.find(g => g.id === key)
          label = gd?.name || 'Unknown Group'
          if (gd?.color) color = gd.color
        }
      } else if (groupBy === 'contributor') {
        if (key === '__unknown__') {
          label = 'Unknown'
        } else if (key === user?.id) {
          label = 'You'
        } else {
          // Use the first asset's _addedByUser for display name
          const first = groupAssets[0]
          const u = first?._addedByUser
          if (u?.first_name && u?.last_name) label = `${u.first_name} ${u.last_name}`
          else if (u?.email) label = u.email
          else label = key
        }
      } else if (groupBy === 'status') {
        if (key === '__no_status__') {
          label = 'No status'
        } else {
          const sd = listStatusData?.find(s => s.id === key)
          label = sd?.name || 'Unknown'
          if (sd?.color) color = sd.color
        }
      }

      groups.push({ key, label, color, assets: groupAssets })
    })

    // For listGroup mode, add empty groups from listGroupData that have no assets yet
    if (groupBy === 'listGroup' && listGroupData) {
      const existingKeys = new Set(groups.map(g => g.key))
      listGroupData.forEach(gd => {
        if (!existingKeys.has(gd.id)) {
          groups.push({ key: gd.id, label: gd.name, color: gd.color || undefined, assets: [] })
        }
      })
    }

    // For status mode, include empty status columns so the taxonomy is always visible
    if (groupBy === 'status' && listStatusData) {
      const existingKeys = new Set(groups.map(g => g.key))
      listStatusData.forEach(sd => {
        if (!existingKeys.has(sd.id)) {
          groups.push({ key: sd.id, label: sd.name, color: sd.color, assets: [] })
        }
      })
    }

    // Sort groups
    if (groupBy === 'priority') {
      const order = ['high', 'medium', 'low', 'none']
      groups.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key))
    } else if (groupBy === 'listGroup') {
      // Sort by list group sort_order, ungrouped at end
      const orderMap = new Map<string, number>()
      listGroupData?.forEach(g => orderMap.set(g.id, g.sort_order))
      groups.sort((a, b) => {
        if (a.key === '__ungrouped__') return 1
        if (b.key === '__ungrouped__') return -1
        return (orderMap.get(a.key) ?? 999) - (orderMap.get(b.key) ?? 999)
      })
    } else if (groupBy === 'contributor') {
      // Current user's group first, then alphabetical
      groups.sort((a, b) => {
        if (a.key === user?.id) return -1
        if (b.key === user?.id) return 1
        if (a.key === '__unknown__') return 1
        if (b.key === '__unknown__') return -1
        return a.label.localeCompare(b.label)
      })
    } else if (groupBy === 'status') {
      const orderMap = new Map<string, number>()
      listStatusData?.forEach(s => orderMap.set(s.id, s.sort_order))
      groups.sort((a, b) => {
        if (a.key === '__no_status__') return 1
        if (b.key === '__no_status__') return -1
        return (orderMap.get(a.key) ?? 999) - (orderMap.get(b.key) ?? 999)
      })
    } else {
      groups.sort((a, b) => a.label.localeCompare(b.label))
    }

    return groups
  }, [filteredAssets, groupBy, listGroupData, listStatusData, user?.id])

  // Active filters
  const activeFilters = useMemo(() => {
    const filters: { type: string; value: string; label: string }[] = []
    if (searchQuery) filters.push({ type: 'search', value: searchQuery, label: `Search: "${searchQuery}"` })
    selectedPriorities.forEach(p => {
      const config = PRIORITY_CONFIG[p as Priority]
      filters.push({ type: 'priority', value: p, label: `Priority: ${config?.label || p}` })
    })
    selectedSectors.forEach(s => filters.push({ type: 'sector', value: s, label: `Sector: ${s}` }))
    selectedStages.forEach(s => {
      const stage = PROCESS_STAGES[s]
      filters.push({ type: 'stage', value: s, label: `Stage: ${stage?.label || s}` })
    })
    return filters
  }, [searchQuery, selectedPriorities, selectedSectors, selectedStages])

  // Handlers
  const handleSort = (field: string) => {
    if (sortBy === field) {
      if (sortOrder === 'desc') setSortOrder('asc')
      else if (onReorderItem) { setSortBy(null); setSortOrder('desc') }
      else setSortOrder('desc')
    } else {
      setSortBy(field); setSortOrder('desc')
    }
  }

  const handleAssetClick = (asset: any) => {
    if (onAssetSelect) onAssetSelect({ id: asset.id, title: asset.symbol, type: 'asset', data: asset })
  }

  const removeFilter = (type: string, value: string) => {
    switch (type) {
      case 'search': setSearchQuery(''); break
      case 'priority': setSelectedPriorities(prev => prev.filter(p => p !== value)); break
      case 'sector': setSelectedSectors(prev => prev.filter(s => s !== value)); break
      case 'stage': setSelectedStages(prev => prev.filter(s => s !== value)); break
    }
  }

  const togglePriority = (value: string) => {
    setSelectedPriorities(prev => prev.includes(value) ? prev.filter(p => p !== value) : [...prev, value])
  }

  const toggleSector = (value: string) => {
    setSelectedSectors(prev => prev.includes(value) ? prev.filter(s => s !== value) : [...prev, value])
  }

  const toggleStage = (value: string) => {
    setSelectedStages(prev => prev.includes(value) ? prev.filter(s => s !== value) : [...prev, value])
  }

  const clearAllFilters = () => {
    setSearchQuery('')
    setSelectedPriorities([])
    setSelectedSectors([])
    setSelectedStages([])
  }

  // Selection helpers
  const toggleAssetSelection = useCallback((assetId: string, e?: React.MouseEvent) => {
    e?.stopPropagation()
    setSelectedAssetIds(prev => {
      const next = new Set(prev)
      if (next.has(assetId)) next.delete(assetId)
      else next.add(assetId)
      return next
    })
  }, [])

  const selectAllFiltered = useCallback(() => {
    setSelectedAssetIds(new Set(filteredAssets.map(a => a.id)))
  }, [filteredAssets])

  const clearSelection = useCallback(() => {
    // Clears the selection only. The checkbox column stays, because there is
    // no longer a mode to leave.
    setSelectedAssetIds(new Set())
  }, [])

  const isAllSelected = useMemo(() => filteredAssets.length > 0 && filteredAssets.every(a => selectedAssetIds.has(a.id)), [filteredAssets, selectedAssetIds])
  const isSomeSelected = useMemo(() => selectedAssetIds.size > 0 && !isAllSelected, [selectedAssetIds, isAllSelected])

  // Column helpers
  const toggleColumnVisibility = useCallback((columnId: string) => {
    setColumns(prev => {
      const col = prev.find(c => c.id === columnId)
      if (!col) return prev

      // If making visible, move to end of array (after all other columns)
      if (!col.visible) {
        const withoutCol = prev.filter(c => c.id !== columnId)
        return [...withoutCol, { ...col, visible: true }]
      }

      // If hiding, just toggle in place
      return prev.map(c => c.id === columnId ? { ...c, visible: false } : c)
    })
  }, [])

  const toggleColumnPin = useCallback((columnId: string) => {
    // Simple toggle - visibleColumns memo handles the ordering
    // But respect canUnpin - if canUnpin is false and column is pinned, don't allow unpinning
    setColumns(prev => prev.map(col => {
      if (col.id !== columnId) return col
      // If trying to unpin but canUnpin is false, don't allow
      if (col.pinned && col.canUnpin === false) return col
      return { ...col, pinned: !col.pinned }
    }))
  }, [])

  const toggleColumnWrap = useCallback((columnId: string) => {
    setColumns(prev => prev.map(col => {
      if (col.id !== columnId) return col
      return { ...col, wrapText: !col.wrapText }
    }))
  }, [])

  const reorderColumns = useCallback((draggedId: string, targetId: string) => {
    setColumns(prev => {
      const newColumns = [...prev]
      const draggedIndex = newColumns.findIndex(c => c.id === draggedId)
      const targetIndex = newColumns.findIndex(c => c.id === targetId)
      if (draggedIndex === -1 || targetIndex === -1) return prev
      const [draggedCol] = newColumns.splice(draggedIndex, 1)
      newColumns.splice(targetIndex, 0, draggedCol)
      return newColumns
    })
    setDraggedColumn(null)
  }, [])

  const resetColumns = useCallback(() => setColumns(baseColumns), [baseColumns])

  // Add a new priority column with a specific source
  const addPriorityColumn = useCallback((source: PrioritySourceType, sourceUserId?: string, sourceUserName?: string) => {
    const columnId = source === 'user' ? `priority_${sourceUserId}` : `priority_${source}`

    // Check if this column already exists
    const existingColumn = columns.find(c => c.id === columnId)
    if (existingColumn) {
      // Just make it visible and move to end
      setColumns(prev => {
        const withoutCol = prev.filter(c => c.id !== columnId)
        return [...withoutCol, { ...existingColumn, visible: true }]
      })
      return
    }

    // Create a new column
    const label = source === 'my' ? 'My Priority'
      : source === 'firm' ? 'Firm Priority'
      : sourceUserName ? `${sourceUserName}'s Priority`
      : 'Priority'

    const newColumn: ColumnConfig = {
      id: columnId,
      label,
      visible: true,
      width: 110,
      minWidth: 80,
      sortable: true,
      pinned: false,
      category: 'research',
      prioritySource: source,
      sourceUserId: source === 'user' ? sourceUserId : undefined,
      sourceUserName: source === 'user' ? sourceUserName : undefined,
    }

    setColumns(prev => [...prev, newColumn])
  }, [columns])

  // Change an existing priority column's source
  const changePriorityColumnSource = useCallback((columnId: string, source: PrioritySourceType, sourceUserId?: string, sourceUserName?: string) => {
    // Generate the new label based on source
    const label = source === 'my' ? 'My Priority'
      : source === 'firm' ? 'Firm Priority'
      : sourceUserName ? `${sourceUserName}'s Priority`
      : 'Priority'

    setColumns(prev => prev.map(col => {
      if (col.id === columnId) {
        return {
          ...col,
          label,
          prioritySource: source,
          sourceUserId: source === 'user' ? sourceUserId : undefined,
          sourceUserName: source === 'user' ? sourceUserName : undefined,
        }
      }
      return col
    }))
  }, [])

  useEffect(() => {
    // Stamped with the preset version that produced it, so the initializer
    // above can tell a layout the reader chose from one a stale baseline chose
    // for them.
    try {
      // `baseColumns` goes in too: the next preset bump diffs against it to
      // tell what the reader actually chose from what the default happened to
      // be. See `columnPersistence`.
      localStorage.setItem(
        storageKey,
        JSON.stringify(serializeColumns(columns, columnPresetVersion, baseColumns)),
      )
    } catch (e) { console.warn('Failed to save columns:', e) }
  }, [columns, storageKey, columnPresetVersion, baseColumns])

  // Single row expansion - only one row can be expanded at a time
  const toggleRowExpansion = useCallback((assetId: string) => {
    setExpandedRowId(prev => prev === assetId ? null : assetId)
    // Clear metric column when collapsing
    setExpandedMetricColumn(prev => prev?.assetId === assetId ? null : prev)
  }, [])

  /**
   * Open a row FROM a cell, carrying which cell it was.
   *
   * Deliberately not `toggleRowExpansion`: clicking a second field on a row
   * that is already open should change what it shows, not slam it shut. Only
   * the chevron and the row body toggle.
   *
   * `expandedMetricColumn` is reused as the carrier rather than adding parallel
   * state — it is already `{assetId, columnId}`, and on a surface that supplies
   * `expandedRowSlot` the metric panel never renders, so the field was unused
   * there.
   */
  const openRowFromCell = useCallback((assetId: string, columnId: string) => {
    setExpandedRowId(assetId)
    setExpandedMetricColumn({ assetId, columnId })
  }, [])

  /**
   * What the reader actually pointed at.
   *
   * A conceptual cell can hold two questions — a rating and the target beneath
   * it — so the surface marks each datum with `data-entry` and the nearest one
   * wins. Falls back to the column id for a cell that was never broken into
   * parts, which is every column outside Lists.
   */
  const entryFrom = useCallback((e: React.MouseEvent, columnId: string) => {
    const hit = (e.target as HTMLElement).closest<HTMLElement>('[data-entry]')
    return hit?.dataset.entry || columnId
  }, [])

  /*
   * Honour an arriving focus exactly once per intent.
   *
   * Keyed on the (asset, column) pair rather than run on mount: the tab can be
   * re-rendered, and the reader may close the row — re-applying would spring it
   * back open under them. A fresh click on Lists home produces a new pair and
   * is honoured again.
   */
  const honouredFocus = useRef<string | null>(null)
  useEffect(() => {
    if (!initialExpanded?.assetId) return
    const key = `${initialExpanded.assetId}:${initialExpanded.columnId ?? ''}`
    if (honouredFocus.current === key) return
    honouredFocus.current = key
    setExpandedRowId(initialExpanded.assetId)
    setExpandedMetricColumn(
      initialExpanded.columnId
        ? { assetId: initialExpanded.assetId, columnId: initialExpanded.columnId }
        : null,
    )
  }, [initialExpanded?.assetId, initialExpanded?.columnId])

  /*
   * Publish where the reader is, every time it changes.
   *
   * Includes the collapse (`null`), so a caller restoring the row does not
   * spring it back open after the reader deliberately shut it.
   */
  useEffect(() => {
    if (!onExpansionChange) return
    onExpansionChange(
      expandedRowId
        ? {
            assetId: expandedRowId,
            columnId: expandedMetricColumn?.assetId === expandedRowId
              ? expandedMetricColumn.columnId
              : undefined,
          }
        : null,
    )
  }, [expandedRowId, expandedMetricColumn, onExpansionChange])

  /**
   * The entry column for one asset, or undefined.
   *
   * A helper rather than an inline ternary at each call site: optional chaining
   * in the test (`x?.assetId === id`) does not narrow `x` for the branch, so the
   * inline form read `expandedMetricColumn.columnId` off a possibly-null value.
   */
  const entryColumnFor = useCallback((assetId: string): string | undefined => {
    const held = expandedMetricColumn
    return held && held.assetId === assetId ? held.columnId : undefined
  }, [expandedMetricColumn])

  /**
   * An open inspector restating what it is showing. See `onEntryChange`.
   *
   * Guarded on both the asset and the value so a slot that reports on every
   * render cannot loop: an unchanged entry sets no state.
   */
  /*
   * Cached per asset so the slot receives a STABLE function.
   *
   * A fresh arrow on every render is a new prop identity, and the slot puts
   * this in an effect's dependency list — a new identity each render is an
   * effect that runs each render, which is how a resize handshake becomes an
   * infinite loop.
   */
  const entryReporters = useRef(new Map<string, (entry: string) => void>())
  const reportEntryFor = useCallback((assetId: string) => {
    const cached = entryReporters.current.get(assetId)
    if (cached) return cached
    const fn = (entry: string) => {
      setExpandedMetricColumn(prev =>
        prev && prev.assetId === assetId && prev.columnId === entry
          ? prev
          : { assetId, columnId: entry })
    }
    entryReporters.current.set(assetId, fn)
    return fn
  }, [])


  /*
   * Row drag-reorder, declared here rather than beside its handlers because
   * `visibleColumns` below needs it: the drag handle shares the row, so it is
   * width the columns cannot spend. Reading it from further down the component
   * is a temporal dead zone — the typecheck caught exactly that.
   */
  const canDragRows = !!onReorderItem && sortBy === null && groupBy === 'none'
  const dragHandleWidth = 24

  /*
   * Declared BEFORE `visibleColumns`, which reads it.
   *
   * `hiddenColumns` below is derived from `visibleColumns`, so reading that
   * here would be a temporal dead zone -- a documented recurring defect in
   * this codebase. This counts from `allColumns` directly, which has no such
   * dependency.
   */
  const hiddenColumnCount = useMemo(
    () => allColumns.filter(c => !c.visible && c.id !== 'select').length,
    [allColumns],
  )

  const visibleColumns = useMemo(() => {
    // Pinned columns go to the left (after select), unpinned columns follow
    /*
     * Selection is structural, so it does not consult stored `visible`.
     *
     * While it was a mode, `select` was removed from the render by the
     * selectionMode gate, not by `visible` — so its persisted value was
     * never load-bearing. Now that the column is permanent, reading
     * `c.visible` here would hand a stored `false` the power to delete bulk
     * management outright: no checkbox, no header checkbox, no route to
     * copy, move or remove, and nothing on screen to say why. A reader who
     * had ever unchecked it in column settings would lose the feature for
     * good, and `mergeSavedColumns` keeps a deliberate choice by design.
     *
     * This is the defect class recorded in columnPersistence.ts's own
     * header, in the other direction: there, a stored `true` resurrected a
     * column the product had removed; here, a stored `false` would bury one
     * the product now requires. Selection belongs with row expansion and the
     * sticky header — part of how the table works, not a field a reader
     * chooses to display.
     */
    const selectCol = allColumns.find(c => c.id === 'select')
    const pinnedCols = allColumns.filter(c => c.visible && c.pinned && c.id !== 'select')
    const unpinnedCols = allColumns.filter(c => c.visible && !c.pinned && c.id !== 'select')
    const ordered = selectCol ? [selectCol, ...pinnedCols, ...unpinnedCols] : [...pinnedCols, ...unpinnedCols]

    // Scale column widths based on density
    const widthScale = densityConfig.widthScale
    const scaled = ordered.map(col => ({
      ...col,
      width: Math.round(col.width * widthScale),
      minWidth: Math.round(col.minWidth * widthScale)
    }))

    /*
     * Spend the leftover width on the columns that can use it.
     *
     * Fixed pixel widths that happen to total less than the pane leave a dead
     * region on the right — the watchlist was occupying roughly half a 1600px
     * screen and the rest was blank. "No horizontal scroll" is not the same as
     * "owns the canvas", and a table of investment state that trails off into
     * white reads as a sparse spreadsheet rather than a workspace.
     *
     * Only columns the surface marked `grow` take the slack, weighted, and only
     * when there IS slack — a narrow pane still scrolls rather than crushing
     * anything below its `minWidth`. Surfaces that mark nothing are untouched.
     */
    const totalGrow = scaled.reduce((s, c) => s + (c.grow ?? 0), 0)
    if (totalGrow <= 0 || tableVisibleWidth <= 0) return scaled

    const fixed = scaled.reduce((s, c) => s + c.width, 0)
    /*
     * The drag handle shares the row, so it is not available to the columns.
     *
     * Neither is the hidden-columns affordance. The header adds 40px for it
     * (see `pro-table-header`'s minWidth) but the slack calculation did not
     * subtract it, so growing columns spent the full width and the header
     * then asked for 40 more than existed -- a horizontal scrollbar on a
     * default layout at 1920, scrolling 34px of nothing. Subtracting it here
     * is what makes "fills the pane" and "does not scroll" the same state.
     */
    const reserved = (canDragRows ? dragHandleWidth : 0) + (hiddenColumnCount > 0 ? 40 : 0)
    const available = tableVisibleWidth - reserved
    const slack = available - fixed
    if (slack <= 0) return scaled

    return scaled.map(col => col.grow
      ? { ...col, width: col.width + Math.floor((slack * col.grow) / totalGrow) }
      : col)
  }, [allColumns, densityConfig.widthScale, tableVisibleWidth, canDragRows, dragHandleWidth, hiddenColumnCount])

  // Hidden columns for the add column menu
  const hiddenColumns = useMemo(() => allColumns.filter(c => !c.visible && c.id !== 'select'), [allColumns])

  const totalTableWidth = useMemo(() => visibleColumns.reduce((sum, col) => sum + col.width, 0), [visibleColumns])

  /**
   * Whether the ticker cell has to carry the company name itself.
   *
   * A surface that hides the Company column is asking for one identity cell,
   * not for the company to disappear — so the name moves under the symbol as a
   * second line. The two-column default is unchanged wherever Company is shown.
   */
  const tickerCarriesCompany = useMemo(
    () => !visibleColumns.some(c => c.id === 'companyName'),
    [visibleColumns],
  )

  // Check if any visible column has wrap text enabled
  const hasWrapTextColumn = useMemo(() => visibleColumns.some(col => col.wrapText), [visibleColumns])

  // Computed expandedRows Set for backward compatibility (now only one row at a time)
  const expandedRows = useMemo(() => {
    return expandedRowId ? new Set([expandedRowId]) : new Set<string>()
  }, [expandedRowId])

  // Version counter to force virtualizer remount on expansion/density changes (clears measurement cache)
  const [virtualizerVersion, setVirtualizerVersion] = useState(0)
  // Track pending scroll after remount
  const pendingScrollIndexRef = useRef<number | null>(null)

  // Force virtualizer remount when density changes
  const prevDensityRef = useRef(density)

  // Virtualization is only used for the flat (ungrouped) table view.
  // Grouped views render group headers with collapsible sections and potentially
  // drag-reorder handles — virtualizer can't handle mixed row heights and
  // interleaved group dividers safely, so we skip it entirely when grouped.
  const useVirtualization = viewMode === 'table' && groupBy === 'none'

  // Virtual scrolling with dynamic measurement for wrap text
  // Key includes version to force remount when collapsing (needed to clear measurement cache)
  const virtualizerKey = `${density}-${hasWrapTextColumn}-${virtualizerVersion}`
  const rowVirtualizer = useVirtualizer({
    count: useVirtualization ? filteredAssets.length : 0,
    getScrollElement: () => tableContainerRef.current,
    // Include density and expanded state in item key to invalidate cache when these change
    getItemKey: useCallback((index: number) => {
      const asset = filteredAssets[index]
      const isExpanded = asset?.id === expandedRowId
      const rowId = asset?._rowId || asset?.id
      return `${rowId}-${density}-${isExpanded ? 'expanded' : 'collapsed'}`
    }, [filteredAssets, density, expandedRowId]),
    estimateSize: useCallback((index: number) => {
      const asset = filteredAssets[index]
      // Expanded rows always get fixed height
      if (expandedRows.has(asset?.id)) return activeExpandedHeight
      // Wrap text rows get estimated larger height
      if (hasWrapTextColumn) return densityRowHeight * 2
      return densityRowHeight
    }, [filteredAssets, expandedRows, densityRowHeight, expandedRowHeight, hasWrapTextColumn, activeExpandedHeight]),
    overscan: 20,
    /*
     * Measure when either the wrap-text columns or the expansion asks for it.
     *
     * The expanded branch used to return `activeExpandedHeight` unconditionally
     * -- it was handed the real element and threw the measurement away, which
     * is why a clipped panel and a padded one both reported the same height.
     * Now an opted-in expanded row reports what it rendered, floored at the
     * estimate so a panel that has not laid out yet cannot collapse the row.
     */
    measureElement: (hasWrapTextColumn || measureExpandedRows) ? (element) => {
      const index = element.getAttribute('data-index')
      const asset = index !== null ? filteredAssets[parseInt(index)] : null
      const measured = element.getBoundingClientRect().height
      if (asset && expandedRows.has(asset.id)) {
        if (!measureExpandedRows) return activeExpandedHeight
        return measured > 0 ? Math.max(measured, densityRowHeight) : activeExpandedHeight
      }
      return measured
    } : undefined,
  })

  // Force virtualizer to remeasure when density changes
  useEffect(() => {
    if (prevDensityRef.current !== density) {
      prevDensityRef.current = density
      // Clear all cached measurements and force re-render
      rowVirtualizer.measure()
      setVirtualizerVersion(v => v + 1)
    }
  }, [density, rowVirtualizer])

  // Track previous expanded row to handle collapse
  const prevExpandedRowIdRef = useRef<string | null>(null)

  // Handle expansion/collapse - increment version to force clean remount
  useEffect(() => {
    const wasExpanded = prevExpandedRowIdRef.current
    prevExpandedRowIdRef.current = expandedRowId

    // Any change in expansion state (expand or collapse) should force remount
    if (expandedRowId !== wasExpanded) {
      // If expanding, set pending scroll
      if (expandedRowId) {
        const expandedIndex = filteredAssets.findIndex(a => a.id === expandedRowId)
        pendingScrollIndexRef.current = expandedIndex !== -1 ? expandedIndex : null
      }
      // Force virtualizer to recalculate all positions
      rowVirtualizer.measure()
      setVirtualizerVersion(v => v + 1)
    }
  }, [expandedRowId, filteredAssets, rowVirtualizer])

  // Handle pending scroll after virtualizer remounts.
  // Use `align: 'auto'` so we don't slam the expanded row to the top of
  // the viewport — the virtualizer only scrolls if the row (and its new
  // expansion height) would otherwise fall outside the visible area.
  useEffect(() => {
    if (pendingScrollIndexRef.current !== null) {
      const scrollIndex = pendingScrollIndexRef.current
      pendingScrollIndexRef.current = null
      requestAnimationFrame(() => {
        rowVirtualizer.scrollToIndex(scrollIndex, { align: 'auto' })
      })
    }
  }, [virtualizerVersion, rowVirtualizer])

  // Convert columns for spreadsheet navigation (add editable property)
  // Filter out select column when not in selection mode since it's not rendered
  const navColumns = useMemo(() =>
    visibleColumns
      .filter(col => col.id !== 'select' || selectionMode)
      .map(col => ({
        ...col,
        editable: col.id === 'notes' || col.id === 'priority'
      })),
    [visibleColumns, selectionMode]
  )

  // Spreadsheet keyboard navigation
  const {
    focusedCell,
    isCellFocused,
    isRowFocused,
    handleCellClick,
    focusCell,
  } = useSpreadsheetNavigation({
    columns: navColumns,
    totalRows: filteredAssets.length,
    tableRef: tableContainerRef as React.RefObject<HTMLElement>,
    isEditable: (columnId) => columnId === 'notes' || columnId === 'priority',
    onRowSelect: (rowIndex, addToSelection) => {
      const asset = filteredAssets[rowIndex]
      if (asset) toggleAssetSelection(asset.id)
    },
    onSelectAll: selectAllFiltered,
    scrollToRow: (rowIndex) => {
      // Synchronous single-pass scroll: read the row's virtual position
      // and the container geometry, compute the target scrollTop once,
      // and assign it. No virtualizer.scrollToIndex + rAF chain —
      // that combo fights itself under rapid keydown repeats (held
      // arrow keys) and causes jitter.
      const container = tableContainerRef.current
      if (!container) return

      /*
       * ── Whichever element actually scrolls ──────────────────────────────
       *
       * This used to assign `container.scrollTop` unconditionally. That only
       * works when `.pro-table-container` is the scrollport, which it is ONLY
       * under `fillHeight` — and the List surface never passes it. There the
       * container grows to its content and the PAGE scrolls, so every
       * assignment was a no-op and arrowing past the last visible row moved
       * the focus off screen with no scroll at all.
       *
       * The browser already knows which ancestor scrolls, so for the common
       * single-step case the row element is asked directly. `block: 'nearest'`
       * is the minimal correction — a no-op when the row is already visible,
       * so holding an arrow across visible rows does not drag the viewport.
       */
      const rowEl = container.querySelector<HTMLElement>(`[data-row-index="${rowIndex}"]`)
      if (rowEl) {
        rowEl.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return
      }

      /*
       * The row is not mounted — a jump past the overscan window (Home, End,
       * PageDown). Measure instead, from the virtualiser's cache, which covers
       * EVERY index rather than only the rendered ones.
       *
       * Only meaningful when the container is genuinely scrollable; when the
       * page is the scrollport there is nothing to measure against, so hand it
       * to the virtualiser and let it mount the row.
       */
      const scrolls = container.scrollHeight > container.clientHeight + 1
      if (!scrolls) {
        rowVirtualizer.scrollToIndex(rowIndex, { align: 'auto' })
        return
      }

      const item = rowVirtualizer.measurementsCache?.[rowIndex]
        ?? rowVirtualizer.getVirtualItems().find(i => i.index === rowIndex)
      if (!item) {
        rowVirtualizer.scrollToIndex(rowIndex, { align: 'auto' })
        return
      }

      const headerEl = container.querySelector<HTMLElement>('.pro-table-header')
      const headerHeight = headerEl?.offsetHeight ?? 0
      const bottomPad = listId ? densityRowHeight : 0

      const viewportTop = container.scrollTop + headerHeight
      const viewportBottom = container.scrollTop + container.clientHeight - bottomPad
      const rowTop = item.start
      const rowBottom = item.start + item.size

      if (rowTop < viewportTop) {
        container.scrollTop = Math.max(0, rowTop - headerHeight)
      } else if (rowBottom > viewportBottom) {
        container.scrollTop = rowBottom - container.clientHeight + bottomPad
      }
    },
  })

  // Get focused asset for quick actions
  const focusedAsset = focusedCell ? filteredAssets[focusedCell.rowIndex] : null

  // Ref for inline add input (for keyboard navigation)
  const inlineAddInputRef = useRef<HTMLInputElement>(null)

  // Track if we're at the last row for arrow navigation
  const isAtLastRow = focusedCell && focusedCell.rowIndex === filteredAssets.length - 1

  // Handle arrow down at last row to focus inline add input
  useEffect(() => {
    if (!listId) return // Only if inline add is enabled

    const handleArrowDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      const isInInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'

      // Arrow down from last row -> focus inline add input
      if (e.key === 'ArrowDown' && !isInInput && isAtLastRow) {
        e.preventDefault()
        e.stopImmediatePropagation() // Stop other listeners
        inlineAddInputRef.current?.focus()
        focusCell(null) // Clear table focus
      }
    }

    // Use capture phase to run before spreadsheet navigation
    window.addEventListener('keydown', handleArrowDown, true)
    return () => window.removeEventListener('keydown', handleArrowDown, true)
  }, [listId, isAtLastRow, focusCell])

  // Callback for when user presses up arrow in inline add row
  const handleInlineAddExitUp = useCallback(() => {
    if (filteredAssets.length > 0) {
      const lastRowIndex = filteredAssets.length - 1
      focusCell({ rowIndex: lastRowIndex, columnId: 'ticker' })
      rowVirtualizer.scrollToIndex(lastRowIndex, { align: 'auto' })
    }
  }, [filteredAssets.length, focusCell, rowVirtualizer])

  // State for inline insert - stores the row index for visual positioning and the list item ID for stable targeting
  const [insertAboveRow, setInsertAboveRow] = useState<number | null>(null)
  const [insertTargetId, setInsertTargetId] = useState<string | null>(null) // The _rowId of the target row
  const insertTargetIdRef = useRef<string | null>(null) // Ref to always have latest value in callbacks
  const insertInputRef = useRef<HTMLInputElement>(null)

  // Keep ref in sync with state
  useEffect(() => {
    insertTargetIdRef.current = insertTargetId
  }, [insertTargetId])

  // Open insert mode - triggered by Ctrl+I
  const openInsertAbove = useCallback(() => {
    if (!focusedCell || !listId) return
    const targetAsset = filteredAssets[focusedCell.rowIndex]
    const targetId = targetAsset?._rowId || null
    setInsertAboveRow(focusedCell.rowIndex)
    setInsertTargetId(targetId)
    insertTargetIdRef.current = targetId // Set ref immediately for callback use
  }, [focusedCell, listId, filteredAssets])

  // Focus insert input when it opens
  useEffect(() => {
    if (insertAboveRow !== null && insertInputRef.current) {
      insertInputRef.current.focus()
    }
  }, [insertAboveRow])


  // Handle insert cancellation - focus on the row below the insert position (the next row)
  const cancelInsertAbove = useCallback(() => {
    const rowToFocus = insertAboveRow
    setInsertAboveRow(null)
    setInsertTargetId(null)
    insertTargetIdRef.current = null // Reset ref as well
    // Focus the row below the insert position so user can continue navigating
    // The insert appears below insertAboveRow, so focus insertAboveRow + 1 (or stay on insertAboveRow if at end)
    if (rowToFocus !== null) {
      const nextRow = Math.min(rowToFocus + 1, filteredAssets.length - 1)
      setTimeout(() => {
        focusCell({ rowIndex: nextRow, columnId: 'ticker' })
      }, 0)
    }
  }, [insertAboveRow, focusCell, filteredAssets.length])

  // Handle insert below completion - keeps insert mode open for continued adding
  const handleInsertAbove = useCallback(async (assetId: string, symbol: string): Promise<boolean> => {
    // Use ref to always get the latest target ID (avoids stale closure issues)
    const currentTargetId = insertTargetIdRef.current
    if (currentTargetId === null || !listId) return false

    try {
      // Query the target's current sort_order and find the next item's sort_order
      const { data: allItems } = await supabase
        .from('asset_list_items')
        .select('id, sort_order')
        .eq('list_id', listId)
        .order('sort_order', { ascending: true })

      let targetSortOrder = 0
      let nextSortOrder = 100
      let targetFound = false

      if (allItems && allItems.length > 0) {
        // Find the target item by ID
        const targetIndex = allItems.findIndex(i => i.id === currentTargetId)
        if (targetIndex !== -1) {
          targetFound = true
          targetSortOrder = allItems[targetIndex].sort_order ?? 0
          // Find the next item (the one right after target in sort order)
          const nextItem = allItems[targetIndex + 1]
          nextSortOrder = nextItem?.sort_order ?? (targetSortOrder + 100)
        } else {
          // Target not found - insert at the end of the list
          const lastItem = allItems[allItems.length - 1]
          targetSortOrder = lastItem.sort_order ?? 0
          nextSortOrder = targetSortOrder + 100
          console.warn('Insert target not found, appending to end')
        }
      }

      // Calculate new sort_order (between target and next, so it appears below target)
      let newSortOrder: number
      // Insert between target and next
      newSortOrder = Math.floor((targetSortOrder + nextSortOrder) / 2)
      if (newSortOrder <= targetSortOrder) {
        newSortOrder = targetSortOrder + 1
      }

      // Ensure we have a valid sort_order
      if (newSortOrder <= 0) newSortOrder = targetSortOrder + 1
      if (newSortOrder <= 0) newSortOrder = 1

      // Insert the new item and get its ID
      const { data: insertedData, error } = await supabase
        .from('asset_list_items')
        .insert({
          list_id: listId,
          asset_id: assetId,
          added_by: user?.id,
          sort_order: newSortOrder
        })
        .select('id')
        .single()

      if (error) throw error

      // Update insertTargetId to the newly inserted item so next insert goes below it
      // Update BOTH ref and state - ref for immediate use, state for React sync
      if (insertedData?.id) {
        insertTargetIdRef.current = insertedData.id // Update ref immediately
        setInsertTargetId(insertedData.id) // Update state for React
      }

      queryClient.invalidateQueries({ queryKey: ['asset-list-items', listId] })
      queryClient.invalidateQueries({ queryKey: ['asset-lists'] })

      return true
    } catch (e) {
      console.error('Insert failed:', e)
      return false
    }
  }, [listId, user?.id, queryClient]) // Uses insertTargetIdRef instead of insertTargetId to avoid stale closures

  // Note editing function (defined before useEffect that uses it)
  const startEditingNote = useCallback((assetId: string, currentNote: string) => {
    setEditingNoteId(assetId)
    setEditingNoteValue(currentNote || '')
  }, [])

  // Keyboard shortcuts for quick actions (p, n, e, f, /, ?, Enter)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't handle if in an input/textarea
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return

      // Handle Enter — expand row. Works with focusedCell (metric-specific
      // detail) OR just focusedAsset (row-level expansion without a cell focus).
      if (e.key === 'Enter' && (focusedCell || focusedAsset) && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        const asset = focusedCell ? filteredAssets[focusedCell.rowIndex] : focusedAsset
        if (asset) {
          const isCurrentlyExpanded = expandedRows.has(asset.id)
          const isSameMetric = focusedCell
            && expandedMetricColumn?.assetId === asset.id
            && expandedMetricColumn?.columnId === focusedCell.columnId

          if (isCurrentlyExpanded && isSameMetric) {
            toggleRowExpansion(asset.id)
            setExpandedMetricColumn(null)
          } else if (isCurrentlyExpanded && !focusedCell) {
            // Row-level Enter: toggle closed
            toggleRowExpansion(asset.id)
            setExpandedMetricColumn(null)
          } else {
            if (!isCurrentlyExpanded) toggleRowExpansion(asset.id)
            if (focusedCell) {
              setExpandedMetricColumn({ assetId: asset.id, columnId: focusedCell.columnId })
            } else {
              setExpandedMetricColumn(null)
            }
          }
        }
        return
      }

      // Handle Escape to close expanded row or exit insert mode
      if (e.key === 'Escape') {
        if (insertAboveRow !== null) {
          e.preventDefault()
          setInsertAboveRow(null)
          return
        }
        if (expandedMetricColumn) {
          e.preventDefault()
          toggleRowExpansion(expandedMetricColumn.assetId)
          setExpandedMetricColumn(null)
          return
        }
        // Also close if focused cell is on an expanded row
        if (focusedCell && expandedRowId) {
          const focusedAsset = filteredAssets[focusedCell.rowIndex]
          if (focusedAsset?.id === expandedRowId) {
            e.preventDefault()
            toggleRowExpansion(expandedRowId)
            return
          }
        }
      }

      // Handle Ctrl+I for insert above (in list view)
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i' && listId && focusedCell) {
        e.preventDefault()
        openInsertAbove()
        return
      }

      // Prevent if modifier keys (except for ? which needs shift)
      if (e.metaKey || e.ctrlKey || e.altKey) return

      switch (e.key.toLowerCase()) {
        case 'p': // Open priority picker
          if (focusedAsset) {
            e.preventDefault()
            setEditingCell({ assetId: focusedAsset.id, field: 'priority' })
          }
          break

        case 'n': // Edit note
          if (focusedAsset) {
            e.preventDefault()
            startEditingNote(focusedAsset.id, focusedAsset.quick_note || '')
          }
          break

        case 'e': // Expand/collapse row
          if (focusedAsset) {
            e.preventDefault()
            toggleRowExpansion(focusedAsset.id)
          }
          break

        case 'f': // Cycle flag color
          if (focusedAsset) {
            e.preventDefault()
            cycleFlag(focusedAsset.id)
          }
          break


        case '/': // Focus search
          e.preventDefault()
          searchInputRef.current?.focus()
          break

        case '?': // Show keyboard help
          if (e.shiftKey) {
            e.preventDefault()
            setShowKeyboardHelp(true)
          }
          break

        // Number keys 1-9 for saved views (placeholder)
        case '1': case '2': case '3': case '4': case '5':
        case '6': case '7': case '8': case '9':
          // Reserved for saved views
          break
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [focusedAsset, focusedCell, expandedMetricColumn, expandedRows, expandedRowId, filteredAssets, cycleFlag, startEditingNote, toggleRowExpansion, listId, openInsertAbove, insertAboveRow])

  // Quick edit mutation
  const quickEditMutation = useMutation({
    mutationFn: async ({ assetId, field, value }: { assetId: string; field: string; value: string }) => {
      const { error } = await supabase.from('assets').update({ [field]: value, updated_at: new Date().toISOString() }).eq('id', assetId)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['all-assets'] })
      queryClient.invalidateQueries({ queryKey: ['asset-list-items'] })
      setEditingCell(null)
    }
  })

  // Delete asset mutation
  const deleteAssetMutation = useMutation({
    mutationFn: async (assetId: string) => {
      const { error } = await supabase.from('assets').delete().eq('id', assetId)
      if (error) throw error
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['all-assets'] })
      queryClient.invalidateQueries({ queryKey: ['asset-list-items'] })
      setRowContextMenu(null)
    }
  })

  // Join workflow mutation - adds asset to a workflow
  const joinWorkflowMutation = useMutation({
    mutationFn: async ({ assetId, workflowId }: { assetId: string; workflowId: string }) => {
      if (!user?.id) throw new Error('Not authenticated')

      // Record as an 'add' override - the trigger will handle creating asset_workflow_progress
      const { error } = await supabase
        .from('workflow_universe_overrides')
        .upsert({
          workflow_id: workflowId,
          asset_id: assetId,
          override_type: 'add',
          created_by: user.id
        }, {
          onConflict: 'workflow_id,asset_id'
        })

      if (error) throw error
      return { assetId, workflowId }
    },
    onMutate: async ({ assetId, workflowId }) => {
      // Cancel any outgoing refetches
      await queryClient.cancelQueries({ queryKey: ['asset-workflow-progress-all'] })

      // Get the workflow info from availableWorkflows
      const workflow = availableWorkflows.find(w => w.id === workflowId)
      if (!workflow) return

      // Snapshot previous value
      const previousData = queryClient.getQueryData(['asset-workflow-progress-all'])

      // Optimistically update assetWorkflowProgress
      queryClient.setQueryData(['asset-workflow-progress-all'], (old: any[] = []) => {
        return [...old, {
          asset_id: assetId,
          workflow_id: workflowId,
          is_started: true,
          is_completed: false,
          workflows: { id: workflow.id, name: workflow.name, color: workflow.color || '#6366f1', archived: false, deleted: false }
        }]
      })

      return { previousData }
    },
    onError: (err, variables, context) => {
      if (context?.previousData) {
        queryClient.setQueryData(['asset-workflow-progress-all'], context.previousData)
      }
      console.error('Error joining workflow:', err)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['asset-workflow-progress-all'] })
      setWorkflowPopover(null)
    }
  })

  // Note editing helper functions
  const cancelNoteEdit = useCallback(() => {
    setEditingNoteId(null)
    setEditingNoteValue('')
  }, [])

  const saveNote = useCallback((assetId: string) => {
    quickEditMutation.mutate({ assetId, field: 'quick_note', value: editingNoteValue })
    setEditingNoteId(null)
    setEditingNoteValue('')
  }, [editingNoteValue, quickEditMutation])

  // List note editing helpers (saves to asset_list_items.notes via parent callback)
  const startEditingListNote = useCallback((rowId: string, currentNote: string) => {
    setEditingListNoteRowId(rowId)
    setEditingListNoteValue(currentNote || '')
  }, [])

  const cancelListNoteEdit = useCallback(() => {
    setEditingListNoteRowId(null)
    setEditingListNoteValue('')
  }, [])

  const saveListNote = useCallback((rowId: string) => {
    if (onUpdateListNote) {
      onUpdateListNote(rowId, editingListNoteValue)
    }
    setEditingListNoteRowId(null)
    setEditingListNoteValue('')
  }, [editingListNoteValue, onUpdateListNote])

  // Kanban drag handlers
  const handleKanbanDragStart = useCallback((assetId: string) => setDraggedAsset(assetId), [])
  const handleKanbanDragOver = useCallback((e: React.DragEvent) => e.preventDefault(), [])
  const handleKanbanDrop = useCallback((targetKey: string) => {
    if (!draggedAsset) { setDraggedAsset(null); return }
    if (activeKanbanBoardId) {
      if (targetKey === 'unassigned') {
        onRemoveFromKanbanLane?.(draggedAsset)
      } else {
        onAssignToKanbanLane?.(targetKey, draggedAsset)
      }
    } else if (kanbanOrganization === 'priority') {
      quickEditMutation.mutate({ assetId: draggedAsset, field: 'priority', value: targetKey })
    }
    setDraggedAsset(null)
  }, [draggedAsset, activeKanbanBoardId, kanbanOrganization, quickEditMutation, onAssignToKanbanLane, onRemoveFromKanbanLane])

  const canDragKanban = kanbanOrganization === 'priority' || !!activeKanbanBoardId

  // Row drag-reorder. `canDragRows` / `dragHandleWidth` are declared above
  // `visibleColumns`, which needs them to know how much width the columns may
  // actually spend.
  const handleRowDragStart = useCallback((e: React.DragEvent, rowIndex: number) => {
    setDragRowIndex(rowIndex)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', String(rowIndex))
  }, [])

  const handleRowDragOver = useCallback((e: React.DragEvent, rowIndex: number) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    // Determine if drop should be above or below this row
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const midY = rect.top + rect.height / 2
    const targetIdx = e.clientY < midY ? rowIndex : rowIndex + 1
    setDropTargetIndex(targetIdx)
  }, [])

  const handleRowDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    if (dragRowIndex !== null && dropTargetIndex !== null && onReorderItem) {
      const adjustedTarget = dropTargetIndex > dragRowIndex ? dropTargetIndex - 1 : dropTargetIndex
      if (adjustedTarget !== dragRowIndex) {
        onReorderItem(dragRowIndex, adjustedTarget)
      }
    }
    setDragRowIndex(null)
    setDropTargetIndex(null)
  }, [dragRowIndex, dropTargetIndex, onReorderItem])

  const handleRowDragEnd = useCallback(() => {
    setDragRowIndex(null)
    setDropTargetIndex(null)
  }, [])

  // Group drag-and-drop (move assets between custom groups)
  const canDragGroupedRows = groupBy === 'listGroup' && !!onMoveItemToGroup

  const handleGroupedRowDragStart = useCallback((e: React.DragEvent, assetId: string, symbol: string, sourceGroupKey: string) => {
    setDragGroupAssetId(assetId)
    setDragGroupSourceKey(sourceGroupKey)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', assetId)
    // Compact drag ghost pill
    const ghost = document.createElement('div')
    ghost.textContent = symbol
    ghost.style.cssText = 'position:fixed;top:-100px;left:-100px;padding:4px 12px;background:#3b82f6;color:#fff;border-radius:6px;font-size:13px;font-weight:600;font-family:system-ui;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.18);'
    document.body.appendChild(ghost)
    e.dataTransfer.setDragImage(ghost, ghost.offsetWidth / 2, ghost.offsetHeight / 2)
    requestAnimationFrame(() => document.body.removeChild(ghost))
  }, [])

  const handleGroupedDragOver = useCallback((e: React.DragEvent, groupKey: string) => {
    if (!dragGroupAssetId) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (dropTargetGroupId !== groupKey) {
      setDropTargetGroupId(groupKey)
      // Auto-expand collapsed groups after a short hover
      if (collapsedGroups.has(groupKey)) {
        if (dragExpandTimerRef.current) clearTimeout(dragExpandTimerRef.current)
        dragExpandTimerRef.current = setTimeout(() => {
          setCollapsedGroups(prev => {
            const next = new Set(prev)
            next.delete(groupKey)
            return next
          })
        }, 400)
      }
    }
  }, [dragGroupAssetId, dropTargetGroupId, collapsedGroups])

  const handleGroupedDragLeave = useCallback((e: React.DragEvent) => {
    // Only clear if truly leaving the group container (not entering a child)
    const related = e.relatedTarget as HTMLElement | null
    if (!related || !e.currentTarget.contains(related)) {
      setDropTargetGroupId(null)
      if (dragExpandTimerRef.current) { clearTimeout(dragExpandTimerRef.current); dragExpandTimerRef.current = null }
    }
  }, [])

  const handleGroupedDrop = useCallback((e: React.DragEvent, groupKey: string) => {
    e.preventDefault()
    if (dragGroupAssetId && onMoveItemToGroup && groupKey !== dragGroupSourceKey) {
      onMoveItemToGroup(dragGroupAssetId, groupKey === '__ungrouped__' ? null : groupKey)
    }
    setDragGroupAssetId(null)
    setDragGroupSourceKey(null)
    setDropTargetGroupId(null)
    if (dragExpandTimerRef.current) { clearTimeout(dragExpandTimerRef.current); dragExpandTimerRef.current = null }
  }, [dragGroupAssetId, dragGroupSourceKey, onMoveItemToGroup])

  const handleGroupedRowDragEnd = useCallback(() => {
    setDragGroupAssetId(null)
    setDragGroupSourceKey(null)
    setDropTargetGroupId(null)
    if (dragExpandTimerRef.current) { clearTimeout(dragExpandTimerRef.current); dragExpandTimerRef.current = null }
  }, [])

  // Close dropdowns on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (groupByMenuRef.current && !groupByMenuRef.current.contains(e.target as Node)) setShowGroupByMenu(false)
      if (filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) setShowFilterMenu(false)
      // Close column context menu if clicking outside
      if (columnContextMenu) {
        const target = e.target as HTMLElement
        if (!target.closest('.column-context-menu')) {
          setColumnContextMenu(null)
        }
      }
      // Close table filter dropdown if clicking outside
      if (activeTableFilter) {
        const target = e.target as HTMLElement
        if (!target.closest('.table-filter-dropdown')) {
          setActiveTableFilter(null)
        }
      }
      // Close workflow popover if clicking outside
      if (workflowPopover) {
        const target = e.target as HTMLElement
        if (!target.closest('.workflow-popover')) {
          setWorkflowPopover(null)
        }
      }
      // Close row context menu if clicking outside
      if (rowContextMenu) {
        const target = e.target as HTMLElement
        if (!target.closest('.row-context-menu')) {
          setRowContextMenu(null)
        }
      }
      // Close add column dropdown if clicking outside (handled by portal click handler)
      if (addColumnDropdown) {
        const target = e.target as HTMLElement
        if (!target.closest('.add-column-dropdown') && !target.closest('[data-add-column-btn]')) {
          setAddColumnDropdown(null)
          setAddColumnSearch('')
        }
      }
      // Close priority column picker if clicking outside
      if (priorityColumnPicker) {
        const target = e.target as HTMLElement
        if (!target.closest('.priority-column-picker')) {
          setPriorityColumnPicker(null)
          setPriorityColumnPickerSearch('')
        }
      }
      // Close priority source selector if clicking outside
      if (prioritySourceSelector) {
        const target = e.target as HTMLElement
        if (!target.closest('.priority-source-selector')) {
          setPrioritySourceSelector(null)
          setPrioritySourceSearch('')
        }
      }
      // Close group kebab menu if clicking outside
      if (groupKebabMenu) {
        const target = e.target as HTMLElement
        if (!target.closest('.group-kebab-menu')) {
          setGroupKebabMenu(null)
        }
      }
    }
    if (showFilterMenu || showGroupByMenu || columnContextMenu || activeTableFilter || workflowPopover || rowContextMenu || addColumnDropdown || priorityColumnPicker || prioritySourceSelector || groupKebabMenu) document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [showFilterMenu, showGroupByMenu, columnContextMenu, activeTableFilter, workflowPopover, rowContextMenu, addColumnDropdown, priorityColumnPicker, prioritySourceSelector, groupKebabMenu])

  // Render metric detail expansion panel
  // Render metric detail expansion panel — delegates to AssetDetailCarousel,
  // which handles column-specific landing + peek-ahead navigation between panels.
  const renderMetricDetail = useCallback((asset: any, columnId: string, quote: any, coverage: any[], workflows: any[]) => {
    return (
      <AssetDetailCarousel
        asset={asset}
        columnId={columnId}
        quote={quote}
        coverage={coverage}
        workflows={workflows}
        /*
         * The same blank tab "Open full case" produced on Lists.
         *
         * `onAssetSelect(asset)` hands the shell a raw row, which has no
         * `type` and no `title`, so it opens a tab it cannot render.
         * `handleAssetClick` already builds the descriptor the shell expects
         * and sits twenty lines up -- this path simply never used it.
         */
        onOpenAsset={onAssetSelect ? () => handleAssetClick(asset) : undefined}
      />
    )
  }, [onAssetSelect, handleAssetClick])

  // Quick action buttons rendered at the bottom of expanded rows
  const renderExpandedActions = useCallback((asset: any) => (
    <div className="mt-3 pt-3 border-t border-gray-100 flex items-center justify-end gap-3 dark:border-gray-800">
      <button
        onClick={() => handleAssetClick(asset)}
        className="text-xs text-blue-600 hover:text-blue-700 font-medium flex items-center gap-1"
      >
        Open Asset
        <ChevronRight className="w-3 h-3" />
      </button>
      {onCreateTradeIdea && (
        <button
          onClick={() => onCreateTradeIdea(asset.id)}
          className="text-xs text-gray-600 hover:text-gray-800 font-medium flex items-center gap-1 px-2 py-1 bg-gray-100 hover:bg-gray-200 rounded transition-colors dark:text-gray-400 dark:bg-gray-800"
        >
          <Tag className="w-3 h-3" />
          Create Trade Idea
        </button>
      )}
    </div>
  ), [handleAssetClick, onCreateTradeIdea])

  // Column resizing handlers
  const handleResizeStart = useCallback((e: React.MouseEvent, columnId: string, currentWidth: number) => {
    e.preventDefault()
    e.stopPropagation()
    setResizingColumn(columnId)
    setResizeStartX(e.clientX)
    setResizeStartWidth(currentWidth)
  }, [])

  useEffect(() => {
    if (!resizingColumn) return

    const widthScale = densityConfig.widthScale
    const handleMouseMove = (e: MouseEvent) => {
      const diff = e.clientX - resizeStartX
      const newScaledWidth = Math.max(50 * widthScale, resizeStartWidth + diff)
      // Store unscaled width so it can be properly rescaled when density changes
      const newBaseWidth = Math.round(newScaledWidth / widthScale)
      setColumns(prev => prev.map(col => col.id === resizingColumn ? { ...col, width: newBaseWidth } : col))
    }

    const handleMouseUp = () => {
      setResizingColumn(null)
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
    }
  }, [resizingColumn, resizeStartX, resizeStartWidth, densityConfig.widthScale])

  // Reset column widths
  const resetColumnWidths = useCallback(() => {
    setColumns(prev => prev.map(col => {
      const defaultCol = baseColumns.find(d => d.id === col.id)
      return defaultCol ? { ...col, width: defaultCol.width } : col
    }))
  }, [baseColumns])

  // Kanban columns
  const kanbanColumns = useMemo(() => {
    // Custom board view — build columns from board lanes
    if (activeKanbanBoardId && kanbanBoardLanes) {
      const laneItemMap = new Map((kanbanBoardLaneItems || []).map(i => [i.asset_list_item_id, i.lane_id]))
      return [
        {
          key: 'unassigned',
          label: 'Unassigned',
          color: 'bg-gray-100 text-gray-600 dark:text-gray-400 dark:bg-gray-800',
          assets: filteredAssets.filter(a => !laneItemMap.has(a._rowId))
        },
        ...kanbanBoardLanes
          .sort((a, b) => a.sort_order - b.sort_order)
          .map(lane => ({
            key: lane.id,
            label: lane.name,
            color: 'bg-opacity-20 text-gray-800 dark:text-gray-100',
            bgColor: lane.color,
            assets: filteredAssets.filter(a => laneItemMap.get(a._rowId) === lane.id)
          }))
      ]
    }

    // Preset views
    switch (kanbanOrganization) {
      case 'priority':
        return PRIORITY_OPTIONS.map(priority => {
          const config = PRIORITY_CONFIG[priority]
          return {
            key: priority, label: config.label, color: `${config.bg} text-white`,
            assets: filteredAssets.filter(a => (getUserPriority(a.id) || 'none') === priority)
          }
        })
      case 'stage':
        return Object.entries(PROCESS_STAGES).map(([key, stage]) => ({
          key, label: stage.label, color: stage.color,
          assets: filteredAssets.filter(a => a.process_stage === key)
        })).concat([{
          key: 'unassigned', label: 'No Stage', color: 'bg-gray-100 text-gray-600 dark:text-gray-400 dark:bg-gray-800',
          assets: filteredAssets.filter(a => !a.process_stage)
        }])
      default:
        return []
    }
  }, [kanbanOrganization, filteredAssets, activeKanbanBoardId, kanbanBoardLanes, kanbanBoardLaneItems])

  // ============================================================================
  // Render
  // ============================================================================

  return (
    <div className={clsx(
      fillHeight ? 'h-full flex flex-col' : 'space-y-4'
    )}>
      {/* Toolbar */}
      {!hideToolbar && (
      /*
       * `pb-1.5`, not `pb-3`.
       *
       * This row sits under another band of controls and above the column
       * headers, so the reader crossed roughly 130px of chrome before seeing
       * a single security. Halving the gap here, with the density segmented
       * control collapsed into one menu button, gives the data back the space
       * without moving any control out of reach.
       */
      <div className={clsx('flex items-center gap-2.5 pb-1.5', fillHeight && 'flex-shrink-0')}>
        {/* Left: Search */}
        <div className="relative w-56">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder="Search... (press /)"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-8 pr-8 py-1.5 text-sm border border-gray-200 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-gray-50/50 dark:border-gray-700"
          />
          {searchQuery && (
            <button onClick={() => setSearchQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Add Group — inline in toolbar for listGroup mode */}
        {viewMode === 'table' && groupBy === 'listGroup' && onCreateGroup && (
          showInlineNewGroup ? (
            <div className="flex items-center gap-1.5">
              <div className="relative flex-shrink-0">
                <button
                  onClick={() => setShowInlineColorPicker(!showInlineColorPicker)}
                  className="w-4 h-4 rounded-full border border-gray-300 hover:border-gray-400 transition-colors dark:border-gray-600"
                  style={{ backgroundColor: inlineNewGroupColor }}
                  title="Pick color"
                />
                {showInlineColorPicker && (
                  <div className="absolute left-0 top-full mt-1 bg-white rounded-lg shadow-lg border border-gray-200 p-1.5 z-50 flex gap-1 flex-wrap w-[120px] dark:border-gray-700 dark:bg-gray-800">
                    {['#6366f1', '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#6b7280'].map(color => (
                      <button
                        key={color}
                        onClick={() => { setInlineNewGroupColor(color); setShowInlineColorPicker(false) }}
                        className={clsx('w-4 h-4 rounded-full transition-transform hover:scale-110', inlineNewGroupColor === color && 'ring-2 ring-offset-1 ring-gray-400')}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>
                )}
              </div>
              <input
                ref={inlineNewGroupInputRef}
                type="text"
                value={inlineNewGroupName}
                onChange={(e) => setInlineNewGroupName(e.target.value)}
                placeholder="Group name..."
                className="w-32 px-2 py-1 text-xs border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 dark:border-gray-600"
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Enter' && inlineNewGroupName.trim()) {
                    e.preventDefault()
                    onCreateGroup({ name: inlineNewGroupName.trim(), color: inlineNewGroupColor })
                    setInlineNewGroupName('')
                    setShowInlineNewGroup(false)
                    setShowInlineColorPicker(false)
                  }
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setInlineNewGroupName('')
                    setShowInlineNewGroup(false)
                    setShowInlineColorPicker(false)
                  }
                }}
              />
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  if (inlineNewGroupName.trim()) {
                    onCreateGroup({ name: inlineNewGroupName.trim(), color: inlineNewGroupColor })
                    setInlineNewGroupName('')
                    setShowInlineNewGroup(false)
                    setShowInlineColorPicker(false)
                  }
                }}
                disabled={!inlineNewGroupName.trim()}
                className="p-0.5 rounded text-green-600 hover:bg-green-50 disabled:text-gray-300 transition-colors"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={(e) => { e.stopPropagation(); setInlineNewGroupName(''); setShowInlineNewGroup(false); setShowInlineColorPicker(false) }}
                className="p-0.5 rounded text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors dark:hover:text-gray-300 dark:hover:bg-gray-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              onClick={(e) => {
                e.stopPropagation()
                setShowInlineNewGroup(true)
                setInlineNewGroupName('')
                setInlineNewGroupColor('#6366f1')
                setTimeout(() => inlineNewGroupInputRef.current?.focus(), 50)
              }}
              className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-md transition-colors dark:hover:text-gray-200 dark:hover:bg-gray-700 dark:text-gray-400"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              Add Group
            </button>
          )
        )}

        {/* Center spacer */}
        <div className="flex-1" />

        {/* Right side controls */}
        <div className="flex items-center gap-1">
          {/* Density toggle (table mode only) */}
          {viewMode === 'table' && !isMobileViewport && <DensityToggle />}

          {/* Divider */}
          {viewMode === 'table' && <div className="h-4 w-px bg-gray-200 mx-1" />}

          {/* Filter — the toolbar's door onto the filters that already existed */}
          {showFilterControl && viewMode === 'table' && (
            <div className="relative" ref={filterMenuRef}>
              <button
                onClick={() => setShowFilterMenu(!showFilterMenu)}
                className={clsx(
                  'flex items-center gap-1.5 px-2 py-1.5 rounded-md transition-colors text-xs font-medium',
                  activeFilterCount > 0
                    ? 'text-blue-600 bg-blue-50 dark:bg-blue-500/10'
                    : 'text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:text-gray-300 dark:hover:bg-gray-800',
                )}
                title="Filter"
              >
                <Filter className="w-4 h-4" />
                {activeFilterCount > 0 && <span>{activeFilterCount}</span>}
              </button>
              {showFilterMenu && (
                <div className="absolute right-0 top-full mt-1 w-56 max-h-80 overflow-y-auto bg-white rounded-lg shadow-lg border border-gray-200 z-50 py-1 dark:border-gray-700 dark:bg-gray-900">
                  {[
                    { key: 'Priority', options: PRIORITY_OPTIONS as readonly string[], selected: selectedPriorities, toggle: togglePriority, label: (v: string) => (PRIORITY_CONFIG as Record<string, { label?: string }>)[v]?.label ?? v },
                    { key: 'Sector', options: sectors as readonly string[], selected: selectedSectors, toggle: toggleSector, label: (v: string) => v },
                    { key: 'Coverage', options: Object.keys(PROCESS_STAGES), selected: selectedStages, toggle: toggleStage, label: (v: string) => (PROCESS_STAGES as Record<string, { label?: string }>)[v]?.label ?? v },
                  /* A section with nothing in it is a heading over a void. On an
                     organisation whose assets carry no sector, "Sector" with no
                     options reads like a broken control rather than an empty one. */
                  ].filter(g => g.options.length > 0).map(group => (
                    <div key={group.key}>
                      <div className="px-3 pt-2 pb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-gray-400 dark:text-gray-600">
                        {group.key}
                      </div>
                      {group.options.map(value => (
                        <button
                          key={value}
                          onClick={() => group.toggle(value)}
                          className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-800"
                        >
                          <span className={clsx(
                            'w-3.5 h-3.5 rounded border-2 flex items-center justify-center flex-none',
                            group.selected.includes(value)
                              ? 'bg-blue-600 border-blue-600'
                              : 'border-gray-300 dark:border-gray-600',
                          )}>
                            {group.selected.includes(value) && <Check className="w-2.5 h-2.5 text-white" />}
                          </span>
                          <span className="truncate">{group.label(value)}</span>
                        </button>
                      ))}
                    </div>
                  ))}
                  {activeFilterCount > 0 && (
                    <>
                      <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
                      <button
                        onClick={() => { clearAllFilters(); setShowFilterMenu(false) }}
                        className="w-full px-3 py-1.5 text-left text-sm text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
                      >
                        Clear all filters
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Group by */}
          {viewMode === 'table' && (
            <div className="relative" ref={groupByMenuRef}>
              <button
                onClick={() => setShowGroupByMenu(!showGroupByMenu)}
                className={clsx(
                  'flex items-center gap-1.5 px-2 py-1.5 rounded-md transition-colors text-xs font-medium',
                  groupBy !== 'none' ? 'text-purple-600 bg-purple-50' : 'text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:text-gray-300 dark:hover:bg-gray-700'
                )}
                title="Group by"
              >
                <Layers className="w-4 h-4" />
                {groupBy !== 'none' && (
                  <span>
                    {[
                      ...GROUP_BY_OPTIONS,
                      ...(listGroupData ? [{ value: 'listGroup' as GroupByOption, label: 'By Custom', icon: FolderTree }] : []),
                      ...(listStatusData ? [{ value: 'status' as GroupByOption, label: 'By Status', icon: CircleDot }] : []),
                      ...(listId ? [{ value: 'contributor' as GroupByOption, label: 'By Contributor', icon: Users }] : []),
                    ].find(o => o.value === groupBy)?.label || ''}
                  </span>
                )}
              </button>
              {showGroupByMenu && (
                <div className="absolute right-0 top-full mt-1 w-44 bg-white rounded-lg shadow-lg border border-gray-200 z-50 py-1 dark:border-gray-700 dark:bg-gray-800">
                  {[
                    ...GROUP_BY_OPTIONS,
                    ...(listGroupData ? [{ value: 'listGroup' as GroupByOption, label: 'By Custom', icon: FolderTree }] : []),
                    ...(listId ? [{ value: 'contributor' as GroupByOption, label: 'By Contributor', icon: Users }] : []),
                  ].map(option => (
                    <button key={option.value}
                      onClick={() => { setGroupBy(option.value); setShowGroupByMenu(false); setCollapsedGroups(new Set()) }}
                      className={clsx('w-full px-3 py-1.5 text-left text-sm flex items-center gap-2 hover:bg-gray-50 dark:hover:bg-gray-800',
                        groupBy === option.value && 'bg-purple-50 text-purple-700'
                      )}
                    >
                      <option.icon className="w-3.5 h-3.5" />
                      {option.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Manual order toggle (when drag-reorder is available) */}
          {viewMode === 'table' && onReorderItem && groupBy === 'none' && (
            sortBy === null ? (
              <button
                onClick={() => setSortBy('updated_at')}
                className="flex items-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium text-blue-600 bg-blue-50 transition-colors"
                title="Exit manual order (restore sort)"
              >
                <GripVertical className="w-3.5 h-3.5" />
                <span>Manual</span>
                <X className="w-3 h-3 ml-0.5" />
              </button>
            ) : (
              <button
                onClick={() => setSortBy(null)}
                className="flex items-center gap-1 px-2 py-1.5 rounded-md text-xs font-medium text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors dark:hover:text-gray-300 dark:hover:bg-gray-700"
                title="Clear sort to enable drag reorder"
              >
                <GripVertical className="w-3.5 h-3.5" />
                <span>Manual</span>
              </button>
            )
          )}

          {/* Column settings */}
          {viewMode === 'table' && (
            <button
              onClick={() => { setDraftColumns(columns.map(c => ({ ...c }))); setShowColumnSettings(true) }}
              className={clsx(
                'p-1.5 rounded-md transition-colors',
                'text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:text-gray-300 dark:hover:bg-gray-700'
              )}
              title="Column settings"
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>
          )}

          {/*
            * The Select button is gone.
            *
            * It was a mode switch into bulk management: click Select, the
            * checkbox column appears, pick rows, click Cancel to leave. The
            * column is now permanent, so the button had nothing left to turn
            * on — and an always-pressed toggle beside five other unlabelled
            * icons is worse than no control at all.
            *
            * Clearing a selection moved to the bulk toolbar, which is where
            * the selection count already is and the only place the action is
            * meaningful.
            */}

          {/* Divider */}
          <div className="h-4 w-px bg-gray-200 mx-1" />

          {/* View mode toggle */}
          {!hideViewModes && (
            <div className="flex items-center bg-gray-100 rounded-md p-0.5 dark:bg-gray-800">
              <button onClick={() => setViewMode('table')} className={clsx('p-1 rounded', viewMode === 'table' ? 'bg-white shadow-sm text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-500 dark:text-gray-400')} title="Table view">
                <Table2 className="w-3.5 h-3.5" />
              </button>
              <button onClick={() => setViewMode('kanban')} className={clsx('p-1 rounded', viewMode === 'kanban' ? 'bg-white shadow-sm text-gray-900 dark:text-white dark:bg-gray-800' : 'text-gray-500 dark:text-gray-400')} title="Kanban view">
                <Columns3 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

      {/*
        * ── The selection bar sits IN this row, not above the table ───────
        *
        * It used to be a block between the filter chips and the table with
        * `mb-2`, so making a selection inserted a band of chrome and pushed
        * every security down — the table moved under the reader's cursor at
        * the exact moment they were working in it, and moved back when they
        * cleared.
        *
        * Now it is the last child of the control row the search lives in,
        * pushed right with `ml-auto`. The row already exists and already has
        * its height, so selecting changes nothing about where the table
        * starts. The filter chips and the external filter slot moved below
        * the row's close to make room for it; they are unchanged otherwise.
        */}
      {/* Selection Actions - compact */}
      {!hideToolbar && selectionMode && selectedAssetIds.size > 0 && (() => {
        /*
         * A bulk action operates on what the reader can SEE.
         *
         * `selectAllFiltered` already scopes selection to the filtered rows,
         * but nothing re-checked the set afterwards -- so selecting rows and
         * THEN narrowing the filter left them selected, counted and acted on
         * while invisible. "3 selected" over a table showing one row, and a
         * destructive verb that reached all three. The selection is not
         * discarded (the reader may be about to widen the filter again); it
         * is intersected with the visible rows at the moment of action, and
         * the part that is out of view is stated rather than silently
         * included.
         */
        const visibleIds = new Set(filteredAssets.map(a => a.id))
        const selectedArr = Array.from(selectedAssetIds).filter(id => visibleIds.has(id))
        const hiddenCount = selectedAssetIds.size - selectedArr.length
        // For row-specific removal checks, resolve selected asset IDs to their rows
        const removableCount = canRemoveRow
          ? assets.filter(a => selectedArr.includes(a.id) && canRemoveRow(a._rowId || a.id)).length
          : selectedArr.length
        const hasExclusions = canRemoveRow && removableCount < selectedArr.length

        if (selectedArr.length === 0) {
          return (
            <div className="ml-auto flex flex-shrink-0 items-center gap-2 px-2.5 py-1 bg-blue-50 border border-blue-100 rounded-md">
              <span className="whitespace-nowrap text-xs font-medium text-blue-700">
                {hiddenCount} selected, none of them visible under this filter
              </span>
              <button
                onClick={clearSelection}
                className="text-xs text-blue-700 hover:text-blue-900 font-medium ml-2"
              >
                Clear
              </button>
            </div>
          )
        }

        return (
          <div className="ml-auto flex flex-shrink-0 items-center gap-2 px-2.5 py-1 bg-blue-50 border border-blue-100 rounded-md">
            <span className="whitespace-nowrap text-xs font-medium text-blue-700">
              {selectedArr.length} selected
              {hiddenCount > 0 && (
                <span className="text-blue-500 font-normal">
                  {` \u00B7 ${hiddenCount} hidden by the filter, not included`}
                </span>
              )}
              {hasExclusions && (
                <span className="text-blue-500 font-normal">{` \u00B7 ${removableCount} removable`}</span>
              )}
            </span>
            {/* Reversible verbs first. */}
            {extraBulkActions?.map(a => (
              <button
                key={a.key}
                onClick={() => a.onClick(selectedArr)}
                className="text-xs text-blue-700 hover:text-blue-900 font-medium flex items-center gap-1"
              >
                {a.icon}
                {a.label}
              </button>
            ))}
            {onBulkAction && removableCount > 0 && (
              <button
                onClick={() => onBulkAction(selectedArr)}
                /* Red, because it is the one action here that destroys
                   something. It used to look exactly like the others. */
                className="text-xs text-red-600 hover:text-red-800 font-medium"
              >
                {bulkActionLabel}
              </button>
            )}
            {/* Create Trade Idea (bulk) */}
            {onCreateTradeIdea && (
              <button
                onClick={() => onCreateTradeIdea(selectedArr[0])}
                className="text-xs text-blue-700 hover:text-blue-900 font-medium flex items-center gap-1"
              >
                <Tag className="w-3.5 h-3.5" />
                Trade Idea{selectedArr.length > 1 ? ` (${selectedArr.length})` : ''}
              </button>
            )}
            {/* Move to Group (bulk) */}
            {listGroupData && onMoveItemToGroup && (
              <div className="relative group/bulkmove">
                <button className="text-xs text-blue-700 hover:text-blue-900 font-medium flex items-center gap-1">
                  <FolderOpen className="w-3.5 h-3.5" />
                  Move to Group
                </button>
                <div className="absolute left-0 top-full mt-1 w-40 bg-white rounded-lg shadow-xl border border-gray-200 py-1 hidden group-hover/bulkmove:block z-50 dark:border-gray-700 dark:bg-gray-800">
                  <button
                    onClick={() => { selectedArr.forEach(id => onMoveItemToGroup(id, null)); clearSelection() }}
                    className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 text-gray-600 dark:hover:bg-gray-700 dark:text-gray-400"
                  >
                    No Group
                  </button>
                  {listGroupData.map(g => (
                    <button
                      key={g.id}
                      onClick={() => { selectedArr.forEach(id => onMoveItemToGroup(id, g.id)); clearSelection() }}
                      className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
                    >
                      {g.color && <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: g.color }} />}
                      <span className="truncate">{g.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <button onClick={clearSelection} className="text-xs text-blue-600 hover:text-blue-800 ml-2">
              Clear
            </button>
          </div>
        )
      })()}
      </div>
      )}

      {/* Active Filters - compact */}
      {!hideToolbar && activeFilters.length > 0 && (
        <div className="flex items-center gap-1.5 pb-2 flex-wrap">
          {activeFilters.map((filter, idx) => (
            <span key={`${filter.type}-${filter.value}-${idx}`} className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-50 text-blue-700 text-xs rounded-full">
              {filter.label}
              <button onClick={() => removeFilter(filter.type, filter.value)} className="hover:text-blue-900"><X className="w-3 h-3" /></button>
            </span>
          ))}
          <button onClick={clearAllFilters} className="text-xs text-gray-500 hover:text-gray-700 ml-1 dark:hover:text-gray-200 dark:text-gray-400">Clear</button>
        </div>
      )}

      {/* External filter slot (list-scoped filter chips etc.) */}
      {!hideToolbar && filterBarSlot && (
        <div className="pb-2">
          {filterBarSlot}
        </div>
      )}

      {/* Content */}
      {isLoading ? (
        <Card padding="none" className={fillHeight ? 'flex-1 flex items-center justify-center' : ''}>
          {fillHeight ? (
            <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600" />
          ) : (
            <div className="p-6"><ListSkeleton count={5} /></div>
          )}
        </Card>
      ) : filteredAssets.length > 0 ? (
        <>
          {/* TABLE VIEW */}
          {viewMode === 'table' && groupBy === 'none' && (
            <Card padding="none" className={clsx('overflow-hidden pro-table', fillHeight && 'flex-1 min-h-0 flex flex-col', `density-${density}`)}>
              <div ref={attachTableContainer} className={clsx('pro-table-container overflow-auto', fillHeight && 'flex-1')}>
                {/* Header */}
                <div className="pro-table-header" style={{ minWidth: totalTableWidth + (canDragRows ? dragHandleWidth : 0) + (hiddenColumns.length > 0 ? 40 : 0) }}>
                  <div className="flex items-center">
                    {/* Drag handle spacer in header */}
                    {canDragRows && (
                      <div className="flex-shrink-0" style={{ width: dragHandleWidth }} />
                    )}
                    {visibleColumns.map((col, colIndex) => {
                      if (col.id === 'select' && !selectionMode) return null
                      const isPinned = col.pinned || col.id === 'select' // Select column is always "pinned" to left
                      // Calculate left offset: sum of all columns before this one that are pinned (or select)
                      const leftOffset = isPinned
                        ? visibleColumns.slice(0, colIndex).filter(c => (c.pinned || c.id === 'select') && (c.id !== 'select' || selectionMode)).reduce((sum, c) => sum + c.width, 0)
                        : 0
                      const sortField = col.id === 'ticker' ? 'symbol' : col.id === 'companyName' ? 'company_name' : col.id === 'price' ? 'current_price' : col.id === 'updated' ? 'updated_at' : col.id
                      const isSorted = sortBy === sortField
                      const isDragOver = dragOverColumn === col.id && draggedColumn !== col.id
                      // Check if this is the last pinned column for shadow - find actual last pinned column by ID
                      const lastPinnedCol = [...visibleColumns].reverse().find(c =>
                        (c.pinned || c.id === 'select') && (c.id !== 'select' || selectionMode)
                      )
                      const isLastPinned = isPinned && col.id === lastPinnedCol?.id

                      return (
                        <div
                          key={col.id}
                          draggable={col.id !== 'select'}
                          onDragStart={(e) => {
                            if (col.id !== 'select') {
                              setDraggedColumn(col.id)
                              e.dataTransfer.effectAllowed = 'move'
                              // Set drag image
                              const dragEl = e.currentTarget.cloneNode(true) as HTMLElement
                              dragEl.style.opacity = '0.8'
                              dragEl.style.background = '#e0e7ff'
                              dragEl.style.borderRadius = '4px'
                              dragEl.style.padding = '8px 12px'
                              document.body.appendChild(dragEl)
                              e.dataTransfer.setDragImage(dragEl, 0, 0)
                              setTimeout(() => document.body.removeChild(dragEl), 0)
                            }
                          }}
                          onDragEnter={(e) => {
                            e.preventDefault()
                            if (draggedColumn && col.id !== 'select' && col.id !== draggedColumn) {
                              setDragOverColumn(col.id)
                            }
                          }}
                          onDragOver={(e) => {
                            e.preventDefault()
                            e.dataTransfer.dropEffect = 'move'
                          }}
                          onDragLeave={(e) => {
                            // Only clear if leaving to outside the element
                            const rect = e.currentTarget.getBoundingClientRect()
                            if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
                              if (dragOverColumn === col.id) {
                                setDragOverColumn(null)
                              }
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault()
                            if (draggedColumn && draggedColumn !== col.id && col.id !== 'select') {
                              reorderColumns(draggedColumn, col.id)
                            }
                            setDragOverColumn(null)
                          }}
                          onDragEnd={() => {
                            setDraggedColumn(null)
                            setDragOverColumn(null)
                          }}
                          className={clsx(
                            'pro-table-header-cell relative px-3 py-2.5 group transition-all duration-75',
                            /*
                             * The checkbox column centres its own glyph and
                             * takes no horizontal padding.
                             *
                             * It is 32px wide holding a 16px icon. The header
                             * was always `px-3` while the body cell takes
                             * `densityConfig.padding`, which is `px-4` at
                             * comfortable density — so the two checkboxes sat
                             * 4px apart, and the body's 32px of padding inside
                             * a 32px column pushed the glyph out of its cell
                             * and over the row's colour pipe. Zero padding
                             * plus centring makes the column's own width the
                             * only thing positioning the glyph, which is the
                             * one measurement both rows share.
                             */
                            col.id === 'select' && '!px-0 flex items-center justify-center',
                            // The label follows its column, or the heading sits
                            // over empty space while the figures sit right.
                            col.align === 'right' && 'text-right [&>div]:justify-end [&>button]:justify-end',
                            isLastPinned && 'border-r-2 border-slate-200',
                            isSorted && 'sorted',
                            draggedColumn === col.id && 'opacity-40 scale-[0.98]'
                          )}
                          style={{
                            width: col.width,
                            minWidth: col.minWidth,
                            cursor: col.sortable ? 'pointer' : undefined,
                            background: isPinned ? 'linear-gradient(to bottom, #ffffff, #f8fafc)' : undefined
                          }}
                        >
                          {/* Drop indicator - clean vertical line */}
                          {isDragOver && (
                            <div className="absolute left-0 top-1 bottom-1 w-0.5 bg-blue-500 z-20" />
                          )}
                          {col.id === 'select' ? (
                            <button
                              onClick={() => isAllSelected ? clearSelection() : selectAllFiltered()}
                              className="p-0.5 rounded hover:bg-gray-100 transition-colors dark:hover:bg-gray-700"
                              title={isAllSelected ? 'Deselect all' : 'Select all'}
                            >
                              {isAllSelected ? (
                                <CheckSquare className="h-4 w-4 text-blue-600" />
                              ) : isSomeSelected ? (
                                <div className="relative">
                                  <Square className="h-4 w-4 text-gray-400" />
                                  <div className="absolute inset-0 flex items-center justify-center">
                                    <div className="w-2 h-0.5 bg-blue-600 rounded" />
                                  </div>
                                </div>
                              ) : (
                                <Square className="h-4 w-4 text-gray-400" />
                              )}
                            </button>
                          ) : (
                            <div
                              className="flex items-center w-full gap-1 min-w-0"
                              onDoubleClick={(e) => {
                                e.stopPropagation()
                                if (col.sortable) handleSort(sortField)
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault()
                                setColumnContextMenu({ columnId: col.id, x: e.clientX, y: e.clientY })
                              }}
                            >
                              {/* Column Label */}
                              <span className="flex items-center gap-1 flex-1 min-w-0 select-none">
                                <span className={clsx('truncate', col.pinned && 'text-blue-600 font-medium')}>{col.label}</span>
                              </span>

                              {/* Sort indicator - only visible when sorted */}
                              {col.sortable && sortBy === sortField && (
                                <span className="flex-shrink-0">
                                  {sortOrder === 'asc' ? <ChevronUp className="h-3 w-3 text-blue-600" /> : <ChevronDown className="h-3 w-3 text-blue-600" />}
                                </span>
                              )}

                              {/* Filter indicator - only visible when filter is active */}
                              {['priority', 'sector', 'coverage', 'workflows'].includes(col.id) && (
                                ((col.id === 'priority' && selectedPriorities.length > 0) ||
                                 (col.id === 'sector' && selectedSectors.length > 0) ||
                                 (col.id === 'coverage' && selectedStages.length > 0)) && (
                                  <span className="flex-shrink-0 text-blue-600">
                                    <Filter className="w-3 h-3" />
                                  </span>
                                )
                              )}

                            </div>
                          )}

                          {/* Resize handle */}
                          {col.id !== 'select' && (
                            <div
                              className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-blue-400 group-hover:bg-gray-300 transition-colors"
                              onMouseDown={(e) => handleResizeStart(e, col.id, col.width)}
                            />
                          )}
                        </div>
                      )
                    })}

                  </div>
                </div>

                {/* Add Column Dropdown - rendered via portal */}
                {addColumnDropdown && createPortal(
                  <div
                    className="fixed w-56 bg-white rounded-lg shadow-xl border border-gray-200 z-[9999] overflow-hidden animate-in fade-in zoom-in-95 duration-100 add-column-dropdown dark:border-gray-700 dark:bg-gray-800"
                    style={{ left: addColumnDropdown.x, top: addColumnDropdown.y }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Search Input */}
                    <div className="p-2 border-b border-gray-100 dark:border-gray-800">
                      <input
                        type="text"
                        autoFocus
                        value={addColumnSearch}
                        onChange={(e) => setAddColumnSearch(e.target.value)}
                        placeholder="Search columns..."
                        className="w-full px-2.5 py-1.5 text-sm border border-gray-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 dark:border-gray-700"
                      />
                    </div>

                    {/* Column List */}
                    <div className="max-h-64 overflow-y-auto p-1">
                      {hiddenColumns
                        .filter(col =>
                          !addColumnSearch ||
                          col.label.toLowerCase().includes(addColumnSearch.toLowerCase())
                        )
                        .map(col => (
                          <button
                            key={col.id}
                            onClick={() => {
                              toggleColumnVisibility(col.id)
                              setAddColumnDropdown(null)
                              setAddColumnSearch('')
                            }}
                            className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 rounded-md flex items-center gap-2 text-gray-700 dark:hover:bg-gray-700 dark:text-gray-300"
                          >
                            <Plus className="w-3.5 h-3.5 text-gray-400" />
                            {col.label}
                          </button>
                        ))
                      }
                      {hiddenColumns.filter(col =>
                        !addColumnSearch ||
                        col.label.toLowerCase().includes(addColumnSearch.toLowerCase())
                      ).length === 0 && (
                        <div className="px-3 py-4 text-center text-sm text-gray-500 dark:text-gray-400">
                          {addColumnSearch ? 'No matching columns' : 'All columns visible'}
                        </div>
                      )}
                    </div>
                    {/* Special Column Buttons - at bottom */}
                    <div className="p-2 border-t border-gray-100 space-y-2 dark:border-gray-800">
                      {/* Add Priority Column Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          const dropdownPos = addColumnDropdown
                          setAddColumnDropdown(null)
                          setAddColumnSearch('')
                          setTimeout(() => {
                            setPriorityColumnPicker({
                              x: dropdownPos ? dropdownPos.x : window.innerWidth - 300,
                              y: dropdownPos ? dropdownPos.y : 100
                            })
                          }, 50)
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 bg-gradient-to-r from-orange-50 to-amber-50 hover:from-orange-100 hover:to-amber-100 rounded-lg border border-orange-100 transition-colors"
                      >
                        <Flag className="w-4 h-4 text-orange-500" />
                        <span className="text-sm font-medium text-orange-700">Add Priority Column</span>
                      </button>
                      {/* Add AI Column Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          // Position AI library dropdown at same location as add column dropdown
                          const dropdownPos = addColumnDropdown
                          setAddColumnDropdown(null)
                          setAddColumnSearch('')
                          setTimeout(() => {
                            setShowAIColumnLibrary({
                              x: dropdownPos ? Math.max(10, dropdownPos.x - 64) : Math.max(10, window.innerWidth - 340),
                              y: dropdownPos ? dropdownPos.y : 100
                            })
                          }, 50)
                        }}
                        className="w-full flex items-center gap-2 px-3 py-2 bg-gradient-to-r from-purple-50 to-indigo-50 hover:from-purple-100 hover:to-indigo-100 rounded-lg border border-purple-100 transition-colors"
                      >
                        <Sparkles className="w-4 h-4 text-purple-500" />
                        <span className="text-sm font-medium text-purple-700">Add AI Column</span>
                      </button>
                    </div>
                  </div>,
                  document.body
                )}

                {/* Column Context Menu - rendered via portal */}
                {columnContextMenu && createPortal(
                  <div
                    className="fixed w-52 bg-white rounded-lg shadow-xl border border-gray-200 z-[9999] overflow-hidden animate-in fade-in zoom-in-95 duration-100 column-context-menu dark:border-gray-700 dark:bg-gray-800"
                    style={{ left: columnContextMenu.x, top: columnContextMenu.y }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {(() => {
                      const col = allColumns.find(c => c.id === columnContextMenu.columnId)
                      if (!col) return null
                      const sortField = col.id === 'ticker' ? 'symbol' : col.id === 'companyName' ? 'company_name' : col.id === 'price' ? 'current_price' : col.id === 'updated' ? 'updated_at' : col.id
                      const isSorted = sortBy === sortField
                      const isTextColumn = ['thesis', 'bull_case', 'bear_case', 'base_case', 'where_different', 'risks_to_thesis', 'notes'].includes(col.id)
                      const isAIColumn = col.isCustomAI

                      return (
                        <>
                          {/* Sort Options */}
                          {col.sortable && (
                            <>
                              <button
                                onClick={() => {
                                  setSortBy(sortField)
                                  setSortOrder('asc')
                                  setColumnContextMenu(null)
                                }}
                                className={clsx(
                                  "w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700",
                                  isSorted && sortOrder === 'asc' && "bg-blue-50 text-blue-700"
                                )}
                              >
                                <ChevronUp className="w-4 h-4" />
                                Sort Ascending
                              </button>
                              <button
                                onClick={() => {
                                  setSortBy(sortField)
                                  setSortOrder('desc')
                                  setColumnContextMenu(null)
                                }}
                                className={clsx(
                                  "w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700",
                                  isSorted && sortOrder === 'desc' && "bg-blue-50 text-blue-700"
                                )}
                              >
                                <ChevronDown className="w-4 h-4" />
                                Sort Descending
                              </button>
                              <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
                            </>
                          )}

                          {/* Filter Option for filterable columns */}
                          {['priority', 'sector', 'coverage'].includes(col.id) && (
                            <>
                              <button
                                onClick={() => {
                                  setActiveTableFilter(col.id)
                                  setColumnContextMenu(null)
                                }}
                                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
                              >
                                <Filter className="w-4 h-4" />
                                Filter by {col.label}
                              </button>
                              <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
                            </>
                          )}

                          {/* Content Source for text columns */}
                          {isTextColumn && (
                            <>
                              <button
                                onClick={() => {
                                  setContentSourceSelector({
                                    columnId: col.id,
                                    columnLabel: col.label,
                                    position: { x: columnContextMenu.x, y: columnContextMenu.y },
                                    assetId: filteredAssets[0]?.id,
                                  })
                                  setColumnContextMenu(null)
                                }}
                                className={clsx(
                                  "w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700",
                                  hasCustomSource(col.id) && "text-purple-600"
                                )}
                              >
                                <Users className="w-4 h-4" />
                                Change Content Source
                                {hasCustomSource(col.id) && (
                                  <span className="ml-auto text-xs bg-purple-100 text-purple-600 px-1.5 py-0.5 rounded">
                                    Custom
                                  </span>
                                )}
                              </button>
                              <button
                                onClick={() => {
                                  toggleColumnWrap(col.id)
                                  setColumnContextMenu(null)
                                }}
                                className={clsx(
                                  "w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700",
                                  col.wrapText && "text-blue-600"
                                )}
                              >
                                <WrapText className="w-4 h-4" />
                                Wrap Text
                                {col.wrapText && (
                                  <Check className="w-4 h-4 ml-auto" />
                                )}
                              </button>
                              <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
                            </>
                          )}

                          {/* Priority Column - change source */}
                          {(col.id === 'priority' || col.id.startsWith('priority_') || col.prioritySource) && (
                            <>
                              <button
                                onClick={() => {
                                  // Open priority source selector for this column
                                  setPrioritySourceSelector({
                                    columnId: col.id,
                                    columnLabel: col.label,
                                    position: { x: columnContextMenu.x, y: columnContextMenu.y },
                                    currentSource: col.prioritySource || 'my',
                                    currentUserId: col.sourceUserId,
                                    currentUserName: col.sourceUserName,
                                  })
                                  setColumnContextMenu(null)
                                }}
                                className={clsx(
                                  "w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700",
                                  col.prioritySource && col.prioritySource !== 'my' && "text-purple-600"
                                )}
                              >
                                <Users className="w-4 h-4" />
                                Change Priority Source
                                {col.prioritySource && col.prioritySource !== 'my' && (
                                  <span className="ml-auto text-xs bg-purple-100 text-purple-600 px-1.5 py-0.5 rounded">
                                    {col.prioritySource === 'firm' ? 'Firm' : col.sourceUserName?.split(' ')[0] || 'User'}
                                  </span>
                                )}
                              </button>
                              <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
                            </>
                          )}

                          {/* AI Column specific options */}
                          {isAIColumn && (
                            <>
                              <button
                                onClick={() => {
                                  // TODO: Refresh all AI content for this column
                                  setColumnContextMenu(null)
                                }}
                                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
                              >
                                <RefreshCw className="w-4 h-4" />
                                Refresh All
                              </button>
                              <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
                            </>
                          )}

                          {/* Pin/Unpin - hide unpin for columns that can't be unpinned */}
                          {!isAIColumn && (col.canUnpin !== false || !col.pinned) && (
                            <button
                              onClick={() => {
                                toggleColumnPin(col.id)
                                setColumnContextMenu(null)
                              }}
                              className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
                            >
                              {col.pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
                              {col.pinned ? 'Unpin Column' : 'Pin Column'}
                            </button>
                          )}

                          {/* Remove */}
                          <button
                            onClick={() => {
                              toggleColumnVisibility(col.id)
                              setColumnContextMenu(null)
                            }}
                            className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 text-red-600 dark:hover:bg-gray-700"
                          >
                            <X className="w-4 h-4" />
                            Remove Column
                          </button>
                        </>
                      )
                    })()}
                  </div>,
                  document.body
                )}


                {/* Filter Dropdown (for column context menu filter action) */}
                {activeTableFilter && createPortal(
                  <div
                    className="fixed w-48 bg-white rounded-lg shadow-xl border border-gray-200 z-[9999] overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200 table-filter-dropdown dark:border-gray-700 dark:bg-gray-800"
                    style={{ left: columnContextMenu?.x || 100, top: (columnContextMenu?.y || 100) + 30 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="px-3 py-2 bg-gray-50 border-b border-gray-100 flex items-center justify-between dark:border-gray-800 dark:bg-gray-900">
                      <p className="text-xs font-semibold text-gray-700 dark:text-gray-300">Filter by {columns.find(c => c.id === activeTableFilter)?.label}</p>
                      {((activeTableFilter === 'priority' && selectedPriorities.length > 0) ||
                        (activeTableFilter === 'sector' && selectedSectors.length > 0) ||
                        (activeTableFilter === 'coverage' && selectedStages.length > 0)) && (
                        <button onClick={() => {
                          if (activeTableFilter === 'priority') setSelectedPriorities([])
                          if (activeTableFilter === 'sector') setSelectedSectors([])
                          if (activeTableFilter === 'coverage') setSelectedStages([])
                        }} className="text-xs text-blue-600 hover:text-blue-800">Clear</button>
                      )}
                    </div>
                    <div className="p-2 max-h-64 overflow-y-auto">
                      {activeTableFilter === 'priority' && PRIORITY_OPTIONS.map(priority => {
                        const config = PRIORITY_CONFIG[priority]
                        const IconComponent = config.icon
                        return (
                          <button key={priority} onClick={() => togglePriority(priority)}
                            className={clsx("w-full px-3 py-2 text-left text-sm rounded-md transition-colors flex items-center gap-2", selectedPriorities.includes(priority) ? "bg-blue-50 text-blue-700" : "hover:bg-gray-100 text-gray-700 dark:hover:bg-gray-700 dark:text-gray-300")}>
                            <div className={clsx("w-4 h-4 rounded border-2 flex items-center justify-center transition-colors", selectedPriorities.includes(priority) ? "bg-blue-600 border-blue-600" : "border-gray-300 dark:border-gray-600")}>
                              {selectedPriorities.includes(priority) && <Check className="w-2.5 h-2.5 text-white" />}
                            </div>
                            <span className={clsx("w-3 h-3 rounded-full flex items-center justify-center text-white", config.bg)}>
                              <IconComponent className="w-2 h-2" />
                            </span>
                            {config.label}
                          </button>
                        )
                      })}
                      {activeTableFilter === 'sector' && sectors.map(sector => (
                        <button key={sector} onClick={() => toggleSector(sector)}
                          className={clsx("w-full px-3 py-2 text-left text-sm rounded-md transition-colors flex items-center gap-2", selectedSectors.includes(sector) ? "bg-blue-50 text-blue-700" : "hover:bg-gray-100 text-gray-700 dark:hover:bg-gray-700 dark:text-gray-300")}>
                          <div className={clsx("w-4 h-4 rounded border-2 flex items-center justify-center transition-colors", selectedSectors.includes(sector) ? "bg-blue-600 border-blue-600" : "border-gray-300 dark:border-gray-600")}>
                            {selectedSectors.includes(sector) && <Check className="w-2.5 h-2.5 text-white" />}
                          </div>
                          {sector}
                        </button>
                      ))}
                      {activeTableFilter === 'coverage' && Object.entries(PROCESS_STAGES).map(([key, stage]) => (
                        <button key={key} onClick={() => toggleStage(key)}
                          className={clsx("w-full px-3 py-2 text-left text-sm rounded-md transition-colors flex items-center gap-2", selectedStages.includes(key) ? "bg-blue-50 text-blue-700" : "hover:bg-gray-100 text-gray-700 dark:hover:bg-gray-700 dark:text-gray-300")}>
                          <div className={clsx("w-4 h-4 rounded border-2 flex items-center justify-center transition-colors", selectedStages.includes(key) ? "bg-blue-600 border-blue-600" : "border-gray-300 dark:border-gray-600")}>
                            {selectedStages.includes(key) && <Check className="w-2.5 h-2.5 text-white" />}
                          </div>
                          <span className={clsx("px-1.5 py-0.5 text-xs rounded", stage.color)}>{stage.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>,
                  document.body
                )}

                {/* Body - key forces remount when density/wrap changes to reset virtualization cache */}
                <div
                  key={virtualizerKey}
                  style={{
                    height: rowVirtualizer.getTotalSize() + (insertAboveRow !== null ? densityRowHeight : 0),
                    /* Match the header exactly. The header reserves 40px for
                       the hidden-columns affordance and the body did not, so
                       the two disagreed by 40px whenever any column was
                       hidden -- which is why the header could scroll clear of
                       the rows beneath it at the right-hand edge. */
                    minWidth: totalTableWidth + (hiddenColumns.length > 0 ? 40 : 0),
                    position: 'relative'
                  }}>
                  {/* Inline Insert Row - renders when insert mode is active */}
                  {insertAboveRow !== null && listId && (
                    <InlineInsertRow
                      rowIndex={insertAboveRow}
                      densityRowHeight={densityRowHeight}
                      densityConfig={densityConfig}
                      totalTableWidth={totalTableWidth}
                      visibleColumns={visibleColumns}
                      existingAssetIds={existingAssetIds || []}
                      inputRef={insertInputRef}
                      onInsert={handleInsertAbove}
                      onCancel={cancelInsertAbove}
                    />
                  )}

                  {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const asset = filteredAssets[virtualRow.index]
                    const isExpanded = expandedRows.has(asset.id)
                    const isSelected = selectedAssetIds.has(asset.id)
                    const quote = getQuote(asset.symbol)
                    const livePrice = showLivePrices && quote?.price
                    const displayPrice = livePrice || asset.current_price
                    const changePercent = quote?.changePercent
                    const coverage = assetCoverageMap.get(asset.id) || []
                    const workflows = assetWorkflowMap.get(asset.id) || []
                    const flagColor = getFlagColor(asset.id)
                    const flagStyles = getFlagStyles(flagColor)
                    const rowIsFocused = isRowFocused(virtualRow.index)
                    const isEvenRow = virtualRow.index % 2 === 1

                    // When insert mode is active, shift rows at or after insert position down
                    // Shift rows BELOW the selected row down to make room for insert input
                    const insertOffset = (insertAboveRow !== null && virtualRow.index > insertAboveRow) ? densityRowHeight : 0

                    // List-scoped row accent (left-border color + dim)
                    const accent = rowAccentFn?.(asset) || null

                    return (
                      <div
                        key={asset._rowId || asset.id}
                        ref={(hasWrapTextColumn && !isExpanded) || (measureExpandedRows && isExpanded)
                          ? rowVirtualizer.measureElement
                          : undefined}
                        data-index={virtualRow.index}
                        className={clsx(
                          'pro-table-row absolute top-0 left-0 w-full group',
                          isEvenRow && 'row-even',
                          isSelected && 'selected',
                          rowIsFocused && 'focused',
                          flagColor && 'flagged',
                          flagColor && `flag-${flagColor}`,
                          hasWrapTextColumn && !isExpanded && 'wrap-enabled',
                          isExpanded && 'expanded flex flex-col',
                          dragRowIndex === virtualRow.index && 'opacity-50',
                          accent?.dim && !isExpanded && 'opacity-55'
                        )}
                        data-row-index={virtualRow.index}
                        // The datum this row was opened from, so the collapsed
                        // cell keeps a quiet ring. Styled in lists-surface.css.
                        data-open-entry={isExpanded ? entryColumnFor(asset.id) : undefined}
                        draggable={canDragRows}
                        onDragStart={canDragRows ? (e) => handleRowDragStart(e, virtualRow.index) : undefined}
                        onDragOver={canDragRows ? (e) => handleRowDragOver(e, virtualRow.index) : undefined}
                        onDrop={canDragRows ? handleRowDrop : undefined}
                        onDragEnd={canDragRows ? handleRowDragEnd : undefined}
                        style={{
                          height: isExpanded
                            ? (measureExpandedRows ? 'auto' : activeExpandedHeight)
                            : (hasWrapTextColumn ? 'auto' : densityRowHeight),
                          minHeight: isExpanded
                            ? (measureExpandedRows ? activeExpandedHeight : undefined)
                            : (hasWrapTextColumn ? densityRowHeight : undefined),
                          transform: `translateY(${virtualRow.start + insertOffset}px)`,
                          boxShadow: accent?.color ? `inset 3px 0 0 0 ${accent.color}` : 'inset 0 0 0 0 transparent',
                          /*
                           * The same colour as a custom property, for surfaces
                           * with a FROZEN first column.
                           *
                           * The inset shadow above paints on this row box and
                           * is then covered by the pinned identity cell, which
                           * is positioned and opaque — so on Lists the rail was
                           * in the DOM, had the right computed style, and was
                           * invisible. `lists-surface.css` reads this variable
                           * to draw the bar inside that cell instead.
                           */
                          ...(accent?.color ? { ['--row-accent' as string]: accent.color } : null),
                          transition: 'box-shadow 200ms ease-out, opacity 200ms ease-out'
                        } as React.CSSProperties}>
                        {/* Drop indicator line */}
                        {canDragRows && dropTargetIndex === virtualRow.index && dragRowIndex !== null && dragRowIndex !== virtualRow.index && (
                          <div className="absolute top-0 left-0 right-0 h-0.5 bg-blue-500 z-10" style={{ transform: 'translateY(-1px)' }} />
                        )}
                        <div
                          /*
                           * The cells band is one row high in BOTH states.
                           *
                           * It used to be `h-auto` when expanded, because the
                           * row becomes a column flex and `h-full` against an
                           * auto-height parent resolves to nothing. The cost
                           * was that every cell then sized to its own content:
                           * measured in the running app, an expanded row's
                           * cells were 42, 30, 30, 30, 30, 10, 35 and 10px tall
                           * inside a 44px stripe. Anything drawn to a cell's
                           * box — the selection ring, a hover tint — therefore
                           * covered a fraction of the stripe and looked like it
                           * had been drawn around the text instead of the cell.
                           *
                           * Pinning the band to the row height fixes all of
                           * them at once, and makes the expansion's own budget
                           * deterministic: the panel below gets the row height
                           * subtracted, not "whatever the tallest cell did".
                           */
                          className={clsx('flex items-center', isExpanded ? 'flex-shrink-0' : 'h-full')}
                          style={{
                            minWidth: totalTableWidth + (canDragRows ? dragHandleWidth : 0) + (hiddenColumns.length > 0 ? 40 : 0),
                            minHeight: densityRowHeight,
                            height: isExpanded ? densityRowHeight : undefined,
                          }}
                          onDoubleClick={() => toggleRowExpansion(asset.id)}
                          onContextMenu={(e) => {
                            e.preventDefault()
                            setRowContextMenu({ assetId: asset.id, rowId: asset._rowId || asset.id, x: e.clientX, y: e.clientY })
                          }}>
                          {/* Drag handle */}
                          {canDragRows && (
                            <div className="flex items-center justify-center cursor-grab active:cursor-grabbing text-gray-300 hover:text-gray-500 flex-shrink-0" style={{ width: dragHandleWidth, minHeight: densityRowHeight }}>
                              <GripVertical className="w-3.5 h-3.5" />
                            </div>
                          )}
                          {visibleColumns.map((col, colIndex) => {
                            if (col.id === 'select' && !selectionMode) return null
                            const isPinned = col.pinned || col.id === 'select' // Select column is always "pinned" to left
                            const leftOffset = isPinned
                              ? visibleColumns.slice(0, colIndex).filter(c => (c.pinned || c.id === 'select') && (c.id !== 'select' || selectionMode)).reduce((sum, c) => sum + c.width, 0)
                              : 0
                            const cellIsFocused = isCellFocused(virtualRow.index, col.id)
                            // Check if this is the last pinned column for shadow - find actual last pinned column by ID
                            const lastPinnedCol = [...visibleColumns].reverse().find(c =>
                              (c.pinned || c.id === 'select') && (c.id !== 'select' || selectionMode)
                            )
                            const isLastPinned = isPinned && col.id === lastPinnedCol?.id

                            return (
                              <div
                                key={col.id}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  handleCellClick(virtualRow.index, col.id, e)
                                  // The field states the intent — see
                                  // `expansionEntryColumns`. Guarded on the
                                  // event target so a control that happens to
                                  // live inside an entry cell still wins.
                                  if (
                                    expansionEntryColumns?.has(col.id)
                                    && !(e.target as HTMLElement).closest('button,a,input,select,textarea,[role="button"]')
                                  ) {
                                    openRowFromCell(asset.id, entryFrom(e, col.id))
                                  }
                                }}
                                // Which column this cell is, so a stylesheet can
                                // address one by NAME. `lists-surface.css` used
                                // `:nth-child(2)` to reach the ticker cell and
                                // reached the price cell instead, which put the
                                // open-row ring on the chart whenever a row was
                                // opened from the chevron.
                                data-col={col.id}
                                className={clsx(
                                  'pro-table-cell',
                                  col.align === 'right' && 'justify-end text-right',
                                  expansionEntryColumns?.has(col.id) ? 'cursor-pointer' : 'cursor-default',
                                  // Always the band's full height — see the band
                                  // above. A content-sized cell cannot carry a
                                  // selection outline that reads as a cell.
                                  'h-full',
                                  col.wrapText && !isExpanded && 'items-start',
                                  densityConfig.padding,
                                  /* Same override as the header, AFTER
                                     densityConfig.padding so it wins at every
                                     density. 16px of padding each side inside a
                                     32px column pushed the glyph out of its own
                                     cell and over the row's colour pipe. */
                                  col.id === 'select' && '!px-0 justify-center',
                                  densityConfig.fontSize,
                                  isLastPinned && 'border-r-2 border-slate-200',
                                  cellIsFocused && 'focused'
                                )}
                                style={{
                                  width: col.width,
                                  minWidth: col.minWidth,
                                  backgroundColor: isPinned
                                    ? (isSelected
                                        ? '#dbeafe'  // blue-100 for selected
                                        : isEvenRow
                                          ? '#f8fafc'  // slate-50 for even rows (matches --table-row-even)
                                          : '#ffffff') // white for odd rows
                                    : undefined
                                }}
                              >
                                {col.id === 'select' && (
                                  <button onClick={(e) => toggleAssetSelection(asset.id, e)} className="p-0.5 rounded hover:bg-gray-200">
                                    {isSelected ? <CheckSquare className="h-4 w-4 text-blue-600" /> : <Square className="h-4 w-4 text-gray-400" />}
                                  </button>
                                )}
                                {col.id === 'ticker' && (
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                      {/* Hide expand chevron in micro mode for cleaner look */}
                                      {density !== 'micro' && (
                                        <button
                                          onMouseDown={(e) => e.preventDefault()}
                                          onClick={(e) => { e.stopPropagation(); toggleRowExpansion(asset.id) }}
                                          /* Named and state-bearing. This is the only way into the
                                             contextual panel, and it was an unlabelled icon: nothing
                                             told a reader it existed, what it opened, or whether it
                                             was already open. */
                                          aria-expanded={isExpanded}
                                          aria-label={`${isExpanded ? 'Hide' : 'Show'} details for ${asset.symbol ?? 'this security'}`}
                                          title={`${isExpanded ? 'Hide' : 'Show'} details`}
                                          className="p-1 rounded hover:bg-gray-100 transition-colors dark:hover:bg-gray-700"
                                        >
                                          <ChevronRight className={clsx('h-3.5 w-3.5 text-gray-400 transition-transform duration-150', isExpanded && 'rotate-90')} />
                                        </button>
                                      )}
                                      {/*
                                        * Only in the STACKED mode, where the
                                        * ticker carries the company name on a
                                        * second line. That column is wide and the
                                        * mark sits against two lines of text.
                                        *
                                        * NOT in the narrow ticker-only mode: a
                                        * mark there truncated NVDA to "NVD.", and
                                        * a clipped ticker is worse than no logo.
                                        */}
                                      {tickerCarriesCompany && (density as FullDensityMode) !== 'micro' && (
                                        <CompanyMark
                                          symbol={asset.symbol}
                                          name={asset.company_name}
                                          size="sm"
                                          className="!h-5 !w-5"
                                        />
                                      )}
                                      <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                          {/* The ticker never truncates. It is the
                                              row's identity; everything beside it
                                              gives way first. */}
                                          {/*
                                            * The ticker IS the route to the asset.
                                            *
                                            * It had no clickable ancestor at all --
                                            * no button, no link, no title -- so the
                                            * row's identity, the most obvious thing
                                            * to press, led nowhere. Expansion is not
                                            * lost: the named chevron beside it still
                                            * opens the panel, and every other cell
                                            * still opens its own lens. Identity goes
                                            * to the page; data goes to the lens.
                                            *
                                            * `stopPropagation` so the row's own
                                            * cell-click handler does not also fire
                                            * and open a panel behind the new tab.
                                            */}
                                          <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); handleAssetClick(asset) }}
                                            title={`Open the ${asset.symbol} asset page`}
                                            className="pro-symbol whitespace-nowrap shrink-0 rounded hover:underline underline-offset-2 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                                          >
                                            {asset.symbol}
                                          </button>
                                          {/* Hide price target icon in micro mode */}
                                          {density !== 'micro' && asset.price_targets?.length > 0 && (
                                            <Target className="h-3 w-3 text-amber-500 flex-shrink-0" title={`${asset.price_targets.length} price target(s)`} />
                                          )}
                                        </div>
                                        {tickerCarriesCompany && density !== 'micro' && asset.company_name && (
                                          <div className="lists-company">{asset.company_name}</div>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                )}
                                {col.id === 'companyName' && (
                                  /*
                                   * The mark lives HERE, not in the ticker cell.
                                   * The ticker column has a fixed width and no
                                   * slack: an 18px mark beside it truncated NVDA
                                   * to "NVD.", and a clipped ticker is worse than
                                   * no logo. The company column has the room, and
                                   * a logo belongs beside the company's name
                                   * anyway. Renders nothing when we hold no logo,
                                   * so rows without one keep their full width.
                                   */
                                  <span className="flex items-center gap-2 flex-1 min-w-0">
                                    {(density as FullDensityMode) !== 'micro' && (
                                      <CompanyMark
                                        symbol={asset.symbol}
                                        name={asset.company_name}
                                        size="sm"
                                        className="!h-[18px] !w-[18px]"
                                      />
                                    )}
                                    <span className="pro-company-name min-w-0 truncate">
                                      {asset.company_name || '—'}
                                    </span>
                                  </span>
                                )}
                                {col.id === 'coverage' && (() => {
                                  if (coverage.length === 0) {
                                    return <span className="pro-empty-cell">—</span>
                                  }
                                  const lead = coverage[0] // deterministically sorted: is_lead → role → updated_at → user_id
                                  const isMicro = effectiveDensity === 'micro'

                                  if (effectiveDensity === 'comfortable') {
                                    return (
                                      <div className="flex items-center gap-1.5" title={coverage.map(c => `${c.analyst}${c.team ? ` (${c.team})` : ''}`).join('\n')}>
                                        <div className="min-w-0 flex-1">
                                          <span className="pro-analyst block truncate">{lead.analyst}</span>
                                        </div>
                                        {coverage.length > 1 && <span className="pro-analyst-count">+{coverage.length - 1}</span>}
                                      </div>
                                    )
                                  }

                                  return (
                                    <div className={clsx('flex items-center', isMicro ? 'gap-0.5' : 'gap-1.5')} title={coverage.map(c => `${c.analyst}${c.team ? ` (${c.team})` : ''}`).join('\n')}>
                                      <span className="pro-analyst truncate">{lead.analyst}</span>
                                      {coverage.length > 1 && <span className={clsx('pro-analyst-count', isMicro && 'text-[8px] px-0.5 py-0')}>+{coverage.length - 1}</span>}
                                    </div>
                                  )
                                })()}
                                {col.id === 'workflows' && (() => {
                                  const isMicro = effectiveDensity === 'micro'

                                  if (workflows.length === 0) {
                                    return (
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          const rect = e.currentTarget.getBoundingClientRect()
                                          setWorkflowPopover({ assetId: asset.id, x: rect.left, y: rect.bottom + 4 })
                                        }}
                                        className="text-gray-400 hover:text-blue-600 transition-colors"
                                      >
                                        {isMicro ? '—' : 'Add process'}
                                      </button>
                                    )
                                  }

                                  return (
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        const rect = e.currentTarget.getBoundingClientRect()
                                        setWorkflowPopover({ assetId: asset.id, x: rect.left, y: rect.bottom + 4 })
                                      }}
                                      className={clsx('pro-workflow-badge', isMicro && 'px-1 py-0')}
                                    >
                                      <span className={clsx('pro-workflow-dot', isMicro && 'w-1.5 h-1.5')} style={{ backgroundColor: workflows[0]?.color || '#6366f1' }} />
                                      <span>{workflows.length}{isMicro ? '' : ` process${workflows.length !== 1 ? 'es' : ''}`}</span>
                                    </button>
                                  )
                                })()}
                                {col.id === 'price' && (() => {
                                  if (!displayPrice) return <span className="pro-empty-cell">—</span>
                                  return (
                                    <span className="pro-price">
                                      {formatPrice(displayPrice)}
                                    </span>
                                  )
                                })()}
                                {col.id === 'change' && (() => {
                                  if (!showLivePrices || changePercent === undefined) return <span className="pro-empty-cell">—</span>
                                  const changeClass = getPriceChangeClass(changePercent)
                                  return (
                                    <span className={clsx('pro-price-change', changeClass)}>
                                      {formatPriceChange(changePercent)}
                                    </span>
                                  )
                                })()}
                                {(col.id === 'priority' || col.id.startsWith('priority_') || col.prioritySource) && (() => {
                                  // Get priority based on column's source configuration
                                  const priority = getPriorityForColumn(col, asset.id)
                                  const config = priority && priority !== 'none' ? PRIORITY_CONFIG[priority] : null
                                  const IconComponent = config?.icon
                                  const isMicroOrUltra = effectiveDensity === 'ultra' || effectiveDensity === 'micro'
                                  const isMicro = effectiveDensity === 'micro'

                                  // Only allow editing for user's own priority column
                                  const isEditable = col.prioritySource === 'my' || (col.id === 'priority' && !col.prioritySource)

                                  const content = config ? (
                                    <span className={clsx(
                                      'inline-flex items-center justify-center rounded font-medium text-white text-[11px]',
                                      isMicro ? 'px-1.5 py-0' : isMicroOrUltra ? 'gap-1 px-1.5 py-0' : 'gap-1 px-2 py-0.5',
                                      config.bg
                                    )}>
                                      {!isMicro && IconComponent && <IconComponent className={isMicroOrUltra ? 'w-2.5 h-2.5' : 'w-3 h-3'} />}
                                      <span>{config.label}</span>
                                    </span>
                                  ) : (
                                    <span className="text-gray-400">
                                      {isMicro ? '—' : (isEditable ? 'Set priority' : '—')}
                                    </span>
                                  )

                                  // If editable, render as button; otherwise just show the content
                                  if (isEditable) {
                                    return (
                                      <button
                                        className="w-full h-full flex items-center justify-start cursor-pointer hover:bg-gray-50 rounded px-1 -mx-1 transition-colors dark:hover:bg-gray-800"
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          const rect = e.currentTarget.getBoundingClientRect()
                                          setEditingCell({ assetId: asset.id, field: 'priority', x: rect.left, y: rect.bottom + 4 })
                                        }}
                                      >
                                        {content}
                                      </button>
                                    )
                                  }

                                  return (
                                    <div className="w-full h-full flex items-center justify-start px-1 -mx-1">
                                      {content}
                                    </div>
                                  )
                                })()}
                                {col.id === 'sector' && (
                                  <span className="text-gray-600 truncate dark:text-gray-400">
                                    {asset.sector || '—'}
                                  </span>
                                )}
                                {col.id === 'thesis' && (
                                  <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.thesis || 'No thesis'}>
                                    {asset.thesis || <span className="text-gray-400 italic">No thesis</span>}
                                  </span>
                                )}
                                {col.id === 'bull_case' && (
                                  <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.bull_case || 'Not specified'}>
                                    {asset.bull_case || <span className="text-gray-400 italic">—</span>}
                                  </span>
                                )}
                                {col.id === 'bear_case' && (
                                  <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.bear_case || 'Not specified'}>
                                    {asset.bear_case || <span className="text-gray-400 italic">—</span>}
                                  </span>
                                )}
                                {col.id === 'base_case' && (
                                  <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.base_case || 'Not specified'}>
                                    {asset.base_case || <span className="text-gray-400 italic">—</span>}
                                  </span>
                                )}
                                {col.id === 'where_different' && (
                                  <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.where_different || 'Not specified'}>
                                    {asset.where_different || <span className="text-gray-400 italic">—</span>}
                                  </span>
                                )}
                                {col.id === 'risks_to_thesis' && (
                                  <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.risks_to_thesis || 'Not specified'}>
                                    {asset.risks_to_thesis || <span className="text-gray-400 italic">—</span>}
                                  </span>
                                )}
                                {col.id === 'notes' && (() => {
                                  const quickNote = asset.quick_note || ''
                                  const isEditing = editingNoteId === asset.id

                                  if (isEditing) {
                                    return (
                                      <div className="relative" onClick={(e) => e.stopPropagation()}>
                                        <textarea
                                          autoFocus
                                          value={editingNoteValue}
                                          onChange={(e) => setEditingNoteValue(e.target.value)}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter' && !e.shiftKey) {
                                              e.preventDefault()
                                              saveNote(asset.id)
                                            } else if (e.key === 'Escape') {
                                              e.preventDefault()
                                              cancelNoteEdit()
                                            }
                                          }}
                                          onBlur={() => saveNote(asset.id)}
                                          placeholder="Add a quick note..."
                                          rows={2}
                                          className="w-full text-sm px-2 py-1.5 bg-white border border-blue-400 rounded-md shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 resize-none transition-all dark:bg-gray-800"
                                        />
                                        <div className="absolute -bottom-5 right-0 text-[10px] text-gray-400">
                                          Enter to save · Esc to cancel
                                        </div>
                                      </div>
                                    )
                                  }

                                  const isMicro = effectiveDensity === 'micro'

                                  return (
                                    <div
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        startEditingNote(asset.id, quickNote)
                                      }}
                                      className={clsx('group/note w-full flex items-center cursor-text hover:bg-gray-50 rounded px-1 -mx-1 transition-colors dark:hover:bg-gray-800', !col.wrapText && 'h-full')}
                                      title={quickNote || 'Click to add quick note'}
                                    >
                                      {quickNote ? (
                                        <span className={clsx('text-gray-700 flex-1 min-w-0 dark:text-gray-300', col.wrapText ? 'whitespace-normal break-words' : 'truncate')}>{quickNote}</span>
                                      ) : (
                                        <span className="text-gray-400 italic opacity-0 group-hover/note:opacity-100 transition-opacity">
                                          {isMicro ? '+' : 'Add note...'}
                                        </span>
                                      )}
                                    </div>
                                  )
                                })()}
                                {col.id === 'listNote' && onUpdateListNote && (() => {
                                  const listNote = (asset as any)._listNotes || ''
                                  const rowId = (asset as any)._rowId || asset.id
                                  const isEditing = editingListNoteRowId === rowId

                                  if (isEditing) {
                                    return (
                                      <div className="relative" onClick={(e) => e.stopPropagation()}>
                                        <textarea
                                          autoFocus
                                          value={editingListNoteValue}
                                          onChange={(e) => setEditingListNoteValue(e.target.value)}
                                          onKeyDown={(e) => {
                                            if (e.key === 'Enter' && !e.shiftKey) {
                                              e.preventDefault()
                                              saveListNote(rowId)
                                            } else if (e.key === 'Escape') {
                                              e.preventDefault()
                                              cancelListNoteEdit()
                                            }
                                          }}
                                          onBlur={() => saveListNote(rowId)}
                                          placeholder="Add list note..."
                                          rows={2}
                                          className="w-full text-sm px-2 py-1.5 bg-white border border-blue-400 rounded-md shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 resize-none transition-all dark:bg-gray-800"
                                        />
                                        <div className="absolute -bottom-5 right-0 text-[10px] text-gray-400">
                                          Enter to save · Esc to cancel
                                        </div>
                                      </div>
                                    )
                                  }

                                  const isMicro = effectiveDensity === 'micro'

                                  return (
                                    <div
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        startEditingListNote(rowId, listNote)
                                      }}
                                      className={clsx('group/listnote w-full flex items-center cursor-text hover:bg-gray-50 rounded px-1 -mx-1 transition-colors dark:hover:bg-gray-800', !col.wrapText && 'h-full')}
                                      title={listNote || 'Click to add list note'}
                                    >
                                      {listNote ? (
                                        <span className={clsx('text-gray-700 flex-1 min-w-0 dark:text-gray-300', col.wrapText ? 'whitespace-normal break-words' : 'truncate')}>{listNote}</span>
                                      ) : (
                                        <span className="text-gray-400 italic opacity-0 group-hover/listnote:opacity-100 transition-opacity">
                                          {isMicro ? '+' : 'Add note...'}
                                        </span>
                                      )}
                                    </div>
                                  )
                                })()}
                                {col.id === 'updated' && (() => {
                                  if (!asset.updated_at) return <span className="pro-empty-cell">—</span>
                                  const freshness = getTimestampFreshness(asset.updated_at)
                                  const isMicro = effectiveDensity === 'micro'

                                  return (
                                    <div className={clsx(
                                      'pro-timestamp flex items-center',
                                      isMicro ? 'gap-0.5' : 'gap-1.5',
                                      freshness === 'recent' && 'recent',
                                      freshness === 'stale' && 'stale'
                                    )}>
                                      <Clock className={isMicro ? 'h-2 w-2 flex-shrink-0' : 'h-3 w-3 flex-shrink-0'} />
                                      <span className="truncate tabular-nums">
                                        {formatRelativeTime(asset.updated_at)}
                                      </span>
                                    </div>
                                  )
                                })()}
                                {col.isCustomAI && col.aiColumnId && (
                                  <AIColumnCell
                                    columnId={col.aiColumnId}
                                    columnName={col.label}
                                    assetId={asset.id}
                                    assetSymbol={asset.symbol}
                                    content={aiCache.getCachedContent(col.aiColumnId, asset.id)}
                                    isLoading={aiLoadingKeys.has(`${col.aiColumnId}:${asset.id}`)}
                                    error={aiErrorKeys.get(`${col.aiColumnId}:${asset.id}`) ?? null}
                                    onGenerate={() => handleGenerateAIColumn(col.aiColumnId!, asset.id)}
                                    onRefresh={() => handleRefreshAIColumn(col.aiColumnId!, asset.id)}
                                    density={density}
                                  />
                                )}
                                {col.id === 'actions' && renderRowActions && renderRowActions(asset)}
                                {/* Extra-column cell renderer — for caller-provided columns
                                    not handled by any built-in col.id branch above. */}
                                {renderExtraCell && !col.isCustomAI && col.id !== 'actions' && renderExtraCell(col.id, asset, quote)}
                              </div>
                            )
                          })}
                        </div>
                        {isExpanded && (
                          <div
                          className={clsx('pro-expanded-row px-5 py-2', !measureExpandedRows && 'overflow-hidden')}
                          style={{
                            /* Measuring: the panel states a floor and grows.
                               Not measuring: the original fixed frame. */
                            height: measureExpandedRows ? 'auto' : activeExpandedHeight - densityRowHeight,
                            minHeight: measureExpandedRows ? activeExpandedHeight - densityRowHeight : undefined,
                            position: 'sticky',
                            left: 0,
                            width: tableVisibleWidth || '100%'
                          }}
                        >
                            <div className={clsx('flex flex-col', measureExpandedRows ? 'min-h-full' : 'h-full overflow-hidden')}>
                              <div className={clsx('flex-1 min-h-0', !measureExpandedRows && 'overflow-hidden')}>
                                {/* A surface that supplies its own expansion owns it outright.
                                    Previously Enter-on-a-focused-cell could swap the slot for
                                    the metric detail panel mid-expansion, so a list row would
                                    sometimes open as a full-width price chart instead of the
                                    working surface. */}
                                {expandedRowSlot
                                  ? expandedRowSlot(
                                      asset,
                                      asset._rowId || asset.id,
                                      coverage,
                                      entryColumnFor(asset.id),
                                      reportEntryFor(asset.id),
                                      quote,
                                    )
                                  : renderMetricDetail(
                                      asset,
                                      expandedMetricColumn?.assetId === asset.id ? expandedMetricColumn.columnId : 'default',
                                      quote,
                                      coverage,
                                      workflows
                                    )}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Inline Add Row */}
              {listId && (
                <InlineAddRow
                  listId={listId}
                  existingAssetIds={existingAssetIds}
                  columns={visibleColumns}
                  density={density}
                  densityConfig={densityConfig}
                  totalTableWidth={totalTableWidth}
                  queryClient={queryClient}
                  user={user}
                  inputRef={inlineAddInputRef}
                  onExitUp={handleInlineAddExitUp}
                />
              )}

              {/* Workflow Popover */}
              {workflowPopover && (() => {
                const currentWorkflows = assetWorkflowMap.get(workflowPopover.assetId) || []
                const asset = filteredAssets.find(a => a.id === workflowPopover.assetId)
                // Filter available workflows to exclude ones asset is already in
                const currentWorkflowIds = new Set(currentWorkflows.map(w => w.id))
                const addableWorkflows = availableWorkflows.filter(w => !currentWorkflowIds.has(w.id))

                return (
                  <div
                    className="workflow-popover fixed z-50 bg-white rounded-lg shadow-xl border border-gray-200 p-3 min-w-[240px] max-w-[320px] dark:border-gray-700 dark:bg-gray-800"
                    style={{ left: workflowPopover.x, top: workflowPopover.y }}
                  >
                    <div className="flex items-center justify-between mb-2 pb-2 border-b border-gray-100 dark:border-gray-800">
                      <span className="text-sm font-medium text-gray-900 dark:text-white">{asset?.symbol} Processes</span>
                      <button onClick={() => setWorkflowPopover(null)} className="p-1 hover:bg-gray-100 rounded dark:hover:bg-gray-700">
                        <X className="w-3 h-3 text-gray-400" />
                      </button>
                    </div>

                    {/* Active Workflows */}
                    {currentWorkflows.length > 0 && (
                      <div className="mb-3">
                        <div className="text-[10px] font-medium text-gray-500 uppercase tracking-wide mb-1.5 px-1 dark:text-gray-400">Active</div>
                        <div className="space-y-1">
                          {currentWorkflows.map((wf, idx) => (
                            <div key={idx} className="flex items-center gap-2 px-2 py-1.5 rounded-md bg-gray-50 dark:bg-gray-900">
                              <div className="w-2 h-2 rounded-full" style={{ backgroundColor: wf.color }} />
                              <button
                                className="text-sm text-gray-700 hover:text-primary-600 hover:underline text-left truncate dark:text-gray-300"
                                onClick={() => {
                                  setWorkflowPopover(null)
                                  window.dispatchEvent(new CustomEvent('decision-engine-action', {
                                    detail: { type: 'workflow', id: wf.id, title: wf.name, data: { id: wf.id } }
                                  }))
                                }}
                              >
                                {wf.name}
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Available Workflows to Add */}
                    {addableWorkflows.length > 0 && (
                      <div>
                        {currentWorkflows.length > 0 && <div className="border-t border-gray-100 my-2 dark:border-gray-800" />}
                        <div className="text-[10px] font-medium text-gray-500 uppercase tracking-wide mb-1.5 px-1 dark:text-gray-400">
                          Add to Process
                        </div>
                        <div className="space-y-1 max-h-[200px] overflow-y-auto">
                          {addableWorkflows.map((wf) => (
                            <div
                              key={wf.id}
                              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-blue-50 transition-colors group"
                            >
                              <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: wf.color || '#6366f1' }} />
                              <button
                                className="text-sm text-gray-700 hover:text-primary-600 hover:underline flex-1 truncate text-left dark:text-gray-300"
                                onClick={() => {
                                  setWorkflowPopover(null)
                                  window.dispatchEvent(new CustomEvent('decision-engine-action', {
                                    detail: { type: 'workflow', id: wf.id, title: wf.name, data: { id: wf.id } }
                                  }))
                                }}
                              >
                                {wf.name}
                                {wf.branch_suffix && <span className="text-gray-400"> ({wf.branch_suffix})</span>}
                              </button>
                              <button
                                onClick={() => joinWorkflowMutation.mutate({ assetId: workflowPopover.assetId, workflowId: wf.id })}
                                disabled={joinWorkflowMutation.isPending}
                                className="p-0.5 rounded hover:bg-blue-100 transition-colors flex-shrink-0"
                                title="Add to process"
                              >
                                <Plus className="w-3.5 h-3.5 text-gray-400 group-hover:text-blue-600 transition-colors" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Empty state */}
                    {currentWorkflows.length === 0 && addableWorkflows.length === 0 && (
                      <div className="text-sm text-gray-500 text-center py-2 dark:text-gray-400">
                        No processes available
                      </div>
                    )}
                  </div>
                )
              })()}

              {/* Priority Dropdown */}
              {editingCell?.field === 'priority' && createPortal(
                <div
                  className="fixed z-[100] animate-in fade-in zoom-in-95 duration-100"
                  style={{ left: editingCell.x, top: editingCell.y }}
                >
                  <div className="bg-white rounded-lg shadow-xl border border-gray-200 overflow-hidden min-w-[140px] dark:border-gray-700 dark:bg-gray-800">
                    <div className="px-3 py-1.5 border-b border-gray-100 dark:border-gray-800">
                      <span className="text-[10px] font-medium text-gray-500 uppercase tracking-wide dark:text-gray-400">Your Priority</span>
                    </div>
                    <div className="p-1.5">
                      {PRIORITY_OPTIONS.map(priority => {
                        const config = PRIORITY_CONFIG[priority]
                        const IconComponent = config.icon
                        const currentPriority = getUserPriority(editingCell.assetId)
                        const isSelected = currentPriority === priority || (!currentPriority && priority === 'none')

                        return (
                          <button
                            key={priority}
                            onClick={() => {
                              setUserPriorityMutation.mutate({ assetId: editingCell.assetId, priority })
                              setEditingCell(null)
                            }}
                            className={clsx(
                              'w-full px-2.5 py-1.5 rounded-md text-xs font-medium transition-all text-white flex items-center gap-1.5 mb-1 last:mb-0',
                              config.bg,
                              isSelected ? 'ring-2 ring-offset-1 ring-blue-300' : 'opacity-70 hover:opacity-100'
                            )}
                          >
                            <IconComponent className="w-3 h-3" />
                            <span>{config.label}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                  {/* Invisible backdrop to close on click outside */}
                  <div
                    className="fixed inset-0 -z-10"
                    onClick={() => setEditingCell(null)}
                  />
                </div>,
                document.body
              )}

            </Card>
          )}

          {/* GROUPED TABLE VIEW */}
          {viewMode === 'table' && groupBy !== 'none' && groupedAssets && (
            <Card padding="none" className={clsx('overflow-hidden pro-table', fillHeight && 'flex-1 min-h-0 flex flex-col', `density-${density}`)}>
              <div className={clsx('pro-table-container overflow-auto', fillHeight && 'flex-1')}>
                {/* Column Header — same as flat table */}
                <div className="pro-table-header" style={{ minWidth: totalTableWidth + (canDragGroupedRows ? dragHandleWidth : 0) + (hiddenColumns.length > 0 ? 40 : 0) }}>
                  <div className="flex items-center">
                    {/* Drag handle spacer */}
                    {canDragGroupedRows && (
                      <div className="flex-shrink-0" style={{ width: dragHandleWidth }} />
                    )}
                    {visibleColumns.map((col, colIndex) => {
                      if (col.id === 'select' && !selectionMode) return null
                      const isPinned = col.pinned || col.id === 'select'
                      const leftOffset = isPinned
                        ? visibleColumns.slice(0, colIndex).filter(c => (c.pinned || c.id === 'select') && (c.id !== 'select' || selectionMode)).reduce((sum, c) => sum + c.width, 0)
                        : 0
                      const sortField = col.id === 'ticker' ? 'symbol' : col.id === 'companyName' ? 'company_name' : col.id === 'price' ? 'current_price' : col.id === 'updated' ? 'updated_at' : col.id
                      const isSorted = sortBy === sortField
                      const isDragOver = dragOverColumn === col.id && draggedColumn !== col.id
                      const lastPinnedCol = [...visibleColumns].reverse().find(c =>
                        (c.pinned || c.id === 'select') && (c.id !== 'select' || selectionMode)
                      )
                      const isLastPinned = isPinned && col.id === lastPinnedCol?.id

                      return (
                        <div
                          key={col.id}
                          draggable={col.id !== 'select'}
                          onDragStart={(e) => {
                            if (col.id !== 'select') {
                              setDraggedColumn(col.id)
                              e.dataTransfer.effectAllowed = 'move'
                              const dragEl = e.currentTarget.cloneNode(true) as HTMLElement
                              dragEl.style.opacity = '0.8'
                              dragEl.style.background = '#e0e7ff'
                              dragEl.style.borderRadius = '4px'
                              dragEl.style.padding = '8px 12px'
                              document.body.appendChild(dragEl)
                              e.dataTransfer.setDragImage(dragEl, 0, 0)
                              setTimeout(() => document.body.removeChild(dragEl), 0)
                            }
                          }}
                          onDragEnter={(e) => {
                            e.preventDefault()
                            if (draggedColumn && col.id !== 'select' && col.id !== draggedColumn) {
                              setDragOverColumn(col.id)
                            }
                          }}
                          onDragOver={(e) => {
                            e.preventDefault()
                            e.dataTransfer.dropEffect = 'move'
                          }}
                          onDragLeave={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect()
                            if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
                              if (dragOverColumn === col.id) {
                                setDragOverColumn(null)
                              }
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault()
                            if (draggedColumn && draggedColumn !== col.id && col.id !== 'select') {
                              reorderColumns(draggedColumn, col.id)
                            }
                            setDragOverColumn(null)
                          }}
                          onDragEnd={() => {
                            setDraggedColumn(null)
                            setDragOverColumn(null)
                          }}
                          className={clsx(
                            'pro-table-header-cell relative px-3 py-2.5 group transition-all duration-75',
                            /*
                             * The checkbox column centres its own glyph and
                             * takes no horizontal padding.
                             *
                             * It is 32px wide holding a 16px icon. The header
                             * was always `px-3` while the body cell takes
                             * `densityConfig.padding`, which is `px-4` at
                             * comfortable density — so the two checkboxes sat
                             * 4px apart, and the body's 32px of padding inside
                             * a 32px column pushed the glyph out of its cell
                             * and over the row's colour pipe. Zero padding
                             * plus centring makes the column's own width the
                             * only thing positioning the glyph, which is the
                             * one measurement both rows share.
                             */
                            col.id === 'select' && '!px-0 flex items-center justify-center',
                            // The label follows its column, or the heading sits
                            // over empty space while the figures sit right.
                            col.align === 'right' && 'text-right [&>div]:justify-end [&>button]:justify-end',
                            isLastPinned && 'border-r-2 border-slate-200',
                            isSorted && 'sorted',
                            draggedColumn === col.id && 'opacity-40 scale-[0.98]'
                          )}
                          style={{
                            width: col.width,
                            minWidth: col.minWidth,
                            cursor: col.sortable ? 'pointer' : undefined,
                            background: isPinned ? 'linear-gradient(to bottom, #ffffff, #f8fafc)' : undefined
                          }}
                        >
                          {isDragOver && (
                            <div className="absolute left-0 top-1 bottom-1 w-0.5 bg-blue-500 z-20" />
                          )}
                          {col.id === 'select' ? (
                            <button
                              onClick={() => isAllSelected ? clearSelection() : selectAllFiltered()}
                              className="p-0.5 rounded hover:bg-gray-100 transition-colors dark:hover:bg-gray-700"
                              title={isAllSelected ? 'Deselect all' : 'Select all'}
                            >
                              {isAllSelected ? (
                                <CheckSquare className="h-4 w-4 text-blue-600" />
                              ) : isSomeSelected ? (
                                <div className="relative">
                                  <Square className="h-4 w-4 text-gray-400" />
                                  <div className="absolute inset-0 flex items-center justify-center">
                                    <div className="w-2 h-0.5 bg-blue-600 rounded" />
                                  </div>
                                </div>
                              ) : (
                                <Square className="h-4 w-4 text-gray-400" />
                              )}
                            </button>
                          ) : (
                            <div
                              className="flex items-center w-full gap-1 min-w-0"
                              onDoubleClick={(e) => {
                                e.stopPropagation()
                                if (col.sortable) handleSort(sortField)
                              }}
                              onContextMenu={(e) => {
                                e.preventDefault()
                                setColumnContextMenu({ columnId: col.id, x: e.clientX, y: e.clientY })
                              }}
                            >
                              <span className="flex items-center gap-1 flex-1 min-w-0 select-none">
                                <span className={clsx('truncate', col.pinned && 'text-blue-600 font-medium')}>{col.label}</span>
                              </span>
                              {col.sortable && sortBy === sortField && (
                                <span className="flex-shrink-0">
                                  {sortOrder === 'asc' ? <ChevronUp className="h-3 w-3 text-blue-600" /> : <ChevronDown className="h-3 w-3 text-blue-600" />}
                                </span>
                              )}
                              {['priority', 'sector', 'coverage', 'workflows'].includes(col.id) && (
                                ((col.id === 'priority' && selectedPriorities.length > 0) ||
                                 (col.id === 'sector' && selectedSectors.length > 0) ||
                                 (col.id === 'coverage' && selectedStages.length > 0)) && (
                                  <span className="flex-shrink-0 text-blue-600">
                                    <Filter className="w-3 h-3" />
                                  </span>
                                )
                              )}
                            </div>
                          )}
                          {col.id !== 'select' && (
                            <div
                              className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-blue-400 group-hover:bg-gray-300 transition-colors"
                              onMouseDown={(e) => handleResizeStart(e, col.id, col.width)}
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* Grouped Rows */}
                <div style={{ minWidth: totalTableWidth + (canDragGroupedRows ? dragHandleWidth : 0) + (hiddenColumns.length > 0 ? 40 : 0) }}>
                {groupedAssets.map(group => {
                  const isDropTarget = canDragGroupedRows && dropTargetGroupId === group.key && dragGroupSourceKey !== group.key
                  return (
                  <div
                    key={group.key}
                    className={clsx(
                      'transition-colors duration-150',
                      isDropTarget && 'bg-blue-50/40'
                    )}
                    onDragOver={canDragGroupedRows ? (e) => handleGroupedDragOver(e, group.key) : undefined}
                    onDragLeave={canDragGroupedRows ? handleGroupedDragLeave : undefined}
                    onDrop={canDragGroupedRows ? (e) => handleGroupedDrop(e, group.key) : undefined}
                  >
                    {/* Group Header */}
                    <div
                      className={clsx(
                        'w-full flex items-center gap-2 px-3 py-1.5 bg-gray-50/80 hover:bg-gray-100/80 transition-all duration-150 sticky top-0 z-[5] border-b border-gray-200/60',
                        isDropTarget && 'bg-blue-50 border-l-[3px] border-l-blue-400 pl-[9px]'
                      )}
                    >
                      <button
                        onClick={() => {
                          if (editingGroupId === group.key) return
                          setCollapsedGroups(prev => {
                            const next = new Set(prev)
                            if (next.has(group.key)) next.delete(group.key)
                            else next.add(group.key)
                            return next
                          })
                        }}
                        className="flex items-center gap-2 flex-1 min-w-0"
                      >
                        {collapsedGroups.has(group.key) ? (
                          <ChevronRight className="h-4 w-4 text-gray-400 flex-shrink-0" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-gray-400 flex-shrink-0" />
                        )}
                        {group.color && group.color.startsWith('#') && (
                          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: group.color }} />
                        )}
                        {groupBy === 'contributor' && group.key !== '__unknown__' && (
                          <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-700 text-[10px] font-semibold flex items-center justify-center flex-shrink-0">
                            {group.label.charAt(0).toUpperCase()}
                          </span>
                        )}
                        {groupBy === 'listGroup' && group.key !== '__ungrouped__' && editingGroupId === group.key ? (
                          <input
                            autoFocus
                            className="text-sm font-medium text-gray-700 bg-white border border-blue-300 rounded px-1.5 py-0.5 focus:outline-none focus:ring-1 focus:ring-blue-500 min-w-[80px] dark:text-gray-300 dark:bg-gray-800"
                            value={editingGroupName}
                            onChange={(e) => setEditingGroupName(e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                            onBlur={() => {
                              if (editingGroupName.trim() && editingGroupName.trim() !== group.label) {
                                onRenameGroup?.(group.key, editingGroupName.trim())
                              }
                              setEditingGroupId(null)
                            }}
                            onKeyDown={(e) => {
                              e.stopPropagation()
                              if (e.key === 'Enter') {
                                if (editingGroupName.trim() && editingGroupName.trim() !== group.label) {
                                  onRenameGroup?.(group.key, editingGroupName.trim())
                                }
                                setEditingGroupId(null)
                              } else if (e.key === 'Escape') {
                                setEditingGroupId(null)
                              }
                            }}
                          />
                        ) : (
                          <>
                            {group.color && !group.color.startsWith('#') ? (
                              <span className={clsx('px-1.5 py-0.5 text-xs font-medium rounded', group.color)}>
                                {group.label}
                              </span>
                            ) : (
                              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{group.label}</span>
                            )}
                          </>
                        )}
                        <span className="text-xs text-gray-500 flex-shrink-0 dark:text-gray-400">({group.assets.length})</span>
                      </button>

                      {groupBy === 'listGroup' && group.key !== '__ungrouped__' && onRenameGroup && (
                        <div className="relative flex-shrink-0">
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              const rect = (e.target as HTMLElement).getBoundingClientRect()
                              setGroupKebabMenu(groupKebabMenu?.groupId === group.key ? null : { groupId: group.key, x: rect.right - 140, y: rect.bottom + 4 })
                            }}
                            className="p-1 rounded hover:bg-gray-200 text-gray-400 hover:text-gray-600 transition-colors dark:hover:text-gray-300"
                          >
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Group Content — full column cells like flat table */}
                    {!collapsedGroups.has(group.key) && (
                      <div>
                        {group.assets.map((asset, rowIdx) => {
                          const isExpanded = expandedRows.has(asset.id)
                          const isSelected = selectedAssetIds.has(asset.id)
                          const quote = showLivePrices ? getQuote(asset.symbol) : null
                          const livePrice = showLivePrices && quote?.price
                          const displayPrice = livePrice || asset.current_price
                          const changePercent = quote?.changePercent
                          const coverage = assetCoverageMap.get(asset.id) || []
                          const workflows = assetWorkflowMap.get(asset.id) || []
                          const flagColor = getFlagColor(asset.id)
                          const flagStyles = getFlagStyles(flagColor)
                          const isEvenRow = rowIdx % 2 === 1
                          const accent = rowAccentFn?.(asset) || null

                          return (
                            <div
                              key={asset._rowId || asset.id}
                              className={clsx(
                                'pro-table-row group/row',
                                isEvenRow && 'row-even',
                                isSelected && 'selected',
                                flagColor && 'flagged',
                                flagColor && `flag-${flagColor}`,
                                isExpanded && 'expanded flex flex-col',
                                canDragGroupedRows && dragGroupAssetId === asset.id && 'opacity-30',
                                accent?.dim && !isExpanded && 'opacity-55'
                              )}
                              draggable={canDragGroupedRows}
                              onDragStart={canDragGroupedRows ? (e) => handleGroupedRowDragStart(e, asset.id, asset.symbol, group.key) : undefined}
                              onDragEnd={canDragGroupedRows ? handleGroupedRowDragEnd : undefined}
                              style={{
                                boxShadow: accent?.color ? `inset 3px 0 0 0 ${accent.color}` : 'inset 0 0 0 0 transparent',
                                transition: 'box-shadow 200ms ease-out, opacity 200ms ease-out'
                              }}
                            >
                              <div
                                // One row high in both states — see the
                                // ungrouped branch, which owns the reasoning.
                                className={clsx('flex items-center', isExpanded ? 'flex-shrink-0' : 'h-full')}
                                style={{
                                  minHeight: densityRowHeight,
                                  height: isExpanded ? densityRowHeight : undefined,
                                }}
                                onDoubleClick={() => toggleRowExpansion(asset.id)}
                                onContextMenu={(e) => {
                                  e.preventDefault()
                                  setRowContextMenu({ assetId: asset.id, rowId: asset._rowId || asset.id, x: e.clientX, y: e.clientY })
                                }}
                              >
                                {/* Drag handle — reveals on hover */}
                                {canDragGroupedRows && (
                                  <div className="flex items-center justify-center cursor-grab active:cursor-grabbing text-gray-300 hover:text-gray-500 opacity-0 group-hover/row:opacity-100 transition-opacity duration-100 flex-shrink-0" style={{ width: dragHandleWidth, minHeight: densityRowHeight }}>
                                    <GripVertical className="w-3.5 h-3.5" />
                                  </div>
                                )}
                                {visibleColumns.map((col, colIndex) => {
                                  if (col.id === 'select' && !selectionMode) return null
                                  const isPinned = col.pinned || col.id === 'select'
                                  const leftOffset = isPinned
                                    ? visibleColumns.slice(0, colIndex).filter(c => (c.pinned || c.id === 'select') && (c.id !== 'select' || selectionMode)).reduce((sum, c) => sum + c.width, 0)
                                    : 0
                                  const lastPinnedCol = [...visibleColumns].reverse().find(c =>
                                    (c.pinned || c.id === 'select') && (c.id !== 'select' || selectionMode)
                                  )
                                  const isLastPinned = isPinned && col.id === lastPinnedCol?.id

                                  return (
                                    <div
                                      key={col.id}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        // Grouped rows otherwise navigate away
                                        // on any cell click. An entry column
                                        // opens the row in place instead —
                                        // every other column keeps navigating,
                                        // which is what this view has always
                                        // done.
                                        if (
                                          expansionEntryColumns?.has(col.id)
                                          && !(e.target as HTMLElement).closest('button,a,input,select,textarea,[role="button"]')
                                        ) {
                                          openRowFromCell(asset.id, entryFrom(e, col.id))
                                          return
                                        }
                                        handleAssetClick(asset)
                                      }}
                                      // See the ungrouped branch: the column id
                                      // so a stylesheet can name a cell.
                                      data-col={col.id}
                                      className={clsx(
                                        'pro-table-cell',
                                        col.align === 'right' && 'justify-end text-right',
                                        expansionEntryColumns?.has(col.id) ? 'cursor-pointer' : 'cursor-default',
                                        // Always the band's height. A cell sized
                                        // to its content cannot carry a selection
                                        // outline that reads as a cell.
                                        'h-full',
                                        col.wrapText && !isExpanded && 'items-start',
                                        densityConfig.padding,
                                        /* Same override as the header, and it
                                           must come AFTER densityConfig.padding
                                           so it wins at every density. */
                                        col.id === 'select' && '!px-0 justify-center',
                                        densityConfig.fontSize,
                                        isLastPinned && 'border-r-2 border-slate-200'
                                      )}
                                      style={{
                                        width: col.width,
                                        minWidth: col.minWidth,
                                        backgroundColor: isPinned
                                          ? (isSelected
                                              ? '#dbeafe'
                                              : isEvenRow
                                                ? '#f8fafc'
                                                : '#ffffff')
                                          : undefined
                                      }}
                                    >
                                      {col.id === 'select' && (
                                        <button onClick={(e) => toggleAssetSelection(asset.id, e)} className="p-0.5 rounded hover:bg-gray-200">
                                          {isSelected ? <CheckSquare className="h-4 w-4 text-blue-600" /> : <Square className="h-4 w-4 text-gray-400" />}
                                        </button>
                                      )}
                                      {col.id === 'ticker' && (
                                        <div className="min-w-0 flex-1">
                                          <div className="flex items-center gap-2">
                                            {density !== 'micro' && (
                                              <button
                                                onMouseDown={(e) => e.preventDefault()}
                                                onClick={(e) => { e.stopPropagation(); toggleRowExpansion(asset.id) }}
                                                /* Named and state-bearing. This is the only way into the
                                                   contextual panel, and it was an unlabelled icon: nothing
                                                   told a reader it existed, what it opened, or whether it
                                                   was already open. */
                                                aria-expanded={isExpanded}
                                                aria-label={`${isExpanded ? 'Hide' : 'Show'} details for ${asset.symbol ?? 'this security'}`}
                                                title={`${isExpanded ? 'Hide' : 'Show'} details`}
                                                className="p-1 rounded hover:bg-gray-100 transition-colors dark:hover:bg-gray-700"
                                              >
                                                <ChevronRight className={clsx('h-3.5 w-3.5 text-gray-400 transition-transform duration-150', isExpanded && 'rotate-90')} />
                                              </button>
                                            )}
                                            <div className="min-w-0 flex-1">
                                              <div className="flex items-center gap-1.5 min-w-0">
                                                <button
                                                  type="button"
                                                  onClick={(e) => { e.stopPropagation(); handleAssetClick(asset) }}
                                                  title={`Open the ${asset.symbol} asset page`}
                                                  className="pro-symbol rounded hover:underline underline-offset-2 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                                                >
                                                  {asset.symbol}
                                                </button>
                                                {density !== 'micro' && asset.price_targets?.length > 0 && (
                                                  <Target className="h-3 w-3 text-amber-500 flex-shrink-0" title={`${asset.price_targets.length} price target(s)`} />
                                                )}
                                              </div>
                                              {/* See the ungrouped renderer: the ticker carries the
                                                  company when the Company column is hidden. */}
                                              {tickerCarriesCompany && density !== 'micro' && asset.company_name && (
                                                <div className="lists-company">{asset.company_name}</div>
                                              )}
                                            </div>
                                          </div>
                                        </div>
                                      )}
                                      {col.id === 'companyName' && (
                                        /* The Lists rendering path. Same mark,
                                           same 18px, same column as All Assets:
                                           a security must not look like two
                                           different things on two surfaces. */
                                        <span className="flex items-center gap-2 flex-1 min-w-0">
                                          {(effectiveDensity as FullDensityMode) !== 'micro' && (
                                            <CompanyMark
                                              symbol={asset.symbol}
                                              name={asset.company_name}
                                              size="sm"
                                              className="!h-[18px] !w-[18px]"
                                            />
                                          )}
                                          <span className="pro-company-name min-w-0 truncate">
                                            {asset.company_name || '\u2014'}
                                          </span>
                                        </span>
                                      )}
                                      {col.id === 'coverage' && (() => {
                                        if (coverage.length === 0) return <span className="pro-empty-cell">\u2014</span>
                                        const lead = coverage[0] // deterministically sorted: is_lead → role → updated_at → user_id
                                        const isMicro = effectiveDensity === 'micro'
                                        if (effectiveDensity === 'comfortable') {
                                          return (
                                            <div className="flex items-center gap-1.5" title={coverage.map(c => `${c.analyst}${c.team ? ` (${c.team})` : ''}`).join('\n')}>
                                              <div className="min-w-0 flex-1">
                                                <span className="pro-analyst block truncate">{lead.analyst}</span>
                                                {lead.team && <span className="pro-analyst-team block truncate">{lead.team}</span>}
                                              </div>
                                              {coverage.length > 1 && <span className="pro-analyst-count">+{coverage.length - 1}</span>}
                                            </div>
                                          )
                                        }
                                        return (
                                          <div className={clsx('flex items-center', isMicro ? 'gap-0.5' : 'gap-1.5')} title={coverage.map(c => `${c.analyst}${c.team ? ` (${c.team})` : ''}`).join('\n')}>
                                            <span className="pro-analyst truncate">{lead.analyst}</span>
                                            {coverage.length > 1 && <span className={clsx('pro-analyst-count', isMicro && 'text-[8px] px-0.5 py-0')}>+{coverage.length - 1}</span>}
                                          </div>
                                        )
                                      })()}
                                      {col.id === 'workflows' && (() => {
                                        const isMicro = effectiveDensity === 'micro'
                                        if (workflows.length === 0) {
                                          return (
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                setWorkflowPopover({ assetId: asset.id, x: e.clientX, y: e.clientY })
                                              }}
                                              className={clsx('pro-empty-cell hover:text-blue-500 transition-colors', isMicro && 'text-[9px]')}
                                            >
                                              {isMicro ? '\u2014' : 'Add process'}
                                            </button>
                                          )
                                        }
                                        return (
                                          <button
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              setWorkflowPopover({ assetId: asset.id, x: e.clientX, y: e.clientY })
                                            }}
                                            className={clsx('flex items-center gap-1 text-left', isMicro && 'gap-0.5')}
                                          >
                                            <span className={clsx('pro-workflow-name truncate', isMicro && 'text-[9px]')}>{workflows[0].name}</span>
                                            {workflows.length > 1 && <span className={clsx('pro-analyst-count', isMicro && 'text-[8px] px-0.5 py-0')}>+{workflows.length - 1}</span>}
                                          </button>
                                        )
                                      })()}
                                      {col.id === 'price' && (() => {
                                        if (!displayPrice) return <span className="pro-empty-cell">\u2014</span>
                                        return (
                                          <span className="pro-price">
                                            {formatPrice(displayPrice)}
                                          </span>
                                        )
                                      })()}
                                      {col.id === 'change' && (() => {
                                        if (!showLivePrices || changePercent === undefined) return <span className="pro-empty-cell">\u2014</span>
                                        const changeClass = getPriceChangeClass(changePercent)
                                        return (
                                          <span className={clsx('pro-price-change', changeClass)}>
                                            {formatPriceChange(changePercent)}
                                          </span>
                                        )
                                      })()}
                                      {(col.id === 'priority' || col.id.startsWith('priority_') || col.prioritySource) && (() => {
                                        const priority = getPriorityForColumn(col, asset.id)
                                        const config = priority && priority !== 'none' ? PRIORITY_CONFIG[priority] : null
                                        const IconComponent = config?.icon
                                        const isMicroOrUltra = effectiveDensity === 'ultra' || effectiveDensity === 'micro'
                                        const isMicro = effectiveDensity === 'micro'
                                        const isEditable = col.prioritySource === 'my' || (col.id === 'priority' && !col.prioritySource)

                                        const content = config ? (
                                          <span className={clsx(
                                            'inline-flex items-center justify-center rounded font-medium text-white text-[11px]',
                                            isMicro ? 'px-1.5 py-0' : isMicroOrUltra ? 'gap-1 px-1.5 py-0' : 'gap-1 px-2 py-0.5',
                                            config.bg
                                          )}>
                                            {!isMicro && IconComponent && <IconComponent className={isMicroOrUltra ? 'w-2.5 h-2.5' : 'w-3 h-3'} />}
                                            <span>{config.label}</span>
                                          </span>
                                        ) : (
                                          <span className="text-gray-400">
                                            {isMicro ? '\u2014' : (isEditable ? 'Set priority' : '\u2014')}
                                          </span>
                                        )

                                        if (isEditable) {
                                          return (
                                            <button
                                              className="w-full h-full flex items-center justify-start cursor-pointer hover:bg-gray-50 rounded px-1 -mx-1 transition-colors dark:hover:bg-gray-800"
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                const rect = e.currentTarget.getBoundingClientRect()
                                                setEditingCell({ assetId: asset.id, field: 'priority', x: rect.left, y: rect.bottom + 4 })
                                              }}
                                            >
                                              {content}
                                            </button>
                                          )
                                        }

                                        return (
                                          <div className="w-full h-full flex items-center justify-start px-1 -mx-1">
                                            {content}
                                          </div>
                                        )
                                      })()}
                                      {col.id === 'sector' && (
                                        <span className={clsx('truncate text-gray-600 dark:text-gray-400', effectiveDensity === 'micro' && 'text-[9px]')}>
                                          {asset.sector || '\u2014'}
                                        </span>
                                      )}
                                      {col.id === 'thesis' && (
                                        <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.thesis || 'No thesis'}>
                                          {asset.thesis || <span className="text-gray-400 italic">No thesis</span>}
                                        </span>
                                      )}
                                      {col.id === 'bull_case' && (
                                        <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.bull_case || 'Not specified'}>
                                          {asset.bull_case || <span className="text-gray-400 italic">{'\u2014'}</span>}
                                        </span>
                                      )}
                                      {col.id === 'bear_case' && (
                                        <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.bear_case || 'Not specified'}>
                                          {asset.bear_case || <span className="text-gray-400 italic">{'\u2014'}</span>}
                                        </span>
                                      )}
                                      {col.id === 'base_case' && (
                                        <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.base_case || 'Not specified'}>
                                          {asset.base_case || <span className="text-gray-400 italic">{'\u2014'}</span>}
                                        </span>
                                      )}
                                      {col.id === 'where_different' && (
                                        <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.where_different || 'Not specified'}>
                                          {asset.where_different || <span className="text-gray-400 italic">{'\u2014'}</span>}
                                        </span>
                                      )}
                                      {col.id === 'risks_to_thesis' && (
                                        <span className={clsx('flex-1 min-w-0 text-gray-600 cursor-help dark:text-gray-400', col.wrapText ? 'whitespace-normal break-words' : 'truncate')} title={asset.risks_to_thesis || 'Not specified'}>
                                          {asset.risks_to_thesis || <span className="text-gray-400 italic">{'\u2014'}</span>}
                                        </span>
                                      )}
                                      {col.id === 'notes' && (() => {
                                        const quickNote = asset.quick_note || ''
                                        const isEditing = editingNoteId === asset.id
                                        const isMicro = effectiveDensity === 'micro'

                                        if (isEditing) {
                                          return (
                                            <div className="relative" onClick={(e) => e.stopPropagation()}>
                                              <textarea
                                                autoFocus
                                                value={editingNoteValue}
                                                onChange={(e) => setEditingNoteValue(e.target.value)}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Enter' && !e.shiftKey) {
                                                    e.preventDefault()
                                                    saveNote(asset.id)
                                                  } else if (e.key === 'Escape') {
                                                    e.preventDefault()
                                                    cancelNoteEdit()
                                                  }
                                                }}
                                                onBlur={() => saveNote(asset.id)}
                                                placeholder="Add a quick note..."
                                                rows={2}
                                                className="w-full text-sm px-2 py-1.5 bg-white border border-blue-400 rounded-md shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 resize-none transition-all dark:bg-gray-800"
                                              />
                                              <div className="absolute -bottom-5 right-0 text-[10px] text-gray-400">
                                                Enter to save · Esc to cancel
                                              </div>
                                            </div>
                                          )
                                        }

                                        return (
                                          <div
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              startEditingNote(asset.id, quickNote)
                                            }}
                                            className={clsx('group/note w-full flex items-center cursor-text hover:bg-gray-50 rounded px-1 -mx-1 transition-colors dark:hover:bg-gray-800', !col.wrapText && 'h-full')}
                                            title={quickNote || 'Click to add quick note'}
                                          >
                                            {quickNote ? (
                                              <span className={clsx('text-gray-700 flex-1 min-w-0 dark:text-gray-300', col.wrapText ? 'whitespace-normal break-words' : 'truncate')}>{quickNote}</span>
                                            ) : (
                                              <span className="text-gray-400 italic opacity-0 group-hover/note:opacity-100 transition-opacity">
                                                {isMicro ? '+' : 'Add note...'}
                                              </span>
                                            )}
                                          </div>
                                        )
                                      })()}
                                      {col.id === 'listNote' && onUpdateListNote && (() => {
                                        const listNote = (asset as any)._listNotes || ''
                                        const rowId = (asset as any)._rowId || asset.id
                                        const isEditing = editingListNoteRowId === rowId
                                        const isMicro = effectiveDensity === 'micro'

                                        if (isEditing) {
                                          return (
                                            <div className="relative" onClick={(e) => e.stopPropagation()}>
                                              <textarea
                                                autoFocus
                                                value={editingListNoteValue}
                                                onChange={(e) => setEditingListNoteValue(e.target.value)}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Enter' && !e.shiftKey) {
                                                    e.preventDefault()
                                                    saveListNote(rowId)
                                                  } else if (e.key === 'Escape') {
                                                    e.preventDefault()
                                                    cancelListNoteEdit()
                                                  }
                                                }}
                                                onBlur={() => saveListNote(rowId)}
                                                placeholder="Add a list note..."
                                                rows={2}
                                                className="w-full text-sm px-2 py-1.5 bg-white border border-blue-400 rounded-md shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500/30 resize-none transition-all dark:bg-gray-800"
                                              />
                                              <div className="absolute -bottom-5 right-0 text-[10px] text-gray-400">
                                                Enter to save · Esc to cancel
                                              </div>
                                            </div>
                                          )
                                        }

                                        return (
                                          <div
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              startEditingListNote(rowId, listNote)
                                            }}
                                            className={clsx('group/note w-full flex items-center cursor-text hover:bg-gray-50 rounded px-1 -mx-1 transition-colors dark:hover:bg-gray-800', !col.wrapText && 'h-full')}
                                            title={listNote || 'Click to add list note'}
                                          >
                                            {listNote ? (
                                              <span className={clsx('text-gray-700 flex-1 min-w-0 dark:text-gray-300', col.wrapText ? 'whitespace-normal break-words' : 'truncate')}>{listNote}</span>
                                            ) : (
                                              <span className="text-gray-400 italic opacity-0 group-hover/note:opacity-100 transition-opacity">
                                                {isMicro ? '+' : 'Add note...'}
                                              </span>
                                            )}
                                          </div>
                                        )
                                      })()}
                                      {col.id === 'updated' && (() => {
                                        if (!asset.updated_at) return <span className="pro-empty-cell">{'\u2014'}</span>
                                        const freshness = getTimestampFreshness(asset.updated_at)
                                        const isMicro = effectiveDensity === 'micro'
                                        return (
                                          <div className={clsx(
                                            'pro-timestamp flex items-center',
                                            isMicro ? 'gap-0.5' : 'gap-1.5',
                                            freshness === 'recent' && 'recent',
                                            freshness === 'stale' && 'stale'
                                          )}>
                                            <Clock className={isMicro ? 'h-2 w-2 flex-shrink-0' : 'h-3 w-3 flex-shrink-0'} />
                                            <span className="truncate tabular-nums">
                                              {formatRelativeTime(asset.updated_at)}
                                            </span>
                                          </div>
                                        )
                                      })()}
                                      {col.isCustomAI && col.aiColumnId && (
                                        <AIColumnCell
                                          columnId={col.aiColumnId}
                                          columnName={col.label}
                                          assetId={asset.id}
                                          assetSymbol={asset.symbol}
                                          content={aiCache.getCachedContent(col.aiColumnId, asset.id)}
                                          isLoading={aiLoadingKeys.has(`${col.aiColumnId}:${asset.id}`)}
                                          error={aiErrorKeys.get(`${col.aiColumnId}:${asset.id}`) ?? null}
                                          onGenerate={() => handleGenerateAIColumn(col.aiColumnId!, asset.id)}
                                          onRefresh={() => handleRefreshAIColumn(col.aiColumnId!, asset.id)}
                                          density={density}
                                        />
                                      )}
                                      {col.id === 'actions' && renderRowActions && (
                                        <div className="flex items-center justify-end">
                                          {renderRowActions(asset)}
                                        </div>
                                      )}
                                      {/* Extra-column cell renderer (grouped view) */}
                                      {renderExtraCell && !col.isCustomAI && col.id !== 'actions' && renderExtraCell(col.id, asset, quote)}
                                    </div>
                                  )
                                })}
                              </div>
                              {/* Expanded content */}
                              {isExpanded && (
                                <div
                          className={clsx('pro-expanded-row px-5 py-2', !measureExpandedRows && 'overflow-hidden')}
                          style={{
                            /* Same rule as the ungrouped branch above: grouping
                               a list must not bring the clipping back. */
                            height: measureExpandedRows ? 'auto' : activeExpandedHeight - densityRowHeight,
                            minHeight: measureExpandedRows ? activeExpandedHeight - densityRowHeight : undefined,
                            position: 'sticky',
                            left: 0,
                            width: tableVisibleWidth || '100%'
                          }}
                        >
                                  <div className={clsx('flex flex-col', measureExpandedRows ? 'min-h-full' : 'h-full overflow-hidden')}>
                                    <div className={clsx('flex-1 min-h-0', !measureExpandedRows && 'overflow-hidden')}>
                                      {/* See the ungrouped branch: the slot owns the expansion. */}
                                      {expandedRowSlot
                                        ? expandedRowSlot(
                                            asset,
                                            asset._rowId || asset.id,
                                            coverage,
                                            entryColumnFor(asset.id),
                                            reportEntryFor(asset.id),
                                            quote,
                                          )
                                        : renderMetricDetail(
                                            asset,
                                            expandedMetricColumn?.assetId === asset.id ? expandedMetricColumn.columnId : 'default',
                                            quote,
                                            coverage,
                                            workflows
                                          )}
                                    </div>
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                  )
                })}
                </div>

              </div>

              {/* Inline Add Row — outside scroll container so it stays at bottom */}
              {listId && (
                <InlineAddRow
                  listId={listId}
                  existingAssetIds={existingAssetIds}
                  columns={visibleColumns}
                  density={density}
                  densityConfig={densityConfig}
                  totalTableWidth={totalTableWidth}
                  queryClient={queryClient}
                  user={user}
                />
              )}
            </Card>
          )}

          {/* KANBAN VIEW */}
          {viewMode === 'kanban' && (() => {
            const visibleKanbanColumns = fullscreenKanbanColumn
              ? kanbanColumns.filter(c => c.key === fullscreenKanbanColumn)
              : kanbanColumns.filter(c => !hiddenKanbanColumns.has(c.key))
            const hiddenColumnsInfo = kanbanColumns.filter(c => hiddenKanbanColumns.has(c.key))

            return (
              <div className="space-y-3">
                {/* Kanban Controls */}
                <div className="flex items-center justify-between bg-white border border-gray-200 rounded-lg px-4 py-2 dark:border-gray-700 dark:bg-gray-800">
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-medium text-gray-500 dark:text-gray-400">Organize by:</span>
                    <div className="flex items-center gap-1 bg-gray-100 rounded-lg p-0.5 dark:bg-gray-800">
                      {KANBAN_ORGANIZATION_OPTIONS.map(option => (
                        <button key={option.value}
                          onClick={() => { onSelectKanbanBoard?.(null); setKanbanOrganization(option.value); setKanbanColumnSearch({}); setHiddenKanbanColumns(new Set()); setFullscreenKanbanColumn(null); setBoardKebabMenu(null) }}
                          className={clsx('flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors',
                            !activeKanbanBoardId && kanbanOrganization === option.value ? 'bg-white text-blue-600 shadow-sm dark:bg-gray-800' : 'text-gray-600 hover:text-gray-900 dark:hover:text-white dark:text-gray-400'
                          )}>
                          <option.icon className="w-3.5 h-3.5" />{option.label}
                        </button>
                      ))}
                      {/* Saved custom boards */}
                      {kanbanBoards?.map(board => (
                        <div key={board.id} className="relative">
                          {editingBoardId === board.id ? (
                            <input
                              autoFocus
                              type="text"
                              value={editingBoardName}
                              onChange={(e) => setEditingBoardName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && editingBoardName.trim()) { onRenameKanbanBoard?.(board.id, editingBoardName.trim()); setEditingBoardId(null) }
                                if (e.key === 'Escape') setEditingBoardId(null)
                              }}
                              onBlur={() => { if (editingBoardName.trim()) onRenameKanbanBoard?.(board.id, editingBoardName.trim()); setEditingBoardId(null) }}
                              className="px-2 py-1 text-xs font-medium bg-white border border-blue-300 rounded-md w-24 focus:outline-none focus:ring-1 focus:ring-blue-400 dark:bg-gray-800"
                            />
                          ) : (
                            <button
                              onClick={() => { onSelectKanbanBoard?.(board.id); setKanbanColumnSearch({}); setHiddenKanbanColumns(new Set()); setFullscreenKanbanColumn(null); setBoardKebabMenu(null) }}
                              onContextMenu={(e) => { e.preventDefault(); setBoardKebabMenu(boardKebabMenu === board.id ? null : board.id) }}
                              className={clsx('flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors',
                                activeKanbanBoardId === board.id ? 'bg-white text-blue-600 shadow-sm dark:bg-gray-800' : 'text-gray-600 hover:text-gray-900 dark:hover:text-white dark:text-gray-400'
                              )}>
                              <Columns3 className="w-3.5 h-3.5" />{board.name}
                            </button>
                          )}
                          {boardKebabMenu === board.id && (
                            <div className="absolute left-0 top-full mt-1 w-32 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50 dark:border-gray-700 dark:bg-gray-800">
                              <button onClick={() => { setEditingBoardId(board.id); setEditingBoardName(board.name); setBoardKebabMenu(null) }}
                                className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-50 flex items-center gap-2 dark:hover:bg-gray-800">
                                <FileEdit className="w-3.5 h-3.5 text-gray-400" /> Rename
                              </button>
                              <button onClick={() => { onDeleteKanbanBoard?.(board.id); setBoardKebabMenu(null); if (activeKanbanBoardId === board.id) onSelectKanbanBoard?.(null) }}
                                className="w-full px-3 py-1.5 text-left text-sm hover:bg-red-50 text-red-600 flex items-center gap-2">
                                <Trash2 className="w-3.5 h-3.5" /> Delete
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                      {/* Inline new board input */}
                      {showNewBoardInput ? (
                        <div className="flex items-center gap-1">
                          <input
                            ref={newBoardInputRef}
                            type="text"
                            value={newBoardName}
                            onChange={(e) => setNewBoardName(e.target.value)}
                            placeholder="Board name..."
                            className="px-2 py-1 text-xs border border-gray-300 rounded-md w-28 focus:outline-none focus:ring-1 focus:ring-blue-400 dark:border-gray-600"
                            onKeyDown={async (e) => {
                              if (e.key === 'Enter' && newBoardName.trim() && onCreateKanbanBoard) {
                                const board = await onCreateKanbanBoard(newBoardName.trim())
                                if (board) onSelectKanbanBoard?.(board.id)
                                setNewBoardName(''); setShowNewBoardInput(false)
                                setKanbanColumnSearch({}); setHiddenKanbanColumns(new Set()); setFullscreenKanbanColumn(null)
                              }
                              if (e.key === 'Escape') { setShowNewBoardInput(false); setNewBoardName('') }
                            }}
                          />
                          <button onClick={() => { setShowNewBoardInput(false); setNewBoardName('') }} className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"><X className="w-3 h-3" /></button>
                        </div>
                      ) : onCreateKanbanBoard && (
                        <button
                          onClick={() => { setShowNewBoardInput(true); setTimeout(() => newBoardInputRef.current?.focus(), 50) }}
                          className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-gray-400 hover:text-gray-600 rounded-md transition-colors dark:hover:text-gray-300"
                          title="Create a new board"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <span className="text-xs text-gray-400 ml-2">{filteredAssets.length} assets</span>
                  </div>
                  <div className="flex items-center gap-3">
                    {hiddenColumnsInfo.length > 0 && !fullscreenKanbanColumn && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-gray-400">Hidden:</span>
                        {hiddenColumnsInfo.map(col => (
                          <button key={col.key} onClick={() => { const newHidden = new Set(hiddenKanbanColumns); newHidden.delete(col.key); setHiddenKanbanColumns(newHidden) }}
                            className="flex items-center gap-1 px-1.5 py-0.5 text-xs bg-gray-100 hover:bg-gray-200 rounded dark:bg-gray-800">
                            <Eye className="w-3 h-3 text-gray-400" /><span className="text-gray-600 dark:text-gray-400">{col.label}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Kanban Board */}
                <div className="flex gap-3 overflow-x-auto pb-2">
                  {visibleKanbanColumns.map(column => {
                    const columnSearchQuery = kanbanColumnSearch[column.key] || ''
                    const filteredColumnAssets = columnSearchQuery
                      ? column.assets.filter((a: any) => a.symbol?.toLowerCase().includes(columnSearchQuery.toLowerCase()) || a.company_name?.toLowerCase().includes(columnSearchQuery.toLowerCase()))
                      : column.assets
                    const isFullscreen = fullscreenKanbanColumn === column.key
                    const isCustomLane = !!activeKanbanBoardId && column.key !== 'unassigned'
                    const isEditingThisLane = editingLaneId === column.key

                    return (
                      <div key={column.key} className={clsx('flex flex-col rounded-lg border border-gray-200 overflow-hidden dark:border-gray-700', isFullscreen ? 'min-h-[600px] flex-1' : 'min-h-[400px]', !isFullscreen && visibleKanbanColumns.length >= 3 ? 'flex-1 min-w-[200px]' : !isFullscreen ? 'w-72 flex-shrink-0' : '')}
                        onDragOver={handleKanbanDragOver} onDrop={() => canDragKanban && handleKanbanDrop(column.key)}>
                        {/* Column Header */}
                        <div className={clsx('px-3 py-2 border-b border-gray-200 dark:border-gray-700', column.color)} style={(column as any).bgColor ? { backgroundColor: (column as any).bgColor + '33' } : undefined}>
                          <div className="flex items-center gap-2">
                            {isEditingThisLane ? (
                              <input
                                autoFocus
                                type="text"
                                value={editingLaneName}
                                onChange={(e) => setEditingLaneName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && editingLaneName.trim()) { onRenameKanbanLane?.(column.key, editingLaneName.trim()); setEditingLaneId(null) }
                                  if (e.key === 'Escape') setEditingLaneId(null)
                                }}
                                onBlur={() => { if (editingLaneName.trim()) onRenameKanbanLane?.(column.key, editingLaneName.trim()); setEditingLaneId(null) }}
                                className="font-semibold text-sm bg-white/80 border border-gray-300 rounded px-1.5 py-0.5 flex-1 min-w-0 focus:outline-none focus:ring-1 focus:ring-blue-400 dark:border-gray-600"
                              />
                            ) : (
                              <h3 className="font-semibold text-sm truncate flex-1">{column.label}</h3>
                            )}
                            <span className="text-xs bg-white/60 px-1.5 py-0.5 rounded flex-shrink-0">{filteredColumnAssets.length}</span>
                            <div className="flex items-center gap-0.5 flex-shrink-0">
                              {isFullscreen ? (
                                <button onClick={() => setFullscreenKanbanColumn(null)} className="p-1 rounded hover:bg-white/40 text-gray-600 dark:text-gray-400"><Minimize2 className="w-3.5 h-3.5" /></button>
                              ) : (
                                <>
                                  <button onClick={() => setFullscreenKanbanColumn(column.key)} className="p-1 rounded hover:bg-white/40 text-gray-600 dark:text-gray-400"><Maximize2 className="w-3.5 h-3.5" /></button>
                                  <button onClick={() => { const newHidden = new Set(hiddenKanbanColumns); newHidden.add(column.key); setHiddenKanbanColumns(newHidden) }} className="p-1 rounded hover:bg-white/40 text-gray-600 dark:text-gray-400"><EyeOff className="w-3.5 h-3.5" /></button>
                                </>
                              )}
                              {/* Lane kebab menu for custom lanes */}
                              {isCustomLane && (
                                <div className="relative">
                                  <button onClick={() => setLaneKebabMenu(laneKebabMenu === column.key ? null : column.key)} className="p-1 rounded hover:bg-white/40 text-gray-600 dark:text-gray-400"><MoreHorizontal className="w-3.5 h-3.5" /></button>
                                  {laneKebabMenu === column.key && (
                                    <div className="absolute right-0 top-full mt-1 w-32 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50 dark:border-gray-700 dark:bg-gray-800">
                                      <button onClick={() => { setEditingLaneId(column.key); setEditingLaneName(column.label); setLaneKebabMenu(null) }}
                                        className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-50 flex items-center gap-2 dark:hover:bg-gray-800">
                                        <FileEdit className="w-3.5 h-3.5 text-gray-400" /> Rename
                                      </button>
                                      {onDeleteKanbanLane && (
                                        <button onClick={() => { onDeleteKanbanLane(column.key); setLaneKebabMenu(null) }}
                                          className="w-full px-3 py-1.5 text-left text-sm hover:bg-red-50 text-red-600 flex items-center gap-2">
                                          <Trash2 className="w-3.5 h-3.5" /> Delete
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                          {/* Per-lane search */}
                          <div className="mt-1.5 relative">
                            <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-gray-400" />
                            <input
                              type="text"
                              placeholder="Filter..."
                              value={columnSearchQuery}
                              onChange={(e) => setKanbanColumnSearch(prev => ({ ...prev, [column.key]: e.target.value }))}
                              className="w-full pl-6 pr-2 py-1 text-xs border border-gray-200 rounded bg-white/80 focus:outline-none focus:ring-1 focus:ring-blue-400 dark:border-gray-700"
                            />
                          </div>
                        </div>

                        {/* Column Content */}
                        <div className="flex-1 p-2 space-y-1.5 overflow-y-auto max-h-[500px] bg-gray-50 dark:bg-gray-900">
                          {filteredColumnAssets.map((asset: any) => {
                            const isSelected = selectedAssetIds.has(asset.id)
                            return (
                              <div key={asset.id} draggable={canDragKanban} onDragStart={() => canDragKanban && handleKanbanDragStart(asset.id)}
                                onClick={() => selectionMode ? toggleAssetSelection(asset.id) : handleAssetClick(asset)}
                                className={clsx('bg-white rounded-lg border p-3 hover:shadow-sm transition-shadow dark:bg-gray-800',
                                  canDragKanban ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer',
                                  draggedAsset === asset.id && 'opacity-50',
                                  isSelected ? 'border-blue-400 bg-blue-50' : 'border-gray-200 dark:border-gray-700'
                                )}>
                                <div className="flex items-start justify-between mb-1">
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                      {selectionMode && (isSelected ? <CheckSquare className="h-4 w-4 text-blue-600 flex-shrink-0" /> : <Square className="h-4 w-4 text-gray-400 flex-shrink-0" />)}
                                      <p className="font-semibold text-gray-900 text-sm dark:text-white">{asset.symbol}</p>
                                    </div>
                                    <p className="text-xs text-gray-600 truncate dark:text-gray-400">{asset.company_name}</p>
                                  </div>
                                  {canDragKanban && <GripHorizontal className="w-4 h-4 text-gray-300 flex-shrink-0" />}
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  {(() => { const quote = getQuote(asset.symbol); const displayPrice = (showLivePrices && quote?.price) || asset.current_price; return displayPrice ? <span className="text-xs font-medium text-gray-900 dark:text-white">${Number(displayPrice).toFixed(2)}</span> : <span /> })()}
                                  {!activeKanbanBoardId && kanbanOrganization === 'priority' && asset.process_stage && PROCESS_STAGES[asset.process_stage] && (
                                    <span className={clsx('px-1.5 py-0.5 text-[10px] font-medium rounded-full', PROCESS_STAGES[asset.process_stage].color)}>{PROCESS_STAGES[asset.process_stage].label}</span>
                                  )}
                                  {(activeKanbanBoardId || kanbanOrganization !== 'priority') && (() => {
                                    const userPriority = getUserPriority(asset.id)
                                    const config = userPriority && userPriority !== 'none' ? PRIORITY_CONFIG[userPriority] : null
                                    const IconComponent = config?.icon
                                    return config ? (
                                      <span className={clsx('inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium text-white', config.bg)}>
                                        {IconComponent && <IconComponent className="w-2.5 h-2.5" />}
                                        <span>{config.label}</span>
                                      </span>
                                    ) : null
                                  })()}
                                </div>
                                {asset.sector && (
                                  <div className="mt-1.5">
                                    <span className="text-[10px] text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded dark:text-gray-400 dark:bg-gray-800">{asset.sector}</span>
                                  </div>
                                )}
                              </div>
                            )
                          })}
                          {filteredColumnAssets.length === 0 && (
                            <div className="text-center py-8">
                              <p className="text-xs text-gray-400">{canDragKanban ? 'Drop assets here' : 'No assets'}</p>
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}

                  {/* Add Lane button (custom board mode only) */}
                  {activeKanbanBoardId && onCreateKanbanLane && !fullscreenKanbanColumn && (
                    <div className="flex-shrink-0" style={{ width: 200, minWidth: 200 }}>
                      {showNewLaneInput ? (
                        <div className="rounded-lg border-2 border-dashed border-gray-300 p-3 space-y-2 dark:border-gray-600">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => {
                                const palette = ['#6366f1', '#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#6b7280']
                                const idx = palette.indexOf(newLaneColor)
                                setNewLaneColor(palette[(idx + 1) % palette.length])
                              }}
                              className="w-5 h-5 rounded-full flex-shrink-0 border-2 border-white shadow-sm"
                              style={{ backgroundColor: newLaneColor }}
                              title="Click to change color"
                            />
                            <input
                              ref={newLaneInputRef}
                              type="text"
                              value={newLaneName}
                              onChange={(e) => setNewLaneName(e.target.value)}
                              placeholder="Lane name..."
                              className="flex-1 min-w-0 px-2 py-1 text-sm border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-gray-600"
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && newLaneName.trim()) {
                                  onCreateKanbanLane(newLaneName.trim(), newLaneColor)
                                  setNewLaneName('')
                                  setNewLaneColor('#6366f1')
                                  setShowNewLaneInput(false)
                                }
                                if (e.key === 'Escape') { setShowNewLaneInput(false); setNewLaneName('') }
                              }}
                            />
                          </div>
                          <div className="flex gap-1">
                            <button
                              onClick={() => {
                                if (newLaneName.trim()) {
                                  onCreateKanbanLane(newLaneName.trim(), newLaneColor)
                                  setNewLaneName('')
                                  setNewLaneColor('#6366f1')
                                  setShowNewLaneInput(false)
                                }
                              }}
                              disabled={!newLaneName.trim()}
                              className="flex-1 px-2 py-1 text-xs font-medium bg-blue-600 text-white rounded hover:bg-blue-700 disabled:bg-gray-200 disabled:text-gray-400 transition-colors"
                            >
                              Add
                            </button>
                            <button
                              onClick={() => { setShowNewLaneInput(false); setNewLaneName('') }}
                              className="px-2 py-1 text-xs text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded transition-colors dark:hover:text-gray-200 dark:hover:bg-gray-700 dark:text-gray-400"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          onClick={() => { setShowNewLaneInput(true); setTimeout(() => newLaneInputRef.current?.focus(), 50) }}
                          className="w-full h-full min-h-[120px] rounded-lg border-2 border-dashed border-gray-300 hover:border-gray-400 flex flex-col items-center justify-center gap-2 text-gray-400 hover:text-gray-600 transition-colors dark:hover:text-gray-300 dark:border-gray-600"
                        >
                          <Plus className="w-5 h-5" />
                          <span className="text-xs font-medium">Add Lane</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })()}

        </>
      ) : (
        fillHeight ? (
          <div className="flex-1 flex items-center justify-center">
            {emptyState || (
              <div className="text-center">
                <EmptyState icon={Search} title="No assets found" description={activeFilters.length > 0 ? "Try adjusting your filters" : "No assets available"} />
              </div>
            )}
          </div>
        ) : (
          emptyState || (
            <Card padding="none">
              <div className="p-12 text-center">
                <EmptyState icon={Search} title="No assets found" description={activeFilters.length > 0 ? "Try adjusting your filters" : "No assets available"} />
              </div>
            </Card>
          )
        )
      )}

      {/* Row Context Menu */}
      {rowContextMenu && (
        <div
          className="row-context-menu fixed z-[100] w-48 bg-white rounded-lg shadow-xl border border-gray-200 py-1 animate-in fade-in slide-in-from-top-2 duration-100 dark:border-gray-700 dark:bg-gray-800"
          style={{ left: rowContextMenu.x, top: rowContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              const asset = assets.find(a => a.id === rowContextMenu.assetId)
              if (asset) cycleFlag(asset.id)
            }}
            className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
          >
            <Flag className="w-4 h-4 text-gray-500 dark:text-gray-400" />
            Toggle Flag
          </button>
          <button
            onClick={() => {
              toggleRowExpansion(rowContextMenu.assetId)
              setRowContextMenu(null)
            }}
            className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
          >
            <ChevronRight className="w-4 h-4 text-gray-500 dark:text-gray-400" />
            {expandedRows.has(rowContextMenu.assetId) ? 'Collapse' : 'Expand'} Row
          </button>

          {/* Move to Group submenu */}
          {listGroupData && onMoveItemToGroup && (
            <>
              <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
              <div className="relative group/move">
                <div className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 cursor-default dark:hover:bg-gray-700">
                  <FolderOpen className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                  Move to Group
                  <ChevronRight className="w-3 h-3 text-gray-400 ml-auto" />
                </div>
                <div className="absolute left-full top-0 ml-1 w-40 bg-white rounded-lg shadow-xl border border-gray-200 py-1 hidden group-hover/move:block z-[101] dark:border-gray-700 dark:bg-gray-800">
                  <button
                    onClick={() => { onMoveItemToGroup(rowContextMenu.assetId, null); setRowContextMenu(null) }}
                    className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 text-gray-600 dark:hover:bg-gray-700 dark:text-gray-400"
                  >
                    No Group
                  </button>
                  {listGroupData.map(g => (
                    <button
                      key={g.id}
                      onClick={() => { onMoveItemToGroup(rowContextMenu.assetId, g.id); setRowContextMenu(null) }}
                      className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
                    >
                      {g.color && <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: g.color }} />}
                      <span className="truncate">{g.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* Create Trade Idea */}
          {onCreateTradeIdea && (
            <>
              <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
              <button
                onClick={() => {
                  onCreateTradeIdea(rowContextMenu.assetId)
                  setRowContextMenu(null)
                }}
                className="w-full px-3 py-2 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
              >
                <Tag className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                Create Trade Idea
              </button>
            </>
          )}

          <div className="h-px bg-gray-100 my-1 dark:bg-gray-800" />
          {onRemoveFromList ? (() => {
            const isRemovable = !canRemoveRow || canRemoveRow(rowContextMenu.rowId)
            return isRemovable ? (
              <button
                onClick={() => {
                  onRemoveFromList(rowContextMenu.rowId)
                  setRowContextMenu(null)
                }}
                className="w-full px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2"
              >
                <X className="w-4 h-4" />
                Remove from List
              </button>
            ) : (() => {
              const asset = assets.find(a => a.id === rowContextMenu.assetId)
              const addedByUser = asset?._addedByUser
              const addedByName = addedByUser?.first_name
                ? `${addedByUser.first_name}${addedByUser.last_name ? ' ' + addedByUser.last_name : ''}`
                : addedByUser?.email?.split('@')[0] || 'another user'
              return (
                <div
                  className="w-full px-3 py-2 text-left text-sm text-gray-400 flex items-center gap-2 cursor-not-allowed"
                  title={`Added by ${addedByName}`}
                >
                  <X className="w-4 h-4" />
                  Remove from List
                </div>
              )
            })()
          })() : (
            <button
              onClick={() => {
                if (confirm('Are you sure you want to delete this asset?')) {
                  deleteAssetMutation.mutate(rowContextMenu.assetId)
                }
              }}
              className="w-full px-3 py-2 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2"
            >
              <Trash2 className="w-4 h-4" />
              Delete Asset
            </button>
          )}
        </div>
      )}

      {/* Group Kebab Menu */}
      {groupKebabMenu && (
        <div
          className="group-kebab-menu fixed z-[100] w-36 bg-white rounded-lg shadow-xl border border-gray-200 py-1 animate-in fade-in duration-100 dark:border-gray-700 dark:bg-gray-800"
          style={{ left: groupKebabMenu.x, top: groupKebabMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              const group = listGroupData?.find(g => g.id === groupKebabMenu.groupId)
              if (group) {
                setEditingGroupId(groupKebabMenu.groupId)
                setEditingGroupName(group.name)
              }
              setGroupKebabMenu(null)
            }}
            className="w-full px-3 py-1.5 text-left text-sm hover:bg-gray-100 flex items-center gap-2 dark:hover:bg-gray-700"
          >
            <FileEdit className="w-3.5 h-3.5 text-gray-500 dark:text-gray-400" />
            Rename
          </button>
          {onDeleteGroup && (
            <button
              onClick={() => {
                onDeleteGroup(groupKebabMenu.groupId)
                setGroupKebabMenu(null)
              }}
              className="w-full px-3 py-1.5 text-left text-sm text-red-600 hover:bg-red-50 flex items-center gap-2"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Group
            </button>
          )}
        </div>
      )}

      {/* Keyboard help button - bottom right corner */}
      {viewMode === 'table' && (
        <button
          onClick={() => setShowKeyboardHelp(true)}
          className="fixed bottom-4 right-4 p-2 bg-white rounded-full shadow-lg border border-gray-200 text-gray-400 hover:text-gray-600 hover:bg-gray-50 transition-colors z-40 dark:hover:text-gray-300 dark:hover:bg-gray-800 dark:border-gray-700 dark:bg-gray-800"
          title="Keyboard shortcuts (?)"
        >
          <Keyboard className="w-4 h-4" />
        </button>
      )}

      {/* Keyboard Help Modal */}
      <KeyboardHelpModal
        isOpen={showKeyboardHelp}
        onClose={() => setShowKeyboardHelp(false)}
      />

      {/* Content Source Selector */}
      {contentSourceSelector && (
        <ContentSourceSelector
          columnId={contentSourceSelector.columnId}
          columnLabel={contentSourceSelector.columnLabel}
          position={contentSourceSelector.position}
          assetId={contentSourceSelector.assetId}
          onClose={() => setContentSourceSelector(null)}
        />
      )}

      {/* AI Column Library Dropdown */}
      {showAIColumnLibrary && (
        <AIColumnLibraryDropdown
          position={showAIColumnLibrary}
          onClose={() => setShowAIColumnLibrary(null)}
          onQuickPrompt={() => setShowQuickPrompt(showAIColumnLibrary)}
          onCreateColumn={() => setShowCreateAIColumnModal(true)}
        />
      )}

      {/* Create AI Column Modal */}
      <CreateAIColumnModal
        isOpen={showCreateAIColumnModal}
        onClose={() => setShowCreateAIColumnModal(false)}
        onSuccess={(column) => {
          addColumnToView?.(column.id)
        }}
      />

      {/* Quick Prompt Input */}
      {showQuickPrompt && (
        <QuickPromptInput
          position={showQuickPrompt}
          onClose={() => setShowQuickPrompt(null)}
          onRun={(prompt) => {
            // Create temporary quick prompt column
            setQuickPromptColumn({
              id: `temp_${Date.now()}`,
              name: prompt.length > 30 ? prompt.slice(0, 30) + '...' : prompt,
              prompt,
            })
            setShowQuickPrompt(null)
          }}
          onSaveToLibrary={(prompt) => {
            setShowQuickPrompt(null)
            setShowCreateAIColumnModal(true)
            // The prompt will be pre-filled when modal opens
          }}
        />
      )}

      {/* Priority Column Picker */}
      {priorityColumnPicker && createPortal(
        <div
          className="fixed w-72 bg-white rounded-lg shadow-xl border border-gray-200 z-[9999] overflow-hidden animate-in fade-in zoom-in-95 duration-100 priority-column-picker dark:border-gray-700 dark:bg-gray-800"
          style={{
            left: Math.min(priorityColumnPicker.x, window.innerWidth - 300),
            top: Math.min(priorityColumnPicker.y, window.innerHeight - 400)
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-2 border-b border-gray-100 bg-gradient-to-r from-orange-50 to-amber-50 dark:border-gray-800">
            <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2 dark:text-white">
              <Flag className="w-4 h-4 text-orange-500" />
              Add Priority Column
            </h3>
            <p className="text-xs text-gray-500 mt-0.5 dark:text-gray-400">Choose whose priority to display</p>
          </div>

          {/* Quick Options */}
          <div className="p-2 border-b border-gray-100 space-y-1 dark:border-gray-800">
            <button
              onClick={() => {
                addPriorityColumn('my')
                setPriorityColumnPicker(null)
                setPriorityColumnPickerSearch('')
              }}
              className="w-full px-3 py-2 text-left text-sm hover:bg-orange-50 rounded-md flex items-center gap-2 text-gray-700 dark:text-gray-300"
            >
              <div className="w-6 h-6 rounded-full bg-blue-100 flex items-center justify-center text-xs font-medium text-blue-700">
                {user?.first_name?.[0] || user?.email?.[0]?.toUpperCase() || 'M'}
              </div>
              <span>My Priority</span>
              <span className="ml-auto text-xs text-gray-400">Your own ratings</span>
            </button>
            <button
              onClick={() => {
                addPriorityColumn('firm')
                setPriorityColumnPicker(null)
                setPriorityColumnPickerSearch('')
              }}
              className="w-full px-3 py-2 text-left text-sm hover:bg-orange-50 rounded-md flex items-center gap-2 text-gray-700 dark:text-gray-300"
            >
              <div className="w-6 h-6 rounded-full bg-purple-100 flex items-center justify-center">
                <Users className="w-3.5 h-3.5 text-purple-600" />
              </div>
              <span>Firm Priority</span>
              <span className="ml-auto text-xs text-gray-400">Team average</span>
            </button>
          </div>

          {/* Search Team Members */}
          <div className="p-2 border-b border-gray-100 dark:border-gray-800">
            <input
              type="text"
              autoFocus
              value={priorityColumnPickerSearch}
              onChange={(e) => setPriorityColumnPickerSearch(e.target.value)}
              placeholder="Search team members..."
              className="w-full px-2.5 py-1.5 text-sm border border-gray-200 rounded-md focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-400 dark:border-gray-700"
            />
          </div>

          {/* Team Member List */}
          <div className="max-h-48 overflow-y-auto p-1">
            {teamMembers
              .filter(member =>
                member.id !== user?.id && // Don't show current user
                (!priorityColumnPickerSearch ||
                  `${member.first_name || ''} ${member.last_name || ''} ${member.email}`.toLowerCase().includes(priorityColumnPickerSearch.toLowerCase()))
              )
              .map(member => {
                const name = `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.email
                const initials = member.first_name?.[0] || member.email[0]?.toUpperCase() || '?'
                return (
                  <button
                    key={member.id}
                    onClick={() => {
                      addPriorityColumn('user', member.id, name)
                      setPriorityColumnPicker(null)
                      setPriorityColumnPickerSearch('')
                    }}
                    className="w-full px-3 py-2 text-left text-sm hover:bg-orange-50 rounded-md flex items-center gap-2 text-gray-700 dark:text-gray-300"
                  >
                    <div className="w-6 h-6 rounded-full bg-gray-100 flex items-center justify-center text-xs font-medium text-gray-700 dark:text-gray-300 dark:bg-gray-800">
                      {initials}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="truncate">{name}</div>
                      {member.first_name && (
                        <div className="text-xs text-gray-400 truncate">{member.email}</div>
                      )}
                    </div>
                  </button>
                )
              })}
            {teamMembers.filter(m =>
              m.id !== user?.id &&
              (!priorityColumnPickerSearch ||
                `${m.first_name || ''} ${m.last_name || ''} ${m.email}`.toLowerCase().includes(priorityColumnPickerSearch.toLowerCase()))
            ).length === 0 && (
              <div className="px-3 py-4 text-center text-sm text-gray-500 dark:text-gray-400">
                {priorityColumnPickerSearch ? 'No matching team members' : 'No other team members'}
              </div>
            )}
          </div>

          {/* Close Button */}
          <div className="p-2 border-t border-gray-100 dark:border-gray-800">
            <button
              onClick={() => {
                setPriorityColumnPicker(null)
                setPriorityColumnPickerSearch('')
              }}
              className="w-full px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700 hover:bg-gray-50 rounded-md dark:hover:text-gray-200 dark:hover:bg-gray-800 dark:text-gray-400"
            >
              Cancel
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* Priority Source Selector (for changing existing column's source) */}
      {prioritySourceSelector && createPortal(
        <div
          className="fixed w-72 bg-white rounded-lg shadow-xl border border-gray-200 z-[9999] overflow-hidden animate-in fade-in zoom-in-95 duration-100 priority-source-selector dark:border-gray-700 dark:bg-gray-800"
          style={{
            left: Math.min(prioritySourceSelector.position.x, window.innerWidth - 300),
            top: Math.min(prioritySourceSelector.position.y, window.innerHeight - 400)
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-2 border-b border-gray-100 bg-gradient-to-r from-purple-50 to-indigo-50 dark:border-gray-800">
            <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2 dark:text-white">
              <Users className="w-4 h-4 text-purple-500" />
              Change Priority Source
            </h3>
            <p className="text-xs text-gray-500 mt-0.5 dark:text-gray-400">{prioritySourceSelector.columnLabel} column</p>
          </div>

          {/* Source Options */}
          <div className="p-2 border-b border-gray-100 space-y-1 dark:border-gray-800">
            <button
              onClick={() => {
                changePriorityColumnSource(prioritySourceSelector.columnId, 'my')
                setPrioritySourceSelector(null)
                setPrioritySourceSearch('')
              }}
              className={clsx(
                "w-full px-3 py-2 text-left text-sm rounded-md flex items-center gap-2",
                prioritySourceSelector.currentSource === 'my'
                  ? "bg-purple-50 text-purple-700 border border-purple-200"
                  : "hover:bg-purple-50 text-gray-700 dark:text-gray-300"
              )}
            >
              <div className="w-6 h-6 rounded-full bg-blue-100 flex items-center justify-center text-xs font-medium text-blue-700">
                {user?.first_name?.[0] || user?.email?.[0]?.toUpperCase() || 'M'}
              </div>
              <span>My Priority</span>
              {prioritySourceSelector.currentSource === 'my' && (
                <Check className="w-4 h-4 ml-auto text-purple-600" />
              )}
            </button>
            <button
              onClick={() => {
                changePriorityColumnSource(prioritySourceSelector.columnId, 'firm')
                setPrioritySourceSelector(null)
                setPrioritySourceSearch('')
              }}
              className={clsx(
                "w-full px-3 py-2 text-left text-sm rounded-md flex items-center gap-2",
                prioritySourceSelector.currentSource === 'firm'
                  ? "bg-purple-50 text-purple-700 border border-purple-200"
                  : "hover:bg-purple-50 text-gray-700 dark:text-gray-300"
              )}
            >
              <div className="w-6 h-6 rounded-full bg-purple-100 flex items-center justify-center">
                <Users className="w-3.5 h-3.5 text-purple-600" />
              </div>
              <span>Firm Priority</span>
              <span className="text-xs text-gray-400">Team average</span>
              {prioritySourceSelector.currentSource === 'firm' && (
                <Check className="w-4 h-4 ml-auto text-purple-600" />
              )}
            </button>
          </div>

          {/* Search Team Members */}
          <div className="p-2 border-b border-gray-100 dark:border-gray-800">
            <input
              type="text"
              autoFocus
              value={prioritySourceSearch}
              onChange={(e) => setPrioritySourceSearch(e.target.value)}
              placeholder="Search team members..."
              className="w-full px-2.5 py-1.5 text-sm border border-gray-200 rounded-md focus:outline-none focus:ring-2 focus:ring-purple-500/30 focus:border-purple-400 dark:border-gray-700"
            />
          </div>

          {/* Team Member List */}
          <div className="max-h-48 overflow-y-auto p-1">
            {teamMembers
              .filter(member =>
                member.id !== user?.id &&
                (!prioritySourceSearch ||
                  `${member.first_name || ''} ${member.last_name || ''} ${member.email}`.toLowerCase().includes(prioritySourceSearch.toLowerCase()))
              )
              .map(member => {
                const name = `${member.first_name || ''} ${member.last_name || ''}`.trim() || member.email
                const initials = member.first_name?.[0] || member.email[0]?.toUpperCase() || '?'
                const isSelected = prioritySourceSelector.currentSource === 'user' && prioritySourceSelector.currentUserId === member.id
                return (
                  <button
                    key={member.id}
                    onClick={() => {
                      changePriorityColumnSource(prioritySourceSelector.columnId, 'user', member.id, name)
                      setPrioritySourceSelector(null)
                      setPrioritySourceSearch('')
                    }}
                    className={clsx(
                      "w-full px-3 py-2 text-left text-sm rounded-md flex items-center gap-2",
                      isSelected
                        ? "bg-purple-50 text-purple-700 border border-purple-200"
                        : "hover:bg-purple-50 text-gray-700 dark:text-gray-300"
                    )}
                  >
                    <div className={clsx(
                      "w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium",
                      isSelected ? "bg-purple-200 text-purple-700" : "bg-gray-100 text-gray-700 dark:text-gray-300 dark:bg-gray-800"
                    )}>
                      {initials}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="truncate">{name}</div>
                      {member.first_name && (
                        <div className="text-xs text-gray-400 truncate">{member.email}</div>
                      )}
                    </div>
                    {isSelected && (
                      <Check className="w-4 h-4 text-purple-600 flex-shrink-0" />
                    )}
                  </button>
                )
              })}
            {teamMembers.filter(m =>
              m.id !== user?.id &&
              (!prioritySourceSearch ||
                `${m.first_name || ''} ${m.last_name || ''} ${m.email}`.toLowerCase().includes(prioritySourceSearch.toLowerCase()))
            ).length === 0 && (
              <div className="px-3 py-4 text-center text-sm text-gray-500 dark:text-gray-400">
                {prioritySourceSearch ? 'No matching team members' : 'No other team members'}
              </div>
            )}
          </div>

          {/* Close Button */}
          <div className="p-2 border-t border-gray-100 dark:border-gray-800">
            <button
              onClick={() => {
                setPrioritySourceSelector(null)
                setPrioritySourceSearch('')
              }}
              className="w-full px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700 hover:bg-gray-50 rounded-md dark:hover:text-gray-200 dark:hover:bg-gray-800 dark:text-gray-400"
            >
              Cancel
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* Column Management Modal */}
      {showColumnSettings && createPortal(
        <div className="fixed inset-0 z-[9999] flex items-center justify-center" onClick={() => setShowColumnSettings(false)}>
          <div className="absolute inset-0 bg-black/40" />
          <div
            className="relative bg-white rounded-xl shadow-2xl border border-gray-200 w-[680px] max-h-[520px] flex flex-col animate-in fade-in zoom-in-95 duration-150 dark:border-gray-700 dark:bg-gray-800"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-200 dark:border-gray-700">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Manage Columns</h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setDraftColumns(baseColumns.map(c => ({ ...c })))}
                  className="text-xs text-blue-600 hover:text-blue-700 font-medium px-2 py-1 rounded hover:bg-blue-50 transition-colors"
                >
                  Reset to Default
                </button>
                <button onClick={() => setShowColumnSettings(false)} className="p-1 rounded-md hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors dark:hover:text-gray-300 dark:hover:bg-gray-700">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Body — two-panel layout */}
            <div className="flex flex-1 min-h-0 divide-x divide-gray-200 dark:divide-gray-700">
              {/* Left: Available columns */}
              <div className="w-1/2 flex flex-col">
                <div className="px-4 py-2.5 border-b border-gray-100 dark:border-gray-800">
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide dark:text-gray-400">Available</p>
                </div>
                <div className="flex-1 overflow-y-auto p-2">
                  {(() => {
                    const available = draftColumns.filter(c => !c.visible && c.id !== 'select')
                    const categories = Object.entries(COLUMN_CATEGORIES) as [string, { label: string }][]
                    const grouped = categories.map(([cat, info]) => ({
                      category: cat,
                      label: info.label,
                      cols: available.filter(c => c.category === cat)
                    })).filter(g => g.cols.length > 0)

                    if (available.length === 0) {
                      return (
                        <div className="flex items-center justify-center h-full text-xs text-gray-400 py-8">
                          All columns are visible
                        </div>
                      )
                    }

                    return grouped.map(group => (
                      <div key={group.category} className="mb-2">
                        <div className="px-2 py-1 text-[10px] font-semibold text-gray-400 uppercase tracking-wider">
                          {group.label}
                        </div>
                        {group.cols.map(col => (
                          <button
                            key={col.id}
                            onClick={() => {
                              setDraftColumns(prev => {
                                const withoutCol = prev.filter(c => c.id !== col.id)
                                return [...withoutCol, { ...col, visible: true }]
                              })
                            }}
                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md hover:bg-blue-50 text-left transition-colors group/avail"
                          >
                            <Plus className="w-3.5 h-3.5 text-gray-300 group-hover/avail:text-blue-500 transition-colors" />
                            <span className="text-xs text-gray-600 group-hover/avail:text-gray-900 flex-1 dark:text-gray-400">{col.label}</span>
                            <ChevronRight className="w-3 h-3 text-gray-300 group-hover/avail:text-blue-500 transition-colors" />
                          </button>
                        ))}
                      </div>
                    ))
                  })()}
                </div>
              </div>

              {/* Right: Selected columns (drag to reorder) */}
              <div className="w-1/2 flex flex-col">
                <div className="px-4 py-2.5 border-b border-gray-100 dark:border-gray-800">
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide dark:text-gray-400">
                    Selected
                    <span className="ml-1.5 text-gray-400 font-normal normal-case">
                      ({draftColumns.filter(c => c.visible && c.id !== 'select').length})
                    </span>
                  </p>
                </div>
                <div className="flex-1 overflow-y-auto p-2">
                  {draftColumns.filter(c => c.visible && c.id !== 'select').map((col) => (
                    <div
                      key={col.id}
                      className={clsx(
                        'flex items-center gap-1.5 px-2 py-1.5 rounded-md transition-colors',
                        draggedColumn === col.id ? 'opacity-30 bg-gray-100 dark:bg-gray-800' : 'hover:bg-gray-50'
                      )}
                      draggable
                      onDragStart={() => setDraggedColumn(col.id)}
                      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }}
                      onDrop={() => {
                        if (draggedColumn) {
                          setDraftColumns(prev => {
                            const arr = [...prev]
                            const from = arr.findIndex(c => c.id === draggedColumn)
                            const to = arr.findIndex(c => c.id === col.id)
                            if (from === -1 || to === -1) return prev
                            const [moved] = arr.splice(from, 1)
                            arr.splice(to, 0, moved)
                            return arr
                          })
                          setDraggedColumn(null)
                        }
                      }}
                      onDragEnd={() => setDraggedColumn(null)}
                    >
                      <GripVertical className="w-3 h-3 text-gray-300 cursor-grab flex-shrink-0" />
                      <span className="text-xs text-gray-700 flex-1 truncate dark:text-gray-300">{col.label}</span>
                      {(col.canUnpin !== false || !col.pinned) ? (
                        <button
                          onClick={() => {
                            setDraftColumns(prev => prev.map(c => {
                              if (c.id !== col.id) return c
                              if (c.pinned && c.canUnpin === false) return c
                              return { ...c, pinned: !c.pinned }
                            }))
                          }}
                          className={clsx(
                            'p-0.5 rounded transition-colors flex-shrink-0',
                            col.pinned ? 'text-blue-600 hover:text-blue-700' : 'text-gray-300 hover:text-gray-500'
                          )}
                          title={col.pinned ? 'Unpin column' : 'Pin column'}
                        >
                          <Pin className="w-3 h-3" />
                        </button>
                      ) : (
                        <Pin className="w-3 h-3 text-blue-600 opacity-50 flex-shrink-0" title="This column cannot be unpinned" />
                      )}
                      <button
                        onClick={() => {
                          setDraftColumns(prev => prev.map(c => c.id === col.id ? { ...c, visible: false } : c))
                        }}
                        className="p-0.5 rounded text-gray-300 hover:text-red-500 transition-colors flex-shrink-0"
                        title="Remove column"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-gray-200 dark:border-gray-700">
              <button
                onClick={() => setShowColumnSettings(false)}
                className="px-3 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-800 hover:bg-gray-100 rounded-md transition-colors dark:hover:bg-gray-700 dark:text-gray-400"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  setColumns(draftColumns)
                  setShowColumnSettings(false)
                }}
                className="px-4 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors"
              >
                Save
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

// ============================================================================
// Inline Insert Row Component - appears in the table when Ctrl+I is pressed
// ============================================================================

interface InlineInsertRowProps {
  rowIndex: number
  densityRowHeight: number
  densityConfig: typeof DENSITY_CONFIG['comfortable']
  totalTableWidth: number
  visibleColumns: ColumnConfig[]
  existingAssetIds: string[]
  inputRef: React.RefObject<HTMLInputElement>
  onInsert: (assetId: string, symbol: string) => Promise<boolean>
  onCancel: () => void
}

function InlineInsertRow({
  rowIndex,
  densityRowHeight,
  densityConfig,
  totalTableWidth,
  visibleColumns,
  existingAssetIds,
  inputRef,
  onInsert,
  onCancel
}: InlineInsertRowProps) {
  const [inputValue, setInputValue] = useState('')
  const [isSearching, setIsSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [isInserting, setIsInserting] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const [dropdownPosition, setDropdownPosition] = useState<{ top: number; left: number } | null>(null)

  // Focus input on mount
  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.focus()
    }
  }, [inputRef])

  // Search function
  const performSearch = useCallback(async (query: string) => {
    if (!query.trim()) {
      setSearchResults([])
      return
    }

    setIsSearching(true)
    try {
      const { data, error } = await supabase
        .from('assets')
        .select('id, symbol, company_name, sector')
        .or(`symbol.ilike.%${query}%,company_name.ilike.%${query}%`)
        .limit(8)

      if (!error && data) {
        setSearchResults(data)
      }
    } catch (e) {
      console.error('Search error:', e)
    } finally {
      setIsSearching(false)
    }
  }, [])

  // Debounced search
  useEffect(() => {
    if (!inputValue.trim()) {
      setSearchResults([])
      return
    }

    const timer = setTimeout(() => {
      performSearch(inputValue)
    }, 150)

    return () => clearTimeout(timer)
  }, [inputValue, performSearch])

  // Reset selected index when results change
  useEffect(() => {
    setSelectedIndex(0)
  }, [searchResults])

  // Update dropdown position when results appear
  useEffect(() => {
    if (searchResults.length > 0 && rowRef.current) {
      const rect = rowRef.current.getBoundingClientRect()
      setDropdownPosition({
        top: rect.bottom + 4,
        left: rect.left + 40 // Offset for alignment
      })
    } else {
      setDropdownPosition(null)
    }
  }, [searchResults.length])

  // Handle insert and clear input for continued adding
  const handleInsert = async (assetId: string, symbol: string) => {
    if (isInserting) return
    setIsInserting(true)
    const success = await onInsert(assetId, symbol)
    setIsInserting(false)
    if (success) {
      setInputValue('')
      setSearchResults([])
      // Use requestAnimationFrame to refocus after the current render cycle
      requestAnimationFrame(() => {
        inputRef.current?.focus()
      })
    }
  }

  // Handle keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      if (searchResults.length > 0) {
        e.preventDefault()
        setSelectedIndex(prev => Math.min(prev + 1, searchResults.length - 1))
      }
    } else if (e.key === 'ArrowUp') {
      if (searchResults.length > 0 && selectedIndex > 0) {
        e.preventDefault()
        setSelectedIndex(prev => prev - 1)
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (searchResults.length > 0 && searchResults[selectedIndex]) {
        const asset = searchResults[selectedIndex]
        handleInsert(asset.id, asset.symbol)
      } else if (inputValue.trim()) {
        const exactMatch = searchResults.find(
          a => a.symbol.toUpperCase() === inputValue.toUpperCase()
        )
        if (exactMatch) {
          handleInsert(exactMatch.id, exactMatch.symbol)
        }
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onCancel()
    }
  }

  // Calculate position - should appear below the selected row
  const yPosition = (rowIndex + 1) * densityRowHeight

  return (
    <>
      <div
        ref={rowRef}
        className="pro-table-row absolute top-0 left-0 w-full bg-blue-50 border-y border-blue-300"
        style={{
          height: densityRowHeight,
          transform: `translateY(${yPosition}px)`,
          minWidth: totalTableWidth,
          zIndex: 10
        }}
      >
        <div className="flex items-center" style={{ minWidth: totalTableWidth, height: densityRowHeight }}>
          {visibleColumns.map((col) => (
            <div
              key={col.id}
              className={clsx(
                'h-full flex items-center',
                densityConfig.padding,
                densityConfig.fontSize
              )}
              style={{ width: col.width, minWidth: col.minWidth }}
            >
              {col.id === 'select' && (
                <Plus className="h-4 w-4 text-blue-500" />
              )}
              {col.id === 'ticker' && (
                <div className="flex-1 flex items-center gap-2">
                  <input
                    ref={inputRef}
                    type="text"
                    value={inputValue}
                    onChange={(e) => setInputValue(e.target.value.toUpperCase())}
                    onKeyDown={handleKeyDown}
                    placeholder="Type ticker..."
                    className="flex-1 bg-transparent border-none outline-none text-sm text-gray-900 placeholder:text-gray-400 dark:text-white"
                    disabled={isInserting}
                  />
                  {isSearching && (
                    <Loader2 className="h-3.5 w-3.5 text-gray-400 animate-spin" />
                  )}
                  {isInserting && (
                    <Loader2 className="h-3.5 w-3.5 text-blue-500 animate-spin" />
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Search results dropdown - using portal to escape overflow:hidden */}
      {searchResults.length > 0 && dropdownPosition && createPortal(
        <div
          ref={dropdownRef}
          className="fixed z-[9999] w-80 bg-white border border-gray-200 rounded-lg shadow-xl overflow-hidden dark:border-gray-700 dark:bg-gray-800"
          style={{ top: dropdownPosition.top, left: dropdownPosition.left }}
        >
          {searchResults.map((asset, idx) => (
            <button
              key={asset.id}
              onClick={() => handleInsert(asset.id, asset.symbol)}
              onMouseEnter={() => setSelectedIndex(idx)}
              className={clsx(
                'w-full px-3 py-2 text-left flex items-center justify-between hover:bg-gray-50 transition-colors dark:hover:bg-gray-800',
                idx === selectedIndex && 'bg-blue-50'
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-gray-900 dark:text-white">{asset.symbol}</span>
                  <span className="text-xs text-gray-500 truncate dark:text-gray-400">{asset.company_name}</span>
                </div>
                {asset.sector && (
                  <span className="text-xs text-gray-400">{asset.sector}</span>
                )}
              </div>
              <Plus className="h-4 w-4 text-gray-400 flex-shrink-0" />
            </button>
          ))}
          <div className="px-3 py-1.5 text-xs text-gray-400 border-t border-gray-100 bg-gray-50 dark:border-gray-800 dark:bg-gray-900">
            ↑↓ navigate · Enter add · Esc exit
          </div>
        </div>,
        document.body
      )}
    </>
  )
}

// ============================================================================

interface InlineAddRowProps {
  listId: string
  existingAssetIds: string[]
  columns: ColumnConfig[]
  density: DensityMode
  densityConfig: typeof DENSITY_CONFIG['comfortable']
  totalTableWidth: number
  queryClient: any
  user: any
  inputRef?: React.RefObject<HTMLInputElement>
  onExitUp?: () => void // Called when user presses up arrow to exit
}

function InlineAddRow({
  listId,
  existingAssetIds,
  columns,
  density,
  densityConfig,
  totalTableWidth,
  queryClient,
  user,
  inputRef: externalInputRef,
  onExitUp
}: InlineAddRowProps) {
  const [inputValue, setInputValue] = useState('')
  const [isFocused, setIsFocused] = useState(false)
  const [isSearching, setIsSearching] = useState(false)
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null)
  const internalInputRef = useRef<HTMLInputElement>(null)
  const inputRef = externalInputRef || internalInputRef
  const dropdownRef = useRef<HTMLDivElement>(null)

  // Search function
  const performSearch = useCallback(async (query: string) => {
    if (!query.trim()) {
      setSearchResults([])
      return
    }

    setIsSearching(true)
    try {
      const { data, error } = await supabase
        .from('assets')
        .select('id, symbol, company_name, sector')
        .or(`symbol.ilike.%${query}%,company_name.ilike.%${query}%`)
        .limit(8)

      if (!error && data) {
        setSearchResults(data)
      }
    } catch (e) {
      console.error('Search error:', e)
    } finally {
      setIsSearching(false)
    }
  }, [existingAssetIds])

  // Debounced search effect
  useEffect(() => {
    if (!inputValue.trim()) {
      setSearchResults([])
      return
    }

    const timer = setTimeout(() => {
      performSearch(inputValue)
    }, 150)

    return () => clearTimeout(timer)
  }, [inputValue, performSearch])

  // Parse tickers from pasted text (handles Excel, Word, PDF, etc.)
  const parseTickers = (input: string): string[] => {
    return input
      .toUpperCase()
      .split(/[,\s;\n\r\t]+/)
      .map(t => t.trim())
      .filter(t => t.length > 0 && t.length <= 10 && /^[A-Z0-9.^-]+$/.test(t))
  }

  // Add asset mutation
  const addAsset = async (assetId: string, symbol: string) => {
    try {
      const { error } = await supabase
        .from('asset_list_items')
        .insert({
          list_id: listId,
          asset_id: assetId,
          added_by: user?.id
        })

      if (error) throw error

      queryClient.invalidateQueries({ queryKey: ['asset-list-items', listId] })
      queryClient.invalidateQueries({ queryKey: ['asset-lists'] })
      setInputValue('')
      setSearchResults([])
      setFeedback({ type: 'success', message: `Added ${symbol}` })
      setTimeout(() => setFeedback(null), 1500)
      inputRef.current?.focus()
    } catch (e) {
      setFeedback({ type: 'error', message: 'Failed to add' })
      setTimeout(() => setFeedback(null), 2000)
    }
  }

  // Handle paste - supports multiple tickers from Excel, Word, PDF, etc.
  const handlePaste = async (e: React.ClipboardEvent) => {
    const pastedText = e.clipboardData.getData('text')
    const tickers = parseTickers(pastedText)

    // If single ticker or less, let default behavior handle it
    if (tickers.length <= 1) return

    e.preventDefault()
    setIsSearching(true)
    setFeedback(null)

    try {
      // Lookup all tickers in batch
      const { data: assets, error } = await supabase
        .from('assets')
        .select('id, symbol, company_name')
        .in('symbol', tickers)

      if (error) throw error

      const assetMap = new Map(assets?.map(a => [a.symbol, a]) || [])

      // Separate valid and not-found
      const toAdd: { id: string; symbol: string }[] = []
      const notFound: string[] = []

      for (const ticker of tickers) {
        const asset = assetMap.get(ticker)
        if (!asset) {
          notFound.push(ticker)
        } else {
          toAdd.push({ id: asset.id, symbol: asset.symbol })
        }
      }

      // Add all valid tickers
      if (toAdd.length > 0) {
        const insertData = toAdd.map(a => ({
          list_id: listId,
          asset_id: a.id,
          added_by: user?.id
        }))

        const { error: insertError } = await supabase
          .from('asset_list_items')
          .insert(insertData)

        if (insertError) throw insertError

        queryClient.invalidateQueries({ queryKey: ['asset-list-items', listId] })
        queryClient.invalidateQueries({ queryKey: ['asset-lists'] })
      }

      // Show feedback
      const parts: string[] = []
      if (toAdd.length > 0) parts.push(`Added ${toAdd.length}`)
      if (notFound.length > 0) parts.push(`${notFound.length} not found`)

      setFeedback({
        type: toAdd.length > 0 ? 'success' : 'error',
        message: parts.join(', ')
      })
      setTimeout(() => setFeedback(null), 3000)
      setInputValue('')

    } catch (e) {
      console.error('Paste error:', e)
      setFeedback({ type: 'error', message: 'Failed to add tickers' })
      setTimeout(() => setFeedback(null), 2000)
    } finally {
      setIsSearching(false)
    }
  }

  // Handle keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      if (searchResults.length > 0) {
        e.preventDefault()
        setSelectedIndex(prev => Math.min(prev + 1, searchResults.length - 1))
      }
    } else if (e.key === 'ArrowUp') {
      if (searchResults.length > 0 && selectedIndex > 0) {
        // Navigate within search results
        e.preventDefault()
        setSelectedIndex(prev => prev - 1)
      } else {
        // Exit up to table
        e.preventDefault()
        inputRef.current?.blur()
        onExitUp?.()
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (searchResults.length > 0 && searchResults[selectedIndex]) {
        const asset = searchResults[selectedIndex]
        addAsset(asset.id, asset.symbol)
      } else if (inputValue.trim()) {
        // Try exact match
        const exactMatch = searchResults.find(
          a => a.symbol.toUpperCase() === inputValue.toUpperCase()
        )
        if (exactMatch) {
          addAsset(exactMatch.id, exactMatch.symbol)
        }
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setInputValue('')
      setSearchResults([])
      inputRef.current?.blur()
    }
  }

  // Close dropdown on click outside
  useEffect(() => {
    if (searchResults.length === 0) return
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (
        rowRef.current && !rowRef.current.contains(target) &&
        dropdownRef.current && !dropdownRef.current.contains(target)
      ) {
        setSearchResults([])
        setInputValue('')
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [searchResults.length])

  // Close dropdown on blur (click away from input)
  const handleBlur = useCallback(() => {
    // Small delay so click on dropdown item can fire first
    setTimeout(() => {
      if (!dropdownRef.current?.contains(document.activeElement)) {
        setSearchResults([])
      }
    }, 150)
  }, [])

  // Reset selected index when results change
  useEffect(() => {
    setSelectedIndex(0)
  }, [searchResults])

  const densityRowHeight = densityConfig.rowHeight
  const [dropdownPosition, setDropdownPosition] = useState<{ top: number; left: number } | null>(null)
  const rowRef = useRef<HTMLDivElement>(null)

  // Update dropdown position when input is focused or results change
  useEffect(() => {
    if (searchResults.length > 0 && rowRef.current) {
      const rect = rowRef.current.getBoundingClientRect()
      setDropdownPosition({
        top: rect.top, // Anchor to top of input row (dropdown renders upward)
        left: rect.left + 32 // Offset for the select column
      })
    } else {
      setDropdownPosition(null)
    }
  }, [searchResults.length])

  return (
    <>
      {/* Add ticker bar — clean single row */}
      <div
        ref={rowRef}
        className={clsx(
          'flex items-center gap-2 px-3 border-t cursor-text transition-colors',
          isFocused
            ? 'border-blue-200 bg-blue-50/30'
            : 'border-gray-200 bg-gray-50/50 hover:bg-gray-50 dark:hover:bg-gray-800 dark:border-gray-700'
        )}
        style={{ minWidth: totalTableWidth, height: densityRowHeight }}
        onClick={() => inputRef.current?.focus()}
      >
        <Plus className={clsx('h-3.5 w-3.5 flex-shrink-0 transition-colors', isFocused ? 'text-blue-400' : 'text-gray-300')} />
        <input
          ref={inputRef}
          type="text"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onFocus={() => setIsFocused(true)}
          onBlur={() => { setIsFocused(false); handleBlur() }}
          placeholder={isFocused ? 'Search by ticker or name...' : 'Add ticker...'}
          className="flex-1 bg-transparent border-none outline-none text-xs text-gray-700 placeholder:text-gray-400 dark:text-gray-300"
        />
        {isSearching && (
          <Loader2 className="h-3 w-3 text-blue-400 animate-spin flex-shrink-0" />
        )}
        {feedback && (
          <span className={clsx(
            'text-[11px] font-medium flex-shrink-0 transition-opacity',
            feedback.type === 'success' ? 'text-green-600' : 'text-red-500'
          )}>
            {feedback.message}
          </span>
        )}
      </div>

      {/* Search results dropdown - rendered above the input row via portal */}
      {searchResults.length > 0 && dropdownPosition && createPortal(
        <div
          ref={dropdownRef}
          className="fixed z-[9999] w-80 bg-white border border-gray-200 rounded-lg shadow-xl overflow-hidden dark:border-gray-700 dark:bg-gray-800"
          style={{ bottom: window.innerHeight - dropdownPosition.top + 4, left: dropdownPosition.left }}
        >
          <div className="px-3 py-1.5 text-xs text-gray-400 border-b border-gray-100 bg-gray-50 dark:border-gray-800 dark:bg-gray-900">
            ↑↓ navigate · Enter add · Esc clear
          </div>
          {searchResults.map((asset, idx) => (
            <button
              key={asset.id}
              onClick={() => addAsset(asset.id, asset.symbol)}
              onMouseEnter={() => setSelectedIndex(idx)}
              className={clsx(
                'w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-gray-50 transition-colors dark:hover:bg-gray-800',
                idx === selectedIndex && 'bg-blue-50'
              )}
            >
              <span className="font-semibold text-gray-900 flex-shrink-0 dark:text-white">{asset.symbol}</span>
              <span className="text-xs text-gray-500 truncate flex-1 min-w-0 dark:text-gray-400">{asset.company_name}</span>
              {asset.sector && (
                <span className="text-[10px] text-gray-400 flex-shrink-0">{asset.sector}</span>
              )}
              <Plus className="h-3.5 w-3.5 text-gray-400 flex-shrink-0" />
            </button>
          ))}
        </div>,
        document.body
      )}

    </>
  )
}

export default AssetTableView
