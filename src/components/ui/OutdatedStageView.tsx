import React from 'react'
import { useQuery } from '@tanstack/react-query'
import { Calendar, TrendingUp, BarChart3, Activity } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { useAssetPortfolioHoldings } from '../../hooks/useAssetPortfolioHoldings'
import { Card } from './Card'
import { Badge } from './Badge'

interface OutdatedStageViewProps {
  assetId: string
  assetSymbol: string
}

/* The holdings row type now lives with the reader that produces it:
   `AssetPortfolioHolding` in `hooks/useAssetPortfolioHoldings`. Two
   components declaring their own copy of one row shape is how the two
   readers drifted apart in the first place. */

interface PortfolioTrade {
  portfolio_id: string
  portfolio_name: string
  total_trades: number
  shares_traded: number
  weight_change: number
  last_trade_date: string
  last_trade_type: string
  last_trade_price: number
}

export function OutdatedStageView({ assetId, assetSymbol }: OutdatedStageViewProps) {
  /*
   * The same reader as the `portfolio_holdings` content tile, which until now
   * was a byte-identical COPY of this one: same select, same per-row map,
   * same `cost / shares`, and the same React Query key
   * `['asset-portfolio-holdings', assetId]`. Two query functions under one
   * key is a cache-contract violation on its own, and both copies rendered
   * one card per SNAPSHOT ROW rather than one per book -- see
   * `useAssetPortfolioHoldings` for the production figures.
   */
  const { data: holdings, isLoading: holdingsLoading } =
    useAssetPortfolioHoldings(assetId)

  // Query for last research review
  const { data: lastReview } = useQuery({
    queryKey: ['asset-last-review', assetId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('asset_field_history')
        .select('*')
        .eq('asset_id', assetId)
        .order('changed_at', { ascending: false })
        .limit(1)

      if (error) throw error
      return data?.[0] || null
    }
  })

  // Query for portfolio trading data
  const { data: portfolioTrades, isLoading: tradesLoading } = useQuery({
    queryKey: ['asset-portfolio-trades', assetId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('portfolio_trades')
        .select(`
          *,
          portfolios:portfolio_id (
            name
          )
        `)
        .eq('asset_id', assetId)
        .order('trade_date', { ascending: false })

      if (error) throw error

      // Group trades by portfolio and calculate summary stats
      const tradesByPortfolio: Record<string, PortfolioTrade> = {}

      data?.forEach(trade => {
        const portfolioId = trade.portfolio_id
        const portfolioName = trade.portfolios?.name || 'Unknown Portfolio'

        if (!tradesByPortfolio[portfolioId]) {
          tradesByPortfolio[portfolioId] = {
            portfolio_id: portfolioId,
            portfolio_name: portfolioName,
            total_trades: 0,
            shares_traded: 0,
            weight_change: 0,
            last_trade_date: trade.trade_date,
            last_trade_type: trade.trade_type,
            last_trade_price: Number(trade.price)
          }
        }

        const summary = tradesByPortfolio[portfolioId]
        summary.total_trades += 1
        summary.shares_traded += Number(trade.shares)
        summary.weight_change += Number(trade.weight_change || 0)

        // Update if this is a more recent trade
        if (trade.trade_date > summary.last_trade_date) {
          summary.last_trade_date = trade.trade_date
          summary.last_trade_type = trade.trade_type
          summary.last_trade_price = Number(trade.price)
        }
      })

      return Object.values(tradesByPortfolio)
    }
  })

  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(value)
  }

  const formatPercentage = (value: number) => {
    return `${(value * 100).toFixed(2)}%`
  }

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString()
  }

  return (
    <div className="space-y-6">
      {/* Last Review Section */}
      <Card className="p-4">
        <div className="flex items-center space-x-2 mb-3">
          <Calendar className="w-5 h-5 text-gray-600 dark:text-gray-400" />
          <h4 className="font-semibold text-gray-900 dark:text-white">Last Research Review</h4>
        </div>
        {lastReview ? (
          <div className="text-sm text-gray-600 dark:text-gray-400">
            <p>Last updated: <span className="font-medium">{formatDate(lastReview.changed_at)}</span></p>
            <p>Field: <span className="font-medium">{lastReview.field_name}</span></p>
            {lastReview.old_value && lastReview.new_value && (
              <p>Changed from "{lastReview.old_value}" to "{lastReview.new_value}"</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">No research history found</p>
        )}
      </Card>

      {/* Portfolio Holdings Section */}
      <Card className="p-4">
        <div className="flex items-center space-x-2 mb-3">
          <BarChart3 className="w-5 h-5 text-gray-600 dark:text-gray-400" />
          <h4 className="font-semibold text-gray-900 dark:text-white">Portfolio Holdings</h4>
        </div>
        {holdingsLoading ? (
          <div className="flex items-center justify-center py-8">
            <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-gray-600"></div>
          </div>
        ) : holdings && holdings.length > 0 ? (
          <div className="space-y-3">
            {/* Keyed on the book with no index: the rows are one per book
                now, so the identity is unique — and if it stops being
                unique React says so instead of drawing a position twice. */}
            {holdings.map(holding => (
              <div key={`${holding.portfolio_id}-${assetId}`} data-slot="holdings-tile-book" className="border border-gray-200 rounded-lg p-3 dark:border-gray-700">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-medium text-gray-900 dark:text-white">{holding.portfolio_name}</span>
                  <Badge variant="secondary" size="sm">
                    {holding.shares.toLocaleString()} shares
                  </Badge>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Market Value</span>
                    <p className="font-medium">{formatCurrency(holding.shares * holding.price)}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Avg Cost</span>
                    {/* Per share, as stored. `cost / shares` divided a
                        per-share figure by the share count and rendered
                        $276.49 as $0. */}
                    <p className="font-medium">{formatCurrency(holding.cost || 0)}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Portfolio Weight</span>
                    <p className="font-medium text-blue-600">{formatPercentage(holding.weight)}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Active Weight</span>
                    <p className={`font-medium ${holding.active_weight > 0 ? 'text-green-600' : holding.active_weight < 0 ? 'text-red-600' : 'text-gray-600 dark:text-gray-400'}`}>
                      {holding.active_weight > 0 ? '+' : ''}{formatPercentage(holding.active_weight)}
                    </p>
                  </div>
                </div>
                <div className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                  Last updated: {formatDate(holding.last_updated)}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">No portfolio holdings found</p>
        )}
      </Card>

      {/* Portfolio Trading Activity */}
      <Card className="p-4">
        <div className="flex items-center space-x-2 mb-3">
          <Activity className="w-5 h-5 text-gray-600 dark:text-gray-400" />
          <h4 className="font-semibold text-gray-900 dark:text-white">Portfolio Trading Activity</h4>
        </div>
        {tradesLoading ? (
          <div className="flex items-center justify-center py-8">
            <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-gray-600"></div>
          </div>
        ) : portfolioTrades && portfolioTrades.length > 0 ? (
          <div className="space-y-3">
            {portfolioTrades.map((trade) => (
              <div key={trade.portfolio_id} className="border border-gray-200 rounded-lg p-3 dark:border-gray-700">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-medium text-gray-900 dark:text-white">{trade.portfolio_name}</span>
                  <div className="flex items-center space-x-2">
                    <Badge
                      variant={trade.last_trade_type === 'buy' ? 'success' : 'warning'}
                      size="sm"
                    >
                      Last: {trade.last_trade_type.toUpperCase()}
                    </Badge>
                    <span className="text-xs text-gray-500 dark:text-gray-400">{formatDate(trade.last_trade_date)}</span>
                  </div>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Total Trades</span>
                    <p className="font-medium">{trade.total_trades}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Shares Traded</span>
                    <p className="font-medium">{trade.shares_traded.toLocaleString()}</p>
                  </div>
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Weight Change</span>
                    <p className={`font-medium ${
                      trade.weight_change > 0 ? 'text-green-600' :
                      trade.weight_change < 0 ? 'text-red-600' : 'text-gray-600 dark:text-gray-400'
                    }`}>
                      {trade.weight_change > 0 ? '+' : ''}{formatPercentage(trade.weight_change)}
                    </p>
                  </div>
                  <div>
                    <span className="text-gray-500 dark:text-gray-400">Last Price</span>
                    <p className="font-medium">{formatCurrency(trade.last_trade_price)}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-500 dark:text-gray-400">No trading activity recorded</p>
        )}
      </Card>

      {/* Action Items */}
      <Card className="p-4 bg-blue-50 border-blue-200">
        <div className="flex items-center space-x-2 mb-2">
          <TrendingUp className="w-5 h-5 text-blue-600" />
          <h4 className="font-semibold text-blue-900">Next Steps</h4>
        </div>
        <ul className="text-sm text-blue-800 space-y-1">
          <li>• Review current portfolio allocations and weights</li>
          <li>• Assess if position sizes align with conviction levels</li>
          <li>• Consider recent market developments and company news</li>
          <li>• Determine if research refresh is needed before next action</li>
        </ul>
      </Card>
    </div>
  )
}