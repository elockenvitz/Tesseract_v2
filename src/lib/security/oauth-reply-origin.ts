/**
 * Who is allowed to tell the app that a calendar OAuth flow finished.
 *
 * The popup is `<project>.supabase.co/functions/v1/calendar-oauth-callback`,
 * so that is the origin its `postMessage` arrives from. `CalendarSettings`
 * used to accept the message from anywhere, which meant any page or iframe
 * holding a handle on the app window could announce a success it had not
 * performed. What that bought an attacker was small -- a react-query
 * invalidation, or a string into `console.error` -- but "small" is not a
 * reason to take messages from strangers, and the check is one comparison.
 *
 * This lives in its own module rather than inside the component so the test
 * can exercise the real predicate. Importing the component would drag in the
 * Supabase client, which needs environment variables at module load.
 */

/** The origin to expect, or null when the project URL is absent or unparseable. */
export function oauthReplyOrigin(supabaseUrl: string | undefined | null): string | null {
  if (!supabaseUrl) return null
  try {
    return new URL(supabaseUrl).origin
  } catch {
    return null
  }
}

/** The two message types the callback sends. Nothing else is one of ours. */
const REPLY_TYPES = new Set(['calendar-oauth-success', 'calendar-oauth-error'])

/**
 * True only for a message that genuinely came from our own callback.
 *
 * Fails CLOSED on a missing expected origin: with no project URL configured
 * there is no origin that could be correct, so no message is trusted. The
 * visible consequence is that the connect button never resolves, which is a
 * misconfiguration that shows itself rather than a check that quietly stops
 * checking.
 */
export function isOauthReply(
  event: Pick<MessageEvent, 'origin' | 'data'>,
  expectedOrigin: string | null,
): boolean {
  if (!expectedOrigin) return false
  if (event.origin !== expectedOrigin) return false
  const type = (event.data as { type?: unknown } | null | undefined)?.type
  return typeof type === 'string' && REPLY_TYPES.has(type)
}
