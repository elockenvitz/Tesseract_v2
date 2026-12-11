/**
 * What ACT AI is told about a portfolio whose weights may not add up.
 *
 * ── Why this matters more than it looks ──────────────────────────────────
 *
 * Every number ACT AI quotes about a portfolio is a weight, and a weight is
 * a share of the book total. When a holding carries a verified corporate
 * action that has not been applied, its share count is wrong by the event
 * ratio, so the total is wrong, so EVERY weight is a share of a partial
 * sum, including the weights of unaffected positions.
 *
 * Without this, the assistant answers "V is your second-largest position at
 * 7.2%" with complete confidence off a denominator the product's own
 * portfolio page is simultaneously labelling provisional. Two surfaces
 * disagreeing about the same book is worse than either one being silent.
 *
 * ── The state that a boolean would lose ──────────────────────────────────
 *
 * There are THREE answers, not two:
 *
 *   not checked         the registry did not answer. NOT a clean book.
 *   checked, clean      nothing outstanding.
 *   checked, affected   a share count is wrong, so the total is too.
 *
 * `verified: false` is today's actual state, because the batched RPC ships
 * in migration 20261211190000 and that migration is not applied. Collapsing
 * it into "clean" is precisely the mistake that let ROKU sit mispriced for
 * 35 days behind a safeguard that was working correctly.
 */
import { describe, it, expect } from 'vitest'

import { corporateActionDisclosure } from '../../../../supabase/functions/_shared/portfolio-ideas'

const HELD = [
  { asset_id: 'a-1', asset: { symbol: 'ROKU' } },
  { asset_id: 'a-2', asset: { symbol: 'V' } },
  { asset_id: 'a-3', asset: { symbol: 'MSFT' } },
]

const answered = (assetIds: string[]) => ({
  failed: false,
  data: assetIds.map(id => ({ asset_id: id })),
})

describe('the registry did not answer', () => {
  it('reports unverified rather than clean', () => {
    const d = corporateActionDisclosure({ failed: true, data: null }, HELD)
    expect(d.verified).toBe(false)
    expect(d.affected).toEqual([])
  })

  it('tells the model not to claim the holdings are reconciled', () => {
    const d = corporateActionDisclosure({ failed: true, data: null }, HELD)
    expect(d.note).toMatch(/Do not state or imply that these holdings are verified or reconciled/)
  })

  it('says a problem is not known AND not ruled out', () => {
    const d = corporateActionDisclosure({ failed: true, data: null }, HELD)
    expect(d.note).toMatch(/No problem is known\. Nothing is confirmed either/)
  })

  it('treats a NON-ARRAY body as no answer, not an empty one', () => {
    /*
     * `data || []` faking an empty result is a recorded defect in this
     * codebase. A malformed body passes a truthiness check and would read as
     * a verified, clean book.
     */
    for (const data of [null, undefined, {}, 'rows', 0]) {
      const d = corporateActionDisclosure({ failed: false, data }, HELD)
      expect(d.verified, JSON.stringify(data)).toBe(false)
    }
  })
})

describe('the registry answered and nothing is outstanding', () => {
  it('reports verified with nothing to say', () => {
    const d = corporateActionDisclosure(answered([]), HELD)
    expect(d.verified).toBe(true)
    expect(d.affected).toEqual([])
    expect(d.note).toBeNull()
  })

  it('is distinguishable from the unverified case', () => {
    // The whole point. Both have an empty `affected`, and only `verified`
    // and `note` tell them apart.
    const clean = corporateActionDisclosure(answered([]), HELD)
    const unknown = corporateActionDisclosure({ failed: true, data: null }, HELD)
    expect(clean.affected).toEqual(unknown.affected)
    expect(clean.verified).not.toBe(unknown.verified)
    expect(clean.note).not.toBe(unknown.note)
  })
})

describe('a holding carries an unapplied corporate action', () => {
  it('names the affected symbol, not its asset id', () => {
    const d = corporateActionDisclosure(answered(['a-1']), HELD)
    expect(d.affected).toEqual(['ROKU'])
    expect(d.note).toMatch(/^ROKU carries a verified corporate action/)
    // An asset id in an answer is noise to a PM, and the model repeats it.
    expect(d.note).not.toMatch(/a-1/)
  })

  it('says every weight is affected, including unaffected positions', () => {
    /*
     * The non-obvious half, and the reason this is a book-level disclosure
     * rather than a row marker. V and MSFT are fine; the denominator they
     * are a share of is not.
     */
    const d = corporateActionDisclosure(answered(['a-1']), HELD)
    expect(d.note).toMatch(/EVERY weight shown is a share of a book that does not add up/)
    expect(d.note).toMatch(/including unaffected positions/)
  })

  it('instructs rather than merely informing', () => {
    // A bare fact gets interpreted inconsistently. The one thing that must
    // not vary is whether the assistant qualifies a weight it just quoted.
    const d = corporateActionDisclosure(answered(['a-1']), HELD)
    expect(d.note).toMatch(/Say so whenever you quote a weight or total/)
    expect(d.note).toMatch(/Do not present these weights as exact/)
  })

  it('pluralises and sorts several affected holdings', () => {
    const d = corporateActionDisclosure(answered(['a-2', 'a-1']), HELD)
    expect(d.affected).toEqual(['ROKU', 'V'])
    expect(d.note).toMatch(/^ROKU, V carry a verified corporate action/)
  })

  it('de-duplicates several actions on one holding', () => {
    // A security can carry two unapplied events. The symbol is named once.
    const d = corporateActionDisclosure(answered(['a-1', 'a-1']), HELD)
    expect(d.affected).toEqual(['ROKU'])
  })

  it('still reports verified, because the registry DID answer', () => {
    const d = corporateActionDisclosure(answered(['a-1']), HELD)
    expect(d.verified).toBe(true)
  })
})

describe('rows the symbol map cannot resolve', () => {
  it('drops an unknown asset id rather than naming it to the user', () => {
    /*
     * The honest limitation. An action on an asset not in the holdings rows
     * cannot be named, so it is omitted rather than surfaced as a raw uuid.
     * Asserted so the behaviour is a decision rather than a surprise.
     */
    const d = corporateActionDisclosure(answered(['a-unknown']), HELD)
    expect(d.affected).toEqual([])
    expect(d.note).toBeNull()
  })

  it('survives holdings rows with no symbol', () => {
    const d = corporateActionDisclosure(answered(['a-1']), [
      { asset_id: 'a-1', asset: null },
    ])
    expect(d.affected).toEqual([])
  })

  it('survives null holdings entirely', () => {
    const d = corporateActionDisclosure(answered(['a-1']), null)
    expect(d.verified).toBe(true)
    expect(d.affected).toEqual([])
  })
})

describe('the wording that reaches a user', () => {
  it('writes no em dashes', () => {
    const cases = [
      corporateActionDisclosure({ failed: true, data: null }, HELD),
      corporateActionDisclosure(answered(['a-1']), HELD),
      corporateActionDisclosure(answered(['a-1', 'a-2']), HELD),
    ]
    for (const d of cases) {
      expect(d.note ?? '').not.toContain('—')
    }
  })

  it('never produces a note without a reason attached', () => {
    const d = corporateActionDisclosure(answered(['a-1']), HELD)
    expect((d.note ?? '').length).toBeGreaterThan(80)
  })
})
