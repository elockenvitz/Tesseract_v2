/**
 * Every column the pilot seeder writes must be a column its table has.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * The seeder sent `portfolio_id` to `simulation_trades`, which has 21 columns
 * and none of them is `portfolio_id` (verified against
 * `information_schema.columns` on production 2026-12-11). PostgREST rejects
 * the whole insert:
 *
 *     PGRST204  Could not find the 'portfolio_id' column of 'simulation_trades'
 *
 * and the call was `await ...` with no `const { error }`, so the rejection was
 * discarded. The seeder reported success while creating no simulation trade.
 *
 * The Deno typecheck now catches that class -- it was `guard:edge` that found
 * it, as `TS2353: Object literal may only specify known properties, and
 * 'portfolio_id' does not exist in type 'SimulationTradeRow'`. But
 * `Edge functions (Deno)` is NOT a required check, so on its own it can go red
 * and a merge still proceeds. `Unit tests` is required. This suite puts the
 * same property behind the required gate.
 *
 * ── What it asserts, and why that is a structural claim ──────────────────
 *
 * That the key set of every insert payload is a subset of the keys declared in
 * that table's row interface, both read out of the same file. It is not
 * asserting anything about PostgREST's behaviour or about the live database --
 * those would be claims about someone else's runtime, which is how two earlier
 * tests in this repository passed while being wrong. It is asserting that two
 * declarations in one file agree, which is exactly what source can settle.
 *
 * The row interfaces themselves are anchored to the schema by transcription,
 * and their accuracy is what `guard:edge` checks. This suite checks the other
 * half: that the payloads match the interfaces.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const SEEDER = resolve(
  __dirname,
  '../../../..',
  'supabase/functions/seed-pilot-data/index.ts',
)

const src = readFileSync(SEEDER, 'utf8')

/** Drop `//` and `/* *\/` comments so a column named in prose does not count. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const code = stripComments(src)

/** `interface XRow { ... }` -> the set of property names it declares. */
function rowInterfaces(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  const re = /interface (\w+Row) \{([\s\S]*?)\n\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const keys = new Set<string>(
      [...m[2].matchAll(/^\s{2}(\w+)\??:/gm)].map(k => k[1]),
    )
    out.set(m[1], keys)
  }
  return out
}

/** `tableName: XRow` inside `interface PilotTables` -> table -> interface. */
function tableMap(text: string): Map<string, string> {
  const block = text.match(/interface PilotTables \{([\s\S]*?)\n\}/)
  if (!block) return new Map()
  return new Map(
    [...block[1].matchAll(/^\s{2}(\w+):\s*(\w+Row)$/gm)].map(m => [m[1], m[2]]),
  )
}

/**
 * Each `.from('<table>')...insert({ <keys> })` in the file.
 *
 * Only an inline object literal is read. An insert of a prepared variable
 * (`insert(tradeIdeaRows)`) is already checked by the compiler against the row
 * type at the point the variable is built, and guessing its shape from source
 * here would be the kind of inference that produces a test that lies.
 */
function inlineInserts(text: string): Array<{ table: string; keys: string[] }> {
  const out: Array<{ table: string; keys: string[] }> = []
  const re = /\.from\('(\w+)'\)\s*\n?\s*\.insert\(\{([\s\S]*?)\n(\s*)\}\)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    out.push({ table: m[1], keys: topLevelKeys(m[2]) })
  }
  return out
}

/**
 * The payload's OWN keys, not the keys of objects nested inside it.
 *
 * The first version of this matched `/^\s+(\w+)\s*[:,]/` over the whole
 * payload and reported `lab_variants.framework is written but LabVariantRow
 * does not declare it` -- `framework` being a key INSIDE the `sizing_spec`
 * jsonb value, which is a legitimate part of the value and not a column.
 * That is a false positive of exactly the kind this suite exists to prevent,
 * found by running the suite rather than by reading it.
 *
 * So depth is tracked explicitly: a key counts only while no brace or bracket
 * opened by the payload is still open.
 */
function topLevelKeys(payload: string): string[] {
  const keys: string[] = []
  let depth = 0
  for (const line of payload.split('\n')) {
    if (depth === 0) {
      const m = line.match(/^\s+(\w+)\s*[:,]/)
      if (m) keys.push(m[1])
    }
    for (const ch of line) {
      if (ch === '{' || ch === '[' || ch === '(') depth += 1
      else if (ch === '}' || ch === ']' || ch === ')') depth -= 1
    }
    if (depth < 0) depth = 0
  }
  return keys
}

const interfaces = rowInterfaces(code)
const tables = tableMap(code)
const inserts = inlineInserts(code)

describe('the seeder writes only columns its tables have', () => {
  it('found the declarations it is going to check', () => {
    // Without this every assertion below could pass on an empty collection --
    // the vacuous-gate failure this repository has shipped twice.
    expect(interfaces.size).toBeGreaterThanOrEqual(11)
    expect(tables.size).toBeGreaterThanOrEqual(11)
    expect(inserts.length).toBeGreaterThanOrEqual(3)
    // And the one that was wrong is among them.
    expect(tables.get('simulation_trades')).toBe('SimulationTradeRow')
    expect(interfaces.get('SimulationTradeRow')?.size).toBeGreaterThanOrEqual(20)
  })

  it('every table in PilotTables has a declared row interface', () => {
    for (const [table, iface] of tables) {
      expect(interfaces.has(iface), `${table} -> ${iface} is not declared`).toBe(true)
    }
  })

  it('every inline insert payload is a subset of its table row', () => {
    for (const { table, keys } of inserts) {
      const iface = tables.get(table)
      expect(iface, `${table} is inserted into but absent from PilotTables`).toBeTruthy()
      const declared = interfaces.get(iface as string)
      expect(declared, `${iface} is not declared`).toBeTruthy()
      for (const key of keys) {
        expect(
          (declared as Set<string>).has(key),
          `${table}.${key} is written but ${iface} does not declare it`,
        ).toBe(true)
      }
    }
  })

  it('simulation_trades is not sent a portfolio_id', () => {
    // The specific regression, named, so the reason survives a refactor of
    // the generic check above.
    expect(interfaces.get('SimulationTradeRow')?.has('portfolio_id')).toBe(false)
    const simInsert = inserts.find(i => i.table === 'simulation_trades')
    expect(simInsert, 'the simulation_trades insert should be findable').toBeTruthy()
    expect(simInsert?.keys).not.toContain('portfolio_id')
  })

  it('the simulation_trades insert checks its error', () => {
    // It was `await admin.from(...).insert({...})` with the result thrown
    // away, which is how a PGRST204 became a silent success.
    expect(code).toMatch(
      /const \{ error: \w+ \} = await admin\s*\n?\s*\.from\('simulation_trades'\)/,
    )
  })

  /*
   * ── The teardown's purge pairs ──────────────────────────────────────────
   *
   * `handleCleanup` deletes by a runtime table name:
   *
   *   await purge('accepted_trade_comments', 'created_by')
   *
   * and accepted_trade_comments has NEVER had a created_by column. MEASURED
   * on both projects 2026-12-12 through information_schema.columns, and the
   * two agree exactly:
   *
   *   id, accepted_trade_id, user_id, content, comment_type, metadata,
   *   created_at
   *
   * So every teardown aborted on "column accepted_trade_comments.created_by
   * does not exist" and removed nothing. The structural suite
   * scripts/__tests__/seed-pilot-teardown.test.mjs passed throughout,
   * because it asserts that the purge list collects its errors and aborts
   * before deleting any auth user -- true, and useful, and silent about
   * whether the columns are real.
   *
   * The reason nothing could catch it: the purge is deliberately untyped,
   * since a typed client cannot check a table name chosen at runtime, and
   * accepted_trade_comments had no row interface in the file either. There
   * was no second declaration for the wrong name to disagree with. Adding
   * the interface creates one.
   *
   * This stays a source-against-source claim, which is the only kind this
   * suite makes: that the column each purge names is declared by that
   * table's row interface. It asserts nothing about PostgREST or about the
   * live database, which is how two earlier tests here passed while wrong.
   */
  const purges = [...code.matchAll(/purge\(\s*'(\w+)'\s*,\s*'(\w+)'\s*\)/g)].map(m => ({
    table: m[1],
    column: m[2],
  }))

  it('found the purge pairs it is going to check', () => {
    // Without this the two assertions below pass on an empty list.
    expect(purges.length).toBeGreaterThanOrEqual(8)
    expect(purges.map(p => p.table)).toContain('accepted_trade_comments')
  })

  it('every table the teardown purges is declared in PilotTables', () => {
    for (const { table } of purges) {
      expect(
        tables.has(table),
        `${table} is purged but absent from PilotTables, so its columns cannot be checked`,
      ).toBe(true)
    }
  })

  it('every column the teardown purges by is a column that table has', () => {
    for (const { table, column } of purges) {
      const iface = tables.get(table)
      expect(iface, `${table} is not mapped to a row interface`).toBeTruthy()
      const declared = interfaces.get(iface as string)
      expect(declared, `${iface} is not declared`).toBeTruthy()
      expect(
        (declared as Set<string>).has(column),
        `teardown purges ${table} by ${column}, but ${iface} does not declare it`,
      ).toBe(true)
    }
  })

  it('accepted_trade_comments is purged by user_id, the column it actually has', () => {
    // The specific regression, named, so the reason survives a refactor of
    // the generic checks above.
    const pair = purges.find(p => p.table === 'accepted_trade_comments')
    expect(pair?.column).toBe('user_id')
    expect(interfaces.get('AcceptedTradeCommentRow')?.has('created_by')).toBe(false)
  })

  it('accepted_trades is not sent the unapplied provenance columns', () => {
    // 20261211170000_accepted_trade_price_provenance.sql is NOT applied.
    // Sending these from the seeder would fail with PGRST204.
    const declared = interfaces.get('AcceptedTradeRow')
    expect(declared, 'AcceptedTradeRow should be declared').toBeTruthy()
    for (const column of ['price_basis', 'price_as_of', 'price_gated']) {
      expect(
        (declared as Set<string>).has(column),
        `${column} must stay out of the seeder until its migration is applied`,
      ).toBe(false)
    }
  })
})
