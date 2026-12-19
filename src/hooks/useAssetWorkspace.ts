/**
 * The canonical Asset read.
 *
 * ── One query round, not twenty hooks ────────────────────────────────────
 *
 * The legacy Asset page reaches for eighteen hooks and issues a query per
 * section, several of them N+1 over portfolios. That is the shape this must
 * not reproduce under a new name. Everything here goes out in one
 * `Promise.all` behind one React Query entry, and the only thing focus changes
 * is how far back the price read goes.
 *
 * ── One definition of weight ─────────────────────────────────────────────
 *
 * Positions are derived through `lib/portfolio/holdings`, the same helper
 * Portfolio, Research and Ideas already use: newest snapshot per book, market
 * value over the book's own market value. The legacy Asset page computed
 * `shares x average cost / sum(shares x average cost)` -- weight at cost, a
 * different number for the same position -- and its holdings query referenced
 * an undefined `data`, so in practice it returned nothing at all and every
 * exposure block on that page rendered empty. Both are gone here.
 *
 * ── Nothing is invented ──────────────────────────────────────────────────
 *
 * A book whose NAV cannot be derived yields no weight, and the caller shows
 * shares instead. Spot is the last close in the price cache and is absent when
 * the cache has nothing recent -- never `assets.current_price` standing in for
 * today, which is a stored column with no freshness guarantee.
 */

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { useOrganization } from '../contexts/OrganizationContext'
import { ASSET_SURFACE_GC_TIME } from '../lib/ui/asset-surface-retention'
import {
  buildBook, unrealised, currentRows,
  type HoldingRow, type Position,
} from '../lib/portfolio/holdings'
import {
  fetchBookMarks,
  marksAssetsOf,
  type RawHoldingRow,
} from '../lib/portfolio/book-marks'
import {
  selectCurrentLadders, type TargetRow, type CurrentLadder, type LadderCase,
} from '../lib/signals/current-ladder'
/* The one rule for "does this price target still stand". Imported, never
   restated: the pane and the canonical page reporting different answers for
   the same row is the defect this closes. */
import {
  targetFreshness, scenarioFreshness,
  type TargetFreshness, type FreshnessTargetInput, type FreshnessOutcomeInput,
} from '../lib/outcomes/target-freshness'
/* WHICH number the header publishes, and what it means. Extracted and tested
   in `lib/asset-workspace/published-target`, because the defect it fixes --
   an arbitrary official case printed as "firm target" -- was a selection
   rule, and a selection rule inside a queryFn cannot be tested. */
import {
  otherAuthorsOf,
  selectPublishedTarget,
  type OfficialTargetRow,
  type TargetBasis,
} from '../lib/asset-workspace/published-target'

import type { CaseAuthority } from '../lib/valuation/case-resolution'

export type { TargetBasis }
export type { CaseAuthority }
import {
  CORE_SECTIONS, type ThesisSection, type EvidenceItem,
} from '../lib/desktop-research/model'
import type { AssetFocus } from '../lib/desktop-asset'

const DAY = 86_400_000

/**
 * The cache prefix this read lives under.
 *
 * ── Why it is exported, and what went wrong without it ───────────────────
 *
 * This hook is the dashboard asset pane's ONLY read, and it reads tables the
 * full Asset page owns the editors for: `asset_contributions` for the case and
 * `analyst_price_targets` for the targets. Those editors invalidate their own
 * keys -- `contributions`, `analyst-price-targets`, `desktop-research`,
 * `scenario-cards` -- and this one is not among them.
 *
 * So: edit the case on the Asset page, come back to the dashboard pane, and
 * the pane states the OLD case. Not briefly, either. `staleTime` here is 60
 * seconds, so for the first minute the pane does not even refetch on mount:
 * it serves the cached rows and says "written 30d ago" over a paragraph the
 * reader has just rewritten, or shows "No core investment case has been
 * written" over one they have just written.
 *
 * It became easier to reach, not harder, when "Edit in research" stopped
 * opening an editor in the pane and started sending the reader to the Asset
 * page -- which made leaving and returning the NORMAL way to edit the case
 * rather than an unusual one.
 *
 * `invalidateAssetWorkspace` is what the writers call. A prefix, so it covers
 * every symbol, history depth and organisation variant of the same asset
 * without each writer having to know the key's shape.
 */
export const ASSET_WORKSPACE_KEY = 'asset-workspace' as const

/**
 * Price history, cached on its own.
 *
 * Deliberately a SEPARATE top-level key rather than a segment under
 * ASSET_WORKSPACE_KEY. The workspace prefix is asserted to hold exactly one
 * entry per asset -- that is how `returning-does-not-rebuild-the-pane` catches
 * a key segment that resets with the pane -- and burying a second, differently
 * shaped entry under the same prefix would have quietly cost that check its
 * meaning.
 *
 * Shape: `[prefix, symbol, days]`. No organisation segment: `price_history_cache`
 * is keyed on symbol and is not organisation-scoped, which is the same posture
 * this read had when it sat inside the workspace query with no organisation
 * filter on it. A close is a close.
 */
export const ASSET_PRICE_HISTORY_KEY = 'asset-price-history' as const

/**
 * Mark the dashboard pane's read stale after writing something it shows.
 *
 * Call it from any mutation touching the case, the evidence, the targets, the
 * ideas or the decisions on an asset. It is deliberately NOT scoped to the
 * asset id: the key carries the symbol, the history depth and the
 * organisation as well, so an id-scoped invalidation would have to reproduce
 * all four and would miss the variant the reader was actually looking at.
 * Invalidating the prefix costs one refetch of one pane that is usually not
 * even mounted.
 */
export function invalidateAssetWorkspace(queryClient: {
  invalidateQueries: (filters: { queryKey: unknown[] }) => unknown
}): void {
  queryClient.invalidateQueries({ queryKey: [ASSET_WORKSPACE_KEY] })
  /*
   * Price history moved to its own key, so the one call every writer already
   * makes has to reach it too -- otherwise splitting the query would have
   * silently narrowed what "invalidate the workspace" means.
   */
  queryClient.invalidateQueries({ queryKey: [ASSET_PRICE_HISTORY_KEY] })
}

/** Deep enough to anchor a chart at a case written a year ago. */
const DEEP_HISTORY_DAYS = 400
/** Enough to find a last close, and nothing more, when no chart is shown. */
const SHALLOW_HISTORY_DAYS = 12

/** One book's line in this asset, with everything that book can honestly say. */
export interface AssetPosition {
  portfolioId: string
  portfolioName: string
  shares: number
  price: number
  marketValue: number
  /** Null when the book's own market value could not be derived. Never 0. */
  weightPct: number | null
  avgCost: number | null
  unrealisedGain: number | null
  unrealisedPct: number | null
  asOf: string | null
}

export interface AssetLiveIdea {
  id: string
  action: string | null
  stage: string | null
  rationale: string | null
  portfolioName: string | null
}

export interface AssetDecisionRow {
  id: string
  status: string
  action: string | null
  decidedAt: string | null
  portfolioId: string | null
  portfolioName: string | null
  decisionNote: string | null
  /** The idea this was raised on, so a surface can tell that a listed request
   *  and a live idea are the SAME piece of work rather than two.
   *
   *  Optional so existing fixtures that predate it still satisfy the type; the
   *  hook always populates it, and a consumer treats absent as "unknown idea"
   *  (which simply means nothing is deduplicated against it). */
  ideaId?: string | null
}

export interface AssetWorkspaceData {
  sections: ThesisSection[]
  evidence: EvidenceItem[]
  /** Newest updated_at across CORE sections. Null when no case is written. */
  caseWrittenAt: string | null
  coreSections: string[]
  history: { date: string; close: number }[]
  spot: number | null
  /** The whole ladder, so FrameworkScale can be reused rather than reshaped. */
  ladder: CurrentLadder | null
  /**
   * Every current rung, including ladders `ladder` refuses.
   *
   * `ladder` is deliberately narrow: `valid && cases.length >= 2`, because
   * `FrameworkScale` draws a RANGE and one rung is not one. The valuation has
   * something to say about a single rung though -- that it is a level somebody
   * recorded and not a distribution -- and about two rungs whose horizons
   * disagree. Those are exactly the cases `ladder` drops, so they are kept
   * here rather than by loosening a field other surfaces depend on.
   *
   * Same rows, same supersession, no extra request.
   */
  rungs: LadderCase[]
  target: number | null
  /**
   * WHAT the number in `target` is, which is not always the same thing.
   *
   * Every asset in this book with an official target has several -- Bull,
   * Base and Bear are each `is_official`. "Officially the firm's cases" is
   * not "officially the firm's number", and publishing one of them as the
   * firm target is how the header strip came to show $NVDA's bull case, 240,
   * at "+94.1%", against a weighted value of 159.50.
   *
   * - probability_weighted: the cases carry weights summing to 100 and this
   *   is their blend. The honest single number, and what a PM should size
   *   against.
   * - one_of_many: several official cases, not weighted, so there is no
   *   blend to publish. `caseName` names the one on screen, so the strip can
   *   say which rather than implying there is only one.
   * - single: one official case. The old behaviour, now the narrow case it
   *   always should have been.
   *
   * Null when there is no target at all.
   *
   * OPTIONAL on purpose. Nine test fixtures build an `AssetWorkspaceData` as
   * an object literal, and a required field would make every one of them a
   * type error -- nine files edited to add `targetBasis: null`, in a change
   * about which number the header prints. The strip reads it as
   * `ws?.targetBasis ?? null` and falls back to the old label, so an older
   * fixture renders exactly as it did.
   */
  targetBasis?: TargetBasis | null
  /**
   * What the published number is entitled to be called, and how many people
   * have published against the name.
   *
   * Optional for the same reason `targetBasis` is: this interface is consumed
   * by nine literal fallbacks and a required field is nine edits in a change
   * about something else. `AssetContextStrip` reads `?? null` and degrades to
   * the lower authority, which is the safe direction.
   */
  targetAuthority?: CaseAuthority | null
  targetAuthorCount?: number
  /**
   * The OTHER analysts on the record, by name, de-duplicated.
   *
   * Optional for the same reason `targetBasis` is. Empty where nobody else has
   * published, and an entry may be `authorNameOf`'s sentinel where the author
   * has left the organisation and their row is no longer readable.
   */
  targetOtherAuthors?: string[]
  /**
   * Scenario ids on which more than one analyst is marked official. Empty on
   * a coherent asset. Non-empty means the reader is looking at a number
   * chosen by precedence from contradictory data, and should be told so.
   */
  targetOfficialConflicts?: string[]
  /**
   * Whether the number in `target` still stands, and as of when.
   *
   * From `price_target_outcomes` through the shared `targetFreshness` rule,
   * never from a countdown off `updated_at`. Null when there is no target to
   * judge; `unknown` is a real verdict and is not the same as null.
   */
  targetStanding: TargetFreshness | null
  positions: AssetPosition[]
  liveIdeas: AssetLiveIdea[]
  decisions: AssetDecisionRow[]
}

const EMPTY: AssetWorkspaceData = {
  sections: [], evidence: [], caseWrittenAt: null, coreSections: [],
  history: [], spot: null, ladder: null, rungs: [], target: null, targetBasis: null,
  targetStanding: null,
  positions: [], liveIdeas: [], decisions: [],
}

/** Live means outcome-and-status, never stage: an executed idea still reads 'deciding'. */
const TERMINAL_STATUS = new Set(['rejected', 'cancelled', 'executed', 'archived', 'deleted'])

const personName = (u: any): string | null =>
  u ? ([u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.email || null) : null

/**
 * Focus decides depth, not content.
 *
 * A chart anchored at the case is only drawn where the composition shows one,
 * so a reader opening AAPL to check its weight does not pull four hundred
 * closes to render nothing.
 */
function historyDaysFor(focus: AssetFocus): number {
  /* `framework` stays in this list. It is the focus a scenario-gap finding
     arrives with, and that finding is the ladder measured against price --
     the one reading on this surface that cannot be drawn without the deep
     history. Dropping it would have made the chart the finding is ABOUT
     render from four closes. */
  return focus === 'research' || focus === 'framework' || focus === 'position'
    ? DEEP_HISTORY_DAYS
    : SHALLOW_HISTORY_DAYS
}

export function useAssetWorkspace(
  assetId: string | null,
  symbol: string | null,
  focus: AssetFocus = 'overview',
  /**
   * Draw a chart regardless of focus.
   *
   * `historyDaysFor` ties depth to focus, which was right while only the
   * Asset page read this hook: a reader checking a weight should not pull
   * four hundred closes to render nothing.
   *
   * The Lists inspector broke that assumption. It opens on `overview` — it
   * genuinely is an overview — but it draws a real interactive chart in
   * three of its six modes. With the shallow floor it asked for twelve
   * CALENDAR days, which after weekends and a stale cache resolved to four
   * closes, and every chart in the product's new price surface rendered as a
   * four-point diagonal: no ranges to offer, no shape to read, indefensibly
   * like a placeholder. The names were never thin — all 137 symbols in the
   * cache carry 250+ days.
   *
   * So depth becomes the caller's to state when it knows better, rather than
   * something inferred from a focus that is describing a different axis.
   */
  opts?: { deepHistory?: boolean },
) {
  const days = opts?.deepHistory ? DEEP_HISTORY_DAYS : historyDaysFor(focus)
  /*
   * An asset is shared across organisations; the thesis, evidence, targets and
   * ideas recorded against it are not. Every read below filtered on `asset_id`
   * alone, and RLS on these four tables is not organisation-aware, so the
   * workspace showed another organisation's work on the same name.
   */
  const { currentOrgId } = useOrganization()

  const { data, isLoading, error } = useQuery<AssetWorkspaceData>({
    /*
     * `days` is deliberately NOT in this key.
     *
     * It used to be, and it fragmented the cache for no benefit. `days` takes
     * exactly two values -- SHALLOW_HISTORY_DAYS for most focuses and
     * DEEP_HISTORY_DAYS for research/framework/position (or any caller passing
     * `deepHistory`) -- but only ONE of the nine reads below ever looked at it:
     * the `price_history_cache` window. The other eight are identical whatever
     * `days` says.
     *
     * Eight components call this hook, and an asset page routinely mounts a
     * shallow consumer and a deep one at the same time (InvestmentSnapshot on
     * 'overview' beside a RequirementWorkspace asking for deep history). Two
     * `days` values meant two cache entries, and two cache entries meant
     * eighteen requests where ten would do -- eight of them byte-for-byte
     * duplicates issued concurrently.
     *
     * Price history now lives in its own query keyed on (symbol, days), below,
     * and this one is keyed on what it actually varies with. The key still
     * starts with ASSET_WORKSPACE_KEY so the prefix invalidation at the top of
     * this file continues to cover both.
     */
    queryKey: [ASSET_WORKSPACE_KEY, assetId, symbol, currentOrgId],
    enabled: !!assetId && !!currentOrgId,
    staleTime: 60_000,
    /*
     * Kept well past the unmount, which is a different question from the
     * 60 seconds above.
     *
     * The Dashboard renders the active tab only, so this hook unmounts
     * whenever the reader looks at anything else, and with the app's
     * five-minute `gcTime` default the entry was collected on any trip
     * longer than that. Coming back then hit `if (isLoading) return
     * <Skeleton />` and refired all eight reads, which is the "appeared to
     * reload" the pane was reported for. Freshness is unchanged: 60 seconds
     * still decides when to refetch, and every writer still invalidates.
     * See `lib/ui/asset-surface-retention`.
     */
    gcTime: ASSET_SURFACE_GC_TIME,
    queryFn: async () => {
      const [contribs, notes, mine, targets, outcomes, ideas, decisions, covering] = await Promise.all([
        supabase.from('asset_contributions')
          .select('section, content, supporting_detail, updated_at, users:created_by(first_name, last_name, email)')
          .eq('organization_id', currentOrgId!)
          .eq('asset_id', assetId!).eq('is_archived', false),
        supabase.from('asset_notes')
          .select('id, title, content, created_at, is_shared, users:created_by(first_name, last_name, email)')
          .eq('organization_id', currentOrgId!)
          .eq('asset_id', assetId!).eq('is_deleted', false)
          .order('created_at', { ascending: false }),
        // Which books hold it. The second read below needs the whole of those
        // books, because a weight is a share of the book's own market value.
        supabase.from('portfolio_holdings')
          .select('portfolio_id').eq('asset_id', assetId!),
        supabase.from('analyst_price_targets')
          /* `target_date`, `is_rolling`, `timeframe` and `timeframe_type` are
             here for `targetFreshness`. Without them this pane could report a
             price and not whether it still stood, which is how the pane and
             the canonical page came to disagree about the same number.

             `probability` is what turns the ladder from a range into a
             valuation. It was already typed on `TargetRow` and already
             mapped onto `LadderCase` by `selectCurrentLadders` -- but it was
             never named HERE, so every rung arrived `probability: null` and
             the Overview could only ever draw a bear and a bull. One column
             on a select this hook already issues: no new request, no
             waterfall. See `lib/asset-workspace/valuation`.

             `scenario_id` and `user_id` are what make the de-duplication in
             `selectCurrentLadders` and `selectPublishedTarget` actually run.
             Both key one rung per `scenario_id`; neither column was named
             here, so every row fell back to `row:<id>` and keyed to itself --
             the collapse was a no-op on this surface. $AMZN therefore drew
             FOUR rungs for three cases, because a stale official Bear from
             the PM's 2025 coverage sat beside the analyst's current one.
             Without `user_id` the header also cannot say how many people have
             published against the name. */
          /* `users` is an EMBED on a select this hook already issues, so
             naming the other analyst costs no extra request and no waterfall
             -- the same shape #612 used to let ACT AI name a case's author.
             The strip could previously only say "1 other analyst on record",
             which tells a reader a disagreement exists and withholds who
             holds it. See `authorNameOf` for the departed-member case. */
          .select('id, asset_id, scenario_id, user_id, price, probability, is_official, created_at, updated_at, target_date, is_rolling, timeframe, timeframe_type, scenarios(name), assets(id, symbol, company_name), users:user_id(first_name, last_name, email)')
          .eq('organization_id', currentOrgId!)
          .eq('asset_id', assetId!),
        /*
         * The EVALUATED standing of those targets.
         *
         * `price_target_outcomes` is authoritative for "does this number still
         * stand" -- see `target-freshness` for why a client-side countdown
         * from `updated_at` is not. Read in parallel with the targets, so it
         * adds a request and no waterfall.
         *
         * ── RLS posture, and why there is no client-side org filter ──────
         *
         * Unlike the four tables above, this one's RLS IS organisation-aware.
         * Verified against production: RLS enabled, no anon SELECT, and the
         * SELECT policy is
         *
         *   organization_id IS NOT NULL
         *   AND is_active_member_of_current_org()
         *   AND organization_id = current_org_id()
         *
         * so the server already restricts these rows to the reader's active
         * organisation. Adding `.eq('organization_id', currentOrgId)` on top
         * would intersect the SERVER's org id with the CLIENT provider's,
         * and those two disagree while membership is loading or just after a
         * self-heal. That intersection returning zero rows is the documented
         * defect that made the Case-vs-Price card vanish (see the header of
         * `current-ladder.ts`), and zero rows here would read as "no target
         * has ever been evaluated", which is a claim about the firm's work.
         */
        supabase.from('price_target_outcomes')
          .select('price_target_id, status, target_date')
          .eq('asset_id', assetId!),
        supabase.from('trade_queue_items')
          .select('id, action, stage, status, outcome, rationale, portfolios(name)')
          .eq('organization_id', currentOrgId!)
          .eq('asset_id', assetId!)
          .order('updated_at', { ascending: false }).limit(8),
        // Decisions reach the asset through the idea they were raised on, so
        // the embed is inner-joined and filtered rather than fetched wide.
        supabase.from('decision_requests')
          .select('id, status, requested_action, reviewed_at, decision_note, portfolio_id, portfolios(name), trade_queue_items!inner(id, asset_id)')
          .eq('trade_queue_items.asset_id', assetId!)
          .order('created_at', { ascending: false }).limit(8),
        /*
         * WHO currently covers this asset.
         *
         * Needed to tell the current coverage analyst's cases from a previous
         * coverer's, which is the distinction the whole valuation contract
         * turns on. Without it, `resolveValuationCases` still picks the right
         * rows -- precedence resolves to the most current author -- but it
         * cannot say the set IS the current coverer's, and reports the lower
         * `individual_analyst` authority rather than claiming the higher one
         * on an assumption.
         *
         * One more request in a batch this hook already issues in parallel,
         * so it adds a request and no waterfall.
         *
         * RLS: `coverage` SELECT is `organization_id = current_org_id()`, so
         * the server already scopes these rows. The explicit filter is kept
         * anyway -- unlike `price_target_outcomes` above, a zero-row result
         * here is harmless: "nobody covers this" and "we cannot tell" both
         * land on the lower `individual_analyst` authority, which weakens a
         * label rather than blanking a number. So the org filter costs
         * nothing and the read stays inside the tenant scan without an
         * exemption.
         */
        supabase.from('coverage')
          .select('user_id')
          .eq('organization_id', currentOrgId!)
          .eq('asset_id', assetId!)
          .eq('is_active', true)
          .limit(1),
      ])

      if (contribs.error) throw new Error(contribs.error.message)

      const out: AssetWorkspaceData = { ...EMPTY, sections: [], evidence: [], positions: [] }

      /* ------------------------------------------------------------ case */
      out.sections = ((contribs.data ?? []) as any[]).map((r): ThesisSection => ({
        section: r.section,
        content: r.content ?? null,
        supportingDetail: r.supporting_detail ?? null,
        updatedAt: r.updated_at,
        authorName: personName(r.users),
      }))
      const core = out.sections.filter(s => (CORE_SECTIONS as readonly string[]).includes(s.section))
      out.coreSections = core.map(s => s.section)
      // The review anchor is the newest CORE section only. A refreshed
      // business-model paragraph is not a review of the investment case.
      out.caseWrittenAt = core.reduce<string | null>(
        (newest, s) => (!newest || s.updatedAt > newest ? s.updatedAt : newest), null)

      out.evidence = ((notes.data ?? []) as any[]).map((r): EvidenceItem => ({
        id: r.id,
        title: r.title ?? null,
        content: r.content ?? null,
        createdAt: r.created_at,
        authorName: personName(r.users),
        isShared: !!r.is_shared,
        isNewSinceReview: !!out.caseWrittenAt && r.created_at > out.caseWrittenAt,
      }))

      /* ------------------------------------------------------- framework */
      const targetRows = (targets.data ?? []) as TargetRow[]
      /* `targetRows` is already one asset, so this yields at most one ladder.
         Taken once and used twice: the narrow `ladder` FrameworkScale needs,
         and the full rung list the valuation reads. */
      const ladders = selectCurrentLadders(targetRows)
      const ladder = ladders.find(l => l.valid && l.cases.length >= 2)
      if (ladder) out.ladder = ladder
      out.rungs = ladders[0]?.cases ? [...ladders[0].cases] : []
      /*
       * ── "Firm target" was an ARBITRARY CASE ────────────────────────────
       *
       * This used to be `targetRows.find(t => t.is_official)`. One row, taken
       * from an unordered query, labelled "firm target" in the header strip
       * with its implied upside beside it.
       *
       * Every asset the book carries a target for has MORE than one official
       * row. Measured on staging, Brightwater: 22 assets with an official
       * target, 22 of them with several, 20 of those fully weighted. Bull,
       * Base and Bear are each `is_official` -- officially the firm's cases,
       * not officially the firm's number.
       *
       * So the strip published whichever row Postgres happened to return
       * first. On $NVDA that was the BULL case: 240, "+94.1%", "firm target",
       * against a weighted value of 159.50 and a 123.62 price. Across the 20
       * weighted assets the bull case sits an average of $129.75 above the
       * weighted value. A PM reading the strip was reading the best case and
       * being told it was the firm's.
       *
       * Now: where the cases carry weights that sum to 100, the number is the
       * probability-weighted value, computed by the same rule ACT AI uses so
       * the two surfaces cannot disagree. Where they do not, there is no
       * blend to publish, and `targetBasis` says which case is on screen
       * instead of implying there is only one.
       *
       * `official` still drives the freshness verdict: the horizon belongs to
       * a case, not to a blend. Where the number IS a blend, the whole ladder
       * is judged, and `scenarioFreshness` reports `mixed` rather than
       * picking a winner when its rungs disagree.
       */
      /* A coverage read that FAILED is not "nobody covers this": it is "we do
         not know". Both land on the same conservative authority, so the error
         is not thrown -- a coverage outage must not blank the valuation. */
      const coveringUserId = covering.error
        ? null
        : ((covering.data as Array<{ user_id?: string | null }> | null)?.[0]?.user_id ?? null)

      const published = selectPublishedTarget(
        targetRows as OfficialTargetRow[],
        { coveringUserId },
      )
      out.target = published.value
      out.targetBasis = published.basis
      out.targetAuthority = published.authority
      out.targetAuthorCount = published.authorCount
      /*
       * WHO else is on the record, not merely how many.
       *
       * Derived from `published.superseded`, which the contract preserves
       * precisely so a conflicting or previous analyst can be surfaced rather
       * than deleted to tidy the arithmetic. De-duplicated by name, because
       * one analyst's superseded LADDER is three rows and naming them three
       * times would overstate the disagreement.
       *
       * A departed author resolves to the prose sentinel from `authorNameOf`
       * rather than an empty string or a user id -- the reader is told the
       * name is not readable, which is true, instead of being shown a UUID.
       */
      out.targetOtherAuthors = otherAuthorsOf(published.superseded, coveringUserId)
      /*
       * Whether the data CONTRADICTS ITSELF about who holds a case, which is
       * a different and worse fact than `targetOtherAuthors`.
       *
       * "Also on record: Dana" means a colleague published a view. This means
       * two people are both flagged as the official holder of the SAME
       * scenario and precedence quietly chose one. 7 such scenarios across 4
       * assets on production, 2026-12-16.
       *
       * Surfaced rather than resolved, deliberately: the cause is a trigger
       * that never clears `is_official` when coverage moves, and deciding
       * what becomes of a previous coverer's row is a product question about
       * the record (backlog J.2), not something a selector may decide.
       */
      out.targetOfficialConflicts = published.conflictingOfficialScenarioIds
      /* Null where the number is a blend: a horizon belongs to a case, and
         three cases with three dates have no single answer to "does this
         still stand". The ladder is judged instead, just below. */
      const official = published.freshnessRow

      /*
       * Does the number above still stand?
       *
       * The pane used to report `target` as a bare price with no horizon and
       * no status, which is the same defect `target-freshness` was written to
       * fix on the Research surface one table over: a target whose horizon
       * ran out in August read as the firm's current valuation. The rule is
       * imported rather than restated, so this pane and the canonical page
       * cannot drift apart.
       *
       * The verdict is for the OFFICIAL target when there is one, because
       * that is the number this pane publishes. With no official target the
       * whole framework is judged, and `scenarioFreshness` reports `mixed`
       * rather than picking a winner when its rungs disagree.
       */
      const outcomeRows = ((outcomes.data ?? []) as any[]).map((r): FreshnessOutcomeInput => ({
        price_target_id: r.price_target_id,
        status: r.status,
        target_date: r.target_date ?? null,
      }))
      out.targetStanding = official
        ? targetFreshness(official as FreshnessTargetInput, outcomeRows)
        : targetRows.length > 0
          ? scenarioFreshness(targetRows as FreshnessTargetInput[], outcomeRows)
          : null

      /* ------------------------------------------------------- positions */
      const books = [...new Set(((mine.data ?? []) as any[]).map(r => r.portfolio_id))]
      if (books.length) {
        const { data: bookRows } = await supabase.from('portfolio_holdings')
          // `current_symbol` is added so a renamed position resolves to the
          // ticker its closes are stored under.
          .select('portfolio_id, asset_id, shares, price, cost, date, assets(symbol, current_symbol, company_name, sector), portfolios(name)')
          .in('portfolio_id', books)
        const rows = (bookRows ?? []) as unknown as HoldingRow[]

        // Names come off the raw rows: `buildBook` returns positions, not the
        // portfolio record they belong to.
        const nameOf = new Map<string, string>()
        for (const r of (bookRows ?? []) as any[]) {
          if (r.portfolio_id && r.portfolios?.name) nameOf.set(r.portfolio_id, r.portfolios.name)
        }

        // One set of marks and one clock for every book, so the weight and
        // the market value this workspace shows for the SAME position in two
        // books are measured at the same moment.
        // Also asks the corporate-action registry, on that same clock.
        const marks = await fetchBookMarks(
          marksAssetsOf(currentRows(rows) as unknown as RawHoldingRow[]),
        )

        for (const portfolioId of books) {
          const book = buildBook(portfolioId, rows, marks)
          const line = book.positions.find(p => p.assetId === assetId)
          if (!line) continue
          out.positions.push(toAssetPosition(line, nameOf.get(portfolioId) ?? 'Portfolio', book.totalValue))
        }
        // Largest stake first: the book this matters most in leads.
        out.positions.sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0) || b.marketValue - a.marketValue)
      }

      /* ----------------------------------------------------------- ideas */
      out.liveIdeas = ((ideas.data ?? []) as any[])
        .filter(r => r.outcome == null && !TERMINAL_STATUS.has(r.status ?? ''))
        .map(r => ({
          id: r.id,
          action: r.action ?? null,
          stage: r.stage ?? null,
          rationale: r.rationale ?? null,
          portfolioName: r.portfolios?.name ?? null,
        }))

      /* ------------------------------------------------------- decisions */
      out.decisions = ((decisions.data ?? []) as any[]).map(r => ({
        id: r.id,
        status: r.status ?? 'pending',
        action: r.requested_action ?? null,
        decidedAt: r.reviewed_at ?? null,
        portfolioId: r.portfolio_id ?? null,
        portfolioName: r.portfolios?.name ?? null,
        decisionNote: r.decision_note ?? null,
        ideaId: r.trade_queue_items?.id ?? null,
      }))

      return out
    },
  })

  /*
   * Price history, alone, keyed on the two things it actually varies with.
   *
   * This is the one read that `days` ever changed. Splitting it out is what
   * lets the eight organisation-scoped reads above be shared by every consumer
   * of this hook regardless of focus, instead of being refetched wholesale
   * because a sibling component wanted a longer price window.
   *
   * Keyed under ASSET_WORKSPACE_KEY so the existing prefix invalidation keeps
   * covering it. Not keyed on `currentOrgId`: `price_history_cache` is keyed on
   * symbol and is deliberately not organisation-scoped -- a close is a close.
   * That is the same posture the previous code had, since this exact read sat
   * inside the workspace query with no organisation filter on it.
   */
  const { data: priceRows, isLoading: priceLoading } = useQuery({
    queryKey: [ASSET_PRICE_HISTORY_KEY, symbol, days],
    enabled: !!symbol,
    staleTime: 60_000,
    gcTime: ASSET_SURFACE_GC_TIME,
    queryFn: async () => {
      const floor = new Date(Date.now() - days * DAY).toISOString().slice(0, 10)
      const { data } = await supabase.from('price_history_cache')
        .select('date, close').eq('symbol', symbol!).gte('date', floor)
        .order('date', { ascending: true })
      return ((data ?? []) as { date: string; close: number | string }[])
        .map(r => ({ date: r.date, close: Number(r.close) }))
        .filter(p => Number.isFinite(p.close) && p.close > 0)
    },
  })

  /*
   * One object, as every caller already expects. `history` and `spot` were the
   * only day-dependent fields the query produced -- nothing else derived from
   * them, `ladder` and `rungs` come off `targetRows` -- so merging them back
   * here reproduces the previous shape exactly.
   */
  const merged = useMemo<AssetWorkspaceData>(() => {
    /*
     * No workspace yet means the shared blank shell, BY REFERENCE.
     *
     * `EMPTY` is a singleton and callers compare against it with `toBe` to
     * prove a cold mount is showing nothing rather than the previous asset's
     * or the previous organisation's rows -- see
     * `returning-does-not-rebuild-the-pane`. Spreading it into a fresh object
     * here would have broken that identity, and with it the only cheap way a
     * consumer can tell "not loaded" from "loaded and genuinely empty".
     *
     * It also matters for renders: a new object every pass would invalidate
     * every downstream memo that depends on `data`, which is the opposite of
     * what splitting these queries is for.
     */
    if (!data) return EMPTY

    const history = priceRows ?? []
    return {
      ...data,
      history,
      spot: history.length ? history[history.length - 1].close : null,
    }
  }, [data, priceRows])

  /*
   * Still loading while EITHER is in flight. A caller that renders a skeleton
   * on `isLoading` would otherwise paint a chart from an empty history for one
   * frame and call it "no data", which is the generic-status-mapping defect
   * this project keeps hitting: an absent field reported as a real answer.
   */
  return {
    data: merged,
    isLoading: isLoading || priceLoading,
    error: error as Error | null,
  }
}

/**
 * A book's line, with a weight only where the book's NAV was derivable.
 *
 * `buildBook` returns 0 for a book whose market value is zero, which would
 * render as "0.0% of the book" -- a claim, not an absence. Null instead, and
 * the caller shows shares.
 */
function toAssetPosition(p: Position, portfolioName: string, bookValue: number): AssetPosition {
  const pnl = unrealised(p)
  return {
    portfolioId: p.portfolioId,
    portfolioName,
    shares: p.shares,
    price: p.price,
    marketValue: p.marketValue,
    weightPct: bookValue > 0 ? p.weightPct : null,
    avgCost: p.avgCost,
    unrealisedGain: pnl?.gain ?? null,
    unrealisedPct: pnl?.pct ?? null,
    asOf: p.asOf,
  }
}

/** The book the reader arrived from, then the largest stake, then nothing. */
export function primaryPosition(
  positions: AssetPosition[],
  portfolioId: string | null,
): AssetPosition | null {
  if (portfolioId) return positions.find(p => p.portfolioId === portfolioId) ?? null
  return positions[0] ?? null
}

/** Every other book, in the order they were derived. */
export function otherPositions(
  positions: AssetPosition[],
  primary: AssetPosition | null,
): AssetPosition[] {
  return primary ? positions.filter(p => p.portfolioId !== primary.portfolioId) : positions
}

/** The largest weight across books, for scaling a bar against the field. */
export function useMaxWeight(positions: AssetPosition[]): number {
  return useMemo(
    () => positions.reduce((m, p) => Math.max(m, p.weightPct ?? 0), 0),
    [positions],
  )
}
