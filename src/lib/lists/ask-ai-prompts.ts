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
 * ── The empty composer, and why it is no longer empty ──
 *
 * These prompts used to arrive nowhere. Opened from a Lists tab the pane
 * bound the asset and the book as context chips and the composer stayed
 * EMPTY, because `resolveEvent` dropped the event -- and with it the seed --
 * unless the target's subject agreed with the active tab's. On a Lists tab
 * that subject is the LIST, not the security, so an asset-scoped event could
 * never resolve.
 *
 * The rule was guarding something real: one asset's issue must not be
 * announced over a different asset's thread. But a list is not a competing
 * asset, and the guard was treating "different kind of surface" as
 * "disagreement". `resolveEvent` now compares only same-kind subjects, so a
 * different asset still silences the event and a list, portfolio or dashboard
 * does not. `subjectsAgree` itself is unchanged and still governs its other
 * caller; see the note on `resolveEvent` in `lib/ai/active-context.ts`.
 *
 * What was already true stays true: the right security and the right
 * portfolio arrive attached, and no provider call is made until the reader
 * sends.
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
