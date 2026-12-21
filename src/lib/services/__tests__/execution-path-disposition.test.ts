/**
 * Every way to commit a trade, and what each one does now.
 *
 * Six entry points used to reach `accepted_trades`. One has been moved onto
 * the authoritative transactional boundary; the other five are disabled
 * pending the same treatment. This file asserts that disposition, so that a
 * path quietly coming back online fails here.
 *
 * ── What actually enforces the block ────────────────────────────────────────
 *
 * Not this file, and not the code it tests. Containment (20261219210000)
 * revoked INSERT on `accepted_trades` and EXECUTE on
 * `apply_trade_to_holdings` from `authenticated`, so all five already fail at
 * the database for every client — including one that bypasses the hook layer
 * entirely. That is proven against a real PostgreSQL cluster in the boundary
 * suite (checks B0–B7), not here.
 *
 * What these tests cover is the part a PM experiences: that the application
 * refuses before it gets a bare `permission denied for table accepted_trades`,
 * and that the refusal names the capability and what still works.
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

vi.mock('../../supabase', () => ({ supabase: { from: () => ({}), rpc: async () => ({ data: null, error: null }) } }))

import {
  refuseUnintegratedExecution,
  ExecutionPathNotIntegratedError,
} from '../accepted-trade-service'

/** The five capabilities, exactly as the hook and the page name them. */
const BLOCKED = [
  'promoting a simulation to the Trade Book',
  'recording an ad-hoc trade',
  'recording a correction against an existing trade',
  'promoting a batch of trades',
  'executing simulation variants',
] as const

describe('the five unintegrated execution paths', () => {
  it.each(BLOCKED)('refuses %s', (capability) => {
    expect(() => refuseUnintegratedExecution(capability)).toThrow(ExecutionPathNotIntegratedError)
  })

  it('names the capability, so the PM knows what is unavailable', () => {
    try {
      refuseUnintegratedExecution('promoting a simulation to the Trade Book')
      throw new Error('expected a refusal')
    } catch (e) {
      const err = e as ExecutionPathNotIntegratedError
      expect(err.message).toContain('Promoting a simulation to the Trade Book')
      expect(err.message).toContain('temporarily')
    }
  })

  it('says what still works, rather than only what does not', () => {
    try {
      refuseUnintegratedExecution('recording an ad-hoc trade')
      throw new Error('expected a refusal')
    } catch (e) {
      const err = e as Error
      // A PM told only "unavailable" files a bug. One told where to go does not.
      expect(err.message).toMatch(/Decision Inbox works normally/)
      expect(err.message).toMatch(/[Ss]imulations can still be built and reviewed/)
    }
  })

  it('never shows the PM a Postgres permission error or a constraint name', () => {
    for (const capability of BLOCKED) {
      try {
        refuseUnintegratedExecution(capability)
      } catch (e) {
        expect((e as Error).message).not.toMatch(
          /permission denied|42501|23505|duplicate key|idx_|accepted_trades/,
        )
      }
    }
  })

  it('carries the capability as data, so a caller can branch without parsing prose', () => {
    try {
      refuseUnintegratedExecution('promoting a batch of trades')
    } catch (e) {
      expect((e as ExecutionPathNotIntegratedError).capability).toBe('promoting a batch of trades')
      expect((e as Error).name).toBe('ExecutionPathNotIntegratedError')
    }
  })
})

/**
 * The gate is only worth anything if it is actually wired into the paths.
 *
 * These read the call sites. A source-text check cannot observe behaviour, and
 * it is used here for one narrow thing it CAN establish: that the refusal
 * appears in each of the six places the application reaches these functions
 * from. Remove a guard and the application silently regains a path that can
 * leave a trade recorded with no position behind it — a regression no
 * behavioural test in this repo would catch, because the hooks are not
 * rendered in these suites.
 */
describe('the guards are wired into every application call site', () => {
  // The same helper shape the sibling boundary suite uses, so there is one
  // way to read source in these tests rather than two.
  const read = (p: string) => readFileSync(path.join(process.cwd(), 'src', p), 'utf8')

  const hook = read('hooks/useAcceptedTrades.ts')
  const simPage = read('pages/SimulationPage.tsx')
  const service = read('lib/services/accepted-trade-service.ts')
  const simService = read('lib/services/execute-sim-variants-service.ts')

  it('guards all four mutations in useAcceptedTrades', () => {
    expect((hook.match(/refuseUnintegratedExecution\(/g) ?? [])).toHaveLength(4)
    for (const fn of [
      'bulkPromoteFromSimulation',
      'createAdHocAcceptedTrade',
      'createCorrectionTrade',
      'bulkPromoteWithBatch',
    ]) {
      expect(hook).toContain(fn)
    }
  })

  it('guards both executeSimVariants call sites on the simulation page', () => {
    const calls = simPage.match(/await executeSimVariants\(\{/g) ?? []
    const guards = simPage.match(/refuseUnintegratedExecution\('executing simulation variants'\)/g) ?? []
    expect(calls.length).toBeGreaterThan(0)
    // One guard per call site. A new call site without one fails this.
    expect(guards).toHaveLength(calls.length)
  })

  it('leaves the Decision Inbox path ungated — it is the integrated one', () => {
    /*
     * Bounded to the function itself. Slicing to end-of-file picked up the
     * LATER exports — which legitimately still call `createAcceptedTrade` —
     * so the "no way back to the legacy writer" assertion was reading the
     * wrong code and failed for the wrong reason.
     */
    const from = service.indexOf('export async function acceptFromInboxToAcceptedTrade')
    const next = service.indexOf('\nexport ', from + 1)
    const inbox = service.slice(from, next > -1 ? next : undefined)
    expect(inbox).toContain('executeDecisionTrade({')
    expect(inbox).not.toContain('refuseUnintegratedExecution')
    // And it must not have kept a way back to the legacy writer.
    expect(inbox).not.toContain('createAcceptedTrade({')
  })

  it('keeps Trade Lab simulation itself working', () => {
    /*
     * The block is on PROMOTING a simulation, not on having one. Building and
     * reviewing writes to `simulations`, which is untouched. If the guard had
     * been placed inside the sim service rather than at its call sites, this
     * would not hold.
     */
    expect(simService).not.toContain('refuseUnintegratedExecution')
  })
})
