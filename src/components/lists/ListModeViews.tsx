/**
 * The expanded List row's six modes, as composition only.
 *
 * Named `ListModeViews` rather than `ListRowModes` because `listRowModes.ts`
 * already holds the mode vocabulary and the column→mode map, and two files
 * differing only in case resolve to one module on Windows and macOS.
 *
 * ── Why this file holds no hooks ──────────────────────────────────────────
 *
 * Every mode here is a pure function of its props. The container
 * (`ListRowExpansion`) owns the hooks, the writes and the state; this file owns
 * the picture. Two things follow from that, and both are the point:
 *
 *   • it can be rendered in the fixture gallery, so the layout can actually be
 *     LOOKED at — `guard:gallery` walks the gallery's import graph and fails on
 *     anything that reaches Supabase, which is what keeps this file honest;
 *   • the list-scoped cells that do need hooks (assignee, status, tags) arrive
 *     as ReactNode slots rather than imports.
 *
 * ── The shape every mode shares ───────────────────────────────────────────
 *
 * `AssetTableView` gives the expanded row a FIXED height by density, because
 * its virtualiser must know row sizes up front. A fixed budget is the whole
 * design problem: the first version spent it on one centred rectangle with a
 * line chart in it, which is why it read as an inserted card rather than a
 * working surface.
 *
 * So every mode is the same three regions, and each has to earn its space:
 *
 *   main   the thing the reader clicked, at the largest size it can hold
 *   rail   the investment state needed to INTERPRET that thing
 *   footer only the actions that make sense here — not a constant toolbar
 *
 * Hierarchy comes from type, spacing and alignment rather than from borders,
 * pills or colour. The one colour that survives is the direction of a number
 * and the single amber mark that means somebody has not looked yet.
 */
import React, { useState, useEffect } from 'react'
import {
  ExternalLink, Plus, Pencil, ArrowUpRight, ArrowRight, Check, Maximize2, Minimize2,
  Sparkles,
} from 'lucide-react'
import { clsx } from 'clsx'
import { formatDistanceToNow } from 'date-fns'
import {
  PriceChart, type PricePoint, type PriceEvent, type PriceLevel,
} from '../charts/PriceChart'
import { RatingPill, CoverageChip } from './ListRowAtoms'
import { SECTION_LABEL } from '../../lib/desktop-research/model'
import { stageLabel } from '../../lib/lists/work-state'
import type { ListRowMode } from './listRowModes'
import { richTextToPlain, richTextToPlainBlock } from '../../lib/text/rich-text-plain'
import { formatScenarioProbability } from '../../lib/valuation/scenario-probability'

// ── Shared vocabulary ──────────────────────────────────────────────────

export const money = (n: number) => `$${n.toFixed(2)}`
export const pct = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
/*
 * `toneOf` lived here and is gone with its last caller.
 *
 * It coloured the `Target` / upside figures in the Market, Valuation and
 * Position rails. Those rails restated the verdict line above them and were
 * removed; the verdict colours its own upside clause inline.
 */

/**
 * A label above a value, small-caps.
 *
 * The label is deliberately quieter than anything it describes — at this
 * density a row of equally-weighted label/value pairs reads as a form.
 */
export function Label({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[9.5px] font-semibold uppercase tracking-[0.09em] text-gray-400 dark:text-gray-500">
      {children}
    </div>
  )
}

/**
 * A figure, at one of three sizes.
 *
 * Size IS the hierarchy: `hero` for the thing the mode is about, `md` for the
 * investment state around it, `sm` for supporting context. Renders nothing
 * without a value, so a thin name reads as thin rather than as broken.
 */
export function Figure({
  label, value, size = 'md', tone = 'flat', title, sub,
}: {
  label: string
  value: React.ReactNode
  size?: 'hero' | 'md' | 'sm'
  tone?: 'up' | 'down' | 'flat'
  title?: string
  sub?: React.ReactNode
}) {
  if (value === null || value === undefined || value === '') return null
  /*
   * Tabular figures only for actual figures.
   *
   * `tabular-nums` forces every glyph to the width of a digit, which is what
   * makes a column of prices line up — and what spaced "BUY · ready to
   * recommend" out like a ransom note. A value with no digit in it is a word.
   */
  const numeric = typeof value !== 'string' || /\d/.test(value)
  return (
    <div className="min-w-0" title={title}>
      <Label>{label}</Label>
      <div className={clsx(
        /*
         * `leading-[1.15]`, not `leading-none`.
         *
         * `truncate` is `overflow:hidden`, and at `leading-none` the line box
         * is exactly the font size — so a 26px figure's descenders and the
         * `$` of a currency value were clipped by four pixels. Visible in the
         * running app on "$42,056". The extra two pixels of leading cost the
         * panel nothing and stop the figures being shaved.
         */
        'leading-[1.15] truncate mt-1',
        numeric && 'tabular-nums',
        size === 'hero' && 'text-[26px] font-semibold tracking-tight',
        size === 'md' && 'text-[15px] font-semibold',
        size === 'sm' && 'text-[12.5px] font-medium',
        tone === 'up' && 'text-emerald-600 dark:text-emerald-400',
        tone === 'down' && 'text-rose-600 dark:text-rose-400',
        tone === 'flat' && 'text-gray-900 dark:text-gray-100',
      )}>
        {value}
      </div>
      {sub && (
        <div className="text-[10.5px] text-gray-400 dark:text-gray-500 mt-0.5 truncate">{sub}</div>
      )}
    </div>
  )
}

/**
 * A label and a value on ONE line.
 *
 * `Figure` stacks its label above its value and gives the value its own
 * leading, which is right for the thing a mode is about and wasteful for the
 * four supporting facts beside it — four `Figure`s cost eight lines to say
 * four things. This costs one line each, and the baseline is shared so a
 * stack of them reads as a table of facts rather than as four small cards.
 */
export function StatRow({
  label, value, tone = 'flat',
}: {
  label: string
  value: React.ReactNode
  tone?: 'up' | 'down' | 'flat'
}) {
  if (value === null || value === undefined || value === '') return null
  return (
    <div className="flex items-baseline justify-between gap-3 min-w-0">
      <span className="text-[10.5px] font-medium text-gray-400 dark:text-gray-500 flex-shrink-0">
        {label}
      </span>
      <span className={clsx(
        'text-[12.5px] font-semibold tabular-nums truncate',
        tone === 'up' && 'text-emerald-600 dark:text-emerald-400',
        tone === 'down' && 'text-rose-600 dark:text-rose-400',
        tone === 'flat' && 'text-gray-900 dark:text-gray-100',
      )}>
        {value}
      </span>
    </div>
  )
}

/**
 * The investment verdict, as a sentence.
 *
 * ── Why a sentence and not more figures ───────────────────────────────────
 *
 * Every mode used to open with a row of labelled figures, and a labelled
 * figure is a field: it states a value and leaves the reader to assemble the
 * position. Six modes of that is a form with six tabs, which is what made the
 * inspector feel like a database row rather than an opinion.
 *
 * What a reader actually wants on opening a name is the desk's current stance
 * in one breath — what we believe, what we think it is worth, what we own,
 * and what is outstanding. That is a sentence, so it is written as one. The
 * numbers inside it stay tabular and heavy so the line is still scannable;
 * the connective tissue is quiet so it reads rather than tabulates.
 *
 * Every clause is a stored field and a clause with nothing behind it is not
 * written. A name with no rating and no position produces "Not yet rated.",
 * which is the honest verdict rather than a row of em-dashes.
 *
 * It sits above the mode body in `ExpansionShell`, identical in all six
 * modes: the stance does not change because the reader clicked a tab, and
 * repeating it is what lets each mode below be pure evidence.
 */
export function VerdictBand(p: {
  ratingValue: string | null
  ratingColor: string | null
  conviction: 'low' | 'medium' | 'high' | null
  target: number | null
  upsidePct: number | null
  weightPct: number | null
  shares?: number | null
  bookName?: string | null
  bookCount?: number | null
  /** `workStateFor`'s own words — the row and the verdict say the same thing. */
  workLabel?: string | null
  workSince?: string | null
  awaitingDecision?: boolean
  /** The open recommendation, for a caller with no work signal to hand. */
  ideaLabel?: string | null
  caseWrittenAt?: string | null
}) {
  const num = 'font-semibold tabular-nums text-gray-900 dark:text-gray-50'
  const quiet = 'text-gray-500 dark:text-gray-400'

  const position = p.weightPct != null
    ? `${p.weightPct.toFixed(2)}%`
    : p.shares != null ? `${p.shares.toLocaleString()} sh` : null
  const book = p.bookName
    ? (p.bookCount && p.bookCount > 1 ? `${p.bookName} +${p.bookCount - 1}` : p.bookName)
    : null

  if (!p.ratingValue && !p.conviction && p.target == null && !position
    && !p.awaitingDecision && !p.workLabel && !p.ideaLabel) {
    return (
      <p className="text-[13.5px] italic text-gray-400 dark:text-gray-500" data-testid="verdict-band">
        Not yet rated, and not held. Nothing has been decided about this name.
      </p>
    )
  }

  /*
   * Facts under labels, not clauses joined by dots.
   *
   * This was one sentence: "worth $720.00, +1.1% from here \u00B7 5.30% of
   * Brightwater Global Equity \u00B7 awaiting a decision since about 2 months
   * ago \u00B7 case written 5 days ago". Every fact in it is one a reader
   * scans for by name -- the target, the weight, whether a decision is owed --
   * and prose makes each of them something you have to read past the others
   * to reach. Under labels they are found at a glance and they align down the
   * panel instead of wrapping at whatever width the sentence happens to need.
   *
   * Deliberately NOT cards: no borders, no tinted boxes, no large numerals.
   * The label is 9.5px and the value sits at the panel's body size, so the
   * strip stays one line tall on a populated name.
   *
   * The empty state below keeps its sentence. A name with nothing rated,
   * nothing held and nothing decided is a real state, and the honest
   * rendering of it is a sentence rather than five headings over five
   * em-dashes -- which is a decision an existing test pins, not a detail.
   */
  const facts: Array<{ key: string; label: string; node: React.ReactNode }> = []

  if (p.ratingValue || p.conviction) {
    facts.push({
      key: 'view',
      label: 'View',
      node: (
        <span className="inline-flex items-baseline gap-1.5">
          {p.ratingValue && <RatingPill value={p.ratingValue} color={p.ratingColor} />}
          {p.conviction && (
            <span className={quiet}>
              <span className="font-semibold text-gray-700 dark:text-gray-200">{p.conviction}</span>
              {' conviction'}
            </span>
          )}
        </span>
      ),
    })
  }

  if (p.target != null) {
    facts.push({
      key: 'tgt',
      label: 'Target',
      node: (
        <span className="inline-flex items-baseline gap-1.5">
          <span className={num}>{money(p.target)}</span>
          {p.upsidePct != null && (
            <span className={clsx(
              'font-semibold tabular-nums text-[12px]',
              p.upsidePct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400',
            )}>{pct(p.upsidePct)}</span>
          )}
        </span>
      ),
    })
  }

  if (position) {
    facts.push({
      key: 'pos',
      label: 'Exposure',
      node: (
        <span className="inline-flex items-baseline gap-1.5">
          <span className={num}>{position}</span>
          {book && <span className={clsx(quiet, 'text-[11.5px]')}>{book}</span>}
        </span>
      ),
    })
  } else if (facts.length > 0) {
    facts.push({ key: 'pos', label: 'Exposure', node: <span className={quiet}>not held</span> })
  }

  if (p.awaitingDecision) {
    facts.push({
      key: 'work',
      label: 'Status',
      node: (
        <span className="inline-flex items-baseline gap-1.5">
          <span className="font-semibold text-primary-700 dark:text-primary-300">awaiting a decision</span>
          {p.workSince && (
            <span className={clsx(quiet, 'text-[11.5px]')}>
              {formatDistanceToNow(new Date(p.workSince))}
            </span>
          )}
        </span>
      ),
    })
  } else if (p.workLabel) {
    facts.push({
      key: 'work', label: 'Status',
      node: <span className="font-medium text-amber-700 dark:text-amber-300">{p.workLabel}</span>,
    })
  } else if (p.ideaLabel) {
    facts.push({
      key: 'work', label: 'Status',
      node: <span className="font-medium text-gray-700 dark:text-gray-200">{p.ideaLabel}</span>,
    })
  }

  if (p.caseWrittenAt) {
    facts.push({
      key: 'case', label: 'Case written',
      node: (
        <span className={quiet}>
          {formatDistanceToNow(new Date(p.caseWrittenAt), { addSuffix: true })}
        </span>
      ),
    })
  }

  return (
    <div
      className="flex flex-wrap items-start gap-x-7 gap-y-2.5 text-[13.5px]"
      data-testid="verdict-band"
    >
      {facts.map(f => (
        <div key={f.key} className="min-w-0">
          <div className="text-[9.5px] font-[650] uppercase tracking-[0.055em] text-[#6b7b91] dark:text-gray-500 leading-none">
            {f.label}
          </div>
          <div className="mt-[5px] leading-none">{f.node}</div>
        </div>
      ))}
    </div>
  )
}

/**
 * A band heading inside a mode.
 *
 * Heavier and darker than `Label`, and not uppercase: these name the three
 * questions Overview answers, and 9px uppercase grey made them read as field
 * labels floating in the canvas rather than as the structure of the page.
 */
export function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-[11.5px] font-semibold tracking-[-0.005em] text-gray-900 dark:text-gray-100 flex-shrink-0">
      {children}
    </h3>
  )
}

/** A titled block in the context rail. Quiet by construction. */
export function RailBlock({
  label, children, className,
}: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={clsx('min-w-0', className)}>
      <Label>{label}</Label>
      <div className="mt-1.5">{children}</div>
    </div>
  )
}

/**
 * Rating and conviction as ONE object.
 *
 * They were a pill beside a separate meter, which read as two facts. A view is
 * one fact with a strength, so the meter sits inside the same group and shares
 * its baseline. Editable when `onRate` is given; identical to look at either
 * way, because a control that only appears on hover is a control nobody finds.
 */
export function ViewControl({
  value, color, conviction, scaleValues, onRate, onConviction, busy, symbol, size = 'md',
}: {
  value: string | null
  color: string | null
  conviction: 'low' | 'medium' | 'high' | null
  scaleValues?: Array<{ value: string; label?: string }>
  onRate?: (v: string) => void
  onConviction?: (c: 'low' | 'medium' | 'high') => void
  busy?: boolean
  symbol?: string
  size?: 'md' | 'lg'
}) {
  const levels: Array<'low' | 'medium' | 'high'> = ['low', 'medium', 'high']
  const filledTo = conviction ? levels.indexOf(conviction) : -1
  return (
    <div className="inline-flex items-center gap-2 min-w-0">
      <span className="relative inline-flex items-center">
        <span data-testid="row-rating-display">
          {value ? (
            <RatingPill value={value} color={color} />
          ) : (
            <span className="text-[11px] font-semibold text-gray-400 dark:text-gray-500 px-1.5 py-0.5 rounded border border-dashed border-gray-300 dark:border-gray-600">
              Rate
            </span>
          )}
        </span>
        {scaleValues && onRate && (
          // Transparent native select over the pill: a finance surface keeps
          // its look and the control stays a real keyboard-accessible select.
          <select
            aria-label={`Rating for ${symbol ?? 'this security'}`}
            value={value ?? ''}
            onChange={e => onRate(e.target.value)}
            disabled={busy}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          >
            <option value="" disabled>Set rating…</option>
            {scaleValues.map(v => (
              <option key={v.value} value={v.value}>{v.label ?? v.value}</option>
            ))}
          </select>
        )}
      </span>

      {/* The meter and the picker are the same glyph, not a display beside a
          control. Three bars of rising height; each is its own target.
          Interactive only once a rating exists: there is nothing to be
          convinced about before then. */}
      <span
        className="inline-flex items-end gap-[2px]"
        title={conviction ? `${conviction} conviction` : 'Conviction not set'}
      >
        {levels.map((level, i) => {
          const lit = i <= filledTo
          const h = size === 'lg'
            ? ['h-[7px]', 'h-[11px]', 'h-[15px]'][i]
            : ['h-[5px]', 'h-[8px]', 'h-[11px]'][i]
          const common = clsx(
            size === 'lg' ? 'w-[6px]' : 'w-[5px]', h, 'rounded-sm transition-colors',
            lit ? 'bg-gray-800 dark:bg-gray-100' : 'bg-gray-200 dark:bg-gray-700',
          )
          return onConviction && value ? (
            <button
              key={level}
              onClick={() => onConviction(level)}
              disabled={busy}
              aria-label={`Set ${level} conviction`}
              aria-pressed={conviction === level}
              className={clsx(common, !lit && 'hover:bg-gray-400 dark:hover:bg-gray-500')}
            />
          ) : (
            <span key={level} className={common} />
          )
        })}
      </span>
    </div>
  )
}

/**
 * The three regions, and the rules about them.
 *
 * The rail collapses below `sm` rather than shrinking: a 220px column of
 * context on a phone is two columns of three words each.
 */
export function ModeLayout({
  main, rail, footer, railWidth = 'md',
}: {
  main: React.ReactNode
  rail?: React.ReactNode
  footer?: React.ReactNode
  /**
   * How much room the context deserves.
   *
   * `sm` when the main column is the whole point (Work's evidence, Case's
   * thesis); `md` when the rail carries real investment state the reader is
   * comparing against; `lg` for the chart modes, where the main column is a
   * plot with width to spare and the narrower rail just made the chart wider
   * without making it taller.
   */
  railWidth?: 'sm' | 'md' | 'lg' | 'paired'
}) {
  return (
    /*
     * `min-h-full`, not `h-full`.
     *
     * The panel used to be a fixed-height region and this layout clipped to
     * it. That premise is gone: the expanded row measures what it renders
     * (`measureExpandedRows` in AssetTableView), so the panel is now as tall
     * as its content and this container states a floor instead of a ceiling.
     */
    <div className="flex flex-col min-h-full">
      <div className={clsx(
        'flex-1 grid gap-x-7',
        rail
          ? railWidth === 'sm'
            ? 'grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,196px)]'
            : railWidth === 'lg'
              ? 'grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,320px)]'
              /*
               * `paired` is a rail laid out ACROSS rather than down.
               *
               * Overview stacked three blocks into a 236px column: 239px of
               * rail beside three main columns whose content was 102, 106 and
               * 61. The grid takes the taller side, so the panel was 239px
               * tall to hold a rail, and the 1,337px of main beside it carried
               * a 133px band of nothing under its text. The reader saw the
               * void, not the reason for it.
               *
               * Two of the three blocks are tall (latest research, the
               * list-scoped fields) and one is short (the coverage chips). Put
               * the tall pair side by side and let the short one run underneath
               * them, and the rail is 162px instead of 239 -- measured in the
               * running list, not estimated. Main keeps 369px per column,
               * which its content never came close to filling.
               */
              : railWidth === 'paired'
                ? 'grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,420px)]'
                : 'grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,236px)]'
          : 'grid-cols-1',
      )}>
        {/*
          * Neither `overflow-hidden` nor `auto`: the column simply grows.
          *
          * The old rule here was to CLIP, and it was right for a fixed-height
          * panel -- a scrollbar inside the surface the reader is already
          * scrolling hides content behind a 4px bar nobody looks for. But
          * clipping only avoids that by cutting the content instead, which is
          * what the research lens was doing: sliced mid-paragraph, no
          * scrollbar, nothing to say more existed.
          *
          * Now the row measures itself, so there is a third option that was
          * not available before: let the panel be the height of its content
          * and let the table's own scrollport do the scrolling. No nested
          * scroll surface, and nothing cut. Per-mode heights survive as the
          * MINIMUM a panel may occupy, so a thin mode still reads as a panel
          * rather than collapsing to a strip.
          */}
        <div className="min-w-0 sm:pr-1">{main}</div>
        {rail && (
          // One hairline, not a card. The rail is the same surface as the
          // workspace; it is separated by alignment, not by a container.
          /*
             * `space-y-2.5`, measured rather than chosen.
             *
             * Overview's rail stacks three blocks into a clipping box and was
             * overrunning it by 29px at 1440px — the list-scoped fields at the
             * foot were cut. Three gaps at 14px were 42 of those pixels; at
             * 10px they are 30, and the blocks themselves were already capped
             * (two research items, two coverage chips). Tightening the gaps is
             * the composition fix; the panel height did not move.
             */
          <aside className={clsx(
            'min-w-0 min-h-0 overflow-hidden sm:border-l border-gray-900/[0.07] dark:border-white/10 sm:pl-6',
            /* A paired rail is a grid; the blocks place themselves with
               `sm:col-span-2` / `sm:order-*` at the call site, because only
               the lens knows which of its blocks are the tall ones. */
            railWidth === 'paired'
              ? 'space-y-2.5 sm:space-y-0 sm:grid sm:grid-cols-2 sm:gap-x-[18px] sm:gap-y-2.5 sm:content-start'
              : 'space-y-2.5',
          )}>
            {rail}
          </aside>
        )}
      </div>
      {footer && (
        <div className="flex-shrink-0 flex items-center gap-2 flex-wrap pt-3 mt-3 border-t border-gray-900/[0.07] dark:border-white/10">
          {footer}
        </div>
      )}
    </div>
  )
}

/**
 * The shell every mode sits in.
 *
 * One identity, one state line, one navigation, one action — established once so
 * the modes differ in CONTENT rather than in furniture. It also carries the
 * surface itself: the expansion bleeds to the edges of the slot
 * `AssetTableView` gives it and paints its own ground, which is what makes an
 * opened row read as a workbench attached to the row rather than a div dropped
 * into a table.
 */
/**
 * What "Ask ACT AI" means in each lens, for the control's own tooltip.
 *
 * Kept beside the shell rather than in the prompt builder because this is
 * the PROMISE the button makes; the prompt that fulfils it is built by the
 * caller, which is the only place that holds the security's figures.
 */
const ASK_AI_LENS_HINT: Record<string, string> = {
  overview: 'what changed and what it means',
  market: 'price against the stored scenarios',
  research: 'challenge the thesis on file',
  position: 'the exposure we hold',
  work: 'what this decision is still missing',
}

export function ExpansionShell({
  symbol, companyName, state, lead, modes, activeMode, onModeChange, action, children,
  maximized, onToggleMaximize, onOpenAssetPage, onAskAi,
}: {
  symbol: string
  companyName?: string | null
  /** The one-line attention state, where there is one. */
  state?: string | null
  /** The headline investment fact — direction and stage, price, whatever leads. */
  lead?: React.ReactNode
  modes: Array<{ id: string; label: string }>
  activeMode: string
  onModeChange: (id: string) => void
  action?: React.ReactNode
  children: React.ReactNode
  /**
   * Whether this shell is currently filling the viewport.
   *
   * The shell does not own the overlay — `ListTableView` does, and it keeps
   * THIS component mounted and portals it, so the mode, the scroll position of
   * every inner region and any half-typed edit survive the transition. All the
   * shell contributes is the control and the label on it.
   */
  maximized?: boolean
  onToggleMaximize?: () => void
  /**
   * The way out to the full Asset Page, from every lens.
   *
   * Previously the only route to the asset was "Open full case" in the
   * Overview footer -- one lens, one phrasing, and it lands on Research
   * rather than on the asset itself. A reader three lenses deep in Position
   * or Work had no door at all and had to collapse the row and find the
   * ticker again. This sits in the header, so it is in the same place
   * whatever the reader is looking at.
   */
  onOpenAssetPage?: () => void
  /*
   * Ask ACT AI about THIS security, from the lens the reader is in.
   *
   * One control, not a row of them. The brief asks for contextual access to
   * what ACT AI already does, and specifically not for every lens to grow a
   * cluster of buttons -- so the entry point sits in the same place in every
   * lens, beside the way out to the asset page, and the QUESTION it carries
   * changes with the lens. Market asks about price against the scenarios,
   * Research asks what would falsify the thesis, Work asks what the decision
   * is still missing.
   *
   * It seeds the existing composer through the existing engagement seam and
   * stops there. Nothing is sent, no request is constructed, and no provider
   * is called until the reader presses send in the pane they already use --
   * which is also why clicking it during an acceptance pass costs nothing.
   */
  onAskAi?: () => void
}) {
  return (
    /*
      * Tightened from pt-3.5/pb-3.5 and px-6. On a 260px panel the shell was
      * spending 28px of vertical padding before anything was drawn; the
      * reader came here for the content, not the margin.
      */
    <div className="h-full min-h-0 flex flex-col px-5 pt-2.5 pb-3">
      {/* ── Identity, state, navigation ──────────────────────────────── */}
      <header className="flex-shrink-0 flex items-start justify-between gap-6 pb-3">
        <div className="min-w-0 flex items-baseline gap-2.5">
          {/*
            * The ticker is the door, here as in the table.
            *
            * Same gesture in both places: the name of the security takes you
            * to the security. Falls back to plain text when there is nowhere
            * to go, rather than rendering a button that does nothing.
            */}
          {onOpenAssetPage ? (
            <button
              type="button"
              onClick={onOpenAssetPage}
              title={`Open the ${symbol} asset page`}
              className="text-[19px] font-semibold tracking-[-0.02em] text-gray-900 dark:text-white tabular-nums rounded hover:underline underline-offset-[3px] focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
            >
              {symbol}
            </button>
          ) : (
            <span className="text-[19px] font-semibold tracking-[-0.02em] text-gray-900 dark:text-white tabular-nums">
              {symbol}
            </span>
          )}
          {companyName && (
            <span className="text-[12.5px] text-gray-400 dark:text-gray-500 truncate max-w-[260px]">
              {companyName}
            </span>
          )}
          {state && (
            <span className="text-[11.5px] font-semibold text-amber-700 dark:text-amber-300 flex-shrink-0">
              {state}
            </span>
          )}
        </div>

        {/*
          * A segmented control, not text links in a corner.
          *
          * The modes are workspace navigation — the main thing a reader does
          * inside an open row — so they read as a control with a body, and the
          * active one is a solid chip rather than a slightly darker word.
          */}
        <div className="flex-shrink-0 flex items-center gap-2">
        <nav
          role="tablist"
          className="flex-shrink-0 flex items-center gap-0.5 p-[3px] rounded-lg bg-gray-900/[0.07] dark:bg-black/30 ring-1 ring-inset ring-gray-900/[0.04] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {modes.map(m => (
            <button
              key={m.id}
              role="tab"
              aria-selected={activeMode === m.id}
              onClick={() => onModeChange(m.id)}
              className={clsx(
                'px-2.5 py-[3px] rounded-[6px] text-[11.5px] font-medium whitespace-nowrap transition-all duration-100',
                activeMode === m.id
                  ? 'bg-white text-gray-900 shadow-[0_1px_2px_rgba(15,23,42,0.10)] dark:bg-gray-700 dark:text-white'
                  : 'text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-100',
              )}
            >
              {m.label}
            </button>
          ))}
        </nav>

        {/*
          * Maximize, beside the modes rather than inside them.
          *
          * It is not a sixth mode — it changes how much room the current mode
          * gets, not what the reader is looking at — so it sits outside the
          * segmented control. `data-testid` because the control is the thing
          * the acceptance pass clicks.
          */}
        {/*
          * Named, not an icon. "Open NVDA" says where it goes; an arrow
          * glyph beside a maximize glyph would be two unlabelled squares.
          */}
        {onOpenAssetPage && (
          <button
            type="button"
            data-testid="expansion-open-asset"
            onClick={onOpenAssetPage}
            title={`Open the full ${symbol} asset page`}
            className="flex-shrink-0 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-blue-600 transition-colors hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
          >
            <ExternalLink className="h-[13px] w-[13px]" aria-hidden />
            Open {symbol}
          </button>
        )}

        {onAskAi && (
          <button
            type="button"
            data-testid="expansion-ask-ai"
            onClick={onAskAi}
            title={`Ask ACT AI about ${symbol} \u2014 ${ASK_AI_LENS_HINT[activeMode] ?? 'this security'}`}
            aria-label={`Ask ACT AI about ${symbol}`}
            className="flex-shrink-0 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-gray-500 transition-colors hover:bg-gray-900/[0.06] hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-gray-100"
          >
            <Sparkles className="h-[13px] w-[13px]" aria-hidden />
            Ask ACT AI
          </button>
        )}

        {onToggleMaximize && (
          <button
            type="button"
            data-testid="expansion-maximize"
            onClick={onToggleMaximize}
            aria-pressed={!!maximized}
            aria-label={maximized
              ? `Restore ${symbol} to the list`
              : `Maximize the ${symbol} workspace`}
            title={maximized ? 'Restore (Esc)' : 'Maximize'}
            className="flex-shrink-0 rounded-md p-1.5 text-gray-400 transition-colors hover:bg-gray-900/[0.06] hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:text-gray-500 dark:hover:bg-white/10 dark:hover:text-gray-100"
          >
            {maximized
              ? <Minimize2 className="h-[15px] w-[15px]" aria-hidden />
              : <Maximize2 className="h-[15px] w-[15px]" aria-hidden />}
          </button>
        )}
        </div>
      </header>

      {/*
        * ── The verdict, above every mode ──────────────────────────────
        *
        * Identical in all six: the desk's stance does not change because
        * the reader clicked a tab. Carrying it here is what lets each mode
        * below be evidence rather than another arrangement of the same
        * figures — Market is a chart, Case is the writing, Position is the
        * books, and none of them has to re-answer "so what do we think".
        */}
      {lead && (
        <div className="flex-shrink-0 border-b border-gray-900/[0.07] pb-2.5 dark:border-white/10">
          {lead}
        </div>
      )}
      {/*
        * The gap belongs to the body, not to an element of its own.
        *
        * This was `<div className="h-3" />` -- a spacer with no content,
        * costing 12px of a 260px panel where 43% was already chrome. Padding
        * on the body does the same job and takes no row of its own.
        */}
      <div className={clsx('flex-1 min-h-0', lead && 'pt-2.5')}>{children}</div>

      {action && <div className="flex-shrink-0 pt-3">{action}</div>}
    </div>
  )
}

/** The one filled button a mode may have. */
export function PrimaryButton({
  children, onClick, icon: Icon,
}: { children: React.ReactNode; onClick?: () => void; icon?: React.ElementType }) {
  /*
   * The continuation of the workflow, sized to say so.
   *
   * It was an 11.5px chip indistinguishable from the Flag button beside it; the
   * one action the mode exists to offer should not be the same weight as a
   * utility. Still a button, not a banner — the arrow carries the direction.
   */
  return (
    <button
      onClick={onClick}
      className="group/pa inline-flex items-center gap-2 pl-3 pr-2.5 py-1.5 text-[12.5px] font-semibold rounded-lg bg-gray-900 text-white hover:bg-gray-800 active:bg-gray-950 dark:bg-white dark:text-gray-900 dark:hover:bg-gray-100 transition-colors flex-shrink-0 shadow-[0_1px_2px_rgba(15,23,42,0.18)]"
    >
      {Icon && <Icon className="h-3.5 w-3.5" />}
      {children}
      <ArrowRight className="h-3.5 w-3.5 opacity-60 transition-transform duration-150 group-hover/pa:translate-x-0.5" />
    </button>
  )
}

/** Everything else. Text with a hit area, not a second filled button. */
export function QuietButton({
  children, onClick, icon: Icon,
}: { children: React.ReactNode; onClick?: () => void; icon?: React.ElementType }) {
  return (
    <button
      onClick={onClick}
      className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-medium text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800 rounded-md transition-colors flex-shrink-0"
    >
      {Icon && <Icon className="h-3 w-3" />}
      {children}
    </button>
  )
}

function Quiet({ children }: { children: React.ReactNode }) {
  return <div className="text-[11.5px] text-gray-400 dark:text-gray-500">{children}</div>
}

// ── Evidence ───────────────────────────────────────────────────────────

export interface EvidenceLike {
  id: string
  title?: string | null
  content?: string | null
  authorName?: string | null
  createdAt: string
  isNewSinceReview?: boolean
}

/**
 * A research note.
 *
 * `prominent` is the Work-mode treatment: the notes ARE the content there, so
 * they get the excerpt and real line height. Elsewhere they are a rail list and
 * one line is the right size. Unreviewed is marked by a single amber dot and a
 * heavier title — not by a pill, a border or a tinted row.
 */
export function EvidenceItemView({
  item, prominent,
}: { item: EvidenceLike; prominent?: boolean }) {
  return (
    <div className="flex items-start gap-2 min-w-0">
      <span
        className={clsx(
          'rounded-full flex-shrink-0',
          prominent ? 'mt-[7px] h-[5px] w-[5px]' : 'mt-[6px] h-1.5 w-1.5',
          item.isNewSinceReview ? 'bg-amber-500' : 'bg-gray-300 dark:bg-gray-600',
        )}
      />
      <div className="min-w-0 flex-1">
        <div className={clsx(
          'min-w-0',
          prominent ? 'text-[13px] leading-snug' : 'text-[11.5px] leading-snug truncate',
          item.isNewSinceReview
            ? 'font-semibold text-gray-900 dark:text-gray-50'
            : 'font-medium text-gray-600 dark:text-gray-300',
        )}>
          {item.title || 'Untitled note'}
        </div>
        {prominent && item.content && (
          <p className="mt-0.5 text-[12px] text-gray-500 dark:text-gray-400 leading-relaxed line-clamp-2">
            {richTextToPlain(item.content)}
          </p>
        )}
        <div className="mt-0.5 text-[10px] text-gray-400 dark:text-gray-500 truncate">
          {item.authorName ? `${item.authorName} · ` : ''}
          {formatDistanceToNow(new Date(item.createdAt), { addSuffix: true })}
        </div>
      </div>
    </div>
  )
}

// ── Overview ───────────────────────────────────────────────────────────

export interface CaseSectionLike { key: string; row: { content?: string | null; authorName?: string | null } | null }

/**
 * Overview answers three questions, in this order.
 *
 * It used to be a fact strip, a thesis, and a 212px rail of list metadata —
 * which spent most of the canvas on prose and gave owner/status/due/note more
 * weight than the position and the open idea. The questions are the structure
 * now, and the list's own fields are a single quiet line at the bottom.
 *
 * Nothing here is summarised or generated: each band renders existing fields,
 * and a band with nothing to say does not render.
 */
export function OverviewMode(p: {
  spot: number | null
  changePct: number | null
  target: number | null
  upsidePct: number | null
  weightPct: number | null
  /** Shown when a book's weight cannot be derived — the position still exists. */
  shares?: number | null
  bookName?: string | null
  ratingValue: string | null
  ratingColor: string | null
  conviction: 'low' | 'medium' | 'high' | null
  ideaLabel?: string | null
  oneMonthPct?: number | null
  closes?: number[] | null
  /**
   * Switch to Market mode.
   *
   * Overview's price thumbnail is too small to be interrogated, so it is the
   * entry to the mode that can be. Absent on callers with no mode switcher.
   */
  onOpenMarket?: () => void
  /**
   * Switch to Work mode.
   *
   * "What is owed" NAMED the outstanding decision and offered no way to reach
   * it -- the section that tells a reader something is waiting on them was
   * the one place in the panel with nothing to click. Work is where the
   * recommendation, its stage and its evidence already live, so the heading
   * becomes the door to them, exactly as the price thumbnail is the door to
   * Market. Absent on callers with no mode switcher.
   */
  onOpenWork?: () => void
  /** The live idea's proposed weight, where one exists. A stored field. */
  proposedWeightPct?: number | null
  /** `workStateFor`'s own words, so Overview names the work as the row does. */
  workLabel?: string | null
  workSecondary?: string | null
  awaitingDecision?: boolean
  writtenCaseSections: CaseSectionLike[]
  changes: EvidenceLike[]
  caseWrittenAt: string | null
  coverage?: Array<{ analyst: string; team: string; isLead: boolean }>
  /**
   * The list-scoped fields (status, owner, tags, due, note).
   *
   * A slot rather than imports: those cells own hooks that reach Supabase, and
   * this file has to stay reachable from the fixture gallery. The container
   * passes the real editors; the gallery passes static stand-ins.
   */
  listFieldsSlot?: React.ReactNode
  footer?: React.ReactNode
}) {
  const unread = p.changes.filter(c => c.isNewSinceReview)


  /*
   * Overview is the ARGUMENT, not the dashboard.
   *
   * It used to be five bands — Market, Investment view, Position, The case,
   * Work — which was a readable arrangement of the same five numbers the
   * collapsed row already shows, one row above. Opening a security to be told
   * again what its price and weight are is not interrogation; it is the row,
   * larger.
   *
   * Those five facts are now the verdict sentence that stands above every
   * mode, stated once. What is left for Overview is the thing the row cannot
   * carry and the reason the desk holds a view at all: the written case —
   * thesis, where we differ, risks — beside what has changed since anyone
   * last looked at it. Three columns of somebody's reasoning, not three
   * columns of fields.
   *
   * An unwritten section still gets its column and says so. A case with a
   * thesis and no risks is a real and important state, and collapsing the
   * column hides exactly the gap worth seeing.
   */
  /* Overview quotes ONE section — the thesis if there is one, else whatever
     was written first. The full case is Research's job; repeating three
     columns of it here is what made the two modes indistinguishable. */
  const lead = p.writtenCaseSections[0] ?? null

  return (
    <ModeLayout
      footer={p.footer}
      railWidth="paired"
      main={
        /*
         * Three questions, three columns.
         *
         * ── Why Overview is not a short Research ──────────────────────
         *
         * It used to be the written case in up to three columns, which is
         * what RESEARCH is for — so opening a row from the ticker and
         * opening it from the rating showed the same thing at different
         * lengths, and the switch between them did nothing a reader could
         * name. Overview is the only mode asked for before the reader knows
         * what they want, so it answers the three things that decide where
         * they go next: what the desk believes, what has happened to the
         * name, and what is owed on it. Each column is a door to the mode
         * that owns it.
         */
        <div data-testid="overview-bands" className="h-full min-h-0 grid grid-cols-3 gap-x-7">
          <div className="min-w-0">
            <SectionHeading>What we believe</SectionHeading>
            {lead ? (
              <>
                <p className="mt-2 text-[12.5px] leading-[1.5] text-gray-700 line-clamp-[6] dark:text-gray-300">
                  {richTextToPlainBlock(lead.row?.content)}
                </p>
                {lead.row?.authorName && (
                  <div className="mt-2 truncate text-[10.5px] text-gray-400 dark:text-gray-500">
                    {lead.row.authorName}
                    {p.caseWrittenAt && ` · ${formatDistanceToNow(new Date(p.caseWrittenAt))} ago`}
                  </div>
                )}
              </>
            ) : (
              /* An unwritten case is the most actionable state a list row
                 has, so it is stated rather than left blank. The footer
                 carries the button that writes one. */
              <p className="mt-2 text-[12.5px] leading-[1.5] text-gray-500 dark:text-gray-400">
                No case written. Nothing records why the desk holds this view,
                what it disagrees with, or what would break it.
              </p>
            )}
          </div>

          <div className="min-w-0">
            <SectionHeading>What has happened</SectionHeading>
            <div className="mt-2 flex flex-col gap-1.5">
              {p.oneMonthPct != null && (
                <div className="flex items-baseline gap-2 text-[12px]">
                  <span className="text-gray-600 dark:text-gray-300">Price</span>
                  <span className={clsx(
                    'font-semibold tabular-nums',
                    p.oneMonthPct >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400',
                  )}>{pct(p.oneMonthPct)}</span>
                  <span className="text-gray-400 dark:text-gray-500">over 1M</span>
                </div>
              )}
              {p.changes.length > 0
                ? p.changes.slice(0, 3).map(c => (
                  <div key={c.id} className="flex items-baseline justify-between gap-2 min-w-0 text-[12px]">
                    <span className={clsx(
                      'truncate',
                      c.isNewSinceReview
                        ? 'font-semibold text-gray-900 dark:text-gray-50'
                        : 'text-gray-600 dark:text-gray-300',
                    )}>{c.title || 'Research note'}</span>
                    <span className="flex-shrink-0 text-[10.5px] tabular-nums text-gray-400 dark:text-gray-500">
                      {formatDistanceToNow(new Date(c.createdAt))}
                    </span>
                  </div>
                ))
                : <Quiet>Nothing filed since the case was written.</Quiet>}
            </div>
          </div>

          <div className="min-w-0">
            <SectionHeading>What is owed</SectionHeading>
            <div className="mt-2 flex flex-col gap-1.5 text-[12px]">
              {p.awaitingDecision ? (
                <span className="font-semibold text-amber-700 dark:text-amber-400">
                  A decision is outstanding{p.ideaLabel ? ` — ${p.ideaLabel}` : ''}
                </span>
              ) : p.workLabel ? (
                <span className="font-medium text-gray-700 dark:text-gray-200">{p.workLabel}</span>
              ) : p.ideaLabel ? (
                <span className="font-medium text-gray-700 dark:text-gray-200">{p.ideaLabel}</span>
              ) : (
                <Quiet>Nothing outstanding.</Quiet>
              )}
              {/*
                * The way through to the work itself.
                *
                * Only when there IS something owed -- an empty state does not
                * need a door -- and only when the caller has a mode switcher
                * to drive.
                */}
              {p.onOpenWork && (p.awaitingDecision || p.workLabel || p.ideaLabel) && (
                <button
                  type="button"
                  onClick={p.onOpenWork}
                  className="self-start rounded text-[11.5px] font-medium text-blue-600 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 dark:text-blue-400"
                >
                  {p.awaitingDecision ? 'Open the decision' : 'Open the work'}
                </button>
              )}
              {p.workSecondary && (
                <span className="text-gray-500 dark:text-gray-400">{p.workSecondary}</span>
              )}
              {unread.length > 0 && (
                <span className="text-amber-700 dark:text-amber-400">
                  {unread.length} {unread.length === 1 ? 'note' : 'notes'} unreviewed
                </span>
              )}
            </div>
          </div>
        </div>
      }
      rail={
        <>
          {/*
            * What changed, and who owns it.
            *
            * The rail is the only part of Overview that is not the case, and
            * both things in it answer "is what I just read still current".
            */}
          {/*
            * Two research items, not three, and two coverage chips, not
            * three.
            *
            * The rail stacks three blocks into a panel that CLIPS, so its
            * worst case has to fit rather than its typical one: at three
            * apiece the list-scoped fields below were cut through the
            * middle. The counts are the budget, and the full set is one
            * click away in Research.
            */}
          {/* Tall. Pairs with the list-scoped fields; see `railWidth`. */}
          <div className="sm:order-1">
            <Label>{unread.length > 0 ? 'Changed since review' : 'Latest research'}</Label>
            <div className="mt-1.5 space-y-1.5">
              {p.changes.length > 0
                ? p.changes.slice(0, 2).map(c => <EvidenceItemView key={c.id} item={c} />)
                : <Quiet>Nothing filed since the case was written.</Quiet>}
            </div>
          </div>

          {/* Short, and the one that must not be squeezed into half a rail:
              a name wrapped onto two lines costs more height than the pairing
              saves. It runs the full width underneath the tall pair. */}
          {p.coverage && p.coverage.length > 0 && (
            <div className="sm:order-2 sm:col-span-2">
              <Label>Covered by</Label>
              <div className="mt-1 space-y-0.5">
                {p.coverage.slice(0, 2).map((c, i) => (
                  <CoverageChip key={`${c.analyst}-${i}`} analyst={c.analyst} team={c.team} isLead={c.isLead} />
                ))}
              </div>
            </div>
          )}

          {/*
            * The list's own fields, kept but demoted.
            *
            * Status, owner and tags are not investment state — but Overview
            * is the ONLY place they can be edited now that their columns are
            * off the default line, and silently removing the write path would
            * be a regression dressed as a simplification. The foot of the
            * rail, never a heading of its own.
            */}
          {p.listFieldsSlot && (
            <div className={clsx(
              'sm:order-1',
              'border-t border-gray-900/[0.05] pt-2.5 dark:border-white/[0.06]',
              /*
               * Subordinate by construction, not by discipline.
               *
               * Scaled down and dimmed until touched: these are facts about
               * THIS LIST, not about the investment. They come back to full
               * presence on hover and on keyboard focus, so the demotion
               * costs nothing to anyone actually using them.
               */
              'origin-top-left scale-[0.92] opacity-60',
              'transition-opacity hover:opacity-100 focus-within:opacity-100',
            )}>
              {p.listFieldsSlot}
            </div>
          )}
        </>
      }
    />
  )
}

// ── Price ──────────────────────────────────────────────────────────────

/**
 * Where it has traded, against everything the desk decided about it.
 *
 * ── Why there is no rail ──────────────────────────────────────────────
 *
 * There was one, 320px of it, and every figure in it was already in the
 * verdict line directly above: rating, conviction, target, upside, position,
 * book, the open idea. The reader was being told the same seven facts twice,
 * forty pixels apart, and the second telling cost the chart a fifth of the
 * panel's width — which it spent going flatter, not taller. A column that
 * restates the line above it is not context, it is an echo.
 *
 * What the rail held that the verdict does not — `1 month` and the window's
 * high/low — the chart answers better: the range chips set the window and
 * the move is now labelled with it, and the high and low are the y-axis.
 *
 * So the panel is the chart, the scenario prices beneath it, and the dated
 * record beneath that. Everything that is not the chart is one line tall.
 *
 * ── Why this is one mode and not two ──────────────────────────────────
 *
 * It was Market and Valuation. Both drew this chart from the same series;
 * Valuation added the scenario rungs as levels. One mode that always draws
 * them is strictly more informative than two that disagree about whether to,
 * and it gives the switcher back a slot. See `listRowModes`.
 */
export function MarketMode(p: {
  symbol?: string
  /**
   * The price the rest of the surface is quoting.
   *
   * Handed to the chart so its headline figure cannot disagree with the
   * collapsed row that opened this panel — see `spot` on `PriceChart`.
   */
  spot: number | null
  /** What `spot` is — "live", "Close of 2026-10-07". Passed straight through
   *  to the chart's headline, which must not guess. See `PriceChart`. */
  spotLabel?: string | null
  target: number | null
  upsidePct: number | null
  /** The scenario ladder, drawn as levels on the chart and priced beneath it. */
  rungs: LadderRung[]
  /**
   * Dated closes, for the interactive chart.
   *
   * `closes` is the flat array the collapsed sparkline uses; this is the same
   * history with its dates, which is what makes scrubbing, ranges and dated
   * markers possible. Absent on callers that only have the flat array (mobile),
   * which fall back to the sparkline.
   */
  series?: PricePoint[] | null
  /** Case written, research arrived, idea raised — drawn on the line. */
  chartEvents?: PriceEvent[]
  footer?: React.ReactNode
}) {
  /*
   * Every price the desk committed to, on the scale the stock trades on.
   *
   * A target is the claim we are accountable for and is drawn in the accent;
   * a scenario rung is one of several and is drawn quiet. The target is
   * usually also a rung, so it is matched out — one band per level, not two
   * stacked on the same pixel with two labels fighting for it.
   */
  const bands: PriceLevel[] = []
  if (p.target != null) bands.push({ label: 'Target', price: p.target, kind: 'target' })
  for (const r of p.rungs) {
    if (p.target != null && Math.abs(r.price - p.target) < 0.005) continue
    bands.push({ label: r.name, price: r.price, kind: 'case' })
  }

  /** The fallback axis's scale, for a name with no price history on file. */
  const axisPrices = [...p.rungs.map(r => r.price), p.spot, p.target]
    .filter((n): n is number => n != null && Number.isFinite(n) && n > 0)
  const axisLo = axisPrices.length ? Math.min(...axisPrices) : null
  const axisHi = axisPrices.length ? Math.max(...axisPrices) : null
  const axisSpan = axisLo != null && axisHi != null ? (axisHi - axisLo) || 1 : 1
  const at = (n: number) => axisLo == null ? 0 : ((n - axisLo) / axisSpan) * 100

  /*
   * The dated events are drawn ON the line, by `chartEvents`.
   *
   * This used to also assemble them into a list rendered beneath the chart.
   * `ListRowExpansion.chartMarkers` builds the same three kinds from the same
   * canonical fields, so the panel stated them twice — and the second copy
   * cost about forty pixels of a frame the plot was already short of.
   */

  return (
    <ModeLayout
      footer={p.footer}
      main={
        <div className="flex flex-col gap-3 xl:flex-row xl:items-stretch xl:gap-5">
          {/*
            * The chart takes the panel. Nothing stands above it and nothing
            * stands beside it.
            *
            * Both of those have been tried. Three hero figures above it left
            * a 1,100 × 90 plot, the aspect ratio of a progress bar. A 320px
            * rail beside it left 1,439 × 230 — better than 6:1 — where a 6%
            * quarter is drawn as a jagged horizon. Width was never the
            * constraint; height was, and both arrangements spent height to
            * restate facts the chart or the verdict line already carried.
            *
            * `1Y` by default: the levels drawn on this scale are a target and
            * a set of scenarios, and a quarter of history is not enough
            * context to judge either.
            *
            * ── Why there is no `closes` fallback ─────────────────────────
            *
            * There was one: when `series` was absent this drew `signal.closes`
            * as a full-panel `Sparkline`. Two things were wrong with it, and
            * the second only became visible once this panel grew.
            *
            * `signal.closes` comes from the `yahoo-chart-proxy` edge
            * function, which fails on about 10% of calls rather than on
            * every call as this comment used to say, and which the
            * COLLAPSED ROW already refuses to draw — deliberately, so that
            * one column is never drawn under two different rules. The panel
            * kept using it, so a row could show no 1M, no 6M and a quiet
            * Trend cell while the panel below it drew a confident curve from
            * a source the row had rejected. Observed on TGT.
            *
            * And a flat array has no dates, so it rendered as a large
            * untitled shape with no price axis, no date axis, no range chips
            * and no as-of stamp — a sparkline at chart size, which reads as a
            * chart. At 360px that was merely weak; at 480px it is a provenance
            * failure. Its only caller always supplies `series`, so no surface
            * loses anything: a name with no dated history now falls to the
            * scenario axis, or says it has none.
            */}
          {/*
            * The chart's box needs HEIGHT to be allowed width.
            *
            * `PriceChart` caps its aspect at 4:1 until the box clears 240px,
            * so that a short box is not stretched into a ribbon. The box here
            * was 200px, so a 1,641px panel drew an 800x200 plot centred with
            * 420px of blank on each side -- which is the "chart occupies
            * about half the available width" report. The clamp was doing its
            * job; the box was too short.
            *
            * It was too short because the panel's height was fixed, so every
            * pixel the chart took came off something else. That is no longer
            * true -- the panel measures its content now -- so the box can ask
            * for the height it needs and the panel simply grows.
            */}
          {p.series && p.series.length > 1 ? (
            <div className="min-w-0 flex-1 min-h-[300px]">
              <PriceChart
                symbol={p.symbol ?? ''}
                series={p.series}
                levels={bands}
                events={p.chartEvents ?? []}
                spot={p.spot}
                spotLabel={p.spotLabel ?? null}
                initialRange="1Y"
              />
            </div>
          ) : p.rungs.length > 0 && axisLo != null ? (
            /*
             * The fallback axis, for a name with no price history at all.
             *
             * One axis, not a bar per rung: three bars growing from a common
             * left edge read as progress meters — three quantities being
             * filled — when the fact is where each case sits on ONE price
             * scale and where today sits among them.
             */
            <div className="flex-1 min-h-0 flex flex-col justify-center">
              <div className="relative" style={{ height: 26 }}>
                <div className="absolute inset-x-0 top-[11px] h-px bg-gray-200 dark:bg-gray-700" />
                {p.rungs.map(r => (
                  <span key={r.id}
                    className="absolute top-[7px] -translate-x-1/2 h-2.5 w-[3px] rounded-full bg-gray-400 dark:bg-gray-500"
                    style={{ left: `${at(r.price)}%` }}
                    title={`${r.name} · ${money(r.price)}`}
                  />
                ))}
                {p.spot != null && (
                  <span
                    className="absolute -translate-x-1/2 flex flex-col items-center"
                    style={{ left: `${at(p.spot)}%`, top: 0 }}
                  >
                    <span className="h-5 w-[2px] rounded-full bg-gray-900 dark:bg-gray-100" />
                    <span className="mt-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 whitespace-nowrap">
                      today
                    </span>
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex items-center">
              <Quiet>No price history on file.</Quiet>
            </div>
          )}

          {/*
            * The scenarios as one strip, not one row each.
            *
            * A four-column table of five scenarios is five lines, and in a
            * fixed-height panel those five lines come out of the chart. The
            * same facts fit on one line across the width the panel has: name,
            * probability, price, move from here — grouped so each scenario is
            * one object, separated by alignment rather than by a box. The
            * chart above carries the shape; this carries the numbers.
            */}
          {/*
            * Beside the chart where there is width, stacked where there is
            * not.
            *
            * The note this replaces argued the scenarios had to be one
            * horizontal line because "in a fixed-height panel those five
            * lines come out of the chart". True then, not true now: the
            * panel measures its content.
            *
            * The column is ordered HIGH TO LOW, to agree with the axis it
            * stands next to. Rendered in source order it read BEAR, BASE,
            * BULL downwards beside a chart whose Bull line is at the top and
            * whose Bear line is at the bottom -- the same three numbers in
            * opposite orders, side by side. They are not aligned to their
            * levels (the group is centred), so the ordering is the only
            * thing carrying the correspondence; it has to be right.
            *
            * Below `xl` it falls back to exactly the old strip: wrapping,
            * ruled off above, one line per scenario-set. Nothing is dropped
            * at any width.
            */}
          {p.rungs.length > 0 && (
            <div className="flex-shrink-0 flex items-stretch flex-wrap gap-x-6 gap-y-2 pt-2.5 border-t border-gray-900/[0.06] dark:border-white/[0.07] xl:w-[196px] xl:flex-col xl:flex-nowrap xl:justify-center xl:gap-y-4 xl:border-t-0 xl:border-l xl:pt-0 xl:pl-5">
              {[...p.rungs].sort((a, b) => b.price - a.price).map(r => {
                const up = p.spot != null && p.spot > 0
                  ? ((r.price - p.spot) / p.spot) * 100
                  : null
                return (
                  <div key={r.id} className="min-w-0 max-w-[190px] xl:max-w-none xl:w-full" title={r.reasoning ?? undefined}>
                    <div className="text-[9.5px] font-semibold uppercase tracking-[0.07em] text-gray-400 dark:text-gray-500 truncate">
                      {r.name}
                      {/* Stored in whole percentage points, so the multiply
                          by 100 that used to live here turned a 20% bear case
                          into 2000% and a set summing to 100 into 10,000. */}
                      {formatScenarioProbability(r.probability) && (
                        <span className="ml-1.5 font-medium normal-case tracking-normal tabular-nums">
                          {formatScenarioProbability(r.probability)}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1.5 tabular-nums">
                      <span className="text-[14px] font-semibold text-gray-900 dark:text-gray-100">
                        {money(r.price)}
                      </span>
                      {up != null && (
                        <span className={clsx(
                          'text-[11px] font-semibold',
                          up >= 0 ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400',
                        )}>{pct(up)}</span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/*
            * The dated record is NOT repeated here.
            *
            * It was a strip under the chart listing case-written, research
            * and idea dates — the same events `chartEvents` already draws as
            * markers on the line, at the position where they happened. Two
            * renderings of one set of facts, and the strip cost ~40px of a
            * frame the chart was already short of.
            *
            * The markers win because they answer the question the dates are
            * asked for: what the price did AROUND the event. A list of dates
            * underneath cannot say that, and the full record is in the case.
            */}
        </div>
      }
    />
  )
}

// ── Case ───────────────────────────────────────────────────────────────

/**
 * One section, read until clicked.
 *
 * Read mode is text, not a form field: three permanently-open textareas read as
 * a CRUD screen and lose the thing being written to. Save is on blur and only
 * when the text actually changed, so a stray focus cannot create a revision.
 */
export function CaseSectionEditor({
  sectionKey, label, content, authorName, onSave, hero,
}: {
  sectionKey: string
  label: string
  content: string
  authorName?: string | null
  onSave?: (sectionKey: string, content: string) => Promise<void>
  hero?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(content)
  const [saving, setSaving] = useState(false)
  useEffect(() => { setDraft(content) }, [content])

  const commit = async () => {
    setEditing(false)
    if (!onSave || draft.trim() === content.trim()) return
    setSaving(true)
    try { await onSave(sectionKey, draft) } finally { setSaving(false) }
  }

  return (
    <div className="min-w-0">
      <div className="flex items-baseline gap-2 mb-1">
        <Label>{label}</Label>
        {authorName && !editing && (
          <span className="text-[10px] text-gray-400 dark:text-gray-500 truncate">{authorName}</span>
        )}
        {saving && <span className="text-[10px] text-gray-400">saving…</span>}
      </div>
      {editing ? (
        <textarea
          autoFocus
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={commit}
          rows={hero ? 6 : 3}
          className="w-full text-[13px] px-2 py-1.5 rounded bg-white dark:bg-gray-900 ring-1 ring-gray-900/15 dark:ring-gray-100/20 focus:outline-none focus:ring-gray-900/40 resize-none leading-relaxed"
        />
      ) : (
        <button
          onClick={onSave ? () => setEditing(true) : undefined}
          className="w-full text-left group/sec"
          aria-label={`Edit ${label}`}
        >
          {content.trim() ? (
            <p className={clsx(
              'whitespace-pre-wrap leading-relaxed',
              hero
                ? 'text-[13.5px] text-gray-800 dark:text-gray-200'
                : 'text-[12.5px] text-gray-600 dark:text-gray-400',
            )}>
              {richTextToPlainBlock(content)}
            </p>
          ) : (
            <span className="inline-flex items-center gap-1 text-[12px] text-gray-400 dark:text-gray-500 italic group-hover/sec:text-gray-700 dark:group-hover/sec:text-gray-200">
              <Pencil className="h-3 w-3" />
              Write {label.toLowerCase()}
            </span>
          )}
        </button>
      )}
    </div>
  )
}

export function ResearchMode(p: {
  symbol?: string
  caseSections: Array<{ key: string; row: any }>
  caseWrittenAt: string | null
  changes: EvidenceLike[]
  newSinceReview: number
  ratingValue: string | null
  ratingColor: string | null
  conviction: 'low' | 'medium' | 'high' | null
  scaleValues?: Array<{ value: string; label?: string }>
  onRate?: (v: string) => void
  onConviction?: (c: 'low' | 'medium' | 'high') => void
  busy?: boolean
  onSaveSection?: (sectionKey: string, content: string) => Promise<void>
  coverage?: Array<{ analyst: string; team: string; isLead: boolean }>
  /** The price the view implies. Part of the conclusion, so it sits with it. */
  target?: number | null
  upsidePct?: number | null
  footer?: React.ReactNode
}) {
  /*
   * A briefing, not a document grid.
   *
   * This was five equal-height columns -- VIEW | THESIS | WHERE WE DIFFER |
   * RISKS | CHANGED SINCE -- each with a divider, each as tall as the
   * tallest. The note it replaces was right that the three parts of the case
   * are ONE argument and belong at one size. It was wrong that equal columns
   * are how you show that: the thesis got a 340px measure, about 45
   * characters, so the argument that matters most was the hardest thing on
   * the panel to read, and every section was padded to the height of
   * whichever happened to be longest.
   *
   * The structure now follows what each part IS:
   *
   *   the conclusion   a compact strip across the top -- rating, target,
   *                    upside, who wrote it and when. It is a headline, so
   *                    it reads as one line rather than as a column.
   *   the argument     the thesis, at a real measure. It is the case.
   *   the challenge    "where we differ" and "risks to thesis" share a row
   *                    beneath it. Both are shorter, both answer a question
   *                    about the thesis above them, and side by side is what
   *                    makes a variant view and its own counter legible as
   *                    a pair.
   *   what changed     moves to the rail, where Overview already puts it --
   *                    it is context on the argument, not part of it.
   *
   * Nothing is hidden and nothing is clamped: every section renders in full,
   * because a research section that silently truncates is worse than one
   * that is plainly absent.
   */
  const [thesis, differ, risks] = p.caseSections
  const unread = p.changes.filter(c => c.isNewSinceReview)

  return (
    <ModeLayout
      footer={p.footer}
      rail={
        <>
          {/* Context on the argument, not part of it -- the same place
              Overview already puts "changed since review". */}
          <RailBlock label={unread.length > 0 ? `Changed since review · ${unread.length}` : 'Since review'}>
            <div className="space-y-2">
              {p.changes.length > 0
                ? p.changes.slice(0, 3).map(c => <EvidenceItemView key={c.id} item={c} />)
                : <Quiet>Nothing new on file.</Quiet>}
            </div>
          </RailBlock>
          {p.coverage && p.coverage.length > 0 && (
            <div className="mt-3">
              <Label>Covered by</Label>
              <div className="mt-1 space-y-0.5">
                {p.coverage.slice(0, 2).map((c, i) => (
                  <CoverageChip key={`${c.analyst}-${i}`} analyst={c.analyst} team={c.team} isLead={c.isLead} />
                ))}
              </div>
            </div>
          )}
        </>
      }
      main={
        <div className="min-w-0 space-y-4">

          {/* The conclusion, as a headline rather than a column. */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pb-3 border-b border-gray-900/[0.07] dark:border-white/[0.07]">
            <div className="flex items-center gap-2.5">
              <Label>View</Label>
              <ViewControl
                value={p.ratingValue} color={p.ratingColor} conviction={p.conviction}
                scaleValues={p.scaleValues} onRate={p.onRate} onConviction={p.onConviction}
                busy={p.busy} symbol={p.symbol} size="lg"
              />
              {p.conviction && (
                <span className="text-[10.5px] text-gray-400 dark:text-gray-500">
                  {p.conviction} conviction
                </span>
              )}
            </div>
            {p.target != null && (
              <div className="flex items-baseline gap-2 tabular-nums">
                <span className="text-[15px] font-semibold text-gray-900 dark:text-gray-50">{money(p.target)}</span>
                {p.upsidePct != null && (
                  <span className={clsx(
                    'text-[12px] font-semibold',
                    p.upsidePct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400',
                  )}>{pct(p.upsidePct)}</span>
                )}
              </div>
            )}
            {/* Attribution signs the conclusion, so it sits with it and reads
                as one clause instead of three stacked lines. */}
            <span className="text-[10.5px] text-gray-400 dark:text-gray-500">
              {thesis?.row?.authorName ? `${thesis.row.authorName} · ` : ''}
              {p.caseWrittenAt
                ? `written ${formatDistanceToNow(new Date(p.caseWrittenAt), { addSuffix: true })}`
                : 'never written'}
            </span>
          </div>

          {/* The argument, at a measure someone can actually read. */}
          {thesis && (
            <div className="min-w-0 max-w-[78ch]">
              <CaseSectionEditor
                sectionKey={thesis.key}
                label={SECTION_LABEL[thesis.key] ?? thesis.key}
                content={thesis.row?.content ?? ''}
                authorName={null}
                onSave={p.onSaveSection}
              />
            </div>
          )}

          {/* The variant view and its counter, as a pair. */}
          {(differ || risks) && (
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              {[differ, risks].map(sec => sec && (
                <div key={sec.key} className="min-w-0">
                  <CaseSectionEditor
                    sectionKey={sec.key}
                    label={SECTION_LABEL[sec.key] ?? sec.key}
                    content={sec.row?.content ?? ''}
                    authorName={sec.row?.authorName}
                    onSave={p.onSaveSection}
                  />
                  {/* The gap a reviewer reaches for first, named as a gap. */}
                  {sec.key === 'risks_to_thesis' && !(sec.row?.content ?? '').trim() && (
                    <div className="mt-2 text-[10.5px] text-gray-400 dark:text-gray-500 leading-snug">
                      The one section a reviewer would reach for first.
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      }
    />
  )
}

// ── The scenario ladder ────────────────────────────────────────────────

/*
 * `ValuationMode` used to live here.
 *
 * It drew `PriceMode`'s chart from the same series with the rungs added as
 * levels, which made it that mode plus information — so the rungs moved
 * there and this became one type. See the second half of `PriceMode`'s
 * docblock.
 */
export interface LadderRung {
  id: string
  name: string
  price: number
  probability?: number | null
  reasoning?: string | null
}

// ── Position ───────────────────────────────────────────────────────────

export interface PositionLike {
  portfolioId?: string | null
  portfolioName?: string | null
  shares?: number | null
  weightPct?: number | null
  marketValue?: number | null
  unrealisedPct?: number | null
}

/**
 * Current exposure against proposed exposure, as a change.
 *
 * ── Why this is a bar and not two figures ─────────────────────────────────
 *
 * "1.20%" beside "3.20%" is two numbers a reader has to subtract. The question
 * Position answers is "what are we considering DOING", and a change is a shape:
 * the filled part is what we hold, the extension is what the recommendation
 * would add, and the arrow between the two figures says which way it goes.
 *
 * Both numbers are stored facts — the current weight from `portfolio_holdings`
 * via the book's own NAV, the proposed from `trade_queue_items.proposed_weight`.
 * Shares and a dollar amount are deliberately absent: deriving either needs the
 * book's value, which this surface does not read.
 */
function ExposureDelta({
  currentPct, proposedPct, direction,
}: {
  currentPct: number | null
  proposedPct: number | null
  direction?: string | null
}) {
  if (currentPct == null && proposedPct == null) return null
  const isSell = (direction ?? '').toUpperCase() === 'SELL'
  /*
   * Headroom past whichever weight is larger, so both marks are comparable.
   * Full width for the proposed weight would say a 3% position fills the book.
   */
  const scaleMax = Math.max(proposedPct ?? 0, currentPct ?? 0) * 1.5 || 1
  const at = (n: number | null) => n == null ? 0 : Math.min(100, (n / scaleMax) * 100)
  const bps = currentPct != null && proposedPct != null
    ? Math.round((proposedPct - currentPct) * 100)
    : null

  return (
    <div className="min-w-0" data-testid="exposure-delta">
      <div className="flex items-end gap-3 flex-wrap">
        <Figure label="Current" size="hero"
          value={currentPct != null ? `${currentPct.toFixed(2)}%` : '—'} />
        {proposedPct != null && (
          <>
            <ArrowRight className="h-3.5 w-3.5 text-gray-400 mb-2 flex-shrink-0" />
            <Figure label="Proposed" size="hero"
              value={`${proposedPct.toFixed(2)}%`}
              tone={isSell ? 'down' : 'up'} />
            {bps != null && (
              <span className="mb-1.5 text-[12px] font-semibold tabular-nums text-gray-600 dark:text-gray-300">
                {bps >= 0 ? '+' : ''}{bps} bps
              </span>
            )}
          </>
        )}
      </div>
      {proposedPct != null && (
        <div className="mt-2.5 h-[6px] rounded-full bg-gray-200 dark:bg-gray-700 relative overflow-hidden">
          <span className="absolute inset-y-0 left-0 bg-gray-800 dark:bg-gray-200 rounded-full"
            style={{ width: `${at(currentPct)}%` }} />
          {currentPct != null && proposedPct > currentPct && (
            <span className="absolute inset-y-0 bg-emerald-500/60"
              style={{ left: `${at(currentPct)}%`, width: `${at(proposedPct) - at(currentPct)}%` }} />
          )}
          {currentPct != null && proposedPct < currentPct && (
            // A reduction: the part being given up, hatched out of the held bar.
            <span className="absolute inset-y-0 bg-rose-500/50"
              style={{ left: `${at(proposedPct)}%`, width: `${at(currentPct) - at(proposedPct)}%` }} />
          )}
        </div>
      )}
    </div>
  )
}

export function PositionMode(p: {
  positions: PositionLike[]
  spot: number | null
  target: number | null
  upsidePct: number | null
  ratingValue: string | null
  ratingColor: string | null
  conviction: 'low' | 'medium' | 'high' | null
  ideaLabel?: string | null
  /** The live idea's proposed weight, where one exists. A stored field. */
  proposedWeightPct?: number | null
  ideaDirection?: string | null
  ideaStage?: string | null
  footer?: React.ReactNode
}) {
  const rows = [...p.positions].sort((a, b) => (b.weightPct ?? 0) - (a.weightPct ?? 0))
  const total = rows.reduce((s, r) => s + (r.marketValue ?? 0), 0)
  const largest = rows[0]
  const proposing = p.proposedWeightPct != null

  /*
   * The books list is clamped for COMPACTNESS, not because it would be cut.
   *
   * The reason this clamp used to give is no longer true. It said the panel
   * was "a fixed-height region inside a virtualised row" where "an unbounded
   * list does not grow the panel, it gets cut" -- which was the honest
   * description of a surface that measured its rows against a per-mode
   * budget. The panel measures its CONTENT now, so a fourth book makes the
   * panel taller instead of being sliced through the middle of its own row.
   *
   * A bound is still right: this lens is meant to be a compact exposure
   * view, and a name held in fifteen books should not produce a panel taller
   * than the table it sits in. But three was the old budget's number, and
   * holding to it now would hide books for a reason that has stopped
   * existing. Six shows every multi-book name in the corpus in full; beyond
   * that the remainder is counted, as it already was, and the full set is
   * one click away in the case.
   */
  const BOOKS_SHOWN = 6
  const shownRows = rows.slice(0, BOOKS_SHOWN)
  const hiddenCount = rows.length - shownRows.length

  // Nothing held and nothing proposed is the only true empty. A recommendation
  // to open a position is the most important thing Position can say.
  if (rows.length === 0 && !proposing) {
    return <ModeLayout footer={p.footer} main={<Quiet>Not held in any book.</Quiet>} />
  }

  return (
    <ModeLayout
      footer={p.footer}
      railWidth="sm"
      main={
          /*
           * The heroes sit BESIDE the books, not above them.
           *
           * Stacked, this column asked for 151px inside a 77px clip — measured
           * in the running app, with the second book sliced through the middle
           * of its own row. The fix is composition, not budget: the two hero
           * figures are a narrow, fixed-height pair and the books table is a
           * list, so side by side the column's height is the TALLER of the two
           * rather than their sum, and it nearly halves.
           *
           * It collapses back to a stack below `sm`, where two 26px figures and
           * a four-column table cannot share a line.
           */
          /*
           * 380, not 300 -- and the books table's cap moved with it.
           *
           * At 1,656px the panel allocated 1,392px to main for about 860px of
           * content: the heroes at 300, the books table pinned to 560, and
           * then FIVE HUNDRED PIXELS of nothing before the price rail. The
           * void sat between two things that belong together, which is why it
           * read as broken rather than as margin.
           *
           * Widening both sides closes it to a 220px gutter, measured in the
           * running list. The table's name column goes to 414px, which is
           * room for a book name and no more -- stretching it to the rail
           * instead (654px for a 200px name) would have moved the slack
           * inside the table rather than removing it, scattering the numbers
           * away from the names they belong to.
           *
           * Both are `minmax(0, ...)` ceilings, so a narrow panel still
           * shrinks them instead of overflowing.
           */
          <div className="h-full min-h-0 grid gap-x-7 gap-y-3 grid-cols-1 sm:grid-cols-[minmax(0,380px)_minmax(0,1fr)] sm:items-start">
            {/*
              * When a recommendation is live, the CHANGE leads — that is what the
              * reader is being asked about. Otherwise the holding does.
              */}
            {proposing ? (
              <ExposureDelta
                currentPct={largest?.weightPct ?? null}
                proposedPct={p.proposedWeightPct ?? null}
                direction={p.ideaDirection}
              />
            ) : (
            // Side by side, not stacked: two 56px figures one above the other
            // were the tallest thing in this column and put it 27px over the
            // clip on their own. In a row the pair is one figure tall.
            <div className="min-w-0 flex items-start gap-7">
              <Figure label="Largest weight"
                value={largest?.weightPct != null ? `${largest.weightPct.toFixed(2)}%` : null}
                size="hero" sub={largest?.portfolioName} />
              {/*
                * The basis is named, because two prices are on screen at once.
                *
                * The table's LAST column is a live quote and ticks; this is
                * the book's valuation mark. For META that is 713.87 against
                * 709.71, and shares x LAST does not reach this figure -- 18,186
                * x 713.87 is $12,982,459, not $12,906,786. Neither number is
                * wrong; they are different as-of times, and saying so is the
                * fix. The mark itself now appears in the table below so the
                * arithmetic closes on screen.
                */}
              <Figure label="Market value" size="hero"
                value={total > 0 ? `$${Math.round(total).toLocaleString()}` : null}
                title="Valued at the book's mark, not at the live quote in the table's LAST column. Shares x Mark."
                sub={`${rows.length} book${rows.length === 1 ? '' : 's'} · at mark`} />
            </div>
            )}

            {/* No table chrome. Alignment carries the columns. Hidden entirely
                when there is nothing held — a recommendation to OPEN a position
                would otherwise render a header over no rows. */}
            {rows.length > 0 && (
            /*
             * Capped, so the exposure reads as a table rather than a spread.
             *
             * The book name started in a `1fr` column that absorbed the whole
             * panel: "Brightwater Global Equity" at the far left and its own
             * share count 640px away at the right edge, with nothing between
             * them. A reader should not have to saccade across empty space to
             * pair a book with its numbers, so the column is capped rather
             * than free.
             *
             * 560 was that cap, and it over-corrected. It held the longest
             * book name and all four figures, but it also left 500px between
             * this table and the price rail -- the slack moved out of the
             * name column and into the middle of the panel, which is where
             * the "excessive horizontal slack" in this lens came from. 760
             * pairs with the 380px hero column above it (see the note there)
             * and closes that to a 220px gutter, with the name column at
             * 414px: room for a book name and not much more.
             */
            <div className="min-w-0 min-h-0 max-w-[760px]">
              <div className="grid grid-cols-[minmax(0,1fr)_72px_76px_66px_84px] gap-x-3 pb-1">
                {['Book', 'Shares', 'Mark', 'Weight', 'Unrealised'].map((h, i) => (
                  <div key={h} className={i === 0 ? '' : 'text-right'}><Label>{h}</Label></div>
                ))}
              </div>
              <div className="divide-y divide-gray-150 dark:divide-gray-800">
                {shownRows.map((r, i) => (
                  <div key={r.portfolioId ?? i}
                    className="grid grid-cols-[minmax(0,1fr)_72px_76px_66px_84px] gap-x-3 py-1.5 text-[12.5px] tabular-nums">
                    {/*
                      * The book name is the way into the book.
                      *
                      * Position told the reader this security is 5.30% of
                      * Brightwater Global Equity and then offered no route
                      * there -- the one surface that could answer the next
                      * question ("what else is in it, and how is it doing")
                      * was dead text. `open-portfolio` is the listener
                      * DashboardPage already runs for this; it needs the id,
                      * so a row without one stays plain rather than becoming
                      * a button that goes nowhere.
                      */}
                    {r.portfolioId ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          window.dispatchEvent(new CustomEvent('open-portfolio', {
                            detail: { id: r.portfolioId, name: r.portfolioName },
                          }))
                        }}
                        title={`Open ${r.portfolioName ?? 'this book'}`}
                        className="truncate text-left text-gray-700 dark:text-gray-300 rounded hover:text-blue-600 hover:underline underline-offset-2 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500"
                      >
                        {r.portfolioName ?? 'Unnamed book'}
                      </button>
                    ) : (
                      <span className="truncate text-gray-700 dark:text-gray-300">
                        {r.portfolioName ?? 'Unnamed book'}
                      </span>
                    )}
                    <span className="text-right text-gray-500 dark:text-gray-400">
                      {r.shares?.toLocaleString() ?? '—'}
                    </span>
                    {/* Derived from the book's own figures rather than fetched:
                        marketValue is shares x mark by construction, so this
                        divides back to exactly the price the value was struck
                        at. It cannot drift from the number beside it. */}
                    <span className="text-right text-gray-500 dark:text-gray-400"
                      title="The price this book marks the position at">
                      {r.marketValue != null && r.shares ? `$${(r.marketValue / r.shares).toFixed(2)}` : '—'}
                    </span>
                    <span className="text-right font-semibold text-gray-900 dark:text-gray-100">
                      {r.weightPct != null ? `${r.weightPct.toFixed(2)}%` : '—'}
                    </span>
                    <span className={clsx(
                      'text-right font-semibold',
                      r.unrealisedPct == null ? 'text-gray-400'
                        : r.unrealisedPct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400',
                    )}>
                      {r.unrealisedPct != null ? pct(r.unrealisedPct) : '—'}
                    </span>
                  </div>
                ))}
              </div>
              {/* Counted, not dropped. A list that silently ends at three is
                  a list that misreports the book count above it. */}
              {hiddenCount > 0 && (
                <p className="pt-1.5 text-[11.5px] text-gray-400 dark:text-gray-500">
                  +{hiddenCount} more {hiddenCount === 1 ? 'book' : 'books'} — open the full case
                </p>
              )}
            </div>
            )}
          </div>
      }
      rail={
        <>
          {/*
            * Only what the verdict line above does not already say.
            *
            * It stated Target, the upside and the rating a second time, forty
            * pixels under a sentence that reads "BUY at medium conviction ·
            * worth $212, +18.4% from here · 18.40% of Large Cap Value". The
            * price is the one market fact the verdict has no clause for.
            */}
          {proposing && p.ideaLabel && (
            <Figure label="Recommendation" size="md" value={p.ideaLabel} />
          )}
          <Figure label="Price" value={p.spot != null ? money(p.spot) : null} size="md" />
        </>
      }
    />
  )
}

// ── Work ───────────────────────────────────────────────────────────────

export type WorkShape = 'unread' | 'no-case' | 'idea' | 'revisit' | 'clear'

/**
 * Work reorganises around WHY the row was opened.
 *
 * Not one card with buttons around it: when three notes are unanswered, the
 * three notes are the content; when an idea is live, the idea is. The branch
 * order is the order the work is urgent in — unreviewed evidence first, because
 * it is the one state where the written case may already be wrong.
 */
export function WorkMode(p: {
  shape: WorkShape
  changes: EvidenceLike[]
  newSinceReview: number
  caseWrittenAt: string | null
  stateLabel?: string | null
  leadCase?: { key: string; content: string } | null
  idea?: {
    action?: string | null
    stage?: string | null
    portfolioName?: string | null
    conviction?: string | null
    rationale?: string | null
    /** Stored on the idea. Lets Work show what the decision would change. */
    proposedWeight?: number | null
    authorName?: string | null
    createdAt?: string | null
  } | null
  decisionLabel?: string | null
  /** True when the idea is at the final stage — somebody owes a decision. */
  awaitingDecision?: boolean
  ratingValue: string | null
  ratingColor: string | null
  conviction: 'low' | 'medium' | 'high' | null
  weightPct: number | null
  target?: number | null
  upsidePct?: number | null
  coverage?: Array<{ analyst: string; team: string; isLead: boolean }>
  footer?: React.ReactNode
}) {
  const stateRail = (
    <>
      {(p.ratingValue || p.conviction) && (
        <div>
          <Label>View</Label>
          <div className="mt-1.5">
            <ViewControl value={p.ratingValue} color={p.ratingColor} conviction={p.conviction} />
          </div>
        </div>
      )}
      <Figure label="Position" size="md"
        value={p.weightPct != null ? `${p.weightPct.toFixed(2)}%` : null} />
      {/* What the work is aiming at. On a decision this is the number the
          reader is being asked to agree with, so it belongs beside it. */}
      <Figure label="Target" size="md"
        value={p.target != null ? money(p.target) : null}
        tone={p.upsidePct == null ? 'flat' : p.upsidePct >= 0 ? 'up' : 'down'}
        sub={p.upsidePct != null ? `${pct(p.upsidePct)} upside` : null} />
      {/* The case being reviewed AGAINST, clamped. It is context for the work
          in the main column, not a second copy of Case mode. */}
      {p.leadCase && (
        <RailBlock label={SECTION_LABEL[p.leadCase.key] ?? 'The case'}>
          {/* Flattened, not rendered. The stored case is Markdown, and four
              clamped lines printed `**iPhone weakness**` verbatim. */}
          <p className="text-[11.5px] text-gray-500 dark:text-gray-400 leading-relaxed line-clamp-4">
            {richTextToPlain(p.leadCase.content)}
          </p>
        </RailBlock>
      )}
    </>
  )

  /*
   * The decision, beside the news rather than instead of it.
   *
   * `workShape` resolves to exactly one shape, and `unread` is tested before
   * `idea` -- so any security with new evidence showed a feed of research
   * developments and said NOTHING about the recommendation outstanding on
   * it. META sat at "Recommendation ready" while its Work lens was a list of
   * three notes. That is the whole of the complaint that Work reads as a
   * feed: not that the feed is wrong, but that it was the only thing there.
   *
   * So when an idea exists, the rail carries the decision context -- what is
   * proposed, how far along it is, who owns it, and what it would change --
   * and the main column keeps the developments. Nothing here is new data:
   * every field is one the lens was already handed and the `idea` shape
   * already renders. When there is no idea the rail stays as it was.
   */
  const decisionRail = p.idea ? (
    <>
      <div>
        <Label>{p.awaitingDecision ? 'Decision owed' : 'In the pipeline'}</Label>
        <div className="mt-1.5 flex items-baseline gap-1.5 flex-wrap">
          {(p.idea.action ?? '') && (
            <span className={clsx(
              'text-[13px] font-bold tracking-wide tabular-nums',
              (p.idea.action ?? '').toUpperCase() === 'BUY'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400',
            )}>
              {(p.idea.action ?? '').toUpperCase()}
            </span>
          )}
          <span className="text-[13px] font-semibold tracking-[-0.01em] text-gray-900 dark:text-gray-50">
            {p.idea.stage ? stageLabel(p.idea.stage) : null}
          </span>
        </div>
        {(p.idea.portfolioName || p.idea.authorName) && (
          <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400 leading-snug">
            {[p.idea.portfolioName, p.idea.authorName].filter(Boolean).join(' \u00B7 ')}
          </p>
        )}
      </div>
      {/* The ask, against what we hold. Both stored; neither inferred. */}
      {p.idea.proposedWeight != null && (
        <div>
          <Label>Exposure</Label>
          <div className="mt-1.5 flex items-baseline gap-1.5 text-[12.5px] tabular-nums">
            <span className="font-semibold text-gray-700 dark:text-gray-200">
              {p.weightPct != null ? `${p.weightPct.toFixed(2)}%` : '\u2014'}
            </span>
            <ArrowRight className="h-3 w-3 text-gray-400 flex-shrink-0" />
            <span className={clsx(
              'font-semibold',
              (p.idea.action ?? '').toUpperCase() === 'BUY'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400',
            )}>
              {p.idea.proposedWeight.toFixed(2)}%
            </span>
          </div>
        </div>
      )}
      <Figure label="Target" size="md"
        value={p.target != null ? money(p.target) : null}
        tone={p.upsidePct == null ? 'flat' : p.upsidePct >= 0 ? 'up' : 'down'}
        sub={p.upsidePct != null ? `${pct(p.upsidePct)} upside` : null} />
    </>
  ) : null

  if (p.shape === 'unread') {
    const unread = p.changes.filter(c => c.isNewSinceReview)
    return (
      <ModeLayout
        footer={p.footer}
        rail={decisionRail ?? stateRail}
        main={
          <div className="space-y-3">
            <div className="flex items-baseline gap-2">
              {/*
                * The headline counts the list beneath it.
                *
                * It used to print `newSinceReview`, which is computed from
                * `evidence`, above a list filtered from `changes` -- two
                * different collections. META read "2 new since the case was
                * written" and then showed one item. A count a reader can
                * disprove by looking directly under it is worse than no
                * count, so the heading now states what is rendered and any
                * remainder is named separately rather than silently folded in.
                */}
              <h3 className="text-[15px] font-semibold tracking-tight text-gray-900 dark:text-gray-50">
                {unread.length} new since the case was written
              </h3>
              {p.caseWrittenAt && (
                <span className="text-[10.5px] text-gray-400 dark:text-gray-500">
                  {formatDistanceToNow(new Date(p.caseWrittenAt), { addSuffix: true })}
                </span>
              )}
            </div>
            <div className="space-y-3">
              {unread.slice(0, 5).map(c => (
                <EvidenceItemView key={c.id} item={c} prominent />
              ))}
            </div>
            {/* Clamped, and said so. Five is the budget; the rest are counted
                here and reachable in the case rather than dropped. */}
            {unread.length > 5 && (
              <p className="text-[11.5px] text-gray-400 dark:text-gray-500">
                {unread.length - 5} more in the case.
              </p>
            )}
            {/* The wider evidence file can legitimately hold more than the
                change feed shows. Naming the difference keeps both numbers
                true instead of making one of them wrong. */}
            {p.newSinceReview > unread.length && (
              <p className="text-[11.5px] text-gray-400 dark:text-gray-500">
                {p.newSinceReview} new items on the evidence file in total.
              </p>
            )}
          </div>
        }
      />
    )
  }

  if (p.shape === 'no-case') {
    return (
      <ModeLayout
        footer={p.footer}
        rail={p.changes.length > 0 ? (
          <RailBlock label="Evidence on file">
            <div className="space-y-2">
              {p.changes.slice(0, 5).map(c => <EvidenceItemView key={c.id} item={c} />)}
            </div>
          </RailBlock>
        ) : stateRail}
        main={
          <div className="h-full flex flex-col justify-center gap-2 max-w-md">
            <h3 className="text-[17px] font-semibold tracking-tight text-gray-900 dark:text-gray-50">
              No thesis on file
            </h3>
            <p className="text-[13px] text-gray-500 dark:text-gray-400 leading-relaxed">
              Nothing here says what we believe about this name, so there is nothing to
              review against and no anchor for new research.
            </p>
          </div>
        }
      />
    )
  }

  if (p.shape === 'idea' && p.idea) {
    const dir = (p.idea.action ?? '').toUpperCase()
    const isBuy = dir === 'BUY'
    const proposed = p.idea.proposedWeight
    return (
      <ModeLayout
        footer={p.footer}
        rail={stateRail}
        railWidth="sm"
        main={
          <div className="h-full flex flex-col gap-2.5 min-h-0">
            {/*
              * The lifecycle state, at a size that matches its importance.
              *
              * Direction and stage are the headline — what we are doing and how
              * far along it is — with the book and the author on the line
              * beneath. Six small labelled figures made the most decisive fact
              * on the surface look like metadata.
              *
              * When a decision is actually owed, that is said in words rather
              * than implied by the stage: "ready to recommend" is a lifecycle
              * value, "Awaiting a decision" is what it means to the reader.
              */}
            <div className="flex-shrink-0 flex items-baseline gap-2.5 flex-wrap">
              {dir && (
                <span className={clsx(
                  'text-[17px] font-bold tracking-wide tabular-nums',
                  isBuy
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400',
                )}>
                  {dir}
                </span>
              )}
              <span className="text-[17px] font-semibold tracking-[-0.015em] text-gray-900 dark:text-gray-50">
                {/* The desk's words. `ready_to_recommend` is a database value. */}
                {p.awaitingDecision ? 'Awaiting a decision' : stageLabel(p.idea.stage)}
              </span>
              {p.awaitingDecision && (
                <span className="text-[11px] font-medium text-gray-400 dark:text-gray-500">
                  {stageLabel(p.idea.stage)}
                </span>
              )}
            </div>

            <div className="flex-shrink-0 flex items-baseline gap-2 text-[12px] text-gray-500 dark:text-gray-400 flex-wrap">
              {p.idea.portfolioName && (
                <span className="text-gray-700 dark:text-gray-300 font-medium">{p.idea.portfolioName}</span>
              )}
              {p.idea.authorName && (
                <>
                  <span className="text-gray-300 dark:text-gray-600">·</span>
                  <span>{p.idea.authorName}</span>
                </>
              )}
              {p.idea.createdAt && (
                <>
                  <span className="text-gray-300 dark:text-gray-600">·</span>
                  <span>{formatDistanceToNow(new Date(p.idea.createdAt), { addSuffix: true })}</span>
                </>
              )}
              {p.idea.conviction && (
                <>
                  <span className="text-gray-300 dark:text-gray-600">·</span>
                  <span>{p.idea.conviction} conviction</span>
                </>
              )}
            </div>

            {/*
              * What the decision would actually change.
              *
              * The most concrete thing Work can show about a recommendation is
              * the exposure it asks for against the exposure we hold. Both are
              * stored; neither is inferred. Rendered compactly here because the
              * rationale below is the argument and this is the ask.
              */}
            {proposed != null && (
              <div className="flex-shrink-0 flex items-baseline gap-2 text-[12.5px] tabular-nums pt-0.5">
                <span className="text-gray-400 dark:text-gray-500">Exposure</span>
                <span className="font-semibold text-gray-700 dark:text-gray-200">
                  {p.weightPct != null ? `${p.weightPct.toFixed(2)}%` : '—'}
                </span>
                <ArrowRight className="h-3 w-3 text-gray-400 flex-shrink-0" />
                <span className={clsx(
                  'font-semibold',
                  isBuy ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400',
                )}>
                  {proposed.toFixed(2)}%
                </span>
                {p.weightPct != null && (
                  <span className="text-[11px] text-gray-500 dark:text-gray-400">
                    ({proposed >= p.weightPct ? '+' : ''}{Math.round((proposed - p.weightPct) * 100)} bps)
                  </span>
                )}
              </div>
            )}

            {p.idea.rationale && (
              <div className="flex-1 min-h-0 overflow-hidden pt-0.5">
                <SectionHeading>Rationale</SectionHeading>
                {/* Clamped, not scrolled. The whole rationale is one click
                    away in the idea workspace; a scrollbar here would hide
                    the rest behind a bar nobody looks for. */}
                <p className="mt-1.5 text-[13.5px] text-gray-700 dark:text-gray-300 leading-[1.55] whitespace-pre-wrap line-clamp-4">
                  {richTextToPlainBlock(p.idea.rationale)}
                </p>
              </div>
            )}
          </div>
        }
      />
    )
  }

  if (p.shape === 'revisit') {
    return (
      <ModeLayout
        footer={p.footer}
        rail={p.changes.length > 0 ? (
          <RailBlock label="Evidence on file">
            <div className="space-y-2">
              {p.changes.slice(0, 5).map(c => <EvidenceItemView key={c.id} item={c} />)}
            </div>
          </RailBlock>
        ) : stateRail}
        main={
          <div className="space-y-3 max-w-xl">
            <div className="flex items-baseline gap-2">
              <h3 className="text-[15px] font-semibold tracking-tight text-gray-900 dark:text-gray-50">
                {p.stateLabel ?? 'Review due'}
              </h3>
              {p.caseWrittenAt && (
                <span className="text-[10.5px] text-gray-400 dark:text-gray-500">
                  written {formatDistanceToNow(new Date(p.caseWrittenAt), { addSuffix: true })}
                </span>
              )}
            </div>
            {/* `line-clamp-[14]`: see the Overview columns — the frame is
                fixed and taller than it was, so the clamp grew with it. */}
            {/* `richTextToPlainBlock`, not the collapsing variant: fourteen
                lines of pre-wrap is a reading surface, and a three-bullet
                risk list run together stops being three risks. */}
            {p.leadCase ? (
              <p className="text-[13px] text-gray-700 dark:text-gray-300 leading-relaxed whitespace-pre-wrap line-clamp-[14]">
                {richTextToPlainBlock(p.leadCase.content)}
              </p>
            ) : (
              <Quiet>Nothing records when this case was last confirmed.</Quiet>
            )}
          </div>
        }
      />
    )
  }

  return (
    <ModeLayout
      footer={p.footer}
      rail={stateRail}
      main={
        <div className="h-full flex flex-col justify-center gap-2 max-w-md">
          <h3 className="text-[15px] font-semibold tracking-tight text-gray-900 dark:text-gray-50">
            Nothing outstanding
          </h3>
          <p className="text-[13px] text-gray-500 dark:text-gray-400 leading-relaxed">
            The case is written and current, and no idea is live on this name.
          </p>
        </div>
      }
    />
  )
}

// ── Loading ────────────────────────────────────────────────────────────

/**
 * The shape of the mode that is coming, with no claims in it.
 *
 * Shaped per mode so the canvas does not jump when content lands. `aria-busy`
 * rather than a visible word: a row announcing "Loading…" for 200ms is noisier
 * than one that simply firms up.
 */
export function ModeSkeleton({ mode }: { mode: ListRowMode }) {
  const bar = 'rounded bg-gray-150 dark:bg-gray-800 motion-safe:animate-pulse'

  /*
   * PRICE has no rail, so its skeleton must not draw one.
   *
   * A skeleton exists to hold the shape the content will take; one that
   * promises a 212px sidebar and then resolves to a full-width chart is the
   * jump it was added to prevent.
   */
  if (mode === 'market') {
    return (
      <div className="h-full flex flex-col gap-3" aria-busy="true" data-testid="mode-skeleton">
        <div className="flex items-baseline gap-2.5">
          <div className={clsx(bar, 'h-5 w-24')} />
          <div className={clsx(bar, 'h-3 w-12')} />
          <div className={clsx(bar, 'ml-auto h-4 w-40')} />
        </div>
        <div className={clsx(bar, 'flex-1 min-h-0 w-full')} />
        <div className="flex gap-6">
          {[0, 1, 2].map(i => (
            <div key={i} className="space-y-1.5">
              <div className={clsx(bar, 'h-2 w-14')} />
              <div className={clsx(bar, 'h-4 w-16')} />
            </div>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="h-full grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,212px)] gap-x-6"
      aria-busy="true" data-testid="mode-skeleton">
      <div className="space-y-4 min-w-0">
        <div className="flex gap-7">
          {[0, 1, 2].map(i => (
            <div key={i} className="space-y-1.5">
              <div className={clsx(bar, 'h-2 w-10')} />
              <div className={clsx(bar, 'h-6 w-20')} />
            </div>
          ))}
        </div>
        <div className="space-y-2">
          {[0, 1, 2, 3].map(i => (
            <div key={i} className={clsx(bar, 'h-3', i === 3 ? 'w-3/5' : 'w-full')} />
          ))}
        </div>
      </div>
      <div className="hidden sm:block space-y-3 sm:border-l border-gray-200/70 dark:border-gray-700/60 sm:pl-5">
        {[0, 1, 2].map(i => (
          <div key={i} className="space-y-1.5">
            <div className={clsx(bar, 'h-2 w-12')} />
            <div className={clsx(bar, 'h-3 w-full')} />
          </div>
        ))}
      </div>
    </div>
  )
}

export { ExternalLink, Plus, Pencil, ArrowUpRight, Check }
