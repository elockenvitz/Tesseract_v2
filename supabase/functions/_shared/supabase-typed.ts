/**
 * Statement contracts for Edge Function writes, so that a payload is actually
 * checked.
 *
 * ── The problem ───────────────────────────────────────────────────────────
 *
 * Edge Functions call `createClient(url, key)` with no schema generic. In
 * `@supabase/supabase-js@2` that resolves the row type for any table name to
 * `never`, so every payload is checked against `never` -- which checks
 * nothing -- and every property read off a result is a diagnostic.
 *
 * Measured: all 47 diagnostics in `docs/audit/edge-diagnostics-baseline.json`
 * are this one cause, in exactly two files, and every one of them is
 * `Property '<x>' does not exist on type 'never'` or the insert/update
 * equivalent. It is the same defect as the frontend's `createClient<Database>`
 * resolving to `never`, arrived at from the other direction: there a declared
 * schema collapses, here none is declared at all.
 *
 * ── Why this is a SEPARATE file from src/lib/supabase-typed.ts ────────────
 *
 * Deliberate duplication, not an oversight. Deno resolves modules by URL and
 * requires the `.ts` extension; the frontend module is resolved by the Vite
 * bundler and imports nothing. A relative import across the boundary would
 * pull a frontend file into the deploy graph of sixteen functions that hold
 * `service_role` clients, which is a worse trade than copying forty lines of
 * type declarations.
 *
 * The two must stay in step in SHAPE only. Neither imports the other, and
 * neither has runtime behaviour beyond one cast.
 *
 * ── What the cast asserts ─────────────────────────────────────────────────
 *
 * That the real client implements these statements. It does; it is only the
 * types that cannot say so. `as unknown as` because the generated row type is
 * `never`, which TypeScript treats as unrelated rather than merely different.
 * Nothing here is `any`, and the cast is in one place.
 *
 * ── Deliberately narrow ───────────────────────────────────────────────────
 *
 * The surface below covers what the adopting functions use and no more. A
 * missing operator is a compile error at the call site, which is the right
 * outcome: it says "add it, with its real signature" rather than widening to
 * `any` and taking the checking away again.
 */

/** The shape of a PostgREST error as these functions read it. */
export interface PostgrestLikeError {
  code?: string
  message?: string
  details?: string | null
  hint?: string | null
}

/**
 * A result, as a DISCRIMINATED UNION rather than two independently nullable
 * fields, so the ordinary guard narrows:
 *
 *     const { data, error } = await db.from('t').insert(row).select('id')
 *     if (error) throw error
 *     data[0].id          // non-null HERE, because `error` was ruled out
 *
 * Written `{ data: T | null; error: E | null }` instead, that last line is
 * "possibly null" even though the line above proved otherwise, and the only
 * ways out are a `!` or a redundant check at every call site -- which is how
 * a contract stops checking anything.
 */
export type PostgrestResult<T> =
  | { data: T; error: null }
  | { data: null; error: PostgrestLikeError }

export type FilterValue = string | number | boolean | null

type Unwrap<T> = T extends readonly (infer E)[] ? E : T

/**
 * `PromiseLike`, not `Promise`: a PostgREST builder is thenable but is not a
 * Promise, so `.catch(...)` is not available on it. Typing it as a Promise
 * makes `.catch` look callable; reaching for it throws
 * `TypeError: ....catch is not a function`, which cost this repository a
 * false HTTP 500 on holdings ingestion.
 */
export interface Filter<T> extends PromiseLike<PostgrestResult<T>> {
  eq(column: string, value: Exclude<FilterValue, null>): Filter<T>
  neq(column: string, value: Exclude<FilterValue, null>): Filter<T>
  is(column: string, value: null | boolean): Filter<T>
  in(column: string, values: readonly (string | number)[]): Filter<T>
  gt(column: string, value: string | number): Filter<T>
  gte(column: string, value: string | number): Filter<T>
  lt(column: string, value: string | number): Filter<T>
  lte(column: string, value: string | number): Filter<T>
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): Filter<T>
  limit(count: number): Filter<T>
  range(from: number, to: number): Filter<T>
  select<R>(columns: string): Filter<R>
  single<R = Unwrap<T>>(): PromiseLike<PostgrestResult<R>>
  maybeSingle<R = Unwrap<T>>(): PromiseLike<PostgrestResult<R | null>>
}

export interface Write<Row> extends PromiseLike<PostgrestResult<null>> {
  select<R>(columns: string): Filter<R>
  select(): Filter<Row[]>
}

export interface UpsertOptions {
  onConflict?: string
  ignoreDuplicates?: boolean
}

export interface TypedTable<Row> {
  select<R = Row[]>(columns?: string): Filter<R>
  insert(payload: Row | readonly Row[]): Write<Row>
  update(payload: Partial<Row>): Filter<null>
  upsert(payload: Row | readonly Row[], options?: UpsertOptions): Write<Row>
  delete(): Filter<null>
}

/**
 * `Tables extends object`, NOT `Record<string, object>`.
 *
 * An `interface` does not satisfy `Record<string, object>`, because TypeScript
 * gives an implicit index signature to type aliases and not to interfaces.
 * Constraining it that way produced six TS2344s in the frontend lane, on a run
 * where the diagnostic total FELL -- so an aggregate ceiling saw nothing.
 */
export type TypedClient<Tables extends object> = {
  from<K extends keyof Tables & string>(table: K): TypedTable<Tables[K]>
}

export function typedClient<Tables extends object>(client: unknown): TypedClient<Tables> {
  return client as unknown as TypedClient<Tables>
}
