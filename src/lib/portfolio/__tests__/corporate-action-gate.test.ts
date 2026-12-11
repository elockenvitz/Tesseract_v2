/**
 * The corporate-action gate: every cell of the matrix, including the cells
 * that must stay OPEN.
 *
 * ── Why the permissive cells get as much coverage as the blocking ones ───
 *
 * A safeguard that blocks everything is not a safeguard, it is an outage.
 * The product has to stay usable while a corporate action is outstanding, or
 * the pressure to bypass it arrives immediately and the next version of this
 * rule is a flag someone sets to get work done.
 *
 * So these tests pin BOTH directions:
 *
 *   - a weight-based COMMIT against a short book total is refused, because
 *     it would commit real money against a denominator known to be wrong
 *   - a weight-based SIMULATION off the same number is allowed, because that
 *     is how a PM discovers the reconciliation is worth doing
 *   - a FIXED SHARE instruction proceeds either way, because it does not
 *     divide by the book total at all
 *
 * The third is the one most likely to be broken by a later "tighten the
 * gate" change, and it is the one that keeps the product usable.
 */
import { describe, it, expect } from 'vitest'

import {
  assessCorporateActionGate,
  type CorporateActionGateInput,
} from '../corporate-action-gate'

const base: CorporateActionGateInput = {
  intent: 'simulate',
  sizingKind: 'weight',
  symbol: 'AAPL',
  registryOk: true,
  affectedSymbols: new Set<string>(),
}

const gate = (over: Partial<CorporateActionGateInput> = {}) =>
  assessCorporateActionGate({ ...base, ...over })

describe('a clean, answered registry permits everything silently', () => {
  it('allows a weight-based simulation with nothing to say', () => {
    expect(gate()).toMatchObject({
      allow: true,
      blockedReason: null,
      qualification: null,
      requiresReview: false,
      totalIsProvisional: false,
    })
  })

  it('allows a weight-based commit', () => {
    expect(gate({ intent: 'commit' }).allow).toBe(true)
    expect(gate({ intent: 'commit' }).qualification).toBeNull()
  })

  it('allows a share-based commit', () => {
    expect(gate({ intent: 'commit', sizingKind: 'shares' }).allow).toBe(true)
  })
})

describe('the traded security itself is affected', () => {
  const affected = { affectedSymbols: new Set(['AAPL']) }

  it('blocks a commit', () => {
    const d = gate({ ...affected, intent: 'commit' })
    expect(d.allow).toBe(false)
    expect(d.blockedReason).toMatch(/^AAPL has a verified corporate action/)
    expect(d.blockedReason).toMatch(/wrong by the event ratio/)
  })

  it('blocks a SIMULATION too, which is the non-obvious half', () => {
    /*
     * A simulation off a share count wrong by the event ratio produces a
     * number whose only purpose is to be acted on. Allowing it moves the
     * error one step later rather than preventing it.
     */
    const d = gate({ ...affected, intent: 'simulate' })
    expect(d.allow).toBe(false)
  })

  it('blocks a FIXED SHARE commit as well', () => {
    /*
     * The share instruction does not divide by the book total, but
     * `target = current + delta` still rests on a `current` that is wrong,
     * so the resulting position is misstated either way.
     */
    const d = gate({ ...affected, intent: 'commit', sizingKind: 'shares' })
    expect(d.allow).toBe(false)
  })

  it('says what to do, not only what is wrong', () => {
    expect(gate({ ...affected }).blockedReason).toMatch(
      /Apply the corporate action to this holding before sizing or executing/,
    )
  })

  it('never offers a qualification alongside a refusal', () => {
    // A surface must not be able to print an explanatory note beside a
    // number it was refused permission to show.
    expect(gate({ ...affected }).qualification).toBeNull()
  })

  it('takes precedence over another affected holding', () => {
    const d = gate({ affectedSymbols: new Set(['AAPL', 'ROKU']), intent: 'commit' })
    expect(d.allow).toBe(false)
    expect(d.blockedReason).toMatch(/^AAPL/)
  })

  it('cannot fire when the traded symbol is unknown', () => {
    /*
     * The real limitation, asserted rather than hidden: the registry answers
     * by symbol, so a trade with no symbol cannot be matched against it.
     */
    const d = gate({ affectedSymbols: new Set(['AAPL']), symbol: null, intent: 'commit' })
    expect(d.allow).toBe(false)
    // Falls through to the "another holding" branch, which still blocks a
    // weight-based commit, so the unmatched case is not silently permissive.
    expect(d.blockedReason).toMatch(/partial sum/)
  })
})

describe('another holding is affected, weight-based', () => {
  const other = { affectedSymbols: new Set(['ROKU']) }

  it('BLOCKS a commit, because the denominator is known to be wrong', () => {
    const d = gate({ ...other, intent: 'commit' })
    expect(d.allow).toBe(false)
    expect(d.blockedReason).toMatch(/ROKU has a verified corporate action/)
    expect(d.blockedReason).toMatch(/commit real money against a denominator known to be wrong/)
  })

  it('offers the way forward, including the share-count alternative', () => {
    const d = gate({ ...other, intent: 'commit' })
    expect(d.blockedReason).toMatch(/Reconcile ROKU first, or express this trade as a share count/)
  })

  it('ALLOWS a simulation, labelled provisional', () => {
    const d = gate({ ...other, intent: 'simulate' })
    expect(d.allow).toBe(true)
    expect(d.qualification).toMatch(/This simulation is provisional/)
    expect(d.qualification).toMatch(/share of a book that does not add up/)
    expect(d.totalIsProvisional).toBe(true)
  })

  it('pluralises and sorts several affected holdings', () => {
    const d = gate({ affectedSymbols: new Set(['ROKU', 'ABC']), intent: 'commit' })
    expect(d.blockedReason).toMatch(/^ABC, ROKU have a verified corporate action/)
    expect(d.affected).toEqual(['ABC', 'ROKU'])
  })
})

describe('another holding is affected, fixed shares', () => {
  const other = { affectedSymbols: new Set(['ROKU']), sizingKind: 'shares' as const }

  it('ALLOWS a commit, because a share count does not divide by the total', () => {
    const d = gate({ ...other, intent: 'commit' })
    expect(d.allow).toBe(true)
    expect(d.blockedReason).toBeNull()
  })

  it('qualifies the metrics rather than the instruction', () => {
    const d = gate({ ...other, intent: 'commit' })
    expect(d.qualification).toMatch(/The share count is unaffected/)
    expect(d.qualification).toMatch(/portfolio weights and totals shown beside it are provisional/)
    expect(d.totalIsProvisional).toBe(true)
  })

  it('allows a simulation on the same terms', () => {
    expect(gate({ ...other, intent: 'simulate' }).allow).toBe(true)
  })
})

describe('the registry did not answer', () => {
  const down = { registryOk: false }

  it('allows exploration, qualified', () => {
    const d = gate({ ...down, intent: 'simulate' })
    expect(d.allow).toBe(true)
    expect(d.qualification).toMatch(/verification is unavailable/)
  })

  it('never implies the book is clear', () => {
    const d = gate({ ...down, intent: 'simulate' })
    expect(d.qualification).toMatch(/No problem is known. Nothing is confirmed either/)
  })

  it('BLOCKS a commit until it has been explicitly reviewed', () => {
    const d = gate({ ...down, intent: 'commit' })
    expect(d.allow).toBe(false)
    expect(d.requiresReview).toBe(true)
    expect(d.blockedReason).toMatch(/Committing requires an explicit review/)
  })

  it('allows the commit once acknowledged', () => {
    const d = gate({ ...down, intent: 'commit', acknowledgedUnverified: true })
    expect(d.allow).toBe(true)
    expect(d.qualification).toMatch(/verification is unavailable/)
  })

  it('keeps reporting that the commit rested on an unverified valuation', () => {
    // So a surface can still record WHY it was allowed, rather than the
    // acknowledgement erasing the condition it acknowledged.
    const d = gate({ ...down, intent: 'commit', acknowledgedUnverified: true })
    expect(d.requiresReview).toBe(true)
  })

  it('does not treat a simulation as needing review', () => {
    expect(gate({ ...down, intent: 'simulate' }).requiresReview).toBe(false)
  })

  it('does NOT mark the total provisional, because every line was still valued', () => {
    /*
     * A failed read changes no number. Marking every total provisional during
     * an outage would cry wolf on every book and train the reader to ignore
     * the label that matters.
     */
    expect(gate({ ...down, intent: 'simulate' }).totalIsProvisional).toBe(false)
  })
})

describe('the acknowledgement cannot be used to wave through a real block', () => {
  it('does not unblock an affected traded security', () => {
    const d = gate({
      affectedSymbols: new Set(['AAPL']),
      intent: 'commit',
      acknowledgedUnverified: true,
    })
    expect(d.allow).toBe(false)
  })

  it('does not unblock a weight-based commit against a short total', () => {
    const d = gate({
      affectedSymbols: new Set(['ROKU']),
      intent: 'commit',
      acknowledgedUnverified: true,
    })
    expect(d.allow).toBe(false)
  })

  it('is ignored when the registry DID answer', () => {
    const d = gate({ intent: 'commit', acknowledgedUnverified: true })
    expect(d.allow).toBe(true)
    expect(d.requiresReview).toBe(false)
  })
})

describe('the product stays usable while an action is outstanding', () => {
  /*
   * The case most likely to be broken by a later "tighten the gate" change.
   * A gate that blocks every path invites a bypass flag, and the bypass flag
   * becomes the real policy.
   */
  it('leaves at least one route open for every non-traded-security case', () => {
    const cases: Array<[string, CorporateActionGateInput]> = [
      ['other holding, simulate weight', { ...base, affectedSymbols: new Set(['ROKU']) }],
      ['other holding, commit shares', {
        ...base, affectedSymbols: new Set(['ROKU']), intent: 'commit', sizingKind: 'shares',
      }],
      ['registry down, simulate', { ...base, registryOk: false }],
      ['registry down, commit acknowledged', {
        ...base, registryOk: false, intent: 'commit', acknowledgedUnverified: true,
      }],
    ]
    for (const [name, input] of cases) {
      expect(assessCorporateActionGate(input).allow, name).toBe(true)
    }
  })

  it('always gives a reason when it refuses, never a bare false', () => {
    const refusals: CorporateActionGateInput[] = [
      { ...base, affectedSymbols: new Set(['AAPL']) },
      { ...base, affectedSymbols: new Set(['ROKU']), intent: 'commit' },
      { ...base, registryOk: false, intent: 'commit' },
    ]
    for (const input of refusals) {
      const d = assessCorporateActionGate(input)
      expect(d.allow).toBe(false)
      expect(d.blockedReason, JSON.stringify(input)).toBeTruthy()
      expect((d.blockedReason ?? '').length).toBeGreaterThan(40)
    }
  })

  it('writes no em dashes into any sentence it produces', () => {
    const inputs: CorporateActionGateInput[] = [
      { ...base, affectedSymbols: new Set(['AAPL']) },
      { ...base, affectedSymbols: new Set(['ROKU']), intent: 'commit' },
      { ...base, affectedSymbols: new Set(['ROKU']) },
      { ...base, affectedSymbols: new Set(['ROKU']), sizingKind: 'shares' },
      { ...base, registryOk: false },
      { ...base, registryOk: false, intent: 'commit' },
    ]
    for (const input of inputs) {
      const d = assessCorporateActionGate(input)
      expect(`${d.blockedReason ?? ''}${d.qualification ?? ''}`).not.toContain('—')
    }
  })
})
