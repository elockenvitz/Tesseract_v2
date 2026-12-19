# Post-launch design backlog

**Status:** backlog, not a specification. Nothing here is scheduled.

**Why this file exists.** PRs #572, #573 and #586 were closed on 2026-12-14
when scope reset to commercial MVP readiness. They were specification and
analysis PRs, and carrying open spec PRs through a finishing sprint invites
exactly the prolonged design cycle the reset was meant to end. The principles
below are the part of them worth keeping, compressed to the claim and the
reason. The full documents remain readable on their branches
(`docs/act-ai-and-ux-proposals`, `perf/paint-once-gate-analysis`,
`docs/revised-specifications`) and in the closed PRs.

Anything already fixed is recorded as fixed rather than restated as a
proposal — a backlog that lists solved problems stops being read.

---

## ACT AI — four rules for the shape of an answer

Kept because they are cheap to apply and they survive any rendering change.

1. **Answer in the first sentence, then show the work.** Brevity is not the
   property that matters; leading with the conclusion is. A short answer that
   opens with methodology is still the wrong shape.
2. **Every figure carries its as-of date, or it is not shown.** The data layer
   already enforces this — `/marketcap`, `/pe` and `/dividend` return
   `data-blocked` naming the missing input. The prose must hold the same line:
   `$269.72 as of 2026-12-14`, never "around $270".
3. **"I did not find" and "I could not look" are different sentences.** The
   retrieval contract carries `ok` / `empty` / `error` separately and
   `research-results.ts` is deliberately the only path to the database so it
   cannot be collapsed. Collapsing `error` into `empty` tells a PM that
   nothing exists when the truth is that nothing was checked.
4. **A recommendation names a platform object.** "You should review the
   thesis" is a sentence; "Open the UNH thesis review" is a recommendation,
   because there is a run with an id behind it. An action id outside
   `ACTION_SPECS` produces nothing executable.

### The claim-checking lesson, kept because it was learned expensively

An assistant that confirms what the corpus already says is worse than no
assistant, because the corpus is the thing most likely to be wrong in a
consistent, confident way. But the first attempt at refuting a false claim in
this repository used an invalid proof — a discontinuity scan over a
*split-adjusted* series, which cannot detect a split by construction.

> **Answer the question you can actually settle, and say plainly which
> question that was.**

So any future claim-checker must (a) report the measurement, never the
verdict, and (b) be able to return "this data cannot settle that". A checker
with no such output will always produce an answer, and the answer will
sometimes be manufactured.

### Deferred ACT AI capability

Rich rendering, citations, native objects, streaming and contextual actions
are **built and shipped** — not backlog. Genuinely outstanding:

- **Charts inside responses.** Being assessed against existing chart
  components this sprint; implement only if lightweight.
- **Artifacts.** `public.ai_artifacts` exists in no environment; the store
  probes for the table rather than reading a flag, so applying
  `20261113120000_ai_artifacts.sql` switches it on with no code change.
- **Proactive intelligence.** Not designed. Out of scope for pilot.
- **Explicit `thinking` control.** Separate from the budget fix. On
  `claude-sonnet-5-5`, `{type:"disabled"}` is a 400; `{type:"between_tools"}`
  is the documented way to drop up-front thinking, is Sonnet-5.5-only, and is
  rejected at `xhigh`/`max` effort. `ai-chat` pins `anthropic-version:
  2023-06-01`, and the docs do not state how these values behave on that
  version — so this needs a measured test, not a guess.

---

## The three asset surfaces answer three different questions

The organising claim, kept because most drift is one surface answering
another's question.

| Surface | The question | Failure when it drifts |
|---|---|---|
| **All Assets** | "Which names should I be looking at?" | A database table — every column, no ranking, no reason to look |
| **Lists** | "What are we doing about these names, together?" | A second asset page — duplicate theses, conflicting ratings |
| **Asset Page** | "What do we believe about this one, and what have we done?" | A dashboard — widgets without an argument |

**The Asset Workspace is a fourth thing** — the contextual surface opened from
within the dashboard, and from a ticker in the All Assets table. It shares
components with the Asset Page and is not the same product. A restyle of a
shared component reaches both; check that before any Asset Page visual change.

### The Decision Memory invariant — do not undo this

```
RECOMMENDED  → a decision_request exists
DECIDED      → terminal status + reviewed_at
COMMITTED / UNFILLED → accepted_trades, split on execution_status
EXECUTED     → portfolio_trade_events; the book actually moved
plus REVIEWED
```

**"Committed" and "Executed" are deliberately different words.** A design that
collapses them to "Done" destroys the product's central distinction: a PM
approving a trade is not the same event as the book moving. Brightwater has 33
of 52 execution events marked `backfilled` and 7 `unattributed` against a
handful `verified`. Only `verified` is an observation, and the grade belongs
on the face rather than in a tooltip — this is the one place where showing
less confidence is the feature.

### Lists — five principles already settled

1. **Folder AND project**, both real. Design for project-shape; folder is the
   degenerate case. Never make the user pick a mode upfront.
2. **No free-form comment threads.** Structured signals only. Deep discussion
   means promoting the asset to a decision request or trade idea, which have
   rigid context. Lists funnel into those; they do not duplicate them.
3. **Asset/case is the single source of truth** for thesis, rating, conviction
   and target. Editing a thesis from a list opens the case editor.
4. **List-scoped fields only if genuinely list-scoped** — rank in this list,
   assignee and due date for THIS list's goal.
5. **Expandable rows** — dense collapsed, full context on expand, in labelled
   regions (from the case / in this list / what happened), because the most
   likely regression is a user editing a thesis in a list and creating a
   second one.

**The list brief is attributed and dated on the face.** A Brightwater brief
read *"These are NOT losses. Do not act on a screen that says they are."* and
it was wrong, while rendering with the authority of a standing instruction. An
unattributed instruction in a shared workspace is the most dangerous text this
product can render.

### All Assets — what would earn it a reason to look

Partly addressed this sprint (portfolio visibility, access to the dedicated
Asset Page). The remainder:

- **Case age** from the newest `analyst_price_targets.created_at`. A thesis
  nobody has touched in two quarters is the real staleness signal; the
  "Last Updated" column currently reads `3h ago` for every row and measures
  the seeder, not the work.
- **A default sort that is an opinion** — held, uncovered, oldest case first.
  Opening on alphabetical order is opening on no question at all.
- **Coverage as a column** is possible but `coverage` RLS is admin-only with
  near-zero adoption outside the demo org, so it would be empty for most
  users. State that in the change that adds it rather than discovering it in
  review.

---

## Resolved — recorded so they are not re-proposed

- **Two case stores disagreed.** `analyst_price_targets` is canonical;
  `price_targets` is the legacy ladder and now holds zero rows for
  Brightwater. `useScreenResults` was repointed. Fixed 2026-12-14.
- **ACT AI truncated before writing an answer.** A ceiling set as though it
  were a length, with adaptive thinking billed against the same budget. Fixed
  2026-12-14; see `VERBOSITY_MAX_TOKENS` in `supabase/functions/ai-chat/`.
- **`exchange: 'Unknown'` as an All Assets column.** The deployed table does
  not carry it. The proposal to remove it was stale when written.

## Known-broken, unscheduled

- **Every tab switch unmounts ChartingPage**, so chart state is lost on
  navigation. A layout change that moves the chart does not fix it.
- **`workflow_automation_rules`** carries a branch-creation trigger
  referencing `stage_order` on `workflow_stages`, which does not exist.
  Latently broken, currently unreachable — zero matching rules.
