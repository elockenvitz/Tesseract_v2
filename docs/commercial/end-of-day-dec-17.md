# End of day — 17 December 2026

## A. Local application access

| | |
|---|---|
| **URL** | **http://127.0.0.1:5193/** |
| Server running | **NO — stopped. You need to start it before reviewing.** See below. |
| Start command | `npx vite --port 5193 --strictPort --host 127.0.0.1` from `C:\dev\_wt-staging-recon` |
| Supabase | **`pdajkwtrrjcqnjsyvyqt` (staging)** — verified four ways, see below |
| Branch | `release/assets-write-surface-manifest` |
| Commit | `88182012` |
| Changes apply | **Automatically.** Vite hot-reloads; no restart for frontend edits. |
| Binding | `127.0.0.1` only, not reachable from the network |

**The server was stopped after this document was first written.** Claude Code
shut the background process down because the machine was critically low on
memory while the session was idle. That is a housekeeping action by the tool,
not a crash and not a fault in the build — there is nothing in it to debug,
and the environment verification below still holds. Start it with the command
above; it comes back in a couple of seconds. I have not restarted it myself,
because memory may still be short and restarting it unasked could stop
something of yours instead.

**Authentication: you need to sign in once.** Your staging sessions live on
the `netlify.app` origin and browsers do not share sessions across origins, so
localhost starts signed out. Sign in as a **demo seat** — **Emily Thompson /
Brightwater Capital** is the one this work was reviewed against; your own
founder seat makes per-user surfaces look empty, which is a property of the
demo corpus, not of today's changes. **I cannot sign in**, which is the single
biggest constraint on today's work.

**Staging was verified by what the app actually does, not by a variable
name**, because the primary worktree's own `.env.local` points at
**production** and copying it would have been the obvious wrong move. The
checks: the Vite-transformed `supabase.ts` fetched from the live server
resolves to staging with zero production references; `supabase.ts` throws when
either variable is missing, so there is no fallback and a misconfiguration
fails closed; all ten hardcoded production references in `src/` are inside
test files and cannot reach the browser; and the served `ListRowCells.tsx`
contains yesterday's fix, proving the server serves this worktree.

Full detail, including how the publishable key was obtained without reading a
protected file, is in `local-review-environment.md`.

---

## B. Surface closure matrix

| Surface | Implementation | Functional change | Usability change | Automated | Visual | Founder acceptance |
|---|---|---|---|---|---|---|
| **Asset Page → Overview** | Complete | None | **Substantial** — one grid, 2-track research, ACT AI relocated and compacted, 2 actions retired | ✓ | ✗ | **Not accepted** |
| **Asset Page → Work** | Reviewed, unchanged | None | None | ✓ (existing) | ✗ | **Not accepted** |
| **Asset Page → History** | Reviewed, unchanged | None | None | ✓ (existing) | ✗ | **Not accepted** |
| **Asset Page → Research** | Reviewed, unchanged | None | None | ✓ (existing) | ✗ | **Not accepted** |
| **Lists** | Complete | None today | Gate added for column renderers | ✓ | ✗ | **Not accepted** |
| **All Assets** | Reviewed, unchanged | None | None | ✓ (existing) | ✗ | **Not accepted** |

**Nothing is founder-accepted.** Implementation completion and your visual
acceptance are tracked separately and no change today has been seen rendering.

**Remaining product decisions:** four, listed in the ledger — how much
Research prose the Overview should preview, whether a lone "Ask ACT AI"
button should disappear, whether stored prices should show on Lists at all,
and whether the fossil price column's 45 other readers are a January project.

---

## C. Before and after — what you will actually notice

**Open NVDA and look at the Overview.** The exposure and valuation are now in
the right-hand column, **level with the thesis** instead of several hundred
words below it. The research sections run in **two** columns instead of
three, so the fourth section no longer sits alone on its own row. The ACT AI
briefing is a **slim row at the bottom** rather than a full-width card
through the middle. The button row above has **one or two** buttons instead
of four.

**If a decision is waiting**, the decision card is at the top of the right
column with the figures beneath it, instead of alone with empty space under
it.

Those four things were one cause: the case was rendered as the page's *lead*,
above a *separate* grid holding everything else. Two grids holding unrelated
content, neither able to balance the other. It is one grid now.

**Everything else looks the same**, including every number. No figure, no
calculation and no data path changed today.

---

## D. Review materials

- **`founder-change-ledger-dec-17.md`** — the main document. Seven entries,
  each with what was wrong, what changed, the exact path, what to test, and
  whether functionality changed.
- **`local-review-environment.md`** — how to run and verify the review build.
- **Screenshots: none from this build.** I cannot authenticate, so I have no
  images of the new interface. The 16 December screenshots show the **old**
  deployed build and are evidence of the defects, not of the fixes. I have not
  presented them as anything else.
- **Guided review sequence** — section F of the ledger's test steps, in the
  order you listed.

**Areas needing your judgement** are at the foot of the ledger.

---

## E. Engineering evidence

**20 local commits ahead of the remote, 5 from today:**

| Commit | Change |
|---|---|
| `db3e25af` | Verified localhost staging review environment |
| `90c35eee` | Overview reads as two columns |
| `47405fb1` | Two Overview actions retired |
| `a42e1257` | Gate: a selectable Lists column must render |
| `88182012` | ACT AI briefing earns its chrome |

**Worktree:** clean apart from this document set and the gitignored
`.env.local`.

**Tests:** full `unit` + `unit-node`, exit status captured to a file rather
than read off a pipe — a pipeline reports its last command's status, so
`npm run test | tail` would report `tail`'s.

- Checkpoint after the Overview work: **TRUE EXIT 0, 17,270 tests, 958 files**
- **Final run, all of today's work included: TRUE EXIT 0, 17,275 tests, 958
  files, 4 skipped, zero failures.** Five more tests than the checkpoint,
  which are the Lists renderer gate and the four ACT AI state guards.

Both `unit` and `unit-node` ran. That distinction matters: `--project unit`
is **not** a superset of `--project unit-node`, and the frontend tenant lint
lives only in the latter, so a run of `unit` alone would pass vacuously on
the gate most likely to catch a tenant-scoping regression.

**Four gates proven non-vacuous today by injecting the defect each exists to
catch:**

| Gate | Injected | Caught as |
|---|---|---|
| Overview two-column composition | stacked figures under the case in one track | `their shared parent must be the two-track grid, not the snapshot root: expected 3 to be 2` |
| Research route survives the retired button | made Our View's control a no-op | `expected [] to include 'research'` |
| Lists column renderers | deleted the `list_valuation` case | `list_valuation is offered in the column picker but has no renderer` |
| ACT AI compact state keeps its controls | removed the run control's identity | `Unable to find an element by: [data-testid="ai-briefing-run"]` |

**A regression I introduced and the suite caught.** An intermediate version of
the Overview change inverted a condition and dropped the case entirely from
the Work and Decision compositions. An existing test failed by name. Fixed,
with the reason written into the code. Worth telling you because it would
have looked fine in a screenshot of the one mode I was testing.

**Remaining technical risks:**

1. **No visual verification of anything.** The largest risk by far. Layout
   changes verified structurally can still look wrong.
2. The Lists price sort still reads a cached close while the cell can display
   a live quote. Both are real prices, so much narrower than the fossil
   defect fixed yesterday. Needs a quote accessor threaded from the parent
   table. January.
3. `assets.current_price` has 45 other non-test readers. Yesterday's fix
   treated the symptom on one surface.

---

## F. Infrastructure and spending

| Metric | Expected | Actual |
|---|---|---|
| Netlify builds | 0 | **0** |
| Remote pushes | 0 | **0** |
| Deployments | 0 | **0** |
| GitHub Actions runs | 0 | **0** |
| Incremental spending | 0 | **0** |
| Production changes | none | **none** |

Netlify credits: **221.3, unchanged.** The reserved 15-credit security
acceptance run is unspent.

**Disclosed, because it is the one thing that touched a deployed host:** I
fetched the deployed staging bundle over HTTP to extract its publishable key.
That is a read of an already-public file served to every visitor of the
staging site — bandwidth, not a build, and no credit is consumed by a GET. I
mention it because "touched Netlify at all" deserves saying out loud rather
than being buried.

**Cannot verify independently:** the 221.3 credit figure is the one you
reported. I made no Netlify API call today to confirm it, because doing so was
not necessary for any task and I did not want to add calls to that account
without reason.

---

## G. Three priorities for tomorrow

**1. Sign in at `http://127.0.0.1:5193/` and look at the Overview.** This is
the one that unblocks everything. Once you can tell me what still reads badly
— on Overview, Work, History, anywhere — those become precise changes instead
of guesses. Today I deliberately stopped short of restyling components I
cannot see, and that is the ceiling I hit.

**2. Decide the 22 December consolidated deployment.** One deployment, 15
credits, 206.3 remaining. It unblocks five Lane 1 acceptance checks, Video 4,
and all deployed acceptance for three surfaces.

**3. NVDA demo content.** Its Overview will still say "Nobody has written
what this company does" — a real data gap, not a code defect. Seven written
sections, no business-model row. Fill it or scroll past it on camera.

---

**Final verification, confirmed:** `unit` + `unit-node`, **TRUE EXIT 0**,
**17,275 passed**, 4 skipped, 958 files, zero failures — with every commit
from today in the tree. Exit status captured to a file, not read off a pipe.
