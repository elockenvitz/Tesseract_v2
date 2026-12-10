/**
 * The two Edge-function helpers that exist because `deno check` found real
 * crash and data-integrity paths, driven directly rather than asserted
 * against source text.
 *
 * ── What was actually wrong ───────────────────────────────────────────────
 *
 * `errorMessage` replaces `catch (error) { ... error.message ... }` in
 * `fetch-stock-prices` and `workflow-automation`. Reading `.message` off a
 * null or undefined throw raises TypeError INSIDE the catch block, which no
 * further handler catches: the request dies as an unhandled rejection and the
 * caller gets a 500 with no body. `workflow-automation` even had
 * `error.message || "Unknown error occurred"`, which looks like it covers the
 * case and does not -- the property read throws before `||` is evaluated.
 *
 * `parseOAuthTokens` replaces `tokens = await tokenResponse.json()` in
 * `calendar-oauth-callback`. A 2xx response whose body is the wrong shape gave
 * `access_token === undefined`, which was written into
 * `calendar_connections.access_token` as a credential while the popup reported
 * SUCCESS.
 *
 * Both are imported and called. No regex, no comment stripping -- these
 * modules import nothing, which is why they are modules.
 */
import { describe, it, expect } from 'vitest'

import { errorMessage } from '../../../../supabase/functions/_shared/error-message.ts'
import { parseOAuthTokens } from '../../../../supabase/functions/calendar-oauth-callback/tokens.ts'

describe('errorMessage: a catch block must never be the thing that crashes', () => {
  it('does not throw on the values that used to kill the catch block', () => {
    // These two are the whole point. Before this helper, each of them made
    // `error.message` raise TypeError inside the handler's catch.
    expect(() => errorMessage(null)).not.toThrow()
    expect(() => errorMessage(undefined)).not.toThrow()
    expect(errorMessage(null)).toBe('unknown error')
    expect(errorMessage(undefined)).toBe('unknown error')
  })

  it('returns an Error message unchanged', () => {
    expect(errorMessage(new Error('token exchange failed'))).toBe('token exchange failed')
  })

  it('falls back to the error NAME when an Error has an empty message', () => {
    const e = new TypeError('')
    expect(errorMessage(e)).toBe('TypeError')
  })

  it('passes a thrown string through, which is where the cause used to be lost', () => {
    // `throw 'rate limited'` reached the old code as a string, where
    // `.message` is undefined -- so the handler answered {"error": null} and
    // the real reason never left the function.
    expect(errorMessage('rate limited')).toBe('rate limited')
  })

  it('reads .message off a PostgrestError-shaped object', () => {
    expect(errorMessage({ message: 'duplicate key value', code: '23505' }))
      .toBe('duplicate key value')
  })

  it('refuses "[object Object]", which is worse than admitting ignorance', () => {
    expect(errorMessage({})).toBe('unknown error')
    expect(errorMessage({ code: '23505' })).toBe('unknown error')
  })

  it('ignores a non-string message rather than coercing it', () => {
    expect(errorMessage({ message: 42 })).toBe('unknown error')
    expect(errorMessage({ message: null })).toBe('unknown error')
    expect(errorMessage({ message: { nested: 'thing' } })).toBe('unknown error')
  })

  it('handles primitives that are neither string nor Error', () => {
    expect(errorMessage(404)).toBe('404')
    expect(errorMessage(false)).toBe('false')
  })

  it('survives an object whose toString throws', () => {
    const hostile = { toString() { throw new Error('nope') } }
    expect(() => errorMessage(hostile)).not.toThrow()
    expect(errorMessage(hostile)).toBe('unknown error')
  })

  it('never returns an empty string, for any input', () => {
    const inputs: unknown[] = [
      null, undefined, '', 0, false, NaN, {}, [], { message: '' },
      new Error(''), Symbol('x'), () => {},
    ]
    for (const input of inputs) {
      const out = errorMessage(input)
      expect(typeof out).toBe('string')
      expect(out.length).toBeGreaterThan(0)
    }
  })
})

describe('parseOAuthTokens: an unusable token must not be stored as a credential', () => {
  it('accepts a well-formed Google response', () => {
    expect(parseOAuthTokens({
      access_token: 'ya29.a0Ae',
      refresh_token: '1//04x',
      expires_in: 3599,
      scope: 'https://www.googleapis.com/auth/calendar.readonly',
      token_type: 'Bearer',
    })).toEqual({ access_token: 'ya29.a0Ae', refresh_token: '1//04x', expires_in: 3599 })
  })

  it('accepts a response with no refresh token, which Google sends on re-consent', () => {
    expect(parseOAuthTokens({ access_token: 'ya29.x', expires_in: 3599 }))
      .toEqual({ access_token: 'ya29.x', refresh_token: undefined, expires_in: 3599 })
  })

  it('accepts a response with no expiry at all', () => {
    expect(parseOAuthTokens({ access_token: 'ya29.x' }))
      .toEqual({ access_token: 'ya29.x', refresh_token: undefined, expires_in: undefined })
  })

  // ── The cases that used to be written to the database ───────────────────

  it('REFUSES a 200 body with no access_token', () => {
    // The exact failure: `{"error":"invalid_grant"}` arriving with a 200, or a
    // renamed field. The old code stored `undefined` as the access token.
    expect(parseOAuthTokens({ error: 'invalid_grant' })).toBeNull()
    expect(parseOAuthTokens({ expires_in: 3599 })).toBeNull()
  })

  it('REFUSES an empty access_token, which is as unusable as a missing one', () => {
    expect(parseOAuthTokens({ access_token: '' })).toBeNull()
  })

  it('REFUSES a non-string access_token', () => {
    expect(parseOAuthTokens({ access_token: 12345 })).toBeNull()
    expect(parseOAuthTokens({ access_token: null })).toBeNull()
    expect(parseOAuthTokens({ access_token: true })).toBeNull()
    expect(parseOAuthTokens({ access_token: { value: 'x' } })).toBeNull()
  })

  it('REFUSES a body that is not an object', () => {
    expect(parseOAuthTokens(null)).toBeNull()
    expect(parseOAuthTokens(undefined)).toBeNull()
    expect(parseOAuthTokens('')).toBeNull()
    expect(parseOAuthTokens('an HTML error page')).toBeNull()
    expect(parseOAuthTokens(0)).toBeNull()
  })

  it('never throws, whatever the provider returns', () => {
    const bodies: unknown[] = [
      null, undefined, '', 'text', 0, NaN, true, [], {},
      { access_token: Symbol('x') }, Object.create(null),
    ]
    for (const body of bodies) {
      expect(() => parseOAuthTokens(body)).not.toThrow()
    }
  })

  // ── Optional fields are dropped, never coerced ──────────────────────────

  it('drops a non-numeric expires_in rather than coercing it', () => {
    // `Date.now() + '3600' * 1000` is not an error, it is a wrong expiry --
    // and a token expiry nobody can explain is worse than no expiry, because
    // the refresh path trusts it.
    expect(parseOAuthTokens({ access_token: 'x', expires_in: '3600' })?.expires_in)
      .toBeUndefined()
    expect(parseOAuthTokens({ access_token: 'x', expires_in: null })?.expires_in)
      .toBeUndefined()
  })

  it('drops a zero, negative or non-finite expires_in', () => {
    for (const bad of [0, -1, Infinity, NaN]) {
      expect(parseOAuthTokens({ access_token: 'x', expires_in: bad })?.expires_in)
        .toBeUndefined()
    }
  })

  it('drops an empty or non-string refresh_token', () => {
    expect(parseOAuthTokens({ access_token: 'x', refresh_token: '' })?.refresh_token)
      .toBeUndefined()
    expect(parseOAuthTokens({ access_token: 'x', refresh_token: 42 })?.refresh_token)
      .toBeUndefined()
  })

  it('returns only the three known fields, so a provider cannot smuggle columns in', () => {
    // The result is spread into a database upsert. If this passed the body
    // through, a provider field named like a column would reach the insert.
    const out = parseOAuthTokens({
      access_token: 'x',
      is_active: false,
      user_id: 'someone-else',
      id_token: 'eyJ',
    })
    expect(Object.keys(out ?? {}).sort()).toEqual(['access_token', 'expires_in', 'refresh_token'])
  })
})
