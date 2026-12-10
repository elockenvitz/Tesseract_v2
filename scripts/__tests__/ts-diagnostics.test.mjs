/**
 * The six behaviours the new-diagnostic guard has to have.
 *
 * Written against the defect that prompted it: two `TS2304: Cannot find name
 * 'totalValue'` diagnostics sat in SimulationPage.tsx for six days while the
 * required typecheck stayed green, because the aggregate ceiling was not
 * exceeded. The guard is only worth having if it would have failed that build.
 */

import { describe, it, expect } from 'vitest'
import {
  parseDiagnosticLine,
  parseDiagnostics,
  fingerprint,
  tally,
  compareToBaseline,
  isFailure,
  nextBaseline,
  isRuntimeCritical,
  describeFingerprint,
  describeDiagnostic,
  normalizeMessagePaths,
  RUNTIME_CRITICAL_CODES,
} from '../lib/ts-diagnostics.mjs'

const diag = (file, line, code, message, column = 1) => ({
  file, line, column, code, message,
})

/** The real #398 output. */
const TOTALVALUE_OUTPUT = [
  "src/pages/SimulationPage.tsx(1050,37): error TS2304: Cannot find name 'totalValue'.",
  "src/pages/SimulationPage.tsx(3135,33): error TS2304: Cannot find name 'totalValue'.",
].join('\n')

describe('parsing tsc output', () => {
  it('reads file, position, code and message', () => {
    const d = parseDiagnosticLine(
      "src/pages/SimulationPage.tsx(1050,37): error TS2304: Cannot find name 'totalValue'.",
    )
    expect(d).toEqual({
      file: 'src/pages/SimulationPage.tsx',
      line: 1050,
      column: 37,
      code: 'TS2304',
      message: "Cannot find name 'totalValue'.",
    })
  })

  it('ignores lines that are not diagnostics', () => {
    // tsc interleaves these; counting them would inflate every total.
    expect(parseDiagnosticLine('')).toBeNull()
    expect(parseDiagnosticLine('Found 8496 errors in 412 files.')).toBeNull()
    expect(parseDiagnosticLine('  Type \'string\' is not assignable.')).toBeNull()
    expect(parseDiagnosticLine('src/a.ts(1,1): warning TS6133: unused')).toBeNull()
  })

  it('treats Windows and POSIX separators as the same file', () => {
    const a = parseDiagnosticLine("src\\pages\\A.tsx(1,1): error TS2304: Cannot find name 'x'.")
    const b = parseDiagnosticLine("src/pages/A.tsx(9,9): error TS2304: Cannot find name 'x'.")
    expect(fingerprint(a)).toBe(fingerprint(b))
  })
})

// ── Required behaviour 1 ───────────────────────────────────────────────────
describe('1. existing errors may be corrected', () => {
  it('passes when a baselined error is fixed, and reports it as removed', () => {
    const baseline = tally([
      diag('src/a.ts', 10, 'TS2345', 'Argument of type A is not assignable.'),
      diag('src/b.ts', 20, 'TS2339', 'Property x does not exist.'),
    ])
    const current = [diag('src/b.ts', 20, 'TS2339', 'Property x does not exist.')]

    const v = compareToBaseline(current, baseline)
    expect(isFailure(v)).toBe(false)
    expect(v.removed).toHaveLength(1)
    expect(v.added).toHaveLength(0)
  })

  it('passes when every error is fixed', () => {
    const baseline = tally([diag('src/a.ts', 10, 'TS2345', 'A.')])
    const v = compareToBaseline([], baseline)
    expect(isFailure(v)).toBe(false)
    expect(v.currentTotal).toBe(0)
  })
})

// ── Required behaviour 2 ───────────────────────────────────────────────────
describe('2. moving code does not unnecessarily create failures', () => {
  it('ignores line-number drift entirely', () => {
    // The single most common edit: something above the diagnostic grew.
    const baseline = tally([diag('src/a.ts', 10, 'TS2345', 'Argument of type A.')])
    const current = [diag('src/a.ts', 4071, 'TS2345', 'Argument of type A.')]

    const v = compareToBaseline(current, baseline)
    expect(isFailure(v)).toBe(false)
    expect(v.added).toHaveLength(0)
    expect(v.removed).toHaveLength(0)
  })

  it('recognises a file rename as a move rather than a wall of new errors', () => {
    const baseline = tally([
      diag('src/old/Thing.tsx', 10, 'TS2345', 'Argument of type A.'),
      diag('src/old/Thing.tsx', 20, 'TS2339', 'Property x does not exist.'),
      diag('src/old/Thing.tsx', 30, 'TS2339', 'Property y does not exist.'),
    ])
    const current = [
      diag('src/new/Thing.tsx', 11, 'TS2345', 'Argument of type A.'),
      diag('src/new/Thing.tsx', 21, 'TS2339', 'Property x does not exist.'),
      diag('src/new/Thing.tsx', 31, 'TS2339', 'Property y does not exist.'),
    ]

    const v = compareToBaseline(current, baseline)
    expect(isFailure(v)).toBe(false)
    expect(v.moves).toHaveLength(1)
    expect(v.moves[0]).toMatchObject({ from: 'src/old/Thing.tsx', to: 'src/new/Thing.tsx', count: 3 })
  })

  it('does NOT treat a rename that also adds an error as a clean move', () => {
    // This is the hole a naive move-detector would leave: rename a file and
    // smuggle a new diagnostic in under cover of the move.
    const baseline = tally([
      diag('src/old/Thing.tsx', 10, 'TS2345', 'Argument of type A.'),
      diag('src/old/Thing.tsx', 20, 'TS2339', 'Property x does not exist.'),
    ])
    const current = [
      diag('src/new/Thing.tsx', 11, 'TS2345', 'Argument of type A.'),
      diag('src/new/Thing.tsx', 21, 'TS2339', 'Property x does not exist.'),
      diag('src/new/Thing.tsx', 31, 'TS2322', 'Type string is not assignable to number.'),
    ]

    const v = compareToBaseline(current, baseline)
    expect(isFailure(v)).toBe(true)
    expect(v.moves).toHaveLength(0)
    expect(v.added).toHaveLength(3)
  })
})

// ── Required behaviour 3 ───────────────────────────────────────────────────
describe('3. a new error fails even when the aggregate count falls', () => {
  it('fails on one new error while three unrelated ones were fixed', () => {
    /*
     * The exact blindness of an aggregate ceiling. Total goes 4 -> 2, so every
     * count-based check passes, and a ReferenceError ships.
     */
    const baseline = tally([
      diag('src/a.ts', 1, 'TS2345', 'Argument A.'),
      diag('src/a.ts', 2, 'TS2345', 'Argument B.'),
      diag('src/a.ts', 3, 'TS2345', 'Argument C.'),
      diag('src/b.ts', 4, 'TS2339', 'Property x.'),
    ])
    const current = [
      diag('src/b.ts', 4, 'TS2339', 'Property x.'),
      diag('src/pages/SimulationPage.tsx', 1050, 'TS2304', "Cannot find name 'totalValue'."),
    ]

    const v = compareToBaseline(current, baseline)
    expect(v.currentTotal).toBeLessThan(v.baselineTotal) // aggregate IMPROVED
    expect(isFailure(v)).toBe(true)
    expect(v.added.map(describeFingerprint)).toEqual([
      "src/pages/SimulationPage.tsx: TS2304: Cannot find name 'totalValue'.",
    ])
  })

  it('distinguishes two different identifiers under the same code', () => {
    // Normalizing the identifier out of the message would collapse these and
    // let a brand-new unbound variable pass as old debt.
    const baseline = tally([diag('src/a.ts', 1, 'TS2304', "Cannot find name 'alpha'.")])
    const current = [diag('src/a.ts', 1, 'TS2304', "Cannot find name 'beta'.")]

    const v = compareToBaseline(current, baseline)
    expect(v.added).toHaveLength(1)
    expect(v.added[0]).toContain('beta')
  })
})

// ── Required behaviour 4 ───────────────────────────────────────────────────
describe('4. multiple identical diagnostics cannot evade detection', () => {
  it('fails when a baselined diagnostic occurs one more time', () => {
    /*
     * The #398 shape precisely: ONE `Cannot find name 'totalValue'` already
     * known, a SECOND introduced at a different line. A set-based baseline
     * sees no change at all.
     */
    const baseline = tally([
      diag('src/pages/SimulationPage.tsx', 1050, 'TS2304', "Cannot find name 'totalValue'."),
    ])
    const current = parseDiagnostics(TOTALVALUE_OUTPUT)
    expect(current).toHaveLength(2)

    const v = compareToBaseline(current, baseline)
    expect(isFailure(v)).toBe(true)
    expect(v.added).toHaveLength(1) // the surplus, not both
  })

  it('counts down as well as up', () => {
    const baseline = tally([
      diag('src/a.ts', 1, 'TS2339', 'Property x.'),
      diag('src/a.ts', 2, 'TS2339', 'Property x.'),
      diag('src/a.ts', 3, 'TS2339', 'Property x.'),
    ])
    const current = [diag('src/a.ts', 1, 'TS2339', 'Property x.')]

    const v = compareToBaseline(current, baseline)
    expect(isFailure(v)).toBe(false)
    expect(v.removed).toHaveLength(2)
  })
})

// ── Required behaviour 5 ───────────────────────────────────────────────────
describe('5. a genuine typecheck failure is not read as success', () => {
  it('an empty diagnostic list from a CRASHED run must not look clean', () => {
    /*
     * This is the one the module cannot decide alone, and the reason the CLI
     * checks the exit code before trusting the output. A tsc that died on a
     * bad config, OOM or a missing file prints nothing parseable, and "no
     * diagnostics" and "no diagnostics could be read" are the same value here.
     * Asserted so the distinction is written down and tested at the CLI.
     */
    const v = compareToBaseline(parseDiagnostics('error TS5083: Cannot read file tsconfig.json'), {})
    expect(v.currentTotal).toBe(0)
    expect(isFailure(v)).toBe(false)
    // So the caller MUST gate on the process exit code, not on this verdict.
  })

  it('does not mistake a summary line for a clean result', () => {
    expect(parseDiagnostics('Found 0 errors.')).toHaveLength(0)
    expect(parseDiagnostics('Found 8496 errors in 412 files.')).toHaveLength(0)
  })
})

// ── Required behaviour 6 ───────────────────────────────────────────────────
describe('6. existing debt is not misrepresented as a clean typecheck', () => {
  it('reports the real total even when the verdict passes', () => {
    const baseline = tally([
      diag('src/a.ts', 1, 'TS2345', 'Argument A.'),
      diag('src/b.ts', 2, 'TS2339', 'Property x.'),
    ])
    const current = [
      diag('src/a.ts', 9, 'TS2345', 'Argument A.'),
      diag('src/b.ts', 8, 'TS2339', 'Property x.'),
    ]

    const v = compareToBaseline(current, baseline)
    expect(isFailure(v)).toBe(false)
    // Passing means "no NEW debt", never "no debt".
    expect(v.currentTotal).toBe(2)
    expect(v.baselineTotal).toBe(2)
  })
})

// ── Runtime-critical codes ────────────────────────────────────────────────
describe('a ReferenceError can never be laundered into the backlog', () => {
  it('fails on a runtime-critical diagnostic even when the baseline permits it', () => {
    // Someone hand-edits the baseline, or an older baseline already contains
    // it. The guard must still refuse.
    const current = parseDiagnostics(TOTALVALUE_OUTPUT)
    const baseline = tally(current) // baseline says both are fine

    const v = compareToBaseline(current, baseline)
    expect(v.added).toHaveLength(0) // nothing NEW by fingerprint
    expect(v.critical).toHaveLength(2)
    expect(isFailure(v)).toBe(true) // and it still fails
  })

  it('accept refuses to write a runtime-critical entry', () => {
    const current = [
      diag('src/a.ts', 1, 'TS2345', 'Argument A.'),
      ...parseDiagnostics(TOTALVALUE_OUTPUT),
    ]
    const got = nextBaseline(current)

    expect(Object.keys(got.baseline)).toHaveLength(1)
    expect(Object.keys(got.baseline).join()).not.toContain('TS2304')

    /*
     * ONE fingerprint, TWO occurrences. The two #398 diagnostics differ only
     * in line, so they share a fingerprint -- and a refusal message that
     * says "1 diagnostic" when two are present is the understatement this
     * module is supposed to make impossible. Both numbers are reported.
     */
    expect(got.refusedFingerprints).toBe(1)
    expect(got.refusedOccurrences).toBe(2)
    expect(got.refused[0]).toMatchObject({ count: 2 })
  })

  it('reports both numbers when distinct runtime-critical diagnostics differ', () => {
    const got = nextBaseline([
      diag('src/a.ts', 1, 'TS2304', "Cannot find name 'alpha'."),
      diag('src/a.ts', 2, 'TS2304', "Cannot find name 'alpha'."),
      diag('src/b.ts', 3, 'TS2454', "Variable 'beta' is used before being assigned."),
    ])
    expect(got.refusedFingerprints).toBe(2)
    expect(got.refusedOccurrences).toBe(3)
    expect(Object.keys(got.baseline)).toHaveLength(0)
  })

  it('names the codes it treats as runtime critical', () => {
    expect(isRuntimeCritical('TS2304')).toBe(true)
    expect(isRuntimeCritical('TS2552')).toBe(true)
    expect(isRuntimeCritical('TS2454')).toBe(true)
    // Nullability and assignability are debt, not a crash.
    expect(isRuntimeCritical('TS2345')).toBe(false)
    expect(isRuntimeCritical('TS2339')).toBe(false)
    expect(isRuntimeCritical('TS18048')).toBe(false)
    expect(RUNTIME_CRITICAL_CODES).toContain('TS2304')
  })
})

/**
 * A verdict carries TWO shapes and they are easy to confuse:
 *
 *   verdict.added     fingerprint STRINGS  -> describeFingerprint
 *   verdict.critical  diagnostic OBJECTS   -> describeDiagnostic
 *
 * On 2026-12-09 the Edge runner called describeFingerprint on a critical
 * entry. `fp.split is not a function` took the entire gate down with a
 * TypeError the first time a runtime-critical diagnostic actually appeared --
 * and the gate had been proven non-vacuous for added and for removed, because
 * those were the branches a test had ever reached. The critical branch only
 * runs on failure, which is precisely how it shipped broken.
 *
 * These tests pin the two shapes so the mix-up cannot come back silently.
 */
describe('the two verdict shapes stay distinguishable', () => {
  it('critical holds diagnostic objects, not fingerprint strings', () => {
    const v = compareToBaseline([diag('src/a.ts', 7, 'TS2304', "Cannot find name 'x'.")], {})
    expect(v.critical).toHaveLength(1)
    expect(typeof v.critical[0]).toBe('object')
    expect(v.critical[0]).toMatchObject({ file: 'src/a.ts', code: 'TS2304' })
    // The thing that crashed: a string method on an object.
    expect(typeof v.critical[0].split).toBe('undefined')
  })

  it('added holds fingerprint strings, not objects', () => {
    const v = compareToBaseline([diag('src/a.ts', 7, 'TS2345', 'Argument A.')], {})
    expect(v.added).toHaveLength(1)
    expect(typeof v.added[0]).toBe('string')
  })

  it('describeDiagnostic renders an object without throwing', () => {
    const line = describeDiagnostic({
      file: 'supabase/functions/x/index.ts',
      line: 12,
      column: 5,
      code: 'TS2304',
      message: "Cannot find name 'Deno'.",
    })
    expect(line).toBe("supabase/functions/x/index.ts(12,5): TS2304: Cannot find name 'Deno'.")
  })

  it('describeDiagnostic omits the position when there is none', () => {
    expect(describeDiagnostic({ file: 'a.ts', code: 'TS1', message: 'm' })).toBe('a.ts: TS1: m')
  })

  it('describeDiagnostic renders every critical entry a real verdict produces', () => {
    // The actual regression: walk the list the reporting loop walks.
    const v = compareToBaseline(
      [
        diag('src/a.ts', 1, 'TS2304', "Cannot find name 'a'."),
        diag('src/b.ts', 2, 'TS2552', "Cannot find name 'b'."),
      ],
      {},
    )
    expect(v.critical).toHaveLength(2)
    for (const d of v.critical) {
      expect(() => describeDiagnostic(d)).not.toThrow()
      expect(describeDiagnostic(d)).toContain('Cannot find name')
    }
  })

  it('describeFingerprint on a critical entry is the mistake that was made', () => {
    // Kept as an explicit assertion so nobody "simplifies" the two call sites
    // back into one.
    const v = compareToBaseline([diag('src/a.ts', 1, 'TS2304', 'x')], {})
    expect(() => describeFingerprint(v.critical[0])).toThrow(TypeError)
  })
})

describe('accept produces a reviewable baseline', () => {
  it('prunes paid-down debt rather than keeping a permissive allowance', () => {
    const { baseline } = nextBaseline([diag('src/a.ts', 1, 'TS2345', 'Argument A.')])
    expect(Object.values(baseline)).toEqual([1])
  })

  it('writes keys in a stable order so a regeneration diffs readably', () => {
    const { baseline } = nextBaseline([
      diag('src/z.ts', 1, 'TS2345', 'Z.'),
      diag('src/a.ts', 1, 'TS2345', 'A.'),
      diag('src/m.ts', 1, 'TS2345', 'M.'),
    ])
    const files = Object.keys(baseline).map(k => k.split('\u0000')[0])
    expect(files).toEqual([...files].sort())
  })
})

/*
 * ── The baseline must not be bound to the machine that captured it ────────
 *
 * The first CI run of `guard:types:new` failed on three TS2694 reported as
 * three NEW and three paid down, with the total unchanged at 8418. Their
 * messages embed the resolved module path, ABSOLUTE:
 *
 *   on the runner   '"/home/runner/work/Tesseract_v2/Tesseract_v2/src/lib/chartData"'
 *   on the laptop   '"C:/dev/_wt-cta/src/lib/chartData"'
 *
 * Same file, same code, same defect, different fingerprint. Without this the
 * baseline works only where it was captured -- and not merely per OS: every
 * git worktree has a different absolute path, and this repo has thirty.
 */
describe('a fingerprint survives the checkout moving', () => {
  const RUNNER = 'Namespace \'"/home/runner/work/Tesseract_v2/Tesseract_v2/src/lib/chartData"\' has no exported member \'ChartEvent\'.'
  const LAPTOP = 'Namespace \'"C:/dev/_wt-cta/src/lib/chartData"\' has no exported member \'ChartEvent\'.'
  const WINSEP = 'Namespace \'"C:\\dev\\_wt-cta\\src\\lib\\chartData"\' has no exported member \'ChartEvent\'.'

  it('gives the Linux runner and this laptop the SAME fingerprint', () => {
    expect(fingerprint(diag('src/lib/fundamentalData.ts', 9, 'TS2694', RUNNER)))
      .toBe(fingerprint(diag('src/lib/fundamentalData.ts', 9, 'TS2694', LAPTOP)))
  })

  it('also collapses Windows separators inside the message', () => {
    expect(fingerprint(diag('src/lib/fundamentalData.ts', 9, 'TS2694', WINSEP)))
      .toBe(fingerprint(diag('src/lib/fundamentalData.ts', 9, 'TS2694', RUNNER)))
  })

  it('rewrites to repo-relative, keeping the whole path below the root', () => {
    expect(normalizeMessagePaths(RUNNER)).toContain('src/lib/chartData')
    expect(normalizeMessagePaths(RUNNER)).not.toContain('/home/runner')
    expect(normalizeMessagePaths(RUNNER)).not.toContain('Tesseract_v2/Tesseract_v2')
  })

  /*
   * The three that keep this from becoming the "normalization" the module
   * header warns against. A rewrite that collapsed real differences would
   * hide the very defect the guard exists to catch.
   */
  it('does NOT collapse two different modules into one fingerprint', () => {
    const a = diag('src/x.ts', 1, 'TS2694', 'Namespace \'"/runner/src/lib/chartData"\' has no exported member \'E\'.')
    const b = diag('src/x.ts', 1, 'TS2694', 'Namespace \'"/runner/src/lib/otherData"\' has no exported member \'E\'.')
    expect(fingerprint(a)).not.toBe(fingerprint(b))
  })

  it('does NOT touch identifiers, which carry the substance', () => {
    expect(normalizeMessagePaths("Cannot find name 'totalValue'."))
      .toBe("Cannot find name 'totalValue'.")
    expect(fingerprint(diag('src/a.ts', 1, 'TS2304', "Cannot find name 'totalValue'.")))
      .not.toBe(fingerprint(diag('src/a.ts', 1, 'TS2304', "Cannot find name 'baseline'.")))
  })

  it('leaves a path it cannot anchor exactly as tsc printed it', () => {
    // No known top-level directory, so nothing is guessed at.
    const msg = "Cannot find module '/usr/lib/node_modules_elsewhere/thing'."
    expect(normalizeMessagePaths(msg)).toBe(msg)
  })
})
