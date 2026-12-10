/**
 * The message from whatever was thrown, without throwing.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * `catch (error) { ... error.message ... }` types `error` as `unknown`, which
 * the Deno check reports as TS18046. That diagnostic is not pedantry here: a
 * `catch` block is the last line of defence, and `error.message` is only safe
 * when the thrown value is an object.
 *
 * It frequently is not. `throw 'some string'` reaches the block as a string,
 * where `.message` is `undefined` -- so the handler returns `{"error": null}`
 * and the real cause is lost. Worse, a rejected promise carrying `null` or
 * `undefined` makes `error.message` throw TypeError INSIDE the catch block,
 * which no further handler catches: the request dies as an unhandled rejection
 * and the caller gets a 500 with no body and nothing useful in the log. The
 * one place the cause is guaranteed to be known is the one place it can be
 * destroyed.
 *
 * ── Why a shared module ───────────────────────────────────────────────────
 *
 * `_shared/verified-user.ts` already had a private `messageOf`, written for
 * the same reason. A second private copy in each function that needs one is
 * how four slightly different versions come to exist, three of which have the
 * null case wrong. This is that function, exported once.
 */

/**
 * @param error Whatever `catch` caught, or a PostgrestError, or anything.
 * @returns A non-empty string, always. Never throws.
 */
export function errorMessage(error: unknown): string {
  if (error === null || error === undefined) return 'unknown error'
  if (typeof error === 'string') return error.length > 0 ? error : 'unknown error'
  if (error instanceof Error) {
    return error.message.length > 0 ? error.message : error.name || 'unknown error'
  }
  // PostgrestError and anything else object-shaped carrying a message. Checked
  // for being a string rather than coerced: `String({})` is "[object Object]",
  // which is worse than admitting we do not know.
  const m = (error as { message?: unknown }).message
  if (typeof m === 'string' && m.length > 0) return m
  // A number, a boolean, a symbol-free object with no message. `String()` is
  // safe on all of them and is more informative than a constant.
  try {
    const s = String(error)
    return s.length > 0 && s !== '[object Object]' ? s : 'unknown error'
  } catch {
    // An object whose toString throws. Rare, and exactly the case that must
    // not take the catch block down with it.
    return 'unknown error'
  }
}
