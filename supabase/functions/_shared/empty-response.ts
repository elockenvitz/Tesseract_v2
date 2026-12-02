/**
 * What to say when the model produced no prose.
 *
 * ── The case this exists for, measured in production ──────────────────────
 *
 * 2026-12-02, conversation 7712bb80, ai-chat v41, Tesseract Demo. Two turns:
 *
 *   1. "List the three largest positions by weight in Concentrated Quality"
 *      -> "$MSFT 14.5%, $COST 12.5%, $V 11.5%". Correct, matching the
 *      database exactly, with the 29 Nov 2026 snapshot named.
 *
 *   2. "For the largest of those three, what open decisions or
 *      recommendations exist?"
 *      -> "I wasn't able to put together a response. Try rephrasing the
 *         question."     ... rendered directly beside "8 sources".
 *
 * The second turn had done almost everything right. It resolved "the largest
 * of those three" to MSFT from conversation history, called `get_portfolio`,
 * `get_decisions` and `get_pending_decisions`, and retrieved 8 records --
 * among them "ADD MSFT awaiting a ruling, waiting 1d", which IS the answer to
 * the question asked.
 *
 * Then it said it had nothing, and told the reader to rephrase.
 *
 * Both halves of that were wrong:
 *
 *   - "wasn't able" implies nothing was found. Eight records were found, and
 *     the client was already listing them underneath the sentence.
 *   - "try rephrasing" is advice that cannot work. The turn ended because the
 *     final assistant message was CUT OFF -- with thinking enabled and
 *     max_tokens at 4096, a turn carrying a 13.8k-char prompt plus three tool
 *     results can exhaust its budget before emitting any prose. Rephrasing
 *     the same question spends another request and hits the same ceiling.
 *
 * The caller could not tell those cases apart, because `stop_reason` was read
 * for one comparison and then discarded. This module is the decision, made
 * explicit and tested, so a truncation reads as a truncation.
 */

/** Why the model stopped, as the provider reported it. */
export type StopReason = string | null | undefined;

export interface EmptyResponseInput {
  /** The provider's last `stop_reason`. `max_tokens` means truncated. */
  stopReason: StopReason;
  /**
   * How many records the tool calls actually retrieved. The client renders
   * these regardless, so a message that does not acknowledge them reads as
   * "found nothing" while the reader is looking at a list of what was found.
   */
  sourceCount: number;
}

export interface EmptyResponseVerdict {
  /** The sentence shown to the reader. */
  text: string;
  /**
   * Why it was chosen. Distinct values rather than a boolean, so the log and
   * the tests can name the case instead of inferring it from wording.
   */
  cause: "truncated" | "no_synthesis" | "nothing_found";
}

/**
 * Choose the message for a turn that ended with no prose.
 *
 * Pure, so the choice is testable without a provider, a network or a Deno
 * runtime. `ai-chat/index.ts` is a `serve()` entrypoint and cannot be
 * imported from the test runner, which is the whole reason this lives here
 * rather than inline.
 */
export function describeEmptyResponse(input: EmptyResponseInput): EmptyResponseVerdict {
  const found = Number.isFinite(input.sourceCount) && input.sourceCount > 0
    ? Math.trunc(input.sourceCount)
    : 0;
  const record = found === 1 ? "record" : "records";

  // Truncation. The reader's remedy is a shorter question or opening the
  // records -- never a rephrase of the same length.
  if (input.stopReason === "max_tokens") {
    return {
      cause: "truncated",
      text: found > 0
        ? `I found ${found} relevant ${record} but ran out of room before writing the answer. The sources below are what I retrieved. Ask about one of them specifically, or open them directly.`
        : "I ran out of room before writing an answer. Try a shorter or more specific question.",
    };
  }

  // Not truncated, but evidence was gathered. Still must not claim it found
  // nothing, because the sources are on screen.
  if (found > 0) {
    return {
      cause: "no_synthesis",
      text: `I retrieved ${found} relevant ${record} but could not turn them into an answer. The sources below are what I found.`,
    };
  }

  // Genuinely nothing. This is the only case the original wording fitted.
  return {
    cause: "nothing_found",
    text: "I wasn't able to put together a response. Try rephrasing the question.",
  };
}
