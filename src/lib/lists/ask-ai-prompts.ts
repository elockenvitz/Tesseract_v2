/**
 * What "Ask ACT AI" asks, per lens.
 *
 * The expanded row's ACT AI control seeds the existing composer through the
 * existing engagement seam. It builds no request, calls no provider, and
 * changes no AI configuration — the reader presses send in the pane they
 * already use, or does not. That is also why exercising this control during
 * an acceptance pass costs nothing.
 *
 * The rule for every string here: ask about something the surface can
 * already show, and never assert a figure the caller did not supply. A
 * prompt that states "the target is $720" when no target is stored would put
 * a fabricated number into the conversation and then into whatever the model
 * said back. So each builder takes the figures it is allowed to mention and
 * omits the clause when the value is absent.
 *
 * These are questions, not instructions to act. Nothing here asks ACT AI to
 * change a record; the decision and approval paths are unchanged and still
 * run through their own confirmations.
 *
 * ── A known limitation, deliberately not worked around ──
 *
 * Opened from a Lists tab, the pane binds the asset and the book as context
 * chips but the composer stays EMPTY: `resolveEvent` drops the event, and
 * with it the seed, unless the target's subject agrees with the active tab's
 * subject. On a Lists tab that subject is the list, not the security, so an
 * asset-scoped event never resolves.
 *
 * That rule exists to stop one asset's issue being announced over a
 * different asset's thread, and `subjectsAgree` is pinned by its own tests.
 * Relaxing it would change every surface that opens the pane, so it is left
 * alone and the shortfall is reported rather than patched around here. What
 * does work from Lists is the part that matters most for correctness: the
 * right security and the right portfolio arrive attached, verified in the
 * running app, and no provider call is made until the reader sends.
 */
import type { ListRowMode } from '../../components/lists/listRowModes'

export type AskAiFacts = {
  symbol: string
  companyName?: string | null
  /** Stored price target, when one exists. */
  target?: number | null
  /** Implied return against the last stored price, as a percentage. */
  upsidePct?: number | null
  /** Portfolio weight, as a percentage. */
  weightPct?: number | null
  /** The book this exposure sits in. */
  bookName?: string | null
  /** Direction + lifecycle stage of the open idea, already in desk words. */
  ideaLabel?: string | null
  /** How many evidence items arrived since the case was written. */
  newSinceReview?: number | null
}

const pctText = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`

/**
 * The one-line reason shown on the pane's banner, paired with the seed.
 *
 * The pane drops a seed with no issue and shows a banner about nothing when
 * given an issue with no seed, so the two are always built together.
 */
export function askAiIssue(mode: ListRowMode, f: AskAiFacts): string {
  switch (mode) {
    case 'market': return `${f.symbol} — price against the stored scenarios`
    case 'research': return `${f.symbol} — challenge the thesis on file`
    case 'position': return `${f.symbol} — the exposure we hold`
    case 'work': return `${f.symbol} — what this decision is still missing`
    case 'overview':
    default: return `${f.symbol} — what changed and what it means`
  }
}

export function askAiSeedPrompt(mode: ListRowMode, f: AskAiFacts): string {
  const name = f.companyName ? `${f.symbol} (${f.companyName})` : f.symbol

  switch (mode) {
    case 'market': {
      const parts = [`For ${name}, how does the current price sit against the valuation scenarios on file?`]
      if (f.target != null) {
        parts.push(
          `The stored target is $${f.target.toFixed(2)}`
          + (f.upsidePct != null ? ` (${pctText(f.upsidePct)} from the last stored price).` : '.'),
        )
      }
      parts.push('Say which scenario the market is currently pricing, and what would have to be true for the others.')
      return parts.join(' ')
    }

    case 'research': {
      return [
        `Challenge the investment thesis on file for ${name}.`,
        'What is the strongest argument against it, which assumption is least supported by the evidence recorded,',
        'and what unresolved research question would most change the conclusion?',
      ].join(' ')
    }

    case 'position': {
      const parts = [`Summarise our exposure to ${name}.`]
      if (f.weightPct != null) {
        parts.push(
          `We hold ${f.weightPct.toFixed(2)}%`
          + (f.bookName ? ` of ${f.bookName}.` : '.'),
        )
      }
      parts.push('How does that sit against the investment assumptions recorded for this name?')
      return parts.join(' ')
    }

    case 'work': {
      const parts = [`What is still outstanding on ${name} before this can go to a decision?`]
      if (f.ideaLabel) parts.push(`The open recommendation is ${f.ideaLabel}.`)
      parts.push('Identify the missing evidence and the open questions, using the records on file.')
      return parts.join(' ')
    }

    case 'overview':
    default: {
      const parts = [`Summarise what has changed on ${name} and why it needs attention.`]
      if (f.newSinceReview != null && f.newSinceReview > 0) {
        parts.push(`${f.newSinceReview} item${f.newSinceReview === 1 ? ' has' : 's have'} arrived since the case was written.`)
      }
      parts.push('What is the next investment action, based on what is recorded?')
      return parts.join(' ')
    }
  }
}
