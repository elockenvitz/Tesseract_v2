/**
 * ACT AI must see the same research the Overview and the Research tab see.
 *
 * Before this, three retrieval sites in `ai-chat` filtered on the five
 * current section names, so on the 14 staging assets whose research is filed
 * under older names the assistant retrieved nothing and said there was no
 * research. The paragraphs had been there for months.
 *
 * The six cases below are the ones the founder named. The last of them is
 * the one that keeps the fix honest: a section that is NOT equivalent must
 * stay out, or "resolve aliases" quietly becomes "merge anything similar".
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CASE_SECTION_KEYS,
  CASE_SECTIONS,
  resolveContributions,
  sectionReadKeys,
  SLUG_TO_SECTION,
} from '../research-sections.ts'

const row = (
  section: string,
  created_by: string,
  content = `prose for ${section} by ${created_by}`,
) => ({ section, created_by, content })

describe('the keys ACT AI asks the database for', () => {
  it('includes the older names, or the query cannot return the prose', () => {
    expect(CASE_SECTION_KEYS).toContain('differentiated_view')
    expect(CASE_SECTION_KEYS).toContain('risks')
  })

  it('still includes every current name', () => {
    for (const s of CASE_SECTIONS) expect(CASE_SECTION_KEYS).toContain(s)
  })

  it('does not ask for valuation, which the ladder already supplies', () => {
    /* Not an oversight. `valuation` is prose restating the bull/base/bear
       figures the assistant already receives numerically. Including it
       would feed the same numbers twice in two forms. */
    expect(CASE_SECTION_KEYS).not.toContain('valuation')
  })

  it('asks for each key once', () => {
    expect(new Set(CASE_SECTION_KEYS).size).toBe(CASE_SECTION_KEYS.length)
  })
})

describe('legacy-only contributions', () => {
  it('are returned when they are the only prose for the section', () => {
    const kept = resolveContributions([row('differentiated_view', 'analyst-a')])
    expect(kept).toHaveLength(1)
    expect(kept[0].section).toBe('differentiated_view')
  })

  it('are returned for risks under its older name too', () => {
    const kept = resolveContributions([row('risks', 'analyst-a')])
    expect(kept.map(r => r.section)).toEqual(['risks'])
  })
})

describe('current-only contributions', () => {
  it('are returned unchanged', () => {
    const kept = resolveContributions([
      row('where_different', 'analyst-a'),
      row('risks_to_thesis', 'analyst-a'),
    ])
    expect(kept.map(r => r.section).sort())
      .toEqual(['risks_to_thesis', 'where_different'])
  })
})

describe('superseded contributions', () => {
  it('do not reach the model beside their replacement', () => {
    const kept = resolveContributions([
      row('differentiated_view', 'analyst-a', 'the old paragraph'),
      row('where_different', 'analyst-a', 'the current paragraph'),
    ])
    expect(kept).toHaveLength(1)
    expect(kept[0].content).toBe('the current paragraph')
  })

  it('lose to the canonical key regardless of the order they arrive in', () => {
    /* Row order is the database's business, not a ranking. If order decided
       this, the answer would change between two identical requests. */
    const forwards = resolveContributions([
      row('where_different', 'a', 'current'),
      row('differentiated_view', 'a', 'old'),
    ])
    const backwards = resolveContributions([
      row('differentiated_view', 'a', 'old'),
      row('where_different', 'a', 'current'),
    ])
    expect(forwards[0].content).toBe('current')
    expect(backwards[0].content).toBe('current')
  })
})

describe('independent analyst perspectives', () => {
  it('both survive when two analysts used different names for one section', () => {
    const kept = resolveContributions([
      row('where_different', 'analyst-a', 'A thinks this'),
      row('differentiated_view', 'analyst-b', 'B thinks that'),
    ])
    expect(kept).toHaveLength(2)
    expect(kept.map(r => r.content).sort())
      .toEqual(['A thinks this', 'B thinks that'])
  })

  it('are never merged into one voice', () => {
    const kept = resolveContributions([
      row('risks', 'analyst-a', 'A on risk'),
      row('risks_to_thesis', 'analyst-b', 'B on risk'),
    ])
    expect(kept).toHaveLength(2)
    for (const r of kept) expect(r.content).not.toContain('\n\n---\n\n')
  })

  it('keeps each analyst\'s own canonical row when both wrote both names', () => {
    const kept = resolveContributions([
      row('differentiated_view', 'a', 'A old'),
      row('where_different', 'a', 'A current'),
      row('differentiated_view', 'b', 'B old'),
      row('where_different', 'b', 'B current'),
    ])
    expect(kept).toHaveLength(2)
    expect(kept.map(r => r.content).sort()).toEqual(['A current', 'B current'])
  })
})

describe('sections that are NOT equivalent', () => {
  it('does not fold valuation into the written case', () => {
    expect(sectionReadKeys('thesis')).not.toContain('valuation')
    expect(sectionReadKeys('where_different')).not.toContain('valuation')
  })

  it('keeps business_model to itself', () => {
    expect(sectionReadKeys('business_model')).toEqual(['business_model'])
  })

  it('does not let risks absorb catalysts, or the reverse', () => {
    expect(sectionReadKeys('risks_to_thesis')).not.toContain('catalysts')
    expect(sectionReadKeys('catalysts')).not.toContain('risks')
  })

  it('leaves an unknown section alone rather than guessing a relative', () => {
    expect(sectionReadKeys('some_custom_org_section'))
      .toEqual(['some_custom_org_section'])
  })

  it('treats two analysts in different sections as two rows, not a conflict', () => {
    const kept = resolveContributions([
      row('thesis', 'a'),
      row('business_model', 'a'),
    ])
    expect(kept).toHaveLength(2)
  })
})

describe('organization context', () => {
  it('is not this module\'s business, and it must not pretend otherwise', () => {
    /*
     * Resolution is vocabulary only. Tenant scoping is the caller's: every
     * retrieval site filters by `asset_id` and runs under the caller's RLS,
     * and `asset_contributions` carries the org policy. If this module ever
     * grew an org argument it would mean somebody had moved the tenant
     * boundary into a lookup table, which is how a boundary gets lost.
     *
     * Asserted as a property of the signature so the claim is checked rather
     * than written in a comment: resolution depends on section and author,
     * and on nothing else.
     */
    const a = resolveContributions([row('where_different', 'analyst-a')])
    const b = resolveContributions([row('where_different', 'analyst-a')])
    expect(a).toEqual(b)
    expect(resolveContributions.length).toBe(1)
  })

  it('keeps two authors apart even when their prose is identical', () => {
    const kept = resolveContributions([
      { section: 'thesis', created_by: 'a', content: 'same words' },
      { section: 'thesis', created_by: 'b', content: 'same words' },
    ])
    expect(kept).toHaveLength(2)
  })
})

describe('the two vocabulary tables agree', () => {
  /*
   * THE REASON THE EDGE COPY IS ALLOWED TO EXIST.
   *
   * `src/lib/research/contribution-sections.ts` is canonical. Edge Functions
   * are Deno and bundle only from `supabase/functions/`, so the table has to
   * be copied. A copy drifts, and this drift is silent: research that is
   * stored and never shown, or an assistant that denies research exists.
   *
   * So the copy is held to the original by this test, which reads both files
   * and compares the parsed tables. Change one and this names the other.
   */
  const parse = (src: string): Record<string, string[]> => {
    const body = src.slice(
      src.indexOf('SLUG_TO_SECTION'),
      src.indexOf('}', src.indexOf('estimates')) + 1,
    )
    const out: Record<string, string[]> = {}
    for (const m of body.matchAll(
      /['"]([a-z_-]+)['"]\s*:\s*\[([^\]]+)\]/g,
    )) {
      out[m[1]] = [...m[2].matchAll(/['"]([a-z_]+)['"]/g)].map(x => x[1])
    }
    return out
  }

  const repoRoot = join(__dirname, '..', '..', '..', '..')
  const edge = parse(
    readFileSync(join(repoRoot, 'supabase/functions/_shared/research-sections.ts'), 'utf8'),
  )
  const app = parse(
    readFileSync(join(repoRoot, 'src/lib/research/contribution-sections.ts'), 'utf8'),
  )

  it('parsed something, so a silent parse failure cannot pass this', () => {
    expect(Object.keys(app).length).toBeGreaterThan(10)
    expect(Object.keys(edge).length).toBeGreaterThan(10)
  })

  it('has the same slugs on both sides', () => {
    expect(Object.keys(edge).sort()).toEqual(Object.keys(app).sort())
  })

  it('maps every slug to the same sections, in the same order', () => {
    for (const slug of Object.keys(app)) {
      expect(edge[slug], `slug '${slug}' differs between the two tables`)
        .toEqual(app[slug])
    }
  })

  it('agrees with the runtime table it exports', () => {
    expect(SLUG_TO_SECTION).toEqual(edge)
  })
})
