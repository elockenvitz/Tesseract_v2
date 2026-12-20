/**
 * What the PM is about to cause.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * Under the pilot execution contract, approving a recommendation moves the
 * modeled book immediately — there is no OMS, no broker confirmation, and
 * no queue in between. A one-click "Accept" that silently sells 2,110
 * shares is too light an action for that consequence.
 *
 * So the strip states the trade in the terms the PM is actually agreeing
 * to: the position now, the change, the position after, and the share
 * count. The share count matters most and was invisible before — the PM
 * approved a WEIGHT and only ever saw a weight, while the thing that moved
 * the book was a quantity nobody showed them.
 *
 * ── Same inputs as the commit ────────────────────────────────────────────
 *
 * The preview is computed from the identical basis and the identical
 * function the service uses. A preview that agreed with the PM's intent but
 * disagreed with the commit would be a subtler form of the defect this
 * change exists to remove.
 */
import { useMemo, useState } from 'react'
import { AlertTriangle, ArrowRight } from 'lucide-react'
import {
  basisFromBook,
  computeAcceptSizing,
  isRefusal,
  type FundingModel,
} from '../../lib/decisions/accept-sizing'
import type { CurrentBook } from '../../lib/holdings/portfolio-context'
import type { TradeAction } from '../../types/trading'

const fmtShares = (n: number) => Math.abs(Math.round(n)).toLocaleString()
const fmtPct = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? '—' : `${n.toFixed(2)}%`
/**
 * A share price, with cents.
 *
 * `fmtUsd` abbreviates and drops decimals below $1,000, which is right for
 * a notional and wrong for a price: it rendered $82.40 as "$82" and so
 * misstated the exact basis the trade was sized against. The PM is being
 * asked to accept a share count derived from this number.
 */
const fmtPrice = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? '—' : `$${n.toFixed(2)}`

const fmtUsd = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return '—'
  const a = Math.abs(n)
  if (a >= 1_000_000) return `$${(a / 1_000_000).toFixed(2)}M`
  if (a >= 1_000) return `$${(a / 1_000).toFixed(1)}K`
  return `$${a.toFixed(0)}`
}

export function ApproveExecutePreview({
  book, portfolioId, assetId, symbol, sizingInput, action, isModified, analystWeight,
  affectedSymbols, fundingModel,
}: {
  book: CurrentBook | undefined
  portfolioId: string | null | undefined
  assetId: string | null | undefined
  symbol: string | null
  sizingInput: string
  action: TradeAction
  isModified: boolean
  analystWeight: number | null
  /**
   * How this portfolio funds a purchase.
   *
   * A PROP for the same reason `affectedSymbols` is one -- this strip is
   * presentational and its suite renders it without a query client.
   *
   * It is here because it changes the SHARE COUNT shown, not a label. On a
   * book with no cash line a purchase grows the denominator the weight is
   * measured against, so `w*N/p` lands below target -- 458 shares below, on
   * the real Brightwater book. Without this prop the strip would promise a
   * number `execute_decision_trade` then refuses, which is precisely the
   * preview/commit divergence this strip exists to prevent.
   */
  fundingModel?: FundingModel
  /**
   * Symbols the corporate-action registry named, supplied by the caller that
   * already holds the book.
   *
   * A PROP rather than a fetch of its own, deliberately. This strip is
   * presentational and its suite renders it without a query client; adding a
   * `useQuery` here coupled it to the query infrastructure and broke twelve
   * existing tests, which was the design telling me where this belongs.
   *
   * Passing it also keeps the promise in this file's header: the preview and
   * the commit are computed from identical inputs, and the parent that reads
   * the book is the thing that can guarantee both see the same registry
   * answer.
   *
   * Omitted means the caller has no answer, which is NOT the same as a clean
   * one. See the comment at the `affectedSymbols` use below.
   */
  affectedSymbols?: ReadonlySet<string>
}) {
  /*
   * Whether a person has explicitly reviewed an UNVERIFIED valuation.
   *
   * Local and not persisted, deliberately. It is an acknowledgement of what
   * is on screen right now, so it must not survive a different request, a
   * different asset or a reload. A stored flag would become a standing
   * waiver, which is the opposite of an explicit review.
   */
  const [reviewed, setReviewed] = useState(false)

  const preview = useMemo(() => {
    const basis = basisFromBook(book as never, portfolioId, assetId, {
      /*
       * `ok` false when the caller has no answer, so the gate can tell
       * "nothing is known" from "nothing is outstanding" instead of reading
       * an empty set as a clean book.
       */
      ok: affectedSymbols != null,
      affectedSymbols: affectedSymbols ?? new Set<string>(),
    }, fundingModel)
    if (isRefusal(basis)) return { kind: 'unavailable' as const, reason: basis.reason }
    /*
     * `intent: 'commit'`, even though this is a preview.
     *
     * It previews a COMMITMENT. Claiming `simulate` would earn the softer
     * verdict and show a weight-based number the commit then refuses, which
     * is precisely the preview/commit divergence this strip exists to
     * prevent. A genuine what-if, like a Trade Lab simulation, passes
     * `simulate`; this does not.
     */
    const sized = computeAcceptSizing(basis, sizingInput, action, assetId!, {
      symbol,
      intent: 'commit',
      acknowledgedUnverified: reviewed,
    })
    if (!sized.ok) {
      return {
        kind: 'unavailable' as const,
        reason: sized.reason,
        // Only an unverified valuation can be cleared by a person looking at
        // it. Every other refusal here (no mark, not held, unparseable
        // sizing) is a fact a click cannot change, so no button is offered.
        reviewable: sized.gate?.requiresReview === true,
      }
    }
    return { kind: 'ok' as const, computed: sized.computed, basis, gate: sized.gate }
    // `fundingModel` is in the list because it ARRIVES LATE: the parent reads
    // it per portfolio, so the first render has `undefined` and the share
    // count would otherwise stay frozen on the cash-funded number after the
    // real treatment landed.
  }, [book, portfolioId, assetId, sizingInput, action, affectedSymbols, symbol, reviewed, fundingModel])

  if (preview.kind === 'unavailable') {
    return (
      <div className="flex items-start gap-1.5 rounded border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-500/10 px-2 py-1.5 mb-2">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px text-amber-600 dark:text-amber-400" />
        <div className="text-[11px] leading-snug text-amber-800 dark:text-amber-300">
          <span className="font-semibold">Share quantity not previewable.</span>{' '}
          {preview.reason}{' '}
          {/* Never imply the trade will execute anyway. */}
          Approving records the decision; execution only follows if it can be sized.
          {/*
            The review step, offered only where a person can actually settle
            the question.

            This is what keeps the gate from being an outage. The batched
            registry RPC is not deployed yet, so TODAY every weight-based
            commit lands here. Without this button the Decision Inbox would
            simply stop sizing trades, and a gate that stops all work gets
            removed rather than fixed.

            Acknowledging does not claim the book is clean. It records that a
            person saw "unverified" and chose to proceed, which is the
            difference between an accepted risk and an unnoticed one.
          */}
          {preview.reviewable && (
            <button
              type="button"
              onClick={() => setReviewed(true)}
              className="mt-1 block rounded border border-amber-400 dark:border-amber-500/50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-500/20"
            >
              I have reviewed this; size it anyway
            </button>
          )}
        </div>
      </div>
    )
  }

  const { computed, basis } = preview
  const deltaShares = Math.round(computed.delta_shares ?? 0)
  const targetShares = Math.round(computed.target_shares ?? basis.currentShares + deltaShares)
  const verb = deltaShares < 0 ? 'Sell' : 'Buy'

  return (
    <div className="rounded border border-green-200 dark:border-green-900/40 bg-white/70 dark:bg-gray-800/40 px-2 py-1.5 mb-2 space-y-1">
      {/* The concrete trade, stated first — it is the thing being approved. */}
      <div className="text-xs font-semibold text-gray-900 dark:text-white tabular-nums">
        {verb} {fmtShares(deltaShares)} {symbol ?? 'shares'}
        <span className="font-normal text-gray-500 dark:text-gray-400">
          {' '}· {fmtUsd(computed.notional_value)} @ {fmtPrice(basis.price)}
        </span>
      </div>

      <div className="flex items-center gap-1.5 text-[11px] tabular-nums text-gray-600 dark:text-gray-300">
        <span>{fmtShares(basis.currentShares)} sh · {fmtPct(basis.currentWeight)}</span>
        <ArrowRight className="h-3 w-3 text-gray-400" />
        <span className="font-semibold text-gray-900 dark:text-white">
          {fmtShares(targetShares)} sh · {fmtPct(computed.target_weight)}
        </span>
        <span className="text-gray-400">({fmtPct(computed.delta_weight)})</span>
      </div>

      {isModified && analystWeight != null && (
        <div className="text-[10px] text-amber-600 dark:text-amber-400">
          Modified from the analyst's {fmtPct(analystWeight)}.
        </div>
      )}

      {/*
        The gate allowed this but had something to say: a share-count commit
        against a book with an affected holding proceeds, and the portfolio
        metrics beside it are provisional. Shown WITH the numbers rather than
        instead of them, because the share count is correct and it is the
        surrounding weights that are not.

        The sentence comes from the gate, not from this component. One
        wording across every surface, so the same condition does not read as
        two different problems on two screens.
      */}
      {preview.gate.qualification && (
        <div className="text-[10px] leading-snug text-rose-600 dark:text-rose-400">
          {preview.gate.qualification}
        </div>
      )}

      {/*
        The pilot assumption, stated plainly. The PM is not being told a
        broker will fill this — they are being told Tesseract will act as
        though one did.
      */}
      <div className="text-[10px] leading-snug text-gray-500 dark:text-gray-400 border-t border-gray-200 dark:border-gray-700 pt-1">
        Approving updates Tesseract's modeled holdings immediately. The pilot
        assumes execution; there is no broker confirmation.
        {basis.asOf && <> Priced on the book of {basis.asOf}.</>}
      </div>
    </div>
  )
}
