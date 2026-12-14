# Asset Page, Lists and All Assets — revised specification

**Status:** specification. No code change.

**Scope, stated first because it has been got wrong before.** This covers three
surfaces:

1. **Asset Page** — the dedicated asset-level tab (Overview, Work, History).
2. **Lists** — the list page and its rows.
3. **All Assets** — the universe table.

It does **not** cover the **Asset Workspace**, which is the contextual
experience opened by clicking an item *within the dashboard*. The two asset
surfaces are distinct products with different entry points, different state
ownership and different mental models, and a recommendation that would touch
the workspace is listed at the end as an adjacent finding rather than folded in.

---

## 1. The three surfaces answer three different questions

This is the organising claim, and most of the current problems are a surface
answering someone else's question.

| Surface | The question | Failure when it drifts |
|---|---|---|
| **All Assets** | "Which names should I be looking at?" | Becomes a database table — every column, no ranking, no reason to look. |
| **Lists** | "What are we doing about these names, together?" | Becomes a second asset page — duplicate theses, conflicting ratings. |
| **Asset Page** | "What do we believe about this one, and what have we done?" | Becomes a dashboard — widgets without an argument. |

---

## 2. Asset Page

### 2.1 The invariant that must not be undone

Decision Memory keeps four states apart and that is the whole point:

```
RECOMMENDED  → a decision_request exists
DECIDED      → terminal status + reviewed_at
COMMITTED / UNFILLED → accepted_trades, split on execution_status
EXECUTED     → portfolio_trade_events; the book actually moved
plus REVIEWED
```

**"Committed" and "Executed" are deliberately different words.** A design that
collapses them to "Done" destroys the product's central distinction: a PM
approving a trade is not the same event as the book moving, and this
organization has 33 of 52 execution events marked `backfilled` and 7
`unattributed` against only a handful `verified`. Only `verified` is an
observation.

**Any layout proposal below that appears to merge these is wrong, not clever.**

### 2.2 Proposed Overview layout

The argument, then the evidence, then the record. Top to bottom:

```
┌─────────────────────────────────────────────────────────────┐
│  GOOGL   Alphabet Inc.                      $269.72         │
│  Brightwater Global Equity · 4.2% · PM: Chen  as of 12-14    │
├─────────────────────────────────────────────────────────────┤
│  THE CASE                                                   │
│  Bull 340 · Base 285 · Bear 190         ← one row, not three│
│  "Search resilient, cloud margin the swing factor."         │
│  set 2026-12-03 · by D. Mitchell                            │
│                                                             │
│  ⚠ TWO CASE STORES DISAGREE — see §2.4                      │
├─────────────────────────────────────────────────────────────┤
│  DECISION MEMORY                     ← the four states      │
│  ● RECOMMENDED  day 12    add 40bp, M. Chen                 │
│  ● DECIDED      day 14    approved, J. Okafor               │
│  ● COMMITTED    day 14    4,200 sh @ $243.10                │
│  ○ EXECUTED     day 15    assumed — a PM approved,          │
│                           nobody observed        ← grade    │
├─────────────────────────────────────────────────────────────┤
│  THE RECORD                                                 │
│  11 notes · 7 contributions · 3 price targets · 1 review    │
└─────────────────────────────────────────────────────────────┘
```

Four decisions embedded in that sketch, each with a reason:

**The case is one row, not three cards.** Bull/base/bear are a single
distribution, and three equal cards invite reading them as three independent
opinions. A target that sits below the market is the interesting fact, and the
warning line says so in words rather than leaving the reader to compare numbers.

**The execution grade is on the face, not in a tooltip.** `assumed` means a PM
approved and nobody observed. Hiding that behind a hover makes the product
quietly assert something it does not know. This is the one place where showing
less confidence is the feature.

**"THE RECORD" is counts, not content.** The Asset Page's Overview is the
argument; the notes live in Work. A preview of the newest note here is the
beginning of the Overview becoming a feed.

**The price carries its date in the header.** Not a tooltip, not a footnote.

### 2.4 A defect this layout exposed — two case stores, and the UI reads the quieter one

Found while checking the numbers in the sketch above, which is the only reason
it was found at all.

GOOGL has price targets in **two different tables**, and they disagree:

| Table | GOOGL values | Readers |
|---|---|---|
| `analyst_price_targets` | **$215** (2026-10-05, `is_official`), $185 (2025-08-01) | **8+** — `useSignalCards` (the dashboard cards), `useListRowSignals`, `usePortfolioLenses`, `useScenarioCards`, `useAssetWorkspace`, `useDesktopIdeas`, `useCapture`, `useAnalystPriceTargets` |
| `price_targets` | bull **$340** · base **$285** · bear **$190** (2026-12-03) | **1** — `useScreenResults` |

Organization-wide: `price_targets` holds **66 rows across 22 assets**;
`analyst_price_targets` holds **15 rows across 6 assets**.

**The consequence is visible on the dashboard right now.** The Case-vs-price
card renders *"GOOGL is trading above every case you modelled — above your
highest case of $215"*. At $269.72 that is true of `analyst_price_targets` and
**false** of `price_targets`, where the base case is $285 and the bull is $340.
The card is not wrong about its own source; it is reading one of two stores and
describing it as "every case".

Two separate problems, and they want separate fixes:

1. **The product reads one store and speaks for both.** This is the same shape
   as the five-valuation-engines finding, now in the case layer: the number is
   defensible, the word "every" is not.
2. **The demo's bull/base/bear cases are in the store almost nothing reads**, so
   66 seeded targets across 22 names do not appear on the cards, the list rows
   or the workspace. The six names that do show cases are the base seeder's.

This is why §1 says a surface answering someone else's question is the root of
most of these problems — and it is also a caution about this document: the
sketch in §2.2 was drawn with recalled numbers, and all of them were wrong.
Every figure in it has now been read back from the database.

### 2.3 The interaction that matters most

**Clicking a Decision Memory row opens the object, not a modal summary of the
object.** `COMMITTED` opens the Trade Book row. `RECOMMENDED` opens the
decision request. The product's value is that these are typed linked entities;
a modal that paraphrases them converts the ontology back into text, which is
the thing to stop.

---

## 3. Lists

### 3.1 Five principles already settled

Restated because the layout below is downstream of them:

1. **Folder AND project**, both real. Design for project-shape; folder is the
   degenerate case — no thesis, no assignees, same page. Never make the user
   pick a mode upfront.
2. **No free-form comment threads.** Structured signals only: suggestions,
   reactions, assignments with status, status-change events, a read-only
   activity feed. Deep discussion means promoting the asset to a decision
   request or trade idea, which have rigid context. Lists funnel into those;
   they do not duplicate them.
3. **Asset/case is the single source of truth** for thesis, rating, conviction
   and price target. Lists surface and reference; they never duplicate. Editing
   a thesis from a list opens the case editor.
4. **List-scoped fields only if genuinely list-scoped** — rank in this list,
   this list's taxonomy, assignee and due date for THIS list's goal.
5. **Expandable rows** — dense collapsed, full context on expand.

### 3.2 Proposed row

```
  ▸  NFLX   Netflix        −38.5%   Chen    ⚑2   ● at risk
     ┌──────────────────────────────────────────────────────┐
     │ FROM THE CASE (read-only — edit opens the case)       │
     │  "Advertising tier economics are better than the      │
     │   subscription they replace…"            conviction 3 │
     │   Bull 82 · Base 68 · Bear 44 · set 2026-12-14        │
     │   ⚠ from price_targets, which list rows do not read   │
     │                                                      │
     │ IN THIS LIST                                         │
     │  rank 2 · assigned M. Chen · due day 48               │
     │  status: at risk                                     │
     │                                                      │
     │ ACTIVITY (read-only)                                  │
     │  day 24 · status → at risk · J. Okafor               │
     │  day 18 · added to list · founder                    │
     │                                                      │
     │  → Open NFLX   → Raise a trade idea                  │
     └──────────────────────────────────────────────────────┘
```

The expansion is explicitly in **three labelled regions** — what comes from the
case, what belongs to this list, and what happened — because the single most
likely regression is a user editing a thesis in a list and creating a second
one. Labelling the provenance of each region is what prevents that, and the
"edit opens the case" note is part of the design, not a caption.

### 3.3 The list brief

Lists carry a `brief`. The Brightwater corpus demonstrates why its prominence
is a design question and not a styling one: a brief read *"These are NOT losses.
Do not act on a screen that says they are."* and it was wrong. It rendered with
the authority of a standing instruction.

**Design response:** a brief is attributed and dated on the face — "founder,
day 8" — so a reader can weigh it, and so a brief that has gone stale looks
stale. An unattributed instruction in a shared workspace is the most dangerous
text this product can render.

---

## 4. All Assets

### 4.1 The current problem

`assets.exchange` is literally the string `'Unknown'` for the universe, and the
table's job has drifted to "show every column we have". A universe table that
cannot rank is a database client.

### 4.2 Proposal — the table earns a reason to look

Three columns beyond identity, chosen because each answers "should I look at
this":

| Column | Source | Why this one |
|---|---|---|
| **Coverage** | `coverage` + `analyst_name` | Whether anyone owns the name. An uncovered held position is the most actionable row in the product. |
| **Case age** | newest `price_targets.created_at` | A thesis nobody has touched in two quarters is the real staleness signal; "last updated" on the asset row measures nothing. |
| **Position** | holdings, market-priced | Whether we own it, at what weight. |

And **one default sort that is an opinion**: held, uncovered, oldest case first.
A universe table opening on alphabetical order is opening on no question at all.

Placeholder columns (`exchange`) are removed rather than shown as `Unknown` —
showing a placeholder teaches a user the product does not know things, which is
true but is not the lesson a universe screen should teach.

---

## 5. What this specification does not resolve

Listed rather than hidden.

- **The split between Overview and Work is asserted, not validated.** I have
  not watched anyone use it. The claim "notes belong in Work" is a design
  position; if a user's first act on every asset is reading the newest note,
  the position is wrong.
- **Mobile Snapshot (2C) is a separate shape** and this document describes
  desktop. The two must not be reconciled by shrinking this.
- **No measurement.** Every "feels" claim here is unmeasured.

## 6. Adjacent findings — not in scope, not fixed

- **Asset Workspace** (the contextual dashboard surface) shares components with
  the Asset Page but is out of scope by instruction. If the Decision Memory
  component is restyled, the workspace inherits it — that coupling should be
  checked before any Asset Page visual change ships.
- **Every tab switch unmounts ChartingPage**, so chart state on the Asset Page
  is lost on navigation. A layout change that moves the chart does not fix it.
- **`workflow_automation_rules`** carries a branch-creation trigger referencing
  columns that do not exist (`stage_order` on `workflow_stages`). Latently
  broken, currently unreachable — zero matching rules. Tracked separately.

## 7. RLS posture

**Unchanged.** Documentation only. The All Assets proposal in §4.2 reads
`coverage`, whose RLS is admin-only with near-zero adoption — a universe column
sourced from it will be empty for most users, and that must be stated in the
change that adds it rather than discovered in review.
