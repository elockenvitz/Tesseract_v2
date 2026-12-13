/**
 * Gates on the staging demo book and the seeding code that writes it.
 *
 * Two different kinds of check live here, and the distinction matters.
 *
 * The fixture checks are real: they re-derive every share count from the
 * documented formula and prove the resulting weights, totals and dates hold.
 * If a price or a weight is edited, these fail.
 *
 * The source checks are weaker by nature -- they read seed-staging.mjs as
 * text. They exist because three conventions in this area are invertible
 * without any error being raised, and an inverted one silently corrupts every
 * number the product shows:
 *
 *   1. portfolio_holdings.price holds the COST BASIS, not the mark.
 *      Production writes price = cost on every row. Writing the mark there
 *      produces a book that looks right and reports no P&L.
 *   2. A missing price must never become 0. `|| 0` on a price is the exact
 *      defect the holdings ingest contract was written to replace: a zero
 *      mark contributes nothing to market value and shows a 100% loss.
 *   3. The ACT AI entitlement must sit at exactly the APPROVED cap, for the
 *      demo org and no other. Every ACT AI request bills a real API call, so
 *      a reseed that widens the cap or entitles a second org spends money
 *      nobody approved. (Until 2026-12-13 this read "must be seeded
 *      DISABLED"; the founder approved $2 and 40 requests on that date, and
 *      the cap replaced the off switch as the thing worth gating.)
 *
 * A text check cannot prove behaviour, so it is used only where the mistake
 * is a specific literal and the behaviour is unobservable without a live
 * database.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')

const book = JSON.parse(
  readFileSync(join(repo, 'scripts', 'staging', 'holdings-book.json'), 'utf8'),
)
const script = readFileSync(join(repo, 'scripts', 'staging', 'seed-staging.mjs'), 'utf8')

/** The formula the script documents and uses. Kept in one place. */
const sharesFor = (position, totalValue) =>
  Math.round((position.target_weight_pct / 100) * totalValue / position.last_close)

describe('the staging demo book fixture', () => {
  it('found its subject', () => {
    expect(Array.isArray(book.positions)).toBe(true)
    expect(book.positions.length).toBeGreaterThanOrEqual(15)
    expect(typeof book.total_market_value_usd).toBe('number')
    expect(book.snapshot_date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('records where its prices came from', () => {
    const p = book._provenance
    expect(p).toBeTruthy()
    // The point of the block is traceability, so it must name the source.
    expect(JSON.stringify(p)).toMatch(/price_history_cache/)
    expect(JSON.stringify(p)).toMatch(/yahoo_chart_v8/)
    // And it must say plainly that the positions are not real.
    expect(JSON.stringify(p)).toMatch(/[Ii]llustrative|synthetic|invented/)
  })

  it('names every symbol exactly once', () => {
    const symbols = book.positions.map((p) => p.symbol)
    expect(new Set(symbols).size).toBe(symbols.length)
  })

  it('gives every position a real, positive cost basis and mark', () => {
    for (const p of book.positions) {
      expect(typeof p.cost, `${p.symbol} cost`).toBe('number')
      expect(p.cost, `${p.symbol} cost`).toBeGreaterThan(0)
      expect(typeof p.last_close, `${p.symbol} last_close`).toBe('number')
      expect(p.last_close, `${p.symbol} last_close`).toBeGreaterThan(0)
      expect(typeof p.target_weight_pct, `${p.symbol} weight`).toBe('number')
      expect(p.target_weight_pct, `${p.symbol} weight`).toBeGreaterThan(0)
    }
  })

  it('acquired every position on or before the snapshot date', () => {
    for (const p of book.positions) {
      expect(p.acquired_on, `${p.symbol} acquired_on`).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(
        p.acquired_on <= book.snapshot_date,
        `${p.symbol} acquired ${p.acquired_on}, after the ${book.snapshot_date} snapshot`,
      ).toBe(true)
    }
  })

  it('does not invest more than the fund holds', () => {
    const sum = book.positions.reduce((a, p) => a + p.target_weight_pct, 0)
    expect(sum).toBeGreaterThan(50)
    expect(sum).toBeLessThanOrEqual(100)
  })

  it('keeps every realised weight within 0.15pp of target after rounding', () => {
    const total = book.total_market_value_usd
    const drifted = []
    for (const p of book.positions) {
      const realised = (sharesFor(p, total) * p.last_close) / total * 100
      if (Math.abs(realised - p.target_weight_pct) > 0.15) {
        drifted.push(`${p.symbol}: ${realised.toFixed(3)} vs ${p.target_weight_pct}`)
      }
    }
    expect(drifted, `rounding moved these weights: ${drifted.join('; ')}`).toEqual([])
  })

  it('produces a whole, positive share count for every position', () => {
    for (const p of book.positions) {
      const s = sharesFor(p, book.total_market_value_usd)
      expect(Number.isInteger(s), `${p.symbol} shares`).toBe(true)
      expect(s, `${p.symbol} shares`).toBeGreaterThan(0)
    }
  })

  it('holds a mix of winners and losers', () => {
    // A book where everything is up does not look like a real one, and the
    // product's loss and review surfaces need losing positions to show.
    const down = book.positions.filter((p) => p.last_close < p.cost)
    const up = book.positions.filter((p) => p.last_close > p.cost)
    expect(down.length, 'no losing positions').toBeGreaterThan(0)
    expect(up.length, 'no winning positions').toBeGreaterThan(0)
  })
})

describe('the seeding code that writes the book', () => {
  it('found its subject', () => {
    expect(script).toMatch(/async function ensureHoldingsBook/)
    expect(script).toMatch(/async function ensureAiEntitlement/)
    expect(script).toMatch(/async function ensureAdminOnPortfolioTeam/)
  })

  it('writes the cost basis to both price and cost on the current book', () => {
    // Production's convention. `price: l.last_close` here would invert it.
    const insert = script.slice(script.indexOf("from('portfolio_holdings').insert"))
    const body = insert.slice(0, insert.indexOf('if (hErr)'))
    expect(body).toMatch(/price:\s*l\.cost/)
    expect(body).toMatch(/cost:\s*l\.cost/)
    expect(body, 'the mark must not be written to portfolio_holdings.price')
      .not.toMatch(/price:\s*l\.last_close/)
  })

  it('writes the mark, not the cost basis, to the snapshot positions', () => {
    const insert = script.slice(script.indexOf("from('portfolio_holdings_positions').insert"))
    const body = insert.slice(0, insert.indexOf('if (posErr)'))
    expect(body).toMatch(/price:\s*l\.last_close/)
    expect(body).toMatch(/cost_basis:\s*l\.cost/)
  })

  it('never turns a missing price into a zero', () => {
    // The defect the ingest contract replaced. Any `|| 0` adjacent to a
    // price or a share count is the shape of it.
    const holdings = script.slice(
      script.indexOf('async function ensureHoldingsBook'),
    )
    expect(holdings).not.toMatch(/(price|cost|shares|last_close)\s*\|\|\s*0/)
  })

  /*
   * ── CORRECTED 2026-12-13, after the budget was approved ────────────────
   *
   * Two tests here asserted `platform_ai_enabled: false` and "fails closed
   * if ANY organization entitlement is enabled". They were right while no
   * budget existed. The founder approved $2 and 40 requests on 2026-12-13,
   * so the entitlement is now on and those assertions had to change.
   *
   * Flipping them to assert `true` would have been the WEAKER test: it would
   * pass with a $500 cap, which is the only part anybody cares about. So
   * what is pinned instead is the CAP and the SCOPE -- the two things that
   * bound what can be spent and by whom.
   */
  it('seeds the entitlement at exactly the approved cap', () => {
    const fn = script.slice(
      script.indexOf('async function ensureAiEntitlement'),
      script.indexOf('async function ensureHoldingsBook'),
    )
    const ent = fn.slice(fn.indexOf("from('organization_ai_entitlements').upsert"))
    expect(ent).toMatch(/platform_ai_enabled:\s*true/)
    expect(ent).toMatch(/monthly_budget_usd:\s*DEMO_ORG_AI_BUDGET_USD/)
    expect(ent).toMatch(/monthly_request_limit:\s*DEMO_ORG_AI_REQUESTS/)
    // The constants themselves are the approval. A silent widening of either
    // is the failure mode this test exists for.
    expect(script).toMatch(/const DEMO_ORG_AI_BUDGET_USD = 2\b/)
    expect(script).toMatch(/const DEMO_ORG_AI_REQUESTS = 40\b/)
    // And the wider staging platform defaults must not be what the org runs
    // under: those are $5 / 200.
    expect(ent).not.toMatch(/monthly_budget_usd:\s*STAGING_AI_MONTHLY_BUDGET_USD/)
    expect(ent).not.toMatch(/monthly_request_limit:\s*STAGING_AI_MONTHLY_REQUESTS/)
  })

  it('reads the cap back and fails on anything wider than approved', () => {
    const fn = script.slice(
      script.indexOf('async function ensureAiEntitlement'),
      script.indexOf('async function ensureHoldingsBook'),
    )
    // Not "did the upsert error" -- what the database now holds.
    expect(fn).toMatch(/monthly_budget_usd\)\s*!==\s*DEMO_ORG_AI_BUDGET_USD/)
    expect(fn).toMatch(/monthly_request_limit\)\s*!==\s*DEMO_ORG_AI_REQUESTS/)
    expect(fn).toMatch(/platform_ai_enabled\s*!==\s*true/)
    expect(fn).toMatch(/fail\(/)
  })

  it('fails closed if any OTHER organization became entitled', () => {
    const fn = script.slice(
      script.indexOf('async function ensureAiEntitlement'),
      script.indexOf('async function ensureHoldingsBook'),
    )
    // One switch entitling every org is a defect this codebase has shipped.
    // The cross-tenant fixture staying unentitled is also a security test.
    expect(fn).toMatch(/strangers/)
    expect(fn).toMatch(/organization_id\s*!==\s*organizationId/)
    expect(fn).toMatch(/fail\(/)
  })

  it('scopes the entitlement to one organization', () => {
    const fn = script.slice(
      script.indexOf('async function ensureAiEntitlement'),
      script.indexOf('async function ensureHoldingsBook'),
    )
    // Keyed by the organization passed in, never a blanket update.
    expect(fn).toMatch(/organization_id:\s*organizationId/)
  })

  it('does not upsert portfolio_team on a conflict target it does not have', () => {
    // portfolio_team's only unique index is
    // (portfolio_id, user_id, role, COALESCE(focus, '')), which PostgREST
    // cannot name. An upsert here fails with 42P10 instead of being
    // idempotent, so the code must check then insert.
    const fn = script.slice(
      script.indexOf('async function ensureAdminOnPortfolioTeam'),
      script.indexOf('async function ensureAiEntitlement'),
    )
    const teamPart = fn.slice(0, fn.indexOf("from('portfolio_memberships')"))
    expect(teamPart).not.toMatch(/from\('portfolio_team'\)\s*\.\s*upsert/)
    expect(teamPart).toMatch(/from\('portfolio_team'\)[\s\S]{0,120}\.select\(/)
  })

  it('reads its row counts back from the database', () => {
    const holdings = script.slice(script.indexOf('async function ensureHoldingsBook'))
    expect(holdings).toMatch(/count:\s*'exact'/)
    expect(holdings).toMatch(/holdCount !== lines\.length/)
  })

  it('refuses to drop a position whose symbol has no asset', () => {
    const holdings = script.slice(script.indexOf('async function ensureHoldingsBook'))
    expect(holdings).toMatch(/unresolved/)
    expect(holdings).toMatch(/fail\(/)
  })

  it('marks the snapshot as illustrative', () => {
    const holdings = script.slice(script.indexOf('async function ensureHoldingsBook'))
    expect(holdings).toMatch(/ILLUSTRATIVE/)
  })
})

describe('the price-history warm-up', () => {
  const warmRaw = script.slice(
    script.indexOf('async function warmPriceHistory'),
    script.indexOf('async function ensureAdminOnPortfolioTeam'),
  )
  /**
   * Comments stripped before asserting on code.
   *
   * These checks name the bad pattern, and the code's own comments explain
   * the same bad pattern in order to stop someone reintroducing it. Matching
   * raw text therefore finds the explanation and fails on a correct file --
   * which is precisely what happened the first time this suite ran.
   */
  const warm = warmRaw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '')

  it('found its subject, and stripping comments left the code', () => {
    expect(warmRaw.length).toBeGreaterThan(500)
    expect(warm.length).toBeGreaterThan(400)
    expect(warm).toMatch(/yahoo-chart-proxy/)
    // Proof the strip removed prose and not the statements.
    expect(warmRaw).toMatch(/PostgREST caps a response/)
    expect(warm).not.toMatch(/PostgREST caps a response/)
  })

  it('fills the cache through the proxy rather than inserting rows', () => {
    // price_history_cache has exactly one legitimate writer. Inserting here
    // would reintroduce the second writer that used to let any logged-in
    // user of any organisation write any (symbol, date).
    expect(warm).not.toMatch(/from\('price_history_cache'\)\s*\.\s*(insert|upsert)/)
    expect(warm).toMatch(/functions\/v1\/yahoo-chart-proxy/)
  })

  it('does not count symbol coverage from a selected column', () => {
    // The trap this check exists for: PostgREST caps a response at its
    // configured maximum rows whatever `.limit()` says, so counting distinct
    // values of a selected `symbol` column read 1000 rows out of 18,537 and
    // reported "2 of 38 symbols covered" while the cache was nearly
    // complete. Coverage is counted with a HEAD count per symbol instead.
    // Scoped to the CACHE read. Selecting `symbol` from `assets` is the
    // legitimate way to get the symbol list and must stay allowed.
    expect(warm).not.toMatch(
      /from\('price_history_cache'\)[\s\S]{0,80}\.select\(\s*'symbol'\s*\)/,
    )
    expect(warm).toMatch(/count:\s*'exact',\s*head:\s*true/)
    expect(warm).toMatch(/\.eq\('symbol',\s*symbol\)/)
  })

  it('fails on a held position with no mark, not on universe coverage', () => {
    // A covered name with no holding shows an empty chart. A HELD position
    // with no mark makes Unrealised P&L read +$0 and understates the book.
    expect(warm).toMatch(/heldWithoutPrice/)
    expect(warm).toMatch(/holdings-book\.json/)
  })

  it('does not rewrite a ticker to make the provider accept it', () => {
    /*
     * Yahoo spells class shares with a hyphen, so BRK.B is rejected. Sending
     * BRK-B from HERE would store history under a ticker no asset row
     * matches, which looks like a fix and is a silent miss.
     *
     * Still correct after the BRK.B fix of 2026-12-13, and the reason it is
     * worth keeping: the translation was added at the EGRESS BOUNDARY
     * (`supabase/functions/_shared/provider-symbol.ts`, used only to build
     * the upstream URL in `yahoo-chart-proxy` and `netlify/functions/
     * quote.mjs`). The seeder still asks for the canonical symbol and rows
     * are still stored under it. If a future edit "fixes" BRK.B here
     * instead, this fails -- which is the point.
     */
    expect(warm).not.toMatch(/replace\(\s*['"/]\\?\.['"/]/)
  })
})
