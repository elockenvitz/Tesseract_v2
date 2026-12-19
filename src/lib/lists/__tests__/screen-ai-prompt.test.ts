/**
 * What the model is told, and how its answer is read back.
 *
 * These are the two places a fabricated screen could enter: a prompt that
 * offers fields the engine cannot evaluate, and a parser that accepts a
 * result the model was never supposed to produce.
 */

import { describe, it, expect } from 'vitest'
import {
  fieldCatalogue, describeCriteria, screenPrompt, parseScreenReply, SCREEN_FENCE,
} from '../screen-ai-prompt'
import { SCREENABLE_FIELDS, fieldAvailability } from '../screen-fields'
import type { ScreenCriteria } from '../screen-types'

const criteria: ScreenCriteria = {
  id: 'g-root',
  combinator: 'AND',
  rules: [{ id: 'r-1', field: 'base_upside_pct', op: 'gt', value: 5 }],
}

describe('the catalogue offers only fields the engine can evaluate', () => {
  it('omits every unpopulated field', () => {
    const unpopulated = SCREENABLE_FIELDS.filter(f => fieldAvailability(f) === 'unpopulated')
    expect(unpopulated.length).toBeGreaterThan(0) // or this test proves nothing
    const cat = fieldCatalogue()
    for (const f of unpopulated) {
      expect(cat).not.toContain(`- ${f.key}:`)
    }
  })

  it('includes the fields that do evaluate', () => {
    const cat = fieldCatalogue()
    expect(cat).toContain('- last_close:')
    expect(cat).toContain('- base_upside_pct:')
  })

  it('names each field’s operators, so an unsupported one is avoidable', () => {
    expect(fieldCatalogue()).toMatch(/- last_close:[^\n]*ops: [^\n]*gt/)
  })

  it('marks a partially covered field as partial', () => {
    expect(fieldCatalogue()).toMatch(/- return_1m:[^\n]*\(partial coverage\)/)
  })
})

describe('the prompt forbids the model from deciding anything', () => {
  const p = screenPrompt({ request: 'cheap healthcare', criteria: null, requestId: 'req-1', revision: 0 })

  it('tells it not to name securities or counts', () => {
    expect(p).toMatch(/Never name tickers or/)
    expect(p).toMatch(/claim a result count/)
  })

  it('tells it to disclose what it cannot express rather than substitute', () => {
    expect(p).toMatch(/do NOT substitute a/)
    expect(p).toMatch(/which part you could not/)
  })

  it('carries the request id and revision for the staleness check', () => {
    expect(p).toContain('req-1')
  })
})

describe('a refinement is told to change only what was asked', () => {
  it('says so, and shows the rule ids it may refer to', () => {
    const p = screenPrompt({ request: 'drop the floor', criteria, requestId: 'req-2', revision: 3 })
    expect(p).toMatch(/This is a REFINEMENT/)
    expect(p).toMatch(/leave every other condition alone/)
    expect(p).toContain('r-1')
  })

  it('does not call a first screen a refinement', () => {
    const p = screenPrompt({ request: 'anything', criteria: null, requestId: 'r', revision: 0 })
    expect(p).toMatch(/This is a NEW screen/)
    expect(p).not.toMatch(/This is a REFINEMENT/)
  })

  it('describes an absent screen as everything in scope, not as nothing', () => {
    expect(describeCriteria(null)).toContain('every security is in scope')
  })
})

describe('reading the answer back', () => {
  const block = (o: unknown) => '```' + SCREEN_FENCE + '\n' + JSON.stringify(o) + '\n```'

  it('separates the prose from the block', () => {
    const r = parseScreenReply('Here is a screen.\n' + block({ changes: [] }))
    expect(r.prose).toBe('Here is a screen.')
    expect(r.raw).toEqual({ changes: [] })
  })

  it('takes the LAST block when the model corrected itself', () => {
    const r = parseScreenReply(block({ changes: ['first'] }) + '\nActually:\n' + block({ changes: ['second'] }))
    expect(r.raw).toEqual({ changes: ['second'] })
  })

  it('accepts a bare or json-labelled fence', () => {
    expect(parseScreenReply('x\n```json\n{"changes":[]}\n```').raw).toEqual({ changes: [] })
    expect(parseScreenReply('x\n```\n{"changes":[]}\n```').raw).toEqual({ changes: [] })
  })

  it('reports prose with no block, keeping the prose', () => {
    const r = parseScreenReply('I cannot express a price-to-earnings filter: there is no such field.')
    expect(r.problem).toBe('no-block')
    expect(r.raw).toBe(null)
    expect(r.prose).toContain('price-to-earnings')
  })

  it('reports an unreadable block, keeping the prose', () => {
    const r = parseScreenReply('Here you go.\n```' + SCREEN_FENCE + '\n{not json\n```')
    expect(r.problem).toBe('unparseable')
    expect(r.raw).toBe(null)
    expect(r.prose).toBe('Here you go.')
  })

  it('rejects a block that is not an object', () => {
    expect(parseScreenReply('x\n```json\n"a string"\n```').raw).toBe(null)
    expect(parseScreenReply('x\n```json\n42\n```').raw).toBe(null)
  })
})
