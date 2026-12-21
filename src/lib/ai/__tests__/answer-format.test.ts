/**
 * The prompt asks for a presentation the client can actually render.
 *
 * ── Why this is two different tests ──────────────────────────────────────
 *
 * The first half is a drift guard: the edge function cannot import from
 * `src`, so the contract is mirrored into its prompt, and a mirror that
 * disagrees with its source is the recurring defect in this codebase.
 *
 * The second half is the one that matters, and it is not about text at all.
 * A rule in a prompt is worth nothing if the client does not honour it, and
 * that failure mode is silent rather than loud: a prompt that asked for a
 * bare `AAPL` instead of `$AAPL` would produce answers that read perfectly
 * and contain no working links, and nobody reviewing an answer would see it.
 * So for each rule the contract states, these assert that the module which
 * implements the rendering does the thing the rule promises.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  presentationContract,
  TICKER_FORM,
  FIGURE_RULES,
  CLAIM_KINDS,
  TABLE_RULES,
  ANSWER_FORMS,
  VOCABULARY_RULES,
  recordVocabulary,
} from '../answer-format'
import { SOURCE_KIND_LABEL } from '../trail-text'
import { preprocessTickers } from '../markdown'
import { readFigure, figureTone, numericColumns } from '../figures'

const EDGE_SOURCE = readFileSync(
  resolve(process.cwd(), 'supabase/functions/ai-chat/index.ts'),
  'utf8',
)

/** The mirrored contract as the edge function spells it. */
function edgeContract(): string {
  const m = EDGE_SOURCE.match(/const PRESENTATION_CONTRACT = `([\s\S]*?)`;/)
  expect(m, 'PRESENTATION_CONTRACT not found in the edge function').toBeTruthy()
  return m![1]
}

describe('the mirror does not drift', () => {
  it('is the same contract on both sides, character for character', () => {
    expect(edgeContract()).toBe(presentationContract())
  })

  it('is actually in the prompt the model receives, not merely declared', () => {
    /* A constant nobody interpolates is decoration. The stable half is the
       right place for it: identical for every request, so it caches. */
    const used = EDGE_SOURCE.indexOf('${PRESENTATION_CONTRACT}')
    expect(used, 'the contract is declared but never interpolated').toBeGreaterThan(-1)
    /* Positional rather than by matching the function body: a brace-counting
       regex over a file full of template literals is its own bug. The
       interpolation has to land between the start of the stable builder and
       the start of the variable one, which is the cached half. */
    const stableStart = EDGE_SOURCE.indexOf('function buildStableSystemPrompt')
    const variableStart = EDGE_SOURCE.indexOf('function buildVariableSystemPrompt')
    expect(stableStart).toBeGreaterThan(-1)
    expect(variableStart).toBeGreaterThan(stableStart)
    expect(used).toBeGreaterThan(stableStart)
    expect(used).toBeLessThan(variableStart)
  })

  it('carries every rule the module defines', () => {
    const c = presentationContract()
    for (const r of FIGURE_RULES) expect(c).toContain(r)
    for (const r of TABLE_RULES) expect(c).toContain(r)
    for (const r of VOCABULARY_RULES) expect(c).toContain(r)
    for (const k of CLAIM_KINDS) expect(c).toContain(k.rule)
    for (const f of ANSWER_FORMS) expect(c).toContain(f.form)
  })
})

/**
 * The reported defect: answers written in schema. `decision_requests`,
 * `asset_id`, rows returned.
 */
describe('the vocabulary is the product s, not the schema s', () => {
  it('teaches a product word for every kind of record the panel can show', () => {
    /*
     * Derived, not restated. If the prompt listed these by hand the assistant
     * could call something a "Decision" in its prose while the source
     * underneath it said "PM ruling" -- two vocabularies for one record,
     * which is the drift the whole layer exists to stop.
     */
    const block = recordVocabulary()
    for (const [kind, label] of Object.entries(SOURCE_KIND_LABEL)) {
      expect(block).toContain(`- ${kind} is "${label}"`)
    }
  })

  it('keeps the four decision kinds four different words', () => {
    /* Collapsing them is the merge the decision chain exists to prevent: a
       recommendation is not a ruling, and a ruling is not a trade. */
    const words = ['recommendation', 'decision_request', 'accepted_trade', 'decision_review']
      .map(k => SOURCE_KIND_LABEL[k as keyof typeof SOURCE_KIND_LABEL])
    expect(new Set(words).size).toBe(4)
    for (const w of words) expect(recordVocabulary()).toContain(`"${w}"`)
  })

  it('forbids the schema words by name, so the rule is checkable', () => {
    const c = presentationContract()
    expect(c).toContain('decision_requests')
    expect(c).toContain('Never a table, column or enum value')
    expect(c).toMatch(/Never null, undefined, empty or 0 rows/)
  })

  it('still lets the reader ask for a field name', () => {
    /* The exception matters: a user who asks which table something lives in
       is owed a precise answer, not a translation. */
    expect(presentationContract()).toMatch(/Technical names are correct when the reader asks/)
  })
})

describe('the client honours what the contract asks for', () => {
  it('turns the ticker spelling the contract names into a link', () => {
    /*
     * The silent failure. `preprocessTickers` is what makes a ticker
     * pressable, and it matches a leading `$`. A contract asking for anything
     * else would produce prose that reads correctly and navigates nowhere.
     */
    const out = preprocessTickers(`Our view on ${TICKER_FORM} has not changed.`)
    expect(out).toContain('[$AAPL](#ticker:AAPL)')

    /* And the form the contract does NOT ask for stays inert, which is why
       asking for the right one is load-bearing rather than cosmetic. */
    expect(preprocessTickers('Our view on AAPL has not changed.')).not.toContain('#ticker:')
  })

  it('colours a signed change and leaves an unsigned level alone', () => {
    /* The contract's figure rule, as the renderer applies it. `+4.2%` is a
       change; `4.2%` is a level, and colouring a level green asserts a
       direction nobody stated. */
    expect(readFigure('+4.2%')?.signed).toBe(true)
    expect(readFigure('4.2%')?.signed).toBe(false)
    expect(figureTone('+4.2%')).toBe('up')
    expect(figureTone('4.2%')).toBeNull()

    expect(readFigure('-180bps')?.negative).toBe(true)
    expect(figureTone('-180bps')).toBe('down')
    /* And the accountant's negative, which a record may well be written in. */
    expect(figureTone('(1,234)')).toBe('down')
  })

  it('reads every unit the contract tells the model to keep', () => {
    /* "Keep the unit you were given" is only safe if the client recognises
       each one. A unit it cannot read falls out of alignment. */
    expect(readFigure('4.2%')?.unit).toBe('percent')
    expect(readFigure('18.5x')?.unit).toBe('multiple')
    expect(readFigure('180bps')?.unit).toBe('basis_points')
    expect(readFigure('$1,234')?.unit).toBe('money')
    expect(readFigure('12.4bn')?.unit).toBe('scaled')
  })

  it('aligns a column of figures, which is the only thing a table adds', () => {
    /* The contract tells the model to keep figures in their own columns. This
       is what that buys: the column right-aligns so a reader can compare down
       it. A column of sentences does not, which is the other half of the rule. */
    const rows = [
      ['$AAPL', '4.2%', 'raise the target'],
      ['$MSFT', '3.1%', 'hold'],
      ['$NVDA', '-1.8%', 'trim into strength'],
    ]
    const numeric = numericColumns(rows)
    expect(numeric.has(1)).toBe(true)
    expect(numeric.has(0)).toBe(false)
    expect(numeric.has(2)).toBe(false)
  })

  it('does not mistake a date or a label for a figure', () => {
    /* Because a column of dates right-aligned in tabular figures is wrong,
       and because this is where a looser pattern would quietly go astray. */
    expect(readFigure('2026-11-10')).toBeNull()
    expect(readFigure('Q3 2026 revenue')).toBeNull()
    expect(readFigure('4.2% to 5.1%')).toBeNull()
  })

  it('renders the gap blockquote as something visibly apart from the prose', () => {
    /*
     * The contract puts what could not be found in a blockquote, because that
     * is a form markdown already has and the renderer already sets apart. If
     * the renderer stopped styling blockquotes, the three kinds of claim
     * would flatten back into one voice, which is the whole point of the
     * distinction.
     */
    const prose = readFileSync(
      resolve(process.cwd(), 'src/components/ai/AiProse.tsx'), 'utf8',
    )
    expect(prose).toMatch(/prose-blockquote:border-l-2/)
    expect(prose).toMatch(/prose-blockquote:text-gray-600/)
  })
})

describe('what the contract refuses to be', () => {
  it('states outright that it is not a template', () => {
    /*
     * The brief's own constraint, and a real failure mode: a fixed skeleton
     * applied to a one-line question produces an answer whose shape carries
     * no information, which is worse than no structure.
     */
    const c = presentationContract()
    expect(c).toMatch(/not to a template/i)
    expect(c).toMatch(/Do not apply a fixed skeleton/)
  })

  it('names flat prose as a skeleton too, not just headings', () => {
    /*
     * This replaces a test that asserted the OPPOSITE policy: that `plain
     * prose` is listed first and that headings are "never on a single-subject
     * answer".
     *
     * That pairing, read together with the old 150-word cap, is what produced
     * the flat answers this revision exists to fix — it made prose the safe
     * choice and structure the risky one, so a valuation walk-through and a
     * one-line status question came back looking identical.
     *
     * The intent of the original test survives and is asserted below: the
     * contract must still refuse to be a template. What changed is that a
     * template is now understood to include ALWAYS writing a paragraph, not
     * only always writing the same headings.
     */
    const c = presentationContract()
    expect(c).toMatch(/as true of always writing a flat paragraph/)
    expect(c).not.toMatch(/correct for almost every question/)
    expect(c).not.toMatch(/never on a single-subject answer/)
  })

  it('offers a form for each level of complexity, simplest first', () => {
    // Still ordered, so a simple question is answered simply; but the list now
    // reaches structure rather than stopping at prose.
    expect(ANSWER_FORMS[0].form).toBe('concise prose')
    const forms = ANSWER_FORMS.map(f => f.form)
    expect(forms).toContain('descriptive headings')
    expect(forms).toContain('a table')
    expect(forms).toContain('bullets')

    // Headings must be described by what they are FOR, not forbidden.
    const headings = ANSWER_FORMS.find(f => f.form === 'descriptive headings')
    expect(headings?.when).toMatch(/genuinely distinct sections/)
  })

  it('requires the judgment, its conditions and the portfolio consequence', () => {
    /*
     * The substantive half of the contract. Presentation rules can be obeyed
     * perfectly by an answer that never says what to do or what would change
     * it, which is the failure these guard.
     */
    const c = presentationContract()
    expect(c).toMatch(/Lead with the answer or the judgment/)
    expect(c).toMatch(/Say what would change the judgment/)
    expect(c).toMatch(/bears on the portfolio/)
    expect(c).toMatch(/name an assumption as an assumption/)
  })

  it('states no word or character limit', () => {
    // The caps removed from the verbosity directives must not reappear in the
    // shared contract, which every verbosity receives.
    const c = presentationContract()
    expect(c).not.toMatch(/under \d+ words/i)
    expect(c).not.toMatch(/under \d+ characters/i)
    expect(c).toMatch(/Length follows from content/)
  })

  it('asks for the missing-information line only when something is missing', () => {
    const gap = CLAIM_KINDS.find(k => k.kind === 'gap')
    expect(gap?.rule).toMatch(/never include it when there is nothing missing/i)
  })

  it('forbids a number no record supports', () => {
    expect(FIGURE_RULES.some(r => /not in a record/.test(r))).toBe(true)
  })

  it('keeps arbitrary length caps out of the verbosity directives', () => {
    /*
     * The caps lived in the edge function's VERBOSITY_DIRECTIVE, not in the
     * shared contract, so a check on the contract alone would pass while the
     * model was still being told to stop at 150 words.
     *
     * "Under 150 words of prose. Under 600 characters is typical and good."
     * truncated substantive analysis mid-argument, and did it invisibly: the
     * answer looked finished. Removed in favour of "length follows from
     * content", which is asserted here so it cannot quietly come back.
     */
    const directives = (EDGE_SOURCE.match(
      /const VERBOSITY_DIRECTIVE[\s\S]*?\n\};/) || [])[0]
    expect(directives, 'VERBOSITY_DIRECTIVE not found').toBeTruthy()
    expect(directives).not.toMatch(/under \d+ words/i)
    expect(directives).not.toMatch(/under \d+ characters/i)
    // And says so positively, so the absence is a decision rather than an omission.
    expect(directives).toMatch(/no word limit/i)
  })
})
