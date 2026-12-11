/*
 * The bridge between the corporate action registry and the valuation
 * authority.
 *
 * ── What this is for ────────────────────────────────────────────────────────
 *
 * `markFor` in `src/lib/portfolio/holdings.ts` refuses to value a position
 * when a VERIFIED corporate action stands between its share count and its
 * price. It learns that through `BookMarks.unappliedEvents`, a set of trading
 * symbols. Until now every caller passed nothing, so the refusal could never
 * fire: the predicate existed and had no evidence to act on.
 *
 * This fetches that evidence. It is deliberately the only thing in the
 * codebase that may populate `unappliedEvents`, for the same reason
 * `markFor` is the only pricing authority: a second source would be a second
 * answer to "is this position valuable", and this product has already grown
 * five valuation engines that way.
 *
 * ── What it will NOT return ─────────────────────────────────────────────────
 *
 * A suspected anomaly. The RPC it calls filters to
 * `verification_status = 'verified'`, and a verified row is impossible
 * without an evidence reference (enforced by
 * `corporate_actions_verified_needs_evidence`). So nothing here can be
 * produced by price dispersion, which is the error this whole workstream
 * exists to correct: a carrying price that differs from today's close is a
 * gain or a loss, not an incompatibility.
 *
 * It also returns nothing for cash dividends, ticker changes or delistings.
 * Only `forward_split`, `reverse_split` and `stock_dividend` change a share
 * count, and only a changed share count can make a price and a quantity
 * describe different numbers of shares.
 *
 * ── Why an empty set is the correct failure mode ─────────────────────────────
 *
 * If the query fails, this returns an EMPTY set, which means "block nothing".
 * That is deliberate and it is the opposite of the usual fail-closed
 * instinct, so it needs justifying:
 *
 *   - A false EMPTY shows a market value that may be wrong by a split
 *     factor for the few positions with a genuine unapplied event. Today
 *     that is zero positions, because `corporate_actions` has no rows.
 *   - A false NON-EMPTY would refuse to value positions that are fine. On a
 *     transient network error that is every position in the book, which
 *     reads to a user as a total outage of the product's core number.
 *
 * The asymmetry is the argument, not a preference. `basisCompatibility` on
 * each position still records what was known, so a refusal is explicable and
 * an unknown is not silently presented as verified.
 *
 * RLS posture: reads only through `verified_unapplied_actions_for_asset`, a
 * SECURITY DEFINER function granted to `authenticated` and revoked from
 * `anon`. It reads global reference data plus the CALLING org's own
 * application rows, scoped inside the function by `current_org_id()`. No new
 * table is read directly and no policy is widened.
 */

import { supabase } from '../supabase'

/** One verified, effective, quantity-changing event awaiting application. */
export interface UnappliedEvent {
  corporateActionId: string
  actionType: 'forward_split' | 'reverse_split' | 'stock_dividend'
  effectiveDate: string
  /** Exact fraction. 25-for-1 is 25/1, never 25.0. */
  ratioNumerator: number | null
  ratioDenominator: number | null
}

export interface UnappliedEventsResult {
  /**
   * Trading symbols with at least one verified unapplied event.
   *
   * Keyed by SYMBOL rather than asset id because that is what
   * `BookMarks.unappliedEvents` is keyed by, which in turn is what
   * `markFor` has in hand when it decides.
   */
  symbols: ReadonlySet<string>
  /** The events themselves, by symbol, for explaining a refusal. */
  bySymbol: ReadonlyMap<string, readonly UnappliedEvent[]>
  /**
   * Whether the read actually succeeded.
   *
   * `symbols` is empty both when there is genuinely nothing to block and
   * when the query failed, and those are different facts. A caller that
   * wants to tell a user "no corporate action is outstanding" must check
   * this first -- the mistake the retrieval-result contract already caught
   * once, where `data || []` made a failed read look like an empty firm.
   */
  ok: boolean
}

const EMPTY: UnappliedEventsResult = {
  symbols: new Set(),
  bySymbol: new Map(),
  ok: true,
}

interface AssetRef {
  id: string
  /** The symbol `markFor` will look up. Caller resolves renames first. */
  symbol: string | null
}

/** One row of `verified_unapplied_actions_for_assets`'s result. */
interface VerifiedActionRow {
  /** Present on the batched function only; it is how a row finds its asset. */
  asset_id: string | null
  corporate_action_id: string | null
  action_type: string | null
  effective_date: string | null
  ratio_numerator: number | string | null
  ratio_denominator: number | string | null
}

/*
 * ── Why this cast exists, and why it is narrow ──────────────────────────────
 *
 * `src/lib/database.types.ts` is generated from the APPLIED production
 * schema, and it is STALE. Migration 20261207120000 was unapplied when this
 * comment was first written; it is applied now -- confirmed on 2026-12-11
 * against `supabase_migrations.schema_migrations`, and
 * `verified_unapplied_actions_for_asset` is present in `pg_proc` as a
 * SECURITY DEFINER function that `authenticated` may execute and `anon` may
 * not. What keeps the cast necessary is no longer the migration but the
 * generated file, which has not been regenerated since. Regenerating it is
 * its own change: `database.types.ts` is the single cause behind 425 TS2769s,
 * and refreshing it mid-stream would move that number without anyone having
 * decided to.
 *
 * `verified_unapplied_actions_for_assets` -- the batched form this file now
 * calls -- ships in 20261211190000 and is NOT applied. So the ordering
 * constraint is real again, for a different function. Without the cast the
 * typed client types this call's arguments as `undefined` and its result as
 * `never`:
 *
 *   TS2345: Argument of type '{ p_asset_id: string; }' is not assignable to
 *           parameter of type 'undefined'.
 *   TS2339: Property 'map' does not exist on type 'never'.
 *
 * That is a real ordering constraint, not a mistake to paper over: a typed
 * client cannot know a function that does not exist in the database it was
 * generated from. The options were to raise the repo type-error ceiling
 * (which `CLAUDE.md` names as the way that number reached five figures), to
 * regenerate types against an unapplied schema (which would make the
 * generated file disagree with production), or to state the contract locally
 * and narrowly.
 *
 * So this types ONE function by name, with its real row shape, instead of
 * reaching for `any`. Delete it and use the generated types once the
 * migration is applied and `database.types.ts` is regenerated.
 *
 * The cast is on the CLIENT, not on the method: `(supabase.rpc as T)(...)`
 * would call an unbound function and lose `this`.
 */
type RegistryRpc = {
  rpc(
    fn: 'verified_unapplied_actions_for_assets',
    args: { p_asset_ids: string[] },
  ): Promise<{
    data: VerifiedActionRow[] | null
    error: { message: string } | null
  }>
}
const registry = supabase as unknown as RegistryRpc

/**
 * Verified unapplied corporate actions for these listings, by symbol.
 *
 * ── This reverses a decision recorded here, and says why ──────────────────
 *
 * The previous version called the singular RPC once per asset, and argued for
 * it: "the function is per-asset because its org scoping lives inside it, and
 * a batched variant would have to take a caller-supplied array of ids, which
 * is the shape that invites passing another org's. Books are tens of
 * positions, not thousands."
 *
 * Both halves turned out not to hold.
 *
 * The authorization half does not survive inspection. The singular function
 * ALSO takes a caller-supplied id. Arity changes nothing about exposure: in
 * both forms the org comes from `current_org_id()` inside the function, and in
 * neither form can a caller name an organization. One caller-supplied id and
 * N caller-supplied ids have identical authorization properties, and the
 * batched function's `not exists` clause is pinned to the caller's own org in
 * exactly the same words.
 *
 * The cost half was measured against the wrong number. Books are not tens of
 * positions: the largest in production holds 149 symbols, and `buildBook` runs
 * on the dashboard, the asset page, the ideas feed, the decisions surface and
 * the portfolio tab. Per-asset meant up to 149 round trips per book build,
 * several books per screen, against a dashboard already recorded at 377
 * requests on first load. That is the cost that keeps a safeguard
 * disconnected, and it stayed disconnected -- this function had ZERO callers
 * until the registry lookup was wired into the shared marks path.
 *
 * One call for N assets. Rows carry `asset_id` so each finds its symbol.
 */
export async function fetchUnappliedEvents(
  assets: readonly AssetRef[],
): Promise<UnappliedEventsResult> {
  const byId = new Map<string, string>()
  for (const a of assets) {
    const symbol = (a.symbol ?? '').trim().toUpperCase()
    if (a.id && symbol) byId.set(a.id, symbol)
  }
  if (byId.size === 0) return EMPTY

  const symbols = new Set<string>()
  const bySymbol = new Map<string, UnappliedEvent[]>()
  let ok = true

  /*
   * ── Why this read is wrapped ──────────────────────────────────────────
   *
   * The branch below handles a RETURNED error. It did not handle a THROWN
   * one, and they are different failures: a transport error, an offline
   * client or a missing method rejects the promise rather than resolving
   * with `{ error }`.
   *
   * That became important the moment this function gained a caller on a
   * commit path. An exception propagated out of
   * `assertCorporateActionAllowsExecution` and surfaced as an opaque
   * TypeError, turning a corporate-action check into a broken Execute
   * button. A thrown failure now reads exactly like a returned one: the
   * registry did not answer, so NOTHING is known, and the caller decides
   * what that permits.
   *
   * Same class as the recorded `PostgrestBuilder` defect in this codebase,
   * where a missing rejection path cost a false 500 on holdings ingestion.
   */
  let data: VerifiedActionRow[] | null = null
  let error: { message: string } | null = null
  try {
    const res = await registry.rpc(
      'verified_unapplied_actions_for_assets',
      { p_asset_ids: Array.from(byId.keys()) },
    )
    data = res.data
    error = res.error
  } catch (e) {
    /*
     * The message is captured for the branch below, but note what this
     * catch actually buys: NOT the `ok: false`, which the `!Array.isArray`
     * guard further down would produce anyway from `data` still being null.
     * What it buys is that the exception does not escape this function.
     *
     * Worth stating because it is how the injection test has to be built. A
     * catch that swallowed the error silently still passed every assertion
     * here; only removing the catch, so the throw propagates, fails them.
     */
    error = { message: e instanceof Error ? e.message : String(e) }
  }

  if (error) {
    // Recorded, not thrown. See the header: a transient failure must not turn
    // into a book with no valuations in it.
    //
    // `ok: false` now covers EVERY asset, where before it covered only the
    // assets whose own call failed. That is the honest reading of one call:
    // when the authority cannot be reached, nothing it would have said is
    // known, and a partial answer is the one thing that must not be invented.
    return { symbols, bySymbol, ok: false }
  }

  if (!Array.isArray(data)) {
    // A non-array body is not an empty answer. `data || []` faking an empty
    // result is a recorded defect in this codebase, so it is refused here.
    return { symbols, bySymbol, ok: false }
  }

  for (const r of data) {
    const assetId = r.asset_id == null ? '' : String(r.asset_id)
    const symbol = byId.get(assetId)
    // A row whose asset_id matches nothing asked for is dropped rather than
    // guessed at. It cannot happen while the function filters on the same
    // array, and silence beats attributing an event to the wrong listing.
    if (!symbol) {
      ok = false
      continue
    }

    const event: UnappliedEvent = {
      corporateActionId: String(r.corporate_action_id ?? ''),
      actionType: r.action_type as UnappliedEvent['actionType'],
      effectiveDate: String(r.effective_date ?? ''),
      ratioNumerator:
        r.ratio_numerator == null ? null : Number(r.ratio_numerator),
      ratioDenominator:
        r.ratio_denominator == null ? null : Number(r.ratio_denominator),
    }

    symbols.add(symbol)
    bySymbol.set(symbol, [...(bySymbol.get(symbol) ?? []), event])
  }

  return { symbols, bySymbol, ok }
}
