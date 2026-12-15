/**
 * AI System V2 — the response-size policy.
 *
 * ── The problem this fixes ────────────────────────────────────────────────
 *
 * Today the only instruction about length is "Be concise and actionable",
 * buried in a 1,600-character system prompt in the edge function, with
 * `max_tokens` set to 4096 for every request regardless of what was asked.
 * Four other call sites bolt their own length hints onto the message text
 * ("2-3 sentences max", "brief but comprehensive"), so there are five
 * different answers to "how long should this be" and none of them is
 * enforced.
 *
 * ── The rule ──────────────────────────────────────────────────────────────
 *
 * One function decides verbosity, from the message and the purpose, before
 * the request leaves the client. It is pure and deterministic: the same
 * message always resolves to the same policy, which is what makes it
 * testable and what stops length from being a property of the model's mood.
 *
 * Brief is the default. Depth is opt-in, and opting in is something the user
 * does in words — the model never decides to write an essay.
 *
 * ── Where this lives and why ──────────────────────────────────────────────
 *
 * Client-side, because that is where it can be unit-tested and changed
 * without a function deploy, and because `max_tokens` has to be decided
 * before the request is built anyway. The edge function owns the DIRECTIVE
 * TEXT for each verbosity — one place, keyed by the union below — and a guard
 * test asserts the two cannot drift apart.
 */

export type AiVerbosity = 'brief' | 'standard' | 'deep'

/** The non-chat callers. Each has a fixed shape that is not a conversation. */
export type AiPurpose = 'chat' | 'analysis' | 'column' | 'snippet'

export interface AiResponsePolicy {
  verbosity: AiVerbosity
  /**
   * Hard cap handed to the provider. Not advisory — and not a length.
   *
   * This is a SAFETY STOP, not the thing that decides how long an answer is.
   * `targetAnswerChars` below is what decides that, via the directive the
   * edge function sends. The distinction stopped being academic on
   * 2026-12-14: these ceilings were set as though they were lengths (700 for
   * `brief`), adaptive thinking is billed against the same ceiling, and the
   * pane's own first suggested prompt came back as "I found 3 relevant
   * records but ran out of room before writing the answer." The reasoning had
   * spent the budget before a sentence was written.
   *
   * So: raise this freely to leave room for thinking plus the answer, and
   * change `targetAnswerChars` only when you actually intend a different
   * answer length. Providers bill what is generated, not what is permitted.
   * The full account is on `VERBOSITY_MAX_TOKENS` in
   * `supabase/functions/ai-chat/index.ts`, which is the value that binds —
   * this field is the client's mirror of it.
   */
  maxOutputTokens: number
  /** Soft cap the directive states, and the pane can use to offer "expand". */
  targetAnswerChars: number
  /** How many evidence items the envelope may carry. */
  maxEvidence: number
  /** How many recommended actions the envelope may carry. */
  maxActions: number
  /** Whether the model may attach a longer `analysis` block. */
  allowDeepBlock: boolean
  /** Why this verbosity was chosen. Diagnostic; never shown to the model. */
  rationale: string
}

/**
 * Phrases that mean "I want the long version".
 *
 * Explicit only. "Why" and "how" are not on this list on purpose: those are
 * the most common ordinary questions, and treating them as depth requests is
 * how a concise assistant turns back into an essay generator.
 */
const DEEP_PATTERNS: readonly RegExp[] = Object.freeze([
  /\bdeep[- ]?dive\b/i,
  /\bin (?:full|great|more) detail\b/i,
  /\bfull (?:analysis|write[- ]?up|breakdown|review)\b/i,
  /\bdetailed (?:analysis|write[- ]?up|breakdown|review|explanation)\b/i,
  /\bwrite (?:me )?(?:a|an) (?:memo|essay|report|write[- ]?up)\b/i,
  /\bcomprehensive\b/i,
  /\bthorough(?:ly)?\b/i,
  /\bwalk me through\b/i,
  /\bexplain (?:it )?(?:fully|at length)\b/i,
  /\blong[- ]form\b/i,
])

/**
 * Phrases that mean "even shorter than default".
 *
 * Separate from the default because a user who says "one line" has told you
 * something the default cannot express, and honouring it is most of what
 * makes an assistant feel like it is listening.
 */
const TERSE_PATTERNS: readonly RegExp[] = Object.freeze([
  /\bone[- ](?:line|sentence|word)\b/i,
  /\bin (?:a|one) (?:line|sentence|word)\b/i,
  /\b(?:just|only) (?:the )?(?:answer|number|verdict|call)\b/i,
  /\btl;?dr\b/i,
  /\bquick(?:ly)? (?:take|answer|read)\b/i,
  /\byes or no\b/i,
])

/**
 * Requests that name two opposed deliverables in one breath.
 *
 * "Come up with a bear and bull case for it" resolved to `brief`: a 600
 * character target, which is about ninety words for the pair. The words of
 * depth were absent, so the vocabulary rules above never fired, and the
 * answer was thin because it was told to be.
 *
 * The PAIR is the trigger, never the word. "What is the bear case?" is one
 * case and stays brief; a reader asking for both has asked for two things.
 */
const PAIRED_PATTERNS: readonly RegExp[] = Object.freeze([
  /\b(?:bear|bull)\s+and\s+(?:bull|bear)\b/i,
  /\bpros?\s+and\s+cons?\b/i,
  /\bboth\s+sides\b/i,
  /\b(?:case|argument)s?\s+for\s+and\s+against\b/i,
  /\bfor\s+and\s+against\b/i,
  /\bupside\s+and\s+downside\b/i,
  /\brisks?\s+and\s+opportunit(?:y|ies)\b/i,
  /\bbest\s+and\s+worst\s+case\b/i,
])

/**
 * One ask, counted.
 *
 * "Let's analyze LRCX, come up with what the market is thinking about it and
 * where we are with it in our process" is three questions wearing one
 * sentence, and it also resolved to `brief`.
 *
 * Markers rather than punctuation, because commas are how people write a
 * single thought and a comma count would escalate every rambling question.
 * It takes THREE to move the tier, which is what keeps an ordinary two-part
 * question ("what is it and why") at the default.
 *
 * Deliberately absent: a bare "why" or "how". The note on DEEP_PATTERNS
 * applies here with full force -- those are the most common ordinary
 * questions, and counting them is how a concise assistant turns back into an
 * essay generator. The marker has to be a REQUEST for a deliverable.
 */
const ASK_MARKERS: readonly RegExp[] = Object.freeze([
  /\banaly[sz]e\b/i,
  /\bcome up with\b/i,
  /\bwhat(?:'s| is| are| do| does)?\s+the\s+market\b/i,
  /\bwhere\s+(?:we|are we|do we)\b/i,
  /\bcompare\b/i,
  /\bsummari[sz]e\b/i,
  /\blay(?:\s+it)?\s+out\b/i,
  /\btell me\b/i,
  /\bwhat(?:'s| is| are)\s+(?:the|our|your)\b/i,
])

/** How many distinct asks make a message more than one question. */
const MULTI_ASK_THRESHOLD = 3

function askCount(text: string): number {
  let n = 0
  for (const marker of ASK_MARKERS) if (marker.test(text)) n += 1
  return n
}

const POLICIES: Readonly<Record<AiVerbosity, Omit<AiResponsePolicy, 'rationale'>>> = Object.freeze({
  brief: {
    verbosity: 'brief',
    maxOutputTokens: 2200,
    targetAnswerChars: 600,
    maxEvidence: 3,
    maxActions: 3,
    allowDeepBlock: false,
  },
  standard: {
    verbosity: 'standard',
    maxOutputTokens: 3000,
    targetAnswerChars: 1200,
    maxEvidence: 5,
    maxActions: 3,
    allowDeepBlock: false,
  },
  deep: {
    verbosity: 'deep',
    maxOutputTokens: 4096,
    targetAnswerChars: 1200,
    maxEvidence: 8,
    maxActions: 3,
    allowDeepBlock: true,
  },
})

/** Fixed policies for the callers that are not conversations. */
const PURPOSE_POLICIES: Readonly<Partial<Record<AiPurpose, AiVerbosity>>> = Object.freeze({
  snippet: 'brief',
  column: 'brief',
  analysis: 'standard',
})

export interface ResolvePolicyInput {
  message: string
  purpose?: AiPurpose
  /** A user-chosen override from the pane, when one exists. Always wins. */
  override?: AiVerbosity | null
}

/**
 * Decide how long the answer may be.
 *
 * Order: explicit override, then the fixed policy for a non-chat purpose,
 * then the message itself. Deterministic at every step — no clock, no
 * randomness, no model call.
 */
export function resolveResponsePolicy(input: ResolvePolicyInput): AiResponsePolicy {
  const { message, purpose = 'chat', override = null } = input

  if (override && POLICIES[override]) {
    return { ...POLICIES[override], rationale: `override:${override}` }
  }

  const fixed = PURPOSE_POLICIES[purpose]
  if (fixed) {
    return { ...POLICIES[fixed], rationale: `purpose:${purpose}` }
  }

  const text = typeof message === 'string' ? message : ''

  for (const pattern of TERSE_PATTERNS) {
    if (pattern.test(text)) {
      return {
        ...POLICIES.brief,
        /*
         * 1,800, not 300.
         *
         * `targetAnswerChars` is what makes a terse answer terse; this number
         * only decides whether the model is allowed to FINISH one. Adaptive
         * thinking is billed against the same ceiling and is not budgeted by
         * us, so a 300-token cap could be spent entirely on reasoning and
         * emit no sentence at all — the failure documented against
         * `VERBOSITY_MAX_TOKENS` in the edge function. Still the lowest tier,
         * so the ordering the cost ratchet asserts is unchanged.
         */
        maxOutputTokens: 1800,
        targetAnswerChars: 240,
        maxEvidence: 2,
        rationale: 'terse-request',
      }
    }
  }

  for (const pattern of DEEP_PATTERNS) {
    if (pattern.test(text)) {
      return { ...POLICIES.deep, rationale: 'explicit-depth-request' }
    }
  }

  /*
   * Shape, after the two vocabulary rules and before the default.
   *
   * After terse, because a reader who says "yes or no" has overridden the
   * shape. After deep, because a comprehensive bear and bull case is a
   * depth request that happens to also be paired. Before the default,
   * which is the whole point: these questions were getting six hundred
   * characters.
   *
   * `standard`, never `deep`. Neither of these shapes asked for an essay,
   * and `deep` is what carries the long analysis block.
   */
  for (const pattern of PAIRED_PATTERNS) {
    if (pattern.test(text)) {
      return { ...POLICIES.standard, rationale: 'paired-case-request' }
    }
  }

  if (askCount(text) >= MULTI_ASK_THRESHOLD) {
    return { ...POLICIES.standard, rationale: 'multi-part-request' }
  }

  return { ...POLICIES.brief, rationale: 'default' }
}

/**
 * The shape every default answer should take.
 *
 * Judgment, then the evidence behind it, then what to do about it. Stated
 * here rather than in the edge function so the pane, the tests and the prompt
 * all read the same three words.
 */
export const ANSWER_SHAPE = Object.freeze(['judgment', 'evidence', 'actions'] as const)

/** Every verbosity, for the drift guard against the edge function. */
export const AI_VERBOSITIES: readonly AiVerbosity[] = Object.freeze(
  (Object.keys(POLICIES) as AiVerbosity[]).sort(),
)
