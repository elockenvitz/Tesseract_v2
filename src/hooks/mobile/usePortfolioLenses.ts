import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { useOrganizationOptional } from '../../contexts/OrganizationContext'
import { statedAtOf } from '../../lib/signals/horizon-copy'
/* The one rule for "has this view run out", shared with the Asset Page and
   the Asset Workspace. See its header for why the stored outcome wins. */
import { targetFreshness, type FreshnessOutcomeInput } from '../../lib/outcomes/target-freshness'
import { isPriceable, targetIsPlausible } from '../../lib/signals/instruments'
import { fetchLatestBenchmarkWeightsFor } from '../../lib/holdings/benchmark-latest-query'
import { currentBook, type CurrentBook } from '../../lib/holdings/portfolio-context'
import { markFor, currentRows } from '../../lib/portfolio/holdings'
import { marketObservationFor, reachedCase, groupLaddersByAnalyst } from '../../lib/signals/target-basis'
import { fetchLatestClosesForAssets } from '../../lib/market-data/latest-closes'

/**
 * Four questions about the book that no existing screen asks.
 *
 * ── PRICE BASIS: this hook values at MARKET, and used not to ─────────────
 *
 * Every line here was valued as `shares * price` -- the stored CARRYING
 * price -- for both the numerator and the denominator, while the Portfolio
 * lens valued the same rows through the pricing authority. Both were
 * internally consistent, which is exactly why neither was caught: the
 * weights summed to 100% and looked entirely reasonable. They were answering
 * different questions about the same position under the same label.
 *
 * Measured on production Concentrated Quality, 2026-12-01:
 *
 *     Explore feed    BRK.B  10.00%   (carrying basis)
 *     Portfolio lens  BRK.B  12.61%   (market basis)
 *
 * So the holdings read below joins `assets.id` and `current_symbol`, the
 * closes are fetched once, and BOTH the per-line `value()` and the
 * `currentBook` denominator are given the same `marks`. A numerator on one
 * basis over a denominator on another is how this started.
 *
 * A failed close read degrades to carrying values, which then report as
 * `book_mark` with their real age -- the same degradation the Portfolio lens
 * already has. A feed that renders nothing is worse than one that renders
 * honestly dated marks, which is why that read is `.catch(() => null)`.
 *
 * NOTE for whoever edits the query block below: `npm run guard:holdings`
 * only recognises a snapshot reducer (`currentRows`, `currentBook`, ...)
 * within 2500 characters of the holdings table read. A long comment
 * inserted between them pushes the reducer out of that window and the gate
 * reports a NEW undated aggregating query. That is why the reasoning lives
 * up here instead of beside the code it describes.
 *
 * Do not name that table in full here either: the audit scans for the
 * literal call text, so spelling it out in a comment invents a phantom
 * query site at this line.
 *
 * Everything else in the product reports a portfolio one portfolio at a time,
 * and reports what a position *is*. These ask something instead — is the size
 * consistent with the view, is a name a bigger bet than any single portfolio
 * shows, has the thesis already played out, has the view expired — which is
 * what earns a full screen in a feed rather than a row in a table.
 *
 * All four are computed from data the org already has. Nothing needs a new
 * provider or a new column.
 */

export interface ConvictionGap {
  /**
   * Date of the holdings snapshot these weights came from. ISO.
   *
   * Carried because a card that shows a book number must be able to say WHEN
   * the book was true. Stamping it with the current time claimed a freshness
   * the number never had — the same lie the fabricated quote used to tell, and
   * it rendered as "book Aug 18" on weights from an April snapshot.
   */
  asOf: string

  assetId: string
  symbol: string
  companyName: string | null
  /** Position size as a share of the portfolio it sits in. */
  weightPct: number
  /** Upside to the price target, as a fraction of current price. */
  upsidePct: number
  /**
   * Stated conviction, where one exists.
   *
   * Conviction and upside are different claims and the tile needs both. A
   * high-conviction name with no upside left is a different problem from a
   * low-conviction name trading far below target, and reading either number
   * alone gets both wrong.
   */
  conviction: string | null
  portfolioId: string
  portfolioName: string
  /**
   * `underweight` — the view is strong and the position is not.
   * `overweight`  — the position is large and the view no longer supports it.
   */
  direction: 'underweight' | 'overweight'
  /** How far apart the two are, for ranking. */
  tension: number
  /**
   * The index weight for this name in this book, where "active" means anything.
   *
   * Null ONLY when the portfolio has no benchmark file at all — in which case
   * there is no such thing as its active weight, and a card that showed one
   * would be describing an index derived from an empty table. A name the file
   * simply does not list is a genuine zero: the index does not hold it, so all
   * of the position is active. Same rule as `buildActiveRiskCard`, which is the
   * other place in this codebase that has to tell those two apart.
   */
  benchmarkPct: number | null
  /**
   * Every position in the same book carrying the SAME stated conviction,
   * with its weight. Heaviest first, subject included.
   *
   * This is what turns the claim from an assertion into something checkable.
   * "High conviction, 0.4% position" invites the answer "so is everything
   * else" — and if the other five high-conviction names average 4%, it does
   * not. The cohort is the only way to tell those two apart, and neither the
   * weight nor the rating says which one you are looking at.
   *
   * Falls back to every sized position in the book when the conviction cohort
   * would be one name. Measured 2026-08-18, that fallback is the ONLY path
   * that ever runs: `analyst_ratings` carries a conviction for exactly one
   * name per organisation, so no two names in a book share one. "Is 0.4%
   * actually small here" is still answerable from the book's own sizes, and
   * that is a real question, so the pane ranks those instead of vanishing.
   *
   * `cohortBasis` says which it is, and the card labels the pane from it — a
   * ranking against the whole book and a ranking against your high-conviction
   * names are different claims and must not share a caption.
   */
  cohort: { symbol: string; weightPct: number }[]
  cohortBasis: 'conviction' | 'book'
}

/** A target the price has already reached or passed. */
export interface TargetBreach {
  /**
   * Date of the holdings snapshot these weights came from. ISO.
   *
   * Carried because a card that shows a book number must be able to say WHEN
   * the book was true. Stamping it with the current time claimed a freshness
   * the number never had — the same lie the fabricated quote used to tell, and
   * it rendered as "book Aug 18" on weights from an April snapshot.
   */
  asOf: string

  assetId: string
  symbol: string
  companyName: string | null
  /**
   * The RESOLVED MARKET observation the signal is measured against.
   *
   * ── Why this is no longer the holdings mark ─────────────────────────────
   *
   * This was `Number(e.rows[0].price)` -- the book's carrying price. On NVDA
   * that is 178.60, a mark carried forward from an upload, while the latest
   * close was 151.48 and the base target 150.00. So the card announced
   * "NVDA has reached the target you set for it" with a +19% metric, next to
   * its own chart drawing `price_history_cache` and showing the market about
   * 1% BELOW the same target.
   *
   * Both numbers were right about their own source. Putting them side by side
   * without saying so made the card argue for a decision -- trim, the thesis
   * played out -- that the market did not support. A signal is the wrong place
   * to carry an undated number: `portfolio_holdings` records no column saying
   * when `price` was last a market price, and `apply_trade_to_holdings` copies
   * it forward, so one trade re-dates every mark in a book without anyone
   * re-marking anything.
   *
   * It now comes from `markFor`, the same authority the weights in this hook
   * already use, and a line whose mark resolves only to `book_mark` raises no
   * target signal at all. See `markOrigin`.
   */
  price: number
  /**
   * Where `price` came from. Never `book_mark` on an emitted breach -- that is
   * enforced at the push site, not merely expected here.
   */
  markOrigin: string
  /** When `price` was TRUE, not when it was read. */
  markAsOf: string | null
  /**
   * The book's carrying price, kept for the prose that legitimately reports
   * it ("the book marks it at X").
   *
   * Retained deliberately: the carrying price is the right number for a cost
   * or book-value statement. It is simply not the number a market signal may
   * be measured against, so it travels beside `price` rather than as it.
   */
  bookMark: number | null
  target: number
  /** How far past the target the price is, as a fraction. */
  overshootPct: number
  /**
   * The scenario this target belongs to — "Bear", "Base", "Bull".
   *
   * Null only where the row has no scenario, which is rare and honest: the
   * card then says "target" rather than inventing a case name.
   */
  caseName: string | null
  /**
   * ONE analyst's ladder for this name, so the card can let the reader choose
   * which case they are editing rather than guess.
   *
   * One analyst's, not the asset's. `analyst_price_targets` is keyed per
   * user, so merging two people's cases into a single price-sorted list
   * destroys the bear < base < bull ordering every rule here assumes. See the
   * note on `allCases` for the GOOGL card this produced.
   */
  cases: { id: string; name: string; price: number }[]
  /**
   * How many analysts hold a ladder on this name, this one included.
   *
   * Greater than 1 means the card is reporting ONE view among several, and
   * the prose must not phrase it as the firm's. It is a count rather than a
   * list of names on purpose: resolving names needs another query on the
   * dashboard's critical path, and the count is enough to stop the card
   * overclaiming.
   */
  ladderAuthors: number
  conviction: string | null
  heldIn: string[]
  /** Ids matching `heldIn`, so a context chip can route to the book. */
  heldInIds: string[]
  /** When the target was stated. ISO. Used for the card's own timestamp — see
   *  StaleTarget.expiredAt for why `new Date()` is not acceptable here. */
  statedAt: string
}

/** A target whose own stated horizon has run out. */
export interface StaleTarget {
  /**
   * Date of the holdings snapshot these weights came from. ISO.
   *
   * Carried because a card that shows a book number must be able to say WHEN
   * the book was true. Stamping it with the current time claimed a freshness
   * the number never had — the same lie the fabricated quote used to tell, and
   * it rendered as "book Aug 18" on weights from an April snapshot.
   */
  asOf: string

  assetId: string
  symbol: string
  companyName: string | null
  target: number
  /**
   * Context price. The resolved market mark where one exists, otherwise the
   * book's carrying price -- this lens's claim is about the target's HORIZON,
   * not about a price, so it still fires without a market observation.
   */
  price: number
  /** Where `price` came from, so the card can say which number it is showing. */
  markOrigin: string
  /** When `price` was true. Null for a carrying mark, which is undated. */
  markAsOf: string | null
  timeframe: string | null
  ageMonths: number
  /** Months past the end of its horizon. */
  overdueMonths: number
  heldIn: string[]
  /** Ids matching `heldIn`, so a context chip can route to the book. */
  heldInIds: string[]
  /**
   * When the target was stated. ISO.
   *
   * The real date, carried rather than reconstructed. The card used to date its
   * metric with `Date.now() - ageMonths * 30.44 days`, which is a *synthetic*
   * timestamp: it drifts with the reader's clock, it is rounded to whole
   * months, and it rendered in the eyebrow as a bare unexplained day like
   * "Jun 18" that corresponded to nothing anybody had ever entered.
   */
  statedAt: string
  /**
   * When the horizon actually ran out. ISO.
   *
   * The card's timestamp must be the moment the CONDITION became true, not the
   * moment a browser computed it. These cards are derived client-side, so
   * stamping them with `new Date()` made every one of them read "1 minute ago"
   * on every login — which says the feed is generated for you rather than
   * waiting for you, and is false besides: a target expired months ago and
   * nobody was told.
   */
  expiredAt: string
  /**
   * Who wrote the target row, from `analyst_price_targets.user_id`.
   *
   * Provenance, not a permission. RLS is what actually decides whether a write
   * lands; this carries the same field the policy tests so a control can be
   * offered honestly rather than silently refused. Null where the row predates
   * the column or the query could not resolve it.
   */
  authorId?: string | null
}

export interface CrowdedName {
  /**
   * Date of the holdings snapshot these weights came from. ISO.
   *
   * Carried because a card that shows a book number must be able to say WHEN
   * the book was true. Stamping it with the current time claimed a freshness
   * the number never had — the same lie the fabricated quote used to tell, and
   * it rendered as "book Aug 18" on weights from an April snapshot.
   */
  asOf: string

  assetId: string
  symbol: string
  companyName: string | null
  /** How many portfolios in the org hold it. */
  portfolioCount: number
  /** Total value across those portfolios. */
  totalValue: number
  /** The heaviest single weight it takes in any one of them. */
  maxWeightPct: number
  portfolioNames: string[]
  /**
   * The weight it takes in each book that holds it, heaviest first.
   *
   * `maxWeightPct` alone collapses the finding. "Six books hold it, the
   * heaviest at 7.2%" is compatible with five token positions beside one real
   * bet, and with six books that all believe the same thing — opposite
   * situations with opposite responses. The spread is the claim; the maximum
   * is one point on it.
   */
  weightsByPortfolio: { id: string; name: string; weightPct: number; valueUsd: number }[]
}

/**
 * A position of real size that nobody has ever priced.
 *
 * The other three target lenses all need a target to exist before they can say
 * anything, so the book's least-examined names were structurally invisible to
 * this hook: a 4% position with no price target produced no conviction gap (no
 * upside to compute), no breach and no expiry. The absence was the finding, and
 * nothing was looking for it.
 */
export interface UntargetedPosition {
  /** Date of the holdings snapshot this weight came from. ISO. */
  asOf: string
  assetId: string
  symbol: string
  companyName: string | null
  /** Size in the heaviest book that holds it. */
  weightPct: number
  portfolioName: string
  /** The holdings mark. NOT a live quote: it seeds the tuner, nothing else. */
  price: number
  heldIn: string[]
  /** Ids matching `heldIn`, so a context chip can route to the book. */
  heldInIds: string[]
  /** Stated conviction, where one exists. A rated name with no number on it is
   *  a sharper contradiction than an unrated one. */
  conviction: string | null
}

export interface PortfolioLenses {
  /**
   * Canonical (portfolio, asset) context for the whole org, from the same
   * holdings read the lenses already make.
   *
   * Carried on this result rather than fetched by a second hook so that a
   * Portfolio derivation costs no extra request: the 5000-row holdings query
   * below is the only one anybody needs, and react-query already shares it.
   */
  book: CurrentBook
  conviction: ConvictionGap[]
  crowded: CrowdedName[]
  breaches: TargetBreach[]
  stale: StaleTarget[]
  untargeted: UntargetedPosition[]
  /**
   * Every (asset, portfolio) exposure on the canonical methodology.
   *
   * Keyed by asset id. Exists so a consumer that knows WHICH books hold a name
   * — the scenario card's portfolio chip — can show what that position is
   * worth as a weight, without refetching the whole book to find a
   * denominator. See the construction near the return.
   */
  weightIndex: Map<string, PortfolioExposure[]>
  /**
   * Asset id to ticker, for every holding this query read.
   *
   * ── Why `weightIndex` alone is not enough ────────────────────────────────
   *
   * `weightIndex` is keyed by asset id and its entries name the BOOK, never
   * the name. That is fine for the scenario chip, which already knows which
   * asset it is asking about, and useless for a consumer that wants to rank
   * ACROSS the book -- it gets a complete set of weights it cannot label.
   *
   * Desktop Explore's active-risk template is exactly that consumer, and the
   * alternative was to label only the names the lenses happened to surface.
   * That subset would have produced a FALSE SUPERLATIVE: `outsizedActiveRisk`
   * prints "X is your largest overweight", and the largest within a dozen
   * selected names is not the largest in the book. A number a reader cannot
   * trust is worse than a tile that is not there.
   *
   * So the whole population is labelled. It costs nothing -- the ticker was
   * already joined for the lens rows above, and this is one pass over the same
   * holdings.
   */
  symbolByAssetId: Map<string, string>
}

interface HoldingRow {
  portfolio_id: string
  asset_id: string
  shares: number | null
  price: number | null
  /** Snapshot date. Only the newest per portfolio is a current position. */
  date: string | null
  assets: { symbol: string | null; company_name: string | null } | null
  portfolios: { name: string | null } | null
}

interface TargetInfo {
  /**
   * `analyst_price_targets.id`, carried so the stored horizon can be found.
   *
   * `price_target_outcomes.price_target_id` is the only association this
   * join may use. Matching on price would collapse two analysts who happen
   * to agree on $180; matching on scenario would collapse every revision of
   * a Bull case into one verdict.
   */
  id: string
  price: number
  timeframe: string | null
  rolling: boolean
  createdAt: string
  /**
   * The scenario this row belongs to — "Bear", "Base", "Bull".
   *
   * The writer below already set this and the interface did not declare it,
   * so `tsc` was reporting it and nothing downstream could read it as typed.
   * Declared rather than deleted: naming the case is the whole point of the
   * Case-vs-price fix, and a card that says "target reached" without saying
   * WHICH target asks the reader to guess among their own three numbers.
   */
  caseName: string | null
  /** `analyst_price_targets.user_id`. See `StaleTarget.authorId`. */
  authorId?: string | null
}

/**
 * Conviction is a mosaic, not one number.
 *
 * `analyst_ratings.conviction` is what the analyst says; the gap to the price
 * target is what their own numbers imply. They disagree often, and the
 * disagreement is the signal — high conviction with no upside left means
 * either the target needs raising or the position needs trimming, and neither
 * field says that on its own.
 */
const CONVICTION_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 }

const STRONG_UPSIDE = 0.25
const WEAK_UPSIDE = 0.05
/** Below this a position is too small to be worth flagging either way. */
const MIN_WEIGHT_PCT = 0.5
/** A target this far past its own horizon has stopped being a view. */
const OVERDUE_MONTHS = 2

const AVG_MONTH_MS = 30.44 * 86_400_000

/**
 * Has this view run out, and is it far enough past to interrupt a reader?
 *
 * ── Why these are two questions ──────────────────────────────────────────
 *
 * They used to be one, answered here with arithmetic this lens owned:
 * `created_at` plus the `timeframe` text as 30.44-day months. The Asset Page
 * and the Asset Workspace ask `targetFreshness`, which reads the stored
 * record. Measured against production on 2026-11-14, across all 33 targets,
 * the two disagreed on 18 of the 26 `pending` rows -- and on 5 rows by up to
 * 502 days, because `create_outcome_for_target` RESTARTS a fixed target's
 * horizon from `NOW()` on UPDATE while the derived anchor never moved. The
 * lens went on counting from a horizon the analyst had already replaced, so
 * a reader who renewed a target was told again that it had lapsed.
 *
 * So EXPIRY is now `targetFreshness` -- one rule, three surfaces, agreeing by
 * construction rather than by coincidence. The GRACE stays here, because
 * "two months past is worth an interruption" is this lens's editorial policy
 * about when to speak, not a fact about the target.
 *
 * ── Why this is a function and not inline ────────────────────────────────
 *
 * It was inline, and nothing tested it: `expiredAt` and `overdueMonths`
 * appeared in no suite in the repository, so the branch that decides whether
 * to tell somebody their thesis has lapsed was unverified. Pulled out to the
 * smallest pure boundary that can be driven directly with the production row
 * shapes. Returns null when there is nothing to say.
 */
export function overdueTarget(
  t: Pick<TargetInfo, 'id' | 'timeframe' | 'rolling' | 'createdAt'>,
  outcomes: readonly FreshnessOutcomeInput[],
  nowMs: number,
): { expiredAt: string; overdueMonths: number; ageMonths: number } | null {
  const fresh = targetFreshness(
    {
      id: t.id,
      /* Null on every live row -- these are `timeframe_type: 'preset'`
         targets whose effective date lives on the outcome. Passed explicitly
         so the fallback order is visible at the call site. */
      target_date: null,
      is_rolling: t.rolling,
      created_at: t.createdAt,
      timeframe: t.timeframe,
    },
    outcomes,
    new Date(nowMs),
  )

  /* Only a lapsed horizon is a stale target.
     `hit`, `missed` and `cancelled` are resolved -- somebody reached a
     verdict, and nagging about those is asking for a decision already made.
     `unknown` is not expiry either: a target nothing can date must not be
     retired on a guess. A rolling target reports `current`, which is also
     what the database says by deleting its outcome row outright. */
  if (fresh.state !== 'expired' || !fresh.asOf) return null

  const expiredAtMs = new Date(fresh.asOf).getTime()
  if (!Number.isFinite(expiredAtMs)) return null

  const overdue = (nowMs - expiredAtMs) / AVG_MONTH_MS
  if (!Number.isFinite(overdue) || overdue < OVERDUE_MONTHS) return null

  return {
    /* The horizon the DATABASE recorded, not one recomputed here. */
    expiredAt: new Date(expiredAtMs).toISOString(),
    overdueMonths: Math.round(overdue),
    /* Age still runs from when the view was STATED. Only the horizon moved
       to the stored record. */
    ageMonths: Math.round((nowMs - new Date(t.createdAt).getTime()) / AVG_MONTH_MS),
  }
}
/**
 * Where "nobody has priced this yet" stops being a reasonable answer.
 *
 * Well above MIN_WEIGHT_PCT on purpose. Starter positions and residual tails
 * routinely carry no target and flagging them would produce a card per name on
 * a long book, which is the filler problem the feed has already been through
 * once. At 2% of a portfolio the absence is a decision nobody made.
 */
const UNTARGETED_MIN_PCT = 2

/**
 * How many positions a portfolio needs before a weight means anything.
 *
 * ── Weights that are correct and still wrong ──────────────────────────────
 *
 * Measured against production 2026-08-19: of 36 portfolios on their latest
 * snapshot, several hold ONE position and several hold two. Every price and
 * share count is populated, so the arithmetic is exact — and it produces
 * "MNST is 51.7% of Vision Fund 10K" and "CAT is 100% of Tech & Consumer
 * Growth". Both are true. Both read as a broken calculation, and neither is a
 * finding: in a two-position portfolio every position is enormous by
 * construction, so "this is a large position" carries no information at all.
 *
 * This is `insufficient_coverage` in the contract's own vocabulary — a source
 * too sparse for the claim to mean anything — applied to the denominator
 * rather than to a missing row. Five is where a share stops being an artifact
 * of how few things are in the list.
 *
 * Deliberately NOT a cap on the weight itself. Suppressing "over 40%" would
 * hide the genuine concentration this product exists to surface; what is
 * suppressed is the portfolio too small for a percentage to describe.
 */
/**
 * One asset's exposure in one book, on the canonical methodology.
 *
 * `portfolioPct` is null when the book cannot support a weight claim — no
 * denominator, or fewer than `MIN_POSITIONS_FOR_WEIGHT` positions.
 * `benchmarkPct` is null when the book has NO benchmark file; 0 means the file
 * exists and does not list the name. `activePct` is null unless both are real.
 */
export interface PortfolioExposure {
  portfolioId: string
  name: string
  portfolioPct: number | null
  benchmarkPct: number | null
  activePct?: number | null
  valueUsd: number
}



export function usePortfolioLenses(options?: { enabled?: boolean }) {
  const currentOrgId = useOrganizationOptional()?.currentOrgId ?? null

  return useQuery<PortfolioLenses>({
    queryKey: ['portfolio-lenses', currentOrgId],
    enabled: (options?.enabled ?? true) && !!currentOrgId,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const empty: PortfolioLenses = {
        conviction: [], crowded: [], breaches: [], stale: [], untargeted: [],
        /* Both maps declared. They were omitted, so every early return handed
           back an object that did not satisfy its own type and a consumer
           reading `weightIndex` on it got `undefined` rather than an empty
           map. Desktop Explore's active-risk template reads both. */
        weightIndex: new Map(),
        symbolByAssetId: new Map(),
        book: currentBook([]),
      }

      const { data: holdingsRaw } = await supabase
        .from('portfolio_holdings')
        // `assets.id` and `current_symbol` are joined for the closes lookup:
        // a close is keyed by symbol, and a renamed position resolves only
        // through `current_symbol`.
        .select('portfolio_id, asset_id, shares, price, date, assets(id, symbol, current_symbol, company_name), portfolios!inner(name, organization_id)')
        .eq('portfolios.organization_id', currentOrgId!)
        // Newest first, so the per-portfolio latest date is the first row seen
        // and a truncating limit drops the OLDEST rows rather than an arbitrary
        // slice. Unordered, `limit` cut a nondeterministic set.
        .order('date', { ascending: false, nullsFirst: false })
        .limit(5000)

      const all = (holdingsRaw ?? []) as unknown as HoldingRow[]
      if (!all.length) return empty

      /**
       * One snapshot per portfolio — the newest — and nothing else.
       *
       * This table is a series of dated snapshots, not a position list. Summing
       * every row for the denominator inflated each portfolio's total by the
       * number of dates it holds: measured at 36x on Tech & Consumer Growth and
       * 27x on Vision Fund 10K. Every weight was therefore up to 36 times too
       * small, and because MIN_WEIGHT_PCT rejects anything under 0.5%, the
       * conviction cards silently produced nothing at all rather than producing
       * something visibly wrong.
       *
       * The same collapse — counting distinct assets across all dates as though
       * they were current positions — is what made Vision Fund 10K look like a
       * 29-name portfolio when its latest snapshot holds 2.
       */
      const latestDate = new Map<string, string>()
      for (const h of all) {
        const d = (h as unknown as { date?: string | null }).date ?? ''
        const seen = latestDate.get(h.portfolio_id)
        if (!seen || d > seen) latestDate.set(h.portfolio_id, d)
      }
      const holdings = all.filter(
        h => ((h as unknown as { date?: string | null }).date ?? '') === latestDate.get(h.portfolio_id),
      )
      if (!holdings.length) return empty

      // Price the book at MARKET before taking any weight out of it. See the
      // PRICE BASIS note in this file's header for the measurement; a failed
      // close read degrades to carrying values rather than failing the feed.
      const closes = await fetchLatestClosesForAssets(
        currentRows(all as never).map(r => (r as { assets?: unknown }).assets ?? {}),
      ).catch(() => null)
      // ONE clock reading for the whole derivation: two `Date.now()` calls
      // would let two lines age differently inside a single render, a 1ms
      // race that only ever shows up as a flaky test.
      const marks = { closes, now: Date.now() }

      const value = (h: HoldingRow) => {
        const shares = Number(h.shares) || 0
        const mark = markFor(h as never, h.assets?.symbol ?? null, marks as never, marks.now)
        return mark.priced && mark.price > 0 ? shares * mark.price : 0
      }

      /**
       * The denominators, from the one shared derivation.
       *
       * These were four locals in this closure, and the four lenses below
       * agreed only because they shared them. Anything OUTSIDE the closure —
       * the scenario cards, active risk, any Portfolio family — had to rewrite
       * the same steps, and an audit found 22 of 27 aggregating query sites
       * had already drifted on the first one. `currentBook` is this closure
       * extracted; the lenses read it rather than recomputing it.
       *
       * Two behaviours are strictly tighter than the locals they replace: a
       * book listing one name twice on the same date counts once toward its own
       * denominator, and a book whose positions total zero cannot support a
       * weight claim at all. Both were division-by-something-wrong before.
       */
      // Same `marks` the numerator above uses. A denominator on one basis and
      // a numerator on another is how the two feeds came to disagree in the
      // first place, so they are deliberately the same object.
      const book: CurrentBook = currentBook(all as never, marks as never)
      const totals = new Map<string, number>(
        [...book.byPortfolio].map(([id, b]) => [id, b.totalValue]),
      )
      /** True when this portfolio can support a "% of the portfolio" claim. */
      const weightIsMeaningful = (portfolioId: string) =>
        book.byPortfolio.get(portfolioId)?.weightIsMeaningful ?? false

      const byAsset = new Map<string, { rows: HoldingRow[]; portfolios: Set<string> }>()
      for (const h of holdings) {
        if (!h.asset_id) continue
        const e = byAsset.get(h.asset_id) ?? { rows: [], portfolios: new Set<string>() }
        e.rows.push(h)
        e.portfolios.add(h.portfolio_id)
        byAsset.set(h.asset_id, e)
      }

      /** The newest snapshot date across the rows in play. */
      const snapshotAsOf = (() => {
        const dates = holdings.map(h => (h as unknown as { date?: string | null }).date).filter(Boolean) as string[]
        // Indexed, not `.at(-1)` — the app tsconfig targets a lib without it,
        // so that line was a type error outside the gated card surface.
        const sorted = dates.sort()
        return sorted.length ? new Date(sorted[sorted.length - 1]).toISOString() : new Date().toISOString()
      })()

      const heldIn = (assetId: string) =>
        Array.from(new Set(
          (byAsset.get(assetId)?.rows ?? [])
            .map(h => h.portfolios?.name)
            .filter(Boolean) as string[]
        ))

      /**
       * The ids behind those names, in the same order.
       *
       * Kept as a parallel array rather than folded into `heldIn` so the many
       * existing readers of `heldIn` keep working unchanged. Deduplicated by
       * NAME, matching `heldIn` exactly, so index N of one always corresponds to
       * index N of the other — two books sharing a name would otherwise desync
       * the arrays and route a chip to the wrong portfolio.
       */
      const heldInIds = (assetId: string) => {
        const seenName = new Set<string>()
        const out: string[] = []
        for (const h of byAsset.get(assetId)?.rows ?? []) {
          const name = h.portfolios?.name
          if (!name || seenName.has(name)) continue
          seenName.add(name)
          out.push(h.portfolio_id)
        }
        return out
      }

      // ── Crowding ──────────────────────────────────────────────────────────
      const crowded: CrowdedName[] = []
      for (const [assetId, e] of byAsset) {
        if (e.portfolios.size < 2) continue
        // Cash is in every book by construction, so "held across more of the
        // book than any one portfolio shows" is trivially true of it and means
        // nothing. Crowding is a claim about concentrated exposure to one
        // thesis, and cash is the absence of a thesis.
        if (!isPriceable(e.rows[0]?.assets?.symbol)) continue

        // One entry per BOOK, not per row. `e.rows` is already reduced to the
        // newest snapshot per portfolio upstream, but a portfolio that holds
        // the name in two lots would otherwise appear twice on the chart as
        // two smaller positions.
        const byPortfolio = new Map<string, { id: string; name: string; weightPct: number; valueUsd: number }>()
        for (const h of e.rows) {
          const t = totals.get(h.portfolio_id) ?? 0
          if (t <= 0) continue
          const prev = byPortfolio.get(h.portfolio_id)
          const pct = (value(h) / t) * 100
          byPortfolio.set(h.portfolio_id, {
            // The id was already the map key and was being thrown away by
            // `.values()`. It is what makes each row in the disclosure a way
            // into the book rather than a line of text: without it the drawer
            // names three portfolios and offers no route to any of them.
            id: h.portfolio_id,
            name: h.portfolios?.name ?? 'Portfolio',
            weightPct: (prev?.weightPct ?? 0) + pct,
            // Weight and money are different facts and the card needs both. A
            // 25% weight in a small book can be far less exposure than 4% in a
            // large one, and "crowded" is a claim about the firm's money.
            valueUsd: (prev?.valueUsd ?? 0) + value(h),
          })
        }
        const weightsByPortfolio = [...byPortfolio.values()]
          .sort((a, b) => b.weightPct - a.weightPct)

        crowded.push({
          assetId,
          symbol: e.rows[0].assets?.symbol ?? '?',
          companyName: e.rows[0].assets?.company_name ?? null,
          portfolioCount: e.portfolios.size,
          totalValue: e.rows.reduce((n, h) => n + value(h), 0),
          maxWeightPct: weightsByPortfolio[0]?.weightPct ?? 0,
          weightsByPortfolio,
          portfolioNames: heldIn(assetId),
          asOf: snapshotAsOf,
        })
      }
      crowded.sort((a, b) => b.portfolioCount - a.portfolioCount || b.totalValue - a.totalValue)

      /**
       * Every position in one book carrying one stated conviction.
       *
       * Built lazily and cached, because a portfolio with six high-conviction
       * names would otherwise rebuild the same list six times — once per card.
       *
       * Scoped to the portfolio, never across the org. A name's weight is a
       * share of ITS book, so putting two portfolios' weights on one axis
       * compares fractions of different denominators — the same category error
       * as summing across snapshot dates.
       */
      const cohortCache = new Map<string, { symbol: string; weightPct: number }[]>()
      const weightsIn = (portfolioId: string, stated: string | null) => {
        const key = `${portfolioId}:${stated ?? '*'}`
        const hit = cohortCache.get(key)
        if (hit) return hit
        const total = totals.get(portfolioId) ?? 0
        const out: { symbol: string; weightPct: number }[] = []
        if (total > 0) {
          for (const h of holdings) {
            if (h.portfolio_id !== portfolioId) continue
            if (stated && (convictionOf.get(h.asset_id) ?? null) !== stated) continue
            const w = (value(h) / total) * 100
            if (!Number.isFinite(w) || w <= 0) continue
            out.push({ symbol: h.assets?.symbol ?? '?', weightPct: w })
          }
          out.sort((a, b) => b.weightPct - a.weightPct)
        }
        cohortCache.set(key, out)
        return out
      }

      /**
       * Prefer the conviction cohort; fall back to the book.
       *
       * A cohort of one is the subject looking at itself, which answers
       * nothing. Today that is every case — one rated name per org — so this
       * always returns the book, and the basis flag makes the card say so
       * rather than captioning a book-wide ranking as a conviction peer group.
       */
      const cohortOf = (portfolioId: string, stated: string | null) => {
        const byConviction = stated ? weightsIn(portfolioId, stated) : []
        return byConviction.length > 1
          ? { cohort: byConviction, cohortBasis: 'conviction' as const }
          : { cohort: weightsIn(portfolioId, null), cohortBasis: 'book' as const }
      }

      // ── Targets and conviction ────────────────────────────────────────────
      // analyst_price_targets rather than price_targets: it is the table the
      // product actually writes to, and it carries the horizon — which is what
      // makes "this view has expired" answerable at all.
      const assetIds = Array.from(byAsset.keys()).slice(0, 500)
      const [{ data: targets }, { data: ratings }, { data: outcomeRows }] = await Promise.all([
        supabase
          .from('analyst_price_targets')
          /**
           * `user_id`, so a card can tell whether the reader may revise the row.
           *
           * ── Why this is not a new permission model ────────────────────────
           *
           * It is the column RLS already enforces on this table —
           * `auth.uid() = user_id` — and the one `selectCurrentLadders` already
           * reads for the scenario ladder. The policy fails SILENTLY, matching
           * zero rows and returning success, so a control rendered without this
           * check is a control that appears to work and does not.
           *
           * Case-vs-price could answer that question and target-expired could
           * not, purely because this select had never asked for the column. One
           * field closes the asymmetry; nothing new is invented, and nothing
           * reads it for ranking.
           */
          .select('id, asset_id, user_id, price, timeframe, is_rolling, is_official, created_at, updated_at, scenarios:scenario_id(name)')
          .eq('organization_id', currentOrgId!)
          .in('asset_id', assetIds)
          .order('is_official', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('analyst_ratings')
          .select('asset_id, conviction, created_at')
          .in('asset_id', assetIds)
          .order('created_at', { ascending: false }),
        /*
         * The horizon, as the database recorded it.
         *
         * ── Why this read exists ──────────────────────────────────────────
         *
         * This lens used to derive its own expiry: `created_at` plus the
         * `timeframe` text converted to 30.44-day months. The Asset Page and
         * the Asset Workspace ask `targetFreshness`, which reads the stored
         * record. Two definitions of "expired", and they disagree.
         *
         * Measured against production on 2026-11-14, over all 33 targets:
         *   - 32 of 33 stored horizons are exactly
         *     `target_set_date + N CALENDAR months`, not 30.44-day months.
         *   - `target_set_date` differs from `created_at` on 5 rows, by up to
         *     502 days -- because `create_outcome_for_target` RESTARTS a
         *     fixed target's horizon from `NOW()` on UPDATE, which is a
         *     republished target genuinely getting a fresh horizon. The
         *     derived anchor never moved, so this lens went on counting from
         *     a horizon the analyst had already replaced.
         *   - 18 of the 26 `pending` rows had a stored horizon different from
         *     the derived one.
         *
         * So the fix is not a better derivation. The database writes the
         * resulting horizon into `target_date` on every insert AND every
         * update, which makes it a stored fact rather than something to
         * recompute -- and makes the whole created_at-versus-updated_at
         * argument moot.
         *
         * ── RLS ───────────────────────────────────────────────────────────
         *
         * `price_target_outcomes_select` is `TO authenticated` and requires
         * `organization_id IS NOT NULL AND is_active_member_of_current_org()
         * AND organization_id = current_org_id()`. The org filter below
         * matches that predicate rather than relying on it, for the reason
         * the `user_id` note above gives: this policy also fails SILENTLY,
         * returning success with zero rows. All 33 live rows carry an
         * `organization_id`, so none is invisible for want of one.
         *
         * In the same wave as the other two reads, not after them.
         */
        supabase
          .from('price_target_outcomes')
          .select('price_target_id, status, target_date')
          .eq('organization_id', currentOrgId!)
          .in('asset_id', assetIds),
      ])

      /**
       * Index weights, so a sizing control can say what the active weight is.
       *
       * ── Why this is filtered by asset, and why the file check is separate ──
       *
       * The first version read every benchmark row for every held portfolio.
       * Measured against production: that is 14,472 rows for this organisation
       * alone, against a PostgREST page cap of 1,000. The read came back
       * TRUNCATED — and a truncated file is worse than no file, because the
       * lookup below cannot tell "the index does not list this name" from "this
       * name was on page two". Every asset past the cap would have resolved to
       * a benchmark weight of zero and the card would have asserted a full
       * active weight it had no evidence for. Same defect the active-risk
       * builder's `benchmarkNameCount` guard exists to prevent, arrived at from
       * a different direction.
       *
       * So: weights for the names in the lens only, which is bounded by
       * `assetIds`. Whether a book has a file at all is a separate question —
       * it is the fact the zero depends on, and it cannot be inferred from a
       * filtered read. The date probe answers it for free.
       *
       * The table is a dated series, so the read must also be narrowed to each
       * book's newest file. That happens server-side; see
       * `lib/holdings/benchmark-latest-query`.
       */
      const heldPortfolios = Array.from(new Set(all.map(h => h.portfolio_id)))
      /*
       * Each book's newest benchmark file, resolved per book.
       *
       * This was one unfiltered read across every portfolio — which on a dated
       * series transfers every historical date — plus a second pass of one
       * `count: 'exact'` per portfolio to learn whether a file existed at all.
       *
       * The date probe inside the helper answers both questions at once: a
       * portfolio with no file gets `undefined`, which is exactly what the
       * old count's zero meant. So this is the same number of round trips as
       * before, with the 33x payload removed and the full count scans gone.
       */
      let bench: Array<Record<string, unknown>> = []
      let benchDates = new Map<string, string | null | undefined>()
      try {
        const latest = await fetchLatestBenchmarkWeightsFor(
          supabase as never,
          heldPortfolios,
          { assetIds },
        )
        bench = latest.rows
        benchDates = latest.datesByPortfolio
      } catch (benchErr) {
        console.warn('[lenses] benchmark weights failed', benchErr)
      }
      /** Whether each book has an index file at all. */
      const hasBenchFile = (portfolioId: string) => benchDates.get(portfolioId) !== undefined
      /** Weight by portfolio, then by asset — for the queried assets only. */
      const benchByPortfolio = new Map<string, Map<string, number>>()
      for (const b of bench as any[]) {
        let m = benchByPortfolio.get(b.portfolio_id)
        if (!m) { m = new Map(); benchByPortfolio.set(b.portfolio_id, m) }
        m.set(b.asset_id, Number(b.weight))
      }
      const benchmarkFor = (portfolioId: string, assetId: string): number | null => {
        // No file for this book: "active" is undefined, not zero. Measured, 7
        // of the active portfolios in production have one and the rest do not.
        if (!hasBenchFile(portfolioId)) return null
        // The file exists and does not list this name, so the index does not
        // hold it — a genuine zero, and the whole position is active.
        return benchByPortfolio.get(portfolioId)?.get(assetId) ?? 0
      }

      // Official first, then most recent. An older or unofficial target is a
      // superseded view, not a second opinion.
      /*
       * The stored horizons, in the shape the shared rule takes.
       *
       * Rolling targets have no row here at all -- the trigger deletes it --
       * so an absence is meaningful and is handled by `targetFreshness`
       * rather than by filtering here.
       */
      const outcomes: FreshnessOutcomeInput[] = ((outcomeRows ?? []) as any[]).map(r => ({
        price_target_id: String(r.price_target_id),
        status: String(r.status),
        target_date: r.target_date ?? null,
      }))

      const target = new Map<string, TargetInfo>()
      /**
       * Targets dropped for being nowhere near the tape, kept for the log.
       *
       * A target more than 3x from the price is an artifact rather than a view:
       * entered against a pre-split share count, typed into the wrong field, or
       * never revisited across a corporate action. GOOGL ($1,605 against $344),
       * AMZN ($90 against $259) and PLTR ($50 against $172) are all in this
       * bucket today, and each would otherwise render a confident card claiming
       * a return nobody believes.
       *
       * They are dropped from the target lenses ONLY. The position still exists
       * and still shows up under crowding or size; what is suppressed is the
       * arithmetic that treats a broken number as a stated view.
       */
      const implausibleTargets: string[] = []
      /**
       * Every case per asset, not just the one that ranked first.
       *
       * A target IS a case — every row in `analyst_price_targets` belongs to a
       * scenario — so a card that lets somebody edit "the target" without
       * saying which, and without letting them pick, is asking them to change
       * a number whose identity they cannot see. Carrying the whole ladder is
       * what makes the case selectable on the card.
       */
      /*
       * ── Keyed by asset AND author, which it was not ──────────────────────
       *
       * A LADDER BELONGS TO ONE ANALYST. `analyst_price_targets` is keyed
       * (organization_id, scenario_id, user_id), so two people can each hold a
       * Bear, a Base and a Bull on the same name, and those are two ladders,
       * not six rungs of one.
       *
       * This map was keyed on `asset_id` alone, so it merged them and then
       * sorted the result by price. On a name where the analysts disagree, the
       * merged list is no longer ordered bear < base < bull, and the rule
       * below -- "the lowest case is the floor, not a goal" -- silently
       * discards whichever row happens to be cheapest regardless of which
       * scenario it is.
       *
       * Measured on Brightwater, GOOGL at $269.72 with four official rows:
       *
       *     $185  Base  Emily Thompson
       *     $190  Bear  David Mitchell
       *     $285  Base  David Mitchell
       *     $340  Bull  David Mitchell
       *
       * Merged and sorted, the floor-drop removed THOMPSON'S BASE, and the
       * highest rung the price had passed was MITCHELL'S BEAR. The dashboard
       * therefore announced "GOOGL has reached the target you set for it" at
       * $190, while the author's own base case sat 5.4% ABOVE the market and
       * unreached. It reported a thesis playing out by pointing at the
       * downside scenario.
       *
       * That is the exact failure the comment on `reachedCase` was written to
       * fix -- "a price above the bear case is not an achievement, it is
       * Tuesday" -- fixed within one analyst's ladder and still live across
       * two. Keying by author is what makes the ordering assumption true
       * again, so the floor really is that ladder's floor.
       */
      const ladders = groupLaddersByAnalyst(((targets ?? []) as any[]).map(t => ({
        id: String(t.id),
        assetId: (t.asset_id ?? null) as string | null,
        authorId: (t.user_id ?? null) as string | null,
        scenarioName: (t.scenarios?.name ?? null) as string | null,
        price: t.price,
      })))
      for (const t of (targets ?? []) as any[]) {
        if (!t.asset_id || target.has(t.asset_id)) continue
        const p = Number(t.price)
        if (!Number.isFinite(p) || p <= 0) continue

        const e = byAsset.get(t.asset_id)
        const mark = e ? Number(e.rows[0]?.price) || 0 : 0
        if (mark > 0 && !targetIsPlausible(p, mark)) {
          implausibleTargets.push(
            `${e?.rows[0]?.assets?.symbol ?? t.asset_id}: target ${p} vs mark ${mark}`)
          continue
        }

        target.set(t.asset_id, {
          id: String(t.id),
          price: p,
          timeframe: t.timeframe ?? null,
          rolling: !!t.is_rolling,
          /**
           * When the view was last STATED, not when the row was first written.
           *
           * ── The bug this fixes ────────────────────────────────────────────
           *
           * The horizon was measured from `created_at`, and `created_at` never
           * changes. So a `target_expired` card was unresolvable by
           * construction: a reader could open the editor the card sent them to,
           * write a new number on a fresh twelve-month horizon, save it — and
           * the lens would still compute `ageMonths` from the original date and
           * emit the identical card. Do it twice and the card gets MORE overdue,
           * because the only input that moves is the clock.
           *
           * That is the failure mode where a product asks for a decision,
           * receives one, and shows no sign of having heard it.
           *
           * `updated_at` is what every publish path sets — see
           * `useAnalystPriceTargets`, where `publishPriceTarget` and
           * `savePriceTarget` both stamp it and the draft writer deliberately
           * does not. It is also the semantics the database already chose: the
           * `create_outcome_for_target` trigger restarts a fixed target's expiry
           * from `NOW()` on UPDATE, which is this rule applied to
           * `price_target_outcomes`. The lens had simply never been told.
           *
           * `created_at` remains the fallback for rows written before
           * `updated_at` was populated, and `Math.max` guards the case where a
           * backfill left `updated_at` behind the creation date.
           */
          createdAt: statedAtOf(t.created_at, t.updated_at) ?? t.created_at,
          /**
           * WHICH target this is.
           *
           * Every row in `analyst_price_targets` belongs to a scenario — Bear,
           * Base, Bull — so there is no such thing as "the" target, only the
           * case that ranked first here (official, then most recent). A card
           * saying "target reached" without naming the case is asking the
           * reader to guess which of their three numbers the price passed.
           */
          caseName: (t.scenarios?.name ?? null) as string | null,
          /** See `StaleTarget.authorId`. Provenance for the capability check. */
          authorId: (t.user_id ?? null) as string | null,
        })
      }
      if (implausibleTargets.length) {
        // Loud in the console rather than silent: this is a research-data
        // problem to be fixed at the source, and a suppression nobody can see
        // is indistinguishable from a lens that stopped working.
        console.warn(
          `[lenses] ${implausibleTargets.length} price target(s) suppressed as implausible:`,
          implausibleTargets,
        )
      }

      const convictionOf = new Map<string, string>()
      for (const r of (ratings ?? []) as any[]) {
        if (!r.asset_id || convictionOf.has(r.asset_id) || !r.conviction) continue
        convictionOf.set(r.asset_id, String(r.conviction).toLowerCase())
      }

      // ── Target reached, and target expired ────────────────────────────────
      const breaches: TargetBreach[] = []
      const stale: StaleTarget[] = []
      const now = Date.now()

      for (const [assetId, e] of byAsset) {
        const t = target.get(assetId)
        if (!t) continue
        const symbol = e.rows[0].assets?.symbol ?? '?'
        const companyName = e.rows[0].assets?.company_name ?? null

        /*
         * ── The market observation this lens measures against ─────────────
         *
         * `markFor` is the pricing authority, and `marks` is the SAME object
         * the weights above are derived from, so a weight and a target signal
         * on one card cannot be on two bases or two clock readings.
         *
         * `bookMark` is kept separately: it is still the right number for a
         * book-value statement, and the card's prose reports it as such.
         */
        const resolved = markFor(e.rows[0] as never, symbol, marks as never, marks.now)
        const bookMark = Number(e.rows[0].price) || null

        /*
         * A MARKET observation, or null. Never the carrying price.
         *
         * `book_mark` is the carrying price, and nothing records when it was
         * last a market price, so its age cannot be judged -- the same reason
         * `assessSizingPrice` refuses it for a trade. A target claim is an
         * investment signal, so it gets the same answer rather than a softer
         * one.
         *
         * Null here rather than a fallback, on purpose: falling back to the
         * carrying price is precisely the behaviour being corrected.
         */
        const marketPrice = marketObservationFor(resolved as never)

        // Context for the expired-target lens below, which may legitimately
        // show a carrying price as long as it says that is what it is.
        const contextPrice = marketPrice ?? bookMark ?? 0
        const contextOrigin = marketPrice != null ? resolved.origin : 'book_mark'

        /**
         * Which case counts as a target REACHED.
         *
         * ── The bug this replaces ────────────────────────────────────────
         *
         * It compared against `t.price` — whichever single row ranked first
         * (official, then most recent). On a name with a ladder that is
         * routinely the BEAR case, and a price above the bear case is not an
         * achievement, it is Tuesday. Reported on AMZN: "it says the target is
         * reached, based on the bear case".
         *
         * A ladder is ordered bear < base < bull, and each case means
         * something different. Passing the LOWEST is the downside scenario not
         * happening; passing one above it is the thesis playing out. So the
         * lowest case never triggers a reach — it is the floor, not a goal.
         *
         * Of the cases that do qualify, the HIGHEST one the price has passed
         * is the honest headline: a price through the bull case has also
         * passed the base, and reporting the base would understate it.
         *
         * A name with a single case has no floor to exclude, so that one still
         * counts — there is no ladder to reason about.
         */
        /*
         * ONE analyst's ladder -- the author of the row that ranked first.
         *
         * Ranking is `is_official desc, created_at desc`, so this is the most
         * recent official view on the name, and `t.authorId` is who holds it.
         * Reading their ladder and nobody else's is what keeps bear < base <
         * bull true, which is the assumption every rule below depends on.
         *
         * The other analysts' ladders are deliberately NOT merged in and
         * deliberately NOT raised as extra cards. A second analyst
         * disagreeing is a real and interesting fact, but it is a fact about
         * the asset's case, and it belongs on the Asset Page where both
         * ladders can be shown side by side -- not smuggled into a card whose
         * sentence has room for one number. `ladderAuthors` carries the count
         * so the card can say that the view it is reporting is one of
         * several, rather than implying it is the firm's.
         */
        const ladder = ladders.ladderFor(assetId, t.authorId ?? null)
        const ladderAuthors = Math.max(1, ladders.authorsFor(assetId))
        /*
         * ── Current proximity, not a historical crossing ──────────────────
         *
         * `marketPrice` is where the name trades NOW, so `passed` is the set
         * of cases it is above NOW. A name that once traded through its target
         * and has since fallen back below it has an EMPTY `passed` set and
         * raises no card -- which is the accurate representation, because "has
         * reached the target you set for it" is a claim about the present.
         *
         * This lens deliberately does NOT assert a historical crossing. Doing
         * that honestly needs the price series (`price_history_cache`), a
         * high-water mark and a crossing date, and it is a different claim
         * with a different card. It is not built here.
         *
         * The practical consequence on NVDA: at a carrying 178.60 it was
         * +19% through the 150 base and shouted; at the market close it sits
         * marginally above the same target, so the card either disappears or
         * reports a figure the chart beside it agrees with.
         */
        const hit = reachedCase(marketPrice, ladder)

        // The thesis played out and nothing in the product says so. Either the
        // target is raised or the position is a hold with no stated upside —
        // both are decisions, and neither happens if nobody is told.
        if (hit) {
          breaches.push({
            assetId, symbol, companyName,
            // `marketPrice` is non-null here: `hit` is only set when it is.
            price: marketPrice as number,
            target: hit.price,
            markOrigin: resolved.origin,
            markAsOf: resolved.asOf ?? null,
            bookMark,
            caseName: hit.name ?? null,
            cases: ladder,
            ladderAuthors,
            overshootPct: ((marketPrice as number) - hit.price) / hit.price,
            statedAt: t.createdAt,
            conviction: convictionOf.get(assetId) ?? null,
            heldIn: heldIn(assetId),
            heldInIds: heldInIds(assetId),
            asOf: snapshotAsOf,
          })
        }

        /*
         * Has this view run out, and is it far enough past to ask about?
         *
         * Those are two questions and this used to answer them as one, with
         * its own arithmetic. Now the first is `targetFreshness` -- the same
         * rule the Asset Page and the Asset Workspace ask, so the three agree
         * on the same row by construction rather than by coincidence -- and
         * the second is the `OVERDUE_MONTHS` grace, which stays here because
         * it is this lens's editorial policy about when to interrupt a
         * reader, not a fact about the target.
         *
         * A rolling target re-bases continuously and never expires; the
         * database says the same thing by deleting its outcome row outright,
         * and `targetFreshness` reports `current` for it.
         */
        const overdueView = overdueTarget(t, outcomes, now)
        if (overdueView) {
          stale.push({
            assetId, symbol, companyName,
            /*
             * This lens's claim is that the TARGET is past its horizon, which
             * is a fact about the target's date and not about any price. So it
             * still fires when only a carrying mark is available -- suppressing
             * it would delete a correct signal -- and `markOrigin` carries
             * which number the reader is looking at.
             */
            target: t.price, price: contextPrice,
            markOrigin: contextOrigin,
            markAsOf: contextOrigin === 'book_mark' ? null : (resolved.asOf ?? null),
            timeframe: t.timeframe,
            ageMonths: overdueView.ageMonths,
            overdueMonths: overdueView.overdueMonths,
            statedAt: t.createdAt,
            expiredAt: overdueView.expiredAt,
            heldIn: heldIn(assetId),
            heldInIds: heldInIds(assetId),
            asOf: snapshotAsOf,
            authorId: t.authorId ?? null,
          })
        }
      }
      breaches.sort((a, b) => b.overshootPct - a.overshootPct)
      stale.sort((a, b) => b.overdueMonths - a.overdueMonths)

      // ── Conviction against size ───────────────────────────────────────────
      const conviction: ConvictionGap[] = []
      for (const h of holdings) {
        const t = target.get(h.asset_id)
        const price = Number(h.price) || 0
        const total = totals.get(h.portfolio_id) ?? 0
        if (price <= 0 || total <= 0) continue

        const weightPct = (value(h) / total) * 100
        if (weightPct < MIN_WEIGHT_PCT) continue
        // Same reason as untargeted: "sized smaller than your view" is a claim
        // about a share of a portfolio, and a portfolio of two has no shares
        // worth describing.
        if (!weightIsMeaningful(h.portfolio_id)) continue

        const stated = convictionOf.get(h.asset_id) ?? null
        const rank = stated ? (CONVICTION_RANK[stated] ?? 0) : 0
        const upsidePct = t ? (t.price - price) / price : 0
        // Needs at least one of the two signals to say anything at all.
        if (!t && !rank) continue

        // The mosaic: either a strong stated conviction or a large implied
        // upside makes the underweight case. A "high" rating on a 0.4%
        // position is as much a mismatch as a 30% upside on one, and neither
        // field alone would catch both.
        const isUnder = (upsidePct >= STRONG_UPSIDE || rank >= 3) && weightPct < 2
        // Overweight needs both to be weak — a big position with a stale
        // target but genuine high conviction is not obviously wrong.
        const isOver = !!t && upsidePct <= WEAK_UPSIDE && rank <= 2 && weightPct >= 4
        if (!isUnder && !isOver) continue

        conviction.push({
          assetId: h.asset_id,
          symbol: h.assets?.symbol ?? '?',
          companyName: h.assets?.company_name ?? null,
          weightPct,
          upsidePct,
          conviction: stated,
          portfolioId: h.portfolio_id,
          portfolioName: h.portfolios?.name ?? 'Portfolio',
          asOf: snapshotAsOf,
          direction: isUnder ? 'underweight' : 'overweight',
          benchmarkPct: benchmarkFor(h.portfolio_id, h.asset_id),
          // Underweights rank on upside forgone, overweights on size at risk.
          tension: isUnder ? Math.max(upsidePct * 100, rank * 20) : weightPct,
          ...cohortOf(h.portfolio_id, stated),
        })
      }
      conviction.sort((a, b) => b.tension - a.tension)

      /**
       * ── Sized, and never priced ──────────────────────────────────────────
       *
       * Every other lens above starts from `target.get(assetId)` and gives up
       * when there isn't one, which made the book's unexamined names the one
       * thing this hook could not see. A position carrying real weight that
       * nobody has ever put a number on is the largest unstated decision in a
       * portfolio, and it was structurally invisible.
       *
       * The bar is deliberately higher than MIN_WEIGHT_PCT. Small positions
       * routinely have no target and that is fine — a starter position is not a
       * governance failure. `UNTARGETED_MIN_PCT` is where "we have not got to it
       * yet" stops being a reasonable answer.
       */
      const untargeted: UntargetedPosition[] = []
      const seenUntargeted = new Set<string>()
      for (const h of holdings) {
        if (!h.asset_id || target.has(h.asset_id)) continue
        // Cash has no price target and never will. It sits in 29 of this org's
        // portfolios, so without this the largest single category of card in
        // the feed was "cash is a real position with no price on it" — true,
        // unanswerable, and repeated 29 times. Size claims about cash are still
        // legitimate and are made elsewhere.
        if (!isPriceable(h.assets?.symbol)) continue
        // A two-position portfolio makes every position look enormous, so the
        // size that justifies this card would be an artifact of the list length.
        if (!weightIsMeaningful(h.portfolio_id)) continue
        const total = totals.get(h.portfolio_id) ?? 0
        const price = Number(h.price) || 0
        if (price <= 0 || total <= 0) continue

        const weightPct = (value(h) / total) * 100
        if (weightPct < UNTARGETED_MIN_PCT) continue

        // One card per name, on the book that holds most of it. The same asset
        // across four portfolios is one gap, not four, and listing it four
        // times would bury every other finding under the widest-held names.
        const prev = untargeted.find(u => u.assetId === h.asset_id)
        if (prev) {
          if (weightPct > prev.weightPct) {
            prev.weightPct = weightPct
            prev.portfolioName = h.portfolios?.name ?? 'Portfolio'
            prev.price = price
          }
          continue
        }
        if (seenUntargeted.has(h.asset_id)) continue
        seenUntargeted.add(h.asset_id)

        untargeted.push({
          assetId: h.asset_id,
          symbol: h.assets?.symbol ?? '?',
          companyName: h.assets?.company_name ?? null,
          weightPct,
          portfolioName: h.portfolios?.name ?? 'Portfolio',
          price,
          heldIn: heldIn(h.asset_id),
          heldInIds: heldInIds(h.asset_id),
          conviction: convictionOf.get(h.asset_id) ?? null,
          asOf: snapshotAsOf,
        })
      }
      // Biggest unpriced bet first. Size is the whole ranking here: there is no
      // second signal, because the absence of one is the finding.
      untargeted.sort((a, b) => b.weightPct - a.weightPct)

      /**
       * Every (asset, portfolio) exposure, from the numbers already computed.
       *
       * ── Why it lives here ────────────────────────────────────────────────
       *
       * A portfolio weight needs the whole book as its denominator. Any caller
       * that fetches only the rows for the asset it cares about cannot compute
       * one, and a "weight" over a partial denominator is a wrong number
       * rather than a missing one. This hook has already fetched every holding
       * for the org and already built `totals`, `weightIsMeaningful` and
       * `benchmarkFor` — so the index is a projection of work that is done,
       * not a second calculation, and there is no second query.
       *
       * `benchmarkFor` carries the distinction that matters: null when the
       * book has no benchmark file at all, 0 when the file exists and does not
       * list the name. Those are different facts and only the second is a
       * zero. Measured in production: 7 active portfolios have a file, the
       * rest do not.
       *
       * `weightIsMeaningful` is honoured too. A book of two positions makes
       * every weight ~50% and says nothing, so it yields null rather than a
       * technically-correct number nobody should read.
       */
      const weightIndex = new Map<string, PortfolioExposure[]>()
      /* Labels for the index above. See `symbolByAssetId` on the result type:
         a complete set of weights that cannot be labelled can only be ranked
         over a subset, and a subset makes a superlative lie. */
      const symbolByAssetId = new Map<string, string>()
      for (const h of holdings) {
        if (!h.asset_id || !h.portfolio_id) continue
        const ticker = h.assets?.symbol
        if (ticker && !symbolByAssetId.has(h.asset_id)) symbolByAssetId.set(h.asset_id, ticker)
        const total = totals.get(h.portfolio_id) ?? 0
        const name = (h as any).portfolios?.name
        if (!name) continue

        const list = weightIndex.get(h.asset_id) ?? []
        const existing = list.find(e => e.portfolioId === h.portfolio_id)
        // A book holding one name in two lots is ONE exposure, summed.
        const pct = total > 0 && weightIsMeaningful(h.portfolio_id)
          ? (value(h) / total) * 100
          : null
        if (existing) {
          if (pct != null) existing.portfolioPct = (existing.portfolioPct ?? 0) + pct
          existing.valueUsd += value(h)
        } else {
          const benchmarkPct = benchmarkFor(h.portfolio_id, h.asset_id)
          list.push({
            portfolioId: h.portfolio_id,
            name,
            portfolioPct: pct,
            benchmarkPct,
            valueUsd: value(h),
          })
        }
        weightIndex.set(h.asset_id, list)
      }
      // Active is derived once, after the lots are summed.
      for (const list of weightIndex.values()) {
        for (const e of list) {
          e.activePct = e.portfolioPct != null && e.benchmarkPct != null
            ? e.portfolioPct - e.benchmarkPct
            : null
        }
        // Biggest exposure first — the one a reader asks about.
        list.sort((a, b) => (b.portfolioPct ?? -1) - (a.portfolioPct ?? -1))
      }

      return {
        conviction: conviction.slice(0, 12),
        crowded: crowded.slice(0, 12),
        breaches: breaches.slice(0, 12),
        stale: stale.slice(0, 12),
        untargeted: untargeted.slice(0, 12),
        weightIndex,
        symbolByAssetId,
        book,
      }
    },
  })
}
