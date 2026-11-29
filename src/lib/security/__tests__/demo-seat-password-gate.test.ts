import { describe, it, expect } from 'vitest'
import {
  MIN_SEAT_PASSWORD_LENGTH,
  isSeatPasswordAcceptable,
} from '../../../../supabase/functions/seed-pilot-data/demo-org'

/**
 * The demo seats are real auth users on the production project, reachable
 * from the public sign-in page.
 *
 * Measured 2026-11-29: createUser was called with no `password` field at
 * all. The three seats were created with email_confirm true and then could
 * not be signed into by anybody -- a passwordless Supabase user has no
 * password to present, and the only recovery routes are email based. The
 * addresses are @demo.tesseract.app, which receives no mail. So the demo
 * organization was unusable for the one thing it exists for, and the
 * failure was silent: the seeder reported success.
 *
 * The gate therefore has to fail CLOSED, and the env read is injected so
 * these are assertions about behaviour rather than about source text.
 */
describe('the demo seat password gate', () => {
  const env = (v: Record<string, string>) => (n: string) => v[n]

  it('refuses when the secret is unset, rather than creating passwordless seats', () => {
    expect(isSeatPasswordAcceptable(env({}))).toBe(false)
  })

  it('refuses an empty secret, which is how an unset dashboard field reads', () => {
    expect(isSeatPasswordAcceptable(env({ DEMO_SEAT_PASSWORD: '' }))).toBe(false)
  })

  it('refuses a short secret, since these accounts are publicly reachable', () => {
    expect(isSeatPasswordAcceptable(env({ DEMO_SEAT_PASSWORD: 'demo1234' }))).toBe(false)
  })

  it(`refuses one character under the ${MIN_SEAT_PASSWORD_LENGTH} minimum`, () => {
    const justShort = 'x'.repeat(MIN_SEAT_PASSWORD_LENGTH - 1)
    expect(isSeatPasswordAcceptable(env({ DEMO_SEAT_PASSWORD: justShort }))).toBe(false)
  })

  it('accepts exactly the minimum, so the boundary is not off by one', () => {
    const atMinimum = 'x'.repeat(MIN_SEAT_PASSWORD_LENGTH)
    expect(isSeatPasswordAcceptable(env({ DEMO_SEAT_PASSWORD: atMinimum }))).toBe(true)
  })

  it('accepts a long secret', () => {
    expect(isSeatPasswordAcceptable(env({ DEMO_SEAT_PASSWORD: 'x'.repeat(40) }))).toBe(true)
  })

  it('reads only DEMO_SEAT_PASSWORD, so a neighbouring secret cannot satisfy it', () => {
    const asked: string[] = []
    isSeatPasswordAcceptable((n) => {
      asked.push(n)
      return 'x'.repeat(40)
    })
    expect(asked).toEqual(['DEMO_SEAT_PASSWORD'])
  })

  it('is long enough to matter: the minimum is at least 16', () => {
    // Guards the constant itself. Lowering it to 8 would make the gate
    // pass for a guessable password on a production-reachable account.
    expect(MIN_SEAT_PASSWORD_LENGTH).toBeGreaterThanOrEqual(16)
  })
})
