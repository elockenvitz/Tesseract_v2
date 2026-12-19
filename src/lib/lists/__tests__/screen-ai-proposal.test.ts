/**
 * ACT AI screening proposals, treated as untrusted configuration.
 *
 * Each describe below names the thing that goes wrong if the guard is
 * absent, not the mechanism that prevents it. The failures these cover all
 * share a shape: the screen keeps working and shows a confident result for
 * conditions that are not what anyone asked for.
 */

import { describe, it, expect } from 'vitest'
import {
  validateProposal, validateRule, validateTree, checkEnvelope,
  applyProposal, describeRule, ruleIdsIn, groupIdsIn, PROPOSAL_LIMITS,
  type ProposalEnvelope, type ProposalContext, type ProposedChange,
} from '../screen-ai-proposal'
import { evaluateCriteriaTri } from '../screen-evaluation'
import type { ScreenCriteria, ScreenRule } from '../screen-types'

const rule = (id: string, field: string, op: ScreenRule['op'], value?: unknown): ScreenRule =>
  ({ id, field, op, value })

const screen = (rules: ScreenCriteria['rules'] = []): ScreenCriteria =>
  ({ id: 'g-root', combinator: 'AND', rules })

const CONTEXT: ProposalContext = {
  requestId: 'req-1',
  currentRevision: 7,
  organizationId: 'org-A',
  workspaceId: 'ws-1',
  criteria: screen([rule('r-sector', 'sector', 'equals', 'Healthcare')]),
}

const envelope = (changes: unknown, over: Partial<ProposalEnvelope> = {}): ProposalEnvelope => ({
  requestId: 'req-1',
  basedOnRevision: 7,
  organizationId: 'org-A',
  workspaceId: 'ws-1',
  changes,
  ...over,
})

// ── Stale and cross-context responses ───────────────────────────────────

describe('a late answer cannot overwrite newer work', () => {
  it('sets aside a response to an earlier request', () => {
    const r = checkEnvelope(envelope([], { requestId: 'req-0' }), CONTEXT)
    expect(r?.reason).toBe('wrong-request')
  })

  it('refuses a response prepared against an older screen', () => {
    // The case: the reader asks for an interpretation, edits a threshold by
    // hand while it thinks, and the answer arrives describing the screen as
    // it was. Applying it discards the reader's own newer edit.
    const r = checkEnvelope(envelope([], { basedOnRevision: 6 }), CONTEXT)
    expect(r?.reason).toBe('stale-revision')
    expect(r?.message).toMatch(/changed while this suggestion was being prepared/)
  })

  it('touches nothing at all when it refuses', () => {
    const out = validateProposal(
      envelope([{ kind: 'clear' }], { basedOnRevision: 6 }),
      CONTEXT,
    )
    expect(out.accepted).toEqual([])
    expect(out.rejected).toEqual([])
    expect(out.refused?.reason).toBe('stale-revision')
  })
})

describe('an answer cannot cross a tenancy or workspace boundary', () => {
  it('discards a response raised under another organisation', () => {
    const r = checkEnvelope(envelope([], { organizationId: 'org-B' }), CONTEXT)
    expect(r?.reason).toBe('wrong-organization')
  })

  it('discards a response raised in another workspace', () => {
    const r = checkEnvelope(envelope([], { workspaceId: 'ws-2' }), CONTEXT)
    expect(r?.reason).toBe('wrong-workspace')
  })

  it('treats a missing organisation as its own context, not as a wildcard', () => {
    // null === null passes; null against a real org does not. "No
    // organisation" never means "any organisation".
    expect(checkEnvelope(envelope([], { organizationId: null }), CONTEXT)?.reason)
      .toBe('wrong-organization')
    const noOrg = { ...CONTEXT, organizationId: null }
    expect(checkEnvelope(envelope([], { organizationId: null }), noOrg)).toBe(null)
    expect(checkEnvelope(envelope([], { organizationId: 'org-A' }), noOrg)?.reason)
      .toBe('wrong-organization')
  })
})

// ── Field and operator validation ───────────────────────────────────────

describe('a condition the registry does not have is named, not dropped', () => {
  it('rejects an invented field and says which one', () => {
    // §34: silently dropping it presents an incomplete screen as satisfying
    // the whole request.
    const out = validateRule({ field: 'forward_pe', op: 'lt', value: 25 })
    expect('reason' in out && out.reason).toBe('unknown-field')
    expect('message' in out && out.message).toMatch(/forward_pe/)
  })

  it('rejects a field with no data behind it, and says so', () => {
    // market_cap is 0 of 39 populated. A condition on it cannot evaluate a
    // single security, so offering it would be the misleading case §16 bans.
    const out = validateRule({ field: 'market_cap', op: 'gt', value: 10 })
    expect('reason' in out && out.reason).toBe('field-unavailable')
    expect('message' in out && out.message).toMatch(/not populated/)
  })

  it('rejects an operator the field cannot take', () => {
    const out = validateRule({ field: 'sector', op: 'gt', value: 5 })
    expect('reason' in out && out.reason).toBe('unsupported-operator')
  })

  it('accepts a supported field and operator', () => {
    const out = validateRule({ field: 'base_upside_pct', op: 'gte', value: 15 })
    expect('reason' in out).toBe(false)
    expect((out as ScreenRule).field).toBe('base_upside_pct')
  })

  it('gives a rule an id when the model omits one', () => {
    const out = validateRule({ field: 'sector', op: 'equals', value: 'Healthcare' }) as ScreenRule
    expect(out.id).toBeTruthy()
  })
})

describe('a value that is not a value is refused', () => {
  const cases: Array<[string, unknown, string]> = [
    ['a non-numeric threshold', { field: 'base_upside_pct', op: 'gte', value: 'cheap' }, 'invalid-value'],
    ['an infinite threshold', { field: 'base_upside_pct', op: 'gte', value: Infinity }, 'invalid-value'],
    ['a missing threshold', { field: 'base_upside_pct', op: 'gte', value: '' }, 'invalid-value'],
    ['a reversed range', { field: 'completeness', op: 'between', value: [90, 50] }, 'reversed-range'],
    ['a one-sided range', { field: 'completeness', op: 'between', value: [50] }, 'invalid-value'],
    ['an empty category list', { field: 'priority', op: 'in', value: [] }, 'empty-category-list'],
    ['a negative lookback', { field: 'updated_at', op: 'within_last_days', value: -30 }, 'invalid-value'],
    ['an unreadable date', { field: 'updated_at', op: 'before', value: 'last Thursday' }, 'invalid-value'],
  ]

  for (const [name, raw, reason] of cases) {
    it(`refuses ${name}`, () => {
      const out = validateRule(raw)
      expect('reason' in out && out.reason, name).toBe(reason)
    })
  }

  it('refuses an over-long value rather than truncating it', () => {
    const out = validateRule({
      field: 'thesis', op: 'contains', value: 'x'.repeat(PROPOSAL_LIMITS.maxValueLength + 1),
    })
    expect('reason' in out && out.reason).toBe('invalid-value')
  })

  it('needs no value for a presence operator', () => {
    const out = validateRule({ field: 'has_coverage', op: 'is_not_empty' })
    expect('reason' in out).toBe(false)
    expect((out as ScreenRule).value).toBeUndefined()
  })
})

// ── Targeting existing conditions ───────────────────────────────────────

describe('a refinement cannot name a condition that is not there', () => {
  it('rejects a removal of an unknown rule instead of reporting success', () => {
    // Otherwise "remove the biotech exclusion" reports done over a screen
    // that still excludes biotech.
    const out = validateProposal(envelope([{ kind: 'remove', ruleId: 'r-nope' }]), CONTEXT)
    expect(out.accepted).toEqual([])
    expect(out.rejected[0].reason).toBe('unknown-rule-id')
  })

  it('rejects a modification of an unknown rule', () => {
    const out = validateProposal(
      envelope([{ kind: 'modify', ruleId: 'r-nope', rule: { field: 'sector', op: 'equals', value: 'Energy' } }]),
      CONTEXT,
    )
    expect(out.rejected[0].reason).toBe('unknown-rule-id')
  })

  it('rejects a change addressed to an unknown group', () => {
    const out = validateProposal(
      envelope([{ kind: 'set-combinator', groupId: 'g-nope', combinator: 'OR' }]),
      CONTEXT,
    )
    expect(out.rejected[0].reason).toBe('unknown-group-id')
  })

  it('keeps a modified rule’s identity', () => {
    const out = validateProposal(
      envelope([{ kind: 'modify', ruleId: 'r-sector', rule: { field: 'sector', op: 'equals', value: 'Energy' } }]),
      CONTEXT,
    )
    const change = out.accepted[0] as Extract<ProposedChange, { kind: 'modify' }>
    expect(change.rule.id).toBe('r-sector')
  })

  it('finds every rule and group id in a nested screen', () => {
    const nested = screen([
      rule('r-1', 'sector', 'equals', 'Healthcare'),
      { id: 'g-1', combinator: 'OR', rules: [rule('r-2', 'country', 'equals', 'USA')] },
    ])
    expect(ruleIdsIn(nested)).toEqual(new Set(['r-1', 'r-2']))
    expect(groupIdsIn(nested)).toEqual(new Set(['g-root', 'g-1']))
  })
})

// ── Bounds ──────────────────────────────────────────────────────────────

describe('a proposal is bounded rather than truncated', () => {
  it('refuses more changes than a screen can take', () => {
    const many = Array.from({ length: PROPOSAL_LIMITS.maxConditions + 1 }, () => ({ kind: 'clear' }))
    const out = validateProposal(envelope(many), CONTEXT)
    // Refused whole, not trimmed: a trimmed screen is a different screen
    // that still looks complete.
    expect(out.refused?.reason).toBe('malformed')
    expect(out.accepted).toEqual([])
  })

  it('refuses a tree nested deeper than the builder can show', () => {
    let node: any = { id: 'leaf', combinator: 'AND', rules: [{ field: 'sector', op: 'equals', value: 'X' }] }
    for (let i = 0; i < PROPOSAL_LIMITS.maxDepth + 1; i++) {
      node = { id: `g-${i}`, combinator: 'AND', rules: [node] }
    }
    const out = validateTree(node)
    expect('reason' in out && out.reason).toBe('too-deep')
  })

  it('refuses a tree with no combinator', () => {
    expect('reason' in validateTree({ id: 'g', rules: [] })).toBe(true)
  })

  it('rejects one bad condition inside a replacement without accepting the rest', () => {
    // A replace-all is all-or-nothing: half a replacement is a screen nobody
    // described.
    const out = validateProposal(envelope([{
      kind: 'replace-all',
      criteria: {
        id: 'g', combinator: 'AND',
        rules: [
          { field: 'sector', op: 'equals', value: 'Healthcare' },
          { field: 'forward_pe', op: 'lt', value: 25 },
        ],
      },
    }]), CONTEXT)
    expect(out.accepted).toEqual([])
    expect(out.rejected[0].reason).toBe('unknown-field')
  })
})

// ── Partial acceptance and application ──────────────────────────────────

describe('what survives is separated from what did not', () => {
  it('accepts the supported conditions and reports the rest', () => {
    const out = validateProposal(envelope([
      { kind: 'add', rule: { field: 'sector', op: 'equals', value: 'Healthcare' } },
      { kind: 'add', rule: { field: 'forward_pe', op: 'lt', value: 25 } },
      { kind: 'add', rule: { field: 'base_upside_pct', op: 'gte', value: 15 } },
    ]), CONTEXT)
    expect(out.accepted).toHaveLength(2)
    expect(out.rejected).toHaveLength(1)
    expect(out.rejected[0].reason).toBe('unknown-field')
    expect(out.refused).toBeUndefined()
  })
})

describe('applying a refinement touches only what it names', () => {
  it('adds without clearing the reader’s other conditions', () => {
    const before = screen([rule('r-sector', 'sector', 'equals', 'Healthcare')])
    const after = applyProposal(before, [
      { kind: 'add', rule: rule('r-up', 'base_upside_pct', 'gte', 15) },
    ])
    expect(ruleIdsIn(after)).toEqual(new Set(['r-sector', 'r-up']))
  })

  it('removes one condition and leaves its siblings', () => {
    const before = screen([
      rule('r-a', 'sector', 'equals', 'Healthcare'),
      rule('r-b', 'country', 'equals', 'USA'),
    ])
    const after = applyProposal(before, [{ kind: 'remove', ruleId: 'r-a' }])
    expect(ruleIdsIn(after)).toEqual(new Set(['r-b']))
  })

  it('reaches a condition inside a nested group', () => {
    const before = screen([
      { id: 'g-1', combinator: 'OR', rules: [rule('r-in', 'country', 'equals', 'USA')] },
    ])
    const after = applyProposal(before, [{ kind: 'remove', ruleId: 'r-in' }])
    expect(ruleIdsIn(after)).toEqual(new Set())
    expect(groupIdsIn(after)).toEqual(new Set(['g-root', 'g-1']))
  })

  it('clears only when clearing is what was asked for', () => {
    const before = screen([rule('r-a', 'sector', 'equals', 'Healthcare')])
    expect(ruleIdsIn(applyProposal(before, [{ kind: 'clear' }]))).toEqual(new Set())
    expect(ruleIdsIn(applyProposal(before, [
      { kind: 'add', rule: rule('r-b', 'country', 'equals', 'USA') },
    ]))).toEqual(new Set(['r-a', 'r-b']))
  })

  it('changes a group’s combinator without disturbing its conditions', () => {
    const before = screen([rule('r-a', 'sector', 'equals', 'Healthcare')])
    const after = applyProposal(before, [
      { kind: 'set-combinator', groupId: 'g-root', combinator: 'OR' },
    ])
    expect(after.combinator).toBe('OR')
    expect(ruleIdsIn(after)).toEqual(new Set(['r-a']))
  })
})

describe('an AI-built screen is an ordinary screen', () => {
  it('produces a tree the deterministic engine evaluates unchanged', () => {
    // §32: no hidden AI criteria, no second result set. The output of
    // applyProposal goes straight into the same evaluator the manual builder
    // feeds, and answers the same three ways.
    const out = validateProposal(envelope([
      { kind: 'add', rule: { field: 'sector', op: 'equals', value: 'Technology' } },
      { kind: 'add', rule: { field: 'base_upside_pct', op: 'gte', value: 15 } },
    ]), CONTEXT)
    const applied = applyProposal(screen(), out.accepted)

    const matching = { sector: 'Technology', _baseUpsidePct: 22 }
    const failing = { sector: 'Technology', _baseUpsidePct: 2 }
    const unknown = { sector: 'Technology', _baseUpsidePct: null }

    expect(evaluateCriteriaTri(matching, applied)).toBe(true)
    expect(evaluateCriteriaTri(failing, applied)).toBe(false)
    expect(evaluateCriteriaTri(unknown, applied)).toBe(null)
  })

  it('cannot express a list of matching securities', () => {
    // The model proposes CONDITIONS. A change naming tickers is not a change
    // this module knows how to accept, so a fabricated result set has no
    // route in.
    const out = validateProposal(
      envelope([{ kind: 'set-matches', symbols: ['NVDA', 'META'] }]),
      CONTEXT,
    )
    expect(out.accepted).toEqual([])
    expect(out.rejected[0].reason).toBe('malformed')
  })
})

describe('the reader can read what they are approving', () => {
  it('names the field, the operator and the value', () => {
    expect(describeRule(rule('r', 'base_upside_pct', 'gte', 15)))
      .toMatch(/Base upside \(%\) gte 15/)
    expect(describeRule(rule('r', 'has_coverage', 'is_not_empty')))
      .toBe('Has coverage is not empty')
    expect(describeRule(rule('r', 'completeness', 'between', [50, 90])))
      .toMatch(/between 50 and 90/)
  })
})
