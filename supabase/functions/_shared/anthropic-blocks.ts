/**
 * Assembling Anthropic streaming content blocks, and replaying them.
 *
 * ── The defect this exists to fix (F-020) ────────────────────────────────
 *
 * A multi-turn ACT AI request failed with HTTP 400:
 *
 *   messages.1.content.0.thinking: each thinking block must contain thinking
 *
 * `messages[1]` is the assistant turn that `ai-chat` pushes back into the
 * conversation when the model asks for a tool, and `content[0]` is a
 * `thinking` block. The block was sent back empty and unsigned, so the API
 * refused the whole request and the user saw the raw validation string.
 *
 * Three facts produce it, and all three are needed:
 *
 *  1. `ai-chat` sends NO `thinking` parameter. On `claude-sonnet-5-5` that
 *     does not mean thinking is off — omitting it runs ADAPTIVE thinking.
 *     So every response can open with a `thinking` block whether or not we
 *     asked for one.
 *
 *  2. `thinking.display` defaults to "omitted" on that model, so the block
 *     arrives with `thinking: ""` and ONLY the `signature` populated. An
 *     empty `thinking` string is normal and correct; the signature is the
 *     part that carries the content.
 *
 *  3. The SSE assembler stored `content_block_start` verbatim and then
 *     handled only `text_delta`, `input_json_delta` and `citations_delta`.
 *     `signature_delta` — which is how the signature actually arrives —
 *     was dropped on the floor. The block we kept was therefore
 *     `{type:'thinking', thinking:''}` with no signature: empty text AND
 *     nothing signed, which is precisely the shape the API rejects.
 *
 * The documented contract is "echo the assistant message exactly as
 * received" and "pass thinking blocks back complete and unmodified"
 * (platform.claude.com/docs/en/build-with-claude/thinking-tool-workflows).
 * We were not modifying the block on purpose — we were failing to finish
 * building it. So the fix is to finish building it, not to strip it.
 *
 * The NON-streaming path never had this bug: it does `await response.json()`
 * and hands `data.content` straight back, signature intact. That is why
 * three contextual requests in the same session succeeded and one failed —
 * the failing one was streaming with a tool call.
 *
 * ── Why there is a replay guard as well ──────────────────────────────────
 *
 * `sanitizeAssistantContentForReplay` drops a thinking block that has
 * neither text nor a signature. That is not "stripping signed thinking":
 * a block with no signature and no text carries no reasoning to lose, and
 * sending it is a guaranteed 400 that discards the entire turn including
 * the tool results we just paid to compute. A block with EITHER a
 * signature or text is passed through byte-identically.
 *
 * It is a backstop, not the fix. If a future API version adds another
 * delta type we do not handle, the symptom becomes one lost thinking block
 * instead of a dead conversation — and `countDroppedThinkingBlocks` makes
 * it visible in the function log rather than silent.
 */

/** A content block as the API sends it. Shape is the provider's, not ours. */
export interface AnthropicBlock {
  type: string;
  text?: string;
  thinking?: string;
  signature?: string;
  data?: string;
  input?: unknown;
  citations?: unknown[];
  [key: string]: unknown;
}

/**
 * Applies one `content_block_delta` to the block being assembled, in place.
 *
 * Returns the text to emit to the reader, or `null` when this delta
 * produces nothing a reader should see. Thinking deltas return `null` on
 * purpose: reasoning is not the answer, and ACT AI renders only the answer.
 */
export function applyContentBlockDelta(
  block: AnthropicBlock,
  delta: Record<string, unknown> | null | undefined,
): string | null {
  if (!block || !delta) return null;

  switch (delta.type) {
    case "text_delta": {
      const chunk = typeof delta.text === "string" ? delta.text : "";
      block.text = (block.text ?? "") + chunk;
      return chunk;
    }

    // The reason F-020 existed. `thinking` accumulates exactly like `text`.
    case "thinking_delta": {
      const chunk = typeof delta.thinking === "string" ? delta.thinking : "";
      block.thinking = (block.thinking ?? "") + chunk;
      return null;
    }

    // The signature arrives in its own delta, AFTER content_block_start.
    // It is the field that makes a display:"omitted" thinking block valid
    // on replay, so losing it is what produced the 400. Assigned, never
    // concatenated: the API sends the whole signature in one delta, and
    // appending a second copy would corrupt a value we must not alter.
    case "signature_delta": {
      if (typeof delta.signature === "string") block.signature = delta.signature;
      return null;
    }

    case "input_json_delta":
      // Accumulated by the caller in its own map — a tool_use input is only
      // parseable once the block closes.
      return null;

    case "citations_delta": {
      if (delta.citation) {
        block.citations = [...(block.citations ?? []), delta.citation];
      }
      return null;
    }

    default:
      // An unknown delta type leaves the block as it stands rather than
      // guessing. `sanitizeAssistantContentForReplay` is the net below it.
      return null;
  }
}

/**
 * True when a thinking block carries nothing the API will accept and
 * nothing we would be sorry to lose.
 *
 * A `redacted_thinking` block is NEVER incomplete by this test — it is
 * delivered whole at `content_block_start` as encrypted `data` and has no
 * `thinking` field by design.
 */
export function isUnreplayableThinkingBlock(block: AnthropicBlock | null | undefined): boolean {
  if (!block || block.type !== "thinking") return false;
  const hasText = typeof block.thinking === "string" && block.thinking.length > 0;
  const hasSignature = typeof block.signature === "string" && block.signature.length > 0;
  return !hasText && !hasSignature;
}

/**
 * The assistant content to echo back, with unreplayable thinking blocks
 * removed and everything else passed through untouched.
 *
 * Returns the SAME array instance when nothing needed dropping, so the
 * common case is provably byte-identical to what the API sent.
 */
export function sanitizeAssistantContentForReplay(
  content: AnthropicBlock[] | null | undefined,
): AnthropicBlock[] {
  if (!Array.isArray(content)) return [];
  if (!content.some(isUnreplayableThinkingBlock)) return content;
  return content.filter(b => !isUnreplayableThinkingBlock(b));
}

/** How many blocks `sanitizeAssistantContentForReplay` would drop. For logging. */
export function countDroppedThinkingBlocks(
  content: AnthropicBlock[] | null | undefined,
): number {
  if (!Array.isArray(content)) return 0;
  return content.filter(isUnreplayableThinkingBlock).length;
}

/**
 * Turns a provider error into something a person can act on.
 *
 * The raw string reached the user because the handler returned
 * `(error as Error).message` verbatim. "messages.1.content.0.thinking: each
 * thinking block must contain thinking" tells a user nothing and tells them
 * it in the provider's vocabulary. Each case below names what happened and
 * what to do next; anything unrecognised keeps the generic sentence rather
 * than inventing a diagnosis.
 *
 * Returns `null` when the message should pass through as-is — auth and
 * billing failures are already actionable and are matched elsewhere by
 * `looksLikeAuthFailure`, which must keep seeing them.
 */
export function userFacingProviderError(raw: string | null | undefined): string | null {
  const msg = String(raw ?? "");
  if (!msg) return null;

  // The F-020 class: we sent a malformed conversation. The user did nothing
  // wrong and retrying the same question is the correct advice.
  if (/thinking block must contain thinking/i.test(msg)
      || /content\.\d+\.thinking/i.test(msg)
      || /thinking\.signature/i.test(msg)) {
    return "Something went wrong assembling this conversation, so the assistant could not continue it. Your question was not lost — ask it again and it should go through. If it keeps happening, start a new conversation.";
  }

  if (/\bmax_tokens\b/i.test(msg) && /credit|exceed/i.test(msg)) {
    return "This answer was too long for the assistant's current limit. Try a narrower question, or ask for a shorter answer.";
  }

  if (/prompt is too long|exceeds? the maximum|context[_ ]length/i.test(msg)) {
    return "This conversation has grown too long for the assistant to continue. Start a new conversation, or detach some of the attached context.";
  }

  if (/rate[_ ]limit|overloaded|529/i.test(msg)) {
    return "The assistant is busy right now. Wait a moment and ask again.";
  }

  return null;
}
