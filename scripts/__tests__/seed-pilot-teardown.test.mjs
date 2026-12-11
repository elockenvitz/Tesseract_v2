/**
 * `seed-pilot-data`'s teardown must not delete a demo user while its rows
 * remain.
 *
 * ── Why these are source assertions, stated rather than glossed ─────────
 *
 * This function is Deno, imports over `https://`, and there is no Deno
 * toolchain on the development machine. It cannot be imported into this
 * runner, so the behaviour cannot be driven. `deno check` in CI typechecks it
 * but asserts nothing about ordering.
 *
 * The repository's rule is to prefer behaviour over source text, and that rule
 * earned itself the hard way: `price-history-write-path.test.mjs` asserted
 * `toMatch(/resolution=ignore-duplicates/)` and thereby pinned a WRONG belief
 * about PostgREST in place, so the correct fix turned it red.
 *
 * The difference here is what is being asserted. That test encoded a belief
 * about an external system's behaviour. These assert structural facts about
 * this file: that a named table is not written, and that an irreversible
 * operation sits after a guard rather than before it. Those are properties of
 * the source, so the source is the right subject.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SEEDER = 'supabase/functions/seed-pilot-data/index.ts'
const raw = () => readFileSync(path.join(REPO, SEEDER), 'utf8')

/** Comments explain the removed defect and must quote it. */
const strip = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('the seeder does not write to a table that does not exist', () => {
  it('never touches `user_capabilities`', () => {
    // Verified against production 2026-12-11: `pg_class` has no
    // `user_capabilities` relation, its two creating migrations have no row in
    // `supabase_migrations.schema_migrations`, and nothing under `src/` reads
    // it. The insert was unchecked, so it failed silently on every run.
    expect(strip(raw())).not.toMatch(/user_capabilities/)
  })

  it('never touches `trade_plans` either, which is the same never-applied batch', () => {
    expect(strip(raw())).not.toMatch(/from\(['"]trade_plans['"]\)/)
  })

  it('still documents why, so the next person does not re-add it', () => {
    expect(raw()).toMatch(/user_capabilities/)
    expect(raw()).toMatch(/20260201100004_create_user_capabilities\.sql/)
  })
})

describe('the teardown cannot orphan a demo row', () => {
  const code = () => strip(raw())

  it('routes every row delete through one checked helper', () => {
    const src = code()
    // The helper reads the error. Nine bare `await admin.from(...).delete()`
    // calls are what it replaces.
    expect(src).toMatch(/const purge = async/)
    expect(src).toMatch(/if \(error\) deleteFailures\.push/)
  })

  it('leaves no unchecked delete anywhere in the function', () => {
    const src = code()
    // Every `.delete()` must sit in a statement that destructures `error`.
    // Checked by looking back from the `await` that owns it, because an
    // unchecked one is written `await admin.from(x).delete()` with nothing to
    // the left of `await`.
    const unchecked = []
    const pattern = /await admin[\s\S]{0,300}?\.delete\(\)/g
    let match
    while ((match = pattern.exec(src)) !== null) {
      const before = src.slice(Math.max(0, match.index - 80), match.index)
      if (!/error[^\n]*=\s*$/.test(before)) unchecked.push(match[0].slice(0, 60))
    }
    expect(unchecked).toEqual([])
  })

  it('aborts before deleting any auth user when a row delete failed', () => {
    const src = code()
    const guard = src.indexOf('deleteFailures.length > 0')
    const authDelete = src.indexOf('auth.admin.deleteUser')

    expect(guard).toBeGreaterThan(-1)
    expect(authDelete).toBeGreaterThan(-1)
    // Order is the whole property: the guard must come first. Reversed, the
    // user is gone and the rows that reference it are permanent.
    expect(guard).toBeLessThan(authDelete)
  })

  it('reports failure rather than `success: true`', () => {
    const src = code()
    expect(src).toMatch(/success: false/)
    expect(src).toMatch(/status: 500/)
    // Success is now derived, never asserted unconditionally.
    expect(src).toMatch(/success: authFailures\.length === 0/)
    expect(src).not.toMatch(/success: true,\s*\n\s*removed: demoUsers\.length,/)
  })

  it('counts only the users it actually removed', () => {
    expect(code()).toMatch(/removed: demoUsers\.length - authFailures\.length/)
  })

  it('the strip is doing real work and has not eaten the file', () => {
    // Both halves asserted: if `strip` silently broke, the assertions above
    // would flip from proving something to proving nothing.
    expect(raw()).toMatch(/user_capabilities/)
    expect(strip(raw())).not.toMatch(/user_capabilities/)
    expect(strip(raw()).length).toBeGreaterThan(5000)
  })
})
