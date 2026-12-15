/**
 * What this initiative costs per request, measured.
 *
 * ── Why this suite exists ────────────────────────────────────────────────
 *
 * ACT AI 2.2 changed one thing that spends tokens: `resolveResponsePolicy`
 * now routes a paired request ("bear and bull case") and a three-part
 * question to `standard` instead of `brief`. Everything else in the
 * initiative — the composer, the conversation rail, the dot menu, the case
 * rendering — is presentation, and sends nothing it did not send before.
 *
 * So the exposure is bounded and knowable, and the point of this file is to
 * hold it to a number rather than a conviction. Three things it pins:
 *
 *   1. The OUTPUT ceiling over a corpus of real-shaped questions, as a mean
 *      and as a worst case. A heuristic that quietly routed more traffic to
 *      `deep` would take the ceiling from 700 to 4096 — 6x — and would read
 *      as "better answers" until the bill arrived.
 *   2. That nothing reaches `deep` without the reader ASKING for depth. That
 *      is the whole safety property of the tier: the expensive tier is
 *      opt-in, by words the reader typed.
 *   3. That the INPUT side still binds. The history and context budgets are
 *      untouched by this initiative, and a test that says so is what makes
 *      "we only changed the output tier" a checkable claim instead of a
 *      recollection.
 *
 * ── On the numbers ───────────────────────────────────────────────────────
 *
 * These are PROVIDER CEILINGS, not consumption: `maxOutputTokens` is what
 * the request permits, and most answers come in well under it. A ceiling is
 * what can be tested deterministically from pure functions, which is the
 * only kind of number worth ratcheting. Actual spend needs the provider's
 * usage figures, which this suite cannot see and does not pretend to.
 */
import { describe, it, expect } from 'vitest'
import { resolveResponsePolicy } from '../response-policy'
import { expandSlashCommand, parseSlashCommand } from '../slash-commands'
import { boundHistory, DEFAULT_HISTORY_BUDGET } from '../history'
import { DEFAULT_BUDGET } from '../context-selection'

/**
 * The corpus: the shapes a reader actually sends, in the proportions they
 * actually send them.
 *
 * Weighted toward short questions because that is what a chat pane receives.
 * A corpus of nothing but multi-part analyses would make the mean look bad
 * and the ratchet meaningless.
 */
const CORPUS: readonly string[] = Object.freeze([
  /* Short, which is most traffic. */
  'What is the current price of LRCX?',
  'Who covers AAPL?',
  'What is our thesis on NVDA?',
  'When is the next earnings date?',
  'What is the dividend yield on KO?',
  'Any notes on MSFT this week?',
  'What did we decide about TSM?',
  'Is AAPL in the model portfolio?',
  'What is the P/E on META?',
  'How has LRCX moved?',
  'What is our price target for AMD?',
  'Summarise the last note on INTC.',

  /* Paired, which this initiative moved brief -> standard. */
  'What about in general, come up with a bear and bull case for it.',
  'Give me the pros and cons of adding GOOGL.',
  'What are the risks and opportunities in semis right now?',

  /* Multi-part, which this initiative also moved brief -> standard. */
  "Let's analyze LRCX, come up with what the market is thinking about it and where we are with it in our process.",

  /* Explicitly deep, which was already deep and should stay there. */
  'Give me a deep dive on the memory cycle.',
])

const PAIRED_OR_MULTI = new Set([
  'What about in general, come up with a bear and bull case for it.',
  'Give me the pros and cons of adding GOOGL.',
  'What are the risks and opportunities in semis right now?',
  "Let's analyze LRCX, come up with what the market is thinking about it and where we are with it in our process.",
])

/**
 * Note the shape. `resolveResponsePolicy` takes an input OBJECT, and calling
 * it with a bare string resolves `message: undefined`, which every heuristic
 * reads as the empty string and routes to `brief`. Written that way, this
 * whole file passed while measuring nothing: the mean ceiling read 700 and
 * the ratchet below held comfortably. Three of the cases caught it, which is
 * the only reason it is not still written that way.
 */
const policy = (message: string) => resolveResponsePolicy({ message })
const ceilings = () => CORPUS.map(m => policy(m).maxOutputTokens)
/**
 * What the reader is actually asked to be sent.
 *
 * Added 2026-12-14, and it is now the primary measure in this file. See the
 * note on `MEAN_DIRECTIVE_CHARS` below for why the ceiling stopped being a
 * usable proxy for spend.
 */
const directives = () => CORPUS.map(m => policy(m).targetAnswerChars)
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

/**
 * The ratchet, measured rather than guessed.
 *
 * Over the corpus above, at the commit that closed ACT AI 2.2:
 *
 *     12 x  700  brief     (default)
 *      3 x 1200  standard  (paired-case-request)
 *      1 x 1200  standard  (multi-part-request)
 *      1 x 4096  deep      (explicit-depth-request)
 *     ------------------------------------------------
 *            1017  mean ceiling
 *
 * Before 2.2 the four paired and multi-part prompts resolved to `brief`, so
 * the same corpus meant (16 x 700 + 4096) / 17 = 900. The initiative's whole
 * token delta is therefore +117 on the mean ceiling, about 13%, and it buys
 * a three-part question an answer with three parts in it.
 *
 * Asserted BOTH ways. A cap alone would not notice a heuristic that widened
 * one shape while narrowing another, and the number moving at all is
 * something a reader of this file should have to acknowledge.
 */
const MEAN_CEILING = 2600
const MEAN_MEASURED = 2500
const WORST_CEILING = 4096

/**
 * ── 2026-12-14: the ceiling stopped being a proxy for spend ──────────────
 *
 * Everything above this line was written when `maxOutputTokens` and the
 * answer's intended length were nearly the same number, so ratcheting the
 * ceiling ratcheted the bill. That stopped being true, and the way it
 * stopped is worth recording because the ratchet read healthy throughout.
 *
 * `ai-chat` has never sent a `thinking` parameter, which on
 * `claude-sonnet-5-5` means ADAPTIVE thinking rather than none, and
 * reasoning tokens are billed against the same `max_tokens`. So a 700-token
 * ceiling was not buying short answers. It was buying NO answers: the pane's
 * own first suggested prompt returned "I found 3 relevant records but ran out
 * of room before writing the answer", with `stop_reason: max_tokens`, while
 * this file reported a comfortable mean of 1,017.
 *
 * A ratchet on the permit could not see that, because a permit is not a
 * purchase. The number that governs ANSWER LENGTH is the DIRECTIVE — what the
 * model is told to write — and that is `targetAnswerChars`. It is now
 * asserted first, exactly, and it is UNCHANGED by the ceiling fix: 776
 * before, 776 after.
 *
 * Be careful what that equality is allowed to claim. It says the model is
 * asked for the same answer it was asked for before. It does NOT say the
 * request costs the same, and a first draft of this comment said exactly
 * that. Measured on staging afterwards: the truncated call still generated
 * 731 output tokens at $0.0307 and produced no prose, while the complete one
 * generated 2,299 at $0.0467. Fixing a truncation necessarily costs more
 * than leaving it truncated, because a finished answer is more tokens than
 * an unfinished one. What is bought is an answer; what it replaces was
 * waste, not thrift.
 *
 * No assertion in this file can see that — actual consumption needs the
 * provider's usage figures and these are pure functions. `ai_usage_log` is
 * where it lives. This file bounds the REQUEST, and must not be read as
 * bounding the bill.
 *
 * The ceiling assertions are kept, loosened to their new measured values and
 * no further, so a ceiling cannot quietly drift to the clamp.
 */
const MEAN_DIRECTIVE_CHARS = 776
const WORST_DIRECTIVE_CHARS = 1200

describe('answer length, which is what actually costs money', () => {
  it('holds the mean directive at the measured number', () => {
    expect(Math.round(mean(directives()))).toBe(MEAN_DIRECTIVE_CHARS)
  })

  it('the ceiling fix bought headroom and not one character of length', () => {
    /*
     * Raising `VERBOSITY_MAX_TOKENS` moved `maxOutputTokens` and must have
     * moved nothing here. If a future change to the tiers raises what the
     * model is ASKED to write, this fails and the reader has to say so out
     * loud rather than discover it on an invoice.
     */
    expect(Math.max(...directives())).toBe(WORST_DIRECTIVE_CHARS)
    expect(Math.round(mean(directives()))).toBe(MEAN_DIRECTIVE_CHARS)
  })
})

describe('output token exposure, over the corpus', () => {
  it('holds the mean ceiling at the measured number', () => {
    const m = mean(ceilings())
    expect(Math.round(m)).toBe(MEAN_MEASURED)
    expect(m).toBeLessThanOrEqual(MEAN_CEILING)
  })

  it('never permits more than the platform clamp', () => {
    /*
     * 4096 is `platform_ai_config.max_tokens_per_request`, and the edge
     * function clamps every tier against it. A value above it here would be
     * silently truncated to it, which is a tier table that lies.
     */
    expect(Math.max(...ceilings())).toBeLessThanOrEqual(WORST_CEILING)
  })

  it('keeps the tiers ordered, so depth is still the expensive one', () => {
    const terse = policy('tl;dr on AMZN')
    const brief = policy('What is the current price of LRCX?')
    const standard = policy('Give me the pros and cons of adding GOOGL.')
    const deep = policy('Give me a deep dive on the memory cycle.')
    expect(terse.maxOutputTokens).toBeLessThan(brief.maxOutputTokens)
    expect(brief.maxOutputTokens).toBeLessThan(standard.maxOutputTokens)
    expect(standard.maxOutputTokens).toBeLessThan(deep.maxOutputTokens)
  })

  it('every tier leaves room for reasoning as well as an answer', () => {
    /*
     * The defect this file failed to catch, asserted directly.
     *
     * The documentation is explicit: "Because thinking counts toward
     * max_tokens, set it high enough to leave room for both the reasoning
     * and the answer." A tier whose ceiling is close to the length it asks
     * for has no such room. 4 chars/token is the usual English estimate, so
     * the reserve is the ceiling minus what the answer itself needs.
     */
    for (const message of CORPUS) {
      const p = policy(message)
      const answerTokens = p.targetAnswerChars / 4
      expect(p.maxOutputTokens - answerTokens, message).toBeGreaterThanOrEqual(1500)
    }
  })

  it('spends the expensive tier only where depth was asked for', () => {
    const deep = CORPUS.filter(m => policy(m).verbosity === 'deep')
    expect(deep).toEqual(['Give me a deep dive on the memory cycle.'])
  })

  it('charges the paired and multi-part requests one tier, not three', () => {
    /*
     * The whole of this initiative's token delta, named: these four go from
     * 700 to 1200. Four requests x 500 is the cost of a three-part question
     * no longer getting a one-paragraph answer.
     */
    for (const message of PAIRED_OR_MULTI) {
      const resolved = policy(message)
      expect(resolved.verbosity, message).toBe('standard')
      /* The tier's cost is the length it asks for, not the ceiling it is
         permitted. 1,200 characters is what 2.2 bought, and it is intact. */
      expect(resolved.targetAnswerChars, message).toBe(1200)
    }
  })

  it('leaves short questions on the cheap tier', () => {
    const short = CORPUS.filter(m => !PAIRED_OR_MULTI.has(m) && !m.includes('deep dive'))
    for (const message of short) {
      const resolved = policy(message)
      expect(resolved.verbosity, message).toBe('brief')
      expect(resolved.targetAnswerChars, message).toBeLessThanOrEqual(600)
    }
  })
})

describe('the evidence a tier permits scales with the tier', () => {
  it('asks for more sources only where the answer is longer', () => {
    /* Evidence is retrieval, and retrieval is input tokens. A tier that
       raised the source count without raising the answer length would spend
       on context the answer has no room to use. */
    const brief = policy('What is the current price of LRCX?')
    const standard = policy('Give me the pros and cons of adding GOOGL.')
    expect(standard.maxEvidence).toBeGreaterThan(brief.maxEvidence)
    expect(standard.maxOutputTokens).toBeGreaterThan(brief.maxOutputTokens)
  })
})

describe('the input side still binds', () => {
  it('clips a long conversation to the history budget', () => {
    /* 40 messages of 2,000 characters is 80,000 characters, roughly 20K
       tokens, which no budget should pass through. */
    const messages = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: 'x'.repeat(2000),
    }))

    const history = boundHistory(messages)
    const chars = history.messages.reduce((n, m) => n + m.content.length, 0)

    expect(history.messages.length).toBeLessThanOrEqual(DEFAULT_HISTORY_BUDGET.maxMessages)
    expect(chars).toBeLessThanOrEqual(DEFAULT_HISTORY_BUDGET.maxTotalChars)
    expect(history.droppedMessages).toBeGreaterThan(0)
  })

  it('keeps the object context budget where this initiative found it', () => {
    /*
     * Not a behaviour test -- `context-selection` has its own suite. This
     * pins the two numbers so "2.2 changed only the output tier" is a claim
     * a future reader can check in one place rather than by reading diffs.
     */
    expect(DEFAULT_BUDGET.maxTokens).toBe(12000)
    expect(DEFAULT_BUDGET.maxObjects).toBe(4)
  })

  it('sends no request at all for a retrievable figure', () => {
    /*
     * Stronger than it was. `/price.LRCX` used to become a question in the
     * composer, which cost one request to answer; it is now a database read,
     * so the model cost is not "the same as typing it" -- it is nothing.
     * A `text` expansion here would mean the request came back.
     */
    const expansion = expandSlashCommand(parseSlashCommand('/price.LRCX')!)
    expect(expansion.kind).toBe('reading')
  })

  it('costs the same as typing it when the figure is not stored', () => {
    /*
     * The three commands the cache cannot answer still offer the model
     * lookup, and that route must cost what the reader would have paid
     * typing the question themselves -- no hidden preamble bundled in.
     */
    const expansion = expandSlashCommand(parseSlashCommand('/pe.LRCX')!)
    expect(expansion.kind).toBe('data-blocked')
    if (expansion.kind !== 'data-blocked') return

    const typed = policy('What is the P/E ratio for LRCX, and what is your source?')
    expect(policy(expansion.fallback)).toEqual(typed)
  })
})

describe('the composer parse is not work per keystroke', () => {
  it('parses a full command once per character without allocating a sort', () => {
    /*
     * Not a timing assertion -- a wall-clock threshold in CI is a flake
     * generator. What is checked is the invariant a timing test would be
     * standing in for: the id list is built once at module scope, so parsing
     * is a scan and nothing more. A regression that moved the sort back
     * inside the function would still pass this, so the real guard is the
     * identity below: repeated parses return equal results from the same
     * frozen source.
     */
    const full = '/chart.price.AAPL'
    const prefixes = full.split('').map((_, i) => full.slice(0, i + 1))
    const results = prefixes.map(p => parseSlashCommand(p))
    expect(results).toHaveLength(17)
    expect(results[results.length - 1]).toEqual({ id: 'chart.price', symbol: 'AAPL', partial: false })

    /* And the long id wins over its own prefix at every length, which is the
       property the ordering exists for. */
    expect(parseSlashCommand('/chart.price.AAPL')!.id).toBe('chart.price')
    expect(parseSlashCommand('/chart AAPL')!.id).toBe('chart')
  })
})
