/**
 * The content-source write, against a stub client.
 *
 * Asserted through a stub rather than against source text because the thing
 * worth protecting is not the absence of the string `onConflict` -- it is the
 * SEQUENCE of statements the database sees, and which filter each one carries.
 * Source text cannot show either, and the defect being fixed here was invisible
 * in source: `onConflict: 'user_id,list_id,column_id'` reads as correct and
 * names an index that does not exist.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../supabase', () => ({ supabase: {} }))

import {
  writeColumnContentSource,
  clearColumnContentSource,
  UNIQUE_VIOLATION,
} from '../column-content-source-write'

const USER = 'user-1'
const COLUMN = 'thesis'
const LIST = '11111111-1111-1111-1111-111111111111'

type Step = { verb: string; filters: unknown[][]; payload?: unknown; options?: unknown }

interface StubOptions {
  /** Rows the UPDATE reports as changed, in call order. */
  updateReturns?: Array<Array<{ id: string }>>
  updateError?: { code: string } | null
  insertError?: { code: string } | null
}

/**
 * A client that records every statement and the filters attached to it.
 *
 * `options` is captured on purpose: it is how the test proves no conflict
 * target is sent. A target naming no index is a 400, so an upsert reappearing
 * here is the regression.
 */
function stubClient(options: StubOptions = {}) {
  const steps: Step[] = []
  let updateCalls = 0

  const builder = (step: Step, settle: () => { data: unknown; error: unknown }) => {
    const self: Record<string, unknown> = {}
    Object.assign(self, {
      eq: (c: string, v: unknown) => {
        step.filters.push(['eq', c, v])
        return self
      },
      is: (c: string, v: unknown) => {
        step.filters.push(['is', c, v])
        return self
      },
      select: () => self,
      then: (resolve: (r: unknown) => unknown) => Promise.resolve(settle()).then(resolve),
    })
    return self
  }

  const client = {
    from: (table: string) => ({
      update: (payload: unknown) => {
        const step: Step = { verb: `update:${table}`, filters: [], payload }
        steps.push(step)
        const call = updateCalls
        updateCalls += 1
        return builder(step, () => ({
          data: options.updateError ? null : (options.updateReturns?.[call] ?? []),
          error: options.updateError ?? null,
        }))
      },
      insert: (payload: unknown) => {
        const step: Step = { verb: `insert:${table}`, filters: [], payload }
        steps.push(step)
        return builder(step, () => ({ data: null, error: options.insertError ?? null }))
      },
      delete: () => {
        const step: Step = { verb: `delete:${table}`, filters: [] }
        steps.push(step)
        return builder(step, () => ({ data: null, error: null }))
      },
      upsert: (payload: unknown, opts: unknown) => {
        const step: Step = { verb: `upsert:${table}`, filters: [], payload, options: opts }
        steps.push(step)
        return builder(step, () => ({ data: null, error: null }))
      },
    }),
  }

  return { client: client as never, steps }
}

const base = {
  userId: USER,
  columnId: COLUMN,
  sourceType: 'our_view' as const,
  sourceUserIds: [],
  now: '2026-12-10T00:00:00.000Z',
}

describe('writeColumnContentSource', () => {
  it('sends no upsert, because no column list names the unique index', async () => {
    const { client, steps } = stubClient({ updateReturns: [[{ id: 'row-1' }]] })

    await writeColumnContentSource({ ...base, listId: null }, client)

    expect(
      steps.map((s) => s.verb),
      'an upsert here is a 42P10: the index third key is COALESCE(list_id, ...)',
    ).not.toContain('upsert:table_column_content_sources')
    expect(steps.every((s) => s.options === undefined)).toBe(true)
  })

  it('UPDATES first and stops there when a config already exists', async () => {
    const { client, steps } = stubClient({ updateReturns: [[{ id: 'row-1' }]] })

    const outcome = await writeColumnContentSource({ ...base, listId: null }, client)

    expect(outcome).toBe('updated')
    expect(steps.map((s) => s.verb)).toEqual(['update:table_column_content_sources'])
    expect(steps[0].payload).toEqual({
      source_type: 'our_view',
      source_user_ids: [],
      updated_at: '2026-12-10T00:00:00.000Z',
    })
  })

  it('matches a global config with IS NULL, not = NULL', async () => {
    const { client, steps } = stubClient({ updateReturns: [[{ id: 'row-1' }]] })

    await writeColumnContentSource({ ...base, listId: null }, client)

    expect(steps[0].filters).toEqual([
      ['eq', 'user_id', USER],
      ['eq', 'column_id', COLUMN],
      ['is', 'list_id', null],
    ])
  })

  it('matches a list-scoped config on that list id', async () => {
    const { client, steps } = stubClient({ updateReturns: [[{ id: 'row-1' }]] })

    await writeColumnContentSource({ ...base, listId: LIST }, client)

    expect(steps[0].filters).toEqual([
      ['eq', 'user_id', USER],
      ['eq', 'column_id', COLUMN],
      ['eq', 'list_id', LIST],
    ])
  })

  it('INSERTS when the update changed nothing, carrying the full key', async () => {
    const { client, steps } = stubClient({ updateReturns: [[]] })

    const outcome = await writeColumnContentSource({ ...base, listId: LIST }, client)

    expect(outcome).toBe('inserted')
    expect(steps.map((s) => s.verb)).toEqual([
      'update:table_column_content_sources',
      'insert:table_column_content_sources',
    ])
    expect(steps[1].payload).toEqual({
      user_id: USER,
      column_id: COLUMN,
      list_id: LIST,
      source_type: 'our_view',
      source_user_ids: [],
      updated_at: '2026-12-10T00:00:00.000Z',
    })
  })

  it('re-runs the update when another tab inserted the row first', async () => {
    const { client, steps } = stubClient({
      updateReturns: [[], [{ id: 'row-1' }]],
      insertError: { code: UNIQUE_VIOLATION },
    })

    const outcome = await writeColumnContentSource({ ...base, listId: null }, client)

    expect(outcome).toBe('updated_after_race')
    expect(steps.map((s) => s.verb)).toEqual([
      'update:table_column_content_sources',
      'insert:table_column_content_sources',
      'update:table_column_content_sources',
    ])
    // The retry carries the same filter as the first attempt. A retry that
    // dropped the list_id predicate would overwrite the reader's OTHER config
    // for the same column.
    expect(steps[2].filters).toEqual(steps[0].filters)
  })

  it('surfaces an insert failure that is not a unique violation', async () => {
    const { client } = stubClient({
      updateReturns: [[]],
      insertError: { code: '42501' },
    })

    await expect(
      writeColumnContentSource({ ...base, listId: null }, client),
    ).rejects.toEqual({ code: '42501' })
  })

  it('surfaces an update failure rather than inserting a second row', async () => {
    const { client, steps } = stubClient({ updateError: { code: '42501' } })

    await expect(
      writeColumnContentSource({ ...base, listId: null }, client),
    ).rejects.toEqual({ code: '42501' })

    expect(steps.map((s) => s.verb)).toEqual(['update:table_column_content_sources'])
  })
})

describe('clearColumnContentSource', () => {
  it('deletes the global config with IS NULL', async () => {
    const { client, steps } = stubClient()

    await clearColumnContentSource({ userId: USER, columnId: COLUMN, listId: null }, client)

    expect(steps.map((s) => s.verb)).toEqual(['delete:table_column_content_sources'])
    expect(steps[0].filters).toEqual([
      ['eq', 'user_id', USER],
      ['eq', 'column_id', COLUMN],
      ['is', 'list_id', null],
    ])
  })

  it('deletes only the named list config when one is given', async () => {
    const { client, steps } = stubClient()

    await clearColumnContentSource({ userId: USER, columnId: COLUMN, listId: LIST }, client)

    expect(steps[0].filters).toEqual([
      ['eq', 'user_id', USER],
      ['eq', 'column_id', COLUMN],
      ['eq', 'list_id', LIST],
    ])
  })
})
