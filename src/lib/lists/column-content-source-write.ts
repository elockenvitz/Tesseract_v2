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
 * ── Why this module declares the rows it writes ─────────────────────────
 *
 * `createClient<Database>` resolves its schema generic to `never`:
 * `src/types/database.ts` is inert, and a table it DOES declare is typed
 * exactly as badly as one it never mentions. The effect is that every write
 * payload in this repository is checked against `never`, which checks nothing
 * -- misspell `source_user_ids` and it compiles, ships, and drops the field.
 *
 * So this module declares its row and gets a client restricted to it. The
 * payload IS checked here.
 *
 * The builder plumbing used to live inline in this file, about forty lines of
 * it for three statements. It now comes from `src/lib/supabase-typed.ts`,
 * which holds the single documented cast for the whole repository, so
 * adopting the same protection elsewhere costs a row interface rather than a
 * copy of the plumbing. Behaviour here is unchanged -- the tests in
 * `__tests__/column-content-source-write.test.ts` are the proof of that.
 */
import { typedClient } from '../supabase-typed'

interface ContentSourceRow {
  user_id: string
  column_id: string
  list_id: string | null
  source_type: string
  source_user_ids: string[]
  updated_at: string
}

interface ContentSourceTables {
  table_column_content_sources: ContentSourceRow
}

type Client = ReturnType<typeof typedClient<ContentSourceTables>>

const appClient = typedClient<ContentSourceTables>(defaultClient)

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

  // The type parameter is required: nothing can infer a row shape from a
  // `select` string, so without it the result is `{}` and `.length` below does
  // not exist on it.
  const updated = await updateExisting().select<Array<{ id: string }>>('id')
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
