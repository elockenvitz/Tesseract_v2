# Morning report — 17 December 2026

## A. Executive summary

The Asset Page is **implementation-complete and closed**. Lists is closed for
every defect found in it. All Assets needed no new work — both risks you named
were already fixed earlier in the session, and I verified that rather than
assuming it.

Fourteen commits, all local. **Zero pushes, zero builds, zero deployments,
zero spend, zero production changes.** Netlify still reads 221.3 credits.

The most consequential finding of the night was not on the Asset Page. On
Lists, the "Last" price column was both **sorted by** and **displayed from**
`assets.current_price` — a field that looks like a price and is not one. It is
a fossil of the August 2026 seed: nothing writes it, no job refreshes it, it
is empty for 56% of held assets, and every row sampled was last written
**18 August 2026**. It was drawn in the same weight as a live quote, with no
marker, on the surface a reader scans fastest. Both halves are fixed.

Two things I want to be plain about. **Nothing in this report has been seen
rendering.** All verification is automated; every visual and deployed
acceptance requirement is still open. And one test I wrote was **vacuous** — it
passed while asserting nothing — which I caught by injecting the defect it was
supposed to catch. It is rewritten and now fails correctly. That is the
process working, but it is also a reminder that a green test is not evidence
until it has been seen to fail.

---

## B. Surface closure matrix

| Surface | Status | Note |
|---|---|---|
| **Asset Page** | **Complete** | All nine Decision 4 refinements delivered or explicitly deferred. Visual acceptance outstanding. |
| **Lists** | **Complete** | One real defect found and fixed. Valuation coherence and cell renderers verified sound. |
| **All Assets** | **Complete, no changes** | Both named risks already closed by `3254fde1` and `8f65befa`. Verified. |
| **Portfolio** | **Not started** | Next in the execution order. |
| **Research-to-decision lifecycle** | **Not started** | |
| **Commercial refinements** | **Partially complete** | Review packages and video handoff done. |
| Left-column whitespace | **Deferred** | The grid architecture cannot balance columns without a redesign, which you ruled out. Cosmetic, wide screens, below the fold. |
| Live-quote sort precedence (Lists) | **Deferred** | Needs a quote accessor threaded from the parent table. Both values are real prices, so much narrower than the fossil defect. |

### Asset Page — the eleven committed changes

| Change | Commit |
|---|---|
| Author-coherent valuation ladder | `3254fde1` |
| Conflicting-official presentation | `c363046f` |
| All Assets price-target org scoping | `8f65befa` |
| "Real-time or delayed not stated" | `57004f80` |
| Rating reads "Not assigned" | `b76b922a` |
| Research opens on Firm when your seat is empty | `2dbd7035` |
| Stop claiming a requirement is untitled | `00f3b12d` |
| Requirement resolves through its own workflow | `18962ba4` |
| Sentiment as a verdict, not a fake distribution | `e62fbc14` |
| Ladder reads Bull→Bear; range and horizon decoupled | `47fc0bd4` |
| Freshness, timestamps, precision, decision text, weighting | `5dba3c00` |

Plus `6dd48889` (Lists) and `a44a65e9` (review packages).

---

## C. Lane status

**Lane 1 (security) — preserved, not reopened.** Nothing tonight touched it.
Five runtime acceptance checks remain outstanding; all five need an
authenticated session or a deployment, and no existing session permitted one
without credential extraction or an infrastructure change.

**Lane 2 (product surfaces) — advanced three surfaces.** Asset Page and Lists
closed; All Assets verified clean.

**Lane 3 (commercial video) — advanced without engineering.** Tonight closed
two of the three defects the recording package lists as visible on camera.
Video 4 should now wait for the 22 December build; Videos 1, 3 and 5 need not.
Videos 2 and 6 still need you personally — they require the analyst seat, and
entering a password to authenticate is outside what I may do. That will not
resolve itself with a deployment.

---

## D. Decisions needing you, ranked by work unblocked

**1. How do you want to review the frontend?** Everything below waits on this.
My recommendation: run it locally against staging — zero credits, one command,
no file written. The exact command is in `founder-review-asset-page.md`. The
alternative is one consolidated staging deployment at 15 credits, which is the
22 December release anyway, so one spend covers both. **I did not run
anything.**

**2. Authorize the 22 December consolidated deployment?** This unblocks five
Lane 1 acceptance checks, Video 4, and all deployed acceptance for both
surfaces. One deployment, 15 credits, leaving 206.3.

**3. NVDA demo content.** Its Overview will still say "Nobody has written what
this company does" — a genuine data gap, not a code defect. NVDA has seven
written sections and no business-model row. Either fill it or scroll past it
on camera.

**4. Should "stored" prices show on Lists at all?** I kept them greyed and
tagged, reasoning that a price with a stated origin beats a blank. You are
better placed to judge whether a PM wants an old price clearly marked or none.
One-line change either way.

**5. The fossil column has 45 other non-test readers.** I fixed the two on
Lists because that surface is read fastest and was actively misleading. A
retirement plan and a canonical replacement both already exist. January
project, but worth knowing tonight treated a symptom on one surface.

---

## E. Commercial video handoff

See `video-production-handoff.md`. Scripts, storyboards and navigation are
complete for all six. Figures were re-verified against the live app on
16 December. Blocked only on the 22 December build (Video 4) and your own
login (Videos 2 and 6).

---

## F. Verification and infrastructure

| Metric | Expected | Actual |
|---|---|---|
| Remote pushes | 0 | **0** |
| Netlify builds | 0 | **0** |
| Deployments | 0 | **0** |
| GitHub Actions runs triggered | 0 | **0** |
| Incremental spend | 0 | **0** |
| Production changes | none | **none** |

Netlify credits: **221.3, unchanged.** The 15-credit security acceptance run
remains reserved and unspent.

**Test evidence.** Full suite at Asset Page closure: **17,267 tests across 958
files, TRUE EXIT 0**. Full suite again after the Lists fix landed:
**17,268 tests across 958 files, TRUE EXIT 0** — one more test, which is the
new fossil-price guard. Both runs captured their exit status to a file rather
than reading it off a pipe, because a pipeline reports the status of its LAST
command and `npm run test | tail` would have reported `tail`'s.

Both `unit` and `unit-node` projects were run. That matters here: `--project
unit` is NOT a superset of `--project unit-node`, and the frontend tenant lint
lives only in the latter, so a run of `unit` alone would have passed vacuously
on the one gate most likely to catch a tenant-scoping regression.

**Gates proven non-vacuous, by injection:**

| Gate | Injected defect | Caught as |
|---|---|---|
| Market-data wording | `parts.push('Delayed')` | `expected 'Delayed · …' to contain 'Real-time or delayed not stated'` |
| Research default view | unconditional `return 'aggregated'` | 3 failures, `expected 'aggregated' to be 'u-reader'` |
| Requirement label key | removed `.in` scope **and** degraded the key | `expected 'A different workflow's wording' to be null` |
| Lists price sort | restored the fossil fallback | `expected [ 'STALE', 'FRESH' ] to deeply equal [ 'FRESH', 'STALE' ]` |

The third of those is the one that matters. My first version of that test was
**vacuous**: dropping the workflow from the lookup key left all nine tests
green, because the query's own scope means a foreign workflow's template is
never fetched for the key to match against. It asserted the query filter while
claiming to assert the key. Rewritten, and proven against the injection that
genuinely falsifies it.

**Production database:** reads only, staging only. No migrations applied
anywhere.

---

## G. Three priorities for 17 December

**1. Your frontend review.** Decide the mechanism (Decision 1), then review the
Asset Page, then Lists. Both packages are written for this.

**2. Portfolio.** Next surface in the execution order, not yet started.

**3. Authorize the 22 December deployment** so the five Lane 1 acceptance
checks, Video 4 and all deployed acceptance can be scheduled rather than
carried.
