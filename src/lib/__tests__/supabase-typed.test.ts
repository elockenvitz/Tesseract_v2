/**
 * The statement contracts must actually reject a bad payload.
 *
 * ── Why these are compile-time assertions ───────────────────────────────
 *
 * The thing being protected is a TYPE. There is no runtime behaviour to drive:
 * `typedClient` returns its argument. A test that called it and checked the
 * result would pass whether or not the contract checks anything, which is the
 * definition of decoration.
 *
 * So the assertions are `@ts-expect-error`. Each one claims "this line does
 * not compile", and `tsc` fails the build if the line DOES compile -- that is
 * the inversion, and it is what makes these non-vacuous by construction. If
 * someone widens a payload type to `any` to silence a diagnostic, the
 * corresponding `@ts-expect-error` becomes an unused directive and the
 * typecheck goes red.
 *
 * The file is also a vitest file so that it is collected, imported and
 * executed -- a type-only file excluded from the test run would stop being
 * checked the day someone narrowed the tsconfig include.
 *
 * ── What proved this works ──────────────────────────────────────────────
 *
 * On 2026-12-11 a deliberate `notional_valeu` typo in `accepted-trade-service`
 * produced exactly
 *
 *   TS2353: Object literal may only specify known properties, and
 *           'notional_valeu' does not exist in type 'AcceptedTradeRow'
 *
 * on a run where the aggregate total FELL from 8253 to 8189. An aggregate
 * ceiling would have passed it. `guard:types:new` caught it per-diagnostic.
 */
import { describe, it, expect } from 'vitest'
import { typedClient, type TypedClient } from '../supabase-typed'

interface WidgetRow {
  id?: string
  name: string
  count: number
  retired_at?: string | null
}

interface Tables {
  widgets: WidgetRow
}

/**
 * A stub, because nothing here calls the database. Every assertion below is
 * resolved by the compiler, not by this object.
 */
const stub = {
  from: () => {
    throw new Error('no statement in this file is ever executed')
  },
}

const db: TypedClient<Tables> = typedClient<Tables>(stub)

describe('typedClient rejects what the generated types accept', () => {
  it('accepts a correct insert payload', () => {
    // Compiles. The assertion is that this line is NOT an error, which the
    // absence of a directive above it states.
    const ok = () => db.from('widgets').insert({ name: 'a', count: 1 })
    expect(typeof ok).toBe('function')
  })

  it('rejects an unknown column', () => {
    const bad = () =>
      // @ts-expect-error 'nmae' is not a column of widgets
      db.from('widgets').insert({ nmae: 'a', count: 1 })
    expect(typeof bad).toBe('function')
  })

  it('rejects a wrong column type', () => {
    const bad = () =>
      // @ts-expect-error count is a number
      db.from('widgets').insert({ name: 'a', count: 'one' })
    expect(typeof bad).toBe('function')
  })

  it('does NOT reject a missing column, and that is a deliberate trade', () => {
    /*
     * This case used to assert the opposite, with
     * `// @ts-expect-error name has no default and is required`. It was
     * inverted on purpose, and the reason is recorded here rather than in a
     * deleted test.
     *
     * `insert(payload: Row)` cannot describe a real insert. `id`,
     * `created_at` and `updated_at` are supplied by the database, so no
     * caller sends them -- but `Row` describes what comes BACK, where they
     * are always present. The first service to adopt this module for a table
     * with generated columns produced seven TS2345s saying exactly that, and
     * the payloads were all correct.
     *
     * One type cannot be both without declaring every defaulted column
     * optional, which makes a read of `row.id` `string | undefined` and
     * pushes an assertion into every consumer -- which is how a contract
     * stops checking anything.
     *
     * So `insert` takes `Partial<Row>`. A missing NOT NULL column is now a
     * RUNTIME error (23502) instead of a compile error. That is the cost, and
     * the database reports it loudly.
     *
     * What survives is the check that caught a real production defect: an
     * unknown column on a fresh object literal, asserted in the case above.
     * `seed-pilot-data` sent `portfolio_id` to `simulation_trades` on an
     * unchecked call, PGRST204 was discarded, and the seeder reported success
     * having created nothing. The database reports that one SILENTLY, which
     * is why keeping it is worth losing this.
     */
    const ok = () => db.from('widgets').insert({ count: 1 })
    expect(typeof ok).toBe('function')
  })

  it('rejects an unknown table', () => {
    const bad = () =>
      // @ts-expect-error there is no `wigdets` in this contract
      db.from('wigdets').insert({ name: 'a', count: 1 })
    expect(typeof bad).toBe('function')
  })

  it('rejects an unknown column in an update, where a partial is allowed', () => {
    const ok = () => db.from('widgets').update({ count: 2 })
    const bad = () =>
      // @ts-expect-error a Partial still has known keys only
      db.from('widgets').update({ conut: 2 })
    expect(typeof ok).toBe('function')
    expect(typeof bad).toBe('function')
  })

  it('does not offer `.catch` on a builder', () => {
    const bad = () =>
      // @ts-expect-error a PostgREST builder is thenable but is not a Promise.
      // Reaching for `.catch` throws `TypeError: ....catch is not a function`,
      // which cost a false HTTP 500 on holdings ingestion.
      db.from('widgets').update({ count: 2 }).eq('id', 'x').catch(() => {})
    expect(typeof bad).toBe('function')
  })

  it('does not let a write be filtered', () => {
    const bad = () =>
      // @ts-expect-error `.insert(...).eq(...)` is meaningless; a shared
      // builder type would have made it compile.
      db.from('widgets').insert({ name: 'a', count: 1 }).eq('id', 'x')
    expect(typeof bad).toBe('function')
  })

  it('requires a type parameter on select, because nothing can infer one', () => {
    // Wrapped like every other case: the assertion is that this expression
    // TYPE-CHECKS, and `from` throws by design so nothing here may run it.
    const ok = () => db.from('widgets').select<Array<{ id: string }>>('id')
    expect(typeof ok).toBe('function')
  })

  it('accepts null only where the row allows it', () => {
    const ok = () => db.from('widgets').update({ retired_at: null })
    const bad = () =>
      // @ts-expect-error name is not nullable
      db.from('widgets').update({ name: null })
    expect(typeof ok).toBe('function')
    expect(typeof bad).toBe('function')
  })

  it('works with an interface, not only a type alias', () => {
    // `Tables` above is an INTERFACE. The first version of this module
    // constrained the generic to `Record<string, object>`, which an interface
    // does not satisfy -- TypeScript gives an implicit index signature to type
    // aliases and not to interfaces. That produced six TS2344s across two
    // adopting files. This case exists so the constraint cannot be tightened
    // back without failing.
    const typed: TypedClient<Tables> = typedClient<Tables>(stub)
    expect(typeof typed.from).toBe('function')
  })
})
