/*
 * The ONE place that decides what an unapplied corporate action forbids.
 *
 * ── Why this module exists ────────────────────────────────────────────────
 *
 * The rule was implemented twice before this: once in the server sizing path
 * and once in the preview that feeds the PM's approval strip. Two copies of
 * a financial rule is how a preview comes to disagree with the commit, which
 * is the defect the preview was built to prevent. Trade Lab would have been
 * a third copy.
 *
 * So every surface asks this function and renders what it returns. No
 * surface re-derives the decision, and no surface writes its own sentence:
 * the words are here too, because a warning whose text differs per screen
 * reads as two different problems.
 *
 * ── The matrix ───────────────────────────────────────────────────────────
 *
 *                                      simulate            commit
 *   traded security affected           BLOCK               BLOCK
 *   other holding, weight-based        allow, provisional  BLOCK
 *   other holding, fixed shares        allow, qualified    allow, qualified
 *   registry unavailable               allow, qualified    allow + REVIEW
 *
 * Each row earns its place:
 *
 * **Traded security affected, both intents.** `target = current + delta`
 * needs a trustworthy `current`, and a share count a verified event has not
 * been applied to is wrong by exactly the event ratio. Simulating off that
 * base produces a number whose only use is to be acted on, so allowing the
 * simulation only moves the error one step later.
 *
 * **Another holding, weight-based.** The affected line is refused a
 * valuation, so the book total is short, so every `weightPct` is a share of
 * a partial sum. A weight-based commitment therefore commits real money
 * against a denominator known to be wrong. A SIMULATION off the same number
 * is still useful -- it is how a PM discovers the problem is worth
 * reconciling -- so it is allowed and labelled provisional rather than
 * withheld.
 *
 * **Another holding, fixed shares.** "Buy 1,000 shares" does not divide by
 * the book total. The instruction is independently valid and proceeds; what
 * gets qualified is the portfolio METRICS shown beside it, because those do
 * divide by it.
 *
 * **Registry unavailable.** Nothing is known, which is not the same as
 * nothing being wrong. Exploration proceeds qualified. A commitment
 * proceeds only with an explicit acknowledgement, so the unknown is
 * something a person accepted rather than something the product passed over
 * in silence.
 *
 * ── What this module does NOT do ─────────────────────────────────────────
 *
 * It does not fetch. The caller supplies the registry answer, so the
 * decision is pure and testable, and so a commit path can pass the
 * AUTHORITATIVE answer it just read rather than one a client handed it.
 */

/** Simulating a trade, or committing one. */
export type TradeIntent = 'simulate' | 'commit'

/**
 * Which sizing frameworks are exposed to another holding's valuation.
 *
 * `active_*` counts as weight-based: an active weight is a portfolio weight
 * minus a benchmark weight, so the portfolio side carries the same partial
 * sum. Treating it as share-like would let the blocked case through by
 * rephrasing the instruction.
 *
 * Exported so no surface re-derives this mapping. A component deciding for
 * itself that "active" is share-like is exactly the duplication that lets a
 * rule drift apart across screens.
 */
export function sizingKindOf(
  framework:
    | 'weight_target' | 'weight_delta'
    | 'active_target' | 'active_delta'
    | 'shares_target' | 'shares_delta',
): SizingKind {
  return framework === 'shares_target' || framework === 'shares_delta' ? 'shares' : 'weight'
}

/**
 * How the size was expressed.
 *
 * `weight` divides by the book total and is therefore exposed to another
 * holding's valuation. `shares` does not.
 */
export type SizingKind = 'weight' | 'shares'

export interface CorporateActionGateInput {
  intent: TradeIntent
  sizingKind: SizingKind
  /** The symbol being traded, as the registry would name it. */
  symbol: string | null
  /**
   * Whether the registry answered.
   *
   * Required, not defaulted. A default of `true` would let a caller that
   * forgot it report a verified book, which is the original defect.
   */
  registryOk: boolean
  /** Symbols the registry named. Empty when it did not answer. */
  affectedSymbols: ReadonlySet<string>
  /**
   * An explicit human acknowledgement of an unverified valuation.
   *
   * Only consulted when the registry did not answer AND the intent is
   * `commit`. Anything else ignores it, so it cannot be used to wave through
   * a case that is actually blocked.
   */
  acknowledgedUnverified?: boolean
}

export interface CorporateActionGateDecision {
  /** May the caller proceed at all. */
  allow: boolean
  /**
   * Why not, when `allow` is false. The sentence a surface shows.
   *
   * Null when allowed, so a caller cannot render a refusal reason beside a
   * number it was permitted to show.
   */
  blockedReason: string | null
  /**
   * A sentence to show WITH the numbers when they are allowed but not
   * trustworthy on their own terms. Null when nothing needs saying.
   */
  qualification: string | null
  /**
   * True when a commitment may proceed only after an explicit human
   * acknowledgement that has not yet been given.
   *
   * A caller that ignores this has not implemented the gate: `allow` is
   * false while this is true and unacknowledged.
   */
  requiresReview: boolean
  /** True when any figure derived from the book total is a partial sum. */
  totalIsProvisional: boolean
  /** The affected names, sorted, for a caller that wants to list them. */
  affected: readonly string[]
}

const ALLOWED: CorporateActionGateDecision = {
  allow: true,
  blockedReason: null,
  qualification: null,
  requiresReview: false,
  totalIsProvisional: false,
  affected: [],
}

const list = (names: readonly string[]) => names.join(', ')
const have = (names: readonly string[]) => (names.length === 1 ? 'has' : 'have')

/**
 * What an unapplied corporate action permits for this one action.
 *
 * Pure. Every surface that sizes, simulates or commits a trade calls this
 * and renders the result rather than deciding for itself.
 */
export function assessCorporateActionGate(
  input: CorporateActionGateInput,
): CorporateActionGateDecision {
  const { intent, sizingKind, symbol, registryOk, affectedSymbols } = input

  const affected = [...affectedSymbols].sort()
  const tradedIsAffected = !!symbol && affectedSymbols.has(symbol)
  const others = affected.filter(s => s !== symbol)

  /*
   * The traded security itself. Blocked for BOTH intents, because a
   * simulation off a share count that is wrong by the event ratio produces a
   * number whose only purpose is to be acted on.
   */
  if (tradedIsAffected) {
    return {
      allow: false,
      blockedReason:
        `${symbol} has a verified corporate action that has not been applied to its ` +
        'share count, so the current position is wrong by the event ratio. Apply the ' +
        'corporate action to this holding before sizing or executing a trade in it.',
      qualification: null,
      requiresReview: false,
      totalIsProvisional: true,
      affected,
    }
  }

  if (others.length > 0) {
    /*
     * The affected holding is refused a valuation, so the book total is a
     * partial sum. That matters to a WEIGHT and not to a share count.
     */
    const partialSum =
      `${list(others)} ${have(others)} a verified corporate action that has not been ` +
      'applied, so this book total is a partial sum.'

    if (sizingKind === 'weight') {
      if (intent === 'commit') {
        return {
          allow: false,
          blockedReason:
            `${partialSum} A target weight is a share of that total, so committing one ` +
            'would commit real money against a denominator known to be wrong. Reconcile ' +
            `${list(others)} first, or express this trade as a share count.`,
          qualification: null,
          requiresReview: false,
          totalIsProvisional: true,
          affected,
        }
      }
      return {
        allow: true,
        blockedReason: null,
        qualification:
          `${partialSum} This simulation is provisional: every weight in it is a share ` +
          'of a book that does not add up.',
        requiresReview: false,
        totalIsProvisional: true,
        affected,
      }
    }

    /*
     * A share count does not divide by the book total, so the instruction is
     * independently valid. What gets qualified is the portfolio metrics
     * shown beside it, which do divide by it.
     */
    return {
      allow: true,
      blockedReason: null,
      qualification:
        `${partialSum} The share count is unaffected, but the portfolio weights and ` +
        'totals shown beside it are provisional.',
      requiresReview: false,
      totalIsProvisional: true,
      affected,
    }
  }

  /*
   * Nothing named. Either the registry answered and the book is clean, or it
   * did not answer and nothing is known. These must not render alike.
   */
  if (!registryOk) {
    const unknown =
      'Corporate action verification is unavailable, so this valuation could not be ' +
      'checked against the registry. No problem is known. Nothing is confirmed either.'

    if (intent === 'commit' && !input.acknowledgedUnverified) {
      return {
        allow: false,
        blockedReason:
          `${unknown} Committing requires an explicit review of this trade while ` +
          'verification is unavailable.',
        qualification: null,
        requiresReview: true,
        totalIsProvisional: false,
        affected: [],
      }
    }

    return {
      allow: true,
      blockedReason: null,
      qualification: unknown,
      // Reported even once acknowledged, so a surface can keep saying the
      // commit rested on an unverified valuation.
      requiresReview: intent === 'commit',
      totalIsProvisional: false,
      affected: [],
    }
  }

  return ALLOWED
}
