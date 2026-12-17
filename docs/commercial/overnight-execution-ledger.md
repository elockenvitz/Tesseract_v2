# Overnight execution ledger — 16/17 December 2026

Durable state for Lane 2 surface closure. Written so the work can resume from
this file alone, without the conversation.

**Infrastructure counters for the morning report. These must all read ZERO.**

| Metric | Count | How it is known |
|---|---|---|
| Remote pushes | 0 after 00:51Z | `git log origin/<branch>..HEAD` per branch |
| Netlify builds | 0 | no push, so no trigger exists |
| Deployments | 0 | same |
| GitHub Actions runs triggered | 0 | same |
| Production DB changes | 0 | only `execute_sql` reads, staging only |
| Incremental spend | 0 | no paid calls made |

The one push this session (`preview/kestrel-ops-invite`, 00:51Z) was explicitly
authorized BEFORE the overnight restriction and is the last. Netlify never
built it; the investigation is closed and is not to be reopened.

---

## Active surface

**Asset Page** — final implementation pass, nearly closed. Then Lists, then
All Assets.

---

## Asset Page — approved scope and state

Branch: `release/assets-write-surface-manifest`.

### Closed, committed

| # | Change | Commit |
|---|---|---|
| 1 | Author-coherent valuation ladder (never build a ladder from two analysts) | `3254fde1` |
| 2 | Conflicting-official presentation, amber "Contested" line | `c363046f` |
| 3 | All Assets price-target read scoped to the org | `8f65befa` |
| 4 | Market-data wording, "Real-time or delayed not stated" | `57004f80` |
| 5 | Rating reads "Not assigned", never "nobody has rated" | `b76b922a` |
| 6 | Research opens on Firm when the reader's own seat is empty | `2dbd7035` |
| 7 | Requirement label: stop claiming untitled when the label exists | `00f3b12d` |
| 8 | Requirement resolves through its OWN workflow's template | `18962ba4` |
| 9 | Sentiment as a verdict, not a fabricated distribution | `e62fbc14` |
| 10 | Ladder reads Bull→Bear everywhere; range and horizon decoupled from sort | `47fc0bd4` |
| 11 | Freshness wording, holdings-vs-quote labels, precision, decision text, weighting control | `5dba3c00` |

**Asset Page implementation is CLOSED.** All nine Decision 4 refinements are
delivered or explicitly deferred with a reason. Full suite at closure:
**17,267 tests across 958 files, TRUE EXIT 0**, status captured rather than
piped. Visual and deployed acceptance remain OUTSTANDING — see
`founder-review-asset-page.md`.

---

## Lists — second surface

| # | Change | Commit |
|---|---|---|
| 1 | Fossil price no longer orders the Last column, nor masquerades as live on screen | `6dd48889` |

Verified sound, no change needed:

- **Valuation coherence.** `useListRowSignals` resolves through
  `resolveValuationCases` + `weightedScenarioValue` with `coveringUserId`, the
  same author-coherent path as the Asset Page, org-scoped on every read, and
  its own comment already records that `current_price` is a fossil. Lists and
  the Asset Page cannot disagree on a target.
- **Cell renderers.** `listViewPresets` names 17 columns against
  `ListRowCells`'s 14. Not a gap: `list_assignee`, `list_status` and
  `list_tags` are implemented in `ListTableView`. Checked rather than assumed,
  because a 17-versus-14 count reads like three missing renderers.

Carried, not fixed — recorded in `6dd48889`'s message:

- **The Last comparator cannot see the live quote.** `LastCell` prefers
  `liveQuotePrice`; `listSortComparators` is handed only `marketFor`. So a row
  can display a live price and sort by a cached close. The quote is resolved
  by the parent `AssetTableView` and passed per-cell, so closing this needs an
  accessor threaded down from there — wider than one commit and wanting its
  own. January.

---

## All Assets — third surface

Both risks named in the brief were already closed by committed work, verified
rather than assumed:

- **Cross-author fabricated ladders**: `useScreenResults` screens through
  `selectCurrentLadders`, made author-coherent in `3254fde1`. Supersession is
  handled there too.
- **Cross-org leakage**: the price-target read is org-scoped as of `8f65befa`.

### Closed, pending commit (in the worktree at the time of writing)

- Requirement template binding corrected at the source: the Overview now
  resolves the label through `workflow_checklist_templates`, keyed on the
  requirement's OWN `(workflow_id, stage_id, item_id)`.
- Sentiment presentation: donut and percentages removed from BOTH
  `ThesisUnifiedSummary` and `ThesisSummaryView`; replaced by a qualitative
  verdict, contributor count and an explicit caption naming what it is not.
- Scenario ordering standardised to Bull, Base, Bear (descending price).
- `range` made order-independent (min/max, not first/last).
- Horizon read from the analyst's input order, not the display order.
- Decision text wraps to two lines instead of truncating mid-word.
- Weighting control disabled below two analysts.
- Freshness wording completed ("nothing new since the case was written").
- Quote vs holdings freshness distinguished ("holdings as of").
- Header money precision matched to the ladder (`$159.50`, not `$160`).
- Scenario probabilities labelled at the ladder heading.

### Deferred, with reasons

| Item | Why | When |
|---|---|---|
| NVDA business-model contribution + rating | Demo DATA, not code. Needs a write path that does not exist tonight. | 22 Dec |
| Left-column dead space | **Assessed and deferred.** The layout is a two-track CSS grid with `items-start`, which deliberately stops a short card stretching to a tall neighbour's height. Closing the gap needs column balancing the grid cannot express, height measurement to move a block between columns, or letting the last left card stretch -- which reintroduces exactly what `items-start` prevents. All three are redesigns, which are ruled out. Cosmetic, wide screens only, below the fold. | January |
| Duplicate feed rationale | Dashboard surface, not Asset Page; needs visual confirmation on a NEW build, which cannot exist tonight. | 22 Dec |
| Workflow-binding root cause in the DATA (`assets.workflow_id` NULL on NVDA) | The code now tolerates it correctly. The data fix is a staging write. | 22 Dec |

---

## Outstanding acceptance requirements (NOT implementation)

These are owed proofs, not owed work. None of them block implementation
closure, and none can be satisfied tonight without a deployment.

1. **A.1** — authenticated production asset read. A staging read cannot
   substitute. Blocked: the `SET LOCAL ROLE authenticated` probe failed on the
   MCP transport.
2. **Kestrel onboarding** — deferred to 22 Dec.
3. **Live Ops Invite acceptance** — needs a deployed build.
4. **Bidirectional cross-org isolation** — needs two live seats.
5. **Final authenticated security verification** — the reserved 15-credit run,
   AFTER the consolidated deployment. Not to be spent tonight.
6. **Deployed visual acceptance for every Lane 2 change** — nothing in the
   list above has been seen rendering. The staging screenshots captured on
   16 Dec show the OLD build and demonstrate the defects, not the fixes.

---

## Verification discipline notes carried forward

- Exit status must be captured as `cmd > file 2>&1; echo $?`. A pipe reports
  the pipe's status, which has already masked a real failure once.
- `--project unit` is NOT a superset of `--project unit-node`. The frontend
  tenant lint lives only in `unit-node`, and a locally-green change failed CI
  on exactly that.
- An injection that leaves the suite green proves the test is vacuous, not
  that the code is safe. This happened twice tonight and both tests were
  rewritten:
  - the anon-grant check asserted `got <> 'ok'`, which an unrelated guard
    satisfied;
  - the cross-workflow label check never reached the key it claimed to test,
    because the query scope meant the foreign row was never fetched.

---

## Lane 3 effect of tonight's Lane 2 work

`video-recording-package.md` lists three defects under "Still unfixed, and
visible on camera". Tonight closes two of them in code:

| Listed defect | State after tonight |
|---|---|
| "Nobody has rated NVDA yet" on the Overview | **Fixed** — reads "Rating not assigned" (`b76b922a`) |
| "Delivery unstated" beside the price | **Fixed** — reads "Real-time or delayed not stated" (`57004f80`) |
| "Nobody has written what this company does" | **Still open** — a genuine data gap. NVDA has 7 written sections and no `business_model` row. 22 Dec. |

That file's "Still unfixed" section must be revised AFTER the 22 December
deployment, not before: the fixes are real but not yet on any build anyone can
film, and the section is written about what a camera would see.

Unchanged and still blocking: the analyst and CIO seats need
`DEMO_SEAT_PASSWORD` typed into a login form. Entering a password to
authenticate is outside what I may do, so Videos 2 and 6 need the founder
personally regardless of any deployment.

---

## Next independent action

Commit the worktree above as coherent units, then open Lists.
