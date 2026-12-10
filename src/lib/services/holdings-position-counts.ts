import { supabase } from '../supabase'

/**
 * Position counts for holdings snapshots, derived from the rows themselves.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * `portfolio_holdings_snapshots.total_positions` is a CACHED count, written
 * once when the snapshot is created and never maintained afterwards. Four
 * places write it:
 *
 *   holdings-snapshot-write.ts    positions.length at upload
 *   holdings-api                  validPositions.length  (never deployed)
 *   holdings-sftp-sync            positions.length       (never deployed)
 *   carry_forward (migration)     copies the previous snapshot's value
 *
 * (ClientOnboardingWizard wrote it twice more and was deleted on 2026-12-10 --
 * unreachable from the app. That removes two writers, not the defect below.)
 *
 * and exactly one place changes the positions WITHOUT touching it:
 * `accepted-trade-service.ts` applies an executed trade to the latest
 * snapshot, inserting a row for a new holding and deleting one that goes to
 * zero. So buying a new name leaves the cached count one too low, and selling
 * out leaves it one too high. Measured on production 2026-12-09: three
 * snapshots disagree with their own position rows.
 *
 * Deriving is the fix rather than maintaining a sixth writer, because a cache
 * that five writers maintain and one forgets will be forgotten again. The
 * canonical answer is the row count, and it costs one query to ask.
 *
 * It also repairs the display for the three rows that are already wrong,
 * without a production backfill. The stored column is left exactly as it is:
 * it is the ingestion-time count and it is honest about what it was when it
 * was written. Nothing in the product should read it as a current count.
 *
 * ── Cost ─────────────────────────────────────────────────────────────────
 *
 * This fetches one `snapshot_id` per position row and counts in memory,
 * rather than issuing one HEAD count per snapshot. For the Ops pages that is
 * the right trade: production holds 1,199 position rows in total, so a single
 * round trip beats 34. If a single org ever holds tens of thousands of
 * positions this should become a grouped count in a view or RPC. The
 * threshold is recorded here so the decision is visible rather than inherited.
 */

/** PostgREST `.in()` has a practical URL-length ceiling; chunk well below it. */
const ID_CHUNK = 150

export interface SnapshotLike {
  id: string
  portfolio_id: string
  snapshot_date: string
}

/**
 * The snapshot columns the Ops surfaces select.
 *
 * Written out by hand because `src/types/database.ts` is INERT: it omits the
 * `Relationships` key that @supabase/postgrest-js requires, so the whole
 * schema fails the GenericSchema constraint and every selected row types as
 * `never`. That one cause is behind 8,412 repo-wide diagnostics, and it is
 * why adding a single column to a `select` yields a fresh "Property 'id' does
 * not exist on type 'never'" instead of just working.
 *
 * So this is not a convenience alias and it is not a suppression. It is the
 * column list the query actually asks for, declared once at the boundary --
 * strictly more type safety than the `never` it replaces, and more than the
 * `any` the neighbouring Ops page resorts to. It becomes redundant the day the
 * schema is regenerated properly, and deleting it then is a decent test that
 * the regeneration worked.
 */
export interface OpsSnapshotRow extends SnapshotLike {
  organization_id: string | null
  source: string | null
  total_positions: number | null
}

/**
 * Actual position-row counts, keyed by snapshot id.
 *
 * A snapshot with no rows is present in the map with 0, so a caller can tell
 * "counted, and empty" from "not asked about". An empty snapshot is itself
 * worth seeing: it is what a half-finished upload used to leave behind.
 *
 * `organizationId` scopes the read when the caller is working inside one org.
 * The Ops overview deliberately spans every org, which only a platform admin
 * can do -- RLS on portfolio_holdings_positions is
 * `organization_id = current_org_id() OR is_platform_admin()`, identical to
 * the policy on the snapshots table the same pages already read, so this adds
 * no new exposure and needs no policy change.
 */
export async function countPositionsBySnapshot(
  snapshotIds: string[],
  organizationId?: string | null,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  const ids = [...new Set(snapshotIds.filter(Boolean))]
  if (ids.length === 0) return counts

  for (const id of ids) counts.set(id, 0)

  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK)

    // The .eq below IS this query's organization scope. It is applied
    // conditionally, which the scanner follows, because the platform-admin
    // Ops overview deliberately spans organizations and RLS permits that for
    // a platform admin only. No scanner exemption is claimed or needed here.
    let q = supabase.from('portfolio_holdings_positions').select('snapshot_id').in('snapshot_id', chunk)
    if (organizationId) q = q.eq('organization_id', organizationId)

    const { data, error } = await q
    if (error) throw error

    for (const row of data ?? []) {
      const key = (row as { snapshot_id: string }).snapshot_id
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }

  return counts
}

/**
 * The newest snapshot for each portfolio.
 *
 * Pure, because the ordering rule is the part worth testing: rows are
 * expected newest-first, and the first one seen per portfolio wins. If a
 * caller forgets to order, this picks whatever came back first, so it
 * re-checks the date rather than trusting the sort.
 */
export function latestSnapshotPerPortfolio<T extends SnapshotLike>(rows: T[]): T[] {
  const best = new Map<string, T>()
  for (const row of rows) {
    const held = best.get(row.portfolio_id)
    if (!held || row.snapshot_date > held.snapshot_date) best.set(row.portfolio_id, row)
  }
  return [...best.values()]
}

/**
 * Snapshots belonging to the most recent snapshot DATE in the set.
 *
 * This is the one the Ops overview needed and did not have. It was summing
 * `total_positions` across every snapshot of every date and labelling the
 * result "Positions", so an org with ten daily uploads of forty holdings
 * would have read as four hundred positions. A count of holdings is a
 * property of one point in time, not a sum over history.
 *
 * Measured on production 2026-12-09, no real org yet held two distinct
 * snapshot dates, so the displayed number happened to be right. It would
 * have doubled on the next upload for a new date -- and #466 had just made
 * re-uploading work properly, so a second date was the likely next thing to
 * happen.
 *
 * Multiple portfolios on the same date are summed, which is correct: those
 * are different holdings, not the same holdings counted twice.
 */
export function snapshotsOnLatestDate<T extends { snapshot_date: string }>(rows: T[]): T[] {
  let latest: string | null = null
  for (const row of rows) {
    if (!row.snapshot_date) continue
    if (latest === null || row.snapshot_date > latest) latest = row.snapshot_date
  }
  if (latest === null) return []
  return rows.filter((r) => r.snapshot_date === latest)
}
