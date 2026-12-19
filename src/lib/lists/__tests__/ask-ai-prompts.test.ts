/**
 * What the Lists expansion asks ACT AI, and what it refuses to assert.
 *
 * The contextual control seeds the existing composer and stops. These tests
 * cover the part that can go wrong silently: a prompt that states a figure
 * the surface does not have. A seed reading "the stored target is $NaN", or
 * one asserting a weight for a name we do not hold, puts a fabricated number
 * into the conversation and then into whatever comes back.
 */
import { describe, it, expect } from 'vitest'
import { askAiIssue, askAiSeedPrompt, type AskAiFacts } from '../ask-ai-prompts'

const bare: AskAiFacts = { symbol: 'NVDA' }

const full: AskAiFacts = {
  symbol: 'META',
  companyName: 'Meta Platforms, Inc.',
  target: 720,
  upsidePct: 1.1,
  weightPct: 5.3,
  bookName: 'Brightwater Global Equity',
  ideaLabel: 'ADD · Recommendation ready',
  newSinceReview: 2,
}

const MODES = ['overview', 'market', 'research', 'position', 'work'] as const

describe('every lens asks something, about the right security', () => {
  it.each(MODES)('%s names the security and asks a question', mode => {
    const seed = askAiSeedPrompt(mode, full)
    expect(seed).toContain('META')
    expect(seed).toMatch(/\?/)
    expect(seed.length).toBeGreaterThan(40)
  })

  it.each(MODES)('%s pairs the seed with an issue line', mode => {
    // The pane drops a seed that arrives without an issue, so neither may be empty.
    expect(askAiIssue(mode, full)).toContain('META')
    expect(askAiIssue(mode, full).length).toBeGreaterThan(10)
  })

  it('asks a different question in each lens', () => {
    const seeds = MODES.map(m => askAiSeedPrompt(m, full))
    expect(new Set(seeds).size).toBe(MODES.length)
  })
})

describe('a prompt never asserts a figure the surface was not given', () => {
  it.each(MODES)('%s states no number when none was supplied', mode => {
    const seed = askAiSeedPrompt(mode, bare)
    // No currency amounts, no percentages, and above all no NaN or undefined.
    expect(seed).not.toMatch(/\$\s*[\d.]/)
    expect(seed).not.toMatch(/[\d.]+%/)
    expect(seed).not.toMatch(/NaN|undefined|null/)
  })

  it('states the target only when a target exists', () => {
    expect(askAiSeedPrompt('market', full)).toContain('$720.00')
    expect(askAiSeedPrompt('market', bare)).not.toContain('target is')
  })

  it('states the weight only when we hold the name', () => {
    expect(askAiSeedPrompt('position', full)).toContain('5.30%')
    expect(askAiSeedPrompt('position', full)).toContain('Brightwater Global Equity')
    expect(askAiSeedPrompt('position', bare)).not.toMatch(/We hold/)
  })

  it('names the open recommendation only when one is open', () => {
    expect(askAiSeedPrompt('work', full)).toContain('ADD · Recommendation ready')
    expect(askAiSeedPrompt('work', bare)).not.toMatch(/open recommendation is/)
  })

  it('does not claim new items when the count is zero or absent', () => {
    expect(askAiSeedPrompt('overview', { ...full, newSinceReview: 0 }))
      .not.toMatch(/arrived since/)
    expect(askAiSeedPrompt('overview', bare)).not.toMatch(/arrived since/)
    expect(askAiSeedPrompt('overview', { ...full, newSinceReview: 1 }))
      .toMatch(/1 item has arrived since/)
  })
})

describe('the prompts ask, and do not instruct', () => {
  it.each(MODES)('%s does not ask ACT AI to change a record', mode => {
    const seed = askAiSeedPrompt(mode, full).toLowerCase()
    for (const verb of [
      'execute', 'submit the', 'approve', 'place the trade', 'create a recommendation',
      'update the record', 'delete', 'change the target to',
    ]) {
      expect(seed).not.toContain(verb)
    }
  })
})
