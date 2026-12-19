import React from 'react'
import { clsx } from 'clsx'
import { useAssetWorkspace, primaryPosition } from '../../hooks/useAssetWorkspace'
import { useAnalystRatings } from '../../hooks/useAnalystRatings'
/* The one place that owns the decision vocabulary. A request is only waiting
   when its STATUS says so: a withdrawn request is never ruled on, so filtering
   on `decidedAt == null` alone would leave it in the strip forever. */
import { isAwaitingDecision } from '../../types/decision-timeline'
import type { StripCell } from '../../lib/asset-workspace/strip-targets'

/**
 * UX1a — the persistent investment-context strip.
 *
 * A compact, always-visible row of the load-bearing numbers that today live
 * only inside the Snapshot tab: the firm's rating, its price target and the
 * implied upside, our exposure (attributed to a book), what work is open, and
 * how fresh the case is. It rides inside the asset header, which is already
 * sticky, so these facts stay on screen on every tab.
 *
 * It OWNS no data and adds no query path. It reads the same org-scoped hooks
 * the Snapshot already uses (`useAssetWorkspace`, `useAnalystRatings`), with
 * the same query keys, so React Query serves it from one shared cache and the
 * RLS boundary is unchanged. Nothing here edits anything.
 *
 * Two rules it keeps deliberately:
 *  - Firm vs. personal is never blurred. The rating cell states the FIRM
 *    consensus; the reader's own divergent rating is shown separately as
 *    "You: …", never merged into the consensus figure.
 *  - Absence is stated quietly. A missing rating or target is one muted dash
 *    with "No … yet", not a header full of "Not set".
 */

interface Props {
  assetId: string
  symbol: string | null
  /** Live quote price (from the header's StockQuote), preferred over the cached close for upside. */
  spot: number | null
  /**
   * Pressing a cell asks for THAT FACT, not for a page.
   *
   * It used to hand over a sub-page, which is how the three Research cells
   * came to land wherever Research was last scrolled to: the strip was
   * choosing a destination it has no way to know. It names the fact; the page
   * owns where that fact is written (`lib/asset-workspace/strip-targets`).
   */
  onJump?: (cell: StripCell) => void
  /** UX2 Phase 1: 'band' renders navy cells + light text for the dark identity
   *  band. Presentation only — the data, hooks and query keys are identical. */
  variant?: 'default' | 'band'
  className?: string
}

/*
 * Two decimals, matching the valuation ladder.
 *
 * This rounded to whole dollars, so the SAME expected value printed as "$160"
 * in the strip and "$159.50" in the ladder below it, with an identical
 * "+29.4%" beside each. Two different numbers for one figure invites the
 * reader to work out which is real, and the answer -- that neither is wrong
 * -- costs more attention than the rounding ever saved.
 *
 * Trailing zeros are dropped, so a clean $240 target does not become
 * "$240.00" and the common case stays as short as it was.
 */
const money = (n: number) => {
  const fixed = n.toLocaleString('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })
  return '$' + fixed.replace(/\.00$/, '')
}
const signedPct = (n: number) => (n >= 0 ? '+' : '') + (n * 100).toFixed(1) + '%'

function monthsSince(iso: string | null): number | null {
  if (!iso) return null
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return null
  return Math.max(0, Math.round((Date.now() - t) / (1000 * 60 * 60 * 24 * 30.44)))
}

const EYEBROW = 'block text-[10px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400'
const VALUE = 'text-[14px] font-semibold text-gray-900 dark:text-gray-100 leading-tight'
const SUB = 'text-[11px] text-gray-500 dark:text-gray-400 leading-tight mt-0.5 truncate'
const DASH = 'text-[14px] font-semibold text-gray-300 dark:text-gray-600 leading-tight'

function Cell({
  label, onClick, title, children, band, eyebrow,
}: {
  label: string
  onClick?: () => void
  title?: string
  children: React.ReactNode
  band?: boolean
  eyebrow: string
}) {
  const base = band ? 'bg-transparent' : 'bg-white dark:bg-gray-800'
  const hover = band
    ? 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
    : 'hover:bg-gray-50 dark:hover:bg-gray-700/60'
  /*
   * Both variants now SHARE the row rather than shrink-wrapping.
   *
   * Band cells used to be `flex-none`, so the five facts bunched into 593px of
   * a 1,856px row — 32% — with a thousand pixels of empty surface to their
   * right and the dividers crowded together. `flex-1` spreads them evenly and
   * puts real air between the hairlines; `min-w` keeps them readable and
   * `overflow-x-auto` on the wrapper still carries a narrow viewport.
   *
   * `opacity-55` on an absent metric is gone. Layered on ink-2 it took the
   * label to roughly 2.6:1 — unreadable, not quieted — and on a name with no
   * rating, target or case that was most of the strip. Absence is now said in
   * words ("No target yet") at full contrast, which is the honest version of
   * the same signal.
   */
  const sizing = band
    ? 'flex-1 min-w-[150px] max-w-[300px] px-5 py-1 first:pl-0'
    : 'flex-1 min-w-[132px] px-3 py-2'
  const inner = (
    <>
      <span className={eyebrow}>{label}</span>
      <div className={clsx(band ? 'mt-0.5' : 'mt-1', 'min-w-0')}>{children}</div>
    </>
  )
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title}
        className={`${sizing} text-left ${base} ${hover} transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-inset`}
      >
        {inner}
      </button>
    )
  }
  return <div className={`${sizing} ${base}`}>{inner}</div>
}

export function AssetContextStrip({ assetId, symbol, spot, onJump, variant = 'default', className }: Props) {
  /* One helper so no cell can forget to be a button, or name a cell the
     target table does not have — `StripCell` is checked at every call. */
  const jump = (cell: StripCell) => (onJump ? () => onJump(cell) : undefined)
  const { data, isLoading } = useAssetWorkspace(assetId, symbol, 'overview')
  const { consensus, ratings, myRating } = useAnalystRatings({ assetId })

  const band = variant === 'band'
  // Band variant swaps the cell text to the light-on-navy tokens; default keeps
  // the existing light-surface styling. Logic below is identical either way.
  // 11px rather than 10px, and ink-3 rather than ink-2: at 10px/slate-500 the
  // labels sat at 4.8:1 — technically AA for body copy, but this is uppercase
  // type at well under half body size, and it read as washed out.
  const EYEBROW_C = band
    ? 'block text-[11px] font-semibold uppercase tracking-[0.07em] text-[color:var(--ux2-ink-3)]'
    : EYEBROW
  const VALUE_C = band
    ? 'text-[13.5px] font-semibold tabular-nums tracking-tight text-[color:var(--ux2-ink)] leading-tight'
    : VALUE
  const SUB_C = band
    ? 'text-[11px] text-[color:var(--ux2-ink-2)] leading-tight mt-0.5 truncate'
    : SUB
  // "No target yet" is an ANSWER, not a missing value, so the dash reads at the
  // same weight as a number would. It used to share ink-2 with the sub-line,
  // which made the whole cell one tone.
  const DASH_C = band
    ? 'text-[14px] font-semibold text-[color:var(--ux2-ink-3)] leading-tight'
    : DASH
  // Band variant (the asset header): a compact inline context ROW — thin
  // dividers between facts, no boxed cells, no outer frame — so it supports the
  // page rather than dominating it as five equal tiles. Default keeps the tiled
  // grid used elsewhere.
  const wrapC = band
    ? 'flex flex-nowrap overflow-x-auto items-stretch divide-x divide-[color:var(--ux2-strip-line)]'
    : 'flex flex-nowrap overflow-x-auto gap-px rounded-lg bg-gray-200 dark:bg-gray-700 border border-gray-200 dark:border-gray-700'

  const ws = data ?? null
  const price = spot ?? ws?.spot ?? null

  // ── Firm rating (consensus) vs. the reader's own ──────────────────────────
  const topRating = consensus && consensus.length > 0 ? consensus[0] : null
  const totalRaters = ratings?.length ?? 0
  const myDiffers =
    !!myRating && !!topRating && myRating.rating_value !== topRating.value

  /*
   * ── Target + implied upside ───────────────────────────────────────────
   *
   * The sub-label used to read "firm target" whatever the number was. It is
   * not always the firm's number: every asset in this book with an official
   * target has several, because Bull, Base and Bear are each `is_official`.
   * "firm target" under $NVDA's 240 told the reader the firm's view was the
   * bull case at +94.1%, when the weighted view is 159.50.
   *
   * So the label now says what the number IS. The hook decides; this only
   * renders the decision, because the two surfaces that publish this number
   * must not each have their own opinion about what it means.
   */
  const target = ws?.target ?? null
  const basis = ws?.targetBasis ?? null
  const upside = target != null && price != null && price > 0 ? (target - price) / price : null
  /*
   * No branch says "firm target".
   *
   * Only a complete, weighted set of cases is the firm's established view, and
   * that branch says so by naming the blend. A lone case is one analyst's
   * target for one scenario; calling it the firm's is the original defect with
   * a smaller denominator.
   */
  /*
   * WHOSE cases, and whether anyone else is on the record.
   *
   * A number resolved from the current coverer's complete set is the current
   * coverage case. It is NOT the firm's target -- `analyst_price_targets` has
   * no column that expresses firm-level authority, so no honest surface can
   * claim one. Saying "coverage" rather than "firm" is the whole distinction.
   *
   * `otherAuthors` exists because the contract preserves a previous or
   * conflicting analyst's cases rather than deleting them, and preserving a
   * row the reader never sees is the same as hiding it. On $AMZN and $GOOGL
   * this is the line that says a second person published.
   */
  const authority = ws?.targetAuthority ?? null
  const otherAuthors = Math.max(0, (ws?.targetAuthorCount ?? 0) - 1)
  /*
   * NAME them where the hook could read the names.
   *
   * "1 other analyst on record" tells a reader a disagreement exists and
   * withholds who holds it, which is the least useful half of the fact: on
   * $AMZN the other analyst is the PM, and whether the dissenting view is the
   * PM's or a junior's changes what the reader does next.
   *
   * Falls back to the count when no name is readable -- a departed member's
   * row is not visible under the current-org policy, and a count is still
   * true. Two names are listed; beyond that the count reads better than a
   * queue, and the full list is on the targets section the cell links to.
   */
  const otherAuthorNames = ws?.targetOtherAuthors ?? []
  const otherAuthorLabel =
    otherAuthorNames.length === 0
      ? otherAuthors === 1
        ? '1 other analyst on record'
        : `${otherAuthors} other analysts on record`
      : otherAuthorNames.length <= 2
        ? `Also on record: ${otherAuthorNames.join(' and ')}`
        : `Also on record: ${otherAuthorNames[0]} and ${otherAuthorNames.length - 1} others`
  const whose = authority === 'current_coverage' ? 'coverage' : 'analyst'
  /* How many cases two analysts are both official on. Reported, never
     resolved here -- see useAssetWorkspace.targetOfficialConflicts. */
  const officialConflictCount = (ws?.targetOfficialConflicts ?? []).length

  const targetSub =
    basis?.kind === 'probability_weighted'
      ? `${whose} view, weighted across ${basis.caseCount} cases`
      : basis?.kind === 'one_of_many'
        ? `${basis.caseName ?? 'one case'} of ${basis.caseCount}, unweighted`
        : basis?.kind === 'single'
          ? `${basis.caseName ?? 'one case'} only, not weighted`
          /* No basis means the hook could not say what the number is. The old
             code fell through to "firm target" here, attributing an
             unattributable figure to the whole firm. Nothing is the honest
             sub-label, and the cell renders without one. */
          : null

  // ── Exposure, attributed to a specific book ───────────────────────────────
  const positions = ws?.positions ?? []
  const primary = primaryPosition(positions, null)
  const bookCount = positions.length

  /*
   * ── Open work ────────────────────────────────────────────────────────────
   *
   * This counted live IDEAS and nothing else, so a name with a buy request
   * sitting unanswered read "None open · nothing waiting" in a strip that
   * never scrolls away -- directly above an Overview leading with "A buy in
   * Large Cap Growth is waiting on a decision". Two parts of one screen
   * disagreeing, with the sticky one wrong.
   *
   * A ruling owed outranks an idea in play, so a waiting request is what the
   * cell says when there is one. The idea/request pair is deduplicated
   * exactly as the Overview's queue deduplicates it -- a request raised on an
   * idea is ONE piece of work -- so the count here and the rows there cannot
   * come to different totals.
   */
  const awaitingDecision = (ws?.decisions ?? []).filter(isAwaitingDecision)
  const queuedIdeaIds = new Set(
    awaitingDecision.map(d => d.ideaId).filter((v): v is string => !!v),
  )
  const unqueuedIdeas = (ws?.liveIdeas ?? []).filter(i => !queuedIdeaIds.has(i.id))
  const openWork = awaitingDecision.length + unqueuedIdeas.length
  const topRequest = awaitingDecision[0] ?? null
  const topIdea = unqueuedIdeas[0] ?? null

  // ── Case freshness ────────────────────────────────────────────────────────
  const age = monthsSince(ws?.caseWrittenAt ?? null)
  const newSince = ws?.evidence?.filter(e => e.isNewSinceReview).length ?? 0
  const stale = age != null && age >= 6

  if (isLoading && !ws) {
    return (
      <div
        className={`${wrapC} ${className ?? ''}`}
        aria-hidden="true"
      >
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex-1 min-w-[132px] bg-white dark:bg-gray-800 px-3 py-2">
            <div className="h-2 w-12 rounded bg-gray-100 dark:bg-gray-700 animate-pulse" />
            <div className="h-3.5 w-16 rounded bg-gray-100 dark:bg-gray-700 mt-2 animate-pulse" />
          </div>
        ))}
      </div>
    )
  }

  return (
    <div
      role="group"
      aria-label="Investment context"
      className={`${wrapC} ${className ?? ''}`}
    >
      {/* Firm rating */}
      <Cell label="Firm rating" onClick={jump('rating')} title="Go to the rating" band={band} eyebrow={EYEBROW_C}>
        {topRating ? (
          <>
            <div className={VALUE_C + ' truncate'}>{topRating.value}</div>
            <div className={SUB_C}>
              {myDiffers
                ? <span className="text-primary-600 dark:text-primary-400 font-medium">You: {myRating!.rating_value}</span>
                : `${topRating.count} of ${totalRaters}`}
            </div>
          </>
        ) : (
          <>
            {/*
             * "Not assigned", not "No rating yet".
             *
             * A rating is an EXPLICIT act. The absence of one says nothing
             * about whether the desk has a view -- NVDA carries a written
             * thesis, a three-case ladder and a synthesized firm verdict
             * while this cell is empty. "No rating yet" invited the reading
             * that nobody had looked at the name, which contradicted the
             * research sitting inches below it.
             *
             * The cell is NOT filled in from research sentiment or from
             * valuation upside. Those are different concepts and deriving one
             * from another would manufacture a rating nobody assigned.
             */}
            <div className={DASH_C}>—</div>
            <div className={SUB_C}>Not assigned</div>
          </>
        )}
      </Cell>

      {/* Price target + upside */}
      <Cell label="Price target" onClick={jump('target')} title="Go to the price targets" band={band} eyebrow={EYEBROW_C}>
        {target != null ? (
          <>
            <div className={VALUE_C + ' tabular-nums flex items-baseline gap-1.5'}>
              {money(target)}
              {upside != null && (
                <span className={`text-[11px] font-semibold ${upside >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                  {signedPct(upside)}
                </span>
              )}
            </div>
            {targetSub ? <div className={SUB_C}>{targetSub}</div> : null}
            {/* Somebody else published against this name. Shown, not hidden:
                the contract keeps a superseded or conflicting analyst's cases
                precisely so a reader is told they exist. */}
            {otherAuthors > 0 ? (
              <div className={SUB_C} title={otherAuthorNames.join(', ') || undefined}>
                {otherAuthorLabel}
              </div>
            ) : null}
            {/*
              The data contradicting ITSELF, which is not the same fact as the
              line above and is why it gets its own line and an amber tone.

              "Also on record" is ordinary: a colleague published a view.
              This says two analysts are both flagged OFFICIAL on the same
              case, so the number above was chosen by precedence from
              contradictory inputs. The reader cannot infer that from an
              author count, and until now nothing told them.

              Amber, not red: the figure is not wrong, its provenance is
              contested. Red would say the number is broken, which would be
              its own false claim.
            */}
            {officialConflictCount > 0 ? (
              <div
                className="text-[11px] leading-tight text-amber-700 dark:text-amber-500"
                title={
                  'Two or more analysts are each marked official on the same case. '
                  + 'The figure above follows coverage precedence; the competing '
                  + 'case is listed in Price targets.'
                }
              >
                {officialConflictCount === 1
                  ? 'Contested: 2 analysts marked official on one case'
                  : `Contested: 2+ analysts marked official on ${officialConflictCount} cases`}
              </div>
            ) : null}
          </>
        ) : (
          <>
            <div className={DASH_C}>—</div>
            <div className={SUB_C}>No target yet</div>
          </>
        )}
      </Cell>

      {/* Exposure, attributed to a book */}
      <Cell label="Exposure" onClick={jump('exposure')} title="Go to exposure and valuation" band={band} eyebrow={EYEBROW_C}>
        {primary && primary.weightPct != null ? (
          <>
            <div className={VALUE_C + ' tabular-nums'}>{primary.weightPct.toFixed(1)}%</div>
            <div className={SUB_C}>
              {primary.portfolioName}{bookCount > 1 ? ` · +${bookCount - 1} book${bookCount - 1 > 1 ? 's' : ''}` : ''}
            </div>
          </>
        ) : (
          <>
            {/* "Not held" is the answer to Exposure, so it reads at the value
                level. The appended text-gray-500 used to override the band
                token and drop it below the label beside it. */}
            <div className={band ? VALUE_C : VALUE_C + ' text-gray-500 dark:text-gray-400'}>Not held</div>
            <div className={SUB_C}>no book you can see</div>
          </>
        )}
      </Cell>

      {/* Open work */}
      <Cell label="Active work" onClick={jump('work')} title="Go to the open work" band={band} eyebrow={EYEBROW_C}>
        {topRequest ? (
          /* Amber, like the Overview's action rail and the case-staleness
             value above: somebody is blocked on a human. */
          <>
            <div className={VALUE_C + ' text-amber-700 dark:text-amber-400'}>
              {awaitingDecision.length === 1
                ? 'Awaiting a decision'
                : `${awaitingDecision.length} awaiting a decision`}
            </div>
            <div className={SUB_C}>
              {[topRequest.action, topRequest.portfolioName].filter(Boolean).join(' · ')
                || 'nobody has ruled'}
            </div>
          </>
        ) : openWork > 0 ? (
          <>
            <div className={VALUE_C}>{openWork} open</div>
            <div className={SUB_C}>
              {[topIdea?.action, topIdea?.portfolioName].filter(Boolean).join(' · ') || 'in play'}
            </div>
          </>
        ) : (
          <>
            <div className={band ? VALUE_C : VALUE_C + ' text-gray-500 dark:text-gray-400'}>None open</div>
            <div className={SUB_C}>nothing waiting</div>
          </>
        )}
      </Cell>

      {/* Case freshness */}
      <Cell label="Case freshness" onClick={jump('case')} title="Go to the investment case" band={band} eyebrow={EYEBROW_C}>
        {age != null ? (
          <>
            <div className={VALUE_C + (stale ? ' text-amber-700 dark:text-amber-400' : '')}>
              {age === 0 ? 'This month' : `${age} mo old`}
            </div>
            {/* Evidence freshness is a SEPARATE fact from the case's age: an old
                case with no newer research is still old, never "up to date". */}
            {/* Both forms name what the count is measured SINCE. They ended
                on a dangling "since", which left the reader to guess the
                reference point of the only number in the cell -- and the
                answer is not obvious, because the case's own age sits
                directly above it and is measured from the same instant. */}
            <div className={SUB_C}>
              {newSince > 0
                ? `${newSince} new item${newSince > 1 ? 's' : ''} since the case was written`
                : 'nothing new since the case was written'}
            </div>
          </>
        ) : (
          <>
            <div className={DASH_C}>—</div>
            <div className={SUB_C}>No case yet</div>
          </>
        )}
      </Cell>
    </div>
  )
}
