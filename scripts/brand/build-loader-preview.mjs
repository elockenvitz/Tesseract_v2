#!/usr/bin/env node
/**
 * Generate the standalone loading-animation preview for design review.
 *
 * WHY THIS IS GENERATED AND NOT HAND-WRITTEN
 *
 * The preview needs to open with a double-click, so it cannot rely on the dev
 * server: Vite's SPA fallback owns every `.html` path, both under `public/` and
 * at the project root, so a preview page served from the repo is answered with
 * the application's own `index.html`. (Measured, not assumed — a request for
 * `/brand/loader-preview.html` returned the app shell and booted to `/login`.)
 *
 * The obvious alternative, pasting the engine into the page, would create the
 * second copy that `src/lib/brand/tesseract-sequence.ts` exists to avoid. So the
 * engine is BUNDLED from that one module by esbuild (already a Vite dependency)
 * and inlined here. The preview can never disagree with the app, because it is
 * built from the same file.
 *
 * Output goes OUTSIDE the repository by default: it is a review artifact with a
 * finite life, not source. Delete it, and this script, once a mode is chosen and
 * the geometry is consolidated.
 *
 *   node scripts/brand/build-loader-preview.mjs [--out <path>]
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const HERE = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const REPO = resolve(HERE, '..', '..')
const ENTRY = resolve(REPO, 'src/lib/brand/tesseract-sequence.ts')
const TEMPLATE = resolve(HERE, 'loader-preview.template.html')
const PLACEHOLDER = '// __TESSERACT_ENGINE__'

const outArg = process.argv.indexOf('--out')
const OUT = outArg !== -1 && process.argv[outArg + 1]
  ? resolve(process.argv[outArg + 1])
  : resolve(REPO, '..', '..', 'Users', 'elock', 'Documents', 'tesseract-design-assets', 'loader-preview.html')

for (const [label, p] of [['entry', ENTRY], ['template', TEMPLATE]]) {
  if (!existsSync(p)) {
    console.error(`FAIL: ${label} not found at ${p}`)
    process.exit(1)
  }
}

// Bundle the single source of truth. `bundle: true` resolves the shared geometry import.
// esbuild's JS API rather than its CLI: spawning `npx.cmd` fails with EINVAL on Windows,
// and esbuild is already a dependency here, so there is nothing to spawn.
const esbuild = await import('esbuild')
const built = await esbuild.build({
  entryPoints: [ENTRY],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  write: false,
  logLevel: 'silent',
})
let engine = built.outputFiles[0].text

// An inlined module must not carry an `export {}` list: there is nothing importing it.
// Strip the trailing export block and expose the names the page actually uses.
engine = engine.replace(/export\s*\{[\s\S]*?\};?\s*$/m, '')

const template = readFileSync(TEMPLATE, 'utf8')
if (!template.includes(PLACEHOLDER)) {
  console.error(`FAIL: placeholder ${PLACEHOLDER} not found in the template.`)
  process.exit(1)
}

const html = template.replace(PLACEHOLDER, engine)

// Prove the substitution actually happened and the page is self-contained.
const problems = []
if (html.includes(PLACEHOLDER)) problems.push('placeholder survived the replace')
if (/from\s+['"]\/src\//.test(html)) problems.push('page still imports from /src/ — not self-contained')
for (const name of ['mountTesseract', 'TESSERACT_MODES', 'TESSERACT_MODE_LABELS', 'modeDuration', 'sequenceDuration', 'TESSERACT_SEQUENCE']) {
  if (!new RegExp(`\\b(function|const|var|let)\\s+${name}\\b`).test(html)) {
    problems.push(`inlined engine is missing ${name}`)
  }
}
if (problems.length) {
  console.error('FAIL: generated preview is not usable:')
  for (const p of problems) console.error('  - ' + p)
  process.exit(1)
}

mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(OUT, html)
console.log(`wrote ${OUT}`)
console.log(`  engine ${(engine.length / 1024).toFixed(1)} kB inlined from ${ENTRY.replace(REPO, '.')}`)
console.log(`  page   ${(html.length / 1024).toFixed(1)} kB, self-contained, opens with a double-click`)
