/**
 * The legacy execution path is closed by six guards at six entry points. This
 * suite protects the thing those guards depend on and do not themselves check:
 * that the entry points are the ONLY way in.
 *
 * ── Why this exists ──────────────────────────────────────────────────────
 *
 * `refuseUnintegratedExecution` is called in `useAcceptedTrades` (four
 * mutations) and `SimulationPage` (two executeSimVariants call sites). The
 * sibling suite proves each of those six is wired. What neither it nor the
 * guards can notice is a SEVENTH caller: a new component that imports
 * `createAcceptedTrade`, `createAdHocAcceptedTrade`, `bulkPromoteFromSimulation`,
 * `bulkPromoteWithBatch` or `createCorrectionTrade` directly would reach the
 * INSERT with no guard above it at all, and every existing test would still
 * pass.
 *
 * Production would still refuse it -- `authenticated` holds no INSERT on
 * `accepted_trades` and no EXECUTE on `apply_trade_to_holdings`, and that grant
 * is the actual boundary. But the user would be back to reading
 * `permission denied for table accepted_trades`, which is the exact outcome the
 * guards were added to prevent. So this asserts the import surface, which is
 * the only place that can be observed from inside the bundle.
 *
 * This is a reachability assertion, not a security control. The grant is the
 * control. Do not read a green run here as evidence that an unauthorized
 * financial mutation is impossible -- read it as evidence that no path in this
 * codebase attempts one without first explaining itself to the user.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const SRC = path.join(process.cwd(), 'src')

/** Every export that writes, or causes a write to, `accepted_trades`. */
const TRADE_WRITING_EXPORTS = [
  'createAcceptedTrade',
  'createAdHocAcceptedTrade',
  'bulkPromoteFromSimulation',
  'bulkPromoteWithBatch',
  'createCorrectionTrade',
] as const

/**
 * The files allowed to import one. Each is either a guarded entry point or the
 * service layer itself.
 *
 * Adding a file here is a deliberate act: it means "this path reaches the
 * trade INSERT", and it must come with a `refuseUnintegratedExecution` call or
 * a route through `execute_decision_trade`.
 */
const PERMITTED_IMPORTERS = new Set([
  // The module that owns the INSERT.
  'lib/services/accepted-trade-service.ts',
  // Guarded: four mutations, each refusing before it calls through.
  'hooks/useAcceptedTrades.ts',
  // Guarded at both executeSimVariants call sites on the page above it.
  'lib/services/execute-sim-variants-service.ts',
])

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === '__tests__' || entry === 'node_modules') continue
      walk(full, out)
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

const FILES = walk(SRC).map(f => ({
  rel: path.relative(SRC, f).split(path.sep).join('/'),
  text: readFileSync(f, 'utf8'),
}))

describe('the trade-writing exports are reachable only through guarded entry points', () => {
  it('found the source tree, so an empty sweep cannot pass vacuously', () => {
    expect(FILES.length).toBeGreaterThan(200)
    // The module that owns the INSERT must be among them, or the walk is wrong.
    expect(FILES.some(f => f.rel === 'lib/services/accepted-trade-service.ts')).toBe(true)
  })

  for (const name of TRADE_WRITING_EXPORTS) {
    it(`no unguarded file imports ${name}`, () => {
      // An IMPORT, not a mention: a comment naming the function is not a caller,
      // and this file and its siblings are full of such comments.
      const importers = FILES.filter(f => {
        if (PERMITTED_IMPORTERS.has(f.rel)) return false
        return new RegExp(
          `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*['"][^'"]*accepted-trade-service`,
          's',
        ).test(f.text)
      }).map(f => f.rel)

      expect(
        importers,
        `${importers.join(', ')} imports ${name} without a guard above it. `
        + 'Either call refuseUnintegratedExecution first, or route the operation '
        + 'through execute_decision_trade, then add the file to PERMITTED_IMPORTERS.',
      ).toEqual([])
    })
  }

  it('every permitted importer that is not the service itself carries a guard', () => {
    for (const rel of PERMITTED_IMPORTERS) {
      if (rel === 'lib/services/accepted-trade-service.ts') continue
      const file = FILES.find(f => f.rel === rel)
      expect(file, `${rel} is permitted but does not exist`).toBeDefined()
      // execute-sim-variants-service is guarded by its CALLER (SimulationPage),
      // so the guard may sit either in the file or in the page above it.
      const guardedHere = /refuseUnintegratedExecution\(/.test(file!.text)
      const page = FILES.find(f => f.rel === 'pages/SimulationPage.tsx')!
      const guardedAbove = /refuseUnintegratedExecution\(/.test(page.text)
      expect(guardedHere || guardedAbove).toBe(true)
    }
  })

  it('the legacy holdings RPC is called from exactly one place, and it is the service', () => {
    const callers = FILES
      .filter(f => /supabase\s*\.\s*rpc\(\s*['"]apply_trade_to_holdings['"]/.test(f.text))
      .map(f => f.rel)
    expect(callers).toEqual(['lib/services/accepted-trade-service.ts'])
  })
})
