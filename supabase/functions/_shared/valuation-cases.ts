/**
 * WHOSE cases a valuation number stands for. The Deno copy.
 *
 * ── Why this is a duplicate, and why that is correct here ─────────────────
 *
 * The rule lives in `src/lib/valuation/case-resolution.ts`, where the asset
 * header uses it. This file is a DENO module: it sits outside the app's
 * tsconfig graph, and importing it from `src` does not resolve -- an earlier
 * attempt to do exactly that broke twelve unrelated test suites, because an
 * unresolved import fails in everything that reaches it rather than in one
 * file. So this repository duplicates and pins, as
 * `src/lib/market-data/eodhd-series.ts` already does for `_shared/eodhd.ts`.
 *
 * THE PIN IS REAL THIS TIME. `src/lib/valuation/__tests__/valuation-mirror.
 * test.ts` imports BOTH copies and runs them over the same inputs, including
 * the real AMZN, GOOGL and NVDA ladders, and requires identical output. A test
 * file may import a Deno module even though production `src` may not.
 *
 * The previous attempt at this claimed in a comment that such a test existed.
 * It did not. `published-target.ts` said "runs both copies over the same inputs
 * so they cannot drift" about a file that was never written, and the two
 * copies of the arithmetic sat unpinned for two releases. A comment asserting
 * a gate is not a gate.
 *
 * ── Why the rule exists ───────────────────────────────────────────────────
 *
 * The asset header and ACT AI both read `analyst_price_targets`, both used the
 * same weighting arithmetic, and still disagreed about $AMZN -- "$278,
 * weighted across 3 cases" against "no probability-weighted value, because the
 * official cases carry 125% of weight in total". Neither did the sum wrong.
 * They disagreed about which rows were the cases.
 *
 * `is_official` is set by a trigger from `is_covering_analyst` and is never
 * cleared when coverage moves, so a previous coverer's row stays official
 * indefinitely. On staging, AMZN and GOOGL each carry one stale author's row
 * beside the current analyst's complete set.
 *
 * Resolution therefore picks ONE author and takes their whole set. Collapsing
 * per scenario and weighting the survivors is not sufficient: two analysts
 * whose rows interleave by date would produce a ladder holding one person's
 * Bull and another's Bear, summing to 100, published as one number. A
 * probability is a statement about one person's distribution and two people's
 * weights do not compose.
 *
 * Rows belonging to anyone else are returned as `superseded`, with their
 * attribution, never dropped.
 *
 * ── On "firm target" ──────────────────────────────────────────────────────
 *
 * `firm_established` exists in the type and nothing can return it:
 * `analyst_price_targets` has no column expressing firm-level authority.
 * `is_official` records provenance, not endorsement. No answer may call a
 * number the firm's target.
 *
 * Keep this file and its `src` counterpart byte-equivalent in behaviour. The
 * mirror test is what enforces it; the comments differ and are excluded.
 */

export type CaseAuthority = "firm_established" | "current_coverage" | "individual_analyst";

/** One row of `analyst_price_targets`, as every valuation read selects it. */
export interface ValuationCaseRow {
  id?: string | null;
  scenario_id?: string | null;
  user_id?: string | null;
  price?: number | string | null;
  probability?: number | string | null;
  is_official?: boolean | null;
  created_at?: string | null;
  updated_at?: string | null;
  scenarios?: { name?: string | null } | null;
}

export interface ResolvedCases {
  authority: CaseAuthority;
  authorId: string | null;
  cases: ValuationCaseRow[];
  superseded: ValuationCaseRow[];
  otherAuthorIds: string[];
  authorCount: number;
  /**
   * Scenarios on which MORE THAN ONE analyst is marked official -- the data
   * contradicting itself about who holds that case, as distinct from a
   * colleague merely also having a view (`otherAuthorIds`). 7 such scenarios
   * across 4 assets on production, 2026-12-16.
   *
   * Kept in step with src/lib/valuation/case-resolution.ts by
   * valuation-mirror.test.ts, which is what caught the divergence when only
   * the src copy was changed.
   */
  conflictingOfficialScenarioIds: string[];
}

/**
 * Which of two rows is the current one.
 *
 * Mirrors `supersedes` in `src/lib/signals/current-ladder.ts`: official first,
 * then the later timestamp, then the greater id as a deterministic tiebreak so
 * the result cannot depend on the order PostgREST returned the rows in.
 */
export function supersedes(a: ValuationCaseRow, b: ValuationCaseRow): boolean {
  const ao = a.is_official === true;
  const bo = b.is_official === true;
  if (ao !== bo) return ao;
  const at = String(a.updated_at ?? a.created_at ?? "");
  const bt = String(b.updated_at ?? b.created_at ?? "");
  if (at !== bt) return at > bt;
  return String(a.id) > String(b.id);
}

const priced = (r: ValuationCaseRow | null | undefined): boolean =>
  Number.isFinite(Number(r?.price)) && Number(r?.price) > 0;

const authorOf = (r: ValuationCaseRow): string => String(r.user_id ?? "");

const caseKey = (r: ValuationCaseRow, i: number): string =>
  r.scenario_id ?? `row:${String(r.id ?? `@${i}`)}`;

export function resolveValuationCases(
  rows: readonly ValuationCaseRow[] | null | undefined,
  opts?: { coveringUserId?: string | null },
): ResolvedCases {
  const official = (rows || []).filter((r) => r?.is_official === true && priced(r));

  if (official.length === 0) {
    return {
      authority: "individual_analyst",
      authorId: null,
      cases: [],
      superseded: [],
      otherAuthorIds: [],
      authorCount: 0,
      conflictingOfficialScenarioIds: [],
    };
  }

  const authorCount = new Set(official.map(authorOf)).size;

  const covering = String(opts?.coveringUserId ?? "");
  const coveringHoldsRows = covering !== "" && official.some((r) => authorOf(r) === covering);

  let authorId: string;
  let authority: CaseAuthority;
  if (coveringHoldsRows) {
    authorId = covering;
    authority = "current_coverage";
  } else {
    const leader = official.reduce((best, r) => (supersedes(r, best) ? r : best));
    authorId = authorOf(leader);
    authority = "individual_analyst";
  }

  const mine = official.filter((r) => authorOf(r) === authorId);
  const theirs = official.filter((r) => authorOf(r) !== authorId);

  const winners = new Map<string, ValuationCaseRow>();
  mine.forEach((r, i) => {
    const key = caseKey(r, i);
    const held = winners.get(key);
    if (!held || supersedes(r, held)) winners.set(key, r);
  });
  const cases = [...winners.values()];
  const selfSuperseded = mine.filter((r) => !cases.includes(r));

  // Distinct official AUTHORS per scenario. One analyst holding two official
  // versions of their own Base case is a supersession, not a conflict, so
  // this counts authors rather than rows. Rows naming no scenario are
  // skipped: they cannot contradict another row about one.
  const officialAuthorsByScenario = new Map<string, Set<string>>();
  for (const r of official) {
    if (r.scenario_id == null) continue;
    const key = String(r.scenario_id);
    const set = officialAuthorsByScenario.get(key) ?? new Set<string>();
    set.add(authorOf(r));
    officialAuthorsByScenario.set(key, set);
  }
  const conflictingOfficialScenarioIds = [...officialAuthorsByScenario.entries()]
    .filter(([, authors]) => authors.size > 1)
    .map(([scenarioId]) => scenarioId)
    .sort();

  return {
    authority,
    authorId,
    cases,
    superseded: [...selfSuperseded, ...theirs],
    otherAuthorIds: [...new Set(theirs.map(authorOf))].sort(),
    authorCount,
    conflictingOfficialScenarioIds,
  };
}

/**
 * A case author's display name, or an explicit statement that it is unreadable.
 *
 * NEVER returns an empty string or a bare null that reads as "no author". A
 * case always has one; what varies is whether this caller may READ their
 * profile. `public.users` is readable under "Users can read users in current
 * org", which requires an ACTIVE membership -- and a superseded case belongs
 * by definition to a PREVIOUS coverer, who may have left. The embed then
 * returns null with no error, so a caller that treats null as "unattributed"
 * would quietly drop the attribution it was asked to preserve.
 *
 * The sentinel is prose because it goes to a language model, which must be
 * able to say WHY it cannot name someone rather than omitting them.
 */
export const UNREADABLE_AUTHOR = "name not readable (no longer an active member of this organization)";

export function authorNameOf(row: unknown): string {
  const u = (row as { users?: { first_name?: string | null; last_name?: string | null; email?: string | null } } | null | undefined)?.users;
  if (!u) return UNREADABLE_AUTHOR;
  const full = [u.first_name, u.last_name].filter((x) => !!x && String(x).trim() !== "").join(" ").trim();
  if (full !== "") return full;
  // An email is a weaker attribution than a name and a far better one than a
  // UUID, so it is the fallback rather than a failure.
  const email = (u.email ?? "").trim();
  return email !== "" ? email : UNREADABLE_AUTHOR;
}
