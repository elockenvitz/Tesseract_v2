# ACT AI — product and architecture proposal

**Status: proposal for review. Nothing in here is implemented.**

Scope: what ACT AI should be, and what has to change structurally to let it be
that. Written to be decided on, not admired — every claim below is measured
against production, and where I could not measure something I say so.

---

## The finding that should set the agenda

ACT AI's engineering is years ahead of its usage.

| Measured on production, all time | Value |
|---|---|
| Total AI spend, ever | **$0.71** |
| Requests, ever | **45** |
| Conversations | 18 |
| **Distinct users** | **3** |
| Requests in the last 30 days | 16 |
| Last request | 2026-12-08 |

Against that: a 4,775-line Edge Function, 36 modules and 8,224 lines in
`src/lib/ai`, structured tool use with input schemas, a three-state retrieval
contract, a per-model pricing table, cache accounting, and a platform/BYOK
entitlement split.

**The constraint on ACT AI's value is not model capability, and it is not
cost.** At $0.71 of lifetime spend, cost is not a variable yet. The constraint
is that almost nobody uses it. A proposal that makes the model smarter or the
architecture cleaner without addressing that is answering the wrong question.

So this proposal leads with why it is not used, and treats the architecture as
the thing that has to support the answer.

---

## 1. What the usage data says people actually do

| Mode | Purpose | Requests | Avg latency | Avg cost |
|---|---|---|---|---|
| BYOK | chat | 17 | **14,861 ms** | $0.0279 |
| BYOK | snippet | 12 | 741 ms | $0.0007 |
| Platform | chat | 9 | 6,217 ms | $0.0246 |
| Platform | snippet | 7 | 663 ms | $0.0006 |

Three things fall out of this table, and they are the whole product argument.

### 1.1 Chat is slow enough to be a different product from snippets

Snippets return in **0.7 seconds** and cost **$0.0007**. Chat takes **6 to 15
seconds** and costs **$0.025** — roughly 40x the cost and 10x to 20x the wait.

These are not two settings of one feature. A 0.7-second response is something
you use inside a thought. A 15-second response is something you ask for and
then go and do something else. The product currently presents both as "ACT AI"
and they behave nothing alike.

### 1.2 Bringing your own key buys you the worst experience

BYOK chat averages **14.9 seconds** against platform chat's **6.2 seconds** —
**2.4x slower** for the same purpose.

I have not isolated the cause and will not guess at it in a proposal. It is
worth stating plainly that the current incentive is backwards: the user who
supplies their own key, and therefore costs the business nothing, waits more
than twice as long as the one billed to the platform.

### 1.3 Prompt caching is roughly breaking even, not paying off

Cache reads **125,789** tokens against cache writes **117,229** — about 1.07
reads per write. Caching pays off when a written prefix is read many times; at
~1:1 it is close to a wash, and a cache write is priced *above* a normal input
token.

With 45 requests across 18 conversations this may simply be too small a sample
to amortize anything. I would not act on this number alone, but I would
instrument it before adding more cached context, because the obvious
"give the model more context" move makes this ratio worse, not better.

---

## 2. Why it is not used — my read

I can measure the usage and the latency. I cannot measure intent from the
database, so this section is argument, flagged as such.

**The product asks the user to start a conversation.** Every one of the 45
requests was initiated by a person who decided to ask the AI something. That is
a high bar in a working day: you have to stop, decide the AI might know, phrase
a question, and wait 6 to 15 seconds to find out.

The snippet path — 0.7 seconds, inline, no conversation — is the one shape that
does not ask for that commitment, and it is 42% of all usage despite being the
less-promoted surface.

**The decision ontology is the asset nobody is drawing on.** This product's
differentiator is that investment workflow is captured as typed, linked
entities — decisions, requirements, workflows, price targets, outcomes — not
free text. ACT AI has tools that read all of it (`get_decisions`,
`get_workflows`, `get_pending_decisions`, `get_outstanding_work`,
`get_idea_pipeline`). Almost nothing uses them.

A generic chat box cannot show that off, because the user has to already know
the question. The ontology's value is that *the system* knows what is
outstanding, what contradicts what, and what has gone stale.

---

## 3. Proposed product direction

### 3.1 Stop leading with a chat box

**Recommendation: ACT AI's primary surface should be unprompted and
in-context, not conversational.**

The conversational surface stays — it is built, it works, and it is the right
shape for open-ended research. But it should stop being the front door,
because the front door currently requires the user to supply the question.

Concretely, in priority order:

1. **Inline, sub-second, where the work is.** Extend the snippet path, which is
   already 0.7 seconds and effectively free, into the surfaces where a user is
   already typing and reading. This is the only proven-fast path in the system.

2. **Standing observations drawn from the ontology.** Not a chat reply — a
   typed finding attached to the entity it concerns. "This thesis has no
   supporting requirement closed in 60 days." "This price target's basis price
   predates a split." "Two open ideas on the same asset disagree." These are
   queries the existing tools can already answer, asked by the system rather
   than the user.

3. **Conversation as the escalation**, entered from an observation with its
   context already attached, rather than from an empty box.

### 3.2 The honest tension in that recommendation

Standing observations are a **write** surface: a finding has to be stored,
deduplicated, dismissed, and not regenerated after dismissal. That is a new
org-owned entity, which under this project's own rules ships with ownership,
RLS on all four verbs, and a cross-org regression test in the same change.

It is also the single most expensive thing in this proposal to get wrong: an
observation feed that produces noise trains users to ignore the product, and
that is harder to undo than never shipping it.

**I would not build (2) before (1).** The inline path is cheap, fast, proven,
and tells us whether unprompted AI is wanted at all.

---

## 4. Architecture — what has to change

### 4.1 The two AI record types do not share an ownership model

**Verified on production:** `ai_usage_log` carries `organization_id` **and**
`team_id`. `ai_conversations` carries **neither**.

Two sibling tables in the same feature disagree about what owns a row. That is
an architectural inconsistency regardless of its consequences, and the
consequences are tracked in the local security triage note rather than here.

This is the highest-severity architectural item in this document, and it is not
a proposal so much as work that needs scheduling. It needs its own change with
the usual ownership / RLS / cross-org test treatment, and it needs care:
settling ownership for existing conversations means deciding which organization
a conversation written by a multi-organization user belongs to, which is a
product question before it is a migration.

**A query cache key is not the fix.** That changes what is fetched, not what is
permitted.

### 4.2 The artifacts feature probes a table that does not exist

**Verified on production:** there is no `ai_artifacts` table. The migration
`20261113120000_ai_artifacts.sql` exists in the repository and has not been
applied. `src/lib/ai/artifact-store.ts`, `src/hooks/ai/useAiArtifacts.ts` and a
test all reference it.

So the artifacts feature is shipped code against absent storage. Whatever it
does at runtime, it is not storing artifacts.

This is the clearest instance of a pattern worth naming: **merging a migration
does not deploy it.** It is the same gap the staging migration workflow
(PR #571) and the release manifest exist to close. Until that migration is
applied, every artifact-related behaviour is untested against reality.

### 4.3 The 4,775-line function is the structural problem

`supabase/functions/ai-chat/index.ts` currently owns, in one file:

- per-model pricing and cost estimation
- model selection across three providers
- platform vs BYOK entitlement and the `max_tokens_per_request` ceiling
- system-prompt assembly
- tool definitions (`input_schema`)
- tool execution against the database
- SSE streaming and its error normalization
- provider-specific failure translation

**Recommendation: extract in this order, by risk rather than by size.**

1. **Pricing and the model registry.** Pure data, no behaviour, and it is where
   a stale model ID or a wrong rate does quiet damage. Four distinct models
   appear in the 45 logged requests, including two previous-generation ones
   (`claude-haiku-4-5-20251001`, `claude-sonnet-4-6`) alongside the current
   pair. That spread is worth a deliberate decision rather than a default.
2. **Tool definitions and tool execution.** The schemas are the contract
   between the model and the ontology. They deserve to be readable on their own
   and testable without invoking a model.
3. **Entitlement.** It is security-adjacent — a prior incident here is recorded
   as "one switch would have entitled all 30 organizations" — and security
   logic inside a 4,775-line file is not reviewable.
4. **Streaming.** Last, because it is the most behaviourally delicate and the
   least likely to be the thing that breaks silently.

Prompt assembly I would leave where it is for now. It is long but it is
coherent, and it is the part most likely to be rewritten by the product
direction above.

### 4.4 What is already right, and should not be touched

Said explicitly so a refactor does not quietly undo it:

- **The three-state retrieval contract** (`ok` / `empty` / `error`) with an
  explicit instruction never to report an error as an absence. This is the
  correct shape and it is rare.
- **The `visibility` object**, and the prompt's insistence that "there are
  none" and "there are none you may see" are different claims. That is the
  decision-ontology discipline applied to AI output, and it is the thing that
  makes AI answers defensible to a compliance function.
- **Structured tool use with input schemas**, rather than parsing intent out of
  prose.
- **The retired-model note** at the top of the pricing table. The two retired
  IDs appear only in that comment and the pricing map, not in any live
  selection path — I checked, because a stale model ID in a request would be a
  live outage.

---

## 5. What I recommend doing first

| # | Change | Why first | Needs a decision from you? |
|---|---|---|---|
| 1 | Settle the conversation ownership model (§4.1) | It is correctness work, not a feature | Yes — how to attribute existing conversations |
| 2 | Apply the `ai_artifacts` migration, or delete the feature | The code is lying about its storage either way | **Yes — keep or cut** |
| 3 | Extract pricing + the model registry | Lowest risk, highest quiet-damage reduction | No |
| 4 | Inline sub-second AI in one real surface | The only proven-fast path; tests the premise cheaply | Yes — which surface |
| 5 | Investigate BYOK's 2.4x latency penalty | The incentive is currently backwards | No |

Items 3 and 5 I can do within already-approved scope. Items 1, 2 and 4 need an
answer from you first.

---

## 6. Decisions I need

**Artifacts: keep or cut?** The table was never applied. If artifacts matter,
the migration needs applying and the feature needs real testing. If they do not,
the three files should go. Shipped code against a non-existent table is the
worst of both.

**Is unprompted AI wanted at all?** Section 3 proposes that ACT AI should
volunteer findings rather than wait to be asked. That is a genuine product
position and it could be wrong for an institutional buy-side audience, who may
want the machine to be silent until addressed. If so, say so, and the proposal
reduces to "make chat fast" — which is a smaller and much safer piece of work.

**What is the adoption target?** Three users and 45 requests is not a product
with a performance problem; it is a product with an adoption problem. I can
optimize latency, and I think the BYOK finding deserves it, but I do not know
what number would count as success.

---

## 7. What this proposal does not cover

- **Cost controls.** At $0.71 of lifetime spend there is nothing to control
  yet. The existing per-organization entitlement and `max_tokens_per_request`
  ceiling are adequate until usage is two orders of magnitude higher.
- **Model choice per task.** Worth doing, but it is downstream of extracting
  the model registry (item 3), and premature while four models appear across
  45 requests for reasons nobody has written down.
- **Evaluation.** There is no eval set for ACT AI's output quality. With 45
  requests there is also no corpus to build one from. This becomes the most
  important missing piece the moment adoption moves.
