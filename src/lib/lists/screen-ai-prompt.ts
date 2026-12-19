/**
 * What ACT AI is told about screening, and how its answer is read back.
 *
 * ── The shape of the exchange ────────────────────────────────────────────
 *
 * The model is given the field registry — the SAME `SCREENABLE_FIELDS` the
 * manual builder offers — the current criteria, and the reader's sentence.
 * It replies with prose plus a fenced block of proposed CHANGES. The block
 * goes through `validateProposal`, which rejects anything the registry does
 * not have; the engine then decides which securities match.
 *
 * The model never sees the securities and never returns any. It proposes
 * conditions. That is not a convention enforced by the prompt — the
 * proposal type has no way to express a result set, so a fabricated one
 * has no route in even if the model tried.
 *
 * ── Why a fenced block and not a JSON-only response ──────────────────────
 *
 * The same reason `lib/ai/envelope.ts` gives: a malformed block costs the
 * suggestion and nothing else, because the prose is still there to show
 * the reader what the model understood. A JSON-only response that comes
 * back slightly invalid is a blank screen with no explanation.
 */

import { SCREENABLE_FIELDS, fieldAvailability } from './screen-fields'
import type { ScreenCriteria } from './screen-types'
import { describeRule } from './screen-ai-proposal'
import { isScreenGroup } from './screen-types'

/** The fence language. Inert in every markdown renderer. */
export const SCREEN_FENCE = 'tesseract-screen'

/**
 * The registry, as the model sees it.
 *
 * Only offerable fields: an unpopulated field cannot evaluate a single
 * security, so listing it would invite proposals that are valid, parse
 * cleanly, and return nothing. Each line carries the operators that field
 * accepts, so an unsupported operator is a mistake the model can avoid
 * rather than one it has to be told about afterwards.
 */
export function fieldCatalogue(): string {
  return SCREENABLE_FIELDS
    .filter(f => {
      const a = fieldAvailability(f)
      return a === 'available' || a === 'partial'
    })
    .map(f => {
      const unit = f.unit ? ` [${f.unit}]` : ''
      const opts = f.options?.length ? ` values: ${f.options.map(o => o.value).join('|')}` : ''
      const note = fieldAvailability(f) === 'partial' ? ' (partial coverage)' : ''
      return `- ${f.key}: ${f.label}${unit} (${f.type})${note} ops: ${f.operators.join('|')}${opts}`
    })
    .join('\n')
}

/** The current screen in words, so a refinement can refer to it. */
export function describeCriteria(criteria: ScreenCriteria | null): string {
  if (!criteria || criteria.rules.length === 0) return '(no criteria — every security is in scope)'
  const lines: string[] = []
  const walk = (group: ScreenCriteria, depth: number) => {
    for (const node of group.rules) {
      const pad = '  '.repeat(depth)
      if (isScreenGroup(node)) {
        lines.push(`${pad}- group ${node.id} (${node.combinator}):`)
        walk(node, depth + 1)
      } else {
        lines.push(`${pad}- ${node.id}: ${describeRule(node)}`)
      }
    }
  }
  lines.push(`root group ${criteria.id} combines with ${criteria.combinator}`)
  walk(criteria, 1)
  return lines.join('\n')
}

export interface ScreenPromptInput {
  request: string
  criteria: ScreenCriteria | null
  /** Echoed back in the block so a stale answer is detectable. */
  requestId: string
  revision: number
}

export function screenPrompt(input: ScreenPromptInput): string {
  const refining = !!input.criteria && input.criteria.rules.length > 0
  return [
    'You are helping an institutional investor build a systematic security screen in Tesseract.',
    '',
    'Translate their request into screening CONDITIONS. You do not decide which securities match —',
    'a deterministic engine evaluates your conditions against the universe. Never name tickers or',
    'claim a result count.',
    '',
    'FIELDS YOU MAY USE (nothing else exists):',
    fieldCatalogue(),
    '',
    'CURRENT SCREEN:',
    describeCriteria(input.criteria),
    '',
    refining
      ? 'This is a REFINEMENT. Change only what the request asks for; leave every other condition alone. '
        + 'Use "modify" or "remove" with the rule id shown above to change an existing condition, and '
        + '"add" for a new one. Do NOT send "replace-all" or "clear" unless the reader explicitly asks '
        + 'to start over.'
      : 'This is a NEW screen. Use "add" for each condition.',
    '',
    'If part of the request needs a field that is not in the list above — a valuation multiple, a',
    'market capitalisation, an earnings growth rate, a technical indicator — do NOT substitute a',
    'different field and do NOT invent one. Say plainly in your prose which part you could not',
    'express and why, and propose only the part you can.',
    '',
    `Reply with one or two sentences, then a fenced \`${SCREEN_FENCE}\` block:`,
    '',
    '```' + SCREEN_FENCE,
    JSON.stringify({
      requestId: input.requestId,
      basedOnRevision: input.revision,
      changes: [
        { kind: 'add', rule: { field: 'sector', op: 'equals', value: 'Healthcare' } },
        { kind: 'modify', ruleId: '<id from CURRENT SCREEN>', rule: { field: 'base_upside_pct', op: 'gte', value: 20 } },
      ],
    }, null, 2),
    '```',
    '',
    'THE REQUEST:',
    input.request,
  ].join('\n')
}

export interface ParsedProposal {
  /** The model's own words, for the reader to judge the interpretation. */
  prose: string
  /** The block, unvalidated. `null` when there was none or it was unreadable. */
  raw: { requestId?: unknown; basedOnRevision?: unknown; changes?: unknown } | null
  /** Why there is no block, when there is none. */
  problem?: 'no-block' | 'unparseable'
}

/**
 * Pull the block out of the answer.
 *
 * Tolerant on purpose: the fence may be labelled or bare, and the model
 * may emit more than one. The LAST block wins — if it corrected itself
 * mid-answer, the correction is what it meant.
 */
export function parseScreenReply(text: string): ParsedProposal {
  const fence = new RegExp('```(?:' + SCREEN_FENCE + '|json)?\\s*\\n([\\s\\S]*?)```', 'g')
  const blocks = [...text.matchAll(fence)]
  const prose = text.replace(fence, '').trim()

  if (blocks.length === 0) return { prose, raw: null, problem: 'no-block' }

  const last = blocks[blocks.length - 1][1]
  try {
    const parsed = JSON.parse(last)
    if (!parsed || typeof parsed !== 'object') return { prose, raw: null, problem: 'unparseable' }
    return { prose, raw: parsed }
  } catch {
    return { prose, raw: null, problem: 'unparseable' }
  }
}
