#!/usr/bin/env node
/**
 * Ratchet: no NEW aggregating query over `portfolio_holdings` without a date
 * constraint or the shared helper.
 *
 * `portfolio_holdings` is a series of dated snapshots, not a position list.
 * Summing it without constraining the date treats every historical snapshot as
 * a current position.
 *
 * That corrupted production silently. `usePortfolioLenses` inflated each
 * portfolio's denominator by its number of snapshot dates — 36x on Tech &
 * Consumer Growth, 27x on Vision Fund 10K — so every weight came out up to 36
 * times too small, and because MIN_WEIGHT_PCT rejects anything under 0.5% the
 * conviction cards emitted NOTHING rather than something visibly wrong.
 *
 * An audit found 22 of 27 aggregating sites had no date constraint — the defect
 * was the norm rather than the outlier. All of them are now migrated, so the
 * allowlist below is empty and adding to it is a regression.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const roots = ['src', 'supabase/functions']
const files = []
const walk = (dir) => {
  let entries
  try { entries = readdirSync(dir) } catch { return }
  for (const e of entries) {
    if (e === 'node_modules') continue
    const p = join(dir, e)
    if (statSync(p).isDirectory()) walk(p)
    else if (/\.(ts|tsx)$/.test(e)) files.push(p.split('\\').join('/'))
  }
}
roots.forEach(walk)

/** Constrains the snapshot date, or defers to the shared helper. */
/**
 * Constrains the date, defers to the shared helper, or is explicitly marked
 * reviewed-and-safe. The marker is for queries that build a SET rather than a
 * sum — duplicates across snapshots cannot change a set — and it must carry a
 * reason on the line, so a future reader can check the claim rather than trust
 * the comment.
 */
/**
 * ── Two correct implementations, not one ──────────────────────────────────
 *
 * The Desktop lane arrived with its own reduction in `lib/portfolio/holdings`:
 * `currentRows()` keeps the newest row per (portfolio, asset), and `buildBook`,
 * `weightsByAsset` and `largestWeightByAsset` all run it BEFORE they sum
 * anything. Nine sites route through those four names and were being reported
 * as unsafe purely because this pattern had never heard of them -- the guard
 * was measuring a spelling, not the property it exists to protect.
 *
 * Recognising them is a correction, not an exemption. The property each one
 * guarantees is pinned by `src/lib/portfolio/holdings-parity.test.ts`, so a
 * future edit that removed the reduction fails a test rather than quietly
 * turning this pattern into a rubber stamp.
 *
 * They are NOT interchangeable with `latestSnapshotRows` and this guard does
 * not claim they are: that one keeps a portfolio's newest snapshot DATE, so a
 * position absent from the latest upload disappears, while `currentRows` keeps
 * the newest row per asset, so it survives. Both satisfy the invariant this
 * ratchet enforces -- each holding counted ONCE -- which is what is being
 * checked here. The difference is recorded in the release ledger.
 */
/**
 * ── `.order('date')` IS NOT A REDUCTION, and used to count as one ─────────
 *
 * Until 30 Nov 2026 a bare `.order('date', ...)` satisfied this pattern. It
 * does not satisfy the invariant: ordering decides which row comes FIRST and
 * says nothing about how many come back. A query that orders and then renders
 * every row draws each historical snapshot as a live position.
 *
 * `src/components/ui/ContentTile.tsx` was exactly that, and it passed this
 * ratchet for its whole life. Against production on 30 Nov 2026 its
 * `portfolio_holdings` tile drew Global Equity Core twice for AAPL -- 21,701
 * shares at $6.0m and 8,138 at $2.25m -- as two concurrent positions in one
 * book.
 *
 * So ordering counts only where it is PAIRED with something that reduces:
 * `.limit(1)`, which takes the single newest row and is a genuinely correct
 * current-position read, or one of the named reductions below, each of which
 * requires newest-first input and keeps one row per key.
 *
 * `holdings-audit: safe` remains for a reviewed site, and still must carry
 * its reason on the line.
 */
const ORDERED_THEN_LIMIT_1 = /\.order\('date'[\s\S]{0,400}?\.limit\(1\)/

/**
 * The reductions: newest row per key, each pinned by a test.
 *
 * This guard recognises a NAME, so the property behind each name has to be
 * pinned by a test or recognising it makes the ratchet a rubber stamp:
 *
 *   currentRows, buildBook, weightsByAsset, largestWeightByAsset
 *     -> src/lib/portfolio/holdings-parity.test.ts
 *   latestSnapshotRows
 *     -> src/lib/holdings/__tests__/latest-snapshot.test.ts
 *   currentBook
 *     -> src/lib/holdings/__tests__/portfolio-context.test.ts
 *   currentHoldings
 *     -> src/lib/portfolio/__tests__/current-holdings.test.ts
 */
const REDUCERS = /latestSnapshotRows|currentRows|currentHoldings|currentBook|buildBook|weightsByAsset|largestWeightByAsset/

/** A server-side date constraint: the newest date, or one named date. */
const DATE_CONSTRAINED = /\.eq\('date'|\.gte\('date'|\.lte\('date'|max\(date\)/

const REVIEWED = /holdings-audit: safe/

/**
 * ── What "uses the rows" means, and why looking for a sum was too narrow ──
 *
 * This used to ask only whether the site summed, averaged or built a
 * denominator. ContentTile escaped that too: it renders `holding.shares` and
 * `shares * price` per ROW and never adds anything up, so it was reported
 * safe on both counts at once -- two independent holes, one defect.
 *
 * Counting a snapshot twice is a defect whether the second copy lands in a
 * total or on its own line on screen. So the question is whether the site
 * consumes the rows as a COLLECTION -- iterates them, renders them -- not
 * whether it then adds them up.
 *
 * A site that reads one row and stops is out of scope, which is why a
 * `.limit(1)` read does not trip this.
 *
 * Declared ABOVE `SAFE` because `SAFE` reads `AGGREGATES`. A `const` read
 * from a closure that only runs after module init would work, and this
 * codebase has shipped a temporal-dead-zone break in exactly that shape, so
 * the ordering is explicit rather than merely adequate.
 */
const AGGREGATES = /reduce\(|totals?\b|weightPct|weight_pct|\/\s*total|percent|\*\s*100\b/
const ITERATES = /\.map\(/
const USES_ROWS = { test: (block) => AGGREGATES.test(block) || ITERATES.test(block) }

/**
 * ── Building a set is not counting ───────────────────────────────────────
 *
 * Eleven of the sites the widened scope below newly exposes read one column
 * -- `asset_id` or `portfolio_id` -- straight into a `Set` or a keyed `Map`.
 * A duplicate across snapshot dates cannot change a set, so the collapse this
 * ratchet exists to catch is structurally impossible there.
 *
 * This is recognised CONDITIONALLY, which is the whole point: a set-building
 * read that also sums something is not exempt. Without that condition the
 * token would be the rubber stamp the guard's own notes warn about -- a site
 * could `new Set` one thing and total another, and the spelling would carry
 * it. So the exemption holds only while the block aggregates nothing.
 */
const DEDUPES = /new Set\(|new Map<|new Map\(|\bseen\.has\(/

const SAFE = {
  test: (block) =>
    DATE_CONSTRAINED.test(block)
    || REDUCERS.test(block)
    || ORDERED_THEN_LIMIT_1.test(block)
    || REVIEWED.test(block)
    || (DEDUPES.test(block) && !AGGREGATES.test(block)),
}

/**
 * A write, not a read. `.delete()`, `.insert()`, `.upsert()` and `.update()`
 * on this table cannot collapse anything -- and the upsert path keys on
 * `portfolio_id,asset_id,date`, which is what MAKES the table a series.
 * Matched on the statement itself rather than anywhere in the window, so a
 * read that happens to sit above a write is still measured as a read.
 */
const IS_WRITE = /^\.from\('portfolio_holdings'\)\s*\.(delete|insert|upsert|update)\(/

/**
 * Sites known to aggregate without a date constraint, awaiting migration to
 * latestSnapshotRows. MAY ONLY SHRINK. Adding an entry is a regression and
 * should be rejected in review, not appended to.
 */
/**
 * EMPTY, and it stayed empty through the 30 Nov 2026 tightening.
 *
 * That tightening -- `.order('date')` alone no longer counts as a reduction,
 * and rendering the rows counts as using them -- newly exposed three sites:
 * `ContentTile.tsx`, `OutdatedStageView.tsx` (a byte-identical copy of it)
 * and `PromoteToTradeIdeaModal.tsx`. All three were FIXED in the same change
 * rather than listed here, so this set did not have to grow to let a stricter
 * guard land.
 *
 * Adding an entry is a regression, not a workaround.
 */
const NOT_YET_MIGRATED = new Set([])

const sites = []
for (const f of files) {
  const src = readFileSync(f, 'utf8')
  const re = /\.from\('portfolio_holdings'\)/g
  let m
  while ((m = re.exec(src))) {
    const line = src.slice(0, m.index).split('\n').length
    const block = src.slice(m.index, m.index + 2500)
    if (IS_WRITE.test(block)) continue
    sites.push({ id: `${f}:${line}`, safe: SAFE.test(block), aggregates: USES_ROWS.test(block) })
  }
}

/**
 * The same class, one table over — and this half is a PREDICTION rather than a
 * post-mortem.
 *
 * `portfolio_benchmark_weights` carries an `as_of_date` and a snapshot FK, but
 * `UNIQUE (portfolio_id, asset_id)` currently permits exactly one date. Every
 * read is therefore accidentally correct, and the day that constraint is
 * relaxed for historical active weights — see
 * docs/tickets/portfolio-time-series-ingestion.md — every unfiltered read
 * starts merging index files across dates.
 *
 * This ratchet exists BEFORE the migration on purpose. Both previous times
 * this class of defect reached production, the guard was written afterwards.
 *
 * EVERY read counts here, not only aggregating ones: a benchmark weight is
 * looked up per asset far more often than it is summed, and picking the wrong
 * date returns a stale index weight rather than an obvious zero. One site used
 * `.maybeSingle()`, which ERRORS on multiple rows into a catch that returns
 * null — every asset would have read as off-benchmark with nothing logged.
 */
const BENCH_SAFE = /latestBenchmarkRows|\.eq\('as_of_date'|\.order\('as_of_date'|max\(as_of_date\)|benchmark-audit: safe/

const benchSites = []
for (const f of files) {
  const src = readFileSync(f, 'utf8')
  const re = /\.from\('portfolio_benchmark_weights'\)/g
  let m
  while ((m = re.exec(src))) {
    const line = src.slice(0, m.index).split('\n').length
    // Wider window than the holdings check: several of these build their map
    // in a callback well below the select.
    const block = src.slice(m.index, m.index + 3000)
    benchSites.push({ id: `${f}:${line}`, safe: BENCH_SAFE.test(block) })
  }
}
const benchUnsafe = benchSites.filter(s => !s.safe)

/* `aggregates` is now "uses the rows as a collection" -- summed OR rendered.
   The field keeps its name so the report lines below stay comparable with the
   numbers in the release ledger. */
const agg = sites.filter(s => s.aggregates)
const unsafe = agg.filter(s => !s.safe)
const unlisted = unsafe.filter(s => !NOT_YET_MIGRATED.has(s.id))
const stale = [...NOT_YET_MIGRATED].filter(id => !unsafe.some(s => s.id === id))

console.log(`portfolio_holdings query sites : ${sites.length}`)
console.log(`  aggregating                  : ${agg.length}`)
console.log(`  aggregating without a date   : ${unsafe.length}`)
console.log(`  awaiting migration (allowed) : ${NOT_YET_MIGRATED.size}`)
console.log(`benchmark weight query sites   : ${benchSites.length}`)
console.log(`  without a date rule          : ${benchUnsafe.length}`)

if (process.argv.includes('--list')) {
  console.log('\nUNSAFE SITES (aggregating, no date constraint):')
  unsafe.forEach(s => console.log(`  ${s.id}`))
}

if (unlisted.length) {
  console.error(`\nFAIL: ${unlisted.length} NEW aggregating query/queries with no date constraint:`)
  unlisted.forEach(s => console.error('  ' + s.id))
  console.error('\nUse latestSnapshotRows() from src/lib/holdings/latest-snapshot.ts.')
  console.error('portfolio_holdings is a series of dated snapshots; summing it')
  console.error('without a date multiplies every total by the number of dates.')
  process.exit(1)
}

if (benchUnsafe.length) {
  console.error(`\nFAIL: ${benchUnsafe.length} portfolio_benchmark_weights read(s) with no date rule:`)
  benchUnsafe.forEach(s => console.error('  ' + s.id))
  console.error('\nUse latestBenchmarkRows() from src/lib/holdings/latest-benchmark.ts,')
  console.error('or order by as_of_date and take one row. The table holds a single')
  console.error('date today and will hold a series; an unfiltered read merges them.')
  process.exit(1)
}

if (stale.length) {
  console.error(`\nFAIL: ${stale.length} allowlist entry/entries no longer match a site.`)
  console.error('Migrated or moved — remove them so the list keeps meaning something:')
  stale.forEach(id => console.error('  ' + id))
  process.exit(1)
}

console.log('PASS')
