/**
 * Saving a table column's content source, against the unique index production
 * actually has.
 *
 * ── Why this is not an upsert ────────────────────────────────────────────
 *
 * `useColumnContentSource` used to write this with
 *
 *     .upsert(row, { onConflict: 'user_id,list_id,column_id' })
 *
 * and the index that enforces uniqueness on the table is
 *
 *     CREATE UNIQUE INDEX idx_column_content_sources_unique
 *       ON table_column_content_sources
 *       (user_id, COALESCE(list_id, '00000000-0000-0000-0000-000000000000'), column_id)
 *
 * The COALESCE is deliberate and correct: a global config has `list_id IS
 * NULL`, and a plain unique index would treat every NULL as distinct, so one
 * reader could accumulate unlimited "global" configs for the same column.
 *
 * But an index whose second key is an EXPRESSION cannot be named as a conflict
 * target through PostgREST, which takes column NAMES only; Postgres will not
 * infer an expression index from a bare column list. So the write could only
 * ever fail:
 *
 *     42P10  there is no unique or exclusion constraint matching the
 *            ON CONFLICT specification
 *
 * which PostgREST returns as HTTP 400. Measured on 2026-12-10:
 * `table_column_content_sources` holds 0 rows across all 27 organisations, so
 * no reader has ever successfully saved a content source. This is the same
 * defect that stopped `price_history_cache` ingestion, found by auditing every
 * conflict target in the repository against production's unique indexes.
 *
 * ── Why update-then-insert rather than a different conflict target ───────
 *
 * There is no column list that names this index, so there is no target to move
 * to. The alternative would be a migration adding a second, plain unique index
 * — more enforcement to keep in step for a read-modify-write this small.
 *
 * The ordering matters: UPDATE first. An insert-first version would fail with
 * 23505 on the normal path (changing an existing config) and need the fallback
 * every time, which is the slow path doing the common work.
 *
 * ── The race, and why it is handled rather than ignored ─────────────────
 *
 * Two tabs changing the same column's source at once can both miss on the
 * UPDATE and both reach the INSERT; one gets 23505. The right answer to that
 * is the UPDATE, which is what this retries. Surfacing the 23505 would show a
 * save failure for a row that exists and would have accepted the write.
 *
 * ── Tenant posture ──────────────────────────────────────────────────────
 *
 * `table_column_content_sources` is per-USER state, not org-owned: RLS is
 * enabled with one ALL policy, `auth.uid() = user_id` in both USING and WITH
 * CHECK. So UPDATE reaches only the caller's own rows, and the filter here is
 * belt-and-braces rather than the boundary. Unchanged by this file.
 *
 * Takes its client as an argument so it runs under vitest with a stub, without
 * React or a live database. Same reason as `unread-direct-messages.ts`.
 */
import { supabase as defaultClient } from '../supabase'

export type ContentSourceType = 'default' | 'our_view' | 'individual' | 'combined'

export interface ContentSourceWrite {
  userId: string
  columnId: string
  /** `null` for the reader's global config for this column. */
  listId: string | null
  sourceType: Exclude<ContentSourceType, 'default'>
  sourceUserIds: string[]
  /** Injected so a test does not race the clock. */
  now?: string
}

/** Postgres unique-violation. The only insert failure that means "update it". */
export const UNIQUE_VIOLATION = '23505'

/**
 * ── Why this module declares its own client shape ───────────────────────
 *
 * `createClient<Database>` resolves its schema generic to `never`:
 * `src/types/database.ts` is inert, and a table it DOES declare is typed
 * exactly as badly as one it never mentions. The effect is that every write
 * payload in this repository is checked against `never`, which produces 425
 * `TS2769: No overload matches this call` diagnostics and checks nothing.
 *
 * So the three statements this module sends are declared here. That is not a
 * dodge around the diagnostic count: it means these payloads ARE checked --
 * misspell `source_user_ids` and this stops compiling, which is true of no
 * other Supabase write in the application.
 *
 * The single cast is at the seam below and is explicit about what it asserts:
 * the real client implements these three statements, which it does; only the
 * GENERATED types cannot say so. Nothing here is `any`.
 */
interface PostgrestResult<T> {
  data: T | null
  error: { code?: string; message?: string } | null
}

interface Filtered<T> extends PromiseLike<PostgrestResult<T>> {
  eq(column: string, value: string): Filtered<T>
  /** `.eq(col, null)` compares to NULL and matches nothing; `.is` is the filter. */
  is(column: string, value: null): Filtered<T>
  select(columns: string): Filtered<Array<{ id: string }>>
}

interface ContentSourceRow {
  user_id: string
  column_id: string
  list_id: string | null
  source_type: string
  source_user_ids: string[]
  updated_at: string
}

interface ContentSourceClient {
  from(table: 'table_column_content_sources'): {
    update(payload: Partial<ContentSourceRow>): Filtered<null>
    insert(payload: ContentSourceRow): PromiseLike<PostgrestResult<null>>
    delete(): Filtered<null>
  }
}

type Client = ContentSourceClient

/**
 * The application client, described by the contract above.
 *
 * `as unknown as` rather than `as`: the generated type resolves to `never`, so
 * TypeScript considers the two unrelated rather than merely different. The
 * assertion is about the generated types being wrong, not about the runtime.
 */
const appClient = defaultClient as unknown as ContentSourceClient

export type ContentSourceWriteOutcome = 'updated' | 'inserted' | 'updated_after_race'

/**
 * Point one column at one content source for one reader.
 *
 * Resolves with which path wrote, so a caller (and a test) can tell an update
 * from an insert. Rejects with the PostgrestError on a real failure.
 */
export async function writeColumnContentSource(
  write: ContentSourceWrite,
  client: Client = appClient,
): Promise<ContentSourceWriteOutcome> {
  const updatedAt = write.now ?? new Date().toISOString()

  const updateExisting = () => {
    const query = client
      .from('table_column_content_sources')
      .update({
        source_type: write.sourceType,
        source_user_ids: write.sourceUserIds,
        updated_at: updatedAt,
      })
      .eq('user_id', write.userId)
      .eq('column_id', write.columnId)

    // `.eq('list_id', null)` is not the same filter as `.is('list_id', null)`:
    // the first compares to NULL and matches nothing. The global config is the
    // common case, so getting this wrong would make every global save insert a
    // duplicate the index then refuses.
    return write.listId
      ? query.eq('list_id', write.listId)
      : query.is('list_id', null)
  }

  const updated = await updateExisting().select('id')
  if (updated.error) throw updated.error
  if (updated.data && updated.data.length > 0) return 'updated'

  const inserted = await client.from('table_column_content_sources').insert({
    user_id: write.userId,
    column_id: write.columnId,
    list_id: write.listId,
    source_type: write.sourceType,
    source_user_ids: write.sourceUserIds,
    updated_at: updatedAt,
  })

  if (!inserted.error) return 'inserted'
  if (inserted.error.code !== UNIQUE_VIOLATION) throw inserted.error

  const retried = await updateExisting()
  if (retried.error) throw retried.error
  return 'updated_after_race'
}

/**
 * Reverting a column to its default REMOVES the config rather than storing
 * `'default'`, which is why this is a delete and not a write of that value.
 * It lives here so both halves of the mutation share the one list_id filter
 * that has to be `.is()` rather than `.eq()`.
 */
export async function clearColumnContentSource(
  write: Pick<ContentSourceWrite, 'userId' | 'columnId' | 'listId'>,
  client: Client = appClient,
): Promise<void> {
  const query = client
    .from('table_column_content_sources')
    .delete()
    .eq('user_id', write.userId)
    .eq('column_id', write.columnId)

  const { error } = await (write.listId
    ? query.eq('list_id', write.listId)
    : query.is('list_id', null))

  if (error) throw error
}
