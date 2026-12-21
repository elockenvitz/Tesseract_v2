/**
 * Statement contracts for Supabase writes, so that a payload is actually
 * checked.
 *
 * ── The problem this exists for ──────────────────────────────────────────
 *
 * `createClient<Database>` resolves its schema generic to `never`.
 * `src/types/database.ts` is inert: a table it DOES declare is typed exactly
 * as badly as one it never mentions. The effect is that **every write payload
 * in this repository is checked against `never`**, which produces hundreds of
 * `TS2769: No overload matches this call` and `TS2345` diagnostics and checks
 * nothing at all.
 *
 * Nothing at all is the part that matters. Misspell a column in an insert and
 * it compiles, ships, and silently drops the field -- on `accepted_trades`
 * that is a financial value going missing from the committed trade record with
 * no error anywhere.
 *
 * ── Why this module rather than a cast per site ──────────────────────────
 *
 * `src/lib/lists/column-content-source-write.ts` proved the method on
 * 2026-12-10 by declaring the three statements it sends. It worked -- the
 * payload is checked and a misspelling stops compiling -- but it declared the
 * whole builder chain inline, about forty lines of plumbing for three
 * statements. Repeating that at 249 write sites is not a plan.
 *
 * So the plumbing lives here once, with ONE documented cast, and a site
 * declares only its own rows:
 *
 *     interface Tables {
 *       accepted_trades: AcceptedTradeInsert
 *     }
 *     const db = typedClient<Tables>(supabase)
 *     await db.from('accepted_trades').insert({ ... })   // CHECKED
 *
 * ── What the cast asserts, precisely ────────────────────────────────────
 *
 * That the real `SupabaseClient` implements these statements. It does; only
 * the GENERATED types cannot say so. The assertion is about the generated
 * types being wrong, not about the runtime being different.
 *
 * `as unknown as` rather than `as`, because the generated type resolves to
 * `never` and TypeScript therefore considers the two unrelated rather than
 * merely different. Nothing here is `any`, and the cast is in exactly one
 * place so there is one thing to re-audit if the generated types are ever
 * fixed -- at which point this module is deleted rather than migrated.
 *
 * ── Deliberately narrow ─────────────────────────────────────────────────
 *
 * The builder surface below covers the operators the adopting sites use, and
 * no more. An operator that is missing is a compile error at the call site,
 * which is the correct outcome: it says "add it here, with its real
 * signature", rather than silently widening to `any` and taking the checking
 * away again. Add to it when a site needs it; never reach for `any` to make a
 * chain type-check.
 */

/** The shape of a PostgREST error as the app reads it. Never the full class. */
export interface PostgrestLikeError {
  code?: string
  message?: string
  details?: string | null
  hint?: string | null
}

/**
 * A PostgREST result, as a DISCRIMINATED UNION rather than two independently
 * nullable fields.
 *
 * This matters more than it looks. PostgREST's actual contract is "exactly one
 * of these is present", and saying so lets the ordinary guard narrow:
 *
 *     const { data, error } = await db.from('t').insert({ ... }).select(...)
 *     if (error) throw error
 *     data.id            // <- non-null HERE, because `error` was ruled out
 *
 * Written as `{ data: T | null; error: E | null }` instead, that last line is
 * `'data' is possibly 'null'` even though the code immediately above has
 * already proved it is not, and the only ways out are a `!` assertion or a
 * redundant null check at every call site. Twelve such diagnostics appeared
 * the first time a large service adopted this module, and every one of them
 * would have been answered with an assertion -- which is how a contract stops
 * checking anything.
 *
 * So: check the error, and the data is there. That is the real rule, now
 * stated in a form the compiler can use.
 */
export type PostgrestResult<T> =
  | { data: T; error: null }
  | { data: null; error: PostgrestLikeError }

/** A value a filter can compare against. Not `any`, and not `object`. */
export type FilterValue = string | number | boolean | null

/**
 * A chainable filter whose eventual result is `T`.
 *
 * `PromiseLike` rather than `Promise`: a PostgREST builder is thenable but is
 * not a Promise, and typing it as one would make `.catch(...)` look available.
 * It is not -- reaching for it throws `TypeError: ....catch is not a function`,
 * which cost this repository a false HTTP 500 on holdings ingestion.
 */
export interface Filter<T> extends PromiseLike<PostgrestResult<T>> {
  eq(column: string, value: Exclude<FilterValue, null>): Filter<T>
  neq(column: string, value: Exclude<FilterValue, null>): Filter<T>
  /** `.eq(col, null)` compares TO NULL and matches nothing. This is the filter. */
  is(column: string, value: null | boolean): Filter<T>
  in(column: string, values: readonly (string | number)[]): Filter<T>
  gt(column: string, value: string | number): Filter<T>
  gte(column: string, value: string | number): Filter<T>
  lt(column: string, value: string | number): Filter<T>
  lte(column: string, value: string | number): Filter<T>
  /**
   * Negates one operator: `.not('sizing_input', 'is', null)`.
   *
   * Added when the first caller needed it. `value` admits null because the
   * only reason to reach for `not` over `neq` is usually `is null`, and
   * `neq(col, null)` matches nothing rather than "is not null" -- the same
   * trap `is` exists for.
   */
  not(column: string, operator: string, value: FilterValue): Filter<T>
  /**
   * An OR of PostgREST filter expressions: `.or('a.eq.1,b.is.null')`.
   *
   * The string is unparsed and unchecked here, which is honest: nothing in
   * TypeScript can validate PostgREST's filter grammar.
   */
  or(filters: string): Filter<T>
  contains(column: string, value: unknown): Filter<T>
  overlaps(column: string, value: unknown): Filter<T>
  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): Filter<T>
  limit(count: number): Filter<T>
  range(from: number, to: number): Filter<T>
  /** Narrows the returned shape. The caller names it; nothing can infer it. */
  select<R>(columns: string): Filter<R>
  /** Exactly one row, or an error. */
  single<R = Unwrap<T>>(): PromiseLike<PostgrestResult<R>>
  /** One row or none, without making "none" an error. */
  maybeSingle<R = Unwrap<T>>(): PromiseLike<PostgrestResult<R | null>>
}

/** `Filter<Row[]>.single()` yields a `Row`, not a `Row[]`. */
type Unwrap<T> = T extends readonly (infer E)[] ? E : T

/**
 * An insert or upsert. Separate from `Filter` because a write is not
 * filterable -- `.insert(...).eq(...)` is meaningless, and a shared type would
 * make it compile.
 */
export interface Write<Row> extends PromiseLike<PostgrestResult<null>> {
  select<R>(columns: string): Filter<R>
  select(): Filter<Row[]>
}

export interface UpsertOptions {
  /**
   * Column NAMES only. PostgREST cannot name an index whose key is an
   * EXPRESSION, and Postgres will not infer one from a bare column list -- the
   * result is `42P10`, returned as HTTP 400. `npm run audit:conflict-targets`
   * checks every target in the repository against production's unique indexes.
   */
  onConflict?: string
  /**
   * Does NOT emit a bare `ON CONFLICT DO NOTHING` when no target is given: the
   * duplicate reaches the index and raises `23505`. Measured on production run
   * 48770847230. Prefer not sending the duplicate.
   */
  ignoreDuplicates?: boolean
}

/*
 * ── Why a write payload is `Partial<Row>` and a read result is `Row` ──────
 *
 * `insert(payload: Row)` was wrong, and the first service to adopt this module
 * for a table with DB-generated columns produced seven identical diagnostics
 * saying so:
 *
 *   TS2345: Argument of type '{ source_simulation_id: string; ... }' is not
 *           assignable to parameter of type 'SimulationSnapshotRow'
 *
 * The payload was correct. `id`, `created_at` and `updated_at` are supplied by
 * the database, so no real insert sends them -- but `Row` describes what comes
 * BACK, where they are always present. One type cannot be both without
 * declaring every defaulted column optional, which would then make a read of
 * `row.id` `string | undefined` and push an assertion into every consumer.
 *
 * WHAT THIS GIVES UP, stated rather than glossed: a MISSING required column is
 * no longer a compile error. `insert({})` type-checks and fails at runtime with
 * 23502.
 *
 * WHAT IT KEEPS is the check that actually caught a production defect. Excess
 * property checking still applies to a fresh object literal assigned to
 * `Partial<Row>`, so a column the table does not have is still rejected:
 *
 *   TS2353: Object literal may only specify known properties, and
 *           'portfolio_id' does not exist in type 'Partial<SimulationTradeRow>'
 *
 * That is the shape that found `seed-pilot-data` sending `portfolio_id` to
 * `simulation_trades` on an unchecked call, where PGRST204 was discarded and
 * the seeder reported success having created nothing. Keeping that check
 * matters more than catching a missing NOT NULL column, because the database
 * catches the second one loudly and the first one silently.
 *
 * THE LIMIT, also stated: excess property checking does NOT fire on a variable
 * -- `const rows = ids.map(...)` then `insert(rows)` is unchecked for unknown
 * columns. It was unchecked before too, so nothing regresses, but do not read
 * a green build on that shape as evidence.
 */
export interface TypedTable<Row> {
  select<R = Row[]>(columns?: string): Filter<R>
  insert(payload: Partial<Row> | readonly Partial<Row>[]): Write<Row>
  update(payload: Partial<Row>): Filter<null>
  upsert(
    payload: Partial<Row> | readonly Partial<Row>[],
    options?: UpsertOptions,
  ): Write<Row>
  delete(): Filter<null>
}

/**
 * A client restricted to the tables a module declares, with its rows.
 *
 * `keyof Tables & string` is what makes a table name a compile error too, not
 * only a column: `db.from('acepted_trades')` does not type-check.
 */
/*
 * `Tables extends object`, NOT `Record<string, object>`, and this is not a
 * style choice -- the stricter constraint does not work and failed loudly the
 * first time it was tried.
 *
 * An `interface` with fixed keys does not satisfy `Record<string, object>`:
 * TypeScript gives an implicit index signature to type aliases and not to
 * interfaces, so every adopting module got
 *
 *   TS2344: Type 'ContentSourceTables' does not satisfy the constraint
 *           'Record<string, object>'
 *
 * Six diagnostics across two files, caught by `guard:types:new` on a run where
 * the aggregate total FELL -- which is the case an aggregate ceiling cannot
 * see. The alternative was to tell every adopting site to use a type alias
 * instead of an interface, which is a trap waiting for the next person.
 */
export type TypedClient<Tables extends object> = {
  from<K extends keyof Tables & string>(table: K): TypedTable<Tables[K]>
}

/**
 * A function contract: its argument object and what it returns.
 *
 * `rpc` needs the same treatment `from` got, for the same reason. The
 * generated schema resolves to `never`, so `supabase.rpc('name', { ... })`
 * narrows its argument to `undefined` and reports
 *
 *   TS2345: Argument of type '{ ... }' is not assignable to parameter of
 *           type 'undefined'
 *
 * at every call site -- including ones whose function IS declared in
 * `src/types/database.ts`. Declaring `execute_decision_trade` there was tried
 * first and changed nothing, which is the proof that the generated file is
 * inert rather than merely incomplete: `record_audit_event` is declared there
 * and errors identically.
 *
 * What the argument narrowing costs is not cosmetic. An RPC argument is
 * matched by NAME server-side, and a misspelled parameter does not fail --
 * PostgREST reports "function does not exist" with no indication of which
 * name was wrong, at runtime, in the middle of an approval. Declaring the
 * contract here means a typo stops compiling.
 */
export interface RpcContract {
  Args: object
  Returns: unknown
}

/**
 * The RPC surface. Deliberately narrow in the same way `TypedTable` is: a
 * function that is not declared is a compile error at the call site, which is
 * the correct outcome rather than a silent widening.
 */
/*
 * `Fns extends object`, not `Record<string, RpcContract>`, for exactly the
 * reason recorded above `TypedClient`: TypeScript gives an implicit index
 * signature to type aliases and not to interfaces, so an adopting module that
 * declares its contract as an `interface` -- which is the natural way to write
 * it -- gets TS2344 instead. That trap was hit here on the first compile.
 *
 * The per-call indexed access below still requires each member to carry `Args`
 * and `Returns`, so a malformed contract is caught at the call site rather
 * than waved through.
 */
export type TypedRpcClient<Fns extends object> = {
  rpc<K extends keyof Fns & string>(
    fn: K,
    args: Fns[K] extends RpcContract ? Fns[K]['Args'] : never,
  ): PromiseLike<PostgrestResult<Fns[K] extends RpcContract ? Fns[K]['Returns'] : never>>
}

/**
 * Describe an existing Supabase client with the caller's FUNCTION contract.
 *
 * Shares the single documented cast's rationale with `typedClient` above: the
 * real client implements these calls, and only the generated types cannot say
 * so.
 */
export function typedRpcClient<Fns extends object>(
  client: unknown,
): TypedRpcClient<Fns> {
  return client as TypedRpcClient<Fns>
}

/**
 * Describe an existing Supabase client with the caller's statement contract.
 *
 * Takes `unknown` on purpose: the real client's generated type is `never`-shaped
 * and naming it here would re-import the problem. The one cast in this
 * repository that stands in for the generated schema is the line below.
 */
export function typedClient<Tables extends object>(
  client: unknown,
): TypedClient<Tables> {
  return client as TypedClient<Tables>
}
