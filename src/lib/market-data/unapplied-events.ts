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

/** One row of `verified_unapplied_actions_for_asset`'s result. */
interface VerifiedActionRow {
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
 * schema. `verified_unapplied_actions_for_asset` ships in migration
 * 20261207120000, which is committed and NOT yet applied, so the typed client
 * types this call's arguments as `undefined` and its result as `never`:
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
    fn: 'verified_unapplied_actions_for_asset',
    args: { p_asset_id: string },
  ): Promise<{
    data: VerifiedActionRow[] | null
    error: { message: string } | null
  }>
}
const registry = supabase as unknown as RegistryRpc

/**
 * Verified unapplied corporate actions for these listings, by symbol.
 *
 * One RPC call per asset is deliberate: the function is per-asset because its
 * org scoping lives inside it, and a batched variant would have to take a
 * caller-supplied array of ids, which is the shape that invites passing
 * another org's. Books are tens of positions, not thousands.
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

  const results = await Promise.all(
    Array.from(byId.keys()).map(async assetId => {
      const { data, error } = await registry.rpc(
        'verified_unapplied_actions_for_asset',
        { p_asset_id: assetId },
      )
      return { assetId, data, error }
    }),
  )

  for (const { assetId, data, error } of results) {
    if (error) {
      // Recorded, not thrown. See the header: a transient failure must not
      // turn into a book with no valuations in it.
      ok = false
      continue
    }
    const symbol = byId.get(assetId)
    if (!symbol || !Array.isArray(data) || data.length === 0) continue

    const events: UnappliedEvent[] = data.map(r => ({
      corporateActionId: String(r.corporate_action_id ?? ''),
      actionType: r.action_type as UnappliedEvent['actionType'],
      effectiveDate: String(r.effective_date ?? ''),
      ratioNumerator:
        r.ratio_numerator == null ? null : Number(r.ratio_numerator),
      ratioDenominator:
        r.ratio_denominator == null ? null : Number(r.ratio_denominator),
    }))

    symbols.add(symbol)
    bySymbol.set(symbol, [...(bySymbol.get(symbol) ?? []), ...events])
  }

  return { symbols, bySymbol, ok }
}
