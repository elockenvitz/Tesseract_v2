/**
 * ONE definition of "the scenario framework for this asset, right now".
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * Three experiences answered that question three different ways, and the feed
 * answered it worst:
 *
 *   Review Cases (`MobileCaseTargets` + `useAnalystPriceTargets`)
 *     Scenario-driven. Lists the asset's `scenarios` in Bear/Base/Bull order
 *     and shows, per scenario, its target rows ordered `updated_at desc` — so
 *     one rung per scenario, the newest. Asset-scoped, no org filter: RLS does
 *     the org scoping.
 *
 *   Portfolio lenses (`usePortfolioLenses`)
 *     Orders `is_official desc, created_at desc`. A third convention.
 *
 *   Case vs Price (`useScenarioCards`), before this file
 *     Row-driven. EVERY `analyst_price_targets` row became a rung. Three
 *     generations of a Bull target were three Bull rungs; two analysts' Bear
 *     estimates were two Bear rungs. The ladder's low and high — the whole
 *     claim of the card — could come from values nobody currently holds. And
 *     it filtered `.eq('organization_id', currentOrgId)` on top of RLS.
 *
 * The last of those is why the card was missing. RLS already restricts this
 * table to `organization_id = current_org_id()` — the SERVER's org, from
 * `users.current_organization_id`. The feed then intersected that with the
 * CLIENT's org id from `OrganizationProvider`, which is a different value
 * whenever the two disagree: while membership is still loading the provider
 * exposes the unverified cached id, and after a self-heal it exposes
 * `userOrgs[0]` before `set_current_org` has persisted. Two org ids, one
 * `AND`, zero rows — and zero rows is indistinguishable from an empty desk, so
 * the feed showed nothing and `Curate → Case vs Price` correctly reported
 * nothing. Review Cases kept working throughout, because it never applied the
 * second filter.
 *
 * ── The rule ──────────────────────────────────────────────────────────────
 *
 * One rung per (asset, scenario). Where a scenario has several rows, take:
 *
 *   1. `is_official` first        — an official target supersedes a personal one
 *   2. then latest `updated_at`   — the newest statement of that case
 *   3. then greatest `id`         — a total order, so ties cannot vary
 *
 * (1) matches `usePortfolioLenses`. (2) matches Review Cases. (3) is what makes
 * the answer identical on every load: without it two rows saved in the same
 * second could swap, and a ladder that changes is a card that appears and
 * disappears.
 *
 * A scenario with no priced target contributes no rung, which is what Review
 * Cases shows too — an empty row you can fill in.
 *
 * ── The author rule (decided 2026-12-16, previously deferred here) ────────
 *
 * This file used to end with a paragraph headed "What this deliberately does
 * NOT decide", which said that scoping the ladder to one author was a product
 * decision with real consequences and "not one to make silently inside a bug
 * fix. Reported rather than chosen."
 *
 * It has now been chosen, and the rule is: NEVER combine scenarios from
 * different analysts into a single valuation ladder.
 *
 * So the author is picked FIRST and the rungs come from that author alone.
 * The author is whoever holds the most-superseding row -- official first,
 * then newest, then greatest id. That is the same precedence
 * `lib/valuation/case-resolution` uses to pick the author for the asset
 * header and for ACT AI, which is why this is a convergence rather than a
 * fourth convention: that module already applied the author rule, and
 * `selectCurrentLadders` was the last consumer that did not.
 *
 * What the old behaviour produced, measured on production 2026-12-16:
 *
 *   $AAPL   one displayed ladder drawn from THREE analysts -- Bear 145 and
 *           Base 180 from one, Bull 450 from a second, Uber Bull 500 from a
 *           third -- with probabilities summing to 112%.
 *   $GOOGL  Base 215 from one analyst beside Bull 1605.12 from another, two
 *           of the three probabilities null.
 *
 * Neither range was held by any analyst. Both read as the firm's framework.
 *
 * Consequences, accepted rather than hidden. Where the chosen author's own
 * set is too thin, the ladder is INVALID and the card does not render --
 * production's $GOOGL and $NKE, whose winning author holds one rung each.
 * That is the intended failure: where a coherent valuation cannot be
 * established, fail safely rather than manufacture one. `reason` distinguishes
 * it from a genuinely empty desk.
 *
 * Staging is unaffected. Only $AMZN and $GOOGL have two authors there, and
 * their per-scenario winners already came from a single author, so every
 * ladder -- every filming asset included -- is byte-identical before and
 * after.
 *
 * ── What this still does NOT decide ───────────────────────────────────────
 *
 * Which of two conflicting OFFICIAL designations is the real one. Precedence
 * picks a ladder so the product does not stall, but the conflict is reported
 * on `conflictingOfficial` rather than silently absorbed, because the cause
 * is a data-integrity problem no selector can fix: `is_official` is set by a
 * trigger from `is_covering_analyst` and never cleared when coverage moves.
 */

/** A raw `analyst_price_targets` row, as every consumer selects it. */
export interface TargetRow {
  id: string
  asset_id: string | null
  scenario_id?: string | null
  user_id?: string | null
  price: number | string | null
  probability?: number | string | null
  timeframe?: string | null
  reasoning?: string | null
  is_official?: boolean | null
  created_at?: string | null
  updated_at?: string | null
  scenarios?: { name?: string | null } | null
  assets?: { id?: string; symbol?: string | null; company_name?: string | null } | null
}

export interface LadderCase {
  /** The scenario this rung belongs to. Null for a target with no scenario. */
  scenarioId: string | null
  name: string
  price: number
  probability: number | null
  timeframe: string | null
  reasoning: string | null
  /** The row that won selection, so a caller can link back to it. */
  id: string
  userId: string | null
}

export interface CurrentLadder {
  assetId: string
  symbol: string
  companyName: string | null
  /**
   * ONE analyst's cases. Never a mixture.
   *
   * Every rung here belongs to `authorId`. A surface may attribute the whole
   * ladder to that one person, which is the only honest thing to do with it.
   */
  cases: LadderCase[]
  /** The newest `updated_at` among the rungs that were selected. */
  updatedAt: string
  /** A ladder needs two distinct rungs to describe a range. */
  valid: boolean
  /** Why not, when `valid` is false. Empty when it is. */
  reason: string
  /**
   * Whose ladder this is. Null only when the asset contributed no priced row.
   *
   * Not optional, and not derived by a caller from `cases[0].userId`: a
   * surface that renders a ladder without naming its author is the defect
   * this field exists to prevent.
   */
  authorId: string | null
  /**
   * Other analysts holding priced rows on this asset who are NOT the author.
   *
   * Their rows are excluded from `cases` and are deliberately not deleted
   * from the record. A surface showing a range while a colleague is on the
   * record with a different one owes the reader that fact.
   */
  otherAuthorIds: string[]
  /** Distinct authors across every priced row for the asset, `cases` included. */
  authorCount: number
  /**
   * Two or more DISTINCT analysts each hold an `is_official` priced row
   * against the SAME scenario.
   *
   * This is a real production condition, not a hypothetical: `is_official` is
   * set by a trigger from `is_covering_analyst` and is never cleared when
   * coverage moves, so a previous coverer's row stays official forever.
   * Measured on production 2026-12-16: 7 scenarios across 4 assets.
   *
   * Reported rather than resolved. Precedence still picks one ladder so the
   * product does not stall, but a conflicting official designation is a
   * governance fact a surface must be able to show instead of silently
   * absorbing.
   */
  conflictingOfficial: boolean
}

/** Bear before Base before Bull; anything else after, alphabetically. */
const ORDER = ['Bear', 'Base', 'Bull']

function rank(name: string): number {
  const i = ORDER.indexOf(name)
  return i === -1 ? ORDER.length : i
}

/**
 * `is_official`, then newest, then greatest id. Returns true when `a` wins.
 *
 * Total: `id` is unique, so no two rows compare equal and the winner never
 * depends on the order the rows arrived in.
 *
 * Exported because `asset-workspace/published-target` needs the SAME
 * precedence to decide which of two authors' versions of one case counts.
 * Two analysts can each hold an official row against the same `scenario_id`
 * -- `is_official` is set by a trigger from `is_covering_analyst`, and it is
 * never cleared when coverage moves, so a previous coverer's row stays
 * official forever. Restating this ordering there would let the ladder and
 * the header disagree about whose Bear case is the current one.
 */
export function supersedes(a: TargetRow, b: TargetRow): boolean {
  const ao = a.is_official === true
  const bo = b.is_official === true
  if (ao !== bo) return ao
  const at = String(a.updated_at ?? a.created_at ?? '')
  const bt = String(b.updated_at ?? b.created_at ?? '')
  if (at !== bt) return at > bt
  return String(a.id) > String(b.id)
}

/**
 * The bucket a row's author belongs to.
 *
 * An UNATTRIBUTED row gets a key of its own rather than joining a shared
 * empty-string bucket. Pooling them would recreate the exact defect this
 * change removes: two rows with no author are not known to be the same
 * analyst, so treating them as one would let a ladder be assembled from
 * people who may be different. Each then stands alone and cannot reach the
 * two rungs a ladder needs, which is the safe failure, not a silent one --
 * `reason` says so.
 *
 * Measured 2026-12-16: 0 priced rows on staging and 0 on production have a
 * null `user_id`, so this path is defensive rather than load-bearing today.
 */
const UNATTRIBUTED = 'unattributed:'

const authorKeyOf = (r: TargetRow): string =>
  r.user_id == null || r.user_id === '' ? `${UNATTRIBUTED}${String(r.id)}` : String(r.user_id)

const isUnattributed = (key: string): boolean => key.startsWith(UNATTRIBUTED)

const priceOf = (r: TargetRow): number => {
  const n = Number(r.price)
  return Number.isFinite(n) && n > 0 ? n : NaN
}

/**
 * The current framework for every asset present in `rows`.
 *
 * Pure. Deterministic for a given set of rows regardless of their order — the
 * property `shuffling the source rows cannot change the ladder` asserts.
 */
export function selectCurrentLadders(rows: readonly TargetRow[]): CurrentLadder[] {
  /** asset -> every priced row for it, author resolution deferred */
  const byAsset = new Map<string, {
    symbol: string
    companyName: string | null
    rows: TargetRow[]
  }>()

  for (const r of rows) {
    const assetId = r.asset_id
    const symbol = r.assets?.symbol
    // No asset or no ticker means nothing this card could name.
    if (!assetId || !symbol) continue
    // A rung is a PRICE. A row without one is an unfilled case, not a level.
    if (!Number.isFinite(priceOf(r))) continue

    const g = byAsset.get(assetId) ?? {
      symbol,
      companyName: r.assets?.company_name ?? null,
      rows: [],
    }
    g.rows.push(r)
    byAsset.set(assetId, g)
  }

  const out: CurrentLadder[] = []
  for (const [assetId, g] of byAsset) {
    /*
     * ── Choose the author BEFORE choosing the rungs ───────────────────────
     *
     * This order is the whole fix. Choosing a winner per scenario first, as
     * this function used to, lets Bear come from one analyst and Bull from
     * another and calls the result a framework.
     *
     * The author is the one holding the most-superseding row: official
     * first, then newest, then greatest id. That is the same precedence
     * `resolveValuationCases` uses to pick the author for the asset header
     * and for ACT AI, so the ladder and the published number cannot disagree
     * about whose framework is live.
     */
    const leader = g.rows.reduce((best, r) => (supersedes(r, best) ? r : best))
    const authorId = authorKeyOf(leader)
    const mine = g.rows.filter((r) => authorKeyOf(r) === authorId)
    const theirs = g.rows.filter((r) => authorKeyOf(r) !== authorId)

    /*
     * ── Conflicting official designations, detected before precedence hides
     *    them ───────────────────────────────────────────────────────────────
     *
     * Computed across ALL the asset's rows, not just the chosen author's,
     * because the conflict is precisely that somebody else is also official.
     */
    const officialAuthorsByScenario = new Map<string, Set<string>>()
    for (const r of g.rows) {
      if (r.is_official !== true || r.scenario_id == null) continue
      const set = officialAuthorsByScenario.get(r.scenario_id) ?? new Set<string>()
      set.add(authorKeyOf(r))
      officialAuthorsByScenario.set(r.scenario_id, set)
    }
    const conflictingOfficial = [...officialAuthorsByScenario.values()]
      .some((authors) => authors.size > 1)

    /*
     * One rung per scenario WITHIN the chosen author's own rows. An analyst
     * can hold two versions of their own Base case; the newer one is the case.
     *
     * Keyed by scenario, falling back to the row id. A target with no
     * `scenario_id` cannot be deduplicated against anything — there is no case
     * for it to be a newer version OF — so it keys to itself and stands alone.
     * Collapsing all such rows into one bucket would silently drop every one
     * but the newest.
     */
    const winners = new Map<string, TargetRow>()
    for (const r of mine) {
      const key = r.scenario_id ?? `row:${r.id}`
      const held = winners.get(key)
      if (!held || supersedes(r, held)) winners.set(key, r)
    }

    const cases: LadderCase[] = [...winners.values()]
      .map(r => ({
        scenarioId: r.scenario_id ?? null,
        // The analyst's own word. "Uber Bull" is a real one in this database;
        // never normalise it to bear/base/bull.
        name: r.scenarios?.name || 'Case',
        price: priceOf(r),
        probability: r.probability != null ? Number(r.probability) : null,
        timeframe: r.timeframe ?? null,
        reasoning: r.reasoning ?? null,
        id: String(r.id),
        userId: r.user_id ?? null,
      }))
      // Bear, Base, Bull, then anything custom — the same order Review Cases
      // lists them in. `id` last so the sort is total.
      .sort((a, b) =>
        rank(a.name) - rank(b.name)
        || a.name.localeCompare(b.name)
        || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

    const updatedAt = [...winners.values()]
      .map(r => String(r.updated_at ?? r.created_at ?? ''))
      .sort()
      .pop() ?? ''

    /**
     * Two DISTINCT prices, not two rows.
     *
     * A ladder whose rungs are all the same number describes no range, and the
     * card's whole claim is about a range. The old row-driven path could reach
     * two rungs with two generations of one case at one price and emit a card
     * about a framework that does not exist.
     */
    const distinct = new Set(cases.map(c => c.price)).size
    out.push({
      assetId,
      symbol: g.symbol,
      companyName: g.companyName,
      cases,
      updatedAt,
      valid: cases.length >= 2 && distinct >= 2,
      /*
       * When a thin ladder is thin BECAUSE the other rungs belong to somebody
       * else, say so. "needs 2+ priced cases, has 1" on an asset carrying four
       * priced rows reads as a data problem; it is a coherence decision, and a
       * surface that cannot tell the difference will send somebody to fix the
       * wrong thing. Production's GOOGL and NKE are exactly this case.
       */
      reason: cases.length < 2
        ? `needs 2+ priced cases from one analyst, has ${cases.length}`
          + (theirs.length > 0
            ? ` (${theirs.length} more priced row${theirs.length === 1 ? '' : 's'} belong to ${
              new Set(theirs.map(authorKeyOf)).size} other analyst${
              new Set(theirs.map(authorKeyOf)).size === 1 ? '' : 's'} and are not mixed in)`
            : '')
        : distinct < 2
          ? `all ${cases.length} cases sit at one price`
          : '',
      // An unattributed bucket is a synthetic key, not a user id. It must
      // never leak out as one -- a surface rendering `unattributed:<uuid>` as
      // an author is the UUID-in-a-header failure in a new costume.
      authorId: isUnattributed(authorId) ? null : authorId,
      // SORTED. A Set preserves insertion order, so without this the array
      // depends on the order the rows arrived in -- which breaks this
      // module's documented order-independence. Caught by the paired property
      // test, not by inspection.
      otherAuthorIds: [...new Set(theirs.map(authorKeyOf))]
        .filter((a) => !isUnattributed(a))
        .sort(),
      authorCount: new Set(g.rows.map(authorKeyOf)).size,
      conflictingOfficial,
    })
  }

  // Deterministic output order, so two runs produce identical arrays.
  return out.sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0))
}
