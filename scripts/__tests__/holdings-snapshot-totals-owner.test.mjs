/**
 * `total_market_value` and `total_positions` have ONE owner: the database.
 *
 * ── What this guards, and what it honestly cannot ─────────────────────────
 *
 * Migration `20261211210000` makes those two columns derived, by a
 * statement-level trigger on `portfolio_holdings_positions`. The invariant
 * that matters -- the summary always agrees with the positions under it -- is
 * a DATABASE property, and the behavioural proof of it is
 * `supabase/tests/holdings-snapshot-totals-derived.sql`: 14 criteria against
 * a real PostgreSQL 17.11 cluster, including a failure injection that
 * reproduces the production defect with the triggers detached.
 *
 * CI CANNOT RUN THAT SUITE. There is no test database: the `db` job has no
 * credentials and says so rather than reporting green, and there is no Docker
 * on the build machine. That is a pre-existing environmental limit, stated
 * plainly rather than papered over, and it is why this file exists instead of
 * the real thing.
 *
 * So what IS this? A RATCHET on the writer inventory. It cannot prove the
 * trigger works. It can prove that no NEW code starts writing those columns
 * without someone noticing -- which is the failure mode that produced the
 * defect in the first place: three writers each maintaining their own copy of
 * a figure, and two more mutating the positions underneath without updating
 * it.
 *
 * Its evidence is source text, which this repository treats as weak for good
 * reason. It is a complement to the SQL suite, not a substitute, and it is
 * labelled that way so nobody reads a green run here as proof the invariant
 * holds.
 *
 * ── The cause this came from, measured not guessed ────────────────────────
 *
 * Production 2026-12-11: 14 of 32 portfolios' latest snapshot carried a
 * `total_market_value` disagreeing with the sum of its own positions. All 14
 * are `paper` or `manual_eod` -- the only modes where an executed trade
 * reflects into holdings. Zero consistent portfolios had a post-upload
 * position write. `accepted-trade-service` upserts, updates and deletes those
 * positions and never touched either summary column.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const MIGRATION = 'supabase/migrations/20261211210000_holdings_snapshot_totals_derived.sql'

/**
 * Every file allowed to name those columns in a write to the snapshots table,
 * with WHY it is allowed. A file not on this list failing the test is the
 * point; adding it here is a decision someone has to make deliberately.
 */
const REGISTERED_WRITERS = {
  'supabase/functions/holdings-api/index.ts':
    'Writes the figures in its snapshot upsert. REDUNDANT once the migration ' +
    'is applied -- the trigger overwrites them the moment the positions land ' +
    '-- but deliberately left in place, because removing it before the ' +
    'migration is applied would leave uploads with 0 positions and a null ' +
    'value. There is no ordering hazard either way: unapplied, it behaves ' +
    'exactly as today; applied, its claim is corrected within the same ' +
    'transaction-adjacent window. Removal is a follow-up gated on the ' +
    'migration being live.',
  'supabase/functions/holdings-sftp-sync/index.ts': 'Same as holdings-api.',
  'src/lib/services/holdings-snapshot-write.ts':
    'The frontend writer. Same reasoning as holdings-api.',
  'scripts/staging/seed-staging.mjs':
    'The STAGING seeder, and the same reasoning as holdings-api -- with one ' +
    'extra constraint. It builds the demo book by inserting a snapshot and ' +
    'its positions directly, so until the migration is applied it has to ' +
    'state total_market_value and total_positions itself: a snapshot with ' +
    'null totals renders a book worth nothing, which is exactly the ' +
    'condition the recording readiness gate exists to catch. It also cannot ' +
    'rely on the trigger even once that migration IS live, because it runs ' +
    'as the service role against a project whose migration state is not ' +
    'guaranteed to match the repo. Staging only; it never touches ' +
    'production. Removal is gated on the same migration as the other three.',
}

/** Migrations are history and must not be rewritten; they are not writers. */
/**
 * Migrations are history and must not be rewritten; they are not writers.
 *
 * Test files are exempt too, and that exemption was EARNED rather than
 * assumed: `holdings-upload-retry-safety.test.ts` legitimately models the
 * triggers in its store double -- it derives `total_positions` so a test can
 * assert what a half-finished upload leaves behind -- and the first version
 * of this list flagged it. A double that reproduces the invariant is not a
 * second writer of it.
 */
const EXEMPT_PREFIXES = ['supabase/migrations/', 'docs/']
const isTestFile = rel => /(^|\/)__tests__\//.test(rel) || /\.test\.[cm]?[jt]sx?$/.test(rel)

function sourceFiles() {
  const roots = ['src', 'supabase/functions', 'scripts']
  const out = []
  const walk = dir => {
    let entries
    try {
      entries = readdirSync(path.join(REPO, dir))
    } catch {
      return
    }
    for (const e of entries) {
      if (e === 'node_modules' || e === 'dist' || e === '.git') continue
      const rel = `${dir}/${e}`
      const full = path.join(REPO, rel)
      if (statSync(full).isDirectory()) walk(rel)
      else if (/\.(ts|tsx|mjs|js)$/.test(e)) out.push(rel)
    }
  }
  roots.forEach(walk)
  return out
}

/** Comments discuss these columns at length; only real code counts. */
const strip = src =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

/** The same, for SQL: block comments plus `--` line comments. */
const stripSql = src =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter(line => !line.trimStart().startsWith('--'))
    .join('\n')

describe('the snapshot summary has one owner', () => {
  it('the migration exists and attaches all three triggers', () => {
    /*
     * Comments STRIPPED before counting. The first version counted
     * `for each statement` over the raw file and got 4 for 3 triggers --
     * the fourth was the header comment explaining why statement level was
     * chosen. A gate that counts its own documentation is measuring prose.
     */
    const sql = stripSql(readFileSync(path.join(REPO, MIGRATION), 'utf8'))

    // All three events. A missing DELETE trigger is the case where emptying a
    // snapshot leaves its stale figures standing, which is criterion 4 of the
    // SQL suite.
    expect(sql).toMatch(/after insert on public\.portfolio_holdings_positions/i)
    expect(sql).toMatch(/after update on public\.portfolio_holdings_positions/i)
    expect(sql).toMatch(/after delete on public\.portfolio_holdings_positions/i)

    // Statement level with transition tables, not row level. Row level would
    // run a full aggregation per row: 149 of them for one upload.
    expect(sql).toMatch(/for each statement/i)
    expect(sql).toMatch(/referencing new table as new_rows/i)
    expect(sql).toMatch(/referencing old table as old_rows/i)
    // Exactly one `for each row`, and it is the snapshot-side BEFORE trigger,
    // which has to be row-level to rewrite NEW. The three position triggers
    // must stay statement-level: row level there would run a full
    // aggregation per row, 149 of them for one upload.
    expect(sql.match(/for each row/gi)).toHaveLength(1)
    expect(sql.match(/for each statement/gi)).toHaveLength(3)
  })

  it('also guards the snapshot side, or the orphan case stays open', () => {
    const sql = stripSql(readFileSync(path.join(REPO, MIGRATION), 'utf8'))

    /*
     * The position triggers alone have a HOLE, measured on a scratch cluster
     * before it was closed:
     *
     *   HOLE CONFIRMED: orphan snapshot still claims 250000000 / 149
     *                   with ZERO positions
     *
     * An upload is two PostgREST requests, so the snapshot row commits alone
     * carrying the writer's claim. A trigger that reacts to position writes
     * cannot help when no position is written, and reordering the two
     * statements cannot either -- each commits by itself.
     */
    expect(sql).toMatch(
      /before insert or update on public\.portfolio_holdings_snapshots/i,
    )
    // BEFORE, so it can rewrite NEW; row level, because only a row-level
    // trigger may.
    expect(sql).toMatch(/force_holdings_snapshot_totals/)
    expect(sql).toMatch(/into new\.total_positions,\s*new\.total_market_value/i)
  })

  it('derives the value with a bare sum, so all-unpriced stays NULL', () => {
    // Stripped, because the two NEGATIVE assertions below would otherwise be
    // satisfiable -- or breakable -- by a comment that merely mentions the
    // forbidden shape. The migration's own prose discusses `coalesce` at
    // length.
    const sql = stripSql(readFileSync(path.join(REPO, MIGRATION), 'utf8'))
    // `sum()` over all-NULL returns NULL, which is the wanted answer. A
    // `coalesce(sum(...), 0)` would assert the book is worth nothing and give
    // a sizing surface a zero denominator.
    expect(sql).toMatch(/sum\(p\.market_value\)/)
    expect(sql).not.toMatch(/coalesce\(\s*sum\(/i)
    // The count, by contrast, IS coalesced: zero positions really is zero.
    expect(sql).toMatch(/coalesce\(agg\.n,\s*0\)/)
  })

  it('uses a LEFT JOIN so an emptied snapshot is not skipped', () => {
    const sql = stripSql(readFileSync(path.join(REPO, MIGRATION), 'utf8'))
    expect(sql).toMatch(/left join/i)
  })

  it('carries no privilege of its own', () => {
    // Stripped for the same reason: the migration explains at length WHY a
    // definer trigger would be wrong, and an unstripped negative assertion
    // would fail on the explanation.
    const sql = stripSql(readFileSync(path.join(REPO, MIGRATION), 'utf8'))
    // A DEFINER trigger here would be a route to updating a snapshot the
    // caller cannot otherwise reach.
    expect(sql).not.toMatch(/security definer/i)
    // But the search_path is still pinned.
    expect(sql).toMatch(/set search_path to 'public'/i)
  })
})

/**
 * Does this source write one of the summary columns TO THE SNAPSHOTS TABLE?
 *
 * ── The first version of this was wrong, and the suite said so ────────────
 *
 * It matched `/\btotal_market_value\s*:/` over the whole file and reported
 * four offenders, none of which writes anything:
 *
 *   - `holdings-position-counts.ts:75`   a TypeScript interface field
 *   - `pro-forma-baseline-service.ts:117` another interface field
 *   - `pro-forma-baseline-service.ts:329` the DERIVED total this very change
 *                                         set up, in a returned object
 *   - `_shared/portfolio-ideas.ts:283`    its own computed output object
 *
 * A key name is not a write. The column appears as a type, as an in-memory
 * field, and as a read -- the ops pages read `total_positions` deliberately
 * and route it through `holdings-position-counts`. Found by running the
 * ratchet, not by reading it, and recorded because a gate that cries wolf
 * gets switched off.
 *
 * So an offender must do BOTH: name the snapshots table in a mutation, and
 * name one of the columns as an object key. Coarse -- it does not parse --
 * but correct for what this ratchet is for: catching a NEW writer.
 */
function writesSummaryToSnapshots(src) {
  const namesColumn =
    /\btotal_market_value\s*:/.test(src) || /\btotal_positions\s*:/.test(src)
  if (!namesColumn) return false
  const mutatesTable =
    /from\(\s*['"]portfolio_holdings_snapshots['"]\s*\)[\s\S]{0,400}?\.(insert|upsert|update)\(/
      .test(src) ||
    /(insert|update)\s+(into\s+)?(public\.)?portfolio_holdings_snapshots/i.test(src)
  return mutatesTable
}

describe('the writer detector itself', () => {
  // CLAUDE.md: a gate must be proven to fail when it should. These are the
  // four shapes the first version got wrong plus the one it must catch.
  it('ignores a type declaration', () => {
    expect(writesSummaryToSnapshots('interface X { total_market_value: number | null }'))
      .toBe(false)
  })

  it('ignores a returned in-memory object', () => {
    expect(writesSummaryToSnapshots('return { total_market_value: sum(rows) }'))
      .toBe(false)
  })

  it('ignores a read of the column', () => {
    expect(
      writesSummaryToSnapshots(
        "supabase.from('portfolio_holdings_snapshots').select('total_positions')",
      ),
    ).toBe(false)
  })

  it('CATCHES a new upsert that claims the figures', () => {
    expect(
      writesSummaryToSnapshots(
        "await supabase.from('portfolio_holdings_snapshots')" +
          '.upsert({ portfolio_id: p, total_market_value: 1, total_positions: 2 })',
      ),
    ).toBe(true)
  })

  it('CATCHES it in raw SQL too', () => {
    expect(
      writesSummaryToSnapshots(
        'insert into portfolio_holdings_snapshots (x) values (1); total_positions: 3',
      ),
    ).toBe(true)
  })
})

describe('the snapshot summary has one owner (inventory)', () => {
  it('no unregistered file writes either summary column', () => {
    const offenders = []
    for (const rel of sourceFiles()) {
      if (EXEMPT_PREFIXES.some(p => rel.startsWith(p))) continue
      if (isTestFile(rel)) continue
      if (Object.hasOwn(REGISTERED_WRITERS, rel)) continue
      if (writesSummaryToSnapshots(strip(readFileSync(path.join(REPO, rel), 'utf8')))) {
        offenders.push(rel)
      }
    }
    expect(offenders).toEqual([])
  })

  it('every registered writer still exists, so the list cannot rot', () => {
    // A ratchet listing files that are gone stops ratcheting silently. This
    // is the failure mode where an allowlist outlives its subject.
    for (const rel of Object.keys(REGISTERED_WRITERS)) {
      expect(() => readFileSync(path.join(REPO, rel), 'utf8')).not.toThrow()
    }
  })

  it('each registered writer actually writes a column, so none is stale', () => {
    for (const rel of Object.keys(REGISTERED_WRITERS)) {
      const src = strip(readFileSync(path.join(REPO, rel), 'utf8'))
      expect(
        writesSummaryToSnapshots(src),
        `${rel} is registered as a writer but writes neither column`,
      ).toBe(true)
    }
  })

  it('the behavioural suite exists and refuses to run against a project', () => {
    const suite = readFileSync(
      path.join(REPO, 'supabase/tests/holdings-snapshot-totals-derived.sql'),
      'utf8',
    )
    // It drops schema public. The warning must be impossible to miss, because
    // the other suites in that directory ARE run against a live project by
    // `npm run sec:suite`.
    expect(suite).toMatch(/drop schema if exists public cascade/i)
    expect(suite).toMatch(/scratch cluster/i)
    expect(suite).toMatch(/[Nn]ever against production/)
    // And it must carry the failure injection, or it proves nothing.
    expect(suite).toMatch(/FAILURE INJECTION/)
  })
})
