#!/usr/bin/env node
/**
 * Daily closes for every name the books actually hold.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * "Every portfolio should be a time series" needs one input the database does
 * not have: a close, every trading day, for every held name. Measured
 * 2026-08-18, `price_history_cache` covers 8 symbols — 5 to 7 of the 35 to 92
 * names each book holds. `buildWeightSeries` refuses to emit a day below 95%
 * priced coverage, so nothing renders, which is the correct output and not a
 * bug. This closes the gap that makes it correct AND non-empty.
 *
 * ── What it does not need ─────────────────────────────────────────────────
 *
 * No migration. `price_history_cache` carries no `organization_id` — a closing
 * price is not tenant data, it is a market fact keyed by symbol. So this is an
 * INSERT-only backfill against an existing table, and re-running it is safe by
 * construction.
 *
 * CORRECTION, 2026-12-10: this paragraph used to say the table is
 * `UNIQUE (symbol, date)` "with the exact shape required". It is not, and has
 * not been since migration 20261203020000 was applied to production. See the
 * header of `upsert` below — the stale assumption is what broke this job for
 * five days, so the sentence that carried it is corrected here rather than
 * deleted.
 *
 * ── Provider ──────────────────────────────────────────────────────────────
 *
 * Yahoo's chart endpoint, the same one the seed and the scenario cards already
 * use. `docs/handoff.md` §5b is explicit that it is undocumented, unlicensed
 * and a bot-interstitial risk of the same class as iShares and Invesco — both
 * of which return HTTP 200 with HTML. So:
 *
 *   - every response is checked for JSON shape, never trusted by status code
 *   - a symbol that returns HTML is reported and skipped, not written
 *   - the source is stamped on every row, so a future licensed feed can be
 *     distinguished from this one without archaeology
 *
 * This is a pilot-blocking dependency, not a permanent design. It is written
 * so the provider can be swapped by replacing `fetchDailyCloses` alone.
 *
 * ── Proof of work ─────────────────────────────────────────────────────────
 *
 * `docs/handoff.md` §4: AN EXIT CODE IS NOT EVIDENCE A CHECK RAN. This prints
 * symbols requested, symbols fetched, rows written and rows skipped, and exits
 * non-zero if it wrote nothing while having symbols to write — a silent
 * success on an empty backfill is the failure mode.
 *
 * Usage:
 *   node scripts/backfill-price-history.mjs            # dry run, writes nothing
 *   node scripts/backfill-price-history.mjs --apply    # writes
 *   node scripts/backfill-price-history.mjs --apply --range=2y
 */

import { partitionSettled } from './lib/bar-settlement.mjs'
import {
  collectRefreshSymbols,
  REFRESH_SOURCES,
  REFRESH_SQL,
} from './lib/refresh-population.mjs'
import { collectStoredDates, missingDates } from './lib/price-cache-write.mjs'

const APPLY = process.argv.includes('--apply')
const RANGE = (process.argv.find(a => a.startsWith('--range=')) ?? '--range=1y').split('=')[1]

/**
 * ONE clock reading for the whole run. Two `new Date()` calls across a loop
 * that paces itself 250ms per symbol is a real race at the settlement
 * boundary: the first symbols would be judged unsettled and the last settled,
 * in the same run, for the same bar.
 */
const NOW = new Date()

/**
 * Two credential paths, because this writes market data shared by every
 * organisation and RLS-scoped keys cannot do that.
 *
 *   SUPABASE_SERVICE_ROLE_KEY + VITE_SUPABASE_URL  -> PostgREST
 *   SUPABASE_MGMT_TOKEN + SUPABASE_PROJECT_REF     -> Management API SQL
 *
 * The Management path exists because it is the one actually used to run this
 * the first time, and shipping a script nobody has executed is how you get a
 * backfill that exits 0 having done nothing.
 */
const SUPABASE_URL = process.env.VITE_SUPABASE_URL ?? process.env.SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const MGMT_TOKEN = process.env.SUPABASE_MGMT_TOKEN
const PROJECT_REF = process.env.SUPABASE_PROJECT_REF

const USE_MGMT = !!(MGMT_TOKEN && PROJECT_REF)

if (!USE_MGMT && !(SUPABASE_URL && SERVICE_KEY)) {
  console.error('FAIL: no usable credentials.')
  console.error('Set SUPABASE_SERVICE_ROLE_KEY + VITE_SUPABASE_URL,')
  console.error('or SUPABASE_MGMT_TOKEN + SUPABASE_PROJECT_REF.')
  console.error('This writes market data across every organisation, so an anon key cannot do it.')
  process.exit(1)
}

/** Escape a value for inline SQL. Only ever called with symbols, ISO dates and
 *  finite numbers produced by this file — never with provider prose. */
const lit = (v) => typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`

/**
 * Retried, because the Management API sits behind a gateway that returns a 502
 * HTML page on a large or slow statement. Measured: 500-row INSERTs failed
 * partway through a 33k-row backfill; 150 rows do not.
 *
 * The HTML body is the same shape of hazard the provider check guards against
 * — a non-JSON response that must never be parsed as data — so the status is
 * checked before the body is touched.
 */
const sql = async (query, attempt = 1) => {
  const r = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${MGMT_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  })
  const t = await r.text()
  if (!r.ok) {
    // A 4xx is a bad statement and will fail identically forever — EXCEPT 429,
    // which is the Management API throttling a bulk write it was never
    // designed for. Gateway 5xx and 429 are both worth repeating, with a much
    // longer wait for the throttle.
    const retryable = r.status >= 500 || r.status === 429
    if (retryable && attempt < 8) {
      const wait = r.status === 429 ? attempt * 8000 : attempt * 1500
      await new Promise(res => setTimeout(res, wait))
      return sql(query, attempt + 1)
    }
    throw new Error(`sql failed: ${r.status} ${t.slice(0, 200)}`)
  }
  return JSON.parse(t)
}

const rest = (path, init = {}) =>
  fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })

/**
 * Every symbol on a scheduled daily refresh, across every org. Market data is
 * not tenant-scoped.
 *
 * THREE populations now, not one: held, under research coverage, and carrying
 * an open recommendation. The rules, the counts and the reason each population
 * qualifies live in `scripts/lib/refresh-population.mjs`, which is pure and
 * unit-tested; this function only supplies the credential path.
 */
async function refreshSymbols() {
  if (USE_MGMT) {
    const rows = await sql(REFRESH_SQL)
    return rows.map(r => r.symbol)
  }

  const readPage = async (path, from, to) => {
    const r = await rest(path, {
      headers: { Range: `${from}-${to}`, 'Range-Unit': 'items' },
    })
    if (!r.ok) throw new Error(`symbol query failed for ${path}: ${r.status} ${await r.text()}`)
    return r.json()
  }

  const { symbols, perSource, sourceErrors } = await collectRefreshSymbols(readPage)
  for (const source of REFRESH_SOURCES) {
    const count = perSource[source.key]
    console.log(
      `  ${source.key.padEnd(20)}: ${count === null ? 'QUERY FAILED' : `${count} symbol(s)`}`,
    )
  }
  // Printed rather than thrown: see collectRefreshSymbols. A partial universe
  // is a smaller failure than no prices, but it must not be invisible.
  for (const e of sourceErrors ?? []) console.log(`  !! ${e}`)
  return symbols
}

/**
 * Daily closes from Yahoo. Returns null when the response is not the JSON this
 * expects — an HTML interstitial arrives with HTTP 200 and must not be parsed
 * into prices.
 */
/**
 * Yahoo spells share classes with a hyphen: BRK.B is BRK-B, BF.B is BF-B.
 *
 * This is a SPELLING difference for the same instrument, which is why it is
 * safe to retry automatically. Ticker CHANGES are not — SQ became XYZ and ZOOM
 * became ZM through corporate actions, and silently substituting those would
 * be inventing a mapping between two different identifiers. Those are reported
 * as failures for a human to resolve, which is what
 * docs/tickets/instrument-universe.md exists to fix properly with FIGI.
 */
const yahooSpelling = (symbol) => symbol.replace(/\./g, '-')

async function fetchDailyCloses(symbol, range) {
  const attempt = await fetchOne(symbol, range)
  if (!attempt.error) return attempt
  const alt = yahooSpelling(symbol)
  if (alt !== symbol) {
    const retry = await fetchOne(alt, range)
    // Rows keep the symbol OUR database uses, not Yahoo's spelling of it.
    if (!retry.error) return { rows: retry.rows.map(r => ({ ...r, symbol })) }
  }
  return attempt
}

async function fetchOne(symbol, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } })
  const text = await r.text()
  if (!r.ok) return { error: `HTTP ${r.status}` }
  if (!text.trim().startsWith('{')) return { error: 'non-JSON response (interstitial?)' }

  let body
  try { body = JSON.parse(text) } catch { return { error: 'unparseable JSON' } }

  const result = body?.chart?.result?.[0]
  const stamps = result?.timestamp
  const closes = result?.indicators?.quote?.[0]?.close
  if (!Array.isArray(stamps) || !Array.isArray(closes)) return { error: 'no series in payload' }

  const rows = []
  for (let i = 0; i < stamps.length; i++) {
    const close = closes[i]
    // A null close is a non-trading stamp. Writing it as 0 is precisely the
    // "absence rendered as a meaningful zero" defect every chart downstream
    // then has to defend against.
    if (close == null || !Number.isFinite(close) || close <= 0) continue
    rows.push({
      symbol,
      date: new Date(stamps[i] * 1000).toISOString().slice(0, 10),
      close,
      source: 'yahoo_chart_v8',
    })
  }
  return { rows }
}

/**
 * ── Why there is no conflict TARGET any more ──────────────────────────────
 *
 * This used to say `on conflict (symbol, date) do update` on the SQL path and
 * `?on_conflict=symbol,date` with `resolution=merge-duplicates` on the REST
 * path, both naming the table's `UNIQUE (symbol, date)`.
 *
 * That constraint no longer exists. Migration 20261203020000 replaced it with
 *
 *   create unique index price_history_cache_symbol_date_basis_key
 *     on price_history_cache (symbol, date, coalesce(price_basis, 'unknown'))
 *
 * which is the right CONSTRAINT -- it lets two adjustment bases coexist while
 * still colliding unlabelled rows -- and is impossible to name as a conflict
 * target through PostgREST. `on_conflict` takes column names, and Postgres
 * will not infer an index whose third key is an EXPRESSION from a bare column
 * list. So every write became:
 *
 *   42P10  there is no unique or exclusion constraint matching the
 *          ON CONFLICT specification
 *
 * Measured consequence: this job failed on every run from 2026-12-08, the
 * newest bar in price_history_cache was 2026-12-04 and the newest row was
 * written 2026-12-05 03:11 UTC. Five days with no market data.
 *
 * ── Why DO NOTHING rather than restoring a target ────────────────────────
 *
 * Insert-only is not a concession here, it is the behaviour this codebase's
 * own financial rules ask for. Yahoo adjusts its daily history RETROACTIVELY
 * after a split: re-fetching a year and overwriting what is stored silently
 * restates history onto a basis nobody declared, which is exactly the defect
 * `price_basis` was added to prevent and exactly how NOW and BKNG came to sit
 * on a pre-split basis against post-split closes. A stored close is a dated
 * observation. This job's job is to add the ones that are missing.
 *
 * The cost, stated rather than buried: a close stored wrongly can no longer
 * be corrected by re-running this. Correcting one is now a deliberate act
 * with a reason attached, which is the right shape for a financial record.
 *
 * Both credential paths use the same semantics on purpose, so the service-role
 * path cannot quietly behave differently from the management one.
 */
async function upsert(rows) {
  if (USE_MGMT) {
    const values = rows
      .map(r => `(${lit(r.symbol)}, ${lit(r.date)}::date, ${lit(r.close)}, ${lit(r.source)})`)
      .join(',')
    // No target: `do nothing` with no inference clause is satisfied by ANY
    // unique index, so it keeps working when the key changes shape again.
    await sql(`
      insert into public.price_history_cache (symbol, date, close, source)
      values ${values}
      on conflict do nothing`)
    return
  }
  // ── `resolution=ignore-duplicates` does NOT mean "no conflict target" ───
  //
  // That is what this said, and it was wrong. MEASURED: run 48770847230 on
  // 2026-12-11T11:12 UTC, on a commit that already carried the
  // target-removal fix, failed on its very first write:
  //
  //   409 {"code":"23505","details":"Key (symbol, date,
  //        COALESCE(price_basis, 'unknown'::text))=(A, 2025-12-11, unknown)
  //        already exists.", "message":"duplicate key value violates unique
  //        constraint \"price_history_cache_symbol_date_basis_key\""}
  //
  // So PostgREST does not emit a bare `ON CONFLICT DO NOTHING` when the
  // parameter is absent; the duplicate reached the index and raised. The
  // whole batch is rejected with it, which is why one already-stored close
  // killed a 205-symbol run at the first symbol.
  //
  // I am not naming a different target, because there is no column list that
  // can name an index whose third key is an expression. The duplicate is
  // removed BEFORE the insert instead -- see `missingDates()`. A conflict
  // clause is then not load-bearing, and the per-row fallback below exists
  // only for the narrow race where something else inserts the same
  // (symbol, date) between the read and the write.
  const r = await rest('price_history_cache', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(rows),
  })
  if (r.ok) return

  const body = await r.text()
  if (!body.includes('23505')) throw new Error(`write failed: ${r.status} ${body}`)

  // Lost the race on at least one row. Insert the rest individually so one
  // collision costs one row rather than the chunk.
  let raced = 0
  for (const row of rows) {
    const one = await rest('price_history_cache', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify([row]),
    })
    if (one.ok) continue
    const oneBody = await one.text()
    if (oneBody.includes('23505')) {
      raced += 1
      continue
    }
    throw new Error(`write failed: ${one.status} ${oneBody}`)
  }
  if (raced > 0) console.log(`  (${raced} row(s) already present, inserted concurrently)`)
}

/**
 * The dates this symbol already has stored, so they are never offered twice.
 * The decision itself lives in `./lib/price-cache-write.mjs`, which records
 * why it is a decision rather than a conflict clause.
 */
const storedDates = (symbol, fromDate, toDate) =>
  collectStoredDates(
    async path => {
      const r = await rest(path)
      if (!r.ok) throw new Error(`read failed: ${r.status} ${(await r.text()).slice(0, 200)}`)
      return r.json()
    },
    symbol,
    fromDate,
    toDate,
  )

/**
 * How many rows the table holds right now.
 *
 * Needed because the old success criterion was a lie by construction: it
 * counted rows FETCHED from the provider as "rows written", so a run that
 * inserted nothing at all still printed a large number and exited 0. With
 * insert-only semantics that matters more, not less -- a correct run on a
 * quiet day legitimately inserts very few rows, and the only way to tell that
 * apart from a run that wrote nothing is to measure.
 */
async function rowCount() {
  if (USE_MGMT) {
    const out = await sql('select count(*)::bigint as n from public.price_history_cache')
    const n = Number(out?.[0]?.n ?? out?.[0]?.count ?? NaN)
    return Number.isFinite(n) ? n : null
  }
  const r = await rest('price_history_cache?select=id', {
    method: 'HEAD',
    headers: { Prefer: 'count=exact', Range: '0-0' },
  })
  if (!r.ok) return null
  // Content-Range is `0-0/51740`, or `*/51740` when the range is empty.
  const total = (r.headers.get('content-range') ?? '').split('/')[1]
  const n = Number(total)
  return Number.isFinite(n) ? n : null
}

const main = async () => {
  console.log(`credential path               : ${USE_MGMT ? 'management API' : 'service role'}`)
  console.log('scheduled populations:')
  const symbols = await refreshSymbols()
  console.log(`symbols on daily refresh      : ${symbols.length} (deduplicated)`)
  console.log(`range                         : ${RANGE}`)
  console.log(`mode                          : ${APPLY ? 'APPLY' : 'dry run (writes nothing)'}`)

  const before = APPLY ? await rowCount() : null
  if (APPLY) console.log(`rows in table before          : ${before ?? 'unreadable'}`)

  let fetched = 0
  let offered = 0
  let heldBack = 0
  /** Settled bars the table already had, so they were never sent. */
  let alreadyStored = 0
  const failures = []
  /**
   * Symbols the provider answered for, with history that stops well short of
   * today.
   *
   * ── Why this is its own category ────────────────────────────────────────
   *
   * ROKU, measured 2026-12-10: Yahoo returns HTTP 200, a full `meta` block and
   * a current `regularMarketPrice` of 160.52 -- and ONE daily bar in a year.
   * `range=5d` and `range=1mo` both return an empty `timestamp` array. So this
   * job fetched it successfully every night, offered its single stored bar,
   * counted it among the symbols FETCHED, and reported nothing wrong, while
   * the newest ROKU close in the table stayed at 2026-11-09 -- 31 days, across
   * 29 portfolios, falling through to the undated `assets.current_price`.
   *
   * "Fetch failed" and "the provider has no recent observation" need different
   * answers: the first is retried, the second is a data question about the
   * instrument. Until now they were indistinguishable in this job's output.
   *
   * It does NOT fail the run. There is nothing this job can do about a
   * provider with no bars, and the alert for data the product reads being
   * stale belongs to `market-data-freshness.yml`, which already catches ROKU.
   * This makes the run that fetched it say so.
   */
  const noRecentObservation = []
  /** A weekend plus a holiday is four days, so five is the first suspicious gap. */
  const RECENT_DAYS = 5
  const newestAllowed = new Date(NOW.getTime() - RECENT_DAYS * 86400_000)
    .toISOString()
    .slice(0, 10)

  for (const symbol of symbols) {
    const { rows, error } = await fetchDailyCloses(symbol, RANGE)
    if (error || !rows?.length) {
      failures.push(`${symbol}: ${error ?? 'no rows'}`)
      continue
    }
    fetched += 1

    const newestBar = rows.reduce((max, r) => (r.date > max ? r.date : max), '')
    if (newestBar < newestAllowed) {
      noRecentObservation.push(
        `${symbol}: provider's newest daily bar is ${newestBar} (${rows.length} bar(s) in ${RANGE})`,
      )
    }

    // The current session's bar is withheld until the close has settled,
    // because the write is insert-only and a partial print would be permanent.
    const { settled, withheld } = partitionSettled(rows, NOW)
    heldBack += withheld.length

    // Only the dates that are not stored yet. The table's unique key is an
    // EXPRESSION index, which no PostgREST conflict target can name, so the
    // duplicate is removed here rather than tolerated by the database. Run
    // 48770847230 is what happens without this: one already-stored close
    // returned 23505 and took the whole 205-symbol run with it.
    let toWrite = settled
    if (APPLY && settled.length > 0) {
      const dates = settled.map(r => r.date).sort()
      const stored = await storedDates(symbol, dates[0], dates[dates.length - 1])
      toWrite = missingDates(settled, stored)
      alreadyStored += settled.length - toWrite.length
    }

    if (APPLY && toWrite.length > 0) {
      // Chunked: a 500-name book at 251 days is 125k rows in one body.
      // 150, not 500: the Management API gateway 502s on larger statements.
      const CHUNK = USE_MGMT ? 150 : 500
      for (let i = 0; i < toWrite.length; i += CHUNK) {
        await upsert(toWrite.slice(i, i + CHUNK))
        // Paced. The Management API throttles aggressively and a backfill that
        // trips it repeatedly is slower than one that never does.
        if (USE_MGMT) await new Promise(r => setTimeout(r, 400))
      }
    }
    offered += settled.length
    // Deliberate pacing. §5b records 8/8 rapid calls returning 200 and also
    // that this endpoint is a bot-block risk; hammering it is how that risk
    // becomes an outage.
    await new Promise(r => setTimeout(r, 250))
  }

  const after = APPLY ? await rowCount() : null
  const inserted = (before != null && after != null) ? after - before : null

  console.log(`symbols fetched               : ${fetched}`)
  console.log(`bars offered to the database  : ${offered}`)
  console.log(`bars withheld (unsettled)     : ${heldBack}`)
  if (APPLY) {
    console.log(`bars already stored, not sent : ${alreadyStored}`)
    console.log(`rows in table after           : ${after ?? 'unreadable'}`)
    console.log(`rows NEWLY INSERTED           : ${inserted ?? 'unmeasurable'}`)
  }
  console.log(`symbols failed                : ${failures.length}`)
  for (const f of failures.slice(0, 20)) console.log(`  ${f}`)
  console.log(`symbols with no recent bar    : ${noRecentObservation.length} (fetched fine, provider has nothing newer than ${newestAllowed})`)
  for (const s of noRecentObservation.slice(0, 20)) console.log(`  ${s}`)

  /**
   * ── Why the success criterion is two tests, not one ──────────────────────
   *
   * This used to be `written === 0`, where `written` counted rows FETCHED FROM
   * THE PROVIDER. That is not proof of work, it is proof of a download: a run
   * whose every write was rejected still printed a five-figure number and
   * exited 0. It did exactly that from 2026-12-08 on the SQL path, and would
   * have done so silently had PostgREST not returned a hard error.
   *
   * So: the provider test (did we get data at all) stays, and a second test on
   * the DATABASE's own row count is added. Insert-only means a correct run on a
   * day whose bars are already stored legitimately inserts zero rows, so a zero
   * delta is a warning rather than a failure -- but it is PRINTED, every time,
   * which is the thing that was missing.
   */
  if (symbols.length > 0 && offered === 0) {
    console.error('FAIL: symbols to backfill but zero settled bars produced. The provider or the query is broken.')
    process.exit(1)
  }
  if (APPLY && (before == null || after == null)) {
    console.error('FAIL: could not read the table row count, so this run cannot show it wrote anything.')
    process.exit(1)
  }
  if (APPLY && inserted === 0) {
    console.log('NOTE: zero new rows. Expected when every settled bar in range is already stored.')
  }
  console.log('PASS')
}

main().catch(e => { console.error(`FAIL: ${e.message}`); process.exit(1) })
