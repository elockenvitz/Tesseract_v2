import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useAuth } from './useAuth'
import { useOrganization } from '../contexts/OrganizationContext'
import {
  reconcilePortfolioSnapshot,
  recordReconciliationRun,
} from '../lib/services/trade-reconciliation-service'
import { summarizeSnapshotRows } from '../lib/pilot/holdings-ingest-contract'
import {
  writeHoldingsSnapshot,
  describeWriteFailure,
  HoldingsSnapshotConflictError,
} from '../lib/services/holdings-snapshot-write'

// ─── Types ────────────────────────────────────────────────────

export interface HoldingsUploadConfig {
  id: string
  organization_id: string
  portfolio_id: string | null
  name: string
  description: string | null
  column_mappings: Record<string, string>
  skip_rows: number
  date_format: string
  is_default: boolean
  source_label: string | null
  created_at: string
}

export interface ParsedPosition {
  symbol: string
  shares: number
  price: number | null
  /**
   * The price cell exactly as the file held it. See the parse loop.
   *
   * Optional so existing constructors of this type keep compiling; a consumer
   * that needs it falls back to the parsed `price`, which loses only the
   * missing-vs-invalid distinction this field exists to preserve.
   */
  raw_price?: string | null
  market_value: number | null
  cost_basis: number | null
  weight_pct: number | null
  sector: string | null
  asset_class: string | null
  asset_id: string | null // resolved from assets table
  warning: string | null  // e.g., "Symbol not found in asset database"
}

export interface ParseResult {
  positions: ParsedPosition[]
  warnings: string[]
  errors: string[]
  totalRows: number
  skippedRows: number
}

export interface UploadLogEntry {
  id: string
  portfolio_id: string
  snapshot_id: string | null
  filename: string
  snapshot_date: string
  positions_count: number
  warnings: any[]
  errors: any[]
  status: 'success' | 'partial' | 'failed'
  uploaded_by: string
  created_at: string
}

// ─── Standard field keys recognized by the upload system ─────

export const STANDARD_FIELDS = [
  { key: 'symbol', label: 'Symbol / Ticker', required: true },
  { key: 'shares', label: 'Shares / Quantity', required: true },
  { key: 'price', label: 'Price', required: false },
  { key: 'market_value', label: 'Market Value', required: false },
  { key: 'cost_basis', label: 'Cost Basis', required: false },
  { key: 'weight_pct', label: 'Weight %', required: false },
  { key: 'sector', label: 'Sector', required: false },
  { key: 'asset_class', label: 'Asset Class', required: false },
] as const

// ─── CSV Parsing ─────────────────────────────────────────────

function parseCSV(text: string, skipRows: number): string[][] {
  const lines = text.split(/\r?\n/).filter(l => l.trim())
  return lines.slice(skipRows).map(line => {
    const cells: string[] = []
    let current = ''
    let inQuotes = false
    for (const char of line) {
      if (char === '"') { inQuotes = !inQuotes; continue }
      if (char === ',' && !inQuotes) { cells.push(current.trim()); current = ''; continue }
      current += char
    }
    cells.push(current.trim())
    return cells
  })
}

function parseNumber(val: string | undefined): number | null {
  if (!val) return null
  const cleaned = val.replace(/[$,%\s]/g, '')
  const num = Number(cleaned)
  return isNaN(num) ? null : num
}

export function parseHoldingsCSV(
  csvText: string,
  columnMappings: Record<string, string>,
  skipRows: number = 0
): ParseResult {
  const rows = parseCSV(csvText, skipRows)
  if (rows.length < 2) return { positions: [], warnings: [], errors: ['File has no data rows'], totalRows: 0, skippedRows: skipRows }

  const headers = rows[0].map(h => h.trim())
  const dataRows = rows.slice(1)

  // Build column index map
  const colIndex: Record<string, number> = {}
  for (const [field, csvHeader] of Object.entries(columnMappings)) {
    const idx = headers.findIndex(h => h.toLowerCase() === csvHeader.toLowerCase())
    if (idx >= 0) colIndex[field] = idx
  }

  if (colIndex['symbol'] === undefined) {
    return { positions: [], warnings: [], errors: ['Symbol column not found in CSV headers'], totalRows: dataRows.length, skippedRows: skipRows }
  }
  if (colIndex['shares'] === undefined) {
    return { positions: [], warnings: [], errors: ['Shares/Quantity column not found in CSV headers'], totalRows: dataRows.length, skippedRows: skipRows }
  }

  const positions: ParsedPosition[] = []
  const warnings: string[] = []
  const errors: string[] = []

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i]
    const symbol = row[colIndex['symbol']]?.trim()
    if (!symbol) { warnings.push(`Row ${i + 2}: empty symbol, skipped`); continue }

    const sharesVal = parseNumber(row[colIndex['shares']])
    if (sharesVal === null) { warnings.push(`Row ${i + 2}: invalid shares for ${symbol}, skipped`); continue }

    positions.push({
      symbol: symbol.toUpperCase(),
      shares: sharesVal,
      price: colIndex['price'] !== undefined ? parseNumber(row[colIndex['price']]) : null,
      // Kept alongside the parsed number because `parseNumber` maps an EMPTY
      // cell and an unparseable one ("N/A") to the same null. The ingest
      // contract has to tell a missing price from an invalid one, and from an
      // explicit zero, so the raw cell is carried through unmodified.
      raw_price: colIndex['price'] !== undefined ? (row[colIndex['price']] ?? null) : null,
      market_value: colIndex['market_value'] !== undefined ? parseNumber(row[colIndex['market_value']]) : null,
      cost_basis: colIndex['cost_basis'] !== undefined ? parseNumber(row[colIndex['cost_basis']]) : null,
      weight_pct: colIndex['weight_pct'] !== undefined ? parseNumber(row[colIndex['weight_pct']]) : null,
      sector: colIndex['sector'] !== undefined ? row[colIndex['sector']]?.trim() || null : null,
      asset_class: colIndex['asset_class'] !== undefined ? row[colIndex['asset_class']]?.trim() || null : null,
      asset_id: null,
      warning: null,
    })
  }

  return { positions, warnings, errors, totalRows: dataRows.length, skippedRows: skipRows }
}

// ─── Auto-detect column mappings ─────────────────────────────

const HEADER_ALIASES: Record<string, string[]> = {
  symbol: ['symbol', 'ticker', 'security', 'cusip', 'isin', 'security id', 'instrument'],
  shares: ['shares', 'quantity', 'qty', 'units', 'position', 'shares/par'],
  price: ['price', 'last price', 'close', 'closing price', 'market price', 'px'],
  market_value: ['market value', 'mkt val', 'market val', 'mv', 'value', 'notional'],
  cost_basis: ['cost', 'cost basis', 'avg cost', 'book value', 'book cost'],
  weight_pct: ['weight', 'weight %', 'wt%', 'pct', 'allocation', '%'],
  sector: ['sector', 'gics sector', 'industry sector'],
  asset_class: ['asset class', 'asset type', 'security type', 'type'],
}

export function autoDetectMappings(headers: string[]): Record<string, string> {
  const mappings: Record<string, string> = {}
  const normalizedHeaders = headers.map(h => h.toLowerCase().trim())

  for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
    for (const alias of aliases) {
      const idx = normalizedHeaders.findIndex(h => h === alias)
      if (idx >= 0 && !Object.values(mappings).includes(headers[idx])) {
        mappings[field] = headers[idx]
        break
      }
    }
  }

  return mappings
}

// ─── Hook ────────────────────────────────────────────────────

export function useHoldingsUpload(portfolioId: string | undefined) {
  const { user } = useAuth()
  const { currentOrgId } = useOrganization()
  const queryClient = useQueryClient()

  // Fetch upload configs for current org
  const { data: configs = [] } = useQuery({
    queryKey: ['holdings-upload-configs', currentOrgId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('holdings_upload_configs')
        .select('*')
        .eq('organization_id', currentOrgId!)
        .order('name')
      if (error) throw error
      return (data || []) as HoldingsUploadConfig[]
    },
    enabled: !!currentOrgId,
  })

  // Fetch upload history
  const { data: uploadHistory = [] } = useQuery({
    queryKey: ['holdings-upload-log', portfolioId],
    queryFn: async () => {
      let query = supabase
        .from('holdings_upload_log')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(20)

      if (portfolioId) query = query.eq('portfolio_id', portfolioId)

      const { data, error } = await query
      if (error) throw error
      return (data || []) as UploadLogEntry[]
    },
    enabled: !!currentOrgId,
  })

  // Resolve symbols against assets table
  const resolveSymbols = async (symbols: string[]): Promise<Map<string, string>> => {
    const { data } = await supabase
      .from('assets')
      .select('id, symbol')
      .in('symbol', symbols)
    const map = new Map<string, string>()
    for (const a of data || []) map.set(a.symbol, a.id)
    return map
  }

  // Upload holdings
  const uploadMutation = useMutation({
    mutationFn: async ({
      positions,
      snapshotDate,
      source = 'manual_upload',
      filename,
      configId,
      replaceExisting,
    }: {
      positions: ParsedPosition[]
      snapshotDate: string
      source?: string
      filename: string
      configId?: string
      /**
       * Replace holdings that already exist for this portfolio and date.
       * Left out, an existing snapshot is reported back as a
       * `HoldingsSnapshotConflictError` rather than overwritten, because
       * replacing one can discard position changes that executed trades made
       * in place. See `holdings-snapshot-write`.
       */
      replaceExisting?: boolean
    }) => {
      if (!user?.id || !currentOrgId || !portfolioId) throw new Error('Missing context')

      // Resolve symbols
      const symbolMap = await resolveSymbols(positions.map(p => p.symbol))
      const resolved = positions.map(p => ({
        ...p,
        asset_id: symbolMap.get(p.symbol) || null,
        warning: symbolMap.has(p.symbol) ? null : `Symbol "${p.symbol}" not found in asset database`,
      }))

      // A row whose PRICE is missing or unreadable used to produce no warning
      // at all, so an import of rows the product cannot value was logged
      // `status: 'success'`; `warnings` only ever held unresolved symbols. The
      // snapshot total also treated an absent market value as zero.
      //
      // Nothing is rejected on this path and nothing is coerced: every row
      // still lands in `portfolio_holdings_positions`, whose `price` is
      // nullable, exactly as supplied. What changes is that the log says so.
      const summary = summarizeSnapshotRows(
        resolved.map(p => ({
          symbol: p.symbol,
          assetId: p.asset_id,
          rawPrice: p.raw_price ?? (p.price != null ? String(p.price) : null),
          marketValue: p.market_value,
        })),
      )
      const warnings = summary.warnings
      const totalMarketValue = summary.totalMarketValue

      // `snapshot_id` is filled in by writeHoldingsSnapshot, which owns the
      // row it belongs to.
      const positionRows = resolved.map(p => ({
        portfolio_id: portfolioId,
        organization_id: currentOrgId,
        asset_id: p.asset_id,
        symbol: p.symbol,
        shares: p.shares,
        price: p.price,
        market_value: p.market_value,
        cost_basis: p.cost_basis,
        weight_pct: p.weight_pct,
        sector: p.sector,
        asset_class: p.asset_class,
      }))

      // The snapshot and its positions, including what to do when this
      // portfolio and date already have holdings. This used to be a plain
      // `.insert()` on the snapshot, which meant a second upload for the same
      // date showed the raw unique-constraint message, and a half-finished
      // first attempt blocked the date permanently. See
      // `holdings-snapshot-write` for the whole of why.
      const write = await writeHoldingsSnapshot({
        portfolioId,
        organizationId: currentOrgId,
        snapshotDate,
        source,
        uploadedBy: user.id,
        totalMarketValue,
        totalPositions: resolved.length,
        positionRows,
        replaceExisting,
      })

      if (!write.ok) {
        const message = describeWriteFailure(write)
        // A conflict is a question for the person uploading, so it carries
        // the facts needed to ask it. Everything else is a plain failure.
        if (write.reason === 'conflict') {
          throw new HoldingsSnapshotConflictError(write.conflict, message)
        }
        throw new Error(message)
      }

      const snapshotId = write.snapshotId

      /*
       * Log the upload.
       *
       * The error was previously discarded, so a rejected audit row looked
       * identical to a written one from here. That matters: production holds
       * 29 snapshots carrying an `uploaded_by` and ZERO rows in this table,
       * and with the error thrown away there is no way to tell from the code
       * whether those uploads were logged and lost or never logged at all.
       *
       * Still non-blocking. The snapshot is committed and the upload really
       * did succeed; a missing audit row must not be reported to the user as
       * a failed upload. That is the mistake corrected in `holdings-api`,
       * where the same "non-blocking" line turned a successful upload into an
       * HTTP 500. Read the error, record it, carry on.
       */
      const { error: uploadLogError } = await supabase
        .from('holdings_upload_log')
        .insert({
          organization_id: currentOrgId,
          portfolio_id: portfolioId,
          snapshot_id: snapshotId,
          config_id: configId || null,
          filename,
          snapshot_date: snapshotDate,
          positions_count: resolved.length,
          warnings,
          // Derived, not asserted. See summarizeSnapshotRows.
          status: summary.status,
          uploaded_by: user.id,
        })

      if (uploadLogError) {
        console.error(
          '[HoldingsUpload] audit log row was NOT written (upload itself succeeded):',
          uploadLogError.message,
        )
      }

      // Reconcile accepted trades since the previous snapshot. The service
      // gates on portfolios.holdings_source internally and no-ops for paper
      // and live_feed portfolios, so this is safe to call unconditionally.
      // Failures here must not fail the upload — the snapshot is already
      // committed. Log and move on.
      let reconcileResult: Awaited<ReturnType<typeof reconcilePortfolioSnapshot>> | null = null
      const reconcileStartedAt = new Date().toISOString()
      try {
        reconcileResult = await reconcilePortfolioSnapshot(portfolioId, snapshotId)
      } catch (e) {
        console.warn('[HoldingsUpload] Reconciliation threw after upload', e)
      }

      // Audit: record the reconciliation run. Only log when something was
      // actually reconciled (skip no-op passes for paper / live_feed / first
      // snapshots where there was nothing to diff).
      if (reconcileResult && reconcileResult.reconciled > 0) {
        try {
          await recordReconciliationRun({
            portfolioId,
            result: reconcileResult,
            startedAt: reconcileStartedAt,
            reviewerId: user.id,
            notes: `Holdings upload: ${filename}`,
          })
        } catch (e) {
          console.warn('[HoldingsUpload] Failed to record reconciliation run', e)
        }
      }

      return {
        snapshotId,
        positionsCount: resolved.length,
        warnings,
        reconciliation: reconcileResult,
        /** True when this upload replaced holdings already on file for the date. */
        replaced: write.replaced,
        /** Position rows the replace removed. Zero on a first upload. */
        removedPositions: write.removedPositions,
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['holdings-snapshots'] })
      queryClient.invalidateQueries({ queryKey: ['holdings-positions'] })
      queryClient.invalidateQueries({ queryKey: ['holdings-upload-log'] })
      queryClient.invalidateQueries({ queryKey: ['portfolio-holdings'] })
      // Reconciliation may have updated accepted_trades + produced new
      // trade_reconciliations rows — refresh the Trade Book views.
      queryClient.invalidateQueries({ queryKey: ['accepted-trades'] })
      queryClient.invalidateQueries({ queryKey: ['trade-reconciliations'] })
      queryClient.invalidateQueries({ queryKey: ['reconciliation-runs'] })
    },
  })

  // Save a column mapping config
  const saveConfig = useMutation({
    mutationFn: async (config: {
      name: string
      column_mappings: Record<string, string>
      skip_rows?: number
      source_label?: string
    }) => {
      if (!currentOrgId || !user?.id) throw new Error('Not authenticated')

      const { data, error } = await supabase
        .from('holdings_upload_configs')
        .insert({
          organization_id: currentOrgId,
          portfolio_id: portfolioId || null,
          name: config.name,
          column_mappings: config.column_mappings,
          skip_rows: config.skip_rows || 0,
          source_label: config.source_label || null,
          created_by: user.id,
        })
        .select()
        .single()

      if (error) throw error
      return data
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['holdings-upload-configs'] })
    },
  })

  return {
    configs,
    uploadHistory,
    uploadMutation,
    saveConfig,
    resolveSymbols,
  }
}
