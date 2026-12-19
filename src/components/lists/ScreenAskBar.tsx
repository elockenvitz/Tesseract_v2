/*
 * Natural-language screening, inside the screening workflow.
 *
 * ── Why it sits here and not in the chat pane ────────────────────────────
 *
 * A screen built in a chat window is a screen the reader has to carry back
 * by hand. This is one line above the criteria builder: the sentence goes
 * in, the proposed CONDITIONS appear in the same vocabulary the manual
 * builder uses, and approving them writes to the same `ScreenCriteria`
 * tree. There is no second definition and no AI-only screen.
 *
 * ── Nothing is applied without a decision ────────────────────────────────
 *
 * The proposal is shown as a list of conditions with the field, the
 * operator and the value spelled out, plus anything ACT AI could not
 * express. The reader approves, or rejects. After approving, Undo puts the
 * previous criteria back — the screen before the proposal, not an
 * approximation of it.
 *
 * ── What it refuses ──────────────────────────────────────────────────────
 *
 * Everything `validateProposal` refuses: unknown fields, unpopulated
 * fields, unsupported operators, bad values, references to conditions that
 * do not exist, oversized proposals, and any answer whose request id,
 * screen revision, organisation or workspace does not match the one this
 * component is looking at. Those are reported, never silently dropped — a
 * screen quietly missing a condition is the failure this whole lane exists
 * to prevent.
 */

import { useCallback, useState } from 'react'
import { Sparkles, X, Check, Undo2, AlertTriangle, Loader2 } from 'lucide-react'
import clsx from 'clsx'
import { useScreenProposal, type ScreenProposalResult } from '../../hooks/lists/useScreenProposal'
import {
  applyProposal, describeChange, type ProposedChange,
} from '../../lib/lists/screen-ai-proposal'
import { emptyScreenCriteria, type ScreenCriteria } from '../../lib/lists/screen-types'

interface ScreenAskBarProps {
  criteria: ScreenCriteria | null
  onApply: (next: ScreenCriteria | null) => void
  organizationId: string | null
  workspaceId: string | null
  /** Bumped on every criteria change, so a late answer is detectable. */
  revision: number
}

export function ScreenAskBar({
  criteria, onApply, organizationId, workspaceId, revision,
}: ScreenAskBarProps) {
  const [text, setText] = useState('')
  const [proposal, setProposal] = useState<ScreenProposalResult | null>(null)
  /* The criteria as they were before an approval, for Undo. */
  const [undoTo, setUndoTo] = useState<{ criteria: ScreenCriteria | null } | null>(null)
  const ask = useScreenProposal()

  const submit = useCallback(() => {
    if (!text.trim() || ask.isPending) return
    setUndoTo(null)
    ask.mutate(
      { request: text, criteria, revision, organizationId, workspaceId },
      { onSuccess: (result) => setProposal(result) },
    )
  }, [text, criteria, revision, organizationId, workspaceId, ask])

  const approve = useCallback((changes: ProposedChange[]) => {
    /* Remember what to go back to BEFORE changing anything. */
    setUndoTo({ criteria })
    const base = criteria ?? emptyScreenCriteria()
    const next = applyProposal(base, changes)
    onApply(next.rules.length === 0 ? null : next)
    setProposal(null)
    setText('')
  }, [criteria, onApply])

  const undo = useCallback(() => {
    if (!undoTo) return
    onApply(undoTo.criteria)
    setUndoTo(null)
  }, [undoTo, onApply])

  const refusal = proposal?.refused
  const accepted = proposal?.accepted ?? []
  const rejected = proposal?.rejected ?? []

  return (
    <div className="py-1.5">
      <div className="flex items-center gap-2">
        <Sparkles className="h-3.5 w-3.5 flex-shrink-0 text-[#2449a9] dark:text-blue-300" aria-hidden />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') submit() }}
          placeholder={
            criteria && criteria.rules.length > 0
              ? 'Refine this screen — e.g. “only healthcare, and drop the upside floor”'
              : 'Describe a screen — e.g. “US technology names with over 20% base-case upside”'
          }
          aria-label="Describe a screen in your own words"
          className="min-w-0 flex-1 rounded-md border border-gray-200 bg-gray-50/50 px-2.5 py-1.5 text-[12.5px] focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 dark:border-gray-700 dark:bg-gray-900"
        />
        <button
          type="button"
          onClick={submit}
          disabled={!text.trim() || ask.isPending}
          className="flex-shrink-0 rounded-md bg-[#2449a9] px-2.5 py-1.5 text-[12px] font-medium text-white disabled:opacity-40"
        >
          {ask.isPending ? (
            <span className="flex items-center gap-1.5">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              Reading
            </span>
          ) : 'Propose'}
        </button>
        {undoTo && (
          <button
            type="button"
            onClick={undo}
            title="Put the previous criteria back"
            className="flex flex-shrink-0 items-center gap-1 rounded-md border border-gray-200 px-2 py-1.5 text-[12px] text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300"
          >
            <Undo2 className="h-3 w-3" aria-hidden />
            Undo
          </button>
        )}
      </div>

      {ask.isError && (
        <p className="mt-1.5 text-[11.5px] text-red-600 dark:text-red-400">
          {ask.error.message}
        </p>
      )}

      {proposal && (
        <div className="mt-2 rounded-md border border-blue-100 bg-blue-50/60 p-2.5 dark:border-blue-900/50 dark:bg-blue-950/20">
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 text-[12px] leading-snug text-gray-700 dark:text-gray-200">
              {proposal.prose || 'ACT AI proposed the following conditions.'}
            </p>
            <button
              type="button"
              onClick={() => setProposal(null)}
              aria-label="Reject this proposal"
              title="Reject this proposal"
              className="flex-shrink-0 rounded p-0.5 text-gray-400 hover:bg-white/60 hover:text-gray-700 dark:hover:bg-white/10"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {refusal && (
            <p className="mt-2 flex items-start gap-1.5 text-[11.5px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-px h-3 w-3 flex-shrink-0" aria-hidden />
              {refusal.message}
            </p>
          )}

          {accepted.length > 0 && (
            <>
              <p className="mt-2 text-[10.5px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                Proposed conditions
              </p>
              <ul className="mt-1 space-y-0.5">
                {accepted.map((change, i) => (
                  <li
                    key={i}
                    className="text-[12px] tabular-nums text-gray-800 dark:text-gray-100"
                  >
                    {/* Field, operator and value spelled out: the reader is
                        approving something they can read, not a summary. */}
                    {describeChange(change)}
                  </li>
                ))}
              </ul>
            </>
          )}

          {rejected.length > 0 && (
            <>
              <p className="mt-2 text-[10.5px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                Not applied
              </p>
              <ul className="mt-1 space-y-0.5">
                {rejected.map((r, i) => (
                  <li key={i} className="text-[11.5px] text-amber-800 dark:text-amber-200">
                    {r.message}
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => approve(accepted)}
              disabled={accepted.length === 0}
              className={clsx(
                'flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px] font-medium',
                accepted.length === 0
                  ? 'cursor-not-allowed bg-gray-200 text-gray-400 dark:bg-gray-800 dark:text-gray-600'
                  : 'bg-[#2449a9] text-white',
              )}
            >
              <Check className="h-3 w-3" aria-hidden />
              {/* Named for what it does to the screen, not "OK". */}
              Apply {accepted.length} condition{accepted.length === 1 ? '' : 's'}
            </button>
            <button
              type="button"
              onClick={() => setProposal(null)}
              className="rounded-md border border-gray-200 px-2.5 py-1 text-[12px] text-gray-600 hover:bg-white/60 dark:border-gray-700 dark:text-gray-300"
            >
              Reject
            </button>
            {/*
              * Editing is the criteria builder below, deliberately — the
              * reader edits an AI-proposed condition with the same control
              * they edit a hand-built one, because after Apply there is no
              * difference between them.
              */}
            <span className="text-[11px] text-gray-500 dark:text-gray-400">
              Apply, then edit any condition in the builder below.
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

export default ScreenAskBar
