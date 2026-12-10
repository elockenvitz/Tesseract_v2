/**
 * The holdings snapshot write, and what happens when you upload the same day
 * twice.
 *
 * ── Why this module exists ────────────────────────────────────────────────
 *
 * `portfolio_holdings_snapshots` carries
 *
 *     UNIQUE (portfolio_id, snapshot_date)
 *
 * so the schema already declares that a portfolio has at most ONE snapshot
 * per day. That is the right rule: a dated snapshot is one observation of one
 * portfolio on one day, and two uploads for the same date are two statements
 * about the same thing, not two things.
 *
 * `useHoldingsUpload` wrote the snapshot with a plain `.insert()` and threw
 * the raw error. So uploading a corrected file for a date that already had
 * one produced, in a toast, verbatim:
 *
 *     duplicate key value violates unique constraint
 *     "portfolio_holdings_snapshots_portfolio_id_snapshot_date_key"
 *
 * Two things were wrong with that. The message is unreadable, and re-uploading
 * a corrected file is not a mistake -- it is the single most likely second
 * upload anyone makes.
 *
 * ── The trap underneath it ────────────────────────────────────────────────
 *
 * The snapshot row and its position rows are written by two separate
 * requests; PostgREST gives the browser no transaction. So an upload that
 * wrote the snapshot and then failed on the positions left the snapshot row
 * in place. That row then OCCUPIED (portfolio_id, snapshot_date), and because
 * the retry used `.insert()`, the retry could no longer succeed either.
 *
 *     attempt 1   snapshot written, positions failed   -> error, row remains
 *     attempt 2   snapshot insert hits the unique key  -> error
 *     attempt 3   same                                 -> error, forever
 *
 * A single transient failure permanently blocked that portfolio and date from
 * the UI. Resolving the conflict rather than colliding with it is what makes
 * the failure recoverable, and that is the substance of this change.
 *
 * ── What this module deliberately does NOT do ─────────────────────────────
 *
 * It does not replace an existing snapshot unless the caller asks. Trade
 * activity mutates the LATEST snapshot's positions in place --
 * `accepted-trade-service` updates and deletes rows there -- so replacing a
 * snapshot can discard the effect of executed trades. That is a financial
 * judgement, so it is the caller's to make with the facts in hand, which is
 * why the conflict reports how many positions are at stake.
 *
 * It also does not merge two rows for the same symbol. `UNIQUE (snapshot_id,
 * symbol)` forbids them, and deciding how to combine two lots of the same
 * name is a position-keeping decision this module has no business making.
 * It names them and stops.
 */
import { supabase } from '../supabase'

export interface SnapshotConflict {
  /** The snapshot already occupying this portfolio and date. */
  snapshotId: string
  /** How many position rows a replace would delete. Zero means a prior attempt half-completed. */
  positionCount: number
  /** What wrote it: `manual_upload`, `api_sync`, a custodian feed. */
  source: string | null
  snapshotDate: string
}

export interface HoldingsSnapshotWriteParams {
  portfolioId: string
  organizationId: string
  snapshotDate: string
  source: string
  uploadedBy: string
  totalMarketValue: number | null
  totalPositions: number
  /** Already resolved and validated. `snapshot_id` is filled in here. */
  positionRows: Array<Record<string, unknown>>
  /**
   * Replace a snapshot that already exists for this portfolio and date.
   * Absent or false, an existing snapshot is reported rather than overwritten.
   */
  replaceExisting?: boolean
}

export type HoldingsSnapshotWriteResult =
  | {
      ok: true
      snapshotId: string
      /** True when an existing snapshot's positions were deleted to make room. */
      replaced: boolean
      /** Position rows removed by the replace. Zero on a first upload. */
      removedPositions: number
    }
  | {
      ok: false
      reason: 'conflict'
      conflict: SnapshotConflict
    }
  | {
      ok: false
      reason: 'duplicate_symbols'
      symbols: string[]
    }
  | {
      ok: false
      /**
       * A position row is missing a column the table will not accept a row
       * without. Refused BEFORE the snapshot row is created, so no
       * half-written snapshot is left behind.
       */
      reason: 'missing_required_columns'
      /** First offender per row, capped. `index` is into `positionRows`. */
      missing: Array<{ index: number; column: string }>
    }
  | {
      /**
       * The existing positions could not all be removed, and no error was
       * returned: RLS scopes DELETE on this table to active org admins, so a
       * member without that role deletes nothing silently. Distinguished from
       * `clear_failed` because the user needs a different thing to happen --
       * someone with the role has to do it, not a retry.
       */
      ok: false
      reason: 'clear_forbidden'
      removed: number
      expected: number
      snapshotId: string
    }
  | {
      ok: false
      reason: 'snapshot_failed' | 'clear_failed' | 'positions_failed'
      message: string
      /**
       * Present when the snapshot row exists but its positions do not. The
       * caller can retry with `replaceExisting: true`; nothing is stuck.
       */
      snapshotId?: string
    }

/**
 * The symbols that appear more than once, in first-seen order. Empty when the
 * payload is clean. Comparison matches the DB: the stored, upper-cased symbol.
 */
/**
 * The columns `portfolio_holdings_positions` will not accept a row without.
 *
 * Read off production's schema, not guessed: NOT NULL with no DEFAULT. Every
 * other column is nullable or defaulted, including `shares` (DEFAULT 0) and,
 * notably, `organization_id` -- see the note at the insert site.
 */
const REQUIRED_POSITION_COLUMNS = ['portfolio_id', 'symbol'] as const

/**
 * Rows that cannot be inserted, with the column each one is missing.
 *
 * ── Why this check belongs HERE, before anything is written ──────────────
 *
 * `positionRows` is typed `Array<Record<string, unknown>>` -- an untyped bag
 * whose doc comment says "already resolved and validated". That comment is
 * not a check, and nothing downstream performed one. A row missing
 * `portfolio_id` or `symbol` therefore reached `.insert()`, where Postgres
 * rejected the whole statement on a NOT NULL violation.
 *
 * By then the snapshot ROW ALREADY EXISTS, with no positions under it. The
 * code at the insert site acknowledges that state and calls it recoverable,
 * which it is -- but it is also avoidable, and the reasoning is already
 * written two checks above this one, about duplicate symbols:
 *
 *   "Checked before anything is written. The DB would reject these anyway,
 *    on UNIQUE (snapshot_id, symbol), but only after the snapshot row had
 *    been created -- which is precisely the half-written state worth
 *    avoiding."
 *
 * Identical argument, a gap in a principle this module had already stated.
 * This is what surfaced the gap: under the authoritative database typing,
 * `.insert(rows)` at this module's line 317 reports TS2769, because
 * `Record<string, unknown>` cannot satisfy a real Insert type. The compiler
 * was right, and it was right about something that can bite today.
 *
 * `snapshot_id` is NOT in the required list even though the column is NOT
 * NULL: this module supplies it itself, after the snapshot exists. Requiring
 * callers to pass it would be wrong.
 *
 * Reports the FIRST missing column per row rather than all of them, and caps
 * the list, because the caller renders this to a person uploading a file and
 * "row 4 is missing symbol" is actionable where four hundred lines are not.
 */
export function rowsMissingRequiredColumns(
  rows: Array<Record<string, unknown>>,
  limit = 5,
): Array<{ index: number; column: string }> {
  const bad: Array<{ index: number; column: string }> = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    for (const column of REQUIRED_POSITION_COLUMNS) {
      const value = row?.[column]
      // Null, undefined and empty string are all rejected. An empty `symbol`
      // satisfies NOT NULL and is still not a position; it would also collide
      // with every other empty symbol on UNIQUE (snapshot_id, symbol).
      const present = typeof value === 'string' ? value.trim().length > 0 : value != null
      if (!present) {
        bad.push({ index: i, column })
        break
      }
    }
    if (bad.length >= limit) break
  }
  return bad
}

export function duplicateSymbolsIn(rows: Array<{ symbol?: unknown }>): string[] {
  const seen = new Set<string>()
  const dupes: string[] = []
  for (const row of rows) {
    const symbol = typeof row.symbol === 'string' ? row.symbol : null
    if (!symbol) continue
    if (seen.has(symbol)) {
      if (!dupes.includes(symbol)) dupes.push(symbol)
      continue
    }
    seen.add(symbol)
  }
  return dupes
}

/**
 * The snapshot already holding this portfolio and date, or null.
 *
 * Read before writing rather than after failing, so the caller can describe
 * the conflict instead of relaying a constraint name.
 */
export async function findSnapshotConflict(
  portfolioId: string,
  snapshotDate: string,
  /**
   * Used to scope the position count explicitly, on top of RLS. All 1,199
   * position rows in production carry one, so the filter hides nothing.
   * The SNAPSHOT lookup is deliberately NOT scoped this way: three snapshot
   * rows have a null `organization_id`, and filtering would make those dates
   * look free when they are occupied.
   */
  organizationId: string,
): Promise<SnapshotConflict | null> {
  const { data: existing } = await supabase
    .from('portfolio_holdings_snapshots')
    .select('id, source, snapshot_date')
    .eq('portfolio_id', portfolioId)
    .eq('snapshot_date', snapshotDate)
    .maybeSingle()

  if (!existing) return null

  const snapshotId = (existing as { id: string }).id

  // Counted, not read from `total_positions`. That column is written once at
  // upload and never maintained, so trade activity leaves it stale -- three
  // snapshots in production already disagree with their own row count.
  const { count } = await supabase
    .from('portfolio_holdings_positions')
    .select('id', { count: 'exact', head: true })
    .eq('snapshot_id', snapshotId)
    .eq('organization_id', organizationId)

  return {
    snapshotId,
    positionCount: count ?? 0,
    source: (existing as { source: string | null }).source ?? null,
    snapshotDate: (existing as { snapshot_date: string }).snapshot_date,
  }
}

/**
 * Write one dated snapshot and its positions.
 *
 * Returns a result rather than throwing, because "a snapshot already exists
 * for this date" is a question for the person uploading, not an exception.
 */
export async function writeHoldingsSnapshot(
  params: HoldingsSnapshotWriteParams,
): Promise<HoldingsSnapshotWriteResult> {
  const {
    portfolioId,
    organizationId,
    snapshotDate,
    source,
    uploadedBy,
    totalMarketValue,
    totalPositions,
    positionRows,
    replaceExisting = false,
  } = params

  // Checked before anything is written. The DB would reject these anyway, on
  // UNIQUE (snapshot_id, symbol), but only after the snapshot row had been
  // created -- which is precisely the half-written state worth avoiding.
  const dupes = duplicateSymbolsIn(positionRows as Array<{ symbol?: unknown }>)
  if (dupes.length > 0) {
    return { ok: false, reason: 'duplicate_symbols', symbols: dupes }
  }

  // Same reasoning as the duplicate check above, for the columns the table
  // will not accept a row without. Before the snapshot upsert, so a malformed
  // payload cannot leave an empty snapshot behind for the date.
  const missing = rowsMissingRequiredColumns(positionRows)
  if (missing.length > 0) {
    return { ok: false, reason: 'missing_required_columns', missing }
  }

  const conflict = await findSnapshotConflict(portfolioId, snapshotDate, organizationId)

  if (conflict && !replaceExisting) {
    return { ok: false, reason: 'conflict', conflict }
  }

  const snapshotPayload = {
    portfolio_id: portfolioId,
    organization_id: organizationId,
    snapshot_date: snapshotDate,
    source,
    total_market_value: totalMarketValue || null,
    total_positions: totalPositions,
    uploaded_by: uploadedBy,
  }

  // Upsert on the constraint the schema already declares. On a first upload
  // this inserts; on a replace it refreshes the totals on the row that is
  // already there, so the snapshot's id -- and anything referencing it --
  // survives the replace.
  const { data: snapshot, error: snapErr } = await supabase
    .from('portfolio_holdings_snapshots')
    .upsert(snapshotPayload, { onConflict: 'portfolio_id,snapshot_date' })
    .select('id')
    .single()

  if (snapErr || !snapshot) {
    return {
      ok: false,
      reason: 'snapshot_failed',
      message: snapErr?.message || 'Snapshot write returned no row',
    }
  }

  const snapshotId = (snapshot as { id: string }).id

  let removedPositions = 0
  if (conflict) {
    /*
     * The rows are asked for back, not just deleted.
     *
     * RLS on this table scopes DELETE to
     *
     *     organization_id = current_org_id() AND is_active_org_admin_of_current_org()
     *
     * so a member who is not an org admin gets a delete that removes NOTHING
     * and reports no error, because a row the policy hides is simply not a
     * row the statement matched. Without the `select`, that silent no-op
     * would fall through to the insert, collide with
     * UNIQUE (snapshot_id, symbol), and be reported as "the positions could
     * not be saved" -- a message about the wrong thing entirely, telling the
     * user to retry something that will never work for them.
     *
     * So the deleted rows are counted and checked against what was there.
     */
    const { data: cleared, error: clearErr } = await supabase
      .from('portfolio_holdings_positions')
      .delete()
      .eq('snapshot_id', snapshotId)
      .eq('organization_id', organizationId)
      .select('id')

    if (clearErr) {
      // The old positions are still there and the new ones are not. Reported
      // as a failure, which is honest: nothing was replaced.
      return {
        ok: false,
        reason: 'clear_failed',
        message: clearErr.message,
        snapshotId,
      }
    }

    removedPositions = (cleared ?? []).length

    if (removedPositions < conflict.positionCount) {
      return {
        ok: false,
        reason: 'clear_forbidden',
        removed: removedPositions,
        expected: conflict.positionCount,
        snapshotId,
      }
    }
  }

  const rows = positionRows.map(row => ({ ...row, snapshot_id: snapshotId }))

  // org-scope-exempt: organization_id is derived by
  // trg_enforce_holdings_position_org_id from the portfolio.
  const { error: posErr } = await supabase
    .from('portfolio_holdings_positions')
    .insert(rows)

  if (posErr) {
    // The snapshot row exists with no positions under it. Recoverable: the
    // next attempt finds the conflict and can replace. Before this module
    // that state was terminal for the date.
    return {
      ok: false,
      reason: 'positions_failed',
      message: posErr.message,
      snapshotId,
    }
  }

  return { ok: true, snapshotId, replaced: !!conflict, removedPositions }
}

/**
 * Thrown by callers that must signal through an exception, such as a
 * react-query mutation, while still handing the UI the facts it needs to
 * offer a replace. Carries the conflict rather than only a message.
 */
export class HoldingsSnapshotConflictError extends Error {
  readonly conflict: SnapshotConflict

  constructor(conflict: SnapshotConflict, message: string) {
    super(message)
    this.name = 'HoldingsSnapshotConflictError'
    this.conflict = conflict
  }
}

export function isSnapshotConflictError(
  err: unknown,
): err is HoldingsSnapshotConflictError {
  return err instanceof HoldingsSnapshotConflictError
}

/**
 * What to tell the person uploading. Plain language, no constraint names, no
 * em dashes.
 */
export function describeWriteFailure(
  result: Extract<HoldingsSnapshotWriteResult, { ok: false }>,
): string {
  switch (result.reason) {
    case 'conflict': {
      const { snapshotDate, positionCount } = result.conflict
      const held =
        positionCount === 0
          ? 'It has no positions, which means an earlier upload for this date did not finish.'
          : `It holds ${positionCount} position${positionCount === 1 ? '' : 's'}.`
      return `This portfolio already has holdings for ${snapshotDate}. ${held} Uploading again will replace them.`
    }
    case 'duplicate_symbols':
      return `This file lists the same symbol more than once: ${result.symbols.join(', ')}. Each symbol needs one row per day. Combine the duplicate rows and upload again.`
    case 'missing_required_columns': {
      // Row numbers are 1-based here and 0-based in the result, because the
      // person is reading a file whose first row is row 1.
      const named = result.missing
        .map(m => `row ${m.index + 1} has no ${m.column === 'symbol' ? 'symbol' : 'portfolio'}`)
        .join(', ')
      return `Some rows in this file are incomplete, so nothing was saved: ${named}. Fill those in and upload again.`
    }
    case 'snapshot_failed':
      return `Could not record the snapshot for this date, so nothing was saved. ${result.message}`
    case 'clear_failed':
      return `Could not clear the existing holdings for this date, so nothing was changed. The previous holdings are still in place. ${result.message}`
    case 'clear_forbidden': {
      // Stated by what actually happened. With this table's RLS the delete is
      // all or nothing, so `removed === 0` is the case in practice, but a
      // partial removal must not be described as "nothing was changed".
      const state =
        result.removed === 0
          ? 'Nothing was changed and the previous holdings are still in place.'
          : `${result.removed} of ${result.expected} existing positions were removed before it stopped, so this date is now incomplete. Uploading again as an administrator will finish the replacement.`
      return `Replacing holdings that are already on file needs an organization administrator. ${state}`
    }
    case 'positions_failed':
      return `The snapshot was recorded but its positions could not be saved, so this date currently has no holdings. Uploading the file again will fix it. ${result.message}`
  }
}
