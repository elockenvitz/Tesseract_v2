/**
 * ACT AI screening proposals: untrusted configuration, validated before it
 * is ever shown as a screen.
 *
 * ── The division of labour ───────────────────────────────────────────────
 *
 * ACT AI interprets investment intent. It does NOT decide which securities
 * match. The deterministic engine in `screen-evaluation.ts` owns that, over
 * the same `ScreenCriteria` tree the manual builder edits, so there is one
 * screen and one result set however the conditions were arrived at. A model
 * that returned matching tickers would be fabricating evaluation results;
 * this module gives it no way to express that.
 *
 * ── Everything here treats the model's output as hostile ─────────────────
 *
 * Not because the model is adversarial, but because the failure that
 * matters is the quiet one: a proposal naming a field that does not exist,
 * an operator the field cannot take, a threshold that is a string, a
 * portfolio the caller cannot see. Any of those applied silently produces a
 * screen that looks authoritative and evaluates something else.
 *
 * So a proposal is parsed into ACCEPTED changes and REJECTED ones, each
 * rejection carrying why — the same shape `parseAiActions` uses for AI
 * actions, and for the same reason. A malformed proposal costs the reader
 * the suggestion, never their working screen.
 *
 * ── Nothing here applies anything ────────────────────────────────────────
 *
 * `validateProposal` returns a description of changes for review. Applying
 * is a separate, explicit step (`applyProposal`) the UI calls only after
 * the reader approves. §33: no ambiguous or unsupported condition is ever
 * applied automatically.
 */

import type {
  ScreenCriteria, ScreenGroup, ScreenRule, ScreenOperator,
} from './screen-types'
import { isScreenGroup } from './screen-types'
import { getField, fieldAvailability } from './screen-fields'

/**
 * Bounds. A proposal larger than this is refused outright rather than
 * truncated, because a truncated screen is a different screen that still
 * looks complete.
 */
export const PROPOSAL_LIMITS = {
  /** Conditions across the whole tree. */
  maxConditions: 24,
  /** Nesting depth. Two is "groups of conditions"; more is a formula language. */
  maxDepth: 3,
  /** Characters in any single value, before parsing. */
  maxValueLength: 200,
  /** Entries in an `in` / `not_in` list. */
  maxCategoryValues: 40,
} as const

/** One change the model proposes to the current screen. */
export type ProposedChange =
  | { kind: 'add'; rule: ScreenRule; groupId?: string }
  | { kind: 'remove'; ruleId: string }
  | { kind: 'modify'; ruleId: string; rule: ScreenRule }
  | { kind: 'replace-all'; criteria: ScreenCriteria }
  | { kind: 'clear' }
  | { kind: 'set-combinator'; groupId: string; combinator: 'AND' | 'OR' }

/** A change that did not survive validation, and the reason. */
export interface RejectedChange {
  /** The raw change as received, for the "it asked for this" line. */
  raw: unknown
  /**
   * Machine-readable so the UI can group rejections, and because §34 needs
   * "entirely unsupported field" told apart from "bad value".
   */
  reason:
    | 'unknown-field'
    | 'field-unavailable'
    | 'unsupported-operator'
    | 'invalid-value'
    | 'reversed-range'
    | 'empty-category-list'
    | 'unknown-rule-id'
    | 'unknown-group-id'
    | 'too-large'
    | 'too-deep'
    | 'malformed'
  /** One sentence, written for an investor, naming the specific limitation. */
  message: string
}

/**
 * The envelope a proposal arrives in.
 *
 * `requestId` and `basedOnRevision` are what make a stale response
 * detectable; `organizationId` and `workspaceId` are what make a
 * cross-context response rejectable. All four are echoed by the caller, not
 * chosen by the model — a model-supplied organisation id would be a
 * caller-controlled authority claim, which is the thing CLAUDE.md's rule 6
 * exists to forbid.
 */
export interface ProposalEnvelope {
  requestId: string
  basedOnRevision: number
  organizationId: string | null
  workspaceId: string | null
  changes: unknown
}

/** What the caller knows to be true right now, to check the envelope against. */
export interface ProposalContext {
  requestId: string
  currentRevision: number
  organizationId: string | null
  workspaceId: string | null
  criteria: ScreenCriteria | null
}

export interface ValidatedProposal {
  accepted: ProposedChange[]
  rejected: RejectedChange[]
  /**
   * Set when the whole envelope was refused. The reader's screen is never
   * touched in this case and the UI should say why rather than silently
   * showing nothing.
   */
  refused?: {
    reason: 'stale-revision' | 'wrong-request' | 'wrong-organization' | 'wrong-workspace' | 'malformed'
    message: string
  }
}

// ── Envelope-level checks ───────────────────────────────────────────────

/**
 * Is this response still about the screen in front of the reader?
 *
 * The case this exists for: the reader asks ACT AI for an interpretation,
 * then edits a threshold by hand while it is thinking. The response arrives
 * describing the screen as it was. Applying it would silently discard the
 * newer manual edit — the reader's own work losing to a suggestion.
 *
 * Also the cross-context case: a response raised under one organisation or
 * one workspace must not land on another after the reader switches. That is
 * not a race, it is a tenancy boundary.
 */
export function checkEnvelope(
  envelope: ProposalEnvelope,
  context: ProposalContext,
): ValidatedProposal['refused'] | null {
  if (envelope.requestId !== context.requestId) {
    return {
      reason: 'wrong-request',
      message: 'This suggestion answers an earlier request and has been set aside.',
    }
  }
  // A response from a LATER revision cannot exist; treat it as malformed
  // rather than trusting a number the caller never issued.
  if (envelope.basedOnRevision !== context.currentRevision) {
    return {
      reason: 'stale-revision',
      message:
        'The screen changed while this suggestion was being prepared, so it has not been applied. '
        + 'Ask again to work from the current criteria.',
    }
  }
  if (envelope.organizationId !== context.organizationId) {
    return {
      reason: 'wrong-organization',
      message: 'This suggestion was prepared for a different organisation and has been discarded.',
    }
  }
  if (envelope.workspaceId !== context.workspaceId) {
    return {
      reason: 'wrong-workspace',
      message: 'This suggestion was prepared for a different workspace and has been discarded.',
    }
  }
  return null
}

// ── Change-level validation ─────────────────────────────────────────────

const countConditions = (g: ScreenGroup): number =>
  g.rules.reduce((n, r) => n + (isScreenGroup(r) ? countConditions(r) : 1), 0)

const depthOf = (g: ScreenGroup, d = 1): number =>
  g.rules.reduce((max, r) => (isScreenGroup(r) ? Math.max(max, depthOf(r, d + 1)) : max), d)

/** Every rule id in a tree, for validating remove/modify targets. */
export function ruleIdsIn(node: ScreenCriteria | null | undefined): Set<string> {
  const out = new Set<string>()
  if (!node) return out
  const walk = (g: ScreenGroup) => {
    for (const r of g.rules) {
      if (isScreenGroup(r)) walk(r)
      else out.add(r.id)
    }
  }
  walk(node)
  return out
}

/** Every group id in a tree, for validating combinator changes. */
export function groupIdsIn(node: ScreenCriteria | null | undefined): Set<string> {
  const out = new Set<string>()
  if (!node) return out
  const walk = (g: ScreenGroup) => {
    out.add(g.id)
    for (const r of g.rules) if (isScreenGroup(r)) walk(r)
  }
  walk(node)
  return out
}

/**
 * Validate one condition against the canonical registry.
 *
 * Returns the rule, or the reason it cannot be offered. The field registry
 * is the single source for what exists and what operators it takes — §15's
 * requirement that manual and AI screening share one definition, enforced
 * rather than documented.
 */
export function validateRule(raw: unknown): ScreenRule | RejectedChange {
  if (!raw || typeof raw !== 'object') {
    return { raw, reason: 'malformed', message: 'That condition could not be read.' }
  }
  const r = raw as Partial<ScreenRule>
  if (typeof r.field !== 'string' || typeof r.op !== 'string') {
    return { raw, reason: 'malformed', message: 'That condition is missing a field or an operator.' }
  }

  const field = getField(r.field)
  if (!field) {
    // Named, not dropped. §34: "Forward P/E is not currently available for
    // this universe" is useful; a screen quietly missing a condition is not.
    return {
      raw,
      reason: 'unknown-field',
      message: `“${r.field}” is not a field this screen can filter on.`,
    }
  }

  const availability = fieldAvailability(field)
  if (availability === 'unpopulated' || availability === 'requires-data') {
    return {
      raw,
      reason: 'field-unavailable',
      message:
        `${field.label} is not populated for any security, so a condition on it `
        + `cannot be evaluated.${field.availabilityNote ? ` ${field.availabilityNote}` : ''}`,
    }
  }

  if (!field.operators.includes(r.op as ScreenOperator)) {
    return {
      raw,
      reason: 'unsupported-operator',
      message: `${field.label} does not support “${r.op}”.`,
    }
  }

  const op = r.op as ScreenOperator
  const presence = op === 'is_empty' || op === 'is_not_empty'

  if (!presence) {
    const bad = validateValue(field.type, op, r.value, field.label)
    if (bad) return { raw, ...bad }
  }

  return {
    // A model-supplied id is not trusted as an identifier — it is only used
    // to correlate this rule with the explanation shown beside it.
    id: typeof r.id === 'string' && r.id ? r.id : newRuleId(),
    field: r.field,
    op,
    ...(presence ? {} : { value: r.value }),
  }
}

function validateValue(
  type: string,
  op: ScreenOperator,
  value: unknown,
  label: string,
): Pick<RejectedChange, 'reason' | 'message'> | null {
  const tooLong = (v: unknown) => typeof v === 'string' && v.length > PROPOSAL_LIMITS.maxValueLength

  if (op === 'in' || op === 'not_in') {
    if (!Array.isArray(value) || value.length === 0) {
      return {
        reason: 'empty-category-list',
        message: `${label} needs at least one value to compare against.`,
      }
    }
    if (value.length > PROPOSAL_LIMITS.maxCategoryValues) {
      return { reason: 'too-large', message: `${label} was given too many values to compare.` }
    }
    if (value.some(tooLong)) {
      return { reason: 'invalid-value', message: `One of the values for ${label} is too long.` }
    }
    return null
  }

  if (op === 'between') {
    if (!Array.isArray(value) || value.length !== 2) {
      return { reason: 'invalid-value', message: `${label} needs a low and a high value.` }
    }
    const [lo, hi] = value.map(Number)
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      return { reason: 'invalid-value', message: `${label} was given a range that is not numeric.` }
    }
    // A reversed range matches nothing and reads as a deliberate filter.
    if (lo > hi) {
      return {
        reason: 'reversed-range',
        message: `${label} was given a range that runs backwards (${lo} to ${hi}).`,
      }
    }
    return null
  }

  if (value == null || value === '') {
    return { reason: 'invalid-value', message: `${label} needs a value to compare against.` }
  }
  if (tooLong(value)) {
    return { reason: 'invalid-value', message: `The value for ${label} is too long.` }
  }

  if (type === 'number') {
    const n = Number(value)
    // NaN and Infinity both arrive as "a number" from a careless cast.
    if (!Number.isFinite(n)) {
      return { reason: 'invalid-value', message: `${label} needs a finite number.` }
    }
    if (op === 'within_last_days' && n < 0) {
      return { reason: 'invalid-value', message: `${label} cannot look back a negative number of days.` }
    }
    return null
  }

  if (type === 'date') {
    if (op === 'within_last_days') {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0) {
        return { reason: 'invalid-value', message: `${label} needs a number of days.` }
      }
      return null
    }
    if (Number.isNaN(new Date(String(value)).getTime())) {
      return { reason: 'invalid-value', message: `${label} was given a date that could not be read.` }
    }
  }

  return null
}

function newRuleId(): string {
  return (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `r-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

/**
 * Validate a whole proposal against the current screen and context.
 *
 * Partial acceptance is deliberate and is NOT automatic application: the
 * reader is shown what survived and what did not, and approves. §34 forbids
 * applying the supported part of a request as though the whole request had
 * been met, which is a presentation duty — this function's job is to make
 * the distinction available rather than to decide it.
 */
export function validateProposal(
  envelope: ProposalEnvelope,
  context: ProposalContext,
): ValidatedProposal {
  const refused = checkEnvelope(envelope, context)
  if (refused) return { accepted: [], rejected: [], refused }

  if (!Array.isArray(envelope.changes)) {
    return {
      accepted: [],
      rejected: [],
      refused: { reason: 'malformed', message: 'That suggestion could not be read.' },
    }
  }
  if (envelope.changes.length > PROPOSAL_LIMITS.maxConditions) {
    return {
      accepted: [],
      rejected: [],
      refused: {
        reason: 'malformed',
        message: `That suggestion proposes more than ${PROPOSAL_LIMITS.maxConditions} changes, which is more than a screen can take at once.`,
      },
    }
  }

  const knownRules = ruleIdsIn(context.criteria)
  const knownGroups = groupIdsIn(context.criteria)
  const accepted: ProposedChange[] = []
  const rejected: RejectedChange[] = []

  for (const raw of envelope.changes) {
    if (!raw || typeof raw !== 'object') {
      rejected.push({ raw, reason: 'malformed', message: 'One of the changes could not be read.' })
      continue
    }
    const c = raw as { kind?: unknown }

    switch (c.kind) {
      case 'clear':
        accepted.push({ kind: 'clear' })
        break

      case 'add': {
        const rule = validateRule((raw as { rule?: unknown }).rule)
        if ('reason' in rule) { rejected.push(rule); break }
        const groupId = (raw as { groupId?: unknown }).groupId
        if (typeof groupId === 'string' && !knownGroups.has(groupId)) {
          rejected.push({
            raw,
            reason: 'unknown-group-id',
            message: 'That condition was addressed to a group this screen does not have.',
          })
          break
        }
        accepted.push({
          kind: 'add',
          rule,
          ...(typeof groupId === 'string' ? { groupId } : {}),
        })
        break
      }

      case 'remove': {
        const ruleId = (raw as { ruleId?: unknown }).ruleId
        if (typeof ruleId !== 'string' || !knownRules.has(ruleId)) {
          // Silently ignoring this would make "remove the biotech exclusion"
          // report success over a screen that still excludes biotech.
          rejected.push({
            raw,
            reason: 'unknown-rule-id',
            message: 'That change refers to a condition this screen does not have.',
          })
          break
        }
        accepted.push({ kind: 'remove', ruleId })
        break
      }

      case 'modify': {
        const ruleId = (raw as { ruleId?: unknown }).ruleId
        if (typeof ruleId !== 'string' || !knownRules.has(ruleId)) {
          rejected.push({
            raw,
            reason: 'unknown-rule-id',
            message: 'That change refers to a condition this screen does not have.',
          })
          break
        }
        const rule = validateRule((raw as { rule?: unknown }).rule)
        if ('reason' in rule) { rejected.push(rule); break }
        // Keep the EXISTING id: the rule the reader can see keeps its
        // identity through an edit, so the builder does not blink it out and
        // back in and lose focus.
        accepted.push({ kind: 'modify', ruleId, rule: { ...rule, id: ruleId } })
        break
      }

      case 'set-combinator': {
        const groupId = (raw as { groupId?: unknown }).groupId
        const combinator = (raw as { combinator?: unknown }).combinator
        if (typeof groupId !== 'string' || !knownGroups.has(groupId)) {
          rejected.push({
            raw,
            reason: 'unknown-group-id',
            message: 'That change refers to a group this screen does not have.',
          })
          break
        }
        if (combinator !== 'AND' && combinator !== 'OR') {
          rejected.push({
            raw,
            reason: 'malformed',
            message: 'A group can only combine its conditions with AND or OR.',
          })
          break
        }
        accepted.push({ kind: 'set-combinator', groupId, combinator })
        break
      }

      case 'replace-all': {
        const criteria = (raw as { criteria?: unknown }).criteria
        const checked = validateTree(criteria)
        if ('reason' in checked) { rejected.push(checked); break }
        accepted.push({ kind: 'replace-all', criteria: checked })
        break
      }

      default:
        rejected.push({
          raw,
          reason: 'malformed',
          message: 'That change asks for something a screen cannot do.',
        })
    }
  }

  return { accepted, rejected }
}

/** Validate a whole replacement tree, conditions and shape alike. */
export function validateTree(raw: unknown): ScreenCriteria | RejectedChange {
  if (!raw || typeof raw !== 'object') {
    return { raw, reason: 'malformed', message: 'That screen could not be read.' }
  }
  const g = raw as Partial<ScreenGroup>
  if (g.combinator !== 'AND' && g.combinator !== 'OR') {
    return { raw, reason: 'malformed', message: 'That screen does not say how to combine its conditions.' }
  }
  if (!Array.isArray(g.rules)) {
    return { raw, reason: 'malformed', message: 'That screen has no conditions.' }
  }

  const rules: Array<ScreenRule | ScreenGroup> = []
  for (const node of g.rules) {
    if (node && typeof node === 'object' && 'combinator' in (node as object)) {
      const sub = validateTree(node)
      if ('reason' in sub) return sub
      rules.push(sub)
    } else {
      const rule = validateRule(node)
      if ('reason' in rule) return rule
      rules.push(rule)
    }
  }

  const tree: ScreenCriteria = {
    id: typeof g.id === 'string' && g.id ? g.id : newRuleId(),
    combinator: g.combinator,
    rules,
  }

  if (countConditions(tree) > PROPOSAL_LIMITS.maxConditions) {
    return {
      raw,
      reason: 'too-large',
      message: `That screen has more than ${PROPOSAL_LIMITS.maxConditions} conditions.`,
    }
  }
  if (depthOf(tree) > PROPOSAL_LIMITS.maxDepth) {
    return {
      raw,
      reason: 'too-deep',
      message: 'That screen nests its groups more deeply than the builder can show.',
    }
  }

  return tree
}

// ── Application, only after approval ────────────────────────────────────

/**
 * Apply approved changes to a screen.
 *
 * Pure, and applied in order. Every result is an ordinary `ScreenCriteria`
 * tree — the same one the manual builder edits and the same one the
 * deterministic engine evaluates. There is no separate AI screen and no
 * hidden AI condition, which is §32's requirement; it holds here because
 * this function has no way to produce anything else.
 *
 * A refinement touches only what it names: `add` does not clear, `modify`
 * does not reorder, `remove` leaves its siblings. Only an explicit `clear`
 * or `replace-all` discards the reader's other conditions.
 */
export function applyProposal(
  criteria: ScreenCriteria,
  changes: readonly ProposedChange[],
): ScreenCriteria {
  let next = criteria
  for (const change of changes) {
    switch (change.kind) {
      case 'clear':
        next = { ...next, rules: [] }
        break
      case 'replace-all':
        next = change.criteria
        break
      case 'add':
        next = addRule(next, change.rule, change.groupId ?? next.id)
        break
      case 'remove':
        next = removeRule(next, change.ruleId)
        break
      case 'modify':
        next = modifyRule(next, change.ruleId, change.rule)
        break
      case 'set-combinator':
        next = setCombinator(next, change.groupId, change.combinator)
        break
    }
  }
  return next
}

function addRule(group: ScreenGroup, rule: ScreenRule, groupId: string): ScreenGroup {
  if (group.id === groupId) return { ...group, rules: [...group.rules, rule] }
  return {
    ...group,
    rules: group.rules.map(r => (isScreenGroup(r) ? addRule(r, rule, groupId) : r)),
  }
}

function removeRule(group: ScreenGroup, ruleId: string): ScreenGroup {
  return {
    ...group,
    rules: group.rules
      .filter(r => isScreenGroup(r) || r.id !== ruleId)
      .map(r => (isScreenGroup(r) ? removeRule(r, ruleId) : r)),
  }
}

function modifyRule(group: ScreenGroup, ruleId: string, rule: ScreenRule): ScreenGroup {
  return {
    ...group,
    rules: group.rules.map(r => {
      if (isScreenGroup(r)) return modifyRule(r, ruleId, rule)
      return r.id === ruleId ? rule : r
    }),
  }
}

function setCombinator(
  group: ScreenGroup,
  groupId: string,
  combinator: 'AND' | 'OR',
): ScreenGroup {
  if (group.id === groupId) return { ...group, combinator }
  return {
    ...group,
    rules: group.rules.map(r => (isScreenGroup(r) ? setCombinator(r, groupId, combinator) : r)),
  }
}

/**
 * A short, human description of each accepted change, for the review step.
 *
 * Deliberately plain: it names the field, the operator and the value, so a
 * reader approving a screen is approving something they can read. It does
 * not assert what the screen will return — only the engine knows that, and
 * only after it runs.
 */
export function describeChange(change: ProposedChange): string {
  switch (change.kind) {
    case 'clear':
      return 'Clear every condition'
    case 'replace-all':
      return 'Replace the whole screen'
    case 'add':
      return `Add: ${describeRule(change.rule)}`
    case 'remove':
      return 'Remove a condition'
    case 'modify':
      return `Change to: ${describeRule(change.rule)}`
    case 'set-combinator':
      return `Combine that group with ${change.combinator}`
  }
}

export function describeRule(rule: ScreenRule): string {
  const field = getField(rule.field)
  const label = field?.label ?? rule.field
  const unit = field?.unit ? ` ${field.unit}` : ''
  if (rule.op === 'is_empty') return `${label} is empty`
  if (rule.op === 'is_not_empty') return `${label} is not empty`
  if (rule.op === 'between' && Array.isArray(rule.value)) {
    return `${label} between ${rule.value[0]} and ${rule.value[1]}${unit}`
  }
  if (Array.isArray(rule.value)) return `${label} ${rule.op} ${rule.value.join(', ')}`
  return `${label} ${rule.op} ${String(rule.value)}${unit}`
}
