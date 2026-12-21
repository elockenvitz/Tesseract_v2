import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Lightbulb, SlidersHorizontal, X } from 'lucide-react'
import { ReadthroughSheet } from './ReadthroughSheet'
import { FeedFunnelOverlay, type FeedFunnelCounts } from './FeedFunnelOverlay'
import { FeedRankOverlay, type FeedRankTrace } from './FeedRankOverlay'
import { useIdeasFeed } from '../../hooks/ideas/useIdeasFeed'
import type { ScoredFeedItem, ItemType } from '../../hooks/ideas/types'
import type { ReadthroughSourceType } from '../../lib/mobile/readthrough-service'
import { markSeen, rotateBySeen } from '../../lib/mobile/feed-rotation'
import { rotateForRound } from '../../lib/mobile/feed-rounds'
import { useAuth } from '../../hooks/useAuth'
import { useOrganizationOptional } from '../../contexts/OrganizationContext'
import { useAttention } from '../../hooks/useAttention'
import { attentionPool, attentionAssetIds } from '../../lib/signals/attention-pool'
import { attentionTarget } from '../../lib/mobile/attention-navigation'
import { clearFeedSession, loadFeedSession, saveFeedSession } from '../../lib/mobile/feed-session'
import {
  anchorKeyAt, clearFeedContinuity, deepestRead, deriveFeedView, feedScopeKey,
  hydrateFeedContinuity, indexOfKey, markFeedHidden, nearestRememberedKey,
  persistFeedContinuity, readFeedContinuity, reconcileToRemembered, rememberBaseOrder,
  resolveAnchorIndex, writeFeedContinuity,
} from '../../lib/mobile/feed-continuity'
import { useFeedSessionStability } from '../../hooks/mobile/useFeedSessionStability'
import { useReaderSnapshots } from '../../hooks/mobile/useReaderSnapshots'
import { usePullToRefresh } from '../../hooks/mobile/usePullToRefresh'
import { PullToRefreshIndicator } from './PullToRefreshIndicator'
import { useSignalCards } from '../../hooks/ideas/useSignalCards'
import { useReadyToRevisit } from '../../hooks/useReadyToRevisit'
import { buildReadyToRevisitCard } from '../../lib/signals/builders/readyToRevisit'
import { isEligible, factsForTile, factKeyFor } from '../../lib/memory/ready-to-revisit'
// The contract type this family declares. One constant, shared with desktop
// and with the feed-priority table — never a second copy.
const READY_TO_REVISIT_TYPE = 'ready_to_revisit' as const
import { renderableFacts } from '../../lib/memory/what-changed'
import { openIdeaDetail } from '../../lib/navigation/open-idea'
import { usePortfolioLenses } from '../../hooks/mobile/usePortfolioLenses'
import type { StaleTarget, TargetBreach } from '../../hooks/mobile/usePortfolioLenses'
import { FeedFilterSheet } from './FeedFilterSheet'
import { FeedSlot } from './FeedSlot'
import { isFlagOn } from '../../lib/flags'
import {
  adoptComposedTarget, adoptCoverageGap, adoptResearchInsight, adoptScenarioGap,
  adoptStaleTarget, adoptTargetHit, adoptWorkOverdue, adoptedTile, declinedTile,
  type AdoptedTile, type CoverageAttentionRow, type OverdueAttentionRow,
} from '../../lib/tile-engine/adopt/mobile'
import { ExploreVisualBlock } from './ExploreVisual'
import type { ExploreVisual } from '../../lib/mobile/explore-visual'
import { absorbedTargetLenses, composedTargetKeys, type TargetPair } from '../../lib/tile-engine/adopt/target-composition'
import { FullscreenChart } from '../signals/FullscreenChart'
import { TileSparkline } from './TileSparkline'
import { parseNumericEntry } from '../../lib/mobile/exploration'
import {
  insightSignalType, researchBaseFor, framingWantsJudgment, framingWantsPrice,
} from '../../hooks/mobile/useDerivedInsights'
import { researchScopedOrder } from '../../lib/research/research-order'
import { horizonContaining } from '../../lib/research/since-review'
import {
  RESEARCH_FILTER_OPTIONS, researchFramingFromFilterKey, type ResearchFraming,
} from '../../lib/research/case-state'
import { CasePane } from '../signals/CasePane'
import { EvidencePane } from '../signals/EvidencePane'
import { MobileCaseView } from './asset/MobileCaseView'
import { writeJudgmentThought } from '../../lib/signals/judgment-thought'
import { PricePane } from '../signals/PricePane'
import { findExploreMatch } from '../../lib/mobile/explore-match'
import { priceIdentity } from '../../lib/signals/price-availability'
import { newsChartSymbol, newsChartSymbols } from '../../lib/signals/news-chart'
import { feedEntryKeys, symbolOfEntry } from '../../lib/mobile/feed-entry-key'
import { EMPTY_FILTER, filterCount, useFeedFacets, type FeedFilter } from '../../hooks/mobile/useFeedFacets'
import { ArticleReader } from './ArticleReader'
import { resolveExploreItem } from '../../lib/mobile/explore-resolve'
import { KIND_LABEL } from '../signals/card-identity'
import {
  attentionCardType, attentionDisplayType, attentionRankSeverity, attentionSignalType,
} from '../../lib/mobile/entry-signal-type'
import { CATEGORY_LABEL, categoryOf, displayFamilyOf, familyLabel, familyOf, isExactFamily, signalTypeOf, type FeedCategory } from '../../lib/mobile/feed-categories'
import { clsx } from 'clsx'
import { logPilotEvent } from '../../lib/pilot/pilot-telemetry'
import { MobileExplore } from './MobileExplore'
import { MODE_BAR } from './mode-bar'
import { ExploreExpansion, measureTile, type ExpansionOrigin } from './ExploreExpansion'
import { ExploreDetail } from './ExploreDetail'
import { exploreSparkPlan } from '../../lib/mobile/explore-spark'
import { TesseractLoader } from '../ui/TesseractLoader'
import { LOADER_ANCHOR } from '../ui/PageLoader'
import { BottomSheet } from './BottomSheet'
import { MobileCaseTargets } from './asset/MobileCaseTargets'
import { LadderPane } from '../signals/LadderPane'
import {
  aggregatesFor, attentionToExplore, ideasToExplore, insightsToExplore,
  ideaSignalType,
  lensesToExplore, newsToExplore, scenarioCardsToExplore, templatesToExplore,
} from '../../lib/mobile/explore-adapters'
import type { ExploreItem } from '../../lib/mobile/explore-item'
import { ScenarioLadderPane } from '../signals/ScenarioLadderPane'
import { ScenarioGapPanes } from '../signals/ScenarioGapPanes'
import { scenarioReviewOptions } from '../../lib/signals/scenario-review'
import { deriveScenarioState, dislocationPct } from '../../lib/signals/scenario-state'
import { staleTargetSeverity, targetHitSeverity } from '../../lib/signals/lens-severity'
import { currentBook } from '../../lib/holdings/portfolio-context'
import { fetchBookMarks, marksAssetsOf } from '../../lib/portfolio/book-marks'
import { frameworkCapitalFor } from '../../lib/signals/framework-break'
import {
  portfolioIssueFromFilterKey, PORTFOLIO_FILTER_OPTIONS, unwrittenPositionCapital,
} from '../../lib/signals/portfolio-issues'
import { ScenarioCaseDetail } from '../signals/ScenarioCaseDetail'
import { useScenarioCards } from '../../hooks/mobile/useScenarioCards'
import {
  buildTemplateCard, buildInsightCard, buildConvictionCard,
  buildCrowdingCard, buildTargetHitCard, buildStaleTargetCard, buildNoTargetCard, buildIdeasSignalCard,
  buildAttentionCard,
} from '../../lib/signals/builders/legacy-kinds'
import { recordTriage, type TriageAction } from '../../lib/signals/feed-triage'
import { SignalCardSection } from './SignalCardSection'
import { FirstSessionCoveragePrompt } from '../coverage/FirstSessionCoveragePrompt'
import { buildActiveRiskCard, selectActiveRisk, type ActiveRiskInput } from '../../lib/signals/builders/activeRisk'
import { SizeExplorer } from '../signals/SizeExplorer'
import { ActiveWeightPeers } from '../signals/ActiveWeightPeers'
import { type PriceBand, type PriceMarker, type PricePoint, type RangeKey } from '../signals/PriceContext'
import { TargetExplorer } from '../signals/TargetExplorer'
import { TargetExpiredCard } from './TargetExpiredCard'
import { targetReviewOptions } from '../../lib/signals/target-review'
import { VerdictBar, type VerdictOption } from '../signals/VerdictBar'
import {
  // `isDisposedOf` is deliberately NOT imported. It is a second suppression
  // rule over the same store as `judgment-policy`, with a different window, and
  // the feed applying both is what produced blank slots. See `renderCard`.
  DISPOSITION_DAYS, loadDispositions, recordDisposition,
  type DispositionMap,
} from '../../lib/signals/dispositions'
import { recordSignalJudgment } from '../../lib/signals/judgment-log'
import { recordFeedFeedback } from '../../lib/signals/feed-feedback-log'
import type { FeedFeedbackOption } from '../../lib/signals/feed-feedback'
import {
  claimedSubjects, coverageDuplicateAssets, suppressCoveredAttention, suppressCoveredInsights,
} from '../../lib/signals/feed-dedupe'
import { baseFor, rankFeed, type PriorityInput } from '../../lib/signals/feed-priority'
import {
  insightPanePlan, IDEA_POST_PANE_MIN_BODY,
} from '../../lib/signals/pane-plan'
import { tileRequirementFor } from '../../lib/mobile/tile-requirement'
import { readerQuestionFor } from '../../lib/signals/reader-question'
import { briefClassFor } from '../../lib/signals/brief-class'
import { attentionBase } from '../../lib/signals/attention-strength'
import type { DeskExposure } from '../../lib/signals/desk-exposure'
import type { TileContainer } from '../../lib/signals/tile-geometry'
import {
  composeFeed, type ComposeScope, type ComposeTraceRow,
} from '../../lib/signals/feed-compose'
import { coverageRelevanceFor, coverageSignature } from '../../lib/signals/coverage-relevance'
import { useCoverageIndex } from '../../contexts/CoverageRelevanceContext'
import type { JudgmentRecord } from '../../lib/signals/judgment-policy'
import type { SignalType } from '../../lib/signals/contract'
import { signalTypeForTemplate } from '../../lib/signals/builders/legacy-kinds'
import { DAY_MS } from '../../lib/signals/thresholds'
import {
  researchReaderTarget, resolveFeedAction,
  type FeedActionKey, type ResearchReaderTarget,
} from '../../lib/signals/feed-actions'
import { ResearchReader } from './ResearchReader'
import { CaseChartPane } from '../signals/CaseChartPane'
import { buildIdeaCard, ideaCardId, ideaCardType } from '../../lib/signals/builders/ideas'
import { ideaPromptFor } from '../../lib/signals/builders/ideas'
import { feedPairLegs } from '../../lib/signals/feed-item-input'
import { ideaShapeFor } from '../../lib/signals/idea-shape'
import { NO_EVOLUTION, unchangedThesisLine } from '../../lib/signals/idea-evolution'
import { useIdeaEvolution } from '../../hooks/ideas/useIdeaEvolution'
import { IdeaVisualPane } from './ideas/IdeaVisualPane'
import { IdeaEvolutionStrip } from './ideas/IdeaEvolutionStrip'
import { IdeaDetail } from './ideas/IdeaDetail'
import { PairLegsPane } from './ideas/PairLegsPane'
import { pairSides as pairSidesOf, sideLabel, type PairLegRow } from '../../lib/signals/pair-shape'
import type { RecommendationInput } from '../../lib/signals/builders/recommendation'
import { fetchLatestBenchmarkWeightsFor } from '../../lib/holdings/benchmark-latest-query'
import { WeightBars } from '../signals/WeightBars'
import { buildNewsCard } from '../../lib/signals/builders/news'
import { useRecommendationCards } from '../../hooks/mobile/useRecommendationCards'
import type { SignalCard } from '../../lib/signals/contract'
import { useMarketNews, MAX_NEWS_SYMBOLS } from '../../hooks/useMarketNews'
import { useMarketEvents } from '../../hooks/useMarketEvents'
import { useMarketData } from '../../hooks/useMarketData'
import {
  unusualMovers, outsizedActiveRisk, earningsAhead, earningsResult,
  corporateActions, economicReleases,
} from '../../lib/mobile/feed-templates'
import { useDerivedInsights, type DerivedInsight } from '../../hooks/mobile/useDerivedInsights'
import { ShareToUserModal } from '../feed/ShareToUserModal'
import { FeedCaptureSheet } from './FeedCaptureSheet'
import { PromoteToTradeIdeaModal } from '../ideas/PromoteToTradeIdeaModal'
import { PromptModal } from '../thoughts/PromptModal'
import { useFeedDwell } from '../../hooks/mobile/useFeedDwell'
import { interestScore, recordInterest } from '../../lib/mobile/feed-telemetry'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { SCENARIO_CARDS_KEY } from '../../lib/signals/scenario-cards-key'

/**
 * Retired: the banner and the Curate sheet now read `CATEGORY_LABEL`.
 *
 * This was a map of INTERNAL entry kinds — attention, lens, template — shown to
 * readers as filter labels. See lib/mobile/feed-categories for why that could
 * not hold.
 */

/**
 * How long a restore may wait for the feed to stop growing, in frames.
 *
 * Forty, the same bound the saved-offset restore uses and for the same reason:
 * a feed that never reaches the remembered depth — the reader was deeper than
 * today's feed goes — must settle rather than spin.
 */
const SETTLE_FRAMES = 40

/**
 * How many of the composed feed's opening cards are recorded as having LED it.
 *
 * Three, and small on purpose. This record exists for the composer's lead band,
 * which decides one slot, so it is a record of what opened the feed rather than
 * of what was seen.
 *
 * The arithmetic that fixes the number: `feed-rotation` keeps `MAX_TRACKED`
 * 300 entries and expires them after three days. At three per open, a reader
 * opening ten times a day accumulates about ninety inside that window, well
 * clear of eviction, so a card that led on Monday is still remembered on
 * Wednesday and the rotation has a real period. Marking a screenful instead
 * would fill the map in two days and evict the record before the expiry could
 * mean anything.
 */
const LEAD_MARK_COUNT = 3

/**
 * How far back from the end of the feed variety is measured.
 *
 * Twenty cards, which at a viewport of six is a little over three phone
 * screens — roughly what one flick covers. A fetch started when the reader is
 * that far from the thin part lands before they reach it.
 */
const VARIETY_RUNWAY = 20

/**
 * How few distinct families at the tail counts as running out.
 *
 * Three, and borrowed rather than invented: `feed-variety` already asserts
 * that an average screen shows at least three distinct families, so falling
 * below it at the tail is the same measurement saying the pool is spent.
 */
const MIN_TAIL_FAMILIES = 3

/**
 * How far past the reader the feed is held still.
 *
 * The read depth alone is not enough. A tile one below the fold is partly on
 * screen and about to be scrolled to, and letting it recompose between the
 * reader deciding to swipe and the swipe landing is the reordering this whole
 * module exists to prevent, at the one moment it would be most obvious.
 *
 * Ten, which is about a screen and a half at a viewport of six, so the tile
 * under the thumb and the one after it are settled before the reader can reach
 * them. Everything past it is material they have never seen, where there is
 * nothing to keep still and composing is strictly better.
 */
const FREEZE_LOOKAHEAD = 10

interface MobileDashboardProps {
  onNavigate?: (result: any) => void
}

// `onShare` and `onCreateIdea` were removed with `ReelsFeedItem`: they existed
// only to feed that component's own header buttons. Sharing still works — it
// routes through the card menu into ShareToUserModal — and neither prop was
// ever passed by DashboardPage.

/**
 * The phone dashboard: a full-screen, one-post-per-screen ideas feed.
 *
 * This replaces the desktop analytics dashboard on mobile rather than trying
 * to reflow it. The desktop surface is a wide multi-column workbench; squeezed
 * onto 390px it produces cramped cards and horizontal overflow no amount of
 * breakpointing fixes. A feed is the mobile-native shape, and it matches how
 * the app is actually used on a phone — reading and reacting, not authoring.
 *
 * Paging uses CSS scroll-snap rather than manual touch handling: it inherits
 * native momentum, rubber-banding and accessibility behaviour, and cannot
 * desynchronise from the scroll position the way an index-tracking
 * implementation does.
 */


/**
 * Which `SignalType` a lens row IS.
 *
 * ── Why this had to become a function ─────────────────────────────────────
 *
 * The mapping lived inside `rankInputFor`'s lens branch and nowhere else, so
 * the ENTRY carried no type at all — and `categoryOf`, which runs on entries
 * during filtering, fell through to `case 'lens': return 'decisions'`.
 * Crowding and a sized-but-unpriced position had just been declared Portfolio
 * in the registry, and the registry could not be consulted because the object
 * being classified did not say what it was. Exactly the defect insight entries
 * had with `capital`, one family over.
 *
 * Module scope, so the entry builder and the ranker call the same one and a
 * lens cannot be two types depending on who is asking. Conviction resolves by
 * direction, which is why this is not a plain lookup table.
 */
function lensSignalType(l: {
  type: string
  gap?: { direction?: string }
}): SignalType {
  if (l.type === 'breach') return 'target_hit'
  if (l.type === 'stale') return 'target_expired'
  if (l.type === 'untargeted') return 'no_target'
  if (l.type === 'conviction') {
    return l.gap?.direction === 'overweight' ? 'conviction_oversized' : 'conviction_undersized'
  }
  return 'crowding'
}

/**
 * Leaving the pill filter, written once.
 *
 * `family: null` drops the filter; `position: { viewKey: null }` drops the
 * anchor that belonged to the filtered VIEW while leaving `baseKey` — the tile
 * the reader was on when they filtered — for the unfiltered order to land on.
 * Both the banner's Clear and re-tapping the active pill write this exact
 * object, so there is one way out of a filter and one place it is defined.
 */
const CLEAR_TILE_FAMILY = { family: null, position: { viewKey: null } } as const

export function MobileDashboard({ onNavigate }: MobileDashboardProps) {
  const { user } = useAuth()
  // Required by `audit_events`. Optional context so the feed still renders for
  // a user who has not resolved an org yet; without it the judgment is local
  // only, which `recordSignalJudgment` reports as `skipped` rather than failed.
  const currentOrgId = useOrganizationOptional()?.currentOrgId ?? null
  const userId = user?.id

  /**
   * The working set is composed ONCE per visit and then held.
   *
   * `useFeedRefreshOnReturn` used to live here and refetched every stale feed
   * source when the tab came back. It was the wrong product: a reader working
   * down the feed who answers a message and returns wants the card they left,
   * not a re-ranked list. Freshness on this surface is a property of the FIRST
   * composition, not of a refresh cycle. `useFeedSessionStability` below pins
   * the sources instead; a deliberate refresh, a filter change, a reload and a
   * write still recompose.
   */
  useFeedSessionStability()

  const queryClient = useQueryClient()
  const { items, isLoading, isFetchingNextPage, hasNextPage, fetchNextPage, refetch } =
    useIdeasFeed({ mode: 'for_you' })

  // Re-rank on every open. staleTime keeps the network quiet within 30s, but
  // the point here is that returning to the feed reflects what changed.
  useEffect(() => { refetch() }, [refetch])

  const { sections, acknowledge, snoozeFor, markRead, refetch: refetchAttention, isLoading: attentionLoading } = useAttention()

  /* The rule moved to `lib/signals/attention-pool` unchanged, so desktop can
     reach it without importing this file or copying it. Both decisions it
     carries -- all four sections, most urgent first, and resolved/dismissed
     rows dropped -- are documented there. */
  const attentionItems = useMemo(() => attentionPool(sections), [sections])

  // Genuinely derived signals — stale coverage, conflicting team sentiment,
  // catalyst proximity. These are the real "what should I be thinking about"
  // cards; the `prompt` type is excluded because those are canned questions
  // with no finding behind them, which is precisely the filler complained of.
  const { data: derivedInsights = [], isLoading: insightsLoading } = useDerivedInsights()

  // Portfolio lenses: questions about the book that no other screen asks.
  // Deliberately part of the feed rather than a separate destination — the
  // whole point is that nobody goes looking for "is this position the right
  // size", so it has to arrive unprompted.
  const { data: lenses, isLoading: lensesLoading } = usePortfolioLenses()
  const { signals, isLoading: signalsLoading } = useSignalCards()
  /*
   * One query set for every parked-work card on the page.
   *
   * The same hook desktop uses, so the obligations and their change facts
   * are fetched once per shell rather than once per card — and React Query
   * dedupes it against the desktop mount when both exist. Mobile adds no
   * obligation query of its own.
   */
  const revisit = useReadyToRevisit()
  /**
   * The signal types that still earn a screen, filtered BEFORE a slot exists.
   *
   * ── Why the filter is here as well as in the builder ──────────────────────
   *
   * `buildIdeasSignalCard` suppresses both of these, and a suppression there is
   * the authoritative decision — it is logged with a reason and it holds for
   * every caller. But `FeedSlot` mounts a slot per ENTRY, and `renderCard`
   * returns null for a suppressed result, so a suppressed entry that reaches
   * the pool becomes a blank screen in a snap feed with no way to tell it from
   * a card that failed to render. That is the exact defect `renderCard`'s own
   * header describes.
   *
   * So the builder decides and this keeps the decision out of the layout.
   * `stale_coverage` joins `prompt`: it is the superseded silence-alone rule,
   * it duplicates `useDerivedInsights`, and it dates itself to the moment the
   * feed opened — see the builder for the whole argument.
   */
  const realSignals = useMemo(
    () => (signals ?? []).filter(
      sig => sig.signalType !== 'prompt' && sig.signalType !== 'stale_coverage',
    ),
    [signals]
  )

  const [shareItem, setShareItem] = useState<ScoredFeedItem | null>(null)
  const [promoteItem, setPromoteItem] = useState<ScoredFeedItem | null>(null)
  const [askItem, setAskItem] = useState<ScoredFeedItem | null>(null)
  /**
   * Asset the reader was looking at when they tapped Capture, so a thought
   * logged from the feed arrives already attached to its subject.
   *
   * `kind` and `note` are set only by controls that have already made the
   * choice for the reader — today just the active-risk what-if slider, which
   * arrives with a specific proposed weight and would lose it to a menu.
   */
  /**
   * The thought the last applied judgment wrote, so it can be shared.
   *
   * Held at the feed rather than on the card: the card that produced it may
   * have scrolled out of the window by the time the reader decides to send it,
   * and a windowed slot unmounting must not take the offer with it.
   */
  /** The asset whose thesis is open for editing, or nothing. */
  const [thesisSheet, setThesisSheet] = useState<{ assetId: string; symbol: string } | null>(null)

  /** The name whose ladder is gaining a case, or nothing. */
  const [newCaseSheet, setNewCaseSheet] = useState<
    /**
     * `seedName` prefills the case name.
     *
     * Set when the drawer is opened from a named rung on the ladder builder —
     * the reader has already said "Bull", and making them type it again in the
     * sheet that opened from the Bull row is the kind of repetition that made
     * the old control unusable. Absent for a free "+ Add a case".
     */
    { assetId: string; symbol: string; seedPrice: number | null; seedName?: string } | null
  >(null)
  const [newCaseName, setNewCaseName] = useState('')
  const [newCasePrice, setNewCasePrice] = useState('')
  /** A preset string, or the literal 'rolling' / 'date'. See the drawer. */
  const [newCaseHorizon, setNewCaseHorizon] = useState('12 months')
  const [newCaseProbability, setNewCaseProbability] = useState('')
  const [newCaseReasoning, setNewCaseReasoning] = useState('')
  const [newCaseDate, setNewCaseDate] = useState('')

  /* `targetCaseName` is gone with the control that needed it. The no-target
     card no longer asks which case a lone number belongs to, because it no
     longer collects a lone number — the ladder names its own rungs. */

  /**
   * The diagnostic strip.
   *
   * Read through `isFlagOn`, not from `location.search`. The root route
   * redirects with `<Navigate replace />` and drops the query string before
   * this component ever mounts — `main.tsx` consumes flags at module load for
   * exactly that reason, and reinventing a latch here failed for the reason
   * its comment already documented.
   */
  const debugOn = isFlagOn('feed-debug')

  /**
   * Tile Engine V2, for Target Expired and Case vs Price only.
   *
   * Read here beside `debugOn` and for the same reason: flags are consumed at
   * module load in `main.tsx`, and a latch inside the feed runs after the
   * router has already discarded the query string.
   */
  const tileEngineOn = isFlagOn('tile-engine-v2')

  const [lastThought, setLastThought] = useState<{ id: string; symbol: string | null } | null>(null)

  /**
   * The offer expires. Sharing is deliberate, and a bar that waits forever
   * turns into furniture the reader stops seeing — which is worse than not
   * offering, because it also covers the bottom of the card.
   */
  useEffect(() => {
    if (!lastThought) return
    const t = setTimeout(() => setLastThought(null), 6000)
    return () => clearTimeout(t)
  }, [lastThought])

  const [captureCtx, setCaptureCtx] = useState<
    {
      assetId: string | null
      symbol: string | null
      name: string | null
      /**
       * Which composer opens. Widened from `'thought'` alone: a research
       * question can equally become a prompt for somebody else, and the
       * capture sheet has always supported both — the type was the only thing
       * saying otherwise.
       */
      kind?: 'thought' | 'prompt'
      note?: string
    } | null
  >(null)

  /**
   * What the reader has already decided about, snapshotted once per mount.
   *
   * Read live, a disposition applied mid-scroll would delete the card under the
   * reader's thumb and jump the feed — the same reason `seenAtMount` is a
   * snapshot. Cards already on screen keep their place; the decision takes
   * effect on the next open or refresh, which is when a feed is allowed to
   * change shape.
   */
  const [dispositions, setDispositions] = useState<DispositionMap>(() => loadDispositions(userId ?? ''))
  useEffect(() => { setDispositions(loadDispositions(userId ?? '')) }, [userId])

  /**
   * Applied at the moment of decision, and reflected on the next open.
   *
   * `flagged` deliberately does not hide anything: the reader said the finding
   * is real and needs work, and hiding it then would be the surface raising
   * something and immediately removing the reminder.
   */
  /**
   * Judgment first, writing second — and writing is never compulsory.
   *
   * ── What this used to do, and why it was wrong ────────────────────────────
   *
   * A `flagged` judgment opened the capture sheet automatically, on the
   * reasoning that committing to work is worth a sentence. The reasoning is
   * fine and the trigger was not: `flagged` is a FEED state, not a statement
   * that the reader wants to write something. Five of the most ordinary answers
   * on the surface map to it — Thesis weaker, Cases outdated, Needs review,
   * Revise target, Needs update — so answering a question in one tap threw the
   * reader into a form they never asked for, which is precisely the friction
   * "judgment first" exists to remove. The compatibility mapping had started
   * dictating product behaviour.
   *
   * Now: tap, persist, stay in the feed. Capture is still one tap away on every
   * card's action bar and through the global control, and a follow-up prompt
   * ("add why?") is a later phase's job — offered, not imposed.
   */
  const applyVerdict = useCallback(
    async (card: SignalCard, question: string, o: VerdictOption, commentary?: string): Promise<boolean> => {
      if (!userId) return false
      const result = await recordSignalJudgment({
        userId,
        orgId: currentOrgId ?? null,
        card,
        question,
        judgment: {
          key: o.key,
          label: o.label,
          disposition: o.disposition,
          intent: o.intent,
        },
      })
      // The LOCAL write decides what the reader is told, because it is what the
      // feed reads on the next open. A dropped audit request must not stop
      // somebody triaging on a train; it is marked and left for a sync pass.
      if (result.durable === 'failed') {
        console.warn('[feed] judgment recorded locally but not durably', {
          card: card.type, key: o.key,
        })
      }

      /**
       * The answer becomes something the reader can find again.
       *
       * Applying a judgment used to produce an audit row and a card that
       * stopped asking — correct, and invisible. The surface asked for a
       * decision and gave back nothing usable ten minutes later.
       *
       * The option's `note` is already first-person prose written for exactly
       * this, so it lands as a private quick thought against the same name.
       * Failure here does not fail the judgment: the judgment is the record
       * and this is a convenience on top of it.
       */
      if (result.local && o.intent !== 'feed_quality') {
        const wrote = await writeJudgmentThought({
          userId, card, note: o.note,
          // The reader's own words go BELOW the generated line, not instead of
          // it: the generated sentence carries the numbers and the provenance,
          // and theirs carries the reason. Losing either would be a worse note.
          commentary,
        })
        if (wrote.thoughtId) setLastThought({ id: wrote.thoughtId, symbol: card.entity?.ticker ?? null })
      }

      return result.local
    },
    [userId, currentOrgId],
  )


  /**
   * Feedback about the feed, with the two effects kept apart.
   *
   * 1. RECORD it, to product telemetry, always.
   * 2. DISMISS the card, only where the option says it should.
   *
   * Two statements rather than one, because Phase 3's defect was a
   * compatibility state silently driving unrelated behaviour. "This was not
   * useful" and "hide this" are different claims, and a reader may mean the
   * first without the second — the option declares which, and neither is
   * inferred from the other.
   *
   * `feed_wrong_person` records a ROUTING complaint and does not touch
   * coverage. Repeated feedback may one day suggest an ownership change; a
   * menu tap silently rewriting team data would be a different product.
   */
  const applyFeedback = useCallback(
    (card: SignalCard, o: FeedFeedbackOption) => {
      // Fire-and-forget by design: the card goes away because the reader asked,
      // not because telemetry replied. A dismissal that waited on a network
      // round trip would be worse than a lost datapoint.
      recordFeedFeedback({ card, option: o, orgId: currentOrgId ?? null })
      if (o.dismisses && userId) {
        recordDisposition(userId, card.type, card.entity.id, {
          kind: 'rejected',
          // Namespaced so this never reads as an investment judgment. Anything
          // querying judgments filters on the `feed_` prefix — or, durably, on
          // the fact that this wrote no audit row at all.
          key: o.key,
          label: o.label,
          question: 'Feed feedback',
          cardType: card.type,
          until: Date.now() + DISPOSITION_DAYS.rejected * 86_400_000,
        })
        setDispositions(loadDispositions(userId))
      }
    },
    [userId, currentOrgId],
  )

  /**
   * Snooze and Dismiss, for every card type, through the one store.
   *
   * ── What this replaces ────────────────────────────────────────────────────
   *
   * `onSnooze={() => {}}` and `onDismiss={() => {}}` at six of this file's
   * seven card call sites. Both controls have been in the overflow menu since
   * the contract was written and neither has ever done anything — a card the
   * reader cannot get rid of, which the contract names as the thing that trains
   * people to scroll past the surface.
   *
   * It writes a `Disposition`, which is the mechanism the feed ALREADY uses to
   * decide what comes back and when. No second store, no snooze table, no new
   * schema: the two keys are classified in `judgment-policy` beside every other
   * key the surface writes, so the ranking gate suppresses them exactly the way
   * it suppresses an answered verdict.
   *
   * ── Why the card goes immediately ─────────────────────────────────────────
   *
   * `applyVerdict` deliberately does NOT refresh `dispositions`: answering a
   * question should not delete the card under the reader's thumb, because they
   * may want to read what they just answered. Triage is the opposite request.
   * "Dismiss" means "take this off my screen", and a dismissal that leaves the
   * card sitting there is indistinguishable from the no-op this replaces.
   * `applyFeedback` already refreshes for the same reason on its dismissing
   * options; this follows that precedent rather than inventing a third rule.
   */
  const triageCard = useCallback((card: SignalCard, action: TriageAction) => {
    if (!userId) return
    const stuck = recordTriage(userId, card, action)
    if (!stuck) {
      // Private browsing, a full quota, a disabled origin. Say so rather than
      // hiding the card and letting it come back tomorrow unexplained.
      console.warn('[feed] triage not persisted', { card: card.type, action })
      return
    }
    setDispositions(loadDispositions(userId))
  }, [userId])

  const { track } = useFeedDwell(userId)

  /**
   * Draft reweights on scenario cases, written from the feed.
   *
   * `draft_*` only — the published case is untouched, so this is reversible by
   * construction and needs no confirmation ceremony. The `user_id` filter is
   * belt and braces: RLS already restricts UPDATE to `auth.uid() = user_id`,
   * but it does so by matching zero rows and returning SUCCESS, so a bug that
   * sent somebody else's case id would report a save that never happened.
   * Filtering here makes that case an observable zero instead.
   */
  /**
   * Save one case's price.
   *
   * ── Why a price and not a probability ─────────────────────────────────────
   *
   * The old editor wrote `draft_probability`, so "editing a case" meant moving
   * how likely you thought it was — while the number on the card, on the
   * ladder and on the chart was the case PRICE. A reader who dragged what
   * looked like a bear case to $150 changed a probability instead, and nothing
   * said so.
   *
   * `draft_price` is the field the ladder actually renders, so the control and
   * the display now agree about which number is being changed.
   */
  /**
   * Save an analyst's own price target.
   *
   * ── Why this exists ──────────────────────────────────────────────────────
   *
   * Editing a target used to open the capture sheet and write a THOUGHT
   * saying what the reader would have set it to, leaving the stored target
   * untouched. Reported plainly: "the record a thought here doesn't make sense
   * because this is a price target — if I am editing my price target I want it
   * to edit my price target."
   *
   * That indirection was defensible when the feed had no write path to
   * `analyst_price_targets`. It has one — `saveCasePrice` writes `draft_price`
   * through the same table — so the honest thing is to write the target.
   *
   * Scoped to the reader's OWN row by `user_id`, matching the case writer: RLS
   * decides ownership server-side and fails silently, so the filter is what
   * turns somebody else's target into an observable zero rather than a save
   * that reports success and changed nothing.
   */
  const saveAnalystTarget = useCallback(
    async (
      assetId: string,
      price: number,
      /**
       * The horizon this number is given, where the caller collected one.
       *
       * ── Why a target card must write this and not only the price ────────
       *
       * `target_expired` fires on an elapsed horizon and on nothing else. A
       * write that moves the number and leaves the clock alone therefore
       * changes none of the signal's inputs: the card comes back saying the
       * view has outlived its horizon, which — having only been given a new
       * price — it has. The reader concludes their edit was lost.
       *
       * Publishing rather than drafting, for the same reason. `draft_price`
       * is an unpublished edit; it is not the stated view, the lens does not
       * read it, and the previous version of this function wrote ONLY that.
       * So the one control the card offered for revising a target could not
       * resolve the card it was reached from, by two independent mechanisms.
       *
       * ── Why this re-stamps `created_at` ─────────────────────────────────
       *
       * Because that is the column the horizon is measured from — see
       * `statedAtOf`, and the production measurement in its comment for why
       * `updated_at` cannot be. Writing the horizon without moving the anchor
       * would leave the card firing on the original date forever, which is the
       * exact defect this function exists to fix.
       *
       * Mutating a `created_at` is not something to do lightly, and it is
       * defensible here for one reason: this row is not an event, it is the
       * CURRENT stated view. Its history lives in
       * `analyst_price_target_history` and in the revision events, neither of
       * which this touches. The database already agrees — the
       * `create_outcome_for_target` trigger dates a fixed target's renewal
       * from `NOW()` on UPDATE rather than from the original insert.
       */
      horizon?: string,
    ): Promise<boolean> => {
      if (!userId) return false
      const now = new Date().toISOString()
      const patch: Record<string, unknown> = horizon
        ? {
            price,
            timeframe: horizon,
            timeframe_type: 'preset',
            is_rolling: false,
            created_at: now,
            updated_at: now,
            // A published number supersedes any draft of itself. Leaving one
            // behind would show a pending edit against a target that already
            // moved past it.
            draft_price: null,
            draft_timeframe: null,
            draft_updated_at: null,
          }
        // No horizon collected: the old behaviour, which stages rather than
        // states. Kept for the target-hit card, whose claim is about a price
        // being reached and which does not ask for a horizon.
        : { draft_price: price, draft_updated_at: now }

      const { error } = await (supabase as any)
        .from('analyst_price_targets')
        .update(patch as any)
        .eq('asset_id', assetId)
        .eq('user_id', userId)
      if (error) {
        // Reported, not swallowed. The caller keeps its editor open on false —
        // a write that did not land must never look like one that did.
        console.warn('[feed] target not saved', { assetId, error })
        return false
      }
      await queryClient.invalidateQueries({ queryKey: [...SCENARIO_CARDS_KEY] })
      await queryClient.invalidateQueries({ queryKey: ['analyst-price-targets', assetId] })
      await queryClient.invalidateQueries({ queryKey: ['portfolio-lenses'] })
      await refetchAttention?.()
      return true
    },
    [userId, queryClient, refetchAttention],
  )

  /**
   * Save one case by its row id, with no card to invalidate against.
   *
   * The scenario-card path knows which card it is saving for and uses that to
   * drive its spinner. A target card editing the same ladder does not, so this
   * is the same write without the per-card busy state — one function rather
   * than two, because two writers to one table drift.
   */
  /**
   * Add a case to a name's ladder.
   *
   * ── Two rows, because a case is two things ────────────────────────────────
   *
   * `scenarios` names it and is per-asset; `analyst_price_targets` holds THIS
   * analyst's number for it. The "+" was rendered and wired to nothing, so a
   * ladder could be read and edited but never extended — reported twice.
   *
   * Seeded at the current price rather than at zero or empty. A case with no
   * number is not a case, and starting it where the name actually trades gives
   * the reader something to drag FROM; the row is a draft until they save it,
   * exactly like every other value on this surface.
   */
  const addCase = useCallback(
    async (
      assetId: string,
      name: string,
      seedPrice: number | null,
      /**
       * The rest of what a stored target carries.
       *
       * `analyst_price_targets` holds a horizon, a probability and the
       * reasoning alongside the number. A case created without them is a bare
       * figure somebody has to interpret later, which is the complaint this
       * whole area started from. All optional — a target with only a price is
       * still a target.
       */
      extra?: {
        /**
         * A preset string ("12 months"), or the literal 'rolling' / 'date'.
         *
         * One field rather than separate flags, because the columns behind it
         * are mutually exclusive in practice — and encoding them separately is
         * how the old control set `is_rolling` without ever setting
         * `timeframe_type`, which is why "ends on a date" did nothing.
         */
        horizon: string | null
        probability: number | null
        reasoning: string | null
        targetDate?: string | null
      },
    ) => {
      if (!userId || !name.trim()) return
      const { data: scenario, error: sErr } = await (supabase as any)
        .from('scenarios')
        .insert({ asset_id: assetId, name: name.trim(), created_by: userId } as any)
        .select('id')
        .single()
      if (sErr || !scenario) { console.warn('[feed] scenario not created', { assetId, name, sErr }); return }

      const { error: tErr } = await (supabase as any)
        .from('analyst_price_targets')
        .insert({
          asset_id: assetId,
          scenario_id: (scenario as any).id,
          user_id: userId,
          price: seedPrice ?? 0,
          // A draft, like every other unsaved value here. `organization_id` is
          // left to the column default rather than passed — a second source of
          // truth for tenancy is the one thing the org work is careful about.
          draft_price: seedPrice ?? null,
          draft_updated_at: new Date().toISOString(),
          /**
           * The horizon, written as the trio the schema actually stores.
           *
           * Every row in production is `timeframe_type: 'preset'` with a
           * string like "12 months". A dated horizon sets `timeframe_type`
           * and `target_date`; a rolling one sets `is_rolling` and by
           * definition never expires, which is what makes the stale-target
           * lens skip it.
           */
          ...(extra?.horizon === 'rolling'
            ? { is_rolling: true, draft_is_rolling: true, timeframe_type: 'rolling' }
            : extra?.horizon === 'date'
              ? {
                  timeframe_type: 'date',
                  ...(extra.targetDate
                    ? { target_date: extra.targetDate, draft_target_date: extra.targetDate }
                    : {}),
                }
              : extra?.horizon
                ? { timeframe: extra.horizon, draft_timeframe: extra.horizon, timeframe_type: 'preset' }
                : {}),
          ...(extra?.probability != null ? { probability: extra.probability, draft_probability: extra.probability } : {}),
          ...(extra?.reasoning ? { reasoning: extra.reasoning, draft_reasoning: extra.reasoning } : {}),
        } as any)
      if (tErr) { console.warn('[feed] case target not created', { assetId, name, tErr }); return }

      await queryClient.invalidateQueries({ queryKey: [...SCENARIO_CARDS_KEY] })
      await queryClient.invalidateQueries({ queryKey: ['portfolio-lenses'] })
    },
    [userId, queryClient],
  )

  const saveCasePriceById = useCallback(
    async (caseId: string, price: number) => {
      if (!userId) return
      const { error } = await (supabase as any)
        .from('analyst_price_targets')
        .update({ draft_price: price, draft_updated_at: new Date().toISOString() } as any)
        .eq('id', caseId)
        .eq('user_id', userId)
      if (error) { console.warn('[feed] case not saved', { caseId, error }); return }
      await queryClient.invalidateQueries({ queryKey: [...SCENARIO_CARDS_KEY] })
      await queryClient.invalidateQueries({ queryKey: ['portfolio-lenses'] })
    },
    [userId, queryClient],
  )

  // Resume the previous session if there is a recent one, so returning from an
  // asset lands where the user left. A fresh visit gets a new seed, which is
  // what makes a genuine refresh reorder the feed.
  /**
   * Show one kind only. Set by tapping a tile's category chip — the chip names
   * what a card is, so it is the obvious control for "more like this", and
   * having it do nothing was a dead affordance on every tile.
   */
  /**
   * Curate or Explore. A browsing MODE, not a filter.
   *
   * Deliberately outside `feedFilter`: the category row answers "which of these
   * do I want", and this answers "which question am I asking" — what deserves
   * my attention, or what might be interesting. Folding it into the filters
   * would make Explore look like a sixth category, which is the one thing the
   * phase brief is explicit that it is not.
   */
  const [mode, setMode] = useState<'curate' | 'explore'>('curate')
  /** Explore's own category selection, kept apart from Curate's filter state. */
  const [exploreCategory, setExploreCategory] = useState<FeedCategory | null>(null)
  /**
   * The Explore tile a reader has opened, if any.
   *
   * Explore is preview -> rich tile -> asset page. Tapping a preview used to
   * jump straight to the asset route, which skips the middle step and throws
   * away the reader's place in the mosaic. This holds the opened item so the
   * rich card can render over Explore, with Explore still mounted behind it.
   */
  const [exploreFocus, setExploreFocus] = useState<ExploreItem | null>(null)
  /**
   * The rect the sheet grows from, captured at the moment of the tap.
   *
   * Held beside the focused item rather than inside it: the item is data and
   * this is a measurement of the DOM, and the two have different lifetimes —
   * the rect is stale the moment the reader scrolls, which is why dismissal
   * re-measures rather than reusing it. See `ExploreExpansion`.
   */
  const [exploreOrigin, setExploreOrigin] = useState<ExpansionOrigin | null>(null)
  /**
   * An external story opened from Explore.
   *
   * Held beside `exploreFocus` rather than inside it: the grid stays mounted
   * underneath, so closing the reader returns to the exact scroll position and
   * category without the mosaic rebuilding. Same reason the focus overlay is an
   * overlay and not a route.
   */
  const [exploreArticle, setExploreArticle] = useState<{
    url: string; title: string | null; source: string | null
    /** The position the story is about; see `ArticleReader.desk`. */
    desk?: { symbol: string; assetId: string | null; holding: string | null } | null
  } | null>(null)

  /**
   * The target/cases editor, opened over the card instead of replacing it.
   *
   * "Set a target" and "Review cases" both routed to the asset page, which is
   * the whole surface for a change that takes one number and a horizon — the
   * reader loses the feed, their place in it, and the card they were answering.
   */
  const [targetSheet, setTargetSheet] = useState<
    {
      assetId: string; symbol: string; price: number | null
      /**
       * A resolution waiting on the ladder being saved.
       *
       * Present only when the sheet was opened from an expired-target card's
       * "Review cases" choice. Opening the ladder resolves nothing; the
       * judgment is recorded when the reader actually saves a case, and
       * dismissing the sheet drops this without a write.
       */
      pending?: { commit: (r: any) => Promise<boolean>; resolution: any }
    } | null
  >(null)

  /**
   * The expanded chart, or nothing.
   *
   * Held here rather than per card so only one can ever be open, and so a
   * windowed slot collapsing underneath does not take the overlay with it.
   * Everything it needs is captured at open time — the series, the overlays,
   * the resolved name — which also means it cannot re-resolve a symbol and
   * find a different one.
   */
  const [fsChart, setFsChart] = useState<{
    symbol: string
    companyName: string | null
    series: any[]
    bands: PriceBand[]
    markers: PriceMarker[]
    /**
     * The window the card was showing when expand was pressed.
     *
     * A snapshot taken at that instant, not shared state: two cards in the
     * feed hold entirely separate inline selections, and neither learns
     * anything from the other opening a chart.
     */
    initialRange?: RangeKey | null
  } | null>(null)

  const [kindFilter, setKindFilter] = useState<string | null>(null)

  /**
   * The curated view: several facets at once, intersected.
   *
   * kindFilter above stays as the tile chip's one-tap "more like this" — it is
   * the right control for a glance. This is the other half: you cannot express
   * "European industrials, news and decisions only" by tapping a chip.
   */
  const [feedFilter, setFeedFilter] = useState<FeedFilter>(EMPTY_FILTER)
  const [filterSheetOpen, setFilterSheetOpen] = useState(false)
  const { data: facets } = useFeedFacets()

  /**
   * Whose feed session this is.
   *
   * `feed-session` used to be one entry for the whole origin, so a second
   * reader on the same phone resumed the first one's seed and scroll offset,
   * and switching org restored a position in a feed that no longer held those
   * cards. It carries no intelligence — a seed, a cycle and an offset — but
   * "put me back where I was" put people back where somebody else was.
   *
   * Null on either half means no load and no save: the first render can happen
   * before the org query resolves, and an entry written then is one the next
   * render cannot find and a different reader could.
   */
  const feedScope = useMemo(
    () => ({ userId: userId ?? null, orgId: currentOrgId }),
    [userId, currentOrgId],
  )
  const [resumed, setResumed] = useState(() => loadFeedSession(feedScope))

  /**
   * The same scope, as the key the in-memory continuity map is filed under.
   *
   * `feed-session` remembers the SEED across a reload; this remembers the
   * FILTER and the tile across an in-app navigation and deliberately not
   * across a reload. Two lifetimes, two stores, one scope. See
   * `lib/mobile/feed-continuity`.
   */
  const continuityKey = useMemo(() => feedScopeKey(feedScope), [feedScope])
  /**
   * Read once, at mount, before anything can overwrite it.
   *
   * Returning from an asset page remounts this component, so this read IS the
   * restore: whatever the reader had filtered to, and where they were in it
   * and underneath it, is still in the module from before they left.
   */
  /**
   * Read once, at mount — after a persisted snapshot has been handed back.
   *
   * ── The report ────────────────────────────────────────────────────────────
   *
   * From an iPhone: leave Safari for another app, come back, and the feed is at
   * the top. iOS evicts a backgrounded tab under memory pressure and reloads it
   * on return, and this module's state lived only for the life of the bundle —
   * so a page load the reader never asked for looked exactly like a refresh and
   * threw their place away.
   *
   * `hydrateFeedContinuity` puts the snapshot back before this read, and only
   * when the page was hidden at the moment it died. A reader who actually hits
   * refresh still gets a fresh feed, which is what the continuity module's
   * header argues for and what this must not cost.
   */
  const [restoredContinuity, setRestoredContinuity] = useState(() => {
    hydrateFeedContinuity(feedScopeKey(feedScope))
    return readFeedContinuity(feedScopeKey(feedScope))
  })

  /**
   * The tile pill's filter: ONE family, or nothing.
   *
   * ── What this replaces ────────────────────────────────────────────────────
   *
   * The pill handed `card.type` up and the dashboard threw it away, filtering
   * instead by `categoryOf({ kind: trackAs })` — the entry KIND reclassified
   * into one of six broad categories. So tapping "Case vs Price" asked for all
   * of Decisions, and which category you got depended on which hook had
   * produced the row rather than on the pill you touched. Two different pills
   * on two cards of the same kind gave the identical feed.
   *
   * `familyOf` is the vocabulary the pill is already written in — it is what
   * tells a held framework break from an unheld case-vs-price, and the five
   * Research framings from each other. It is also exactly what the Curate
   * sheet's rows resolve to, so the pill and the sheet cannot disagree.
   */
  const [tileFamily, setTileFamily] = useState<string | null>(() => restoredContinuity.family)
  const [shuffleSeed, setShuffleSeed] = useState(() => resumed?.seed ?? Math.floor(Math.random() * 2 ** 31))

  // The feed must not end. Ideas paginate from the server, but attention,
  // signals and derived insights are finite sets. When the server has no more
  // pages, additional cycles of the derived insights are appended instead of
  // the scroll simply stopping. Each cycle is reshuffled and labelled, so it
  // reads as "here is the rest of the book to look at" rather than a silent
  // repeat.
  const [cycle, setCycle] = useState(() => resumed?.cycle ?? 0)

  /**
   * What the feed knows about this reader: what they have seen, and what they
   * dwell on. Both frozen for the life of the mount so the ranking cannot move
   * under the thumb as the reader's own scrolling is recorded — and both
   * re-read when the READER changes, which is the part that was missing.
   *
   * They were two `useState` initialisers keyed on a `userId` that is
   * `undefined` for the first frames of a cold start, with nothing to correct
   * them afterwards. See `useReaderSnapshots`.
   */
  const { seenAtMount, interestAtMount } = useReaderSnapshots(userId)
  const [readthroughFor, setReadthroughFor] = useState<ScoredFeedItem | null>(null)
  /**
   * The pagination sentinel, held in STATE rather than a ref.
   *
   * ── The bug this fixes ────────────────────────────────────────────────────
   *
   * Explore and the feed are the two arms of one ternary (`mode === 'explore'
   * ? … : …`), so leaving the feed UNMOUNTS its whole subtree — scroller,
   * slots and this sentinel — while `MobileDashboard` stays mounted and keeps
   * every piece of its state and all of its refs.
   *
   * The scroller survives that because `attachScroller` puts it in state, so
   * each effect that observes it re-runs against the new element. This was a
   * `useRef`. Writing to a ref does not render, and the IntersectionObserver
   * effect below depends only on `[hasNextPage, isFetchingNextPage,
   * fetchNextPage, baseFeedEntries.length, tailVariety]` — none of which
   * change when a reader comes back. So the effect never re-ran, the observer
   * went on watching the DETACHED node, and a detached node never intersects
   * anything again.
   *
   * The consequence was that `fetchNextPage()` and `setCycle(c => c + 1)`
   * stopped firing for the rest of the session. The feed kept exactly the
   * tiles it already had, so a reader who returned and scrolled to the bottom
   * found nothing below it — reported from pilot testing as swiping no longer
   * advancing to the next tile. The feed was not stuck; it had stopped
   * growing, which looks identical from a thumb.
   *
   * `setSentinel` is a stable setter, so it is safe as a callback ref, and the
   * element is now a dependency of the observer effect.
   */
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)
  // State, not a ref. The component returns early while loading, so the
  // scroller does not exist on first render — effects keyed on a ref bound to
  // nothing and never re-ran, which is why pull-to-refresh did nothing and the
  // scroll position was never saved.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)

  /**
   * Land the reader's position before the first paint, not after it.
   *
   * ── The report ────────────────────────────────────────────────────────────
   *
   * "Switching back to Ideas from Explore, the tile sort of flashes instead of
   * smoothly opening."
   *
   * That flash is the restore itself becoming visible. The restores below run
   * in effects, after React has committed and the browser has painted, and the
   * earliest of them waits a frame more for `requestAnimationFrame`. So the
   * feed paints once at the top, and the reader sees it there before it jumps.
   *
   * It is new. While the restore was broken the feed simply stayed at the top,
   * which is wrong but never moves; a restore that works is what made the jump
   * visible.
   *
   * ── Why the ref callback is the right moment ──────────────────────────────
   *
   * It runs during the commit, once the scroller and its slots are in the DOM
   * and before the browser has painted anything. Setting `scrollTop` here means
   * the first paint IS the restored position, so there is no intermediate frame
   * to see.
   *
   * The measurement is available that early because of how the feed is built:
   * every slot is exactly one scroller height whether or not its card is
   * mounted, so `scrollHeight` describes the whole list from the first commit
   * rather than growing as cards arrive.
   *
   * This does not replace the effects below. A feed that is still growing —
   * a cold load, where the entries themselves have not arrived — needs the
   * retry loop they own. This removes the flash from the common case, which is
   * a return to a feed that is already built.
   */
  const attachScroller = useCallback((el: HTMLDivElement | null) => {
    setScroller(el)
    if (!el) return
    const want = loadFeedSession(feedScope)?.scrollTop ?? 0
    if (!want) return
    const reachable = el.scrollHeight - el.clientHeight
    if (reachable > 0) el.scrollTop = Math.min(want, reachable)
  }, [feedScope])

  /**
   * The feed's own box, observed ONCE for the whole feed.
   *
   * ── Why the container is measured and the tiles are not ─────────────────
   *
   * Geometry has to be responsive, and nothing can be responsive without
   * knowing the room it has. But measuring each TILE would defeat the point:
   * a height read off a rendered card exists only for tiles the reader has
   * already passed, so a deep scroll offset would mean two different things
   * depending on how they got there. One observation of the box every tile
   * shares is a different act — it is an input to a pure calculation, not a
   * per-tile measurement, and it keeps `resolveTile` deterministic.
   *
   * ── Why not `100dvh` ────────────────────────────────────────────────────
   *
   * Because the feed is not the viewport. On a real 400x700 device the app
   * chrome above the feed takes about 110px, so the scroller is 590 while
   * `100dvh` is 700 — and a tile sized to the latter is 110px taller than the
   * box it lives in, which puts its action tray below the visible area. That
   * was the systemic bug this whole seam exists to prevent recurring.
   *
   * ── The first paint ─────────────────────────────────────────────────────
   *
   * Seeded synchronously from the element in the same commit the ref lands,
   * so the first measured value IS the first rendered value. Without that the
   * feed would paint every tile at a fallback height and then reflow to the
   * real one — the 844-then-jump-to-361 that windowing cannot absorb. The
   * fallback below is only for an element that reports a zero box (jsdom, a
   * display:none ancestor), where any number is a guess and the safe guess is
   * the one that reserves more rather than less.
   */
  const [feedContainer, setFeedContainer] = useState<TileContainer>(
    () => ({ width: 390, height: 734 }),
  )

  useEffect(() => {
    if (!scroller) return
    const read = () => {
      const w = scroller.clientWidth
      const h = scroller.clientHeight
      if (w <= 0 || h <= 0) return
      setFeedContainer(prev =>
        prev.width === w && prev.height === h ? prev : { width: w, height: h })
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    // One observer, on the feed. Not one per tile — see above.
    const ro = new ResizeObserver(read)
    ro.observe(scroller)
    return () => ro.disconnect()
  }, [scroller])
  const restoredRef = useRef(false)

  // One query for every asset referenced by an attention item, rather than a
  // lookup inside each card.
  //
  // The derivation moved to lib/signals/attention-pool.ts, which drops any
  // context.asset_id that is not a uuid. It was dropping only falsy values,
  // and production was serving a row whose context.asset_id is the string
  // `a1` -- so Postgres rejected the batch and NO asset name on this feed
  // resolved, every five minutes, indefinitely. See that function's comment
  // for the measurement.
  const attentionAssetIdList = useMemo(
    () => attentionAssetIds(attentionItems),
    [attentionItems]
  )
  const { data: attentionAssets } = useQuery({
    queryKey: ['attention-feed-assets', attentionAssetIdList],
    queryFn: async () => {
      if (!attentionAssetIdList.length) return {} as Record<string, { symbol: string; company_name: string | null }>
      const { data, error } = await supabase
        .from('assets')
        .select('id, symbol, company_name')
        .in('id', attentionAssetIdList)
      if (error) throw error
      return Object.fromEntries((data ?? []).map((a: any) => [a.id, a]))
    },
    enabled: attentionAssetIdList.length > 0,
    staleTime: 5 * 60 * 1000,
  })

  // Attention items are raised per trade-queue row, so a four-leg pair
  // produces four near-identical decision cards. Look up pair membership for
  // the sources on screen so legs of one pair can be collapsed into a single
  // tile.
  const attentionSourceIds = useMemo(
    () => attentionItems
      .filter(a => a.source_type === 'trade_queue_item')
      .map(a => a.source_id)
      .filter(Boolean) as string[],
    [attentionItems]
  )
  const { data: pairInfo, isLoading: pairInfoLoading } = useQuery({
    queryKey: ['attention-pair-membership', attentionSourceIds],
    queryFn: async () => {
      const empty = { keyBySource: {} as Record<string, string>, legsByPair: {} as Record<string, any[]> }
      if (!attentionSourceIds.length) return empty

      const { data: sources, error } = await supabase
        .from('trade_queue_items')
        .select('id, pair_id, pair_trade_id')
        .in('id', attentionSourceIds)
      if (error) throw error

      const keyBySource: Record<string, string> = {}
      const pairKeys = new Set<string>()
      for (const row of (sources ?? []) as any[]) {
        const key = row.pair_trade_id || row.pair_id
        if (!key) continue
        keyBySource[row.id] = key
        pairKeys.add(key)
      }
      if (!pairKeys.size) return { keyBySource, legsByPair: {} }

      // Every leg of those pairs, so the surviving card can show the whole
      // trade rather than the one leg that happened to raise the alert.
      const keys = [...pairKeys]
      const { data: legs } = await supabase
        .from('trade_queue_items')
        .select('id, action, pair_id, pair_trade_id, pair_leg_type, assets:asset_id(id, symbol, company_name)')
        .or(`pair_id.in.(${keys.join(',')}),pair_trade_id.in.(${keys.join(',')})`)
        .eq('visibility_tier', 'active')
        .neq('status', 'deleted')

      const legsByPair: Record<string, any[]> = {}
      for (const leg of (legs ?? []) as any[]) {
        const key = leg.pair_trade_id || leg.pair_id
        if (!key) continue
        ;(legsByPair[key] ||= []).push(leg)
      }
      return { keyBySource, legsByPair }
    },
    enabled: attentionSourceIds.length > 0,
    staleTime: 60_000,
  })
  const pairKeyBySource = pairInfo?.keyBySource

  // Drop only genuinely empty cards. An earlier 24-character threshold was
  // hiding real posts — short reasoning is still reasoning. This now catches
  // just the AI insights that arrive as a call to action with no finding.
  const substantive = items.filter(item => {
    // Drop the generated discovery prompts. They are eight hardcoded questions
    // ("What are the biggest risks to your portfolio right now?") emitted when
    // human content runs thin, yet they render under an "AI Insight" badge —
    // an action prompt with no finding behind it. The mobile feed now carries
    // attention items and genuinely derived signals, so it does not need
    // filler to stay populated.
    if ((item as any).meta?.isDiscovery) return false

    if (stripMarkup(item.content ?? '').length > 0) return true
    if ('title' in item && item.title) return true
    return 'asset' in item && !!item.asset
  })

  // Demote what has already been seen so the feed does not open on the same
  // post every time. `seenAtMount` is a snapshot for the reader — see
  // `useReaderSnapshots` — because reading it live would reshuffle the list
  // underneath them as they scroll.
  const visibleItems = useMemo(
    () => rotateBySeen(substantive, seenAtMount),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [substantive.map(i => i.id).join(','), seenAtMount]
  )

  /**
   * How each idea on screen has CHANGED, in one batched read.
   *
   * Derived from what the feed is showing rather than from the whole table, for
   * the same reason the news query is: a feed must not issue an unbounded audit
   * scan because somebody scrolled. Trade ideas only — a quick thought has no
   * revision history worth a row.
   *
   * What it can prove is deliberately narrow. `updateTradeIdea` records WHICH
   * fields changed and when, and records the previous value of none of them
   * except the rationale, so the strip says "Target revised · 6d ago" and never
   * "$120 -> $135". See `lib/signals/idea-evolution`.
   */
  const ideaIdsOnScreen = useMemo(
    () => (visibleItems as any[])
      .filter(i => i?.type === 'trade_idea')
      .map(i => String(i.id))
      .slice(0, 30),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleItems.map((i: any) => i.id).join(',')],
  )
  const { data: ideaEvolution } = useIdeaEvolution(ideaIdsOnScreen)

  // Record what actually reached the screen, so the next open leads with
  // something else.
  useEffect(() => {
    if (!userId || !visibleItems.length) return
    const timer = setTimeout(() => markSeen(userId, visibleItems.slice(0, 10).map(i => i.id)), 1500)
    return () => clearTimeout(timer)
  }, [userId, visibleItems])

  // News for the names already in front of the reader. Deliberately derived
  // from what the feed is showing rather than the whole book: each symbol
  // costs a provider call, and a story about a name you are not looking at is
  // not why you opened this.
  const newsSymbols = useMemo(() => {
    const out: string[] = []
    for (const item of visibleItems) {
      const sym = ('asset' in item && item.asset ? item.asset.symbol : null) as string | null
      if (sym) out.push(sym)
    }
    for (const sig of realSignals) {
      const sym = sig.relatedAssets?.[0]?.symbol
      if (sym) out.push(sym)
    }
    /**
     * The news hook's own cap, not a number of this file's own.
     *
     * ── The comment that used to be here, and why it was wrong ────────────
     *
     * It said twenty-four, on the reasoning that "`useMarketNews` posts the
     * whole list to one edge function in a single request, so the marginal
     * cost of a name is a longer query string". That is true of ONE of the
     * four sources. `market-news` loops the symbol list one name at a time in
     * `fromFinnhub`, `fromYahoo` and `fromYahooRss` -- three upstream calls
     * per name -- and only `fromAlphaVantage` batches.
     *
     * The 24 never took effect either way: `useMarketNews` slices to
     * `MAX_NEWS_SYMBOLS` itself, so half of what this built was discarded a
     * function call later, and the feed's budgeting was against a number that
     * was not the one in force. It now asks about exactly what it sends.
     *
     * Raising the real cap is a provider-rate-limit decision, not a layout
     * one, and is deliberately not made here.
     */
    return Array.from(new Set(out)).slice(0, MAX_NEWS_SYMBOLS)
  }, [visibleItems, realSignals])

  /**
   * Cached closes for the names on screen, for the price pane.
   *
   * Keyed off `newsSymbols` — the names the feed is already showing — for the
   * same reason the news query is: a chart of a name nobody is looking at
   * costs a round trip and answers no question.
   */

  const { data: news } = useMarketNews(newsSymbols)
  const newsItems = news?.items ?? []

  const { data: events } = useMarketEvents(newsSymbols)

  /** Symbol → asset, for turning a story's tickers into things you can open. */
  const assetBySymbol = useMemo(() => {
    const map = new Map<string, { id: string; symbol: string; companyName?: string | null; sector?: string | null }>()
    for (const item of visibleItems) {
      const a = ('asset' in item ? item.asset : null) as any
      if (a?.symbol) map.set(a.symbol.toUpperCase(), { id: a.id, symbol: a.symbol, companyName: a.company_name, sector: a.sector })
    }
    for (const sig of realSignals) {
      for (const a of (sig.relatedAssets ?? []) as any[]) {
        if (a?.symbol) map.set(a.symbol.toUpperCase(), { id: a.id, symbol: a.symbol, companyName: a.company_name, sector: a.sector })
      }
    }
    return map
  }, [visibleItems, realSignals])

  // Live quotes for the names on screen — the input to the unusual-mover and
  // earnings-reaction templates.
  const { quotes: feedQuotes } = useMarketData(newsSymbols, { enabled: newsSymbols.length > 0 })

  // Active weight needs both sides: what the book holds and what the benchmark
  // holds. Fetched together and joined here rather than per-card, which would
  // be a query per position.
  const EMPTY_ACTIVE_RISK = useMemo(
    () => ({ rows: [] as any[], notHeldCount: 0, notHeldActivePct: 0 }),
    [],
  )
  const { data: activeRisk = EMPTY_ACTIVE_RISK } = useQuery({
    // The org is part of the key AND part of the gate. Without it there is
    // nothing safe to compute — the same rule the research scan applies, and
    // the reason this query now names the organisation rather than trusting
    // RLS to have narrowed it.
    queryKey: ['feed-active-risk', userId, currentOrgId],
    enabled: !!userId && !!currentOrgId,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      /**
       * Every active book in THIS organisation.
       *
       * ── Two defects, both found by audit rather than by anything failing ──
       *
       * 1. No `organization_id` predicate. Every other query on this path
       *    scopes explicitly — `portfolios!inner(organization_id)` in the
       *    lenses, `.eq('organization_id', ...)` in the research scan — and
       *    this one relied entirely on RLS. Migrations do not describe
       *    production in this codebase, so "RLS will catch it" is a hope, not
       *    a guarantee, and the cost of being wrong is another org's book.
       *
       * 2. `.order('name').limit(1)`. The order was added because an unordered
       *    `limit(1)` returned a different row between reloads — which fixed
       *    the flicker and left the real problem: active risk described
       *    whichever book sorts first alphabetically, unlabelled as such, on a
       *    desk with eleven of them.
       *
       * Corrected to ALL active books rather than a different single one.
       * `ActiveRiskInput` already carries `portfolioId` and `portfolioName`
       * and `buildActiveRiskCard` already prints the book, so book identity
       * travels with each row and `selectActiveRisk` ranks across them by
       * absolute active weight exactly as it ranked within one. Inventing a
       * "primary portfolio" would be a third arbitrary choice; there is no
       * such concept in this product.
       */
      const { data: portfolios } = await supabase
        .from('portfolios')
        .select('id, name')
        .eq('status', 'active')
        .eq('organization_id', currentOrgId!)
        .order('name', { ascending: true })
      const books = ((portfolios as any[]) ?? []).filter(p => p?.id)
      if (!books.length) return { rows: [], notHeldCount: 0, notHeldActivePct: 0 }
      const bookIds = books.map(p => p.id as string)
      const bookName = new Map<string, string>(books.map(p => [p.id as string, p.name as string]))

      const [{ data: holdings }, { rows: bench }] = await Promise.all([
        supabase
          .from('portfolio_holdings')
          .select('portfolio_id, asset_id, shares, price, date, assets(id, symbol, asset_type, current_symbol, lifecycle_status)')
          .in('portfolio_id', bookIds)
          // Newest first so a truncating cap drops the OLDEST rows rather than
          // an arbitrary slice — the same bound and the same reasoning as the
          // lenses' holdings read.
          .order('date', { ascending: false, nullsFirst: false })
          .limit(5000),
        // Each book's newest benchmark file, resolved per portfolio and
        // filtered server-side. Selecting by portfolio alone transferred every
        // historical date — 33 of them in production, and one more each day —
        // only for the browser to discard all but the newest.
        fetchLatestBenchmarkWeightsFor(supabase as never, bookIds),
      ])

      /**
       * The current book, per book, from the one shared derivation.
       *
       * This was "the newest row per ASSET", which was correct only because
       * the query had already narrowed to a single portfolio. Reading several
       * books through it would have merged them: one denominator across every
       * portfolio, and a name held in two books reduced to whichever row
       * arrived first. `currentBook` groups by portfolio, applies each book's
       * own latest snapshot date, and refuses a share claim from a book too
       * small to support one.
       */
      /*
       * Marks are read, not defaulted. `currentBook(rows)` with no second
       * argument leaves `markFor` falling back to each row's own CARRYING
       * price for both the numerator and the denominator of a weight, so the
       * active-risk card measured the book at cost while the Portfolio lens
       * measured it at market. Same rows, same arithmetic, different money.
       *
       * The select above already carries `current_symbol`, which is what the
       * close is keyed on, so this is reuse of the canonical reader rather
       * than a new price path.
       */
      const marks = await fetchBookMarks(marksAssetsOf((holdings as any[]) ?? []))
      const book = currentBook((holdings as any[]) ?? [], marks)
      if (!book.positions.length) return { rows: [], notHeldCount: 0, notHeldActivePct: 0 }

      /**
       * One benchmark file PER BOOK, newest wins.
       *
       * Keyed by portfolio as well as asset now. Flattening the index files of
       * several books into one map would give a portfolio another portfolio's
       * benchmark — and an active weight is a difference against a specific
       * index, so that is not an approximation, it is a different number.
       */
      // Already narrowed to each book's newest file, and already passed
      // through `latestBenchmarkRows`, by the query helper.
      const currentBench = bench ?? []
      const benchByBook = new Map<string, Map<string, number>>()
      for (const b of currentBench as any[]) {
        const forBook = benchByBook.get(b.portfolio_id) ?? new Map<string, number>()
        forBook.set(b.asset_id, Number(b.weight))
        benchByBook.set(b.portfolio_id, forBook)
      }

      /**
       * Index constituents the book does not hold at all.
       *
       * One decision, not N. A concentrated book against a 500-name index is
       * underweight every name it skipped, and listing those would bury the
       * positions somebody actually chose. The peer pane states them as a
       * single line — see `ActiveWeightPeers` — so the number is visible
       * without pretending to be a ranking.
       */
      /**
       * Index constituents nobody holds, counted per book and then summed.
       *
       * A name held in book A and skipped in book B is genuinely a miss in B,
       * so the set has to be per book. Counting it globally would let one
       * book's position mask another book's absence.
       */
      const heldByBook = new Map<string, Set<string>>()
      for (const pos of book.positions) {
        const set = heldByBook.get(pos.portfolioId) ?? new Set<string>()
        set.add(pos.assetId)
        heldByBook.set(pos.portfolioId, set)
      }
      let notHeldCount = 0
      let notHeldActivePct = 0
      for (const b of currentBench as any[]) {
        if (heldByBook.get(b.portfolio_id)?.has(b.asset_id)) continue
        notHeldCount += 1
        notHeldActivePct -= Number(b.weight) || 0
      }

      /** The holdings row behind a position, for the asset fields. */
      const rowFor = new Map<string, any>()
      for (const h of (holdings as any[]) ?? []) {
        const k = `${h.portfolio_id}:${h.asset_id}`
        if (!rowFor.has(k)) rowFor.set(k, h)
      }

      return {
        notHeldCount,
        notHeldActivePct,
        rows: book.positions
          .map(pos => {
            const h = rowFor.get(pos.key) ?? {}
            const forBook = benchByBook.get(pos.portfolioId)
            return {
            assetId: pos.assetId,
            symbol: pos.symbol ?? '',
            // Null where the book cannot support a share claim, and null is
            // not zero — `selectActiveRisk` filters on a finite difference, so
            // an unmeasurable book drops out rather than reading as 0% active.
            weight: pos.weightPct,
            benchmarkWeight: forBook?.has(pos.assetId) ? forBook.get(pos.assetId)! : null,
            // Carried for the contract card: a weight is a book number and the
            // eyebrow has to be able to say which book, and as of when.
            portfolioId: pos.portfolioId,
            portfolioName: pos.portfolioName ?? bookName.get(pos.portfolioId) ?? 'Portfolio',
            asOf: pos.asOf,
            // How many names THIS book's benchmark file lists at all. Without
            // it the builder cannot tell "the index excludes this name" from
            // "this portfolio has no benchmark", and asserts the first.
            benchmarkNameCount: forBook?.size ?? 0,
            // What KIND of instrument it is. The builder suppresses the claims
            // that are structurally impossible for a class rather than merely
            // unverified — an index is not a position, a currency pair is not
            // an index constituent.
            instrumentClass: h.assets?.asset_type ?? null,
            /**
             * The ticker it trades under NOW, for price lookups only.
             *
             * `symbol` stays what the holdings file said — rewriting it to
             * match the present would make old uploads unreconcilable — so a
             * renamed name (SQ, held, now XYZ) would otherwise look up a price
             * series that ends the day it was renamed. The card still says
             * SQ; the chart comes from XYZ.
             */
            tradedSymbol: (h.assets?.current_symbol || h.assets?.symbol) ?? null,
            lifecycleStatus: h.assets?.lifecycle_status ?? null,
            }
          })
          .filter((r: any) => r.symbol && Number.isFinite(r.weight)),
      }
    },
  })
  const activeRiskRows = activeRisk.rows

  /**
   * Every held name ranked by active weight, for the peer pane.
   *
   * Built once here rather than per card: the ranking is a property of the
   * book, not of the name the card happens to be about, and recomputing it
   * inside three cards would sort the same 69 rows three times.
   *
   * Names with no benchmark weight are dropped rather than treated as zero.
   * A missing row means the index file did not list the name, which is not the
   * same claim as "the index holds none of it" — and `ActiveWeightPeers`
   * renders a signed active weight, so guessing here would put a fabricated
   * bet on a chart.
   */
  const activeRiskPeers = useMemo(
    () => activeRiskRows
      .filter((r: any) => r.benchmarkWeight != null && Number.isFinite(r.weight))
      .map((r: any) => ({
        symbol: r.symbol,
        weightPct: r.weight,
        benchmarkPct: r.benchmarkWeight as number,
        activePct: r.weight - (r.benchmarkWeight as number),
      }))
      .sort((a: any, b: any) => Math.abs(b.activePct) - Math.abs(a.activePct)),
    [activeRiskRows],
  )

  /**
   * Derived content cards.
   *
   * Templates are pure functions over data we already hold, so this is a memo
   * rather than a query — and each returns nothing when there is nothing worth
   * saying, which is what keeps the feed from filling with cards that always
   * fire.
   */
  /**
   * The three kinds that have moved onto the card contract.
   *
   * Behind the `signal-cards` flag. While it is off nothing here renders and
   * the feed is exactly as it was; while it is on, these three kinds render
   * through SignalCardView and the other four keep their legacy tiles. That
   * mixed state is deliberate and temporary — the exit is the remaining four
   * builders, after which the legacy components are deleted in one PR.
   */
  /**
   * Signal cards are the feed, not an experiment.
   *
   * They were behind a `signal-cards` flag while three of seven kinds were
   * migrated and the other four still rendered as legacy tiles. That flag cost
   * more than it bought: it silently failed twice — once because the root
   * route's <Navigate replace> dropped the query string before anything read
   * it, and once because nothing on screen said which state you were in — and
   * every "why is the feed empty" question had to rule the flag out first.
   *
   * A card that renders nothing and a card behind an unset flag look identical.
   * Removing the flag removes that ambiguity permanently.
   */
  const { data: recommendationResults = [], isLoading: recsLoading } = useRecommendationCards()

  /** Keyed by trade_queue_items.id, so a recommendation keeps its position in
   *  the interleave rather than jumping to the top of the feed. */
  const recommendationBySource = useMemo(() => {
    const m = new Map<string, { card: SignalCard; input: RecommendationInput }>()
    for (const r of recommendationResults) {
      if (r.result.ok) {
        m.set(r.result.card.id.replace(/^recommendation:/, ''), { card: r.result.card, input: r.input })
      }
    }
    return m
  }, [recommendationResults])

  /**
   * Keyed by assetId, replacing the active_risk template cards one for one.
   *
   * The builder INPUT is kept beside the card, not discarded. The card carries
   * the active weight as a formatted string, and the what-if control needs the
   * two numbers behind it — recovering them by parsing `metric.value` back out
   * of the rendered card would be the same mistake as reading a rollup instead
   * of the source.
   */
  const activeRiskByAsset = useMemo(() => {
    const m = new Map<string, { card: SignalCard; input: ActiveRiskInput }>()
    const usable = activeRiskRows.filter((r: any) => r.asOf)
    for (const row of selectActiveRisk(usable.map((r: any) => ({
      assetId: r.assetId, symbol: r.symbol, weightPct: r.weight,
      benchmarkWeightPct: r.benchmarkWeight, portfolioId: r.portfolioId,
      portfolioName: r.portfolioName, asOf: r.asOf,
      benchmarkNameCount: r.benchmarkNameCount,
      instrumentClass: r.instrumentClass,
    })), { limit: 3 })) {
      const built = buildActiveRiskCard(row)
      if (built.ok) m.set(row.assetId, { card: built.card, input: row })
    }
    return m
  }, [activeRiskRows])

  /**
   * Scenario cards — the strongest content the product can produce.
   *
   * Behind the `signal-cards` flag. Placed ahead of the interleave rather than
   * inside it: these are the only cards built on data no other tool has, and
   * burying the one saying "TSLA is below your bear case" beneath four news
   * items would be a ranking decision nobody would defend out loud.
   */
  // The book the lenses already loaded. No second holdings query, and the
  // scenario cards become size-aware without one.
  const { data: scenarioResults = [], isLoading: scenariosLoading } = useScenarioCards({
    book: lenses?.book ?? null,
  })

  /**
   * Whether the feed's ordering-critical sources have all landed.
   *
   * ── Why this moved up here ──────────────────────────────────────────────
   *
   * It was declared beside the loader it gates, a couple of thousand lines
   * below, and that made it look like a rendering concern. It is not. It is the
   * only thing that says whether the candidate pool is COMPLETE, and the base
   * order is committed from that pool — so anything committed before this is
   * false is committed from a partial feed.
   *
   * Manual QA on localhost: nine Trade Idea and Thought tiles, then three
   * Overdue. That order is impossible from a single composed list, because
   * attention sits a tier above posts and would lead them. It is exactly what
   * you get when the posts resolve first, the base order is remembered from
   * them alone, and everything that lands afterwards is APPENDED — which is
   * what `reconcileToRemembered` is contracted to do, and is right once a
   * reader is actually looking at something.
   *
   * The commit is gated on it now. See the effect below.
   */
  const composing =
    isLoading || attentionLoading || signalsLoading || insightsLoading ||
    lensesLoading || scenariosLoading || recsLoading ||
    (attentionSourceIds.length > 0 && pairInfoLoading)


  /**
   * Scenario cards, with the portfolio chip's books given real exposure.
   *
   * `useScenarioCards` knows which books hold a name — it fetches those
   * holdings to produce the count — but it cannot compute a WEIGHT, because a
   * weight needs the whole book as its denominator and that hook only fetches
   * rows for the assets it is building cards for. A percentage over a partial
   * denominator is a wrong number, not a missing one.
   *
   * `usePortfolioLenses` already fetches every holding for the org and already
   * computes the canonical totals, the minimum-positions guard and the
   * benchmark lookup. Its `weightIndex` is a projection of that finished work,
   * so this is a join rather than a second calculation, and it costs no extra
   * query — the lenses are already loaded for the feed.
   *
   * Where the index has nothing for a book, the chip keeps exactly what it had:
   * the name and its value. Nothing is fabricated to fill a column.
   */
  const scenarioCards = useMemo(() => {
    const index = lenses?.weightIndex
    return scenarioResults.filter(r => r.ok).map(r => {
      const card = (r as { ok: true; card: any }).card
      const assetId = card?.entity?.id
      const exposures = index?.get(assetId)
      if (!exposures?.length) return card
      return {
        ...card,
        context: card.context?.map((chip: any) => {
          if (!chip.portfolios?.length) return chip
          return {
            ...chip,
            portfolios: chip.portfolios.map((pf: any) => {
              const e = exposures.find((x: { portfolioId: string; name: string }) =>
                x.portfolioId === pf.id || x.name === pf.name)
              if (!e) return pf
              return {
                ...pf,
                ...(e.portfolioPct != null ? { weightPct: e.portfolioPct } : {}),
                // `null` is meaningful — no benchmark file — so it is passed
                // through rather than dropped by a truthiness check.
                benchmarkPct: e.benchmarkPct,
                ...(e.activePct != null ? { activePct: e.activePct } : {}),
              }
            }),
          }
        }),
      }
    })
  }, [scenarioResults, lenses])

  const templateCards = useMemo(() => {
    const quoteList = newsSymbols
      .map(sym => {
        const q = feedQuotes.get(sym)
        return q ? { symbol: sym, price: q.price, changePercent: q.changePercent } : null
      })
      .filter(Boolean) as { symbol: string; price: number; changePercent: number }[]
    const quoteMap = new Map(quoteList.map(q => [q.symbol.toUpperCase(), q]))

    return [
      ...unusualMovers(quoteList, assetBySymbol as any),
      ...outsizedActiveRisk(activeRiskRows),
      ...earningsAhead(events?.upcomingEarnings ?? [], assetBySymbol as any),
      ...earningsResult(events?.recentEarnings ?? [], assetBySymbol as any, quoteMap),
      ...corporateActions(events?.corporateActions ?? [], assetBySymbol as any, quoteMap),
      ...economicReleases(events?.economicReleases ?? []),
    ]
  }, [newsSymbols, feedQuotes, assetBySymbol, events, activeRiskRows])

  // One card per pair. The highest-priority leg is kept — the list is already
  // ordered by attention priority — and the rest are dropped rather than
  // rendered as separate screens for what is one decision.
  const dedupedAttention = useMemo(() => {
    // Until pair membership resolves, every leg still looks like its own
    // decision. Rendering them would show "SELL CLOV" for a beat and then
    // replace it with the pair, so hold the attention cards back instead.
    if (attentionSourceIds.length && pairInfoLoading) return []
    if (!pairKeyBySource || !Object.keys(pairKeyBySource).length) return attentionItems
    const seenPairs = new Set<string>()
    return attentionItems.filter(a => {
      const key = a.source_id ? pairKeyBySource[a.source_id] : undefined
      if (!key) return true
      if (seenPairs.has(key)) return false
      seenPairs.add(key)
      return true
    })
  }, [attentionItems, pairKeyBySource, attentionSourceIds.length, pairInfoLoading])

  /**
   * Every feed entry, expressed in the terms the ranking model understands.
   *
   * The adapter is the only place that knows where each kind hides its signal
   * type, its weight and its deviation, and it is deliberately explicit rather
   * than clever: seven sources store those in seven different shapes, and one
   * generic reader over them would quietly return `undefined` the first time a
   * shape moved. A field missing here has to mean "this signal genuinely does
   * not carry that", because the model reads unknown as neutral.
   *
   * Deviation is normalised per signal type BEFORE it reaches the model. "12%
   * through a bull case" and "12% overweight versus benchmark" are the same
   * number and nothing like the same fact, so each kind converts its own.
   */
  /**
   * What this reader covers, for the ranker.
   *
   * Read once here rather than per-card: `rankInputFor` runs for every entry on
   * every rank pass, so a hook call inside it would be both a Rules-of-Hooks
   * violation and a query per card.
   *
   * This is the SAME context value the desktop scorer reads — one provider, one
   * fetch, one object — so mobile and desktop cannot drift on who covers what.
   * See contexts/CoverageRelevanceContext and lib/signals/coverage-relevance.
   */
  const coverageIndex = useCoverageIndex()

  /**
   * What the book says about one name, for the ranker.
   *
   * ── Why this exists and why it is one lookup ──────────────────────────────
   *
   * The ranking model asks how much a card matters and had one answer for it:
   * the position's weight in its heaviest book. A desk has three, and the other
   * two were computed, stored and never read — a name held in eight books is
   * the firm's view rather than one PM's, and a two percent position against a
   * five percent index weight is a three point UNDERWEIGHT, which a size band
   * cannot see at all.
   *
   * `lenses.weightIndex` already holds all three, keyed by asset, sorted
   * heaviest book first, built once inside the query. So this is a `Map.get`
   * per card with no scan and no allocation. `frameworkCapitalFor`, which two
   * branches already call, copies and re-sorts the same rows on every call to
   * answer less.
   *
   * Null when the name is not in the book, which the model reads as "not
   * known" rather than as zero. That distinction is load-bearing:
   * `benchmarkPct` null means the book has no benchmark file, while 0 means the
   * file exists and does not list the name, and only the second can produce an
   * active weight.
   */
  const exposureFor = useCallback((assetId: string | null | undefined): DeskExposure | null => {
    if (!assetId) return null
    const rows = lenses?.weightIndex?.get(assetId)
    if (!rows?.length) return null
    // Heaviest first, by construction — see `currentBook`. No sort here.
    const top = rows[0]
    return {
      weightPct: top.portfolioPct,
      benchmarkPct: top.benchmarkPct,
      activePct: top.activePct ?? null,
      bookCount: rows.length,
    }
  }, [lenses?.weightIndex])

  /**
   * The tile engine, at its only two seams.
   *
   * ── What this does and, more importantly, what it cannot do ────────────
   *
   * Off, it returns the card it was given. On, it adapts the card into a
   * semantic finding, composes a situation, resolves a presentation plan for
   * the mobile briefing and projects the plan back onto the SAME card
   * contract — so `SignalCardView` and the panes below it render it exactly as
   * they render everything else. There is no second renderer and no component
   * per situation.
   *
   * It runs AFTER ranking, composition, filtering and windowing have all
   * finished, on a card that is already on screen. That ordering is the whole
   * safety argument: the projection preserves `id`, `type`, `severity`,
   * `entity`, `provenance`, `expiry` and `dedupeKey`, and nothing in the feed
   * pipeline is reachable from here anyway. Toggling the flag mid-session
   * cannot reorder the feed, cannot change what is in it, and cannot move the
   * reader's position in it.
   *
   * A card the engine declines to adopt renders as production built it, so the
   * worst case is no change rather than a missing tile.
   */
  /**
   * Names carrying BOTH a reached target and an expired one.
   *
   * `usePortfolioLenses` pushes into `breaches` and `stale` from inside one
   * loop over the same assets, so this intersection is real and is usually
   * tiny. The cards are built only for it — the engine needs a card's identity
   * to make a finding, and building one per asset in the book to answer a
   * question about a handful would be a real cost for no reason.
   */
  const targetPairs = useMemo<TargetPair[]>(() => {
    if (!tileEngineOn) return []
    const breaches = lenses?.breaches ?? []
    const stales = lenses?.stale ?? []
    if (!breaches.length || !stales.length) return []

    const staleBy = new Map(stales.map(t => [t.assetId, t]))
    const out: TargetPair[] = []
    for (const b of breaches) {
      const t = staleBy.get(b.assetId)
      if (!t) continue
      const hitCard = buildTargetHitCard(b)
      const staleCard = buildStaleTargetCard(t)
      if (!hitCard.ok || !staleCard.ok) continue
      out.push({
        assetId: b.assetId,
        hit: { row: b, card: hitCard.card },
        expired: { row: t, card: staleCard.card },
      })
    }
    return out
  }, [tileEngineOn, lenses?.breaches, lenses?.stale])

  /**
   * Which lens entry each of those names gives up.
   *
   * The composer decides — this file does not know that a reached target
   * outranks an expired one, and must not, or the rule would live in two
   * places and drift.
   */
  const absorbedTargets = useMemo(
    () => absorbedTargetLenses(targetPairs, id => coverageRelevanceFor(coverageIndex, id)),
    [targetPairs, coverageIndex],
  )

  /**
   * The stable identity of each composed tile, by asset.
   *
   * Stamped onto the surviving entry below so `feedEntryKeys` can key it on the
   * SITUATION rather than on whichever lens row happens to be leading. See
   * `composedTargetKeys` for why a lead-derived key moves a tile the reader has
   * not touched.
   */
  const composedTargetKeyByAsset = useMemo(
    () => composedTargetKeys(targetPairs, id => coverageRelevanceFor(coverageIndex, id)),
    [targetPairs, coverageIndex],
  )

  /** The pair for one asset, when both halves are present. */
  const targetPairFor = useCallback(
    (assetId: string) => targetPairs.find(p => p.assetId === assetId) ?? null,
    [targetPairs],
  )

  const adoptTile = useCallback((
    /**
     * A card, always. Never a maybe.
     *
     * It was `any` and the seam checked it for falsiness, which read as
     * defensive and was in fact the hole: the falsy branch returned something
     * shaped differently from every other branch. Three of the four call sites
     * narrow on `ok` before they get here and cannot pass nothing; the fourth
     * is a raw producer array and now checks itself, where the answer is
     * "this entry is not a tile" rather than "adopt nothing".
     */
    original: SignalCard,
    /**
     * The producer row this card came from, where the adapter needs it.
     *
     * Three families, one seam. Which adapter runs is decided by which source
     * the call site has, not by inspecting the card — a card sniffed for its
     * family is a family switch, and this seam exists so that there is exactly
     * one and it is this line.
     */
    source?:
      | { stale: StaleTarget }
      | { breach: TargetBreach }
      | { insight: DerivedInsight }
      | { coverage: CoverageAttentionRow }
      | { overdue: OverdueAttentionRow },
    /**
     * Declared, and that is the fix.
     *
     * This was `any`, and under `any` a function may return two shapes without
     * anybody hearing about it. It did: the success path returned the triple
     * and two early returns returned the bare card, so every `.card` on those
     * paths read `undefined` and the scenario renderer crashed the feed on its
     * first line. See `AdoptedTile`.
     */
  ): AdoptedTile => {
    /**
     * Coverage is adopted whether or not the comparison flag is on.
     *
     * ── Why this one family is not behind the flag ──────────────────────
     *
     * The flag exists so an adopted presentation can be compared against the
     * shipping one before it replaces it. That argument holds for the four
     * families whose legacy card is fine. It does not hold here, because
     * Coverage Gap's IDENTITY already shipped unflagged — the chip, the pill,
     * the category and the dedupe rule all say "Coverage gap" for every reader
     * — while its presentation stayed behind the flag.
     *
     * So the flagged-off state is not the old behaviour. It is a tile that
     * calls itself a coverage finding, opens a "Coverage gap only" band, and
     * then reads "AMZN — Research stale" over a price chart. Manual QA saw
     * exactly that and reported it as the presentation being wrong.
     *
     * A card whose face contradicts its own chip is not a comparison, it is a
     * defect, and the honest fix is the narrow one: this family renders through
     * the engine for everybody. Nothing else moves.
     */
    /**
     * Both attention adoptions are flagless, and for one reason.
     *
     * The comparison flag exists so an adopted presentation can be measured
     * against the shipping one before it replaces it. That argument holds for a
     * family whose legacy card is fine. It does not hold for either of these:
     * the coverage tile's chip already contradicted its own face, and the
     * overdue tile's picture was the price of a name that has nothing to do
     * with why the work is late. A card that is wrong is not a comparison.
     */
    const flagless = !!source && ('coverage' in source || 'overdue' in source)
    if (!tileEngineOn && !flagless) return declinedTile(original)
    const viewer = {
      readerId: userId ?? null,
      // The same value `rankInputFor` supplies, from the same function.
      coverage: coverageRelevanceFor(coverageIndex, String(original.entity?.id ?? '')),
    }
    /**
     * A composed pair beats either half.
     *
     * When a name carries both target findings the surviving entry renders the
     * SITUATION, not its own finding — otherwise the tile would be the lead's
     * card with the corroboration silently missing, which is the failure mode
     * composition exists to avoid.
     */
    const assetId = String(original.entity?.id ?? '')
    const pair = source && ('stale' in source || 'breach' in source)
      ? targetPairFor(assetId)
      : null

    const result =
      pair
        ? adoptComposedTarget(pair, original, viewer, feedContainer)
      : source && 'stale' in source
        ? adoptStaleTarget(source.stale, original, viewer, feedContainer)
      : source && 'breach' in source
        ? adoptTargetHit(source.breach, original, viewer, feedContainer)
      : source && 'insight' in source
        ? adoptResearchInsight(source.insight, original, viewer, feedContainer)
      : source && 'overdue' in source
        ? adoptWorkOverdue(source.overdue, original, viewer, feedContainer, Date.now())
      : source && 'coverage' in source
        /**
         * The one adapter that needs the time.
         *
         * `collectNeglectedCoverage` puts the elapsed days into prose and keeps
         * only the timestamps, so the span is subtracted rather than read. The
         * clock stays out here, in the component that already has one.
         */
        ? adoptCoverageGap(source.coverage, original, viewer, feedContainer, Date.now())
      : adoptScenarioGap(
          original,
          // `rankInputFor`'s own derivation, not a second one.
          frameworkCapitalFor(lenses?.book ?? null, String(original.entity?.id ?? '')),
          viewer,
          feedContainer,
        )
    /**
     * `adopted` is the seam's own answer, and it is not "did the card change".
     *
     * A decline must leave BOTH halves of production alone — its card and the
     * panes the caller was going to build. Comparing cards to infer that would
     * be reading a result out of an identity check; the result is already here.
     */
    return adoptedTile(original, result)
  }, [tileEngineOn, userId, coverageIndex, lenses?.book, feedContainer, targetPairFor])

  /**
   * The plan's picture, as a pane, using the renderer Explore already has.
   *
   * ── Why this is one function and not a component per situation ──────────
   *
   * `ExploreVisualBlock` is a closed switch over the ten primitives, and the
   * plan's vocabulary is aliased from that union precisely so it cannot name
   * anything else. So "render what the resolver chose" is a lookup, not a
   * design decision, and a new situation that resolves to an existing primitive
   * costs nothing here at all.
   *
   * Null when the engine has no picture — a declined adoption, or a claim whose
   * data cannot support one — and the caller keeps whatever pane it built.
   */
  const planPane = useCallback((visual: ExploreVisual | null) => {
    if (!visual || visual.kind === 'none') return null
    return {
      id: 'evidence',
      label: 'Evidence',
      content: <ExploreVisualBlock visual={visual} />,
    }
  }, [])

  const rankInputFor = useCallback((e: any): PriorityInput => {
    /** The stored judgment for a card, so acknowledgment can be read. */
    const judgmentFor = (type: SignalType, entityId?: string | null): JudgmentRecord | null => {
      if (!entityId) return null
      const d = dispositions[`${type}:${entityId}`]
      return d ? { key: d.key ?? d.verdict ?? null, kind: d.kind, at: d.at } : null
    }
    /**
     * `judgmentType` exists for the post kinds, and only for them.
     *
     * The ranker's `type` is what decides a card's TIER, and `ideaSignalType`
     * deliberately collapses `note`, `thesis_update` and `message` into
     * `thought` so the tail of the feed ranks coherently. The disposition store
     * is keyed by the CARD's type, which keeps all three apart. Passing the
     * ranking type there would look up a key nothing ever wrote — so the two
     * are separate arguments rather than one that has to mean both.
     */
    const withJudgment = (
      i: Omit<PriorityInput, 'judgment'>,
      entityId?: string | null,
      judgmentType: SignalType = i.type,
    ): PriorityInput => ({
      ...i,
      judgment: judgmentFor(judgmentType, entityId),
      /**
       * What the book says about the name, on every branch at once.
       *
       * Threaded here rather than added to twelve call sites, for the same
       * reason `coverage` below it is: every branch already routes its entity
       * id through this function, so a branch cannot answer the coverage
       * question and forget the exposure one. A branch that has no asset —
       * a post, a market template with no match — passes null and the model
       * falls back to the weight band exactly as before.
       *
       * A branch that already knows a better weight than the book's heaviest
       * row keeps it: `i.weightPct` is not overwritten, and
       * `deskMateriality` takes the strongest claim of the three.
       */
      exposure: exposureFor(entityId),
      /**
       * The coverage seam, finally populated.
       *
       * `PriorityInput.owned` carried a comment since it was written saying it
       * was undefined for every signal on mobile because no feed hook queried
       * `coverage`. One now does. Threaded through the single function every
       * branch already routes its entity id through, rather than added to
       * twelve call sites — and the decision about when NOT to answer lives in
       * `coverageRelevanceFor`, not here.
       */
      coverage: coverageRelevanceFor(coverageIndex, entityId),
    })

    switch (e.kind) {
      case 'scenario': {
        const c = e.card
        /**
         * The deviation, from the ladder rather than from the label.
         *
         * ── The defect this replaces ──────────────────────────────────────
         *
         * This read `c.metric.value` and stripped the non-digits out of it, on
         * the reasoning that the card's metric IS the deviation. That holds for
         * two of the three claims `buildScenarioGapCard` emits and is false for
         * the third: `at_expected` renders the probability-weighted expected
         * value, a PRICE, so a card reading "$244" was handed to the scorer as
         * a 244% deviation.
         *
         * 244 is past `SEVERE_DEVIATION_PCT`, so the claim that means "the
         * market agrees with your own arithmetic" took the maximum deviation
         * band — inside tier 0, `decision_mismatch`, where the base is the
         * highest in the product. The one scenario state that says nothing has
         * left anything was ranking as the most dislocated card the feed can
         * produce.
         *
         * ── Why the fix is structural and not a guard on the string ───────
         *
         * The structured data was always there: `evidence.data` carries the
         * price and the ladder, and `deriveScenarioState` is the shared
         * derivation the builder itself uses to decide the claim. `dislocationPct`
         * returns null when the price is inside the range, which is the honest
         * answer and the one the scorer wants — a null deviation is the neutral
         * band, not the bottom one.
         *
         * Nothing about a real dislocation changes except that the number is no
         * longer rounded to a whole percent on its way through a label.
         */
        const ladder = c?.evidence?.data as
          { price?: number; cases?: { name: string; price: number }[] } | undefined
        const scenarioState = ladder?.cases && Number.isFinite(ladder?.price)
          ? deriveScenarioState(ladder.price as number, ladder.cases as any[])
          : null
        const dev = scenarioState ? dislocationPct(ladder!.price as number, scenarioState) : null
        /**
         * The position behind the framework, from the canonical book.
         *
         * ── What this replaces ────────────────────────────────────────────
         *
         * `held` was a regex over the card's own context chips — true when any
         * chip label happened to contain the word "portfolio" — and `weightPct`
         * was hard-null. So the one card type that says "the price has left the
         * range you underwrote" could not tell a 15% position from a watchlist
         * name, and `materialityBand` ranked every scenario gap in the same
         * band. The comment above the old line said a ladder exists because
         * somebody covers the name, which is true and is not the same claim as
         * capital being behind it.
         *
         * `primaryBookFor` names the heaviest book the asset sits in and never
         * sums across books. `weightPct` stays null where the book cannot
         * support a share claim — null is its own materiality band, not the
         * bottom one.
         *
         * Ranking only. The card's copy, panes, severity and semantics are
         * untouched; nothing here changes what `deriveScenarioState` decided.
         */
        const scenarioPosition = frameworkCapitalFor(
          lenses?.book ?? null,
          String(c?.entity?.id ?? ''),
        )
        return withJudgment({
          id: c.id,
          type: c.type as SignalType,
          severity: c.severity,
          occurredAt: c.provenance?.occurredAt ?? null,
          deviationPct: dev != null && Number.isFinite(dev) ? dev : null,
          held: scenarioPosition != null,
          weightPct: scenarioPosition?.weightPct ?? null,
        }, c?.entity?.id)
      }

      case 'lens': {
        const l = e.lens
        switch (l.type) {
          case 'breach':
            return withJudgment({
              id: `breach-${l.breach.assetId}`,
              type: 'target_hit',
              // One home for the ranking severity, shared with the tile engine.
              // See `lens-severity`, which also records where the card's own
              // threshold disagrees with this one.
              severity: targetHitSeverity(l.breach.overshootPct),
              occurredAt: l.breach.asOf,
              // `TargetBreach` carries no weight at all. Null is neutral here,
              // not zero — see `materialityBand`.
              weightPct: null,
              held: true,
              deviationPct: Math.abs(l.breach.overshootPct * 100),
            }, l.breach.assetId)
          case 'stale':
            return withJudgment({
              id: `stale-${l.target.assetId}`,
              type: 'target_expired',
              severity: staleTargetSeverity(l.target.overdueMonths),
              occurredAt: l.target.expiredAt,
              weightPct: null,
              held: true,
              // Months overdue is this signal's deviation — how far past its own
              // horizon the view has run. Converted into the band's 0-100 shape
              // rather than compared against a price move, which it is not.
              deviationPct: l.target.overdueMonths * 5,
            }, l.target.assetId)
          case 'untargeted':
            return withJudgment({
              id: `untargeted-${l.position.assetId}`,
              type: 'no_target',
              severity: l.position.weightPct >= 5 ? 'critical' : 'attention',
              occurredAt: l.position.asOf,
              weightPct: l.position.weightPct,
              held: true,
              deviationPct: null,
            }, l.position.assetId)
          case 'conviction':
            return withJudgment({
              id: `conviction-${l.gap.assetId}`,
              type: l.gap.direction === 'overweight' ? 'conviction_oversized' : 'conviction_undersized',
              severity: 'attention',
              occurredAt: l.gap.asOf,
              weightPct: l.gap.weightPct,
              held: true,
              // `tension` is this lens's own mismatch measure on its own scale.
              // Scaled into the band's shape rather than reused raw.
              deviationPct: Math.min(Math.abs(l.gap.tension) * 100, 100),
            }, l.gap.assetId)
          default:
            return withJudgment({
              id: `crowded-${l.name.assetId}`,
              // Same function the ENTRY declares, so a lens cannot be two
              // types depending on who is asking. See `lensSignalType`.
              type: lensSignalType(l),
              severity: 'informational',
              occurredAt: l.name.asOf,
              weightPct: l.name.maxWeightPct,
              held: true,
              deviationPct: null,
            }, l.name.assetId)
        }
      }

      case 'insight': {
        // Typed at the boundary. `rankInputFor` takes `any` because the entry
        // union is assembled in `feedEntries`, and reading a research framing
        // off an untyped value would silently index the base table with
        // `undefined` — a card ranking at the table default with no error.
        const i = e.insight as DerivedInsight
        const type = insightSignalType(i.kind) as SignalType
        return withJudgment({
          id: i.id,
          type,
          /**
           * Always `attention`. Research is amber, never red and never grey.
           *
           * It used to read the weight: a 5%+ position was `attention` and
           * everything else `informational`, which is the bottom urgency band
           * in the model. That made size a proxy for severity in the one family
           * where the two are most obviously different — an unwritten case is
           * the same kind of gap on a 0.3% name as on a 12% one, and the 12%
           * one is more IMPORTANT, which is what `materialityBand` below is
           * for. Severity now says what kind of thing this is; weight orders it.
           */
          severity: 'attention',
          // When the case was last written — the event the card is about. Null
          // for a case that has never been written, which is honest: there is
          // no date, and `recencyBoost` correctly contributes nothing.
          occurredAt: i.reviewAnchor ?? null,
          weightPct: i.weightPct ?? null,
          // Coverage put unheld names in the universe, so this can no longer be
          // assumed. It was hard-coded `true`, which would have given every
          // covered-but-unheld name the held materiality band.
          held: i.held,
          // The framing's own strength within its type: unanswered evidence
          // leads an unaccounted move, which leads a long silence. See
          // `PriorityInput.base`.
          base: researchBaseFor(i.issue),
          /**
           * No deviation, deliberately.
           *
           * The move's magnitude is already inside `researchBaseFor`, bounded
           * so it can order `price_move` against itself and never against the
           * evidence framing. Passing it here as well counted it twice at a
           * weight (0.18) larger than the entire spread between the framing
           * bases (0.13) — which inverted the family's specified order, so a
           * 25% move on AAPL outranked two unanswered arrivals on AMZN.
           */
          deviationPct: null,
        }, i.assetId)
      }

      case 'attention': {
        const a = e.attention
        /**
         * Attention items are not one thing, so they must not get one tier.
         *
         * A trade awaiting the PM's call, a deliverable three weeks late and a
         * plain notification were all pushed to the top of the feed together by
         * `leadWith: 'attention'`. Mapping by source is what lets the overdue
         * project sink while the pending trade stays competitive.
         */
        // One mapping, shared with `displayFamilyOf` — see `entry-signal-type`.
        // The pill filter and the ranker must not disagree about what an
        // attention item IS, and they did: the chip printed a family the filter
        // could not resolve, so the pill rendered inert.
        const type = attentionSignalType(a) as SignalType
        return withJudgment({
          id: String(a.attention_id),
          type,
          /**
           * `severity`, the field the row actually has.
           *
           * This read `a.priority`, which `AttentionItem` does not define —
           * so every attention item in the feed has always ranked
           * `informational`, whatever its collector said. See
           * `attentionRankSeverity`, which carries the diagnosis and the
           * mapping the original branch was reaching for.
           */
          severity: attentionRankSeverity(a),
          occurredAt: a.created_at ?? null,
          weightPct: null,
          held: !!a.context?.asset_id,
          /**
           * `due_at`, not `due_date`.
           *
           * `useAttention` normalises every source onto `due_at` — a project's
           * `due_date`, a target's `expires_at`, an earnings date — and this
           * read a column that does not exist on the normalised row. So
           * `overdueDays` was null for every attention item ever ranked, and
           * the rule directly below it, which lifts severely overdue work out
           * of the workflow tier, has never once fired.
           */
          overdueDays: a.due_at
            ? Math.floor((Date.now() - new Date(a.due_at).getTime()) / DAY_MS)
            : null,
          /**
           * The magnitude, from the score the attention system already computed.
           *
           * ── What was being thrown away ──────────────────────────────────
           *
           * Everything above this line is a category: which type, which
           * severity band, whether it is overdue at all. None of it says HOW
           * MUCH, and for a workflow card the ranker has nothing else to go on
           * — `weightPct` and `deviationPct` are null, so its two largest
           * components are inert and the per-type constant is the whole score.
           *
           * Measured: eight overdue projects, one a day late and one
           * forty-six days late, all scoring exactly 0.576. They formed a
           * block no composition rule could break into, and inside it the
           * order fell through every tie-break to a SHA-256 digest.
           *
           * `useAttention` has computed a real per-item score all along — ten
           * points per day overdue, bonuses for ownership, decisions and
           * blockers, a staleness penalty — and writes it onto this very
           * object. The sections are already sorted by it. The feed simply
           * never read it.
           *
           * `attentionBase` lifts the type's own floor by it rather than
           * replacing it, and saturates, because the overdue term is unbounded
           * and a project a hundred days late must not outrank a decision.
           * See `attention-strength`, which carries both numbers and why.
           */
          base: attentionBase(type, a.score, a.score_breakdown) ?? undefined,
        }, a.context?.asset_id)
      }

      case 'template': {
        const c = e.card
        return withJudgment({
          id: String(c.id ?? c.symbol),
          // `active_risk` is deliberately absent from TEMPLATE_TYPE — it has
          // its own builder — so it is named here rather than falling to news.
          type: signalTypeForTemplate(c.kind),
          severity: c.tone === 'negative' ? 'attention' : 'informational',
          /**
           * `eventDate`, which is the field the card actually has.
           *
           * This read `c.occurredAt`, `c.weightPct` and `c.heldIn` — and
           * `TemplateCard` declares none of the three. So every market card
           * ever ranked passed `occurredAt: null`, which switches `recencyBoost`
           * off entirely: a print from this morning and one from three weeks
           * ago scored the same, on the one card family whose whole claim is
           * that something just happened.
           *
           * The weight and the holding come from the book now, through
           * `exposure` on the entity id below, which is where every other
           * branch gets them.
           */
          occurredAt: c.eventDate ?? null,
          weightPct: null,
          held: false,
          /**
           * The move, on the one card kind that measures one.
           *
           * `unusualMovers` computes `score` as a MAD-sigma multiple of the
           * day's cross-section — how far this name moved relative to how far
           * everything else did — and the number reached the interleaver, which
           * used it to order market cards among themselves, and then died.
           * `deviationBand` is exactly the component it belongs in.
           *
           * Rescaled from sigmas to the percentage points the band speaks: the
           * filter admits a card at 1.5 sigma and `MATERIAL_DEVIATION_PCT` is
           * 15, so ten points a sigma puts the weakest admitted mover at the
           * material band and a 3-sigma move at the severe one. Only for this
           * kind: an earnings card's score is a day count and means nothing on
           * this axis.
           */
          deviationPct: c.kind === 'unusual_move' && Number.isFinite(c.score)
            ? c.score * 10
            : null,
        }, c.assetId)
      }

      case 'news': {
        /**
         * The same entity the card will carry, resolved the same way.
         *
         * This branch used to return a bare object with no `judgment`, so a
         * reader who answered "priced in" on a story — or dismissed it — was
         * writing a disposition nothing ever read back. News was one of two
         * kinds that bypassed the feed's single suppression gate.
         *
         * `buildNewsCard` keys its entity on the linked asset where the source
         * NAMED one, and on the primary symbol otherwise. Mirrored here rather
         * than approximated, because a key that is nearly right is a key that
         * never matches.
         */
        const n = e.news
        const chartSym = newsChartSymbol({
          primarySymbol: n?.primarySymbol, symbols: n?.symbols,
        })?.symbol ?? null
        const linkedId = chartSym ? assetBySymbol.get(chartSym)?.id ?? null : null
        /**
         * Whether the desk owns the name, and how much of it.
         *
         * ── What was pinned off ─────────────────────────────────────────────
         *
         * This branch passed `weightPct: null, held: false` for every story
         * ever ranked. `materialityBand` reads null-and-unheld as 0.15, its
         * FLOOR — so a story about a ten percent position and a story about a
         * name nobody here has heard of were ranked identically, at the worst
         * band the model has. News is already the second-lowest base in the
         * table; this held it there whatever it was about.
         *
         * The book is the same one every other branch reads, and the asset was
         * already resolved on the line above for the chart. Nothing new is
         * fetched and nothing is invented where the book is silent: an unheld
         * name still passes null, which is its own band and not the bottom one.
         *
         * This is ranking only. What the CARD says about the position is a
         * separate seam and is still starved at the builder call site.
         */
        const newsPosition = linkedId
          ? frameworkCapitalFor(lenses?.book ?? null, linkedId)
          : null
        return withJudgment({
          id: String(n?.id ?? n?.url ?? 'news'),
          type: 'news',
          /**
           * A story about a position the desk holds is not the same news as a
           * story about a name it does not. `buildNewsCard` has graded exactly
           * this since it was written and the ranker discarded the answer.
           */
          severity: newsPosition != null ? 'attention' : 'informational',
          occurredAt: n?.publishedAt ?? n?.published_at ?? null,
          weightPct: newsPosition?.weightPct ?? null,
          held: newsPosition != null,
          /**
           * How much this story is about the name it was filed under.
           *
           * The provider sends a relevance in 0..1 and nothing downstream has
           * ever read it — the edge function sorts on it once and drops it, and
           * it is not even a field on the builder's input type. A tagged mention
           * in a sector round-up and a story whose subject IS the company arrive
           * here indistinguishable.
           *
           * Applied as a lift on the type's floor, the same shape and for the
           * same reason as the attention magnitude beside it: a relevant story
           * is still news and must not become a decision.
           *
           * One caveat, recorded rather than assumed. Of the four providers
           * behind `market-news` only Alpha Vantage supplies this, and that
           * function's own header records its key sitting unset — so the field
           * is absent more often than not, and absent must mean "unchanged",
           * which is what the null does.
           */
          base: typeof n?.relevanceScore === 'number' && Number.isFinite(n.relevanceScore)
            ? Math.min(baseFor('news') + Math.min(Math.max(n.relevanceScore, 0), 1) * 0.10, 1)
            : undefined,
        }, linkedId ?? n?.primarySymbol ?? 'market')
      }

      case 'idea':
        /**
         * Keyed on the POST, not on the ticker — see `dispositionEntityFor`.
         *
         * This branch also returned a bare object with no `judgment`, so
         * dismissing a colleague's post did nothing at all. It is wired now,
         * and it is wired to the card's own id: a reader answering Priya's
         * thought about AAPL must not silence Marcus's thought about AAPL.
         */
        return withJudgment({
          id: String(e.idea?.id ?? 'idea'),
          /**
           * The SAME test the Explore adapter uses.
           *
           * This read `=== 'trade'` while the adapter accepted `'trade'` or
           * `'trade_idea'`, so a post stored under the longer name ranked as a
           * thought and tiled as a trade idea. The filter then offered a
           * "Thought" pill that selected trade-idea tiles, and the Explore
           * matcher could not find the entry behind one because the two sides
           * disagreed about its type.
           */
          type: ideaSignalType(e.idea?.type),
          severity: 'informational',
          occurredAt: e.idea?.created_at ?? null,
          weightPct: null,
          held: false,
        },
        ideaCardId(e.idea?.type, String(e.idea?.id ?? 'idea')),
        ideaCardType(e.idea?.type))

      default:
        /*
         * `signal` entries are already contract cards.
         *
         * An entry that DECLARES its own `signalType` is honoured first.
         * Without that, a kind with no case of its own fell through to
         * `'news'` — the lowest tier — and a parked-work tile ranked as
         * news on a phone while `feed-priority` already defined
         * `ready_to_revisit: { tier: 3, base: 0.62 }` that desktop was
         * using. Deferring to the declared type is how `categoryOf`
         * already resolves (see `feed-categories`), so the two now agree
         * instead of disagreeing silently.
         *
         * `id` follows the same rule: every revisit entry previously
         * collapsed to the literal string `'revisit'`, so nothing keyed on
         * id could tell two parked ideas apart.
         */
        return withJudgment({
          id: String(e.signal?.id ?? e.entryId ?? e.kind),
          type: (e.signal?.type ?? e.signalType ?? 'news') as SignalType,
          severity: e.signal?.severity ?? e.severity ?? 'informational',
          occurredAt: e.signal?.provenance?.occurredAt ?? e.occurredAt ?? null,
          weightPct: null,
          held: false,
        }, e.signal?.entity?.id ?? e.entityId)
    }
    /**
     * `lenses?.book` and `exposureFor` belong here, and their absence was a
     * live staleness bug.
     *
     * The body has closed over `lenses?.book` since the scenario branch was
     * written — `frameworkCapitalFor` reads it — while the dependency list
     * named only three unrelated things. It was masked because `baseFeedEntries`
     * lists `lenses` in ITS deps, so the memo re-ran when the book landed; but
     * it re-ran calling a `rankInputFor` still closed over the previous book,
     * so the first ranked pass after the holdings resolved used stale weights.
     *
     * `rankInputFor` is deliberately NOT in `baseFeedEntries`' deps — it also
     * closes over `dispositions`, and re-ranking on every judgment would pull
     * the feed out from under a reader mid-scroll. So the fix is here, where it
     * touches the book and not the judgments.
     */
  }, [dispositions, assetBySymbol, coverageIndex, exposureFor, lenses?.book])

  /**
   * Symbol -> the desk's actual position, for surfaces that only know a ticker.
   *
   * ── Why this exists ─────────────────────────────────────────────────────
   *
   * A news row carries a matched `primarySymbol` and, in this data, no
   * `assetId` and no holdings at all. So the article reader could say "YOUR
   * POSITION / MSFT" and nothing else — a heading over a ticker, which is the
   * dead end it was meant to remove wearing a label.
   *
   * The lens arrays all carry `symbol` AND `assetId`, and `weightIndex` is
   * keyed by asset id, so the two together answer it. Built from what is
   * already loaded rather than fetched: this is a display detail on a panel
   * the reader may never open, and it must not cost a request.
   */
  const deskBySymbol = useMemo(() => {
    const out = new Map<string, {
      assetId: string; holding: string | null
      /** Weight in the heaviest book, and how many books hold it. */
      weightPct: number | null; heldInCount: number; portfolioName: string | null
    }>()
    if (!lenses) return out
    const rows = [
      ...(lenses.conviction ?? []), ...(lenses.crowded ?? []),
      ...(lenses.breaches ?? []), ...(lenses.stale ?? []),
      ...(lenses.untargeted ?? []),
    ] as { symbol?: string | null; assetId?: string | null }[]
    for (const r of rows) {
      const sym = r.symbol?.toUpperCase()
      if (!sym || !r.assetId || out.has(sym)) continue
      const exposures = lenses.weightIndex?.get(r.assetId) ?? []
      // The heaviest book is the one worth naming; the count says the rest.
      const top = exposures
        .filter(e => typeof e.portfolioPct === 'number')
        .sort((a, b) => (b.portfolioPct ?? 0) - (a.portfolioPct ?? 0))[0]
      const books = exposures.length
      const holding =
        top?.portfolioPct != null && books > 1
          ? `${top.portfolioPct.toFixed(1)}% of ${top.name}, and ${books - 1} other book${books === 2 ? '' : 's'}`
        : top?.portfolioPct != null
          ? `${top.portfolioPct.toFixed(1)}% of ${top.name}`
        : books > 0
          ? `Held in ${books} portfolio${books === 1 ? '' : 's'}`
        : null
      out.set(sym, {
        assetId: r.assetId, holding,
        weightPct: top?.portfolioPct ?? null,
        heldInCount: books,
        portfolioName: top?.name ?? null,
      })
    }
    return out
  }, [lenses])

  /**
   * Explore's candidates, from exactly the same sources Curate reads.
   *
   * No new content query. Explore is a second arrangement of material already
   * in hand, which is why it can exist without a data programme behind it —
   * and why switching modes is instant rather than a load.
   */
  const exploreCandidates = useMemo<ExploreItem[]>(() => {
    const base = [
      ...lensesToExplore(lenses as any),
      ...scenarioCardsToExplore(scenarioCards as any[]),
      ...insightsToExplore(derivedInsights as any[]),
      ...ideasToExplore(visibleItems as any[]),
      ...newsToExplore((newsItems ?? []) as any[]),
      ...templatesToExplore(templateCards as any[]),
      ...attentionToExplore(dedupedAttention as any[]),
    ]
    /**
     * The desk's own position, attached to anything that names a ticker.
     *
     * ── Why the composition needs this and not just the reader ────────────
     *
     * A news row carries a matched symbol and nothing about the book, so every
     * story looked identical to the composition rule AND to the tile: a
     * headline and a source. Fifteen of them, interchangeable, which is most
     * of what made Explore read as an RSS mosaic.
     *
     * Whether the desk owns the name — and how much of it — is the thing that
     * separates "a story" from "an event that matters to us", and it decides
     * both how much room the card gets and what it leads with. It is already
     * loaded for the lenses, so this is a join over data in memory rather than
     * a fetch: no new request, and nothing invented where the book is silent.
     *
     * Applied to every family rather than only news, because an adapter that
     * happens to populate `portfolio` keeps what it has — this only fills a
     * gap, never overwrites a number the adapter was sure of.
     */
    const withDesk = base.map(item => {
      if (item.portfolio || !item.symbol) return item
      const hit = deskBySymbol.get(item.symbol.toUpperCase())
      if (!hit || (hit.weightPct == null && hit.heldInCount === 0)) return item
      return {
        ...item,
        portfolio: {
          weightPct: hit.weightPct ?? undefined,
          heldInCount: hit.heldInCount,
          name: hit.portfolioName ?? undefined,
        },
      }
    })
    // Aggregates are derived from the base set, so they can never claim a count
    // the reader cannot go and find.
    return [...withDesk, ...aggregatesFor(withDesk, Date.now())]
  }, [lenses, scenarioCards, derivedInsights, visibleItems, newsItems, templateCards, dedupedAttention, deskBySymbol])

  /**
   * The names Explore wants a sparkline for — derived from ITS OWN page.
   *
   * ── The trap this avoids ──────────────────────────────────────────────────
   *
   * `usePriceHistory` takes the first `MAX_SYMBOLS` (24) of whatever it is
   * given. Curate feeds it the composed Curate feed order, so passing Explore
   * the same list would have given tiles 25+ no chart while looking exactly
   * like missing data — the failure mode this project has now hit three times.
   *
   * So Explore composes first and asks second: the symbol list is taken from
   * the page it is actually about to render, in the order the tiles appear,
   * which is also the order a thumb reaches them. React Query keys on the
   * symbol list, so this is a SEPARATE cache entry from Curate's rather than a
   * competitor for the same budget, and it is gated on the mode so only one of
   * the two is ever in flight.
   *
   * Beyond 24 a tile simply renders without a sparkline. That is a graceful
   * degradation and not a silent one: the content of every tile stands on its
   * own, and none of them claims a chart it does not have.
   */
  /**
   * Explore no longer batches its sparklines.
   *
   * `exploreSymbolList` + `usePriceHistory` fetched up to 24 names behind one
   * query key, so the mosaic drew nothing until every page landed — and any
   * change to the list threw the whole result away. Tiles fetch their own
   * symbol now and share the cards' cache; see `TileSparkline`.
   */


  // Interleave so consecutive screens are not all one kind. Scores are
  // position-derived rather than raw: each source ranks on its own scale, and
  // using position preserves the ordering each source already decided
  // (including the seen-rotation applied to ideas) while making the two
  // comparable. `leadWith` keeps the single most pressing decision first.
  /**
   * The last UNFILTERED composition, kept for the price-history symbol set.
   *
   * Written only when no filter is active, so it holds the mixed feed's own
   * ranked order and does not move when a category is selected. That is what
   * makes the query key below stable — see `pricedSymbols`.
   *
   * A ref rather than state: nothing renders from it, and making it state would
   * add a render per composition purely to feed a query key.
   */
  const unfilteredRef = useRef<any[]>([])
  /**
   * Every candidate this feed knows about, whatever Curate did with them.
   *
   * Explore matches its previews against this rather than against the composed
   * feed — see where it is written.
   */
  const allEntriesRef = useRef<any[]>([])

  /**
   * Stage-by-stage counts for the dev funnel overlay. Never read by the feed.
   */
  const funnelRef = useRef<FeedFunnelCounts | null>(null)

  /**
   * Why each card is where it is, for `?feedrank=1`. Never read by the feed.
   *
   * A ref for the same reason the funnel is one: these numbers describe the
   * pass that is already running, and making them state would make the feed
   * depend on its own diagnostics.
   */
  const rankTraceRef = useRef<FeedRankTrace | null>(null)

  /**
   * The base feed: one order per visit, and the only thing that ranks.
   *
   * Named apart from `feedEntries` on purpose. `feedEntries` is what the
   * reader sees, which is a filtered VIEW of this; this is the snapshot that
   * makes clearing a filter a restoration rather than a recomputation.
   */
  const baseFeedEntries = useMemo(() => {
    /**
     * A note on the `score` each producer stamps below.
     *
     * It no longer orders anything. Every one of these is a position within
     * its own source — `length - idx`, `40 - idx`, `60 - idx` — and those
     * numbers were never comparable across producers; the ranking module's
     * header says so at length. The only thing that ever read them was
     * `interleaveByKind`, which is gone, so ordering is now entirely
     * `rankFeed` plus `composeFeed`.
     *
     * They are left in place because several of them are also the ORDER
     * WITHIN a producer that its own hook decided, and stripping eight
     * producers of a field in an ordering change would be a second change
     * wearing the first one's clothes. Worth removing on its own, with its
     * own test run: a live-looking number that decides nothing is exactly
     * what this file keeps getting caught by.
     */
    const attentionEntries = dedupedAttention.map((a, idx) => ({
      kind: 'attention' as const,
      score: dedupedAttention.length - idx,
      attention: a,
    }))
    // Learned interest nudges rank rather than dictating it: a strong
    // interest can lift an item by up to a third of the list, but cannot
    // override recency and relevance entirely, so the feed still surfaces
    // new names instead of narrowing to what was read yesterday.
    const ideaEntries = visibleItems.map((i, idx) => {
      const boost = interestScore(interestAtMount, {
        assetId: ('asset' in i && i.asset ? i.asset.id : null) as string | null,
        authorId: i.author?.id ?? null,
      })
      return {
        kind: 'idea' as const,
        score: (visibleItems.length - idx) + boost * visibleItems.length * 0.33,
        idea: i,
      }
    })
    const signalEntries = realSignals.map((sig, idx) => ({
      kind: 'signal' as const,
      score: realSignals.length - idx,
      signal: sig,
    }))

    /**
     * Work the reader parked, back on the date they chose.
     *
     * Unlike every source above it, this is not a lens over the book — it
     * comes from `memory_obligations` rows somebody created on purpose, and
     * it is the SAME candidate, eligibility, facts and builder desktop uses.
     * Nothing about parked work is re-derived here; only the entry shape is
     * mobile's.
     *
     * Ranked by DECLARING its contract type, not by a local score.
     *
     * An earlier version set `score: 100 - idx` and claimed it lifted the
     * family. Nothing read it: `rankFeed` is driven by `rankInputFor`,
     * which had no case for this kind and fell through to `'news'` — the
     * lowest tier — while `feed-priority` already defined
     * `ready_to_revisit: { tier: 3, base: 0.62 }` that desktop was using.
     * The dead score is gone and the entry declares `signalType` instead,
     * so mobile and desktop rank from the one table.
     *
     * `signalType` also resolves the CATEGORY: `categoryOf` defers to
     * `content-registry`, which already registers `ready_to_revisit` as
     * `workflow`. Without it the category was null and any category pill
     * silently removed the card.
     */
    const revisitEntries = revisit.candidates
      .filter(c => isEligible(c))
      .map(c => ({
        kind: 'revisit' as const,
        signalType: READY_TO_REVISIT_TYPE,
        // Distinct per candidate. Every revisit entry previously collapsed
        // to the literal id `'revisit'`, so nothing keyed on id — tiebreaks,
        // the baseline list — could tell two parked ideas apart.
        entryId: `ready-to-revisit:${c.obligationId}`,
        entityId: c.assetId ?? undefined,
        occurredAt: c.parkedAt,
        candidate: c,
        subject: c.symbol ?? undefined,
      }))

    /**
     * One round's worth, like every other source.
     *
     * This used to be `Array.from({ length: cycle + 1 })` — the derived
     * insights were the ONLY source that repeated when the server ran out, so
     * an endless scroll produced an endless stream of research prompts with
     * the rest of the product absent from it. Rounds are the whole pool's job
     * now and are applied once, after composition; see `rounds` below.
     *
     * `round` stays on the entry at 0. It is read by the card copy and by the
     * entry key, and removing it would be a rename in three files for no gain.
     */
    const insightEntries = derivedInsights.map((ins, idx) => ({
        kind: 'insight' as const,
        score: derivedInsights.length - idx,
        insight: ins,
        round: 0,
        /**
         * The capital stamp, on the ENTRY.
         *
         * The card carries it too, but the card is built at render time and
         * every filter in this pipeline runs before that — so a stamped
         * unwritten position was being classified from its entry kind, which
         * is `insight`, which is Research. It never reached the Portfolio
         * category or the Portfolio filter row.
         *
         * `unwrittenPositionCapital` is the same function the builder is given
         * below, so the entry and the card cannot disagree about whether this
         * is a capital issue. It is a map lookup and a filter over the books
         * holding one asset; no query, no card built.
         */
        capital: unwrittenPositionCapital(
          lenses?.book ?? null, ins.assetId, ins.issue?.framing,
        ),
      }))

    // News is the only source that brings genuinely new material between
    // visits — everything else is the book restated. Ranked on the provider's
    // own relevance where there is one, recency otherwise, then normalised to
    // the same positional scale as every other kind.
    const newsEntries = (newsItems ?? []).map((n, idx) => ({
      kind: 'news' as const,
      score: newsItems.length - idx,
      news: n,
    }))

    // Derived templates share one kind so the interleaver treats them as a
    // single stream. Grouping them per-template would let six sparse kinds
    // dominate the rotation over the sources that actually carry the book.
    const templateEntries = templateCards.map(c => ({
      kind: 'template' as const,
      score: c.score,
      // The declared signal type travels WITH the card, so `categoryOf` can
      // read it rather than inferring a category from the entry kind. That
      // inference is what filed active risk — a sizing decision — under News.
      card: { ...c, type: signalTypeForTemplate(c.kind) },
    }))

    // Both lenses share one kind so the interleaver treats them as a single
    // stream, for the same reason the templates do: two sparse kinds would
    // otherwise take two slots in every rotation.
    const lensEntries = [
      ...((lenses?.conviction ?? []).map((g, idx) => ({
        kind: 'lens' as const,
        score: 40 - idx,
        lens: { type: 'conviction' as const, gap: g },
        signalType: lensSignalType({ type: 'conviction', gap: g }),
      }))),
      ...((lenses?.crowded ?? []).map((c, idx) => ({
        kind: 'lens' as const,
        score: 38 - idx,
        lens: { type: 'crowded' as const, name: c },
        signalType: lensSignalType({ type: 'crowded' }),
      }))),
      // Scored above the other two: a target that has been hit or has expired
      // is a decision waiting on someone, where sizing and crowding are
      // observations. Attention should outrank interest.
      ...((lenses?.breaches ?? []).map((b, idx) => ({
        kind: 'lens' as const,
        score: 60 - idx,
        lens: { type: 'breach' as const, breach: b },
        signalType: lensSignalType({ type: 'breach' }),
      }))),
      ...((lenses?.stale ?? []).map((t, idx) => ({
        kind: 'lens' as const,
        score: 58 - idx,
        lens: { type: 'stale' as const, target: t },
        signalType: lensSignalType({ type: 'stale' }),
      }))),
      // Scored between the target lenses and the observations. A large position
      // nobody has priced is a decision waiting on someone, like the two target
      // kinds above it, but unlike them it has been waiting since the position
      // was opened rather than since a horizon lapsed, so it is less urgent than
      // a view that has just run out.
      ...((lenses?.untargeted ?? []).map((u, idx) => ({
        kind: 'lens' as const,
        score: 50 - idx,
        lens: { type: 'untargeted' as const, position: u },
        signalType: lensSignalType({ type: 'untargeted' }),
      }))),
    ]

    /**
     * A specific decision event beats a generic attention reminder.
     *
     * If a name already has a target-hit, target-expired, no-target or
     * scenario-gap card in this feed, an insight card saying "nobody has
     * looked at it lately" is describing the SAME unresolved condition in
     * weaker words. Two cards about one problem is how a feed teaches people
     * to skim: the precise one gets read at the same rate as the vague one.
     *
     * Precedence rather than scoring, because this is not a close call — the
     * stronger card names the event and offers the matching action, and the
     * insight card names neither.
     *
     * Deliberately NOT applied to `no_thesis`: a name with a stale target and
     * no written research at all are two genuinely different gaps, and the
     * second is not implied by the first.
     */
    const claimed = claimedSubjects([
      // Each kind stores its subject somewhere different; the extraction stays
      // here where the shapes are known, and the rule stays in `feed-dedupe`.
      // Read per variant. The optional-chain version compiled only because
      // nothing typechecked this file: `gap` exists on one member of the union,
      // so `e.lens?.gap` is an error, and the `as any` fallbacks would have
      // silently returned undefined for every kind if the shape ever moved.
      ...lensEntries.map(e => {
        const l = e.lens
        switch (l.type) {
          case 'conviction': return l.gap.symbol
          case 'crowded':    return l.name.symbol
          case 'breach':     return l.breach.symbol
          case 'stale':      return l.target.symbol
          case 'untargeted': return l.position.symbol
          default:           return null
        }
      }),
      ...(scenarioCards as any[]).map(c => c?.entity?.ticker),
    ])
    const insightEntriesDeduped = suppressCoveredInsights(insightEntries, claimed)

    // Scenario cards join the pool instead of rendering in their own block
    // above it. They were unconditionally first, so a gap on a 0.4% watchlist
    // name preceded a 12% position below its bear case and no ranking could
    // reach them. They still usually lead — `scenario_gap` tops tier 0 — but
    // now they have to earn it against the rest of the book.
    const scenarioEntries = (scenarioCards as any[]).map(c => ({
      kind: 'scenario' as const,
      score: 0,
      card: c,
    }))

    const all = [...revisitEntries, ...attentionEntries, ...ideaEntries, ...signalEntries, ...insightEntriesDeduped, ...newsEntries, ...templateEntries, ...lensEntries, ...scenarioEntries]

    /**
     * Every candidate, before anything is dropped.
     *
     * ── Why Explore needs this and not the composed feed ────────────────────
     *
     * Tapping an Explore tile opens the SAME card Curate would render, found
     * by matching the preview back to its entry. That matching ran against
     * `unfilteredRef` — which is the composed feed: post-filter, post insight
     * dedupe, post rank-and-diversify.
     *
     * Explore's tiles come from the RAW sources. So any candidate Curate
     * dropped — suppressed as a duplicate of a stronger card, spaced out by
     * diversity, filtered by a facet — was visible in Explore and unmatchable
     * from it, and tapping it fell through to "this one lives on its own
     * surface" for a card that demonstrably exists.
     *
     * The two surfaces are two arrangements of one candidate set, so the
     * lookup belongs against the set rather than against one arrangement of it.
     */
    allEntriesRef.current = all

    /**
     * One target question, one tile — the last step before ranking.
     *
     * ── Where this sits in the pipeline, and why exactly here ─────────────
     *
     * Absorption is a statement about WHAT THE CANDIDATES ARE: two findings
     * that ask one question are one tile, and that is true of the feed before
     * anybody filters it or ranks it. So it runs over the unfiltered candidate
     * set, ahead of `rankFeed`, and the base order is computed from its result.
     *
     * It must not run any later. A filter is a VIEW, and a view that absorbed
     * differently from the base would make clearing the filter restore an order
     * the base never had — the same class of defect as filtering inside the
     * ranking memo, which is what this file just stopped doing.
     *
     * It must not run any earlier either. `allEntriesRef` is what Explore
     * matches its tiles against, and Explore builds its target tiles straight
     * from the lens rows, so a candidate dropped before that record would be
     * unmatchable when tapped.
     *
     * Between those two lines there is exactly one position, and this is it.
     *
     * `absorbedTargets` depends on the lenses and the coverage index and on no
     * filter state, so a pill tap cannot change what is absorbed.
     */
    const composedAssetOf = (e: any): string | null => {
      if (e.kind !== 'lens') return null
      const l = e.lens
      if (l.type === 'breach') return l.breach.assetId
      if (l.type === 'stale') return l.target.assetId
      return null
    }

    /**
     * The Research card wins over the attention copy of the same finding.
     *
     * `useAttention` raises a "<SYM> — Research stale" item for any covered name
     * with no contribution in three weeks, and `useDerivedInsights` makes the
     * same observation as a `long_silence` Research card with a real pill, real
     * panes and an action that opens the thesis. Showing both said one thing
     * twice, and the weaker copy wore a workflow chip on a finding that is not
     * workflow.
     *
     * Placed here, beside the target absorption and after `allEntriesRef`, for
     * the same reason: Explore matches its tiles against the recorded candidate
     * set, so a row dropped before that record would be unmatchable when tapped.
     *
     * ── Same question, not same asset ───────────────────────────────────
     *
     * This passed every asset with any Research card on it, so a name with a
     * price-move card lost its coverage tile as well — two different questions,
     * one of them silently deleted for sharing a ticker.
     * `coverageDuplicateAssets` narrows it to the one framing that makes the
     * same claim.
     */
    const researchedAssets = coverageDuplicateAssets(derivedInsights)
    const afterDuplicates = suppressCoveredAttention(all, researchedAssets)

    const afterComposition = absorbedTargets.size
      ? afterDuplicates
          .filter((e: any) => {
            const assetId = composedAssetOf(e)
            if (!assetId) return true
            const drop = absorbedTargets.get(assetId)
            return !drop || drop !== e.lens.type
          })
          /**
           * The survivor carries the situation's identity.
           *
           * Stamped here, on the composed candidate set, so every downstream
           * reader — the key, the snapshot, the anchor, React — sees one tile
           * with one name whichever finding is currently leading it.
           */
          .map((e: any) => {
            const assetId = composedAssetOf(e)
            const key = assetId ? composedTargetKeyByAsset.get(assetId) : null
            return key ? { ...e, composedKey: key } : e
          })
      : afterDuplicates

    /**
     * The symbol a tile is about, where it has one.
     *
     * Every kind stores it somewhere different, and a tile with no symbol —
     * a macro event, an unattributed story — is *kept* when only kind filters
     * are set and dropped when an asset facet is. Dropping it either way would
     * silently remove whole categories from a "European only" view that the
     * reader never meant to exclude.
     */
    const symbolOf = symbolOfEntry

    /**
     * Everything, ranked. The filters do not run here any more.
     *
     * ── Why they moved out ────────────────────────────────────────────────
     *
     * They ran HERE, ahead of `rankFeed` and `composeFeed`, with `feedFilter`
     * and `kindFilter` in this memo's dependency list. So a filter toggle
     * re-ranked and re-composed a different candidate pool, and the order that
     * came back was a different feed — not the old one with rows hidden. Three
     * consequences, all reported:
     *
     *   - the tile the reader tapped the pill ON was somewhere else, or gone
     *   - clearing the filter could not restore the previous order, because
     *     nothing had kept it
     *   - `scope` below is derived from the filter, so the composition RULES
     *     changed too — un-filtering was not the inverse of filtering
     *
     * One base order per visit is the whole fix. Filtering is a view over it,
     * computed in `feedEntries` below, and a view cannot reorder what it is a
     * view of. See `lib/mobile/feed-continuity`.
     */
    // Tag each entry with what it is *about* so the interleaver can keep one
    // name off three consecutive screens. symbolOf already knows where each
    // kind hides its subject.
    const pool = afterComposition.map(e => ({ ...e, subject: symbolOf(e) }))

    /**
     * Rank deterministically, then interleave only what is left.
     *
     * ── Why not simply sort everything ───────────────────────────────────
     *
     * `interleaveByKind` exists for a real problem: concatenating sources
     * produces "all decisions, then all projects, then all ideas", and a
     * strict sort of per-source positional scores produced the identical feed
     * on every visit. Its answer was a seeded weighted draw — importance
     * biases position rather than fixing it.
     *
     * That answer is right for the tail and wrong for the head. A PM opening
     * the feed twice must see the same most-important thing both times, and a
     * ranking nobody can reproduce cannot be debugged. But a fully sorted feed
     * would also run every scenario card, then every target card, then every
     * insight — which is the blocked-by-kind reading the interleaver was
     * written to prevent.
     *
     * So: the decision tiers lead, in a fixed order, and everything below them
     * is interleaved as before. The scores handed to the interleaver are now
     * genuinely comparable across kinds, which is the complaint its own header
     * opens with.
     *
     * ── And why the second half of that is now gone ──────────────────────
     *
     * "The decision tiers lead, and everything below them is interleaved" was
     * the bug. `diversify` ran here and worked; the tier split below it then
     * gathered every tier-0/1 card back together and pushed every alternative
     * diversity had reached down for into the tail. Measured on a
     * reconstructed 109-candidate pool: longest single-family run 45 ranked,
     * 7 after diversify, 45 again after the split. The pass was being
     * discarded by the line after it.
     *
     * `composeFeed` replaces the whole of `diversify → split → interleave`
     * with one greedy pass over the full ranked list. See `feed-compose`.
     */
    const ranked = rankFeed<any>(pool, rankInputFor, Date.now())

    /**
     * Scoped to Research, the tiers answer the wrong question.
     *
     * ── What goes wrong, and why it is structural ─────────────────────────
     *
     * `no_research` is tier 1 and `research_stale` is tier 2, and `lead` below
     * takes every tier ≤ 1 unconditionally. So under Curate → Research, EVERY
     * no-case card precedes EVERY evidence, move and silence card — not because
     * of scores, but because of the partition. Widening the universe to
     * coverage turned that from wrong into unusable: production carries 45
     * candidates with no written case against 9 with one, so the reader who
     * asked for Research met forty-five identical tiles before the first thing
     * that had actually happened.
     *
     * The tier ordering is still correct for the MIXED feed, where a missing
     * framework really does outrank a look. It is the wrong answer to a
     * different question — "where should I spend research time?" — so the
     * policy is scoped rather than the tiers changed. See `research-order.ts`.
     *
     * Applies only when the pool is entirely Research, which is exactly when
     * the reader has said so. Every other feed state skips it untouched.
     */
    const researchScoped = pool.length > 0 && pool.every(e => categoryOf(e) === 'research')
    const ordered = researchScoped
      ? researchScopedOrder(
          ranked.map(r => ({
            framing: (r.item?.insight?.issue?.framing ?? 'no_case') as ResearchFraming,
            held: !!r.item?.insight?.held,
            total: r.priority.total,
            id: String(r.item?.insight?.id ?? r.priority.tierName),
            ranked: r,
          })),
        ).map(o => o.ranked)
      : ranked

    /**
     * What the reader asked for, which decides which diversity rules may run.
     *
     * Not a boolean any more. It was `enabled: nothing is filtered`, which
     * turned EVERY rule off the moment a category was selected — so Curate →
     * Portfolio was priority order and nothing else, which is the "No Thesis,
     * No Thesis, No Thesis, Crowding, Crowding" the brief describes. Selecting
     * a category is a statement about WHICH cards, not a request to be shown
     * one question six times.
     *
     * A signal-type selection is different in kind: the reader named the
     * family, so alternating families would mean inserting what they excluded.
     * That, and only that, turns the family rule off.
     */
    /**
     * Always the mixed scope, because this list is always the mixed feed.
     *
     * It read the filter — `'type'` under a signal-type selection, `'category'`
     * under a category one — which was coherent while the filter chose the pool
     * being composed. It is not coherent for a base order that is composed once
     * and then viewed through filters: the rules would change under a reader
     * who only asked to hide some rows, and un-filtering would compose a third
     * order that matched neither.
     *
     * The diversity rules this turns on are the right ones for a mixed list,
     * which is what the base always is. What a filtered VIEW of it needs
     * instead is a Tile Engine V2 question — see the note on `researchScoped`.
     */
    const scope: ComposeScope = 'mixed'

    /**
     * One pass over the whole ranked list — no lead, no tail, no interleaver.
     *
     * ── What the split was doing ──────────────────────────────────────────
     *
     * `lead = tier ≤ 1` and `tail = tier > 1` was the clustering source. It
     * ran AFTER diversity and regrouped exactly what diversity had spread out:
     * every alternative reached down for was, by construction, a lower tier,
     * so the split moved all of them out of the opening and back into a block.
     * The tail then went through `interleaveByKind`, which buckets by the hook
     * that produced a row rather than by what the card says, and drew from
     * those buckets with a seeded random — a feed that was a different order
     * on every visit and grouped by producer on all of them.
     *
     * The tier is still the hard partition; it lives in `compareRanked`, where
     * it belongs, and `composeFeed` may only reach two tiers for a substitute.
     * So the decision tiers still lead. They are no longer a wall.
     *
     * Skipped entirely under the Research scope, where `researchScopedOrder`
     * owns the sequence and already caps a framing run at two. Running both
     * would mean two rules reordering one list against each other.
     */
    /**
     * Compose one round, so the feed can compose several.
     *
     * Lifted out of the single call it used to be for the endless feed below.
     * Everything inside it is unchanged; the only new thing is that the ranked
     * list it reads is a parameter rather than always `ordered`.
     */
    const composeRound = (input: typeof ordered) => researchScoped
      ? { order: input, trace: [] as ComposeTraceRow[] }
      : composeFeed(input, {
          familyOf: (e: any) => familyOf(e),
          subjectOf: (e: any) => e?.subject ?? null,
          categoryOf: (e: any) => categoryOf(e),
          /**
           * What the card asks, which is neither its family nor its category.
           * `rankInputFor` already names every entry's type on every pass, so
           * this costs a lookup — see `readerQuestionFor`.
           */
          questionOf: (e: any) =>
            readerQuestionFor(rankInputFor(e)?.type ?? signalTypeOf(e)),
          /**
           * Which lane of the briefing, which is coarser than all three above.
           *
           * Manual QA saw "Needs Review, Overdue, Coverage Gap, Needs Review,
           * Coverage Gap, Overdue" and called it repetitive, while the family,
           * question and category rules all read it as varied — because
           * `research_stale` prints the same words as `awaiting_review`,
           * coverage is filed under research, and a recommendation is filed
           * under decisions. Four names, one lane. See `brief-class`.
           *
           * Derived from the same type the other two are, so a card cannot be
           * one thing to the ranker and another to the composer.
           */
          briefOf: (e: any) =>
            briefClassFor(rankInputFor(e)?.type ?? signalTypeOf(e)),
          /**
           * What led the feed recently, so it does not lead it again today.
           *
           * ── The requirement ─────────────────────────────────────────────
           *
           * Importance should generally lead, and a reader opening the app
           * every morning should not meet the same tile every morning. The
           * composer resolves that at one slot only and within a band the
           * priority model calls indistinguishable — see `LEAD_BAND`.
           *
           * `seenAtMount` is the map `feed-rotation` already keeps, snapshotted
           * once per mount by `useReaderSnapshots`. Reading the snapshot rather
           * than the live map is what keeps the composer a pure function and
           * stops the feed reordering under the reader the moment the marking
           * effect below fires.
           *
           * The set, not `rotateBySeen`. That helper puts every seen card
           * behind every unseen one, which is right for a list of posts and
           * would flatten importance across a mixed feed.
           */
          ledRecently: new Set(Object.keys(seenAtMount ?? {})),
          scope,
          trace: import.meta.env.DEV,
        })

    /**
     * The feed has no bottom.
     *
     * ── What "endless" used to mean ─────────────────────────────────────────
     *
     * One source repeated. When the server ran out of posts the observer
     * incremented `cycle`, and `cycle` re-emitted the derived insights and
     * nothing else — so scrolling past the end of the real feed produced an
     * endless stream of research prompts with the rest of the product missing
     * from it.
     *
     * Now every round is the whole pool. A reader who reaches the end meets
     * the feed again rather than a fragment of it, and `feedEntryKeys` gives
     * the second copy of a card its own key, so continuity, filtering and the
     * renderer all treat it as its own tile.
     *
     * ── Why each round is composed rather than repeated ────────────────────
     *
     * "The order could and should be different if duplicates are showing." A
     * replay reads as a loop. So each round composes from a rotation of the
     * ranked list — see `feed-rounds` — which changes what the greedy pass
     * sees at every step and therefore which substitutions win, all the way
     * down. Same cards, genuinely different sequence.
     *
     * Round 0 is always the ranked order untouched, so the first pass is the
     * honest one and nothing about repetition can reach the opening.
     */
    const composed = composeRound(ordered)
    const rounds = [composed]
    for (let round = 1; round <= cycle; round++) {
      rounds.push(composeRound(rotateForRound(ordered, round)))
    }
    const finalOrder = rounds.flatMap(r => r.order)

    // Recorded before the filter is applied downstream — see `unfilteredRef`.
    if (!kindFilter && !feedFilter.kinds.length) {
      unfilteredRef.current = finalOrder.map(r => r.item)
    }

    /**
     * The funnel, counted where each stage actually happened.
     *
     * Read only by a dev-gated overlay. A ref rather than state because it
     * must not cause a render — the numbers are a description of the pass that
     * is already running, and turning them into state would make the feed
     * depend on its own diagnostics. Nothing here feeds back into the feed.
     *
     * Twice a Portfolio card has been correct at both ends of this pipeline
     * and absent from the screen, because what gets filtered is an ENTRY and
     * an entry does not carry what the classifier needs until somebody puts it
     * there. Both times the question that would have settled it in one
     * screenshot was "how many survived each stage".
     */
    if (import.meta.env.DEV) {
      const byCategory: Record<string, number> = {}
      const byFamily: Record<string, number> = {}
      for (const r of ordered) {
        const cat = categoryOf(r.item as any) ?? 'unclassified'
        byCategory[cat] = (byCategory[cat] ?? 0) + 1
        // The shared classifier, not a second copy of it. This inlined the
        // family rule and had already drifted: it read the card type where
        // `familyOf` reads the research framing, so the overlay counted five
        // Research families as two and could not have shown the run the
        // ordering pass exists to break up.
        const family = familyOf(r.item as any) ?? 'unknown'
        byFamily[family] = (byFamily[family] ?? 0) + 1
      }
      funnelRef.current = {
        produced: all.length + (insightEntries.length - insightEntriesDeduped.length),
        deduped: all.length,
        // No filter stage in the base any more; it is a view, counted where
        // the view is built.
        filtered: all.length,
        ranked: ordered.length,
        diversityEnabled: !researchScoped,
        scope,
        byCategory,
        byFamily,
        selected: {
          categories: [...feedFilter.kinds],
          signalTypes: [...feedFilter.signalTypes],
          chip: kindFilter ?? null,
        },
      }
      /**
       * The ordering trace, for `?feedrank=1`.
       *
       * Same discipline as the funnel: a ref, read by a dev-gated overlay,
       * never state and never rendered in production. Ranking that nobody can
       * interrogate is ranking that gets "fixed" by adding a coefficient, and
       * this file has now twice shipped an ordering pass whose effect nobody
       * could see — `diversify` was being discarded by the line after it for
       * as long as it has existed.
       */
      rankTraceRef.current = {
        scope,
        rows: composed.trace,
        rankedOrder: ordered.map((r, i) => ({
          rank: i + 1,
          id: r.input.id,
          family: familyOf(r.item as any),
          category: categoryOf(r.item as any),
          subject: (r.item as any)?.subject ?? null,
          tier: r.priority.tier,
          total: r.priority.total,
        })),
      }
    }

    /**
     * The composed order, and nothing after it.
     *
     * `shuffleSeed` no longer touches the feed. It is still generated and
     * still persisted with the session, because `useFeedSessionStability`
     * restores it and changing that record's shape would break resume — but
     * ordering is now a pure function of the candidates. Two visits to the
     * same book produce the same feed, which is what the ranking module's
     * header has argued for since it was written and what the seeded tail
     * quietly prevented.
     */
    return finalOrder.map(r => r.item)
    /**
     * `coverageSignature` rather than `coverageIndex`, and rather than
     * `rankInputFor`.
     *
     * Coverage resolves asynchronously, always AFTER the first paint. Without a
     * coverage dep this memo ranks every card as `unknown` and never runs
     * again, so declaring NVDA would populate the seam and move nothing — the
     * exact "the boolean is set but the feed did not change" outcome this work
     * exists to avoid. The desktop feed needed the same signature in its query
     * key for the same reason.
     *
     * The signature and not the index itself, because `useCoverageRelevance`
     * returns a fresh object whenever either underlying query refetches; the
     * string only changes when the reader's coverage actually changes.
     *
     * And not `rankInputFor`, which would be the exhaustive-deps answer: it
     * also closes over `dispositions`, so depending on it would re-rank and
     * reflow the whole feed every time the reader judged a card — pulling the
     * feed out from under their thumb mid-scroll, which is the failure
     * `seenAtMount` and `interestAtMount` were both introduced to prevent.
     */
    /**
     * `kindFilter`, `feedFilter` and `facets` are deliberately NOT here.
     *
     * They are what the reader is asking to SEE, and this memo decides what
     * the feed IS. Leaving them in was the mechanism of the reported bug: a
     * pill tap invalidated this memo, so ranking and composition ran again
     * over a different pool and produced an order that had no relationship to
     * the one the reader was looking at. `feedEntries` below depends on them
     * instead, and only filters.
     *
     * Pinned by `does not re-rank when only the filter changes`.
     */
    /**
     * `seenAtMount` is safe to depend on and `visibleItems` already does.
     *
     * It is a snapshot taken once per mount, so it cannot change mid-visit and
     * cannot pull the feed out from under a reader. Adding it here is what
     * lets the lead band see yesterday's leader on the first pass rather than
     * on some later recompute.
     */
  }, [dedupedAttention, visibleItems, realSignals, derivedInsights, newsItems, templateCards, cycle, interestAtMount, seenAtMount, lenses, scenarioCards, coverageSignature(coverageIndex), absorbedTargets, composedTargetKeyByAsset, revisit])

  /**
   * The base order this page lifetime is committed to.
   *
   * ── Why the ranked memo is not already the answer ─────────────────────────
   *
   * `baseFeedEntries` is a `useMemo`, and a memo is component state. Opening an
   * asset UNMOUNTS this component, so coming back recomputes the order from
   * whatever its inputs say at that moment — and several of those inputs are
   * written by the very visit being resumed:
   *
   *   - `visibleItems` is `rotateBySeen(ideas, seenAtMount)`, and this feed
   *     calls `markSeen` on its top ten 1.5s after mount. The second mount
   *     loads the map the first one wrote, and `rotateBySeen` demotes exactly
   *     those ten behind every unseen idea. That is a guaranteed reorder on the
   *     first return, with no data change anywhere.
   *   - `interestAtMount` is re-snapshotted per mount from dwell telemetry this
   *     session records.
   *   - `rankFeed` is handed `Date.now()`.
   *   - any write's `invalidateQueries` refetches a source mid-visit.
   *
   * Restoring the reader's TILE into a feed whose surrounding order had shifted
   * is only half a promise. The snapshot has to be the ORDER, so it is kept in
   * the continuity store — page-lifetime memory, cleared by a reload — and
   * re-imposed here on every recompute.
   *
   * Ordering only. Membership still comes from the ranker, so a card that
   * suppression or a refetch removed does disappear, and new findings do
   * arrive; they simply arrive after everything already on screen.
   */
  /**
   * How much variety is left at the end of the feed.
   *
   * ── Why this is a fetch trigger and not a display concern ─────────────────
   *
   * The share cap holds a family to a fifth of the feed only while the pool has
   * something else to show. Once the small families are spent the tail is
   * whatever remains, however it is sorted — that is arithmetic, not a weak
   * rule, and the only fix is more material.
   *
   * So the last stretch of the composed order is measured, and a thin one
   * widens the prefetch margin below. Measured on the last three screens
   * because that is roughly a flick: a fetch started when the reader is that
   * far out lands before they reach it.
   *
   * Distinct families rather than a count of cards. Twenty tiles of one family
   * is exactly the case this exists to catch, and a length check would call it
   * healthy.
   */
  const tailVariety = useMemo(() => {
    const tail = baseFeedEntries.slice(-VARIETY_RUNWAY)
    return new Set(tail.map(e => familyOf(e as any) ?? 'unknown')).size
  }, [baseFeedEntries])

  const feedBaseline = useMemo(() => {
    const keys = feedEntryKeys(baseFeedEntries)
    const paired = baseFeedEntries.map((item, i) => ({ key: keys[i], item }))
    const remembered = readFeedContinuity(continuityKey).baseOrder
    const reconciled = reconcileToRemembered(paired, remembered)
    return {
      entries: reconciled.map(p => p.item),
      keys: reconciled.map(p => p.key),
      remembered,
    }
  }, [baseFeedEntries, continuityKey])

  /**
   * Commit the order, in an effect rather than in the memo above.
   *
   * `rememberBaseOrder` is append-only and `reconcileToRemembered` honours what
   * it holds, so remembering a reconciled list yields that same list — the pair
   * is a fixed point and cannot oscillate across renders. Writing during render
   * would still be a side effect in a memo that also reads the same store,
   * which is the one shape guaranteed to be confusing later.
   */
  useEffect(() => {
    if (!continuityKey) return
    /**
     * Nothing is remembered from a feed that is still arriving.
     *
     * This effect runs on every render, including the ones behind the loader —
     * an early return in the render body does not stop an effect that was
     * declared above it. So on the first paint it committed whichever sources
     * had resolved, usually the posts, and `reconcileToRemembered` then held
     * that order and appended everything else behind it for the life of the
     * page. Nine Trade Ideas and then the Overdue tiles, with a fully composed
     * order computed on every render and discarded by the line that reconciles
     * it.
     *
     * Waiting costs nothing: while `composing` is true the reader is looking at
     * the loader, so there is no position to protect and nothing on screen to
     * keep still. The moment it goes false the pool is complete, the composed
     * order is the real one, and THAT is what gets remembered.
     */
    if (composing) return
    /**
     * Only what the reader has passed is frozen.
     *
     * ── What committing the whole order cost ────────────────────────────────
     *
     * This remembered every key the composer produced, and
     * `reconcileToRemembered` then held all of them in place. Correct for the
     * promise — nothing moves under the reader — and far wider than the promise
     * needs, because it also froze the part of the feed nobody has seen. The
     * consequence is that anything arriving afterwards can only be APPENDED: a
     * page of posts fetched at the bottom of a long scroll lands after every
     * tile in the feed instead of interleaving into the stretch about to be
     * reached, which is exactly where variety is thinnest.
     *
     * The read depth plus a screen is what actually has to hold still. Below
     * that the composer governs, so new material takes its place on merit.
     */
    const frozen = deepestRead(readFeedContinuity(continuityKey).readDepth, 0)
      + FREEZE_LOOKAHEAD
    const next = rememberBaseOrder(
      feedBaseline.remembered, feedBaseline.keys.slice(0, frozen),
    )
    if (next.length === (feedBaseline.remembered?.length ?? -1)) return
    writeFeedContinuity(continuityKey, { baseOrder: next })
  }, [continuityKey, feedBaseline, composing])

  /**
   * Record what LED the feed, so tomorrow it leads with something else.
   *
   * ── Why the existing call was not enough ──────────────────────────────────
   *
   * `markSeen` is called above on `visibleItems.slice(0, 10)` — the top ten
   * IDEAS, keyed by post id. That is the right record for `rotateBySeen`, which
   * rotates the posts pipeline, and it is the wrong one for the lead band:
   * nothing that is not a post has ever been marked, so an Overdue tile or a
   * framework break could lead the feed every single morning and the map would
   * never know.
   *
   * This marks the composed feed's own opening, keyed the way the composer
   * keys it. Both calls write the same map deliberately: for a post the two ids
   * are the same string, and a trade idea that led the feed genuinely has been
   * shown, so demoting it in the posts rotation too is correct rather than a
   * collision.
   *
   * Three, not ten. This records what led, and the band only decides slot zero.
   * Marking a screenful would fill `MAX_TRACKED` inside two days and evict the
   * record before the three-day expiry could give the rotation its period.
   *
   * Gated on `composing` for the same reason the commit above is: a feed still
   * arriving has no real leader, and marking a partial one would put the wrong
   * card beyond reach for three days.
   */
  useEffect(() => {
    if (!userId || composing || !feedBaseline.entries.length) return
    const ids = feedBaseline.entries
      .slice(0, LEAD_MARK_COUNT)
      .map(e => rankInputFor(e)?.id)
      .filter((id): id is string => !!id)
    if (!ids.length) return
    // The same 1.5s the posts call waits, for the same reason: it records that
    // the reader actually arrived, not that a render happened.
    const timer = setTimeout(() => markSeen(userId, ids), 1500)
    return () => clearTimeout(timer)
  }, [userId, composing, feedBaseline, rankInputFor])

  /**
   * What the reader sees: the base order, with rows hidden.
   *
   * ── The one rule ──────────────────────────────────────────────────────────
   *
   * This may remove entries and may not reorder them. `Array.prototype.filter`
   * preserves order by construction, which is the entire guarantee behind
   * "clearing the filter restores the original feed" — there is nothing to
   * restore, because the base was never disturbed.
   *
   * `tileFamily` (the pill) and `feedFilter`/`kindFilter` (the Curate sheet and
   * the chip row) compose: they are three ways of narrowing the same list, and
   * an entry has to satisfy all of the ones that are set.
   */
  /**
   * The family a tile's chip PRINTS, for this render.
   *
   * ── Why the pure resolver is not enough on its own ──────────────────────
   *
   * `displayFamilyOf` answers from the entry alone, which is right for every
   * kind but one. A trade-queue attention item becomes a recommendation card
   * only when `recommendationBySource` actually holds one for its `source_id`;
   * with no match the generic attention card renders and its chip reads "Needs
   * review". The entry cannot see that map, so the tile said "Needs review" and
   * the band it opened said "Awaiting decision".
   *
   * The lookup lives here, so the resolution that depends on it lives here too.
   * Everything else defers to the pure function.
   */
  const tileFamilyOf = useCallback((entry: any): string | null => {
    if (entry?.kind === 'attention') {
      const a = entry.attention
      const hasCard = !!(a?.source_type === 'trade_queue_item' && a?.source_id
        && recommendationBySource.has(a.source_id))
      return attentionDisplayType(a, hasCard)
    }
    return displayFamilyOf(entry)
  }, [recommendationBySource])

  const feedEntries = useMemo(() => {
    const symbolOf = symbolOfEntry
    const assetFacetsActive =
      feedFilter.sectors.length > 0 || feedFilter.countries.length > 0 ||
      feedFilter.exchanges.length > 0 || feedFilter.symbols.length > 0

    const matchesFilter = (e: any): boolean => {
      // Categories, not internal kinds. `feedFilter.kinds` carries category
      // keys now, so the Curate sheet and the header banner are filtering the
      // same objects by the same words — see lib/mobile/feed-categories.
      if (feedFilter.kinds.length) {
        const cat = categoryOf(e)
        if (!cat || !feedFilter.kinds.includes(cat)) return false
      }
      /**
        * The card's own pill. Composes with the category above rather than
        * replacing it: Research + No thesis is a narrower question than either.
        *
        * Read through `rankInputFor`, not off `e.card`. Lens and scenario
        * entries build their card at RENDER time, so the entry itself has no
        * `.card` — and `signalTypeOf` returned null for exactly the pills the
        * reader asked about: Oversized, Target reached, Target expired, Case vs
        * price. `rankInputFor` is the one place that already names every
        * entry's type, which is why the ranker and the Explore matcher both use
        * it.
        */
      if (feedFilter.signalTypes.length) {
        /**
         * Research is selected by FRAMING; everything else by type.
         *
         * A `research:<framing>` key resolves against the entry's own framing,
         * so "Material move" selects exactly the move cards and leaves the
         * other four Research states out. No `SignalType` was added to make
         * that possible — see `RESEARCH_FILTER_OPTIONS`.
         */
        const framings = feedFilter.signalTypes
          .map(researchFramingFromFilterKey)
          .filter((f): f is ResearchFraming => f != null)
        /**
         * Portfolio is selected by the capital ISSUE, for the same reason.
         *
         * The card's own stamp answers it: the builder sets `capital` only
         * where a position is genuinely behind the break, so selecting
         * "Framework break" cannot pick up an unheld scenario card, and
         * selecting "Case vs price" cannot pick up a held one.
         */
        const issues = feedFilter.signalTypes
          .map(portfolioIssueFromFilterKey)
          .filter((i): i is string => i != null)
        const types = feedFilter.signalTypes
          .filter(k => !researchFramingFromFilterKey(k) && !portfolioIssueFromFilterKey(k))

        const entryFraming = (e as any)?.insight?.issue?.framing as ResearchFraming | undefined
        const framingHit = !!entryFraming && framings.includes(entryFraming)

        // Same reason as the category above: an insight entry has no card at
        // filter time, so the stamp has to be read from either place.
        const capitalIssue = ((e as any)?.capital ?? (e as any)?.card?.capital)
          ?.issueType as string | undefined
        const issueHit = !!capitalIssue && issues.includes(capitalIssue)

        const t = rankInputFor(e)?.type ?? signalTypeOf(e)
        /**
         * A held framework break is NOT a `scenario_gap` row any more.
         *
         * Both rows exist and each selects exactly its own half. Without this,
         * asking for "Case vs price" would also return every capital card, and
         * turning Framework break off would leave them all visible under the
         * other row — which is the reviewability gap this change is about.
         */
        const typeHit = !!t && types.includes(t) && !capitalIssue

        if (!framingHit && !typeHit && !issueHit) return false
      }
      if (!assetFacetsActive) return true

      const sym = symbolOf(e)
      // No symbol and an asset facet is set: this tile cannot be shown to
      // satisfy it, so it is excluded rather than assumed to qualify.
      if (!sym) return false
      if (feedFilter.symbols.length && !feedFilter.symbols.includes(sym)) return false

      const f = facets?.bySymbol.get(sym.toUpperCase())
      if (feedFilter.sectors.length && !(f?.sector && feedFilter.sectors.includes(f.sector))) return false
      if (feedFilter.countries.length && !(f?.country && feedFilter.countries.includes(f.country))) return false
      if (feedFilter.exchanges.length && !(f?.exchange && feedFilter.exchanges.includes(f.exchange))) return false
      return true
    }
    /**
     * `displayFamilyOf`, because a filter is a user-facing gesture.
     *
     * `familyOf` keeps the capital refinement for composition, diversity and
     * Curate. The pill filters on what the chip prints, so two tiles reading
     * "Case vs price" are one family under the thumb.
     */
    const byPill = deriveFeedView(feedBaseline.entries, (e: any) => tileFamilyOf(e), tileFamily)
    const curated = filterCount(feedFilter) ? byPill.filter(matchesFilter) : byPill
    // The one-tap chip filter speaks the same vocabulary as the sheet.
    return kindFilter ? curated.filter(e => categoryOf(e) === kindFilter) : curated
  }, [feedBaseline, tileFamily, feedFilter, kindFilter, facets, rankInputFor, tileFamilyOf])

  /**
   * Every signal type, for the filter sheet — not only the ones on screen.
   *
   * ── Why this stopped being "what the feed is carrying" ──────────────────
   *
   * It was derived from the rendered candidates, on the reasoning that a sheet
   * offering "Corporate action" to a feed with none is a control whose only
   * possible effect is to empty the screen. That reasoning had it backwards in
   * two ways.
   *
   * First, a filter list that changes shape with the data is a filter list the
   * reader cannot learn. The set of things Tesseract can tell you is a fixed,
   * knowable vocabulary; hiding the ones that happen to be quiet today means
   * the control looks different every session and its absences are
   * indistinguishable from a bug — which is exactly how this surfaced, as
   * "there is no target expired filter".
   *
   * Second, "no results" is a USEFUL answer. Selecting Target expired and
   * being told there are none is a reader learning something true about their
   * book. Being unable to ask the question at all is not.
   *
   * So the list is the registry, and the feed says plainly when a filter
   * matches nothing — see the empty state below.
   */
  const presentSignalTypes = useMemo(() => {
    /**
     * The two Research TYPES are replaced by the five Research FRAMINGS.
     *
     * `research_stale` and `no_research` are category words — they had to be,
     * because each covers several framings — and as filter rows they were both
     * unhelpful and, in one case, ambiguous: "Needs review" collided exactly
     * with `awaiting_review`'s label and offered the reader two identical rows.
     *
     * The framings are what a reader recognises and what the card pill says.
     * They filter through `research:<framing>` pseudo-keys and create no new
     * `SignalType` — see `RESEARCH_FILTER_OPTIONS`.
     */
    const { research_stale: _stale, no_research: _none, ...rest } = KIND_LABEL
    const out: Record<string, string> = { ...rest }
    for (const o of RESEARCH_FILTER_OPTIONS) out[o.key] = o.label
    /**
     * Portfolio, by the issue rather than by the card type.
     *
     * `scenario_gap` stays in the list as "Case vs price" — an unheld name
     * outside its range is still a real thing to filter for. "Framework break"
     * is the same card when a position is behind it, and it needs its own row
     * because the reader had no way to ask for those, to turn them off, or to
     * learn that Portfolio signals exist at all. Same pseudo-key mechanism as
     * Research, and no new `SignalType`.
     */
    for (const o of PORTFOLIO_FILTER_OPTIONS) out[o.key] = o.label
    return out
  }, [])

  /**
   * What the reader narrowed to, in their own words, for the empty state.
   *
   * Names the SIGNAL type where one is selected, because that is the specific
   * question being answered — "nothing is a Target expired right now" is a
   * fact about the book, where "nothing matches your filters" is a fact about
   * the interface. Falls back through the category and then to a generic
   * phrase, so the sentence is grammatical whatever is set.
   */
  const activeFilterLabel = useMemo(() => {
    // The pill first: it is the narrowest thing that can be active, so when it
    // is set it is what emptied the view. Named through the same resolver the
    // banner uses, so the empty state and the banner cannot say different words
    // about one filter.
    if (tileFamily) return familyLabel(tileFamily) ?? tileFamily
    const [type] = feedFilter.signalTypes
    if (type) return KIND_LABEL[type as keyof typeof KIND_LABEL] ?? type
    const [cat] = feedFilter.kinds
    if (cat) return CATEGORY_LABEL[cat as FeedCategory] ?? cat
    if (kindFilter) return CATEGORY_LABEL[kindFilter as FeedCategory] ?? kindFilter
    return 'match for these filters'
  }, [feedFilter.signalTypes, feedFilter.kinds, kindFilter, tileFamily])

  /**
   * Keys that survive a recompute.
   *
   * The pipeline rebuilds every entry object each time it runs, so identity
   * cannot come from the object. A slot whose key changed would remount its
   * card and lose the carousel pane the reader had paged to.
   */
  const feedKeys = useMemo(() => feedEntryKeys(feedEntries), [feedEntries])

  /**
   * Where the reader is, measured from the DOM rather than from an index.
   *
   * `data-feed-key` is on each slot, so this reads the same identity the
   * continuity store holds. Measuring beats counting here: slots have three
   * different heights and the windowed ones below the fold have not laid out
   * yet, so no arithmetic over the list can say which tile fills the screen.
   */
  const currentAnchorKey = useCallback((): string | null => {
    if (!scroller) return null
    const slots = scroller.querySelectorAll<HTMLElement>('[data-feed-key]')
    const offsets = Array.from(slots).map(el => ({
      key: el.dataset.feedKey ?? '',
      top: el.offsetTop - scroller.offsetTop,
    }))
    return anchorKeyAt(offsets, scroller.scrollTop)
  }, [scroller])

  /**
   * Put the reader on a named tile.
   *
   * Returns whether it found one, so a caller can decide what to do when the
   * remembered tile is not in the current view — `resolveAnchorIndex` says the
   * top, and the top is what the DOM query failing already produces.
   */
  /**
   * Where a named tile currently sits, or null when it is not rendered.
   *
   * Separated from the scroll so a caller can watch the number rather than
   * only act on it once. The feed grows for seconds after first paint — slots
   * below the fold have not laid out and the windowed ones are placeholders —
   * so a tile's offset is not final at the moment it first becomes findable.
   *
   * Compared, not selected. Entry keys carry `:` and `#` —
   * `insight:<id>:<round>`, `lens:<type>:<sym>` and the `#n` suffix
   * `feedEntryKeys` adds to a repeat — and building an attribute selector out
   * of one means deciding how to escape it. Walking the nodes compares the
   * strings the browser already parsed, so there is no escaping question to get
   * wrong.
   */
  const offsetOfKey = useCallback((key: string | null): number | null => {
    if (!scroller || !key) return null
    const slots = scroller.querySelectorAll<HTMLElement>('[data-feed-key]')
    for (const el of Array.from(slots)) {
      if (el.dataset.feedKey !== key) continue
      return el.offsetTop - scroller.offsetTop
    }
    return null
  }, [scroller])

  const scrollToKey = useCallback((key: string | null): boolean => {
    const top = offsetOfKey(key)
    if (top == null || !scroller) return false
    scroller.scrollTop = top
    return true
  }, [scroller, offsetOfKey])

  /**
   * Tap a tile's pill: filter to that family, or clear it if it is already on.
   *
   * Both halves record an anchor, and they record DIFFERENT ones, which is the
   * whole of requirement 3. Filtering remembers the tile in the base order so
   * that clearing can come back to it; clearing consumes that memory and
   * returns there rather than to wherever the tile sits in the full list.
   */
  const toggleTileFamily = useCallback((entry: any) => {
    // The family the chip PRINTS. Not `familyOf`: that refines a held framework
    // break to `portfolio:*` while the tile still prints "Case vs price", so
    // filtering by it hid a tile whose chip said the identical words and opened
    // a band naming a refinement the tile never showed. See `tileFamilyOf`.
    const family = tileFamilyOf(entry)
    // A family with no reader-facing name is the entry-kind fallback — the hook
    // that produced the row. Filtering by it would widen the feed to everything
    // that hook emits, which is not what the pill said. Callers already gate on
    // this; refused here too so the state cannot be reached by a path that
    // forgets.
    if (!family || !isExactFamily(family)) return
    const here = currentAnchorKey()
    setTileFamily(prev => {
      if (prev === family) {
        // Tapping the active pill again is the same gesture as Clear, and goes
        // through the same write. See `clearTileFamily`.
        writeFeedContinuity(continuityKey, CLEAR_TILE_FAMILY)
        return null
      }
      // Entering a filter: the tile under the thumb is both where we are in
      // the filtered view and where to return to when it is cleared.
      writeFeedContinuity(continuityKey, { family, position: { baseKey: here, viewKey: here } })
      return family
    })
  }, [currentAnchorKey, continuityKey])

  /**
   * Leave the pill filter, from the banner's Clear.
   *
   * The same write the toggle's off-branch makes, and deliberately not a second
   * mechanism: it keeps the BASE anchor — the tile the reader was on when they
   * filtered — and drops only the view anchor, so clearing returns them to that
   * tile in the original order rather than to wherever it sits in the full list.
   * `feedBaseline` is untouched, so the order they come back to is the order
   * they left, not a re-rank.
   */
  /**
   * The pill's handler for a tile, or undefined when its pill is not a control.
   *
   * ── The rule this enforces ────────────────────────────────────────────────
   *
   * A pill that behaves like a filter must filter to EXACTLY the family printed
   * on it. Four of the feed's eight entry kinds carry no family metadata, so
   * `familyOf` falls back to the hook that produced them — `signal`, `idea`,
   * `attention`, `news`-by-coincidence. A tile whose pill says "Case gaps"
   * would then have asked for every finding that hook emits.
   *
   * Returning undefined makes `SignalCardView` render the chip as a label
   * rather than a button, so the reader is never offered a control that would
   * do something other than what it says.
   *
   * One helper rather than a condition repeated at six render sites, which is
   * how five of them came to drop the handler entirely.
   */
  const pillFilterFor = useCallback(
    // Gated on the family this tile's chip PRINTS, so a pill is a control
    // exactly where tapping it selects what it says.
    (entry: any) => (isExactFamily(tileFamilyOf(entry)) ? () => toggleTileFamily(entry) : undefined),
    [toggleTileFamily, tileFamilyOf],
  )

  const clearTileFamily = useCallback(() => {
    setTileFamily(prev => {
      if (prev === null) return prev
      writeFeedContinuity(continuityKey, CLEAR_TILE_FAMILY)
      return null
    })
  }, [continuityKey])

  /**
   * The names to fetch closes for, taken from the feed that was actually
   * composed.
   *
   * ── The bug this replaces ─────────────────────────────────────────────────
   *
   * This used to be derived from `newsSymbols`, which is built from ideas posts
   * and ideas signals and nothing else. So a conviction card, a crowding card, a
   * target-hit card, a stale-target card, a derived insight and every market
   * template asked for a price pane that had never been fetched — `panes.length`
   * came out 0, the evidence band collapsed, and the surface silently lost
   * almost every chart it declared. The only cards that kept one were the few
   * whose ticker happened to also appear in somebody's post.
   *
   * That is why the product went from "a lot of interactive charts" to one
   * chart on one tile: nothing about the charts was removed, the data stopped
   * being requested for them.
   *
   * ── Why the order matters ─────────────────────────────────────────────────
   *
   * `usePriceHistory` caps at twelve symbols, so which twelve is a real
   * decision. Walking `feedEntries` in its final interleaved order means the
   * cards the reader reaches first are the ones that get a chart, rather than
   * whichever source happened to sort highest.
   */
  /**
   * Display ticker to the one the series is stored under.
   *
   * `price_history_cache` is keyed by `coalesce(current_symbol, symbol)` — what
   * the instrument trades as now — while cards say what the holdings file said,
   * because rewriting that would make old uploads unreconcilable. So a renamed
   * name (SQ, held, now trading as XYZ) is fetched as XYZ and must be looked up
   * as XYZ too.
   *
   * Shared by the fetch and the lookup deliberately. They were two separate
   * copies of this mapping for about an hour, and only the fetch side had it:
   * the series arrived under the traded ticker and `pricePane` asked for the
   * display ticker, so every renamed instrument fetched a chart it could never
   * find. One resolver means the two cannot disagree again.
   */
  const tradedSymbolOf = useCallback((symbol: string): string => {
    const up = symbol.toUpperCase()
    for (const r of activeRiskRows as any[]) {
      if (r.symbol && String(r.symbol).toUpperCase() === up && r.tradedSymbol) {
        return String(r.tradedSymbol).toUpperCase()
      }
    }
    return up
  }, [activeRiskRows])

  /**
   * There is no feed-wide symbol budget any more.
   *
   * A `pricedSymbols` list used to be collected here — every symbol the
   * composed feed mentioned, deduplicated, then handed to `usePriceHistory`,
   * which took the first 24 and split them across seven parallel requests
   * because PostgREST returns at most 1,000 rows per call.
   *
   * That machinery existed only because the query was batched. `PricePane`
   * reads one symbol, which is 260 rows and one request, and `FeedSlot` keeps
   * about five cards mounted at any depth. So the budget, the ordering
   * question it forced ("which 24?"), the paging, and the whole-list query key
   * that invalidated on any change all go away together.
   *
   * Explore still batches, and correctly: it renders many tiles at once and
   * each needs only a sparkline, which is a genuinely different shape of
   * request from a card's full year.
   */

  useEffect(() => {
    if (!sentinel) return
    const observer = new IntersectionObserver(
      entries => {
        if (!entries[0].isIntersecting) return
        if (hasNextPage && !isFetchingNextPage) {
          fetchNextPage()
        } else if (baseFeedEntries.length > 0) {
          /**
           * Server exhausted, so the feed starts again rather than stopping.
           *
           * This was gated on `derivedInsights.length`, because the insights
           * were the only source that repeated. They are not any more — a round
           * is the whole pool — so the gate is now simply "is there a feed at
           * all", and a desk with no research prompts still gets an endless
           * one.
           */
          setCycle(c => c + 1)
        }
      },
      {
        /**
         * Reach further ahead when the feed is about to run out of variety.
         *
         * A share cap can only hold a family to a fifth of the feed while the
         * pool has something else to show. Once the small families are spent
         * the tail is whatever is left, and no ordering rule can help — the
         * only fix is more material, fetched before the reader arrives rather
         * than when they hit the bottom.
         *
         * So the margin is a function of what is left to interleave against.
         * Four hundred pixels is about one snap slot of warning, which is
         * enough when the next page is a nicety; sixteen hundred is four, which
         * is roughly a flick, and that is what a thin tail needs.
         */
        rootMargin: tailVariety < MIN_TAIL_FAMILIES ? '1600px' : '400px',
      }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
    // `sentinel` leads the list deliberately: it is the dependency whose
    // absence was the bug. A remounted feed hands back a new element, which
    // re-runs this effect and re-arms pagination.
  }, [sentinel, hasNextPage, isFetchingNextPage, fetchNextPage, baseFeedEntries.length, tailVariety])

  // Restore once, after the entries that make up the remembered offset exist.
  // Attempting it before render leaves scrollTop clamped to zero.
  useEffect(() => {
    if (restoredRef.current || !resumed?.scrollTop) return
    if (!scroller || !feedEntries.length) return
    const el = scroller
    const want = resumed.scrollTop

    /**
     * Keep trying until the feed is actually tall enough to hold the position.
     *
     * ── Why one attempt was not enough ──────────────────────────────────────
     *
     * This set `scrollTop` after two frames and marked itself done. But the
     * feed grows for a while after first paint — sources resolve at different
     * times, and `cycle` extends the list — so at that moment the scroller was
     * often SHORTER than the saved offset. Assigning past the end silently
     * clamps to whatever fits, and the one attempt was spent.
     *
     * The result is a reader who navigates to an asset, comes back, and lands
     * near the top instead of where they were — which is the entire point of
     * saving the position.
     *
     * So it retries while the content is still too short, and stops the moment
     * it lands. Bounded at 40 frames, because a feed that never grows to the
     * saved depth (the reader was deeper than today's feed goes) must not
     * retry forever — it settles at the bottom, which is the closest honest
     * answer.
     */
    let tries = 0
    let raf = 0
    const attempt = () => {
      const reachable = el.scrollHeight - el.clientHeight
      if (reachable >= want - 1 || tries++ > 40) {
        el.scrollTop = want
        restoredRef.current = true
        return
      }
      // Land as close as possible meanwhile, so a slow feed does not sit at
      // the top while it grows.
      el.scrollTop = Math.min(want, reachable)
      raf = requestAnimationFrame(attempt)
    }
    raf = requestAnimationFrame(attempt)
    return () => cancelAnimationFrame(raf)
  }, [resumed, scroller, feedEntries.length])

  // Persist position as the user scrolls, and once more on unmount so a fast
  // navigation away is not lost to the throttle window.
  useEffect(() => {
    const el = scroller
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | null = null
    /**
     * A detached scroller is not asked where the reader was.
     *
     * This runs on the throttle, on the way out of view, AND in the cleanup
     * below. In the cleanup React has usually already removed the element, and
     * a detached element reports `scrollTop` as 0 — so this used to write 0
     * over the position the throttle had just saved, and returning from Explore
     * landed at the top of the feed.
     *
     * `null` tells `saveFeedSession` to keep the offset already stored, which
     * leaves the seed and cycle still recorded. See `lib/mobile/feed-session`.
     */
    const persist = () =>
      saveFeedSession(feedScope, {
        seed: shuffleSeed,
        cycle,
        scrollTop: el.isConnected ? el.scrollTop : null,
      })
    const onScroll = () => {
      if (timer) return
      timer = setTimeout(() => { timer = null; persist() }, 400)
    }
    /**
     * Save on the way out of view, which on a phone is the only reliable moment.
     *
     * ── Why the scroll throttle and the unmount were not enough ─────────────
     *
     * Switching apps neither unmounts this component nor fires another scroll,
     * so the last thing written was whatever the 400ms throttle happened to
     * catch — and if the reader's last act was a flick that landed inside that
     * window, nothing at all. iOS then evicts the tab and the position is gone.
     *
     * `visibilitychange` is the event that actually fires when Safari goes to
     * the background, and `pagehide` covers the tab being closed or replaced.
     * `beforeunload` deliberately is not used: it does not fire reliably on
     * iOS and blocks the back-forward cache where it does.
     *
     * The same handler marks the page as hidden, which is what lets the next
     * load tell an eviction from a refresh.
     */
    const onHide = () => {
      persist()
      markFeedHidden(continuityKey, true)
      persistFeedContinuity(continuityKey)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onHide()
      // Back in view without having died: this was not an eviction, so the
      // marker must not survive to make a later refresh look like one.
      else markFeedHidden(continuityKey, false)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onHide)
    return () => {
      el.removeEventListener('scroll', onScroll)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onHide)
      if (timer) clearTimeout(timer)
      persist()
    }
  }, [scroller, shuffleSeed, cycle, feedScope, continuityKey])

  /**
   * A filter change keeps the reader's tile. It does not start the feed again.
   *
   * ── What this replaces, and why it was wrong ──────────────────────────────
   *
   * It was `setCycle(0)` plus `scrollTop = 0`, on the reasoning that selecting
   * a category is a request to see that category from the start. That was the
   * correct fix for the bug in front of it — the feed was REBUILT underneath a
   * reader standing five screens down, so the top was the only defensible
   * place to put them.
   *
   * It is the wrong answer now that filtering no longer rebuilds anything. The
   * reader taps a pill ON a tile: that tile is the subject of the gesture, and
   * throwing them to the top of the result is the app discarding the thing
   * they were pointing at. Clearing the filter has the same shape in reverse.
   *
   * `cycle` is deliberately left alone too. It was reset because the rendered
   * list was several times longer than the candidate set and a rebuild made
   * the depth meaningless. The base is stable now, so the depth still means
   * what it meant.
   */
  const filterKey = [
    tileFamily ?? '',
    kindFilter ?? '',
    feedFilter.kinds.join(','),
    feedFilter.signalTypes.join(','),
    feedFilter.sectors.join(','),
    feedFilter.countries.join(','),
    feedFilter.exchanges.join(','),
    feedFilter.symbols.join(','),
  ].join('|')
  const lastFilterKey = useRef(filterKey)
  useEffect(() => {
    if (lastFilterKey.current === filterKey) return
    lastFilterKey.current = filterKey
    const remembered = readFeedContinuity(continuityKey)
    /**
     * Under a filter, land on the tile within it; with none, on the tile the
     * reader was on before they set one.
     *
     * `resolveAnchorIndex` decides what an unfindable key means — the top —
     * and `scrollToKey` reaches the same conclusion by failing to find the
     * element, so the two agree without either consulting the other.
     */
    const want = tileFamily ? remembered.position.viewKey : remembered.position.baseKey
    if (!scrollToKey(want) && scroller) {
      scroller.scrollTop = resolveAnchorIndex(feedKeys, want) === 0 ? 0 : scroller.scrollTop
    }
  }, [filterKey, scroller, continuityKey, tileFamily, scrollToKey, feedKeys])

  /**
   * Record where the reader is, in both the view and the base underneath it.
   *
   * Two keys because they answer two questions and drift apart the moment the
   * reader scrolls inside a filter: `viewKey` is what to restore on the way
   * back to this filtered feed, `baseKey` is what to restore when the filter
   * comes off. Under no filter they are the same tile and both are written.
   */
  useEffect(() => {
    const el = scroller
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const record = () => {
      /**
       * A discarded scroller reports scrollTop 0, which resolves to the FIRST
       * tile — so recording from one on the way out would remember the top of
       * the feed as the place the reader had reached. The same defect as the
       * offset half, in the half that names the tile.
       */
      if (!el.isConnected) return
      const key = currentAnchorKey()
      if (!key) return
      writeFeedContinuity(continuityKey, {
        position: tileFamily ? { viewKey: key } : { baseKey: key, viewKey: key },
        /**
         * How deep the reader has been, which is what may not move.
         *
         * Only recorded on the unfiltered feed. Depth inside a filtered view is
         * a depth into a different list, and freezing the base by it would
         * freeze tiles the reader has never met.
         *
         * `indexOfKey` reads the base order, so this is the reader's position
         * in the feed the snapshot is about rather than in whatever is on
         * screen. `writeFeedContinuity` keeps the deeper of the two, so
         * scrolling back up cannot unfreeze what is below.
         */
        ...(tileFamily ? {} : {
          readDepth: indexOfKey(feedBaseline.keys, key) + 1,
        }),
      })
    }
    const onScroll = () => {
      if (timer) return
      timer = setTimeout(() => { timer = null; record() }, 200)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (timer) clearTimeout(timer)
      // Once more on the way out: opening an asset unmounts this component,
      // and that navigation is exactly the one the position has to survive.
      record()
    }
  }, [scroller, continuityKey, tileFamily, currentAnchorKey])

  /**
   * Coming back: put the reader on the tile they left.
   *
   * Runs once the feed has entries, and only while there is something
   * remembered. The seed/offset restore below is the other half of returning —
   * it handles a RELOAD, this handles an in-app navigation — and they do not
   * fight because a reload leaves nothing in the continuity module to restore.
   */
  const continuityRestoredRef = useRef(false)
  useEffect(() => {
    if (continuityRestoredRef.current) return
    if (!scroller || !feedEntries.length) return
    const el = scroller
    const remembered = restoredContinuity.family
      ? restoredContinuity.position.viewKey
      : restoredContinuity.position.baseKey
    if (!remembered) { continuityRestoredRef.current = true; return }

    /**
     * Settle onto the tile, rather than jumping at it once.
     *
     * ── The reset this ends ─────────────────────────────────────────────
     *
     * Manual QA: leave Ideas for another tab, come back, and the feed is at the
     * beginning. Switching tabs unmounts this component, so the return is a
     * remount and this effect is the restore.
     *
     * It fired on the first commit that had entries and took the answer it got.
     * At that moment the slots exist but the feed has not laid out: `FeedSlot`
     * keeps about five cards mounted and the rest are placeholders, so a tile
     * twenty down measures a few hundred pixels from the top instead of several
     * thousand. The jump "succeeded", landed near the beginning, and latched —
     * and it also set `restoredRef`, which switched off the saved-offset
     * restore below, the one place that already knew to keep trying.
     *
     * So both halves of returning were disabled by the weaker one winning the
     * race. This watches the offset instead: it re-measures every frame, moves
     * with the tile as the feed grows underneath it, and stops when the number
     * stops changing. Bounded, for the same reason the other is — a feed that
     * never settles must not spin forever.
     */
    let tries = 0
    let raf = 0
    let last = -1
    const attempt = () => {
      /**
       * The tile, or the nearest one the reader was ever shown.
       *
       * Resolved each frame rather than once: a tile can arrive late as its
       * source resolves, and a neighbour chosen in the first frame would strand
       * the reader one card off for the rest of the visit.
       */
      const key = nearestRememberedKey(restoredContinuity.baseOrder, feedKeys, remembered)
      const top = offsetOfKey(key)
      if (top == null) {
        // Not rendered yet. Keep waiting, but not forever.
        if (tries++ > SETTLE_FRAMES) { continuityRestoredRef.current = true; return }
        raf = requestAnimationFrame(attempt)
        return
      }
      el.scrollTop = top
      // We have the position; the saved-offset restore must not fight us.
      restoredRef.current = true
      if (top === last || tries++ > SETTLE_FRAMES) {
        continuityRestoredRef.current = true
        return
      }
      last = top
      raf = requestAnimationFrame(attempt)
    }
    raf = requestAnimationFrame(attempt)
    return () => cancelAnimationFrame(raf)
  }, [scroller, feedEntries.length, restoredContinuity, offsetOfKey, feedKeys])

  /**
   * Arriving back at the feed is a restore, even when nothing unmounted.
   *
   * ── The report ────────────────────────────────────────────────────────────
   *
   * "I scroll the Ideas feed, tap Explore, go back to Ideas, and it is at the
   * start." Both restores above were written for a REMOUNT — opening an asset,
   * or switching to another app — where this component is rebuilt and reads
   * what was remembered on the way up.
   *
   * Ideas and Explore are not that. `mode` is state on this component, so the
   * switch never unmounts it: the two values the restores work from are read
   * once in `useState` initialisers and are still the ones from the original
   * mount, and both latches were switched off by the restore that ran then. The
   * feed's scroller subtree DOES unmount, so the position is gone from the DOM
   * while the only things that could put it back are stale and disarmed.
   *
   * The scroller's own identity is what says the reader has arrived. A new
   * element means a new arrival — from Explore, from another app, from an asset
   * page — so that is when the remembered values are re-read and the latches
   * are re-armed. Restoring into the same element twice is what the latches
   * exist to prevent, and `restoredForRef` keeps that intact.
   */
  const restoredForRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = scroller
    if (!el || restoredForRef.current === el) return
    restoredForRef.current = el
    hydrateFeedContinuity(continuityKey)
    setRestoredContinuity(readFeedContinuity(continuityKey))
    setResumed(loadFeedSession(feedScope))
    restoredRef.current = false
    continuityRestoredRef.current = false
  }, [scroller, continuityKey, feedScope])

  // A deliberate refresh: refetch every source, re-deal the order, drop the
  // saved position and return to the top. The browser's own pull-to-refresh
  // would instead reload the page, which loses all of that.
  const handleRefresh = useCallback(async () => {
    setShuffleSeed(Math.floor(Math.random() * 2 ** 31))
    setCycle(0)
    clearFeedSession(feedScope)
    // Pull-to-refresh IS the reader asking for a different feed, so the
    // remembered filter and tile go with the old one. This and a browser
    // reload are the only two things that may.
    setTileFamily(null)
    setKindFilter(null)
    setFeedFilter(EMPTY_FILTER)
    clearFeedContinuity(continuityKey)
    restoredRef.current = true // nothing to restore after an explicit refresh
    await Promise.all([
      refetch(),
      refetchAttention?.(),
      // useSignalCards and useDerivedInsights expose no refetch, so refresh
      // them through the cache they share.
      queryClient.invalidateQueries({ queryKey: ['signal-cards'] }),
      queryClient.invalidateQueries({ queryKey: ['derived-insights'] }),
    ].filter(Boolean) as Promise<unknown>[])
    scroller?.scrollTo({ top: 0 })
  }, [refetch, refetchAttention, queryClient, scroller, feedScope, continuityKey])

  const { indicatorRef, isRefreshing, armed } = usePullToRefresh({
    scroller,
    onRefresh: handleRefresh,
  })

  /**
   * The research item being read, if any.
   *
   * Feed-local state rather than a tab, so closing it puts the reader back on
   * the card — and, on a multi-arrival card, back on the list of arrivals they
   * chose from. A tab would have replaced the feed and made Back mean
   * "whatever was open before this card".
   */
  const [researchReader, setResearchReader] = useState<
    { target: ResearchReaderTarget; symbol: string | null } | null
  >(null)

  const openAsset = useCallback(
    (assetId: string, symbol: string) => {
      onNavigate?.({ id: assetId, title: symbol, type: 'asset', data: { id: assetId, symbol } })
    },
    [onNavigate]
  )

  /**
   * A book named in a card's context row.
   *
   * "Held in Core Equity" is only better than "Held in 1" if the name goes
   * somewhere. This is the reader's shortest route from a finding about a
   * position to the position itself.
   */
  const openPortfolio = useCallback(
    (portfolioId: string, name: string) => {
      onNavigate?.({ id: portfolioId, title: name, type: 'portfolio', data: { id: portfolioId, name } })
    },
    [onNavigate]
  )


  /**
   * Contextual actions, handled in place where the feed can honour them.
   *
   * `review_target`, `set_target` and `open_cases` all resolve to the same
   * editor — `MobileCaseTargets`, which is where a price and a horizon are
   * actually written — so the feed opens it over the card rather than
   * navigating to the page that hosts it. Persistence is that component's own;
   * nothing here fakes a save.
   *
   * Everything else still routes. `update_thesis` in particular needs a
   * rich-text field with history beside it, which is a page rather than a
   * sheet, and pretending otherwise would be the dead-end button this feed has
   * been removing since Phase 4.
   */
  const handleFeedAction = useCallback((t: { id: string; title: string; type: string; data: Record<string, unknown> }) => {
    const focus = (t.data as any)?.focus

    /**
     * Writing stays on the tile — in the REAL thesis field.
     *
     * "Add rationale" and "Update thesis" resolved to the asset page, so
     * answering a card meant leaving the feed and losing everything
     * part-answered on it. The first fix opened the capture drawer, which kept
     * the reader in place but wrote a thought — and a card that says "no
     * thesis" wants a thesis, not a note about one.
     *
     * `MobileCaseSection` is the asset page's own editor and is
     * self-contained: it takes an asset and a section key and does its own
     * loading, drafting and publishing through `useContributions`. So the
     * sheet below is the same write the desktop page makes — same draft and
     * publish split, same revision history, same visibility rules — reached
     * without leaving the card that asked for it.
     */
    if (t.type === 'asset' && focus === 'thesis') {
      setThesisSheet({
        assetId: String((t.data as any).id ?? t.id),
        symbol: String((t.data as any).symbol ?? t.title),
      })
      return
    }

    if (t.type === 'asset' && (focus === 'target' || focus === 'cases')) {
      setTargetSheet({
        assetId: String((t.data as any).id ?? t.id),
        symbol: String((t.data as any).symbol ?? t.title),
        price: null,
      })
      return
    }
    onNavigate?.(t)
  }, [onNavigate])

  /**
   * Where an Explore tile goes.
   *
   * Routed through `resolveFeedAction`, the same resolver Curate uses, so
   * "Review target" means one destination in both modes. A second route
   * grammar for Explore is exactly the divergence that gave the product two
   * filter taxonomies and cost a phase to unpick.
   */
  /**
   * Opening a tile shows the rich card, not the asset page.
   *
   * Only an AGGREGATE's `filter` reaches here already handled — `MobileExplore`
   * owns the category state for those. Everything else focuses the item, and
   * the overlay decides what it can render. Navigation is still available from
   * inside that card, as an explicit action, which is the order the mode is
   * meant to have: preview, then detail, then leave.
   */
  /**
   * Declared AFTER `handleFeedAction`, deliberately.
   *
   * It depends on it now, and a `useCallback` dependency array is evaluated at
   * render — so listing a `const` declared further down the component is a
   * temporal-dead-zone ReferenceError on the first paint, not a lint nit. See
   * `scripts/lint-mobile-ratchet.mjs`, which exists because this file has hit
   * that before.
   */

  /**
   * The resolver's desk context, filled in from what the desk actually holds.
   *
   * `resolveExploreItem` can only report what the ITEM carries. This is the
   * half that needs the loaded book, kept out of the pure resolver so the
   * resolver stays testable without a portfolio fixture.
   */
  const enrichDesk = useCallback(
    (d: { symbol: string; assetId: string | null; holding: string | null } | null) => {
      if (!d) return null
      const hit = deskBySymbol.get(d.symbol.toUpperCase())
      if (!hit) return d
      return {
        symbol: d.symbol,
        assetId: d.assetId ?? hit.assetId,
        holding: d.holding ?? hit.holding,
      }
    },
    [deskBySymbol],
  )

  const openExploreItem = useCallback((item: ExploreItem, el?: HTMLElement) => {
    /**
     * One resolver decides; this only carries the instruction out.
     *
     * The condition here used to be the whole of Explore's routing: everything
     * that was not a `filter` got focused, and the focus overlay then tried to
     * find a matching Curate entry and apologised when it could not. See
     * `explore-resolve`.
     */
    const action = resolveExploreItem(item)
    switch (action.do) {
      case 'article':
        setExploreArticle({
          url: action.url, title: action.title, source: action.source,
          desk: enrichDesk(action.desk),
        })
        return
      case 'filter':
        // Only an aggregate resolves to this now, and `MobileExplore` owns
        // category state and has already handled it. Everything else that
        // carries a `filter` DESTINATION resolves to `focus` — see
        // `explore-resolve`, where the two jobs that key was doing are split.
        return
      case 'navigate':
        // An explicit arm, not the `default:` it used to fall into. A `tab`
        // destination names a surface; focusing it instead showed the reader a
        // preview of the thing they asked to be taken to.
        handleFeedAction(action.target)
        return
      case 'unsupported':
        // Reported rather than swallowed. A tile reaching this was drawn as
        // tappable and cannot answer, which is a defect in the adapter that
        // produced it.
        console.warn('[explore] nothing to open', action.why)
        return
      default:
        setExploreOrigin(measureTile(el ?? null))
        setExploreFocus(item)
    }
  }, [handleFeedAction, enrichDesk])

  /* `leaveExploreForAsset` is gone with the header button that called it.
     It resolved an `ExploreItem.destination` into navigation for a control
     that duplicated the actions sheet's first entry — same handler, same
     destination — and nothing else used it. */

  /**
   * The price pane, built once instead of at six call sites.
   *
   * Every kind that is about a name wants the same thing behind it, and the
   * five copies of this block that existed had already drifted: one passed
   * bands, three did not, one keyed the lookup off the traded ticker and the
   * rest off the display symbol. Returns nothing when there is no series, so
   * `panes.filter(Boolean)` keeps a card from advertising a chart it cannot
   * draw.
   */
  /**
   * Leg rows from the feed, in the shape the card builder reads.
   *
   * One place, because the two shapes disagreed silently once already.
   */
  /*
   * The leg reshaper moved to `feed-item-input`, where the rest of this glue
   * already lived, and this is now the one import rather than a second copy.
   *
   * It was fixed HERE, inline, and the shared mapper never learned the field
   * -- so the desktop feed kept the defect the phone had fixed and every pair
   * card there read "Pair trade from <name>". Two shells agreeing about the
   * builder and drifting about what they feed it is the exact failure that
   * module exists to prevent, and a local copy is how it happened.
   */
  const pairLegs = feedPairLegs

  /**
   * Idea-side helpers. Kept together so the idea branch reads as one thing.
   */

  /** Postgres numerics arrive as strings often enough to be worth one guard. */
  const numOrNull = useCallback((v: unknown): number | null => {
    if (v == null || v === '') return null
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }, [])

  /**
   * The case ladder for a name, from data the feed has ALREADY fetched.
   *
   * `useScenarioCards` runs for the scenario tiles regardless, and its rows
   * carry `assetId`, `cases`, a live `price` and `statedAt`. Reusing it is what
   * lets an idea show its framework without a second query — and means the
   * ladder on an idea card and the ladder on a scenario card cannot disagree,
   * because there is one fetch behind both.
   *
   * Names with no ladder simply return undefined, which is most of them.
   */
  const ladderByAsset = useMemo(() => {
    const m = new Map<string, {
      cases: any[]; price: number; expected: number | null; statedOn: string | null; symbol: string
    }>()
    for (const c of (scenarioCards as any[]) ?? []) {
      // The ladder rides in the built card's evidence payload — the same shape
      // the scenario tile destructures, so both read one source.
      const d = c?.evidence?.kind === 'scenario_ladder' ? c.evidence.data : null
      const assetId = c?.entity?.id
      if (!assetId || !d || !Array.isArray(d.cases)) continue
      m.set(assetId, {
        cases: d.cases,
        price: d.price ?? 0,
        expected: d.expected ?? null,
        statedOn: d.statedOn ?? null,
        symbol: c?.entity?.ticker ?? '',
      })
    }
    return m
  }, [scenarioCards])

  const ideaLadder = useCallback(
    (assetId: string | null | undefined) => (assetId ? ladderByAsset.get(assetId) : undefined),
    [ladderByAsset],
  )

  /**
   * Which symbols actually have a drawable series, learned from the panes.
   *
   * ── Why this is state and not a computation ──────────────────────────────
   *
   * The closes are fetched per card, inside `IdeaVisualPane`, so the parent
   * cannot answer this on first render. It used to answer "yes" for any
   * resolvable symbol — eligibility standing in for availability — and that
   * one shortcut produced two of the three defects this pass fixes: a
   * thesis-led idea on an uncached name resolved to `performance`, reserved a
   * chart band it could never fill, captioned it SINCE THE IDEA, and printed
   * the thesis inside it under a card body already showing the same sentence.
   *
   * The pane knows, so the pane says. Unknown is treated as yes, which keeps
   * the first render showing a loading skeleton rather than flashing every
   * card to typography and back.
   */
  const [historyBySymbol, setHistoryBySymbol] = useState<Record<string, boolean>>({})
  const noteHistory = useCallback((symbol: string, hasHistory: boolean) => {
    setHistoryBySymbol(prev => (
      prev[symbol] === hasHistory ? prev : { ...prev, [symbol]: hasHistory }
    ))
  }, [])

  const hasCachedHistory = useCallback(
    (symbol: string | null | undefined) => {
      const resolved = priceIdentity(symbol, () => undefined).symbol
      if (!resolved) return false
      return historyBySymbol[tradedSymbolOf(resolved)] ?? true
    },
    [historyBySymbol, tradedSymbolOf],
  )

  /** The full idea, opened from the card's own contextual action. */
  const [ideaDetailFor, setIdeaDetailFor] = useState<any | null>(null)

  /**
   * The judgment being composed, if any — one at a time, across the feed.
   *
   * ── Why the shell owns this and the bar does not ──────────────────────────
   *
   * Because the commit control is in the card's footer, not in the pane. That
   * is the grammar Case vs Price established and the reason it reads as one
   * act: choose, optionally explain, press the one button at the bottom. The
   * bar keeps the options and the consequence line and gives up the commit —
   * see `VerdictBar.externalCommit`.
   *
   * Keyed by card id so paging to another idea does not inherit the previous
   * one's half-composed answer, and cleared on success so the footer returns to
   * `Actions`.
   */
  const [ideaJudgment, setIdeaJudgment] = useState<
    { cardId: string; option: VerdictOption; note: string } | null
  >(null)
  const [ideaJudgmentSaving, setIdeaJudgmentSaving] = useState(false)
  /**
   * Which card has been asked to scroll to which pane, and once.
   *
   * Cleared as soon as the carousel reports arriving, so pressing the control
   * again re-fires it — `CardCarousel` keys its scroll effect on the value, and
   * a sticky one would move the reader exactly once per card.
   */
  const [paneFocus, setPaneFocus] = useState<{ cardId: string; paneId: string } | null>(null)
  /**
   * The composing state, read at submit time.
   *
   * A ref beside the state because the note changes on every keystroke, and
   * closing the submit callback over it would rebuild the footer's `run` — and
   * therefore the override object — on every character typed.
   */
  const ideaJudgmentRef = useRef<
    { cardId: string; option: VerdictOption; note: string } | null
  >(null)
  ideaJudgmentRef.current = ideaJudgment

  /**
   * Commit a composed judgment from the footer.
   *
   * Deliberately thin: it is the SAME `applyVerdict` every other card calls,
   * with the note the reader typed. No second persistence path, no second
   * record type, no second store — the only thing that changed is which
   * control triggers it.
   *
   * On success the composing state clears, which drops the override and
   * returns the footer to `Actions`. On failure it is kept, so the answer and
   * the note survive and the reader can press again.
   */
  const submitIdeaJudgment = useCallback(
    async (
      card: SignalCard,
      question: string,
      /**
       * What this family does BESIDES recording the judgment.
       *
       * Attention rows acknowledge or snooze the queue item as well, so moving
       * their commit to the footer would have dropped that side effect
       * silently — the feed would clear and the queue would still be waiting.
       * Runs only after a successful write, for the same reason the local
       * disposition does: a failed apply must leave everything as it was.
       */
      after?: (option: VerdictOption) => void,
    ) => {
      const pending = ideaJudgmentRef.current
      if (!pending || pending.cardId !== card.id) return
      setIdeaJudgmentSaving(true)
      try {
        const ok = await applyVerdict(card, question, pending.option, pending.note.trim() || undefined)
        if (ok) {
          after?.(pending.option)
          setIdeaJudgment(null)
        }
      } finally {
        setIdeaJudgmentSaving(false)
      }
    },
    [applyVerdict],
  )
  /** Which pane each idea card is showing, so the footer only swaps on Respond. */
  const [ideaActivePane, setIdeaActivePane] = useState<Record<string, string>>({})

  const pricePane = useCallback(
    (
      symbol: string | null | undefined,
      opts?: {
        bands?: PriceBand[]
        markers?: PriceMarker[]
        /**
         * Promote one band's distance from the price over the window return.
         *
         * The pane leads with "up 12% since May" by default, which is a fact
         * about the chart rather than about the decision. Where a card's whole
         * claim is the distance to a line — an expired target, a breached case
         * — naming the band makes the pane lead with that instead. Already
         * supported by `PricePane`; `TargetExpiredCard` passes it directly and
         * every card composing a pane through this helper could not.
         */
        compareTo?: string
        /** Draw the price without grading its direction. Research only. */
        directionNeutral?: boolean
        /** Open on this horizon rather than the 6M default. */
        initialRange?: RangeKey | null
      },
    ) => {
      /**
       * The pane is composed here; the DATA is fetched by the pane itself.
       *
       * ── What changed, and why it matters ────────────────────────────────
       *
       * This used to read a shared map filled by one batched query for the
       * first 24 symbols in feed order. PostgREST caps a response at 1,000
       * rows, so 24 names at 260 closes each was already seven parallel pages
       * — and the twenty-fifth card onward simply lost its chart. Not because
       * the data was missing, but because the budget had run out, which meant
       * whether a card carried evidence depended on where the reader happened
       * to be standing.
       *
       * `PricePane` fetches ONE symbol, which is 260 rows: comfortably inside
       * the cap, so it is a single request with no paging at all. The cap only
       * ever bit because the query was batched. `FeedSlot` keeps about five
       * cards mounted, so this is about five independent, individually cached
       * requests at any scroll depth.
       *
       * Only the SYMBOL is resolved synchronously here — an unresolved or
       * placeholder symbol gets no pane, because there is no honest statement
       * to make about it. The other three states (loading, drawable,
       * resolved-but-uncached) are the pane's own business.
       */
      const resolved = priceIdentity(symbol, () => undefined)
      if (!resolved.symbol) return null
      // Price history is stored under what the provider serves, which for a
      // renamed instrument is not what the holdings file called it.
      const traded = tradedSymbolOf(resolved.symbol)
      const bands = opts?.bands ?? []
      const markers = opts?.markers ?? []
      return {
        id: 'price',
        label: 'Price',
        content: (
          <PricePane
            symbol={traded}
            bands={bands}
            markers={markers}
            compareTo={opts?.compareTo}
            directionNeutral={opts?.directionNeutral}
            initialRange={opts?.initialRange}
            onExpand={(series: PricePoint[], activeRange) => setFsChart({
              initialRange: activeRange,
              symbol: traded,
              companyName: assetBySymbol.get(traded)?.companyName ?? null,
              series, bands, markers,
            })}
          />
        ),
      }
    },
    [tradedSymbolOf, assetBySymbol],
  )

  /**
   * A verdict pane, for the many cards whose only other affordance is "Open".
   *
   * The feed's problem was never that its findings were wrong, it was that most
   * of them could only be read. A card with nothing to do on it is a card people
   * learn to swipe past, and once that habit forms it applies to the cards that
   * DO matter. So every kind that can carry a proposition gets one response
   * control, and the response is recorded as a note against the name rather
   * than as a hidden vote: the desk has to be able to find it later, and an
   * opinion nobody can read is not worth collecting.
   */
  /**
   * The optional next step after a judgment, or nothing.
   *
   * ── The deduplication rule ────────────────────────────────────────────────
   *
   * Suppressed when the follow-on is the SAME action the card's own primary
   * button already offers. On a no-target card the primary is "Set a target"
   * and the `price_target` judgment's follow-on is also `set_target` — two
   * identical buttons about 150px apart, one of which is permanently visible in
   * a sticky bar. The inline one adds nothing there.
   *
   * It is a comparison of action IDS, not labels, so a rewording cannot quietly
   * defeat it. Where the actions differ — `cases_outdated` offering the case
   * editor on a card whose primary is the target editor — both render, because
   * they genuinely go to different places.
   *
   * Returns null for anything unroutable, which is the same guard Phase 4 uses:
   * a follow-on with no destination is a dead-end button, and the answer is not
   * to render it.
   */
  const resolveNextFor = useCallback(
    (card: SignalCard) => (o: VerdictOption) => {
      const id = o.nextAction?.id
      if (!id) return null
      // Feed feedback never produces an investment-workflow CTA. Saying "this
      // story is not relevant to me" must not open a thesis editor.
      if (o.intent === 'feed_quality') return null
      if (id === card.actions.primary.id) return null

      const target = resolveFeedAction(id as FeedActionKey, {
        assetId: card.entity.kind === 'asset' ? card.entity.id : null,
        symbol: card.entity.ticker ?? null,
        name: card.entity.name,
      })
      if (!target) return null
      return { label: o.nextAction!.label, run: () => onNavigate?.(target) }
    },
    [onNavigate],
  )

  /**
   * The response module, for every family that routes through it.
   *
   * ── The ordering this exists to fix ─────────────────────────────────────
   *
   * `externalCommit` was introduced opt-in — "every existing caller is
   * untouched" — and three families opted in while the rest kept a commit
   * button inside the pane. `SignalCardView` always renders the supporting
   * description and the sticky action bar beneath the band, so an in-pane
   * commit can never be the bottom-most control: the reader met "choose,
   * explain, submit", then a sentence about the issue, then `Actions | Set a
   * target`. Two completion-shaped layers for one completion, with the submit
   * in the middle of the tile.
   *
   * The footer is the only place a commit can be genuinely last, so the footer
   * is where it goes. The bar keeps what it is good at — the options, the
   * tone, the consequence line — and the card's `primaryOverride` becomes
   * `Submit response` the moment something is selected.
   *
   * The reader learns one gesture, and it is the same gesture on every card.
   */
  const verdictPane = useCallback(
    (card: SignalCard, question: string, options: VerdictOption[]) => ({
      id: 'verdict',
      label: 'Respond',
      content: (
        <VerdictBar
          question={question}
          options={options}
          // The card's own prompt already asked this, higher up and in a style
          // a reader meets first.
          hideQuestion={card.prompt === question}
          resolveNext={resolveNextFor(card)}
          externalCommit
          onPick={o => setIdeaJudgment(
            o ? { cardId: card.id, option: o, note: '' } : null,
          )}
          onCommentaryChange={note => setIdeaJudgment(
            prev => (prev && prev.cardId === card.id ? { ...prev, note } : prev),
          )}
          /* Retained for the default path; unused while `externalCommit` is
             set, and kept so the bar is still usable without a footer. */
          onRespond={o => applyVerdict(card, question, o)}
        />
      ),
    }),
    [applyVerdict, resolveNextFor],
  )

  /**
   * The footer's commit, for a card whose response pane is on screen.
   *
   * One helper rather than the same six lines beside every `renderCard`: the
   * override is a property of "this card is being answered", not of the family
   * asking the question.
   */
  const verdictOverride = useCallback(
    (
      card: SignalCard | null,
      question: string,
      activePane: string | undefined,
      after?: (option: VerdictOption) => void,
    ) =>
      card
        && activePane === 'verdict'
        && ideaJudgment?.cardId === card.id
        ? {
            id: 'submit_response',
            label: ideaJudgmentSaving ? 'Saving…' : 'Submit response',
            disabled: ideaJudgmentSaving,
            run: () => void submitIdeaJudgment(card, question, after),
          }
        : null,
    [ideaJudgment, ideaJudgmentSaving, submitIdeaJudgment],
  )

  /**
   * The pane-change handler every footer-backed family needs.
   *
   * The override only fires while the reader is ON the response page, so the
   * card has to report which page that is. One closure rather than the same
   * three lines beside every `renderCard`.
   */
  const trackPane = useCallback(
    (cardId: string) => (paneId: string) =>
      setIdeaActivePane(prev => ({ ...prev, [cardId]: paneId })),
    [],
  )

  /**
   * The response module's wiring, for a card that commits in its footer.
   *
   * Returns the three props `VerdictBar` needs in `externalCommit` mode, so a
   * family supplies its question and its options and nothing else. Placement,
   * ordering and the commit are not theirs to decide — that was the drift this
   * convergence removed.
   */
  const verdictWiring = useCallback(
    (cardId: string) => ({
      externalCommit: true as const,
      onPick: (o: VerdictOption | null) => setIdeaJudgment(
        o ? { cardId, option: o, note: '' } : null,
      ),
      onCommentaryChange: (note: string) => setIdeaJudgment(
        prev => (prev && prev.cardId === cardId ? { ...prev, note } : prev),
      ),
    }),
    [],
  )

  /**
   * One wrapper for every migrated kind.
   *
   * All seven kinds now render through SignalCardView, so the eyebrow, severity
   * dot, claim/metric split, overflow menu, show-more control, one-screen
   * constraint and action grammar are defined once. A card that suppresses
   * renders nothing rather than falling back to a legacy tile — a suppression
   * is a decision, not a rendering failure, and gate() has already logged it
   * with its reason.
   */
  const renderCard = (
    result: ReturnType<typeof buildInsightCard>,
    /**
     * The feed entry this card was built from.
     *
     * Threaded explicitly rather than read from a render-scoped variable
     * because one call site is deferred — the lens branch hands `renderCard`
     * to a child as a `render` callback, which runs after `renderEntry` has
     * returned. A lexical parameter is correct in both regimes; anything
     * ambient is correct only in one.
     *
     * Needed because the pill filters by FAMILY, and family is a property of
     * the entry: the capital stamp and the research framing live there, and
     * the built card cannot recover either.
     */
    entry: any,
    trackAs: string,
    assetId: string | null,
    /**
     * Everything interactive, as ONE carousel.
     *
     * Replaces the old `evidence` + `detail` pair. Two regions meant the lower
     * one carried `flex-1` and was therefore the first to give up space, so the
     * controls under the question were what got clipped when a card ran out of
     * room. The chart, the editor and the response all page together now.
     *
     * Empty is fine: most kinds have nothing to chart and the band collapses
     * rather than leaving a gap.
     */
    panes: { id: string; label: string; content: React.ReactNode }[] = [],
    /**
     * Contextual footer wiring, for the kinds whose panes own the decision.
     *
     * Optional and absent on fifteen of the sixteen: a card whose footer is the
     * same wherever you are on it passes nothing and behaves exactly as before.
     * See `SignalCardView.primaryOverride`.
     */
    shell?: {
      onPaneChange?: (paneId: string) => void
      /** Scroll the carousel to a pane. See `SignalCardView.focusPaneId`. */
      focusPaneId?: string | null
      primaryOverride?: { id: string; label: string; disabled?: boolean; run?: () => void } | null
      /**
       * What to do with an action the card surface does not handle itself.
       *
       * ── Why this had to become a parameter ────────────────────────────────
       *
       * It was hard-coded to `() => {}` for every kind that renders through
       * here, on the reasoning that these cards' actions all resolve through
       * `resolveFeedAction`. They do not. An action id that is neither
       * routable nor `capture` lands in `onPrimary`, and a no-op there is
       * indistinguishable — to the reader — from a button that is broken.
       *
       * Attention cards are the case in point: their primary reached this and
       * stopped. Every other branch that needed a handler had already left
       * `renderCard` and built its own `SignalCardSection`, which is how a
       * missing parameter came to look like a settled decision.
       */
      onPrimary?: (card: SignalCard, actionId: string) => void
    },
  ) => {
    if (!result.ok) return null
    const card = result.card
    /**
     * No disposition gate here. There is exactly one, and it is upstream.
     *
     * ── The defect this removes ─────────────────────────────────────────────
     *
     * This used to call `isDisposedOf`, which applies `DISPOSITION_DAYS` —
     * 90 days for a settled answer. The feed's OTHER suppression rule,
     * `priorityFor`, applies `judgment-policy`'s per-key window, which is 30
     * for most confirmations. Two rules over one store, and between day 30 and
     * day 90 they disagreed: the ranking admitted the card, `FeedSlot` mounted
     * a slot for it, and this returned null — so the reader got a blank screen
     * in a snap feed with no way to tell it from a card that failed to render.
     *
     * The gate belongs where the entry is chosen, not where it is drawn, and
     * `rankFeed` already drops `priority.suppressed`. Every card type reaches
     * the feed through `rankInputFor`, including the direct-render branches
     * below, so a new type cannot bypass it without also failing to be ranked.
     */
    return (
      <div key={card.id} className="h-full w-full" ref={track({ assetId, kind: trackAs })}>
        <SignalCardSection
          onFilterKind={pillFilterFor(entry)}
          card={card}
          panes={panes}
          onPaneChange={shell?.onPaneChange}
          focusPaneId={shell?.focusPaneId ?? null}
          primaryOverride={shell?.primaryOverride ?? null}
          onOpenAsset={openAsset}
          onOpenPortfolio={openPortfolio}
          onFeedAction={handleFeedAction}
          onOpenResearch={(target, symbol) => setResearchReader({ target, symbol })}
          onFeedback={applyFeedback}
          onCapture={setCaptureCtx}
          onSnooze={c => triageCard(c, 'snooze')}
          onDismiss={c => triageCard(c, 'dismiss')}
          onPrimary={shell?.onPrimary ?? (() => {})}
          /**
           * Tapping the pill shows THIS tile type, and keeps this tile.
           *
           * The entry, not `card.type` and not `trackAs`. `familyOf` reads the
           * capital stamp and the research framing off the entry, which is what
           * separates a held framework break from an unheld case-vs-price and
           * the five research framings from one another. `card.type` collapses
           * each of those pairs, and `trackAs` — the hook that produced the row
           * — collapses all of them into a category.
           *
           * `toggleTileFamily` also records the anchor, because "filter to this
           * type" and "stay on this tile" are one gesture.
           */
        />
      </div>
    )
  }

  /**
   * What the first coherent feed actually depends on.
   *
   * ── The bug this fixes ────────────────────────────────────────────────────
   *
   * The gate covered five sources — ideas, attention, signals, insights, pair
   * info — and the feed composes from ten. The five it missed include the two
   * that produce the highest-ranked cards in the product: `usePortfolioLenses`
   * (targets hit, targets expired, positions with no target) and
   * `useScenarioCards` (a price outside its own ladder). Both are tier 0 or 1.
   *
   * So the first paint happened with only the low-tier sources in hand, showed
   * whatever led those, and then a scenario gap landed and took the lead. The
   * reader saw one tile replaced by another and concluded — reasonably — that
   * the ranking had changed its mind. Nothing had; the feed had simply been
   * committed before it was composed.
   *
   * ── Critical versus enrichment ────────────────────────────────────────────
   *
   * CRITICAL means the input can change which cards exist, what tier they are,
   * or which one leads. Everything below is critical on that test, and all of
   * it now gates the first commit.
   *
   * ENRICHMENT means the input only adds decoration to a card that already
   * exists and already knows its rank. `usePriceHistory` is the clear case: a
   * missing sparkline collapses an evidence band, and no card's eligibility,
   * tier, score or order depends on it. It must NOT gate — waiting on it would
   * hold a correct feed behind a picture, and it is also the slowest input.
   *
   * `useMarketNews` and the market templates are the interesting middle. They
   * produce real cards, so they are critical for COMPLETENESS — but they are
   * tier 4, they can never lead, and they are the slowest of the content
   * sources. Gating on them would trade a stable first card for a slower one
   * and gain nothing: a news card appearing late changes nothing above it.
   */
  if (composing) {
    return (
      // The branded mark, not a border-radius with a spinning edge.
      //
      // `TesseractLoader` already exists and already runs at app boot, so this
      // is the same motion the reader has just seen rather than a second
      // loading vocabulary. Reused rather than rebuilt.
      //
      // No artificial minimum display time. The brief allows one to avoid a
      // single-frame flash, and it is not needed here: the gate now waits on
      // seven sources including the portfolio lenses, so a cold feed is never
      // ready inside a frame. Adding a floor would only make a warm feed slower.
      // Anchored to the viewport, not to the feed area.
      // Centred in its own box it sat below the header — so the mark stepped
      // down the screen as the boot element handed over to it, midway through
      // one wait. `LOADER_ANCHOR` is the same fixed centre the pre-JS element
      // uses, so nothing moves. See PageLoader.
      <div className={LOADER_ANCHOR} data-testid="feed-loader">
        <TesseractLoader size={96} compact text="Curating your feed…" />
      </div>
    )
  }

  if (!visibleItems.length && !attentionItems.length) {
    // The cold-start case, and the one that matters most on a phone.
    //
    // A brand-new reader's feed is empty *precisely because* they have not told
    // Tesseract what they follow — so this branch is exactly where the question
    // belongs. Found in real authenticated testing: the prompt was mounted
    // above the snap scroller further down, which this early return never
    // reaches, so a new mobile user saw "Nothing in your feed yet" and had no
    // way to fix it without opening a laptop. That is the one thing the mobile
    // brief said must not be true.
    //
    // An empty state that explains the emptiness and does nothing about it is a
    // dead end; this one offers the action that fills it.
    return (
      <div className="h-full overflow-y-auto px-4 [padding-top:calc(1rem+env(safe-area-inset-top))]">
        <FirstSessionCoveragePrompt variant="sheet" />
        <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
          <Lightbulb className="h-10 w-10 mx-auto mb-3 text-amber-400" />
          <p className="text-sm font-medium text-gray-700 dark:text-gray-200">Nothing in your feed yet</p>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Ideas, thoughts and thesis updates from your team will appear here.
          </p>
        </div>
      </div>
    )
  }

  /**
   * A scenario card, as a function rather than as its own render block.
   *
   * These used to render in a `.map` above the feed, which meant they were
   * unconditionally first: a gap on a 0.4% watchlist name preceded a 12%
   * position below its bear case, and no ranking could reach them because
   * they were never in the pool. They are ordinary feed entries now, and
   * this is the same JSX moved rather than rewritten.
   */
  /**
   * The scenario tile — Case vs Price, and Framework break when a book is
   * behind it.
   *
   * Takes the ENTRY as well as the card. It used to take only the card, so it
   * had nothing to give `pillFilterFor` and its `SignalCardSection` shipped no
   * `onFilterKind` at all: tapping the Case vs Price pill did nothing, on the
   * one family whose exact filtering already worked everywhere else.
   */
  const renderScenarioCard = (card: any, entry: any) => {
    /**
     * Containment, and explicitly not the fix.
     *
     * The invariant is upstream: `adoptTile` now declares its return type, so
     * this cannot be handed a hole by the seam again. This guard is here
     * because a feed of forty tiles should not go blank when one of them is
     * malformed, and until `FeedSlot` has a boundary of its own the cheapest
     * containment is for a renderer to decline a card it cannot draw.
     *
     * An empty slot, not a dropped entry: the slot keeps its height and its
     * snap point, so the reader gets a gap rather than a feed that reshuffles
     * around a missing item.
     */
    if (!card?.entity || !card?.evidence?.data) return null
    const symbol = String(card.entity?.ticker ?? card.entity?.name ?? '')
    const assetId = String(card.entity?.assetId ?? card.entity?.id ?? '')
    const price = card.evidence.data.price
    const cases = card.evidence.data.cases as any[]
    const expected = card.evidence.data.expected

    /**
     * One derivation, used by the chart band and by nothing else.
     *
     * `hasProbabilities` is gone with the two panes it gated. `Conviction` and
     * `Reweight` rendered only for a ladder carrying a usable distribution, so
     * the card's PANE COUNT changed with the data — four panes on one name and
     * six on the next, with the two extra pages sitting between the decision
     * and its evidence. Everything they showed is on the Cases pane, beside the
     * case each number belongs to, and `Review cases` opens the editor that
     * changes any of it.
     */
    const scenarioState = deriveScenarioState(price, cases)

    /**
     * The tape, with ONE reference line: the boundary the signal is about.
     *
     * ── What was evaluated and rejected ─────────────────────────────────────
     *
     * Drawing the 52-week high and low here as well. They would be two more
     * horizontal rules on a chart whose SERIES IS the last year of closes — the
     * highest point of the line already is the 52-week high, so the rule would
     * label a coordinate the reader can see. On the ladder the same two numbers
     * carry real information, because that axis has no history on it at all.
     *
     * Drawing every case was rejected for the reason the comment below already
     * gives: a `below_all` card pins two or three off-scale and stacks their
     * labels in one corner.
     *
     * What DID change is `compareTo`. The pane leads with the window return by
     * default — "up 12% since May" — which is a fact about the chart. The
     * decision figure on this card is the distance to the case the price broke
     * through, and naming the band makes the pane lead with that instead.
     */
    /**
     * The reference line is the reason the card exists.
     *
     * This was `above_all ? highest : lowest`, so everything that was not a
     * breach of the top fell through to the BEAR case. On DASH — priced at its
     * expected value — the chart drew Bear $180 while the headline and the
     * hero were both telling the reader the number that matters is the
     * probability-weighted $244. The pane answered a question the card was not
     * asking.
     *
     * Now each state names its own boundary:
     *   above_all   the highest case, which the price has passed
     *   below_all   the lowest case, likewise
     *   at_expected the expected value itself — the claim IS the agreement
     *   otherwise   the nearer boundary, which is the one in play
     *
     * A case the reader explicitly taps still overrides this; the default only
     * decides what is drawn before they choose.
     */
    const reference: { label: string; price: number } | null = (() => {
      const pos = scenarioState?.position
      if (pos === 'above_all' && scenarioState?.highest) return scenarioState.highest
      if (pos === 'below_all' && scenarioState?.lowest) return scenarioState.lowest
      const ev = scenarioState?.expectedValue
      if (ev != null && Number.isFinite(ev)) return { label: 'Expected', price: ev }
      // Inside the range with no expectation: the nearer end is the live one.
      const lo = scenarioState?.lowest
      const hi = scenarioState?.highest
      if (lo && hi && Number.isFinite(price)) {
        return Math.abs(price - lo.price) <= Math.abs(hi.price - price) ? lo : hi
      }
      return lo ?? hi ?? null
    })()
    const breached = reference
    const priced = pricePane(card.entity.ticker, {
      bands: breached
        ? [{ label: breached.label, price: breached.price, kind: 'case' as const }]
        : [],
      /**
       * No `compareTo`.
       *
       * It named the breached case, so the chart header printed
       * `-32.4% to bull` — the distance to a CASE, beside a price, on a card
       * whose hero metric is already `+48% above your highest case of $180` in
       * 32px. Two different measurements in the same weight, and it truncated
       * to `-32.4% t…` at 390px because the row also carries a ticker, a
       * price, an expand control and six range chips.
       *
       * The header shows the window return instead. The breached case is still
       * in `bands` above, so it is still DRAWN on the plot as a labelled rule
       * at its own price — which is where a case belongs on a chart.
       */
    })

    return (
      <ScenarioGapPanes
        key={card.id}
        /* The card's own prompt, so the question the reader met above the band
           is the question the radiogroup is labelled by. */
        question={card.prompt ?? 'Has the investment view changed?'}
        ladderPane={(
          <ScenarioLadderPane
            symbol={symbol}
            price={price}
            cases={cases}
            expected={expected}
            // The ladder's age, under the axis it describes. It was the tail of
            // the card's body until the two-line clamp started eating it.
            statedOn={card.evidence.data.statedOn ?? null}
          />
        )}
        pricePane={priced ? priced.content : null}
        casesPane={(
          <ScenarioCaseDetail
            price={price}
            cases={cases}
            expected={expected}
            // The same editor "Review cases" opens. Probabilities are a field
            // on a case, so there is nowhere else for this to go and no new
            // workflow to invent.
            blockedBy={scenarioState?.expectedBlockedBy ?? null}
            onAddProbabilities={() => setTargetSheet({ assetId, symbol, price: price ?? null })}
          />
        )}
        /**
         * The existing judgment path, unchanged.
         *
         * `applyVerdict` is the same function every other card's response calls:
         * it records the disposition locally, writes the `record_judgment` audit
         * row where the entity is a real asset, and lands the option's
         * first-person note plus the reader's own words as a private quick
         * thought. Nothing about the write moved — only the control that
         * collects the answer.
         */
        onSubmit={(choice, note) => {
          const option = scenarioReviewOptions(symbol).find(o => o.key === choice.key)
          if (!option) return Promise.resolve(false)
          return applyVerdict(
            card,
            card.prompt ?? 'Has the investment view changed?',
            option,
            note || undefined,
          )
        }}
      >
        {({ panes, onPaneChange, primaryOverride }) => (
          <SignalCardSection
            onFilterKind={pillFilterFor(entry)}
            card={card}
            panes={panes}
            onPaneChange={onPaneChange}
            primaryOverride={primaryOverride}
            onOpenAsset={openAsset}
            onOpenPortfolio={openPortfolio}
            onFeedAction={handleFeedAction}
            onFeedback={applyFeedback}
            onCapture={setCaptureCtx}
            onSnooze={c => triageCard(c, 'snooze')}
            onDismiss={c => triageCard(c, 'dismiss')}
            /* Nothing unrouted reaches here: the primary is `open_cases`, which
               `resolveFeedAction` resolves, and `capture` is handled by the
               section. `submit_response` never arrives — it carries its own
               `run`, which `SignalCardView` calls instead of dispatching. */
            onPrimary={() => {}}
          />
        )}
      </ScenarioGapPanes>
    )
  }

  /**
   * One feed entry, rendered.
   *
   * Extracted from the map so Explore can reuse it. A tile there opens the
   * SAME rich card Curate would show rather than a second detail surface —
   * one renderer, so the two modes cannot drift into disagreeing about what a
   * scenario gap looks like.
   */
  const renderEntry = (entry: any) => {
          // Ranked in with everything else now, rather than rendered in its own
          // block above the feed. The JSX is unchanged; only its position in the
          // list is decided differently.
          // Seam 1 of 4. Off, `adoptTile` is the identity function.
          // The ENTRY travels alongside the adopted card because the pill needs
          // a family to resolve and the card alone carries none.
          if (entry.kind === 'scenario') {
            /**
             * A scenario entry with no card is a malformed candidate.
             *
             * `scenarioEntries` maps the producer's array straight onto entries,
             * so a null in it arrives here as an entry with nothing to render.
             * That is not an adoption question and the seam is not asked one:
             * the renderer declines and the slot stays empty, keeping its height
             * and its snap point.
             */
            const scenarioCard = entry.card ? adoptTile(entry.card).card : null
            return renderScenarioCard(scenarioCard, entry)
          }

          if (entry.kind === 'attention') {
            const a = entry.attention
            const linked = a.context?.asset_id ? attentionAssets?.[a.context.asset_id] : null
            const target = attentionTarget(a)

            // Trade-queue-backed attention items are recommendations. Matched
            // by source_id so the card holds its place in the interleave
            // instead of jumping to the top of the feed.
            const asRecommendation = a.source_type === 'trade_queue_item' && a.source_id
              ? recommendationBySource.get(a.source_id)
              : undefined
            if (asRecommendation) {
              return (
                                <div
                  key={a.attention_id}
                  // h-full, or the SignalCardSection inside collapses to content
                  // height: `h-full` resolves against the PARENT, and a bare
                  // wrapper div has none. That is why the market card rendered at
                  // half a screen while the scenario cards — which render the
                  // section directly, with no wrapper — filled it.
                  className="h-full w-full" ref={track({ assetId: a.context?.asset_id ?? null, kind: 'attention' })}>
                  <SignalCardSection
                    onFilterKind={pillFilterFor(entry)}
                    /**
                     * Approve and Decline are not offered here, because this
                     * surface cannot do either.
                     *
                     * ── Two opposite buttons, one behaviour ────────────────
                     *
                     * The builder declares `approve` as the primary and
                     * `reject` as the quick action, and says why: "a
                     * recommendation you cannot answer from the feed is a
                     * notification, not a card". True — and mobile was not
                     * answering it. Neither id is a `FeedActionKey`, so both
                     * fell through `SignalCardSection` into this call site's
                     * `onPrimary`, which ignores the action id entirely and
                     * runs `markRead` + navigate. So pressing Approve and
                     * pressing Decline produced the same result, on the one
                     * card in the feed where the two are the whole point, and
                     * the reader had no way to see that.
                     *
                     * A button that says Approve must approve. The mutations
                     * exist — `useAttention` exposes `approveTradeIdea` and
                     * `rejectTradeIdea`, and three desktop surfaces call them
                     * — but wiring them here would give a phone the authority
                     * to commit a trade-queue decision, which is a product
                     * call and not a rendering one. Until it is taken, the bar
                     * says what this surface actually does.
                     *
                     * Nothing is lost that was working: the sizing bars, the
                     * rationale and the route to the decision are all still
                     * here, and the route is now the only thing claiming to be
                     * one.
                     */
                    card={{
                      ...asRecommendation.card,
                      actions: {
                        ...asRecommendation.card.actions,
                        primary: {
                          id: 'open_item',
                          label: 'Open decision',
                          inline: false,
                        },
                        quick: [{ id: 'capture', label: 'Capture', inline: true }],
                      },
                    }}
                    // What it holds against what is being asked for. The card
                    // states the proposed weight as a number; the bars put it
                    // beside the current one, which is the comparison the
                    // reader is making in their head either way.
                    //
                    // Only when both exist. `currentWeightPct` is null when the
                    // name is new to the book — a real and different case, and
                    // charting it as a bar of zero would say "we hold none of
                    // it" when the truth is "we could not look it up".
                    /**
                     * One carousel: the sizing bars and the rationale.
                     *
                     * The rationale is the one thing the decision turns on, and
                     * it sat in the lower region — the one that collapses when
                     * a card runs out of room, behind a "Read the full
                     * rationale" toggle that no longer exists.
                     */
                    panes={[
                      ...(asRecommendation.input.proposedWeightPct != null &&
                          asRecommendation.input.currentWeightPct != null ? [{
                        id: 'weights',
                        label: 'Sizing',
                        content: (
                            <WeightBars
                              baselineIndex={0}
                              rows={[
                                {
                                  label: 'Current',
                                  weightPct: asRecommendation.input.currentWeightPct,
                                  tone: 'subject',
                                  note: asRecommendation.input.currentWeightAsOf
                                    ? `book ${asRecommendation.input.currentWeightAsOf.slice(0, 10)}`
                                    : undefined,
                                },
                                {
                                  label: 'Proposed',
                                  weightPct: asRecommendation.input.proposedWeightPct,
                                  tone: 'proposed',
                                },
                              ]}
                              unitNote="Tap to see the change asked for"
                            />
                        ),
                      }] : []),
                      ...(asRecommendation.input.rationale ? [{
                        id: 'rationale',
                        label: 'The case',
                        content: (
                          <div className="text-[14px] leading-relaxed text-gray-600 dark:text-gray-300">
                            {asRecommendation.input.recommendedBy && (
                              <p className="mb-2 text-[10px] font-bold uppercase tracking-wide text-gray-400">
                                {asRecommendation.input.recommendedBy}’s case
                              </p>
                            )}
                            {/* Clamped, because a pane is a box: the full text
                                is a tap away in the commentary drawer. */}
                            <p className="line-clamp-6">{asRecommendation.input.rationale}</p>
                          </div>
                        ),
                      }] : []),
                    ]}
                    onOpenAsset={openAsset}
                    onOpenPortfolio={openPortfolio}
                    onFeedAction={handleFeedAction}
                    onFeedback={applyFeedback}
                    onCapture={setCaptureCtx}
                    // The queue's own resolution AND the feed's memory of it.
                    // `snoozeFor`/`acknowledge` settle the attention row on the
                    // server; the triage write is what stops the card returning
                    // in this feed, and every other card type gets it too.
                    onSnooze={c => { snoozeFor(a.attention_id, 24); triageCard(c, 'snooze') }}
                    onDismiss={c => { acknowledge(a.attention_id); triageCard(c, 'dismiss') }}
                    onPrimary={() => { markRead(a.attention_id); if (target) onNavigate?.(target) }}
                  />
                </div>
              )
            }

            /**
             * The two thinnest cards in the feed, given something to work with.
             *
             * "Needs review" and "Overdue" were a title, a clause and two
             * buttons — the only kinds left with an empty evidence band AND an
             * empty detail slot, which is why they read as notifications that
             * had wandered into a feed.
             *
             * The tape is the missing context. A decision waiting on somebody
             * is a decision about a name, and "what has it done since this was
             * raised" is the first thing anybody asks. The raise date goes on
             * the axis as a marker rather than into the prose, so the reader
             * sees the gap between the ask and now rather than computing it.
             */
            const attnRaw = buildAttentionCard(a as any, linked ? {
              id: linked.id, symbol: linked.symbol,
              companyName: (linked as any).company_name ?? null,
            } : null)
            /**
             * Seam 4 of 4: the coverage producer, adopted where it is built.
             *
             * Keyed on the reason code, which is what names the situation —
             * `source_type` is shared with the earnings collector and
             * `attention_type` is the routing hint that made these tiles read
             * "Overdue". Every other attention row is handed straight back.
             */
            /**
             * Adopted only where the name resolved.
             *
             * The engine's actions land on the asset — update the thesis, read
             * the research, open the name — and `buildAttentionCard` gives the
             * card a PROJECT entity when the lookup misses, which those keys
             * cannot route from. An unlinked coverage row keeps production's
             * card, whose primary is the honest generic one.
             */
            const isCoverageStale = (a as any).reason_code === 'coverage_neglected' && !!linked
            /**
             * Work with a date on it, whether or not it names an asset.
             *
             * No `linked` requirement, unlike coverage: the engine's actions for
             * this family are `open_item` and `capture`, and both work on a row
             * with no ticker. The adapter declines a row with no due date, so a
             * generic `action_required` item still renders as it ships.
             */
            const isWorkOverdue = attentionCardType(a as any) === 'project_overdue'
            const attnAdopted = !attnRaw.ok ? null
              : isCoverageStale ? adoptTile(attnRaw.card, { coverage: a as any })
              : isWorkOverdue ? adoptTile(attnRaw.card, { overdue: a as any })
              : null
            const attnBuilt: typeof attnRaw =
              attnAdopted ? { ok: true, card: attnAdopted.card } : attnRaw
            /**
             * The clock, where the resolver asked for one.
             *
             * This is the pane the price chart used to occupy. It is not a
             * coverage component: `planPane` renders whatever primitive the
             * plan named, through the switch Explore already owns.
             */
            const attnPlanPane = planPane(attnAdopted?.visual ?? null)
            const attnRaisedAt = a.created_at ?? a.last_activity_at ?? null
            /**
             * The tape, except where the resolver has said it is the wrong picture.
             *
             * A coverage finding is a claim about elapsed attention, and the
             * price series has no bearing on it — the engine draws the clock for
             * exactly that reason. Leaving a chart underneath would contradict
             * the picture the card just chose, and manual QA already reported
             * these tiles as "not showing much besides just a price chart".
             *
             * Not gated on the flag, for the same reason the adoption is not:
             * the chip already says Coverage gap for every reader, and a price
             * series underneath it is the picture the resolver rejected.
             */
            /**
             * The tape, unless the engine took this row on.
             *
             * General rather than per-family, and keyed on the ADOPTION rather
             * than on whether a picture came out of it. Once the engine owns a
             * card it owns its evidence: a coverage clock and an overdue
             * deadline both say the price is not why the reader is here, and a
             * claim that resolved to no picture at all is saying the same thing
             * more strongly. A declined row keeps production's pane untouched.
             */
            const attnPrice = attnAdopted?.adopted ? null : pricePane(linked?.symbol, {
              markers: attnRaisedAt
                ? [{ date: attnRaisedAt, label: 'Raised', kind: 'event' as const }]
                : [],
            })
            const isDecision = a.attention_type === 'decision_required'
            /**
             * Named once, so the footer submits against the question the pane
             * asked rather than a second copy of the string.
             */
            const attentionQuestion = isDecision
              ? 'What is your answer?'
              : 'Where does this stand?'
            /**
             * What answering an attention row does BESIDES recording a
             * judgment.
             *
             * The attention engine keeps its own record, and a card the reader
             * has answered should not still be waiting on them there. Moving
             * the commit into the footer without carrying this would have
             * cleared the feed and left the queue — so it travels with the
             * commit rather than being left behind in the pane.
             */
            const attentionAfterCommit = (o: VerdictOption) => {
              if (o.disposition === 'settled') acknowledge(a.attention_id)
              if (o.disposition === 'rejected') snoozeFor(a.attention_id, 24 * 7)
            }

            return renderCard(attnBuilt,
entry,
'attention',
a.context?.asset_id ?? null,
[
...(attnPlanPane ? [attnPlanPane] : []),
...(attnPrice ? [attnPrice] : []),
...(attnBuilt.ok ? [{ id: 'verdict', label: 'Respond', content: (
<VerdictBar
                  question={attentionQuestion}
                  /**
                   * The one set where the generic dispositions are a natural
                   * fit rather than a compatibility mapping. A workflow item
                   * genuinely IS done, in progress, deferred or misrouted, and
                   * those map cleanly onto settled / flagged / rejected without
                   * flattening anything an analyst meant.
                   */
                  options={isDecision
                    ? [
                        { key: 'answered', label: 'Answered', tone: 'affirm', disposition: 'settled',
                          note: `${linked?.symbol ?? a.title}: answered outside the feed. Clearing it from my queue.` },
                        { key: 'in_progress', label: 'In progress', tone: 'neutral', disposition: 'flagged',
                          note: `${linked?.symbol ?? a.title}: still working through it.` },
                        { key: 'defer', label: 'Defer', tone: 'neutral', disposition: 'settled',
                          note: `${linked?.symbol ?? a.title}: deferred deliberately, not forgotten.` },
                        { key: 'not_mine', label: 'Not mine', tone: 'negate', disposition: 'rejected',
                          note: `${linked?.symbol ?? a.title}: this decision is not mine to make.` },
                      ]
                    : [
                        { key: 'done', label: 'Done', tone: 'affirm', disposition: 'settled',
                          note: `${linked?.symbol ?? a.title}: handled. Clearing it from my queue.` },
                        { key: 'in_progress', label: 'In progress', tone: 'neutral', disposition: 'flagged',
                          note: `${linked?.symbol ?? a.title}: in progress. Noting where it stands.` },
                        { key: 'defer', label: 'Defer', tone: 'neutral', disposition: 'settled',
                          note: `${linked?.symbol ?? a.title}: deferred deliberately, not forgotten.` },
                        { key: 'not_mine', label: 'Not mine', tone: 'negate', disposition: 'rejected',
                          note: `${linked?.symbol ?? a.title}: this is not mine to action.` },
                      ]}
                  {...verdictWiring(attnBuilt.ok ? attnBuilt.card.id : '')}
                  /* Retained for the default path; unused while
                     `externalCommit` is set. The queue side effects moved to
                     the footer's commit — see `attentionAfterCommit`. */
                  onRespond={o => {
                    applyVerdict(attnBuilt.card, attentionQuestion, o)
                    attentionAfterCommit(o)
                  }}
                />
) }] : []),
],
              {
                /**
                 * The primary takes you to the thing being asked about.
                 *
                 * The identical handler the recommendation branch above
                 * already uses, and the reason it is here is that this branch
                 * had none: the primary fell through `renderCard`'s hard-coded
                 * no-op, so "Resolve" was a control that did nothing on every
                 * workflow card in the feed. The builder now labels it
                 * `Open <SYMBOL>` / `Open item`, which is what this does.
                 *
                 * `markRead` and not `acknowledge`: opening an item is reading
                 * it, not answering it. Answering is the verdict pane above,
                 * which acknowledges or snoozes on the reader's actual choice.
                 */
                onPrimary: () => {
                  markRead(a.attention_id)
                  if (target) onNavigate?.(target)
                },
                onPaneChange: trackPane(attnBuilt.ok ? attnBuilt.card.id : ''),
                primaryOverride: verdictOverride(
                  attnBuilt.ok ? attnBuilt.card : null,
                  attentionQuestion,
                  attnBuilt.ok ? ideaActivePane[attnBuilt.card.id] : undefined,
                  attentionAfterCommit,
                ),
              })
          }

          if (entry.kind === 'lens') {
            const l = entry.lens
            const rawBuilt =
              l.type === 'conviction' ? buildConvictionCard(l.gap)
              : l.type === 'crowded'  ? buildCrowdingCard(l.name)
              : l.type === 'breach'   ? buildTargetHitCard(l.breach)
              : l.type === 'untargeted' ? buildNoTargetCard(l.position)
              :                         buildStaleTargetCard(l.target)
            /**
             * Seam 2 of 4: one adoption point for the whole lens family.
             *
             * Both target kinds go through here, so the composed situation is
             * resolved once whichever of the two survived. The other three lens
             * kinds are not adopted and `adoptTile` hands them straight back.
             */
            const lensAdopted = rawBuilt.ok && (l.type === 'breach' || l.type === 'stale')
              ? adoptTile(
                  rawBuilt.card,
                  l.type === 'breach' ? { breach: l.breach } : { stale: l.target },
                )
              : null
            const built: typeof rawBuilt =
              lensAdopted ? { ok: true, card: lensAdopted.card } : rawBuilt
            /**
             * The plan's picture, ahead of the tape.
             *
             * Target Hit resolves to `target_compare` — one level and the price
             * that passed it, which is the whole of "where is the price
             * relative to the target that was reached". The chart still follows
             * it in the carousel, carrying the path and the target band, which
             * is the context rather than the claim.
             *
             * Target Expired renders through its own component below and never
             * reaches this list, so `stale` resolves a plan and uses none of it
             * here. That is deliberate: this stage adopts Target Hit.
             */
            const lensPlanPane = planPane(lensAdopted?.visual ?? null)
            const assetId =
              l.type === 'conviction' ? l.gap.assetId
              : l.type === 'crowded'  ? l.name.assetId
              : l.type === 'breach'   ? l.breach.assetId
              : l.type === 'untargeted' ? l.position.assetId
              :                         l.target.assetId
            const symbol =
              l.type === 'conviction' ? l.gap.symbol
              : l.type === 'crowded'  ? l.name.symbol
              : l.type === 'breach'   ? l.breach.symbol
              : l.type === 'untargeted' ? l.position.symbol
              :                         l.target.symbol

            /**
             * The expired-target card builds its own panes, in its own component.
             *
             * ── Why this one kind leaves the shared branch ──────────────────
             *
             * Every number on it has to come from ONE price, and a price is a
             * fetch. Assembled inline like the others, the chart pane fetched
             * closes while the editor beside it used the holdings mark the lens
             * carried down — the $348.06 / $142.80 split, both labelled
             * "current". A hook cannot live in a `.map` over a variable-length
             * list, so the card that needs one becomes a component.
             *
             * It still renders through `renderCard`, so dwell tracking,
             * dispositions, capture routing, feedback and navigation are the
             * shared ones rather than a second copy.
             */
            if (l.type === 'stale' && built.ok) {
              const s = l.target
              const traded = tradedSymbolOf(s.symbol)
              // Already adopted above, with the whole lens family.
              const staleCard = built.card
              /**
               * One commit path: MUTATE, then judge, then resolve.
               *
               * The order is the whole correctness argument. The previous
               * version recorded the judgment when the reader picked an answer
               * and opened the editor afterwards — so choosing "Keep target"
               * wrote a `settled` disposition, which suppresses the card for
               * ninety days, BEFORE any horizon existed. Backing out of the
               * picker hid a still-expired view until November.
               *
               * Now nothing is written until a mutation has actually landed.
               * A failed or cancelled flow leaves the target, the horizon, the
               * judgment log and the signal exactly as they were.
               */
              const commit = async (r: any): Promise<boolean> => {
                // The two editing flows write the target; the other two do not.
                if (r.value) {
                  const ok = await saveAnalystTarget(s.assetId, r.value.target, r.value.horizon)
                  if (!ok) return false
                }
                const option = targetReviewOptions(s.symbol).find((o: any) => o.key === r.choice.key)
                if (!option) return false
                // The reader's own words ride WITH the judgment rather than
                // becoming a second, separate record of the same decision.
                return applyVerdict(staleCard, 'What should happen to this target?', option, r.note || undefined)
              }
              return (
                <TargetExpiredCard
                  key={staleCard.id}
                  card={staleCard}
                  stale={s}
                  tradedSymbol={traded}
                  onCommit={commit}
                  /* Opening the ladder is not resolving anything. The sheet
                     carries the pending resolution and commits on save. */
                  onOpenCases={r => setTargetSheet({
                    assetId: s.assetId, symbol: s.symbol, price: null,
                    pending: { commit, resolution: r },
                  })}
                  onExpandChart={(series, bands, markers) => setFsChart({
                    symbol: traded,
                    companyName: assetBySymbol.get(traded)?.companyName ?? null,
                    series, bands, markers,
                  })}
                  render={(panes, shell) => renderCard(built, entry, 'lens', assetId, panes, shell)}
                />
              )
            }

            /**
             * The spread behind the claim.
             *
             * Crowding says "six books hold it" and the number alone cannot
             * distinguish five token positions beside one real bet from six
             * books expressing the same view. The bars are that distinction.
             *
             * The other three lens kinds get the price pane when there is a
             * series: a target reached and a view gone stale are both claims
             * about where the tape went, and neither card could show it.
             */
            const panes: any[] = []

            /**
             * The conviction cohort: every name in this book you rated the
             * same way, with its weight.
             *
             * "High conviction, 0.4% position" invites the answer "so is
             * everything else". If the other five high-conviction names sit at
             * 4%, it is not — and nothing on the card could tell those two
             * apart before. Two or more, because a cohort of one is the
             * subject looking at itself.
             */
            if (l.type === 'conviction' && l.gap.cohort?.length > 1) {
              panes.push({
                id: 'cohort',
                // The label follows the BASIS, not the card's conviction field.
                // A ranking against the whole book captioned "high conviction"
                // would be a different claim than the one being drawn — and
                // today the book path is the only one that ever runs.
                label: l.gap.cohortBasis === 'conviction' && l.gap.conviction
                  ? `${l.gap.conviction} conviction`
                  : 'Book sizes',
                content: (
                  <WeightBars
                    rows={l.gap.cohort.map((c: { symbol: string; weightPct: number }) => ({
                      label: c.symbol,
                      weightPct: c.weightPct,
                      tone: c.symbol === l.gap.symbol ? ('subject' as const) : ('neutral' as const),
                    }))}
                    // The subject is the baseline, so every tap answers
                    // "against THIS position" rather than against the heaviest.
                    baselineIndex={Math.max(
                      l.gap.cohort.findIndex((c: { symbol: string }) => c.symbol === l.gap.symbol), 0)}
                    unitNote={l.gap.cohortBasis === 'conviction'
                      ? `Same stated conviction in ${l.gap.portfolioName}`
                      : `Every position in ${l.gap.portfolioName}`}
                  />
                ),
              })
            }
            if (l.type === 'crowded' && l.name.weightsByPortfolio?.length > 1) {
              panes.push({
                id: 'books',
                label: 'By book',
                content: (
                  <WeightBars
                    rows={l.name.weightsByPortfolio.map((w: { name: string; weightPct: number }, i: number) => ({
                      label: w.name,
                      weightPct: w.weightPct,
                      tone: i === 0 ? ('subject' as const) : ('neutral' as const),
                    }))}
                    unitNote="Weight in each portfolio · tap to compare"
                  />
                ),
              })
            }
            /**
             * The target belongs on the axis, on BOTH cards that are about one.
             *
             * This drew a band only for `breach`. The stale-target card, whose
             * entire claim is "this number has stopped being a view", therefore
             * rendered a bare price line with the number in question nowhere on
             * it — the one card in the feed where the reference line IS the
             * argument. The horizon gets a marker for the same reason: the card
             * says the view outlived its own deadline, so the deadline should be
             * a place on the chart rather than a figure in the prose.
             */
            const priceBands: PriceBand[] =
              l.type === 'breach' ? [{ label: 'Target', price: l.breach.target, kind: 'target' }]
              : []
            // `stale` draws its own band and horizon marker — see
            // `TargetExpiredCard`, which returned above.
            const priceMarkers: PriceMarker[] = []

            if (lensPlanPane) panes.push(lensPlanPane)
            const priced = pricePane(symbol, { bands: priceBands, markers: priceMarkers })
            if (priced) panes.push(priced)

            // The pane ranks, the detail carries the rest — the same split
            // `active-risk-real` uses, and what keeps a card with six books on
            // it from either truncating silently or growing past its screen.
            // A conviction card's claim is that the size and the view disagree.
            // The control that answers it is the same one the active-risk card
            // carries — and deliberately NOT a second copy of the bars above,
            // because within one book value and weight rank identically, so a
            // money view here would be the same chart twice.
            const convictionDetail = l.type === 'conviction'
              ? (
                  <SizeExplorer
                    symbol={l.gap.symbol}
                    currentPct={l.gap.weightPct}
                    /**
                     * The index weight for this name in this book.
                     *
                     * It was hard-coded null, so the oversized card could not
                     * say what the active weight was — on a card whose entire
                     * claim is that a position is too big. The lens reads the
                     * benchmark file now, and returns null only where the
                     * portfolio has none: there "active" genuinely has no
                     * meaning, and the row stays absent rather than reading an
                     * empty table as a zero.
                     */
                    benchmarkPct={l.gap.benchmarkPct}
                    onStage={(proposedPct: number) => setCaptureCtx({
                      assetId: l.gap.assetId,
                      symbol: l.gap.symbol,
                      name: l.gap.companyName ?? l.gap.symbol,
                      kind: 'thought',
                      note: `${l.gap.symbol} at ${proposedPct.toFixed(2)}% instead of ${
                        l.gap.weightPct.toFixed(2)}% in ${l.gap.portfolioName}. Stated conviction ${
                        l.gap.conviction ?? 'not recorded'}. Weights from the holdings snapshot of ${
                        l.gap.asOf.slice(0, 10)}. Recorded from the feed; the position is unchanged.`,
                    })}
                  />
                )
              : undefined

            const lensDetail = l.type === 'crowded' && l.name.weightsByPortfolio?.length > 1
              ? (
                  <WeightBars
                    // Money, not weight — a different fact, not a repeat of the
                    // pane above it. A 25% weight in a small book can be a
                    // fraction of a 4% weight in a large one, and "crowded" is
                    // a claim about the firm's money rather than about any one
                    // book's percentages.
                    unit="usd"
                    rows={l.name.weightsByPortfolio.map(
                      (w: { name: string; weightPct: number; valueUsd: number }) => ({
                        label: w.name, weightPct: w.valueUsd,
                      }))}
                    limit={12}
                    unitNote="Exposure by book · tap to compare"
                  />
                )
              : undefined

            /**
             * The target control, for the cards that still assemble one here.
             *
             * The stale-target branch is gone from this chain: that card's
             * editor is no longer a permanent pane at all — it opens from the
             * REVIEW choice that asks for it, and it needs the card's canonical
             * price, which is why it lives in `TargetExpiredCard`.
             *
             * "Your view has outlived its horizon" and "the price reached your
             * target" both end in the same question: what is the number now?
             * Until this, the only answer either card offered was to leave the
             * feed. The tuner puts the arithmetic in front of the reader and
             * records what they land on, which is the most a feed can honestly
             * do with somebody else's research artifact.
             */
            const targetDetail =
              l.type === 'breach' ? (
                /**
                 * The whole ladder, selectable.
                 *
                 * A target IS a case — every row in `analyst_price_targets`
                 * belongs to a scenario — so "target reached" with no way to
                 * see or change WHICH case is asking the reader to edit a
                 * number whose identity they cannot check. Where the name has
                 * a ladder they pick the case and edit that one. Where it has
                 * a single row there is nothing to choose, and the simpler
                 * control is the honest one rather than a selector with one
                 * option.
                 */
                l.breach.cases.length > 1 ? (
                  <CaseChartPane
                    onEditCase={() => setTargetSheet({
                      assetId: l.breach.assetId, symbol: l.breach.symbol, price: l.breach.price,
                    })}
                    symbol={l.breach.symbol}
                    cases={l.breach.cases}
                    currentPrice={l.breach.price}
                    onSave={(caseId, price) => saveCasePriceById(caseId, price)}
                    onAddCase={() => setNewCaseSheet({
                      assetId: l.breach.assetId, symbol: l.breach.symbol, seedPrice: l.breach.price,
                    })}
                  />
                ) : (
                <TargetExplorer
                  symbol={l.breach.symbol}
                  recordedTarget={l.breach.target}
                  currentPrice={l.breach.price}
                  referenceLabel="Current price"
                  // Saves the TARGET. The note that used to be all this did is
                  // gone: a control labelled "save target" that wrote prose and
                  // left the stored number alone was the reported confusion.
                  onSave={t => { void saveAnalystTarget(l.breach.assetId, t); setCaptureCtx({
                    assetId: l.breach.assetId,
                    symbol: l.breach.symbol,
                    name: l.breach.companyName ?? l.breach.symbol,
                    kind: 'thought',
                    note: `${l.breach.symbol} target restated at $${t.toFixed(2)}, against a standing $${
                      l.breach.target.toFixed(2)} the price has already passed. Book mark $${
                      l.breach.price.toFixed(2)}. Recorded from the feed alongside the saved target.`,
                  }) }}
                />
                )
              ) : l.type === 'untargeted' ? (
                /**
                 * The whole ladder, in one pass.
                 *
                 * This was `TargetExplorer`: case-name chips over a slider,
                 * setting ONE number under ONE name. So the card offered Bear,
                 * Base and Bull and then made the analyst run the control three
                 * times to get them — with no way to see the three numbers
                 * together while choosing, which is the only reason to have
                 * three. A ladder is one judgement about a spread; it is
                 * entered as one.
                 *
                 * The slider went with it. A slider needs a range, and pricing
                 * a name that has never been priced is exactly the case where
                 * nobody knows what the range is — the old control had to
                 * invent track bounds around a number that did not exist.
                 */
                <LadderPane
                  symbol={l.position.symbol}
                  /**
                   * The drawer is the only way anything is written.
                   *
                   * The card used to write all three rungs on one button, with
                   * nulls for the horizon, probability and reasoning it had no
                   * room to collect — three bare numbers somebody would have to
                   * interpret later, which is the complaint this area began
                   * with. One tap more per case buys all four fields.
                   */
                  onOpenDetails={(name, horizon) => {
                    // The case NAME is prefilled and the price field is left
                    // empty, because the card no longer holds a price and must
                    // not smuggle one in here either. `seedPrice` is the book
                    // mark, which is what the drawer shows the new case
                    // against — context, not a prefilled answer.
                    setNewCaseName(name)
                    setNewCasePrice('')
                    setNewCaseHorizon(horizon)
                    setNewCaseSheet({
                      assetId: l.position.assetId,
                      symbol: l.position.symbol,
                      seedPrice: l.position.price,
                      seedName: name,
                    })
                  }}
                />
              ) : undefined

            // A response for the kinds with no number to move. Crowding and a
            // conviction gap are propositions about the book, and a reader who
            // disagrees currently has nowhere to say so.
            /**
             * Three dispositions, in the same order on every kind.
             *
             * Left is "handled, stop asking", middle is "real, and it needs
             * work", right is "this is not a useful thing to tell me about this
             * name". The wording is kind-specific because a target and a
             * position size are not answered with the same words, but the
             * POSITION of each answer is fixed, so the gesture is learnable
             * across a feed that mixes seven kinds.
             */
            /**
             * Named once, because the footer has to submit against the SAME
             * question the pane asked. Two copies of a string is how a card
             * records an answer to a question it did not ask.
             */
            const lensQuestion =
              l.type === 'breach' ? 'What should happen next?'
                : l.type === 'crowded' ? `Is ${symbol} too much of one bet?`
                // Asks whether a target BELONGS here. The old question,
                // "How is this position being valued?", presumed the absence
                // was an oversight and asked the analyst to defend their
                // process — on a card that only knows one field is empty.
                : l.type === 'untargeted' ? 'Does this position need a price target?'
                : 'Does the size match the view?'

            const lensVerdict = built.ok ? verdictPane(
              built.card,
              lensQuestion,
              l.type === 'untargeted'
                /**
                 * Does this position need a price target?
                 *
                 * The KEYS are unchanged and deliberately so. `price_target`,
                 * `case_framework` and `not_price_driven` already carry exactly
                 * these three meanings, they are classified in
                 * `judgment-policy.ts` (with `not_price_driven` resolving the
                 * no-target signal), and every one already recorded means what
                 * the new label says. Renaming them would orphan those records
                 * for no gain — Phase 3's rule is to classify what exists, not
                 * to retranslate it. Only the labels move, to match the
                 * narrower question.
                 *
                 * `needs_work` is the exception and is genuinely replaced. It
                 * answered "the valuation basis needs work", which is not an
                 * answer to "does this need a target" at all. `not_now` is.
                 *
                 * `not_price_driven` maps to `settled`, NOT `rejected`. A
                 * position held on a framework that does not reduce to a price
                 * target is a legitimate investment process, and the earlier
                 * set had no way to say so: the nearest option was "Not
                 * useful", which files a deliberate methodology under feed spam.
                 */
                ? [
                    { key: 'price_target', label: 'Yes', tone: 'affirm', disposition: 'flagged',
                      note: `${symbol}: this position should carry a price target. Recording that it needs one.`,
                      nextAction: { id: 'set_target', label: 'Set target' } },
                    { key: 'case_framework', label: 'I use cases', tone: 'affirm', disposition: 'flagged',
                      note: `${symbol}: valued on a scenario ladder rather than a single target.`,
                      nextAction: { id: 'open_cases', label: 'Build cases' } },
                    { key: 'not_price_driven', label: 'Not target-driven', tone: 'neutral', disposition: 'settled',
                      note: `${symbol}: held on a thesis that does not reduce to a price. Deliberate, not an oversight.` },
                    { key: 'not_now', label: 'Not now', tone: 'neutral', disposition: 'flagged',
                      note: `${symbol}: a target question worth answering, but not today. Deferred from the feed.` },
                  ]
                // What should happen next? These are the reader's intended next
                // steps. Tesseract is prompting, not recommending one.
                : l.type === 'breach'
                ? [
                    { key: 'revise_target', label: 'Revise target', tone: 'neutral', disposition: 'flagged',
                      note: `${symbol}: the target needs revising now the price has reached it.`,
                      nextAction: { id: 'set_target', label: 'Revise target' } },
                    { key: 'hold_as_is', label: 'Hold as-is', tone: 'affirm', disposition: 'settled',
                      note: `${symbol}: holding at this level deliberately, target unchanged.` },
                    { key: 'reduce_exit', label: 'Reduce / exit', tone: 'negate', disposition: 'flagged',
                      note: `${symbol}: reaching the target is the trigger to reduce or exit.` },
                    { key: 'reunderwrite', label: 'Re-underwrite', tone: 'neutral', disposition: 'flagged',
                      note: `${symbol}: the whole case needs re-underwriting rather than a new number.`,
                      // Re-underwriting is rewriting the case, which is the
                      // thesis field. Deliberately NOT a trade or sizing flow:
                      // `reduce_exit` gets no follow-on at all for that reason.
                      nextAction: { id: 'update_thesis', label: 'Review thesis' } },
                  ]
                : [
                    { key: 'sized_right', label: 'Sized right', tone: 'affirm', disposition: 'settled',
                      note: `${symbol}: the current size is deliberate and I am comfortable with it.` },
                    { key: 'size_wrong', label: 'Size is wrong', tone: 'neutral', disposition: 'flagged',
                      note: `${symbol}: the size and the view disagree and the size is the part that is wrong.` },
                    { key: 'view_stale', label: 'View is stale', tone: 'neutral', disposition: 'flagged',
                      note: `${symbol}: the size is fine; the stated view behind it is what needs updating.` },
                    { key: 'needs_review', label: 'Review', tone: 'neutral', disposition: 'flagged',
                      note: `${symbol}: needs a proper review before I would call it either way.` },
                  ],
            ) : null

            /**
             * Detail is a carousel now, not a single control.
             *
             * The slot used to hold exactly one thing, so a card could offer the
             * tuner or the verdict but never both, and the choice was made in
             * this file by an `??` chain. Paging them sideways is the same move
             * the scenario card already makes with its cases and its reweight
             * editor, and it is what lets every lens card carry three things a
             * reader can work: the chart, a second pane, and a control.
             */
            const detailPanes = [
              ...(targetDetail ? [{ id: 'tune', label: 'Target', content: targetDetail }] : []),
              ...(convictionDetail ? [{ id: 'size', label: 'Size', content: convictionDetail }] : []),
              ...(lensDetail ? [{ id: 'money', label: 'Money', content: lensDetail }] : []),
              ...(lensVerdict ? [lensVerdict] : []),
            ]

            /**
             * The opening pane has to explain why the card exists.
             *
             * ── What was wrong ────────────────────────────────────────────
             *
             * Price came first on every lens card, because `panes` is where
             * the tape is pushed and `detailPanes` is where the controls are.
             * That is right for a target that has been hit — the claim IS
             * about where the tape went — and wrong for a position nobody has
             * priced, whose entire finding is that the ladder is empty. The
             * reader opened a card titled "no price target" onto a price
             * chart, which answers a question they did not ask and does not
             * answer the one on the headline.
             *
             * So the empty ladder leads on `untargeted`, and the tape stays
             * one swipe away as context. Crowding already led with its book
             * bars; nothing about it changes. A price chart should not win a
             * default by being available.
             */
            const targetFirst = l.type === 'untargeted'

            return renderCard(
              built, entry, 'lens', assetId,
              // One carousel: the evidence panes and the controls together.
              targetFirst
                ? [...detailPanes, ...panes]
                : [...panes, ...detailPanes],
              {
                /**
                 * The commit lives in the footer, so it is the last control on
                 * the card rather than a button in the middle of it. See
                 * `verdictPane`.
                 */
                onPaneChange: (paneId: string) =>
                  setIdeaActivePane(prev => ({ ...prev, [built.ok ? built.card.id : '']: paneId })),
                primaryOverride: verdictOverride(
                  built.ok ? built.card : null,
                  lensQuestion,
                  built.ok ? ideaActivePane[built.card.id] : undefined,
                ),
              },
            )
          }

          if (entry.kind === 'insight') {
            const ins = entry.insight
            const framing = ins.issue.framing
            // Built once. The judgment handler needs the card to record a
            // disposition against its type and entity, and rebuilding it inside
            // the closure ran the whole builder — suppression gates included —
            // on every tap.
            /**
             * The capital behind an unwritten position, from the canonical book.
             *
             * Null for a watchlist name, a starter position, or a book too
             * small to measure — all of which keep the Research card. The
             * builder applies it only on `no_case`.
             */
            const insightCapital = unwrittenPositionCapital(
              lenses?.book ?? null, ins.assetId, ins.issue?.framing,
            )
            const insightBuilt = buildInsightCard(ins, insightCapital)
            /**
             * Narrowed once: the shell argument sits outside the `ok` guard.
             *
             * Seam 3 of 4. Both halves of the Research producer are adopted
             * now — `no_thesis` and `stale_research` — and the insight's own
             * kind chooses between them.
             */
            const insightAdopted = insightBuilt.ok
              ? adoptTile(insightBuilt.card, { insight: ins })
              : null
            const insightCard = insightAdopted?.card ?? null
            /**
             * "Last reviewed here, and the market moved this much since."
             *
             * `last_look` states that relationship in one strip. The anchored
             * chart below states it too, and states it better for a reader who
             * wants the path — but it states it in a full plot with axes, and
             * the reader has to find the marker before the sentence arrives.
             * Lead with the relationship; keep the path as context.
             *
             * Only the measured framing resolves here. A long silence has no
             * move to draw and new evidence is a count rather than a distance,
             * so both fall through to the chart they already had.
             */
            const insightPlanPane = planPane(insightAdopted?.visual ?? null)

            /**
             * The tape, with the case's own date marked on it.
             *
             * The gap goes ON the axis rather than being counted at the reader:
             * a marker where the case was last written turns "192 days" into a
             * visible distance between a point on the line and the right edge.
             *
             * Offered only where the framing is about something that HAPPENED.
             * A case nobody has written has nothing to anchor to, and drawing a
             * chart beside "no written case" would imply the price is the
             * finding — see `framingWantsPrice`.
             *
             * `PricePane` owns the three honest states from here, including
             * "Price history unavailable", which is the correct and permanent
             * answer for COIN and TGT — both anchored, neither with a single
             * cached close.
             */
            /**
             * The authoring framings get plain market context, not an anchor.
             *
             * There is no thesis, so there is nothing to measure "since" — the
             * chart is simply "you hold meaningful exposure in a moving
             * security with no written view". No marker, no anchored label, and
             * the pane's own default horizon. Offered only where the position
             * is real, so a watchlist name with no exposure stays sparse rather
             * than being decorated.
             */
            const wantsContextPrice =
              (framing === 'no_case' || framing === 'incomplete_case') && ins.held

            const insightPrice = framingWantsPrice(framing)
              ? pricePane(ins.symbol, {
                  /**
                   * Open on a window that actually contains the anchor.
                   *
                   * The default is 6M, and a thesis written 192 days ago sits
                   * outside it — so the marker this pane exists for had
                   * nothing to attach to. The reader can still narrow from
                   * here, and when they do the marker honestly disappears
                   * rather than being clamped to an edge.
                   */
                  initialRange: horizonContaining(ins.reviewAnchor, Date.now()),
                  /**
                   * Two events, two markers, each on its own date.
                   *
                   * "Case written" sits on `caseWrittenAt` and nowhere else — a
                   * marker with that label on a judgment date would put the lie
                   * directly onto the axis. A completed review gets its own
                   * marker when it is later, so the reader can see both the
                   * edit and the look without either being relabelled.
                   */
                  markers: [
                    ...(ins.caseWrittenAt
                      ? [{ date: ins.caseWrittenAt, label: 'Case written', kind: 'event' as const }]
                      : []),
                    ...(ins.anchoredOn === 'reviewed' && ins.researchReviewAt
                      ? [{ date: ins.researchReviewAt, label: 'Reviewed', kind: 'event' as const }]
                      : []),
                  ],
                })
              : wantsContextPrice
                ? pricePane(ins.symbol, { markers: [] })
                : null

            /**
             * The evidence that arrived after the case was written.
             *
             * Leads the carousel on `new_evidence` because it is the thing that
             * arrived; every other framing has none, and gets no pane rather
             * than an empty one.
             */
            const evidencePane = framing === 'new_evidence' && ins.issue.evidence?.length
              ? {
                  id: 'evidence',
                  label: 'Evidence',
                  content: (
                    <EvidencePane
                      items={ins.issue.evidence}
                      reviewAnchor={ins.reviewAnchor}
                      /**
                       * Every arrival is individually openable.
                       *
                       * With more than one, the card must not pick a note on
                       * the reader's behalf — this pane IS the review surface,
                       * and each row goes to its own item through the same
                       * resolver the footer uses.
                       */
                      onOpen={item => {
                        const target = researchReaderTarget({
                          research: { id: item.id, kind: item.kind, title: item.title },
                        })
                        if (target) setResearchReader({ target, symbol: ins.symbol ?? null })
                      }}
                    />
                  ),
                }
              : null

            /**
             * Section presence, for a case that has one.
             *
             * Skipped on `no_case`: three dashes restates the headline in a
             * second place and costs the reader a swipe to learn nothing. On
             * `incomplete_case` it is the whole point of the card, so it leads.
             */
            const casePane = {
              id: 'case',
              label: 'Case',
              content: (
                <CasePane
                  present={ins.issue.present}
                  // The EDIT clock, always. See `CasePane.writtenLine`.
                  caseWrittenAt={ins.caseWrittenAt}
                  daysSinceWritten={ins.daysSinceWritten}
                  // Only when a completed review is newer than the edit;
                  // otherwise there is nothing extra to tell the reader.
                  daysSinceReviewed={ins.anchoredOn === 'reviewed' ? ins.daysSinceReview : null}
                  /**
                   * The ownership facts, folded in rather than given a pane.
                   *
                   * They used to live in a second `Known` pane, which on a
                   * no-case card meant two panes and a fixed one-screen canvas
                   * to hold four short lines. The section rows and the facts
                   * about the name answer one question between them — what
                   * exists here — so they compose into one pane that fills its
                   * screen instead of two that do not.
                   */
                  coverageOwners={ins.coverageOwners}
                  held={ins.held}
                  portfolioName={ins.portfolioName ?? null}
                  portfolioCount={ins.portfolioCount}
                  weightPct={ins.weightPct ?? null}
                  liveIdeas={ins.liveIdeas}
                  evidenceCount={ins.evidenceCount}
                  /**
                   * The authoring framings lead with WHY NOW.
                   *
                   * Their reader's question is not "what is missing" — three
                   * blank rows answer that — but "why this one, out of
                   * forty-five". The event framings already have an event to
                   * lead with, so the same facts stay supporting detail there.
                   */
                  /**
                   * The gaps are the way in.
                   *
                   * A card that says a thesis is missing should be the card it
                   * gets written from, and `setThesisSheet` is the editor the
                   * primary action already opens — the asset page's own, with
                   * the same draft/publish split and revision history. Tapping
                   * a missing section is the same write, reached from the row
                   * that named it rather than from a button underneath.
                   */
                  onSection={() => setThesisSheet({
                    assetId: String(ins.assetId), symbol: String(ins.symbol ?? ''),
                  })}
                  motivate={framing === 'no_case' || framing === 'incomplete_case'}
                  /**
                   * Only on the capital card, where this pane is evidence for
                   * a claim made above it rather than the subject itself. See
                   * `absenceEmphasis`; Research renders exactly as it did.
                   */
                  absenceEmphasis={!!insightCapital}
                />
              ),
            }

            /**
             * One question per card, and one axis per question.
             *
             * ── What was wrong ────────────────────────────────────────────
             *
             * The stale set carried "No longer covered" beside "Case holds"
             * and "Needs update". Those are not three answers to one question:
             * the first is a statement about who owns the name, the other two
             * are judgments about whether the written view survives. A reader
             * choosing between them is being asked two questions at once and
             * can only answer one.
             *
             * Ownership and scope answers moved to the Actions sheet, with
             * their `judgment-policy` keys and therefore their 180-day quieting
             * unchanged. See `OWNERSHIP_DISPOSITIONS`.
             *
             * ── And the two framings with no question ─────────────────────
             *
             * `no_case` and `incomplete_case` have no Respond pane at all now.
             * A missing thesis is not a claim to agree or disagree with — it is
             * work that has not been done, and the primary action already says
             * so. See `framingWantsJudgment`.
             */
            const verdictOptions = framing === 'new_evidence'
              ? [
                  { key: 'change_accounted_for', label: 'Already accounted for', tone: 'affirm' as const, disposition: 'settled' as const,
                    note: `${ins.symbol}: the written thesis already accounts for what arrived. Reaffirmed from the feed.` },
                  { key: 'view_needs_update', label: 'Case needs updating', tone: 'neutral' as const, disposition: 'flagged' as const,
                    note: `${ins.symbol}: the written thesis needs updating for the new research. Flagged from the feed.`,
                    nextAction: { id: 'update_thesis', label: 'Update thesis' } },
                  { key: 'needs_review', label: 'Need to review properly', tone: 'neutral' as const, disposition: 'flagged' as const,
                    note: `${ins.symbol}: the new research needs a proper read against the thesis before I would call it either way.` },
                ]
              : [
                  { key: 'change_accounted_for', label: 'Case holds', tone: 'affirm' as const, disposition: 'settled' as const,
                    note: `${ins.symbol}: the written thesis already accounts for this. Reaffirmed from the feed.` },
                  { key: 'view_needs_update', label: 'Case needs updating', tone: 'neutral' as const, disposition: 'flagged' as const,
                    note: `${ins.symbol}: the written thesis needs updating for this. Flagged from the feed.`,
                    nextAction: { id: 'update_thesis', label: 'Update thesis' } },
                  { key: 'needs_review', label: 'Need to review properly', tone: 'neutral' as const, disposition: 'flagged' as const,
                    note: `${ins.symbol}: needs a proper review before I would call it either way.` },
                ]

            return renderCard(insightBuilt,
              entry,
              'insight',
              ins.assetId ?? null,
              /**
               * The grammar, by framing. Real panes only.
               *
               *   new_evidence     Evidence → Price → Case → Respond
               *   price_move       Price → Case → Respond
               *   long_silence     Price → Case → Respond
               *   incomplete_case  Case            (no Respond — see below)
               *   no_case          Case            (no Respond — see below)
               *
               * ── What the absent-case framings lost, and why ──────────────
               *
               * They had four panes and a footer: Known, Start, Case, Respond,
               * plus "Actions" and "Write the case". A state whose entire truth
               * is "there is no written case" was a multi-screen application
               * with two competing action systems — the Start pane offered
               * Write thesis / Add thought / Ask the team while the footer
               * offered the same destination again.
               *
               * Now: one pane that says what exists and what is missing, and
               * one primary action. `Start` is gone rather than moved — its
               * only unique affordance was the thesis sheet, which is exactly
               * where the footer's "Write the case" already lands, and the
               * capture route it also offered survives as `Capture` in the
               * Actions sheet where every other card keeps it.
               */
              [
                /**
                 * Ordered by `insightPanePlan`, not by five conditionals here.
                 *
                 * The gallery has to mount this same set for its fixtures to
                 * mean anything — a capital fixture with no panes measured 19%
                 * ink and sent a density pass chasing a hole that does not
                 * ship. The plan is the one place that decides; this maps its
                 * ids onto the nodes built above.
                 *
                 * `price` may be absent even when the plan lists it: the
                 * framing wants a tape, and `pricePane` still returns null for
                 * a symbol that does not resolve. Filtering the nulls here is
                 * what keeps the plan honest about eligibility rather than
                 * pretending it is a guarantee.
                 */
                /**
                 * The engine's picture leads, and production's order follows.
                 *
                 * Prepended rather than threaded through `insightPanePlan`
                 * because the two describe different things: that plan is the
                 * producer's own pane order and the gallery mounts it to
                 * measure the card, while this is the resolver's answer to
                 * "what is the picture for this claim". Adding an id to the
                 * producer's plan would make the geometry contract depend on
                 * whether a situation had been adopted yet.
                 *
                 * Height is unaffected: the evidence band is sized to the
                 * TALLEST pane, the price pane already reserves an interactive
                 * plot, and every visual in this vocabulary is a strip.
                 */
                ...(insightPlanPane ? [insightPlanPane] : []),
                ...insightPanePlan({
                  framing,
                  hasCapital: !!insightCapital,
                  evidenceCount: ins.issue.evidence?.length ?? 0,
                }).order.flatMap(id =>
                  id === 'evidence' ? (evidencePane ? [evidencePane] : [])
                  : id === 'case' ? [casePane]
                  : id === 'price' ? (insightPrice ? [insightPrice] : [])
                  : [],
                ),
                ...(insightBuilt.ok && framingWantsJudgment(framing) ? [{
                  id: 'verdict',
                  label: 'Respond',
                  content: (
                    <VerdictBar
                      // The question the framing implies, from the one
                      // function that also wrote the headline — so the card
                      // and its judgment pane cannot ask different things
                      // about the same finding.
                      question={ins.prompt}
                      hideQuestion={insightBuilt.card.prompt === ins.prompt}
                      options={verdictOptions}
                      /**
                       * The FOOTER commits, not the bar.
                       *
                       * Research cards were rendering a blue in-pane Apply
                       * alongside the sticky footer CTA — two primary actions
                       * on one screen, and the reader could not tell which one
                       * recorded. Ideas and Pair solved this already; this is
                       * the same seam, the same state and the same
                       * `applyVerdict`. Nothing applies until the footer is
                       * pressed, so paging back and forward loses nothing.
                       */
                      externalCommit
                      onPick={o => setIdeaJudgment(
                        o ? { cardId: insightBuilt.card.id, option: o, note: '' } : null,
                      )}
                      onCommentaryChange={note => setIdeaJudgment(
                        prev => (prev && prev.cardId === insightBuilt.card.id ? { ...prev, note } : prev),
                      )}
                      /* Retained for the default path; unused while
                         `externalCommit` is set. */
                      onRespond={o => applyVerdict(insightBuilt.card, ins.prompt, o)}
                    />
                  ),
                }] : []),
              ],
              {
                focusPaneId: paneFocus && paneFocus.cardId === insightCard?.id
                  ? paneFocus.paneId
                  : null,
                onPaneChange: paneId => {
                  // Arrived; release the request so it can be made again.
                  setPaneFocus(prev => (prev && prev.paneId === paneId ? null : prev))
                  setIdeaActivePane(prev => (
                    prev[insightCard!.id] === paneId ? prev : { ...prev, [insightCard!.id]: paneId }
                  ))
                },
                /**
                 * The sticky CTA morphs into the consequence of the answer.
                 *
                 * Off every other pane, so Research / Price / Case keep the
                 * framing's own action ("Review the research", "Write the
                 * thesis") — which is the right thing to reach for from all of
                 * them. On the Respond pane WITH a selection it becomes the
                 * one control that records, so the reader is never left
                 * looking at "Review the research" after they have answered.
                 */
                primaryOverride:
                  !!insightCard
                    && (ideaActivePane[insightCard.id] ?? '') === 'verdict'
                    && ideaJudgment?.cardId === insightCard.id
                    ? {
                        id: 'submit_response',
                        label: ideaJudgmentSaving ? 'Saving…' : 'Submit response',
                        disabled: ideaJudgmentSaving,
                        run: () => void submitIdeaJudgment(insightCard!, ins.prompt),
                      }
                    /**
                     * Several arrivals: send the reader to the LIST, not to one
                     * of them.
                     *
                     * With one arrival the primary opens that item, which is
                     * unambiguous. With more, opening the newest would be the
                     * card choosing on their behalf — so it scrolls to the
                     * Research pane, where every arrival is listed newest-first
                     * and individually openable. The pane is the review
                     * surface; no second page exists or is needed.
                     */
                    : !!insightCard && (ins.issue.evidence?.length ?? 0) > 1
                      ? {
                          id: 'review_research',
                          label: 'Review new research',
                          run: () => setPaneFocus({ cardId: insightCard.id, paneId: 'evidence' }),
                        }
                      : null,
              })
          }

          /*
           * Parked work, back on its date.
           *
           * The SAME builder, facts and eligibility as desktop — nothing
           * about parked work is re-derived for the phone. The card has no
           * panes: the facts and their sources are already its detail
           * region, and a pane repeating them is the duplication the
           * desktop screenshot review removed.
           */
          if (entry.kind === 'revisit') {
            const c = entry.candidate
            const built = buildReadyToRevisitCard({
              obligationId: c.obligationId,
              tradeQueueItemId: c.ideaId ?? c.subjectId,
              assetId: c.assetId,
              symbol: c.symbol,
              companyName: c.companyName,
              portfolioId: c.portfolioId,
              portfolioName: c.portfolioName,
              parkedAt: c.parkedAt,
              dueAt: c.dueAt,
              daysOverdue: c.daysOverdue,
              waitingFor: c.waitingFor,
              stage: c.stage,
              conviction: c.conviction,
              facts: factsForTile(revisit.factsBySubject, factKeyFor(c)),
              totalFactCount: renderableFacts(
                revisit.factsBySubject.get(factKeyFor(c)) ?? [],
              ).length,
            })
            return renderCard(built as never, entry, 'revisit', c.assetId, [], {
              /*
               * Resume work, on the one path that actually opens an idea.
               *
               * `open_idea` is not routable through `resolveFeedAction` for
               * this family — that route needs a `ScoredFeedItem`, and this
               * card comes from an obligation, not from the feed query. So
               * it lands here, and without a handler it would be a button
               * that looks fine and does nothing, which is precisely the
               * defect the invented `?idea=` route already was.
               *
               * `openIdeaDetail` is the mechanism `QuickTradeIdeaCapture`
               * and `LinkedObjectsPanel` already use, and `TradeQueuePage`
               * already listens for. Opening does NOT clear the obligation:
               * that is judged by the deterministic rules, where looking at
               * something is not doing it.
               */
              onPrimary: (_card, actionId) => {
                if (actionId !== 'open_idea') return
                /*
                 * No interest signal recorded here.
                 *
                 * The `note('open')` the post branch calls is scoped to that
                 * branch and records interest in a POST — it needs an author
                 * and a feed row, neither of which an obligation has.
                 * Reaching for it from here was a use-before-define that
                 * guard:tdz caught, and the right fix is not to hoist it:
                 * opening work you already told us to show you is not a
                 * discovery signal, and feeding it to the post ranker would
                 * be inventing an interest the reader never expressed.
                 */
                openIdeaDetail(c.ideaId ?? c.subjectId)
              },
            })
          }

          if (entry.kind === 'signal') {
            const sigAsset = (entry.signal.relatedAssets?.[0] as any) ?? null
            const sigPrice = pricePane(sigAsset?.symbol)
            const sigBuilt = buildIdeasSignalCard(entry.signal as any)
            /** Named once, so the footer submits the question the pane asked. */
            const signalQuestion = 'Is the desk looking at the right thing?'
            return renderCard(
              sigBuilt,
              entry,
              'signal',
              sigAsset?.id ?? null,
              // Team focus, a coverage gap and a thesis conflict are all
              // observations about the desk, and the reader is on the desk. A
              // card about what everyone is looking at with no way to say "that
              // is not the interesting part" is a broadcast, not a feed.
              [
                ...(sigPrice ? [sigPrice] : []),
                ...(sigAsset ? [{ id: 'verdict', label: 'Respond', content: (

                    <VerdictBar
                      /**
                       * DELIBERATELY LEFT ON ITS EXISTING BEHAVIOUR.
                       *
                       * This card fires on "the desk has been quiet on this
                       * name" and similar attention clustering. That is not
                       * enough context to support an investment judgment: there
                       * is no price event, no target, no catalyst and no
                       * position change behind it, so any option set naming a
                       * thesis would be asking the reader to rule on something
                       * the signal never established.
                       *
                       * Its current options are a mix of investment view and
                       * feed feedback, which is exactly what the rest of this
                       * phase separated. Fixing it properly needs the SIGNAL to
                       * carry a reason to revisit — a move, a catalyst, a size
                       * change — not a better set of buttons. Left intact, keys
                       * normalised, and the feed-quality option marked so it
                       * can move to the overflow with the others.
                       *
                       * That note is about the OPTIONS and stays true. The
                       * commit moved to the footer with every other family:
                       * where a judgment is recorded is not a question this
                       * signal gets to answer differently.
                       */
                      question={signalQuestion}
                      options={[
                        { key: 'agree', label: 'Agree', tone: 'affirm', disposition: 'settled',
                          note: `${sigAsset.symbol}: agreed, this is where the attention belongs right now.` },
                        // Key says what it means; the label already worked.
                        { key: 'discussion_warranted', label: 'Worth a talk', tone: 'neutral', disposition: 'flagged',
                          note: `${sigAsset.symbol}: worth a conversation before the desk commits more time here.` },
                        /**
                         * Stays in the judgment layer, reworded.
                         *
                         * It was labelled "Not useful" and tagged feed_quality, but its
                         * note says "I do not think this is the thing worth the desk's
                         * attention" — a view about where research effort should go, not
                         * a complaint that the card was shown. Moving it to the overflow
                         * would have discarded a process judgment because its label
                         * sounded like feedback. The label now matches the meaning.
                         */
                        { key: 'attention_misplaced', label: 'Not the priority', tone: 'negate', disposition: 'flagged',
                          note: `${sigAsset.symbol}: I do not think this is the thing worth the desk's attention.` },
                      ]}
                      {...verdictWiring(sigBuilt.ok ? sigBuilt.card.id : '')}
                      /* Retained for the default path; unused while
                         `externalCommit` is set. */
                      onRespond={o => { if (sigBuilt.ok) applyVerdict(sigBuilt.card, signalQuestion, o) }}
                    />
                ) }] : []),
              ],
              {
                /* The commit is the footer's. See `verdictPane`. */
                onPaneChange: trackPane(sigBuilt.ok ? sigBuilt.card.id : ''),
                primaryOverride: verdictOverride(
                  sigBuilt.ok ? sigBuilt.card : null,
                  signalQuestion,
                  sigBuilt.ok ? ideaActivePane[sigBuilt.card.id] : undefined,
                ),
              }
            )
          }

          if (entry.kind === 'template') {
            const c = entry.card

            // active_risk has its own builder — benchmark provenance and a peer
            // pane the flat template shape cannot carry.
            if (c.kind === 'active_risk' && c.assetId) {
              const built = activeRiskByAsset.get(c.assetId)
              if (built) {
                const { card, input } = built
                return (
                  <div key={c.id} className="h-full w-full" ref={track({ assetId: c.assetId ?? null, kind: 'template' })}>
                    <SignalCardSection
                      onFilterKind={pillFilterFor(entry)}
                      card={card}
                      // The peer ranking, which the builder has always declared
                      // as `evidence: peer_bar` and the feed has never passed a
                      // node for — so `hasEvidence` was false and the band
                      // collapsed. One active weight in isolation says nothing
                      // about whether it is the book's biggest bet or its fifth.
                      /**
                       * One carousel: the peer ranking, the tape, the sizing
                       * control and the response.
                       *
                       * Active risk carried the most content of any card and
                       * split it across two regions, the lower of which is the
                       * one that collapses under pressure.
                       */
                      panes={[...(() => {
                        const panes = []
                        if (activeRiskPeers.length > 0) {
                          panes.push({
                            id: 'weight',
                            label: 'Active weight',
                            content: (
                              <ActiveWeightPeers
                                subject={input.symbol}
                                peers={activeRiskPeers}
                                heldCount={activeRiskPeers.length}
                                notHeldCount={activeRisk.notHeldCount}
                                notHeldActivePct={activeRisk.notHeldActivePct}
                              />
                            ),
                          })
                        }
                        /**
                         * Through `pricePane`, which fetches this card's own
                         * symbol.
                         *
                         * The comment here used to say the cache covered eight
                         * symbols, which had been wrong for months —
                         * `price_history_cache` holds 135 symbols and ~34k
                         * rows. The real bound was `usePriceHistory`'s
                         * MAX_SYMBOLS: the first 24 names in FEED ORDER, so a
                         * card lacked a chart because it sat deep in the feed,
                         * not because the data was missing.
                         *
                         * That budget is gone — a per-symbol read is 260 rows
                         * and needs no paging — and with it the reason this
                         * branch had its own copy of the availability rule.
                         * `pricePane` also resolves the traded ticker, which a
                         * renamed instrument needs and which this had to do by
                         * hand.
                         */
                        const p = pricePane(input.symbol)
                        if (p) panes.push(p)
                        return panes
                      })(),
                      // The question this card provokes is "what if it were
                      // smaller", and until now the only way to answer it was
                      // to leave the feed and do the arithmetic elsewhere.
                      //
                      // The hold RECORDS the proposed size as a thought against
                      // the name — it does not change the position and the
                      // label does not claim it does. Sizing is a PM decision
                      // taken in Trade Lab; what a feed can honestly do is
                      // capture the number you arrived at, with its provenance
                      // attached, so the desk finds it instead of losing it.
                      // Two panes, like every other card that carries a
                      // control: the sizing question the card provokes, and the
                      // disposition that decides whether it comes back. This
                      // kind was the last one where a reader could explore an
                      // answer but not record having reached one.
                      ...[
                            {
                              id: 'size',
                              label: 'Size',
                              content: (
                                <SizeExplorer
                                  symbol={input.symbol}
                                  currentPct={input.weightPct}
                                  benchmarkPct={input.benchmarkWeightPct}
                                  onStage={(proposedPct: number) => setCaptureCtx({
                                    assetId: input.assetId,
                                    symbol: input.symbol,
                                    name: input.companyName ?? input.symbol,
                                    kind: 'thought',
                                    note: whatIfNote(input, proposedPct),
                                  })}
                                />
                              ),
                            },
                            verdictPane(
                              card,
                              `Is the ${input.symbol} bet the right size?`,
                              [
                                { key: 'sized_right', label: 'Sized right', tone: 'affirm', disposition: 'settled',
                                  note: `${input.symbol}: the active weight is deliberate and I am comfortable with it.` },
                                { key: 'trim', label: 'Trim it', tone: 'neutral', disposition: 'flagged',
                                  note: `${input.symbol}: the active weight is larger than the view supports.` },
                                { key: 'add', label: 'Add to it', tone: 'neutral', disposition: 'flagged',
                                  note: `${input.symbol}: the view supports more than the current active weight.` },
                                { key: 'needs_review', label: 'Review', tone: 'neutral', disposition: 'flagged',
                                  note: `${input.symbol}: the active weight needs a proper review. Flagged from the feed.` },
                              ],
                            ),
                          ],
                      ]}
                      onOpenAsset={openAsset}
                      onOpenPortfolio={openPortfolio}
                      onFeedAction={handleFeedAction}
                      onFeedback={applyFeedback}
                      onCapture={setCaptureCtx}
                      onSnooze={c => triageCard(c, 'snooze')}
                      onDismiss={c => triageCard(c, 'dismiss')}
                      onPrimary={() => {}}
                    />
                  </div>
                )
              }
            }

            /**
             * The market templates get the tape, which is what they are about.
             *
             * An unusual move, an earnings reaction and a corporate action are
             * all statements about a price path, and every one of them rendered
             * as a headline over an empty band. A macro release has no ticker
             * and correctly gets nothing: `pricePane` returns null and the
             * carousel is skipped rather than showing an empty pane.
             */
            const tplPrice = pricePane(c.symbol)
            const tplBuilt = buildTemplateCard(c)
            /** Named once, so the footer submits the question the pane asked. */
            const tplQuestion = `Does this change anything for ${c.symbol}?`
            return renderCard(tplBuilt,
entry,
'template',
c.assetId ?? null,
[
...(tplPrice ? [tplPrice] : []),
...(c.symbol ? [{ id: 'verdict', label: 'Respond', content: (
<VerdictBar
                      question={tplQuestion}
                      options={[
                        { key: 'priced_in', label: 'Priced in', tone: 'affirm', disposition: 'settled',
                          note: `${c.symbol}: the move is noise against the thesis. No action.` },
                        { key: 'thesis_relevant', label: 'Hits the thesis', tone: 'neutral', disposition: 'flagged',
                          note: `${c.symbol}: this affects the thesis and needs following up. Flagged from the feed.` },
                        // `not_relevant` moved to the overflow menu, for the same reason
                        // as news: it was about surfacing, not about the position.
                      ]}
                      {...verdictWiring(tplBuilt.ok ? tplBuilt.card.id : '')}
                      /* Retained for the default path; unused while
                         `externalCommit` is set. */
                      onRespond={o => { if (tplBuilt.ok) applyVerdict(tplBuilt.card, tplQuestion, o) }}
                    />
) }] : []),
],
              {
                /* The commit is the footer's. See `verdictPane`. */
                onPaneChange: trackPane(tplBuilt.ok ? tplBuilt.card.id : ''),
                primaryOverride: verdictOverride(
                  tplBuilt.ok ? tplBuilt.card : null,
                  tplQuestion,
                  tplBuilt.ok ? ideaActivePane[tplBuilt.card.id] : undefined,
                ),
              })
          }

          if (entry.kind === 'news') {
            const n = entry.news
            /**
             * The story's subject, decided by the SOURCE — never by a search
             * over our own holdings. See `news-chart` for why the previous
             * `symbols.map(...).find(Boolean)` produced MSFT charts on stories
             * that had nothing to do with Microsoft.
             */
            const newsChart = newsChartSymbol({ primarySymbol: n.primarySymbol, symbols: n.symbols })
            /**
             * `linked` is now ONLY the asset record behind a symbol the source
             * actually named, and is used for naming and navigation. It is no
             * longer allowed to pick a chart: an arbitrary tagged name that we
             * happen to own is not what a story is about.
             */
            const linked = newsChart.symbol
              ? (assetBySymbol.get(newsChart.symbol) ?? null)
              : null

            {
              // No quote is passed. The feed's quote map has no per-symbol
              // timestamp to check freshness against, and the builder must not
              // be handed a number it cannot date — that is the exact shape of
              // the placeholder bug. A news card with no move is correct; a
              // news card with an undateable move is not.
              /** Named once, so the footer submits the question the pane asked. */
              const newsQuestion = linked
                ? `What does this mean for ${linked.symbol}?`
                : ''
              const built = buildNewsCard({
                id: n.id, headline: n.headline, summary: n.summary ?? null,
                url: n.url, source: n.source, publishedAt: n.publishedAt,
                primarySymbol: n.primarySymbol ?? null, symbols: n.symbols,
                sentiment: n.sentiment ?? null,
                asset: linked ? { id: linked.id, symbol: linked.symbol, companyName: (linked as any).company_name ?? null } : null,
                heldIn: [], maxWeightPct: null, quote: null,
              })
              // Suppressed cards render nothing at all. The suppression is
              // already logged with its reason by gate().
              if (!built.ok) return null
              // A story about a name the book holds, with no way to see what the
              // name did and no way to say what you make of it, is a headline
              // the reader could have got anywhere.
              /**
               * One labelled chart per name the story mentions.
               *
               * The rule used to be "the declared primary, or nothing",
               * because picking one of several would assert a subject the
               * source never declared — the defect that put MSFT under
               * unrelated headlines.
               *
               * Showing them ALL is a different claim, and an honest one: a
               * carousel of labelled charts says "these are the names this
               * story mentions", which is exactly what the provider tagged.
               * Nothing is implied about primacy because nothing is singled
               * out, and the declared primary still leads where there is one.
               */
              const newsPanes = newsChartSymbols({ primarySymbol: n.primarySymbol, symbols: n.symbols })
                .map(sym => {
                  const pane = pricePane(sym)
                  // Distinct ids, or the carousel keys two panes the same and
                  // renders only one of them.
                  return pane ? { ...pane, id: `price:${sym}`, label: sym } : null
                })
                .filter(Boolean) as { id: string; label: string; content: React.ReactNode }[]
              return (
                <div key={n.id} className="h-full w-full" ref={track({ assetId: linked?.id ?? null, kind: 'news' })}>
                  <SignalCardSection
                    onFilterKind={pillFilterFor(entry)}
                    card={built.card}
                    /* The commit is the footer's, on every family. See
                       `verdictPane` for why an in-pane one cannot be last. */
                    onPaneChange={trackPane(built.card.id)}
                    primaryOverride={verdictOverride(
                      built.card, newsQuestion, ideaActivePane[built.card.id],
                    )}
                    /**
                     * One carousel: the tape and the response page together.
                     *
                     * Reported from a phone as "news tiles are not showing
                     * interactive objects" — the chart was there but it was the
                     * whole of the evidence band while the judgment sat in a
                     * separate region below the question, which is the region
                     * that collapses when a card runs out of room.
                     */
                    panes={[
                      ...newsPanes,
                      /* `linked ?`, not the planner call it briefly became.
                         `newsPanePlan` states the same rule and the gallery
                         reads it, but routing this gate through a function
                         costs TypeScript the narrowing on `linked` that the
                         pane body depends on twice below — two `possibly null`
                         errors for no change in behaviour. The planner owns
                         the RULE; this is the same predicate, narrowing
                         intact, and `pane-plan.test.ts` is what holds the two
                         to the same answer. */
                      ...(linked ? [{
                        id: 'verdict',
                        label: 'Respond',
                        content: (
                            <VerdictBar
                              question={newsQuestion}
                              options={[
                                { key: 'priced_in', label: 'Already priced', tone: 'affirm', disposition: 'settled',
                                  note: `${linked.symbol}: this story is already in the price and does not move the thesis.` },
                                { key: 'thesis_relevant', label: 'Hits the thesis', tone: 'neutral', disposition: 'flagged',
                                  note: `${linked.symbol}: this bears directly on the thesis and needs a proper look.` },
                                // `not_relevant` moved to the overflow menu. Its note read
                                // "news on this name is not worth SURFACING to me", which is a
                                // complaint about the feed rather than a view about the
                                // position — and the investment reading of it, "this does not
                                // move the thesis", is already what `priced_in` says.
                              ]}
                              {...verdictWiring(built.card.id)}
                              /* Retained for the default path; unused while
                                 `externalCommit` is set. */
                              onRespond={o => applyVerdict(built.card, newsQuestion, o)}
                            />
                        ),
                      }] : []),
                    ]}
                    onOpenAsset={openAsset}
                    onOpenPortfolio={openPortfolio}
                    onFeedAction={handleFeedAction}
                    onFeedback={applyFeedback}
                    onCapture={setCaptureCtx}
                    onSnooze={c => triageCard(c, 'snooze')}
                    onDismiss={c => triageCard(c, 'dismiss')}
                    /**
                     * Read opens the publisher's page.
                     *
                     * This was `() => {}`. Every action the card could not
                     * resolve elsewhere landed here and was dropped — so Read
                     * and Open source were buttons that did nothing, and
                     * nothing said so.
                     *
                     * `noopener,noreferrer` because this is somebody else's
                     * page: without it the opened tab gets a handle on this one
                     * through `window.opener`.
                     */
                    onPrimary={(_c, actionId) => {
                      if (actionId === 'read' && n.url) {
                        window.open(n.url, '_blank', 'noopener,noreferrer')
                      }
                    }}
                  />
                </div>
              )
            }
          }

          const item = entry.idea
          const source = readthroughSourceType(item.type)
          const itemAssetId = ('asset' in item && item.asset ? item.asset.id : null) as string | null
          const itemAuthorId = item.author?.id ?? null
          const note = (signal: 'reaction' | 'share' | 'open' | 'readthrough') =>
            userId && recordInterest({ userId, signal, assetId: itemAssetId, authorId: itemAuthorId, kind: 'idea' })

          /**
           * Posts render as cards too, as of 2026-08-19.
           *
           * They were the last kinds outside the contract — a colleague's trade
           * idea sat next to an active-risk card wearing entirely different
           * furniture, in the same scroller. That is the "two products"
           * complaint the whole migration existed to end, surviving in the one
           * place nobody counted because posts were never among "the seven
           * kinds".
           *
           * Everything the old vertical action rail offered survives, in the
           * card's menu: ask, share, promote, readthrough. A migration that
           * looks tidier while quietly dropping functionality is the worst
           * kind, so the builder only offers what this call site can honour.
           */
          const itemAsset = ('asset' in item && item.asset ? item.asset : null) as any
          const built = buildIdeaCard(
            {
              id: item.id,
              type: item.type as any,
              content: (item as any).content ?? null,
              title: (item as any).title ?? null,
              createdAt: item.created_at,
              authorName: item.author?.full_name
                || [item.author?.first_name, item.author?.last_name].filter(Boolean).join(' ')
                || item.author?.email?.split('@')[0]
                || null,
              asset: itemAsset
                ? { id: itemAsset.id, symbol: itemAsset.symbol, companyName: itemAsset.company_name ?? null }
                : null,
              action: (item as any).action ?? null,
              urgency: (item as any).urgency ?? null,
              rationale: (item as any).rationale ?? null,
              portfolioName: (item as any).portfolio?.name ?? null,
              /**
               * The investment content, now that the feed selects it.
               *
               * `stage` is the one that changes the card most: it is how a buy
               * somebody sketched this morning is told from a buy sitting in
               * front of a PM. Everything here already existed on the row and
               * was simply never read.
               */
              stage: (item as any).stage ?? null,
              targetPrice: numOrNull((item as any).target_price),
              conviction: (item as any).conviction ?? null,
              timeHorizon: (item as any).time_horizon ?? null,
              ladderCaseCount: ideaLadder(itemAsset?.id)?.cases?.length ?? 0,
              hasPriceHistory: hasCachedHistory(itemAsset?.symbol),
              /**
               * The legs, reshaped to what the builder reads.
               *
               * `useIdeasFeed` emits `{ id, action, asset: { symbol } }` per
               * leg; the builder reads `l.symbol`. So every leg resolved to
               * undefined and the headline fell back to "proposed a pair
               * trade" with both sides blank — reported as pair tiles not
               * showing their legs.
               *
               * Two shapes that were never checked against each other, because
               * nothing typed the boundary between them.
               */
              longLegs: pairLegs((item as any).long_legs),
              shortLegs: pairLegs((item as any).short_legs),
              sentiment: (item as any).sentiment ?? null,
            },
            {
              share: true,
              ask: true,
              // Only a quick thought can become a trade idea.
              promote: item.type === 'quick_thought',
              readthrough: !!source,
              // This surface has a detail shell, so it may offer to open one.
              openDetail: true,
            },
          )
          if (!built.ok) return null

          /**
           * A pair gets a chart PER LEG, not one chart for whichever side
           * happened to be first.
           *
           * The card's subject was `long_legs[0].asset`, so a long/short pair
           * showed the long leg's tape and nothing else — which quietly
           * asserts the trade is about that name. A pair is a claim about a
           * RELATIONSHIP, and the two tapes side by side in the carousel are
           * the evidence for it.
           */
          /**
           * A pair is ONE object, so it gets one structure and one leg list.
           *
           * It used to get a price pane PER LEG, so a two-leg pair paged
           * through two single-name charts and production's ten-leg group
           * would have paged through ten. That is "two independent cards glued
           * together" in carousel form: the reader swipes past a series of
           * individual names and is never shown the pair.
           *
           * The relative/spread visual that SHOULD lead this card is
           * deliberately absent. Not one live pair in production has cached
           * price history on both sides, so a normalised comparison would
           * render for zero real objects — see `canRepresentPairPerformance`,
           * which encodes the rule so the chart can slot in later without a
           * redesign. Nothing here reserves space for it.
           */
          const pairLegRows: PairLegRow[] = item.type === 'pair_trade'
            ? [
                ...((item as any).long_legs ?? []),
                ...((item as any).short_legs ?? []),
              ].map((l: any) => ({
                id: l?.id,
                action: l?.action ?? null,
                pair_leg_type: l?.pair_leg_type ?? null,
                status: l?.status ?? null,
                outcome: l?.outcome ?? null,
                symbol: l?.asset?.symbol ?? l?.symbol ?? null,
                proposed_weight: numOrNull(l?.proposed_weight),
                proposed_shares: numOrNull(l?.proposed_shares),
                target_price: numOrNull(l?.target_price),
                current_price: numOrNull(l?.asset?.current_price),
              } as PairLegRow & { target_price: number | null; current_price: number | null }))
            : []

          /**
           * A Legs pane whenever it carries MARKET CONTEXT the summary cannot.
           *
           * ── Why this came back for simple pairs ──────────────────────────
           *
           * It was dropped for 1x1 pairs one pass ago, correctly: the pane then
           * held only the two tickers the Pair summary already named, so it
           * repeated itself and cost a dot. That reasoning was about the
           * CONTENT, not about the pane.
           *
           * The pane now holds each leg's price, its target, its distance to
           * that target and its tape. None of that is on the Pair summary and
           * none of it fits there — so it earns its page again, on a simple
           * pair as much as on a basket.
           *
           * The gate is still "does it add anything": a leg contributes context
           * if it has a chartable tape, a price or a target. A pair whose legs
           * carry none of those gets no Legs pane, because it would be the old
           * duplicate again.
           */
          const legHasContext = (l: PairLegRow) =>
            !!(l as any).current_price || !!(l as any).target_price
            || !!priceIdentity((l.symbol ?? '').toUpperCase(), () => undefined).symbol

          const legPanes = item.type === 'pair_trade'
            && pairLegRows.length > 0
            && pairLegRows.some(legHasContext)
            ? [{
                id: 'legs',
                label: 'Legs',
                content: (
                  <PairLegsPane
                    legs={pairLegRows}
                    tradedSymbolOf={tradedSymbolOf}
                    factsFor={l => ({
                      currentPrice: (l as any).current_price ?? null,
                      targetPrice: (l as any).target_price ?? null,
                    })}
                    /* The same fullscreen chart every other surface opens, with
                       the leg's own series and the pane's selected window. No
                       pair-specific expanded chart exists. */
                    onExpandLeg={(symbol, series, activeRange) => setFsChart({
                      symbol,
                      companyName: null,
                      series,
                      bands: [],
                      markers: [],
                      initialRange: activeRange,
                    })}
                  />
                ),
              }]
            : []

          const ladder = ideaLadder(itemAsset?.id)
          const ideaSymbol = item.type === 'pair_trade' ? null : itemAsset?.symbol ?? null

          /**
           * Stance, maturity and family, resolved once and read throughout.
           */
          const ideaShape = ideaShapeFor({
            action: (item as any).action ?? null,
            stage: (item as any).stage ?? null,
            createdAt: item.created_at,
            targetPrice: numOrNull((item as any).target_price),
            ladderCaseCount: ideaLadder(itemAsset?.id)?.cases?.length ?? 0,
            hasPriceHistory: hasCachedHistory(itemAsset?.symbol),
          })

          const ideaEvo = ideaEvolution?.get(String(item.id)) ?? NO_EVOLUTION

          /**
           * Gone: the stance and maturity are both said above the chart now.
           *
           * These pills sat inside the visual pane and repeated two facts the
           * card had already stated — the stance, which now LEADS the headline
           * as "SELL DASH", and the maturity, which sits in the one
           * characteristics row with conviction. Two rows of identity, on the
           * pane whose whole job is the chart, on a card that was being
           * reported as over-stacked above its visual.
           *
           * The height goes to the chart, which is what the pane is for.
           */
          const ideaIdentity = null

          /**
           * The IDEA pane: the most explanatory representation of the claim.
           *
           * One primary visual per PANE — not one visual per card. That was
           * read too strictly and cost a scenario idea its tape, which is real
           * evidence a reader wants beside the ladder rather than instead of
           * it. The price pane below is a separate page, not a second picture
           * competing inside this one.
           *
           * `performance` has no entry here on purpose: for that family the
           * price path IS the idea, so it appears once, as the price pane, and
           * duplicating it would page the reader through the same chart twice.
           */
          /**
           * A pair has no IDEA pane: its headline already is one.
           *
           * The headline now states the expression in words — "Long MCD /
           * Short CMG" — with the author beneath it, the question above the
           * band and the rationale below. A pane repeating LONG MCD / SHORT
           * CMG under all of that is the same identity twice, which is the
           * duplication this card has already been through once.
           *
           * Dropping it also hands the band to the Legs chart, which is the
           * evidence on this card and was being squeezed by furniture.
           */
          const ideaPane = item.type === 'pair_trade'
            ? null
            : ideaShape.family === 'scenario' && ladder && ideaSymbol
              ? {
                  id: 'cases',
                  label: 'Cases',
                  content: (
                    <div className="h-full">
                      {ideaIdentity}
                      <ScenarioLadderPane
                        symbol={ideaSymbol}
                        price={ladder.price}
                        cases={ladder.cases as any}
                        expected={ladder.expected}
                        statedOn={ladder.statedOn}
                      />
                    </div>
                  ),
                }
              : ideaShape.family === 'target' && ideaSymbol
                ? {
                    id: 'target',
                    label: 'Target',
                    content: (
                      <div className="flex h-full flex-col">
                        {ideaIdentity}
                        <div className="min-h-0 flex-1">
                          <IdeaVisualPane
                            symbol={tradedSymbolOf(ideaSymbol)}
                            companyName={itemAsset?.company_name ?? null}
                            createdAt={item.created_at}
                            family="target"
                            stance={ideaShape.stance}
                            targetPrice={numOrNull((item as any).target_price)}
                            timeHorizon={(item as any).time_horizon ?? null}
                            onAvailability={noteHistory}
                          />
                        </div>
                      </div>
                    ),
                  }
                /**
                 * A narrative idea gets NO idea pane.
                 *
                 * The card body already carries the argument, and a pane
                 * repeating it is the duplicated thesis under an empty band
                 * reported from the phone. Narrative stays compact; if the name
                 * has a tape it still gets the price pane below, because that
                 * is a different page rather than a picture forced into the
                 * prose.
                 */
                : null

          /**
           * The PRICE pane, available to every single-asset idea with a tape.
           *
           * Rendered through `IdeaVisualPane` rather than the generic
           * `pricePane` so it reports availability the same way every other
           * idea visual does: a name with nothing cached collapses the pane on
           * the next render instead of paging the reader to two lines saying
           * there is no chart. That is what keeps a narrative idea free of a
           * phantom page while a scenario idea beside it keeps its tape.
           *
           * Deliberately NOT shown for `pair_trade`: a single-stock chart is
           * not an honest representation of a spread. Pairs keep their existing
           * per-leg panes until they get a visual concept of their own.
           */
          const idePriceEligible = item.type !== 'pair_trade' && !!ideaSymbol && hasCachedHistory(ideaSymbol)
          const ideaPricePane = idePriceEligible && ideaSymbol
            ? {
                id: 'price',
                label: 'Price',
                content: (
                  <div className="flex h-full flex-col">
                    {!ideaPane && ideaIdentity}
                    <div className="min-h-0 flex-1">
                      <IdeaVisualPane
                        symbol={tradedSymbolOf(ideaSymbol)}
                        companyName={itemAsset?.company_name ?? null}
                        createdAt={item.created_at}
                        family="performance"
                        stance={ideaShape.stance}
                        onAvailability={noteHistory}
                        /* The same fullscreen chart every other surface opens,
                           through the same state. Ideas contributes context —
                           the idea's own date as a marker — and forks nothing. */
                        onExpand={(series, activeRange) => setFsChart({
                          initialRange: activeRange,
                          symbol: tradedSymbolOf(ideaSymbol),
                          companyName: itemAsset?.company_name ?? null,
                          series,
                          bands: numOrNull((item as any).target_price) != null
                            ? [{ label: 'Target', price: numOrNull((item as any).target_price)!, kind: 'target' as const }]
                            : [],
                          markers: [{ date: item.created_at, label: 'Idea', kind: 'event' as const }],
                        })}
                      />
                    </div>
                  </div>
                ),
              }
            : null


          /**
           * A colleague's post is the most obviously answerable thing in the
           * feed, and it was the least answerable card in it.
           *
           * The post kinds carry "Ask" and "Share" in the menu, both of which
           * start a conversation somewhere else. Agreeing or disagreeing on the
           * spot is the response people actually have, and losing it is how a
           * desk ends up with six analysts who each assumed everyone else
           * agreed.
           */
          /**
           * A pair is answered as a PAIR, not as one of its legs.
           *
           * The idea verdict asks "where do you land on <symbol>", and the
           * card's symbol is the first long leg — so on a pair trade it asked
           * about half the trade and recorded the answer against that half. A
           * pair is a claim about a relationship; agreeing with the long side
           * is not agreeing with the trade.
           *
           * It is also the only thing on the card that moves it forward. The
           * legs chart and the rationale reads, and until now there was nothing
           * a colleague could do with it.
           */
          /**
           * How the pair is named in prose — from the real sides, not from a
           * long/short assumption.
           *
           * `pair_leg_type` is NULL on every production leg, so the side comes
           * from the action. One production group's surviving legs are two
           * buys and two sells, so "long X vs short Y" would have been wrong
           * about it; `pairSidesOf` reports what is actually there and empty
           * sides render as empty.
           */
          const pairStruct = item.type === 'pair_trade' ? pairSidesOf(pairLegRows) : null
          const pairSides = pairStruct
            ? [
                sideLabel(pairStruct.long, 2) && `Long ${sideLabel(pairStruct.long, 2)}`,
                sideLabel(pairStruct.short, 2) && `Short ${sideLabel(pairStruct.short, 2)}`,
              ].filter(Boolean).join(' vs ')
            : null

          /**
           * The question, from the ONE function the card's prompt also calls.
           *
           * `SignalCardView` hides the bar's own heading when
           * `card.prompt === question`, comparing strings — so a second copy of
           * the wording here would print the same question twice, about 100px
           * apart, in two type styles. It also means the wording follows
           * maturity in both places at once, and a PAIR is asked about the
           * relationship rather than about whichever leg happened to be first.
           */
          const ideaQuestion = ideaPromptFor({
            type: item.type,
            stage: (item as any).stage ?? null,
            symbol: itemAsset?.symbol ?? null,
            pairSides,
          }) ?? `Where do you land on ${itemAsset?.symbol ?? 'this'}?`

          /**
           * The pair's judgment, on the SAME grammar as every other card.
           *
           * Choose, optionally explain, `Submit response` in the footer. It
           * used to own an internal `Apply`, which is the duplication the
           * single-name pass removed — see `VerdictBar.externalCommit`. No
           * pair-specific response state exists; this is the same
           * `applyVerdict` and the same footer override.
           *
           * The four answers are about the RELATIONSHIP, because that is what
           * the object is. "Only one leg" is the one that would be meaningless
           * on a single name and is the most useful thing a reader can say
           * about a pair.
           */
          const pairVerdict = pairSides
            ? (
                <VerdictBar
                  question={ideaQuestion}
                  hideQuestion={built.card.prompt === ideaQuestion}
                  options={[
                    { key: 'pair_back', label: 'Back it', tone: 'affirm', disposition: 'settled',
                      consequence: 'Recorded against your name. It does not authorise anything.',
                      note: `${pairSides}: I would put this pair on as proposed.` },
                    { key: 'pair_sizing', label: 'Right idea, wrong size', tone: 'neutral', disposition: 'flagged',
                      consequence: 'Kept in your feed, quiet for a week.',
                      note: `${pairSides}: I agree with the relationship but not the sizing as proposed.` },
                    { key: 'pair_one_leg', label: 'Only one leg', tone: 'neutral', disposition: 'flagged',
                      consequence: 'Kept in your feed, quiet for a week.',
                      note: `${pairSides}: I would take one side of this rather than the pair.` },
                    { key: 'pair_no', label: 'Not convinced', tone: 'negate', disposition: 'flagged',
                      consequence: 'Comes back in a few days.',
                      note: `${pairSides}: I do not think this relationship holds and would argue the other side.` },
                  ]}
                  externalCommit
                  onPick={o => setIdeaJudgment(
                    o ? { cardId: built.card.id, option: o, note: '' } : null,
                  )}
                  onCommentaryChange={note => setIdeaJudgment(
                    prev => (prev && prev.cardId === built.card.id ? { ...prev, note } : prev),
                  )}
                  onRespond={(o, commentary) => applyVerdict(built.card, ideaQuestion, o, commentary)}
                />
              )
            : null

          const ideaVerdict = pairVerdict ?? (itemAsset?.symbol
            ? (
                <VerdictBar
                  question={ideaQuestion}
                  /**
                   * The card's prompt already asked this, above the band and in
                   * a style the reader meets first. `SignalCardView` compares
                   * the two strings, which is why both come from
                   * `ideaPromptFor` — see the builder.
                   */
                  hideQuestion={built.card.prompt === ideaQuestion}
                  options={[
                    { key: 'agree', label: 'Agree', tone: 'affirm', disposition: 'settled',
                      note: `${itemAsset.symbol}: I agree with this read.` },
                    { key: 'questions', label: 'Questions', tone: 'neutral', disposition: 'flagged',
                      note: `${itemAsset.symbol}: I have questions about this before I would back it.` },
                    { key: 'disagree', label: 'Not convinced', tone: 'negate', disposition: 'flagged',
                      note: `${itemAsset.symbol}: I do not agree with this read and would want to argue the other side.` },
                  ]}
                  /**
                   * The footer commits, not the bar. One completion control on
                   * screen at a time — see `VerdictBar.externalCommit`.
                   */
                  externalCommit
                  onPick={o => setIdeaJudgment(
                    o ? { cardId: built.card.id, option: o, note: '' } : null,
                  )}
                  onCommentaryChange={note => setIdeaJudgment(
                    prev => (prev && prev.cardId === built.card.id ? { ...prev, note } : prev),
                  )}
                  /* Retained for the default path and for a caller that opts
                     out; unused while `externalCommit` is set. */
                  onRespond={o => applyVerdict(built.card, ideaQuestion, o)}
                />
              )
            : null)

          // The post itself, in full. The body clamps to two lines, so on a
          // research note or a thesis update the card was showing an opening
          // clause and hiding the argument, on a surface whose whole point is
          // not having to navigate to read it.
          /**
           * What has moved since the idea was raised.
           *
           * Rendered only when the record can prove something — most ideas have
           * never been revised, and a strip that appears empty on three cards
           * out of four teaches people to skip the region it lives in.
           */
          const ideaUnchanged = unchangedThesisLine(ideaEvo, null)
          const ideaEvoPane = (ideaEvo.lines.length > 0 || ideaUnchanged)
            ? [{
                id: 'changed',
                label: 'What changed',
                content: (
                  <div className="flex h-full min-h-[92px] flex-col justify-center gap-2">
                    <IdeaEvolutionStrip
                      evolution={ideaEvo}
                      unchangedLine={ideaUnchanged}
                      className="flex-col !items-start gap-y-2"
                    />
                    <p className="text-[11px] leading-snug text-gray-400">
                      From the audit record. Previous values are not stored, so before-and-after
                      figures are not shown.
                    </p>
                  </div>
                ),
              }]
            : []

          const ideaDetailPanes = [
            ...ideaEvoPane,
            /* The threshold lives with the plan the gallery reads, so a
               fixture cannot mount a different set than the feed. */
            ...(built.card.body.length > IDEA_POST_PANE_MIN_BODY
              ? [{
                  id: 'post',
                  label: 'Post',
                  content: (
                    <p className="whitespace-pre-line text-[15px] leading-[1.55] text-gray-600 dark:text-gray-300">
                      {built.card.body}
                    </p>
                  ),
                }]
              : []),
            ...(ideaVerdict ? [{ id: 'verdict', label: 'Respond', content: ideaVerdict }] : []),
          ]

          return (
            <div
              key={item.id}
              className="h-full w-full"
              ref={track({ assetId: itemAssetId, authorId: itemAuthorId, kind: 'idea' })}
            >
              <SignalCardSection
                onFilterKind={pillFilterFor(entry)}
                card={built.card}
                /**
                 * One carousel: the tape, the post and the response.
                 *
                 * The tape only when there is a series — a sparkline under
                 * somebody's musing is decoration, which the builder already
                 * refuses to declare. Reported from a phone as "pair trade
                 * tiles are not showing interactive objects": the panes existed
                 * but sat in the lower region, which is the one that collapses.
                 */
                /**
                 * One deterministic order, and only panes that genuinely exist.
                 *
                 *   1. IDEA        the most explanatory representation
                 *   2. PRICE       the tape, where there is one
                 *   3. WHAT CHANGED only where the record can prove evolution
                 *   4. YOUR VIEW   the judgment
                 *
                 * Nothing is padded to reach four. A narrative idea on an
                 * uncached name is two pages; a scenario idea somebody has
                 * revised is four. The dots count what is there.
                 */
                panes={[
                  ...(ideaPane ? [ideaPane] : []),
                  ...(ideaPricePane ? [ideaPricePane] : []),
                  ...legPanes,
                  ...ideaDetailPanes,
                ]}
                /**
                 * The footer becomes the commit, and only while one is being
                 * composed on the pane that offers it.
                 *
                 * Off every other pane, so Cases / Price / What changed keep
                 * `Actions` — which is the right thing to reach for from all
                 * three. The label never names the answer: the selected chip is
                 * already lit directly above the button, and "Log Agree" would
                 * put the same fact on screen twice while making the control
                 * read as four different buttons depending on the tap before it.
                 */
                onPaneChange={paneId => setIdeaActivePane(prev => (
                  prev[built.card.id] === paneId ? prev : { ...prev, [built.card.id]: paneId }
                ))}
                primaryOverride={
                  (ideaActivePane[built.card.id] ?? '') === 'verdict'
                    && ideaJudgment?.cardId === built.card.id
                    ? {
                        id: 'submit_response',
                        label: ideaJudgmentSaving ? 'Saving…' : 'Submit response',
                        disabled: ideaJudgmentSaving,
                        run: () => void submitIdeaJudgment(built.card, ideaQuestion),
                      }
                    : null
                }
                onOpenAsset={(id, sym) => { note('open'); openAsset(id, sym) }}
                onCapture={setCaptureCtx}
                onSnooze={c => triageCard(c, 'snooze')}
                onDismiss={c => triageCard(c, 'dismiss')}
                onPrimary={(_card, actionId) => {
                  // Routed by action id so the rail's verbs survive the move.
                  switch (actionId) {
                    case 'share': note('share'); setShareItem(item); break
                    case 'ask': setAskItem(item); break
                    case 'promote': setPromoteItem(item); break
                    case 'readthrough': note('readthrough'); setReadthroughFor(item); break
                    // A real destination, which is what lets the label name one.
                    case 'open_idea':
                      note('open')
                      setIdeaDetailFor({ item, shape: ideaShape, card: built.card, evolution: ideaEvo, question: ideaQuestion })
                      break
                    default: note('open')
                  }
                }}
              />
            </div>
          )
  }

  return (
    // Column, not a positioning context with an overlay in it. The filter bar
    // below used to be `absolute top-0`, which kept it from scrolling away but
    // also took it out of layout — so it sat on top of the first tile's header
    // band, hiding the kind badge and attribution behind it. A flex column
    // gives it its own height and leaves the rest to the scroller, which is
    // what "above the scroller" was trying to express in the first place.
    <div className="relative h-full overflow-hidden flex flex-col">
      <PullToRefreshIndicator ref={indicatorRef as any} isRefreshing={isRefreshing} armed={armed} />

      {/* Active filter. Occupies its own row so it cannot scroll away and
          cannot cover the feed — a filter you cannot see is a feed that looks
          broken, and one that hides the tile beneath it is worse. */}
      {/* Always-present entry point. The chip filter below only appears once
          something is filtered, which is correct for a state indicator and
          wrong for a control — there was no way to *start* curating. */}
      {/* Shared with the "Back to Explore" bar that replaces this row while a
          tile is open, so the two cannot drift and resize the content under
          them. See `MODE_BAR`. */}
      <div className={MODE_BAR.BAR}>
        {/* The mode switch, in the open and one tap from anywhere.
            Not behind the overflow menu: it is one of two peer answers to
            "what am I doing here", and a browsing mode nobody can find is a
            browsing mode nobody uses. 32px tall so it costs one row rather
            than a band, and the safe-area inset above it is unchanged. */}
        <div data-feed-mode={mode} className="flex shrink-0 rounded-full bg-gray-100 p-0.5 dark:bg-gray-800">
          {(['curate', 'explore'] as const).map(m => (
            <button
              key={m}
              type="button"
              data-mode-option={m}
              aria-pressed={mode === m}
              onClick={() => {
                setMode(m)
                logPilotEvent({ eventType: 'feed_mode', organizationId: currentOrgId ?? null, metadata: { mode: m } })
              }}
              className={clsx(
                'h-7 rounded-full px-3 text-[12px] font-bold no-touch-target',
                mode === m
                  ? 'bg-white text-gray-900 shadow-sm dark:bg-gray-700 dark:text-white'
                  : 'text-gray-500 dark:text-gray-400',
              )}
            >
              {/* "Ideas", not "Curate". Curate is what the FILTER does — it
                  narrows the feed — and using the same word for the browsing
                  mode made two different controls claim one verb. The internal
                  key stays `curate` so telemetry and the filter sheet keep
                  their vocabulary. */}
              {m === 'curate' ? 'Ideas' : 'Explore'}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setFilterSheetOpen(true)}
          className="flex items-center gap-1.5 h-8 px-3 rounded-full bg-gray-100 dark:bg-gray-800 text-[12px] font-bold text-gray-700 dark:text-gray-200 no-touch-target"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          Curate
          {filterCount(feedFilter) > 0 && (
            <span className="px-1.5 rounded-full bg-primary-600 text-white text-[10px]">
              {filterCount(feedFilter)}
            </span>
          )}
        </button>
        {/*
          * The active family, in the bar rather than in a band of its own.
          *
          * ── Why it moved ──────────────────────────────────────────────────
          *
          * It was a full-width row under the mode switch: a second bar, in
          * inverted colours, permanently between the reader and the feed. On a
          * 390px screen that is a whole tile's worth of chrome to say one word,
          * and it pushed the first card down every time a filter was on —
          * reported as the band taking up too much space.
          *
          * It belongs here because this row already IS the feed's control
          * strip: the mode switch, Curate and Reset. The active filter is the
          * state those controls produce, so showing it beside them costs no
          * height at all and puts the thing and its undo in one place.
          *
          * Still `data-testid="active-filter-banner"` — same role, same tests,
          * a different position.
          */}
        {(tileFamily || kindFilter) && (
          <button
            type="button"
            data-testid="active-filter-banner"
            onClick={() => { clearTileFamily(); setKindFilter(null) }}
            className="flex min-w-0 items-center gap-1 h-8 px-2.5 rounded-full bg-gray-900 text-white dark:bg-gray-700 text-[12px] font-bold no-touch-target"
          >
            <span className="truncate">
              {tileFamily
                ? familyLabel(tileFamily) ?? tileFamily
                : CATEGORY_LABEL[kindFilter as FeedCategory] ?? kindFilter}
            </span>
            <X className="h-3 w-3 shrink-0" strokeWidth={2.5} />
          </button>
        )}
        {filterCount(feedFilter) > 0 && (
          <button
            type="button"
            data-testid="feed-filter-reset"
            /**
             * Through `clearTileFamily`, not a bare `setTileFamily(null)`.
             *
             * A React-state-only clear leaves `family` in the continuity record,
             * so the filter the reader just reset came back on the next mount
             * with no pill lit and no band to say why. Every visible way out of
             * a family goes through the one canonical clear.
             */
            onClick={() => { setFeedFilter(EMPTY_FILTER); clearTileFamily() }}
            className="text-[12px] font-semibold text-gray-500 dark:text-gray-400 underline underline-offset-2 no-touch-target"
          >
            Reset
          </button>
        )}

      </div>

      {/* The focused Explore tile, over Explore.
          ── Why an overlay and not a route ──────────────────────────────────
          Explore is preview -> rich tile -> asset page, and the middle step
          only works if the mosaic survives it: a reader who opens a tile,
          decides it is not interesting and closes it must land exactly where
          they were. A route change loses the scroll position and the category,
          and puts the browser's back stack between them and the page.
          Not a snap container either. One card does not need a feed, and
          wrapping it in one would put mandatory snapping around a single tile.
      */}
      {mode === 'explore' && exploreFocus && (
        <ExploreExpansion
          origin={exploreOrigin}
          label={exploreFocus.title}
          /**
           * Re-measured at dismiss, not reused from the tap.
           *
           * The mosaic is still mounted and still scrollable behind the sheet,
           * so the tile may be somewhere else — or off-screen entirely — by the
           * time the reader closes. Reading it again means the card returns to
           * where the tile IS rather than where it was.
           */
          measureOrigin={() => measureTile(
            document.querySelector(`[data-explore-tile="${exploreFocus.id}"]`),
          )}
          onClose={() => { setExploreFocus(null); setExploreOrigin(null) }}
        >
        <div className="flex h-full flex-col bg-white dark:bg-gray-900" data-explore-focus>
          {/* No header bar. `ExploreExpansion` owns the way out — one control,
              one reverse transition — and a second bar above the card was
              chrome stacked on chrome. */}
          <div className="min-h-0 flex-1">
            {(() => {
              /**
               * The SAME card Curate would render, found by matching the
               * preview back to the entry it came from.
               *
               * Matched on asset and ranked signal type, because those are what
               * both sides agree on: `rankInputFor` gives every feed entry a
               * type and an id, and an Explore item's `dedupeKey` is built from
               * the same signal type and asset. Rebuilding the card from the
               * preview instead would mean a second copy of every builder.
               *
               * A preview with no matching entry — a post, an aggregate, a
               * template with no ticker — falls back to what the preview itself
               * knows. That is honest: the alternative is inventing a card.
               */
              const match = findExploreMatch(
                exploreFocus,
                allEntriesRef.current as any[],
                e => {
                  const input = rankInputFor(e)
                  return { type: input.type, id: input.id, symbol: symbolOfEntry(e) }
                },
              )
              /**
               * Rendered only if it actually renders.
               *
               * ── The blank screen this removes ─────────────────────────────
               *
               * This was `if (match) return renderEntry(match)`, and
               * `renderEntry` returns `null` for an idea whose card the builder
               * declines to gate through — `buildIdeaCard` refuses a post with
               * no substantive words (`content_quality`), and Explore's own
               * intake keeps such a post because it HAS an asset. So a trade
               * idea with an empty rationale tiled fine, matched fine, and
               * opened a full-screen white overlay with a back button and
               * nothing else. Proven against the builder, not inferred.
               *
               * A truthy match also meant the fallback below could never run in
               * that case, which is the part that made it a blank rather than a
               * degraded panel: the honest fallback was already written and was
               * unreachable precisely when it was needed.
               */
              const rendered = match ? renderEntry(match) : null
              if (rendered) return rendered
              /**
               * No feed entry answers this preview, or none that can be drawn —
               * so state what the preview knows and route to the object, rather
               * than apologising for not having a card.
               *
               * The matcher can only re-render what Curate is currently
               * carrying. An item outside that pool — a trade idea the feed has
               * not surfaced, a post older than the window — used to reach a
               * screen reading "This one lives on its own surface", which is a
               * tile that looked tappable answering with an apology after the
               * reader had already spent the tap.
               *
               * Every asset-scoped item HAS a real destination: the asset page.
               * That is where the idea, the note and the thesis actually live,
               * and it is the same route `open_asset` uses everywhere else. The
               * detail states what the preview knows and offers that route as
               * an explicit action rather than performing it on tap, which is
               * the order this mode has everywhere: preview, detail, leave.
               */
              /**
               * The preview's own facts, expanded — not the preview enlarged.
               *
               * This was a headline, a clause, a company name and one button.
               * `ExploreItem` already carries the modelled ladder, the horizon
               * dates, the benchmark weight, the review date, the proposal's
               * stage, the portfolio and its weight — all of which the tile
               * drops for want of room, and none of which needed fetching.
               * See `ExploreDetail`.
               */
              return (
                <ExploreDetail
                  item={exploreFocus}
                  now={Date.now()}
                  /**
                   * The chart the tile could not fit.
                   *
                   * The sheet was rendering `ExploreVisualBlock` at the tile's
                   * own size, so opening a card added facts and no better
                   * picture — the one thing a full screen is for. Same plan as
                   * the tile (`exploreSparkPlan`), so the window and its anchor
                   * are identical; only the height changes. A name with no
                   * cached closes renders nothing here, exactly as on the tile.
                   */
                  chart={(() => {
                    const plan = exploreSparkPlan(exploreFocus, Date.now())
                    if (plan.form === 'none' || !exploreFocus.symbol) return undefined
                    return (
                      <TileSparkline
                        symbol={exploreFocus.symbol}
                        form="detail"
                        since={plan.since}
                        sinceLabel={plan.sinceLabel}
                      />
                    )
                  })()}
                  onOpenAsset={openAsset}
                  /* The same sheet the card footer opens, so an item the
                     matcher could not answer still offers capture, prompts and
                     lists rather than a single route out. */
                  onActions={a => setCaptureCtx({
                    assetId: a.assetId, symbol: a.symbol, name: a.name,
                  })}
                  /* Resolved through the same function the tile tap uses, so
                     the reader gets the same position line by either route
                     rather than one of them quietly shipping without it. */
                  onReadArticle={url => {
                    const a = resolveExploreItem(exploreFocus)
                    setExploreArticle({
                      url,
                      title: exploreFocus.title ?? null,
                      source: exploreFocus.source?.label ?? null,
                      desk: a.do === 'article' ? enrichDesk(a.desk) : null,
                    })
                  }}
                />
              )
            })()}
          </div>
        </div>
        </ExploreExpansion>
      )}

      {/* First-session coverage, above the scroller.
          Outside the snap container deliberately: the scroller is
          `snap-mandatory`, so its first child gets snapped past before anyone
          sees it — the debug counter learned this the same way. Renders
          nothing once the user has any coverage, which is most sessions.

          On the feed rather than behind a nav item because this IS the screen
          a phone user lands on, the feed is what coverage changes, and a setup
          prompt filed under a menu is a setup prompt nobody opens. No
          `onGoToIdeas`: they are already here. */}
      {/* Coverage only. The pilot mission is NOT here: while it is unfinished
          this dashboard does not render at all, and `MobilePilotHome` is the
          phone's home instead. Stacking guidance on top of a full feed was the
          arrangement that put three unrelated invitations on one phone
          screen. */}
      <div className="flex-shrink-0 px-3 pb-1.5 empty:hidden">
        <FirstSessionCoveragePrompt variant="sheet" />
      </div>

      {/* Explore replaces the snap scroller entirely rather than wrapping it.
          The two modes are different layouts with different scroll owners, and
          nesting one inside the other is how gesture architecture leaks — the
          snap container would still be there, still mandatory, still claiming
          one viewport per child. */}
      {mode === 'explore' ? (
        <MobileExplore
          // The real fetcher, injected — see MobileExplore.
          renderSparkline={(sym, { feature, form, since, sinceLabel, fallback }) => (
            <TileSparkline
              symbol={sym}
              feature={feature}
              form={form}
              since={since}
              sinceLabel={sinceLabel}
              fallback={fallback}
            />
          )}
          candidates={exploreCandidates}
          category={exploreCategory}
          onCategoryChange={setExploreCategory}
          onOpen={openExploreItem}
          expandedId={exploreFocus?.id ?? null}
          onTelemetry={(eventType, metadata) =>
            // Product telemetry, never `audit_events`. Browsing is not
            // investment judgment, and putting it in the research record would
            // make every future reader filter it out before counting anything.
            logPilotEvent({ eventType, organizationId: currentOrgId ?? null, metadata })}
        />
      ) : (
      <>
      {/* ABOVE the scroller, not inside it.
          It was the scroller's first child, and the scroller is
          `snap-mandatory` — so the browser snapped past it to the first card
          the instant the feed rendered and it was never on screen for a frame.
          It shipped, it rendered, and it could not be seen. Which is the third
          time in this sequence the diagnostic has failed for the same shape of
          reason as the thing it was meant to diagnose.

          A count per stage, behind ?debug=1.
          ── Why this exists ─────────────────────────────────────────────────
          "I still see no trade ideas" has now been answered five times with a
          different real cause each time — the status rule, the time window,
          diversity deleting rather than deferring, adapter type mismatches,
          and an 18-hour half-life applied to something that does not decay.
          Every one was a genuine defect and none was the whole answer, because
          each was diagnosed by reading code rather than by measuring where the
          rows actually stop.
          A phone has no console and no network tab, so the reader cannot tell
          "the query returned nothing" from "the ranking buried it" from "I am
          looking at a cached bundle". These six numbers separate those cases in
          one glance. Query-string gated, so it costs nothing to leave in. */}
      {debugOn && (
        <div
          data-slot="feed-diagnostics"
          className="shrink-0 bg-gray-900 px-3 py-1.5 font-mono text-[10px] leading-tight text-emerald-300"
        >
          build {import.meta.env.MODE} · raw {items.length} · substantive {substantive.length}
          {' · '}visible {visibleItems.length}
          {' · '}ideas {visibleItems.filter((i: any) => i.type === 'trade_idea').length}
          {' / '}pairs {visibleItems.filter((i: any) => i.type === 'pair_trade').length}
          {' · '}news {(newsItems ?? []).length} for {newsSymbols.length} syms
          {' · '}entries {feedEntries.length}
        </div>
      )}

      {/* min-h-0 matters: a flex child defaults to min-height:auto, which lets
          it grow to its content instead of scrolling, and the snap sections
          inside are full-height by definition. Without it the scroller has no
          bounded height and every tile spills. */}
      <div
        ref={attachScroller}
        // Mandatory snapping stays.
        //
        // It was briefly relaxed to `proximity` on the theory that mandatory
        // snapping was what made the feed read as a stack of full-screen
        // alerts. It was not: the full-screen CARDS were, and once a compact
        // card is 380px the next one is already visible below it while the
        // current one sits snapped to the top. Proximity bought nothing and
        // cost the "one swipe advances exactly one tile" guarantee, which two
        // gesture tests and every reader's muscle memory depend on.
        /**
         * `no-scrollbar`, because this is a reels surface.
         *
         * The feed is one tile per screen advanced by swipe, and a scrollbar
         * track down the right edge tells the reader they are in a document.
         * They are not: there is no position to keep and nothing to drag to.
         * The bar is also a native affordance we cannot style consistently
         * across iOS and Android, so it reads as chrome that leaked in.
         *
         * Hiding it changes nothing about the scrolling itself — the element
         * still scrolls, still snaps, and still arbitrates gestures exactly as
         * before. Only the indicator is gone.
         */
        className="no-scrollbar flex-1 min-h-0 overflow-y-auto snap-y snap-mandatory overscroll-contain"
      >
        {/* Scenario cards are ranked with everything else — see renderScenarioCard. */}

        {/* A filter that matches nothing SAYS so.
            ── Why this needs its own state ─────────────────────────────────
            The "Nothing in your feed yet" guard above tests the SOURCES, so a
            feed with plenty in it that has been narrowed to zero fell past it
            and rendered an empty snap scroller: a blank screen with a filter
            chip on it, which reads as the feed being broken rather than as an
            answer.
            And it IS an answer. Selecting Target expired and being told there
            are none is the reader learning something true about their book —
            which is the whole reason the Signal list offers every type rather
            than only the ones already on screen. A question you cannot ask has
            no answer; a question that answers "none" has one. */}
        {feedEntries.length === 0 && (
          <div
            data-testid="feed-filter-empty"
            className="flex h-full w-full snap-start flex-col items-center justify-center px-8 text-center"
          >
            <Lightbulb className="mb-3 h-10 w-10 text-amber-400" />
            <p className="text-sm font-medium text-gray-700 dark:text-gray-200">
              No tiles match this filter
            </p>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Nothing in your feed is a {activeFilterLabel} right now. That is an
              answer, not a gap — the finding simply is not there today.
            </p>
            <button
              type="button"
              data-testid="feed-filter-clear"
              // Same canonical clear as the band's, for the same reason: the
              // family has to leave the remembered record, not just the render.
              onClick={() => { setFeedFilter(EMPTY_FILTER); setKindFilter(null); clearTileFamily() }}
              className="mt-4 h-11 rounded-xl border border-gray-300 px-4 text-[14px] font-semibold text-gray-700 dark:border-gray-600 dark:text-gray-200"
            >
              Clear filters
            </button>
          </div>
        )}

        {/* Windowed. A tile is one of three declared heights and a collapsed
            slot occupies exactly that same box, so no scroll offset moves —
            see FeedSlot for why that exactness matters on a snap scroller. */}
        {feedEntries.map((entry, i) => (
          <FeedSlot
            key={feedKeys[i]}
            root={scroller}
            // The first two screens are present in the first paint; the rest
            // arrive as the observer reaches them.
            initiallyNear={i < 2}
            /**
             * Sized from the entry, not from the mounted card.
             *
             * `rankInputFor` is already the one place that names every entry's
             * type — the ranker calls it for all of them on every pass — so
             * reading the tier from it costs nothing and, crucially, is
             * available for slots whose card has never been built. Falls
             * through to `signalTypeOf` and then to `full`, which is one
             * viewport: an entry nobody can classify keeps today's layout.
             */
            /**
             * Shared requirements, resolved against the feed's own box.
             *
             * This was `cardTier(SignalType)` — a table that mapped a family
             * to a fixed height, so a sparse card of a "tall" type kept the
             * tall shell and a growing spacer filled it. The adapter describes
             * what the entry CONTAINS; `resolveTile` turns that plus the
             * container into pixels. Neither step can see a height.
             */
            requirement={tileRequirementFor(entry)}
            container={feedContainer}
            // The identity the continuity store speaks, published where it can
            // be measured. See `currentAnchorKey`.
            slotKey={feedKeys[i]}
            render={() => renderEntry(entry)}
          />
        ))}

        <div ref={setSentinel} className="h-px" />
      </div>
      </>
      )}

      {/* The expanded chart. One shell for every card kind — see
          FullscreenChart for why the overlays are parameters rather than
          variants. Closing restores the card and the feed untouched, because
          nothing about the feed changed while it was open. */}
      <FullscreenChart
        initialRange={fsChart?.initialRange ?? undefined}
        open={fsChart !== null}
        onClose={() => setFsChart(null)}
        symbol={fsChart?.symbol ?? ''}
        companyName={fsChart?.companyName}
        series={fsChart?.series ?? []}
        bands={fsChart?.bands}
        markers={fsChart?.markers}
      />

      {/* The target and case editor, over the card.
          The real one — `MobileCaseTargets` writes through
          `useAnalystPriceTargets`, so a save here is a save. `viewFilter` is
          the reader's own id because editing requires it; the aggregated view
          is read-only and would give them a sheet they cannot type in.
          A sheet is one of the two places a vertical scroller is legitimate on
          this surface: it is an overlay, not a member of the snap feed. */}
      <BottomSheet
        open={targetSheet !== null}
        onClose={() => setTargetSheet(null)}
        title={targetSheet ? `${targetSheet.symbol} price target` : ''}
        /**
         * Opens near full height, not at 70%.
         *
         * Editing a case opens a keyboard, and a software keyboard takes about
         * the bottom 40% of a phone. A sheet that starts at 70% then loses 40%
         * of the screen leaves roughly a third of itself visible — which is
         * where the case list, the value being edited and the save control all
         * have to fit. Reported as the keyboard blocking most of what the user
         * needs to see.
         *
         * The lower stop is gone rather than reordered: there is no reading
         * mode for this sheet, only an editing one, and offering a size that
         * cannot be typed in is offering a broken state.
         */
        snapPoints={[0.95]}
        /**
         * The sheet keeps its height when the keyboard opens.
         *
         * `avoidKeyboard` shrinks the sheet to sit above the keyboard, which
         * is right for a short sheet and wrong for an editor: a 95% sheet
         * became roughly half a screen the moment a field was tapped, and the
         * case list, the value and the save control all had to fit in what was
         * left. Reported as the drawer shrinking on the pencil.
         *
         * Held at full height, the keyboard simply overlaps the bottom of it,
         * and the focused field scrolls up into the visible part — see the
         * `focusin` handler in BottomSheet, which is what makes this safe.
         */
        avoidKeyboard={false}
        aria-label="Price target editor"
      >
        {targetSheet && (
          <div data-slot="target-sheet" className="px-3 pb-6">
            <MobileCaseTargets
              assetId={targetSheet.assetId}
              currentPrice={targetSheet.price}
              viewFilter={userId ?? 'aggregated'}
              /* Records the pending judgment only once a case is genuinely
                 saved. Dismissing the sheet leaves target, cases, signal and
                 judgment untouched. */
              onSaved={() => {
                const p = targetSheet.pending
                if (!p) return
                void p.commit(p.resolution)
                setTargetSheet(null)
              }}
            />

            {/* A case the ladder does not have yet.
                The editor lists and edits what exists; extending the ladder is
                the one thing it could not do, so a reader who decided the
                spread needed a fourth case had to leave for the asset page —
                from a drawer they opened precisely to work on that ladder.
                It opens the same drawer the card's "+" does, which stacks
                above this one because it is rendered after it. Deliberate: the
                target editor stays mounted underneath, so dismissing the new
                case returns to the ladder rather than to the feed. */}
            <button
              type="button"
              data-slot="target-sheet-add-case"
              onClick={() => setNewCaseSheet({
                assetId: targetSheet.assetId,
                symbol: targetSheet.symbol,
                seedPrice: targetSheet.price,
              })}
              className="mt-5 h-11 w-full rounded-xl border border-dashed border-gray-300 text-[14px] font-bold text-gray-600 dark:border-gray-600 dark:text-gray-300"
            >
              + Add a case
            </button>
          </div>
        )}
      </BottomSheet>

      {/* What the answer produced, and the one thing to do with it.
          ── Why a toast and not a card state ──────────────────────────────
          The card that produced the thought may already have scrolled out of
          the windowed set, and the reader's attention has moved on with it.
          The offer to share belongs where they are looking now, and it has to
          be dismissible without being the point — sharing is deliberate, and
          most judgments are never shared. */}
      {lastThought && (
        <div
          data-slot="judgment-thought-toast"
          role="status"
          className="pointer-events-auto fixed inset-x-3 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 flex items-center gap-3 rounded-xl bg-gray-900 px-3 py-2.5 text-white shadow-lg dark:bg-gray-800"
        >
          <span className="min-w-0 flex-1 text-[13px] font-medium">
            Saved to your thoughts
            {lastThought.symbol ? ` on ${lastThought.symbol}` : ''}
            {/* Said out loud, because the default is the part people need to
                trust before they will answer honestly. */}
            <span className="ml-1 text-gray-400">· private</span>
          </span>
          <button
            type="button"
            data-slot="judgment-thought-share"
            onClick={() => {
              setShareItem({ id: lastThought.id, type: 'quick_thought', title: 'Thought' } as any)
              setLastThought(null)
            }}
            className="shrink-0 rounded-lg bg-white/15 px-2.5 py-1.5 text-[13px] font-bold text-white no-touch-target"
          >
            Share
          </button>
          <button
            type="button"
            data-slot="judgment-thought-dismiss"
            aria-label="Dismiss"
            onClick={() => setLastThought(null)}
            className="shrink-0 rounded-lg px-1.5 py-1.5 text-[13px] font-semibold text-gray-400 no-touch-target"
          >
            ✕
          </button>
        </div>
      )}

      {/* Adding a case, in a drawer.
          A case is a name AND a number, and collecting both in a chip row on a
          card with one screen put a text input under the keyboard. Here there
          is room, the sheet holds its height, and the fields scroll above the
          keyboard like every other editor on this surface. */}
      <BottomSheet
        open={newCaseSheet !== null}
        onClose={() => { setNewCaseSheet(null); setNewCaseName(''); setNewCasePrice(''); setNewCaseProbability(''); setNewCaseReasoning('') }}
        title={newCaseSheet ? `New case for ${newCaseSheet.symbol}` : ''}
        // Full height. At 0.6 the keyboard covered the price field the moment
        // the name was typed, which is the failure the whole drawer exists to
        // avoid.
        snapPoints={[0.95]}
        avoidKeyboard={false}
        aria-label="Add a case"
      >
        {newCaseSheet && (
          <div data-slot="new-case-sheet" className="px-4 pb-6">
            <label className="block text-[11px] font-bold uppercase tracking-wide text-gray-400">
              Case name
            </label>
            <input
              data-slot="new-case-name"
              autoFocus
              value={newCaseName}
              onChange={e => setNewCaseName(e.target.value)}
              placeholder="Bull, Downside, Break-up…"
              className="mt-1 h-11 w-full rounded-lg border border-gray-300 px-3 text-[15px] dark:border-gray-600 dark:bg-gray-900"
            />

            <label className="mt-4 block text-[11px] font-bold uppercase tracking-wide text-gray-400">
              Price
            </label>
            <input
              data-slot="new-case-price"
              inputMode="decimal"
              value={newCasePrice}
              onChange={e => setNewCasePrice(e.target.value)}
              placeholder={newCaseSheet.seedPrice != null ? newCaseSheet.seedPrice.toFixed(2) : '0.00'}
              className="mt-1 h-11 w-full rounded-lg border border-gray-300 px-3 text-[15px] tabular-nums dark:border-gray-600 dark:bg-gray-900"
            />
            {/* Seeded from the current price when left blank. A case with no
                number is not a case, and where it trades is the only honest
                starting point. */}
            <p className="mt-1 text-[11px] text-gray-400">
              Leave blank to start from the current price.
            </p>

            {/* The rest of what a stored target actually carries.
                `analyst_price_targets` holds a horizon, a probability and the
                reasoning alongside the number — a case created without them is
                a bare figure somebody has to interpret later, which is the
                complaint this whole area started from. All optional: a target
                with only a price is still a target. */}
            {/* Horizon: the presets the rest of the product stores.
                It was a free-text box. `analyst_price_targets` does not store
                prose here — every row in production is a preset string with a
                matching `timeframe_type`: "12 months" (21 rows), "6 months"
                (7), "3 months" (1). Typing "a year" would have written a value
                nothing else can read, and the separate rolling/dated toggle
                beside it wrote `is_rolling` without ever setting
                `timeframe_type`, which is why "ends on a date" did nothing.
                One control, three shapes, and each writes the trio the schema
                actually expects. */}
            <label className="mt-4 block text-[11px] font-bold uppercase tracking-wide text-gray-400">
              Horizon
            </label>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {['3 months', '6 months', '12 months', '24 months'].map(tf => (
                <button
                  key={tf}
                  type="button"
                  data-slot="new-case-timeframe"
                  data-timeframe={tf}
                  aria-pressed={newCaseHorizon === tf}
                  onClick={() => setNewCaseHorizon(tf)}
                  className={
                    'h-10 rounded-lg px-3 text-[13px] font-bold transition-colors '
                    + (newCaseHorizon === tf
                      ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                      : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300')
                  }
                >
                  {tf.replace(' months', 'M')}
                </button>
              ))}
              {([['rolling', 'Rolling'], ['date', 'By a date']] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  data-slot={`new-case-horizon-${key}`}
                  aria-pressed={newCaseHorizon === key}
                  onClick={() => setNewCaseHorizon(key)}
                  className={
                    'h-10 rounded-lg px-3 text-[13px] font-bold transition-colors '
                    + (newCaseHorizon === key
                      ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                      : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300')
                  }
                >
                  {label}
                </button>
              ))}
            </div>
            {newCaseHorizon === 'date' && (
              <input
                data-slot="new-case-target-date"
                type="date"
                value={newCaseDate}
                onChange={e => setNewCaseDate(e.target.value)}
                className="mt-2 h-11 w-full rounded-lg border border-gray-300 px-3 text-[15px] dark:border-gray-600 dark:bg-gray-900"
              />
            )}

            <label className="mt-4 block text-[11px] font-bold uppercase tracking-wide text-gray-400">
              Probability
            </label>
            <input
              data-slot="new-case-probability"
              inputMode="decimal"
              value={newCaseProbability}
              onChange={e => setNewCaseProbability(e.target.value)}
              placeholder="%"
              className="mt-1 h-11 w-full rounded-lg border border-gray-300 px-3 text-[15px] tabular-nums dark:border-gray-600 dark:bg-gray-900"
            />

            <label className="mt-4 block text-[11px] font-bold uppercase tracking-wide text-gray-400">
              Reasoning
            </label>
            <textarea
              data-slot="new-case-reasoning"
              rows={3}
              value={newCaseReasoning}
              onChange={e => setNewCaseReasoning(e.target.value)}
              placeholder="What has to be true for this case."
              className="mt-1 w-full resize-none rounded-lg border border-gray-300 px-3 py-2 text-[15px] dark:border-gray-600 dark:bg-gray-900"
            />

            <button
              type="button"
              data-slot="new-case-save"
              disabled={!newCaseName.trim()}
              onClick={() => {
                const typed = parseNumericEntry(newCasePrice)
                void addCase(newCaseSheet.assetId, newCaseName, typed ?? newCaseSheet.seedPrice, {
                  horizon: newCaseHorizon,
                  probability: parseNumericEntry(newCaseProbability),
                  reasoning: newCaseReasoning.trim() || null,
                })
                setNewCaseSheet(null); setNewCaseName(''); setNewCasePrice(''); setNewCaseProbability(''); setNewCaseReasoning('')
              }}
              className="mt-5 h-11 w-full rounded-xl bg-primary-600 text-[15px] font-bold text-white disabled:opacity-40"
            >
              Add case
            </button>
          </div>
        )}
      </BottomSheet>

      {/* The thesis, editable in place.
          Near-full height for the same reason the case editor is: this opens a
          keyboard, and a sheet that starts lower loses most of itself to it.
          `viewFilter` is the reader's own id because editing requires it — the
          aggregated view is read-only, and opening a field somebody cannot
          type in is the failure this replaces. */}
      <BottomSheet
        open={thesisSheet !== null}
        onClose={() => setThesisSheet(null)}
        title={thesisSheet ? `${thesisSheet.symbol} thesis` : ''}
        snapPoints={[0.95]}
        // Same reasoning as the target editor: hold the height, scroll the
        // field. Three text areas shrunk to half a screen is unusable.
        avoidKeyboard={false}
        aria-label="Thesis editor"
      >
        {thesisSheet && (
          <div data-slot="thesis-sheet" className="px-1 pb-6">
            {/* The organisation's OWN research template for this asset, not a
                guess at what a thesis contains.
                It was three hardcoded sections — thesis, where we differ,
                risks — which is a reasonable shape and not necessarily THIS
                firm's. `MobileCaseView` is what the asset page renders: it
                loads the template, so a desk that has added a "Competitive
                position" field gets that field here too, with the same write
                path, the same draft/publish split and the same visibility. */}
            <MobileCaseView assetId={thesisSheet.assetId} symbol={thesisSheet.symbol} focus="thesis" />
          </div>
        )}
      </BottomSheet>

      <FeedCaptureSheet
        open={captureCtx !== null}
        onClose={() => setCaptureCtx(null)}
        assetId={captureCtx?.assetId}
        assetSymbol={captureCtx?.symbol}
        assetName={captureCtx?.name}
        initialKind={captureCtx?.kind ?? null}
        initialNote={captureCtx?.note ?? null}
        /* The same `openAsset` the footer's `Open TICKER` button called, so
           the destination and whatever engagement it records are unchanged —
           only where the reader taps it has moved. */
        onOpenAsset={openAsset}
      />

      {/*
        The full idea, over the feed.
        ── Why an overlay and not a tab ───────────────────────────────────────
        The reader's place in the feed is the thing they lose by navigating, and
        it is the reason the old "Open idea" button was worth fixing rather than
        deleting. A fixed overlay keeps the scroller mounted underneath, so
        Back returns to the same card at the same offset — the same shape
        Explore's focus view settled on.
      */}
      {ideaDetailFor && (
        <div className="fixed inset-0 z-50 bg-white dark:bg-gray-900" data-idea-detail-overlay>
          <IdeaDetail
            shape={ideaDetailFor.shape}
            headline={ideaDetailFor.card.headline}
            symbol={ideaDetailFor.item?.asset?.symbol ?? null}
            companyName={ideaDetailFor.item?.asset?.company_name ?? null}
            thesis={ideaDetailFor.item?.thesis_text ?? null}
            rationale={ideaDetailFor.item?.rationale ?? ideaDetailFor.card.body}
            authorName={ideaDetailFor.card.provenance?.actor?.name ?? null}
            portfolioName={ideaDetailFor.item?.portfolio?.name ?? null}
            createdAt={ideaDetailFor.item.created_at}
            targetPrice={numOrNull(ideaDetailFor.item?.target_price)}
            timeHorizon={ideaDetailFor.item?.time_horizon ?? null}
            conviction={ideaDetailFor.item?.conviction ?? null}
            proposedWeight={numOrNull(ideaDetailFor.item?.proposed_weight)}
            collaboratorCount={(ideaDetailFor.item?.collaborators ?? []).length}
            evolution={ideaDetailFor.evolution}
            unchangedLine={unchangedThesisLine(ideaDetailFor.evolution, null)}
            visual={ideaDetailFor.item?.asset?.symbol && ideaDetailFor.shape.family !== 'narrative' ? (
              ideaDetailFor.shape.family === 'scenario' && ideaLadder(ideaDetailFor.item.asset.id) ? (
                <ScenarioLadderPane
                  symbol={ideaDetailFor.item.asset.symbol}
                  price={ideaLadder(ideaDetailFor.item.asset.id)!.price}
                  cases={ideaLadder(ideaDetailFor.item.asset.id)!.cases as any}
                  expected={ideaLadder(ideaDetailFor.item.asset.id)!.expected}
                  statedOn={ideaLadder(ideaDetailFor.item.asset.id)!.statedOn}
                />
              ) : (
                <IdeaVisualPane
                  symbol={tradedSymbolOf(ideaDetailFor.item.asset.symbol)}
                  companyName={ideaDetailFor.item.asset.company_name ?? null}
                  createdAt={ideaDetailFor.item.created_at}
                  family={ideaDetailFor.shape.family === 'target' ? 'target' : 'performance'}
                  stance={ideaDetailFor.shape.stance}
                  targetPrice={numOrNull(ideaDetailFor.item?.target_price)}
                  timeHorizon={ideaDetailFor.item?.time_horizon ?? null}
                />
              )
            ) : null}
            respond={(
              <VerdictBar
                question={ideaDetailFor.question}
                options={[
                  { key: 'idea_back', label: "I'd back it", tone: 'affirm', disposition: 'settled',
                    note: `${ideaDetailFor.item?.asset?.symbol ?? 'This idea'}: I would back this as proposed.`,
                    consequence: 'Recorded against your name and kept out of your feed for a fortnight. It does not authorise anything.' },
                  { key: 'idea_needs_work', label: 'Needs more work', tone: 'neutral', disposition: 'flagged',
                    note: `${ideaDetailFor.item?.asset?.symbol ?? 'This idea'}: I agree with the direction but the case needs more work.`,
                    consequence: 'Kept in your feed, quiet for a week.' },
                  { key: 'idea_discuss', label: "Let's discuss", tone: 'neutral', disposition: 'flagged',
                    note: `${ideaDetailFor.item?.asset?.symbol ?? 'This idea'}: I want to talk this through before I take a view.`,
                    consequence: 'Comes back in a few days.' },
                  { key: 'idea_pass', label: 'Not for me', tone: 'negate', disposition: 'settled',
                    note: `${ideaDetailFor.item?.asset?.symbol ?? 'This idea'}: not one for me.`,
                    consequence: 'Stops asking you. Says nothing about whether the desk should do it.' },
                ]}
                onRespond={o => applyVerdict(ideaDetailFor.card, ideaDetailFor.question, o)}
              />
            )}
            onBack={() => setIdeaDetailFor(null)}
            onOpenAsset={() => {
              const a = ideaDetailFor.item?.asset
              setIdeaDetailFor(null)
              if (a?.id) openAsset(a.id, a.symbol)
            }}
          />
        </div>
      )}

      {shareItem && (
        <ShareToUserModal isOpen onClose={() => setShareItem(null)} item={shareItem} />
      )}

      {promoteItem && (
        <PromoteToTradeIdeaModal
          isOpen
          onClose={() => setPromoteItem(null)}
          quickThoughtId={promoteItem.id}
          quickThoughtContent={promoteItem.content ?? ''}
          assetId={('asset' in promoteItem && promoteItem.asset ? promoteItem.asset.id : null) as any}
          assetSymbol={('asset' in promoteItem && promoteItem.asset ? promoteItem.asset.symbol : null) as any}
          assetName={('asset' in promoteItem && promoteItem.asset ? promoteItem.asset.company_name : null) as any}
        />
      )}

      {askItem && (
        <PromptModal
          isOpen
          onClose={() => setAskItem(null)}
          context={{
            type: 'asset' in askItem && askItem.asset ? 'asset' : undefined,
            id: 'asset' in askItem && askItem.asset ? askItem.asset.id : undefined,
            title: 'asset' in askItem && askItem.asset ? askItem.asset.symbol : undefined,
          }}
        />
      )}

      <FeedFilterSheet
        open={filterSheetOpen}
        onClose={() => setFilterSheetOpen(false)}
        value={feedFilter}
        onChange={setFeedFilter}
        kindLabels={CATEGORY_LABEL}
        /* Only the pills the feed is actually carrying. Offering all thirty
           would put twenty-odd options in front of the reader that match
           nothing today — a filter that can only empty the feed. */
        signalTypeLabels={presentSignalTypes}
      />

      {/* The story, in the reader the feed already uses.
          ── Why not a new surface ──────────────────────────────────────────
          `ArticleReader` is what the Curate news card opens: it extracts the
          text, says so honestly when extraction fails, and offers the
          publisher's page rather than a stub. Explore reaching for a second
          reader would be two implementations of the same thing, drifting.
          Rendered OVER the grid rather than replacing it, so closing returns to
          the exact scroll position and category — the mosaic never unmounts. */}
      {exploreArticle && (
        <ArticleReader
          open
          onClose={() => setExploreArticle(null)}
          url={exploreArticle.url}
          fallbackTitle={exploreArticle.title ?? undefined}
          fallbackSource={exploreArticle.source ?? undefined}
          desk={exploreArticle.desk}
          onOpenAsset={(assetId, symbol) => {
            // The asset page needs an id; a story about a name with no asset
            // record keeps the position line and drops the route, rather than
            // offering a button that goes nowhere.
            if (assetId) openAsset(assetId, symbol)
          }}
        />
      )}

      {/* The research itself, read rather than edited.
          ── Why an overlay and not a tab ───────────────────────────────────
          The only research tab this app has is the note EDITOR, which is what
          "Read the research" used to open. Rendered over the feed instead, so
          the card and — on a card with several arrivals — the list they picked
          from are still underneath when they come back. */}
      {researchReader && (
        <ResearchReader
          open
          target={researchReader.target}
          symbol={researchReader.symbol}
          currentUserId={user?.id ?? null}
          onClose={() => setResearchReader(null)}
          onOpenAsset={assetId => {
            setResearchReader(null)
            openAsset(assetId, researchReader.symbol ?? 'Asset')
          }}
          /**
           * The EXISTING authoring surface, unchanged.
           *
           * `type: 'note'` is the tab `DashboardPage` renders as `NoteEditor`
           * — the same destination this action used to reach directly. What
           * changed is that it is now downstream of reading and behind an
           * explicit control, rather than being where READ went. Editing is a
           * page rather than an overlay, so the reader closes with it: coming
           * back from the editor lands on the feed, where the card is still
           * on screen.
           */
          onEdit={(target, assetId) => {
            setResearchReader(null)
            handleFeedAction({
              id: target.id,
              title: target.title || 'Research note',
              type: 'note',
              // `assetId` is not optional decoration: the note tab resolves its
              // editor from it and renders "Note data not available" without
              // one. It comes from the fetched item rather than from the card,
              // so the editor opens on the note's own asset.
              data: {
                id: target.id,
                noteId: target.id,
                assetId: assetId ?? undefined,
                symbol: researchReader.symbol ?? undefined,
              },
            })
          }}
        />
      )}

      {/* Inert unless this is a dev build AND the URL carries ?feedfunnel=1.
          Temporary: it exists to answer "how many survived each stage" in one
          screenshot rather than in another round of code reading. */}
      <FeedFunnelOverlay counts={funnelRef.current} />

      {/* Inert unless this is a dev build AND the URL carries ?feedrank=1.
          The ordering pass explaining itself: what ranked where, what moved,
          what it cost, and how long the worst run is. See FeedRankOverlay. */}
      <FeedRankOverlay trace={rankTraceRef.current} />

      {readthroughFor && (
        <ReadthroughSheet
          open
          onClose={() => setReadthroughFor(null)}
          sourceType={readthroughSourceType(readthroughFor.type)!}
          sourceId={readthroughFor.id}
          excludeAssetId={
            'asset' in readthroughFor && readthroughFor.asset ? readthroughFor.asset.id : null
          }
        />
      )}
    </div>
  )
}

function stripMarkup(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * The seed text for a size recorded off the active-risk card.
 *
 * It states every number the proposal depends on, including the snapshot date
 * the weights came from. A note saying only "take NVDA to 6.5%" is unreadable
 * a week later: 6.5% against what book, on which day, and versus what
 * benchmark. The whole reason the card carries `asOf` is that a book number
 * without its date is a claim nobody can check, and a note derived from one
 * inherits the same obligation.
 *
 * The benchmark clause is omitted rather than faked when there is no benchmark
 * weight — writing "benchmark 0.00%" would assert the index excludes the name,
 * which is the `insufficient_coverage` confusion the builder exists to avoid.
 */
function whatIfNote(input: ActiveRiskInput, proposedPct: number): string {
  const day = new Date(input.asOf)
  const asOf = Number.isNaN(day.getTime())
    ? 'an undated snapshot'
    : day.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

  const bench = input.benchmarkWeightPct
  const benchClause = bench == null
    ? ''
    : ` Benchmark ${bench.toFixed(2)}%, so active weight would go from ${
        (input.weightPct - bench >= 0 ? '+' : '')}${(input.weightPct - bench).toFixed(2)}% to ${
        (proposedPct - bench >= 0 ? '+' : '')}${(proposedPct - bench).toFixed(2)}%.`

  return `${input.symbol} at ${proposedPct.toFixed(2)}% instead of ${input.weightPct.toFixed(2)}% in ${
    input.portfolioName}.${benchClause} Weights from the holdings snapshot of ${asOf}. Recorded from the feed; the position is unchanged.`
}

/**
 * Feed item types map onto `object_links.source_type`. Only the types with an
 * unambiguous counterpart are offered — `note` covers four distinct note
 * tables, and guessing the wrong one would write a link that resolves to
 * nothing, so readthrough is withheld there rather than recorded incorrectly.
 */
function readthroughSourceType(type: ItemType): ReadthroughSourceType | null {
  switch (type) {
    case 'quick_thought':
      return 'quick_thought'
    case 'trade_idea':
      return 'trade_idea'
    case 'thesis_update':
      return 'trade_idea_thesis'
    default:
      return null
  }
}
