/**
 * A turn that retrieved evidence must never report that it found nothing.
 *
 * ── What this pins, and why it is not a wording test ──────────────────────
 *
 * Measured in production 2026-12-02 (conversation 7712bb80, ai-chat v41,
 * Tesseract Demo). A two-turn ACT AI exchange:
 *
 *   turn 1  "the three largest positions by weight in Concentrated Quality"
 *           -> "$MSFT 14.5%, $COST 12.5%, $V 11.5%", matching the database
 *              exactly, with the 29 Nov 2026 snapshot named. Correct.
 *
 *   turn 2  "for the largest of those three, what open decisions exist?"
 *           -> "I wasn't able to put together a response. Try rephrasing
 *               the question."      shown beside "8 sources".
 *
 * Turn 2 resolved "the largest of those three" to MSFT from conversation
 * history and called `get_portfolio`, `get_decisions` and
 * `get_pending_decisions`, retrieving 8 records -- including "ADD MSFT
 * awaiting a ruling, waiting 1d", which answers the question. Then it
 * declared failure and gave advice that cannot work: the turn ended because
 * the final message was truncated, so rephrasing spends another request and
 * hits the same ceiling.
 *
 * The three cases below are genuinely different situations that the function
 * previously collapsed into one sentence. What is asserted is the DISTINCTION
 * and the claims the text may make -- never a full string match, which would
 * just pin today's phrasing and fail on a copy edit.
 */
import { describe, expect, it } from 'vitest'
import { describeEmptyResponse } from '../../../../supabase/functions/_shared/empty-response'

/** The production shape: truncated after retrieving real evidence. */
const PRODUCTION_CASE = { stopReason: 'max_tokens', sourceCount: 8 }

describe('a truncated turn that DID retrieve evidence', () => {
  it('does not claim it was unable to find anything', () => {
    const { text } = describeEmptyResponse(PRODUCTION_CASE)

    // THE regression. This is the sentence that shipped beside "8 sources".
    expect(text).not.toMatch(/wasn't able|unable to/i)
    expect(text).not.toMatch(/\bno (results|records|sources)\b/i)
  })

  it('does not tell the reader to rephrase, because that cannot help', () => {
    // A rephrase of the same length truncates the same way. Advising it costs
    // the reader another request to learn nothing.
    expect(describeEmptyResponse(PRODUCTION_CASE).text).not.toMatch(/rephras/i)
  })

  it('says how many records it actually found, since they are on screen', () => {
    const { text, cause } = describeEmptyResponse(PRODUCTION_CASE)
    expect(cause).toBe('truncated')
    expect(text).toContain('8')
    expect(text).toMatch(/records/)
  })

  it('names truncation as the reason and offers a remedy that works', () => {
    const { text } = describeEmptyResponse(PRODUCTION_CASE)
    expect(text).toMatch(/ran out of room/i)
    // Something the reader can actually do.
    expect(text).toMatch(/specific|open them/i)
  })

  it('uses the singular for one record', () => {
    const { text } = describeEmptyResponse({ stopReason: 'max_tokens', sourceCount: 1 })
    expect(text).toContain('1 relevant record')
    expect(text).not.toMatch(/1 relevant records/)
  })
})

describe('a truncated turn that retrieved nothing', () => {
  it('reports the truncation without inventing sources', () => {
    const { text, cause } = describeEmptyResponse({ stopReason: 'max_tokens', sourceCount: 0 })
    expect(cause).toBe('truncated')
    expect(text).toMatch(/ran out of room/i)
    // There is nothing below to point at, so it must not point at anything.
    expect(text).not.toMatch(/sources below/i)
    expect(text).not.toMatch(/\b\d+ relevant/)
  })
})

describe('a complete turn that produced no prose', () => {
  it('acknowledges retrieved evidence rather than denying it', () => {
    const { text, cause } = describeEmptyResponse({ stopReason: 'end_turn', sourceCount: 3 })
    expect(cause).toBe('no_synthesis')
    expect(text).toContain('3')
    expect(text).not.toMatch(/wasn't able/i)
    // Not a truncation, so it must not blame one.
    expect(text).not.toMatch(/ran out of room/i)
  })

  it('keeps the original wording ONLY when nothing was found', () => {
    // The one case the old message actually fitted. It must survive, or this
    // change would have traded one wrong message for another.
    const { text, cause } = describeEmptyResponse({ stopReason: 'end_turn', sourceCount: 0 })
    expect(cause).toBe('nothing_found')
    expect(text).toMatch(/wasn't able to put together a response/i)
    expect(text).toMatch(/rephras/i)
  })
})

describe('degenerate inputs do not produce a nonsense sentence', () => {
  it('treats a missing stop_reason as not-truncated', () => {
    expect(describeEmptyResponse({ stopReason: null, sourceCount: 0 }).cause).toBe('nothing_found')
    expect(describeEmptyResponse({ stopReason: undefined, sourceCount: 2 }).cause).toBe('no_synthesis')
  })

  it('never reports a negative or fractional count', () => {
    for (const sourceCount of [-1, -8, Number.NaN, 0.4]) {
      const { text, cause } = describeEmptyResponse({ stopReason: 'end_turn', sourceCount })
      expect(cause, `sourceCount ${sourceCount}`).toBe('nothing_found')
      expect(text).not.toMatch(/-\d|NaN|0\.4/)
    }
  })

  it('truncates a fractional count rather than printing it', () => {
    const { text } = describeEmptyResponse({ stopReason: 'max_tokens', sourceCount: 8.7 })
    expect(text).toContain('8')
    expect(text).not.toContain('8.7')
  })
})
