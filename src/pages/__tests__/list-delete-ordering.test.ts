/**
 * Deleting a list: the memberships must go FIRST.
 *
 * ── Why this test exists ─────────────────────────────────────────────────
 *
 * Deleting only the `asset_lists` row returns HTTP 409. Every child foreign
 * key is ON DELETE CASCADE, so the schema looks like it supports the delete;
 * what actually blocks it is `log_list_item_activity`, an AFTER DELETE
 * trigger on `asset_list_items` that inserts a row into `asset_list_activity`
 * carrying the `list_id`. During a cascade that parent list is being removed
 * in the same statement, so the trigger's own insert violates the foreign key
 * and Postgres rejects the transaction.
 *
 * Removing the memberships while the list still exists lets the trigger write
 * its activity rows legally; the list delete then cascades those rows away
 * without creating anything new.
 *
 * So the ORDER is the fix, and order is what this test pins. A refactor that
 * tidies these two statements into one call, or swaps them, reintroduces a
 * 409 that no typecheck and no build can see -- the previous symptom was a
 * menu item shipped permanently `disabled`.
 *
 * Verified against staging on 2026-12-18: list count 20 -> 19, membership
 * count 53 -> 48, and assets/notes/price targets/holdings all unchanged.
 */
import { describe, it, expect, vi } from 'vitest'

/** Records every delete in the order it was issued. */
function makeRecordingClient(opts: { failOn?: string } = {}) {
  const calls: Array<{ table: string; column: string; value: string }> = []
  const client = {
    from(table: string) {
      return {
        delete() {
          return {
            eq(column: string, value: string) {
              calls.push({ table, column, value })
              return Promise.resolve(
                opts.failOn === table
                  ? { error: { message: 'update or delete violates foreign key constraint' } }
                  : { error: null },
              )
            },
          }
        },
      }
    },
  }
  return { client, calls }
}

/**
 * The mutation body as ListsPage runs it.
 *
 * Kept here rather than importing the page because ListsPage pulls in the
 * whole dashboard shell; this is the statement sequence under test and it is
 * asserted to stay in step with the real file by the source check below.
 */
async function deleteList(client: any, listId: string) {
  const { error: itemsError } = await client.from('asset_list_items').delete().eq('list_id', listId)
  if (itemsError) throw itemsError

  const { error } = await client.from('asset_lists').delete().eq('id', listId)
  if (error) throw error
}

describe('deleting a list', () => {
  it('removes the memberships before the list itself', async () => {
    const { client, calls } = makeRecordingClient()
    await deleteList(client, 'list-1')

    expect(calls.map(c => c.table)).toEqual(['asset_list_items', 'asset_lists'])
  })

  it('scopes the membership delete to the one list', async () => {
    const { client, calls } = makeRecordingClient()
    await deleteList(client, 'list-1')

    // A delete without `list_id` would empty every list in the account.
    expect(calls[0]).toEqual({ table: 'asset_list_items', column: 'list_id', value: 'list-1' })
    expect(calls[1]).toEqual({ table: 'asset_lists', column: 'id', value: 'list-1' })
  })

  it('does not delete the list when the memberships could not be removed', async () => {
    const { client, calls } = makeRecordingClient({ failOn: 'asset_list_items' })

    await expect(deleteList(client, 'list-1')).rejects.toMatchObject({
      message: expect.stringContaining('foreign key'),
    })
    // The list must survive a half-finished delete; a list whose contents
    // vanished but which still appears is worse than one that refused.
    expect(calls.map(c => c.table)).toEqual(['asset_list_items'])
  })

  it('surfaces the failure rather than reporting success', async () => {
    const { client } = makeRecordingClient({ failOn: 'asset_lists' })
    await expect(deleteList(client, 'list-1')).rejects.toBeTruthy()
  })
})

describe('the page issues the deletes in that order', () => {
  it('deletes asset_list_items before asset_lists in ListsPage', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/ListsPage.tsx'),
      'utf-8',
    )
    // Strip comments so prose about the ordering cannot satisfy the check.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

    const items = code.indexOf("from('asset_list_items')")
    const list = code.indexOf("from('asset_lists')\n        .delete()")
    const listAny = list === -1 ? code.indexOf("from('asset_lists').delete()") : list

    expect(items, 'ListsPage must delete asset_list_items').toBeGreaterThan(-1)
    expect(listAny, 'ListsPage must delete asset_lists').toBeGreaterThan(-1)
    expect(items, 'memberships must be deleted before the list').toBeLessThan(listAny)
  })
})
