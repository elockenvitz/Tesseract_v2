/**
 * Portfolio holdings and a portfolio's ideas, as the retrieval tools need them.
 *
 * ── Why this module exists at all ────────────────────────────────────────
 *
 * It was written to fix one reported failure. A reader attached the Large Cap
 * Growth portfolio to a conversation and asked "what are my active ideas for
 * this portfolio?", and ACT AI answered that the portfolio lookup had failed
 * and it could not retrieve holdings or ideas. The production log says why:
 *
 *     ai-chat tool get_portfolio/holdings failed:
 *     column portfolio_holdings.weight does not exist
 *
 * Three separate defects stacked up behind that one sentence, and all three
 * live here now because all three are arithmetic and arithmetic can be
 * tested without a database:
 *
 *   1. THE COLUMN DOES NOT EXIST. `portfolio_holdings` holds `shares`,
 *      `price`, `cost` and `date`. There is no `weight`; weight is DERIVED,
 *      and the frontend has always derived it (`PortfolioTab.tsx:357`). The
 *      tool asked Postgres for a column the schema has never had, which is
 *      the schema-drift trap this codebase keeps meeting: the migrations do
 *      not describe production, so a column name must be read off the live
 *      database and not off a type.
 *
 *   2. ONE FAILED SUB-QUERY DISCARDED A GOOD RESULT. `get_portfolio`
 *      resolved the portfolio, then failed on holdings, then returned a flat
 *      error -- throwing away the name and id it already had. The model was
 *      told "this lookup FAILED", which is why it would not answer a
 *      question about ideas that never needed holdings in the first place.
 *      `degradedNote` exists so a half-answer stays an answer.
 *
 *   3. HOLDINGS WERE NOT COLLAPSED TO A SNAPSHOT. `portfolio_holdings` is
 *      dated and holds one row per asset PER DATE. Summing them double-counts
 *      every asset by however many snapshots it has -- the "portfolio
 *      holdings collapse" defect this codebase documents as present across
 *      most aggregating query sites. `currentSnapshot` is the same
 *      newest-row-per-asset rule as `src/lib/portfolio/currentHoldings.ts`,
 *      and a drift test reads that file to keep the two honest.
 *
 * ── And the question that was actually asked ─────────────────────────────
 *
 * "Active ideas for this portfolio" is not a holdings question. It was
 * unanswerable for a second reason: `get_idea_pipeline` could be scoped to
 * `mine` or `organization` and nothing else, so there was no way to ask it
 * about a portfolio at all, even though `trade_queue_items.portfolio_id`
 * exists and the tool already selected it.
 *
 * `categorizeIdeas` adds that, and keeps the three relationships APART,
 * because merging them is a false statement about the book:
 *
 *   associated   the idea names this portfolio. A real association.
 *   held         the idea is about an asset the portfolio holds, but names a
 *                different portfolio or none. NOT an association -- it is a
 *                reason the reader might care.
 *   elsewhere    neither. Visible, and nothing to do with this portfolio.
 *
 * Only the first is "an idea for this portfolio". A reader shown a merged
 * list of fourteen would reasonably believe their portfolio had fourteen
 * ideas against it when it has three.
 *
 * Pure. No Supabase client, no network, no Deno APIs — so vitest imports it
 * directly, which is how `research-results.ts` is already tested.
 */

/* ── Holdings ─────────────────────────────────────────────────────────── */

export interface HoldingRow {
  asset_id?: string | null;
  portfolio_id?: string | null;
  date?: string | null;
  shares?: number | string | null;
  price?: number | string | null;
  cost?: number | string | null;
  asset?: {
    id?: string | null;
    symbol?: string | null;
    company_name?: string | null;
    sector?: string | null;
  } | null;
}

export interface WeightedHolding {
  asset_id: string | null;
  symbol: string | null;
  company: string | null;
  sector: string | null;
  shares: number | null;
  price: number | null;
  market_value: number | null;
  /** Share of the snapshot's total market value, or null when it cannot be computed. */
  weight_pct: number | null;
  as_of: string | null;
}

export interface HoldingsSnapshot {
  as_of: string | null;
  holdings: WeightedHolding[];
  total_market_value: number | null;
  /** Rows dropped because they carried no asset. */
  rows_without_asset: number;
  /** Rows kept but unpriced, so they hold no weight. */
  rows_without_price: number;
  /** Earlier snapshots collapsed away, as a fact rather than a silent filter. */
  superseded_rows: number;
  /**
   * Stated whenever a weight was derived, because it was: these are marks on
   * the stored snapshot date, not live prices, and the provenance rule in
   * this codebase is that a figure shown to a reader must be traceable.
   */
  weight_basis: string | null;
}

/** A number, or null. Postgres numerics arrive as strings over PostgREST. */
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Newest row per asset.
 *
 * Mirrors `currentHoldings` in `src/lib/portfolio/currentHoldings.ts`. It does
 * NOT trust the caller's ordering, unlike that one: this runs against a query
 * whose ORDER BY was wrong for two years, so the date comparison happens here
 * where a test can see it. A row with no date loses to any dated row and wins
 * over nothing, which keeps an undated straggler from hiding a real snapshot.
 */
export function currentSnapshot(rows: readonly HoldingRow[] | null | undefined): {
  kept: HoldingRow[];
  superseded: number;
  withoutAsset: number;
} {
  if (!rows?.length) return { kept: [], superseded: 0, withoutAsset: 0 };

  const best = new Map<string, HoldingRow>();
  let withoutAsset = 0;
  let considered = 0;

  for (const row of rows) {
    const id = row?.asset_id ?? row?.asset?.id ?? null;
    if (!id) {
      withoutAsset++;
      continue;
    }
    considered++;
    const key = String(id);
    const held = best.get(key);
    if (!held) {
      best.set(key, row);
      continue;
    }
    if (isNewer(row.date ?? null, held.date ?? null)) best.set(key, row);
  }

  const kept = [...best.values()];
  return { kept, superseded: considered - kept.length, withoutAsset };
}

/** Is `a` a later snapshot than `b`? An absent date is older than any date. */
function isNewer(a: string | null, b: string | null): boolean {
  if (a === b) return false;
  if (!a) return false;
  if (!b) return true;
  return a > b;
}

/**
 * Derive weights for one portfolio's current snapshot.
 *
 * ── The basis, and why it changed ─────────────────────────────────────────
 *
 * This used to be `shares * price` -- the stored CARRYING price -- and the
 * reason given was consistency: it was "what `PortfolioTab` computes and
 * therefore what the reader has already seen on screen."
 *
 * That premise was wrong, and the wrongness was measured in production on
 * 2026-12-01 against Concentrated Quality. Asked for its three largest
 * positions by weight, ACT AI answered
 *
 *     MSFT 14.5%,  COST 12.5%,  V 11.5%
 *
 * which are exactly the CARRYING weights. On the basis the Portfolio lens
 * renders -- stored closes, through the pricing authority -- the same three
 * positions on the same day are
 *
 *     MSFT 16.74%,  V 14.37%,  COST 13.80%
 *
 * So the assistant understated MSFT by 2.2pp and V by 2.9pp. Worse, it got
 * the ORDER wrong: it named COST the second-largest position when V is. A
 * user reading the portfolio page and then asking the assistant about it was
 * told two different things about the same book, and the RANKING disagreed,
 * not merely the decimals.
 *
 * So `closes` is now accepted and preferred, exactly as the frontend prefers
 * a stored close over a carrying value. Cash is par. A symbol with no close
 * falls back to its carrying price rather than becoming unpriced, because a
 * position the desk owns must not vanish from the list for want of a mark.
 *
 * `closes` is OPTIONAL, and omitting it reproduces the old arithmetic so a
 * caller with no cache read is not silently broken. The `weight_basis` prose
 * then states which marks were actually used, because a weight whose basis
 * is unstated is the thing that caused this.
 *
 * An unpriced row keeps its place in the list with `weight_pct: null` rather
 * than being dropped or counted as zero: a holding the desk owns and has no
 * mark for is a fact, and silently removing it would make the weights of
 * everything else add to 100% of a smaller book.
 */
export function weightHoldings(
  rows: readonly HoldingRow[] | null | undefined,
  limit = 15,
  /** symbol -> stored close, as `price_history_cache` holds it. */
  closes?: ReadonlyMap<string, { close: number; date: string | null }> | null,
): HoldingsSnapshot {
  const { kept, superseded, withoutAsset } = currentSnapshot(rows);

  if (kept.length === 0) {
    return {
      as_of: null, holdings: [], total_market_value: null,
      rows_without_asset: withoutAsset, rows_without_price: 0,
      superseded_rows: superseded, weight_basis: null,
    };
  }

  /*
   * Prefer the stored close, fall back to the carrying price. Cash is par --
   * asking for a market price for CASH_USD would leave a 100%-cash book
   * reporting no value at all.
   */
  let usedClose = 0;
  let usedCarrying = 0;
  const priced = kept.map((row) => {
    const shares = num(row.shares);
    const carrying = num(row.price);
    const symbol = row.asset?.symbol ?? null;
    const isCash = !!symbol && /^CASH([_-]|$)/i.test(symbol);

    let price = carrying;
    if (!isCash && symbol) {
      const close = closes?.get(symbol);
      if (close && Number.isFinite(close.close) && close.close > 0) {
        price = close.close;
        usedClose += 1;
      } else if (carrying !== null) {
        usedCarrying += 1;
      }
    }

    const mv = shares !== null && price !== null ? shares * price : null;
    return { row, shares, price, mv };
  });

  const total = priced.reduce((sum, p) => sum + (p.mv ?? 0), 0);
  const haveTotal = total > 0;

  /* The latest date actually present, so "as of" is read off the data and
     never assumed to be today. */
  const asOf = kept.reduce<string | null>(
    (latest, row) => (isNewer(row.date ?? null, latest) ? row.date ?? null : latest),
    null,
  );

  const holdings: WeightedHolding[] = priced
    .map(({ row, shares, price, mv }) => ({
      asset_id: row.asset_id ?? row.asset?.id ?? null,
      symbol: row.asset?.symbol ?? null,
      company: row.asset?.company_name ?? null,
      sector: row.asset?.sector ?? null,
      shares,
      price,
      market_value: mv === null ? null : round2(mv),
      weight_pct: mv !== null && haveTotal ? round2((mv / total) * 100) : null,
      as_of: row.date ?? null,
    }))
    .sort((a, b) => (b.market_value ?? -1) - (a.market_value ?? -1))
    .slice(0, Math.max(0, limit));

  return {
    as_of: asOf,
    holdings,
    total_market_value: haveTotal ? round2(total) : null,
    rows_without_asset: withoutAsset,
    rows_without_price: priced.filter((p) => p.mv === null).length,
    superseded_rows: superseded,
    /*
     * Name the marks that were actually used. The previous wording said only
     * "the stored marks", which was true of a carrying price and of a close
     * alike -- so it could not reveal that the assistant and the portfolio
     * page were on different bases.
     */
    weight_basis: haveTotal
      ? `Weights are shares x price over the portfolio's total market value on its stored snapshot${asOf ? ` of ${asOf}` : ""}. ` +
        (usedClose > 0
          ? `${usedClose} position${usedClose === 1 ? " is" : "s are"} marked at ${usedClose === 1 ? "its" : "their"} latest stored close` +
            (usedCarrying > 0
              ? `, and ${usedCarrying} at the carrying price from the snapshot because no close was available.`
              : ", the same basis the portfolio page shows.")
          : "All positions are marked at the carrying price from the snapshot, which can differ from the portfolio page if a later close exists.") +
        // A stored close is still a CLOSE. Keeping this sentence means the
        // model can never present a weight as intraday, which is a separate
        // claim from which basis it is on.
        " These are stored marks, not live prices."
      : null,
  };
}

/**
 * Build the `closes` map `weightHoldings` takes, from `price_history_cache`
 * rows ordered NEWEST FIRST.
 *
 * Shared deliberately. ACT AI derives portfolio weights in two places -- the
 * `get_portfolio` tool AND the system prompt's TOP HOLDINGS block -- and if
 * only one of them were given closes, the assistant would contradict its own
 * context window rather than just the portfolio page. One builder, used by
 * both, is what keeps that from happening again.
 *
 * Relies on the caller's `.order("date", { ascending: false })`: the first row
 * seen for a symbol is its latest close, so later rows for that symbol are
 * skipped.
 */
export function closesFromCacheRows(
  rows: ReadonlyArray<{ symbol?: string | null; close?: number | null; date?: string | null }> | null | undefined,
): Map<string, { close: number; date: string | null }> {
  const out = new Map<string, { close: number; date: string | null }>();
  for (const row of rows ?? []) {
    const symbol = row?.symbol;
    if (!symbol || out.has(symbol)) continue;
    const close = typeof row.close === "number" ? row.close : Number(row.close);
    if (!Number.isFinite(close) || !(close > 0)) continue;
    out.set(symbol, { close, date: row.date ?? null });
  }
  return out;
}

/** The symbols worth asking the cache about: held, named, and not cash. */
export function pricedSymbolsOf(
  rows: readonly HoldingRow[] | null | undefined,
): string[] {
  return [...new Set(
    (rows ?? [])
      .map((r) => r.asset?.symbol)
      .filter((s): s is string => !!s && !/^CASH([_-]|$)/i.test(s)),
  )];
}

/** Sector weights over the same snapshot, so the two cannot disagree. */
export function sectorBreakdown(holdings: readonly WeightedHolding[]): Array<{
  sector: string;
  weight_pct: number;
}> {
  const by: Record<string, number> = {};
  for (const h of holdings) {
    if (h.weight_pct === null) continue;
    const sector = h.sector || "Unknown";
    by[sector] = (by[sector] || 0) + h.weight_pct;
  }
  return Object.entries(by)
    .sort((a, b) => b[1] - a[1])
    .map(([sector, w]) => ({ sector, weight_pct: round2(w) }));
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

/* ── A portfolio's ideas ──────────────────────────────────────────────── */

export type IdeaRelation = "associated" | "held" | "elsewhere";

export interface IdeaRow {
  id?: string | null;
  asset_id?: string | null;
  portfolio_id?: string | null;
}

export interface CategorizedIdeas<T extends IdeaRow> {
  /** The idea names this portfolio. The only true "idea for this portfolio". */
  associated: T[];
  /** About an asset this portfolio holds, but named against another book or none. */
  held: T[];
  /** Visible, and unrelated to this portfolio. */
  elsewhere: T[];
}

/**
 * Split visible live ideas by their actual relationship to one portfolio.
 *
 * `heldAssetIds` must come from the portfolio's CURRENT snapshot, not from
 * every holdings row ever written, or an asset sold two snapshots ago would
 * make an unrelated idea look like a position.
 *
 * Nothing is inferred. An idea with no `portfolio_id` is not quietly assigned
 * to the attached portfolio because its asset happens to be held: that is the
 * relationship this codebase forbids inventing, and it is the difference
 * between "you have three ideas on this book" and "you have three ideas, and
 * eleven others touch names you own".
 */
export function categorizeIdeas<T extends IdeaRow>(
  ideas: readonly T[] | null | undefined,
  portfolioId: string | null,
  heldAssetIds: readonly string[] | null | undefined,
): CategorizedIdeas<T> {
  const held = new Set((heldAssetIds || []).filter(Boolean).map(String));
  const out: CategorizedIdeas<T> = { associated: [], held: [], elsewhere: [] };

  for (const idea of ideas || []) {
    if (!idea) continue;
    if (portfolioId && idea.portfolio_id && String(idea.portfolio_id) === String(portfolioId)) {
      out.associated.push(idea);
      continue;
    }
    if (idea.asset_id && held.has(String(idea.asset_id))) {
      out.held.push(idea);
      continue;
    }
    out.elsewhere.push(idea);
  }

  return out;
}

/**
 * The sentence the model must repeat when part of a lookup failed.
 *
 * Returned inside an `ok` result, never as a status. The result contract here
 * is three states -- ok, empty, error -- and `summarizeToolResult` already
 * treats an unknown status such as "partial" AS AN ERROR, with a test on it.
 * So a half-answer stays `ok` and carries what is missing in its payload,
 * which is the only shape that both keeps the good half and stops the model
 * presenting it as whole.
 */
export function degradedNote(failed: readonly string[]): string {
  const list = failed.filter(Boolean);
  if (list.length === 0) return "";
  return (
    `Part of this lookup failed: ${list.join(", ")}. The rest of this result is ` +
    "complete and may be used. Tell the reader which part could not be read, and do " +
    "not describe the missing part as empty or absent -- you do not know what is in it."
  );
}

// ─── Corporate-action reliability for the assistant ────────────────────────

/**
 * What the assistant must say about a portfolio's weights, given the
 * corporate-action registry's answer.
 *
 * ── Why this is pure and shared rather than inline ───────────────────────
 *
 * `ai-chat` reaches a portfolio's weights by TWO paths: the `get_portfolio`
 * tool, and the system prompt, which lists top holdings so the model can
 * answer "largest positions" without calling the tool at all. That second
 * path is how carrying-basis weights once reached a user.
 *
 * Both paths therefore need the identical disclosure, and a rule written
 * twice is a rule that drifts. This function is the single source, and being
 * pure it is also the only part of this feature vitest can reach: the rest
 * lives inside a Deno handler.
 *
 * ── Three states, never two ──────────────────────────────────────────────
 *
 *   `verified` false              the check did not run. NOT a clean book.
 *   `verified` true, no symbols   checked, nothing outstanding.
 *   `verified` true, symbols      a share count is wrong, so the TOTAL is
 *                                 wrong, so every weight is a share of a
 *                                 partial sum, unaffected names included.
 *
 * The first is the state a boolean loses, and losing it is what let ROKU sit
 * mispriced for 35 days behind a safeguard that was working.
 */
export interface CorporateActionDisclosure {
  /** Whether the registry answered at all. */
  verified: boolean;
  /** Affected symbols, sorted. Empty when none or when unverified. */
  affected: string[];
  /**
   * The sentence the model must repeat, or null when there is nothing to
   * say. Phrased as an instruction, because a bare fact gets interpreted
   * inconsistently and the one thing that must not vary is whether the
   * assistant qualifies a weight it just quoted.
   */
  note: string | null;
}

export function corporateActionDisclosure(
  /** The registry read: `null` data or a failure both mean "did not answer". */
  registry: { failed: boolean; data: unknown },
  /** Holdings rows, used to map asset ids back to symbols a reader knows. */
  heldRows: ReadonlyArray<{ asset_id?: string | null; asset?: { symbol?: string | null } | null }> | null,
): CorporateActionDisclosure {
  if (registry.failed || !Array.isArray(registry.data)) {
    return {
      verified: false,
      affected: [],
      note:
        "Corporate action verification was unavailable, so these weights could not be " +
        "checked against the registry. No problem is known. Nothing is confirmed either. " +
        "Do not state or imply that these holdings are verified or reconciled.",
    };
  }

  const symbolOf = new Map<string, string>();
  for (const h of heldRows ?? []) {
    if (h?.asset_id && h?.asset?.symbol) symbolOf.set(h.asset_id, h.asset.symbol);
  }

  const affected = Array.from(
    new Set(
      (registry.data as Array<{ asset_id?: string | null }>)
        .map((r) => (r?.asset_id ? symbolOf.get(r.asset_id) ?? null : null))
        .filter((s): s is string => !!s),
    ),
  ).sort();

  if (affected.length === 0) return { verified: true, affected: [], note: null };

  return {
    verified: true,
    affected,
    note:
      `${affected.join(", ")} ${affected.length === 1 ? "carries" : "carry"} a verified ` +
      "corporate action that has not been applied to the share count, so this portfolio " +
      "total is a partial sum and EVERY weight shown is a share of a book that does not " +
      "add up, including unaffected positions. Say so whenever you quote a weight or " +
      "total for this portfolio. Do not present these weights as exact.",
  };
}
