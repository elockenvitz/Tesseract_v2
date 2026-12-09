/**
 * The Deno output parser, against output Deno actually produced.
 *
 * ── Why the fixtures are copied from a CI log, ANSI and all ───────────────
 *
 * A parser tested against a fixture the test author invented tests the
 * author's idea of the format. The blocks below are pasted from the
 * `Edge functions (Deno)` job on run 48340518191, escape codes included,
 * because the escape codes are the part most likely to break the regexes and
 * the part a hand-written fixture would leave out.
 *
 * ── What is actually at stake ─────────────────────────────────────────────
 *
 * If this parser silently drops a diagnostic, the Edge gate's baseline
 * shrinks to whatever it can read, and everything it cannot read becomes
 * permanently invisible. That is the vacuous-gate failure mode this repo
 * keeps rediscovering, so the parser is required to REPORT what it cannot
 * place rather than skip it, and those cases are tested too.
 */
import { describe, it, expect } from 'vitest'
import { parseDenoDiagnostics, toRepoRelative } from '../lib/deno-diagnostics.mjs'
import { fingerprint, compareToBaseline, nextBaseline, tally } from '../lib/ts-diagnostics.mjs'

const E = '\u001b'

/** Verbatim from CI, including colour codes. */
const REAL_OUTPUT = [
  `${E}[0m${E}[1mTS2339 ${E}[0m[ERROR]: Property 'length' does not exist on type 'never'.`,
  `  if (!items || items.length === 0) {`,
  `${E}[0m${E}[31m                      ~~~~~~${E}[0m`,
  `    at ${E}[0m${E}[36mfile:///home/runner/work/Tesseract_v2/Tesseract_v2/supabase/functions/auto-archive/index.ts${E}[0m:${E}[0m${E}[33m198${E}[0m:${E}[0m${E}[33m23${E}[0m`,
  ``,
  `${E}[0m${E}[1mTS2345 ${E}[0m[ERROR]: Argument of type '{ visibility_tier: string; archived_at: string; updated_at: string; }' is not assignable to parameter of type 'never'.`,
  `    .update({`,
  `${E}[0m${E}[31m            ^${E}[0m`,
  `    at ${E}[0m${E}[36mfile:///home/runner/work/Tesseract_v2/Tesseract_v2/supabase/functions/auto-archive/index.ts${E}[0m:${E}[0m${E}[33m207${E}[0m:${E}[0m${E}[33m13${E}[0m`,
  `${E}[0m${E}[1mTS7006 ${E}[0m[ERROR]: Parameter 't' implicitly has an 'any' type.`,
  `      items.map((t) => t.id)`,
  `    at ${E}[0m${E}[36mfile:///home/runner/work/Tesseract_v2/Tesseract_v2/supabase/functions/auto-archive/index.ts${E}[0m:${E}[0m${E}[33m214${E}[0m:${E}[0m${E}[33m18${E}[0m`,
  ``,
  `Found 3 errors.`,
].join('\n')

describe('parsing what Deno really printed', () => {
  const { diagnostics, unplaceable, reportedTotal } = parseDenoDiagnostics(REAL_OUTPUT)

  it('finds every diagnostic', () => {
    expect(diagnostics).toHaveLength(3)
    expect(unplaceable).toHaveLength(0)
  })

  it('agrees with Deno own count, which is the cross-check', () => {
    expect(reportedTotal).toBe(3)
    expect(reportedTotal).toBe(diagnostics.length)
  })

  it('strips the colour codes out of the code and the message', () => {
    expect(diagnostics[0].code).toBe('TS2339')
    expect(diagnostics[0].message).toBe(
      "Property 'length' does not exist on type 'never'.",
    )
    expect(diagnostics[0].message).not.toContain(E)
  })

  it('keeps a message that contains braces and semicolons intact', () => {
    expect(diagnostics[1].message).toContain('visibility_tier: string;')
    expect(diagnostics[1].code).toBe('TS2345')
  })

  it('reads the line and column off the `at` line, not the code frame', () => {
    expect(diagnostics.map(d => [d.line, d.column])).toEqual([
      [198, 23],
      [207, 13],
      [214, 18],
    ])
  })
})

describe('a nested related diagnostic is NOT a diagnostic', () => {
  /*
   * Deno prints related sub-diagnostics under their parent, indented, and
   * excludes them from `Found N errors.`. Counting them put this parser two
   * ahead of the tool on the real 53-error log. The count cross-check caught
   * it; these tests keep it caught.
   */
  const withNested = [
    `TS2488 [ERROR]: Type 'never' must have a '[Symbol.iterator]()' method that returns an iterator.`,
    `  for (const item of items) {`,
    `    at file:///x/supabase/functions/auto-archive/index.ts:222:22`,
    ``,
    `TS2773 [ERROR]:     Did you forget to use 'await'?`,
    `      for (const item of items) {`,
    `        at file:///x/supabase/functions/auto-archive/index.ts:222:22`,
    `Found 1 error.`,
  ].join('\n')

  const { diagnostics, nested, reportedTotal } = parseDenoDiagnostics(withNested)

  it('counts the parent only, matching Deno own total', () => {
    expect(diagnostics).toHaveLength(1)
    expect(reportedTotal).toBe(1)
    expect(diagnostics[0].code).toBe('TS2488')
  })

  it('keeps the nested one rather than discarding it, since it is the useful half', () => {
    expect(nested).toHaveLength(1)
    expect(nested[0].code).toBe('TS2773')
    expect(nested[0].message).toContain('await')
  })

  it('does not let the nested block steal the parent location', () => {
    expect(diagnostics[0].line).toBe(222)
    expect(diagnostics[0].file).toBe('supabase/functions/auto-archive/index.ts')
  })

  it('a message separated by ONE space is top-level, not nested', () => {
    const r = parseDenoDiagnostics(
      [
        `TS2773 [ERROR]: Did you forget to use 'await'?`,
        `    at file:///x/supabase/functions/a/index.ts:1:1`,
        `Found 1 error.`,
      ].join('\n'),
    )
    expect(r.diagnostics).toHaveLength(1)
    expect(r.nested).toHaveLength(0)
  })
})

describe('colour codes, in both forms this parser is fed', () => {
  const body = [
    `TS2339 [ERROR]: Property 'length' does not exist on type 'never'.`,
    `    at file:///x/supabase/functions/a/index.ts:1:2`,
    `Found 1 error.`,
  ].join('\n')

  it('reads a real terminal escape', () => {
    const coloured = `${E}[0m${E}[1mTS2339 ${E}[0m[ERROR]: Property 'length' does not exist on type 'never'.\n    at ${E}[36mfile:///x/supabase/functions/a/index.ts${E}[0m:1:2\nFound 1 error.`
    expect(parseDenoDiagnostics(coloured).diagnostics).toHaveLength(1)
  })

  it('reads the caret-bracket form an ARCHIVED GitHub log contains', () => {
    // Two literal characters, caret and bracket, standing in for ESC. The
    // baseline for this lane was generated from a log in this form, and the
    // parser read ZERO from it until this was handled.
    const archived = `^[[0m^[[1mTS2339 ^[[0m[ERROR]: Property 'length' does not exist on type 'never'.\n    at ^[[36mfile:///x/supabase/functions/a/index.ts^[[0m:^[[33m1^[[0m:^[[33m2^[[0m\nFound 1 error.`
    const r = parseDenoDiagnostics(archived)
    expect(r.diagnostics).toHaveLength(1)
    expect(r.diagnostics[0].line).toBe(1)
    expect(r.diagnostics[0].column).toBe(2)
  })

  it('gives the same result from all three forms', () => {
    const plain = parseDenoDiagnostics(body).diagnostics.map(fingerprint)
    const coloured = parseDenoDiagnostics(
      `${E}[1mTS2339 ${E}[0m[ERROR]: Property 'length' does not exist on type 'never'.\n    at ${E}[36mfile:///x/supabase/functions/a/index.ts${E}[0m:1:2\nFound 1 error.`,
    ).diagnostics.map(fingerprint)
    expect(coloured).toEqual(plain)
  })
})

describe('the absolute path, which is the thing that would break silently', () => {
  it('cuts the CI path down to repo-relative', () => {
    expect(
      toRepoRelative(
        'file:///home/runner/work/Tesseract_v2/Tesseract_v2/supabase/functions/auto-archive/index.ts',
      ),
    ).toBe('supabase/functions/auto-archive/index.ts')
  })

  it('produces the SAME path from a Windows laptop checkout', () => {
    const ci =
      '/home/runner/work/Tesseract_v2/Tesseract_v2/supabase/functions/ai-chat/index.ts'
    const laptop = 'C:\\dev\\_wt-cta\\supabase\\functions\\ai-chat\\index.ts'
    expect(toRepoRelative(laptop)).toBe(toRepoRelative(ci))
  })

  it('returns null rather than guessing when the marker is absent', () => {
    expect(toRepoRelative('/some/other/place/index.ts')).toBeNull()
  })
})

describe('a fingerprint must not depend on where the checkout lives', () => {
  /*
   * The whole gate rests on this. If the fingerprint carried the absolute
   * path, every diagnostic would read as NEW the first time the lane ran on a
   * different machine, the baseline would be rewritten, and the gate would
   * quietly stop comparing anything.
   */
  const ciOut = REAL_OUTPUT
  const laptopOut = REAL_OUTPUT.replaceAll(
    'file:///home/runner/work/Tesseract_v2/Tesseract_v2/supabase/functions',
    'file:///C:/dev/_wt-cta/supabase/functions',
  )

  it('gives byte-identical fingerprints from CI and from a laptop', () => {
    const a = parseDenoDiagnostics(ciOut).diagnostics.map(fingerprint)
    const b = parseDenoDiagnostics(laptopOut).diagnostics.map(fingerprint)
    expect(b).toEqual(a)
  })

  it('so a laptop run reports NO new diagnostics against a CI baseline', () => {
    const ci = parseDenoDiagnostics(ciOut).diagnostics
    const laptop = parseDenoDiagnostics(laptopOut).diagnostics
    const { baseline } = nextBaseline(ci)
    const verdict = compareToBaseline(laptop, baseline)
    expect(verdict.added).toEqual([])
    expect(verdict.removed).toEqual([])
  })
})

describe('a diagnostic it cannot place is REPORTED, never dropped', () => {
  it('reports one whose path has no supabase/functions in it', () => {
    const out = [
      `TS2339 [ERROR]: Property 'x' does not exist on type 'never'.`,
      `    at file:///home/runner/work/other/elsewhere/index.ts:1:1`,
      `Found 1 error.`,
    ].join('\n')

    const { diagnostics, unplaceable } = parseDenoDiagnostics(out)
    expect(diagnostics).toHaveLength(0)
    expect(unplaceable).toHaveLength(1)
    expect(unplaceable[0].rawPath).toContain('elsewhere')
  })

  it('reports one that never got an `at` line at all', () => {
    const out = [
      `TS2339 [ERROR]: Property 'x' does not exist on type 'never'.`,
      `  some code`,
      `Found 1 error.`,
    ].join('\n')

    const { diagnostics, unplaceable } = parseDenoDiagnostics(out)
    expect(diagnostics).toHaveLength(0)
    expect(unplaceable).toHaveLength(1)
    expect(unplaceable[0].code).toBe('TS2339')
  })

  it('does not let an unplaced one steal the next one location', () => {
    const out = [
      `TS1111 [ERROR]: first, no location follows`,
      `TS2222 [ERROR]: second, this one has a location`,
      `    at file:///x/supabase/functions/a/index.ts:5:6`,
      `Found 2 errors.`,
    ].join('\n')

    const { diagnostics, unplaceable } = parseDenoDiagnostics(out)
    expect(unplaceable.map(u => u.code)).toEqual(['TS1111'])
    expect(diagnostics).toHaveLength(1)
    expect(diagnostics[0].code).toBe('TS2222')
    expect(diagnostics[0].line).toBe(5)
  })
})

describe('the aggregate-ceiling hole, demonstrated on Deno output', () => {
  /*
   * This is the reason the lane changed. Same total, different error: a
   * ceiling passes it, the baseline does not.
   */
  const before = [
    `TS2339 [ERROR]: Property 'length' does not exist on type 'never'.`,
    `    at file:///x/supabase/functions/auto-archive/index.ts:198:23`,
    `TS7006 [ERROR]: Parameter 't' implicitly has an 'any' type.`,
    `    at file:///x/supabase/functions/auto-archive/index.ts:214:18`,
    `Found 2 errors.`,
  ].join('\n')

  // One existing error fixed, one brand new one added somewhere else.
  const after = [
    `TS2339 [ERROR]: Property 'length' does not exist on type 'never'.`,
    `    at file:///x/supabase/functions/auto-archive/index.ts:198:23`,
    `TS2531 [ERROR]: Object is possibly 'null'.`,
    `    at file:///x/supabase/functions/ai-chat/index.ts:4000:9`,
    `Found 2 errors.`,
  ].join('\n')

  const a = parseDenoDiagnostics(before).diagnostics
  const b = parseDenoDiagnostics(after).diagnostics

  it('the total is UNCHANGED, so a ceiling sees nothing', () => {
    expect(b.length).toBe(a.length)
  })

  it('but the baseline comparison catches the new one by name', () => {
    const { baseline } = nextBaseline(a)
    const verdict = compareToBaseline(b, baseline)

    expect(verdict.added).toHaveLength(1)
    expect(verdict.added[0]).toContain('TS2531')
    expect(verdict.added[0]).toContain('ai-chat/index.ts')
    expect(verdict.removed).toHaveLength(1)
    expect(verdict.removed[0]).toContain('TS7006')
  })
})

describe('line movement alone is not a failure', () => {
  it('an unchanged diagnostic on a new line stays unchanged', () => {
    const at198 = [
      `TS2339 [ERROR]: Property 'length' does not exist on type 'never'.`,
      `    at file:///x/supabase/functions/auto-archive/index.ts:198:23`,
      `Found 1 error.`,
    ].join('\n')
    const at250 = at198.replace(':198:23', ':250:23')

    const a = parseDenoDiagnostics(at198).diagnostics
    const b = parseDenoDiagnostics(at250).diagnostics
    const { baseline } = nextBaseline(a)
    const verdict = compareToBaseline(b, baseline)

    expect(verdict.added).toEqual([])
    expect(verdict.critical).toEqual([])
  })
})

describe('two identical diagnostics in one file are counted, not merged', () => {
  it('keeps the count, so adding a third is caught', () => {
    const twice = [
      `TS2339 [ERROR]: Property 'length' does not exist on type 'never'.`,
      `    at file:///x/supabase/functions/auto-archive/index.ts:10:1`,
      `TS2339 [ERROR]: Property 'length' does not exist on type 'never'.`,
      `    at file:///x/supabase/functions/auto-archive/index.ts:20:1`,
      `Found 2 errors.`,
    ].join('\n')
    const thrice = [
      twice.replace('\nFound 2 errors.', ''),
      `TS2339 [ERROR]: Property 'length' does not exist on type 'never'.`,
      `    at file:///x/supabase/functions/auto-archive/index.ts:30:1`,
      `Found 3 errors.`,
    ].join('\n')

    const a = parseDenoDiagnostics(twice).diagnostics
    const b = parseDenoDiagnostics(thrice).diagnostics
    expect(Object.values(tally(a))).toEqual([2])

    const { baseline } = nextBaseline(a)
    expect(compareToBaseline(b, baseline).added).toHaveLength(1)
  })
})

describe('a runtime-critical code cannot be baselined away', () => {
  it('refuses TS2304 in an Edge Function, as it does in the frontend', () => {
    const out = [
      `TS2304 [ERROR]: Cannot find name 'portfolioTotal'.`,
      `    at file:///x/supabase/functions/holdings-api/index.ts:100:5`,
      `Found 1 error.`,
    ].join('\n')

    const { diagnostics } = parseDenoDiagnostics(out)
    const { baseline, refused, refusedOccurrences } = nextBaseline(diagnostics)

    expect(refusedOccurrences).toBe(1)
    expect(refused[0].fingerprint).toContain('TS2304')
    expect(Object.keys(baseline)).toHaveLength(0)
  })
})

describe('the resolution failure that aborts before typechecking', () => {
  it('prints no total, which is how the caller tells it apart from clean', () => {
    const out = [
      `error: Failed resolving types. Could not find a matching package for 'npm:openai@^4.52.5'`,
      `    at file:///x/node_modules/.deno/edge-runtime.d.ts:192:30`,
    ].join('\n')

    const { diagnostics, reportedTotal } = parseDenoDiagnostics(out)
    expect(diagnostics).toHaveLength(0)
    // No `Found N errors.` was printed. Zero diagnostics AND a null total is
    // the signature of "nothing was checked", not of success.
    expect(reportedTotal).toBeNull()
  })

  it('a genuinely clean run DOES print a total, so the two differ', () => {
    const { reportedTotal } = parseDenoDiagnostics('Check file:///x/a.ts\nFound 0 errors.')
    expect(reportedTotal).toBe(0)
  })
})
