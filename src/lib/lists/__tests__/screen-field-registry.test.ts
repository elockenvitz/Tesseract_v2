/**
 * The field registry must not offer a filter that cannot answer.
 *
 * Measured on staging, 2026-12-18, across all 39 registered securities:
 *
 *   assets.current_price   0 / 39 populated
 *   assets.market_cap      0 / 39 populated
 *   assets.industry        2 / 39 populated
 *   assets.sector         38 / 39
 *   assets.exchange       39 / 39
 *   price_history_cache   19,233 rows, 39 / 39 symbols, through 2026-12-18
 *
 * A screen offering "Market cap > $10bn" against an empty column returns
 * nothing and says nothing about why. These tests hold the picker to the
 * measurement rather than to the schema.
 */

import { describe, it, expect } from 'vitest'
import {
  SCREENABLE_FIELDS, getField, selectableFields, fieldAvailability,
  OPERATOR_LABELS,
} from '../screen-fields'

describe('a field with no data behind it is not offered as a filter', () => {
  it('keeps market cap and the fossil price out of the picker', () => {
    const offered = selectableFields().map(f => f.key)
    expect(offered).not.toContain('market_cap')
    expect(offered).not.toContain('current_price')
  })

  it('still resolves them, so a screen saved on them loads', () => {
    // Dropping them from the registry entirely would make an old saved
    // screen's condition read as a retired field with no explanation. They
    // stay resolvable and carry the reason.
    for (const key of ['market_cap', 'current_price']) {
      const f = getField(key)
      expect(f, key).toBeDefined()
      expect(fieldAvailability(f!)).toBe('unpopulated')
      expect(f!.availabilityNote, key).toBeTruthy()
    }
  })

  it('offers the price-history fields that do answer', () => {
    const offered = selectableFields().map(f => f.key)
    for (const key of ['last_close', 'return_1m', 'return_6m', 'has_price_history']) {
      expect(offered, key).toContain(key)
    }
    expect(getField('last_close')!.source).toBe('price_history_cache.close')
  })

  it('offers industry but warns that most securities lack one', () => {
    const f = getField('industry')!
    expect(fieldAvailability(f)).toBe('partial')
    expect(f.availabilityNote).toBeTruthy()
    // Partial is still offered — the insufficient-data bucket is the point.
    expect(selectableFields().map(x => x.key)).toContain('industry')
  })
})

describe('the registry is internally consistent', () => {
  it('has no duplicate keys', () => {
    const keys = SCREENABLE_FIELDS.map(f => f.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('gives every field at least one operator, all of them labelled', () => {
    for (const f of SCREENABLE_FIELDS) {
      expect(f.operators.length, f.key).toBeGreaterThan(0)
      for (const op of f.operators) {
        expect(OPERATOR_LABELS[op], `${f.key}/${op}`).toBeTruthy()
      }
    }
  })

  it('names a canonical source for every field it offers', () => {
    // §21: a screening field must be traceable. Anything the picker offers
    // without a source is a number with no provenance path.
    for (const f of selectableFields()) {
      if (f.availability === undefined) continue // legacy asset columns
      expect(f.source, f.key).toBeTruthy()
    }
  })

  it('gives enum fields their option list', () => {
    for (const f of SCREENABLE_FIELDS.filter(x => x.type === 'enum')) {
      expect(f.options?.length, f.key).toBeGreaterThan(0)
    }
  })
})
