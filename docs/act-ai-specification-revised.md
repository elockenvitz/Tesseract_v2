# ACT AI — revised specification

**Status:** specification. No code change. Every example response below is
written against data that exists in Brightwater on staging right now, so each
one can be checked rather than imagined.

**Scope:** what ACT AI says, and what it refuses to say. Not the transport
(`ai-chat` v31, SSE opt-in), not the artifact store (built and off, probing for
a table that does not exist), not cost controls. Those are separate lanes and
are listed at the end as dependencies, not as work.

---

## 1. The problem, stated as what a user sees

The AI pane behaved like a chatbot: generic, slow, long, and its
recommendations were prose the interface had to scrape back out. AI System V2
replaced the plumbing — a closed action catalogue, a response policy, a
trailing `tesseract-actions` envelope — but **the plumbing does not decide what
good output is**, and the thing a founder demonstrates is the output.

The revision below is almost entirely about the answer's SHAPE. Four rules,
then the rendered examples that show them working and the ones that show the
current behaviour failing.

---

## 2. Four rules

### Rule 1 — Answer the question in the first sentence, then show the work

Not a preamble, not a restatement, not "Great question." The first sentence is
the answer. Everything after it is evidence the reader can audit.

This is already the response policy's stated intent ("brief by default"). What
is missing is that **brevity is not the property that matters** — leading with
the conclusion is. A short answer that opens with methodology is still the
wrong shape.

### Rule 2 — Every figure carries its as-of date, or it is not shown

The product already enforces this at the data layer: `/marketcap`, `/pe` and
`/dividend` return `data-blocked` naming the missing input, because
`assets.market_cap` has no source and no as-of date. **The prose must hold the
same line.** A sentence that says "trading around $270" without a date is a
figure with no provenance path, and the fact that it came from a model rather
than a query does not change that.

Practically: a price in prose is always `$269.72 as of 2026-12-14`, never
"roughly $270".

### Rule 3 — Say "I did not find" and "I could not look" differently

The retrieval contract distinguishes `ok`, `empty` and `error`, and
`research-results.ts` is deliberately the only path to the database so that it
cannot be collapsed. **The language has to preserve the same three states**:

| Status | What the answer must say |
|---|---|
| `ok` | the records, with their dates |
| `empty` | "There is no decision record for X" — a fact about the book |
| `error` | "I could not read the decision records" — a fact about the tool |

Collapsing `error` into `empty` tells a portfolio manager that nothing exists
when the truth is that nothing was checked. That is the single most damaging
thing this product could say.

### Rule 4 — A recommendation names a platform object, or it is not a recommendation

An action id outside `ACTION_SPECS` produces no executable action, and an action
may only target an object that was in the context sent to the model. So the
prose must not offer work the envelope cannot carry. "You should review the
thesis" is a sentence; **"Open the UNH thesis review"** is a recommendation,
because there is a process run behind it with an id.

---

## 3. Rendered responses

These are the deliverable. Each is what the pane should render, against real
Brightwater rows.

### 3.1 A price question — the shape of provenance

> **User:** what's GOOGL at

> **GOOGL closed at $269.72 on 2026-12-14.**
>
> The book carries it at $243.10, which is cost, not a mark. That gap is a
> 10.9% unrealised gain, and it is also why GOOGL shows above every case you
> wrote: your highest target is $215.
>
> ```tesseract-actions
> - review_price_targets: GOOGL
> ```
> *Review the GOOGL cases*

Three things to notice. The date is in the first sentence, not a footnote. The
answer volunteers the cost-versus-mark distinction because this product has
five valuation engines and a user reading "$243.10" elsewhere needs to know
which number that is. And it ends with an action that names an object, not
advice.

### 3.2 A question whose honest answer is "your note is wrong"

> **User:** is the NFLX loss a split artifact

> **No. There is no split in the NFLX price series.**
>
> 502 daily closes from 2024-12-12 to 2026-12-14, ranging $56.73 to $133.91,
> largest single-day move 1.14x. A split leaves a discontinuity at roughly the
> ratio; nothing in this series is near one. The $96.15 basis is an ordinary
> adjusted price.
>
> The position is down 38.5% because the stock fell.
>
> Three records in this organization say otherwise — the theme "The basis
> hypothesis we got wrong", the list "Losses We Explained Away" and the NFLX
> research note. All three were corrected on 2026-12-14.

This is the example worth dwelling on, because the pane's instinct — and mine,
earlier in this engagement — was to agree with the premise. **An assistant that
confirms what the corpus already says is worse than no assistant**, because the
corpus is the thing most likely to be wrong in a consistent, confident way.

The rule this encodes: when a user's question contains a factual claim, check
the claim against source data before answering the question built on it.

### 3.3 The three retrieval states, in prose

> **User:** what did we decide about CRM

> **Nothing was decided. The CRM idea was cancelled at the developing stage and
> never became a recommendation.**
>
> There is no `decision_request` behind it, so there is no ruling to report —
> that is a fact about the book, not a gap in my search.

versus, on `error`:

> **I could not read the decision records, so I do not know.**
>
> The decision-request search returned an error rather than an empty result.
> Treat this as unknown, not as "nothing was decided" — those are different
> and I cannot tell you which this is.

The second response is deliberately unhelpful. **A confident wrong answer about
whether a decision exists is a worse outcome than an admission**, and the
retrieval contract already carries the information needed to tell them apart.

### 3.4 A question that should produce work, not an essay

> **User:** what needs my attention on GE

> **The "New idea to recommendation" run on GE has three requirements open and
> four done.**
>
> Three of the four completed ones have a written finding, so the work is real
> rather than ticked. The open three are what stands between this idea and a
> recommendation.
>
> ```tesseract-actions
> - open_process_run: new-idea-autumn-2026/GE
> - open_asset: GE
> ```
> *Open the GE process run* · *Open GE*

Note what it does not do: it does not summarise the GE thesis. The user asked
what needs attention, and the answer is a specific unfinished object.

**A correction worth recording, because it is this document's own example of
Rule 1 in reverse.** The first draft of this section used UNH and asserted "a
falsifier marked MET and no conclusion written... two requirements open." The
falsifier part is true — the run records that the named falsifier, a second
consecutive quarter of MLR above 85%, was met. The rest was invented: the UNH
review is 8 done, **0 open**, with 4 written findings. It is finished.

I wrote a plausible sentence about an unfinished review because the narrative
made one feel likely, which is precisely the failure mode §3.2 exists to catch,
committed in the document specifying the fix. The example now names a run that
is genuinely incomplete, and the numbers above were read back from the database
rather than recalled.

### 3.5 Refusing a figure that has no provenance

> **User:** what's NVDA's p/e

> **I don't have a P/E I can stand behind.**
>
> `assets.pe_ratio` has no source and no as-of date in this environment, so any
> number I gave you would be unattributable. The price is $125.18 as of
> 2026-12-14; earnings would have to come from a provider this organization is
> not entitled to.

The current `data-blocked` path returns this correctly at the data layer. The
specification point is that **the prose must not route around it** by
estimating.

---

## 4. What changes in the code

Stated so this document is actionable rather than aspirational. None of it is
started.

| Change | Where | Risk |
|---|---|---|
| Lead-with-the-answer constraint in the system prompt, mirrored both sides | `src/lib/ai/response-policy.ts` + the `ai-chat` prompt half | Low. Prompt text; measurable by reading output. |
| Prose-level provenance rule: a bare number in an answer is a defect | `response-policy.ts`, plus a render-time check | Medium. A render-time repair already exists for prose; this extends it. |
| Three-state language mapped from `ResearchResult` | `src/lib/ai/` answer assembly | Low, and the contract already carries the state. |
| Claim-checking pass: when the question asserts a fact, verify before building on it | New. Needs a retrieval tool for price-series discontinuity. | **High, and the valuable one.** This is the 3.2 behaviour. |

The fourth row is the one that distinguishes this from a wording change, and it
is also the one that could go wrong: a claim-checker that is confidently wrong
in the other direction ("your split IS real") would be the same failure with
the sign flipped. It must report the measurement, not the verdict — "largest
single-day move 1.14x" is auditable, "there was no split" alone is not.

---

## 5. Dependencies, not work

- **Artifacts are off.** `public.ai_artifacts` exists in no environment; the
  store probes for the table rather than reading a flag, so applying
  `20261113120000_ai_artifacts.sql` switches it on with no code change. A 42501
  is deliberately not treated as absence.
- **`ai_conversations` has no `organization_id`.** Do not add it to the cache
  key as a workaround.
- **Cost**: one switch would have entitled all 30 organizations. Any rollout is
  per-organization.
- **Streaming** is opt-in and uses a raw fetch, not `functions.invoke`.

## 6. RLS posture

**Unchanged by this document.** The claim-checking tool in §4 would read
`price_history_cache`, which is global reference data with no organization
column by design — it is the documented exception, and a new read of it needs
that stated explicitly in the change that adds it, not assumed from this line.
