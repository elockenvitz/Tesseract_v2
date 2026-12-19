/**
 * The All Assets screen survives a remount, and does not cross tenants.
 *
 * Behavioural: each test writes through the real store and reads back.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import {
  readAllAssetsScreen, writeAllAssetsScreen, allAssetsScreenKey,
} from '../all-assets-screen-store'
import type { ScreenCriteria } from '../screen-types'

const ORG_A = 'org-aaa'
const ORG_B = 'org-bbb'

const screen = (value: number): ScreenCriteria => ({
  id: 'g-root',
  combinator: 'AND',
  rules: [{ id: 'r-1', field: 'base_upside_pct', op: 'gt', value }],
})

beforeEach(() => sessionStorage.clear())

describe('a screen survives the remount that used to discard it', () => {
  it('reads back what was written', () => {
    writeAllAssetsScreen(ORG_A, screen(5))
    expect(readAllAssetsScreen(ORG_A)).toEqual(screen(5))
  })

  it('returns null when nothing was written', () => {
    expect(readAllAssetsScreen(ORG_A)).toBe(null)
  })

  it('replaces rather than accumulates', () => {
    writeAllAssetsScreen(ORG_A, screen(5))
    writeAllAssetsScreen(ORG_A, screen(20))
    expect(readAllAssetsScreen(ORG_A)?.rules[0]).toMatchObject({ value: 20 })
  })
})

describe('one tenant’s thresholds do not reach another tenant’s rows', () => {
  it('keeps organisations apart', () => {
    writeAllAssetsScreen(ORG_A, screen(5))
    expect(readAllAssetsScreen(ORG_B)).toBe(null)
  })

  it('puts the organisation in the key', () => {
    expect(allAssetsScreenKey(ORG_A)).not.toBe(allAssetsScreenKey(ORG_B))
    expect(allAssetsScreenKey(ORG_A)).toContain(ORG_A)
  })

  it('treats "no organisation" as its own scope, not as a wildcard', () => {
    writeAllAssetsScreen(null, screen(5))
    expect(readAllAssetsScreen(ORG_A)).toBe(null)
    expect(readAllAssetsScreen(null)).toEqual(screen(5))
  })
})

describe('clearing is clearing', () => {
  it('removes the entry when given null', () => {
    writeAllAssetsScreen(ORG_A, screen(5))
    writeAllAssetsScreen(ORG_A, null)
    expect(readAllAssetsScreen(ORG_A)).toBe(null)
  })

  it('treats an empty rule set as no screen', () => {
    // Storing it would restore a "screen" selecting everything, which is
    // indistinguishable from no screen but renders a panel claiming to be
    // active.
    writeAllAssetsScreen(ORG_A, screen(5))
    writeAllAssetsScreen(ORG_A, { id: 'g', combinator: 'AND', rules: [] })
    expect(readAllAssetsScreen(ORG_A)).toBe(null)
  })
})

describe('a malformed entry shows every security, not an arbitrary subset', () => {
  const bad = ['null', '{}', '"nope"', '[]', '{"id":"g"}', '{"id":"g","combinator":"XOR","rules":[]}', 'not json at all']

  for (const raw of bad) {
    it(`rejects ${raw}`, () => {
      sessionStorage.setItem(allAssetsScreenKey(ORG_A), raw)
      expect(readAllAssetsScreen(ORG_A)).toBe(null)
    })
  }

  it('accepts a well-formed entry, so the rejection is not blanket', () => {
    sessionStorage.setItem(allAssetsScreenKey(ORG_A), JSON.stringify(screen(5)))
    expect(readAllAssetsScreen(ORG_A)).toEqual(screen(5))
  })
})
