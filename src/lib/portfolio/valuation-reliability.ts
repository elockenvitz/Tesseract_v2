/*
 * How much a book's valuation can be trusted, as one typed answer.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * The corporate-action safeguard was built end to end and connected to
 * nothing. Measured on 2026-12-11: `fetchUnappliedEvents` asks the registry
 * whether a verified corporate action has gone unapplied, correctly returns
 * `ok: false` when it cannot reach it, `book-marks.ts` carries that out as
 * `registryOk` -- and NOTHING READ IT. The file said so itself: "Nothing
 * consumes it yet."
 *
 * So the chain completed and the result was nothing. ROKU was acquired by Fox
 * on 2026-11-06, Tesseract still prices it at an undated $68.50 against a
 * real terminal value of $160.52, and this is the exact mechanism built to
 * catch that. It caught nothing, because a boolean no screen reads is not a
 * safeguard.
 *
 * This module is the missing link: it turns `Book` plus `registryOk` into a
 * status a surface can render, and it is deliberately the ONLY place that
 * decides what the three states mean.
 *
 * ── The three states, and why "unknown" is its own state ─────────────────
 *
 *   verified    the registry answered and nothing is outstanding
 *   unverified  the registry did NOT answer, so nothing it would have said
 *               is known
 *   affected    the registry answered and named at least one holding
 *
 * `unverified` exists as a separate state because collapsing it into
 * `verified` is the precise mistake that let ROKU through. A failed read
 * produces an empty set of affected symbols, and an empty set looks exactly
 * like good news. **Unknown must never render as clear.**
 *
 * ── Why `affected` outranks `unverified` ─────────────────────────────────
 *
 * A named problem is more actionable than an unnamed one. If the registry
 * answered for some assets and failed for others, the caller still gets
 * `ok: false` (see `fetchUnappliedEvents`: a partial answer is the one thing
 * it refuses to invent), but any symbol it DID name is still a real finding
 * and worth showing.
 *
 * ── The part that is easy to get wrong ───────────────────────────────────
 *
 * When the authority refuses to value an affected position, that line's
 * `marketValue` is 0 and it drops out of `totalValue`. So the book total is
 * UNDERSTATED, and because every `weightPct` is a share of that total, every
 * weight in the book is OVERSTATED -- including the weights of positions
 * that are not affected at all.
 *
 * That is why `sizingBlocked` is a property of the BOOK and not of the
 * affected row. Sizing an unaffected position against a corrupted
 * denominator is still wrong sizing. Marking only the affected row would
 * leave a surface free to size confidently off a total it should not trust.
 *
 * ── What this module will not do ─────────────────────────────────────────
 *
 * It does not estimate the missing value. The affected holding's worth is
 * UNKNOWN, not zero, and `unknownValue` says `'unknown'` rather than
 * carrying a number. Inventing a figure here would be a derived number with
 * no provenance path, which is the thing `CLAUDE.md` forbids outright.
 *
 * It also does not exclude anything. The affected holdings are named so a
 * surface can show them; whether they are shown is the surface's business.
 */

import type { Book } from './holdings'

export type ValuationReliabilityLevel = 'verified' | 'unverified' | 'affected'

export interface ValuationReliability {
  level: ValuationReliabilityLevel

  /** Whether the registry answered at all. `false` means nothing is known. */
  registryOk: boolean

  /**
   * Symbols the registry NAMED as carrying a verified unapplied action.
   *
   * Sorted, so a rendered list is stable between renders and two reads of
   * the same book cannot produce two different orders.
   */
  affectedSymbols: readonly string[]
  /** The same holdings by asset id, for a row lookup that has no symbol. */
  affectedAssetIds: readonly string[]

  /**
   * Non-cash lines the authority would not price, for ANY reason.
   *
   * A superset of the affected lines: a line can also be unpriced because
   * nothing could say what it was worth. Carried separately so a surface can
   * tell "we refused this on evidence" from "we had no mark".
   */
  unpricedCount: number

  /**
   * True when `totalValue` is missing at least one holding's worth, so the
   * figure is a partial sum rather than the book.
   */
  totalIsProvisional: boolean

  /**
   * The value that could not be established. Never a number.
   *
   * `'unknown'` when at least one holding was refused a valuation, `'none'`
   * when every holding was valued. A caller that wants to print something
   * must print the word, not a figure.
   */
  unknownValue: 'unknown' | 'none'

  /**
   * Whether sizing off this book may be presented as VERIFIED.
   *
   * False in both `unverified` and `affected`. In `unverified` nothing is
   * wrong that we know of, but nothing is confirmed either, and a sizing
   * surface that says "verified" on an unconfirmed basis is making a claim
   * the data does not support.
   */
  sizingVerified: boolean

  /**
   * Whether a surface must REFUSE to present sizing off this book as
   * actionable.
   *
   * True only in `affected`, and true for the whole book rather than the
   * named rows, because the denominator every weight divides by is itself
   * understated. See the module header.
   */
  sizingBlocked: boolean

  /** A short chip label, or null when nothing is wrong. No em dashes. */
  chip: string | null
  /** One sentence for a tooltip, or null when nothing is wrong. */
  note: string | null
}

const VERIFIED: ValuationReliability = {
  level: 'verified',
  registryOk: true,
  affectedSymbols: [],
  affectedAssetIds: [],
  unpricedCount: 0,
  totalIsProvisional: false,
  unknownValue: 'none',
  sizingVerified: true,
  sizingBlocked: false,
  chip: null,
  note: null,
}

export interface ReliabilityInputs {
  /** The priced book. Null when the caller has not built one yet. */
  book: Book | null | undefined
  /**
   * Whether the corporate-action registry answered.
   *
   * Required rather than defaulted, because a default of `true` here would
   * reproduce the original defect in a single keystroke: a caller that
   * forgot to pass it would silently report `verified`.
   */
  registryOk: boolean
}

/**
 * A plural-aware holdings phrase, so a tooltip does not read "1 holdings".
 */
function holdings(n: number): string {
  return n === 1 ? '1 holding' : `${n} holdings`
}

/**
 * Derive the reliability of a book's valuation.
 *
 * Pure and synchronous. It reads only what `buildBook` already resolved plus
 * the one flag that says whether the registry was reachable.
 */
export function assessValuationReliability(
  inputs: ReliabilityInputs,
): ValuationReliability {
  const { book, registryOk } = inputs

  /*
   * No book is not the same as a clean book, but it is also not a finding:
   * there is nothing to be unreliable about yet. The `verified` shape is
   * returned so a surface renders nothing, and `registryOk` is carried
   * through truthfully so a caller cannot read this as a registry success.
   */
  if (!book) return { ...VERIFIED, registryOk }

  /*
   * The affected lines are those the basis gate refused on registry
   * evidence. `basisCode` is the gate's own machine-readable reason, so this
   * does not re-derive the judgement or guess from `priced` alone: a line can
   * be unpriced for reasons that have nothing to do with a corporate action.
   */
  const affectedSymbols: string[] = []
  const affectedAssetIds: string[] = []
  for (const p of book.positions) {
    if (p.basisCode !== 'unapplied_corporate_action') continue
    affectedAssetIds.push(p.assetId)
    if (p.symbol) affectedSymbols.push(p.symbol)
  }
  affectedSymbols.sort()
  affectedAssetIds.sort()

  const unpricedCount = book.unpricedCount
  const incomplete = !book.valuationComplete

  if (affectedSymbols.length > 0 || affectedAssetIds.length > 0) {
    const named = affectedSymbols.length > 0
      ? affectedSymbols.join(', ')
      : holdings(affectedAssetIds.length)
    return {
      level: 'affected',
      registryOk,
      affectedSymbols,
      affectedAssetIds,
      unpricedCount,
      // An affected line is refused a valuation, so the total is short by
      // whatever that line is worth. True regardless of `valuationComplete`,
      // which would also be false here, because this is the reason WHY.
      totalIsProvisional: true,
      unknownValue: 'unknown',
      sizingVerified: false,
      sizingBlocked: true,
      chip: 'Corporate action',
      note:
        `A verified corporate action has not been applied to ${named}. ` +
        'That holding is not valued here, so this total is provisional and ' +
        'every weight in the book is a share of a partial sum.',
    }
  }

  if (!registryOk) {
    return {
      level: 'unverified',
      registryOk: false,
      affectedSymbols: [],
      affectedAssetIds: [],
      unpricedCount,
      /*
       * NOT provisional on the registry's account. A failed registry read
       * changes no number: every line was valued exactly as it would have
       * been. What is missing is the confirmation that no corporate action
       * invalidates them. The total still carries `valuationComplete`'s
       * verdict, so an unpriced line is reported either way.
       */
      totalIsProvisional: incomplete,
      unknownValue: incomplete ? 'unknown' : 'none',
      sizingVerified: false,
      sizingBlocked: false,
      chip: 'Unverified',
      note:
        'Corporate action verification is unavailable, so this valuation ' +
        'could not be checked against the registry. No problem is known. ' +
        'Nothing is confirmed either.',
    }
  }

  if (incomplete) {
    return {
      level: 'verified',
      registryOk: true,
      affectedSymbols: [],
      affectedAssetIds: [],
      unpricedCount,
      totalIsProvisional: true,
      unknownValue: 'unknown',
      /*
       * The registry is clean, so no corporate action is in the way. But the
       * book total is still a partial sum, and sizing against a partial
       * denominator is the `weightPct` problem in the module header by a
       * different route. Not BLOCKED, because nothing is proven wrong.
       */
      sizingVerified: false,
      sizingBlocked: false,
      chip: `${unpricedCount} unpriced`,
      note:
        `${holdings(unpricedCount)} could not be valued, so this total is ` +
        'a partial sum and every weight is a share of it.',
    }
  }

  return { ...VERIFIED, registryOk: true, unpricedCount: 0 }
}

/**
 * Whether a row should carry the affected marker.
 *
 * A helper rather than a `includes` at each call site, because the symbol
 * comparison has to be the same one `assessValuationReliability` made. A
 * surface comparing case-insensitively while the model compared exactly is
 * how a marker goes missing on one screen and not another.
 */
export function isAffectedRow(
  reliability: ValuationReliability,
  row: { assetId?: string | null; symbol?: string | null },
): boolean {
  if (reliability.level !== 'affected') return false
  if (row.assetId && reliability.affectedAssetIds.includes(row.assetId)) return true
  return !!row.symbol && reliability.affectedSymbols.includes(row.symbol)
}
