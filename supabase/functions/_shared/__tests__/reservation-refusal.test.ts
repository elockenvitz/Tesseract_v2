/**
 * Why ACT AI said no.
 *
 * Deterministic: no provider is contacted and no allowance is spent. The
 * defect under test was observed live on 2026-12-19 — 40 of 40 monthly
 * requests used, $0.79 of a $2.00 budget — and reported as "AI features are
 * not enabled for your organization".
 */

import { describe, it, expect } from 'vitest'
import { presentReservationRefusal } from '../platform-ai.ts'

const REQUEST_LIMIT = { allowed: false, reason: 'request_limit_reached', reserved_usd: '0.793681', budget_usd: '2.00' }
const BUDGET = { allowed: false, reason: 'budget_exhausted', reserved_usd: '2.00', budget_usd: '2.00' }
const NOT_ENTITLED = { allowed: false, reason: 'not_entitled', reserved_usd: 0, budget_usd: 0 }

describe('the request ceiling is not an entitlement problem', () => {
  it('does not claim AI is disabled for the organization', () => {
    const r = presentReservationRefusal(REQUEST_LIMIT)
    expect(r.message).not.toMatch(/not enabled/i)
    expect(r.code).not.toBe('org_not_entitled')
  })

  it('says the requests ran out, and when they come back', () => {
    const r = presentReservationRefusal(REQUEST_LIMIT)
    expect(r.message).toMatch(/requests/i)
    expect(r.message).toMatch(/resets on the 1st/i)
  })

  it('does NOT mention the budget, which was not the ceiling that was hit', () => {
    // $0.79 of $2.00 at the time. Naming the budget sends the reader to the
    // wrong number and to the wrong remedy.
    const r = presentReservationRefusal(REQUEST_LIMIT)
    expect(r.message).not.toMatch(/budget/i)
    expect(r.message).not.toMatch(/\$/)
  })

  it('is a rate refusal, not a forbidden', () => {
    expect(presentReservationRefusal(REQUEST_LIMIT).status).toBe(429)
    expect(presentReservationRefusal(REQUEST_LIMIT).code).toBe('org_request_limit_reached')
  })
})

describe('the spending ceiling still reports as itself', () => {
  it('names the budget and the amount', () => {
    const r = presentReservationRefusal(BUDGET)
    expect(r.code).toBe('org_budget_exceeded')
    expect(r.status).toBe(429)
    expect(r.message).toMatch(/\$2\.00/)
    expect(r.details).toMatchObject({ kind: 'org_monthly_budget', limit: 2 })
  })

  it('is distinguishable from the request limit', () => {
    expect(presentReservationRefusal(BUDGET).code)
      .not.toBe(presentReservationRefusal(REQUEST_LIMIT).code)
  })
})

describe('a real entitlement problem still says so', () => {
  it('reports not-entitled as 403', () => {
    const r = presentReservationRefusal(NOT_ENTITLED)
    expect(r.code).toBe('org_not_entitled')
    expect(r.status).toBe(403)
    expect(r.message).toMatch(/not enabled/i)
  })
})

describe('an answer that cannot be read is never an entitlement claim', () => {
  it('treats a resolver failure as temporary, not as "not enabled"', () => {
    const r = presentReservationRefusal(null, { resolverFailed: true })
    expect(r.code).toBe('ai_unavailable')
    expect(r.status).toBe(503)
    expect(r.message).not.toMatch(/not enabled/i)
  })

  it('treats a missing verdict the same way', () => {
    expect(presentReservationRefusal(null).code).toBe('ai_unavailable')
  })

  it('treats an unmapped reason the same way, rather than guessing', () => {
    // The branch a future database change reaches when nobody remembers to
    // map it here. It must not resolve to a claim about the firm's account.
    const r = presentReservationRefusal({ allowed: false, reason: 'some_future_reason' })
    expect(r.code).toBe('ai_unavailable')
    expect(r.message).not.toMatch(/not enabled/i)
    expect(r.details).toMatchObject({ kind: 'unmapped_reservation_reason' })
  })

  it('handles invalid_estimate without blaming entitlement', () => {
    const r = presentReservationRefusal({ allowed: false, reason: 'invalid_estimate' })
    expect(r.status).toBe(400)
    expect(r.message).not.toMatch(/not enabled/i)
  })
})

describe('nothing about the platform leaks', () => {
  const FORBIDDEN = /anthropic|openai|claude|gpt|api[_ ]?key|vault|byok|secret|token|model|provider|supabase|service[_ ]role/i

  const cases = [
    REQUEST_LIMIT,
    BUDGET,
    NOT_ENTITLED,
    { allowed: false, reason: 'invalid_estimate' },
    { allowed: false, reason: 'some_future_reason' },
    null,
  ]

  for (const [i, v] of cases.entries()) {
    it(`case ${i} discloses no infrastructure`, () => {
      const r = presentReservationRefusal(v as never)
      expect(r.message).not.toMatch(FORBIDDEN)
      expect(JSON.stringify(r.details)).not.toMatch(FORBIDDEN)
    })
  }
})

describe('malformed numbers do not become NaN in front of a reader', () => {
  it('renders a non-numeric budget as 0.00 rather than NaN', () => {
    const r = presentReservationRefusal({ allowed: false, reason: 'budget_exhausted', budget_usd: 'not-a-number' })
    expect(r.message).not.toMatch(/NaN/)
    expect(r.message).toMatch(/\$0\.00/)
  })
})
