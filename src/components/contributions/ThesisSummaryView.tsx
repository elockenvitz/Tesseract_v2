import React, { useState, useMemo, useEffect, useRef } from 'react'
/* Stored research is Markdown; see the note in ThesisUnifiedSummary. */
import { SmartInputRenderer } from '../smart-input'
import { clsx } from 'clsx'
import {
  RefreshCw,
  Users,
  Star,
  TrendingUp,
  TrendingDown,
  Minus,
  AlertCircle,
  Loader2,
  ChevronDown,
  ChevronUp,
  Sparkles,
  Target,
  Zap,
  GitBranch
} from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'
import type { Contribution } from '../../hooks/useContributions'

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

export type Sentiment = 'bullish' | 'neutral' | 'bearish'
export type AggregationMethod = 'equal' | 'covering_only' | 'role_weighted' | 'recency'

export interface ThesisAnalysis {
  executiveSummary: string
  overallSentiment: Sentiment
  sentimentBreakdown: {
    bullish: number
    neutral: number
    bearish: number
  }
  consensusPoints: string[]
  divergentViews: {
    topic: string
    views: { analyst: string; position: string }[]
  }[]
  keyCatalysts: { theme: string; count: number; analysts: string[] }[]
  analystSentiments: {
    analystId: string
    name: string
    isCovering: boolean
    sentiment: Sentiment
    keyPoint: string
    updatedAt: string
  }[]
  generatedAt: string
  contributionCount: number
}

interface ThesisSummaryViewProps {
  contributions: Contribution[]
  analysis: ThesisAnalysis | null
  isLoading: boolean
  isGenerating: boolean
  isStale: boolean
  isConfigured: boolean
  error: Error | null
  onRegenerate: (method?: AggregationMethod) => void
  coveringAnalystIds: Set<string>
  assetId: string
  section: string
  className?: string
}

// ============================================================================
// AGGREGATION TOOLBAR
// ============================================================================

interface AggregationToolbarProps {
  method: AggregationMethod
  onMethodChange: (method: AggregationMethod) => void
  showCombined: boolean
  onToggleCombined: () => void
  isStale: boolean
  isGenerating: boolean
  onRegenerate: () => void
  analystCount: number
}

function AggregationToolbar({
  method,
  onMethodChange,
  showCombined,
  onToggleCombined,
  isStale,
  isGenerating,
  onRegenerate,
  analystCount
}: AggregationToolbarProps) {
  const methods: { value: AggregationMethod; label: string; description: string }[] = [
    { value: 'equal', label: 'Equal', description: 'All analysts weighted equally' },
    { value: 'covering_only', label: 'Covering Only', description: 'Only covering analysts' },
    { value: 'role_weighted', label: 'By Role', description: 'Primary > Secondary > Tertiary' },
    { value: 'recency', label: 'Recent First', description: 'More recent views weighted higher' }
  ]

  return (
    <div className="flex items-center justify-between px-4 py-2 bg-gray-50 border-b border-gray-200 rounded-t-lg dark:border-gray-700 dark:bg-gray-900">
      <div className="flex items-center gap-4">
        {/*
          Aggregation Method.

          Disabled below two analysts, because every option produces the same
          output. Weighting one person equally, by role, by recency or
          "covering only" are four names for that person's view -- the control
          offered a choice it could not act on, and the reader who takes it up
          learns nothing except that the product wasted their click. The
          reason is in the title so it reads as deliberate rather than broken.
        */}
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500 font-medium dark:text-gray-400">Weight:</span>
          <select
            value={method}
            onChange={(e) => onMethodChange(e.target.value as AggregationMethod)}
            disabled={analystCount < 2}
            title={analystCount < 2
              ? 'Weighting needs at least two analysts. One view weights the same under every method.'
              : undefined}
            className={clsx(
              'text-xs bg-white border border-gray-200 rounded px-2 py-1 focus:ring-1 focus:ring-primary-500 focus:border-primary-500 dark:border-gray-700 dark:bg-gray-800',
              analystCount < 2 && 'opacity-50 cursor-not-allowed',
            )}
          >
            {methods.map(m => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>

        {/* Scope Toggle */}
        <button
          onClick={onToggleCombined}
          className={clsx(
            'flex items-center gap-1.5 px-2 py-1 text-xs rounded transition-colors',
            showCombined
              ? 'bg-primary-100 text-primary-700'
              : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:border-gray-700 dark:text-gray-400 dark:bg-gray-800'
          )}
        >
          <GitBranch className="w-3 h-3" />
          Combined View
        </button>
      </div>

      <div className="flex items-center gap-3">
        {/* Analyst Count */}
        <div className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
          <Users className="w-3 h-3" />
          {analystCount} analyst{analystCount !== 1 ? 's' : ''}
        </div>

        {/* Regenerate Button */}
        <button
          onClick={onRegenerate}
          disabled={isGenerating}
          className={clsx(
            'flex items-center gap-1.5 px-2 py-1 text-xs rounded transition-colors',
            isStale
              ? 'bg-amber-100 text-amber-700 hover:bg-amber-200'
              : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800 dark:border-gray-700 dark:text-gray-400 dark:bg-gray-800',
            isGenerating && 'opacity-50 cursor-not-allowed'
          )}
        >
          <RefreshCw className={clsx('w-3 h-3', isGenerating && 'animate-spin')} />
          {isGenerating ? 'Analyzing...' : isStale ? 'Update' : 'Refresh'}
        </button>
      </div>
    </div>
  )
}

// ============================================================================
// EXECUTIVE SUMMARY CARD
// ============================================================================

interface ExecutiveSummaryProps {
  summary: string
  sentiment: Sentiment
  analystCount: number
  generatedAt: string
}

function ExecutiveSummary({ summary, sentiment, analystCount, generatedAt }: ExecutiveSummaryProps) {
  const sentimentConfig = {
    bullish: { icon: TrendingUp, color: 'text-green-600', bg: 'bg-green-50', label: 'Bullish' },
    neutral: { icon: Minus, color: 'text-gray-600 dark:text-gray-400', bg: 'bg-gray-100 dark:bg-gray-800', label: 'Neutral' },
    bearish: { icon: TrendingDown, color: 'text-red-600', bg: 'bg-red-50', label: 'Bearish' }
  }

  const config = sentimentConfig[sentiment]
  const Icon = config.icon

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4 dark:border-gray-700 dark:bg-gray-800">
      <div className="flex items-start justify-between mb-3">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-purple-500" />
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Executive Summary</h4>
        </div>
        <div className={clsx('flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium', config.bg, config.color)}>
          <Icon className="w-3 h-3" />
          {config.label}
        </div>
      </div>
      <p className="text-sm text-gray-700 leading-relaxed dark:text-gray-300">{summary}</p>
      <div className="mt-3 flex items-center gap-3 text-xs text-gray-400">
        <span>{analystCount} analyst{analystCount !== 1 ? 's' : ''}</span>
        <span>•</span>
        <span>Generated {formatDistanceToNow(new Date(generatedAt), { addSuffix: true })}</span>
      </div>
    </div>
  )
}

// ============================================================================
// SENTIMENT METER
// ============================================================================

/**
 * The AI's read of what the desk WROTE -- a verdict, not a distribution.
 *
 * Mirrors ThesisUnifiedSummary's card, and for the reason given there at
 * length: the three percentages are generated by the model, not counted from
 * anybody, so they have no defensible statistical interpretation. On NVDA the
 * donut read 15 / 30 / 55 for a name with exactly ONE contributor.
 *
 * Both copies are changed together deliberately. Leaving this one drawing a
 * donut would mean the same research reported a distribution on one surface
 * and a verdict on another.
 */
interface SentimentMeterProps {
  sentiment: Sentiment
  analystCount: number
}

function SentimentMeter({ sentiment, analystCount }: SentimentMeterProps) {
  const config = {
    bullish: { label: 'Bullish', dot: 'bg-green-500', text: 'text-green-700 dark:text-green-400' },
    neutral: { label: 'Neutral', dot: 'bg-gray-400', text: 'text-gray-700 dark:text-gray-300' },
    bearish: { label: 'Bearish', dot: 'bg-red-500', text: 'text-red-700 dark:text-red-400' },
  }[sentiment]

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4 dark:border-gray-700 dark:bg-gray-800">
      <h4 className="text-sm font-semibold text-gray-900 mb-3 dark:text-white">
        AI-assessed research sentiment
      </h4>
      <div className="flex items-center gap-2.5">
        <span className={clsx('w-2.5 h-2.5 rounded-full', config.dot)} />
        <span className={clsx('text-xl font-semibold', config.text)}>{config.label}</span>
      </div>
      <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
        Read from the written research of{' '}
        {analystCount === 1 ? '1 analyst' : `${analystCount} analysts`}.
      </p>
      <p className="mt-2 text-[11px] leading-snug text-gray-500 dark:text-gray-500">
        Not an assigned rating, a measured consensus, a scenario probability or
        a recommendation. Those are set explicitly and shown separately.
      </p>
    </div>
  )
}

// ============================================================================
// CONSENSUS CARDS (3-column grid)
// ============================================================================

interface ConsensusCardsProps {
  consensusPoints: string[]
  divergentViews: { topic: string; views: { analyst: string; position: string }[] }[]
  keyCatalysts: { theme: string; count: number; analysts: string[] }[]
}

function ConsensusCards({ consensusPoints, divergentViews, keyCatalysts }: ConsensusCardsProps) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      {/* Consensus Points */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 dark:border-gray-700 dark:bg-gray-800" style={{ borderTopColor: '#22c55e', borderTopWidth: '3px' }}>
        <div className="flex items-center gap-2 mb-3">
          <Target className="w-4 h-4 text-green-600" />
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Consensus Points</h4>
        </div>
        {consensusPoints.length > 0 ? (
          <ul className="space-y-2">
            {consensusPoints.slice(0, 5).map((point, idx) => (
              <li key={idx} className="text-xs text-gray-700 flex items-start gap-2 dark:text-gray-300">
                <span className="text-green-500 mt-0.5">•</span>
                {point}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-gray-400 italic">No consensus points identified</p>
        )}
      </div>

      {/* Divergent Views */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 dark:border-gray-700 dark:bg-gray-800" style={{ borderTopColor: '#f59e0b', borderTopWidth: '3px' }}>
        <div className="flex items-center gap-2 mb-3">
          <GitBranch className="w-4 h-4 text-amber-600" />
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Divergent Views</h4>
        </div>
        {divergentViews.length > 0 ? (
          <div className="space-y-3">
            {divergentViews.slice(0, 3).map((dv, idx) => (
              <div key={idx}>
                <p className="text-xs font-medium text-gray-900 mb-1 dark:text-white">{dv.topic}</p>
                <div className="space-y-1">
                  {dv.views.slice(0, 2).map((v, vIdx) => (
                    <p key={vIdx} className="text-xs text-gray-600 dark:text-gray-400">
                      <span className="font-medium">{v.analyst}:</span> {v.position}
                    </p>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-gray-400 italic">No significant divergence found</p>
        )}
      </div>

      {/* Key Catalysts */}
      <div className="bg-white border border-gray-200 rounded-lg p-4 dark:border-gray-700 dark:bg-gray-800" style={{ borderTopColor: '#6366f1', borderTopWidth: '3px' }}>
        <div className="flex items-center gap-2 mb-3">
          <Zap className="w-4 h-4 text-indigo-600" />
          <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Key Catalysts</h4>
        </div>
        {keyCatalysts.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {keyCatalysts.slice(0, 8).map((cat, idx) => (
              <span
                key={idx}
                className="inline-flex items-center gap-1 px-2 py-1 bg-indigo-50 text-indigo-700 text-xs rounded-full"
                title={`Mentioned by: ${cat.analysts.join(', ')}`}
              >
                {cat.theme}
                <span className="text-indigo-400">({cat.count})</span>
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-gray-400 italic">No key catalysts identified</p>
        )}
      </div>
    </div>
  )
}

// ============================================================================
// ANALYST COMPARISON TABLE
// ============================================================================

interface ComparisonTableProps {
  analysts: ThesisAnalysis['analystSentiments']
}

function ComparisonTable({ analysts }: ComparisonTableProps) {
  const sentimentConfig = {
    bullish: { color: 'text-green-600', bg: 'bg-green-50' },
    neutral: { color: 'text-gray-600 dark:text-gray-400', bg: 'bg-gray-100 dark:bg-gray-800' },
    bearish: { color: 'text-red-600', bg: 'bg-red-50' }
  }

  // Sort: covering analysts first, then by recency
  const sortedAnalysts = [...analysts].sort((a, b) => {
    if (a.isCovering && !b.isCovering) return -1
    if (!a.isCovering && b.isCovering) return 1
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  })

  return (
    <div className="bg-white border border-gray-200 rounded-lg overflow-hidden dark:border-gray-700 dark:bg-gray-800">
      <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-800">
        <h4 className="text-sm font-semibold text-gray-900 dark:text-white">Analyst Breakdown</h4>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
          <thead className="bg-gray-50 dark:bg-gray-900">
            <tr>
              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">Analyst</th>
              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">Key Point</th>
              <th className="px-4 py-2 text-center text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">Sentiment</th>
              <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase tracking-wider dark:text-gray-400">Updated</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {sortedAnalysts.map((analyst) => {
              const config = sentimentConfig[analyst.sentiment]
              return (
                <tr key={analyst.analystId} className={analyst.isCovering ? 'bg-yellow-50/30' : ''}>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      {analyst.isCovering && (
                        <Star className="w-3 h-3 text-yellow-500 fill-yellow-500" />
                      )}
                      <span className="text-sm font-medium text-gray-900 dark:text-white">{analyst.name}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <p className="text-xs text-gray-600 line-clamp-2 dark:text-gray-400">{analyst.keyPoint}</p>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <span className={clsx('inline-flex px-2 py-0.5 rounded-full text-xs font-medium', config.bg, config.color)}>
                      {analyst.sentiment}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    <span className="text-xs text-gray-400">
                      {formatDistanceToNow(new Date(analyst.updatedAt), { addSuffix: true })}
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ============================================================================
// KEY THEMES TAG CLOUD
// ============================================================================

interface KeyThemesProps {
  themes: { theme: string; count: number; analysts: string[] }[]
}

function KeyThemes({ themes }: KeyThemesProps) {
  if (themes.length === 0) return null

  const maxCount = Math.max(...themes.map(t => t.count))

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4 dark:border-gray-700 dark:bg-gray-800">
      <h4 className="text-sm font-semibold text-gray-900 mb-3 dark:text-white">Key Themes</h4>
      <div className="flex flex-wrap gap-2">
        {themes.map((theme, idx) => {
          // Scale font size based on frequency
          const scale = theme.count / maxCount
          const fontSize = 0.75 + scale * 0.25 // 0.75rem to 1rem
          const opacity = 0.6 + scale * 0.4

          return (
            <span
              key={idx}
              className="px-2 py-1 bg-primary-50 text-primary-700 rounded-md cursor-default transition-colors hover:bg-primary-100"
              style={{ fontSize: `${fontSize}rem`, opacity }}
              title={`Mentioned by: ${theme.analysts.join(', ')}`}
            >
              {theme.theme}
            </span>
          )
        })}
      </div>
    </div>
  )
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================

export function ThesisSummaryView({
  contributions,
  analysis,
  isLoading,
  isGenerating,
  isStale,
  isConfigured,
  error,
  onRegenerate,
  coveringAnalystIds,
  assetId,
  section,
  className
}: ThesisSummaryViewProps) {
  // Load persisted preferences
  const storageKey = `thesis-analysis-prefs-${assetId}`
  const [aggregationMethod, setAggregationMethod] = useState<AggregationMethod>(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved) {
        const parsed = JSON.parse(saved)
        return parsed.method || 'equal'
      }
    } catch {}
    return 'equal'
  })
  const [showCombined, setShowCombined] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved) {
        const parsed = JSON.parse(saved)
        return parsed.combined || false
      }
    } catch {}
    return false
  })
  const [showIndividualViews, setShowIndividualViews] = useState(false)
  const hasAutoGenerated = useRef(false)

  // Persist preferences
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        method: aggregationMethod,
        combined: showCombined
      }))
    } catch {}
  }, [aggregationMethod, showCombined, storageKey])

  // Auto-generate analysis when first viewing (if not already generated)
  useEffect(() => {
    if (
      !hasAutoGenerated.current &&
      !analysis &&
      !isLoading &&
      !isGenerating &&
      isConfigured &&
      contributions.length > 0
    ) {
      hasAutoGenerated.current = true
      onRegenerate(aggregationMethod)
    }
  }, [analysis, isLoading, isGenerating, isConfigured, contributions.length, onRegenerate, aggregationMethod])

  // Handle method change - regenerate with new method
  const handleMethodChange = (method: AggregationMethod) => {
    setAggregationMethod(method)
    // Optionally regenerate with new method
    // onRegenerate(method)
  }

  // Loading state
  if (isLoading) {
    return (
      <div className={clsx('space-y-4', className)}>
        <div className="h-8 bg-gray-100 rounded animate-pulse dark:bg-gray-800" />
        <div className="h-32 bg-gray-100 rounded animate-pulse dark:bg-gray-800" />
        <div className="grid grid-cols-3 gap-4">
          <div className="h-40 bg-gray-100 rounded animate-pulse dark:bg-gray-800" />
          <div className="h-40 bg-gray-100 rounded animate-pulse dark:bg-gray-800" />
          <div className="h-40 bg-gray-100 rounded animate-pulse dark:bg-gray-800" />
        </div>
      </div>
    )
  }

  // Not configured state
  if (!isConfigured) {
    return (
      <div className={clsx('bg-amber-50 border border-amber-200 rounded-lg p-6 text-center', className)}>
        <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
        <p className="text-sm text-amber-700 font-medium">AI Not Configured</p>
        <p className="text-xs text-amber-600 mt-1">Configure AI in Settings to enable thesis analysis</p>
      </div>
    )
  }

  // No contributions state
  if (contributions.length === 0) {
    return (
      <div className={clsx('bg-gray-50 border border-gray-200 rounded-lg p-6 text-center dark:border-gray-700 dark:bg-gray-900', className)}>
        <Users className="w-8 h-8 text-gray-300 mx-auto mb-2" />
        <p className="text-sm text-gray-500 dark:text-gray-400">No contributions yet</p>
        <p className="text-xs text-gray-400 mt-1">Add your view to start building the analysis</p>
      </div>
    )
  }

  // No analysis yet - prompt to generate
  if (!analysis) {
    return (
      <div className={clsx('bg-white border border-gray-200 rounded-lg p-6 text-center dark:border-gray-700 dark:bg-gray-800', className)}>
        <Sparkles className="w-8 h-8 text-purple-400 mx-auto mb-2" />
        <p className="text-sm text-gray-700 font-medium dark:text-gray-300">Ready to Analyze</p>
        <p className="text-xs text-gray-500 mt-1 mb-4 dark:text-gray-400">
          Generate an AI-powered analysis of {contributions.length} contribution{contributions.length !== 1 ? 's' : ''}
        </p>
        <button
          onClick={onRegenerate}
          disabled={isGenerating}
          className="inline-flex items-center gap-2 px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >
          {isGenerating ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Analyzing...
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4" />
              Generate Analysis
            </>
          )}
        </button>
      </div>
    )
  }

  // Error state
  if (error) {
    return (
      <div className={clsx('bg-red-50 border border-red-200 rounded-lg p-4', className)}>
        <div className="flex items-center gap-2 text-red-700">
          <AlertCircle className="w-4 h-4" />
          <p className="text-sm font-medium">Analysis Error</p>
        </div>
        <p className="text-xs text-red-600 mt-1">{error.message}</p>
        <button
          onClick={() => onRegenerate(aggregationMethod)}
          className="mt-3 text-xs text-red-700 underline hover:no-underline"
        >
          Try again
        </button>
      </div>
    )
  }

  return (
    <div className={clsx('space-y-4', className)}>
      {/* Toolbar */}
      <AggregationToolbar
        method={aggregationMethod}
        onMethodChange={handleMethodChange}
        showCombined={showCombined}
        onToggleCombined={() => setShowCombined(!showCombined)}
        isStale={isStale}
        isGenerating={isGenerating}
        onRegenerate={() => onRegenerate(aggregationMethod)}
        analystCount={contributions.length}
      />

      {/* Executive Summary + Sentiment Meter */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2">
          <ExecutiveSummary
            summary={analysis.executiveSummary}
            sentiment={analysis.overallSentiment}
            analystCount={analysis.contributionCount}
            generatedAt={analysis.generatedAt}
          />
        </div>
        <div>
          <SentimentMeter
            sentiment={analysis.overallSentiment}
            analystCount={analysis.contributionCount}
          />
        </div>
      </div>

      {/* Consensus Cards */}
      <ConsensusCards
        consensusPoints={analysis.consensusPoints}
        divergentViews={analysis.divergentViews}
        keyCatalysts={analysis.keyCatalysts}
      />

      {/* Key Themes */}
      {analysis.keyCatalysts.length > 0 && (
        <KeyThemes themes={analysis.keyCatalysts} />
      )}

      {/* Analyst Comparison Table */}
      {analysis.analystSentiments.length > 0 && (
        <ComparisonTable analysts={analysis.analystSentiments} />
      )}

      {/* Progressive Disclosure - Individual Views */}
      <div className="border border-gray-200 rounded-lg overflow-hidden dark:border-gray-700">
        <button
          onClick={() => setShowIndividualViews(!showIndividualViews)}
          className="w-full flex items-center justify-between px-4 py-3 bg-gray-50 hover:bg-gray-100 transition-colors dark:hover:bg-gray-700 dark:bg-gray-900"
        >
          <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Individual Views</span>
          {showIndividualViews ? (
            <ChevronUp className="w-4 h-4 text-gray-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-gray-400" />
          )}
        </button>
        {showIndividualViews && (
          <div className="p-4 space-y-4 bg-white dark:bg-gray-800">
            {contributions.map((c) => {
              const isCovering = coveringAnalystIds.has(c.created_by)
              return (
                <div key={c.id} className="text-gray-700 leading-relaxed dark:text-gray-300">
                  <span className="font-medium text-gray-900 inline-flex items-center gap-1 dark:text-white">
                    {isCovering && <Star className="w-3 h-3 text-yellow-500 fill-yellow-500" />}
                    {c.user?.full_name}:
                  </span>{' '}
                  <SmartInputRenderer content={c.content} inline className="text-sm" />
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
