#!/usr/bin/env node
/**
 * Every relation the frontend queries must exist in production.
 *
 * ── The defect this catches ───────────────────────────────────────────────
 *
 * Measured on 2026-12-10: the frontend calls `.from()` on NINE relations that
 * do not exist in production's `public` schema. Each is a query that fails
 * with PostgREST 42P01 every time, for every user, in every organisation.
 * Four of them sit in a hook with zero importers; five sit in reachable
 * component paths, which means five features that cannot have worked since
 * the relation went away or never arrived.
 *
 * Nothing caught it. `src/types/database.ts` as committed covers 4 of 314
 * relations, so the Supabase client's generics degrade and every table name
 * is as good as any other -- the compiler has nothing to object to. The
 * authoritative 702 KB schema DOES catch it, but integrating that costs 28
 * minutes of compile time (measured, against 2m20s today) and is a separate
 * piece of work. This guard gets the same finding for 300ms.
 *
 * ── Why an allowlist, and why each entry must carry a reason ──────────────
 *
 * The nine are not fixed by this commit, because each needs a different
 * answer: delete the dead hook, create the missing table, or redirect the
 * query at the relation that replaced it. An allowlist with a written reason
 * per entry is the honest way to add a guard to a codebase that is already
 * violating it -- and because the list is a closed set, a TENTH violation
 * fails the build.
 *
 * The allowlist is deliberately NOT a count. A ceiling of nine would pass
 * while somebody swapped a known-dead reference for a brand new one, which is
 * the documented failure mode of every aggregate ratchet in this repository.
 *
 * ── Usage ─────────────────────────────────────────────────────────────────
 *
 *   npm run guard:relations
 *   npm run guard:relations -- --inject   # non-vacuity proof
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')
const INVENTORY = path.join(ROOT, 'docs/audit/baselines/production-relations.json')
const INJECT = process.argv.includes('--inject')

/**
 * A floor, so the guard cannot pass by scanning nothing. The exact failure
 * mode CLAUDE.md standing rule 3 names: a check that type-checks nothing
 * passes.
 */
const MIN_FILES = 800
const MIN_REFERENCES = 150

/**
 * Names that `.from(` can be called with that are not relations at all:
 * parameters and locals in generic helpers. Matched exactly, and kept tiny --
 * anything longer than this list is a sign the extractor is wrong, not that
 * the exception list needs growing.
 */
const NOT_A_RELATION = new Set(['tbl', 'table', 'tableName', 'x', 'name', 'relation'])

/**
 * Known violations, each with the reason it is still here and what closing it
 * requires. A new violation is a FAILURE; these are a debt register.
 *
 * ── `reachable` means a path to a ROUTED entry, and I got it wrong twice ──
 *
 * The first version of this register set `reachable: true` for
 * `investment_themes` and `theme_asset_links` on the grounds that each
 * module is exported through a barrel. A barrel export is not reachability:
 * `export * from './widgets'` carries a component into the barrel whether or
 * not anything imports it from there. Both were dead. Corrected.
 *
 * Two things made the re-check harder than it should have been, and both are
 * worth knowing before anyone re-measures this:
 *
 *  1. The symbol changes at every hop. Walking up from useCapture.ts to
 *     RichTextEditor.tsx, the name that matters for the next hop is
 *     `RichTextEditor`, not `useCapture`. Holding the original symbol made
 *     every chain through a barrel look dead, including useCapture, which is
 *     eleven hops from App.tsx and plainly live.
 *
 *  2. This app routes its pages through React.lazy:
 *
 *         const ProjectsPage = lazy(() => import('./ProjectsPage')...)
 *
 *     so a reachability pass that matches only `import ... from '...'` misses
 *     every lazily routed page and everything underneath it. DashboardPage
 *     lazy-loads most of the app, so that is a systematic under-report, not
 *     an edge case. It is why `profiles` first looked dead and is in fact
 *     reachable: CreateCollectionModal <- ProjectCollectionsSidebar <-
 *     ProjectsPage <-(lazy) DashboardPage <- App.tsx.
 *
 * So `reachable: false` here means: no path to App.tsx was found by a pass
 * that follows BOTH static and dynamic imports and re-derives the symbol at
 * each hop. It does not mean the file is unused by tests or stories.
 */
const KNOWN_MISSING = {
  ai_artifacts: {
    site: 'src/hooks/ai/useAiArtifacts.ts',
    reachable: true,
    why: 'The artifacts table was designed and never applied to production. The hook has two component importers (AiArtifactSave, AISection), so the save path is reachable and fails. Closing it means applying the table or removing the feature.',
  },
  asset_workflow_checklist: {
    site: 'src/hooks/useCapture.ts',
    reachable: true,
    why: 'Reached through RichTextEditor and EntityCaptureCard. Production has asset_checklist_items and general_checklist_items; this name matches neither, so the query is probably meant to be one of them. Needs somebody who knows which.',
  },
  chart_configurations: {
    site: 'src/hooks/useChartData.ts',
    reachable: false,
    why: 'useChartData has ZERO non-test importers. Dead with the hook.',
  },
  chart_templates: {
    site: 'src/hooks/useChartData.ts',
    reachable: false,
    why: 'Dead with useChartData. Also carries an invalid write: .update({ use_count }) on a table that does not exist.',
  },
  custom_data_series: {
    site: 'src/hooks/useChartData.ts',
    reachable: false,
    why: 'Dead with useChartData.',
  },
  investment_themes: {
    site: 'src/hooks/workflow/useWorkflowQueries.ts',
    reachable: false,
    why: 'Production has `themes`, not `investment_themes`. Almost certainly a rename this query did not follow. CORRECTED 2026-12-10, was `true`: being exported through the workflow hooks barrel is not reachability. `useWorkflowQueries` appears nowhere outside src/hooks/workflow/, so the barrel re-exports a symbol nobody imports, and there is no path to a routed entry.',
  },
  profiles: {
    site: 'src/components/projects/CreateCollectionModal.tsx',
    reachable: true,
    why: 'Production has `users` and `user_profile_extended`; there is no `profiles`. The Supabase starter convention is `profiles`, so this looks like boilerplate that was never adapted. Reached from ProjectCollectionsSidebar, so the member picker in that modal returns an error.',
  },
  shared_charts: {
    site: 'src/hooks/useChartData.ts',
    reachable: false,
    why: 'Dead with useChartData. Also carries an invalid write: .update({ view_count }) on a table that does not exist.',
  },
  theme_asset_links: {
    site: 'src/components/ideas/widgets/RelatedAssets.tsx',
    reachable: false,
    why: 'Production has `theme_assets`, with exactly the theme_id and asset_id this query selects, so the fix is a one-word rename. CORRECTED 2026-12-10, was `true`: the ideas widgets barrel exports RelatedAssets, but nothing imports it from there. AssetTableView reaches into ./widgets/MiniChart directly and names no other widget, and nobody imports components/ideas at all. The component is dead, so fixing the name would change nothing a user sees.',
  },
}

let failed = false
const fail = (msg) => { console.error(msg); failed = true }

function collect(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git') continue
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) collect(full, out)
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

/**
 * `.from('name')` with a string literal. A computed target -- `.from(tbl)` --
 * cannot be checked statically and is skipped rather than guessed at; those
 * are rare and live in generic helpers.
 *
 * Comments are stripped first. A relation named inside a comment explaining
 * THIS defect would otherwise be reported as a violation, which would make
 * the guard impossible to document.
 */
const FROM_CALL = /\.from\(\s*['"`]([a-zA-Z0-9_]+)['"`]\s*\)/g

function strip(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

/**
 * ── Why the inventory is read defensively ────────────────────────────────
 *
 * The first CI run of this guard did not fail, it CRASHED:
 *
 *   Error: ENOENT: no such file or directory, open
 *     '.../docs/audit/baselines/production-relations.json'
 *       at readFileSync (node:fs:440:20)
 *
 * `docs/audit/baselines/*.json` is gitignored -- deliberately, to keep full
 * security captures off main -- so the file existed on the laptop and not in
 * the checkout. `.gitignore` now carries a third narrow negation for it, and
 * says why at length.
 *
 * The stack trace is the part worth fixing here. A guard that throws is
 * indistinguishable from a guard that is broken, and it exits with the same 1
 * it uses for a real finding -- so a missing inventory reads as "the frontend
 * queries a nonexistent relation" to anyone skimming a red check. It now says
 * what is wrong and what to do about it.
 */
let inventory
try {
  inventory = JSON.parse(readFileSync(INVENTORY, 'utf8'))
} catch (err) {
  const where = path.relative(ROOT, INVENTORY).split(path.sep).join('/')
  console.error(
    `FAIL: cannot read the relation inventory at ${where}\n` +
    `      ${err.code === 'ENOENT' ? 'The file is not there.' : String(err.message)}\n` +
    '\n' +
    '      This is NOT a finding about the frontend. The guard could not run.\n' +
    '\n' +
    '      `docs/audit/baselines/*.json` is gitignored to keep full security\n' +
    '      captures off main, so this file needs its negation in .gitignore to\n' +
    '      reach CI. Check that the negation is still there and the file is\n' +
    `      tracked:   git ls-files ${where}`
  )
  process.exit(1)
}

if (!Array.isArray(inventory.relations) || inventory.relations.length === 0) {
  console.error(
    'FAIL: the relation inventory has no `relations` array, or it is empty.\n' +
    '      An empty inventory would make EVERY query look like a violation --\n' +
    '      loud rather than silent, but still not a finding about the frontend.'
  )
  process.exit(1)
}

const known = new Set(inventory.relations)

if (known.size !== inventory.count) {
  fail(`FAIL: inventory says count ${inventory.count} but lists ${known.size} distinct relations.`)
}

const ageDays = Math.floor((Date.now() - Date.parse(inventory.capture)) / 86400000)
console.log(`frontend-relation-audit: project ${inventory.project_ref}`)
console.log(`  inventory: ${known.size} relations in schema ${inventory.schema}, captured ${inventory.capture} (${ageDays} day(s) ago)`)

const files = collect(SRC)
if (files.length < MIN_FILES) {
  fail(
    `FAIL: scanned only ${files.length} file(s) under src, expected at least ${MIN_FILES}.\n` +
    '      A guard that reads nothing passes. Fix the walk rather than lowering this floor.'
  )
}

/** relation -> sorted list of repo-relative files referencing it */
const refs = new Map()
let totalRefs = 0

for (const file of files) {
  const code = strip(readFileSync(file, 'utf8'))
  for (const m of code.matchAll(FROM_CALL)) {
    const name = m[1]
    if (NOT_A_RELATION.has(name)) continue
    totalRefs += 1
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    if (!refs.has(name)) refs.set(name, new Set())
    refs.get(name).add(rel)
  }
}

if (INJECT) {
  // A relation name that cannot exist, planted as if somebody had just typed
  // it. The guard MUST report it, and must NOT be satisfied by the allowlist.
  refs.set('definitely_not_a_real_table', new Set(['src/injected/by-the-guard.ts']))
  console.log('  --inject: planted `definitely_not_a_real_table`')
}

console.log(`  scanned: ${files.length} file(s), ${totalRefs} literal .from() reference(s), ${refs.size} distinct relation(s)`)

if (totalRefs < MIN_REFERENCES && !INJECT) {
  fail(
    `FAIL: found only ${totalRefs} .from() reference(s), expected at least ${MIN_REFERENCES}.\n` +
    '      The extraction regex has probably stopped matching. Fix it rather than\n' +
    '      lowering this floor.'
  )
}

const missing = [...refs.keys()].filter((n) => !known.has(n)).sort()
const unexpected = missing.filter((n) => !(n in KNOWN_MISSING))
const stillOpen = missing.filter((n) => n in KNOWN_MISSING)
const fixed = Object.keys(KNOWN_MISSING).filter((n) => !missing.includes(n)).sort()

if (stillOpen.length > 0) {
  console.log(`\n  ${stillOpen.length} KNOWN missing relation(s), unchanged:`)
  for (const n of stillOpen) {
    const e = KNOWN_MISSING[n]
    console.log(`    ${n}  (${e.reachable ? 'REACHABLE' : 'dead code'})`)
    console.log(`      ${[...refs.get(n)].join(', ')}`)
  }
}

if (fixed.length > 0) {
  // Not a failure, but it must be said: an allowlist entry for a reference
  // that no longer exists is dead weight that makes the next reader trust the
  // register less.
  console.log(`\n  ${fixed.length} allowlist entr(ies) no longer needed -- DELETE them from KNOWN_MISSING:`)
  for (const n of fixed) console.log(`    ${n}`)
}

if (unexpected.length > 0) {
  fail(
    `\nFAIL: ${unexpected.length} relation(s) queried by the frontend that do NOT exist in production\n` +
    '      and are not in the known-missing register:\n' +
    unexpected.map((n) => `        ${n}\n          ${[...refs.get(n)].join('\n          ')}`).join('\n') +
    '\n\n      Every one of these fails at runtime with PostgREST 42P01, for every\n' +
    '      user, every time. Either the relation is missing from production, or\n' +
    '      the query names the wrong relation. If the inventory is simply stale,\n' +
    `      refresh ${path.relative(ROOT, INVENTORY).split(path.sep).join('/')} -- the header says how.`
  )
}

if (failed) process.exit(1)

console.log(
  `\nPASS: all ${refs.size} relation(s) the frontend queries exist in production,\n` +
  `      except the ${stillOpen.length} in the known-missing register.`
)
