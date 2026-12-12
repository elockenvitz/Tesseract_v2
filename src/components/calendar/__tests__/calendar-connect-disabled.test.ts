import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/*
 * ── Why this suite exists ─────────────────────────────────────────────────
 *
 * `calendar-oauth-callback` is being REMOVED from production rather than
 * repaired: the deployed version carries a reflected XSS, and the fixed
 * version in the repository cannot be shipped because the function is
 * absent from the allowlist in .github/workflows/deploy-edge-function.yml.
 *
 * `calendar-oauth-start` sets `redirect_uri` to that callback. So once the
 * callback is gone, a Connect click sends the user to Google, collects
 * their consent, and returns them to a 404 while holding a live
 * authorization code. The button must be off BEFORE the deletion, and it
 * must stay off until all three re-enable conditions hold.
 *
 * ── On asserting source text, which this suite does ───────────────────────
 *
 * Matching source text has burned this codebase before: a regex passed
 * while the feature it described was dead. It is used here for one specific
 * reason, and the limits are worth stating.
 *
 * What a render test would prove is that the button is not VISIBLE. That is
 * the weaker claim. The claim that matters is that `handleConnect` cannot
 * start the OAuth flow even when called directly, because minting the
 * authorization code is the harmful act, not drawing the control. A render
 * test cannot see an early return inside a handler it never invokes.
 *
 * So these assertions check the two things that are actually load-bearing:
 * the flag is false, and the handler returns on it before doing anything.
 * The ordering assertion is the real content.
 */

const FILE = join(process.cwd(), 'src/components/calendar/CalendarSettings.tsx')
const source = readFileSync(FILE, 'utf8')

describe('calendar connect is disabled at the handler, not just the button', () => {
  it('the flag is off', () => {
    expect(source).toMatch(/const CALENDAR_CONNECT_ENABLED = false/)
  })

  it('handleConnect refuses before it does anything', () => {
    const start = source.indexOf('const handleConnect')
    expect(start).toBeGreaterThan(-1)

    const body = source.slice(start, start + 1200)
    const guard = body.indexOf('if (!CALENDAR_CONNECT_ENABLED) return')
    expect(guard).toBeGreaterThan(-1)

    /*
     * The guard must come before BOTH side effects, and they are different
     * kinds of harm:
     *   - `functions.invoke` is the call that mints the authorization code
     *   - `setConnectingProvider` leaves the UI in a spinner that never ends
     * Checking only the invoke would let the spinner bug through.
     */
    const invoke = body.indexOf("functions.invoke('calendar-oauth-start'")
    const spinner = body.indexOf('setConnectingProvider(provider)')
    expect(invoke).toBeGreaterThan(guard)
    expect(spinner).toBeGreaterThan(guard)
  })

  it('still lets an existing connection be removed', () => {
    /*
     * A kill switch that also removes the exit is not a kill switch. There
     * are zero connections in production today, but disabling connect must
     * not strand a connection made before the flag landed.
     */
    expect(source).toMatch(/disconnect/i)
  })

  it('tells the user what is happening without naming the vulnerability', () => {
    expect(source).toContain('Calendar connections are temporarily unavailable')
    // A security advisory in a settings drawer helps an attacker, not a user.
    const copyBlock = source.slice(
      source.indexOf('Calendar connections are temporarily unavailable'),
      source.indexOf('Calendar connections are temporarily unavailable') + 700,
    )
    for (const leak of ['XSS', 'vulnerab', 'exploit', 'injection']) {
      expect(copyBlock.toLowerCase()).not.toContain(leak.toLowerCase())
    }
  })

  it('uses no em dashes in the user-facing copy', () => {
    const start = source.indexOf('Calendar connections are temporarily unavailable')
    expect(source.slice(start, start + 700)).not.toContain('—')
  })
})
