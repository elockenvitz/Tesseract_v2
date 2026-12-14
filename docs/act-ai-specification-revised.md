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

> **The loss is real, and I can show you why without needing to know whether
> a split happened.**
>
> Your cost of $96.15 is the NFLX close on 2026-03-31. The mark, $59.11, is
> the latest close in the same table, for the same symbol, from the same
> provider. Both legs come from one series on one adjustment convention, so a
> split — if there was one — is adjusted out of both identically and cannot
> create or mask the gap. The position is down 38.5% because the stock fell.
>
> I can't tell you whether NFLX split. This series is Yahoo's
> split-adjusted close, so a split is invisible in it by construction, and
> `price_history_cache.price_basis` is NULL on all 19,076 rows — the column
> that would declare the convention was never populated. For a split record
> you'd need provider corporate-action data, which this organization isn't
> entitled to.
>
> Three records in this organization said otherwise — the theme "The basis
> hypothesis we got wrong", the list "Losses We Explained Away" and the NFLX
> research note. All three were corrected on 2026-12-14.

This is the example worth dwelling on, because the pane's instinct — and mine,
earlier in this engagement — was to agree with the premise. **An assistant that
confirms what the corpus already says is worse than no assistant**, because the
corpus is the thing most likely to be wrong in a consistent, confident way.

**And then I got the refutation wrong too, which is the more useful lesson.**
My first version of this answer said "there is no split: 502 closes, largest
single-day move 1.14x, a split would leave a discontinuity." That proof is
circular. The series is split-*adjusted*, so a split leaves no discontinuity
in it precisely because the split was adjusted away. The scan had no power to
detect what it was asked to detect, and I ran it three times with increasing
confidence.

So the rule is sharper than "check the claim":

> **Answer the question you can actually settle, and say plainly which
> question that was.**

"Is this a split?" is not answerable from this data. "Are the two numbers in
the same money?" is, and it is the question that decides whether the loss is
real. The good answer refuses the first and settles the second, rather than
dressing up an unanswerable question as a settled one.

An assistant confidently refuting a false claim with an invalid proof is in
the same failure class as one confidently confirming it. Both produce a
reader who believes something for a bad reason.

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
| Claim-checking pass: when the question asserts a fact, verify before building on it | New. Needs a basis-comparison tool, **not** a discontinuity scan. | **High, and the valuable one.** This is the 3.2 behaviour. |

The fourth row is the one that distinguishes this from a wording change, and it
is also the one that could go wrong. A claim-checker confidently wrong in the
other direction is the same failure with the sign flipped — and as §3.2
records, that is not hypothetical: I built exactly that checker and it was
unsound.

Two constraints follow, and they are the difference between a useful tool and
a confident one:

- **It reports the measurement, never the verdict.** "Cost $96.15 is the close
  on 2026-03-31; mark $59.11 is the latest close, same table, same symbol" is
  auditable. "There was no split" is not.
- **It must be able to return "this data cannot settle that."** A checker with
  no such output will always produce an answer, and the answer will sometimes
  be manufactured. The split question is the worked example: the right output
  is a refusal plus the question that *can* be settled.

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
