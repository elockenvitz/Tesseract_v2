import { describe, it, expect } from 'vitest'

/**
 * The reflected XSS in calendar-oauth-callback, and the escaping that closes
 * it.
 *
 * ── Why the logic is duplicated here ─────────────────────────────────────
 *
 * This normally earns a finding from me: a test that re-implements the thing
 * it is testing proves only that the copy works. It is done deliberately and
 * the limitation is real.
 *
 * The subject is a Deno Edge Function. Deno is not installed on this machine,
 * `deno check` only runs in CI, and the vitest suites cannot import a module
 * whose first line is `import "jsr:@supabase/functions-js/edge-runtime.d.ts"`
 * and whose body calls `Deno.serve`. There is no seam to import.
 *
 * So what is pinned here is the ESCAPING RULE, not the function. The two
 * payload-construction lines are copied verbatim from
 * supabase/functions/calendar-oauth-callback/index.ts, and the final test
 * reads that file from disk and asserts the copy still matches it -- so if
 * the function changes and this does not, the suite fails rather than
 * quietly testing an obsolete rule.
 *
 * That last test is what makes the duplication honest instead of decorative.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const FUNCTION_PATH = join(
  process.cwd(),
  'supabase/functions/calendar-oauth-callback/index.ts',
)

// ── Copied verbatim from the function under test ────────────────────────────
function popupHtml(payload: Record<string, string>) {
  const json = JSON.stringify(payload).replace(/</g, '\\u003c')
  return `<html><body><script>window.opener?.postMessage(${json}, '*'); window.close();</script></body></html>`
}

function safeOauthError(raw: string | null) {
  if (!raw) return 'unknown_error'
  return /^[A-Za-z0-9_.-]{1,64}$/.test(raw) ? raw : 'invalid_error_code'
}
// ───────────────────────────────────────────────────────────────────────────

/** Everything between the script tags, which is what a browser would run. */
function scriptBody(html: string) {
  const m = html.match(/<script>([\s\S]*?)<\/script>/)
  return m ? m[1] : ''
}

/**
 * Actually RUN the generated script and report what happened.
 *
 * The first version of these tests grepped the output for the payload text,
 * which was wrong in a way worth recording: after JSON encoding, a payload
 * like `'; fetch(...)` still APPEARS verbatim in the output, because a single
 * quote is not special in JSON and needs no escaping. It appears inside a
 * double-quoted string, where it is inert. A test asserting the text is
 * absent fails on safe output, and -- worse in the other direction -- a test
 * asserting the text is present would pass on dangerous output too.
 *
 * Presence of text is not the property under test. EXECUTION is. So the
 * script is evaluated against a stub `window`, and the question becomes "did
 * anything run that should not have", which is answerable.
 */
function runScript(html: string) {
  const messages: unknown[] = []
  let exploded = false
  const win = {
    opener: { postMessage: (m: unknown) => void messages.push(m) },
    close: () => {},
  }
  // The canary: a payload that breaks out of the string literal would call
  // this. Nothing in the intended script does.
  const pwned = () => {
    exploded = true
  }
  // eslint-disable-next-line no-new-func
  new Function('window', 'pwned', 'fetch', 'alert', 'document', scriptBody(html))(
    win,
    pwned,
    pwned,
    pwned,
    { cookie: 'session=secret' },
  )
  return { messages, exploded }
}

describe('the attack that was live', () => {
  // The deployed code was:
  //   error: '${error}'
  // so a quote plus a semicolon escaped the string and the statement.
  //
  // Note the shape. A naive `'; pwned(); //` leaves the surrounding object
  // literal unterminated and only produces a SyntaxError, which would have
  // made this control pass for the wrong reason -- "nothing ran" because
  // nothing could parse. A real attacker closes the call first. This payload
  // terminates the string, the object and the argument list, runs, and
  // comments out the remainder.
  const QUOTE_BREAKOUT = "'}); pwned(); //"

  it('the OLD interpolation really was exploitable — the control for every test below', () => {
    // Without this, "nothing executed" could just mean the payload was never
    // dangerous. Reproducing the deployed construction and watching it fire
    // is what makes the rest of this suite non-vacuous.
    const vulnerable = `<html><body><script>window.opener.postMessage({ error: '${QUOTE_BREAKOUT}' }, '*');</script></body></html>`
    const { exploded } = runScript(vulnerable)
    expect(exploded).toBe(true)
  })

  it('the quote breakout does not execute once escaped', () => {
    const { messages, exploded } = runScript(popupHtml({ type: 'x', error: QUOTE_BREAKOUT }))
    expect(exploded).toBe(false)
    // And the message still arrives, carrying the payload inertly as DATA.
    expect(messages).toEqual([{ type: 'x', error: QUOTE_BREAKOUT }])
  })

  it('a double-quote breakout does not execute either', () => {
    const { exploded, messages } = runScript(popupHtml({ type: 'x', error: '"; pwned(); //' }))
    expect(exploded).toBe(false)
    expect(messages).toEqual([{ type: 'x', error: '"; pwned(); //' }])
  })

  it('a backslash before the closing quote does not escape the escape', () => {
    // The classic second-order mistake: a trailing backslash can turn the
    // closing quote into a literal if the encoder is hand-rolled.
    const { exploded } = runScript(popupHtml({ type: 'x', error: '\\"; pwned(); //' }))
    expect(exploded).toBe(false)
  })

  it('the </script> breakout is closed, which JSON.stringify alone does NOT close', () => {
    // The HTML parser ends a script block at a literal </script> even inside
    // a JS string, so JSON encoding is not sufficient on its own. This is the
    // escape people leave out.
    const payload = '</script><img src=x onerror=alert(1)>'
    const html = popupHtml({ type: 'x', error: payload })

    // Exactly one script element, and it still contains the whole payload.
    expect(html.match(/<\/script>/g)).toHaveLength(1)
    expect(html).not.toContain('<img')
    expect(html).toContain('\\u003c/script')

    // Prove the naive version WOULD have broken out, so the assertion above
    // is measuring something.
    const naive = `<script>x(${JSON.stringify({ error: payload })})</script>`
    expect(naive.match(/<\/script>/g)).toHaveLength(2)
    expect(naive).toContain('<img')
  })

  it('no raw < survives anywhere in the script body', () => {
    const body = scriptBody(popupHtml({ type: 'x', error: '<<<<>>>>' }))
    expect(body).not.toContain('<')
  })
})

describe('the error code is clamped to the shape a provider actually sends', () => {
  it('passes a real OAuth error code through unchanged', () => {
    expect(safeOauthError('access_denied')).toBe('access_denied')
    expect(safeOauthError('invalid_scope')).toBe('invalid_scope')
  })

  it('replaces anything that is not an error code', () => {
    expect(safeOauthError("'; alert(1); //")).toBe('invalid_error_code')
    expect(safeOauthError('</script>')).toBe('invalid_error_code')
    expect(safeOauthError('a b')).toBe('invalid_error_code')
  })

  it('replaces an over-long value rather than reflecting it', () => {
    expect(safeOauthError('a'.repeat(65))).toBe('invalid_error_code')
    expect(safeOauthError('a'.repeat(64))).toBe('a'.repeat(64))
  })

  it('handles an absent parameter', () => {
    expect(safeOauthError(null)).toBe('unknown_error')
    expect(safeOauthError('')).toBe('unknown_error')
  })
})

describe('the copies above still match the deployed source', () => {
  // Without this, the suite above could keep passing while the function it
  // describes drifted away from it.
  const source = readFileSync(FUNCTION_PATH, 'utf8')

  it('the function still uses both escapes', () => {
    expect(source).toContain("JSON.stringify(payload).replace(/</g, '\\\\u003c')")
  })

  it('the function still guards a null opener', () => {
    expect(source).toContain('window.opener?.postMessage')
  })

  it('the clamping regex here is the one the function uses', () => {
    expect(source).toContain('/^[A-Za-z0-9_.-]{1,64}$/')
  })

  it('NO response interpolates a query parameter into a script any more', () => {
    // Comments stripped first. The file's own documentation QUOTES the
    // vulnerable line, which made the first version of this test fail
    // against the fix it was describing -- a scanner matching documentation
    // rather than code.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/postMessage\(\{[^}]*\$\{/)
    expect(code).not.toMatch(/error: '\$\{/)
    // And the documentation really does still contain it, so the strip above
    // is doing work rather than hiding a live match.
    expect(source).toMatch(/error: '\$\{/)
  })

  it('every popup response goes through the one escaped helper', () => {
    // Four response sites. If a fifth is added inline, this fails.
    const inlineHtmlResponses = source.match(/<html><body><script>/g) ?? []
    expect(inlineHtmlResponses).toHaveLength(1) // only the helper's own
    expect((source.match(/popupReply\(/g) ?? []).length).toBeGreaterThanOrEqual(5)
  })
})
