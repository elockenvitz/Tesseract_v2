import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isOauthReply, oauthReplyOrigin } from '../oauth-reply-origin'

/**
 * The OAuth state defect in the calendar integration, and the boundary that
 * closes it.
 *
 * ── What is and is NOT proven here ───────────────────────────────────────
 *
 * The substance of the fix is a DATABASE boundary: one RLS policy whose WITH
 * CHECK forces `user_id = auth.uid()`, a grant set that shuts every client
 * role out of the table, and a single-use consume function. None of that can
 * be proven in vitest, and re-implementing it here would prove only that the
 * copy agrees with itself. It is executed for real, as `anon`, as
 * `authenticated` with forged request.jwt.claims and as `service_role`, on a
 * throwaway PostgreSQL 17 cluster:
 *
 *     npm run test:migration-calendar-oauth
 *     npm run test:migration-calendar-oauth -- --inject
 *
 * 26 checks, plus five deliberate weakenings each of which must turn the
 * suite red. That is the evidence for the boundary.
 *
 * What THIS file proves is the two things that live in TypeScript:
 *
 *   1. `isOauthReply`, the real exported predicate, really does refuse a
 *      message from another origin. Behaviour, not source text.
 *   2. The two Edge Functions no longer carry the unsafe construction. Deno
 *      is not installed here and the functions have no importable seam, so
 *      this half is necessarily a source assertion -- and it strips comments
 *      first, because both files DOCUMENT the old vulnerable lines and a
 *      scanner that matches documentation is worse than no scanner.
 */

const FN = (slug: string) =>
  join(process.cwd(), `supabase/functions/${slug}/index.ts`)

const read = (p: string) => readFileSync(p, 'utf8')

/** Source with block and line comments removed. */
const codeOnly = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('isOauthReply: only our own callback may announce a result', () => {
  const ORIGIN = 'https://wfcebeagznzgeuyysbnt.supabase.co'

  it('accepts a success from the callback origin', () => {
    expect(isOauthReply(
      { origin: ORIGIN, data: { type: 'calendar-oauth-success' } }, ORIGIN,
    )).toBe(true)
  })

  it('accepts an error from the callback origin', () => {
    expect(isOauthReply(
      { origin: ORIGIN, data: { type: 'calendar-oauth-error', error: 'access_denied' } },
      ORIGIN,
    )).toBe(true)
  })

  it('REFUSES the same message from anywhere else', () => {
    // The whole point. An attacker page holding window.opener on the app.
    expect(isOauthReply(
      { origin: 'https://evil.example', data: { type: 'calendar-oauth-success' } },
      ORIGIN,
    )).toBe(false)
  })

  it('refuses a look-alike origin', () => {
    // Prefix and suffix tricks: a plain `startsWith` or `includes` check
    // would let both of these through, which is why the predicate compares
    // the whole origin.
    for (const o of [
      'https://wfcebeagznzgeuyysbnt.supabase.co.evil.example',
      'https://evil.wfcebeagznzgeuyysbnt.supabase.co',
      'http://wfcebeagznzgeuyysbnt.supabase.co',
    ]) {
      expect(isOauthReply({ origin: o, data: { type: 'calendar-oauth-success' } }, ORIGIN))
        .toBe(false)
    }
  })

  it('refuses an unrelated message type from the right origin', () => {
    expect(isOauthReply({ origin: ORIGIN, data: { type: 'something-else' } }, ORIGIN))
      .toBe(false)
  })

  it('survives a message with no usable data', () => {
    for (const data of [null, undefined, 'a string', 42, {}, { type: 7 }]) {
      expect(isOauthReply({ origin: ORIGIN, data }, ORIGIN)).toBe(false)
    }
  })

  it('fails CLOSED when no expected origin could be derived', () => {
    expect(isOauthReply({ origin: ORIGIN, data: { type: 'calendar-oauth-success' } }, null))
      .toBe(false)
  })

  it('derives the origin from the project URL, path and all', () => {
    expect(oauthReplyOrigin('https://x.supabase.co/functions/v1/')).toBe('https://x.supabase.co')
    expect(oauthReplyOrigin('https://x.supabase.co')).toBe('https://x.supabase.co')
  })

  it('yields null rather than a guess for a missing or broken project URL', () => {
    expect(oauthReplyOrigin(undefined)).toBeNull()
    expect(oauthReplyOrigin('')).toBeNull()
    expect(oauthReplyOrigin('not a url')).toBeNull()
  })
})

describe('calendar-oauth-callback no longer believes the URL', () => {
  const source = read(FN('calendar-oauth-callback'))
  const code = codeOnly(source)

  it('does not decode a state blob at all', () => {
    expect(code).not.toContain('atob(state)')
    expect(code).not.toMatch(/JSON\.parse\(atob/)
  })

  it('takes no userId from anything the caller sent', () => {
    // The old line was `const { userId, provider } = JSON.parse(atob(state))`.
    expect(code).not.toMatch(/const\s*\{\s*userId/)
  })

  it('asks the database whose flow it is', () => {
    expect(code).toContain("rpc('consume_calendar_oauth_state'")
    expect(code).toContain('state_user_id')
    expect(code).toContain('state_provider')
  })

  it('refuses a state that is not even a uuid before touching the database', () => {
    expect(code).toMatch(/UUID\.test\(state\)/)
    const uuidGate = code.indexOf('UUID.test(state)')
    const client = code.indexOf('createClient(')
    expect(uuidGate).toBeGreaterThan(-1)
    expect(client).toBeGreaterThan(uuidGate)
  })

  it('fails closed with no service-role key rather than building an empty client', () => {
    expect(code).not.toMatch(/SUPABASE_SERVICE_ROLE_KEY'\s*\)\s*\?\?\s*''/)
    expect(code).toContain('server_misconfigured')
  })

  it('fails closed with no OAuth client credentials', () => {
    expect(code).not.toMatch(/GOOGLE_CLIENT_SECRET'\s*\)\s*\|\|\s*''/)
    expect(code).not.toMatch(/MICROSOFT_CLIENT_SECRET'\s*\)\s*\|\|\s*''/)
  })

  it('does not report success for a provider it did not handle', () => {
    expect(code).toContain('unsupported_provider')
  })

  it('the comment strip above is doing real work', () => {
    // Both of the patterns this file asserts are ABSENT from the code are
    // still PRESENT in the documentation, deliberately, so the old defect
    // stays legible. If the strip ever stopped working these tests would
    // start failing against a correct function -- so prove it still strips.
    expect(source).toContain('JSON.parse(atob(state))')
    expect(source).not.toContain('unreachable-sentinel-that-should-not-exist')
  })
})

describe('calendar-oauth-start issues an opaque state', () => {
  const source = read(FN('calendar-oauth-start'))
  const code = codeOnly(source)

  it('no longer base64-encodes a userId into the URL', () => {
    expect(code).not.toContain('btoa(JSON.stringify')
    expect(code).not.toMatch(/btoa\(/)
  })

  it('mints a random id and records it', () => {
    expect(code).toContain('crypto.randomUUID()')
    expect(code).toContain("from('calendar_oauth_states')")
  })

  it('writes the row as the caller, not as service_role', () => {
    // The state's binding to a user comes from an RLS policy comparing
    // user_id to auth.uid(). A service_role client would bypass that policy
    // and the binding would be gone.
    expect(code).not.toContain('SUPABASE_SERVICE_ROLE_KEY')
  })

  it('does not request a returning representation it has no privilege for', () => {
    // There is no SELECT policy on the states table, by design. An
    // `.insert(...).select()` would be refused at runtime.
    expect(code).not.toMatch(/calendar_oauth_states'\)\s*\.insert\([^;]*\)\s*\.select\(/s)
  })

  it('fails closed when the state cannot be recorded', () => {
    expect(code).toContain('Failed to record OAuth state')
  })

  it('the comment strip above is doing real work', () => {
    expect(source).toContain('btoa(JSON.stringify({ userId: user.id, provider }))')
  })
})
