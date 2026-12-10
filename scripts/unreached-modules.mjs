// Repo-wide orphan sweep.
//
// Builds the module graph from the REAL entry points and lists every
// .ts/.tsx under src/ that nothing reaches.
//
// Two traps this has to handle, both of which bit me today:
//
//   1. Dynamic imports. This app routes pages through React.lazy, so a
//      static-only `import ... from` scan reports every lazily routed page
//      and everything beneath it as dead. Both forms are matched.
//   2. Test-only reachability. A file reached only from __tests__ is not
//      dead code in the app, but it is also not shipped. Reported
//      separately rather than lumped in.
//
// Output is a candidate list, NOT a delete list. Vite glob imports, string
// -keyed registries and anything loaded by a path this does not parse would
// all look dead here. Every candidate still needs an individual check.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// THIS IS A REPORTING TOOL, NOT A GATE.
//
// It exits 0 whatever it finds, and nothing in CI runs it. That is deliberate:
// a ratchet on this number would be wrong, because the list contains at least
// one class of legitimate false positive (Storybook .stories files, loaded by
// Storybook's own glob and not by the app) and probably others nobody has
// found yet. Every entry needs an individual check before anything is deleted.
//
// Defaults to the repo this file lives in. An explicit path is accepted so two
// worktrees can be compared.
const ROOT = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC = path.join(ROOT, 'src')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) {
      if (name === 'node_modules') continue
      walk(p, out)
    } else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) {
      out.push(p)
    }
  }
  return out
}

const all = walk(SRC)
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/')

const isTest = (p) =>
  /[\\/]__tests__[\\/]/.test(p) || /\.(test|spec)\.(ts|tsx)$/.test(p)

// Resolve a specifier to a file on disk, trying the extension and
// index-file forms a bundler would.
function resolve(fromFile, spec) {
  if (!spec.startsWith('.') && !spec.startsWith('@/') && !spec.startsWith('src/')) return null
  let base
  if (spec.startsWith('@/')) base = path.join(SRC, spec.slice(2))
  else if (spec.startsWith('src/')) base = path.join(ROOT, spec)
  else base = path.resolve(path.dirname(fromFile), spec)

  const tries = [
    base,
    base + '.ts',
    base + '.tsx',
    base + '.js',
    base + '.jsx',
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]
  for (const t of tries) {
    if (existsSync(t) && statSync(t).isFile()) return t
  }
  return null
}

// Both forms: `from '...'` and `import('...')`, plus bare side-effect
// imports and `export ... from`.
const SPEC = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm

function importsOf(file) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const out = []
  for (const m of text.matchAll(SPEC)) {
    const spec = m[1] || m[2]
    if (!spec) continue
    const r = resolve(file, spec)
    if (r) out.push(r)
  }
  return out
}

function reachFrom(entries) {
  const seen = new Set()
  const queue = entries.filter((e) => existsSync(e))
  for (const e of queue) seen.add(e)
  while (queue.length) {
    const cur = queue.shift()
    for (const next of importsOf(cur)) {
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return seen
}

// App entry points. main.tsx is Vite's; index.html references it.
const appEntries = [
  path.join(SRC, 'main.tsx'),
  path.join(SRC, 'App.tsx'),
]
const appReach = reachFrom(appEntries)

// Everything the test suites pull in.
const testFiles = all.filter(isTest)
const testReach = reachFrom(testFiles)

// Guards and scripts that import from src/.
const scriptDirs = [path.join(ROOT, 'scripts'), path.join(ROOT, 'supabase')]
const scriptFiles = []
for (const d of scriptDirs) {
  if (!existsSync(d)) continue
  const stack = [d]
  while (stack.length) {
    const cur = stack.pop()
    for (const name of readdirSync(cur)) {
      const p = path.join(cur, name)
      if (statSync(p).isDirectory()) {
        if (name !== 'node_modules') stack.push(p)
      } else if (/\.(mjs|js|ts|cjs)$/.test(name)) scriptFiles.push(p)
    }
  }
}
const scriptReach = reachFrom(scriptFiles)

const orphans = []
const testOnly = []
for (const f of all) {
  if (isTest(f)) continue
  if (appReach.has(f)) continue
  if (scriptReach.has(f)) continue
  if (testReach.has(f)) {
    testOnly.push(f)
  } else {
    orphans.push(f)
  }
}

const lines = (f) => {
  try {
    return readFileSync(f, 'utf8').split('\n').length
  } catch {
    return 0
  }
}

// Diagnostic weight, so the list can be ordered by what deleting it pays.
let diag = {}
const BASE = path.join(ROOT, 'docs/audit/typescript-diagnostics-baseline.json')
if (existsSync(BASE)) {
  const b = JSON.parse(readFileSync(BASE, 'utf8'))
  for (const [k, n] of Object.entries(b.diagnostics || {})) {
    const p = k.split('\u0000')
    if (p.length < 3) continue
    diag[p[0]] = (diag[p[0]] || 0) + n
  }
}

console.log(`files under src/ (excluding .d.ts): ${all.length}`)
console.log(`  test files:                      ${testFiles.length}`)
console.log(`  reached from main.tsx/App.tsx:   ${appReach.size}`)
console.log('')

const fmt = (list, title) => {
  const rows = list
    .map((f) => ({ f: rel(f), n: lines(f), d: diag[rel(f)] || 0 }))
    .sort((a, b) => b.d - a.d || b.n - a.n)
  const totalLines = rows.reduce((a, r) => a + r.n, 0)
  const totalDiag = rows.reduce((a, r) => a + r.d, 0)
  console.log(`=== ${title}: ${rows.length} files, ${totalLines} lines, ${totalDiag} diagnostics ===`)
  for (const r of rows) {
    console.log(`  ${String(r.d).padStart(4)} diag  ${String(r.n).padStart(5)} ln  ${r.f}`)
  }
  console.log('')
}

fmt(orphans, 'UNREACHED by the app, by tests, or by scripts')
fmt(testOnly, 'reached ONLY by tests')
