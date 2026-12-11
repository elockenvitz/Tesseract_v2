#!/usr/bin/env node
/**
 * Every PostgREST conflict target this repository sends, checked against the
 * unique indexes the database actually has.
 *
 * THIS IS A REPORTING TOOL, NOT A GATE. It needs an index inventory it cannot
 * obtain on its own (pg_indexes is not reachable through PostgREST), so wiring
 * it into CI would either pass vacuously or need credentials CI does not have.
 * Run it by hand after a migration that touches a unique key, and regenerate
 * the snapshot when you do.
 *
 * ── What it is for ──────────────────────────────────────────────────────
 *
 * `.upsert(rows, { onConflict: 'a,b' })` compiles to `ON CONFLICT (a, b) DO
 * UPDATE`, and Postgres must find a unique index matching that inference
 * specification. When it cannot:
 *
 *     42P10  there is no unique or exclusion constraint matching the
 *            ON CONFLICT specification
 *
 * PostgREST returns that as HTTP 400 and the whole statement is rejected. The
 * failure is invisible in review -- the target reads as correct -- and it
 * cannot be caught by a type check, because the string is just a string.
 *
 * Two kinds of mismatch produce it:
 *
 *   1. The WRONG COLUMNS. `asset_checklist_items` is unique on
 *      (asset_id, workflow_id, stage_id, item_id) and one site named three of
 *      those four. Every branch carry-forward silently dropped its notes.
 *
 *   2. An index key that is an EXPRESSION. `on_conflict` takes column NAMES,
 *      and Postgres will not infer `(user_id, COALESCE(list_id, ...),
 *      column_id)` from a bare column list. No target can name such an index,
 *      so the fix is to stop upserting, not to spell the target differently.
 *      This is what stopped `price_history_cache` ingestion on 2026-12-08 and
 *      what left `table_column_content_sources` at zero rows.
 *
 * Both were found by running this. That is the argument for keeping it.
 *
 * ── Usage ───────────────────────────────────────────────────────────────
 *
 *   node scripts/audit-conflict-targets.mjs
 *   node scripts/audit-conflict-targets.mjs --indexes path/to/inventory.json
 *   node scripts/audit-conflict-targets.mjs --self-test
 *
 * The default inventory is `docs/audit/unique-indexes-snapshot.json`, which is
 * a capture of production, dated inside the file. Regenerate it with the query
 * in that file's `note` field and replace the whole file; do not hand-edit
 * entries, because a snapshot nobody can reproduce is worse than none.
 *
 * Exit status: 0 when every target names an index, 1 when any does not, 2 on
 * a usage or inventory error.
 */
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '..')

const DEFAULT_INVENTORY = 'docs/audit/unique-indexes-snapshot.json'

/**
 * Source files that may contain a conflict target.
 *
 * `git ls-files` rather than a directory walk: it skips node_modules, build
 * output and anything gitignored for free, and it cannot pick up a stray file
 * a previous run left behind.
 */
function sourceFiles() {
  return execFileSync('git', ['ls-files', 'src', 'supabase', 'scripts'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
    .split('\n')
    .filter((f) => /\.(ts|tsx|mjs|js|cjs)$/.test(f))
}

/**
 * Strip comments before looking for targets.
 *
 * Without this the tool reports its own prose: several files quote the broken
 * targets in a comment explaining why they are broken, including this one.
 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p) => p + m.slice(p.length).replace(/./g, ' '))
}

/** The nearest `.from('table')` above an offset. */
function tableBefore(code, index) {
  const matches = [...code.slice(0, index).matchAll(/\.from\(\s*['"`]([A-Za-z0-9_]+)['"`]\s*\)/g)]
  return matches.length ? matches[matches.length - 1][1] : null
}

const lineOf = (code, index) => code.slice(0, index).split('\n').length

/** Every (table, target, site) this repository sends, comments excluded. */
export function collectTargets(files, read) {
  const found = []

  for (const rel of files) {
    let raw
    try {
      raw = read(rel)
    } catch {
      continue
    }
    const code = stripComments(raw)

    // supabase-js: .from('t').upsert(rows, { onConflict: 'a,b' })
    for (const m of code.matchAll(/onConflict:\s*['"`]([^'"`]+)['"`]/g)) {
      found.push({
        file: rel,
        line: lineOf(code, m.index),
        table: tableBefore(code, m.index),
        target: m[1].trim(),
        form: 'onConflict',
      })
    }

    // raw REST: 't?on_conflict=a,b'
    for (const m of code.matchAll(/['"`]([A-Za-z0-9_]+)\?([^'"`]*\bon_conflict=([^&'"`]+))/g)) {
      found.push({
        file: rel,
        line: lineOf(code, m.index),
        table: m[1],
        target: decodeURIComponent(m[3]).trim(),
        form: 'on_conflict=',
      })
    }
  }

  return found
}

const sortedKey = (target) =>
  target
    .split(',')
    .map((c) => c.trim())
    .sort()
    .join(',')

/**
 * Does any unique index on `table` match `target`?
 *
 * Column ORDER does not matter to Postgres's inference, so the comparison is
 * on the sorted set. An index carrying an expression key can never match, and
 * is reported with that as the reason -- the distinction decides the fix.
 */
export function classify(table, target, inventory) {
  if (!table) return { verdict: 'unattributed' }

  const entry = inventory.tables[table]
  if (!entry) return { verdict: 'table_absent' }

  const wanted = sortedKey(target)
  const exact = entry.unique.find((ix) => !ix.hasExpression && sortedKey(ix.columns.join(',')) === wanted)
  if (exact) return { verdict: 'ok', index: exact.name }

  const expressionOnly = entry.unique.length > 0 && entry.unique.every((ix) => ix.hasExpression || ix.columns.length === 1)
  return {
    verdict: 'no_matching_index',
    expressionOnly,
    candidates: entry.unique.map(
      (ix) => `${ix.name} (${ix.columns.join(', ')}${ix.hasExpression ? ' + expression key' : ''})`,
    ),
  }
}

function loadInventory(file) {
  const parsed = JSON.parse(readFileSync(path.resolve(repoRoot, file), 'utf8'))
  if (!parsed || typeof parsed.tables !== 'object') {
    throw new Error(`${file}: expected an object with a "tables" map`)
  }
  return parsed
}

function report(findings, inventory, { quiet = false } = {}) {
  const broken = findings.filter((f) => f.verdict === 'no_matching_index')
  const absent = findings.filter((f) => f.verdict === 'table_absent')
  const unknown = findings.filter((f) => f.verdict === 'unattributed')

  if (!quiet) {
    console.log(`inventory captured : ${inventory.capturedAt ?? '(undated)'}`)
    console.log(`targets checked    : ${findings.length}`)
    console.log(`no matching index  : ${broken.length}`)
    console.log(`table not in snapshot: ${absent.length}`)
    console.log(`could not attribute to a table: ${unknown.length}`)
    console.log('')

    for (const f of broken) {
      console.log(`FAIL ${f.file}:${f.line}`)
      console.log(`  ${f.table} <- ${f.target}  [${f.form}]`)
      console.log(`  unique indexes on ${f.table}: ${f.candidates.join(' | ') || '(none)'}`)
      console.log(
        f.expressionOnly
          ? '  No column list can name this index. Stop upserting: update, then insert.'
          : '  Name the index\'s own columns.',
      )
      console.log('')
    }

    for (const f of absent) {
      console.log(`SKIP ${f.file}:${f.line} -- "${f.table}" is not in the snapshot`)
      console.log('  Either the table does not exist in this project, or the snapshot predates it.')
    }
    for (const f of unknown) {
      console.log(`SKIP ${f.file}:${f.line} -- no .from() above this target`)
    }
  }

  return broken.length
}

/**
 * Prove the check can fail.
 *
 * Runs the classifier against a fixture holding one of each outcome. A tool
 * whose only evidence is "it printed PASS against today's tree" cannot
 * distinguish working from inert -- the exact defect class this repository
 * keeps finding in its own gates.
 */
function selfTest() {
  const inventory = {
    capturedAt: 'fixture',
    tables: {
      two_plain_columns: {
        unique: [
          { name: 'pkey', columns: ['id'], hasExpression: false },
          { name: 'ab_key', columns: ['a', 'b'], hasExpression: false },
        ],
      },
      expression_keyed: {
        unique: [
          { name: 'pkey', columns: ['id'], hasExpression: false },
          { name: 'expr_key', columns: ['user_id', 'column_id'], hasExpression: true },
        ],
      },
    },
  }

  const cases = [
    ['two_plain_columns', 'a,b', 'ok'],
    ['two_plain_columns', 'b,a', 'ok'],
    ['two_plain_columns', 'a', 'no_matching_index'],
    ['two_plain_columns', 'a,b,c', 'no_matching_index'],
    ['expression_keyed', 'user_id,list_id,column_id', 'no_matching_index'],
    ['never_heard_of_it', 'a', 'table_absent'],
    [null, 'a', 'unattributed'],
  ]

  let failures = 0
  for (const [table, target, expected] of cases) {
    const got = classify(table, target, inventory).verdict
    const ok = got === expected
    if (!ok) failures += 1
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${table ?? '(no table)'} <- ${target}: ${got} (want ${expected})`)
  }

  // The expression case must also say WHY, because that is what changes the
  // fix from "rename the target" to "do not upsert".
  const expr = classify('expression_keyed', 'user_id,list_id,column_id', inventory)
  if (expr.expressionOnly !== true) {
    failures += 1
    console.log('FAIL expression index was not reported as unnameable')
  } else {
    console.log('ok   expression index reported as unnameable')
  }

  // And the comment stripper must not report the tool's own prose.
  const quoted = collectTargets(['x.ts'], () => `
    // onConflict: 'ghost,columns'
    /* .from('ghost_table').upsert(r, { onConflict: 'more,ghosts' }) */
    supabase.from('real_table').upsert(r, { onConflict: 'a,b' })
  `)
  if (quoted.length !== 1 || quoted[0].table !== 'real_table') {
    failures += 1
    console.log(`FAIL comment stripping: found ${JSON.stringify(quoted)}`)
  } else {
    console.log('ok   targets quoted in comments are not reported')
  }

  console.log(failures === 0 ? '\nself-test PASS' : `\nself-test FAIL (${failures})`)
  return failures
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) {
    process.exit(selfTest() === 0 ? 0 : 1)
  }

  const idx = argv.indexOf('--indexes')
  const inventoryFile = idx >= 0 ? argv[idx + 1] : DEFAULT_INVENTORY
  if (idx >= 0 && !inventoryFile) {
    console.error('--indexes needs a path')
    process.exit(2)
  }

  let inventory
  try {
    inventory = loadInventory(inventoryFile)
  } catch (err) {
    console.error(`could not read the index inventory: ${err.message}`)
    console.error(`Expected ${inventoryFile}. See the header for how to regenerate it.`)
    process.exit(2)
  }

  const read = (rel) => readFileSync(path.join(repoRoot, rel), 'utf8')
  const findings = collectTargets(sourceFiles(), read).map((f) => ({
    ...f,
    ...classify(f.table, f.target, inventory),
  }))

  const broken = report(findings, inventory)
  if (broken > 0) {
    console.log(`${broken} conflict target(s) name no unique index. Each one is an HTTP 400.`)
    process.exit(1)
  }
  console.log('PASS: every attributed conflict target names a unique index.')
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main()
}
