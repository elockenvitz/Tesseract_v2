/**
 * The row the reader was on, across a walk to the Asset Page and back.
 *
 * Behaviour, not source text: each case drives the real functions against a
 * real store and asserts what a reader would see on their return.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  readWorkingContext,
  writeWorkingContext,
  workingContextKey,
} from '../working-context'

const LIST = 'list-9ba7'
const OTHER = 'list-other'

describe('list working context', () => {
  beforeEach(() => sessionStorage.clear())

  it('has nothing to restore before the reader has opened anything', () => {
    expect(readWorkingContext(LIST)).toBeNull()
  })

  it('brings back the security, the field it was opened from and the lens', () => {
    writeWorkingContext(LIST, { assetId: 'nvda', columnId: 'position', mode: 'position' })
    expect(readWorkingContext(LIST)).toEqual({
      assetId: 'nvda', columnId: 'position', mode: 'position',
    })
  })

  it('FORGETS a row the reader deliberately closed', () => {
    writeWorkingContext(LIST, { assetId: 'nvda', mode: 'position' })
    writeWorkingContext(LIST, null)
    // Springing a closed row back open is worse than never restoring one.
    expect(readWorkingContext(LIST)).toBeNull()
    expect(sessionStorage.getItem(workingContextKey(LIST))).toBeNull()
  })

  it('keeps each list to its own row', () => {
    writeWorkingContext(LIST, { assetId: 'nvda', mode: 'position' })
    writeWorkingContext(OTHER, { assetId: 'meta', mode: 'research' })
    expect(readWorkingContext(LIST)?.assetId).toBe('nvda')
    expect(readWorkingContext(OTHER)?.assetId).toBe('meta')
  })

  it('treats a corrupted key as no context rather than throwing', () => {
    sessionStorage.setItem(workingContextKey(LIST), '{not json')
    expect(() => readWorkingContext(LIST)).not.toThrow()
    expect(readWorkingContext(LIST)).toBeNull()
  })

  it('treats an entry with no security as no context', () => {
    // It cannot restore anything, so the caller must see nothing.
    sessionStorage.setItem(workingContextKey(LIST), JSON.stringify({ mode: 'position' }))
    expect(readWorkingContext(LIST)).toBeNull()
  })

  it('survives a store that refuses to be written', () => {
    const real = Storage.prototype.setItem
    Storage.prototype.setItem = () => { throw new Error('QuotaExceededError') }
    try {
      expect(() => writeWorkingContext(LIST, { assetId: 'nvda' })).not.toThrow()
    } finally {
      Storage.prototype.setItem = real
    }
  })
})
