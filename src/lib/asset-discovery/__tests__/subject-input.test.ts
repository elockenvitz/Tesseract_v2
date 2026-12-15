import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  SYMBOL_PATTERN,
  ASSET_TYPES,
  checkSubjectDraft,
  couldBeTicker,
  discoveryOffer,
} from '../subject-input'

/**
 * A real user could not raise a Trade Idea on ANT.
 *
 * ANT is Anthropic, PBC Class A, Nasdaq Global Select, 2026-11-19. It is in
 * neither the production nor the staging universe, and typing it into the
 * asset field rendered nothing at all -- no row, no message, no way forward.
 *
 * These pin the two halves of the fix: what may be registered, and what the
 * dropdown offers when nothing local matched.
 */

const MIGRATION = resolve(
  __dirname,
  '../../../../supabase/migrations/20261215190000_register_research_subject.sql',
)

describe('the client rules are the SERVER rules', () => {
  /*
   * The client validates so a hopeless draft costs no round trip. That is
   * only safe while the two agree: a client stricter than the server refuses
   * work that would have succeeded, and a client looser than the server
   * promises a registration the server then rejects with a raw Postgres
   * error. Read from the migration rather than restated, so a change to one
   * fails here.
   */
  const sql = readFileSync(MIGRATION, 'utf8')

  it('uses the same ticker pattern the function enforces', () => {
    expect(sql).toContain("'^[A-Z0-9][A-Z0-9._-]{0,19}$'")
    expect(SYMBOL_PATTERN.source).toBe('^[A-Z0-9][A-Z0-9._-]{0,19}$')
  })

  it('offers only the asset types the live CHECK allows', () => {
    for (const t of ASSET_TYPES) expect(sql).toContain(`'${t}'`)
  })

  it('matches the function on name length, currency and market code', () => {
    expect(sql).toContain('length(v_name) < 2 OR length(v_name) > 200')
    expect(sql).toContain("'^[A-Z]{3}$'")
    expect(sql).toContain("'^[A-Z0-9]{4}$'")
  })

  it('keeps the rate limit the function states', () => {
    expect(sql).toContain('v_recent >= 10')
  })

  it('never lets a client claim a provider vouched for the row', () => {
    // The server overwrites any identity_source it does not recognise, so a
    // direct RPC call cannot label its own row as provider-verified.
    expect(sql).toContain("v_source NOT IN ('eodhd')")
    expect(sql).toContain("v_source    := 'user_provisional'")
  })

  it('writes no price, sector, industry, country or market cap', () => {
    // A classification nobody supplied is a fabricated fact. The INSERT's
    // column list is the proof.
    const insert = sql.slice(sql.indexOf('INSERT INTO public.assets'), sql.indexOf('ON CONFLICT'))
    for (const col of ['current_price', 'sector', 'industry', 'country', 'market_cap']) {
      expect(insert).not.toContain(col)
    }
  })

  it('is idempotent rather than erroring on a symbol that exists', () => {
    expect(sql).toContain('ON CONFLICT (symbol) DO NOTHING')
  })

  it('is not executable by anon', () => {
    // A new function is born anon-executable in this project. The revoke is
    // the control, and its absence would publish a writer to the world.
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION[\s\S]*FROM anon/)
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION[\s\S]*TO authenticated/)
  })
})

describe('checkSubjectDraft', () => {
  it('accepts ANT, the ticker that started this', () => {
    const r = checkSubjectDraft({ symbol: 'ant', companyName: ' Anthropic, PBC ', exchange: 'NASDAQ' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.draft.symbol).toBe('ANT')
    expect(r.draft.companyName).toBe('Anthropic, PBC')
    expect(r.draft.exchange).toBe('NASDAQ')
  })

  it('returns the NORMALISED draft, so the server stores what was validated', () => {
    const r = checkSubjectDraft({
      symbol: ' brk.b ', companyName: 'Berkshire Hathaway Inc', currency: 'usd', mic: 'xnys',
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.draft).toMatchObject({ symbol: 'BRK.B', currency: 'USD', mic: 'XNYS' })
  })

  it('refuses a free-text question rather than filing it as a ticker', () => {
    expect(checkSubjectDraft({ symbol: 'why is amazon down', companyName: 'Amazon' }))
      .toEqual({ ok: false, reason: 'symbol_invalid' })
  })

  it('refuses an empty ticker and a one-character name', () => {
    expect(checkSubjectDraft({ symbol: '', companyName: 'Anthropic' }).ok).toBe(false)
    expect(checkSubjectDraft({ symbol: 'ANT', companyName: 'A' }))
      .toEqual({ ok: false, reason: 'company_name_invalid' })
  })

  it('refuses a ticker longer than the column allows', () => {
    expect(checkSubjectDraft({ symbol: 'A'.repeat(21), companyName: 'Too Long Inc' }))
      .toEqual({ ok: false, reason: 'symbol_invalid' })
    expect(checkSubjectDraft({ symbol: 'A'.repeat(20), companyName: 'Just Fits Inc' }).ok).toBe(true)
  })

  it('drops an asset_type the live CHECK would reject instead of failing the whole draft', () => {
    // A provider class Tesseract does not model must not block registration.
    // NULL means "not known" in this table, and that is the honest value.
    const r = checkSubjectDraft({ symbol: 'ANT', companyName: 'Anthropic, PBC', assetType: 'common_stock' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.draft.assetType).toBeNull()
  })

  it('refuses a currency that is not three letters', () => {
    expect(checkSubjectDraft({ symbol: 'ANT', companyName: 'Anthropic, PBC', currency: 'DOLLARS' }))
      .toEqual({ ok: false, reason: 'currency_invalid' })
  })

  it('refuses a market code that is not four characters', () => {
    expect(checkSubjectDraft({ symbol: 'ANT', companyName: 'Anthropic, PBC', mic: 'NASDAQ' }))
      .toEqual({ ok: false, reason: 'mic_invalid' })
  })
})

describe('couldBeTicker', () => {
  it('is true for a ticker and false for a sentence', () => {
    expect(couldBeTicker('ANT')).toBe(true)
    expect(couldBeTicker(' ant ')).toBe(true)
    expect(couldBeTicker('BRK.B')).toBe(true)
    expect(couldBeTicker('united health group')).toBe(false)
    expect(couldBeTicker('')).toBe(false)
  })
})

describe('discoveryOffer', () => {
  it('offers to add the ticker when nothing local matched', () => {
    expect(discoveryOffer({ query: 'ANT', localCount: 0, isSearching: false }))
      .toEqual({ kind: 'offer_lookup', symbol: 'ANT' })
  })

  it('offers NOTHING while the local search is still in flight', () => {
    /*
     * The duplicate trap. An empty result mid-request is not an absence, and
     * offering to register a ticker that appears one keystroke later is how a
     * second row for the same security gets made.
     */
    expect(discoveryOffer({ query: 'ANT', localCount: 0, isSearching: true })).toBeNull()
  })

  it('offers nothing when local rows answered', () => {
    expect(discoveryOffer({ query: 'NVDA', localCount: 1, isSearching: false }))
      .toEqual({ kind: 'local_results' })
  })

  it('says so, and offers no registration, for a query that cannot be a ticker', () => {
    expect(discoveryOffer({ query: 'why is amazon down', localCount: 0, isSearching: false }))
      .toEqual({ kind: 'no_match', query: 'why is amazon down' })
  })

  it('offers nothing at all for an empty field', () => {
    expect(discoveryOffer({ query: '', localCount: 0, isSearching: false })).toBeNull()
    expect(discoveryOffer({ query: '   ', localCount: 0, isSearching: false })).toBeNull()
  })
})
