/**
 * The row at the bottom of an asset typeahead that found nothing.
 *
 * ── What it replaces ──────────────────────────────────────────────────────
 *
 * Nothing. Typing a ticker Tesseract does not hold rendered no dropdown at
 * all: the list is `{results.length > 0 && <div>...}`, so an empty result is
 * an empty screen. A real user tried to raise a Trade Idea on ANT, got that
 * silence, and could not proceed, because the field is the only way to set
 * `asset_id`.
 *
 * ── Why it is one component used by every surface ─────────────────────────
 *
 * Six typeaheads read `assets` and stop there. Putting the discovery path in
 * one component means the Trade Idea modal, the quick capture and its two
 * pair legs behave identically, and Lists, Coverage and Notes can adopt it by
 * rendering one element. The decision about WHAT to offer is in
 * `lib/asset-discovery/subject-input`, which is pure and tested; this file
 * only renders the decision and calls the mutation.
 *
 * ── The entered idea survives ─────────────────────────────────────────────
 *
 * It renders INSIDE the form it belongs to, mounted under the search field,
 * and never navigates. No route change, no modal swap, no remount of the
 * parent: the rationale, the direction, the context tags and the portfolio
 * selection are all still in the parent's state when the asset is chosen. The
 * `type="button"` on every control here is load-bearing -- a bare `<button>`
 * inside a form submits it, which would post a half-filled idea.
 */
import React, { useState } from 'react'
import { AlertTriangle, Loader2, Plus, Search } from 'lucide-react'
import { clsx } from 'clsx'
import {
  discoveryOffer,
  checkSubjectDraft,
  REFUSAL_COPY,
} from '../../lib/asset-discovery/subject-input'
import {
  useRegisterResearchSubject,
  lookupProvider,
  draftFromProvider,
  SubjectDraftError,
  type RegisteredSubject,
} from '../../hooks/useRegisterResearchSubject'
import type { ReferenceRecord } from '../../lib/market-data/contracts'

export interface AddMissingSecurityProps {
  /** What the user typed into the asset field. */
  query: string
  /** How many rows the local search returned. */
  localCount: number
  /** True while the local search is in flight. */
  isSearching: boolean
  /** Called with the registered asset, so the parent can select it. */
  onRegistered: (subject: RegisteredSubject, companyName: string) => void
}

type Phase =
  | { step: 'idle' }
  | { step: 'looking' }
  | { step: 'candidates'; records: ReferenceRecord[] }
  | { step: 'manual' }

const ROW =
  'w-full text-left px-3 py-2 text-sm flex items-start gap-2 hover:bg-gray-50 dark:hover:bg-gray-700/50'

export function AddMissingSecurity({
  query, localCount, isSearching, onRegistered,
}: AddMissingSecurityProps) {
  const offer = discoveryOffer({ query, localCount, isSearching })
  const [phase, setPhase] = useState<Phase>({ step: 'idle' })
  const [name, setName] = useState('')
  const [exchange, setExchange] = useState('')
  const [error, setError] = useState<string | null>(null)
  const register = useRegisterResearchSubject()

  // Nothing to say while local rows answered, or while they are still coming.
  if (!offer || offer.kind === 'local_results') return null

  if (offer.kind === 'no_match') {
    return (
      <div className="px-3 py-2 text-sm text-gray-500 dark:text-gray-400">
        No security matches "{offer.query}". Search by ticker to add one.
      </div>
    )
  }

  const symbol = offer.symbol

  const fail = (err: unknown) => {
    setError(err instanceof SubjectDraftError
      ? err.message
      : 'The security could not be added. Try again.')
  }

  const commit = async (
    draft: Parameters<typeof checkSubjectDraft>[0],
    companyName: string,
  ) => {
    setError(null)
    try {
      const subject = await register.mutateAsync(draft)
      onRegistered(subject, companyName)
    } catch (err) {
      fail(err)
    }
  }

  const startLookup = async () => {
    setError(null)
    setPhase({ step: 'looking' })
    const res = await lookupProvider(symbol)
    if (res.kind === 'candidates') {
      setPhase({ step: 'candidates', records: res.records })
      return
    }
    /*
     * `unavailable` and `none` both land on the manual form, and that is
     * deliberate. An unentitled seat is the COMMON case -- the EODHD
     * allowlist is per user -- and telling that user "market data is not
     * available" where they asked to add a security would read as a refusal
     * of the thing they asked for. They can still record the security; it is
     * marked provisional until something verifies it.
     */
    setName('')
    setExchange('')
    setPhase({ step: 'manual' })
  }

  const submitManual = () => {
    const checked = checkSubjectDraft({ symbol, companyName: name, exchange })
    if (!checked.ok) {
      setError(REFUSAL_COPY[checked.reason])
      return
    }
    void commit({ symbol, companyName: name, exchange }, name.trim())
  }

  return (
    <div className="border-t border-gray-200 dark:border-gray-700">
      {phase.step === 'idle' && (
        <button
          type="button"
          onClick={startLookup}
          className={clsx(ROW, 'text-primary-700 dark:text-primary-300')}
        >
          <Plus className="h-4 w-4 mt-0.5 flex-shrink-0" />
          <span className="min-w-0">
            <span className="font-medium">Add {symbol}</span>
            <span className="block text-xs text-gray-500 dark:text-gray-400">
              Not in Tesseract yet. Look it up and add it.
            </span>
          </span>
        </button>
      )}

      {phase.step === 'looking' && (
        <div className="px-3 py-2 text-sm text-gray-500 flex items-center gap-2 dark:text-gray-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          Looking up {symbol}
        </div>
      )}

      {phase.step === 'candidates' && (
        <div>
          <div className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
            Select the security
          </div>
          {phase.records.map(record => {
            const draft = draftFromProvider(record)
            const label = record.exchangeLabel ?? record.mic ?? 'unknown venue'
            return (
              <button
                key={`${record.symbol}-${label}`}
                type="button"
                disabled={!draft || register.isPending}
                onClick={() => draft && void commit({ ...draft }, draft.companyName)}
                className={clsx(ROW, !draft && 'opacity-50 cursor-not-allowed')}
              >
                <Search className="h-4 w-4 mt-0.5 flex-shrink-0 text-gray-400" />
                <span className="min-w-0">
                  <span className="font-medium text-gray-900 dark:text-white">
                    {String(record.symbol).split('.')[0]}
                  </span>
                  <span className="ml-2 text-gray-500 dark:text-gray-400">{record.name}</span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400">
                    {label}
                    {record.currency ? ` · ${record.currency}` : ''}
                  </span>
                </span>
              </button>
            )
          })}
          <button
            type="button"
            onClick={() => { setName(''); setExchange(''); setPhase({ step: 'manual' }) }}
            className={clsx(ROW, 'text-gray-600 dark:text-gray-300')}
          >
            <span className="text-xs">None of these. Enter it myself.</span>
          </button>
        </div>
      )}

      {phase.step === 'manual' && (
        <div className="px-3 py-2 space-y-2">
          <div className="text-xs text-gray-600 dark:text-gray-400">
            Add <span className="font-medium text-gray-900 dark:text-white">{symbol}</span> as
            a provisional security. It carries no price or classification until
            something verifies it.
          </div>
          <input
            type="text"
            autoFocus
            value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => {
              /* Enter must not reach the parent form, which would submit a
                 trade idea with no asset selected yet. */
              if (e.key === 'Enter') { e.preventDefault(); submitManual() }
            }}
            placeholder="Security name, such as Anthropic, PBC"
            className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded focus:outline-none focus:ring-2 focus:ring-primary-500 dark:border-gray-700 dark:bg-gray-800"
          />
          <input
            type="text"
            value={exchange}
            onChange={e => setExchange(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitManual() } }}
            placeholder="Exchange (optional), such as NASDAQ"
            className="w-full px-2 py-1.5 text-sm border border-gray-200 rounded focus:outline-none focus:ring-2 focus:ring-primary-500 dark:border-gray-700 dark:bg-gray-800"
          />
          <button
            type="button"
            disabled={register.isPending}
            onClick={submitManual}
            className="w-full px-2 py-1.5 text-sm font-medium rounded bg-primary-600 text-white disabled:opacity-50"
          >
            {register.isPending ? 'Adding...' : `Add ${symbol}`}
          </button>
        </div>
      )}

      {error && (
        <div className="px-3 pb-2 text-xs text-red-600 flex items-start gap-1.5 dark:text-red-400">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
    </div>
  )
}

export default AddMissingSecurity
