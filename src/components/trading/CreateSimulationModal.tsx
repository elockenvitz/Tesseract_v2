import { useState, useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { X, Beaker, TrendingUp, TrendingDown } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../hooks/useAuth'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { TextArea } from '../ui/TextArea'
import type { TradeQueueItemWithDetails, BaselineHolding } from '../../types/trading'
import { clsx } from 'clsx'
import { latestSnapshotRows } from '../../lib/holdings/latest-snapshot'
import { buildBaselineHoldings } from '../../lib/trade-lab/baseline-holdings'
import { fetchBookMarks, marksAssetsOf } from '../../lib/portfolio/book-marks'

interface CreateSimulationModalProps {
  isOpen: boolean
  onClose: () => void
  selectedTradeIds: string[]
  onSuccess: () => void
}

export function CreateSimulationModal({
  isOpen,
  onClose,
  selectedTradeIds,
  onSuccess
}: CreateSimulationModalProps) {
  const { user } = useAuth()
  const queryClient = useQueryClient()

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [portfolioId, setPortfolioId] = useState('')

  // Fetch selected trades
  const { data: selectedTrades } = useQuery({
    queryKey: ['trade-queue-items-selected', selectedTradeIds],
    queryFn: async () => {
      if (selectedTradeIds.length === 0) return []

      const { data, error } = await supabase
        .from('trade_queue_items')
        .select(`
          *,
          assets (id, symbol, company_name, sector),
          portfolios (id, name, portfolio_id)
        `)
        .in('id', selectedTradeIds)

      if (error) throw error
      return data as TradeQueueItemWithDetails[]
    },
    enabled: isOpen && selectedTradeIds.length > 0,
  })

  // Fetch portfolios
  const { data: portfolios } = useQuery({
    queryKey: ['portfolios-list'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('portfolios')
        .select('id, name, portfolio_id')
        .order('name')

      if (error) throw error
      return data
    },
    enabled: isOpen,
  })

  // Auto-select portfolio based on selected trades
  useEffect(() => {
    if (selectedTrades && selectedTrades.length > 0) {
      const firstPortfolio = selectedTrades[0].portfolio_id
      const allSamePortfolio = selectedTrades.every(t => t.portfolio_id === firstPortfolio)
      if (allSamePortfolio) {
        setPortfolioId(firstPortfolio)
      }
    }
  }, [selectedTrades])

  // Fetch portfolio holdings for baseline
  const { data: holdings } = useQuery({
    queryKey: ['portfolio-holdings', portfolioId],
    queryFn: async () => {
      const { data: holdingRows, error } = await supabase
        .from('portfolio_holdings')
        .select(`
          *,
          assets (id, symbol, current_symbol, company_name, sector)
        `)
        .eq('portfolio_id', portfolioId)

      if (error) throw error
      // Dated snapshots — a simulation baseline built from every upload would
      // be the sum of the portfolio's whole history.
      const data = latestSnapshotRows(holdingRows ?? [])
      return data
    },
    enabled: isOpen && !!portfolioId,
  })

  /*
   * ONE baseline derivation, read by both the summary below and the insert.
   *
   * The modal used to compute the book twice and differently: the summary
   * printed `shares * h.price` (the CARRYING price) and the insert computed
   * its own `shares * h.price` again. Deriving it once here means the number
   * a PM reads before pressing Create is by construction the number that is
   * persisted -- the two cannot drift, because there is only one of them.
   */
  const { data: baseline } = useQuery({
    queryKey: ['simulation-baseline', portfolioId, (holdings ?? []).length],
    queryFn: async () => {
      const rows = holdings ?? []
      // Marks are read once, so the whole baseline shares one clock reading.
      const marks = await fetchBookMarks(marksAssetsOf(rows))
      return buildBaselineHoldings(rows, marks)
    },
    enabled: isOpen && !!portfolioId && !!holdings && holdings.length > 0,
  })

  // Create simulation mutation
  const createMutation = useMutation({
    mutationFn: async () => {
      /*
       * The baseline is valued at the MARKET mark, not the carrying price.
       *
       * This block used to read:
       *
       *     const value = (h.shares || 0) * (h.price || 0)
       *
       * where `h` is a `select *` row from `portfolio_holdings`, so `h.price`
       * is the CARRYING price -- what the position cost, or whatever the last
       * upload or trade stamped on it. Every weight frozen into
       * `simulations.baseline_holdings` was therefore computed on cost, and
       * the record is persisted rather than merely displayed.
       *
       * `buildBaselineHoldings` already existed for exactly this: it was
       * written to fix the identical arithmetic in `SimulationPage`, and this
       * modal was simply missed. It resolves every mark through `markFor`,
       * the same authority `buildBook`, `currentBook` and the decision
       * surfaces use, and it does NOT value an unpriceable position at zero
       * and quietly renormalise the rest -- it reports it in `unpriced`.
       *
       * Measured on Brightwater staging 2026-12-19, the two bases are far
       * apart: NFLX 96.15 carrying vs 60.63 close (+58.6%), ASML +42.4%,
       * TSM +35.3%, CAT -31.9%, AAPL -23.9%.
       *
       * `marks` must be read before the derivation so there is ONE clock
       * reading for the whole baseline. The close is keyed on the TRADED
       * ticker, which is why the select above carries `current_symbol`.
       */
      if (!baseline) {
        throw new Error(
          'The portfolio baseline has not finished loading. Wait for the '
          + 'Current Portfolio summary to appear and try again.',
        )
      }
      const baselineHoldings: BaselineHolding[] = baseline.holdings
      const totalValue = baseline.totalValue

      /*
       * Fail closed, on BOTH ways a baseline can be wrong.
       *
       * `unpriced` means a line had no usable number at all, so the weights
       * would be computed against a partial denominator.
       *
       * `carryingPriced` means a line DID get a number and it was the wrong
       * kind: `markFor` falls back to the row's carrying price when no stored
       * close can be found, so a baseline can come back fully "priced" while
       * silently mixing market values and historical cost. That is the more
       * dangerous of the two, because nothing about it looks partial. Cash is
       * already excluded there -- par is its correct mark.
       */
      const unusable = [...baseline.unpriced, ...baseline.carryingPriced]
      if (unusable.length > 0) {
        throw new Error(
          `Cannot build a simulation baseline: no current market price for `
          + `${unusable.join(', ')}. Those positions would be valued at what `
          + `they cost rather than what they are worth, so every weight in it `
          + `would be wrong. Refresh the price data for those positions and `
          + `try again.`,
        )
      }

      // Create simulation
      const { data: simulation, error: simError } = await supabase
        .from('simulations')
        .insert({
          portfolio_id: portfolioId,
          name,
          description,
          baseline_holdings: baselineHoldings,
          baseline_total_value: totalValue,
          created_by: user?.id,
        })
        .select()
        .single()

      if (simError) throw simError

      // Add selected trades to simulation
      if (selectedTrades && selectedTrades.length > 0) {
        const simulationTrades = selectedTrades.map((trade, index) => ({
          simulation_id: simulation.id,
          trade_queue_item_id: trade.id,
          asset_id: trade.asset_id,
          action: trade.action,
          shares: trade.proposed_shares,
          weight: trade.proposed_weight,
          price: trade.target_price,
          sort_order: index,
        }))

        const { error: tradesError } = await supabase
          .from('simulation_trades')
          .insert(simulationTrades)

        if (tradesError) throw tradesError
      }

      return simulation
    },
    onSuccess: (simulation) => {
      queryClient.invalidateQueries({ queryKey: ['simulations'] })
      setName('')
      setDescription('')
      setPortfolioId('')
      onSuccess()
      // Navigate to simulation page
      window.dispatchEvent(new CustomEvent('navigate-to-simulation', { detail: { simulationId: simulation.id } }))
    },
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!portfolioId || !name) return
    createMutation.mutate()
  }

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl max-w-lg w-full max-h-viewport-90 overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
          <div className="flex items-center gap-2">
            <Beaker className="h-5 w-5 text-primary-600" />
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Create Simulation
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 hover:bg-gray-100 dark:hover:bg-gray-700 rounded"
          >
            <X className="h-5 w-5 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          {/*
            * Until this existed the mutation had no onError and no error
            * display, so every failure was swallowed: a PM pressed Create
            * Simulation and the modal simply sat there. That is tolerable
            * for a transient network fault and NOT tolerable for the
            * baseline refusal above, which is a deliberate, explanatory
            * stop -- a fail-closed path that fails silently is a button
            * that does nothing.
            */}
          {createMutation.isError && (
            <div
              role="alert"
              className="rounded-lg border border-error-200 bg-error-50 p-3 text-sm text-error-800 dark:border-error-800 dark:bg-error-900/30 dark:text-error-200"
            >
              {createMutation.error instanceof Error
                ? createMutation.error.message
                : 'The simulation could not be created.'}
            </div>
          )}
          {/* Selected Trades Preview */}
          {selectedTrades && selectedTrades.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Trades to Include ({selectedTrades.length})
              </label>
              <div className="border border-gray-200 dark:border-gray-700 rounded-lg divide-y divide-gray-200 dark:divide-gray-700 max-h-40 overflow-y-auto">
                {selectedTrades.map(trade => (
                  <div key={trade.id} className="flex items-center justify-between p-2 text-sm">
                    <div className="flex items-center gap-2">
                      <span className={clsx(
                        "flex items-center gap-1",
                        trade.action === 'buy' || trade.action === 'add'
                          ? "text-green-600 dark:text-green-400"
                          : "text-red-600 dark:text-red-400"
                      )}>
                        {trade.action === 'buy' || trade.action === 'add' ? (
                          <TrendingUp className="h-3 w-3" />
                        ) : (
                          <TrendingDown className="h-3 w-3" />
                        )}
                        <span className="uppercase text-xs">{trade.action}</span>
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white">
                        {trade.assets?.symbol}
                      </span>
                    </div>
                    <span className="text-gray-500 dark:text-gray-400">
                      {trade.proposed_weight ? `${trade.proposed_weight}%` : trade.proposed_shares ? `${trade.proposed_shares} sh` : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Simulation Name */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Simulation Name *
            </label>
            <Input
              placeholder="e.g., Tech Rebalance Q4"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>

          {/* Portfolio Selection */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Portfolio *
            </label>
            <select
              value={portfolioId}
              onChange={(e) => setPortfolioId(e.target.value)}
              required
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            >
              <option value="">Select portfolio...</option>
              {portfolios?.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>

          {/* Description */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Description (optional)
            </label>
            <TextArea
              placeholder="Describe the purpose of this simulation..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
            />
          </div>

          {/* Portfolio Summary */}
          {holdings && holdings.length > 0 && (
            <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3">
              <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Current Portfolio
              </h4>
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <div className="text-lg font-semibold text-gray-900 dark:text-white">
                    {holdings.length}
                  </div>
                  <div className="text-gray-500 dark:text-gray-400">Positions</div>
                </div>
                <div>
                  <div className="text-lg font-semibold text-gray-900 dark:text-white">
                    {/*
                      * The same market-basis total the insert persists, not a
                      * second derivation at the carrying price. This read
                      * `holdings.reduce((s, h) => s + h.shares * h.price, 0)`,
                      * so the modal showed a COST total beside a book it was
                      * about to record at market.
                      */}
                    ${(baseline?.totalValue ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                  </div>
                  <div className="text-gray-500 dark:text-gray-400">Total Value</div>
                </div>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex justify-end gap-3 pt-4 border-t border-gray-200 dark:border-gray-700">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!portfolioId || !name || createMutation.isPending}
              loading={createMutation.isPending}
            >
              <Beaker className="h-4 w-4 mr-2" />
              Create Simulation
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
