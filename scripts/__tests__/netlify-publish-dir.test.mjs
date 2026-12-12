/*
 * ── The publish directory must be the build output ───────────────────────
 *
 * `netlify.toml` had no `publish` key until 2026-12-12, and nothing caught
 * it because this repository's staging site had never completed a git build
 * -- its only published deploy was an uploaded zip, which carries its own
 * publish directory. The first real build printed the consequence:
 *
 *   /opt/build/repo          <- the repository ROOT, not dist/
 *
 * The reason this needs a test rather than a one-line fix is the shape of
 * the failure. A wrong publish directory does not fail the build. It
 * SUCCEEDS and serves a different site: the root `index.html` is Vite's
 * source template pointing at `/src/main.tsx`, so the app is a blank page,
 * and every other file in the tree -- docs/, scripts/, CLAUDE.md,
 * node_modules/ -- is served alongside it on a public URL. Green deploy,
 * no product.
 *
 * Asserted here and not only in the UI, because a publish directory typed
 * into the Netlify UI overrides netlify.toml and cannot be reviewed.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const read = (f) => readFileSync(path.join(process.cwd(), f), 'utf8')

/*
 * A deliberately small TOML reader rather than a dependency: it takes the
 * [build] table only, so a `publish` under some other table -- or inside a
 * comment, which is how the original fix was nearly written -- cannot
 * satisfy this test.
 */
function buildTable() {
  const lines = read('netlify.toml').split(/\r?\n/)
  const out = {}
  let inBuild = false
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('#')) continue
    if (line.startsWith('[')) {
      inBuild = line === '[build]'
      continue
    }
    if (!inBuild) continue
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/)
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  return out
}

describe('the Netlify publish directory', () => {
  it('is declared in the [build] table', () => {
    const build = buildTable()
    expect(
      build.publish,
      'netlify.toml [build] has no `publish` key. Netlify then publishes the ' +
        'repository root, which deploys green and serves the source tree.',
    ).toBeDefined()
  })

  it('points at the build output, never the repository root', () => {
    const publish = buildTable().publish
    expect(publish).toBe('dist')
    // The specific values that mean "the repo root" and caused the incident.
    expect(['', '.', './', '/opt/build/repo']).not.toContain(publish)
  })

  it('matches where Vite actually writes', () => {
    /*
     * `dist` is correct only because vite.config.ts leaves outDir at its
     * default. If someone sets outDir, this test fails and names the
     * mismatch -- the two values have to move together, and nothing else in
     * the repository relates them.
     */
    const vite = read('vite.config.ts')
    const outDir = vite.match(/outDir\s*:\s*['"]([^'"]+)['"]/)
    const viteOutput = outDir ? outDir[1] : 'dist'
    expect(buildTable().publish).toBe(viteOutput)
  })

  it('still runs the pre-build guards, so the fix did not loosen the gate', () => {
    // Scope guard: the publish fix touches the same [build] table as the
    // command that holds the tenant-scope and TDZ gates. Losing one while
    // fixing the other is the kind of trade this repository has made before.
    const command = buildTable().command
    expect(command).toContain('guard:unit')
    expect(command).toContain('guard:tdz')
    expect(command).toContain('legal:publish:build')
    expect(command).toContain('npm run build')
  })
})
