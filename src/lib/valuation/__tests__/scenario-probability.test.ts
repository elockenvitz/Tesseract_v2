/**
 * Scenario probability units.
 *
 * The defect this pins shipped a bear case stored as 20 to the screen as
 * "2000%", and a bear/base/bull set summing to 100 as one summing to 10,000.
 * It survived because every test asserted that *a* probability rendered, and
 * none asserted *which number*.
 *
 * So the anchor case here is a real row: NVDA's 20/55/25, which must read
 * 20%/55%/25% and sum to 100.
 */
import { describe, it, expect } from 'vitest'
import { formatScenarioProbability } from '../scenario-probability'

describe('formatScenarioProbability', () => {
  it('renders stored whole percentage points unchanged', () => {
    // NVDA's actual stored cases.
    expect(formatScenarioProbability(20)).toBe('20%')
    expect(formatScenarioProbability(55)).toBe('55%')
    expect(formatScenarioProbability(25)).toBe('25%')
  })

  it('keeps a complete case set summing to 100, not 10,000', () => {
    const stored = [20, 55, 25]
    const total = stored
      .map(p => Number(formatScenarioProbability(p)!.replace('%', '')))
      .reduce((a, b) => a + b, 0)
    expect(total).toBe(100)
  })

  it('accepts the numeric strings PostgREST returns for a numeric column', () => {
    // `probability` comes back as a string over the wire, which is how a
    // `value * 100` bug can hide behind a passing type check.
    expect(formatScenarioProbability('20')).toBe('20%')
    expect(formatScenarioProbability('55.4')).toBe('55%')
  })

  it('renders nothing at all when there is no probability', () => {
    // An absent probability is not 0%. Callers test the return and skip the
    // element, so null is the contract, not a formatted placeholder.
    expect(formatScenarioProbability(null)).toBeNull()
    expect(formatScenarioProbability(undefined)).toBeNull()
    expect(formatScenarioProbability('')).toBeNull()
    expect(formatScenarioProbability('not a number')).toBeNull()
  })

  it('still formats a legitimate zero', () => {
    // 0 is a real probability — a case explicitly ruled out — and must not be
    // swallowed by a falsy check the way the exporter's `pt.probability ?`
    // guard used to swallow it.
    expect(formatScenarioProbability(0)).toBe('0%')
  })
})

/*
 * The consumers, asserted against source.
 *
 * The unit convention is not enforced by the database — there is no CHECK
 * constraint on `analyst_price_targets.probability` — so nothing stops a new
 * consumer from scaling it again. These two sites both did. A behavioural
 * test cannot see a third one appearing, which is what this is for.
 */
describe('no consumer rescales a stored probability', () => {
  const read = (rel: string) => {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    return fs
      .readFileSync(path.join(process.cwd(), rel), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
  }

  it.each([
    'src/components/lists/ListModeViews.tsx',
    'src/utils/excelExporter.ts',
  ])('%s multiplies no probability by 100', rel => {
    const code = read(rel)
    expect(code).not.toMatch(/probability\s*\*\s*100/)
    expect(code).toContain('formatScenarioProbability')
  })
})
