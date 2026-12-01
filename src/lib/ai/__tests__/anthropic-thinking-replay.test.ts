/**
 * F-020: a multi-turn ACT AI request died with HTTP 400
 *
 *   messages.1.content.0.thinking: each thinking block must contain thinking
 *
 * and the user was shown that sentence verbatim.
 *
 * ── What these tests pin ─────────────────────────────────────────────────
 *
 * `ai-chat` sends no `thinking` parameter. On `claude-sonnet-5-5` that runs
 * ADAPTIVE thinking anyway, and `display` defaults to "omitted" — so a
 * thinking block arrives with `thinking: ""` and only a `signature`. The
 * signature arrives in its own `signature_delta`, which the SSE assembler
 * did not handle, so the block the tool-use loop echoed back was
 * `{type:'thinking', thinking:''}`: empty AND unsigned, the one shape the
 * API rejects.
 *
 * The suite replays real event sequences through the same pure functions the
 * Edge function calls. No provider request is made and none is needed: the
 * bug is entirely in how we assemble and re-send bytes we already have.
 *
 * Every test below would have passed before the fix ONLY if the fix is
 * absent in name alone — `signature_survives_...` and the reconstruction
 * cases fail against the old three-branch handler. Proof of non-vacuity is
 * at the bottom of this file in `describe('the gate observes its own
 * failure mode')`, which re-implements the OLD handler and asserts it is
 * caught.
 */
import { describe, expect, it } from 'vitest'
import {
  applyContentBlockDelta,
  countDroppedThinkingBlocks,
  isUnreplayableThinkingBlock,
  sanitizeAssistantContentForReplay,
  userFacingProviderError,
  type AnthropicBlock,
} from '../../../../supabase/functions/_shared/anthropic-blocks'

// ─── Fixtures: event sequences exactly as the API streams them ───────────

/** A real signature is opaque base64. Its only property that matters here is that it must survive byte-identically. */
const SIGNATURE = 'BDaL4VrbR2Oj0hO4XpJxT28J5TqK8/9vZm1uZXk+PQ=='

/**
 * The failing shape: adaptive thinking with display "omitted", followed by a
 * tool call. This is what the production request that produced F-020 looked
 * like on the wire.
 */
const OMITTED_THINKING_THEN_TOOL = [
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: SIGNATURE } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_01', name: 'get_decisions', input: {} } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"asset_id":' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"a-1"}' } },
  { type: 'content_block_stop', index: 1 },
]

/** display: "summarized" — thinking text arrives in deltas AND is signed. */
const SUMMARIZED_THINKING = [
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'The user wants ' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'the decision chain for AAPL.' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: SIGNATURE } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'AAPL was ' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'accepted on 12 Nov.' } },
  { type: 'content_block_stop', index: 1 },
]

/** One SSE event, shaped as the API sends it. */
interface SseEvent {
  type: string
  /**
   * Required, not optional. Every `content_block_*` event the API sends
   * carries an index, and the assemblers below key their block maps on it —
   * so typing it as optional only moved the problem into eleven
   * `number | undefined` errors at the Map calls.
   */
  index: number
  content_block?: AnthropicBlock
  delta?: Record<string, unknown>
}

/**
 * Minimal re-implementation of the assembler's block bookkeeping, so a test
 * can drive a whole event sequence through `applyContentBlockDelta` the way
 * `streamAnthropicOnce` does.
 */
function assemble(events: SseEvent[]) {
  const blocks = new Map<number, AnthropicBlock>()
  const partial = new Map<number, string>()
  const emitted: string[] = []

  for (const ev of events) {
    if (ev.type === 'content_block_start' && ev.content_block) {
      blocks.set(ev.index, { ...ev.content_block })
      if (ev.content_block.type === 'tool_use') partial.set(ev.index, '')
    } else if (ev.type === 'content_block_delta') {
      const block = blocks.get(ev.index)
      if (!block) continue
      const out = applyContentBlockDelta(block, ev.delta)
      if (out) emitted.push(out)
      if (ev.delta?.type === 'input_json_delta') {
        partial.set(ev.index, (partial.get(ev.index) ?? '') + (ev.delta.partial_json ?? ''))
      }
    } else if (ev.type === 'content_block_stop') {
      const raw = partial.get(ev.index)
      if (raw !== undefined) {
        const block = blocks.get(ev.index)
        try { if (block) block.input = raw ? JSON.parse(raw) : {} }
        catch { blocks.delete(ev.index) }
        partial.delete(ev.index)
      }
    }
  }
  return { content: [...blocks.values()], emittedText: emitted.join('') }
}

// ─── 1. Streaming history reconstruction ────────────────────────────────

describe('streaming reconstruction of a thinking block', () => {
  it('keeps the signature from signature_delta', () => {
    const { content } = assemble(OMITTED_THINKING_THEN_TOOL)
    const thinking = content.find(b => b.type === 'thinking')
    expect(thinking?.signature).toBe(SIGNATURE)
  })

  it('accumulates thinking text across thinking_delta events', () => {
    const { content } = assemble(SUMMARIZED_THINKING)
    const thinking = content.find(b => b.type === 'thinking')
    expect(thinking?.thinking).toBe('The user wants the decision chain for AAPL.')
  })

  it('does not leak reasoning into the reader-visible stream', () => {
    const { emittedText } = assemble(SUMMARIZED_THINKING)
    expect(emittedText).toBe('AAPL was accepted on 12 Nov.')
    expect(emittedText).not.toContain('The user wants')
  })

  it('still assembles text and tool_use inputs as before', () => {
    const { content } = assemble(OMITTED_THINKING_THEN_TOOL)
    const tool = content.find(b => b.type === 'tool_use')
    expect(tool?.input).toEqual({ asset_id: 'a-1' })
  })

  it('assigns the signature rather than concatenating it', () => {
    // A second signature_delta must REPLACE, never append: the value is
    // opaque and a doubled copy is corrupt in a way nothing would notice
    // until the API refused it.
    const block: AnthropicBlock = { type: 'thinking', thinking: '' }
    applyContentBlockDelta(block, { type: 'signature_delta', signature: 'abc' })
    applyContentBlockDelta(block, { type: 'signature_delta', signature: 'abc' })
    expect(block.signature).toBe('abc')
  })

  it('preserves a redacted_thinking block whole', () => {
    // Redacted blocks arrive complete at content_block_start with encrypted
    // `data` and no `thinking` field at all. Nothing may touch them.
    const events = [
      { type: 'content_block_start', index: 0, content_block: { type: 'redacted_thinking', data: 'EroBCkY=' } },
      { type: 'content_block_stop', index: 0 },
    ]
    const { content } = assemble(events)
    expect(content[0]).toEqual({ type: 'redacted_thinking', data: 'EroBCkY=' })
    expect(sanitizeAssistantContentForReplay(content)).toBe(content)
  })

  it('leaves the block untouched on an unknown delta type', () => {
    const block: AnthropicBlock = { type: 'thinking', thinking: 'kept', signature: SIGNATURE }
    applyContentBlockDelta(block, { type: 'some_future_delta', payload: 'x' })
    expect(block).toEqual({ type: 'thinking', thinking: 'kept', signature: SIGNATURE })
  })
})

// ─── 2. Tool-use conversations: what gets echoed back ───────────────────

describe('echoing the assistant turn back with tool results', () => {
  it('replays the reconstructed turn byte-identically', () => {
    const { content } = assemble(OMITTED_THINKING_THEN_TOOL)
    const replay = sanitizeAssistantContentForReplay(content)
    // Same array instance: nothing was rebuilt, nothing was edited.
    expect(replay).toBe(content)
    expect(countDroppedThinkingBlocks(content)).toBe(0)
  })

  it('replays a summarized thinking block with its reasoning intact', () => {
    // Identity alone would pass even if the reasoning had been lost on the
    // way in, so assert the VALUE that has to survive the round trip.
    const { content } = assemble(SUMMARIZED_THINKING)
    const replay = sanitizeAssistantContentForReplay(content)
    expect(replay).toBe(content)
    expect(replay.find(b => b.type === 'thinking')).toEqual({
      type: 'thinking',
      thinking: 'The user wants the decision chain for AAPL.',
      signature: SIGNATURE,
    })
  })

  it('keeps a thinking block that has text but somehow no signature', () => {
    // Text is reasoning. We do not throw reasoning away to be tidy.
    const content: AnthropicBlock[] = [{ type: 'thinking', thinking: 'some reasoning' }]
    expect(sanitizeAssistantContentForReplay(content)).toBe(content)
    expect(isUnreplayableThinkingBlock(content[0]!)).toBe(false)
  })

  it('keeps a signed block whose text is empty, which is the normal case', () => {
    const content: AnthropicBlock[] = [{ type: 'thinking', thinking: '', signature: SIGNATURE }]
    expect(isUnreplayableThinkingBlock(content[0]!)).toBe(false)
    expect(sanitizeAssistantContentForReplay(content)).toBe(content)
  })

  it('drops only the block that is both empty and unsigned, and keeps the tool_use', () => {
    // The exact F-020 payload. Dropping this one block costs nothing;
    // sending it costs the whole turn including the tool results.
    const content: AnthropicBlock[] = [
      { type: 'thinking', thinking: '' },
      { type: 'tool_use', id: 'toolu_01', name: 'get_decisions', input: { asset_id: 'a-1' } },
    ]
    const replay = sanitizeAssistantContentForReplay(content)
    expect(replay).toHaveLength(1)
    expect(replay[0]!.type).toBe('tool_use')
    expect(countDroppedThinkingBlocks(content)).toBe(1)
  })

  it('never touches text, tool_use or citation blocks', () => {
    const content: AnthropicBlock[] = [
      { type: 'text', text: 'hello', citations: [{ cited_text: 'x' }] },
      { type: 'tool_use', id: 't', name: 'n', input: {} },
      { type: 'redacted_thinking', data: 'd' },
    ]
    expect(sanitizeAssistantContentForReplay(content)).toBe(content)
  })

  it('treats a missing or non-array content as empty rather than throwing', () => {
    expect(sanitizeAssistantContentForReplay(null)).toEqual([])
    expect(sanitizeAssistantContentForReplay(undefined)).toEqual([])
    expect(countDroppedThinkingBlocks(null)).toBe(0)
  })
})

// ─── 3. First turn vs subsequent turns ──────────────────────────────────

describe('first turn and subsequent turns', () => {
  it('a first turn with no thinking block is unaffected', () => {
    // The three sibling requests that succeeded in the reported session
    // looked like this: no thinking block, so nothing to mis-assemble.
    const events = [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Here is the answer.' } },
      { type: 'content_block_stop', index: 0 },
    ]
    const { content, emittedText } = assemble(events)
    expect(emittedText).toBe('Here is the answer.')
    expect(sanitizeAssistantContentForReplay(content)).toBe(content)
  })

  it('survives several tool iterations, each echoing its own thinking block', () => {
    // messages[1] is the first echoed assistant turn — the index the 400
    // named. messages[3] is the second. Both must be replayable.
    const messages: Array<{ role: string; content: unknown }> = [
      { role: 'user', content: 'what happened with AAPL' },
    ]
    for (let iter = 0; iter < 3; iter++) {
      const { content } = assemble(OMITTED_THINKING_THEN_TOOL)
      messages.push({ role: 'assistant', content: sanitizeAssistantContentForReplay(content) })
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: '{}' }] })
    }
    for (const m of messages) {
      if (m.role !== 'assistant') continue
      for (const block of m.content as AnthropicBlock[]) {
        expect(isUnreplayableThinkingBlock(block)).toBe(false)
      }
    }
    expect((messages[1]!.content as AnthropicBlock[])[0]!.signature).toBe(SIGNATURE)
  })

  it('reload and continuation: persisted history is text, so it carries no thinking block', () => {
    // The client persists and replays `content: string`. That is why this
    // defect could not be reproduced from conversation history and is
    // confined to the server-side tool-use loop — worth pinning so a
    // future change to rich persisted content has to confront it here.
    const persisted = [
      { role: 'user', content: 'what happened with AAPL' },
      { role: 'assistant', content: 'AAPL was accepted on 12 Nov.' },
    ]
    for (const m of persisted) expect(typeof m.content).toBe('string')
  })
})

// ─── 4. Provider rejection and recovery ─────────────────────────────────

describe('provider rejection becomes something a person can act on', () => {
  it('translates the exact F-020 string', () => {
    const raw = 'messages.1.content.0.thinking: each thinking block must contain thinking'
    const shown = userFacingProviderError(raw)
    expect(shown).toBeTruthy()
    expect(shown).not.toContain('messages.1')
    expect(shown).not.toContain('thinking block')
    expect(shown).toMatch(/ask it again/i)
  })

  it('translates the signature variant of the same class', () => {
    expect(userFacingProviderError('messages.3.content.0.thinking.signature: invalid'))
      .toMatch(/ask it again/i)
  })

  it('explains an over-long conversation with a recovery path', () => {
    const shown = userFacingProviderError('prompt is too long: 1050000 tokens > 1000000 maximum')
    expect(shown).toMatch(/new conversation/i)
  })

  it('explains a rate limit as transient', () => {
    expect(userFacingProviderError('rate_limit_error: too many requests')).toMatch(/busy right now/i)
  })

  it('passes every auth / billing failure through untranslated', () => {
    // looksLikeAuthFailure() in ai-chat/index.ts reads the RAW message
    // upstream of this call and is what triggers the once-per-day admin
    // notification that an org's key is dead. These are the strings it
    // matches on; a translation that captured any of them would replace a
    // real, actionable "your key is broken" with vague prose. Listed as
    // INPUTS rather than by mirroring that predicate here, so this stays a
    // behavioural assertion.
    const authFailures = [
      'invalid api key',
      'unauthorized',
      'authentication_error: invalid x-api-key',
      'Could not resolve api key',
      'HTTP 401',
      'HTTP 403',
      'billing error: add a payment method',
      'quota exceeded for this organization',
      'insufficient_quota',
      'Your credit balance is too low',
    ]
    for (const msg of authFailures) {
      expect(userFacingProviderError(msg), msg).toBeNull()
    }
  })

  it('returns null for anything it has no honest translation for', () => {
    expect(userFacingProviderError('some novel upstream failure')).toBeNull()
    expect(userFacingProviderError('')).toBeNull()
    expect(userFacingProviderError(null)).toBeNull()
  })
})

// ─── 5. Non-vacuity: the OLD handler must fail these tests ──────────────

describe('the gate observes its own failure mode', () => {
  /** The handler exactly as it was before this fix: three branches, no thinking. */
  function oldApplyDelta(block: AnthropicBlock, delta: Record<string, unknown> | undefined): string | null {
    if (!block || !delta) return null
    if (delta.type === 'text_delta') {
      const chunk = typeof delta.text === 'string' ? delta.text : ''
      block.text = (block.text ?? '') + chunk
      return chunk
    } else if (delta.type === 'citations_delta' && delta.citation) {
      block.citations = [...(block.citations ?? []), delta.citation]
    }
    return null
  }

  function assembleWithOldHandler(events: SseEvent[]) {
    const blocks = new Map<number, AnthropicBlock>()
    for (const ev of events) {
      if (ev.type === 'content_block_start' && ev.content_block) blocks.set(ev.index, { ...ev.content_block })
      else if (ev.type === 'content_block_delta') {
        const b = blocks.get(ev.index)
        if (b) oldApplyDelta(b, ev.delta)
      }
    }
    return [...blocks.values()]
  }

  it('the old handler produces the empty, unsigned block the API rejected', () => {
    const content = assembleWithOldHandler(OMITTED_THINKING_THEN_TOOL)
    const thinking = content.find(b => b.type === 'thinking')!
    expect(thinking.signature).toBeUndefined()
    expect(thinking.thinking).toBe('')
    // This is the assertion that names the production 400.
    expect(isUnreplayableThinkingBlock(thinking)).toBe(true)
  })

  it('the old handler also loses summarized reasoning entirely', () => {
    const content = assembleWithOldHandler(SUMMARIZED_THINKING)
    const thinking = content.find(b => b.type === 'thinking')!
    expect(thinking.thinking).toBe('')
    expect(isUnreplayableThinkingBlock(thinking)).toBe(true)
  })

  it('and the replay guard catches it, so the turn degrades instead of dying', () => {
    const content = assembleWithOldHandler(OMITTED_THINKING_THEN_TOOL)
    expect(countDroppedThinkingBlocks(content)).toBe(1)
    const replay = sanitizeAssistantContentForReplay(content)
    expect(replay.some(b => b.type === 'thinking')).toBe(false)
    expect(replay.some(b => b.type === 'tool_use')).toBe(true)
  })
})
