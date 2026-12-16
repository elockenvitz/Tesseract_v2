/**
 * Put a security the local universe does not hold into it, from the browser.
 *
 * ── Order of operations ───────────────────────────────────────────────────
 *
 *   1. check the draft locally, so an impossible one costs no round trip
 *   2. try the provider, through the entitlement gate that already exists
 *   3. register: verified when the provider vouched, provisional otherwise
 *   4. invalidate every asset search, so the new row appears in the dropdown
 *      the user is still looking at
 *
 * Step 2 is `eodhdResolve`, unchanged -- the `resolve` operation on
 * `eodhd-market-data` already searches the provider's symbol list, already
 * returns `ReferenceRecord[]`, and already refuses an unentitled seat with a
 * 403 that `eodhd-client` maps to `not_supported`. No new provider, no new
 * operation, no new spending: an unentitled caller costs zero provider
 * requests, which is the whole point of the ordering in that function.
 *
 * EODHD entitlement is per USER, from a function-secret allowlist, so most
 * seats will NOT reach a provider. That is why the provisional path is the
 * real one and the verified path is the bonus, rather than the other way
 * round. A missing provider must never block capturing an idea.
 *
 * ── What is never written ─────────────────────────────────────────────────
 *
 * No price, no market cap, no sector, no industry, no country, and no
 * classification the provider did not state. The server refuses to record a
 * provider name the caller merely claims, so a row registered without
 * provider confirmation is `user_provisional` whatever this client sends.
 *
 * ── RLS posture ───────────────────────────────────────────────────────────
 *
 * Unchanged. The write goes through `register_research_subject`, a
 * SECURITY DEFINER function granted to `authenticated` only, which derives
 * the caller from `auth.uid()` and their org from `current_org_id()` and
 * takes neither from this client. `assets` itself is global reference data,
 * the documented exception in CLAUDE.md §5, and its policies are not touched.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { eodhdResolve } from '../lib/market-data/eodhd-client'
import {
  checkSubjectDraft,
  REFUSAL_COPY,
  type SubjectDraft,
} from '../lib/asset-discovery/subject-input'
import type { ReferenceRecord } from '../lib/market-data/contracts'

export interface RegisteredSubject {
  assetId: string
  symbol: string
  /** False when the symbol already existed, which is a success, not an error. */
  created: boolean
  /** True when no provider vouched for the row. */
  provisional: boolean
  /**
   * Set when the ticker is already held by a different venue. The asset id is
   * still usable -- it is the row that exists -- but the caller must show
   * this, because the user asked for a security that is NOT that row.
   */
  conflict: string | null
}

/**
 * Candidates for a query, from the provider, or a reason there are none.
 *
 * `unavailable` is not an error to show as a failure. It is the ordinary case
 * for a seat without a market-data entitlement, and the caller's next move is
 * the provisional path, not a retry.
 */
export type ProviderLookup =
  | { kind: 'candidates'; records: ReferenceRecord[] }
  | { kind: 'none' }
  | { kind: 'unavailable' }

export async function lookupProvider(query: string): Promise<ProviderLookup> {
  const res = await eodhdResolve(query, 8).catch(() => null)
  if (!res || !res.ok) return { kind: 'unavailable' }
  const records = (res.data ?? []).filter(r => !!r?.symbol)
  return records.length > 0 ? { kind: 'candidates', records } : { kind: 'none' }
}

/**
 * A provider record, as a draft.
 *
 * The symbol is stripped of its venue suffix. `assets.symbol` holds bare
 * tickers in this corpus -- `NVDA`, not `NVDA.US` -- and registering
 * `ANT.US` beside a later `ANT` would be the duplicate the unique index was
 * supposed to prevent, since the index sees two different strings.
 */
export function draftFromProvider(record: ReferenceRecord): SubjectDraft | null {
  const bare = String(record.symbol ?? '').split('.')[0]
  const checked = checkSubjectDraft({
    symbol: bare,
    companyName: record.name ?? bare,
    exchange: record.exchangeLabel ?? record.mic ?? null,
    assetType: (record as { assetType?: string }).assetType ?? null,
    currency: record.currency ?? null,
    mic: record.mic ?? null,
    isin: (record as { isin?: string }).isin ?? null,
    /* The provider's own name, and only because a provider answered. The
       server re-checks this against its own allowlist of provider names. */
    identitySource: 'eodhd',
  })
  return checked.ok ? checked.draft : null
}

export class SubjectDraftError extends Error {}

export async function registerResearchSubject(
  input: Parameters<typeof checkSubjectDraft>[0],
): Promise<RegisteredSubject> {
  const checked = checkSubjectDraft(input)
  if (!checked.ok) throw new SubjectDraftError(REFUSAL_COPY[checked.reason])
  const d = checked.draft

  /*
   * Cast, because `database.ts` does not know this function.
   *
   * The generated types are regenerated from a live database, and this
   * function does not exist in one until its migration is applied -- so on
   * the branch that ADDS it, `rpc()` narrows its args parameter to
   * `undefined` and every argument is a type error. Regenerating the types
   * before the migration lands is not possible, and widening them by hand
   * would put a hand-written entry into a generated file.
   *
   * The cast costs nothing real here: project memory already records that
   * `database.ts` is inert for the data path, so no Supabase call in this
   * product is type-checked against the schema anyway. The actual contract
   * for these arguments is enforced in two places that ARE checked -- the
   * function's own validation, and `checkSubjectDraft`, which a drift test
   * pins to the migration file.
   *
   * Remove this once the migration is applied and the types are regenerated.
   *
   * `.bind(supabase)` is NOT optional, and leaving it off is how this shipped
   * broken. `rpc` is a METHOD: detaching it loses `this`, the client throws a
   * TypeError before any request is built, and the UI reports "the security
   * could not be added" having never spoken to the server. Verified from the
   * live PM seat -- zero requests to /rest/v1/rpc/register_research_subject in
   * the network log while the form showed a failure.
   *
   * The tests could not see it: the mock was `{ rpc: (...a) => fn(...a) }`, an
   * arrow function that ignores `this`, so a detached call worked in the test
   * and only in the test. The mock is now a real method that throws when it is
   * called detached.
   */
  const rpc = supabase.rpc.bind(supabase) as unknown as (
    fn: 'register_research_subject',
    args: Record<string, string | null>,
  ) => Promise<{ data: unknown; error: { message?: string; hint?: string } | null }>

  /*
   * `?? null` on every optional, rather than letting `undefined` through.
   *
   * An `undefined` value is dropped from the JSON body, so the argument is
   * omitted and PostgREST falls back to the function's own DEFAULT. That
   * happens to be NULL today, which makes this look like a no-op -- but it
   * means the request body silently depends on a SQL default, and a future
   * change to that default would alter what this call sends without
   * touching this file. Sending the null explicitly keeps the contract here.
   */
  const { data, error } = await rpc('register_research_subject', {
    p_symbol: d.symbol,
    p_company_name: d.companyName,
    p_exchange: d.exchange ?? null,
    p_asset_type: d.assetType ?? null,
    p_currency: d.currency ?? null,
    p_mic: d.mic ?? null,
    p_isin: d.isin ?? null,
    p_identity_source: d.identitySource ?? null,
  })

  if (error) {
    /*
     * The function raises named exceptions. Surfacing the name rather than
     * Postgres's wording is what lets the UI say "ten in a day is the limit"
     * instead of "P0001".
     */
    const raw = `${error.message ?? ''} ${(error as { hint?: string }).hint ?? ''}`
    if (/rate_limited/.test(raw)) {
      throw new SubjectDraftError('Ten new securities in 24 hours is the limit. Ask an administrator to add more.')
    }
    if (/no_active_organization/.test(raw)) {
      throw new SubjectDraftError('Select an organization before adding a security.')
    }
    if (/not_authenticated/.test(raw)) {
      throw new SubjectDraftError('Sign in again to add a security.')
    }
    throw error
  }

  const row = (Array.isArray(data) ? data[0] : data) as {
    asset_id?: string
    symbol?: string
    created?: boolean
    provisional?: boolean
    conflict?: string | null
  } | null

  if (!row?.asset_id) {
    throw new SubjectDraftError('The security could not be registered. Try again.')
  }

  return {
    assetId: row.asset_id,
    symbol: row.symbol ?? d.symbol,
    created: row.created === true,
    provisional: row.provisional === true,
    conflict: row.conflict ?? null,
  }
}

/**
 * The mutation, with the cache invalidation that makes the row show up.
 *
 * Every asset typeahead in this product keys its query on the search text, so
 * a newly registered symbol is absent from a cache entry the user is looking
 * at right now. Invalidating by prefix covers all of them -- the Trade Idea
 * modal (`assets-search`), the quick capture (`assets-search-quick`, `-long`,
 * `-short`) and the chart typeahead (`instrument-search`) -- without each
 * surface needing to know about this hook.
 */
export function useRegisterResearchSubject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: registerResearchSubject,
    onSuccess: () => {
      for (const key of [
        'assets-search', 'assets-search-quick', 'assets-search-long',
        'assets-search-short', 'instrument-search', 'asset-search',
      ]) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
    },
  })
}
