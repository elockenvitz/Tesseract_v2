# F-020 — live verification sequence, for approval

**Nothing in this document has been run.** It is the exact sequence I propose,
written down so you can approve, amend or reject it before any paid request is
made. Every step that costs money is marked and priced.

---

## 0. The finding that has to come first

**The fix is merged and NOT deployed. Production still has the defect.**

I read the deployed source of `ai-chat` (v40, updated 2026-12-01) and grepped
it for the fix's symbols:

| Symbol | In deployed v40 |
|---|---|
| `thinking_delta` | **absent** |
| `signature_delta` | **absent** |
| `applyContentBlockDelta` | **absent** |
| `sanitizeAssistantContentForReplay` | **absent** |
| `countDroppedThinkingBlocks` | **absent** |
| `userFacingProviderError` | **absent** |

The same dump *does* contain `content_block_delta`, `input_json_delta` and
`text_delta`, which confirms I was reading real function source and not
metadata. So v40 handles exactly the two delta types it always handled and
neither of the two F-020 added.

That is the bug, intact, in production right now: a streamed thinking block
accumulates no text and no signature, and the next tool iteration echoes it
back to the API, which refuses the turn with

```
messages.1.content.0.thinking: each thinking block must contain thinking
```

**Consequence for this plan:** there is no point running a live verification
against v40, because it would simply reproduce the defect. **Step 1 is a
deploy, and the deploy needs your approval** — you ruled out Edge Function
deployment for the overnight window, so I did not do it.

---

## 1. Deploy `ai-chat` (requires your approval; no AI cost)

Deploy through the gated workflow, not from this laptop. `ai-chat` is already
on the allowlist, and the current v40 came through CI
(`entrypoint_path` = `/home/runner/work/...`), so the path is already the
right one.

```
gh workflow run deploy-edge-function.yml -f function=ai-chat
```

**Verify it took, before spending anything on the model.** A deploy that
silently did not happen would make every later step meaningless:

```
# version must increment past 40, and the symbols must appear
```

| Check | Expected |
|---|---|
| `version` | **41** or higher |
| `entrypoint_path` | still `/home/runner/work/...` (CI, not a laptop) |
| `thinking_delta` in source | **present** |
| `signature_delta` in source | **present** |
| `sanitizeAssistantContentForReplay` in source | **present** |

**Stop here if any row fails.** Nothing below is worth running against a
function that was not replaced.

---

## 2. The live checks

All four use the normal ACT AI chat surface in the app, signed in as you, in
your own organization. None of them needs a special harness.

Cost basis: `claude-sonnet-5-5`, and these are short conversations with a
couple of tool calls each. **I estimate well under $1 for all four runs
combined.** I have not run them, so that is an estimate from token shape, not
a measurement.

### Check 1 — the defect's own reproduction, which must now pass

**This is the only check that actually proves F-020 fixed.** It must force a
*tool call*, because the 400 only ever happened when the assistant turn was
echoed back on a second iteration.

> Prompt: **"What are my current portfolio holdings, and which position is
> largest relative to its conviction?"**

Why this prompt: it provably triggers the decisions/holdings tools, so the
loop runs at least twice, and it is close to the question that produced the
original failure.

| Outcome | Reading |
|---|---|
| A complete answer, no error banner | **PASS** — the turn replayed |
| `each thinking block must contain thinking` on screen | **FAIL** — unfixed, or the deploy did not take |
| Any other provider string shown verbatim | **FAIL** on the translation half (§Check 4) |

### Check 2 — the backstop did not have to fire

The fix has two layers: the delta handler (primary) and
`sanitizeAssistantContentForReplay` (backstop). If the backstop fires, the
primary layer missed a delta type — the answer still works, so **this failure
is invisible on screen** and only shows in the log.

After Check 1, read the function logs for:

```
ai-chat: dropped %d unreplayable thinking block(s) at tool iteration %d
```

| Outcome | Reading |
|---|---|
| line absent | **PASS** — the delta handler is complete |
| line present | **PARTIAL** — it works, but a delta type is unhandled. Report the count and iteration; this is a real follow-up, not a nit |

I consider this the most valuable check in the set, because it is the one
whose failure you could not otherwise see.

### Check 3 — a multi-turn conversation, not just one exchange

The original failure was `messages[1]`, i.e. the *second* message. A
single-exchange test can pass while replay is still broken deeper in a
conversation.

> Turn 1: **"Summarize my open recommendations."**
> Turn 2: **"Now compare the top two on conviction."**
> Turn 3: **"Which one would you size up, and why?"**

Each turn must complete. Turn 3 matters most — by then the history contains
several assistant turns, each potentially carrying a thinking block.

### Check 4 — the user never sees a provider validation string

Independent of whether replay works, `userFacingProviderError` must mean the
raw provider text is not what reaches the screen. The raw string stays in the
function log, which is the only place it is useful.

This one is hard to trigger deliberately without breaking something on
purpose, so I propose the honest version: **confirm from the Check 1-3 logs
that no raw provider string was echoed to the client**, and treat a
deliberately-induced 400 as out of scope unless you want it.

---

## 3. What this sequence does NOT prove

Stated plainly rather than left implied.

- It does not prove the bug is impossible, only that it does not occur on
  these paths. The delta handler is complete as far as the test suite's 401
  lines of fixtures go; a delta type the API adds later would reopen it, and
  Check 2's log line is the thing that would say so.
- It does not exercise `ai-chat`'s non-streaming path, if any consumer still
  uses one.
- The source-level gate that previously passed for this bug's entire life was
  a **source regex**. The unit tests now assert assembler behaviour against
  SSE fixtures instead, but no unit test can prove the deployed function is
  the one that was tested — which is why §1's version-and-symbol check exists
  and why it comes before any spending.

---

## 4. What I need from you

1. **Approval to deploy `ai-chat`** (§1). Without it, nothing else can run.
2. **Approval to spend on the four live checks** (§2) — my estimate is under
   $1 total, and I will report the actual usage.
3. Optional: say whether you want Check 4's deliberate 400 induced, or
   whether the log-reading version is enough.

I will not run any of it until you say so.
